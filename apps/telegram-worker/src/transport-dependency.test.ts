import assert from "node:assert/strict";
import { test } from "node:test";
import bigInt from "big-integer";
import type { TelegramClient } from "teleproto";
import { Logger, LogLevel } from "teleproto/extensions/Logger.js";
import { MTProtoSender } from "teleproto/network/MTProtoSender.js";
import { RequestState } from "teleproto/network/RequestState.js";
import type { Connection } from "teleproto/network/connection/Connection.js";
import { Api } from "teleproto/tl/index.js";

// These exercise the exact installed transport implementation with an inert
// connection. No authentication, real session, TCP dial, or Telegram API occurs.
function offlineSender() {
  const emitted: unknown[] = [];
  const logger = new Logger(LogLevel.NONE);
  logger.handler = (record) => { emitted.push(record); };
  const sender = new MTProtoSender(undefined, {
    logger, retries: 1, reconnectRetries: 0, delay: 1, autoReconnect: false,
    connectTimeout: 1, isMainSender: true, dcId: 4,
    client: {} as TelegramClient, securityChecks: true,
  });
  let closes = 0;
  sender._connection = { disconnect: async () => { closes += 1; }, toString: () => "offline-test" } as unknown as Connection;
  Reflect.set(sender, "_lifecycle", "connected");
  sender._needsInitConnection = false;
  const state = new RequestState(new Api.messages.SendMessage({
    peer: new Api.InputPeerSelf(), message: "private-test-canary", randomId: bigInt(7), noWebpage: true,
  }));
  return { sender, state, emitted, closes: () => closes };
}

test("maintained transport honors disabled reconnect and rejects queued sends", async () => {
  const fixture = offlineSender();
  let reconnects = 0;
  fixture.sender._reconnect = async () => { reconnects += 1; };
  const rejected = assert.rejects(fixture.state.promise!);
  fixture.sender.addStateToQueue(fixture.state);
  fixture.sender.reconnect();
  await rejected;
  assert.equal(fixture.sender.lifecycle, "dead");
  assert.equal(fixture.sender.hasPendingWork, false);
  assert.equal(reconnects, 0);
  assert.equal(fixture.closes(), 1);
  assert.deepEqual(fixture.emitted, []);
});

test("maintained transport disconnect rejects pending and future work without payload logs", async () => {
  const fixture = offlineSender();
  const rejected = assert.rejects(fixture.state.promise!);
  fixture.sender.addStateToQueue(fixture.state);
  await fixture.sender.disconnect();
  await rejected;
  const later = new RequestState(new Api.messages.SendMessage({
    peer: new Api.InputPeerSelf(), message: "another-private-canary", randomId: bigInt(8), noWebpage: true,
  }));
  const laterRejected = assert.rejects(later.promise!);
  fixture.sender.addStateToQueue(later);
  await laterRejected;
  assert.equal(fixture.sender.lifecycle, "dead");
  assert.equal(fixture.sender.hasPendingWork, false);
  assert.deepEqual(fixture.emitted, []);
});

test("maintained serializer rejects malformed text without the legacy direct console leak", () => {
  const originalError = console.error;
  const output: unknown[] = [];
  console.error = (...values: unknown[]) => { output.push(values); };
  try {
    const invalid = new Api.messages.SendMessage({
      peer: new Api.InputPeerSelf(), message: { private: "canary" } as never, randomId: bigInt(9), noWebpage: true,
    });
    assert.throws(() => invalid.getBytes());
    assert.deepEqual(output, []);
  } finally {
    console.error = originalError;
  }
});

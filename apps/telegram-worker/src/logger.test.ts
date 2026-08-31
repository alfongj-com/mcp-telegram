import assert from "node:assert/strict";
import { test } from "node:test";
import { createLogger } from "./logger.js";

test("logger runtime allowlist drops secrets and unsafe values", () => {
  const lines: string[] = [];
  const logger = createLogger((line) => lines.push(line));
  logger.info("ready", {
    account: "work",
    jobId: "not safe with spaces",
    token: "super-secret-token",
  } as never);
  assert.equal(lines.length, 1);
  assert.match(lines[0] as string, /"account":"work"/);
  assert.doesNotMatch(lines[0] as string, /secret|token|not safe/);
});

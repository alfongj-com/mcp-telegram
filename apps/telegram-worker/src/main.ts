#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { parseWorkerConfig } from "./config.js";
import { safeFailure, WorkerError } from "./errors.js";
import { HttpsGatewayJobClient } from "./gateway-job-client.js";
import { TelegramAccountAdapter } from "./telegram-adapter.js";
import { MacKeychainSecretSource } from "./keychain.js";
import { createLogger } from "./logger.js";
import { AccountSingletonLock } from "./singleton-lock.js";
import { TelegramWorkerRunner } from "./worker.js";

const WORKER_VERSION = "0.1.0";

function assertActivationAllowed(): void {
  // Deliberately no environment flag or CLI bypass. Remove this gate only in a
  // reviewed change after implementing the durable queue + approval authority,
  // completing the maintained transport's migration review, and exercising
  // failure injection end to end. Startup must not read a real account secret yet.
  throw new WorkerError("ACTIVATION_BLOCKED");
}

export async function main(argv = process.argv.slice(2), env = process.env): Promise<void> {
  assertActivationAllowed();
  const logger = createLogger();
  const config = parseWorkerConfig({ argv, env });
  const instanceId = randomUUID();
  const lock = new AccountSingletonLock(config.stateDir, config.account);
  const secretSource = new MacKeychainSecretSource();

  const runner = new TelegramWorkerRunner(
    {
      account: config.account,
      installationId: config.installationId,
      instanceId,
      expectedTelegramUserId: config.expectedTelegramUserId,
      workerVersion: WORKER_VERSION,
      pollIntervalMs: config.pollIntervalMs,
      maxPollBackoffMs: config.maxPollBackoffMs,
      heartbeatIntervalMs: config.heartbeatIntervalMs,
      leaseFailureGraceMs: config.leaseFailureGraceMs,
      telegramCallTimeoutMs: config.telegramCallTimeoutMs,
    },
    lock,
    async () => {
      // This factory runs only after the account-specific local singleton is held.
      const secrets = await secretSource.load(config.account, config.keychainServicePrefix);
      return {
        jobs: new HttpsGatewayJobClient({
          account: config.account,
          baseUrl: config.gatewayUrl,
          token: secrets.workerToken,
          timeoutMs: config.requestTimeoutMs,
        }),
        telegram: new TelegramAccountAdapter({ apiId: config.apiId, apiHash: secrets.apiHash, session: secrets.session }),
        approvalReceiptSecret: secrets.approvalReceiptSecret,
      };
    },
    logger,
  );

  const controller = new AbortController();
  let signalCount = 0;
  const stop = () => {
    signalCount += 1;
    if (signalCount === 1) controller.abort(new Error("shutdown"));
    else process.exit(1);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    await runner.run(controller.signal);
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === entry) {
  main().catch((error) => {
    const failure = safeFailure(error);
    createLogger().error("worker_fatal", { code: failure.code });
    process.exitCode = 1;
  });
}

import { spawn } from "node:child_process";
import type { AccountAlias } from "./model.js";
import { WorkerError } from "./errors.js";

export type WorkerSecrets = Readonly<{
  apiHash: string;
  session: string;
  workerToken: string;
  approvalReceiptSecret: Uint8Array;
}>;

type SecretKind = "api-hash" | "session" | "worker-token" | "approval-receipt-key";

export interface WorkerSecretSource {
  load(account: AccountAlias, servicePrefix: string): Promise<WorkerSecrets>;
}

function serviceName(prefix: string, account: AccountAlias, kind: SecretKind): string {
  return `${prefix}.${account}.${kind}`;
}

type ReadKeychainPassword = (args: readonly string[]) => Promise<string>;

function runSecurity(args: readonly string[]): Promise<string> {
  if (process.platform !== "darwin") return Promise.reject(new WorkerError("CONFIG_INVALID"));
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/security", [...args], {
      stdio: ["ignore", "pipe", "ignore"],
      env: { PATH: "/usr/bin:/bin" },
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let expired = false;
    const timeout = setTimeout(() => {
      expired = true;
      child.kill("SIGKILL");
    }, 20_000);
    child.stdout?.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes <= 16_384) chunks.push(chunk);
      else child.kill("SIGKILL");
    });
    child.once("error", () => {
      clearTimeout(timeout);
      reject(new WorkerError("CONFIG_INVALID"));
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      if (code !== 0 || bytes > 16_384 || expired) reject(new WorkerError("CONFIG_INVALID"));
      else resolve(Buffer.concat(chunks).toString("utf8").replace(/[\r\n]+$/, ""));
      for (const chunk of chunks) chunk.fill(0);
    });
  });
}

export class MacKeychainSecretSource implements WorkerSecretSource {
  constructor(private readonly readPassword: ReadKeychainPassword = runSecurity) {}

  private async get(account: AccountAlias, prefix: string, kind: SecretKind): Promise<string> {
    const value = await this.readPassword([
      "find-generic-password",
      "-a",
      account,
      "-s",
      serviceName(prefix, account, kind),
      "-w",
    ]);
    if (!value) throw new WorkerError("CONFIG_INVALID");
    return value;
  }

  async load(account: AccountAlias, servicePrefix: string): Promise<WorkerSecrets> {
    if ((account !== "work" && account !== "personal") || !/^[A-Za-z0-9][A-Za-z0-9.-]{0,127}$/.test(servicePrefix)) {
      throw new WorkerError("CONFIG_INVALID");
    }
    const [apiHash, session, workerToken, encodedApprovalReceiptSecret] = await Promise.all([
      this.get(account, servicePrefix, "api-hash"),
      this.get(account, servicePrefix, "session"),
      this.get(account, servicePrefix, "worker-token"),
      this.get(account, servicePrefix, "approval-receipt-key"),
    ]);
    if (!/^[a-fA-F0-9]{32}$/.test(apiHash)) throw new WorkerError("CONFIG_INVALID");
    if (session.length < 100 || session.length > 16_384 || !/^[A-Za-z0-9+/=_-]+$/.test(session)) {
      throw new WorkerError("CONFIG_INVALID");
    }
    if (!/^[A-Za-z0-9._~-]{32,4096}$/.test(workerToken)) {
      throw new WorkerError("CONFIG_INVALID");
    }
    if (!/^[A-Za-z0-9_-]{43,256}$/.test(encodedApprovalReceiptSecret)) throw new WorkerError("CONFIG_INVALID");
    const approvalReceiptSecret = Buffer.from(encodedApprovalReceiptSecret, "base64url");
    if (
      approvalReceiptSecret.byteLength < 32 ||
      approvalReceiptSecret.byteLength > 192 ||
      approvalReceiptSecret.toString("base64url") !== encodedApprovalReceiptSecret
    ) {
      throw new WorkerError("CONFIG_INVALID");
    }
    return Object.freeze({ apiHash, session, workerToken, approvalReceiptSecret });
  }
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { WorkerError } from "./errors.js";
import { AccountSingletonLock } from "./singleton-lock.js";

const cleanup: string[] = [];

afterEach(async () => {
  for (const path of cleanup.splice(0)) await rm(path, { recursive: true, force: true });
});

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(process.cwd(), ".telegram-worker-test-"));
  cleanup.push(root);
  await chmod(root, 0o700);
  return root;
}

test("only one process lock may own an account while accounts remain isolated", async () => {
  const root = await tempRoot();
  const state = join(root, "state");
  const first = new AccountSingletonLock(state, "work");
  const second = new AccountSingletonLock(state, "work");
  const personal = new AccountSingletonLock(state, "personal");
  await first.acquire(randomUUID());
  await assert.rejects(
    second.acquire(randomUUID()),
    (error) => error instanceof WorkerError && error.code === "LEASE_LOST",
  );
  await personal.acquire(randomUUID());
  await personal.release();
  await first.release();
  await second.acquire(randomUUID());
  await second.release();
});

test("state directory symlinks fail closed", async () => {
  const root = await tempRoot();
  const real = join(root, "real");
  const linked = join(root, "linked");
  await mkdir(real, { mode: 0o700 });
  await symlink(real, linked);
  const lock = new AccountSingletonLock(linked, "work");
  await assert.rejects(
    lock.acquire(randomUUID()),
    (error) => error instanceof WorkerError && error.code === "CONFIG_INVALID",
  );
});

test("permissive state directory modes fail closed", async () => {
  const root = await tempRoot();
  const state = join(root, "state");
  await mkdir(state, { mode: 0o755 });
  const lock = new AccountSingletonLock(state, "work");
  await assert.rejects(
    lock.acquire(randomUUID()),
    (error) => error instanceof WorkerError && error.code === "CONFIG_INVALID",
  );
});

test("a stale-looking lock is never broken automatically", async () => {
  const root = await tempRoot();
  const state = join(root, "state");
  const lockDir = join(state, "worker-work.lock");
  await mkdir(state, { mode: 0o700 });
  await mkdir(lockDir, { mode: 0o700 });
  await writeFile(
    join(lockDir, "owner.json"),
    JSON.stringify({ pid: 99_999_999, uid: process.getuid?.() ?? 501, account: "work", instanceId: randomUUID() }),
    { mode: 0o600 },
  );
  const lock = new AccountSingletonLock(state, "work");
  await assert.rejects(
    lock.acquire(randomUUID()),
    (error) => error instanceof WorkerError && error.code === "LEASE_LOST",
  );
});

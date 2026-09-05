import { randomUUID } from "node:crypto";
import { mkdir, lstat, open, readFile, realpath, rmdir, unlink } from "node:fs/promises";
import { dirname, join, parse, resolve, sep } from "node:path";
import type { AccountAlias } from "./model.js";
import { WorkerError } from "./errors.js";

type LockOwner = { pid: number; uid: number; account: AccountAlias; instanceId: string };

async function assertNoSymlinkComponents(target: string): Promise<void> {
  const absolute = resolve(target);
  const root = parse(absolute).root;
  const components = absolute.slice(root.length).split(sep).filter(Boolean);
  let current = root;
  for (const component of components) {
    current = join(current, component);
    try {
      const stat = await lstat(current);
      if (stat.isSymbolicLink()) throw new WorkerError("CONFIG_INVALID");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
  }
}

async function assertPrivateDirectory(path: string): Promise<void> {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) {
    throw new WorkerError("CONFIG_INVALID");
  }
  const canonical = await realpath(path);
  if (canonical !== resolve(path)) throw new WorkerError("CONFIG_INVALID");
}

async function prepareStateDir(path: string): Promise<void> {
  await assertNoSymlinkComponents(dirname(path));
  const parent = await lstat(dirname(path));
  if (!parent.isDirectory() || parent.isSymbolicLink()) throw new WorkerError("CONFIG_INVALID");
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw new WorkerError("CONFIG_INVALID", { cause: error });
  }
  await assertNoSymlinkComponents(path);
  await assertPrivateDirectory(path);
}

async function readOwner(path: string): Promise<LockOwner | null> {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0 || stat.size > 1_024) {
      throw new WorkerError("CONFIG_INVALID");
    }
    const parsed = JSON.parse(await readFile(path, "utf8")) as Partial<LockOwner>;
    if (
      !Number.isInteger(parsed.pid) ||
      (parsed.pid ?? 0) <= 0 ||
      parsed.uid !== process.getuid?.() ||
      (parsed.account !== "work" && parsed.account !== "personal") ||
      typeof parsed.instanceId !== "string" ||
      !/^[0-9a-f-]{36}$/.test(parsed.instanceId)
    ) {
      throw new WorkerError("CONFIG_INVALID");
    }
    return parsed as LockOwner;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export class AccountSingletonLock {
  private readonly lockDir: string;
  private readonly ownerPath: string;
  private owner: LockOwner | null = null;

  constructor(
    stateDir: string,
    private readonly account: AccountAlias,
  ) {
    this.lockDir = join(stateDir, `worker-${account}.lock`);
    this.ownerPath = join(this.lockDir, "owner.json");
  }

  async acquire(instanceId: string = randomUUID()): Promise<void> {
    if (this.owner) throw new WorkerError("CONFIG_INVALID");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(instanceId)) {
      throw new WorkerError("CONFIG_INVALID");
    }
    await prepareStateDir(dirname(this.lockDir));
    try {
      await mkdir(this.lockDir, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw new WorkerError("CONFIG_INVALID", { cause: error });
      await assertPrivateDirectory(this.lockDir);
      const prior = await readOwner(this.ownerPath);
      if (!prior || prior.account !== this.account) throw new WorkerError("CONFIG_INVALID");
      // Never auto-break a stale-looking lock. A liveness check followed by
      // unlink is inherently racy and can create two Telegram owners. Crash
      // recovery is an explicit operator action after verifying no worker runs.
      throw new WorkerError("LEASE_LOST");
    }

    const owner: LockOwner = {
      pid: process.pid,
      uid: process.getuid?.() ?? -1,
      account: this.account,
      instanceId,
    };
    const handle = await open(this.ownerPath, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify(owner), "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    this.owner = owner;
  }

  async release(): Promise<void> {
    const expected = this.owner;
    if (!expected) return;
    this.owner = null;
    const actual = await readOwner(this.ownerPath);
    if (!actual || actual.instanceId !== expected.instanceId || actual.pid !== expected.pid) return;
    await unlink(this.ownerPath);
    await rmdir(this.lockDir);
  }
}

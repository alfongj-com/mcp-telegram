import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../apps/vercel-gateway");
const build = join(root, ".next");
if (!existsSync(join(build, "BUILD_ID"))) throw new Error("Build the gateway before scanning its artifact");
const walk = (dir) => !existsSync(dir) ? [] : readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const path = join(dir, entry.name);
  return entry.isDirectory() ? walk(path) : entry.isFile() ? [path] : [];
});
const files = [...walk(join(build, "server")), ...walk(join(build, "static"))];
const forbidden = /\/apps\/telegram-worker\/|\/node_modules\/(?:teleproto|telegram|big-integer)\/|StringSession|TelegramService|\/migrations\/001_approval_outbox|\/scripts\/check-storage/;
let traces = 0;
const traced = new Set();
let code = 0;
for (const path of files) {
  if (path.endsWith(".nft.json")) {
    traces++;
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    for (const file of manifest.files) {
      const resolved = resolve(dirname(path), file);
      if (forbidden.test(resolved)) throw new Error("Forbidden runtime file in gateway trace");
      traced.add(resolved);
    }
  }
  if (/\.(?:js|mjs|cjs)$/.test(path)) {
    code++;
    if (forbidden.test(readFileSync(path, "utf8"))) throw new Error("Forbidden capability in gateway code artifact");
  }
}
if (traces === 0 || code === 0) throw new Error("No deployable gateway artifacts were found");
console.log(`[gateway-artifact] PASS: ${traces} traces, ${traced.size} traced files, ${code} code artifacts; no Telegram/worker or offline storage tooling`);

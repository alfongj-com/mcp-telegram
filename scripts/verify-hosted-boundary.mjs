#!/usr/bin/env node

import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];

function fail(message) {
  failures.push(message);
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function walk(path) {
  if (!existsSync(path)) return [];
  const files = [];
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isSymbolicLink()) {
      fail(`symlink is forbidden in hosted source: ${relative(repositoryRoot, child)}`);
    } else if (entry.isDirectory()) {
      if (!["node_modules", ".next", ".vercel", "dist", "coverage"].includes(entry.name)) {
        files.push(...walk(child));
      }
    } else if (entry.isFile()) {
      files.push(child);
    }
  }
  return files;
}

const rootPackage = readJson(join(repositoryRoot, "package.json"));
if (rootPackage.private !== true) fail("root package must remain private");
for (const field of ["bin", "main", "exports", "files", "publishConfig", "mcpName"]) {
  if (field in rootPackage) fail(`root package must not declare ${field}`);
}
for (const script of Object.keys(rootPackage.scripts ?? {})) {
  if (/publish|release|start|serve|login|legacy/i.test(script)) {
    fail(`root script re-enables a quarantined action: ${script}`);
  }
}

for (const forbidden of [
  "Dockerfile",
  "bun.lock",
  "server.json",
  "smithery.yaml",
  "glama.json",
  "mcp.json.example",
  "scripts/gen-changelog-docs.ts",
  "packaging/mcp-telegram.service",
  ".github/workflows/publish.yml",
  ".github/workflows/release-please.yml",
]) {
  if (existsSync(join(repositoryRoot, forbidden))) fail(`quarantined deployment artifact exists: ${forbidden}`);
}

for (const forbiddenDirectory of ["src", ".ralphex-plans", "docs"]) {
  if (walk(join(repositoryRoot, forbiddenDirectory)).length > 0) {
    fail(`quarantined source directory contains files: ${forbiddenDirectory}`);
  }
}

const hostedRoots = [
  join(repositoryRoot, "apps", "vercel-gateway"),
  join(repositoryRoot, "apps", "telegram-worker"),
  join(repositoryRoot, "packages", "hosted-contracts"),
];

for (const packageRoot of hostedRoots) {
  if (!existsSync(packageRoot)) {
    fail(`missing hosted package: ${relative(repositoryRoot, packageRoot)}`);
    continue;
  }
  if (lstatSync(packageRoot).isSymbolicLink()) fail(`hosted package root is a symlink: ${packageRoot}`);

  const manifestPath = join(packageRoot, "package.json");
  if (!existsSync(manifestPath)) {
    fail(`missing package manifest: ${relative(repositoryRoot, manifestPath)}`);
    continue;
  }
  const manifest = readJson(manifestPath);
  if (manifest.private !== true) fail(`hosted package must be private: ${manifest.name ?? packageRoot}`);
  for (const group of ["dependencies", "devDependencies", "optionalDependencies"]) {
    for (const [name, version] of Object.entries(manifest[group] ?? {})) {
      const exactVersion = typeof version === "string" && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(version);
      const reviewedLocalContract = name === "@alfongj/telegram-hosted-contracts" && version === "file:../../packages/hosted-contracts";
      if (!exactVersion && !reviewedLocalContract) {
        fail(`${manifest.name}: ${group}.${name} is not exact-pinned (${version})`);
      }
    }
  }
}

const gatewayDeployment = readJson(join(repositoryRoot, "apps", "vercel-gateway", "vercel.json"));
if (gatewayDeployment.installCommand !== "npm ci --ignore-scripts") {
  fail("gateway deployment must use the reviewed lockfile without dependency lifecycle scripts");
}

const gatewayRoot = join(repositoryRoot, "apps", "vercel-gateway");
const gatewayManifest = readJson(join(gatewayRoot, "package.json"));
const authVersion = gatewayManifest.dependencies["better-auth"];
for (const name of ["@better-auth/mcp", "@better-auth/oauth-provider", "@better-auth/passkey"]) {
  if (!authVersion || gatewayManifest.dependencies[name] !== authVersion) fail("Better Auth package family must use the same reviewed exact version");
}
for (const required of ["AGENTS.md", "SECURITY.md", "apps/vercel-gateway/AUTH-PROVIDER-REVIEW.md", ".github/PULL_REQUEST_TEMPLATE.md"]) {
  if (!existsSync(join(repositoryRoot, required))) fail(`missing security maintenance instructions: ${required}`);
}
for (const file of walk(gatewayRoot).filter((path) => [".ts", ".tsx", ".js", ".mjs"].includes(extname(path)))) {
  const source = readFileSync(file, "utf8");
  const display = relative(repositoryRoot, file);
  const quarantinedRoot = join(repositoryRoot, "src");
  for (const match of source.matchAll(/\b(?:from|import)\s*\(?["']([^"']+)["']/g)) {
    const specifier = match[1];
    if (!specifier?.startsWith(".")) continue;
    const target = resolve(dirname(file), specifier);
    if (target === quarantinedRoot || target.startsWith(`${quarantinedRoot}${sep}`)) {
      fail(`gateway imports quarantined root source: ${display}`);
    }
  }
  if (/\b(?:from|import|require)\s*\(?\s*["'](?:telegram|teleproto|big-integer)(?:\/[^"']*)?["']/.test(source)) {
    fail(`gateway imports Telegram runtime code: ${display}`);
  }
  if (/TELEGRAM_(?:API_HASH|SESSION|PHONE|PASSWORD)/.test(source)) {
    fail(`gateway references forbidden Telegram secret material: ${display}`);
  }
  if (/registerTools|TelegramService|StringSession|Api\.auth\b/.test(source)) {
    fail(`gateway references a quarantined capability: ${display}`);
  }
}

const secureSourceFiles = hostedRoots.flatMap(walk).filter((path) => [".ts", ".tsx", ".js", ".mjs", ".json"].includes(extname(path)));
const secretCanaries = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /(?:^|[^A-Za-z0-9])sk_(?:live|prod)_[A-Za-z0-9_-]{16,}/,
  /postgres(?:ql)?:\/\/[^\s:@]+:[^\s@]+@/,
];
for (const file of secureSourceFiles) {
  const source = readFileSync(file, "utf8");
  for (const canary of secretCanaries) {
    if (canary.test(source)) fail(`possible committed secret in ${relative(repositoryRoot, file)}`);
  }
}

if (failures.length > 0) {
  for (const message of failures) console.error(`[hosted-boundary] ${message}`);
  process.exitCode = 1;
} else {
  console.log("[hosted-boundary] secure package/import/deployment boundary verified");
}

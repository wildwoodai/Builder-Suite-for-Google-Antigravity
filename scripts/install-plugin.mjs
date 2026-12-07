#!/usr/bin/env node
/**
 * install-plugin.mjs — Zero-dependency Antigravity plugin installer for Builder Suite
 *
 * Usage:
 *   node scripts/install-plugin.mjs
 *   node scripts/install-plugin.mjs --dest ~/.gemini/config/plugins/builder-suite
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const SKIP_NAMES = new Set([
  ".git",
  "node_modules",
  "__pycache__",
  ".mcp-data",
  "data",
  ".DS_Store",
]);

function parseDest(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dest" && argv[i + 1]) return path.resolve(argv[i + 1]);
    if (argv[i].startsWith("--dest=")) return path.resolve(argv[i].slice("--dest=".length));
  }
  return path.join(os.homedir(), ".gemini", "config", "plugins", "builder-suite");
}

function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    if (SKIP_NAMES.has(ent.name) || ent.name.endsWith(".olean")) continue;
    const from = path.join(src, ent.name);
    const to = path.join(dst, ent.name);
    if (ent.isDirectory()) {
      copyTree(from, to);
    } else if (ent.isFile()) {
      fs.copyFileSync(from, to);
      const mode = fs.statSync(from).mode;
      fs.chmodSync(to, mode);
    }
  }
}

const destDir = parseDest(process.argv.slice(2));
const requiredDist = [
  path.join(REPO_ROOT, "mcp-app", "dist", "app.html"),
  path.join(REPO_ROOT, "mcp-app", "dist", "server.mjs"),
];
for (const req of requiredDist) {
  if (!fs.existsSync(req)) {
    console.error(`Missing built artifact: ${req}\nRun 'cd mcp-app && npm install && npm run build' first.`);
    process.exit(1);
  }
}

if (fs.existsSync(destDir)) {
  fs.rmSync(destDir, { recursive: true, force: true });
}
copyTree(REPO_ROOT, destDir);

// Ensure launcher and guard hook are executable
for (const rel of ["bin/run-server", "hooks/error-checker-guard.py"]) {
  const p = path.join(destDir, rel);
  if (fs.existsSync(p)) fs.chmodSync(p, 0o755);
}

// Verify Error Checker SHA-256 script manifest in the installed copy
execFileSync(
  process.execPath,
  [
    path.join(destDir, "engines", "error-checker", "scripts", "mqa.mjs"),
    "manifest",
    "--verify",
    "--dir",
    path.join(destDir, "engines", "error-checker", "scripts"),
    "--file",
    path.join(destDir, "engines", "error-checker", "MANIFEST.sha256"),
  ],
  { stdio: "inherit" }
);

console.log(`\nInstalled Builder Suite for Google Antigravity -> ${destDir}`);
console.log(`Antigravity discovers it automatically (MCP server: builder-suite_suite · Side Pane & Sidebar: "Builder Suite").`);

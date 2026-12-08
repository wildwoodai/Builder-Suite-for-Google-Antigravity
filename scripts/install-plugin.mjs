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
  ".qa",
  "node_modules",
  "__pycache__",
  ".mcp-data",
  "data",
  ".DS_Store",
]);

const CASE_INSENSITIVE_FS = process.platform === "darwin" || process.platform === "win32";

function foldPath(p) {
  return CASE_INSENSITIVE_FS ? p.toLowerCase() : p;
}

function realpathNativeSafe(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

function resolveCanonicalTarget(targetPath) {
  const abs = path.resolve(targetPath);
  const trailing = [];
  let cur = abs;
  while (true) {
    try {
      const real = fs.realpathSync.native(cur);
      return trailing.length > 0 ? path.join(real, ...trailing.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) {
        return abs;
      }
      trailing.push(path.basename(cur));
      cur = parent;
    }
  }
}

function isSameOrInside(child, parent) {
  const rel = path.relative(foldPath(parent), foldPath(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function pathsOverlap(a, b) {
  return isSameOrInside(a, b) || isSameOrInside(b, a);
}

function isDarwinSystemRootSymlink(p) {
  if (process.platform !== "darwin") return false;
  return p === "/tmp" || p === "/var" || p === "/etc";
}

function expandHome(rawPath) {
  if (rawPath === "~") return os.homedir();
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return rawPath;
}

function parseDest(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dest") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        console.error("Missing directory path after --dest.");
        process.exit(1);
      }
      return path.resolve(expandHome(next));
    }
    if (argv[i].startsWith("--dest=")) {
      const val = argv[i].slice("--dest=".length).trim();
      if (!val) {
        console.error("Missing directory path after --dest=.");
        process.exit(1);
      }
      return path.resolve(expandHome(val));
    }
  }
  return path.join(os.homedir(), ".gemini", "config", "plugins", "builder-suite");
}

function validateSafeDestDir(destResolved) {
  if (!destResolved || destResolved.includes("\0")) {
    console.error("Refusing to install: destination path is empty or contains NUL bytes.");
    process.exit(1);
  }

  // 1. Refuse symlinked destination itself (lstatSync catches dangling symlinks too!)
  let destLstat = null;
  try {
    destLstat = fs.lstatSync(destResolved);
  } catch {
    destLstat = null;
  }
  if (destLstat && destLstat.isSymbolicLink()) {
    console.error(`Refusing to install: destination path is a symbolic link (${destResolved}).`);
    process.exit(1);
  }
  if (destLstat && !destLstat.isDirectory()) {
    console.error(`Refusing to install: destination path exists and is not a directory (${destResolved}).`);
    process.exit(1);
  }

  // 2. Refuse symlink escapes in any existing parent directory component (excluding standard macOS /tmp, /var, /etc)
  let ancestor = path.dirname(destResolved);
  while (true) {
    let st = null;
    try {
      st = fs.lstatSync(ancestor);
    } catch {
      st = null;
    }
    if (st && st.isSymbolicLink() && !isDarwinSystemRootSymlink(ancestor)) {
      console.error(`Refusing to install: parent path component is a symbolic link (${ancestor}).`);
      process.exit(1);
    }
    const nextParent = path.dirname(ancestor);
    if (nextParent === ancestor) break;
    ancestor = nextParent;
  }

  // 3. Canonicalize with realpathSync.native + darwin/win32 case-folding and refuse dangerous targets
  const repoReal = realpathNativeSafe(REPO_ROOT);
  const homeReal = realpathNativeSafe(os.homedir());
  const destCanonical = resolveCanonicalTarget(destResolved);
  const fsRoot = path.parse(destCanonical).root;

  if (foldPath(destCanonical) === foldPath(fsRoot)) {
    console.error(`Refusing to install: destination resolves to filesystem root (${destCanonical}).`);
    process.exit(1);
  }

  if (isSameOrInside(homeReal, destCanonical)) {
    console.error(`Refusing to install: destination equals or contains $HOME (${destCanonical}).`);
    process.exit(1);
  }

  if (pathsOverlap(destCanonical, repoReal)) {
    console.error(
      `Refusing to install: destination (${destCanonical}) overlaps source repository (${repoReal}). Choose an external directory such as ~/.gemini/config/plugins/builder-suite.`
    );
    process.exit(1);
  }

  const protectedAncestors = [
    path.join(homeReal, ".gemini"),
    path.join(homeReal, ".gemini", "config"),
    path.join(homeReal, ".gemini", "config", "plugins"),
  ];
  for (const prot of protectedAncestors) {
    if (foldPath(destCanonical) === foldPath(prot)) {
      console.error(`Refusing to install: destination cannot be protected Antigravity config directory (${destCanonical}).`);
      process.exit(1);
    }
  }

  // 4. Before recursively deleting an existing directory, require basename === "builder-suite"
  //    or confirm it is an empty directory / existing Builder Suite plugin install.
  if (destLstat && destLstat.isDirectory()) {
    const baseName = path.basename(destCanonical).toLowerCase();
    const isPluginInstall =
      fs.existsSync(path.join(destResolved, "plugin.json")) &&
      fs.existsSync(path.join(destResolved, "mcp-app", "dist", "server.mjs"));
    const isEmptyDir = fs.readdirSync(destResolved).length === 0;
    if (baseName !== "builder-suite" && !isPluginInstall && !isEmptyDir) {
      console.error(
        `Refusing to delete existing non-empty directory whose basename is not "builder-suite" (${destCanonical}). Pass a path ending in "/builder-suite" or an empty/new directory.`
      );
      process.exit(1);
    }
  }

  return destLstat;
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
const destLstat = validateSafeDestDir(destDir);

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

if (destLstat) {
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

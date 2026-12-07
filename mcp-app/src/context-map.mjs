/**
 * context-map.mjs — Concise Shared Repo Context Map Generator (Google Layer 1)
 *
 * Inspects a local workspace (strictly symlink-safe canonical containment,
 * read-only, zero secret reads, <250ms budget) and produces a crisp, compact
 * Markdown map (<= 160 lines, < 8 KB) containing:
 *   - Project identity, platform, Git branch, detected frameworks
 *   - Top-level directory structure + workspace packages/apps (with file counts)
 *   - Exact build, test, lint, and dev commands from manifests
 *   - Key entrypoint files & config manifests
 *   - Detected cloud providers & services
 *   - Important repo rules/instructions (AGENTS.md, CLAUDE.md, .qa profile, etc.)
 */

import fs from "node:fs";
import path from "node:path";
import { detectCloudProviders } from "./cloud-detector.mjs";

const MAX_SYMLINK_HOPS = 16;
const MAX_LINES = 160;
const MAX_BYTES = 8191; // strictly < 8 KB (8192 bytes)
const TIME_BUDGET_MS = 190;
const MAX_TEXT_READ_BYTES = 65536;
const MAX_COUNT_FILES_PER_DIR = 5000;
const MAX_COUNT_DEPTH = 4;

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  ".next",
  ".nuxt",
  "build",
  "target",
  ".qa",
  "out",
  ".venv",
  "venv",
  "__pycache__",
  ".dd-opt",
  ".duodiscover",
  ".turbo",
  ".cache",
  "coverage",
  "Pods",
  "DerivedData",
  ".build",
  ".swiftpm",
  ".gradle",
  "obj",
]);

const WORKSPACE_CONTAINERS = new Set([
  "apps",
  "packages",
  "services",
  "engines",
  "crates",
  "modules",
  "libs",
  "plugins",
]);

const STANDARD_SUBPROJECTS = [
  "mcp-app",
  "web",
  "app",
  "client",
  "frontend",
  "server",
  "backend",
  "api",
  "worker",
  "workers",
  "functions",
  "cli",
  "desktop",
  "mobile",
];

const KEY_MANIFEST_NAMES = new Set([
  "package.json",
  "tsconfig.json",
  "vite.config.ts",
  "vite.config.js",
  "vite.config.mjs",
  "next.config.js",
  "next.config.mjs",
  "next.config.ts",
  "nuxt.config.ts",
  "svelte.config.js",
  "astro.config.mjs",
  "pyproject.toml",
  "requirements.txt",
  "cargo.toml",
  "package.swift",
  "go.mod",
  "makefile",
  "dockerfile",
  "docker-compose.yml",
  "docker-compose.yaml",
  "plugin.json",
  "mcp_config.json",
  ".mcp.json",
  "firebase.json",
  "wrangler.toml",
  "wrangler.json",
  "wrangler.jsonc",
  "vercel.json",
  "netlify.toml",
  "fly.toml",
  "turbo.json",
  "pnpm-workspace.yaml",
]);

const RULE_FILES = [
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
  "VERIFICATION.md",
  ".cursorrules",
  "CONTRIBUTING.md",
  path.join(".qa", "master-qa-loop", "profile.json"),
  path.join(".qa", "master-qa-loop", "diff-rules.json"),
];

const ENTRYPOINT_CANDIDATES = [
  "src/index.ts",
  "src/index.tsx",
  "src/index.js",
  "src/index.mjs",
  "src/main.ts",
  "src/main.tsx",
  "src/main.js",
  "src/main.rs",
  "src/main.py",
  "src/app.ts",
  "src/app.tsx",
  "src/server.ts",
  "src/server.mjs",
  "src/server.js",
  "src/client.ts",
  "src/build.mjs",
  "app/page.tsx",
  "app/layout.tsx",
  "pages/index.tsx",
  "main.go",
  "main.py",
  "app.py",
  "server.py",
  "index.ts",
  "index.js",
  "index.mjs",
  "server.mjs",
  "server.js",
];

function utcNow() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function canonicalPath(p) {
  if (!p || typeof p !== "string") return "";
  const trimmed = p.trim();
  if (!trimmed || trimmed.includes("\0")) return "";

  let current = path.resolve(trimmed);
  let symlinkCount = 0;

  while (true) {
    const parsed = path.parse(current);
    const root = parsed.root;
    const rest = current.slice(root.length);
    const segments = rest.split(/[\\/]+/).filter(Boolean);

    let built = root;
    let restarted = false;

    for (let i = 0; i < segments.length; i++) {
      const next = path.join(built, segments[i]);
      let lst = null;
      try {
        lst = fs.lstatSync(next);
      } catch (err) {
        if (err && err.code === "ELOOP") return "";
        return path.normalize(path.join(next, ...segments.slice(i + 1)));
      }

      if (lst.isSymbolicLink()) {
        symlinkCount += 1;
        if (symlinkCount > MAX_SYMLINK_HOPS) return "";
        let linkTarget;
        try {
          linkTarget = fs.readlinkSync(next);
        } catch {
          return "";
        }
        const resolvedTarget = path.resolve(path.dirname(next), linkTarget);
        const remaining = segments.slice(i + 1);
        current = remaining.length > 0 ? path.join(resolvedTarget, ...remaining) : resolvedTarget;
        restarted = true;
        break;
      }

      built = next;
    }

    if (!restarted) {
      try {
        return fs.realpathSync(built);
      } catch {
        return path.normalize(built);
      }
    }
  }
}

function isInsideRoot(targetPath, rootDir) {
  if (!targetPath || !rootDir) return false;
  const root = canonicalPath(rootDir);
  const target = canonicalPath(targetPath);
  if (!root || !target) return false;
  const cmpRoot = process.platform === "win32" || process.platform === "darwin" ? root.toLowerCase() : root;
  const cmpTarget = process.platform === "win32" || process.platform === "darwin" ? target.toLowerCase() : target;
  const rel = path.relative(cmpRoot, cmpTarget);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function safeCanonicalInRoot(targetPath, rootDir) {
  const real = canonicalPath(targetPath);
  if (!real || !isInsideRoot(real, rootDir)) return "";
  return real;
}

function safeIsDir(p, rootDir) {
  try {
    const real = safeCanonicalInRoot(p, rootDir);
    if (!real) return false;
    return fs.statSync(real).isDirectory();
  } catch {
    return false;
  }
}

function safeIsFile(p, rootDir) {
  try {
    const real = safeCanonicalInRoot(p, rootDir);
    if (!real) return false;
    return fs.lstatSync(real).isFile();
  } catch {
    return false;
  }
}

function safeReadText(filePath, rootDir, maxBytes = MAX_TEXT_READ_BYTES) {
  try {
    const realFile = safeCanonicalInRoot(filePath, rootDir);
    if (!realFile) return "";
    // Strictly never read secret .env files
    const base = path.basename(realFile);
    if (/^\.env$/i.test(base) || (/^\.env\./i.test(base) && !/^\.env\.(example|sample|template)$/i.test(base))) {
      return "";
    }
    const st = fs.lstatSync(realFile);
    if (!st.isFile()) return "";
    const len = Math.min(st.size, maxBytes);
    if (len <= 0) return "";
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(realFile, "r");
    try {
      const fst = fs.fstatSync(fd);
      if (!fst.isFile()) return "";
      fs.readSync(fd, buf, 0, Math.min(len, fst.size), 0);
    } finally {
      fs.closeSync(fd);
    }
    return buf.toString("utf8");
  } catch {
    return "";
  }
}

function redactInline(str, maxLen = 140) {
  return String(str ?? "")
    .replace(/-----BEGIN [A-Z0-9 ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]+PRIVATE KEY-----/gi, "[redacted]")
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{12,}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}(?:\.[A-Za-z0-9_-]+)?)\b/g,
      "[redacted]"
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]{12,}\b/gi, "Bearer [redacted]")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function relPosix(rootDir, absPath) {
  const rel = path.relative(rootDir, absPath).replace(/\\/g, "/");
  return rel || ".";
}

function readGitBranchFast(rootDir) {
  // Fast zero-subprocess .git/HEAD read (strictly contained in rootDir)
  const headPath = path.join(rootDir, ".git", "HEAD");
  const headText = safeReadText(headPath, rootDir, 512).trim();
  if (!headText) return "";
  const refMatch = headText.match(/^ref:\s+refs\/heads\/(.+)$/);
  if (refMatch) return redactInline(refMatch[1], 80);
  if (/^[0-9a-f]{7,40}$/i.test(headText)) return headText.slice(0, 8);
  return "";
}

function countFilesBounded(dirPath, rootDir, deadlineMs, maxDepth = MAX_COUNT_DEPTH) {
  let count = 0;
  let capped = false;
  const visited = new Set();

  const walk = (curDir, depth) => {
    if (capped || count >= MAX_COUNT_FILES_PER_DIR || Date.now() >= deadlineMs) {
      if (count >= MAX_COUNT_FILES_PER_DIR || Date.now() >= deadlineMs) capped = true;
      return;
    }
    const real = safeCanonicalInRoot(curDir, rootDir);
    if (!real) return;
    const visitKey = process.platform === "win32" || process.platform === "darwin" ? real.toLowerCase() : real;
    if (visited.has(visitKey)) return;
    visited.add(visitKey);

    let ents = [];
    try {
      ents = fs.readdirSync(real, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of ents) {
      if (count >= MAX_COUNT_FILES_PER_DIR || Date.now() >= deadlineMs) {
        capped = true;
        return;
      }
      if (SKIP_DIRS.has(ent.name)) continue;
      const full = path.join(real, ent.name);
      if (ent.isSymbolicLink()) {
        // Strictly reject symlinks escaping rootDir; never traverse symlinked dirs
        const target = safeCanonicalInRoot(full, rootDir);
        if (!target) continue;
        try {
          if (fs.statSync(target).isFile()) count += 1;
        } catch {
          // ignore broken symlink
        }
        continue;
      }
      if (ent.isFile()) {
        count += 1;
      } else if (ent.isDirectory() && depth < maxDepth) {
        walk(full, depth + 1);
      }
    }
  };

  walk(dirPath, 0);
  return { count, capped };
}

function detectPackageManager(dirPath, rootDir) {
  const check = (dir) => {
    if (safeIsFile(path.join(dir, "pnpm-lock.yaml"), rootDir)) return "pnpm";
    if (safeIsFile(path.join(dir, "yarn.lock"), rootDir)) return "yarn";
    if (safeIsFile(path.join(dir, "bun.lockb"), rootDir) || safeIsFile(path.join(dir, "bun.lock"), rootDir)) return "bun";
    if (safeIsFile(path.join(dir, "package-lock.json"), rootDir)) return "npm";
    return "";
  };
  return check(dirPath) || check(rootDir) || "npm";
}

function formatNpmCommand(pm, scriptName, relDir) {
  const inSub = relDir && relDir !== ".";
  if (pm === "pnpm") {
    return inSub ? `pnpm --dir ${relDir} run ${scriptName}` : `pnpm run ${scriptName}`;
  }
  if (pm === "yarn") {
    return inSub ? `yarn --cwd ${relDir} ${scriptName}` : `yarn ${scriptName}`;
  }
  if (pm === "bun") {
    return inSub ? `bun --cwd ${relDir} run ${scriptName}` : `bun run ${scriptName}`;
  }
  return inSub ? `npm --prefix ${relDir} run ${scriptName}` : `npm run ${scriptName}`;
}

function classifyCommandName(name) {
  const lower = String(name || "").toLowerCase();
  if (/^(build|compile|bundle|typecheck|tsc|pack|dist|package)/.test(lower) || lower.endsWith(":build")) return "build";
  if (/^(test|spec|e2e|unit|vitest|jest|pytest|check:test|verify)/.test(lower) || lower.endsWith(":test")) return "test";
  if (/^(lint|fmt|format|eslint|prettier|clippy|vet|check|stylelint|biome)/.test(lower) || lower.endsWith(":lint")) return "lint";
  if (/^(dev|start|serve|watch|preview|storybook|run)/.test(lower) || lower.endsWith(":dev")) return "dev";
  return "other";
}

function extractCommandsFromDir(dirPath, rootDir, commands, detectedFrameworks, manifests, entrypoints) {
  const relDir = relPosix(rootDir, dirPath);
  const labelPrefix = relDir === "." ? "" : `${relDir}: `;

  const pushCmd = (bucket, cmd, rawScript = "") => {
    const cleanCmd = redactInline(cmd, 110);
    const cleanRaw = rawScript ? redactInline(rawScript, 80) : "";
    if (!cleanCmd) return;
    const list = commands[bucket] || commands.other;
    if (list.some((item) => item.cmd === cleanCmd)) return;
    if (list.length >= 8) return;
    list.push(cleanRaw ? { cmd: cleanCmd, script: cleanRaw, dir: relDir } : { cmd: cleanCmd, dir: relDir });
  };

  // 1. package.json
  const pkgPath = path.join(dirPath, "package.json");
  if (safeIsFile(pkgPath, rootDir)) {
    manifests.add(relPosix(rootDir, pkgPath));
    const txt = safeReadText(pkgPath, rootDir);
    try {
      const pkg = JSON.parse(txt);
      const pm = detectPackageManager(dirPath, rootDir);
      const scripts = pkg?.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {};
      for (const [name, scriptBody] of Object.entries(scripts)) {
        if (!name || typeof scriptBody !== "string") continue;
        const bucket = classifyCommandName(name);
        if (bucket === "other" && Object.keys(scripts).length > 10) continue;
        pushCmd(bucket, formatNpmCommand(pm, name, relDir), scriptBody);
      }

      // Entrypoints from package.json
      for (const field of ["main", "module"]) {
        if (typeof pkg?.[field] === "string" && pkg[field].trim()) {
          const ep = path.join(dirPath, pkg[field].trim());
          if (safeIsFile(ep, rootDir)) entrypoints.add(relPosix(rootDir, ep));
        }
      }
      if (typeof pkg?.bin === "string" && pkg.bin.trim()) {
        const ep = path.join(dirPath, pkg.bin.trim());
        if (safeIsFile(ep, rootDir)) entrypoints.add(relPosix(rootDir, ep));
      } else if (pkg?.bin && typeof pkg.bin === "object") {
        for (const bp of Object.values(pkg.bin)) {
          if (typeof bp === "string" && bp.trim()) {
            const ep = path.join(dirPath, bp.trim());
            if (safeIsFile(ep, rootDir)) entrypoints.add(relPosix(rootDir, ep));
          }
        }
      }

      // Quick framework hints if not already provided
      const depNames = new Set([
        ...Object.keys(pkg?.dependencies || {}),
        ...Object.keys(pkg?.devDependencies || {}),
      ]);
      if (depNames.has("next")) detectedFrameworks.add("Next.js");
      if (depNames.has("react")) detectedFrameworks.add("React");
      if (depNames.has("vue")) detectedFrameworks.add("Vue");
      if (depNames.has("svelte")) detectedFrameworks.add("Svelte");
      if (depNames.has("vite")) detectedFrameworks.add("Vite");
      if (depNames.has("esbuild")) detectedFrameworks.add("esbuild");
      if (depNames.has("typescript")) detectedFrameworks.add("TypeScript");
      if (depNames.has("tailwindcss")) detectedFrameworks.add("Tailwind CSS");
      if (depNames.has("@modelcontextprotocol/sdk")) detectedFrameworks.add("MCP SDK");
      if (depNames.has("electron")) detectedFrameworks.add("Electron");
    } catch {
      // ignore invalid JSON
    }
  }

  // 2. Makefile
  for (const mkName of ["Makefile", "makefile", "GNUmakefile"]) {
    const mkPath = path.join(dirPath, mkName);
    if (!safeIsFile(mkPath, rootDir)) continue;
    manifests.add(relPosix(rootDir, mkPath));
    const txt = safeReadText(mkPath, rootDir, 32768);
    const seenTargets = new Set();
    for (const line of txt.split(/\r?\n/)) {
      const m = line.match(/^([A-Za-z0-9][A-Za-z0-9._-]{0,36})\s*:(?!=)/);
      if (!m) continue;
      const target = m[1];
      if (target.startsWith(".") || seenTargets.has(target)) continue;
      const bucket = classifyCommandName(target);
      if (bucket === "other") continue;
      seenTargets.add(target);
      const cmd = relDir === "." ? `make ${target}` : `make -C ${relDir} ${target}`;
      pushCmd(bucket, cmd);
    }
    break;
  }

  // 3. pyproject.toml
  const pyPath = path.join(dirPath, "pyproject.toml");
  if (safeIsFile(pyPath, rootDir)) {
    manifests.add(relPosix(rootDir, pyPath));
    detectedFrameworks.add("Python");
    const txt = safeReadText(pyPath, rootDir, 32768);
    const hasUv = safeIsFile(path.join(dirPath, "uv.lock"), rootDir) || safeIsFile(path.join(rootDir, "uv.lock"), rootDir);
    const hasPoetry = /\[tool\.poetry\]/i.test(txt);
    const runner = hasUv ? "uv run " : hasPoetry ? "poetry run " : "";
    if (/pytest/i.test(txt)) pushCmd("test", `${labelPrefix}${runner}pytest`);
    if (/\bruff\b/i.test(txt)) pushCmd("lint", `${labelPrefix}${runner}ruff check .`);
    if (/\bmypy\b/i.test(txt)) pushCmd("lint", `${labelPrefix}${runner}mypy .`);
    if (/\bflake8\b/i.test(txt)) pushCmd("lint", `${labelPrefix}${runner}flake8`);
    if (/fastapi/i.test(txt)) detectedFrameworks.add("FastAPI");
    if (/django/i.test(txt)) detectedFrameworks.add("Django");
    if (/flask/i.test(txt)) detectedFrameworks.add("Flask");
  }

  // 4. Cargo.toml
  const cargoPath = path.join(dirPath, "Cargo.toml");
  if (safeIsFile(cargoPath, rootDir)) {
    manifests.add(relPosix(rootDir, cargoPath));
    detectedFrameworks.add("Rust");
    const mFlag = relDir === "." ? "" : ` --manifest-path ${relDir}/Cargo.toml`;
    pushCmd("build", `cargo build${mFlag}`);
    pushCmd("test", `cargo test${mFlag}`);
    pushCmd("lint", `cargo clippy${mFlag}`);
    pushCmd("dev", `cargo run${mFlag}`);
  }

  // 5. Package.swift
  const swiftPath = path.join(dirPath, "Package.swift");
  if (safeIsFile(swiftPath, rootDir)) {
    manifests.add(relPosix(rootDir, swiftPath));
    detectedFrameworks.add("Swift");
    const pFlag = relDir === "." ? "" : ` --package-path ${relDir}`;
    pushCmd("build", `swift build${pFlag}`);
    pushCmd("test", `swift test${pFlag}`);
  }

  // 6. go.mod
  const goPath = path.join(dirPath, "go.mod");
  if (safeIsFile(goPath, rootDir)) {
    manifests.add(relPosix(rootDir, goPath));
    detectedFrameworks.add("Go");
    pushCmd("build", `${labelPrefix}go build ./...`);
    pushCmd("test", `${labelPrefix}go test ./...`);
    pushCmd("lint", `${labelPrefix}go vet ./...`);
  }
}

function collectRuleFiles(rootDir) {
  const found = [];
  for (const rel of RULE_FILES) {
    const full = path.join(rootDir, rel);
    if (!safeIsFile(full, rootDir)) continue;
    const normRel = rel.replace(/\\/g, "/");
    let hint = "";
    if (normRel.endsWith(".json")) {
      const txt = safeReadText(full, rootDir, 16384);
      try {
        const parsed = JSON.parse(txt);
        if (normRel.endsWith("profile.json")) {
          const bits = [parsed?.app, parsed?.platform].filter(Boolean);
          if (bits.length) hint = bits.join(" · ");
        } else if (Array.isArray(parsed?.rules)) {
          hint = `${parsed.rules.length} diff rule(s)`;
        }
      } catch {
        // ignore
      }
    } else if (normRel.endsWith(".md")) {
      const txt = safeReadText(full, rootDir, 4096);
      const heading = txt.split(/\r?\n/).find((l) => /^#\s+/.test(l.trim()));
      const lineCount = txt ? txt.split(/\r?\n/).length : 0;
      hint = heading ? redactInline(heading.replace(/^#+\s*/, ""), 64) : `${lineCount} lines`;
    }
    found.push({ path: normRel, hint });
  }

  // Also check rules/*.md or .agents/rules/*.md
  for (const rulesSub of ["rules", path.join(".agents", "rules")]) {
    const rulesDir = path.join(rootDir, rulesSub);
    if (!safeIsDir(rulesDir, rootDir)) continue;
    let ents = [];
    try {
      ents = fs.readdirSync(rulesDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of ents) {
      if (found.length >= 12) break;
      if (!ent.isFile() || !ent.name.toLowerCase().endsWith(".md")) continue;
      const full = path.join(rulesDir, ent.name);
      if (!safeIsFile(full, rootDir)) continue;
      found.push({ path: relPosix(rootDir, full), hint: "repo rule" });
    }
  }

  return found;
}

function enforceBudget(lines) {
  const footer = "_…(truncated to fit shared context map budget)_";
  let out = [...lines];

  const fits = (arr) => {
    if (arr.length > MAX_LINES) return false;
    return Buffer.byteLength(arr.join("\n") + "\n", "utf8") <= MAX_BYTES;
  };

  if (fits(out)) {
    return out.join("\n") + "\n";
  }

  // Trim from bottom until within MAX_LINES - 1 and MAX_BYTES - footer size
  while (out.length > 8 && (!fits([...out, footer]))) {
    out.pop();
  }
  out.push(footer);
  return out.join("\n") + "\n";
}

/**
 * Generates a concise, deterministic, symlink-safe Markdown repo context map
 * (<= 160 lines, < 8 KB) for shared loading across /swarm and /teamwork agents.
 */
export function generateRepoContextMap(folderPath, { projectState = null, cloudProviders = null } = {}) {
  const generatedAt = utcNow();
  const startMs = Date.now();
  const deadlineMs = startMs + TIME_BUDGET_MS;

  const rootDir = folderPath && typeof folderPath === "string" ? canonicalPath(folderPath) : "";
  if (!rootDir || !safeIsDir(rootDir, rootDir)) {
    throw new Error(`Invalid or inaccessible workspace directory for context map: ${folderPath || "(empty)"}`);
  }

  const projectName = redactInline(projectState?.projectName || path.basename(rootDir) || "Workspace", 80);
  const platformLabel = redactInline(projectState?.platformLabel || projectState?.platform || "Unknown", 40);
  const branch = redactInline(projectState?.branch || readGitBranchFast(rootDir) || "", 80);
  const detectedFrameworks = new Set(
    Array.isArray(projectState?.frameworks) ? projectState.frameworks.map((f) => redactInline(f, 40)).filter(Boolean) : []
  );

  const commands = { build: [], test: [], lint: [], dev: [], other: [] };
  const manifests = new Set();
  const entrypoints = new Set();
  const topDirs = [];
  const workspacePackages = [];

  // 1. Inspect root manifests & entrypoints
  extractCommandsFromDir(rootDir, rootDir, commands, detectedFrameworks, manifests, entrypoints);

  let rootEntries = [];
  try {
    rootEntries = fs.readdirSync(rootDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    rootEntries = [];
  }

  let rootFileCount = 0;
  const subdirsToInspect = [];

  for (const ent of rootEntries) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const full = path.join(rootDir, ent.name);

    // Strictly reject any symlink that escapes rootDir
    if (ent.isSymbolicLink()) {
      const target = safeCanonicalInRoot(full, rootDir);
      if (!target) continue;
      // Do not recurse symlinked dirs; count symlinked files inside root only
      try {
        if (fs.statSync(target).isFile()) rootFileCount += 1;
      } catch {
        // ignore broken symlink
      }
      continue;
    }

    if (ent.isFile()) {
      rootFileCount += 1;
      const lower = ent.name.toLowerCase();
      if (KEY_MANIFEST_NAMES.has(lower)) {
        manifests.add(ent.name);
      }
      if (ENTRYPOINT_CANDIDATES.includes(ent.name)) {
        entrypoints.add(ent.name);
      }
      continue;
    }

    if (ent.isDirectory()) {
      if (ent.name.startsWith(".") && ent.name !== ".github" && ent.name !== ".agents") continue;
      const counted = countFilesBounded(full, rootDir, deadlineMs);
      topDirs.push({
        name: ent.name,
        fileCount: counted.count,
        capped: counted.capped,
      });

      // Collect subproject / workspace dirs for command & package extraction
      if (WORKSPACE_CONTAINERS.has(ent.name)) {
        let children = [];
        try {
          children = fs.readdirSync(full, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
        } catch {
          children = [];
        }
        for (const ch of children) {
          if (SKIP_DIRS.has(ch.name) || ch.name.startsWith(".") || ch.isSymbolicLink() || !ch.isDirectory()) continue;
          const chPath = path.join(full, ch.name);
          if (!safeIsDir(chPath, rootDir)) continue;
          const chCount = countFilesBounded(chPath, rootDir, deadlineMs, 3);
          workspacePackages.push({
            path: `${ent.name}/${ch.name}`,
            fileCount: chCount.count,
            capped: chCount.capped,
          });
          if (subdirsToInspect.length < 18) subdirsToInspect.push(chPath);
        }
      } else if (
        STANDARD_SUBPROJECTS.includes(ent.name) ||
        safeIsFile(path.join(full, "package.json"), rootDir) ||
        safeIsFile(path.join(full, "Cargo.toml"), rootDir) ||
        safeIsFile(path.join(full, "pyproject.toml"), rootDir) ||
        safeIsFile(path.join(full, "Package.swift"), rootDir)
      ) {
        if (subdirsToInspect.length < 18) subdirsToInspect.push(full);
        if (
          safeIsFile(path.join(full, "package.json"), rootDir) ||
          safeIsFile(path.join(full, "Cargo.toml"), rootDir) ||
          safeIsFile(path.join(full, "pyproject.toml"), rootDir) ||
          safeIsFile(path.join(full, "Package.swift"), rootDir)
        ) {
          workspacePackages.push({
            path: ent.name,
            fileCount: counted.count,
            capped: counted.capped,
          });
        }
      }
    }
  }

  // 2. Inspect subprojects / workspaces for scripts, manifests, and entrypoints
  for (const sub of subdirsToInspect) {
    if (Date.now() >= deadlineMs) break;
    extractCommandsFromDir(sub, rootDir, commands, detectedFrameworks, manifests, entrypoints);
    for (const epRel of ENTRYPOINT_CANDIDATES) {
      if (entrypoints.size >= 16) break;
      const candidate = path.join(sub, epRel);
      if (safeIsFile(candidate, rootDir)) {
        entrypoints.add(relPosix(rootDir, candidate));
      }
    }
  }

  // Root-level entrypoints inside src/, bin/, scripts/
  for (const epRel of ENTRYPOINT_CANDIDATES) {
    if (entrypoints.size >= 16) break;
    const candidate = path.join(rootDir, epRel);
    if (safeIsFile(candidate, rootDir)) {
      entrypoints.add(relPosix(rootDir, candidate));
    }
  }
  for (const binDir of ["bin", "scripts"]) {
    const absBin = path.join(rootDir, binDir);
    if (!safeIsDir(absBin, rootDir)) continue;
    try {
      const ents = fs.readdirSync(absBin, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (const ent of ents) {
        if (entrypoints.size >= 16) break;
        if (!ent.isFile() || ent.isSymbolicLink() || ent.name.startsWith(".")) continue;
        const full = path.join(absBin, ent.name);
        if (safeIsFile(full, rootDir)) entrypoints.add(relPosix(rootDir, full));
      }
    } catch {
      // ignore
    }
  }

  // 3. Cloud providers (use provided list or lightweight offline code scan — ZERO CLI calls)
  let resolvedCloud = [];
  if (Array.isArray(cloudProviders)) {
    resolvedCloud = cloudProviders.filter((p) => p && !p.skipped);
  } else {
    try {
      const det = detectCloudProviders(rootDir, { probeAuth: false });
      resolvedCloud = Array.isArray(det?.providers) ? det.providers : [];
    } catch {
      resolvedCloud = [];
    }
  }

  // 4. Repo rules & instructions
  const ruleFiles = collectRuleFiles(rootDir);

  // 5. Render crisp Markdown (strictly <= 160 lines, < 8 KB)
  const lines = [];
  lines.push(`# Repo Context Map — ${projectName}`);
  lines.push("");
  lines.push("## Identity");
  lines.push(`- **Root:** \`${rootDir}\``);
  lines.push(`- **Platform:** ${platformLabel}${branch ? ` · **Git Branch:** \`${branch}\`` : ""}`);
  if (detectedFrameworks.size > 0) {
    lines.push(`- **Stack / Frameworks:** ${[...detectedFrameworks].slice(0, 14).join(", ")}`);
  }
  lines.push(`- **Generated:** ${generatedAt}`);

  lines.push("");
  lines.push("## Top-Level Structure");
  if (rootFileCount > 0) {
    lines.push(`- \`.\` (${rootFileCount} root file${rootFileCount === 1 ? "" : "s"})`);
  }
  for (const d of topDirs.slice(0, 18)) {
    const countLabel = d.capped ? `${d.fileCount}+` : String(d.fileCount);
    lines.push(`- \`${d.name}/\` (${countLabel} file${d.fileCount === 1 && !d.capped ? "" : "s"})`);
  }
  if (topDirs.length > 18) {
    lines.push(`- _…+${topDirs.length - 18} more top-level directories_`);
  }

  if (workspacePackages.length > 0) {
    lines.push("");
    lines.push("## Workspaces & Subprojects");
    const seenWp = new Set();
    let wpShown = 0;
    for (const wp of workspacePackages) {
      if (seenWp.has(wp.path) || wpShown >= 16) continue;
      seenWp.add(wp.path);
      wpShown += 1;
      const countLabel = wp.capped ? `${wp.fileCount}+` : String(wp.fileCount);
      lines.push(`- \`${wp.path}/\` (${countLabel} files)`);
    }
  }

  lines.push("");
  lines.push("## Commands");
  const cmdSections = [
    ["Build", commands.build],
    ["Test", commands.test],
    ["Lint / Check", commands.lint],
    ["Dev / Start", commands.dev],
    ["Other", commands.other.slice(0, 4)],
  ];
  let anyCmd = false;
  for (const [label, list] of cmdSections) {
    if (!list || list.length === 0) continue;
    anyCmd = true;
    const formatted = list
      .slice(0, 5)
      .map((c) => (c.script ? `\`${c.cmd}\` _(${c.script})_` : `\`${c.cmd}\``))
      .join(" · ");
    lines.push(`- **${label}:** ${formatted}`);
  }
  if (!anyCmd) {
    lines.push("- _(No package.json, Makefile, pyproject.toml, Cargo.toml, Package.swift, or go.mod scripts detected)_");
  }

  if (manifests.size > 0 || entrypoints.size > 0) {
    lines.push("");
    lines.push("## Key Manifests & Entrypoints");
    if (manifests.size > 0) {
      lines.push(`- **Manifests:** ${[...manifests].slice(0, 14).map((m) => `\`${m}\``).join(", ")}`);
    }
    if (entrypoints.size > 0) {
      lines.push(`- **Entrypoints:** ${[...entrypoints].slice(0, 14).map((e) => `\`${e}\``).join(", ")}`);
    }
  }

  if (resolvedCloud.length > 0) {
    lines.push("");
    lines.push("## Cloud Providers & Metered APIs");
    for (const p of resolvedCloud.slice(0, 10)) {
      const svcs = Array.isArray(p.detectedServices) && p.detectedServices.length > 0
        ? ` (${p.detectedServices.slice(0, 5).join(", ")})`
        : "";
      const spend = typeof p.monthlySpendUsd === "number" ? ` · ~$${p.monthlySpendUsd}/mo` : "";
      const drivers =
        Array.isArray(p.detectedCostDrivers) && p.detectedCostDrivers.length > 0
          ? ` · drivers: ${p.detectedCostDrivers.slice(0, 3).join(", ")}`
          : "";
      const hint = p.pluginInstallCmd ? ` · docs: \`${p.pluginInstallCmd}\`` : "";
      lines.push(`- **${redactInline(p.name || p.id, 48)}**${svcs}${spend}${drivers}${hint}`);
    }
  }

  if (ruleFiles.length > 0) {
    lines.push("");
    lines.push("## Repo Rules & Instructions");
    for (const rf of ruleFiles.slice(0, 12)) {
      lines.push(rf.hint ? `- \`${rf.path}\` — ${rf.hint}` : `- \`${rf.path}\``);
    }
  }

  const markdown = enforceBudget(lines);
  const lineCount = markdown.endsWith("\n") ? markdown.slice(0, -1).split("\n").length : markdown.split("\n").length;
  const bytes = Buffer.byteLength(markdown, "utf8");

  return {
    markdown,
    lineCount,
    bytes,
    generatedAt,
    commands,
    topDirs: topDirs.map(({ name, fileCount }) => ({ name, fileCount })),
  };
}

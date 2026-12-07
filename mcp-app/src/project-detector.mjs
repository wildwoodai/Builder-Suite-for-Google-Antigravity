/**
 * project-detector.mjs — Automatic Project & Platform Identification Engine
 *
 * Inspects attached MCP workspace roots, user-picked local folders, or pasted
 * GitHub repository URLs to identify:
 *  - Project name, local path, GitHub remote URL & slug, git branch
 *  - Primary platform: 'macos' | 'web' | 'ios' | 'windows' | 'backend'
 *  - Detected frameworks / stack badges & plain-English evidence reasons
 *  - Existing Builder Suite / Feature Builder / Optimizer / Error Checker state
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync, execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const PLATFORMS = [
  {
    id: "macos",
    label: "macOS Desktop",
    shortLabel: "macOS",
    desc: "AppKit, SwiftUI macOS, .NET/Uno/Avalonia, Electron/Tauri, native",
  },
  {
    id: "web",
    label: "Web App",
    shortLabel: "Web",
    desc: "React, Next.js, Vue, Svelte, SPA, PWA, full-stack & edge apps",
  },
  {
    id: "ios",
    label: "iOS / iPadOS",
    shortLabel: "iOS",
    desc: "SwiftUI, UIKit, Xcode Simulator, React Native / Expo, Flutter",
  },
  {
    id: "windows",
    label: "Windows Desktop",
    shortLabel: "Windows",
    desc: "WinUI 3, WPF, WinForms, Win32/C++, .NET, Electron/Tauri Windows",
  },
  {
    id: "backend",
    label: "Backend / CLI / Linux",
    shortLabel: "Backend",
    desc: "APIs, services, CLIs, libraries, Linux apps, Rust/Python/Go/Java/C++",
  },
];

export const VALID_PLATFORM_IDS = new Set(PLATFORMS.map((p) => p.id));

function safeExists(p) {
  try {
    return Boolean(p) && fs.existsSync(p);
  } catch {
    return false;
  }
}

function safeIsDir(p) {
  try {
    return Boolean(p) && fs.existsSync(p) && fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

const MAX_SYMLINK_HOPS = 16;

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

function safeReadText(filePath, maxBytes = 65536, rootDir = null) {
  try {
    const realFile = canonicalPath(filePath);
    if (!realFile) return "";
    if (rootDir && !isInsideRoot(realFile, rootDir)) return "";
    const st = fs.lstatSync(realFile);
    if (!st.isFile()) return "";
    const len = Math.min(st.size, maxBytes);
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

function safeReadJson(filePath, rootDir = null) {
  const txt = safeReadText(filePath, 131072, rootDir);
  if (!txt) return null;
  try {
    return JSON.parse(txt);
  } catch {
    return null;
  }
}

function runQuickGit(cwd, args) {
  try {
    return execFileSync("git", ["-c", "core.fsmonitor=false", "-C", cwd, ...args], {
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

/**
 * Inspect live Git status & local branches for a directory (read-only, fast).
 */
export function inspectGitWorkspace(folderPath) {
  const resolved = folderPath ? path.resolve(String(folderPath).trim()) : "";
  if (!resolved || !safeIsDir(resolved)) {
    return { isGitRepo: false, branch: "", gitBranches: [], gitDirtyCount: 0 };
  }
  const isGitRepo =
    safeExists(path.join(resolved, ".git")) ||
    Boolean(runQuickGit(resolved, ["rev-parse", "--is-inside-work-tree"]));
  if (!isGitRepo) {
    return { isGitRepo: false, branch: "", gitBranches: [], gitDirtyCount: 0 };
  }
  const rawBranch = runQuickGit(resolved, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const branch = rawBranch && rawBranch !== "HEAD" ? rawBranch : rawBranch || "";
  const rawList = runQuickGit(resolved, [
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname:short)",
    "refs/heads",
  ]);
  const seen = new Set();
  const gitBranches = [];
  if (branch && branch !== "HEAD") {
    seen.add(branch);
    gitBranches.push(branch);
  }
  for (const line of rawList.split(/\r?\n/)) {
    const b = line.trim();
    if (!b || seen.has(b)) continue;
    seen.add(b);
    gitBranches.push(b);
    if (gitBranches.length >= 30) break;
  }
  const rawStatus = runQuickGit(resolved, ["status", "--porcelain"]);
  const gitDirtyCount = rawStatus ? rawStatus.split(/\r?\n/).filter((l) => l.trim().length > 0).length : 0;
  return { isGitRepo: true, branch, gitBranches, gitDirtyCount };
}

const GH_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const GH_REPO_RE = /^[A-Za-z0-9._-]+$/;

function buildGitHubSlug(owner, rawRepo) {
  const cleanOwner = String(owner || "");
  const repo = String(rawRepo || "").replace(/\.git$/i, "");
  if (!cleanOwner || !repo) return null;
  if (!GH_OWNER_RE.test(cleanOwner)) return null;
  if (!GH_REPO_RE.test(repo)) return null;
  if (repo === "." || repo === ".." || repo.startsWith("-")) return null;
  return {
    owner: cleanOwner,
    repo,
    slug: `${cleanOwner}/${repo}`,
    url: `https://github.com/${cleanOwner}/${repo}`,
  };
}

export function parseGitHubUrl(input) {
  const raw = String(input || "").trim();
  if (!raw || raw.includes("\0")) return null;

  let m = raw.match(
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/.*)?$/i
  );
  if (m) {
    return buildGitHubSlug(m[1], m[2]);
  }

  m = raw.match(/^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/i);
  if (m) {
    return buildGitHubSlug(m[1], m[2]);
  }

  m = raw.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (m && !raw.startsWith("/") && !raw.startsWith(".") && !raw.includes("\\")) {
    return buildGitHubSlug(m[1], m[2]);
  }

  return null;
}

export function fileUriToPath(uri) {
  if (!uri || typeof uri !== "string") return null;
  if (uri.includes("\0")) return null;
  if (!uri.startsWith("file://")) {
    return path.isAbsolute(uri) ? path.resolve(uri) : null;
  }
  try {
    const u = new URL(uri);
    if (u.protocol !== "file:") return null;
    const host = String(u.host || "").toLowerCase();
    if (host !== "" && host !== "localhost") return null;
    let p = decodeURIComponent(u.pathname);
    if (p.includes("\0")) return null;
    if (process.platform === "win32" && /^\/[A-Za-z]:/.test(p)) p = p.slice(1);
    return path.resolve(p);
  } catch {
    return null;
  }
}

/**
 * Collect up to 10 `.csproj` / `Directory.Build.props` / `Directory.Packages.props` texts
 * inside root and 1-2 levels under `src/` or `apps/` so cross-platform .NET (Uno, Avalonia,
 * MAUI, Skia Desktop, macOS, ASP.NET) is accurately distinguished from Windows-only .NET!
 */
function collectDotNetManifestText(resolved) {
  const chunks = [];
  const addIfFile = (p) => {
    const txt = safeReadText(p, 24576, resolved);
    if (txt) chunks.push(txt);
  };
  addIfFile(path.join(resolved, "Directory.Build.props"));
  addIfFile(path.join(resolved, "Directory.Packages.props"));

  const scanDir = (dir, depth) => {
    if (depth > 2 || chunks.length >= 12 || !safeIsDir(dir) || !isInsideRoot(dir, resolved)) return;
    let ents = [];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of ents) {
      if (chunks.length >= 12) break;
      if (ent.isFile() && /\.(csproj|fsproj|slnx?)$/i.test(ent.name)) {
        addIfFile(path.join(dir, ent.name));
      } else if (
        ent.isDirectory() &&
        depth < 2 &&
        !ent.name.startsWith(".") &&
        !["node_modules", "bin", "obj", "artifacts", "packages", "dist", "build"].includes(ent.name)
      ) {
        if (depth === 0 && !["src", "apps", "app", "desktop", "client", "macos", "windows", "ios"].includes(ent.name.toLowerCase())) {
          continue;
        }
        scanDir(path.join(dir, ent.name), depth + 1);
      }
    }
  };
  scanDir(resolved, 0);
  return chunks.join("\n");
}

/**
 * Shared heuristic platform scorer from file entries + manifest contents + git/naming metadata.
 */
function scorePlatformSignals({
  entries = [],
  packageJson = null,
  cargoToml = "",
  packageSwift = "",
  pyprojectToml = "",
  xcodeprojText = "",
  infoPlistText = "",
  dotnetText = "",
  readmeSnippet = "",
  qaProfile = null,
  primaryLanguage = "",
  topics = [],
  repoSlug = "",
  branchName = "",
  folderName = "",
}) {
  const names = new Set(entries.map((e) => e.toLowerCase()));
  const scores = { macos: 0, web: 0, ios: 0, windows: 0, backend: 0 };
  const frameworks = new Set();
  const reasons = [];

  // 0. Explicit Error Checker profile.json platform declaration wins immediately
  if (qaProfile && VALID_PLATFORM_IDS.has(qaProfile.platform)) {
    scores[qaProfile.platform] += 100;
    reasons.push(`Configured in .qa/master-qa-loop/profile.json (${qaProfile.platform})`);
  }

  // 0.5 Explicit repo slug / branch / folder platform cues (e.g., "app-macos", "codex/macos-port", "app-ios", "app-web")
  const identityText = `${repoSlug} ${branchName} ${folderName}`.toLowerCase();
  if (/(?:^|[-_/\s])(macos|osx|maccatalyst|mac-app|mac-port)(?:$|[-_/\s])/.test(identityText)) {
    scores.macos += 42;
    reasons.push(`Repository / branch explicitly targets macOS (${branchName || repoSlug || folderName})`);
  }
  if (/(?:^|[-_/\s])(ios|ipados|iphone|ipad)(?:$|[-_/\s])/.test(identityText)) {
    scores.ios += 42;
    reasons.push(`Repository / branch explicitly targets iOS (${branchName || repoSlug || folderName})`);
  }
  if (/(?:^|[-_/\s])(win32|winui|windows-app|windows-port)(?:$|[-_/\s])/.test(identityText)) {
    scores.windows += 42;
    reasons.push(`Repository / branch explicitly targets Windows (${branchName || repoSlug || folderName})`);
  }
  if (/(?:^|[-_/\s])(web|webapp|website|frontend|pwa|nextjs)(?:$|[-_/\s])/.test(identityText)) {
    scores.web += 28;
  }

  // 1. Apple native platforms (Xcode, SwiftPM, Info.plist, Podfile)
  const hasXcodeProj = entries.some((e) => /\.(xcodeproj|xcworkspace)$/i.test(e));
  const hasSwiftPkg = names.has("package.swift");
  const hasPodfile = names.has("podfile");
  const hasMacosDir = names.has("macos");
  const hasIosDir = names.has("ios");

  if (hasXcodeProj || hasSwiftPkg) {
    if (hasXcodeProj) frameworks.add("Xcode");
    if (hasSwiftPkg) frameworks.add("Swift");

    const combinedApple = `${packageSwift}\n${xcodeprojText}\n${infoPlistText}`;
    const mentionsIos =
      /\.iOS\(|IPHONEOS_DEPLOYMENT_TARGET|UIKit|UIScene|UIApplication|SDKROOT\s*=\s*iphoneos/i.test(
        combinedApple
      ) || hasPodfile;
    const mentionsMacos =
      /\.macOS\(|MACOSX_DEPLOYMENT_TARGET|AppKit|NSApplication|NSWindow|SDKROOT\s*=\s*macosx/i.test(
        combinedApple
      );
    if (/SwiftUI/i.test(combinedApple)) frameworks.add("SwiftUI");
    if (/AppKit|NSApplication|NSWindow/i.test(combinedApple)) frameworks.add("AppKit");
    if (/UIKit|UIApplication/i.test(combinedApple)) frameworks.add("UIKit");
    if (/Metal|MTKView/i.test(combinedApple)) frameworks.add("Metal");

    if (mentionsMacos && !mentionsIos) {
      scores.macos += 45;
      reasons.push("Detected macOS Swift/Xcode target");
    } else if (mentionsIos && !mentionsMacos) {
      scores.ios += 45;
      reasons.push("Detected iOS Swift/Xcode target");
    } else if (mentionsMacos && mentionsIos) {
      scores.macos += 35;
      scores.ios += 30;
      reasons.push("Detected multi-platform Apple (macOS + iOS) target");
    } else if (hasXcodeProj) {
      scores.macos += 26;
      scores.ios += 24;
      reasons.push("Found Xcode project workspace");
    } else if (hasSwiftPkg) {
      scores.macos += 18;
      scores.backend += 16;
      reasons.push("Found Swift Package.swift manifest");
    }
  }

  // 2. .NET / C# / Uno / Avalonia / MAUI / WinUI / WPF (NEVER blindly assume Windows!)
  const hasDotNet =
    entries.some((e) => /\.(slnx?|csproj|fsproj|vcxproj|wapproj)$/i.test(e)) ||
    names.has("directory.build.props") ||
    names.has("global.json");

  if (hasDotNet) {
    frameworks.add(".NET");
    const hasUno = /Uno\.Sdk|Uno\.WinUI|UnoFeatures/i.test(dotnetText);
    const hasAvalonia = /Avalonia/i.test(dotnetText);
    const hasMaui = /UseMaui|Microsoft\.Maui/i.test(dotnetText);
    const hasSkiaDesktop = /net\d+\.\d+-desktop|SkiaSharp|Desktop\.slnx?/i.test(dotnetText) || entries.some((e) => /\.desktop\.slnx?$/i.test(e));
    const hasMacTfm = /net\d+\.\d+-macos|net\d+\.\d+-maccatalyst|osx-arm64|osx-x64|Mac packaging/i.test(dotnetText);
    const hasIosTfm = /net\d+\.\d+-ios/i.test(dotnetText);
    const hasWebTfm = /net\d+\.\d+-browserwasm|Microsoft\.NET\.Sdk\.Web|Blazor/i.test(dotnetText);
    const hasWinTfm = /net\d+\.\d+-windows|UseWPF|UseWindowsForms|Microsoft\.WindowsAppSDK/i.test(dotnetText);

    if (hasUno) frameworks.add("Uno Platform");
    if (hasAvalonia) frameworks.add("Avalonia");
    if (hasMaui) frameworks.add(".NET MAUI");
    if (hasSkiaDesktop) frameworks.add("Skia Desktop");

    const isCrossPlatformDesktop = hasUno || hasAvalonia || hasMaui || hasSkiaDesktop || hasMacTfm;

    if (hasMacTfm) {
      scores.macos += 36;
      reasons.push("Detected .NET macOS / desktop packaging configuration");
    }
    if (isCrossPlatformDesktop) {
      if (process.platform === "darwin") {
        scores.macos += 34;
        reasons.push("Cross-platform .NET desktop project (targeting macOS on this host)");
      } else if (process.platform === "win32") {
        scores.windows += 34;
        reasons.push("Cross-platform .NET desktop project (targeting Windows on this host)");
      } else {
        scores.backend += 34;
        reasons.push("Cross-platform .NET desktop project (targeting Linux on this host)");
      }
      if (hasWinTfm) {
        scores.windows += 14;
      }
    } else if (hasWinTfm) {
      frameworks.add("WinUI / WPF");
      scores.windows += 42;
      reasons.push("Detected Windows-targeted .NET desktop project");
    } else if (hasIosTfm) {
      scores.ios += 36;
      reasons.push("Detected .NET iOS target framework");
    } else if (hasWebTfm) {
      frameworks.add("ASP.NET / Blazor");
      scores.web += 30;
      reasons.push("Detected .NET web / Blazor project");
    } else {
      scores.backend += 24;
      reasons.push("Detected .NET project");
    }
  }

  if (names.has("appxmanifest.xml") || names.has("package.appxmanifest")) {
    frameworks.add("MSIX / WinUI 3");
    scores.windows += 36;
    reasons.push("Found MSIX Package.appxmanifest");
  }

  // 3. JavaScript / TypeScript ecosystem (package.json)
  if (packageJson && typeof packageJson === "object") {
    const deps = {
      ...(packageJson.dependencies || {}),
      ...(packageJson.devDependencies || {}),
      ...(packageJson.peerDependencies || {}),
    };
    const depNames = Object.keys(deps);
    const hasDep = (d) => depNames.includes(d);

    if (hasDep("electron") || hasDep("electron-builder") || hasDep("electron-vite")) {
      frameworks.add("Electron");
      if (process.platform === "win32") scores.windows += 36;
      else if (process.platform === "darwin") scores.macos += 36;
      else scores.backend += 36;
      reasons.push("Detected Electron desktop application in package.json");
    }
    if (hasDep("@tauri-apps/api") || hasDep("@tauri-apps/cli") || names.has("src-tauri")) {
      frameworks.add("Tauri");
      if (process.platform === "win32") scores.windows += 36;
      else if (process.platform === "darwin") scores.macos += 36;
      else scores.backend += 36;
      reasons.push("Detected Tauri desktop application");
    }
    if (hasDep("react-native") || hasDep("expo")) {
      frameworks.add(hasDep("expo") ? "Expo" : "React Native");
      scores.ios += 42;
      reasons.push("Detected React Native / Expo mobile app");
    }
    if (hasDep("next")) {
      frameworks.add("Next.js");
      scores.web += 42;
      reasons.push("Detected Next.js web application");
    }
    if (hasDep("react") || hasDep("react-dom")) {
      frameworks.add("React");
      scores.web += 28;
    }
    if (hasDep("vite")) {
      frameworks.add("Vite");
      scores.web += 22;
    }
    if (hasDep("vue") || hasDep("nuxt")) {
      frameworks.add(hasDep("nuxt") ? "Nuxt" : "Vue");
      scores.web += 35;
      reasons.push("Detected Vue / Nuxt web app");
    }
    if (hasDep("svelte") || hasDep("@sveltejs/kit")) {
      frameworks.add("Svelte");
      scores.web += 35;
      reasons.push("Detected Svelte web app");
    }
    if (hasDep("astro")) {
      frameworks.add("Astro");
      scores.web += 35;
      reasons.push("Detected Astro web app");
    }
    if (hasDep("wrangler") || names.has("wrangler.toml") || names.has("wrangler.jsonc")) {
      frameworks.add("Cloudflare Workers");
      scores.web += 24;
      scores.backend += 20;
      reasons.push("Detected Cloudflare Workers configuration");
    }
    if (hasDep("@modelcontextprotocol/sdk") || hasDep("@modelcontextprotocol/ext-apps")) {
      frameworks.add("MCP / Antigravity Plugin");
      scores.backend += 22;
      if (hasDep("@modelcontextprotocol/ext-apps")) scores.web += 16;
      reasons.push("Detected Model Context Protocol server/app");
    }
    if (hasDep("express") || hasDep("fastify") || hasDep("hono") || hasDep("@nestjs/core")) {
      frameworks.add("Node.js API");
      scores.backend += 28;
      reasons.push("Detected Node.js backend framework");
    }
    if (scores.web > 0 && !reasons.some((r) => /web|next|vite|react|vue|svelte|astro|cloudflare/i.test(r))) {
      reasons.push("Detected web frontend dependencies in package.json");
    }
  }

  // Web config files
  if (
    names.has("index.html") ||
    names.has("next.config.js") ||
    names.has("next.config.mjs") ||
    names.has("next.config.ts") ||
    names.has("vite.config.ts") ||
    names.has("vite.config.js") ||
    names.has("svelte.config.js")
  ) {
    scores.web += 20;
    if (!reasons.some((r) => /web|next|vite|react|vue|svelte/i.test(r))) {
      reasons.push("Found web frontend entry/config files");
    }
  }

  // Flutter
  if (names.has("pubspec.yaml")) {
    frameworks.add("Flutter");
    if (hasIosDir) scores.ios += 30;
    if (hasMacosDir) scores.macos += 26;
    if (names.has("web")) scores.web += 20;
    if (!hasIosDir && !hasMacosDir) scores.ios += 24;
    reasons.push("Found Flutter pubspec.yaml");
  }

  // Rust / Python / Go / C++ / Java / Ruby / PHP / Elixir
  if (names.has("cargo.toml")) {
    frameworks.add("Rust");
    if (/cocoa|objc2/i.test(cargoToml)) {
      scores.macos += 32;
      reasons.push("Detected Rust macOS UI crate in Cargo.toml");
    } else if (/windows-rs|winapi|windows\s*=/i.test(cargoToml)) {
      scores.windows += 32;
      reasons.push("Detected Rust Windows API crate in Cargo.toml");
    } else if (/tauri|eframe|egui|iced|gtk/i.test(cargoToml)) {
      if (process.platform === "win32") scores.windows += 28;
      else if (process.platform === "darwin") scores.macos += 28;
      else scores.backend += 28;
      reasons.push("Detected cross-platform Rust desktop UI crate in Cargo.toml");
    } else {
      scores.backend += 32;
      reasons.push("Detected Rust project (Cargo.toml)");
    }
  }
  if (names.has("pyproject.toml") || names.has("requirements.txt") || names.has("setup.py")) {
    frameworks.add("Python");
    scores.backend += 28;
    if (/fastapi|django|flask/i.test(pyprojectToml)) {
      frameworks.add("Python Web/API");
      scores.web += 12;
    }
    reasons.push("Detected Python project");
  }
  if (names.has("go.mod")) {
    frameworks.add("Go");
    scores.backend += 30;
    reasons.push("Detected Go module (go.mod)");
  }
  if (names.has("pom.xml") || names.has("build.gradle") || names.has("build.gradle.kts")) {
    frameworks.add(names.has("build.gradle.kts") ? "Kotlin / Gradle" : "Java / JVM");
    scores.backend += 26;
    reasons.push("Detected Java / Kotlin Gradle or Maven project");
  }
  if (names.has("gemfile")) {
    frameworks.add("Ruby");
    scores.backend += 24;
    reasons.push("Detected Ruby project (Gemfile)");
  }
  if (names.has("composer.json")) {
    frameworks.add("PHP");
    scores.backend += 24;
    reasons.push("Detected PHP project (composer.json)");
  }
  if (names.has("mix.exs")) {
    frameworks.add("Elixir");
    scores.backend += 26;
    reasons.push("Detected Elixir project (mix.exs)");
  }
  if (names.has("cmakelists.txt")) {
    frameworks.add("C / C++");
    scores.backend += 22;
    reasons.push("Detected CMake C/C++ project");
  }
  if (names.has("plugin.json") && names.has("mcp_config.json")) {
    frameworks.add("Antigravity Plugin");
    scores.web += 12;
    scores.backend += 16;
  }

  // README / AGENTS gentle top-of-doc cues (tie-breaker for cross-platform ports)
  if (readmeSnippet) {
    const head = readmeSnippet.slice(0, 1800).toLowerCase();
    if (/\bmacos\s+(app|desktop|port|client|application)\b|\bnative\s+macos\b/.test(head)) {
      scores.macos += 16;
    }
    if (/\bios\s+(app|client|application)\b|\biphone\s+app\b/.test(head)) {
      scores.ios += 16;
    }
    if (/\bweb\s+(app|application|suite|platform|dashboard)\b/.test(head)) {
      scores.web += 12;
    }
  }

  // GitHub metadata hints
  const lang = String(primaryLanguage || "").toLowerCase();
  if (lang === "swift") {
    frameworks.add("Swift");
    scores.macos += 18;
    scores.ios += 16;
  } else if (["typescript", "javascript", "html", "css", "vue", "svelte"].includes(lang)) {
    scores.web += 14;
  } else if (lang === "c#") {
    frameworks.add("C#");
    if (process.platform === "darwin" && /mac/i.test(identityText)) scores.macos += 18;
    else scores.backend += 10;
  } else if (["rust", "go", "python", "c++", "c"].includes(lang)) {
    scores.backend += 14;
  }

  const topicSet = new Set((topics || []).map((t) => String(t).toLowerCase()));
  if (topicSet.has("macos") || topicSet.has("appkit") || topicSet.has("mac")) scores.macos += 24;
  if (topicSet.has("ios") || topicSet.has("ipados") || topicSet.has("swiftui-ios")) scores.ios += 24;
  if (topicSet.has("windows") || topicSet.has("winui") || topicSet.has("wpf")) scores.windows += 24;
  if (topicSet.has("web") || topicSet.has("webapp") || topicSet.has("nextjs") || topicSet.has("react")) scores.web += 20;
  if (topicSet.has("cli") || topicSet.has("backend") || topicSet.has("api")) scores.backend += 18;

  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [bestPlatform, bestScore] = ranked[0];
  const secondScore = ranked[1]?.[1] || 0;

  let platform = bestScore > 0 ? bestPlatform : "web";
  let confidence = "low";
  if (bestScore >= 38 && bestScore - secondScore >= 10) {
    confidence = "high";
  } else if (bestScore >= 18) {
    confidence = "medium";
  } else if (bestScore === 0) {
    platform = "web";
    confidence = "low";
    reasons.push("No platform manifest found yet — please confirm the target platform below");
  }

  return {
    platform,
    confidence,
    scores,
    frameworks: [...frameworks].slice(0, 6),
    reasons: reasons.slice(0, 4),
  };
}

/**
 * Detect project & platform from a local directory on disk.
 */
export function inspectLocalFolder(folderPath) {
  const resolved = path.resolve(String(folderPath || "").trim());
  if (!safeIsDir(resolved)) {
    throw new Error(`Folder does not exist or is not a directory: ${resolved}`);
  }

  let entries = [];
  try {
    entries = fs.readdirSync(resolved);
  } catch {
    entries = [];
  }

  const qaProfile = safeReadJson(path.join(resolved, ".qa", "master-qa-loop", "profile.json"), resolved);
  let packageJson = safeReadJson(path.join(resolved, "package.json"), resolved);
  if (!packageJson) {
    for (const sub of ["web", "app", "client", "frontend", "apps/web", "mcp-app"]) {
      const candidate = safeReadJson(path.join(resolved, sub, "package.json"), resolved);
      if (candidate) {
        packageJson = candidate;
        break;
      }
    }
  }
  const cargoToml = safeReadText(path.join(resolved, "Cargo.toml"), 16384, resolved);
  const packageSwift = safeReadText(path.join(resolved, "Package.swift"), 16384, resolved);
  const pyprojectToml = safeReadText(path.join(resolved, "pyproject.toml"), 16384, resolved);
  const dotnetText = collectDotNetManifestText(resolved);
  const readmeSnippet =
    safeReadText(path.join(resolved, "README.md"), 2048, resolved) +
    "\n" +
    safeReadText(path.join(resolved, "AGENTS.md"), 2048, resolved);

  let xcodeprojText = "";
  const xcodeDir = entries.find((e) => /\.xcodeproj$/i.test(e));
  if (xcodeDir) {
    xcodeprojText = safeReadText(path.join(resolved, xcodeDir, "project.pbxproj"), 65536, resolved);
  }
  let infoPlistText = safeReadText(path.join(resolved, "Info.plist"), 16384, resolved);
  if (!infoPlistText) {
    for (const sub of ["Sources", "App", path.basename(resolved)]) {
      const candidate = path.join(resolved, sub, "Info.plist");
      if (safeExists(candidate)) {
        infoPlistText = safeReadText(candidate, 16384, resolved);
        break;
      }
    }
  }

  const subEntries = [...entries];
  for (const sub of ["apps", "packages", "web", "app", "client", "frontend", "macos", "ios", "windows"]) {
    const subPath = path.join(resolved, sub);
    if (safeIsDir(subPath) && isInsideRoot(subPath, resolved)) {
      try {
        for (const child of fs.readdirSync(subPath).slice(0, 20)) subEntries.push(child);
      } catch {
        // ignore
      }
    }
  }

  const gitMeta = inspectGitWorkspace(resolved);
  const isGitRepo = gitMeta.isGitRepo;
  const remoteOrigin = isGitRepo ? runQuickGit(resolved, ["remote", "get-url", "origin"]) : "";
  const branch = gitMeta.branch;
  const parsedRemote = parseGitHubUrl(remoteOrigin);

  const scored = scorePlatformSignals({
    entries: subEntries,
    packageJson,
    cargoToml,
    packageSwift,
    pyprojectToml,
    xcodeprojText,
    infoPlistText,
    dotnetText,
    readmeSnippet,
    qaProfile,
    repoSlug: parsedRemote?.slug || "",
    branchName: branch,
    folderName: path.basename(resolved),
  });

  let projectName = "";
  if (qaProfile?.app) projectName = String(qaProfile.app);
  else if (packageJson?.displayName) projectName = String(packageJson.displayName);
  else if (packageJson?.name && !String(packageJson.name).startsWith("@")) projectName = String(packageJson.name);
  else if (parsedRemote?.repo) projectName = parsedRemote.repo;
  else projectName = path.basename(resolved);

  return {
    detected: true,
    sourceType: "folder",
    projectName,
    localPath: resolved,
    githubUrl: parsedRemote?.url || "",
    githubSlug: parsedRemote?.slug || "",
    isGitRepo,
    branch: branch || "",
    gitBranches: gitMeta.gitBranches,
    gitDirtyCount: gitMeta.gitDirtyCount,
    platform: scored.platform,
    platformLabel: PLATFORMS.find((p) => p.id === scored.platform)?.label || scored.platform,
    confidence: scored.confidence,
    frameworks: scored.frameworks,
    reasons: scored.reasons,
    existingArtifacts: {
      hasErrorCheckerConfig: safeIsDir(path.join(resolved, ".qa", "master-qa-loop")),
      hasOptimizerDir: safeIsDir(path.join(resolved, ".duodiscover")),
    },
    detectedAt: new Date().toISOString(),
  };
}

export async function inspectGitHubRepo(rawInput, attachedRoots = []) {
  const parsed = parseGitHubUrl(rawInput);
  if (!parsed) {
    throw new Error(
      `Could not parse GitHub repository "${rawInput}". Paste a URL like https://github.com/owner/repo or owner/repo.`
    );
  }

  for (const rootPath of attachedRoots || []) {
    if (!safeIsDir(rootPath)) continue;
    const remote = runQuickGit(rootPath, ["remote", "get-url", "origin"]);
    const remoteParsed = parseGitHubUrl(remote);
    if (remoteParsed && remoteParsed.slug.toLowerCase() === parsed.slug.toLowerCase()) {
      return { ...inspectLocalFolder(rootPath), matchedFromGitHub: true };
    }
  }

  let repoMeta = null;
  let rootEntries = [];
  let packageJson = null;

  try {
    const { stdout } = await execFileAsync(
      "gh",
      [
        "repo",
        "view",
        "--json",
        "name,nameWithOwner,description,url,primaryLanguage,repositoryTopics,isPrivate,defaultBranchRef",
        "--",
        parsed.slug,
      ],
      { timeout: 4000, encoding: "utf8" }
    );
    repoMeta = JSON.parse(stdout);
  } catch {
    repoMeta = null;
  }

  try {
    const { stdout } = await execFileAsync("gh", ["api", `repos/${parsed.slug}/contents`], {
      timeout: 4000,
      encoding: "utf8",
    });
    const items = JSON.parse(stdout);
    if (Array.isArray(items)) rootEntries = items.map((i) => String(i?.name || "")).filter(Boolean);
  } catch {
    if (!repoMeta) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 3500);
        const resp = await fetch(`https://api.github.com/repos/${parsed.slug}`, {
          headers: { Accept: "application/vnd.github+json", "User-Agent": "builder-suite-antigravity" },
          signal: ctrl.signal,
        });
        clearTimeout(t);
        if (resp.ok) {
          const data = await resp.json();
          repoMeta = {
            name: data.name,
            nameWithOwner: data.full_name,
            description: data.description,
            url: data.html_url,
            primaryLanguage: data.language ? { name: data.language } : null,
            repositoryTopics: (data.topics || []).map((name) => ({ name })),
            isPrivate: Boolean(data.private),
            defaultBranchRef: data.default_branch ? { name: data.default_branch } : null,
          };
        }
      } catch {
        // offline fallback
      }
    }
    if (!rootEntries.length) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 3500);
        const resp = await fetch(`https://api.github.com/repos/${parsed.slug}/contents`, {
          headers: { Accept: "application/vnd.github+json", "User-Agent": "builder-suite-antigravity" },
          signal: ctrl.signal,
        });
        clearTimeout(t);
        if (resp.ok) {
          const items = await resp.json();
          if (Array.isArray(items)) rootEntries = items.map((i) => String(i?.name || "")).filter(Boolean);
        }
      } catch {
        // ignore
      }
    }
  }

  if (rootEntries.some((n) => n.toLowerCase() === "package.json")) {
    try {
      const { stdout } = await execFileAsync(
        "gh",
        ["api", `repos/${parsed.slug}/contents/package.json`, "--jq", ".content"],
        { timeout: 3500, encoding: "utf8" }
      );
      const b64 = stdout.replace(/\s+/g, "");
      if (b64) packageJson = JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
    } catch {
      // ignore
    }
  }

  const topics = Array.isArray(repoMeta?.repositoryTopics)
    ? repoMeta.repositoryTopics.map((t) => (typeof t === "string" ? t : t?.name || "")).filter(Boolean)
    : [];
  const primaryLanguage = repoMeta?.primaryLanguage?.name || "";

  const scored = scorePlatformSignals({
    entries: rootEntries,
    packageJson,
    primaryLanguage,
    topics,
    repoSlug: repoMeta?.nameWithOwner || parsed.slug,
    branchName: repoMeta?.defaultBranchRef?.name || "",
    readmeSnippet: repoMeta?.description || "",
  });

  const reasons = [...scored.reasons];
  if (primaryLanguage && !reasons.some((r) => r.includes(primaryLanguage))) {
    reasons.unshift(`GitHub primary language: ${primaryLanguage}`);
  }
  if (!repoMeta && !rootEntries.length) {
    reasons.unshift("Parsed GitHub repository URL (remote metadata unavailable offline — confirm platform below)");
  }

  return {
    detected: true,
    sourceType: "github",
    projectName: repoMeta?.name || parsed.repo,
    localPath: "",
    githubUrl: repoMeta?.url || parsed.url,
    githubSlug: repoMeta?.nameWithOwner || parsed.slug,
    description: repoMeta?.description || "",
    isGitRepo: true,
    branch: repoMeta?.defaultBranchRef?.name || "main",
    gitBranches: [repoMeta?.defaultBranchRef?.name || "main"],
    gitDirtyCount: 0,
    isPrivate: Boolean(repoMeta?.isPrivate),
    platform: scored.platform,
    platformLabel: PLATFORMS.find((p) => p.id === scored.platform)?.label || scored.platform,
    confidence: scored.confidence,
    frameworks: scored.frameworks,
    reasons: reasons.slice(0, 4),
    existingArtifacts: { hasErrorCheckerConfig: false, hasOptimizerDir: false },
    detectedAt: new Date().toISOString(),
  };
}

export async function pickFolderNative() {
  if (process.platform === "darwin") {
    try {
      const { stdout } = await execFileAsync(
        "osascript",
        ["-e", 'POSIX path of (choose folder with prompt "Select project folder for Builder Suite")'],
        { timeout: 120000, encoding: "utf8" }
      );
      const chosen = stdout.trim().replace(/\/+$/, "") || "/";
      return { ok: true, cancelled: false, path: chosen };
    } catch (err) {
      const msg = String(err?.stderr || err?.message || "");
      if (msg.includes("-128") || /cancel/i.test(msg)) return { ok: false, cancelled: true, path: "" };
      return {
        ok: false,
        cancelled: false,
        unsupported: true,
        reason: "Native macOS folder dialog unavailable in this session — paste or type your folder path below.",
      };
    }
  }

  if (process.platform === "win32") {
    try {
      const ps = [
        "Add-Type -AssemblyName System.Windows.Forms;",
        "$d = New-Object System.Windows.Forms.FolderBrowserDialog;",
        "$d.Description = 'Select project folder for Builder Suite';",
        "if ($d.ShowDialog() -eq 'OK') { Write-Output $d.SelectedPath }",
      ].join(" ");
      const { stdout } = await execFileAsync("powershell", ["-NoProfile", "-STA", "-Command", ps], {
        timeout: 120000,
        encoding: "utf8",
      });
      const chosen = stdout.trim();
      if (!chosen) return { ok: false, cancelled: true, path: "" };
      return { ok: true, cancelled: false, path: chosen };
    } catch {
      return {
        ok: false,
        cancelled: false,
        unsupported: true,
        reason: "Native Windows folder dialog unavailable — paste or type your folder path below.",
      };
    }
  }

  for (const [bin, args] of [
    ["zenity", ["--file-selection", "--directory", "--title=Select project folder for Builder Suite"]],
    ["kdialog", ["--getexistingdirectory", process.env.HOME || "/"]],
  ]) {
    try {
      const { stdout } = await execFileAsync(bin, args, { timeout: 120000, encoding: "utf8" });
      const chosen = stdout.trim();
      if (!chosen) return { ok: false, cancelled: true, path: "" };
      return { ok: true, cancelled: false, path: chosen };
    } catch (err) {
      if (err && err.code === 1) return { ok: false, cancelled: true, path: "" };
    }
  }

  return {
    ok: false,
    cancelled: false,
    unsupported: true,
    reason: "No native GUI folder picker found — paste or type your project folder path below.",
  };
}

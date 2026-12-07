/**
 * suite-state.mjs — Unified State & Engine Bridge for Builder Suite for Google Antigravity
 *
 * Manages:
 *  1. Project & Platform Detection / Confirmation (`project.json`)
 *  2. Tool Selection & Pipeline Scope (`workflow.json`: Feature Builder -> Optimizer -> Error Checker)
 *  3. Live Progress Activity Stream (`activity.json`)
 *  4. Feature Builder Engine Bridge (`engines/feature-builder/adherence-ledger.mjs`)
 *  5. Optimizer Engine Bridge (`engines/optimizer/pm_server.py` + `dd_campaign.py`)
 *  6. Error Checker Engine Bridge (`engines/error-checker/scripts/dashboard/state.mjs`)
 *  7. Full-Suite Anonymized Demo Seeder ("Kestrel Studio (Demo)")
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  PLATFORMS,
  VALID_PLATFORM_IDS,
  inspectLocalFolder,
  inspectGitHubRepo,
  inspectGitWorkspace,
  parseGitHubUrl,
} from "./project-detector.mjs";
import { exportOptimizerReportPdf } from "./pdf-exporter.mjs";

export const REQUIRED_OPTIMIZER_MODEL = "Gemini 4 Neon";

const IMAGE_MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
};
const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_PREVIEW_BYTES = 256 * 1024;

export function utcNow() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

let cachedPythonCmd = null;
function resolvePythonCommand() {
  if (cachedPythonCmd) return cachedPythonCmd;
  const candidates =
    process.platform === "win32"
      ? [
          { bin: "python", prefix: [] },
          { bin: "py", prefix: ["-3"] },
          { bin: "python3", prefix: [] },
        ]
      : [
          { bin: "python3", prefix: [] },
          { bin: "python", prefix: [] },
        ];
  for (const cand of candidates) {
    try {
      execFileSync(cand.bin, [...cand.prefix, "--version"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 3000,
      });
      cachedPythonCmd = cand;
      return cand;
    } catch {
      // try next candidate
    }
  }
  return candidates[0];
}

function readJson(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

function slugify(str) {
  const s = String(str || "item")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
  return s || "item";
}

function isDir(p) {
  try {
    return Boolean(p) && fs.existsSync(p) && fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isFile(p) {
  try {
    return Boolean(p) && fs.existsSync(p) && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function sha16(str) {
  return crypto.createHash("sha256").update(str).digest("hex").slice(0, 16);
}

/**
 * Exact Gemini 4 Neon Ultra 5x / 20x Budget Estimator (matches dd_campaign.py).
 */
export function estimateNeonBudget(wallHours, fleetSize = 4, cacheHitRate = 0.85, overheadMultiplier = 1.15) {
  const hours = Math.max(0.05, Number(wallHours || 0));
  const fleet = Math.max(1, Number(fleetSize || 4));
  const effAgentHours = hours * fleet * overheadMultiplier;

  const outM = effAgentHours * 0.1375;
  const totalInM = effAgentHours * (0.425 + 8.084);
  const uncachedInM = totalInM * (1.0 - cacheHitRate);
  const cachedInM = totalInM * cacheHitRate;

  const apiUsd = uncachedInM * 3.0 + cachedInM * 0.15 + outM * 15.0;
  const u5Nom = (apiUsd / 350.0) * 100.0;
  const u20Nom = (apiUsd / 1400.0) * 100.0;

  return {
    model: REQUIRED_OPTIMIZER_MODEL,
    total_wall_hours: Number(hours.toFixed(2)),
    fleet_size: fleet,
    effective_agent_hours: Number(effAgentHours.toFixed(2)),
    assumed_cache_hit_rate: cacheHitRate,
    estimated_api_equivalent_usd: Number(apiUsd.toFixed(2)),
    ultra_5x_weekly_pct: {
      nominal: Number(u5Nom.toFixed(1)),
      range_low: Number((u5Nom / 1.2).toFixed(1)),
      range_high: Number((u5Nom * 1.167).toFixed(1)),
      exceeds_weekly_limit: u5Nom > 100.0,
    },
    ultra_20x_weekly_pct: {
      nominal: Number(u20Nom.toFixed(1)),
      range_low: Number((u20Nom / 1.2).toFixed(1)),
      range_high: Number((u20Nom * 1.167).toFixed(1)),
      exceeds_weekly_limit: u20Nom > 100.0,
    },
  };
}

export function estimateSelectionTotals(projects, assemblyAddon) {
  let totalHours = 0;
  let totalUsd = 0;
  const perProject = {};

  for (const p of projects || []) {
    const hrs = Number(p.hours || 1.0);
    const flt = Number(p.fleet_size || 4);
    const est = estimateNeonBudget(hrs, flt);
    perProject[p.id] = est;
    totalHours += hrs;
    totalUsd += est.estimated_api_equivalent_usd;
  }

  let asmEst = null;
  if (assemblyAddon && assemblyAddon.enabled) {
    const hrs = Number(assemblyAddon.hours || 2.5);
    const flt = Number(assemblyAddon.fleet_size || 2);
    asmEst = estimateNeonBudget(hrs, flt);
    totalHours += hrs;
    totalUsd += asmEst.estimated_api_equivalent_usd;
  }

  const u5Nom = (totalUsd / 350.0) * 100.0;
  const u20Nom = (totalUsd / 1400.0) * 100.0;

  return {
    model: REQUIRED_OPTIMIZER_MODEL,
    total_wall_hours: Number(totalHours.toFixed(2)),
    estimated_api_equivalent_usd: Number(totalUsd.toFixed(2)),
    ultra_5x_weekly_pct: {
      nominal: Number(u5Nom.toFixed(1)),
      range_low: Number((u5Nom / 1.2).toFixed(1)),
      range_high: Number((u5Nom * 1.167).toFixed(1)),
    },
    ultra_20x_weekly_pct: {
      nominal: Number(u20Nom.toFixed(1)),
      range_low: Number((u20Nom / 1.2).toFixed(1)),
      range_high: Number((u20Nom * 1.167).toFixed(1)),
    },
    per_project: perProject,
    assembly_addon: asmEst,
  };
}

/**
 * Pure Node zero-dependency RGB PNG generator for anonymized Before/After demo mockups.
 */
function makeDemoMockupPng(filePath, isAfter) {
  const w = 520;
  const h = 250;
  const buf = Buffer.alloc(w * h * 3);
  const fill = (x0, y0, x1, y1, r, g, b) => {
    for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) {
      const row = y * w * 3;
      for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) {
        const i = row + x * 3;
        buf[i] = r;
        buf[i + 1] = g;
        buf[i + 2] = b;
      }
    }
  };
  fill(0, 0, w, h, 5, 17, 34);
  fill(14, 14, w - 14, h - 14, 247, 250, 254);
  fill(14, 14, 114, h - 14, 10, 27, 54);
  for (let i = 0; i < 4; i++) {
    fill(26, 36 + i * 26, 100, 50 + i * 26, i === 0 ? 31 : 30, i === 0 ? 86 : 52, i === 0 ? 152 : 84);
  }
  if (!isAfter) {
    fill(126, 24, w - 24, 104, 254, 242, 242);
    fill(126, 24, w - 24, 26, 185, 28, 28);
    fill(126, 102, w - 24, 104, 185, 28, 28);
    for (const bx of [140, 200, 260, 320]) {
      fill(bx, 52, bx + 48, 76, 31, 86, 152);
    }
    fill(126, 116, w - 24, h - 24, 255, 255, 255);
    fill(140, 130, w - 38, h - 38, 241, 245, 250);
  } else {
    fill(126, 24, w - 24, 60, 236, 253, 245);
    fill(126, 24, w - 24, 26, 4, 120, 87);
    fill(126, 58, w - 24, 60, 4, 120, 87);
    fill(138, 34, 214, 50, 226, 234, 243);
    for (const bx of [284, 338, 392, 446]) {
      fill(bx, 30, bx + 42, 54, bx === 446 ? 21 : 31, bx === 446 ? 61 : 86, bx === 446 ? 114 : 152);
    }
    fill(126, 72, w - 24, h - 24, 255, 255, 255);
    fill(140, 86, 304, h - 38, 241, 245, 250);
    fill(316, 86, w - 38, h - 38, 241, 245, 250);
  }

  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    buf.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  }
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (data) => {
    let c = 0xffffffff;
    for (let i = 0; i < data.length; i++) c = crcTable[(c ^ data[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (tag, data) => {
    const tagBuf = Buffer.from(tag, "ascii");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([tagBuf, data])), 0);
    return Buffer.concat([len, tagBuf, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, png);
}

/**
 * Dynamically load Feature Builder & Error Checker engine modules from PLUGIN_ROOT
 * so `import.meta.url` inside `engines/error-checker/scripts/` always points to the true scripts folder!
 */
export async function loadEngines(pluginRoot) {
  const fbLedgerUrl = pathToFileURL(
    path.join(pluginRoot, "engines", "feature-builder", "adherence-ledger.mjs")
  ).href;
  const ecStateUrl = pathToFileURL(
    path.join(pluginRoot, "engines", "error-checker", "scripts", "dashboard", "state.mjs")
  ).href;
  const ecDemoUrl = pathToFileURL(
    path.join(pluginRoot, "engines", "error-checker", "scripts", "dashboard", "demo-fixture.mjs")
  ).href;
  const ecProjectUrl = pathToFileURL(
    path.join(pluginRoot, "engines", "error-checker", "scripts", "gate", "project.mjs")
  ).href;

  const [fbLedger, ecState, ecDemo, ecProject] = await Promise.all([
    import(fbLedgerUrl),
    import(ecStateUrl),
    import(ecDemoUrl),
    import(ecProjectUrl),
  ]);

  return {
    fbLedger,
    ecState,
    ecDemo,
    ecProject,
    optimizerScriptsDir: path.join(pluginRoot, "engines", "optimizer"),
    errorCheckerScriptsDir: path.join(pluginRoot, "engines", "error-checker", "scripts"),
  };
}

export class BuilderSuiteManager {
  constructor({ pluginRoot, dataDir, engines }) {
    this.pluginRoot = path.resolve(pluginRoot);
    this.dataDir = path.resolve(dataDir);
    this.engines = engines;

    this.projectFile = path.join(this.dataDir, "project.json");
    this.workflowFile = path.join(this.dataDir, "workflow.json");
    this.recentProjectsFile = path.join(this.dataDir, "recent-projects.json");
    this.projectsDir = path.join(this.dataDir, "projects");
    this.activityFile = path.join(this.dataDir, "activity.json");
    this.activitiesDir = path.join(this.dataDir, "activities");
    this.agentNoteFile = path.join(this.dataDir, "agent-note.json");

    // Feature Builder storage
    this.fbContractsDir = path.join(this.dataDir, "feature-builder", "contracts");
    this.fbIndexFile = path.join(this.dataDir, "feature-builder", "index.json");

    // Optimizer storage
    this.optRegistryFile = path.join(this.dataDir, "optimizer", "campaigns.json");
    this.optPmServerPy = path.join(engines.optimizerScriptsDir, "pm_server.py");
    this.optDdCampaignPy = path.join(engines.optimizerScriptsDir, "dd_campaign.py");

    // Error Checker storage & cache
    this.ecRegistryFile = path.join(this.dataDir, "error-checker", "sessions.json");
    this.ecDemoRoot = path.join(this.dataDir, "demo", "kestrel-studio-qa");
    this.ecBuildIdCache = engines.ecState.createBuildIdCache();
    this.ecActiveTarget = null;
    this.ecLastRegistry = null;
    this.ecLastRegistryByProject = new Map();
    this._gitMetaCache = new Map();

    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.projectsDir, { recursive: true });
  }

  projectDirForScope(projectPathOrName) {
    return path.join(this.projectsDir, this.projectScopeKey(projectPathOrName));
  }

  getLiveGitMetadata(folderPath) {
    if (!folderPath || !isDir(folderPath)) return null;
    const key = path.resolve(folderPath);
    const now = Date.now();
    const cached = this._gitMetaCache.get(key);
    if (cached && now - cached.ts < 5000) return cached.meta;
    const meta = inspectGitWorkspace(key);
    this._gitMetaCache.set(key, { ts: now, meta });
    return meta;
  }

  readRecentProjects() {
    const raw = readJson(this.recentProjectsFile, null);
    if (Array.isArray(raw)) return raw.slice(0, 10);
    const legacy = readJson(this.projectFile, null);
    return Array.isArray(legacy?.recentProjects) ? legacy.recentProjects.slice(0, 10) : [];
  }

  recordRecentProject(next) {
    if (!next || (!next.localPath && !next.githubUrl)) return this.readRecentProjects();
    const key = next.localPath || next.githubUrl;
    const prev = this.readRecentProjects();
    const updated = [
      {
        projectName: next.projectName || path.basename(key),
        sourceType: next.sourceType || (next.localPath ? "folder" : "github"),
        localPath: next.localPath || "",
        githubUrl: next.githubUrl || "",
        githubSlug: next.githubSlug || "",
        platform: VALID_PLATFORM_IDS.has(next.platform) ? next.platform : "web",
        updatedAt: utcNow(),
      },
      ...prev.filter((r) => (r.localPath || r.githubUrl) !== key),
    ].slice(0, 10);
    writeJsonAtomic(this.recentProjectsFile, updated);
    return updated;
  }

  _normalizeProjectRecord(raw, recentProjects = null) {
    const recent = recentProjects || this.readRecentProjects();
    if (!raw) {
      return {
        detected: false,
        confirmed: false,
        sourceType: "none",
        projectName: "",
        localPath: "",
        githubUrl: "",
        githubSlug: "",
        isGitRepo: false,
        branch: "",
        gitBranches: [],
        gitDirtyCount: 0,
        platform: "web",
        platformLabel: "Web App",
        confidence: "low",
        frameworks: [],
        reasons: [],
        existingArtifacts: { hasErrorCheckerConfig: false, hasOptimizerDir: false },
        recentProjects: recent,
        confirmedAt: null,
        updatedAt: null,
      };
    }
    return {
      detected: Boolean(raw.detected),
      confirmed: Boolean(raw.confirmed),
      sourceType: raw.sourceType || "none",
      projectName: raw.projectName || "",
      localPath: raw.localPath || "",
      githubUrl: raw.githubUrl || "",
      githubSlug: raw.githubSlug || "",
      isGitRepo: Boolean(raw.isGitRepo || raw.branch),
      branch: raw.branch || "",
      gitBranches: Array.isArray(raw.gitBranches) ? raw.gitBranches.map(String).filter(Boolean) : raw.branch ? [String(raw.branch)] : [],
      gitDirtyCount: Number.isFinite(Number(raw.gitDirtyCount)) ? Math.max(0, Number(raw.gitDirtyCount)) : 0,
      platform: VALID_PLATFORM_IDS.has(raw.platform) ? raw.platform : "web",
      platformLabel: PLATFORMS.find((p) => p.id === raw.platform)?.label || raw.platform || "Web App",
      confidence: raw.confidence || "medium",
      frameworks: Array.isArray(raw.frameworks) ? raw.frameworks : [],
      reasons: Array.isArray(raw.reasons) ? raw.reasons : [],
      existingArtifacts: raw.existingArtifacts || { hasErrorCheckerConfig: false, hasOptimizerDir: false },
      recentProjects: recent.length > 0 ? recent : Array.isArray(raw.recentProjects) ? raw.recentProjects.slice(0, 10) : [],
      confirmedAt: raw.confirmedAt || null,
      updatedAt: raw.updatedAt || null,
    };
  }

  // ==========================================================================
  // 1. PROJECT & PLATFORM STATE (Screen 1 — Scoped Per Project!)
  // ==========================================================================
  readProjectState(projectScope = null) {
    const recent = this.readRecentProjects();
    const cleanScope = projectScope && String(projectScope).trim() ? String(projectScope).trim() : "";
    if (cleanScope) {
      const key = this.projectScopeKey(cleanScope);
      const scoped = readJson(path.join(this.projectsDir, key, "project.json"), null);
      if (scoped) return this._normalizeProjectRecord(scoped, recent);

      // Migrate from legacy global project.json ONLY if it belongs to this exact project
      const legacy = readJson(this.projectFile, null);
      if (legacy) {
        const legacyScope = legacy.localPath || legacy.githubSlug || legacy.githubUrl || legacy.projectName || "";
        if (legacyScope && this.projectScopeKey(legacyScope) === key) {
          return this._normalizeProjectRecord(legacy, recent);
        }
      }

      // If this scope is an existing local workspace directory, auto-inspect it cleanly without touching other projects
      if (isDir(cleanScope)) {
        const info = inspectLocalFolder(cleanScope);
        return this._normalizeProjectRecord({ ...info, confirmed: false, confirmedAt: null }, recent);
      }

      // Check recentProjects list for a known GitHub/folder stub
      const fromRecent = recent.find((r) => {
        const rk = r.localPath || r.githubUrl || r.githubSlug || "";
        return rk && this.projectScopeKey(rk) === key;
      });
      if (fromRecent) {
        return this._normalizeProjectRecord(
          { ...fromRecent, detected: true, confirmed: false, confirmedAt: null },
          recent
        );
      }
      return this._normalizeProjectRecord(null, recent);
    }

    const raw = readJson(this.projectFile, null);
    return this._normalizeProjectRecord(raw, recent);
  }

  saveProjectState(next, { addToRecent = false, updateLastActive = true } = {}) {
    const scopeId = next.localPath || next.githubSlug || next.githubUrl || next.projectName || "";
    const prev = scopeId ? this.readProjectState(scopeId) : this.readProjectState();
    const recent = addToRecent ? this.recordRecentProject({ ...prev, ...next }) : this.readRecentProjects();
    const merged = {
      ...prev,
      ...next,
      platformLabel: PLATFORMS.find((p) => p.id === (next.platform || prev.platform))?.label || next.platform || prev.platform,
      recentProjects: recent,
      updatedAt: utcNow(),
    };
    const finalScope = merged.localPath || merged.githubSlug || merged.githubUrl || merged.projectName || "";
    if (finalScope) {
      const scopedFile = path.join(this.projectDirForScope(finalScope), "project.json");
      writeJsonAtomic(scopedFile, merged);
    }
    if (updateLastActive) {
      writeJsonAtomic(this.projectFile, merged);
    }
    return merged;
  }

  /**
   * Auto-detect project from explicit inputs OR attached MCP workspace roots (isolated per-project!).
   */
  async detectProject({
    folderPath,
    githubUrl,
    attachedRoots = [],
    preserveConfirmed = true,
    autoConfirm = false,
  } = {}) {
    // 1. Explicit folder override
    if (folderPath && String(folderPath).trim()) {
      const resolvedFolder = path.resolve(String(folderPath).trim());
      const existing = this.readProjectState(resolvedFolder);
      const info = inspectLocalFolder(resolvedFolder);
      const sameProject = Boolean(existing.localPath && path.resolve(existing.localPath) === path.resolve(info.localPath));
      const nextConfirmed = Boolean(autoConfirm || (sameProject && preserveConfirmed && existing.confirmed));
      return this.saveProjectState(
        {
          ...info,
          confirmed: nextConfirmed,
          confirmedAt: nextConfirmed ? existing.confirmedAt || utcNow() : null,
        },
        { addToRecent: true, updateLastActive: true }
      );
    }

    // 2. Explicit GitHub URL override
    if (githubUrl && String(githubUrl).trim()) {
      const info = await inspectGitHubRepo(githubUrl, attachedRoots);
      const existing = this.readProjectState(info.localPath || info.githubSlug || info.githubUrl);
      const sameProject = Boolean(
        existing.githubSlug &&
          info.githubSlug &&
          existing.githubSlug.toLowerCase() === info.githubSlug.toLowerCase()
      );
      const nextConfirmed = Boolean(autoConfirm || (sameProject && preserveConfirmed && existing.confirmed));
      return this.saveProjectState(
        {
          ...info,
          confirmed: nextConfirmed,
          confirmedAt: nextConfirmed ? existing.confirmedAt || utcNow() : null,
        },
        { addToRecent: true, updateLastActive: true }
      );
    }

    // 3. Attached MCP conversation workspace root ALWAYS takes precedence over some OTHER thread's global project.json!
    const validRoots = (attachedRoots || []).filter((r) => isDir(r));
    if (validRoots.length > 0) {
      const primaryRoot = path.resolve(validRoots[0]);
      const existingForRoot = this.readProjectState(primaryRoot);
      const sameProject = Boolean(
        existingForRoot.localPath && path.resolve(existingForRoot.localPath) === primaryRoot
      );
      if (preserveConfirmed && sameProject && existingForRoot.confirmed) {
        return existingForRoot;
      }
      const info = inspectLocalFolder(primaryRoot);
      const nextConfirmed = Boolean(autoConfirm || (sameProject && existingForRoot.confirmed));
      return this.saveProjectState(
        {
          ...info,
          confirmed: nextConfirmed,
          confirmedAt: nextConfirmed ? existingForRoot.confirmedAt || utcNow() : null,
        },
        { addToRecent: true, updateLastActive: true }
      );
    }

    // 4. No roots attached and no explicit path (Global Sidebar) — preserve last-active project
    const existing = this.readProjectState();
    if (autoConfirm && existing.detected && !existing.confirmed && (existing.localPath || existing.githubUrl)) {
      return this.saveProjectState({
        ...existing,
        confirmed: true,
        confirmedAt: existing.confirmedAt || utcNow(),
      });
    }
    return existing;
  }

  confirmProject({ projectName, sourceType, localPath, githubUrl, platform }) {
    const parsedGh = githubUrl ? parseGitHubUrl(githubUrl) : null;
    const cleanLocal = localPath && String(localPath).trim() ? path.resolve(String(localPath).trim()) : "";
    const targetScope = cleanLocal || (parsedGh ? parsedGh.slug || parsedGh.url : "") || "";
    const prev = targetScope ? this.readProjectState(targetScope) : this.readProjectState();
    const resolvedPlatform = VALID_PLATFORM_IDS.has(platform) ? platform : prev.platform || "web";
    const resolvedSource =
      sourceType || (cleanLocal ? "folder" : parsedGh ? "github" : prev.sourceType || "folder");
    const cleanName =
      String(projectName || "").trim() ||
      prev.projectName ||
      (parsedGh ? parsedGh.repo : cleanLocal ? path.basename(cleanLocal) : "Untitled Project");

    if (!cleanLocal && !parsedGh && resolvedSource !== "demo") {
      throw new Error("Please select a local project folder or paste a GitHub repository URL before confirming.");
    }

    return this.saveProjectState(
      {
        detected: true,
        confirmed: true,
        confirmedAt: utcNow(),
        sourceType: resolvedSource,
        projectName: cleanName,
        localPath: cleanLocal,
        githubUrl: parsedGh ? parsedGh.url : prev.githubUrl || "",
        githubSlug: parsedGh ? parsedGh.slug : prev.githubSlug || "",
        platform: resolvedPlatform,
      },
      { addToRecent: resolvedSource !== "demo", updateLastActive: true }
    );
  }

  // ==========================================================================
  // 2. WORKFLOW & TOOL SELECTION STATE (Screen 2 — Scoped Per Project!)
  // ==========================================================================
  _workflowFileForScope(projectScope = null) {
    const scope =
      projectScope && String(projectScope).trim()
        ? String(projectScope).trim()
        : (() => {
            const p = this.readProjectState();
            return p.localPath || p.githubSlug || p.githubUrl || p.projectName || "";
          })();
    if (!scope) return this.workflowFile;
    return path.join(this.projectDirForScope(scope), "workflow.json");
  }

  readWorkflowState(projectScope = null) {
    const cleanScope = projectScope && String(projectScope).trim() ? String(projectScope).trim() : "";
    let raw = null;
    if (cleanScope) {
      const key = this.projectScopeKey(cleanScope);
      raw = readJson(path.join(this.projectDirForScope(cleanScope), "workflow.json"), null);
      if (!raw) {
        // Only read legacy global workflow.json if it explicitly carries THIS project's key
        // (or is a true pre-upgrade file with no projectKey whose legacy project.json matches THIS project)
        const legacyWf = readJson(this.workflowFile, null);
        if (legacyWf) {
          if (legacyWf.projectKey) {
            if (legacyWf.projectKey === key) raw = legacyWf;
          } else {
            const legacyProj = readJson(this.projectFile, null);
            const legacyScope =
              legacyProj?.localPath || legacyProj?.githubSlug || legacyProj?.githubUrl || legacyProj?.projectName || "";
            if (legacyScope && this.projectScopeKey(legacyScope) === key) {
              raw = legacyWf;
            }
          }
        }
      }
    } else {
      const p = this.readProjectState();
      const scope = p.localPath || p.githubSlug || p.githubUrl || p.projectName || "";
      raw = (scope ? readJson(path.join(this.projectDirForScope(scope), "workflow.json"), null) : null) || readJson(this.workflowFile, null);
    }

    const tools = {
      featureBuilder: raw?.tools?.featureBuilder !== undefined ? Boolean(raw.tools.featureBuilder) : true,
      optimizer: raw?.tools?.optimizer !== undefined ? Boolean(raw.tools.optimizer) : false,
      errorChecker: raw?.tools?.errorChecker !== undefined ? Boolean(raw.tools.errorChecker) : true,
    };
    const order = [];
    if (tools.featureBuilder) order.push("feature-builder");
    if (tools.optimizer) order.push("optimizer");
    if (tools.errorChecker) order.push("error-checker");

    return {
      confirmed: Boolean(raw?.confirmed),
      confirmedAt: raw?.confirmedAt || null,
      tools,
      order,
      optimizerScope: raw?.optimizerScope === "entire-app" ? "entire-app" : "task-area",
      errorCheckerScope: raw?.errorCheckerScope === "entire-app" ? "entire-app" : "task-area",
      errorCheckerMode: ["loop", "check", "baseline"].includes(raw?.errorCheckerMode)
        ? raw.errorCheckerMode
        : "loop",
      taskBrief: String(raw?.taskBrief || ""),
      customFocusArea: String(raw?.customFocusArea || ""),
      branchStrategy: ["new", "current", "existing"].includes(raw?.branchStrategy) ? raw.branchStrategy : "new",
      targetBranch: String(raw?.targetBranch || ""),
      currentBranch: String(raw?.currentBranch || ""),
      orchestrationMode: ["swarm-teamwork", "swarm", "teamwork", "single"].includes(raw?.orchestrationMode)
        ? raw.orchestrationMode
        : "swarm-teamwork",
      assessmentDecision: raw?.assessmentDecision === "reuse" || raw?.assessmentDecision === "fresh" ? raw.assessmentDecision : null,
      activeStage: raw?.activeStage || order[0] || "feature-builder",
      stageStatus: raw?.stageStatus || {
        "feature-builder": "idle",
        optimizer: "idle",
        "error-checker": "idle",
      },
      updatedAt: raw?.updatedAt || null,
    };
  }

  saveWorkflowState(next, projectScope = null) {
    const prev = this.readWorkflowState(projectScope);
    const tools = {
      featureBuilder: Boolean(next.tools?.featureBuilder ?? prev.tools.featureBuilder),
      optimizer: Boolean(next.tools?.optimizer ?? prev.tools.optimizer),
      errorChecker: Boolean(next.tools?.errorChecker ?? prev.tools.errorChecker),
    };
    const order = [];
    if (tools.featureBuilder) order.push("feature-builder");
    if (tools.optimizer) order.push("optimizer");
    if (tools.errorChecker) order.push("error-checker");

    const effScope =
      projectScope && String(projectScope).trim()
        ? String(projectScope).trim()
        : (() => {
            const p = this.readProjectState();
            return p.localPath || p.githubSlug || p.githubUrl || p.projectName || "";
          })();
    const merged = {
      ...prev,
      ...next,
      projectKey: effScope ? this.projectScopeKey(effScope) : prev.projectKey || undefined,
      tools,
      order,
      optimizerScope:
        (next.optimizerScope || prev.optimizerScope) === "entire-app" ? "entire-app" : "task-area",
      errorCheckerScope:
        (next.errorCheckerScope || prev.errorCheckerScope) === "entire-app" ? "entire-app" : "task-area",
      errorCheckerMode: ["loop", "check", "baseline"].includes(next.errorCheckerMode || prev.errorCheckerMode)
        ? next.errorCheckerMode || prev.errorCheckerMode
        : "loop",
      branchStrategy: ["new", "current", "existing"].includes(next.branchStrategy || prev.branchStrategy)
        ? next.branchStrategy || prev.branchStrategy
        : "new",
      targetBranch: next.targetBranch !== undefined ? String(next.targetBranch || "").trim() : prev.targetBranch || "",
      currentBranch: next.currentBranch !== undefined ? String(next.currentBranch || "").trim() : prev.currentBranch || "",
      orchestrationMode: ["swarm-teamwork", "swarm", "teamwork", "single"].includes(
        next.orchestrationMode || prev.orchestrationMode
      )
        ? next.orchestrationMode || prev.orchestrationMode
        : "swarm-teamwork",
      assessmentDecision:
        next.assessmentDecision !== undefined
          ? next.assessmentDecision === "reuse" || next.assessmentDecision === "fresh"
            ? next.assessmentDecision
            : null
          : prev.assessmentDecision || null,
      updatedAt: utcNow(),
    };
    const scopedFile = this._workflowFileForScope(projectScope);
    writeJsonAtomic(scopedFile, merged);
    if (scopedFile !== this.workflowFile) {
      writeJsonAtomic(this.workflowFile, merged);
    }
    return merged;
  }

  confirmWorkflow({
    featureBuilder,
    optimizer,
    errorChecker,
    optimizerScope,
    errorCheckerScope,
    errorCheckerMode,
    taskBrief,
    customFocusArea,
    branchStrategy,
    targetBranch,
    orchestrationMode,
    assessmentDecision,
    projectPath,
  }) {
    const tools = {
      featureBuilder: Boolean(featureBuilder),
      optimizer: Boolean(optimizer),
      errorChecker: Boolean(errorChecker),
    };
    if (!tools.featureBuilder && !tools.optimizer && !tools.errorChecker) {
      throw new Error("Select at least one tool (Feature Builder, Optimizer, or Error Checker) to begin.");
    }
    const order = [];
    if (tools.featureBuilder) order.push("feature-builder");
    if (tools.optimizer) order.push("optimizer");
    if (tools.errorChecker) order.push("error-checker");

    // Normalize scopes: when Feature Builder is OFF and customFocusArea is blank, default to entire-app unless explicitly scoped
    const effOptScope =
      optimizerScope === "entire-app" || optimizerScope === "task-area"
        ? optimizerScope
        : tools.featureBuilder
          ? "task-area"
          : "entire-app";
    const effEcScope =
      errorCheckerScope === "entire-app" || errorCheckerScope === "task-area"
        ? errorCheckerScope
        : tools.featureBuilder || tools.optimizer
          ? "task-area"
          : "entire-app";

    const proj = this.readProjectState(projectPath || null);
    const scopeTarget = projectPath || proj.localPath || proj.githubSlug || proj.projectName || null;
    const liveGit = proj.localPath && proj.sourceType !== "demo" ? this.getLiveGitMetadata(proj.localPath) : null;
    const currentBranch = liveGit?.branch || proj.branch || "";
    const readOnlyOnly = !tools.featureBuilder && !tools.optimizer && tools.errorChecker && (errorCheckerMode || "loop") === "check";
    const resolvedBranchStrategy = ["new", "current", "existing"].includes(branchStrategy)
      ? branchStrategy
      : readOnlyOnly
        ? "current"
        : "new";
    const cleanTargetBranch =
      resolvedBranchStrategy === "current"
        ? currentBranch
        : String(targetBranch || "").trim() || (resolvedBranchStrategy === "new" ? "builder-suite/work" : currentBranch);

    const resolvedOrchestrationMode = ["swarm-teamwork", "swarm", "teamwork", "single"].includes(orchestrationMode)
      ? orchestrationMode
      : "swarm-teamwork";

    const saved = this.saveWorkflowState(
      {
        confirmed: true,
        confirmedAt: utcNow(),
        tools,
        order,
        optimizerScope: effOptScope,
        errorCheckerScope: effEcScope,
        errorCheckerMode: errorCheckerMode || "loop",
        taskBrief: String(taskBrief || "").trim(),
        customFocusArea: String(customFocusArea || "").trim(),
        branchStrategy: resolvedBranchStrategy,
        targetBranch: cleanTargetBranch,
        currentBranch,
        orchestrationMode: resolvedOrchestrationMode,
        assessmentDecision: assessmentDecision === "reuse" ? "reuse" : "fresh",
        activeStage: order[0],
        stageStatus: {
          "feature-builder": tools.featureBuilder ? "active" : "disabled",
          optimizer: tools.optimizer ? (order[0] === "optimizer" ? "active" : "queued") : "disabled",
          "error-checker": tools.errorChecker ? (order[0] === "error-checker" ? "active" : "queued") : "disabled",
        },
      },
      scopeTarget
    );

    const firstTool = order[0];
    const firstLabel =
      firstTool === "feature-builder"
        ? "1. Feature Builder"
        : firstTool === "optimizer"
          ? "2. Optimizer"
          : "3. Error Checker";
    const firstStepDetail =
      firstTool === "optimizer"
        ? `Platform: ${proj.platformLabel}. Starting Phase 00A full codebase survey → Phase 00B mandatory deep external research before proposing targets.`
        : `Platform: ${proj.platformLabel}. Live status, checks, and evidence will stream into this pane automatically once the agent begins.`;
    this.writeActivity({
      projectPath: scopeTarget || undefined,
      tool: firstTool,
      kind: "launching",
      title: `Starting ${firstLabel} on ${proj.projectName || "your project"}…`,
      step:
        firstTool === "optimizer"
          ? `Workflow confirmed — starting Phase 00A codebase study & Phase 00B deep research…`
          : `Workflow confirmed — sending start plan to your Antigravity thread…`,
      detail: firstStepDetail,
      etaText: "Starting now",
      percent: 12,
      startedAt: utcNow(),
      steps: [
        { label: `Confirmed ${proj.projectName || "project"} (${proj.platformLabel})`, status: "done" },
        { label: `Selected ${firstLabel}`, status: "done" },
        { label: `Running ${firstLabel} in conversation thread…`, status: "active" },
      ],
    });

    return saved;
  }

  // ==========================================================================
  // 3. UNIFIED LIVE ACTIVITY STREAM & PERSISTENT AGENT BRIEF (SCOPED PER-PROJECT!)
  // ==========================================================================
  projectScopeKey(projectPathOrName) {
    const raw = String(projectPathOrName || "").trim();
    if (!raw) {
      const p = this.readProjectState();
      const fallback = p.localPath || p.githubSlug || p.projectName || "default";
      return sha16(path.resolve(fallback).toLowerCase());
    }
    const norm = raw.includes("/") || raw.includes("\\") ? path.resolve(raw).toLowerCase() : raw.toLowerCase();
    return sha16(norm);
  }

  activityFileForProject(projectPathOrName) {
    return path.join(this.activitiesDir, `${this.projectScopeKey(projectPathOrName)}.json`);
  }

  readRawActivity(projectPathOrName = null) {
    const scoped = readJson(this.activityFileForProject(projectPathOrName), null);
    if (scoped) return scoped;
    // Fallback to legacy global activity.json ONLY if it explicitly matches this project (prevents cross-thread bleed!)
    const legacy = readJson(this.activityFile, null);
    if (!legacy) return null;
    if (projectPathOrName && legacy.projectKey && legacy.projectKey !== this.projectScopeKey(projectPathOrName)) {
      return null;
    }
    if (projectPathOrName && !legacy.projectKey) {
      // Unscoped legacy record from another thread: ignore if its text/platform clearly belongs to a different project
      const p = this.readProjectState();
      if (p.platform === "web" && /60fps|ScreenCaptureKit|AppKit|Metal|SwiftPM|XCUITest/i.test(`${legacy.title || ""} ${legacy.step || ""} ${legacy.detail || ""}`)) {
        return null;
      }
    }
    return legacy;
  }

  readActivity(projectPathOrName = null) {
    const act = this.readRawActivity(projectPathOrName);
    if (!act || !act.active) return null;
    const ts = Date.parse(act.updatedAt || act.startedAt || "");
    if (!Number.isNaN(ts) && Date.now() - ts > 25 * 60 * 1000) return null;
    return act;
  }

  readLastCompletedActivity(projectPathOrName = null) {
    const act = this.readRawActivity(projectPathOrName);
    if (!act || act.active || !act.done) return null;
    return act;
  }

  saveAgentNote({ note, tool, projectPath }) {
    const proj = this.readProjectState();
    const key = this.projectScopeKey(projectPath || proj.localPath || proj.projectName);
    const record = {
      note: String(note || "").trim(),
      tool: tool || undefined,
      projectKey: key,
      projectName: projectPath ? path.basename(projectPath) : proj.projectName || undefined,
      updatedAt: utcNow(),
    };
    const all = readJson(this.agentNoteFile, { byProject: {} });
    const byProject = all?.byProject && typeof all.byProject === "object" ? all.byProject : {};
    byProject[key] = record;
    writeJsonAtomic(this.agentNoteFile, { latestKey: key, byProject });
    return record;
  }

  readAgentNote(projectPathOrName = null) {
    const raw = readJson(this.agentNoteFile, null);
    if (!raw) return null;
    const key = this.projectScopeKey(projectPathOrName);
    if (raw.byProject && raw.byProject[key]?.note) return raw.byProject[key];
    if (raw.note && (!raw.projectKey || raw.projectKey === key)) return raw;
    return null;
  }

  writeActivity(patch) {
    const scopeTarget = patch.projectPath || null;
    const key = this.projectScopeKey(scopeTarget);
    const prev = this.readActivity(scopeTarget) || {};
    const next = {
      active: true,
      done: false,
      projectKey: key,
      projectPath: scopeTarget || prev.projectPath || this.readProjectState().localPath || "",
      tool: patch.tool || prev.tool || "suite",
      kind: patch.kind || prev.kind || "working",
      title: patch.title || prev.title || "Builder Suite is working…",
      step: patch.step || prev.step || "Inspecting project…",
      detail: patch.detail || prev.detail || "",
      etaText: patch.etaText || prev.etaText || "",
      percent:
        typeof patch.percent === "number"
          ? Math.max(0, Math.min(100, Math.round(patch.percent)))
          : (prev.percent ?? 15),
      verdict: patch.verdict || prev.verdict || undefined,
      completedItems: Array.isArray(patch.completedItems) ? patch.completedItems : prev.completedItems || [],
      recommendations: Array.isArray(patch.recommendations) ? patch.recommendations : prev.recommendations || [],
      nextSteps: Array.isArray(patch.nextSteps) ? patch.nextSteps : prev.nextSteps || [],
      steps: Array.isArray(patch.steps) ? patch.steps : prev.steps || [],
      startedAt: patch.startedAt || prev.startedAt || utcNow(),
      updatedAt: utcNow(),
    };
    writeJsonAtomic(this.activityFileForProject(scopeTarget), next);
    writeJsonAtomic(this.activityFile, next);
    return next;
  }

  completeActivity(patch = {}) {
    const scopeTarget = patch.projectPath || null;
    const key = this.projectScopeKey(scopeTarget);
    const prev = this.readRawActivity(scopeTarget) || {};
    const doneSteps = Array.isArray(patch.steps)
      ? patch.steps
      : Array.isArray(prev.steps)
        ? prev.steps.map((s) => ({ ...s, status: "done" }))
        : [];
    const next = {
      active: false,
      done: true,
      projectKey: key,
      projectPath: scopeTarget || prev.projectPath || this.readProjectState().localPath || "",
      tool: patch.tool || prev.tool || "suite",
      kind: patch.kind || "completed",
      title: patch.title || prev.title || "Run Complete",
      step: patch.step || "Finished",
      detail: patch.detail || prev.detail || "",
      etaText: "",
      percent: 100,
      verdict: patch.verdict || "completed",
      completedItems: Array.isArray(patch.completedItems) ? patch.completedItems : [],
      recommendations: Array.isArray(patch.recommendations) ? patch.recommendations : [],
      nextSteps: Array.isArray(patch.nextSteps) ? patch.nextSteps : [],
      steps: doneSteps,
      startedAt: prev.startedAt || utcNow(),
      updatedAt: utcNow(),
      completedAt: utcNow(),
    };
    writeJsonAtomic(this.activityFileForProject(scopeTarget), next);
    writeJsonAtomic(this.activityFile, next);
    return next;
  }

  clearActivity(projectPathOrName = null) {
    const cleared = { active: false, done: false, projectKey: this.projectScopeKey(projectPathOrName), clearedAt: utcNow() };
    writeJsonAtomic(this.activityFileForProject(projectPathOrName), cleared);
    writeJsonAtomic(this.activityFile, cleared);
  }

  // ==========================================================================
  // 4. FEATURE BUILDER ENGINE (formerly Task Adherence)
  // ==========================================================================
  fbReadIndex() {
    fs.mkdirSync(this.fbContractsDir, { recursive: true });
    const parsed = readJson(this.fbIndexFile, { version: 1, activeContractId: null, contracts: [] });
    const list = Array.isArray(parsed?.contracts)
      ? parsed.contracts.filter((c) => c && c.id && c.filePath && isFile(c.filePath))
      : [];
    const active = list.some((c) => c.id === parsed?.activeContractId)
      ? parsed.activeContractId
      : list[0]?.id || null;
    return { version: 1, activeContractId: active, contracts: list };
  }

  fbWriteIndex(index) {
    fs.mkdirSync(this.fbContractsDir, { recursive: true });
    writeJsonAtomic(this.fbIndexFile, {
      version: 1,
      activeContractId: index.activeContractId || null,
      contracts: index.contracts || [],
    });
  }

  fbUpsertContract(filePath, { id, setActive = true, projectScope = null } = {}) {
    const resolved = path.resolve(filePath);
    const ledger = this.engines.fbLedger.loadLedger(resolved);
    const idx = this.fbReadIndex();
    const projScope =
      projectScope && String(projectScope).trim()
        ? String(projectScope).trim()
        : (() => {
            const p = this.readProjectState();
            return p.localPath || p.githubSlug || p.projectName || "";
          })();
    const projKey = projScope ? this.projectScopeKey(projScope) : null;
    let entry = idx.contracts.find((c) => path.resolve(c.filePath) === resolved);
    if (!entry) {
      const baseId = id || `${slugify(ledger.title)}-${crypto.randomBytes(2).toString("hex")}`;
      entry = {
        id: baseId,
        filePath: resolved,
        title: ledger.title,
        target: ledger.target,
        projectKey: projKey,
        projectPath: projScope || "",
        updatedAt: ledger.updatedAt,
      };
      idx.contracts.unshift(entry);
    } else {
      entry.title = ledger.title;
      entry.target = ledger.target;
      if (projKey) {
        entry.projectKey = projKey;
        entry.projectPath = projScope || entry.projectPath || "";
      }
      entry.updatedAt = ledger.updatedAt;
      idx.contracts = [entry, ...idx.contracts.filter((c) => c.id !== entry.id)];
    }
    if (setActive) {
      idx.activeContractId = entry.id;
      if (projScope) {
        writeJsonAtomic(path.join(this.projectDirForScope(projScope), "feature-builder.json"), {
          activeContractId: entry.id,
          updatedAt: utcNow(),
        });
      }
    }
    this.fbWriteIndex(idx);
    return entry;
  }

  fbResolveContract({ contractId, contractPath, projectScope = null } = {}) {
    if (contractPath && String(contractPath).trim()) {
      const resolved = path.resolve(String(contractPath).trim());
      if (isFile(resolved)) return this.fbUpsertContract(resolved, { setActive: true, projectScope });
      throw new Error(`Feature Builder contract not found at ${resolved}`);
    }
    const idx = this.fbReadIndex();
    if (contractId && String(contractId).trim()) {
      const found = idx.contracts.find((c) => c.id === String(contractId).trim());
      if (!found) throw new Error(`Feature Builder contract "${contractId}" not found.`);
      return found;
    }
    if (projectScope && String(projectScope).trim()) {
      const scopeStr = String(projectScope).trim();
      const key = this.projectScopeKey(scopeStr);
      const scoped = readJson(path.join(this.projectDirForScope(scopeStr), "feature-builder.json"), null);
      if (scoped?.activeContractId) {
        const hit = idx.contracts.find((c) => c.id === scoped.activeContractId);
        if (hit) return hit;
      }
      const normRoot = isDir(scopeStr) ? path.resolve(scopeStr).toLowerCase() : "";
      const matching = idx.contracts.find(
        (c) =>
          (c.projectKey && c.projectKey === key) ||
          (normRoot && c.filePath && path.resolve(c.filePath).toLowerCase().startsWith(normRoot))
      );
      return matching || null;
    }
    if (idx.activeContractId) {
      const active = idx.contracts.find((c) => c.id === idx.activeContractId);
      if (active) return active;
    }
    return idx.contracts[0] || null;
  }

  fbBuildState(activeEntry = null, projectScope = null) {
    const entry = activeEntry || this.fbResolveContract({ projectScope });
    const idx = this.fbReadIndex();
    const scopeKey = projectScope && String(projectScope).trim() ? this.projectScopeKey(projectScope) : null;
    const filteredList = scopeKey
      ? idx.contracts.filter(
          (c) =>
            c.id === entry?.id ||
            (c.projectKey && c.projectKey === scopeKey) ||
            (isDir(projectScope) && c.filePath && path.resolve(c.filePath).toLowerCase().startsWith(path.resolve(projectScope).toLowerCase()))
        )
      : idx.contracts;
    const contracts = filteredList.map((c) => {
      try {
        const l = this.engines.fbLedger.loadLedger(c.filePath);
        const ev = this.engines.fbLedger.evaluateGates(l);
        return {
          id: c.id,
          filePath: c.filePath,
          title: l.title,
          target: l.target,
          passedReqs: ev.passedReqs,
          totalReqs: ev.totalReqs,
          gatesPassed: ev.gatesPassed,
          totalGates: ev.totalGates,
          passed: ev.passed,
          updatedAt: l.updatedAt,
        };
      } catch {
        return {
          id: c.id,
          filePath: c.filePath,
          title: c.title,
          target: c.target,
          passedReqs: 0,
          totalReqs: 0,
          gatesPassed: 0,
          totalGates: 6,
          passed: false,
          updatedAt: c.updatedAt,
        };
      }
    });

    if (!entry || !isFile(entry.filePath)) {
      return {
        hasContract: false,
        activeContractId: null,
        contractPath: null,
        contracts,
        ledger: null,
        evaluation: null,
        phase: 1,
        markdown: "",
        touchedFiles: [],
      };
    }

    const ledger = this.engines.fbLedger.loadLedger(entry.filePath);
    const evaluation = this.engines.fbLedger.evaluateGates(ledger);
    const phase = this.engines.fbLedger.computePhase(ledger, evaluation);
    const markdown = this.engines.fbLedger.renderMarkdown(ledger, evaluation);

    const touchedSet = new Set();
    for (const req of ledger.requirements || []) {
      for (const f of req.touchedFiles || []) touchedSet.add(f);
    }

    return {
      hasContract: true,
      activeContractId: entry.id,
      contractPath: entry.filePath,
      contracts,
      ledger,
      evaluation,
      phase,
      markdown,
      touchedFiles: [...touchedSet],
    };
  }

  fbCollectAllowedImages(ledger) {
    const allowed = new Set();
    const add = (p) => {
      if (typeof p === "string" && p.trim()) allowed.add(path.resolve(p.trim()));
    };
    for (const s of ledger?.baseline?.screenshots || []) add(s);
    for (const r of ledger?.requirements || []) {
      for (const s of r.beforeScreenshots || []) add(s);
      for (const s of r.afterScreenshots || []) add(s);
      for (const h of r.history || []) {
        for (const s of h.afterScreenshots || []) add(s);
      }
    }
    for (const reg of ledger?.regressions || []) {
      for (const s of reg.screenshots || []) add(s);
      for (const h of reg.history || []) {
        for (const s of h.screenshots || []) add(s);
      }
    }
    return allowed;
  }

  fbReadScreenshot({ contractId, imagePath }) {
    const entry = this.fbResolveContract({ contractId });
    if (!entry) throw new Error("No active Feature Builder contract.");
    const ledger = this.engines.fbLedger.loadLedger(entry.filePath);
    const allowed = this.fbCollectAllowedImages(ledger);
    const resolvedImg = path.resolve(imagePath);
    if (!allowed.has(resolvedImg)) {
      throw new Error("Forbidden: image path is not registered in this Feature Builder contract.");
    }
    if (!isFile(resolvedImg)) throw new Error("Screenshot file not found on disk.");
    const stat = fs.statSync(resolvedImg);
    if (stat.size === 0 || stat.size > MAX_SCREENSHOT_BYTES) {
      throw new Error("Screenshot file is empty or exceeds 8 MiB limit.");
    }
    const ext = path.extname(resolvedImg).toLowerCase();
    const mimeType = IMAGE_MIME[ext] || "image/png";
    const dataUri = `data:${mimeType};base64,${fs.readFileSync(resolvedImg).toString("base64")}`;
    return {
      imagePath: resolvedImg,
      filename: path.basename(resolvedImg),
      mimeType,
      dataUri,
    };
  }

  // ==========================================================================
  // 5. OPTIMIZER ENGINE (Scoped Per-Project + Auto-Discovery + Alias Safe)
  // ==========================================================================
  optReadRegistry(projectScope = null) {
    const globalReg = readJson(this.optRegistryFile, { activeCampaignDir: "", recentCampaigns: [] });
    const globalRecent = (Array.isArray(globalReg?.recentCampaigns) ? globalReg.recentCampaigns : []).filter(
      (c) => c && c.dir && isDir(c.dir)
    );
    if (projectScope && String(projectScope).trim()) {
      const scopeStr = String(projectScope).trim();
      const key = this.projectScopeKey(scopeStr);
      const scoped = readJson(path.join(this.projectDirForScope(scopeStr), "optimizer.json"), null);
      const scopedRecent = (Array.isArray(scoped?.recentCampaigns) ? scoped.recentCampaigns : []).filter(
        (c) => c && c.dir && isDir(c.dir)
      );
      const matchingGlobal = globalRecent.filter((c) => c.projectKey === key);
      const mergedMap = new Map();
      for (const c of [...scopedRecent, ...matchingGlobal]) {
        const rd = path.resolve(c.dir);
        if (!mergedMap.has(rd)) mergedMap.set(rd, c);
      }
      const mergedRecent = [...mergedMap.values()];
      const active =
        scoped?.activeCampaignDir && isDir(scoped.activeCampaignDir)
          ? path.resolve(scoped.activeCampaignDir)
          : mergedRecent[0]?.dir || "";
      return {
        activeCampaignDir: active,
        recentCampaigns: mergedRecent,
      };
    }
    return {
      activeCampaignDir: String(globalReg?.activeCampaignDir || ""),
      recentCampaigns: globalRecent,
    };
  }

  _inferCampaignProjectPath(campaignDir, explicitProjectPath = "") {
    if (explicitProjectPath && String(explicitProjectPath).trim()) {
      return path.resolve(String(explicitProjectPath).trim());
    }
    const contract = readJson(path.join(campaignDir, "contract.json"), null);
    if (contract?.repo_root && isDir(contract.repo_root)) return path.resolve(contract.repo_root);
    const discovery = readJson(path.join(campaignDir, "discovery_catalog.json"), null);
    if (discovery?.repo_root && isDir(discovery.repo_root)) return path.resolve(discovery.repo_root);
    if (discovery?.project_path && isDir(discovery.project_path)) return path.resolve(discovery.project_path);
    const proj = this.readProjectState();
    return proj.localPath || proj.githubSlug || proj.projectName || "";
  }

  optSetActiveCampaign(campaignDir, labelOrOpts = "") {
    const opts =
      typeof labelOrOpts === "string"
        ? { label: labelOrOpts, setActive: true }
        : labelOrOpts && typeof labelOrOpts === "object"
          ? labelOrOpts
          : {};
    const resolved = path.resolve(String(campaignDir));
    const inferredProject = this._inferCampaignProjectPath(resolved, opts.projectPath || "");
    if (inferredProject && isDir(resolved)) {
      const targetProjState = this.readProjectState(inferredProject);
      if (!this.optCampaignMatchesProject(resolved, targetProjState)) {
        return this.optReadRegistry(inferredProject);
      }
    }
    fs.mkdirSync(resolved, { recursive: true });
    const projectKey = inferredProject ? this.projectScopeKey(inferredProject) : "";
    const title = opts.label || path.basename(resolved);
    const entry = {
      dir: resolved,
      label: title,
      projectKey,
      projectPath: inferredProject,
      updatedAt: utcNow(),
    };

    // 1. Update per-project registry (authoritative source of truth — zero cross-project leakage!)
    if (inferredProject) {
      const scopedFile = path.join(this.projectDirForScope(inferredProject), "optimizer.json");
      const prevScoped = readJson(scopedFile, { activeCampaignDir: "", recentCampaigns: [] });
      const prevList = (Array.isArray(prevScoped?.recentCampaigns) ? prevScoped.recentCampaigns : []).filter(
        (c) => c && c.dir && path.resolve(c.dir) !== resolved && isDir(c.dir)
      );
      const updatedScoped = {
        activeCampaignDir: opts.setActive === false ? prevScoped?.activeCampaignDir || resolved : resolved,
        recentCampaigns: [entry, ...prevList].slice(0, 12),
      };
      writeJsonAtomic(scopedFile, updatedScoped);
    }

    // 2. Keep legacy global registry scoped-only (never set unscoped activeCampaignDir for multi-project safety)
    const reg = this.optReadRegistry();
    const existing = reg.recentCampaigns.filter((c) => path.resolve(c.dir) !== resolved);
    const updatedGlobal = {
      activeCampaignDir: "",
      recentCampaigns: [entry, ...existing].slice(0, 16),
    };
    writeJsonAtomic(this.optRegistryFile, updatedGlobal);

    return updatedGlobal;
  }

  /**
   * Alias used by open_builder_suite and external callers to register/focus an Optimizer campaign directory.
   */
  optRegisterCampaign(campaignDir, opts = {}) {
    return this.optSetActiveCampaign(campaignDir, opts);
  }

  optDiscoverCampaignForProject(projectScope) {
    if (!projectScope || !isDir(projectScope)) return "";
    const root = path.resolve(projectScope);
    const candidates = [
      path.join(root, ".dd-opt"),
      path.join(root, ".teamwork-rl-optimize"),
      path.join(root, ".builder-suite", "optimizer"),
    ];
    for (const dir of candidates) {
      if (!isDir(dir)) continue;
      if (
        isFile(path.join(dir, "discovery_catalog.json")) ||
        isFile(path.join(dir, "research_dossier.json")) ||
        isFile(path.join(dir, "contract.json"))
      ) {
        return dir;
      }
    }
    return "";
  }

  optResolveCampaignDir(explicitDir, projectScope = null) {
    if (explicitDir && String(explicitDir).trim()) {
      const resolved = path.resolve(String(explicitDir).trim());
      if (projectScope && String(projectScope).trim()) {
        const projState = this.readProjectState(projectScope);
        if (!this.optCampaignMatchesProject(resolved, projState)) {
          return "";
        }
      }
      this.optSetActiveCampaign(resolved, { projectPath: projectScope || "", setActive: true });
      return resolved;
    }
    if (projectScope && String(projectScope).trim()) {
      const scopedReg = this.optReadRegistry(projectScope);
      if (scopedReg.activeCampaignDir && isDir(scopedReg.activeCampaignDir)) {
        return scopedReg.activeCampaignDir;
      }
      if (scopedReg.recentCampaigns.length > 0) {
        return scopedReg.recentCampaigns[0].dir;
      }
      // Fallback: auto-discover campaign inside workspace directory if present
      const discovered = this.optDiscoverCampaignForProject(projectScope);
      if (discovered) {
        this.optSetActiveCampaign(discovered, { projectPath: projectScope, setActive: true });
        return discovered;
      }
      // Do NOT fall back to a DIFFERENT project's Optimizer campaign!
      return "";
    }
    const reg = this.optReadRegistry();
    if (reg.activeCampaignDir && isDir(reg.activeCampaignDir)) return reg.activeCampaignDir;
    if (reg.recentCampaigns.length > 0) return reg.recentCampaigns[0].dir;
    return "";
  }

  optReadThreadMessages(campaignDir) {
    if (!campaignDir) return [];
    const raw = readJson(path.join(campaignDir, "thread_messages.json"), []);
    return Array.isArray(raw) ? raw : [];
  }

  optAppendThreadMessage(campaignDir, author, text, kind = "note") {
    const p = path.join(campaignDir, "thread_messages.json");
    const list = this.optReadThreadMessages(campaignDir);
    const entry = {
      id: `msg_${crypto.randomBytes(4).toString("hex")}`,
      author: author === "agent" ? "agent" : "user",
      kind,
      text: String(text || "").trim(),
      createdAt: utcNow(),
    };
    list.push(entry);
    writeJsonAtomic(p, list.slice(-80));
    return entry;
  }

  optCampaignMatchesProject(campaignDir, projectState) {
    if (!campaignDir || !isDir(campaignDir) || !projectState?.detected) return true;
    const normCamp = path.resolve(campaignDir);
    const demoDir = path.resolve(path.join(this.dataDir, "demo"));
    const isDemoCamp = normCamp.toLowerCase().startsWith(demoDir.toLowerCase());
    if (projectState.sourceType === "demo") return isDemoCamp;
    if (isDemoCamp) return false;

    const contract = readJson(path.join(campaignDir, "contract.json"), null);
    const discovery = readJson(path.join(campaignDir, "discovery_catalog.json"), null);
    const dossier = readJson(path.join(campaignDir, "research_dossier.json"), null);

    // Guard 1: If campaign records an explicit repo_root / project_path, it MUST match this project's localPath
    const campRoot = contract?.repo_root || discovery?.repo_root || discovery?.project_path || "";
    if (campRoot && projectState.localPath && path.resolve(campRoot).toLowerCase() !== path.resolve(projectState.localPath).toLowerCase()) {
      return false;
    }

    // Guard 2: If campaign lives inside a workspace folder (.dd-opt / .duodiscover / .teamwork-rl-optimize / .builder-suite)
    // outside Builder Suite's own dataDir, its owning workspace root MUST match this project's localPath!
    const normData = path.resolve(this.dataDir);
    if (projectState.localPath && !normCamp.toLowerCase().startsWith(normData.toLowerCase())) {
      const markerMatch = normCamp.match(/^(.*?)[\\/]\.(?:dd-opt|duodiscover|teamwork-rl-optimize|builder-suite)(?:[\\/]|$)/i);
      if (markerMatch && markerMatch[1]) {
        const owningRoot = path.resolve(markerMatch[1]);
        if (owningRoot.toLowerCase() !== path.resolve(projectState.localPath).toLowerCase()) {
          return false;
        }
      }
    }

    // Guard 3: Platform mismatch guard (e.g., macos Swift/Metal campaign MUST NEVER render inside a web project!)
    const campPlat = String(dossier?.platform || discovery?.platform || contract?.platform || "").toLowerCase();
    const projPlat = String(projectState.platform || "").toLowerCase();
    if (campPlat && projPlat && campPlat !== "core" && campPlat !== projPlat) {
      return false;
    }

    return true;
  }

  _optCampaignRecordedAt(campaignDir, stateObj = null) {
    const candidates = [
      stateObj?.research_dossier?.recorded_at,
      stateObj?.research_dossier?.updated_at,
      stateObj?.discovery?.recorded_at,
      stateObj?.discovery?.created_at,
      stateObj?.goals?.created_at,
      stateObj?.contract?.created_at,
    ].filter(Boolean);
    let bestMs = 0;
    let bestIso = "";
    for (const ts of candidates) {
      const ms = Date.parse(String(ts));
      if (!Number.isNaN(ms) && ms > bestMs) {
        bestMs = ms;
        bestIso = String(ts);
      }
    }
    if (!bestIso && campaignDir && isDir(campaignDir)) {
      for (const fname of ["discovery_catalog.json", "research_dossier.json", "goals.json", "contract.json"]) {
        const fp = path.join(campaignDir, fname);
        if (isFile(fp)) {
          try {
            const mt = fs.statSync(fp).mtimeMs;
            if (mt > bestMs) {
              bestMs = mt;
              bestIso = new Date(mt).toISOString();
            }
          } catch {
            // ignore
          }
        }
      }
    }
    return bestIso || stateObj?.updated_at || "";
  }

  optExportPdf({ projectScope = null, campaignDir = "", outputPath = "", openAfterExport = true } = {}) {
    const payload = this.buildUnifiedPayload({
      projectScope,
      optOpts: { campaignDir: campaignDir || undefined },
    });
    if (!payload.optimizer?.has_campaign) {
      throw new Error("No optimization assessment found to export yet.");
    }
    return exportOptimizerReportPdf({
      project: payload.project,
      workflow: payload.workflow,
      optimizer: payload.optimizer,
      outputPath,
      openAfterExport,
    });
  }

  optBuildState(explicitDir = "", projectScope = null) {
    const projState = this.readProjectState(projectScope);
    let campaignDir = this.optResolveCampaignDir(explicitDir, projectScope);
    if (campaignDir && !this.optCampaignMatchesProject(campaignDir, projState)) {
      campaignDir = "";
    }
    const reg = this.optReadRegistry(projectScope);
    if (!campaignDir || !isDir(campaignDir)) {
      return {
        updated_at: utcNow(),
        campaign_dir: "",
        has_campaign: false,
        platform: projState.platform || "core",
        required_model: REQUIRED_OPTIMIZER_MODEL,
        workflow_stage: "empty",
        has_baselines_and_roi: false,
        discovery: { items: [], options: [] },
        benchmark_scope: null,
        baseline_progress: null,
        selection: null,
        contract: null,
        baseline_manifest: null,
        goals: null,
        ledger_chain_valid: true,
        ledger_errors: [],
        ledger_count: 0,
        baseline_median: null,
        baseline_raw_median: null,
        best_lcb: null,
        noise: { measured: false },
        disqualified_counts: { total: 0, regressions: 0, quality: 0 },
        alloc: {
          phase: "DISCOVERY",
          strategy: { effective_level: 1 },
          cap_status: { cap_reached: false, estimated_ultra_5x_pct: 0, estimated_ultra_20x_pct: 0 },
          recommendations: [],
          arms: [],
        },
        projects: [],
        yardsticks: [],
        trajectory: [],
        wins: [],
        repairs_history: [],
        memory_md: "",
        lessons_md: "",
        thread_messages: [],
        recent_campaigns: reg.recentCampaigns,
      };
    }

    try {
      const py = resolvePythonCommand();
      const out = execFileSync(py.bin, [...py.prefix, this.optPmServerPy, "--campaign-dir", campaignDir, "--dump-state"], {
        encoding: "utf8",
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
        maxBuffer: 8 * 1024 * 1024,
        timeout: 12000,
      });
      const state = JSON.parse(out);
      const recordedAt = this._optCampaignRecordedAt(campaignDir, state);
      return {
        ...state,
        has_campaign: true,
        campaign_label: path.basename(campaignDir),
        assessment_recorded_at: recordedAt,
        thread_messages: this.optReadThreadMessages(campaignDir),
        recent_campaigns: reg.recentCampaigns,
      };
    } catch (err) {
      const discovery = readJson(path.join(campaignDir, "discovery_catalog.json"), { items: [], options: [] });
      const dossier = readJson(path.join(campaignDir, "research_dossier.json"), null);
      const goals = readJson(path.join(campaignDir, "goals.json"), null);
      const contract = readJson(path.join(campaignDir, "contract.json"), null);
      const recordedAt = this._optCampaignRecordedAt(campaignDir, { research_dossier: dossier, discovery, goals, contract });
      return {
        updated_at: utcNow(),
        campaign_dir: campaignDir,
        campaign_label: path.basename(campaignDir),
        assessment_recorded_at: recordedAt,
        has_campaign: true,
        platform: discovery?.platform || this.readProjectState(projectScope).platform || "core",
        required_model: REQUIRED_OPTIMIZER_MODEL,
        workflow_stage: "select_scope",
        has_baselines_and_roi: false,
        discovery,
        research_dossier: dossier,
        benchmark_scope: readJson(path.join(campaignDir, "benchmark_scope.json"), null),
        baseline_progress: readJson(path.join(campaignDir, "baseline_progress.json"), null),
        selection: readJson(path.join(campaignDir, "user_selection.json"), null),
        contract,
        baseline_manifest: readJson(path.join(campaignDir, "baseline_manifest.json"), null),
        goals,
        projects: discovery?.items || [],
        yardsticks: [],
        trajectory: [],
        wins: [],
        repairs_history: [],
        disqualified_counts: { total: 0, regressions: 0, quality: 0 },
        ledger_chain_valid: true,
        ledger_count: 0,
        alloc: { phase: "DISCOVERY", strategy: { effective_level: 1 }, recommendations: [] },
        thread_messages: this.optReadThreadMessages(campaignDir),
        recent_campaigns: reg.recentCampaigns,
        state_error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  // ==========================================================================
  // 6. ERROR CHECKER ENGINE (Scoped Per-Project!)
  // ==========================================================================
  ecReadRegistry(projectScope = null) {
    if (projectScope && String(projectScope).trim()) {
      const scoped = readJson(path.join(this.projectDirForScope(projectScope), "error-checker.json"), null);
      if (scoped) {
        return {
          activeTargetId: scoped.activeTargetId || null,
          targets: Array.isArray(scoped.targets) ? scoped.targets : [],
        };
      }
    }
    const raw = readJson(this.ecRegistryFile, { activeTargetId: null, targets: [] });
    const targets = Array.isArray(raw?.targets) ? raw.targets : [];
    return { activeTargetId: raw?.activeTargetId || null, targets };
  }

  ecRememberTarget(target, projectScope = null) {
    if (!target || !target.id) return;
    this.ecActiveTarget = target;
    const reg = this.ecReadRegistry();
    const rest = reg.targets.filter((t) => t.id !== target.id);
    writeJsonAtomic(this.ecRegistryFile, {
      activeTargetId: target.id,
      targets: [target, ...rest].slice(0, 12),
    });
    const scope = projectScope || target.project || "";
    if (scope && String(scope).trim()) {
      const scopedFile = path.join(this.projectDirForScope(scope), "error-checker.json");
      const prevScoped = readJson(scopedFile, { activeTargetId: null, targets: [] });
      const prevTargets = (Array.isArray(prevScoped?.targets) ? prevScoped.targets : []).filter((t) => t.id !== target.id);
      writeJsonAtomic(scopedFile, {
        activeTargetId: target.id,
        targets: [target, ...prevTargets].slice(0, 10),
      });
    }
  }

  ecDiscoverSessionsForProject(projectRoot) {
    const out = [];
    if (!projectRoot || !isDir(projectRoot)) return out;
    const qaDir = path.join(projectRoot, this.engines.ecProject.QA_DIR);
    if (!isDir(qaDir)) return out;

    const profile = readJson(path.join(qaDir, "profile.json"), null);
    const appName = profile?.app || path.basename(projectRoot);
    const hasActiveMarker = isFile(path.join(qaDir, ".active-run"));

    const runsDir = path.join(qaDir, "runs");
    if (isDir(runsDir)) {
      for (const ent of fs.readdirSync(runsDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const abs = path.join(runsDir, ent.name);
        const isSession =
          isFile(path.join(abs, "session.json")) ||
          fs.readdirSync(abs, { withFileTypes: true }).some(
            (c) => c.isDirectory() && isFile(path.join(abs, c.name, "ledger.jsonl"))
          );
        const isSingle = isFile(path.join(abs, "ledger.jsonl"));
        if (!isSession && !isSingle) continue;
        let mtime = 0;
        try {
          mtime = fs.statSync(abs).mtimeMs;
        } catch {
          mtime = 0;
        }
        out.push({
          id: sha16(`${isSession ? "session" : "run"}|${abs}`),
          label: `${appName} · ${ent.name}`,
          isDemo: abs.startsWith(this.ecDemoRoot),
          mode: isSession ? "session" : "single",
          project: path.resolve(projectRoot),
          session: isSession ? abs : null,
          run: isSingle ? abs : null,
          against: null,
          hasActiveMarker,
          mtime,
        });
      }
    }
    return out.sort((a, b) => b.mtime - a.mtime);
  }

  ecListSessions({ rootPaths = [], projectScope = null } = {}) {
    const seen = new Map();
    const cleanScope = projectScope && String(projectScope).trim() ? String(projectScope).trim() : "";
    const resolvedScopeDir = cleanScope && isDir(cleanScope) ? path.resolve(cleanScope) : "";
    const isDemoScope = Boolean(resolvedScopeDir && resolvedScopeDir.startsWith(this.ecDemoRoot));

    if (resolvedScopeDir) {
      for (const s of this.ecDiscoverSessionsForProject(resolvedScopeDir)) {
        seen.set(s.id, s);
      }
      // Include previously registered valid targets ONLY for THIS project!
      const scopedReg = this.ecReadRegistry(resolvedScopeDir);
      for (const t of scopedReg.targets) {
        if (!t?.id || seen.has(t.id)) continue;
        if (
          t.project &&
          path.resolve(t.project) === resolvedScopeDir &&
          isDir(t.project) &&
          ((t.session && isDir(t.session)) || (t.run && isDir(t.run)))
        ) {
          seen.set(t.id, t);
        }
      }
      if (isDemoScope && isDir(this.ecDemoRoot)) {
        for (const s of this.ecDiscoverSessionsForProject(this.ecDemoRoot)) {
          s.isDemo = true;
          s.label = "Kestrel Studio (Demo) · QA Loop";
          seen.set(s.id, s);
        }
      }
      return [...seen.values()];
    }

    const projectState = this.readProjectState();
    const candidates = new Set([
      ...(projectState.localPath ? [projectState.localPath] : []),
      ...(rootPaths || []),
    ]);

    for (const proj of candidates) {
      for (const s of this.ecDiscoverSessionsForProject(proj)) {
        seen.set(s.id, s);
      }
    }

    // Include previously registered valid targets
    const reg = this.ecReadRegistry();
    for (const t of reg.targets) {
      if (!t?.id || seen.has(t.id)) continue;
      if (t.project && isDir(t.project) && ((t.session && isDir(t.session)) || (t.run && isDir(t.run)))) {
        seen.set(t.id, t);
      }
    }

    // Include demo session if seeded
    if (isDir(this.ecDemoRoot)) {
      for (const s of this.ecDiscoverSessionsForProject(this.ecDemoRoot)) {
        s.isDemo = true;
        s.label = "Kestrel Studio (Demo) · QA Loop";
        seen.set(s.id, s);
      }
    }

    return [...seen.values()];
  }

  ecResolveTarget(opts = {}, rootPaths = [], projectScope = null) {
    const effScope = opts.project || projectScope || null;
    if (opts.project && (opts.session || opts.run)) {
      const proj = path.resolve(opts.project);
      const sess = opts.session ? path.resolve(opts.session) : null;
      const run = opts.run ? path.resolve(opts.run) : null;
      const profile = readJson(path.join(proj, this.engines.ecProject.QA_DIR, "profile.json"), null);
      const target = {
        id: sha16(`${sess ? "session" : "run"}|${sess || run}`),
        label: `${profile?.app || path.basename(proj)} · ${path.basename(sess || run)}`,
        isDemo: proj.startsWith(this.ecDemoRoot),
        mode: sess ? "session" : "single",
        project: proj,
        session: sess,
        run,
        against: opts.against ? path.resolve(opts.against) : null,
        hasActiveMarker: isFile(path.join(proj, this.engines.ecProject.QA_DIR, ".active-run")),
      };
      this.ecRememberTarget(target, proj);
      return { target, sessions: this.ecListSessions({ rootPaths, projectScope: proj }) };
    }

    const sessions = this.ecListSessions({ rootPaths, projectScope: effScope });
    if (opts.targetId) {
      const found = sessions.find((s) => s.id === opts.targetId);
      if (found) {
        this.ecRememberTarget(found, effScope);
        return { target: found, sessions };
      }
    }

    const reg = this.ecReadRegistry(effScope);
    const activeId = effScope ? reg.activeTargetId : this.ecActiveTarget?.id || reg.activeTargetId;
    if (activeId) {
      const found = sessions.find((s) => s.id === activeId);
      if (found) return { target: found, sessions };
    }

    const realFirst = sessions.find((s) => !s.isDemo) || sessions[0] || null;
    if (realFirst && !effScope) this.ecActiveTarget = realFirst;
    return { target: realFirst, sessions };
  }

  ecSynthesizeHumanSummary(target, rawState) {
    const ACRONYMS = new Set(["UI", "CTA", "DB", "CSS", "API", "URL", "HTTP", "WCAG", "IOS", "SQL", "PBT", "TLA", "404", "FPS", "DOM", "AX", "CLI", "SDK", "JWT", "SSR", "SPA", "PWA", "DPI", "HDR", "SDR"]);
    const humanizeCause = (raw) => {
      const cleaned = String(raw || "")
        .replace(/^CAUSE[-_]/i, "")
        .replace(/[-_]+/g, " ")
        .trim();
      if (!cleaned) return "Unnamed Issue";
      return cleaned
        .split(/\s+/)
        .map((w) => {
          const up = w.toUpperCase();
          if (ACRONYMS.has(up) || /^[A-Z]\d{1,2}$/.test(up)) return up;
          return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
        })
        .join(" ");
    };
    const humanizeRule = (ruleId) => {
      const id = String(ruleId || "").trim();
      const lower = id.toLowerCase();
      if (lower.includes("legacy-hex")) return "Legacy Color Token Check";
      if (lower.includes("text-contrast") || lower.includes("contrast")) return "Text Readability & Contrast";
      if (lower.includes("concentric")) return "Nested Corner Radius Check";
      if (lower.includes("square-corners")) return "Rounded Corners Check";
      if (lower.includes("grid-rhythm")) return "Spacing & Grid Alignment";
      if (lower.includes("no-overflow") || lower.includes("overflow")) return "Layout Overflow Check";
      if (lower.includes("workarea-solid")) return "Card Background Surface Check";
      if (lower.includes("touch-target")) return "Mobile Tap Target Size (44px)";
      return humanizeCause(id.replace(/^R[-_](?:[a-z]{2,5}[-_])?/i, ""));
    };
    const STOP_TOKENS = new Set([
      "cause", "issue", "issues", "test", "tests", "spec", "specs", "drift", "locked",
      "guard", "guards", "check", "checks", "rule", "rules", "state", "pbt", "tier",
      "round", "fix", "fixed", "open", "fail", "failed", "failing", "error", "errors",
      "warn", "warning", "with", "from", "that", "this", "into", "onto", "and", "for",
      "the", "app", "file", "code", "polish", "more", "other", "misc", "item", "items",
      "verify", "verified", "suite", "run", "runs", "check", "update", "updated", "new",
    ]);
    const extractSignalTokens = (text) => {
      const parts = String(text || "")
        .toLowerCase()
        .replace(/\.(mjs|cjs|js|ts|tsx|jsx|py|swift|rs|go|cs|kt|java|json|tla|cfg)\b/g, " ")
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
      const out = new Set();
      for (const tok of parts) {
        if (STOP_TOKENS.has(tok)) continue;
        if (tok.length >= 3 || (tok.length >= 2 && /\d/.test(tok))) {
          out.add(tok);
        }
      }
      return out;
    };
    const causeSegments = (cause) =>
      String(cause || "")
        .replace(/^CAUSE[-_]/i, "")
        .toLowerCase()
        .split(/[-_]+/)
        .filter(Boolean);

    const roundDirs = [];
    if (target.session && isDir(target.session)) {
      const entries = fs
        .readdirSync(target.session, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^round-\d+$/.test(d.name))
        .sort((a, b) => Number(a.name.slice(6)) - Number(b.name.slice(6)));
      for (const d of entries) {
        roundDirs.push({ round: Number(d.name.slice(6)), dir: path.join(target.session, d.name) });
      }
    } else if (target.run && isDir(target.run)) {
      roundDirs.push({ round: 0, dir: target.run });
    }

    const fixedMap = new Map();
    const parkedMap = new Map();
    const metaByCause = new Map();
    let latestLoopExit = null;
    let totalEntries = 0;
    let latestReviewHtml = null;
    let latestCombinedPatch = null;
    let latestFallbackPatch = null;
    let latestPatchesDir = null;

    const mergeCauseMeta = (cause, patch) => {
      if (!cause) return;
      const prev = metaByCause.get(cause) || {
        cause,
        title: "",
        pillar: "",
        rank: 2,
        pmStatus: "open",
        whatIsBroken: "",
        expectedBehavior: "",
        rootCause: "",
        planSteps: [],
        targetFiles: [],
        aroundChecks: [],
        evidenceCount: 0,
      };
      metaByCause.set(cause, {
        ...prev,
        title: patch.title || prev.title,
        pillar: patch.pillar || prev.pillar,
        rank: patch.rank ?? prev.rank,
        pmStatus: patch.pmStatus || prev.pmStatus,
        whatIsBroken: patch.whatIsBroken || prev.whatIsBroken,
        expectedBehavior: patch.expectedBehavior || prev.expectedBehavior,
        rootCause: patch.rootCause || prev.rootCause,
        planSteps: Array.isArray(patch.planSteps) && patch.planSteps.length > 0 ? patch.planSteps : prev.planSteps,
        targetFiles: Array.isArray(patch.targetFiles) && patch.targetFiles.length > 0 ? patch.targetFiles : prev.targetFiles,
        aroundChecks: Array.isArray(patch.aroundChecks) && patch.aroundChecks.length > 0 ? patch.aroundChecks : prev.aroundChecks,
        evidenceCount: Math.max(prev.evidenceCount || 0, patch.evidenceCount || 0),
      });
    };

    const normalizePlanSteps = (rawSteps) => {
      if (!Array.isArray(rawSteps)) return [];
      return rawSteps
        .map((st, idx) => {
          if (typeof st === "string") {
            const clean = st.trim();
            return clean ? { id: `S${idx + 1}`, text: clean.replace(/^S\d+\s*:\s*/i, ""), done: false } : null;
          }
          if (st && typeof st === "object") {
            const text = String(st.text || st.step || st.summary || "").trim();
            return text
              ? { id: String(st.id || `S${idx + 1}`), text: text.replace(/^S\d+\s*:\s*/i, ""), done: Boolean(st.done) }
              : null;
          }
          return null;
        })
        .filter(Boolean);
    };

    // Seed rich metadata from rawState.issues first
    for (const iss of rawState?.issues || []) {
      const f0 = Array.isArray(iss.findings) && iss.findings.length > 0 ? iss.findings[0] : null;
      const fp = iss.fix_plan && typeof iss.fix_plan === "object" ? iss.fix_plan : null;
      mergeCauseMeta(String(iss.cause || "").trim(), {
        title: String(iss.title || "").trim(),
        pillar: String(iss.pillar || "").trim(),
        rank: iss.rank ?? 2,
        pmStatus: String(iss.pm_status || "open"),
        whatIsBroken: String(f0?.actual || f0?.summary || "").trim(),
        expectedBehavior: String(f0?.expected || "").trim(),
        rootCause: String(fp?.root_cause || fp?.suspected_root_cause || "").trim(),
        planSteps: normalizePlanSteps(fp?.steps),
        targetFiles: Array.isArray(fp?.target_files) && fp.target_files.length ? fp.target_files : Array.isArray(fp?.files) ? fp.files : [],
        aroundChecks: Array.isArray(fp?.around_checks) ? fp.around_checks : [],
        evidenceCount: Array.isArray(iss.findings) ? iss.findings.length : 0,
      });
    }

    for (const rd of roundDirs) {
      const revPath = path.join(rd.dir, "review.html");
      if (isFile(revPath)) latestReviewHtml = revPath;

      const patchesDir = path.join(rd.dir, "patches");
      if (isDir(patchesDir)) {
        latestPatchesDir = patchesDir;
        try {
          const pfiles = fs.readdirSync(patchesDir).filter((f) => f.endsWith(".patch")).sort();
          for (const pf of pfiles) {
            const full = path.join(patchesDir, pf);
            if (/^ALL[-_]/i.test(pf)) {
              latestCombinedPatch = full;
            }
            latestFallbackPatch = full;
          }
        } catch {
          // ignore
        }
      }

      const ledgerFile = path.join(rd.dir, "ledger.jsonl");
      if (!isFile(ledgerFile)) continue;
      let lines = [];
      try {
        lines = fs.readFileSync(ledgerFile, "utf8").split("\n").filter((l) => l.trim());
      } catch {
        continue;
      }
      totalEntries += lines.length;
      for (const line of lines) {
        let entry = null;
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        const type = entry?.type;
        const data = entry?.data || {};
        if (type === "triage") {
          const cause = String(data.cause || "").trim();
          if (cause && data.title) {
            mergeCauseMeta(cause, { title: String(data.title).trim() });
          }
        } else if (type === "fix-plan") {
          const cause = String(data.cause || "").trim();
          if (cause) {
            mergeCauseMeta(cause, {
              title: data.title ? String(data.title).trim() : "",
              rootCause: String(data.root_cause || data.suspected_root_cause || "").trim(),
              planSteps: normalizePlanSteps(data.steps),
              targetFiles: Array.isArray(data.target_files) ? data.target_files : Array.isArray(data.files) ? data.files : [],
              aroundChecks: Array.isArray(data.around_checks) ? data.around_checks : [],
            });
          }
        } else if (type === "fix-attempt") {
          const cause = String(data.cause || "").trim();
          if (!cause) continue;
          const accepted =
            data.status === "passed_local" ||
            data.status === "verified" ||
            data.blind_review === "ACCEPT" ||
            data.blind_review === "accept";
          if (accepted) {
            const prev = fixedMap.get(cause) || {};
            const meta = metaByCause.get(cause);
            const patchPath = data.patch ? path.resolve(rd.dir, String(data.patch)) : prev.patchPath || "";
            if (patchPath && isFile(patchPath)) latestFallbackPatch = patchPath;
            fixedMap.set(cause, {
              cause,
              humanTitle: meta?.title || prev.humanTitle || humanizeCause(cause),
              summary: data.summary || data.note || data.reason || prev.summary || "",
              patchFile: data.patch ? path.basename(String(data.patch)) : prev.patchFile || "",
              patchPath,
              attempt: data.attempt || prev.attempt || 1,
              round: rd.round,
              blindAccepted: data.blind_review === "ACCEPT" || data.blind_review === "accept" || Boolean(prev.blindAccepted),
              layerAOk: data.layer_a_ok === true || Boolean(prev.layerAOk),
              f2pVerified: Boolean(prev.f2pVerified),
              checkId: prev.checkId || "",
            });
          }
        } else if (type === "f2p-proof") {
          const cause = String(data.cause || "").trim();
          if (!cause) continue;
          if (data.post_fix_verdict === "working" || data.post_fix_verdict === "pass") {
            const prev = fixedMap.get(cause) || {};
            const meta = metaByCause.get(cause);
            fixedMap.set(cause, {
              cause,
              humanTitle: meta?.title || prev.humanTitle || humanizeCause(cause),
              summary: data.summary || prev.summary || (data.check_id ? `Live-verified fix on ${data.check_id}` : ""),
              patchFile: prev.patchFile || "",
              patchPath: prev.patchPath || "",
              attempt: prev.attempt || 1,
              round: rd.round,
              blindAccepted: Boolean(prev.blindAccepted),
              layerAOk: Boolean(prev.layerAOk),
              f2pVerified: true,
              checkId: data.check_id || prev.checkId || "",
            });
          }
        } else if (type === "fix-parked") {
          const cause = String(data.cause || "").trim();
          if (!cause) continue;
          const meta = metaByCause.get(cause);
          parkedMap.set(cause, {
            cause,
            humanTitle: meta?.title || humanizeCause(cause),
            reasonCode: String(data.reason_code || "NEEDS_DECISION"),
            summary: String(data.summary || data.reason || "Needs your decision before changing locked test/spec."),
            round: rd.round,
            ts: entry.ts || null,
          });
        } else if (type === "loop-exit") {
          latestLoopExit = {
            exit: String(data.exit || rawState?.status?.exit_status || "DONE"),
            reason: String(data.reason || ""),
            round: rd.round,
            ts: entry.ts || null,
          };
        }
      }
    }

    // Also pick up any verified CAUSE-*.patch files in the latest round's patches folder
    if (latestPatchesDir && isDir(latestPatchesDir)) {
      try {
        const files = fs.readdirSync(latestPatchesDir).filter((f) => /^CAUSE-.*\.patch$/i.test(f)).sort();
        for (const f of files) {
          const cause = f.replace(/-a\d+\.patch$/i, "").replace(/\.patch$/i, "");
          if (!fixedMap.has(cause)) {
            fixedMap.set(cause, {
              cause,
              humanTitle: humanizeCause(cause),
              summary: `Audited patch exported in ${f}`,
              patchFile: f,
              patchPath: path.join(latestPatchesDir, f),
              attempt: 1,
              round: roundDirs.length ? roundDirs[roundDirs.length - 1].round : 0,
              blindAccepted: true,
              layerAOk: true,
              f2pVerified: true,
              checkId: "",
            });
          } else {
            const ex = fixedMap.get(cause);
            if (!ex.patchFile) {
              ex.patchFile = f;
              ex.patchPath = path.join(latestPatchesDir, f);
            }
          }
        }
      } catch {
        // ignore
      }
    }

    // Also include issues already marked fixed in rawState
    for (const iss of rawState?.issues || []) {
      if (iss.pm_status === "fixed" && !fixedMap.has(iss.cause)) {
        fixedMap.set(iss.cause, {
          cause: iss.cause,
          humanTitle: iss.title || humanizeCause(iss.cause),
          summary: iss.fix_plan || iss.title || "Verified fixed by blind checker.",
          patchFile: "",
          patchPath: "",
          attempt: iss.attempts?.length || 1,
          round: iss.verified_round ?? rawState?.status?.round ?? 0,
          blindAccepted: true,
          layerAOk: true,
          f2pVerified: Boolean(iss.has_f2p_proof),
          checkId: "",
        });
      }
    }

    // Build human-friendly Decisions Needed list (merging ledger fix-parked + rawState.owner_inbox)
    const decisionsNeeded = [];
    const seenDecisionKeys = new Set();

    for (const pk of parkedMap.values()) {
      seenDecisionKeys.add(pk.cause);
      const isSpecDrift = /AMBIGUOUS|SPEC|DRIFT|TEST/i.test(pk.reasonCode) || /locked/i.test(pk.summary);
      decisionsNeeded.push({
        id: `parked:${pk.cause}`,
        cause: pk.cause,
        kind: isSpecDrift ? "Locked Test / Spec Decision" : "Decision Needed",
        title: pk.humanTitle,
        summary: pk.summary,
        recommendation: isSpecDrift
          ? "Gemini kept the locked test untouched for safety. Confirm whether you want the locked test updated to match the new production behavior, or keep the old expectation."
          : "Review the details and tell Gemini how you'd like to proceed.",
        actions: isSpecDrift
          ? [
              {
                key: `dec:${pk.cause}:update-test`,
                label: "Update Locked Test to Match Code →",
                tone: "primary",
                prompt: `[Builder Suite Decision · ${pk.cause}] Confirmed: the new production behavior is intentional. Please update the locked test/harness to match (${pk.summary}) and re-verify.`,
              },
              {
                key: `dec:${pk.cause}:keep-spec`,
                label: "Keep Original Spec (Change Code)",
                tone: "frosted",
                prompt: `[Builder Suite Decision · ${pk.cause}] Keep the original locked test expectation and update production code to match it instead (${pk.summary}).`,
              },
              {
                key: `dec:${pk.cause}:skip`,
                label: "Leave Parked for Now",
                tone: "frosted",
                prompt: `[Builder Suite Decision · ${pk.cause}] Leave this item parked/skipped for now and proceed without editing the locked test.`,
              },
            ]
          : [
              {
                key: `dec:${pk.cause}:approve`,
                label: "Approve Recommended Action →",
                tone: "primary",
                prompt: `[Builder Suite Decision · ${pk.cause}] Approved — proceed with the recommended resolution for ${pk.cause}: ${pk.summary}`,
              },
              {
                key: `dec:${pk.cause}:skip`,
                label: "Skip For Now",
                tone: "frosted",
                prompt: `[Builder Suite Decision · ${pk.cause}] Skip ${pk.cause} for now.`,
              },
            ],
      });
    }

    const oi = rawState?.owner_inbox || {};
    const rawInboxItems = [
      ...(oi.parked_issues || []).map((x) => ({ ...x, _kind: "Parked Issue" })),
      ...(oi.unconfirmed_rows || []).map((x) => ({ ...x, _kind: "Confirm Feature Check" })),
      ...(oi.inferred_ui_rules || []).map((x) => ({ ...x, _kind: "Confirm UI Rule" })),
      ...(oi.token_questions || []).map((x) => ({ ...x, _kind: "Design Token Question" })),
      ...(oi.disputes || []).map((x) => ({ ...x, _kind: "Checker Dispute" })),
      ...(oi.spot_checks || []).map((x) => ({ ...x, _kind: "Spot Check" })),
    ];
    for (let idx = 0; idx < rawInboxItems.length; idx++) {
      const item = rawInboxItems[idx];
      const key = String(item.cause || item.id || `inbox-${idx}`);
      if (seenDecisionKeys.has(key)) continue;
      seenDecisionKeys.add(key);
      const actions = [];
      if (item.copy_confirm) {
        actions.push({
          key: `inbox:${idx}:confirm`,
          label: "Confirm & Apply →",
          tone: "primary",
          prompt: `[Error Checker Owner Ruling] Please apply this ruling: \`${item.copy_confirm}\``,
        });
      }
      if (item.copy_spot) {
        actions.push({
          key: `inbox:${idx}:spot`,
          label: "Spot-Check Only",
          tone: "frosted",
          prompt: `[Error Checker Owner Ruling] Please apply this ruling: \`${item.copy_spot}\``,
        });
      }
      if (item.copy_waive) {
        actions.push({
          key: `inbox:${idx}:waive`,
          label: "Approve Waiver",
          tone: "frosted",
          prompt: `[Error Checker Owner Ruling] Please apply this ruling: \`${item.copy_waive}\``,
        });
      }
      decisionsNeeded.push({
        id: `inbox:${key}`,
        cause: key,
        kind: item._kind || "Owner Decision",
        title: item.title || humanizeCause(key),
        summary: item.detail || item.question || item.summary || "Waiting for your confirmation.",
        recommendation: "Pick an option below to send your decision directly to your active thread.",
        actions,
      });
    }

    // Separate remaining issues into genuine open bugs vs grouped automated UI/style lint notices
    const fixedCauses = new Set(fixedMap.keys());
    const parkedCauses = new Set(parkedMap.keys());
    const openRealIssues = [];
    const lintGroupMap = new Map();

    for (const iss of rawState?.issues || []) {
      if (iss.pm_status === "fixed" || iss.pm_status === "dismissed") continue;
      if (fixedCauses.has(iss.cause) || parkedCauses.has(iss.cause)) continue;
      const titleStr = String(iss.title || "");
      const issTokens = extractSignalTokens(`${iss.cause || ""} ${titleStr}`);
      const issSegs = causeSegments(iss.cause);
      // Generically suppress non-UI issues already covered by a parked spec-drift decision
      const matchesParked =
        iss.pillar !== "ui-adherence" &&
        [...parkedMap.values()].some((pk) => {
          if (pk.cause === iss.cause) return true;
          const pkTokens = extractSignalTokens(`${pk.cause} ${pk.summary}`);
          let sharedCount = 0;
          let strongShared = false;
          for (const t of issTokens) {
            if (pkTokens.has(t)) {
              sharedCount += 1;
              if (t.length >= 5 || /\d/.test(t)) strongShared = true;
            }
          }
          return strongShared || sharedCount >= 2;
        });
      if (matchesParked) continue;
      // Generically suppress issues already covered by a combined fixed patch cluster
      const matchesFixed = [...fixedMap.values()].some((fx) => {
        if (fx.cause === iss.cause) return true;
        if (fx.checkId && (String(iss.cause || "").includes(fx.checkId) || titleStr.includes(fx.checkId))) return true;
        const fxSegs = causeSegments(fx.cause);
        return issSegs.length >= 2 && fxSegs.length >= 2 && issSegs[0] === fxSegs[0] && issSegs[1] === fxSegs[1];
      });
      if (matchesFixed) continue;

      const meta = metaByCause.get(iss.cause) || {};
      const hasExplicitFixPlan = Boolean((meta.planSteps && meta.planSteps.length > 0) || meta.rootCause);
      const ruleMatch = titleStr.match(/^(R-[a-z0-9_-]+)\s+on\s+([^:]+):\s*(.*)$/i);
      if (iss.pillar === "ui-adherence" && ruleMatch && !hasExplicitFixPlan) {
        const ruleId = ruleMatch[1];
        const screen = ruleMatch[2].trim();
        const detail = ruleMatch[3].trim();
        const grp = lintGroupMap.get(ruleId) || {
          ruleId,
          humanName: humanizeRule(ruleId),
          count: 0,
          screens: [],
          sampleDetail: detail,
        };
        grp.count += 1;
        if (grp.screens.length < 6 && !grp.screens.includes(screen)) grp.screens.push(screen);
        lintGroupMap.set(ruleId, grp);
      } else {
        openRealIssues.push({
          cause: iss.cause,
          title: meta.title || iss.title || humanizeCause(iss.cause),
          pillar: iss.pillar || meta.pillar || "features",
          rank: iss.rank ?? meta.rank ?? 2,
          pmStatus: iss.pm_status || meta.pmStatus || "open",
          whatIsBroken: meta.whatIsBroken || "",
          expectedBehavior: meta.expectedBehavior || "",
          rootCause: meta.rootCause || "",
          planSteps: meta.planSteps || [],
          targetFiles: meta.targetFiles || [],
          aroundChecks: meta.aroundChecks || [],
          evidenceCount: meta.evidenceCount || (Array.isArray(iss.findings) ? iss.findings.length : 0),
        });
      }
    }

    openRealIssues.sort((a, b) => (a.rank ?? 2) - (b.rank ?? 2));

    const isBareCauseCode = (str) => !str || /^(?:CAUSE[-_\s]*)?[A-Z]{0,3}[-_\s]?\d+$/i.test(String(str).trim());
    const summarizeSentence = (text) => {
      const clean = String(text || "")
        .replace(/^\[[^\]]+\]\s*/, "")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\s+/g, " ")
        .trim();
      if (!clean) return "";
      const firstSentence = clean.split(/(?<=[.!?])\s+/)[0] || clean;
      if (firstSentence.length <= 96) return firstSentence.replace(/[.]+$/, "");
      return `${firstSentence.slice(0, 93).replace(/\s+\S*$/, "")}…`;
    };
    const derivePlainTitle = (cause, meta, fallbackText = "") => {
      if (meta?.title && !isBareCauseCode(meta.title)) return meta.title;
      const fromBroken = summarizeSentence(meta?.whatIsBroken);
      if (fromBroken && !isBareCauseCode(fromBroken)) return fromBroken;
      const fromRoot = summarizeSentence(meta?.rootCause);
      if (fromRoot && !isBareCauseCode(fromRoot)) return fromRoot;
      const fromPlan = summarizeSentence(meta?.planSteps?.[0]?.text || meta?.planSteps?.[0]?.desc);
      if (fromPlan && !isBareCauseCode(fromPlan)) return fromPlan;
      const fromFallback = summarizeSentence(fallbackText);
      if (fromFallback && !isBareCauseCode(fromFallback)) return fromFallback;
      return humanizeCause(cause);
    };

    const verifierAgreed = String(rawState?.status?.verifier?.verdict || "").toLowerCase() === "agree";
    const fixedClusters = [...fixedMap.values()].map((fx) => {
      const meta = metaByCause.get(fx.cause) || {};
      const resolvedTitle = derivePlainTitle(fx.cause, meta, fx.summary || fx.humanTitle);
      const stepsDone = (meta.planSteps || []).map((st) => ({ ...st, done: true }));
      return {
        ...fx,
        humanTitle: resolvedTitle,
        whatIsBroken: meta.whatIsBroken || "",
        rootCause: meta.rootCause || "",
        planSteps: stepsDone,
        targetFiles: meta.targetFiles || [],
        blindAccepted: Boolean(fx.blindAccepted || verifierAgreed),
      };
    });
    for (const ri of openRealIssues) {
      if (isBareCauseCode(ri.title)) {
        ri.title = derivePlainTitle(ri.cause, ri, ri.whatIsBroken || ri.rootCause);
      }
    }
    const styleLintGroups = [...lintGroupMap.values()].sort((a, b) => b.count - a.count);
    const totalStyleLintNotices = styleLintGroups.reduce((s, g) => s + g.count, 0);

    // Determine TRUTHFUL overall status (scoped strictly to target.project so another thread NEVER bleeds onto this project!)
    const exitCode = latestLoopExit?.exit || rawState?.status?.exit_status || null;
    const act = this.readActivity(target.project);
    const lastCompleted = this.readLastCompletedActivity(target.project);
    const agentNote = this.readAgentNote(target.project);
    const lastDoneForEc = Boolean(lastCompleted && lastCompleted.tool === "error-checker");
    const isActivelyRunning = Boolean(
      act?.active &&
        act.tool === "error-checker" &&
        (!latestLoopExit?.ts || Date.parse(act.updatedAt || act.startedAt || "") > Date.parse(latestLoopExit.ts)) &&
        (!lastCompleted?.completedAt || Date.parse(act.updatedAt || act.startedAt || "") >= Date.parse(lastCompleted.completedAt))
    );
    const finishedCleanBySignals = Boolean(
      !isActivelyRunning &&
        openRealIssues.length === 0 &&
        decisionsNeeded.length === 0 &&
        (exitCode === "PASS" || exitCode === "CLEAN" || (verifierAgreed && (lastDoneForEc || fixedClusters.length > 0)))
    );
    const isDone = Boolean(
      finishedCleanBySignals ||
        latestLoopExit ||
        exitCode === "NEEDS_YOU" ||
        exitCode === "PASS" ||
        exitCode === "CLEAN" ||
        exitCode === "ESCAPED" ||
        (lastDoneForEc && !isActivelyRunning)
    );
    const isDraftMode = Boolean(rawState?.meta?.draft);

    let truthfulStatus;
    if (isActivelyRunning) {
      truthfulStatus = {
        state: "running",
        badgeText: `Gemini Is Working · ${act.percent ?? 15}%`,
        tone: "royal",
        headline:
          openRealIssues.length > 0
            ? `Gemini Is Fixing ${openRealIssues.length} Bug${openRealIssues.length === 1 ? "" : "s"} (Round ${rawState?.status?.round ?? 0})`
            : act.title || act.step || "Error Checker is running…",
        subtext: act.detail || act.step || "Checking your app, applying fixes, and streaming live verification evidence.",
        userActionTitle: "Nothing needed from you right now",
        userActionText:
          openRealIssues.length > 0
            ? `Gemini is actively working through the ${openRealIssues.length} bug${openRealIssues.length === 1 ? "" : "s"} listed below and will verify every fix automatically. This screen updates live when finished or if your input is needed.`
            : "Gemini is actively running verification checks on your app. This panel will update automatically once findings or fixes are ready.",
        isDone: false,
        percentDisplay: act.percent ?? 15,
      };
    } else if (finishedCleanBySignals) {
      truthfulStatus = {
        state: "completed_clean",
        badgeText: verifierAgreed ? "Complete · Blind Checker Agreed ✓" : "Finished · All Checks Passed ✓",
        tone: "success",
        headline:
          fixedClusters.length > 0
            ? `All Done — ${fixedClusters.length} Bug${fixedClusters.length === 1 ? "" : "s"} Fixed & Independently Verified ✓`
            : "All Done — Zero Blocking Bugs Found ✓",
        subtext:
          agentNote?.note ||
          lastCompleted?.detail ||
          latestLoopExit?.reason ||
          "Every verification check and independent blind audit passed with zero regressions.",
        userActionTitle: fixedClusters.length > 0 ? "Ready for your review & terminal commit" : "No fixes needed — ready to ship",
        userActionText:
          fixedClusters.length > 0
            ? "All verified fixes are applied cleanly to your working tree (Builder Suite never commits automatically). Review what Gemini fixed below, inspect the patch diff if you'd like, and commit in your terminal when ready."
            : "All automated checks and blind verification passed cleanly. You're good to go.",
        isDone: true,
        percentDisplay: 100,
      };
    } else if (decisionsNeeded.length > 0 || exitCode === "NEEDS_YOU") {
      truthfulStatus = {
        state: "completed_needs_you",
        badgeText: decisionsNeeded.length > 0 ? `Action Needed · ${decisionsNeeded.length} Decision${decisionsNeeded.length === 1 ? "" : "s"}` : "Finished · Your Review Needed",
        tone: "warning",
        headline:
          fixedClusters.length > 0 && decisionsNeeded.length > 0
            ? `Run Complete — ${fixedClusters.length} Fix${fixedClusters.length === 1 ? "" : "es"} Verified · ${decisionsNeeded.length} Decision${decisionsNeeded.length === 1 ? "" : "s"} Waiting on You`
            : decisionsNeeded.length > 0
              ? `Action Needed — ${decisionsNeeded.length} Decision${decisionsNeeded.length === 1 ? "" : "s"} Waiting on You`
              : "Run Complete — Ready for Your Review & Sign-Off",
        subtext:
          latestLoopExit?.reason ||
          agentNote?.note ||
          lastCompleted?.detail ||
          "Automated checks finished. Review the items below and pick your next step.",
        userActionTitle: decisionsNeeded.length > 0 ? "Choose an option on each decision card below" : "Review the report below and commit when ready",
        userActionText:
          decisionsNeeded.length > 0
            ? "Gemini paused before touching locked tests or ambiguous specs. One click on your preferred option sends your choice straight to Gemini to wrap up."
            : "Review the verified fixes below or ask Gemini to run a final check.",
        isDone: true,
        percentDisplay: 100,
      };
    } else if (openRealIssues.length > 0) {
      truthfulStatus = {
        state: "needs_fixes",
        badgeText: `Report Ready · ${openRealIssues.length} Bug${openRealIssues.length === 1 ? "" : "s"} Need Fixing`,
        tone: "warning",
        headline: `Found ${openRealIssues.length} Bug${openRealIssues.length === 1 ? "" : "s"} to Fix — Review Gemini's Plan Below`,
        subtext:
          agentNote?.note ||
          `Error Checker identified ${openRealIssues.length} real defect${openRealIssues.length === 1 ? "" : "s"} in Round ${rawState?.status?.round ?? 0}. Review what's broken and what Gemini plans to do below.`,
        userActionTitle: `Review the fix plan below & click "Fix All ${openRealIssues.length} Bugs Now →"`,
        userActionText:
          "Each card below explains what is broken and the exact steps Gemini will take to fix and verify it. Click 'Fix All Bugs Now →' (or fix an individual bug) to proceed.",
        isDone: false,
        percentDisplay: null,
      };
    } else {
      truthfulStatus = {
        state: "paused",
        badgeText: target.hasActiveMarker ? "In Progress" : "Paused · Review Current Findings",
        tone: "neutral",
        headline:
          fixedClusters.length > 0
            ? `${fixedClusters.length} Fix${fixedClusters.length === 1 ? "" : "es"} Verified So Far (Round ${rawState?.status?.round ?? 0})`
            : `QA Sweep Recorded (Round ${rawState?.status?.round ?? 0})`,
        subtext: agentNote?.note || lastCompleted?.detail || "Review the findings below or ask Gemini to continue the QA loop.",
        userActionTitle: "Review findings or resume QA in thread",
        userActionText: "Click 'Ask Gemini to Continue QA →' above to finish remaining checks and blind verification.",
        isDone: false,
        percentDisplay: null,
      };
    }

    // Build clear plain-English "What You Should Do Next" steps
    const recommendedNextSteps = [];
    if (isActivelyRunning) {
      recommendedNextSteps.push(
        "Sit tight — Gemini is actively implementing fixes and running live verification checks right now. You do not need to click anything."
      );
      if (openRealIssues.length > 0) {
        recommendedNextSteps.push(
          `While it runs, you can read Gemini's step-by-step repair plan for each of the ${openRealIssues.length} bug${openRealIssues.length === 1 ? "" : "s"} below.`
        );
      }
    } else {
      if (decisionsNeeded.length > 0) {
        recommendedNextSteps.push(
          `Choose an option on each of the ${decisionsNeeded.length} decision card${decisionsNeeded.length === 1 ? "" : "s"} above so Gemini knows whether to update locked test expectations or keep the original spec.`
        );
      }
      if (openRealIssues.length > 0) {
        recommendedNextSteps.push(
          `Review the ${openRealIssues.length} bug${openRealIssues.length === 1 ? "" : "s"} and Gemini's planned fix steps below, then click "Fix All ${openRealIssues.length} Bugs Now →" to apply and verify them.`
        );
      }
      if (fixedClusters.length > 0) {
        recommendedNextSteps.push(
          `Review the ${fixedClusters.length} verified fix${fixedClusters.length === 1 ? "" : "es"} applied to your working tree${latestCombinedPatch || latestFallbackPatch ? " (click 'View Patch Diff ↗' above to inspect exact code changes)" : ""}.`
        );
      }
      if (isDone) {
        recommendedNextSteps.push(
          "When you're happy with the changes, commit them in your terminal using your configured git/signing setup (Builder Suite never runs autonomous git commits)."
        );
        if (isDraftMode) {
          recommendedNextSteps.push(
            "Optional: Committing the `.qa/master-qa-loop/` spec files alongside your fix locks the QA baseline so future runs graduate from DRAFT to locked release-gate status."
          );
        }
      } else if (openRealIssues.length === 0) {
        recommendedNextSteps.push("Ask Gemini in your chat thread to continue or finish the remaining verification checks.");
      }
    }

    return {
      truthfulStatus,
      roundsCompleted: roundDirs.length,
      latestRound: roundDirs.length ? roundDirs[roundDirs.length - 1].round : (rawState?.status?.round ?? 0),
      totalLedgerEntries: totalEntries,
      loopExit: latestLoopExit,
      fixedClusters,
      decisionsNeeded,
      openRealIssues,
      styleLintGroups,
      totalStyleLintNotices,
      recommendedNextSteps,
      reviewHtmlPath: latestReviewHtml,
      combinedPatchPath: latestCombinedPatch || latestFallbackPatch,
    };
  }

  ecBuildState(opts = {}, rootPaths = [], projectScope = null) {
    const { target, sessions } = this.ecResolveTarget(opts, rootPaths, projectScope);
    if (!target) {
      return {
        hasSession: false,
        activeTarget: null,
        sessions,
        stateHash: "empty",
        state: null,
        humanSummary: null,
      };
    }

    const built = this.engines.ecState.buildDashboardState({
      projectRoot: target.project,
      runDir: target.run,
      sessionDir: target.session,
      againstDir: target.against,
      buildIdCache: this.ecBuildIdCache,
    });
    this.ecLastRegistry = built.registry;
    this.ecLastRegistryByProject.set(this.projectScopeKey(target.project), built.registry);
    const humanSummary = this.ecSynthesizeHumanSummary(target, built.state);

    return {
      hasSession: true,
      activeTarget: target,
      sessions,
      stateHash: built.state.state_hash,
      state: built.state,
      humanSummary,
    };
  }

  ecReadMedia({ token, targetId, projectPath, offset = 0, chunkBytes = 512 * 1024, preview = false }, rootPaths = []) {
    const scope = projectPath || (rootPaths && rootPaths[0]) || null;
    let reg = scope ? this.ecLastRegistryByProject.get(this.projectScopeKey(scope)) : this.ecLastRegistry;
    if (!reg || targetId) {
      this.ecBuildState({ targetId, project: projectPath || undefined }, rootPaths, scope);
      reg = (scope ? this.ecLastRegistryByProject.get(this.projectScopeKey(scope)) : null) || this.ecLastRegistry;
    }
    let entry = reg?.resolve(token);
    if (!entry) {
      // Fallback across all cached project registries in case token came from another target
      for (const r of this.ecLastRegistryByProject.values()) {
        const hit = r?.resolve(token);
        if (hit) {
          entry = hit;
          break;
        }
      }
    }
    if (!entry) throw new Error(`Error Checker media token not found: ${token}`);

    const totalBytes = entry.size;
    const isText = entry.mime.startsWith("text/") || entry.mime.startsWith("application/json");
    const isImage = entry.mime.startsWith("image/") && !entry.attachment;
    const isVideo = entry.mime.startsWith("video/");

    if (preview || isText) {
      const readLen = Math.min(totalBytes, MAX_TEXT_PREVIEW_BYTES);
      const buf = Buffer.alloc(readLen);
      const fd = fs.openSync(entry.absPath, "r");
      try {
        fs.readSync(fd, buf, 0, readLen, 0);
      } finally {
        fs.closeSync(fd);
      }
      return {
        token,
        kind: "text",
        mime: entry.mime,
        totalBytes,
        truncated: totalBytes > MAX_TEXT_PREVIEW_BYTES,
        text: buf.toString("utf8"),
      };
    }

    if (isImage) {
      if (totalBytes > MAX_SCREENSHOT_BYTES) {
        throw new Error("Image exceeds 8 MiB MCP App payload limit.");
      }
      const b64 = fs.readFileSync(entry.absPath).toString("base64");
      return {
        token,
        kind: "image",
        mime: entry.mime,
        totalBytes,
        dataUri: `data:${entry.mime};base64,${b64}`,
      };
    }

    // Video or binary chunked read
    const start = Math.max(0, Math.min(offset, totalBytes));
    const len = Math.max(0, Math.min(chunkBytes, totalBytes - start));
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(entry.absPath, "r");
    try {
      fs.readSync(fd, buf, 0, len, start);
    } finally {
      fs.closeSync(fd);
    }
    return {
      token,
      kind: isVideo ? "video-chunk" : "binary",
      mime: entry.mime,
      totalBytes,
      offset: start,
      bytesRead: len,
      nextOffset: start + len < totalBytes ? start + len : null,
      base64: buf.toString("base64"),
    };
  }

  // ==========================================================================
  // 7. FULL-SUITE ANONYMIZED DEMO SEEDER ("Kestrel Studio (Demo)")
  // ==========================================================================
  seedFullSuiteDemo() {
    this.clearActivity();

    // 1. Seed Feature Builder demo contract with Before/After PNGs
    const sampleDir = path.join(this.dataDir, "demo", "fb-shots");
    const beforeShot = path.join(sampleDir, "before_toolbar.png");
    const afterShot = path.join(sampleDir, "after_r2_toolbar.png");
    makeDemoMockupPng(beforeShot, false);
    makeDemoMockupPng(afterShot, true);

    const fbPath = path.join(this.fbContractsDir, "kestrel-studio-demo.json");
    const fb = this.engines.fbLedger;
    fb.initLedger(fbPath, {
      title: "Kestrel Studio — Timeline Toolbar & Export Polish",
      target: "macOS App · Timeline Toolbar, Preview Inspector & Export Sheet",
    });
    fb.recordBaseline(fbPath, {
      ui: "Top timeline toolbar measures 84px tall with dead vertical padding and an empty right void; inspector drawer clips labels at narrow widths.",
      functionality:
        "Project switcher, timeline scrubber, Cmd+K quick command palette, audio waveform preview, and lossless ProRes export all work.",
      screenshots: [beforeShot],
      protectedAreas: [
        "Left media browser sidebar",
        "Timeline playhead scrub",
        "Cmd+K quick command palette",
        "Lossless export bit-exact parity",
      ],
    });
    fb.addRequirement(fbPath, {
      title: "Tighten top toolbar button channel",
      priority: "critical",
      category: "Layout",
      quote: "Make the top toolbar container tightly hug the action buttons and sit flush right with zero dead padding",
      criteria: "Toolbar channel height <= 36px hugging 24px buttons with <= 6px vertical padding and 0px empty right void",
      verify: "Capture live macOS window PNG, measure channel height & right margin in px, and diff against before_toolbar.png",
      beforeScreenshots: [beforeShot],
      touchedFiles: ["Sources/UI/TimelineToolbarView.swift", "Sources/UI/ThemeTokens.swift"],
    });
    fb.addRequirement(fbPath, {
      title: "Keep media sidebar pinned when maximizing canvas",
      priority: "high",
      category: "Windowing",
      quote: "When maximizing the preview canvas, the left media sidebar and top header must remain visible",
      criteria: "Maximized 1440x900 and 1920x1080 windows retain left sidebar (236px) and sticky header without collapsing",
      verify: "Toggle Maximize across Timeline & Export views and assert sidebar width >= 220px live",
      touchedFiles: ["Sources/UI/WorkspaceSplitView.swift"],
    });
    fb.addRequirement(fbPath, {
      title: "Prevent export sheet label truncation at narrow widths",
      priority: "high",
      category: "Responsive",
      quote: "Fix clipped export preset labels and horizontal scroll inside the Export sheet when resized narrow",
      criteria: "Zero horizontal overflow and all preset labels fit cleanly on one line with 0px clipping",
      verify: "Resize window to 760px width, open Export sheet, and confirm 0px overflow",
      touchedFiles: ["Sources/UI/ExportSheetView.swift"],
    });
    fb.addRequirement(fbPath, {
      title: "Restore keyboard focus on Esc dismiss of export sheet",
      priority: "medium",
      category: "Accessibility",
      quote: "Pressing Escape should close the export sheet and return keyboard focus to the Export button",
      criteria: "Escape closes sheet in < 100ms and focus returns directly to Export trigger",
      verify: "Open Export sheet via keyboard, press Escape, and assert firstResponder returns to Export button",
      touchedFiles: ["Sources/UI/ExportSheetView.swift"],
    });
    fb.setAlignment(fbPath, {
      status: "approved",
      questions: "Should toolbar buttons sit flush right on all window widths?",
      uiOptions: "Option A (Approved): 36px frosted channel flush-right; Option B: Centered pill capsule",
      featureImpacts: "Zero breaking changes to media sidebar or Cmd+K command palette.",
      userFeedback: "Approved Option A — keep the 36px flush-right frosted toolbar.",
    });
    fb.recordCheck(fbPath, {
      id: "REQ-01",
      status: "FAIL",
      evidence: "Captured live PNG after first edit; toolbar container still measured 74px due to inherited min-height.",
    });
    fb.recordCheck(fbPath, {
      id: "REQ-01",
      status: "PASS",
      evidence: "Rebuilt app and inspected live 1440x900 window; after_r2_toolbar.png confirms 36px channel hugging buttons flush right.",
      beforeVsAfter: "84px bloated box -> 36px tight flush-right channel",
      afterScreenshots: [afterShot],
    });
    fb.addNote(fbPath, {
      id: "REQ-01",
      author: "user",
      note: "Looks super crisp — please also verify the narrow window width.",
    });
    fb.addNote(fbPath, {
      id: "REQ-01",
      author: "agent",
      note: "Confirmed symmetrical 16px horizontal padding at both 1440px and 760px widths with zero clipping.",
    });
    fb.recordCheck(fbPath, {
      id: "REQ-02",
      status: "PASS",
      evidence: "Maximized live window at 1440x900 and 1920x1080; left media sidebar stayed 236px wide and top header stayed pinned.",
      beforeVsAfter: "Sidebar collapsed -> 236px sidebar retained across maximize",
    });
    fb.recordCheck(fbPath, {
      id: "REQ-03",
      status: "PARTIAL",
      evidence: "Zero horizontal overflow at 760px width, but 'ProRes 422 HQ' badge wraps onto two lines when codec chip is active.",
      beforeVsAfter: "24px overflow -> 0px overflow (badge wrap fix in progress)",
    });
    fb.updateRequirement(fbPath, {
      id: "REQ-04",
      status: "IN_PROGRESS",
      note: "Wiring focus restoration responder on sheet dismiss",
    });
    fb.recordRegression(fbPath, {
      kind: "ui-drift",
      area: "Left media sidebar & timeline header",
      status: "PASS",
      evidence: "Diffed before_toolbar.png vs after_r2_toolbar.png side-by-side; sidebar width, typography, and spacing identical.",
      screenshots: [afterShot],
    });
    fb.recordRegression(fbPath, {
      kind: "feature",
      area: "Cmd+K quick palette & playhead scrubbing",
      status: "PASS",
      evidence: "Exercised Cmd+K search and timeline scrub interactively; identical responsiveness to baseline.",
    });
    this.fbUpsertContract(fbPath, { id: "kestrel-studio-demo", setActive: true, projectScope: this.ecDemoRoot });

    // 2. Seed Optimizer demo campaign via dd_campaign.py
    const optDemoDir = path.join(this.dataDir, "demo", "kestrel-studio-opt");
    if (isDir(optDemoDir)) fs.rmSync(optDemoDir, { recursive: true, force: true });
    fs.mkdirSync(optDemoDir, { recursive: true });
    const dummyRepo = path.join(this.dataDir, "demo", "kestrel-studio-repo");
    fs.mkdirSync(path.join(dummyRepo, "Sources", "Engine"), { recursive: true });
    fs.writeFileSync(path.join(dummyRepo, "Sources", "Engine", "RenderLoop.swift"), "// baseline\n", "utf8");

    const py = resolvePythonCommand();
    const runDd = (args) =>
      execFileSync(py.bin, [...py.prefix, this.optDdCampaignPy, ...args], {
        encoding: "utf8",
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
      });

    const optSurvey = {
      files_scanned_count: 94,
      subsystems_mapped: [
        {
          name: "Timeline Metal Composite & Seek Pipeline",
          paths: ["Sources/Engine/RenderLoop.swift", "Sources/Engine/SeekCache.swift"],
          stack: "Swift 6.0 + Metal 3 + VideoToolbox",
          bottlenecks_found: ["Per-frame MTLTexture allocation during rapid scrub seeks"],
        },
        {
          name: "Lossless ProRes Export Pipeline",
          paths: ["Sources/Engine/ExportSession.swift", "Sources/Engine/ColorConvert.c"],
          stack: "AVFoundation + VideoToolbox + C/NEON",
          bottlenecks_found: ["Synchronous pixel-buffer color conversion blocking main render queue"],
        },
        {
          name: "Background Audio Waveform Indexer",
          paths: ["Sources/Engine/Waveform.c", "Sources/Engine/ImportQueue.swift"],
          stack: "Accelerate/vDSP + DispatchQueue",
          bottlenecks_found: ["Transient PCM buffer allocations during multi-clip batch import"],
        },
      ],
      dependencies_audited: ["Swift 6.0", "Metal 3", "VideoToolbox", "AVFoundation", "Accelerate/vDSP"],
      lenses_covered: ["codebase", "internal-resource", "external-provider"],
      lens_notes: {
        "external-provider": "Audited all Swift packages and network code; Kestrel Studio is fully local with zero metered external APIs.",
      },
      survey_summary:
        "Complete 94-file architectural audit across timeline compositing, hardware video export, background audio indexing, and dependency manifests to identify lossless optimization ceilings.",
    };
    const optFindings = [
      {
        id: "res_metal_heap_ring",
        topic: "Zero-Copy Metal 3 MTLHeap Ring-Buffered Texture Pooling on Apple Silicon",
        category: "codebase",
        applies_to_items: ["timeline_scrub_fps"],
        queries_run: [
          "Apple Metal 3 MTLHeap placement texture ring buffer avoid makeTexture stall",
          "WWDC Metal unified memory CVMetalTextureCache scrub seek optimization",
        ],
        sources: [
          {
            title: "Apple Developer Docs — Metal Resource Heaps (MTLHeap)",
            url: "https://developer.apple.com/documentation/metal/mtlheap",
            kind: "official-docs",
          },
          {
            title: "Apple Developer Docs — CVMetalTextureCache Zero-Copy Buffers",
            url: "https://developer.apple.com/documentation/corevideo/cvmetaltexturecache",
            kind: "official-docs",
          },
        ],
        key_techniques: [
          "Pre-allocate a private MTLHeap ring buffer sized to max in-flight scrub frames",
          "Lock-free seek-frame cache reusing IOSurface-backed CVMetalTexture handles",
        ],
        expected_impact: "+40% to +90% sustained 4K scrub FPS by removing per-frame texture allocation stalls.",
        lossless_guarantees: "Identical pixel format and bit-exact SHA-256 rendered frame parity.",
        pitfalls_and_tradeoffs: "Requires triple-buffered MTLSharedEvent fencing so in-flight GPU reads are never overwritten.",
      },
      {
        id: "res_vt_double_buffer",
        topic: "Double-Buffered CVPixelBufferPool & Async VideoToolbox Export Pipelining",
        category: "codebase",
        applies_to_items: ["export_encode_latency"],
        queries_run: [
          "VideoToolbox VTCompressionSession async double buffered CVPixelBufferPool macOS",
          "Apple AVAssetWriterInputPixelBufferAdaptor zero copy color conversion",
        ],
        sources: [
          {
            title: "Apple Developer Docs — VideoToolbox VTCompressionSession",
            url: "https://developer.apple.com/documentation/videotoolbox/vtcompressionsession",
            kind: "official-docs",
          },
        ],
        key_techniques: [
          "Overlap GPU composite of frame N+1 with VideoToolbox encode of frame N via CVPixelBufferPool",
          "Move color-space conversion off the main render queue onto dedicated hardware blit pass",
        ],
        expected_impact: "-35% to -55% total 60s reference export latency.",
        lossless_guarantees: "Bit-exact frame checksums and unchanged color/HDR metadata tags.",
        pitfalls_and_tradeoffs: "Pool exhaustion if encoder backpressure is not bounded by a counting semaphore.",
      },
      {
        id: "res_vdsp_waveform",
        topic: "Accelerate vDSP Peak-RMS Reduction & Scratch Buffer Reuse",
        category: "internal-resource",
        applies_to_items: ["waveform_ram_energy"],
        queries_run: [
          "Apple Accelerate vDSP_maxmgv vDSP_rmsqv audio waveform memory reuse",
        ],
        sources: [
          {
            title: "Apple Developer Docs — Accelerate vDSP Vector Operations",
            url: "https://developer.apple.com/documentation/accelerate/vdsp",
            kind: "official-docs",
          },
        ],
        key_techniques: [
          "Reuse per-worker aligned PCM scratch slabs with vDSP vectorized peak/RMS reduction",
        ],
        expected_impact: "Modest (-4% to -8% energy) because batch import is already near NVMe sequential read ceiling.",
        lossless_guarantees: "Exact PCM min/max/RMS values matching baseline reference.",
        pitfalls_and_tradeoffs: "Low ROI relative to timeline & export; verify with untouched baseline before spending quota.",
      },
    ];
    const optRejected = [
      {
        idea: "Half-resolution proxy preview during timeline scrub",
        reason_rejected: "Violates mandatory zero-output-quality-degradation policy (reduces visual sharpness during scrubbing).",
      },
      {
        idea: "Skip HDR transfer-function metadata on intermediate export pass",
        reason_rejected: "Breaks Display-P3 / EDR color accuracy parity checks.",
      },
    ];
    const optItems = [
      {
        id: "timeline_scrub_fps",
        category: "codebase",
        title: "Timeline Scrub & Composite Frame Throughput",
        benchmark_metric: "frames_per_sec",
        benchmark_unit: "fps",
        direction: "maximize",
        benchmark_summary: "Sustained Metal composite fps across 4K multi-track scrubbing with bit-exact frame hashes.",
        researched_mechanisms: [
          "Pre-allocated Metal 3 MTLHeap ring-buffered texture pool",
          "Lock-free seek cache reusing IOSurface CVMetalTexture handles",
        ],
        research_refs: ["res_metal_heap_ring"],
        files_involved: ["Sources/Engine/RenderLoop.swift", "Sources/Engine/SeekCache.swift"],
        estimated_hours: 1.5,
        cost_or_resource_driver: "Per-frame texture reallocation during scrub seeks",
        may_affect_output_quality: false,
      },
      {
        id: "export_encode_latency",
        category: "codebase",
        title: "Lossless Export Sheet Encoding Latency",
        benchmark_metric: "export_ms",
        benchmark_unit: "ms",
        direction: "minimize",
        benchmark_summary: "Total wall-clock ms to export 60s reference timeline with identical SHA-256 frames.",
        researched_mechanisms: [
          "Double-buffered CVPixelBufferPool overlapping GPU composite + VideoToolbox encode",
          "Async hardware color-space blit off main render queue",
        ],
        research_refs: ["res_vt_double_buffer"],
        files_involved: ["Sources/Engine/ExportSession.swift", "Sources/Engine/ColorConvert.c"],
        estimated_hours: 1.25,
        cost_or_resource_driver: "Synchronous color-space copy on main render queue",
        may_affect_output_quality: false,
      },
      {
        id: "waveform_ram_energy",
        category: "internal-resource",
        title: "Background Waveform Peak RAM & CPU Energy",
        benchmark_metric: "energy_mj_per_clip",
        benchmark_unit: "mJ/clip",
        direction: "minimize",
        benchmark_summary: "Peak unified memory (MB) and CPU energy (mJ) per imported clip with exact PCM samples.",
        researched_mechanisms: [
          "Aligned reusable PCM scratch slabs + Accelerate vDSP vectorized peak/RMS reduction",
        ],
        research_refs: ["res_vdsp_waveform"],
        files_involved: ["Sources/Engine/Waveform.c"],
        estimated_hours: 1.25,
        cost_or_resource_driver: "Transient audio buffer allocations during batch import",
        may_affect_output_quality: true,
      },
    ];
    const optOptions = [
      {
        id: "option_a",
        label: "Option A — Task Area Only (Timeline + Export)",
        scope_summary: "Optimize only the Timeline & Export hot paths touched by Feature Builder.",
        includes_items: ["timeline_scrub_fps", "export_encode_latency"],
        estimated_hours: 2.75,
        fleet_size: 3,
      },
      {
        id: "option_b",
        label: "Option B — Entire App (+ Background Energy)",
        scope_summary: "All 3 benchmarkable targets across timeline, export, and background audio energy.",
        includes_items: ["timeline_scrub_fps", "export_encode_latency", "waveform_ram_energy"],
        extends_option: "option_a",
        estimated_hours: 4.0,
        fleet_size: 4,
      },
    ];
    const optForecasts = [
      {
        id: "timeline_scrub_fps",
        title: "Timeline Scrub & Composite Frame Throughput",
        baseline_display: "44.2 fps median (n=4, σ̂=0.9%)",
        modest_display: "62.0 fps (+40.3%)",
        ambitious_display: "84.0 fps (+90.0%)",
        expected_gain_summary: "Ring-buffered Metal texture pool + lock-free seek cache eliminates allocation stalls losslessly.",
        roi_verdict: "High ROI",
        recommended: true,
        modest_hours: 1.25,
        ambitious_hours: 2.5,
        fleet_size: 3,
      },
      {
        id: "export_encode_latency",
        title: "Lossless Export Sheet Encoding Latency",
        baseline_display: "4,820 ms median (n=4)",
        modest_display: "3,120 ms (-35.3%)",
        ambitious_display: "2,180 ms (-54.8%)",
        expected_gain_summary: "Double-buffered CVPixelBuffer pipeline removes main-queue stalls with bit-exact output.",
        roi_verdict: "High ROI",
        recommended: true,
        modest_hours: 1.0,
        ambitious_hours: 2.0,
        fleet_size: 2,
      },
      {
        id: "waveform_ram_energy",
        title: "Background Waveform Peak RAM & CPU Energy",
        baseline_display: "18.4 mJ/clip · 210 MB peak",
        modest_display: "17.6 mJ/clip (-4.3%)",
        ambitious_display: "16.9 mJ/clip (-8.2%)",
        expected_gain_summary: "Already near disk read ceiling; skip to save weekly Ultra quota for high-ROI wins.",
        roi_verdict: "Low ROI · Skip",
        recommended: false,
        modest_hours: 1.25,
        ambitious_hours: 2.25,
        fleet_size: 2,
      },
    ];
    const optAsmAddon = {
      backend: "Lean 4 Arm64 Kernel-Checked Observational Equivalence + Build-Time .s Linking",
      summary:
        "Optional extra-token pass rewriting 2 profiled pure-CPU Arm64 inner loops beyond clang -O3 with kernel-checked bit-exact equivalence (100% lossless).",
      eligible_functions: [
        { symbol: "_yuv_to_rgb_tile_arm64", file: "Sources/Engine/ColorConvert.c", instructions: 52, note: "pure leaf loop" },
        { symbol: "_peak_rms_block_arm64", file: "Sources/Engine/Waveform.c", instructions: 44, note: "pure leaf loop" },
      ],
      toolchain_ready: true,
      prerequisites_missing: [],
      extra_hours: 2.5,
      fleet_size: 2,
    };

    try {
      runDd([
        "record-research", "--campaign-dir", optDemoDir, "--platform", "macos", "--scope", "entire-app",
        "--codebase-survey", JSON.stringify(optSurvey),
        "--research-findings", JSON.stringify(optFindings),
        "--rejected-ideas", JSON.stringify(optRejected),
      ]);
      runDd([
        "record-discovery", "--campaign-dir", optDemoDir, "--platform", "macos", "--fleet-size", "3",
        "--items", JSON.stringify(optItems), "--options", JSON.stringify(optOptions),
        "--assembly-addon", JSON.stringify(optAsmAddon),
      ]);
      runDd([
        "init", "--campaign-dir", optDemoDir, "--project-name", "Kestrel Studio (Demo)", "--platform", "macos",
        "--repo-root", dummyRepo, "--metric-name", "frames_per_sec", "--direction", "maximize",
        "--true-eval-cmd", "swift test --filter TimelineBench", "--correctness-cmd", "swift test",
        "--surrounding-check-cmd", "swift test --filter SurroundingFeatures", "--ui-check-cmd", "swift test --filter UIParity",
        "--quality-check-cmd", "swift test --filter BitExactHash", "--has-ui", "--allowlist", "Sources/",
        "--domain-profile", "desktop-app", "--budget-hours", "2.5", "--max-hours", "4.0", "--fleet-size", "3", "--force",
      ]);
      runDd([
        "record-baseline", "--campaign-dir", optDemoDir, "--baseline-snapshot-hash", "base0001k9a4",
        "--surrounding-features", JSON.stringify([
          { id: "feat_cmdk", name: "Cmd+K Command Palette", verified_on_baseline: true },
          { id: "feat_export", name: "Lossless ProRes Export", verified_on_baseline: true },
        ]),
        "--ui-checks", JSON.stringify([{ id: "ui_toolbar", view: "Timeline Toolbar", viewport: "1440x900", verified_on_baseline: true }]),
        "--quality-checks", JSON.stringify([{ id: "qual_sha256", output_artifact: "export_frame_sha256", tolerance: "exact", verified_on_baseline: true }]),
      ]);
      for (const sc of ["43.9", "44.5", "44.1", "44.3"]) {
        runDd([
          "record-eval", "--campaign-dir", optDemoDir, "--target-id", "baseline", "--snapshot-hash", "base0001k9a4",
          "--score", sc, "--func-verified", "--ui-verified", "--quality-verified", "--seconds", "18",
        ]);
      }
      runDd([
        "set-goals", "--campaign-dir", optDemoDir, "--metric-name", "frames_per_sec", "--unit", "fps",
        "--direction", "maximize", "--baseline-value", "44.2",
        "--modest-target", "62.0", "--modest-hours", "1.25",
        "--modest-rationale", "Ring-buffered Metal texture pool + pre-allocated command buffers with bit-exact frame hashes.",
        "--ambitious-target", "84.0", "--ambitious-hours", "2.5",
        "--ambitious-rationale", "Lock-free seek prefetch + double-buffered CVPixelBuffer export + SIMD NEON alpha blend.",
        "--fleet-size", "3", "--project-forecasts", JSON.stringify(optForecasts),
      ]);
      runDd(["select-goal", "--campaign-dir", optDemoDir, "--choice", "ambitious"]);
      runDd([
        "register-yardstick", "--campaign-dir", optDemoDir, "--yardstick-id", "y_metal_pool", "--target-id", "timeline_scrub_fps",
        "--worker-id", "w1", "--kind", "reduced-inputs", "--w-t", "0.62", "--yardstick-sec", "0.5", "--true-eval-sec", "18.4",
        "--includes-regression-smoke", "--includes-quality-guard",
      ]);
      for (const [sh, yScore, trueScore] of [
        ["snap_1a_pool", 58.2, "58.4"],
        ["snap_1b_prefetch", 71.0, "71.5"],
        ["snap_2_combined", 85.8, "86.1"],
      ]) {
        runDd(["record-yardstick-eval", "--campaign-dir", optDemoDir, "--yardstick-id", "y_metal_pool", "--worker-id", "w1", "--snapshot-hash", sh, "--score", String(yScore)]);
        runDd(["record-eval", "--campaign-dir", optDemoDir, "--target-id", "timeline_scrub_fps", "--yardstick-id", "y_metal_pool", "--snapshot-hash", sh, "--score", trueScore, "--func-verified", "--ui-verified", "--quality-verified", "--seconds", "18"]);
      }
      runDd([
        "document-win", "--campaign-dir", optDemoDir, "--snapshot-hash", "snap_2_combined", "--target-id", "timeline_scrub_fps",
        "--title", "Ring-Buffered Metal Texture Pool + Lock-Free Seek Prefetch",
        "--what-changed", "Replaced per-frame MTLTexture allocation with a fixed 12-slot texture ring and deterministic seek epoch prefetch.",
        "--why-it-worked", "Eliminated GPU allocation stalls (+94.8% fps, 44.2 -> 86.1 fps) with 0 UI regressions and bit-exact frame SHA-256.",
        "--before-value", "44.2", "--after-value", "86.1", "--unit", "fps",
        "--files-changed", "Sources/Engine/RenderLoop.swift", "Sources/UI/TimelineToolbarView.swift",
      ]);
      this.optAppendThreadMessage(
        optDemoDir,
        "agent",
        "Crossed the Ambitious Goal (86.1 fps, +94.8% lossless) on the Task-Area scope with 0 regressions. Ready to hand off to 3. Error Checker.",
        "status"
      );
      this.optSetActiveCampaign(optDemoDir, { label: "Kestrel Studio (Demo)", projectPath: this.ecDemoRoot, setActive: true });
    } catch {
      // keep demo resilient even if python3 is unavailable
    }

    // 3. Seed Error Checker multi-round synthetic demo session
    if (isDir(this.ecDemoRoot)) fs.rmSync(this.ecDemoRoot, { recursive: true, force: true });
    fs.mkdirSync(this.ecDemoRoot, { recursive: true });
    const ecDemo = this.engines.ecDemo.createDemoSession(this.ecDemoRoot, { includeRound1: true });
    this.ecRememberTarget({
      id: sha16(`session|${ecDemo.sessionDir}`),
      label: "Kestrel Studio (Demo) · QA Loop",
      isDemo: true,
      mode: "session",
      project: ecDemo.root,
      session: ecDemo.sessionDir,
      run: null,
      against: null,
      hasActiveMarker: false,
    });

    // 4. Confirm Demo Project & Full 1 -> 2 -> 3 Pipeline
    this.saveProjectState({
      detected: true,
      confirmed: true,
      confirmedAt: utcNow(),
      sourceType: "demo",
      projectName: "Kestrel Studio (Demo)",
      localPath: ecDemo.root,
      githubUrl: "https://github.com/wildwoodai/kestrel-studio-demo",
      githubSlug: "wildwoodai/kestrel-studio-demo",
      isGitRepo: true,
      branch: "main",
      gitBranches: ["main", "feat/timeline-polish"],
      gitDirtyCount: 0,
      platform: "macos",
      confidence: "high",
      frameworks: ["SwiftUI", "AppKit", "Metal", "Xcode"],
      reasons: [
        "Loaded built-in anonymized full-suite demo across all 3 tools",
        "Includes Before/After diffs, ROI forecasts, wins, and 4-pillar QA evidence",
      ],
      existingArtifacts: { hasErrorCheckerConfig: true, hasOptimizerDir: true },
    });

    this.confirmWorkflow({
      featureBuilder: true,
      optimizer: true,
      errorChecker: true,
      optimizerScope: "task-area",
      errorCheckerScope: "entire-app",
      errorCheckerMode: "loop",
      taskBrief: "Polish timeline toolbar geometry, maximize canvas layout, and export sheet responsiveness.",
      customFocusArea: "Sources/UI/TimelineToolbarView.swift, Sources/UI/ExportSheetView.swift",
      branchStrategy: "new",
      targetBranch: "builder-suite/timeline-polish",
      orchestrationMode: "swarm-teamwork",
      projectPath: ecDemo.root,
    });
    this.clearActivity(ecDemo.root);
  }

  // ==========================================================================
  // 8. UNIFIED SUITE PAYLOAD (for open_builder_suite & bs_get_state — Strictly Scoped!)
  // ==========================================================================
  buildUnifiedPayload({
    attachedRoots = [],
    projectScope = null,
    focusScreen = null,
    focusSubview = null,
    focusId = null,
    optOpts = {},
    ecOpts = {},
  } = {}) {
    const validRoots = (attachedRoots || []).filter((r) => isDir(r));
    const effectiveScope =
      (projectScope && String(projectScope).trim() ? String(projectScope).trim() : "") ||
      validRoots[0] ||
      null;
    const project = this.readProjectState(effectiveScope);
    if (project.localPath && project.sourceType !== "demo" && isDir(project.localPath)) {
      const liveGit = this.getLiveGitMetadata(project.localPath);
      if (liveGit) {
        project.isGitRepo = liveGit.isGitRepo;
        if (liveGit.branch) project.branch = liveGit.branch;
        project.gitBranches = liveGit.gitBranches;
        project.gitDirtyCount = liveGit.gitDirtyCount;
      }
    }
    const resolvedScope = project.localPath || project.githubSlug || project.githubUrl || project.projectName || effectiveScope || null;
    const workflow = this.readWorkflowState(resolvedScope);
    let activity = this.readActivity(resolvedScope);
    const lastCompletedActivity = this.readLastCompletedActivity(resolvedScope);
    const agentNote = this.readAgentNote(resolvedScope);
    const featureBuilder = this.fbBuildState(null, resolvedScope);
    const optimizer = this.optBuildState(optOpts?.campaignDir || "", resolvedScope);
    const errorChecker = this.ecBuildState(
      { ...(ecOpts || {}), project: ecOpts?.project || project.localPath || undefined },
      validRoots,
      resolvedScope
    );

    // Truthfulness guards: detect when an OLDER Optimizer assessment is being displayed while a fresh run is underway or unconfirmed
    if (optimizer?.has_campaign && project.sourceType !== "demo") {
      const campTs = Date.parse(optimizer.assessment_recorded_at || "");
      const wfTs = Date.parse(workflow.confirmedAt || "");
      const actIsFreshOpt = Boolean(
        activity?.active &&
          activity.tool === "optimizer" &&
          (activity.kind === "launching" || activity.kind === "discovering")
      );
      const actTs = actIsFreshOpt ? Date.parse(activity.startedAt || "") : NaN;
      const olderThanFreshActivity = actIsFreshOpt && (Number.isNaN(campTs) || (!Number.isNaN(actTs) && campTs < actTs - 5000));
      const olderThanConfirmedWorkflow =
        workflow.confirmed &&
        workflow.tools.optimizer &&
        workflow.assessmentDecision !== "reuse" &&
        !Number.isNaN(wfTs) &&
        (Number.isNaN(campTs) || campTs < wfTs - 15000);
      const olderThanHalfHourUnacked =
        workflow.assessmentDecision !== "reuse" &&
        !Number.isNaN(campTs) &&
        Date.now() - campTs > 30 * 60 * 1000 &&
        !(optimizer.wins && optimizer.wins.length > 0);

      optimizer.fresh_assessment_running = Boolean(olderThanFreshActivity);
      optimizer.is_previous_assessment = Boolean(
        workflow.assessmentDecision !== "reuse" &&
          (olderThanFreshActivity || olderThanConfirmedWorkflow || olderThanHalfHourUnacked)
      );
    } else if (optimizer) {
      optimizer.fresh_assessment_running = false;
      optimizer.is_previous_assessment = false;
    }

    // Only clear "launching" banner when a FRESH campaign (not an older pre-existing one) has arrived!
    if (
      activity?.active &&
      activity.tool === "optimizer" &&
      activity.kind === "launching" &&
      optimizer?.has_campaign &&
      !optimizer.is_previous_assessment
    ) {
      activity = null;
    }
    if (activity?.active && activity.tool === "feature-builder" && activity.kind === "launching" && featureBuilder?.hasContract) {
      activity = null;
    }
    if (
      activity?.active &&
      activity.tool === "error-checker" &&
      errorChecker?.humanSummary?.truthfulStatus?.isDone &&
      errorChecker.humanSummary.loopExit?.ts
    ) {
      const actTs = Date.parse(activity.updatedAt || activity.startedAt || "");
      const exitTs = Date.parse(errorChecker.humanSummary.loopExit.ts);
      if (!Number.isNaN(actTs) && !Number.isNaN(exitTs) && exitTs >= actTs) {
        activity = null;
      }
    }

    // Determine sensible default screen if not explicitly forced
    let recommendedScreen = "setup-project";
    if (project.confirmed && !workflow.confirmed) {
      recommendedScreen = "setup-tools";
    } else if (project.confirmed && workflow.confirmed) {
      recommendedScreen = workflow.activeStage || workflow.order[0] || "feature-builder";
    }

    // Build cross-tool handoff summary (Feature Builder -> Optimizer -> Error Checker)
    const handoffFiles = Array.from(
      new Set([
        ...(featureBuilder.touchedFiles || []),
        ...(workflow.customFocusArea
          ? workflow.customFocusArea
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : []),
      ])
    );

    const handoff = {
      touchedFiles: handoffFiles,
      protectedAreas: featureBuilder.ledger?.baseline?.protectedAreas || [],
      featureContractTitle: featureBuilder.ledger?.title || "",
      featureGatesPassed: featureBuilder.evaluation?.passed || false,
      optimizerWinsCount: (optimizer.wins || []).length,
      errorCheckerVerdict: errorChecker.state?.status?.exit_status || errorChecker.state?.status?.gate_status || null,
    };

    return {
      version: "1.0.0",
      serverTime: utcNow(),
      platforms: PLATFORMS,
      attachedRoots: (attachedRoots || []).filter((r) => isDir(r)),
      project,
      workflow,
      handoff,
      activity,
      lastCompletedActivity,
      agentNote,
      focusScreen: focusScreen || recommendedScreen,
      focusSubview: focusSubview || null,
      focusId: focusId || null,
      featureBuilder,
      optimizer,
      errorChecker,
    };
  }
}

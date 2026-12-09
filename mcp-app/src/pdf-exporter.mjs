/**
 * pdf-exporter.mjs — Wildwood Design System v2027.4 Print-Quality PDF Exporter for Builder Suite Optimizer
 *
 * Generates a beautifully formatted, self-contained HTML report matching Builder Suite's
 * Midnight Navy & Alabaster Frost aesthetic and renders it to a crisp vector PDF using
 * locally installed Chrome / Chromium / Edge (`--print-to-pdf`). Falls back cleanly to a
 * print-ready standalone HTML file if no Chromium binary is installed.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const MAX_SYMLINK_HOPS = 16;
const ORPHAN_PROFILE_RE = /^(?:bs-pdf-chrome-|mqa-chrome-profile-|bs-[a-z0-9_-]*chrome-)/i;
const activePdfChromeProcs = new Map();
let pdfExitCleanupInstalled = false;

function killProcessTreeSync(pid, sig = "SIGKILL") {
  if (!Number.isInteger(pid) || pid <= 1) return;
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", timeout: 3000 });
      return;
    } catch {
      // fall through
    }
  } else {
    try {
      process.kill(-pid, sig);
      return;
    } catch {
      // fallback to direct PID
    }
  }
  try {
    process.kill(pid, sig);
  } catch {
    // already exited
  }
}

function cleanupActivePdfChromeSync() {
  for (const [pid, meta] of Array.from(activePdfChromeProcs.entries())) {
    killProcessTreeSync(pid, "SIGKILL");
    if (meta?.profileDir) {
      try {
        fs.rmSync(meta.profileDir, { recursive: true, force: true });
      } catch {
        // best-effort
      }
    }
    activePdfChromeProcs.delete(pid);
  }
}

function installPdfExitCleanup() {
  if (pdfExitCleanupInstalled) return;
  pdfExitCleanupInstalled = true;
  process.on("exit", () => cleanupActivePdfChromeSync());
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(sig, () => {
      cleanupActivePdfChromeSync();
      if (process.listenerCount(sig) <= 1) {
        process.exit(sig === "SIGINT" ? 130 : sig === "SIGHUP" ? 129 : 143);
      }
    });
  }
}

/**
 * Safely reap ONLY orphaned (`PPID === 1`) Builder Suite / MQA headless Chrome processes
 * whose `--user-data-dir` resides inside `os.tmpdir()` with a known temp profile prefix.
 * Never touches the user's real Chrome window or active child processes (`PPID !== 1`).
 */
export function reapOrphanedBuilderSuiteChrome() {
  if (process.platform === "win32") return { reapedPids: [], removedDirs: [] };
  const tmpRoots = new Set();
  for (const raw of [os.tmpdir(), "/tmp"]) {
    if (!raw) continue;
    tmpRoots.add(path.resolve(raw));
    try {
      tmpRoots.add(fs.realpathSync(raw));
    } catch {
      // ignore
    }
  }
  const isInsideTmp = (dirPath) => {
    if (!dirPath) return false;
    const resolved = path.resolve(dirPath);
    for (const root of tmpRoots) {
      const rel = path.relative(root, resolved);
      if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
        const topSeg = rel.split(path.sep)[0] || "";
        if (ORPHAN_PROFILE_RE.test(topSeg)) return true;
      }
    }
    return false;
  };

  let psOut = "";
  try {
    const r = spawnSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8", timeout: 3000 });
    if (r.status !== 0 || !r.stdout) return { reapedPids: [], removedDirs: [] };
    psOut = r.stdout;
  } catch {
    return { reapedPids: [], removedDirs: [] };
  }

  const orphanRoots = new Set();
  const orphanProfileDirs = new Set();
  const rows = [];
  for (const line of psOut.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const m = trimmed.match(/^(\d+)\s+(\d+)\s+(.*)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    const cmd = m[3];
    rows.push({ pid, ppid, cmd });
    if (ppid !== 1 || activePdfChromeProcs.has(pid)) continue;
    if (!/(?:Chrome|Chromium|chrome-headless-shell|Microsoft Edge|Brave Browser|msedge|brave)/i.test(cmd)) continue;
    const udm = cmd.match(/--user-data-dir=([^\s]+)/);
    if (!udm) continue;
    if (isInsideTmp(udm[1]) && (cmd.includes("--headless") || cmd.includes("chrome-headless-shell") || cmd.includes("--type="))) {
      orphanRoots.add(pid);
      orphanProfileDirs.add(udm[1]);
    }
  }

  if (orphanRoots.size === 0) return { reapedPids: [], removedDirs: [] };

  const toKill = new Set(orphanRoots);
  for (const row of rows) {
    if (orphanRoots.has(row.ppid)) {
      toKill.add(row.pid);
    } else {
      const udm = row.cmd.match(/--user-data-dir=([^\s]+)/);
      if (udm && orphanProfileDirs.has(udm[1]) && !activePdfChromeProcs.has(row.pid)) {
        toKill.add(row.pid);
      }
    }
  }

  const reapedPids = [];
  for (const pid of toKill) {
    try {
      process.kill(pid, "SIGKILL");
      reapedPids.push(pid);
    } catch {
      // ignore
    }
  }
  const removedDirs = [];
  for (const dir of orphanProfileDirs) {
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
        removedDirs.push(dir);
      }
    } catch {
      // ignore
    }
  }
  return { reapedPids, removedDirs };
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

function assertNotSymlink(filePath) {
  try {
    if (fs.lstatSync(filePath).isSymbolicLink()) {
      throw new Error(`Forbidden: refusing to write through symlink: ${filePath}`);
    }
  } catch (err) {
    if (err && err.code !== "ENOENT") throw err;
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

function esc(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function slugify(str) {
  return (
    String(str || "project")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "project"
  );
}

function isCompositeIndexUnit(unit, metricName) {
  return /\bindex\b|x0\s*=\s*100|composite|weighted/i.test(`${unit || ""} ${metricName || ""}`);
}

function formatGainBadge(f) {
  const raw = String(f?.roi_verdict || "").trim();
  const norm = raw.toLowerCase();
  if (norm === "high" || norm === "high roi" || norm === "high gain" || norm === "strong") {
    return { label: "High Gain", cls: "pill-success" };
  }
  if (norm === "medium" || norm === "med" || norm === "moderate" || norm === "medium roi" || norm === "moderate gain") {
    return { label: "Moderate Gain", cls: "pill-royal" };
  }
  if (norm === "low" || norm === "small" || norm === "low roi" || norm === "small gain") {
    return { label: "Small Gain", cls: "pill-warning" };
  }
  if (norm === "skip" || norm === "none" || norm === "noise" || f?.recommended === false) {
    return { label: "Skip (Low ROI)", cls: "pill-warning" };
  }
  return {
    label: raw || (f?.recommended ? "High Gain" : "Skip (Low ROI)"),
    cls: f?.recommended ? "pill-success" : "pill-warning",
  };
}

function formatReadableDate(iso) {
  if (!iso) return new Date().toLocaleString();
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function findPlaywrightHeadlessShell() {
  const cacheRoots =
    process.platform === "darwin"
      ? [path.join(os.homedir(), "Library", "Caches", "ms-playwright")]
      : process.platform === "linux"
        ? [path.join(os.homedir(), ".cache", "ms-playwright")]
        : [];
  for (const root of cacheRoots) {
    if (!fs.existsSync(root)) continue;
    try {
      const dirs = fs
        .readdirSync(root)
        .filter((d) => d.startsWith("chromium_headless_shell-"))
        .sort()
        .reverse();
      for (const d of dirs) {
        const base = path.join(root, d);
        const subdirs =
          process.platform === "darwin"
            ? ["chrome-headless-shell-mac-arm64", "chrome-headless-shell-mac-x64", "chrome-mac"]
            : ["chrome-linux", "chrome-headless-shell-linux64"];
        for (const sub of subdirs) {
          const bin = path.join(base, sub, "chrome-headless-shell");
          if (fs.existsSync(bin) && fs.statSync(bin).isFile()) {
            return { path: bin, isHeadlessShell: true };
          }
        }
      }
    } catch {
      // ignore
    }
  }
  return null;
}

function findChromeBinary() {
  const headlessShell = findPlaywrightHeadlessShell();
  if (headlessShell) return headlessShell;

  const candidates =
    process.platform === "darwin"
      ? [
          // Prefer Chromium over branded Google Chrome on macOS so LaunchServices never sees com.google.Chrome
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        ]
      : process.platform === "win32"
        ? [
            path.join(process.env["PROGRAMFILES"] || "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
            path.join(process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
            path.join(process.env["LOCALAPPDATA"] || "", "Google", "Chrome", "Application", "chrome.exe"),
            path.join(process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", "Microsoft", "Edge", "Application", "msedge.exe"),
          ]
        : [
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/snap/bin/chromium",
            "/usr/bin/google-chrome",
            "/usr/bin/google-chrome-stable",
          ];

  for (const c of candidates) {
    if (c && fs.existsSync(c)) return { path: c, isHeadlessShell: false };
  }
  return null;
}

/** Run headless Chromium `--print-to-pdf` in an isolated process group with guaranteed zero-orphan teardown. */
async function runHeadlessPdfExport(chromeInfo, { tmpHtml, tmpOut, profileDir, timeoutMs = 30000 }) {
  installPdfExitCleanup();
  const args = [
    ...(chromeInfo.isHeadlessShell ? [] : ["--headless=new"]),
    "--disable-gpu",
    "--no-sandbox",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-sync",
    "--disable-background-networking",
    `--user-data-dir=${profileDir}`,
    "--no-pdf-header-footer",
    `--print-to-pdf=${tmpOut}`,
    pathToFileURL(tmpHtml).href,
  ];

  const proc = spawn(chromeInfo.path, args, {
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  activePdfChromeProcs.set(proc.pid, { profileDir });

  let stderrBuf = "";
  proc.stderr?.on("data", (c) => {
    stderrBuf += c.toString("utf8");
    if (stderrBuf.length > 8192) stderrBuf = stderrBuf.slice(-4096);
  });

  let timedOut = false;
  let timer = null;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        killProcessTreeSync(proc.pid, "SIGTERM");
        setTimeout(() => killProcessTreeSync(proc.pid, "SIGKILL"), 1200).unref();
      }, timeoutMs);
      proc.once("error", (err) => reject(err));
      proc.once("exit", (code, signal) => {
        if (timedOut) {
          reject(new Error(`Headless PDF export timed out after ${timeoutMs}ms.`));
        } else if (code !== 0) {
          reject(new Error(`Headless PDF export failed (code=${code}, signal=${signal || "none"}): ${stderrBuf.trim()}`));
        } else {
          resolve();
        }
      });
    });
  } finally {
    if (timer) clearTimeout(timer);
    // Guarantee zero lingering helper/renderer processes in this process group before returning
    killProcessTreeSync(proc.pid, "SIGKILL");
    activePdfChromeProcs.delete(proc.pid);
  }
}

function formatTradeoffPriorityLabel(priority) {
  switch (String(priority || "pareto-choose")) {
    case "performance":
      return "Speed Wins Ties";
    case "efficiency":
      return "Hardware Efficiency Wins Ties";
    case "cost":
      return "Lower Cloud Bills Win Ties";
    case "pareto-choose":
    default:
      return "Show Side-by-Side Trade-Offs (Decide Per Target)";
  }
}

function formatCloudAuthBadge(authStatus) {
  switch (String(authStatus || "")) {
    case "signed-in":
      return { label: "Signed In ✓", cls: "pill-success" };
    case "api-key-present":
      return { label: "API Key Present", cls: "pill-royal" };
    case "not-signed-in":
      return { label: "Not Signed In", cls: "pill-warning" };
    case "cli-missing":
      return { label: "CLI Not Installed", cls: "pill-warning" };
    case "dashboard-only":
    default:
      return { label: "Dashboard Billing", cls: "" };
  }
}

function formatUsdMonthly(val) {
  if (val === null || val === undefined || val === "") return "—";
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return "—";
  return `$${n.toLocaleString("en-US", { maximumFractionDigits: n % 1 === 0 ? 0 : 2 })}/mo`;
}

export function buildOptimizerReportHtml({ project, workflow, optimizer }) {
  const projectName = optimizer?.contract?.project_name || project?.projectName || "Project";
  const platformLabel = project?.platformLabel || project?.platform || "App";
  const scopeLabel =
    workflow?.optimizerScope === "entire-app"
      ? "Entire App Scope"
      : workflow?.tools?.featureBuilder
        ? "Task-Related Area Scope"
        : "Focused Module Scope";

  const criteria = optimizer?.criteria || null;
  const cloudBaselines = optimizer?.cloudBaselines || null;
  const cloudProviders = Array.isArray(cloudBaselines?.providers) ? cloudBaselines.providers : [];
  const dossier = optimizer?.research_dossier || null;
  const survey = dossier?.codebase_survey || null;
  const findings = Array.isArray(dossier?.research_findings) ? dossier.research_findings : [];
  const rejected = Array.isArray(dossier?.rejected_ideas) ? dossier.rejected_ideas : [];
  const stats = dossier?.stats || {};
  const items = Array.isArray(optimizer?.discovery?.items) ? optimizer.discovery.items : [];
  const options = Array.isArray(optimizer?.discovery?.options) ? optimizer.discovery.options : [];
  const goals = optimizer?.goals || null;
  const forecasts = Array.isArray(goals?.project_forecasts) ? goals.project_forecasts : [];
  const wins = Array.isArray(optimizer?.wins) ? optimizer.wins : [];

  const activeGoalLabels = [];
  if (criteria?.goals?.performance) activeGoalLabels.push("Improve Performance");
  if (criteria?.goals?.efficiency) activeGoalLabels.push("Improve Efficiency");
  if (criteria?.goals?.cost) activeGoalLabels.push("Lower Costs");

  const showCriteriaOrCloud = Boolean(criteria?.confirmed || cloudProviders.length > 0);
  const perTargetPicks =
    criteria?.perTargetTradeoffs && typeof criteria.perTargetTradeoffs === "object"
      ? Object.entries(criteria.perTargetTradeoffs).filter(([k, v]) => k && v)
      : [];
  const totalTrackedMonthlySpend = cloudProviders
    .filter((p) => !p?.skipped && Number.isFinite(Number(p?.monthlySpendUsd)))
    .reduce((sum, p) => sum + Number(p.monthlySpendUsd), 0);
  const hasAnyMonthlySpend = cloudProviders.some(
    (p) => !p?.skipped && p?.monthlySpendUsd !== null && p?.monthlySpendUsd !== undefined && Number.isFinite(Number(p.monthlySpendUsd))
  );

  const criteriaAndCloudHtml = showCriteriaOrCloud
    ? `
    <section class="section">
      <h2>Optimization Goals, Trade-Off Priority &amp; Cloud Usage Baselines</h2>
      <div class="card avoid-break" style="gap:9px;">
        <div class="card-head">
          <div>
            <div class="mini-label">Confirmed Optimization Criteria</div>
            <div class="chip-row" style="margin-top:4px;">
              ${
                activeGoalLabels.length
                  ? activeGoalLabels
                      .map((lbl) => `<span class="pill ${lbl === "Lower Costs" ? "pill-success" : "pill-royal"}">${esc(lbl)}</span>`)
                      .join("")
                  : `<span class="pill">Performance (Default)</span>`
              }
            </div>
          </div>
          <div style="text-align:right;">
            <div class="mini-label">Trade-Off Tie-Breaker</div>
            <span class="pill pill-royal">${esc(formatTradeoffPriorityLabel(criteria?.tradeoffPriority))}</span>
          </div>
        </div>
        ${
          criteria?.notes
            ? `
            <div class="sub-box">
              <div class="mini-label">Guardrails &amp; Constraints</div>
              <div class="small-text">${esc(criteria.notes)}</div>
            </div>
          `
            : ""
        }
        ${
          perTargetPicks.length
            ? `
            <div class="sub-box">
              <div class="mini-label">Per-Target Trade-Off Selections</div>
              <div class="chip-row" style="margin-top:3px;">
                ${perTargetPicks
                  .map(([tid, optId]) => {
                    const matchedItem = items.find((it) => it.id === tid);
                    const matchedOpt = Array.isArray(matchedItem?.tradeoff_options)
                      ? matchedItem.tradeoff_options.find((o) => o.id === optId)
                      : null;
                    const itemLabel = matchedItem?.title || tid;
                    const optLabel = matchedOpt?.label || optId;
                    return `<span class="pill pill-royal">${esc(itemLabel)}: ${esc(optLabel)}</span>`;
                  })
                  .join("")}
              </div>
            </div>
          `
            : ""
        }
        ${
          cloudProviders.length > 0 || cloudBaselines?.customMonthlyBudgetUsd != null || cloudBaselines?.billingNotes
            ? `
            <div style="margin-top:2px;">
              <div class="card-head" style="margin-bottom:6px;align-items:center;">
                <div class="mini-label" style="margin:0;">Cloud &amp; Metered API Usage Baselines</div>
                <div class="chip-row">
                  <span class="pill ${cloudBaselines?.baselineMode === "live-cloud" ? "pill-success" : "pill-warning"}">${esc(
                    cloudBaselines?.baselineMode === "live-cloud"
                      ? "Live Cloud Telemetry"
                      : "Code & Spend Estimates Only"
                  )}</span>
                  ${hasAnyMonthlySpend ? `<span class="pill pill-royal">Tracked Spend: ${esc(formatUsdMonthly(totalTrackedMonthlySpend))}</span>` : ""}
                  ${
                    cloudBaselines?.customMonthlyBudgetUsd != null
                      ? `<span class="pill">Budget Target: ${esc(formatUsdMonthly(cloudBaselines.customMonthlyBudgetUsd))}</span>`
                      : ""
                  }
                </div>
              </div>
              ${
                cloudProviders.length > 0
                  ? `
                <table class="roi-table">
                  <thead>
                    <tr>
                      <th style="width:24%;">Provider</th>
                      <th style="width:24%;">Detected Services</th>
                      <th style="width:24%;">Sign-In Status</th>
                      <th style="width:28%;">Est. Monthly Spend &amp; Usage</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${cloudProviders
                      .map((p) => {
                        const badge = formatCloudAuthBadge(p?.authStatus);
                        const services = Array.isArray(p?.detectedServices) ? p.detectedServices : [];
                        return `
                        <tr class="avoid-break"${p?.skipped ? ` style="opacity:0.65;"` : ""}>
                          <td>
                            <div class="td-title">${esc(p?.name || p?.id || "Provider")}</div>
                            <div class="chip-row" style="margin-top:3px;">
                              <span class="pill">${p?.detectedInCode ? "Auto-detected" : "Added manually"}</span>
                              ${p?.skipped ? `<span class="pill pill-warning">Skipped</span>` : ""}
                            </div>
                          </td>
                          <td>
                            ${
                              services.length
                                ? `<div class="chip-row">${services.map((s) => `<span class="pill">${esc(s)}</span>`).join("")}</div>`
                                : `<span class="td-sub">—</span>`
                            }
                          </td>
                          <td>
                            <span class="pill ${badge.cls}">${esc(badge.label)}</span>
                            ${p?.accountLabel ? `<div class="td-sub" style="margin-top:3px;">${esc(p.accountLabel)}</div>` : ""}
                          </td>
                          <td>
                            <div class="td-title mono">${esc(formatUsdMonthly(p?.monthlySpendUsd))}</div>
                            ${p?.usageSummary ? `<div class="td-sub">${esc(p.usageSummary)}</div>` : ""}
                          </td>
                        </tr>
                      `;
                      })
                      .join("")}
                  </tbody>
                </table>
              `
                  : ""
              }
              ${
                cloudBaselines?.billingNotes
                  ? `
                  <div class="sub-box" style="margin-top:8px;">
                    <div class="mini-label">Billing &amp; Usage Notes</div>
                    <div class="small-text">${esc(cloudBaselines.billingNotes)}</div>
                  </div>
                `
                  : ""
              }
            </div>
          `
            : ""
        }
      </div>
    </section>
  `
    : "";

  const unit = String(goals?.unit || "").trim();
  const isComposite = isCompositeIndexUnit(unit, goals?.metric_name);
  const isMinimize = String(goals?.direction || "").toLowerCase() === "minimize";

  let baselineText = "Not measured yet";
  if (optimizer?.baseline_raw_median != null && !isComposite) {
    baselineText = `${optimizer.baseline_raw_median}${unit ? ` ${unit}` : ""}`;
  } else if (forecasts.length > 0) {
    baselineText = `${forecasts.length} target${forecasts.length === 1 ? "" : "s"} measured`;
  } else if (goals?.baseline_value != null && !isComposite) {
    baselineText = `${goals.baseline_value}${unit ? ` ${unit}` : ""}`;
  }

  let bestText = "Not run yet";
  if (optimizer?.best_lcb?.median_raw_score != null) {
    if (isComposite && optimizer?.baseline_raw_median) {
      const base = Number(optimizer.baseline_raw_median);
      const best = Number(optimizer.best_lcb.median_raw_score);
      const pct = base > 0 ? Math.round(((isMinimize ? base - best : best - base) / base) * 100) : 0;
      bestText = `${pct}% avg ${isMinimize ? "reduction" : "speedup"}`;
    } else {
      bestText = `${optimizer.best_lcb.median_raw_score}${unit ? ` ${unit}` : ""}`;
    }
  }

  const modestPct = Math.round(Math.abs(Number(goals?.modest?.pct_improvement ?? 0)));
  const ambitiousPct = Math.round(Math.abs(Number(goals?.ambitious?.pct_improvement ?? 0)));
  const modestPill = isComposite
    ? `~${modestPct}% avg ${isMinimize ? "reduction" : "speedup"}`
    : `${goals?.baseline_value ?? ""} → ${goals?.modest?.target_value ?? ""} ${unit} (${isMinimize ? "-" : "+"}${modestPct}%)`.trim();
  const ambitiousPill = isComposite
    ? `~${ambitiousPct}% avg ${isMinimize ? "reduction" : "speedup"}`
    : `${goals?.baseline_value ?? ""} → ${goals?.ambitious?.target_value ?? ""} ${unit} (${isMinimize ? "-" : "+"}${ambitiousPct}%)`.trim();

  const recordedAt = formatReadableDate(optimizer?.assessment_recorded_at || optimizer?.updated_at);
  const exportedAt = formatReadableDate(new Date().toISOString());

  const targetsHtml = items.length
    ? `
    <section class="section">
      <div class="section-head">
        <h2>1. Research-Backed Optimization Targets (${items.length})</h2>
        ${
          options.length
            ? `<div class="chip-row">${options
                .map((o) => `<span class="pill pill-royal">${esc(o.label || o.id)} (${(o.includes_items || []).length})</span>`)
                .join("")}</div>`
            : ""
        }
      </div>
      <div class="card-grid-2">
        ${items
          .map((it, idx) => {
            const mechs = Array.isArray(it.researched_mechanisms) ? it.researched_mechanisms : [];
            const impacts = it.criteria_impacts && typeof it.criteria_impacts === "object" ? it.criteria_impacts : null;
            const impactPills = impacts
              ? [
                  impacts.performance === "improves"
                    ? `<span class="pill pill-royal">+Speed</span>`
                    : impacts.performance === "tradeoff"
                      ? `<span class="pill pill-warning">Speed Trade-Off</span>`
                      : "",
                  impacts.efficiency === "improves"
                    ? `<span class="pill pill-royal">+Efficiency</span>`
                    : impacts.efficiency === "tradeoff"
                      ? `<span class="pill pill-warning">Efficiency Trade-Off</span>`
                      : "",
                  impacts.cost === "improves"
                    ? `<span class="pill pill-success">-Cloud Bill</span>`
                    : impacts.cost === "tradeoff"
                      ? `<span class="pill pill-warning">Cost Trade-Off</span>`
                      : "",
                ].filter(Boolean)
              : [];
            const chosenOptId = criteria?.perTargetTradeoffs?.[it.id] || "";
            const chosenOpt =
              chosenOptId && Array.isArray(it.tradeoff_options)
                ? it.tradeoff_options.find((o) => o.id === chosenOptId)
                : null;
            return `
            <article class="card avoid-break">
              <div class="card-head">
                <div class="card-title"><span class="idx-badge">${idx + 1}</span>${esc(it.title || it.id)}</div>
                <span class="pill pill-royal">${esc(it.category || "codebase")}</span>
              </div>
              <p class="body-text">${esc(it.benchmark_summary || "")}</p>
              ${impactPills.length ? `<div class="chip-row">${impactPills.join("")}</div>` : ""}
              ${
                chosenOpt
                  ? `<div class="sub-box"><div class="mini-label">Chosen Trade-Off Direction</div><div class="small-text"><strong>${esc(chosenOpt.label)}:</strong> ${esc(chosenOpt.gains || "")}${chosenOpt.tradeoff ? ` (Trade-off: ${esc(chosenOpt.tradeoff)})` : ""}</div></div>`
                  : ""
              }
              ${
                mechs.length
                  ? `
                  <div class="sub-box">
                    <div class="mini-label">Researched Lossless Approach</div>
                    <ul class="bullet-list">
                      ${mechs.map((m) => `<li>${esc(m)}</li>`).join("")}
                    </ul>
                  </div>
                `
                  : ""
              }
              <div class="card-foot">
                <span class="mono">${esc(it.benchmark_metric || "")}${it.direction ? ` (${esc(it.direction)})` : ""}</span>
                <span class="pill">${it.may_affect_output_quality ? "Lossless Guarded" : "Pure Speed"}</span>
              </div>
            </article>
          `;
          })
          .join("")}
      </div>
    </section>
  `
    : "";

  const roiHtml =
    forecasts.length || goals
      ? `
    <section class="section">
      <h2>2. Measured Baselines &amp; Expected Performance Gains</h2>
      ${
        forecasts.length
          ? `
        <table class="roi-table">
          <thead>
            <tr>
              <th style="width:36%;">Target &amp; Lossless Mechanism</th>
              <th style="width:24%;">Measured Baseline</th>
              <th style="width:26%;">Expected Improvement</th>
              <th style="width:14%;">Performance Gains</th>
            </tr>
          </thead>
          <tbody>
            ${forecasts
              .map((f) => {
                const badge = formatGainBadge(f);
                return `
                <tr class="avoid-break">
                  <td>
                    <div class="td-title">${esc(f.title || f.id)}</div>
                    <div class="td-sub">${esc(f.expected_gain_summary || "")}</div>
                  </td>
                  <td class="mono">${esc(f.baseline_display || "—")}</td>
                  <td>
                    <div><strong>Modest:</strong> ${esc(f.modest_display || "—")}</div>
                    <div style="color:#153d72;margin-top:2px;"><strong>Ambitious:</strong> ${esc(f.ambitious_display || "—")}</div>
                  </td>
                  <td><span class="pill ${badge.cls}">${esc(badge.label)}</span></td>
                </tr>
              `;
              })
              .join("")}
          </tbody>
        </table>
      `
          : ""
      }

      ${
        goals
          ? `
        <div class="card-grid-2" style="margin-top:12px;">
          <div class="card avoid-break">
            <div class="card-head">
              <div>
                <div class="mini-label">Option 1 · Faster &amp; Lower Risk</div>
                <div class="card-title">Modest — Quick, High-Certainty Wins</div>
              </div>
              <span class="pill pill-success">${esc(modestPill)}</span>
            </div>
            <p class="body-text">${esc(goals.modest?.rationale || "Surgical, high-certainty fixes with minimal code churn.")}</p>
            <div class="card-foot">
              <span class="mono">~${esc(goals.modest?.estimated_hours || 1.25)}h wall time</span>
              <span class="pill pill-success">Surgical fixes</span>
            </div>
          </div>
          <div class="card card-accent avoid-break">
            <div class="card-head">
              <div>
                <div class="mini-label">Option 2 · Maximum Savings</div>
                <div class="card-title">Ambitious — Deep Full-Stack Optimization</div>
              </div>
              <span class="pill pill-royal">${esc(ambitiousPill)}</span>
            </div>
            <p class="body-text">${esc(goals.ambitious?.rationale || "Deep end-to-end architectural refactors for maximum lossless savings.")}</p>
            <div class="card-foot">
              <span class="mono">~${esc(goals.ambitious?.estimated_hours || 2.5)}h wall time</span>
              <span class="pill pill-royal">Deep refactors</span>
            </div>
          </div>
        </div>
      `
          : ""
      }
    </section>
  `
      : "";

  const dossierHtml = dossier
    ? `
    <section class="section">
      <h2>3. Phase 00A &amp; 00B · Codebase Survey &amp; Deep Research Dossier</h2>
      <div class="card avoid-break" style="margin-bottom:10px;">
        <p class="body-text" style="margin:0;">${esc(survey?.survey_summary || "Exhaustive scoped codebase study and external SOTA lossless research.")}</p>
        <div class="chip-row" style="margin-top:8px;">
          <span class="pill pill-royal">${esc(stats.files_scanned_count ?? survey?.files_scanned_count ?? 0)} files studied</span>
          <span class="pill">${esc(stats.subsystems_count ?? survey?.subsystems_mapped?.length ?? 0)} subsystems mapped</span>
          <span class="pill pill-success">${esc(stats.findings_count ?? findings.length)} research findings</span>
          <span class="pill">${esc(stats.distinct_queries_count ?? 0)} queries · ${esc(stats.sources_count ?? 0)} cited sources</span>
        </div>
      </div>

      ${findings
        .map(
          (f, i) => `
          <article class="card avoid-break" style="margin-bottom:10px;">
            <div class="card-head">
              <div class="card-title"><span class="idx-badge">${i + 1}</span>${esc(f.topic || f.id)}</div>
              <span class="pill pill-royal">${esc(f.category || "codebase")}</span>
            </div>
            ${
              Array.isArray(f.key_techniques) && f.key_techniques.length
                ? `
                <div class="sub-box">
                  <div class="mini-label">Researched Lossless Techniques</div>
                  <ul class="bullet-list">${f.key_techniques.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
                </div>
              `
                : ""
            }
            <div class="card-grid-3">
              <div class="sub-box">
                <div class="mini-label">Expected Roofline / Impact</div>
                <div class="small-text">${esc(f.expected_impact || "—")}</div>
              </div>
              <div class="sub-box">
                <div class="mini-label">Lossless Guarantee</div>
                <div class="small-text">${esc(f.lossless_guarantees || "Bit-exact / lossless parity required.")}</div>
              </div>
              <div class="sub-box">
                <div class="mini-label">Pitfalls &amp; Tradeoffs</div>
                <div class="small-text">${esc(f.pitfalls_and_tradeoffs || "—")}</div>
              </div>
            </div>
            ${
              Array.isArray(f.sources) && f.sources.length
                ? `<div class="sources-row"><span class="mini-label" style="margin:0;">Sources:</span> ${f.sources
                    .map((s) => {
                      const rawUrl = typeof s?.url === "string" ? s.url.trim() : "";
                      const label = esc(s?.title || rawUrl || "Source");
                      return /^https?:\/\//i.test(rawUrl)
                        ? `<a class="source-link" href="${esc(rawUrl)}">${label}</a>`
                        : `<span class="source-link">${label}</span>`;
                    })
                    .join(" · ")}</div>`
                : ""
            }
          </article>
        `
        )
        .join("")}

      ${
        rejected.length
          ? `
          <div class="card avoid-break">
            <div class="card-head">
              <div class="card-title">Ruled-Out Ideas (Lossy or Low-ROI)</div>
              <span class="pill pill-warning">${rejected.length} rejected</span>
            </div>
            <ul class="bullet-list">
              ${rejected.map((r) => `<li><strong>${esc(r.idea || "")}:</strong> ${esc(r.reason_rejected || "")}</li>`).join("")}
            </ul>
          </div>
        `
          : ""
      }
    </section>
  `
    : "";

  const winsHtml = wins.length
    ? `
    <section class="section">
      <h2>4. Verified Lossless Wins (${wins.length})</h2>
      ${wins
        .map(
          (w) => `
          <article class="card avoid-break" style="margin-bottom:10px;border-color:rgba(4,120,87,0.35);">
            <div class="card-head">
              <div class="card-title">${esc(w.title || w.snapshot_hash)}</div>
              <span class="pill pill-success">${esc(w.before_value)} → ${esc(w.after_value)} ${esc(w.unit || "")} ${w.lift_pct ? `(${w.lift_pct > 0 ? "+" : ""}${Number(w.lift_pct).toFixed(1)}%)` : ""}</span>
            </div>
            <p class="body-text"><strong>What Changed:</strong> ${esc(w.what_changed || "")}</p>
            <p class="body-text"><strong>Why It Worked:</strong> ${esc(w.why_it_worked || "")}</p>
            ${
              Array.isArray(w.files_changed) && w.files_changed.length
                ? `<div class="chip-row">${w.files_changed.map((fp) => `<span class="pill mono">${esc(fp)}</span>`).join("")}</div>`
                : ""
            }
          </article>
        `
        )
        .join("")}
    </section>
  `
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${esc(projectName)} — Builder Suite Optimization Report</title>
<style>
  @page {
    size: letter portrait;
    margin: 0.48in 0.5in;
  }
  * {
    box-sizing: border-box;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  body {
    margin: 0;
    padding: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif;
    color: #08182e;
    background: #ffffff;
    font-size: 11px;
    line-height: 1.48;
  }
  .hero {
    background: linear-gradient(145deg, #051122 0%, #091d38 58%, #153d72 100%);
    color: #ffffff;
    border-radius: 12px;
    padding: 20px 22px;
    margin-bottom: 14px;
  }
  .hero-top {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
  }
  .brand-kicker {
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: rgba(226, 236, 248, 0.78);
    margin-bottom: 4px;
  }
  .hero h1 {
    margin: 0;
    font-size: 20px;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: #ffffff;
  }
  .hero-sub {
    margin: 5px 0 0 0;
    font-size: 11px;
    color: rgba(226, 236, 248, 0.86);
  }
  .hero-pills {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    margin-top: 12px;
  }
  .hero-pill {
    display: inline-flex;
    align-items: center;
    padding: 3px 9px;
    border-radius: 9999px;
    background: rgba(255, 255, 255, 0.14);
    border: 1px solid rgba(255, 255, 255, 0.22);
    color: #ffffff;
    font-size: 10px;
    font-weight: 600;
  }
  .hero-pill-warn {
    background: #fef2f2;
    border-color: #fca5a5;
    color: #b91c1c;
  }
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
    margin-bottom: 16px;
  }
  .kpi {
    background: #f7fafe;
    border: 1px solid #e2eaf3;
    border-radius: 10px;
    padding: 10px 12px;
  }
  .kpi-label {
    font-size: 9px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: #586c85;
  }
  .kpi-val {
    font-size: 15px;
    font-weight: 700;
    color: #08182e;
    margin-top: 3px;
  }
  .kpi-sub {
    font-size: 9.5px;
    color: #3d516b;
    margin-top: 2px;
  }
  .section {
    margin-bottom: 16px;
  }
  .section-head {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-bottom: 8px;
  }
  h2 {
    margin: 0 0 8px 0;
    font-size: 13.5px;
    font-weight: 700;
    color: #08182e;
    padding-bottom: 5px;
    border-bottom: 1.5px solid #e2eaf3;
    break-after: avoid;
    page-break-after: avoid;
  }
  .card-grid-2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
  .card-grid-3 {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
  }
  .card {
    background: #ffffff;
    border: 1px solid #d8e2ee;
    border-radius: 10px;
    padding: 11px 12px;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .card-accent {
    border-color: #1f5698;
    background: #f9fbff;
  }
  .avoid-break {
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .card-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 8px;
  }
  .card-title {
    font-size: 11.5px;
    font-weight: 700;
    color: #08182e;
    line-height: 1.35;
  }
  .idx-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 17px;
    height: 17px;
    border-radius: 9999px;
    background: #e6effa;
    color: #153d72;
    font-size: 9.5px;
    font-weight: 700;
    margin-right: 6px;
    vertical-align: middle;
  }
  .body-text {
    margin: 0;
    font-size: 10.5px;
    color: #1e3148;
  }
  .small-text {
    font-size: 9.8px;
    color: #1e3148;
    line-height: 1.42;
  }
  .sub-box {
    background: #f7fafe;
    border: 1px solid #e2eaf3;
    border-radius: 7px;
    padding: 7px 9px;
  }
  .mini-label {
    font-size: 8.8px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: #586c85;
    margin-bottom: 3px;
  }
  .bullet-list {
    margin: 0;
    padding-left: 15px;
    font-size: 10px;
    color: #1e3148;
  }
  .bullet-list li {
    margin-bottom: 2px;
  }
  .card-foot {
    margin-top: auto;
    padding-top: 6px;
    border-top: 1px solid #edf2f8;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .chip-row {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: 9999px;
    border: 1px solid #d8e2ee;
    background: #f7fafe;
    color: #1e3148;
    font-size: 9.5px;
    font-weight: 600;
    white-space: nowrap;
  }
  .pill-royal {
    background: #e6effa;
    border-color: rgba(31, 86, 152, 0.25);
    color: #153d72;
  }
  .pill-success {
    background: #ecfdf5;
    border-color: rgba(4, 120, 87, 0.28);
    color: #047857;
  }
  .pill-warning {
    background: #fffbeb;
    border-color: rgba(154, 52, 18, 0.28);
    color: #9a3412;
  }
  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 9.5px;
    color: #3d516b;
  }
  .roi-table {
    width: 100%;
    border-collapse: collapse;
    border: 1px solid #d8e2ee;
    border-radius: 10px;
    overflow: hidden;
    font-size: 10px;
  }
  .roi-table th {
    text-align: left;
    background: #f1f5fa;
    color: #3d516b;
    font-size: 9px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    padding: 7px 9px;
    border-bottom: 1px solid #d8e2ee;
  }
  .roi-table td {
    padding: 8px 9px;
    border-bottom: 1px solid #edf2f8;
    vertical-align: top;
  }
  .td-title {
    font-weight: 700;
    color: #08182e;
    margin-bottom: 2px;
  }
  .td-sub {
    font-size: 9.5px;
    color: #3d516b;
  }
  .sources-row {
    font-size: 9.5px;
    color: #3d516b;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
  }
  .source-link {
    color: #153d72;
    text-decoration: none;
    font-weight: 600;
  }
  .footer {
    margin-top: 14px;
    padding-top: 8px;
    border-top: 1px solid #e2eaf3;
    display: flex;
    justify-content: space-between;
    font-size: 9px;
    color: #586c85;
  }
</style>
</head>
<body>
  <header class="hero">
    <div class="hero-top">
      <div>
        <div class="brand-kicker">Builder Suite for Google Antigravity · Optimizer Report</div>
        <h1>${esc(projectName)} — Lossless Optimization Plan</h1>
        <p class="hero-sub">${esc(platformLabel)} · ${esc(scopeLabel)}${project?.branch ? ` · Branch: ${esc(project.branch)}` : ""}</p>
      </div>
      <div style="text-align:right;font-size:9.5px;color:rgba(226,236,248,0.82);">
        <div>Assessment: ${esc(recordedAt)}</div>
        <div>Exported: ${esc(exportedAt)}</div>
      </div>
    </div>
    <div class="hero-pills">
      <span class="hero-pill">Lossless &amp; Zero-Regression Locked ✓</span>
      ${activeGoalLabels.length && criteria?.confirmed ? `<span class="hero-pill">Goals: ${esc(activeGoalLabels.join(" · "))}</span>` : ""}
      <span class="hero-pill">${items.length} Optimization Target${items.length === 1 ? "" : "s"}</span>
      ${findings.length ? `<span class="hero-pill">${findings.length} Deep Research Finding${findings.length === 1 ? "" : "s"}</span>` : ""}
      ${wins.length ? `<span class="hero-pill">${wins.length} Verified Win${wins.length === 1 ? "" : "s"}</span>` : ""}
      ${optimizer?.is_previous_assessment ? `<span class="hero-pill hero-pill-warn">Previous Assessment Snapshot</span>` : ""}
    </div>
  </header>

  <section class="kpi-grid">
    <div class="kpi">
      <div class="kpi-label">Optimizer Scope</div>
      <div class="kpi-val">${esc(scopeLabel)}</div>
      <div class="kpi-sub">${esc(projectName)}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Untouched Baseline</div>
      <div class="kpi-val">${esc(baselineText)}</div>
      <div class="kpi-sub">Lossless parity locked</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Best Verified Result</div>
      <div class="kpi-val" style="color:${wins.length ? "#047857" : "#3d516b"};">${esc(bestText)}</div>
      <div class="kpi-sub">${wins.length} confirmed lossless win${wins.length === 1 ? "" : "s"}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Research Coverage</div>
      <div class="kpi-val">${esc(stats.files_scanned_count ?? survey?.files_scanned_count ?? items.length)} ${stats.files_scanned_count || survey?.files_scanned_count ? "files" : "targets"}</div>
      <div class="kpi-sub">${esc(stats.sources_count ?? 0)} cited sources · ${findings.length} findings</div>
    </div>
  </section>

  ${criteriaAndCloudHtml}
  ${targetsHtml}
  ${roiHtml}
  ${dossierHtml}
  ${winsHtml}

  <footer class="footer">
    <span>Generated by Builder Suite for Google Antigravity (Wildwood Design System v2027.4)</span>
    <span>${esc(projectName)} · ${esc(exportedAt)}</span>
  </footer>
</body>
</html>`;
}

export async function exportOptimizerReportPdf({
  project,
  workflow,
  optimizer,
  outputPath = "",
  scopedDataDir = "",
  scopedDataDirs = [],
  dataDir = "",
  demoDir = "",
  openAfterExport = true,
}) {
  const projectName = optimizer?.contract?.project_name || project?.projectName || "project";
  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}-${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`;
  const downloadsDir = path.join(os.homedir(), "Downloads");
  const extraScoped = [
    ...(Array.isArray(scopedDataDirs) ? scopedDataDirs : []),
    ...(scopedDataDir ? [scopedDataDir] : []),
    ...(project?.sourceType === "demo" && demoDir ? [demoDir] : []),
  ].filter(Boolean);
  const allowedRoots = [
    project?.localPath || "",
    downloadsDir,
    os.tmpdir(),
    ...extraScoped,
  ].filter(Boolean);
  const isAllowedOutput = (candidatePath) => {
    if (!candidatePath) return false;
    if (dataDir && isInsideRoot(candidatePath, dataDir)) {
      return extraScoped.some((root) => isInsideRoot(candidatePath, root));
    }
    return allowedRoots.some((root) => isInsideRoot(candidatePath, root));
  };

  let requestedOutput = "";
  if (outputPath && String(outputPath).trim()) {
    const rawOut = String(outputPath).trim();
    if (rawOut.includes("\0")) {
      throw new Error("Invalid export outputPath: NUL byte rejected.");
    }
    const resolvedRaw = path.resolve(rawOut);
    assertNotSymlink(resolvedRaw);
    const canonOut = canonicalPath(rawOut);
    if (!canonOut) {
      throw new Error("Invalid export outputPath: could not resolve canonical path.");
    }
    const outExt = path.extname(canonOut).toLowerCase();
    if (outExt !== ".pdf" && outExt !== ".html") {
      throw new Error("Export outputPath must have a .pdf or .html extension.");
    }
    const allowed = isAllowedOutput(canonOut);
    if (!allowed) {
      throw new Error(
        "Forbidden: export outputPath must be inside the active project directory, ~/Downloads, the temp directory, or the active project's scoped data directory."
      );
    }
    requestedOutput = canonOut;
  }

  const baseDir = requestedOutput
    ? path.dirname(requestedOutput)
    : fs.existsSync(downloadsDir)
      ? canonicalPath(downloadsDir)
      : canonicalPath(os.tmpdir());
  fs.mkdirSync(baseDir, { recursive: true });

  const html = buildOptimizerReportHtml({ project, workflow, optimizer });
  const chromeBin = findChromeBinary();

  let targetFile = "";
  let format = "pdf";
  const wantsHtml = requestedOutput ? path.extname(requestedOutput).toLowerCase() === ".html" : false;

  if (chromeBin && !wantsHtml) {
    targetFile = requestedOutput || path.join(baseDir, `${slugify(projectName)}-optimizations-${stamp}.pdf`);
    if (!isAllowedOutput(targetFile)) {
      throw new Error("Forbidden: resolved export targetFile escaped allowed roots.");
    }
    assertNotSymlink(targetFile);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bs-pdf-"));
    const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), "bs-pdf-chrome-"));
    const tmpHtml = path.join(tmpDir, "report.html");
    const tmpOut = `${targetFile}.${process.pid}.${crypto.randomBytes(8).toString("hex")}.tmp`;
    fs.writeFileSync(tmpHtml, html, { encoding: "utf8", flag: "wx", mode: 0o600 });
    try {
      reapOrphanedBuilderSuiteChrome();
      await runHeadlessPdfExport(chromeBin, {
        tmpHtml,
        tmpOut,
        profileDir: tmpProfile,
        timeoutMs: 30000,
      });
      assertNotSymlink(targetFile);
      if (!fs.existsSync(tmpOut)) {
        throw new Error("Headless browser did not produce temporary PDF output.");
      }
      fs.renameSync(tmpOut, targetFile);
    } catch (err) {
      try {
        fs.rmSync(tmpOut, { force: true });
      } catch {
        // ignore cleanup error
      }
      throw err;
    } finally {
      for (const dir of [tmpProfile, tmpDir]) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    }
  } else {
    format = "html";
    targetFile = requestedOutput
      ? requestedOutput.replace(/\.pdf$/i, ".html")
      : path.join(baseDir, `${slugify(projectName)}-optimizations-${stamp}.html`);
    if (!isAllowedOutput(targetFile)) {
      throw new Error("Forbidden: resolved export targetFile escaped allowed roots.");
    }
    assertNotSymlink(targetFile);
    const tmpOut = `${targetFile}.${process.pid}.${crypto.randomBytes(8).toString("hex")}.tmp`;
    try {
      fs.writeFileSync(tmpOut, html, { encoding: "utf8", flag: "wx", mode: 0o600 });
      assertNotSymlink(targetFile);
      fs.renameSync(tmpOut, targetFile);
    } catch (err) {
      try {
        fs.rmSync(tmpOut, { force: true });
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
  }

  let opened = false;
  const finalExt = path.extname(targetFile).toLowerCase();
  const canAutoOpen =
    openAfterExport &&
    fs.existsSync(targetFile) &&
    (finalExt === ".pdf" || finalExt === ".html") &&
    isAllowedOutput(targetFile);
  if (canAutoOpen) {
    try {
      const child =
        process.platform === "win32"
          ? spawn("explorer.exe", [targetFile], { detached: true, stdio: "ignore", windowsHide: true })
          : spawn(process.platform === "darwin" ? "open" : "xdg-open", [targetFile], {
              detached: true,
              stdio: "ignore",
            });
      child.on("error", () => {});
      child.unref();
      opened = true;
    } catch {
      opened = false;
    }
  }

  const stat = fs.existsSync(targetFile) ? fs.statSync(targetFile) : null;
  return {
    ok: Boolean(stat && stat.size > 0),
    format,
    filePath: targetFile,
    fileName: path.basename(targetFile),
    bytes: stat ? stat.size : 0,
    opened,
  };
}

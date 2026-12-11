#!/usr/bin/env node
/**
 * server.mjs — Unified Native Antigravity MCP App Server for Builder Suite for Google Antigravity
 *
 * Implements SEP-1865 MCP Apps (`ui://builder-suite/app.html`) with
 * `com.google.antigravity/ui` `aux_pane` and `global` entrypoints.
 *
 * Unifies:
 *   0. Project & Platform Auto-Detection + Tool/Scope Pipeline Setup (`bs_*`, `open_builder_suite`)
 *   1. Feature Builder — 6-gate prompt adherence & live verification (`fb_*`)
 *   2. Optimizer — Gemini 4 Neon DuoDiscover RL optimization (`opt_*`)
 *   3. Error Checker — Anti-self-grading 4-pillar QA & guarded fix loop (`ec_*`)
 *   4. Security Audit — Web Apps Only strictly defensive OWASP 2025 / ASVS 5.0 audit (`sec_*`)
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  registerAppTool,
  registerAppResource,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";

import { fileUriToPath, pickFolderNative } from "./project-detector.mjs";
import { reapOrphanedBuilderSuiteChrome } from "./pdf-exporter.mjs";
import { DictationManager } from "./dictation-runner.mjs";
import {
  BuilderSuiteManager,
  REQUIRED_OPTIMIZER_MODEL,
  canonicalPath,
  estimateSelectionTotals,
  isInsideRoot,
  loadEngines,
  sameCanonicalPath,
  utcNow,
  writeJsonAtomic,
  writeTextAtomic,
} from "./suite-state.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const APP_URI = "ui://builder-suite/app.html";
const MAX_TRAJECTORY_BYTES = 700 * 1024; // Stay safely under Antigravity's 1 MiB CallToolResult cap (including JSON-RPC envelope)

function parseCliArgs(argv) {
  let pluginRoot = process.env.BUILDER_SUITE_PLUGIN_ROOT || path.resolve(__dirname, "..", "..");
  let dataDir = process.env.BUILDER_SUITE_DATA_DIR || "";

  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === "--plugin-root" && argv[i + 1]) {
      pluginRoot = path.resolve(argv[++i]);
    } else if (tok.startsWith("--plugin-root=")) {
      pluginRoot = path.resolve(tok.slice("--plugin-root=".length));
    } else if (tok === "--data-dir" && argv[i + 1]) {
      dataDir = path.resolve(argv[++i]);
    } else if (tok.startsWith("--data-dir=")) {
      dataDir = path.resolve(tok.slice("--data-dir=".length));
    }
  }

  if (!dataDir) {
    dataDir = path.join(pluginRoot, ".mcp-data");
  }

  const appHtmlPath =
    process.env.BUILDER_SUITE_APP_HTML || path.join(pluginRoot, "mcp-app", "dist", "app.html");

  return { pluginRoot: path.resolve(pluginRoot), dataDir: path.resolve(dataDir), appHtmlPath };
}

/**
 * Query Antigravity MCP client workspace roots (`roots/list`) with a safe short timeout.
 */
async function listAttachedRoots(mcpServer) {
  try {
    const lowLevel = mcpServer.server;
    const caps = typeof lowLevel.getClientCapabilities === "function" ? lowLevel.getClientCapabilities() : null;
    if (!caps?.roots) return [];
    const res = await Promise.race([
      lowLevel.listRoots(),
      new Promise((resolve) => setTimeout(() => resolve(null), 900)),
    ]);
    if (!res || !Array.isArray(res.roots)) return [];
    const paths = [];
    for (const r of res.roots) {
      const p = fileUriToPath(r?.uri);
      if (p) paths.push(p);
    }
    return paths;
  } catch {
    return [];
  }
}

function truncateStr(val, maxLen) {
  if (typeof val !== "string" || val.length <= maxLen) return val;
  return val.slice(0, maxLen) + "…";
}

function compactEcLedgerEntry(entry) {
  if (!entry || typeof entry !== "object") return entry;
  return {
    round: entry.round,
    seq: entry.seq,
    ts: entry.ts,
    type: entry.type,
    context: entry.context,
    summary: truncateStr(entry.summary, 280),
    hash: entry.hash ? String(entry.hash).slice(0, 16) : undefined,
    hash_short: entry.hash_short,
    prev_short: entry.prev_short,
  };
}

function compactEcIssue(issue, { maxFindings = 10, maxDeviations = 16, maxText = 500 } = {}) {
  if (!issue || typeof issue !== "object") return issue;
  const copy = { ...issue };
  if (Array.isArray(copy.findings)) {
    copy.findings = copy.findings.slice(0, maxFindings).map((f) => {
      if (!f || typeof f !== "object") return f;
      const fc = {
        fingerprint: f.fingerprint,
        kind: f.kind,
        ref: truncateStr(f.ref, 240),
        detail: truncateStr(f.detail, maxText),
        summary: truncateStr(f.summary, maxText),
        expected: truncateStr(f.expected, 280),
        actual: truncateStr(f.actual, 280),
        contexts: Array.isArray(f.contexts) ? f.contexts.slice(0, 8) : undefined,
      };
      if (Array.isArray(f.ui_deviations)) {
        fc.ui_deviations = f.ui_deviations.slice(0, maxDeviations).map((d) =>
          d && typeof d === "object"
            ? {
                element: truncateStr(d.element, 160),
                property: truncateStr(d.property, 80),
                expected: truncateStr(d.expected, 160),
                actual: truncateStr(d.actual, 160),
                how: truncateStr(d.how, 80),
              }
            : d
        );
      }
      return fc;
    });
  }
  if (Array.isArray(copy.attempts) && copy.attempts.length > 6) {
    copy.attempts = copy.attempts.slice(-6);
  }
  return copy;
}

/**
 * Ensure trajectory CallToolResult ALWAYS stays safely under Antigravity's 1 MiB cap
 * (otherwise mcp_tool.go drops structuredContent and fails to forward it to the app).
 */
function boundPayloadForTrajectory(payload) {
  const payloadBytes = (obj) => Buffer.byteLength(JSON.stringify(obj), "utf8");
  if (payloadBytes(payload) <= MAX_TRAJECTORY_BYTES) return payload;
  const copy = structuredClone(payload);

  // Pass 1: Strip unused .raw blobs from Error Checker ledger_feed (often 1-2 MB) and keep the 80 most recent entries rendered by UI.
  if (Array.isArray(copy.errorChecker?.state?.ledger_feed)) {
    const origLen = copy.errorChecker.state.ledger_feed.length;
    copy.errorChecker.state.ledger_feed = copy.errorChecker.state.ledger_feed.slice(-80).map(compactEcLedgerEntry);
    if (origLen > 80) copy.errorChecker.truncated = true;
  }
  if (copy.optimizer?.memory_md && copy.optimizer.memory_md.length > 4000) {
    copy.optimizer.memory_md = copy.optimizer.memory_md.slice(0, 4000) + "\n…[truncated]";
  }
  if (payloadBytes(copy) <= MAX_TRAJECTORY_BYTES) return copy;

  // Pass 2: Compact oversized Error Checker issues (especially giant ui_deviations arrays) while preserving all issue cards & evidence tokens.
  if (Array.isArray(copy.errorChecker?.state?.issues)) {
    copy.errorChecker.state.issues = copy.errorChecker.state.issues.map((iss) =>
      compactEcIssue(iss, { maxFindings: 8, maxDeviations: 12, maxText: 400 })
    );
    copy.errorChecker.truncated = true;
  }
  if (copy.securityAudit?.report) {
    if (Array.isArray(copy.securityAudit.report.access_points) && copy.securityAudit.report.access_points.length > 120) {
      copy.securityAudit.report.access_points = copy.securityAudit.report.access_points.slice(0, 120);
      copy.securityAudit.truncated = true;
    }
    if (Array.isArray(copy.securityAudit.report.findings) && copy.securityAudit.report.findings.length > 150) {
      copy.securityAudit.report.findings = copy.securityAudit.report.findings.slice(0, 150);
      copy.securityAudit.truncated = true;
    }
  }
  if (payloadBytes(copy) <= MAX_TRAJECTORY_BYTES) return copy;

  // Pass 3: Tighter bounds for very large sessions (baseline_matrix, ledger_feed, issues).
  if (Array.isArray(copy.errorChecker?.state?.ledger_feed) && copy.errorChecker.state.ledger_feed.length > 30) {
    copy.errorChecker.state.ledger_feed = copy.errorChecker.state.ledger_feed.slice(-30);
    copy.errorChecker.truncated = true;
  }
  if (Array.isArray(copy.errorChecker?.state?.baseline_matrix?.rows) && copy.errorChecker.state.baseline_matrix.rows.length > 60) {
    copy.errorChecker.state.baseline_matrix.rows = copy.errorChecker.state.baseline_matrix.rows.slice(0, 60);
    copy.errorChecker.truncated = true;
  }
  if (Array.isArray(copy.errorChecker?.state?.issues)) {
    copy.errorChecker.state.issues = copy.errorChecker.state.issues.map((iss) =>
      compactEcIssue(iss, { maxFindings: 3, maxDeviations: 5, maxText: 220 })
    );
    copy.errorChecker.truncated = true;
  }
  if (payloadBytes(copy) <= MAX_TRAJECTORY_BYTES) return copy;

  // Pass 4: Hard safety guarantee — trim heavy Error Checker sub-arrays until guaranteed <= MAX_TRAJECTORY_BYTES.
  if (copy.errorChecker?.state) {
    if (copy.errorChecker.state.baseline_matrix?.rows) {
      copy.errorChecker.state.baseline_matrix.rows = copy.errorChecker.state.baseline_matrix.rows.slice(0, 20);
    }
    if (Array.isArray(copy.errorChecker.state.ledger_feed)) {
      copy.errorChecker.state.ledger_feed = copy.errorChecker.state.ledger_feed.slice(-15);
    }
    if (Array.isArray(copy.errorChecker.state.issues)) {
      while (copy.errorChecker.state.issues.length > 10 && payloadBytes(copy) > MAX_TRAJECTORY_BYTES) {
        copy.errorChecker.state.issues = copy.errorChecker.state.issues.slice(
          0,
          Math.max(10, Math.floor(copy.errorChecker.state.issues.length * 0.7))
        );
      }
    }
    copy.errorChecker.truncated = true;
  }
  return copy;
}

function summarizeSuite(payload, prefix = "") {
  const head = prefix ? `${prefix}\n` : "";
  const p = payload.project;
  const wf = payload.workflow;
  if (!p?.detected) {
    return `${head}Builder Suite ready — no project attached yet. User can pick a folder or paste a GitHub repo on Screen 1.`;
  }
  const projDesc = `${p.projectName} (${p.platformLabel}${p.confirmed ? " · Confirmed" : " · Awaiting Confirmation"})`;
  if (!wf?.confirmed) {
    const toolList =
      p.platform === "web"
        ? "1. Feature Builder, 2. Optimizer, 3. Error Checker, 4. Security Audit (Web Apps Only)"
        : "1. Feature Builder, 2. Optimizer, 3. Error Checker";
    return `${head}Builder Suite — ${projDesc}. Ready for tool selection (${toolList}).`;
  }
  if (payload.resumePrompt) {
    const rp = payload.resumePrompt;
    const pipe = rp.pipelineLabels?.length ? rp.pipelineLabels.join(" -> ") : rp.resumeStageLabel;
    return `${head}Builder Suite — Previous session found for ${projDesc} (last stage: ${rp.resumeStageLabel}; saved pipeline: ${pipe}). Builder Suite is asking the user in the Side Pane whether to continue in ${rp.resumeStageLabel} or start over from Screen 1. Do NOT auto-run old stages yet — ask the user whether they want to continue or start over (if they reply to start over in chat, call open_builder_suite with freshStart: true).`;
  }
  const names = wf.order.map((id) =>
    id === "feature-builder"
      ? "1. Feature Builder"
      : id === "optimizer"
        ? `2. Optimizer (${wf.optimizerScope})`
        : id === "error-checker"
          ? `3. Error Checker (${wf.errorCheckerScope})`
          : `4. Security Audit (${wf.securityAuditScope || "repo-only"})`
  );
  return `${head}Builder Suite — ${projDesc} · Active pipeline: ${names.join(" -> ")}.`;
}

function errorResult(err) {
  return {
    isError: true,
    content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
  };
}

function slugify(str) {
  return (
    String(str || "contract")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 36) || "contract"
  );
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

async function main() {
  const cfg = parseCliArgs(process.argv.slice(2));
  const engines = await loadEngines(cfg.pluginRoot);
  const manager = new BuilderSuiteManager({
    pluginRoot: cfg.pluginRoot,
    dataDir: cfg.dataDir,
    engines,
  });
  const dictation = new DictationManager({
    pluginRoot: cfg.pluginRoot,
    dataDir: cfg.dataDir,
  });

  const server = new McpServer(
    { name: "builder-suite", version: "1.0.0" },
    { capabilities: { resources: {}, tools: {} } }
  );

  // ==========================================================================
  // 0. SELF-CONTAINED SINGLE-FILE MCP APP UI RESOURCE
  // ==========================================================================
  registerAppResource(
    server,
    "Builder Suite for Google Antigravity UI",
    APP_URI,
    {
      description:
        "Wildwood Design System v2027.4 unified interactive MCP App for Builder Suite (Project/Platform Detection -> 1. Feature Builder -> 2. Optimizer -> 3. Error Checker -> 4. Security Audit [Web Apps Only])",
      _meta: { ui: { prefersBorder: false } },
    },
    async () => {
      const html = fs.existsSync(cfg.appHtmlPath)
        ? fs.readFileSync(cfg.appHtmlPath, "utf8")
        : `<!doctype html><html><body><p>Build missing: run <code>npm run build</code> in <code>mcp-app/</code>.</p></body></html>`;
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: html,
            _meta: { ui: { prefersBorder: false } },
          },
        ],
      };
    }
  );

  // ==========================================================================
  // 1. PRIMARY ENTRYPOINT & UNIFIED SUITE SETUP TOOLS
  // ==========================================================================
  const sessionProjectMap = new Map();
  const extractSessionKey = (extra) => {
    const sid =
      extra?.sessionId ||
      extra?._meta?.conversationId ||
      extra?._meta?.threadId ||
      extra?._meta?.["com.google.antigravity/conversationId"] ||
      "";
    return sid ? String(sid).trim() : "";
  };
  const sessionScopeBucket = (extra, attachedRoots = []) => {
    const sk = extractSessionKey(extra);
    if (sk) return sk;
    const canonRoots = (attachedRoots || [])
      .filter((r) => typeof r === "string" && r.trim())
      .map((r) => canonicalPath(r))
      .filter(Boolean);
    if (canonRoots.length > 0) {
      return `roots:${canonRoots.map((r) => r.toLowerCase()).sort().join("|")}`;
    }
    return "stdio:default";
  };
  const rememberSessionProject = (extra, projectScope, attachedRoots = []) => {
    const bucket = sessionScopeBucket(extra, attachedRoots);
    if (bucket && projectScope && String(projectScope).trim()) {
      sessionProjectMap.set(bucket, String(projectScope).trim());
    }
  };
  const isRemoteScopeString = (s) => /^(?:https?:\/\/|git@)/i.test(String(s || "").trim());
  const scopeMatchesAllowed = (candidate, allowed) => {
    const c = String(candidate || "").trim();
    const a = String(allowed || "").trim();
    if (!c || !a) return false;
    if (isRemoteScopeString(c) || isRemoteScopeString(a)) {
      return c.replace(/\/+$/, "").toLowerCase() === a.replace(/\/+$/, "").toLowerCase();
    }
    return sameCanonicalPath(c, a) || isInsideRoot(c, a);
  };
  const resolveEffectiveScope = (extra, explicitScope, attachedRoots = [], { allowSwitchProject = false } = {}) => {
    const validRoots = (attachedRoots || []).filter((r) => typeof r === "string" && r.trim());
    const bucket = sessionScopeBucket(extra, validRoots);
    const remembered = bucket && sessionProjectMap.has(bucket) ? sessionProjectMap.get(bucket) : "";
    const rememberedIsDemo = Boolean(
      remembered &&
        manager.ecDemoRoot &&
        !isRemoteScopeString(remembered) &&
        (sameCanonicalPath(remembered, manager.ecDemoRoot) || isInsideRoot(remembered, manager.ecDemoRoot))
    );

    if (explicitScope && String(explicitScope).trim()) {
      const clean = String(explicitScope).trim();
      const matchesDemo = Boolean(
        manager.ecDemoRoot &&
          !isRemoteScopeString(clean) &&
          (sameCanonicalPath(clean, manager.ecDemoRoot) || isInsideRoot(clean, manager.ecDemoRoot))
      );
      if (!allowSwitchProject && validRoots.length > 0) {
        const matchesRoot = validRoots.some((root) => scopeMatchesAllowed(clean, root));
        const matchesRemembered = Boolean(remembered && scopeMatchesAllowed(clean, remembered));
        if (!matchesRoot && !matchesRemembered && !matchesDemo) {
          throw new Error(
            `Forbidden: cross-project scope mismatch — "${clean}" does not match the attached workspace roots or this conversation's confirmed project.`
          );
        }
      } else if (!allowSwitchProject && validRoots.length === 0 && remembered && !rememberedIsDemo) {
        const matchesRemembered = scopeMatchesAllowed(clean, remembered);
        if (!matchesRemembered && !matchesDemo) {
          throw new Error(
            `Forbidden: cross-project scope mismatch — "${clean}" does not match this conversation's confirmed project.`
          );
        }
      }
      if (allowSwitchProject || (validRoots.length === 0 && (!remembered || rememberedIsDemo))) {
        rememberSessionProject(extra, clean, validRoots);
      }
      return clean;
    }
    if (remembered) {
      return remembered;
    }
    if (validRoots.length > 0) {
      rememberSessionProject(extra, validRoots[0], validRoots);
      return validRoots[0];
    }
    return null;
  };

  registerAppTool(
    server,
    "open_builder_suite",
    {
      title: "Builder Suite",
      description:
        "Open or live-refresh the unified Builder Suite MCP App in Antigravity's Side Pane (or Global Sidebar). Automatically inspects attached workspace roots or a supplied folder/GitHub URL to detect the project and platform, walks the user through confirming the project/platform and choosing any combination of 1. Feature Builder, 2. Optimizer, 3. Error Checker, and 4. Security Audit (Web Apps Only), and live-renders all workspaces.",
      inputSchema: {
        screen: z
          .enum(["setup-project", "setup-tools", "feature-builder", "optimizer", "error-checker", "security-audit"])
          .optional()
          .describe("Optional top-level screen to focus."),
        subview: z
          .string()
          .optional()
          .describe(
            "Optional inner tab/subview within the selected tool (Optimizer: criteria, cloud, benchmark-setup, targets, roi, tuning, benchmarks, wins; Feature Builder: refine, table, board, gates, verified; Error Checker: overview, checklist, matrix, ledger; Security Audit [Web Apps Only]: setup, findings, surface, posture, plan)."
          ),
        projectPath: z
          .string()
          .optional()
          .describe("Optional local project folder path attached to the conversation."),
        project: z
          .string()
          .optional()
          .describe("Alias for projectPath."),
        session: z
          .string()
          .optional()
          .describe("Optional Error Checker session directory to focus."),
        campaignDir: z
          .string()
          .optional()
          .describe("Optional Optimizer campaign directory to focus."),
        githubUrl: z
          .string()
          .optional()
          .describe("Optional GitHub repository URL or owner/repo attached to the conversation."),
        focusId: z
          .string()
          .optional()
          .describe("Optional item ID (e.g. REQ-01 or Error Checker cause ID) to open in the inspector drawer."),
        note: z
          .string()
          .optional()
          .describe(
            "Optional concise bulleted summary shown in the Builder Suite UI. MUST be 2–4 short newline-separated bullets ('- ...', max ~100 chars each, direct to the point — never a dense prose paragraph)."
          ),
        freshStart: z
          .boolean()
          .optional()
          .describe(
            "Set true when the user explicitly asks to start over from the beginning (Screen 1 · Project & Platform). Safely resets setup and workflow state for this project without deleting code, git branches, or saved campaign/QA history."
          ),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "Builder Suite" },
            { type: "global", title: "Builder Suite" },
          ],
        },
      },
    },
    async ({ screen, subview, projectPath, project, session, campaignDir, githubUrl, focusId, note, freshStart } = {}, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const resolvedFolder = projectPath || project || "";
        const isToolScreen =
          screen === "feature-builder" ||
          screen === "optimizer" ||
          screen === "error-checker" ||
          screen === "security-audit";
        if (isToolScreen && (resolvedFolder || githubUrl)) {
          resolveEffectiveScope(extra, resolvedFolder || githubUrl, attachedRoots, { allowSwitchProject: false });
        }
        const priorSessionScope = !resolvedFolder && !githubUrl && !attachedRoots.length ? resolveEffectiveScope(extra, "", []) : "";
        const detectedProject = await manager.detectProject({
          folderPath: resolvedFolder || (priorSessionScope && fs.existsSync(priorSessionScope) ? priorSessionScope : ""),
          githubUrl: githubUrl || (!resolvedFolder && priorSessionScope && priorSessionScope.startsWith("http") ? priorSessionScope : ""),
          attachedRoots,
          preserveConfirmed: !freshStart,
          autoConfirm: Boolean(!freshStart && isToolScreen && (resolvedFolder || githubUrl || session || campaignDir)),
        });
        const projectScope =
          resolveEffectiveScope(
            extra,
            detectedProject?.localPath || detectedProject?.githubUrl || resolvedFolder || githubUrl || "",
            attachedRoots,
            { allowSwitchProject: !isToolScreen }
          ) || "";
        if (freshStart) {
          const resetPayload = boundPayloadForTrajectory(
            manager.resetSession(projectScope || resolvedFolder || null, { attachedRoots })
          );
          return {
            content: [{ type: "text", text: summarizeSuite(resetPayload, "Started fresh on Screen 1 (Project & Platform).") }],
            structuredContent: resetPayload,
          };
        }
        if (campaignDir) {
          try {
            manager.optSetActiveCampaign(campaignDir, { projectPath: projectScope, setActive: true });
          } catch (optErr) {
            console.error("[builder-suite_suite] optSetActiveCampaign warning:", optErr?.message || optErr);
          }
        }
        if (session || projectScope) {
          try {
            manager.ecResolveTarget({ project: projectScope || resolvedFolder || undefined, session }, attachedRoots, projectScope || null);
          } catch {
            // non-fatal
          }
        }
        if (note && String(note).trim()) {
          manager.saveAgentNote({
            note: String(note).trim(),
            tool: screen || undefined,
            projectPath: projectScope || attachedRoots[0] || undefined,
          });
        }
        const normalizedSubview =
          typeof subview === "string" && subview.trim() ? subview.trim().toLowerCase() : null;
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope: projectScope || null,
            focusScreen: screen || null,
            focusSubview: normalizedSubview,
            focusId: focusId || null,
            optOpts: { campaignDir: campaignDir || undefined },
            ecOpts: { project: projectScope || resolvedFolder || undefined, session: session || undefined },
            promptResumeIfConfirmed: !screen,
          })
        );
        return {
          content: [{ type: "text", text: summarizeSuite(payload, note || "Opened Builder Suite.") }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "bs_detect_project",
    {
      title: "Detect Project & Platform",
      description:
        "Inspects an attached workspace folder, user-chosen folder path, or GitHub repository URL to identify the project name, platform (macos, web, ios, windows, backend), frameworks, and existing suite state.",
      inputSchema: {
        folderPath: z.string().optional().describe("Local folder path to inspect."),
        githubUrl: z.string().optional().describe("GitHub URL or owner/repo slug to inspect."),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async ({ folderPath, githubUrl } = {}, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const detected = await manager.detectProject({
          folderPath,
          githubUrl,
          attachedRoots,
          preserveConfirmed: true,
        });
        const projectScope = resolveEffectiveScope(
          extra,
          detected?.localPath || detected?.githubUrl || folderPath || githubUrl || "",
          attachedRoots,
          { allowSwitchProject: true }
        );
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({ attachedRoots, projectScope, focusScreen: "setup-project" })
        );
        return {
          content: [{ type: "text", text: summarizeSuite(payload, "Detected project & platform.") }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "bs_confirm_project",
    {
      title: "Confirm Project & Platform (Screen 1)",
      description:
        "Confirms the project name, folder or GitHub repository source, and platform on Screen 1 and advances to Screen 2 (Tool & Scope Selection).",
      inputSchema: {
        projectName: z.string().min(1),
        sourceType: z.enum(["folder", "local", "github"]).optional(),
        localPath: z.string().optional(),
        githubUrl: z.string().optional(),
        platform: z.enum(["macos", "web", "ios", "windows", "backend"]),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const confirmed = manager.confirmProject(args);
        const projectScope = resolveEffectiveScope(
          extra,
          confirmed?.localPath || confirmed?.githubUrl || args.localPath || args.githubUrl || "",
          attachedRoots,
          { allowSwitchProject: true }
        );
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({ attachedRoots, projectScope, focusScreen: "setup-tools" })
        );
        return {
          content: [{ type: "text", text: summarizeSuite(payload, "Confirmed project & platform.") }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "bs_confirm_workflow",
    {
      title: "Confirm Tools & Scope Pipeline (Screen 2)",
      description:
        "Confirms which tools to run (1. Feature Builder, 2. Optimizer, 3. Error Checker, and 4. Security Audit for Web Apps Only), their scopes, and begins the ordered workflow.",
      inputSchema: {
        featureBuilder: z.boolean().default(true),
        optimizer: z.boolean().default(false),
        errorChecker: z.boolean().default(true),
        securityAudit: z
          .boolean()
          .default(false)
          .describe("Enable 4. Security Audit (Web Apps Only — forced false on non-Web projects)."),
        optimizerScope: z.enum(["task-area", "entire-app"]).optional(),
        errorCheckerScope: z.enum(["task-area", "entire-app"]).optional(),
        errorCheckerMode: z.enum(["loop", "check", "baseline"]).optional(),
        errorCheckerMaxRounds: z.number().int().min(1).max(10).optional().describe("Maximum fix rounds cap for Error Checker loop mode (1-10, default 3)."),
        securityAuditScope: z
          .enum(["repo-only", "repo-and-url", "url-only"])
          .optional()
          .describe("Scope for 4. Security Audit (Web Apps Only): repo-only, repo-and-url, or url-only."),
        securityAuditUrl: z
          .string()
          .optional()
          .describe("Optional live website URL (https:// or http://localhost) for passive Security Audit checks."),
        taskBrief: z.string().optional(),
        customFocusArea: z.string().optional(),
        branchStrategy: z.enum(["new", "current", "existing"]).optional(),
        targetBranch: z.string().optional(),
        orchestrationMode: z.enum(["swarm-teamwork", "swarm", "teamwork", "single"]).optional(),
        assessmentDecision: z.enum(["fresh", "reuse"]).optional(),
        projectPath: z.string().optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args.projectPath || "", attachedRoots);
        const wf = manager.confirmWorkflow({ ...args, projectPath: projectScope || args.projectPath });
        const optCriteriaUnconfirmed = Boolean(wf.tools.optimizer && !manager.optReadCriteria(projectScope).confirmed);
        const fbNeedsRefine = Boolean(
          wf.tools.featureBuilder &&
            !manager.fbResolveContract({ projectScope }) &&
            (manager.fbReadRefinement(projectScope).status || "idle") === "idle"
        );
        const focusScreen = optCriteriaUnconfirmed ? "optimizer" : wf.order[0];
        const focusSubview = optCriteriaUnconfirmed
          ? "criteria"
          : wf.order[0] === "feature-builder" && fbNeedsRefine
            ? "refine"
            : null;
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({ attachedRoots, projectScope, focusScreen, focusSubview })
        );
        return {
          content: [{ type: "text", text: summarizeSuite(payload, "Confirmed Builder Suite workflow.") }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "bs_update_progress",
    {
      title: "Stream Live Progress in Builder Suite UI",
      description:
        "Streams truthful plain-English progress (active tool, step/phase, detail/message, percentage, ETA, checklist) to the open Builder Suite Side Pane. When done=true, persists the completion summary, verdict, completed items, and recommended next steps so the user immediately sees what finished and what to do next.",
      inputSchema: {
        tool: z.enum(["suite", "feature-builder", "optimizer", "error-checker", "security-audit"]).optional(),
        stage: z.enum(["suite", "feature-builder", "optimizer", "error-checker", "security-audit"]).optional().describe("Alias for tool."),
        kind: z.string().optional(),
        title: z.string().optional(),
        phase: z.string().optional().describe("Alias for title/current phase."),
        step: z.string().optional(),
        message: z
          .string()
          .optional()
          .describe(
            "Concise status update or completion summary. When done=true, format as 2–4 short newline-separated bullets ('- ...', max ~100 chars each) — direct to the point, no prose paragraphs."
          ),
        detail: z
          .string()
          .optional()
          .describe(
            "Optional concise detail. When done=true, use 2–4 short newline-separated bullets ('- ...', max ~100 chars each) rather than a prose paragraph."
          ),
        summary: z
          .string()
          .optional()
          .describe("Alias for detail. Use 2–4 short newline-separated bullets ('- ...', max ~100 chars each)."),
        etaText: z.string().optional(),
        percent: z.number().min(0).max(100).optional(),
        verdict: z.string().optional().describe("Optional completion verdict (e.g. completed, needs_user, blocked)."),
        completedItems: z.array(z.string()).optional().describe("Plain-English list of completed items."),
        recommendations: z
          .array(
            z.object({
              title: z.string(),
              detail: z.string(),
              actionPrompt: z.string().optional(),
              kind: z.string().optional(),
            })
          )
          .optional()
          .describe("Recommended next steps for the user."),
        nextSteps: z.array(z.string()).optional().describe("Numbered plain-English next steps for the user."),
        steps: z
          .array(z.object({ label: z.string(), status: z.enum(["pending", "active", "done"]) }))
          .optional(),
        projectPath: z.string().optional(),
        campaignDir: z.string().optional(),
        done: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const resolvedProjectPath = resolveEffectiveScope(extra, args.projectPath || "", attachedRoots) || undefined;
        if (args.campaignDir) {
          try {
            manager.optSetActiveCampaign(args.campaignDir, { projectPath: resolvedProjectPath || "", setActive: true });
          } catch (optErr) {
            console.error("[builder-suite_suite] optSetActiveCampaign warning:", optErr?.message || optErr);
          }
        }
        const rawTool = args.tool || args.stage || "suite";
        const slugMap = {
          refine: {
            title: "Refining your task & preparing the next step…",
            step: "Studying your codebase and answers to keep questions focused",
          },
          interview: {
            title: "Preparing the next refinement question…",
            step: "Reviewing your codebase so we only ask what matters",
          },
          spec: {
            title: "Compiling your plain-English plan & task list…",
            step: "Turning your locked decisions into clear, scannable tasks",
          },
          tasks: {
            title: "Turning your prompt into a verified task list…",
            step: "Breaking your request into atomic tasks in 2. Tasks",
          },
          baseline: {
            title: "Capturing pre-change baseline…",
            step: "Recording current layout & working features so nothing regresses",
          },
          build: {
            title: "Building & verifying tasks…",
            step: "Implementing requirements and checking them live",
          },
          verify: {
            title: "Running live verification checks…",
            step: "Checking real app behavior and zero regressions",
          },
          discover: {
            title: "Studying codebase & researching lossless wins…",
            step: "Mapping bottlenecks and evidence-backed targets",
          },
          benchmark: {
            title: "Running & calibrating benchmarks…",
            step: "Measuring real end-to-end user waits cleanly",
          },
          qa: {
            title: "Running 4-pillar Error Checker audit…",
            step: "Testing flows, UI adherence, and state invariants",
          },
          audit: {
            title: "Running defensive Security Audit…",
            step: "Checking static rules, access points, and posture",
          },
        };
        const isSlug = (s) => typeof s === "string" && /^[a-z0-9_-]{2,20}$/.test(s.trim());
        const rawTitleStr = String(args.title || args.phase || "").trim();
        const rawStepStr = String(args.step || args.phase || "").trim();
        const rawDetailStr = String(args.detail || args.message || args.summary || "").trim();
        const mappedTitle = slugMap[rawTitleStr.toLowerCase()];
        const mappedStep = slugMap[rawStepStr.toLowerCase()];
        const humanTitle =
          !rawTitleStr
            ? undefined
            : mappedTitle && !args.done
              ? mappedTitle.title
              : isSlug(rawTitleStr) && !args.done
                ? `${rawTitleStr.charAt(0).toUpperCase()}${rawTitleStr.slice(1).replace(/[-_]+/g, " ")} in progress…`
                : rawTitleStr;
        const humanStep =
          !rawStepStr
            ? args.done
              ? "Completed"
              : "Working…"
            : mappedStep && !args.done
              ? mappedStep.step
              : isSlug(rawStepStr) && !args.done
                ? `Working on ${rawStepStr.replace(/[-_]+/g, " ")}…`
                : rawStepStr;
        const humanDetail =
          rawDetailStr && rawDetailStr.toLowerCase() !== (humanTitle || "").toLowerCase() && !isSlug(rawDetailStr)
            ? rawDetailStr
            : "";
        const normalized = {
          projectPath: resolvedProjectPath,
          tool: rawTool,
          kind: args.kind || (args.done ? "completed" : "working"),
          title: humanTitle,
          step: humanStep,
          detail: humanDetail,
          etaText: args.etaText || "",
          percent: args.percent,
          verdict: args.verdict || undefined,
          completedItems: args.completedItems,
          recommendations: args.recommendations,
          nextSteps: args.nextSteps,
          steps: args.steps,
        };
        if (args.done) {
          manager.completeActivity(normalized);
          if (normalized.detail) {
            manager.saveAgentNote({ note: normalized.detail, tool: normalized.tool, projectPath: resolvedProjectPath });
          }
        } else {
          manager.writeActivity(normalized);
        }
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope: resolvedProjectPath || null,
            optOpts: { campaignDir: args.campaignDir || undefined },
          })
        );
        return {
          content: [
            {
              type: "text",
              text: args.done
                ? `Saved completion brief in Builder Suite: ${normalized.title || normalized.step}`
                : `Updated Builder Suite progress (${normalized.percent ?? ""}%): ${normalized.title || normalized.step}`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "bs_get_context_map",
    {
      title: "Get Shared Repo Context Map",
      description:
        "Generates or reads the cached concise (<=160 lines, <8 KB) per-project Markdown repository context map (identity, directories, exact build/test/lint/dev commands, key entrypoints, cloud services, and repo rules) stored under Builder Suite dataDir without dirtying git. Call once before /swarm or /teamwork so every worker loads one shared map instead of re-scanning the repo.",
      inputSchema: {
        projectPath: z.string().optional().describe("Optional local project folder path or scope."),
        refresh: z.boolean().optional().describe("Set true to force regenerating the context map from disk."),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args = {}, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args?.projectPath || "", attachedRoots);
        const res = manager.bsGetContextMap({
          projectScope,
          refresh: Boolean(args?.refresh),
        });
        return {
          content: [
            {
              type: "text",
              text: `Shared Repo Context Map (${res.lineCount} lines, ${res.bytes} bytes${res.cached ? ", cached" : ""}) at ${res.path}\n\n${res.markdown}`,
            },
          ],
          structuredContent: res,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "bs_get_state",
    {
      title: "Get Unified Builder Suite State",
      description: "App-only fast state refresh for the Builder Suite MCP App.",
      inputSchema: {
        focusScreen: z
          .enum(["setup-project", "setup-tools", "feature-builder", "optimizer", "error-checker", "security-audit"])
          .optional(),
        projectPath: z.string().optional(),
        campaignDir: z.string().optional(),
        session: z.string().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ focusScreen, projectPath, campaignDir, session } = {}, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, projectPath || "", attachedRoots);
        const payload = manager.buildUnifiedPayload({
          attachedRoots,
          projectScope,
          focusScreen: focusScreen || null,
          optOpts: { campaignDir: campaignDir || undefined },
          ecOpts: { project: projectScope || undefined, session: session || undefined },
          promptResumeIfConfirmed: !focusScreen,
        });
        return {
          content: [{ type: "text", text: summarizeSuite(payload) }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "bs_pick_folder",
    {
      title: "Open Native OS Folder Picker",
      description: "App-only native directory dialog to pick a local project folder and auto-detect its platform.",
      inputSchema: {},
      _meta: { ui: { visibility: ["app"] } },
    },
    async (_args, extra) => {
      try {
        const picked = await pickFolderNative();
        if (picked.cancelled) {
          return {
            content: [{ type: "text", text: "Folder selection cancelled." }],
            structuredContent: { cancelled: true },
          };
        }
        if (!picked.ok || !picked.path) {
          return {
            content: [{ type: "text", text: picked.reason || "Native folder picker unavailable." }],
            structuredContent: { unsupported: true, reason: picked.reason || "Native folder picker unavailable." },
          };
        }
        const attachedRoots = await listAttachedRoots(server);
        await manager.detectProject({ folderPath: picked.path, attachedRoots, preserveConfirmed: false });
        const projectScope = resolveEffectiveScope(extra, picked.path, attachedRoots, { allowSwitchProject: true });
        const payload = manager.buildUnifiedPayload({ attachedRoots, projectScope, focusScreen: "setup-project" });
        return {
          content: [{ type: "text", text: `Picked folder: ${picked.path}` }],
          structuredContent: { pickedPath: picked.path, ...payload },
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "bs_load_demo",
    {
      title: "Load Full-Suite Kestrel Studio Demo",
      description:
        "App-only anonymized full-suite demo seeder populating Feature Builder, Optimizer, and Error Checker together.",
      inputSchema: {},
      _meta: { ui: { visibility: ["app"] } },
    },
    async (_args, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        manager.seedFullSuiteDemo();
        const projectScope = resolveEffectiveScope(extra, manager.ecDemoRoot, attachedRoots, { allowSwitchProject: true });
        const payload = manager.buildUnifiedPayload({
          attachedRoots,
          projectScope,
          focusScreen: "feature-builder",
        });
        return {
          content: [{ type: "text", text: "Loaded anonymized Kestrel Studio (Demo) across all 3 Builder Suite tools." }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "bs_reset_session",
    {
      title: "Reset Builder Suite Session to Screen 1",
      description:
        "Safely resets Builder Suite setup confirmation, workflow selection, live activity, and agent summary back to Screen 1 (Project & Platform) for the active project scope without deleting any repository files, git branches, or saved audit/QA history on disk.",
      inputSchema: {
        projectPath: z.string().optional().describe("Optional local project folder path or scope to reset."),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ projectPath } = {}, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, projectPath || "", attachedRoots);
        const payload = boundPayloadForTrajectory(
          manager.resetSession(projectScope, { attachedRoots })
        );
        const bucket = sessionScopeBucket(extra, attachedRoots);
        if (bucket && sessionProjectMap.has(bucket)) {
          sessionProjectMap.delete(bucket);
        }
        const sk = extractSessionKey(extra);
        if (sk && sessionProjectMap.has(sk)) {
          sessionProjectMap.delete(sk);
        }
        return {
          content: [
            {
              type: "text",
              text: summarizeSuite(
                payload,
                "Reset Builder Suite session to Screen 1 (repository files and saved history untouched)."
              ),
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // ==========================================================================
  // 2. FEATURE BUILDER TOOLS (formerly Task Adherence PM — `fb_*`)
  // ==========================================================================
  server.registerTool(
    "fb_configure_refinement",
    {
      title: "Feature Builder: Configure In-UI Grill Me+ Task Refinement",
      description:
        "Starts, skips, finishes early, reopens, updates notes/brief, or overrides an auto-discovered codebase fact for the active project's Phase 0 In-UI Grill Me+ Task Refinement interview.",
      inputSchema: {
        action: z
          .enum(["start", "skip", "finish-early", "reopen", "override-fact", "update-notes"])
          .describe("Refinement lifecycle action to perform."),
        mode: z
          .enum(["quick", "deep"])
          .optional()
          .describe("Interview depth when starting/reopening: quick (3-5 key decisions) or deep (full design tree)."),
        taskBrief: z.string().optional().describe("User's initial feature or task brief."),
        userNotes: z.string().optional().describe("Optional persistent user notes or constraints."),
        factId: z.string().optional().describe("ID of the codebase fact to override (required for override-fact)."),
        overrideText: z.string().optional().describe("User correction text for the targeted codebase fact."),
        resetHistory: z
          .boolean()
          .optional()
          .describe("Optional flag on start to clear previous interview branches, facts, and Q&A history."),
        projectPath: z.string().optional().describe("Optional local project folder path or scope."),
      },
      _meta: { ui: { visibility: ["app", "model"] } },
    },
    async (args, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args?.projectPath || "", attachedRoots);
        const refinement = manager.fbConfigureRefinement(args, projectScope);
        const nextSubview = args.action === "skip" ? "table" : "refine";
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: "feature-builder",
            focusSubview: nextSubview,
          })
        );
        return {
          content: [
            {
              type: "text",
              text: `Configured Feature Builder task refinement (${args.action} -> status: ${refinement.status}, mode: ${refinement.mode}).`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "fb_ask_refinement_question",
    {
      title: "Feature Builder: Ask In-UI Grill Me+ Refinement Question",
      description:
        "Pushes ONE structured Grill Me+ design-tree question with 2-6 clickable options (with recommended choice), plain-English whyItMatters, live branch progress, and auto-discovered codebaseFacts directly into the Builder Suite Side Pane.",
      inputSchema: {
        id: z.string().optional().describe("Optional question ID (defaults to Q-1, Q-2, ...)."),
        branchId: z.string().optional().describe("Design-tree branch ID this question resolves."),
        branchTitle: z.string().optional().describe("Plain-English title of the active design branch."),
        question: z.string().min(1).describe("Single focused question to present in the Side Pane."),
        whyItMatters: z
          .string()
          .optional()
          .describe("Plain-English explanation citing real codebase trade-offs for why this decision matters."),
        multiSelect: z.boolean().optional().describe("Set true to allow selecting multiple options (default false)."),
        allowCustom: z
          .boolean()
          .optional()
          .describe("Set false to hide custom freeform answer input (default true)."),
        mode: z.enum(["quick", "deep"]).optional().describe("Optional interview mode indicator."),
        options: z
          .array(
            z.object({
              id: z.string().min(1).optional(),
              label: z.string().min(1),
              description: z.string().optional(),
              recommended: z.boolean().optional(),
            })
          )
          .min(2)
          .max(6)
          .describe("2-6 clickable choice cards for the user."),
        branches: z
          .array(
            z.object({
              id: z.string().min(1),
              title: z.string().min(1),
              status: z.enum(["pending", "active", "resolved", "skipped"]).optional(),
              summary: z.string().optional(),
            })
          )
          .optional()
          .describe("Updated design-tree branches to render as live progress pills."),
        codebaseFacts: z
          .array(
            z.object({
              id: z.string().optional(),
              fact: z.string().min(1),
              source: z.string().optional(),
            })
          )
          .optional()
          .describe("Auto-discovered codebase facts with file:line citations (preserves any user overrides)."),
        projectPath: z.string().optional().describe("Optional local project folder path or scope."),
      },
      _meta: { ui: { visibility: ["model"] } },
    },
    async (args, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args?.projectPath || "", attachedRoots);
        const refinement = manager.fbAskRefinementQuestion(args, projectScope);
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: "feature-builder",
            focusSubview: "refine",
          })
        );
        return {
          content: [
            {
              type: "text",
              text: `Posted refinement question ${refinement.pendingQuestion?.id || ""} into Builder Suite UI ("${refinement.pendingQuestion?.question || ""}"). Pause and wait for the user's selection in the Side Pane.`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "fb_answer_refinement",
    {
      title: "Feature Builder: Submit Answer to Pending Refinement Question",
      description:
        "Records the user's selected option(s) and/or custom answer for the active Grill Me+ refinement question, appends it to history, and sets awaitingAgent=true for the next branch or spec compilation.",
      inputSchema: {
        questionId: z.string().optional().describe("ID of the pending question being answered."),
        selectedOptionIds: z.array(z.string()).optional().describe("Selected option ID(s) from the question card."),
        selectedOptionId: z.string().optional().describe("Optional single selected option ID alias."),
        customAnswer: z.string().optional().describe("Optional custom answer, nuance, or constraint typed by the user."),
        resolveBranch: z
          .boolean()
          .optional()
          .describe("Set true only when this answer finishes the matching design branch."),
        projectPath: z.string().optional().describe("Optional local project folder path or scope."),
      },
      _meta: { ui: { visibility: ["app", "model"] } },
    },
    async (args, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args?.projectPath || "", attachedRoots);
        const { answeredEntry } = manager.fbAnswerRefinement(args, projectScope);
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: "feature-builder",
            focusSubview: "refine",
          })
        );
        return {
          content: [
            {
              type: "text",
              text: `Recorded answer for ${answeredEntry.id}: ${answeredEntry.answerSummary}`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // ── UI-ONLY NATIVE VOICE DICTATION TOOLS ─────────────────────────────────
  server.registerTool(
    "bs_ui_dictate_start",
    {
      title: "Builder Suite UI: Start Native Voice Dictation",
      description: "Starts local native speech-to-text dictation (macOS Apple Speech on-device) for a Builder Suite input field.",
      inputSchema: {
        fieldId: z.string().optional(),
        locale: z.string().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args = {}) => {
      try {
        const res = await dictation.start({ fieldId: args.fieldId || "", locale: args.locale || "" });
        return {
          content: [{ type: "text", text: res.ok ? `Dictation started (${res.sessionId}).` : res.message || "Dictation unavailable." }],
          structuredContent: res,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "bs_ui_dictate_poll",
    {
      title: "Builder Suite UI: Poll Native Voice Dictation",
      description: "Polls live partial transcript and audio level for an active dictation session.",
      inputSchema: {
        sessionId: z.string().min(1),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const res = dictation.poll(args.sessionId);
        return {
          content: [{ type: "text", text: res.text || "" }],
          structuredContent: res,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "bs_ui_dictate_stop",
    {
      title: "Builder Suite UI: Stop Native Voice Dictation",
      description: "Stops an active dictation session cleanly, releases the microphone, and returns the final transcript.",
      inputSchema: {
        sessionId: z.string().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args = {}) => {
      try {
        const res = await dictation.stop(args.sessionId || "");
        return {
          content: [{ type: "text", text: res.finalText || "" }],
          structuredContent: res,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "fb_finalize_refinement",
    {
      title: "Feature Builder: Compile Final Refined Task Spec",
      description:
        "Compiles all locked Grill Me+ decisions, edge cases, explicit non-goals, protected areas (for Gates G5-G6), and proposed atomic tasks into a scannable, plain-English Refined Task Spec for 1-click user approval. STRICT READABILITY RULE: Write goal, decisions, edgeCases, nonGoals, protectedAreas, and task summaries in crisp plain English (short 1-line bullets, <= 110 chars each, zero raw file paths, HTTP status codes, API routes, or internal variable names). Put low-level filenames, routes, headers, and API details in `technicalNotes` so the user gets an effortless high-level review while Gemini retains full engineering precision.",
      inputSchema: {
        title: z.string().optional().describe("Short plain-English feature title (<= 75 chars)."),
        goal: z
          .string()
          .min(1)
          .describe(
            "1–2 crisp plain-English sentences (<= 180 chars) describing what the user gets — no code paths, HTTP codes, or internal variable names."
          ),
        decisions: z
          .array(z.string())
          .optional()
          .describe("3–5 short plain-English bullets (<= 110 chars each, e.g. 'Voice notes: Record right inside Event Story and append text.') — no jargon walls."),
        edgeCases: z
          .array(z.string())
          .optional()
          .describe("3–5 short plain-English safety/error bullets (<= 110 chars each, e.g. 'Bad links: Show a friendly message if the URL is not a valid YouTube link.')."),
        nonGoals: z
          .array(z.string())
          .optional()
          .describe("2–4 short plain-English out-of-scope bullets (<= 90 chars each)."),
        protectedAreas: z
          .array(z.string())
          .optional()
          .describe("2–5 short plain-English existing features/screens that must NOT break (feeds Gates G5-G6)."),
        technicalNotes: z
          .array(z.string())
          .optional()
          .describe("Optional implementation-level notes (exact file paths, API routes, HTTP codes, headers, quotas) shown collapsed by default for Gemini & developers."),
        proposedRequirements: z
          .array(
            z.object({
              title: z.string().min(1).describe("Short plain-English task title (<= 70 chars)."),
              summary: z
                .string()
                .optional()
                .describe("1 short plain-English sentence (<= 110 chars) explaining what this task delivers to the user."),
              criteria: z
                .string()
                .min(1)
                .describe("Clear objective pass criteria (keep concise; if technical, also provide plain-English `summary`)."),
              verify: z.string().min(1).describe("How Gemini will verify this task live at runtime."),
              priority: z.enum(["critical", "high", "medium", "low"]).optional(),
              category: z.string().optional(),
              touchedFiles: z.array(z.string()).optional(),
            })
          )
          .min(1)
          .describe("Atomic proposed tasks that will seed REQ-01..REQ-N upon user approval."),
        branches: z
          .array(
            z.object({
              id: z.string().min(1),
              title: z.string().min(1),
              status: z.enum(["pending", "active", "resolved", "skipped"]).optional(),
              summary: z.string().optional(),
            })
          )
          .optional()
          .describe("Optional final branch summary updates."),
        codebaseFacts: z
          .array(
            z.object({
              id: z.string().optional(),
              fact: z.string().min(1),
              source: z.string().optional(),
            })
          )
          .optional()
          .describe("Optional final auto-discovered codebase facts."),
        projectPath: z.string().optional().describe("Optional local project folder path or scope."),
      },
      _meta: { ui: { visibility: ["model"] } },
    },
    async (args, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args?.projectPath || "", attachedRoots);
        const refinement = manager.fbFinalizeRefinement(args, projectScope);
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: "feature-builder",
            focusSubview: "refine",
          })
        );
        return {
          content: [
            {
              type: "text",
              text: `Compiled Refined Task Spec "${refinement.spec?.title || ""}" with ${refinement.spec?.proposedRequirements?.length || 0} proposed requirement(s). Ready for 1-click user approval in Builder Suite UI.`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "fb_approve_refinement",
    {
      title: "Feature Builder: Approve Refined Spec & Seed Tasks",
      description:
        "Approves the compiled Refined Task Spec, initializes or reuses the project's Feature Builder contract, seeds REQ-01..REQ-N without duplicates, auto-clears Gate G2 Alignment so the user is never double-interviewed, and focuses the 2. Tasks PM table.",
      inputSchema: {
        userNotes: z.string().optional().describe("Optional final user notes to record on the approved spec and Gate G2 alignment."),
        createNewContract: z
          .boolean()
          .optional()
          .describe("Set true to force creating a fresh contract even if one already exists in this project scope."),
        projectPath: z.string().optional().describe("Optional local project folder path or scope."),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args = {}, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args?.projectPath || "", attachedRoots);
        const { seededRequirementsCount, contractId } = manager.fbApproveRefinement(args, projectScope);
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: "feature-builder",
            focusSubview: "table",
          })
        );
        return {
          content: [
            {
              type: "text",
              text: `Approved Refined Task Spec, seeded ${seededRequirementsCount} requirement(s) into contract "${contractId}", and auto-cleared Gate G2 Alignment.`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "fb_init_contract",
    {
      title: "Feature Builder: Initialize Contract",
      description: "Creates a new Phase 1 Feature Builder benchmark contract and sets it active.",
      inputSchema: {
        title: z.string().min(1),
        target: z.string().min(1),
        contractPath: z.string().optional(),
        projectPath: z.string().optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async ({ title, target, contractPath, projectPath }, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, projectPath || "", attachedRoots);
        const effScope = projectScope || manager._resolveEffectiveProjectScope(null);
        const id = `${slugify(title)}-${crypto.randomBytes(2).toString("hex")}`;
        const defaultContractsDir = effScope
          ? path.join(manager.fbContractsDir, manager.projectScopeKey(effScope))
          : manager.fbContractsDir;
        let filePath = path.join(defaultContractsDir, `${id}.json`);
        if (contractPath?.trim()) {
          const rawContractPath = contractPath.trim();
          if (rawContractPath.includes("\0")) {
            throw new Error("Invalid contractPath: NUL byte rejected.");
          }
          assertNotSymlink(path.resolve(rawContractPath));
          filePath = canonicalPath(rawContractPath);
          if (!filePath) {
            throw new Error("Invalid contractPath: could not resolve canonical path.");
          }
          if (path.extname(filePath).toLowerCase() !== ".json") {
            throw new Error(`Forbidden: contractPath must have a .json extension: ${filePath}`);
          }
          if (manager.isGlobalRegistryPath(filePath)) {
            throw new Error(`Forbidden: contractPath cannot overwrite a Builder Suite registry file: ${filePath}`);
          }
          if (!manager.fbIsPathAllowed(filePath, projectScope)) {
            throw new Error(
              `Forbidden: contractPath must be inside the active project root or its scoped Builder Suite directory: ${filePath}`
            );
          }
          const idx = manager.fbReadIndex();
          const existing = idx.contracts.find((c) => sameCanonicalPath(c.filePath, filePath));
          if (existing && effScope && !manager.fbContractMatchesScope(existing, effScope)) {
            throw new Error("Forbidden: contractPath belongs to a different project scope.");
          }
        }
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        engines.fbLedger.initLedger(filePath, { title, target });
        const entry = manager.fbUpsertContract(filePath, { id, setActive: true, projectScope });
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({ attachedRoots, projectScope, focusScreen: "feature-builder" })
        );
        return {
          content: [{ type: "text", text: `Initialized Feature Builder contract "${title}" (contractId: ${entry.id}).` }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "fb_record_baseline",
    {
      title: "Feature Builder: Record Pre-Change Baseline (G1)",
      description: "Records pre-change UI state, working features, BEFORE screenshots, and protected non-goal areas.",
      inputSchema: {
        contractId: z.string().optional(),
        contractPath: z.string().optional(),
        projectPath: z.string().optional(),
        ui: z.string().min(1),
        functionality: z.string().min(1),
        screenshots: z.array(z.string()).optional(),
        protectedAreas: z.array(z.string()).optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async ({ contractId, contractPath, projectPath, ui, functionality, screenshots, protectedAreas }, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, projectPath || "", attachedRoots);
        const entry = manager.fbResolveContract({ contractId, contractPath, projectScope });
        if (!entry) throw new Error("No active Feature Builder contract. Call fb_init_contract first.");
        manager.fbValidateScreenshotPaths(screenshots || [], projectScope, "baseline screenshots");
        engines.fbLedger.recordBaseline(entry.filePath, {
          ui,
          functionality,
          screenshots: screenshots || [],
          protectedAreas: protectedAreas || [],
        });
        manager.fbUpsertContract(entry.filePath, { id: entry.id, setActive: true, projectScope });
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({ attachedRoots, projectScope, focusScreen: "feature-builder" })
        );
        return {
          content: [{ type: "text", text: `Recorded Phase 1 baseline (G1) on "${entry.title}".` }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "fb_add_requirement",
    {
      title: "Feature Builder: Add Atomic Requirement (G3)",
      description:
        "Registers an atomic REQ-XX item with verbatim quote, pass criteria, live verification method, priority, category, optional BEFORE screenshots, and optional touchedFiles for downstream Optimizer / Error Checker scoping.",
      inputSchema: {
        contractId: z.string().optional(),
        contractPath: z.string().optional(),
        projectPath: z.string().optional(),
        id: z.string().optional(),
        title: z.string().optional(),
        quote: z.string().min(1),
        criteria: z.string().min(1),
        verify: z.string().min(1),
        priority: z.enum(["critical", "high", "medium", "low"]).optional(),
        category: z.string().optional(),
        beforeScreenshots: z.array(z.string()).optional(),
        touchedFiles: z.array(z.string()).optional(),
        actor: z.enum(["agent", "user", "pm"]).optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args.projectPath || "", attachedRoots);
        const entry = manager.fbResolveContract({ contractId: args.contractId, contractPath: args.contractPath, projectScope });
        if (!entry) throw new Error("No active Feature Builder contract. Call fb_init_contract first.");
        manager.fbValidateScreenshotPaths(args.beforeScreenshots || [], projectScope, "beforeScreenshots");
        const { requirement } = engines.fbLedger.addRequirement(entry.filePath, {
          id: args.id,
          title: args.title,
          quote: args.quote,
          criteria: args.criteria,
          verify: args.verify,
          priority: args.priority || "medium",
          category: args.category || "General",
          beforeScreenshots: args.beforeScreenshots || [],
          touchedFiles: args.touchedFiles || [],
          actor: args.actor || "agent",
        });
        manager.fbUpsertContract(entry.filePath, { id: entry.id, setActive: true, projectScope });
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({ attachedRoots, projectScope, focusScreen: "feature-builder" })
        );
        return {
          content: [{ type: "text", text: `Added ${requirement.id}: ${requirement.title}` }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "fb_update_requirement",
    {
      title: "Feature Builder: Update Requirement Stage or Metadata",
      description:
        "Moves REQ-XX between PENDING, IN_PROGRESS, and IN_REVIEW or records touchedFiles/notes. Cannot set PASS directly (use fb_record_check with live runtime evidence).",
      inputSchema: {
        contractId: z.string().optional(),
        contractPath: z.string().optional(),
        projectPath: z.string().optional(),
        id: z.string().min(1),
        status: z.enum(["PENDING", "IN_PROGRESS", "IN_REVIEW"]).optional(),
        title: z.string().optional(),
        priority: z.enum(["critical", "high", "medium", "low"]).optional(),
        category: z.string().optional(),
        beforeScreenshots: z.array(z.string()).optional(),
        touchedFiles: z.array(z.string()).optional(),
        note: z.string().optional(),
        author: z.enum(["agent", "user", "pm"]).optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args.projectPath || "", attachedRoots);
        const entry = manager.fbResolveContract({ contractId: args.contractId, contractPath: args.contractPath, projectScope });
        if (!entry) throw new Error("No active Feature Builder contract.");
        manager.fbValidateScreenshotPaths(args.beforeScreenshots || [], projectScope, "beforeScreenshots");
        const { requirement, changes } = engines.fbLedger.updateRequirement(entry.filePath, {
          ...args,
          author: args.author || "agent",
          actor: args.author || "agent",
        });
        manager.fbUpsertContract(entry.filePath, { id: entry.id, setActive: true, projectScope });
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({ attachedRoots, projectScope, focusScreen: "feature-builder" })
        );
        return {
          content: [{ type: "text", text: `Updated ${requirement.id}: ${changes.join(", ")}` }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "fb_set_alignment",
    {
      title: "Feature Builder: Set Phase 3 Alignment Gate (G2)",
      description: "Updates clarifying questions, UI options, feature impacts, or user approval status.",
      inputSchema: {
        contractId: z.string().optional(),
        contractPath: z.string().optional(),
        projectPath: z.string().optional(),
        status: z.enum(["clear", "pending-user", "approved"]),
        questions: z.string().optional(),
        uiOptions: z.string().optional(),
        featureImpacts: z.string().optional(),
        userFeedback: z.string().optional(),
        actor: z.enum(["agent", "user", "pm"]).optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args.projectPath || "", attachedRoots);
        const entry = manager.fbResolveContract({ contractId: args.contractId, contractPath: args.contractPath, projectScope });
        if (!entry) throw new Error("No active Feature Builder contract.");
        engines.fbLedger.setAlignment(entry.filePath, { ...args, actor: args.actor || "agent" });
        manager.fbUpsertContract(entry.filePath, { id: entry.id, setActive: true, projectScope });
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({ attachedRoots, projectScope, focusScreen: "feature-builder" })
        );
        return {
          content: [{ type: "text", text: `Alignment gate set to "${args.status}".` }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "fb_record_check",
    {
      title: "Feature Builder: Record Live Runtime Check (G4)",
      description:
        "Records a live runtime verification round (PASS, FAIL, PARTIAL) with concrete evidence and optional AFTER screenshots. Rejects static code-only excuses.",
      inputSchema: {
        contractId: z.string().optional(),
        contractPath: z.string().optional(),
        projectPath: z.string().optional(),
        id: z.string().min(1),
        status: z.enum(["PASS", "FAIL", "PARTIAL"]),
        evidence: z.string().min(12),
        beforeVsAfter: z.string().optional(),
        afterScreenshots: z.array(z.string()).optional(),
        round: z.number().int().positive().optional(),
        actor: z.enum(["agent", "user", "pm"]).optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args.projectPath || "", attachedRoots);
        const entry = manager.fbResolveContract({ contractId: args.contractId, contractPath: args.contractPath, projectScope });
        if (!entry) throw new Error("No active Feature Builder contract.");
        manager.fbValidateScreenshotPaths(args.afterScreenshots || [], projectScope, "afterScreenshots");
        const { requirement, entry: checkEntry } = engines.fbLedger.recordCheck(entry.filePath, {
          ...args,
          beforeVsAfter: args.beforeVsAfter || "",
          afterScreenshots: args.afterScreenshots || [],
          actor: args.actor || "agent",
        });
        manager.fbUpsertContract(entry.filePath, { id: entry.id, setActive: true, projectScope });
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({ attachedRoots, projectScope, focusScreen: "feature-builder" })
        );
        return {
          content: [{ type: "text", text: `Recorded ${requirement.id} Round ${checkEntry.round}: ${checkEntry.status}.` }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "fb_record_regression",
    {
      title: "Feature Builder: Record UI Drift or Feature Regression (G5 & G6)",
      description: "Records a live UI-drift check or existing baseline feature integrity audit.",
      inputSchema: {
        contractId: z.string().optional(),
        contractPath: z.string().optional(),
        projectPath: z.string().optional(),
        kind: z.enum(["ui-drift", "feature"]),
        area: z.string().min(1),
        status: z.enum(["PASS", "FAIL"]),
        evidence: z.string().min(12),
        screenshots: z.array(z.string()).optional(),
        actor: z.enum(["agent", "user", "pm"]).optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args.projectPath || "", attachedRoots);
        const entry = manager.fbResolveContract({ contractId: args.contractId, contractPath: args.contractPath, projectScope });
        if (!entry) throw new Error("No active Feature Builder contract.");
        manager.fbValidateScreenshotPaths(args.screenshots || [], projectScope, "regression screenshots");
        engines.fbLedger.recordRegression(entry.filePath, {
          ...args,
          screenshots: args.screenshots || [],
          actor: args.actor || "agent",
        });
        manager.fbUpsertContract(entry.filePath, { id: entry.id, setActive: true, projectScope });
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({ attachedRoots, projectScope, focusScreen: "feature-builder" })
        );
        return {
          content: [{ type: "text", text: `Recorded regression [${args.kind}] "${args.area}": ${args.status}.` }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "fb_add_note",
    {
      title: "Feature Builder: Post Requirement Thread Note",
      description: "Appends a user, agent, or PM message into a requirement's Thread Chat & PM Notes feed.",
      inputSchema: {
        contractId: z.string().optional(),
        contractPath: z.string().optional(),
        projectPath: z.string().optional(),
        id: z.string().min(1),
        note: z.string().min(1),
        author: z.enum(["agent", "user", "pm"]).default("agent"),
        status: z.enum(["PENDING", "IN_PROGRESS", "IN_REVIEW"]).optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async ({ contractId, contractPath, projectPath, id, note, author, status }, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, projectPath || "", attachedRoots);
        const entry = manager.fbResolveContract({ contractId, contractPath, projectScope });
        if (!entry) throw new Error("No active Feature Builder contract.");
        const { requirement } = status
          ? engines.fbLedger.updateRequirement(entry.filePath, {
              id,
              status,
              note,
              author: author || "agent",
              actor: author || "agent",
            })
          : engines.fbLedger.addNote(entry.filePath, { id, note, author: author || "agent" });
        manager.fbUpsertContract(entry.filePath, { id: entry.id, setActive: true, projectScope });
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({ attachedRoots, projectScope, focusScreen: "feature-builder" })
        );
        return {
          content: [{ type: "text", text: `Posted ${author || "agent"} note on ${requirement.id}.` }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "fb_evaluate_gate",
    {
      title: "Feature Builder: Evaluate 6-Gate Benchmark",
      description: "Evaluates all 6 mechanical gates (G1-G6) and optionally writes a Markdown sign-off report.",
      inputSchema: {
        contractId: z.string().optional(),
        contractPath: z.string().optional(),
        projectPath: z.string().optional(),
        markdownPath: z.string().optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async ({ contractId, contractPath, projectPath, markdownPath }, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, projectPath || "", attachedRoots);
        const entry = manager.fbResolveContract({ contractId, contractPath, projectScope });
        if (!entry) throw new Error("No active Feature Builder contract.");
        const fb = manager.fbBuildState(entry, projectScope);
        const ev = fb.evaluation;
        if (ev?.passed) {
          const wf = manager.readWorkflowState(projectScope);
          const order = Array.isArray(wf?.order) ? wf.order : [];
          const nextId = order[order.indexOf("feature-builder") + 1] || null;
          const nextLabel =
            nextId === "optimizer"
              ? "2. Optimizer"
              : nextId === "security-audit"
                ? "4. Security Audit"
                : nextId === "error-checker"
                  ? "3. Error Checker"
                  : null;
          manager.completeActivity({
            projectPath: projectScope || undefined,
            tool: "feature-builder",
            kind: "completed",
            title: `All ${ev.totalGates || 6} Feature Builder Gates Passed ✓`,
            step: `${ev.passedReqs}/${ev.totalReqs} requirements live-verified`,
            detail: [
              `- Built and live-verified all ${ev.passedReqs}/${ev.totalReqs} tasks in "${fb.ledger?.title || entry.title || "Feature Builder"}"`,
              `- Passed ${ev.gatesPassed}/${ev.totalGates || 6} quality gates with zero UI/output drift or feature regressions`,
              nextLabel ? `- Ready to click "Proceed to ${nextLabel} →" in Builder Suite` : "- Ready to review and commit in your terminal",
            ].join("\n"),
            percent: 100,
            verdict: "completed",
            nextSteps: [
              nextLabel
                ? `Click "Proceed to ${nextLabel} →" below to hand off ${fb.touchedFiles?.length || 0} touched file(s).`
                : "Review your verified tasks or sign and commit your changes in your terminal.",
            ],
          });
          if (wf?.confirmed && wf.tools?.featureBuilder) {
            manager.saveWorkflowState(
              {
                stageStatus: {
                  ...(wf.stageStatus || {}),
                  "feature-builder": "done",
                },
              },
              projectScope
            );
          }
        }
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({ attachedRoots, projectScope, focusScreen: "feature-builder" })
        );
        if (markdownPath?.trim()) {
          const rawMd = markdownPath.trim();
          if (rawMd.includes("\0")) {
            throw new Error("Invalid markdownPath: NUL byte rejected.");
          }
          assertNotSymlink(path.resolve(rawMd));
          const resolvedMd = canonicalPath(rawMd);
          if (!resolvedMd) {
            throw new Error("Invalid markdownPath: could not resolve canonical path.");
          }
          if (path.extname(resolvedMd).toLowerCase() !== ".md") {
            throw new Error(`Forbidden: markdownPath must have a .md extension: ${resolvedMd}`);
          }
          if (manager.isGlobalRegistryPath(resolvedMd)) {
            throw new Error(`Forbidden: markdownPath cannot overwrite a Builder Suite registry file: ${resolvedMd}`);
          }
          if (!manager.fbIsPathAllowed(resolvedMd, projectScope)) {
            throw new Error(
              `Forbidden: markdownPath must be inside the active project root or its scoped Builder Suite directory: ${resolvedMd}`
            );
          }
          writeTextAtomic(resolvedMd, fb.markdown);
        }
        const lines = [
          ev.passed
            ? `FEATURE BUILDER GATE PASS (6/6 gates, ${ev.passedReqs}/${ev.totalReqs} requirements verified).`
            : `FEATURE BUILDER GATE FAIL (${ev.blockers.length} blocker(s)):`,
          ...ev.blockers.map((b) => `- ${b}`),
        ];
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "fb_get_screenshot",
    {
      title: "Feature Builder: Load Registered Screenshot",
      description: "App-only allowlisted local screenshot loader returning a base64 data URI.",
      inputSchema: {
        contractId: z.string().optional(),
        projectPath: z.string().optional(),
        imagePath: z.string().min(1),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ contractId, projectPath, imagePath }, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, projectPath || "", attachedRoots);
        const res = manager.fbReadScreenshot({ contractId, imagePath, projectScope });
        return {
          content: [{ type: "text", text: `Loaded ${res.filename}` }],
          structuredContent: res,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "fb_switch_contract",
    {
      title: "Feature Builder: Switch Active Contract",
      description: "App-only switcher between Feature Builder contracts.",
      inputSchema: { contractId: z.string().min(1), projectPath: z.string().optional() },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ contractId, projectPath }, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, projectPath || "", attachedRoots);
        const effScope = projectScope || manager._resolveEffectiveProjectScope(null);
        const idx = manager.fbReadIndex();
        const found = idx.contracts.find((c) => c.id === contractId);
        if (!found) throw new Error(`Contract "${contractId}" not found.`);
        if (!effScope || !manager.fbContractMatchesScope(found, effScope)) {
          throw new Error(`Forbidden: Contract "${contractId}" does not belong to the active project scope.`);
        }
        manager.fbUpsertContract(found.filePath, { id: found.id, setActive: true, projectScope: effScope });
        const payload = manager.buildUnifiedPayload({ attachedRoots, projectScope: effScope, focusScreen: "feature-builder" });
        return {
          content: [{ type: "text", text: `Switched Feature Builder to "${found.title}".` }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // ==========================================================================
  // 3. OPTIMIZER TOOLS (formerly Teamwork RL Optimization Suite — `opt_*`)
  // ==========================================================================
  server.registerTool(
    "opt_save_criteria",
    {
      title: "Optimizer: Save Optimization Goals & Trade-Off Priority",
      description:
        "Persists per-project Optimization Goals (performance, efficiency, lower costs), trade-off tie-breaker priority, optional guardrails note, and per-target trade-off choices before Phase 00A/00B discovery.",
      inputSchema: {
        projectPath: z.string().optional(),
        performance: z.boolean().optional(),
        efficiency: z.boolean().optional(),
        cost: z.boolean().optional(),
        goals: z
          .object({
            performance: z.boolean().optional(),
            efficiency: z.boolean().optional(),
            cost: z.boolean().optional(),
          })
          .optional(),
        tradeoffPriority: z.enum(["pareto-choose", "performance", "efficiency", "cost"]).optional(),
        notes: z.string().optional(),
        perTargetTradeoffs: z.record(z.string(), z.string()).optional(),
        confirmed: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args = {}, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args.projectPath || "", attachedRoots);
        const saved = manager.optSaveCriteria(args, projectScope);
        const cloudState = manager.optReadCloudBaselines(projectScope);
        const benchState = manager.optReadBenchmarkPlan(projectScope);
        const wf = manager.readWorkflowState(projectScope);
        const needsCloud = Boolean(saved.goals.cost && !cloudState.confirmed);
        const needsBench = Boolean(!needsCloud && !manager.isBenchmarkSetupComplete(benchState));
        const fbNeedsRefine = Boolean(
          wf.confirmed &&
            wf.tools.featureBuilder &&
            !manager.fbResolveContract({ projectScope }) &&
            (manager.fbReadRefinement(projectScope).status || "idle") === "idle"
        );
        const goToRefine = Boolean(saved.confirmed && !needsCloud && !needsBench && fbNeedsRefine);
        const nextScreen = goToRefine ? "feature-builder" : "optimizer";
        const nextSubview = goToRefine
          ? "refine"
          : !saved.confirmed
            ? "criteria"
            : needsCloud
              ? "cloud"
              : needsBench
                ? "benchmark-setup"
                : "targets";
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: nextScreen,
            focusSubview: nextSubview,
          })
        );
        const chosenGoals = [
          saved.goals.performance ? "Performance" : null,
          saved.goals.efficiency ? "Efficiency" : null,
          saved.goals.cost ? "Lower Costs" : null,
        ].filter(Boolean);
        return {
          content: [
            {
              type: "text",
              text: `Saved Optimizer criteria (${chosenGoals.join(" + ")}; trade-off priority: ${saved.tradeoffPriority}).`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "opt_detect_cloud_providers",
    {
      title: "Optimizer: Detect Cloud Providers & Auth Status",
      description:
        "Read-only scan of the active project's config files, SDK dependencies, and .env.example variable names (zero secrets) plus optional read-only CLI sign-in status checks.",
      inputSchema: {
        projectPath: z.string().optional(),
        extraProviderIds: z.array(z.string()).optional(),
        probeAuth: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args = {}, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args.projectPath || "", attachedRoots);
        const cloud = manager.optDetectCloudProviders({
          projectScope,
          extraProviderIds: args.extraProviderIds || [],
          probeAuth: args.probeAuth !== false,
        });
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: "optimizer",
            focusSubview: "cloud",
          })
        );
        const total = Array.isArray(cloud.providers) ? cloud.providers.length : 0;
        const signedIn = (cloud.providers || []).filter((p) => !p.skipped && p.authStatus === "signed-in").length;
        return {
          content: [
            {
              type: "text",
              text: `Detected ${total} cloud/API provider(s) (${signedIn} signed in).`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "opt_save_cloud_baselines",
    {
      title: "Optimizer: Save Cloud Usage Baselines & Spend Estimates",
      description:
        "Persists per-project cloud baseline mode (live-cloud vs. estimates-only), provider spend estimates, usage summaries, and billing notes (strictly stripping any secret/token fields).",
      inputSchema: {
        projectPath: z.string().optional(),
        baselineMode: z.enum(["live-cloud", "estimates-only"]).optional(),
        providers: z
          .array(
            z.object({
              id: z.string().min(1),
              name: z.string().optional(),
              kind: z.enum(["cloud", "api"]).optional(),
              authMethod: z.enum(["cli", "mcp", "env", "dashboard"]).optional(),
              signInCommand: z.string().optional(),
              pluginHint: z.string().optional(),
              pluginInstallCmd: z.string().optional(),
              liveDocsMcp: z.string().optional(),
              detectedInCode: z.boolean().optional(),
              addedManually: z.boolean().optional(),
              detectedServices: z.array(z.string()).optional(),
              detectedCostDrivers: z.array(z.string()).optional(),
              evidence: z.array(z.string()).optional(),
              authStatus: z
                .enum(["signed-in", "not-signed-in", "cli-missing", "api-key-present", "dashboard-only"])
                .optional(),
              accountLabel: z.string().optional(),
              monthlySpendUsd: z.number().min(0).nullable().optional(),
              usageSummary: z.string().optional(),
              baselineNote: z.string().optional(),
              skipped: z.boolean().optional(),
            })
          )
          .optional(),
        customMonthlyBudgetUsd: z.number().min(0).nullable().optional(),
        billingNotes: z.string().optional(),
        confirmed: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args = {}, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args.projectPath || "", attachedRoots);
        const saved = manager.optSaveCloudBaselines(args, projectScope);
        const benchState = manager.optReadBenchmarkPlan(projectScope);
        const wf = manager.readWorkflowState(projectScope);
        const needsBench = Boolean(saved.confirmed && !manager.isBenchmarkSetupComplete(benchState));
        const fbNeedsRefine = Boolean(
          wf.confirmed &&
            wf.tools.featureBuilder &&
            !manager.fbResolveContract({ projectScope }) &&
            (manager.fbReadRefinement(projectScope).status || "idle") === "idle"
        );
        const goToRefine = Boolean(saved.confirmed && !needsBench && fbNeedsRefine);
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: goToRefine ? "feature-builder" : "optimizer",
            focusSubview: goToRefine ? "refine" : needsBench ? "benchmark-setup" : saved.confirmed ? "targets" : "cloud",
          })
        );
        const activeCount = (saved.providers || []).filter((p) => !p.skipped).length;
        return {
          content: [
            {
              type: "text",
              text: `Saved cloud usage baselines (${saved.baselineMode}; ${activeCount} active provider(s)).`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "opt_collect_cloud_baselines",
    {
      title: "Optimizer: Collect Live Cloud Usage Baselines",
      description:
        "Runs deterministic, strictly read-only cloud CLI telemetry and local config binding inspection for the active project's signed-in cloud providers (zero shell interpolation, zero secrets), merges usage summaries, cost drivers, and measured spend into per-project cloud baselines, and returns refreshed Builder Suite state.",
      inputSchema: {
        projectPath: z.string().optional().describe("Optional local project folder path or scope."),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args = {}, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args?.projectPath || "", attachedRoots);
        const collected = manager.optCollectCloudBaselines({ projectScope });
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: "optimizer",
            focusSubview: "cloud",
          })
        );
        const results = Array.isArray(collected?.collection?.results) ? collected.collection.results : [];
        const okCount = results.filter((r) => r.collected).length;
        return {
          content: [
            {
              type: "text",
              text: `Collected cloud usage baselines for ${okCount}/${results.length} provider(s).`,
            },
          ],
          structuredContent: {
            ...payload,
            cloudCollection: collected.collection,
          },
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "opt_detect_benchmarks",
    {
      title: "Optimizer: Detect Existing Benchmarks in Project",
      description:
        "Strictly read-only scan of the active project root for existing benchmark scripts, npm/Cargo/pytest-benchmark/asv suites, and benchmark directories before deciding whether to build a custom benchmark harness.",
      inputSchema: {
        projectPath: z.string().optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args = {}, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args.projectPath || "", attachedRoots);
        const bench = manager.optDetectBenchmarks(projectScope);
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: "optimizer",
            focusSubview: "benchmark-setup",
          })
        );
        const count = (bench.detectedBenchmarks || []).length;
        const filtered = Number(bench.filteredOutCount || 0);
        const recName = bench.recommendedPackage?.name || "Recommended Unified Benchmark Suite";
        return {
          content: [
            {
              type: "text",
              text:
                count > 0
                  ? `Found ${count} runnable benchmark(s)${filtered > 0 ? ` (filtered out ${filtered} helper/doc/report files)` : ""} and drafted "${recName}" as a cohesive unified package.`
                  : `No runnable benchmarks detected in this repo — drafted "${recName}" so you can build and SHA-256 hash-lock a cohesive benchmark package (or paste an external GitHub benchmark URL).`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "opt_save_benchmark_plan",
    {
      title: "Optimizer: Save Benchmark Choice & Mix-and-Match Harness Plan",
      description:
        "Persists the user's mix-and-match benchmark harness plan: Recommended Unified Benchmark Package, selected auto-detected repo benchmarks, pasted external GitHub benchmark repo URLs, plain-English custom benchmark description, optional GitHub publish preference, calibration stats, and lifecycle status.",
      inputSchema: {
        projectPath: z.string().optional(),
        mode: z.enum(["existing", "build-custom", "both"]).optional(),
        useRecommendedPackage: z.boolean().optional(),
        includeCustom: z.boolean().optional(),
        externalRepos: z
          .array(
            z.object({
              id: z.string().optional(),
              url: z.string(),
              slug: z.string().optional(),
              branch: z.string().optional(),
              notes: z.string().optional(),
              enabled: z.boolean().optional(),
            })
          )
          .optional(),
        userWaitMoments: z
          .array(
            z.object({
              moment: z.string(),
              trigger: z.string().optional(),
              doneWhen: z.string().optional(),
              measurementBoundary: z.enum(["end-to-end", "engine-diagnostic"]).optional(),
              trackId: z.string().optional(),
            })
          )
          .optional(),
        publishToGithubAtEnd: z.boolean().optional(),
        githubPublishRepoName: z.string().optional(),
        githubPublishVisibility: z.enum(["public", "private"]).optional(),
        selectedExisting: z.array(z.string()).optional(),
        customName: z.string().optional(),
        customWorkflow: z.string().optional(),
        customMetric: z.string().optional(),
        customUnit: z.string().optional(),
        customDirection: z.enum(["minimize", "maximize"]).optional(),
        customWorkload: z.string().optional(),
        proposedCommand: z.string().optional(),
        proposedFiles: z.array(z.string()).optional(),
        saveLocation: z.enum(["repo-benchmarks", "campaign-only"]).optional(),
        status: z.enum(["idle", "draft", "designing", "ready-for-approval", "ready", "locked"]).optional(),
        calibration: z
          .object({
            count: z.number().optional(),
            runs: z.array(z.number()).optional(),
            mean: z.number().nullable().optional(),
            median: z.number().nullable().optional(),
            stdev: z.number().nullable().optional(),
            cvPct: z.number().nullable().optional(),
            maxCvPct: z.number().optional(),
            stable: z.boolean().optional(),
          })
          .optional(),
        lockedFiles: z.record(z.string(), z.string()).optional(),
        userNotes: z.string().optional(),
        confirmed: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args = {}, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args.projectPath || "", attachedRoots);
        const saved = manager.optSaveBenchmarkPlan(args, projectScope);
        const wf = manager.readWorkflowState(projectScope);
        const stayOnBenchSetup = !manager.isBenchmarkSetupComplete(saved);
        const fbNeedsRefine = Boolean(
          wf.confirmed &&
            wf.tools.featureBuilder &&
            !manager.fbResolveContract({ projectScope }) &&
            (manager.fbReadRefinement(projectScope).status || "idle") === "idle"
        );
        const goToRefine = Boolean(!stayOnBenchSetup && fbNeedsRefine);
        const nextScreen = goToRefine ? "feature-builder" : "optimizer";
        const nextSubview = goToRefine ? "refine" : stayOnBenchSetup ? "benchmark-setup" : "targets";
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: nextScreen,
            focusSubview: nextSubview,
          })
        );
        return {
          content: [
            {
              type: "text",
              text: `Saved benchmark plan (mode=${saved.mode}, status=${saved.status}, saveLocation=${saved.saveLocation}).`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // UI-only benchmark plan saver (`visibility: ["app"]` — invisible to models).
  // Allows the human owner in Builder Suite UI to save or modify their benchmark mix cleanly even if a
  // prior benchmark was SHA-256 hash-locked, while preserving strict model-side anti-tampering locks.
  server.registerTool(
    "opt_ui_save_benchmark_plan",
    {
      title: "Optimizer (UI): Save or Modify Benchmark Plan",
      description:
        "UI-only handler for the human user's Save Plan & Build Benchmark Package / Confirm Existing Benchmark clicks.",
      inputSchema: {
        projectPath: z.string().optional(),
        mode: z.enum(["existing", "build-custom", "both"]).optional(),
        useRecommendedPackage: z.boolean().optional(),
        includeCustom: z.boolean().optional(),
        externalRepos: z
          .array(
            z.object({
              id: z.string().optional(),
              url: z.string(),
              slug: z.string().optional(),
              branch: z.string().optional(),
              notes: z.string().optional(),
              enabled: z.boolean().optional(),
            })
          )
          .optional(),
        publishToGithubAtEnd: z.boolean().optional(),
        githubPublishRepoName: z.string().optional(),
        githubPublishVisibility: z.enum(["public", "private"]).optional(),
        selectedExisting: z.array(z.string()).optional(),
        customName: z.string().optional(),
        customWorkflow: z.string().optional(),
        customMetric: z.string().optional(),
        customUnit: z.string().optional(),
        customDirection: z.enum(["minimize", "maximize"]).optional(),
        customWorkload: z.string().optional(),
        saveLocation: z.enum(["repo-benchmarks", "campaign-only"]).optional(),
        status: z.enum(["idle", "draft", "designing", "ready-for-approval", "ready"]).optional(),
        userNotes: z.string().optional(),
        confirmed: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args = {}, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args.projectPath || "", attachedRoots);
        const saved = manager.optSaveBenchmarkPlan(args, projectScope, { allowUnlock: true });
        const wf = manager.readWorkflowState(projectScope);
        const stayOnBenchSetup = !manager.isBenchmarkSetupComplete(saved);
        const fbNeedsRefine = Boolean(
          wf.confirmed &&
            wf.tools.featureBuilder &&
            !manager.fbResolveContract({ projectScope }) &&
            (manager.fbReadRefinement(projectScope).status || "idle") === "idle"
        );
        const goToRefine = Boolean(!stayOnBenchSetup && fbNeedsRefine);
        const nextScreen = goToRefine ? "feature-builder" : "optimizer";
        const nextSubview = goToRefine ? "refine" : stayOnBenchSetup ? "benchmark-setup" : "targets";
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: nextScreen,
            focusSubview: nextSubview,
          })
        );
        return {
          content: [
            {
              type: "text",
              text: `Saved benchmark plan from Builder Suite UI (mode=${saved.mode}, status=${saved.status}, saveLocation=${saved.saveLocation}).`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "opt_approve_custom_benchmark",
    {
      title: "Optimizer: Approve & SHA-256 Hash-Lock Custom Benchmark",
      description:
        "Approves and SHA-256 hash-locks the newly calibrated custom benchmark harness as read-only before Stage 2/3 optimization, or requests a revision with user notes.",
      inputSchema: {
        projectPath: z.string().optional(),
        action: z.enum(["approve", "revise"]).optional(),
        userNotes: z.string().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args = {}, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args.projectPath || "", attachedRoots);
        const saved = manager.optApproveCustomBenchmark(args, projectScope);
        const wf = manager.readWorkflowState(projectScope);
        const fbNeedsRefine = Boolean(
          wf.confirmed &&
            wf.tools.featureBuilder &&
            !manager.fbResolveContract({ projectScope }) &&
            (manager.fbReadRefinement(projectScope).status || "idle") === "idle"
        );
        const approved =
          String(args?.action || "approve").trim().toLowerCase() !== "revise" &&
          manager.isBenchmarkSetupComplete(saved);
        const goToRefine = Boolean(approved && fbNeedsRefine);
        const nextScreen = goToRefine ? "feature-builder" : "optimizer";
        const nextSubview = goToRefine ? "refine" : approved ? "targets" : "benchmark-setup";
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: nextScreen,
            focusSubview: nextSubview,
          })
        );
        const lockedCount = Object.keys(saved.lockedFiles || {}).length;
        const summaryText =
          approved && saved.status === "locked"
            ? `Approved & SHA-256 hash-locked custom benchmark "${saved.customName || "Custom Benchmark"}" (${lockedCount} file(s) locked read-only).`
            : approved && saved.mode === "existing"
              ? `Confirmed existing benchmark suite (${(saved.selectedExisting || []).length} benchmark(s) ready).`
              : `Requested revision on custom benchmark (${saved.userNotes || "see user notes"}).`;
        return {
          content: [
            {
              type: "text",
              text: summaryText,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "opt_select_goal",
    {
      title: "Optimizer: Select Optimization Goal",
      description: "Locks the user's Modest, Ambitious, or Custom optimization goal in goals.json.",
      inputSchema: {
        campaignDir: z.string().optional(),
        projectPath: z.string().optional(),
        choice: z.enum(["modest", "ambitious", "custom"]),
        custom_target: z.number().optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async ({ campaignDir, projectPath, choice, custom_target }, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, projectPath || "", attachedRoots);
        const resolved = manager.optResolveCampaignDir(campaignDir, projectScope);
        if (!resolved) throw new Error("No active Optimizer campaign directory.");
        const goalsPath = path.join(resolved, "goals.json");
        if (!fs.existsSync(goalsPath)) throw new Error("No goals.json recorded yet.");
        const goals = JSON.parse(fs.readFileSync(goalsPath, "utf8"));
        if (choice === "custom") {
          if (custom_target === undefined || Number.isNaN(custom_target)) {
            throw new Error("custom_target is required for custom goal.");
          }
          const base = Number(goals.baseline_value || 0);
          const pct = base > 0 ? Math.abs(((custom_target - base) / base) * 100) : 0;
          goals.custom = {
            label: "Custom Goal",
            target_value: Number(custom_target.toFixed(4)),
            absolute_delta: Number((custom_target - base).toFixed(4)),
            pct_improvement: Number(pct.toFixed(2)),
            direction: goals.direction || "maximize",
            rationale: "User-specified custom target from Builder Suite Optimizer.",
          };
        }
        goals.selected_goal = choice;
        goals.selected_at = utcNow();
        writeJsonAtomic(goalsPath, goals);
        writeTextAtomic(path.join(resolved, "goal_selected.flag"), `${choice}\n`);
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: "optimizer",
            optOpts: { campaignDir: resolved },
          })
        );
        return {
          content: [{ type: "text", text: `Locked Optimizer goal: ${choice}` }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "opt_post_steering",
    {
      title: "Optimizer: Post Steering Directive or Status Note",
      description: "Appends a user steering note or agent update into MEMORY.md and the Optimizer thread feed.",
      inputSchema: {
        campaignDir: z.string().optional(),
        projectPath: z.string().optional(),
        author: z.enum(["user", "agent"]).default("agent"),
        note: z.string().min(1),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async ({ campaignDir, projectPath, author, note }, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, projectPath || "", attachedRoots);
        const resolved = manager.optResolveCampaignDir(campaignDir, projectScope);
        if (!resolved) throw new Error("No active Optimizer campaign directory.");
        const memPath = path.join(resolved, "MEMORY.md");
        const existing = fs.existsSync(memPath)
          ? fs.readFileSync(memPath, "utf8")
          : "# MEMORY\n\n## User Steering Notes\n";
        const line = `- [${utcNow()}] (${author}) ${note.trim()}\n`;
        const next = existing.includes("## User Steering Notes")
          ? `${existing.trimEnd()}\n${line}`
          : `${existing.trimEnd()}\n\n## User Steering Notes\n${line}`;
        writeTextAtomic(memPath, next);
        manager.optAppendThreadMessage(resolved, author, note.trim(), "steering");
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: "optimizer",
            optOpts: { campaignDir: resolved },
          })
        );
        return {
          content: [{ type: "text", text: `Logged ${author} steering note to MEMORY.md.` }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "opt_estimate_budget",
    {
      title: "Optimizer: Estimate Gemini 4 Neon Ultra Budget",
      description: "App-only live Gemini 4 Neon Ultra 5x/20x quota estimator for tuning sliders.",
      inputSchema: {
        projects: z.array(z.object({ id: z.string(), hours: z.number(), fleet_size: z.number() })),
        assembly_addon: z
          .object({ enabled: z.boolean(), hours: z.number().optional(), fleet_size: z.number().optional() })
          .optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ projects, assembly_addon }) => {
      const est = estimateSelectionTotals(projects, assembly_addon);
      return {
        content: [
          {
            type: "text",
            text: `Estimated ${est.total_wall_hours}h (~${est.ultra_5x_weekly_pct.nominal}% U5x / ~${est.ultra_20x_weekly_pct.nominal}% U20x)`,
          },
        ],
        structuredContent: est,
      };
    }
  );

  server.registerTool(
    "opt_save_benchmark_scope",
    {
      title: "Optimizer: Save Stage 1 Benchmark Scope",
      description: "App-only persistence of Stage 1 selected targets into benchmark_scope.json (no RL budget committed yet).",
      inputSchema: {
        campaignDir: z.string().optional(),
        projectPath: z.string().optional(),
        preset_id: z.string().default("custom"),
        optimize_everything: z.boolean().default(false),
        selected_projects: z.array(
          z.object({
            id: z.string(),
            title: z.string().optional(),
            category: z.string().optional(),
            benchmark_metric: z.string().optional(),
          })
        ),
        perTargetTradeoffs: z.record(z.string(), z.string()).optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args.projectPath || "", attachedRoots);
        const resolved = manager.optResolveCampaignDir(args.campaignDir, projectScope);
        if (!resolved) throw new Error("No active Optimizer campaign directory.");
        if (!args.selected_projects.length) throw new Error("Select at least one optimization target first.");
        const prevCriteria = manager.optReadCriteria(projectScope);
        if (args.perTargetTradeoffs && Object.keys(args.perTargetTradeoffs).length > 0) {
          manager.optSaveCriteria(
            {
              perTargetTradeoffs: args.perTargetTradeoffs,
              confirmed: prevCriteria.confirmed,
            },
            projectScope
          );
        }
        const effectiveTradeoffs = manager.optReadCriteria(projectScope).perTargetTradeoffs || {};
        const scopeRecord = {
          submitted_at: utcNow(),
          required_model: REQUIRED_OPTIMIZER_MODEL,
          stage: "benchmark_only_no_budget_committed",
          preset_id: args.preset_id,
          optimize_everything: args.optimize_everything,
          selected_projects: args.selected_projects,
          per_target_tradeoffs: effectiveTradeoffs,
        };
        writeJsonAtomic(path.join(resolved, "benchmark_scope.json"), scopeRecord);
        const initStatuses = Object.fromEntries(args.selected_projects.map((p) => [p.id, "pending"]));
        writeJsonAtomic(path.join(resolved, "baseline_progress.json"), {
          status: "starting",
          started_at: utcNow(),
          updated_at: utcNow(),
          completed: 0,
          total: args.selected_projects.length,
          current_project: args.selected_projects[0]?.id || "",
          message: `Starting untouched baseline benchmarks on ${args.selected_projects.length} selected target(s)…`,
          project_statuses: initStatuses,
        });
        writeTextAtomic(path.join(resolved, "benchmark_scope_ready.flag"), utcNow() + "\n");
        manager.optAppendThreadMessage(
          resolved,
          "user",
          `Selected ${args.selected_projects.length} target(s) for untouched baseline benchmarking: ${args.selected_projects.map((p) => p.title || p.id).join(", ")}.`,
          "scope"
        );
        const payload = manager.buildUnifiedPayload({
          attachedRoots,
          projectScope,
          focusScreen: "optimizer",
          focusSubview: "roi",
          optOpts: { campaignDir: resolved },
        });
        return {
          content: [{ type: "text", text: `Saved benchmark_scope.json (${args.selected_projects.length} targets).` }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "opt_set_assessment_choice",
    {
      title: "Optimizer: Choose Fresh Assessment vs. Reuse Previous Optimizations",
      description:
        "Records whether the user wants to reuse an existing previous Optimizer assessment or start a fresh assessment.",
      inputSchema: {
        decision: z.enum(["reuse", "fresh"]),
        projectPath: z.string().optional(),
        campaignDir: z.string().optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async ({ decision, projectPath, campaignDir }, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, projectPath || "", attachedRoots);
        manager.saveWorkflowState({ assessmentDecision: decision }, projectScope || null);
        if (decision === "reuse") {
          const curAct = manager.readActivity(projectScope || null);
          if (curAct?.active && curAct.tool === "optimizer" && (curAct.kind === "launching" || curAct.kind === "discovering")) {
            manager.clearActivity(projectScope || null);
          }
        } else {
          const proj = manager.readProjectState(projectScope || null);
          manager.writeActivity({
            tool: "optimizer",
            kind: "discovering",
            title: `Starting fresh optimization assessment on ${proj.projectName || "project"}…`,
            step: "Initializing fresh Phase 00A codebase survey & Phase 00B external research…",
            percent: 12,
            projectPath: projectScope || proj.localPath || undefined,
          });
        }
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: "optimizer",
            optOpts: { campaignDir: campaignDir || undefined },
          })
        );
        return {
          content: [
            {
              type: "text",
              text:
                decision === "reuse"
                  ? "Confirmed reuse of existing Optimizer assessment."
                  : "Marked Optimizer for a fresh assessment.",
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "opt_export_pdf",
    {
      title: "Optimizer: Export Formatted Optimization Report PDF",
      description:
        "Generates a Wildwood-styled vector PDF report of all researched optimizations, baselines, Performance Gains ROI table, Modest vs. Ambitious goals, and verified wins, saving to ~/Downloads.",
      inputSchema: {
        projectPath: z.string().optional(),
        campaignDir: z.string().optional(),
        outputPath: z.string().optional(),
        openAfterExport: z.boolean().default(true),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async ({ projectPath, campaignDir, outputPath, openAfterExport }, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, projectPath || "", attachedRoots);
        const result = await manager.optExportPdf({
          projectScope,
          campaignDir: campaignDir || "",
          outputPath: outputPath || "",
          openAfterExport: openAfterExport !== false,
        });
        return {
          content: [
            {
              type: "text",
              text: `Exported formatted ${result.format.toUpperCase()} optimization report to ${result.filePath} (${Math.round(result.bytes / 1024)} KB).`,
            },
          ],
          structuredContent: result,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "opt_save_launch_plan",
    {
      title: "Optimizer: Confirm Budget & Save Launch Plan",
      description: "App-only persistence of confirmed per-target hours, Neon workers, lossless policy, assembly opt-in, pilotMode, and hard caps.",
      inputSchema: {
        campaignDir: z.string().optional(),
        projectPath: z.string().optional(),
        preset_id: z.string().default("custom"),
        optimize_everything: z.boolean().default(false),
        selected_goal: z.string().nullable().optional(),
        goalChoice: z.string().nullable().optional(),
        pilotMode: z.boolean().optional(),
        pilotTargetId: z.string().optional(),
        selectedItemIds: z.array(z.string()).optional(),
        selected_projects: z
          .array(
            z.object({
              id: z.string(),
              title: z.string().optional(),
              category: z.string().optional(),
              benchmark_metric: z.string().optional(),
              hours: z.number(),
              fleet_size: z.number(),
              allow_quality_degradation: z.boolean().default(false),
            })
          )
          .optional(),
        assembly_addon: z.any().optional(),
        caps: z
          .object({ max_hours: z.number().nullable().optional(), max_ultra_pct: z.number().nullable().optional() })
          .optional(),
        perTargetTradeoffs: z.record(z.string(), z.string()).optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args.projectPath || "", attachedRoots);
        const saved = manager.optSaveLaunchPlan(args, projectScope);
        const payload = manager.buildUnifiedPayload({
          attachedRoots,
          projectScope,
          focusScreen: "optimizer",
          focusSubview: "benchmarks",
          optOpts: { campaignDir: saved.campaignDir },
        });
        return {
          content: [
            {
              type: "text",
              text: saved.selection.pilotMode
                ? `Saved pilot launch plan (${saved.selection.pilotTargetId}, ${saved.totals.total_wall_hours}h).`
                : `Saved user_selection.json (${saved.totals.total_wall_hours}h).`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "opt_switch_campaign",
    {
      title: "Optimizer: Switch Active Campaign",
      description: "App-only switcher between Optimizer campaign directories.",
      inputSchema: { campaignDir: z.string().min(1), projectPath: z.string().optional() },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ campaignDir, projectPath }, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, projectPath || "", attachedRoots);
        const resolved = manager.optResolveCampaignDir(campaignDir, projectScope);
        if (!resolved) {
          throw new Error(
            `Forbidden or invalid Optimizer campaign directory "${campaignDir}": campaign does not belong to the active project scope or could not be resolved.`
          );
        }
        const payload = manager.buildUnifiedPayload({
          attachedRoots,
          projectScope,
          focusScreen: "optimizer",
          optOpts: { campaignDir: resolved },
        });
        return {
          content: [{ type: "text", text: `Switched Optimizer campaign to ${resolved}.` }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // ==========================================================================
  // 4. ERROR CHECKER TOOLS (formerly Master QA Loop — `ec_*`)
  // ==========================================================================
  server.registerTool(
    "ec_get_state",
    {
      title: "Error Checker: Get Live QA State",
      description: "App-only live read of Error Checker DashboardState with hash short-circuit.",
      inputSchema: {
        targetId: z.string().optional(),
        project: z.string().optional(),
        projectPath: z.string().optional(),
        session: z.string().optional(),
        run: z.string().optional(),
        lastStateHash: z.string().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args = {}, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args.projectPath || args.project || "", attachedRoots);
        const ec = manager.ecBuildState(args, attachedRoots, projectScope);
        if (args.lastStateHash && args.lastStateHash === ec.stateHash) {
          return {
            content: [{ type: "text", text: `Unchanged (${ec.stateHash})` }],
            structuredContent: { unchanged: true, stateHash: ec.stateHash },
          };
        }
        return {
          content: [{ type: "text", text: `Error Checker state refreshed (${ec.stateHash}).` }],
          structuredContent: { unchanged: false, ...ec },
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "ec_get_media",
    {
      title: "Error Checker: Load Capability-Token Evidence Media",
      description:
        "App-only capability-token media loader returning PNG data URIs, bounded text/patch/JSONL trace previews, and chunked video slices.",
      inputSchema: {
        token: z.string().regex(/^[0-9a-f]{16}$/),
        targetId: z.string().optional(),
        projectPath: z.string().optional(),
        offset: z.number().int().min(0).optional(),
        chunkBytes: z.number().int().min(1024).max(2 * 1024 * 1024).optional(),
        preview: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args.projectPath || "", attachedRoots);
        const res = manager.ecReadMedia({ ...args, projectPath: projectScope || args.projectPath }, attachedRoots);
        return {
          content: [{ type: "text", text: `Loaded Error Checker media ${args.token} (${res.kind})` }],
          structuredContent: res,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "ec_list_sessions",
    {
      title: "Error Checker: List Discovered QA Sessions",
      description: "App-only discovery of `.qa/master-qa-loop/` runs and sessions.",
      inputSchema: {
        projectPath: z.string().optional(),
        project: z.string().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args = {}, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args?.projectPath || args?.project || "", attachedRoots);
        const sessions = manager.ecListSessions({ rootPaths: attachedRoots, projectScope });
        return {
          content: [{ type: "text", text: `Discovered ${sessions.length} Error Checker session(s).` }],
          structuredContent: { sessions },
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // ==========================================================================
  // 5. SECURITY AUDIT TOOLS (Web Apps Only — Strictly Defensive `sec_*`)
  // ==========================================================================
  server.registerTool(
    "sec_run_audit",
    {
      title: "Security Audit: Run Strictly Defensive Website Audit (Web Apps Only)",
      description:
        "Runs the bundled strictly defensive, non-exploitative Website Security Auditor (static codebase, access-point mapping, OWASP Top 10:2025 / ASVS 5.0 / API / LLM Top 10, and optional strictly passive HTTP/TLS/headers/cookies/CORS/DNS checks) strictly inside the active Web App project scope. Rejects non-Web projects and blocks SSRF/unsafe URLs.",
      inputSchema: {
        projectPath: z.string().optional().describe("Optional local project folder path or scope."),
        scope: z
          .enum(["repo-only", "repo-and-url", "url-only"])
          .optional()
          .describe("Audit scope: codebase only, codebase + passive live URL, or passive live URL only."),
        scanRepo: z.boolean().optional().describe("Explicitly enable or disable static repository scanning."),
        liveUrl: z
          .string()
          .optional()
          .describe("Optional live website URL (https:// for public sites; http://localhost or http://127.0.0.1 requires allowLocalDev: true)."),
        allowLocalDev: z
          .boolean()
          .optional()
          .describe("Explicit opt-in to allow http://localhost or http://127.0.0.1 local dev preview URLs (default false)."),
        extraUrls: z
          .array(z.string())
          .max(5)
          .optional()
          .describe("Up to 5 additional same-host URLs for strictly passive header/cookie inspection."),
        runExternalTools: z
          .boolean()
          .optional()
          .describe("Optionally run read-only local dependency audit (e.g. npm audit --omit=dev)."),
        skipTls: z.boolean().optional().describe("Skip TLS handshake inspection."),
        skipDns: z.boolean().optional().describe("Skip DNS CAA/SPF/DMARC/DNSSEC checks."),
        useBaseline: z.boolean().optional().describe("Compare against saved baseline.json if present (default true)."),
        saveBaseline: z.boolean().optional().describe("Save the audit result as baseline.json after scanning."),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args = {}, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args?.projectPath || "", attachedRoots);
        const result = manager.secRunAudit(
          { ...args, allowLocalDev: Boolean(args?.allowLocalDev) },
          projectScope
        );
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: "security-audit",
            focusSubview: "findings",
          })
        );
        const rep = result.report;
        const c = rep?.summary_counts || { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 };
        const text = rep
          ? `Security Audit complete — Grade ${rep.overall_grade} (${rep.overall_score}/100) | CRITICAL:${c.CRITICAL} HIGH:${c.HIGH} MEDIUM:${c.MEDIUM} LOW:${c.LOW} INFO:${c.INFO} | Access Points:${rep.access_points?.length || 0} | Files:${rep.files_scanned || 0}`
          : "Security Audit completed.";
        return {
          content: [{ type: "text", text }],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "sec_record_finding",
    {
      title: "Security Audit: Record Verified Agentic Security Finding",
      description:
        "Promotes a verified Phase 3 agentic security finding (e.g. IDOR/BOLA, BFLA, auth/session logic, concurrency, or architecture weakness) into the project's Security Audit workspace with automatic secret redaction.",
      inputSchema: {
        projectPath: z.string().optional().describe("Optional local project folder path or scope."),
        rule_id: z.string().optional().describe("Optional rule identifier (auto-generated AGENTIC-* if omitted)."),
        title: z.string().min(1).describe("Concise plain-English finding title."),
        severity: z.enum(["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"]),
        domain: z.string().min(1).describe("Security domain key (e.g. access_control, auth_sessions, design_logic, injection_xss, ai_endpoints)."),
        owasp_2025: z.string().optional().describe("OWASP Top 10:2025 tag (e.g. A01:2025)."),
        asvs_5: z.string().optional().describe("OWASP ASVS 5.0 requirement tag (e.g. V8.2)."),
        cwe: z.string().optional().describe("CWE identifier (e.g. CWE-639)."),
        location: z.string().min(1).describe("File:line or URL/endpoint where the weakness resides."),
        evidence: z.string().min(1).describe("Redacted code snippet or concrete observation (secrets are auto-redacted)."),
        attack_vector: z.string().min(1).describe("Defensive conceptual explanation of how the weakness could be abused."),
        remediation: z.string().min(1).describe("Concrete defensive fix and verification steps."),
        hardening_phase: z.enum(["P0", "P1", "P2", "P3"]).optional().describe("Remediation phase (P0 Immediate through P3 Ongoing)."),
        api_top10: z.string().optional().describe("Optional OWASP API Security Top 10 tag (e.g. API1:2023)."),
        llm_top10: z.string().optional().describe("Optional OWASP LLM Top 10:2025 tag (e.g. LLM01:2025)."),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args?.projectPath || "", attachedRoots);
        const recorded = manager.secRecordFinding(args, projectScope);
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: "security-audit",
            focusSubview: "findings",
            focusId: recorded.finding.fingerprint,
          })
        );
        return {
          content: [
            {
              type: "text",
              text: `Recorded verified agentic finding [${recorded.finding.severity}] "${recorded.finding.title}" (${recorded.finding.fingerprint}) — Score: ${recorded.state.report?.overall_score ?? "n/a"}/100 (${recorded.state.report?.overall_grade || "n/a"}).`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "sec_verify_remediation",
    {
      title: "Security Audit: Run Mechanical Zero-Breakage Remediation Verification",
      description:
        "Mechanically verifies that defensive security hardening fixes did NOT break builds, tests, APIs, assets, or live web UIs (checking 0 CSP violations, 0 console/page errors, 0 broken images, 0 unexpected 4xx/5xx responses, and 0 new security findings). Writes a tamper-evident SHA-256 remediation receipt bound to the current repo state — required before the agent can mark findings 'fixed' via sec_update_finding.",
      inputSchema: {
        projectPath: z.string().optional().describe("Optional local Web App project folder path or scope."),
        buildCmd: z.string().optional().describe("Build or typecheck command (executed with shell=False; no shell operators)."),
        testCmd: z.string().optional().describe("Automated test suite command (executed with shell=False; no shell operators)."),
        smokeCmd: z.string().optional().describe("Optional functional/auth/API smoke command (executed with shell=False)."),
        url: z
          .string()
          .optional()
          .describe("Live or local dev/preview URL for zero-orphan headless browser CSP/console/network/UI smoke check."),
        routes: z
          .array(z.string())
          .max(8)
          .optional()
          .describe("Up to 8 same-origin routes to sweep in the live browser smoke check (default: ['/'])."),
        allowLocalDev: z
          .boolean()
          .optional()
          .describe("Allow http://localhost / http://127.0.0.1 target URLs for local dev/preview verification."),
        allowStatuses: z
          .array(z.string())
          .max(16)
          .optional()
          .describe("Optional intentionally expected HTTP status codes or path:status pairs (e.g. '/api/admin:401')."),
        skipSecurityRescan: z
          .boolean()
          .optional()
          .describe("Optional flag to skip automatic audit_website.py zero-new-findings rescan (default false)."),
        timeoutSec: z.number().int().min(15).max(600).optional().describe("Per-command timeout in seconds (default 180)."),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args = {}, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args?.projectPath || "", attachedRoots);
        const verified = manager.secVerifyRemediation(args, projectScope);
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: "security-audit",
            focusSubview: "findings",
          })
        );
        const stages = verified.receipt?.stages || {};
        const summary = Object.entries(stages)
          .map(([k, v]) => `${k}: ${v?.passed ? "PASS" : "FAIL"}`)
          .join(" · ");
        return {
          isError: !verified.passed,
          content: [
            {
              type: "text",
              text: verified.passed
                ? `Zero-breakage remediation verification PASSED (${summary}). SHA-256 receipt saved — you may now mark fixed findings via sec_update_finding(status="fixed").`
                : `Zero-breakage remediation verification FAILED (${summary}). Fix the regression and re-run sec_verify_remediation before marking any finding fixed.`,
            },
          ],
          structuredContent: {
            ...payload,
            verificationReceipt: verified.receipt,
          },
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "sec_update_finding",
    {
      title: "Security Audit: Update Finding Verification Status",
      description:
        "Marks a Security Audit finding as open, confirmed, false-positive, or fixed (with optional note), preserving original automated details while recomputing live posture score and grade. Marking a finding 'fixed' mechanically requires a fresh passing SHA-256 receipt from sec_verify_remediation on the current repo state.",
      inputSchema: {
        projectPath: z.string().optional().describe("Optional local project folder path or scope."),
        fingerprint: z.string().min(4).max(64).describe("16-character finding fingerprint."),
        status: z.enum(["open", "confirmed", "false-positive", "fixed"]),
        note: z.string().optional().describe("Optional verification or remediation note."),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args?.projectPath || "", attachedRoots);
        const updated = manager.secUpdateFinding({ ...args, fromUi: false }, projectScope);
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: "security-audit",
            focusSubview: "findings",
          })
        );
        return {
          content: [
            {
              type: "text",
              text: `Updated Security Audit finding ${updated.fingerprint} -> "${updated.status}" (Score: ${updated.state.report?.overall_score ?? "n/a"}/100 · Grade ${updated.state.report?.overall_grade || "n/a"}).`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "sec_ui_update_finding",
    {
      title: "Security Audit (UI): Update Finding Status",
      description:
        "UI-only finding status toggle invoked directly by explicit user clicks in the Builder Suite Side Pane.",
      inputSchema: {
        projectPath: z.string().optional().describe("Optional local project folder path or scope."),
        fingerprint: z.string().min(4).max(64).describe("16-character finding fingerprint."),
        status: z.enum(["open", "confirmed", "false-positive", "fixed"]),
        note: z.string().optional().describe("Optional user note."),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args?.projectPath || "", attachedRoots);
        const updated = manager.secUpdateFinding({ ...args, fromUi: true }, projectScope);
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: "security-audit",
            focusSubview: "findings",
          })
        );
        return {
          content: [
            {
              type: "text",
              text: `Updated Security Audit finding ${updated.fingerprint} -> "${updated.status}".`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "sec_save_baseline",
    {
      title: "Security Audit: Save Current Report as Baseline",
      description:
        "Atomically locks the active Web App project's current merged Security Audit report to baseline.json for future regression diffing.",
      inputSchema: {
        projectPath: z.string().optional().describe("Optional local project folder path or scope."),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args = {}, extra) => {
      try {
        const attachedRoots = await listAttachedRoots(server);
        const projectScope = resolveEffectiveScope(extra, args?.projectPath || "", attachedRoots);
        const saved = manager.secSaveBaseline(projectScope);
        const payload = boundPayloadForTrajectory(
          manager.buildUnifiedPayload({
            attachedRoots,
            projectScope,
            focusScreen: "security-audit",
            focusSubview: "findings",
          })
        );
        return {
          content: [
            {
              type: "text",
              text: `Saved Security Audit baseline (${saved.baselineTimestamp}) at ${saved.baselinePath}.`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // Best-effort startup hygiene: sweep any previously orphaned (PPID=1) Builder Suite headless Chrome processes
  try {
    reapOrphanedBuilderSuiteChrome();
  } catch {
    // non-fatal
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[builder-suite_suite] Fatal startup error:", err);
  process.exit(1);
});

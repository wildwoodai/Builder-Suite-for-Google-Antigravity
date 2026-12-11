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
import os from "node:os";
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
import {
  SUPPORTED_CLOUD_PROVIDERS,
  SUPPORTED_CLOUD_PROVIDER_MAP,
  VALID_CLOUD_PROVIDER_IDS,
  detectCloudProviders,
} from "./cloud-detector.mjs";
import { generateRepoContextMap } from "./context-map.mjs";
import { collectCloudUsageBaselines } from "./cloud-baseline-runner.mjs";
import { exportOptimizerReportPdf } from "./pdf-exporter.mjs";
import {
  DOMAIN_LABELS as SEC_DOMAIN_LABELS,
  SEVERITY_ORDER as SEC_SEVERITY_ORDER,
  checkSecurityRemediationReceipt,
  computeFindingFingerprint,
  recomputeSecurityAuditScores,
  redactSecurityEvidence,
  runSecurityRemediationVerification,
  runWebsiteSecurityAudit,
  sortSecurityFindings,
  validateAuditUrl,
  validateExtraUrls,
} from "./security-audit-runner.mjs";

export const REQUIRED_OPTIMIZER_MODEL = "Gemini 4 Neon";

const VALID_TRADEOFF_PRIORITIES = new Set(["pareto-choose", "performance", "efficiency", "cost"]);
const VALID_CLOUD_BASELINE_MODES = new Set(["live-cloud", "estimates-only"]);
const VALID_SEC_AUDIT_SCOPES = new Set(["repo-only", "repo-and-url", "url-only"]);
const VALID_SEC_FINDING_STATUSES = new Set(["open", "confirmed", "false-positive", "fixed"]);
const VALID_SEC_SEVERITIES = new Set(SEC_SEVERITY_ORDER);
const VALID_SEC_PHASES = new Set(["P0", "P1", "P2", "P3"]);
const VALID_FB_REFINE_STATUSES = new Set(["idle", "interviewing", "spec-ready", "approved", "skipped"]);
const VALID_FB_REFINE_MODES = new Set(["quick", "deep"]);
const VALID_FB_REFINE_BRANCH_STATUSES = new Set(["pending", "active", "resolved", "skipped"]);
const VALID_FB_REFINE_PRIORITIES = new Set(["critical", "high", "medium", "low"]);
const VALID_CLOUD_AUTH_STATUSES = new Set([
  "signed-in",
  "not-signed-in",
  "cli-missing",
  "api-key-present",
  "dashboard-only",
]);

function redactPotentialSecrets(raw, maxLen = 1200) {
  const str = String(raw ?? "")
    .replace(/-----BEGIN [A-Z0-9 ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]+PRIVATE KEY-----/gi, "[REDACTED]")
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{12,}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}(?:\.[A-Za-z0-9_-]+)?)\b/g, "[REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]{12,}\b/gi, "Bearer [REDACTED]")
    .trim();
  return str.slice(0, maxLen);
}

function clampErrorCheckerMaxRounds(val, fallback = 3) {
  if (val === undefined || val === null || val === "") return fallback;
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(10, Math.round(n)));
}

function defaultWorkflowState() {
  return {
    confirmed: false,
    confirmedAt: null,
    tools: {
      featureBuilder: true,
      optimizer: false,
      errorChecker: true,
      securityAudit: false,
    },
    order: ["feature-builder", "error-checker"],
    optimizerScope: "task-area",
    errorCheckerScope: "task-area",
    errorCheckerMode: "loop",
    errorCheckerMaxRounds: 3,
    securityAuditScope: "repo-only",
    securityAuditUrl: "",
    taskBrief: "",
    customFocusArea: "",
    branchStrategy: "new",
    targetBranch: "",
    currentBranch: "",
    orchestrationMode: "swarm-teamwork",
    assessmentDecision: null,
    activeStage: "feature-builder",
    stageStatus: {
      "feature-builder": "idle",
      optimizer: "idle",
      "error-checker": "idle",
      "security-audit": "idle",
    },
    updatedAt: null,
  };
}

function defaultSecurityAuditConfig() {
  return {
    scope: "repo-only",
    liveUrl: "",
    extraUrls: [],
    allowLocalDev: false,
    runExternalTools: false,
    skipTls: false,
    skipDns: false,
    useBaseline: true,
    confirmed: false,
    updatedAt: null,
  };
}

function defaultFbRefinement(taskBrief = "") {
  return {
    status: "idle",
    mode: "quick",
    taskBrief: redactPotentialSecrets(taskBrief || "", 2000),
    branches: [],
    codebaseFacts: [],
    pendingQuestion: null,
    history: [],
    spec: null,
    userNotes: "",
    awaitingAgent: false,
    awaitingMessage: "",
    startedAt: null,
    updatedAt: null,
    approvedAt: null,
  };
}

function sanitizeFbRefinementBranch(raw, idx = 0) {
  if (!raw || typeof raw !== "object") return null;
  const title = redactPotentialSecrets(raw.title || "", 160);
  if (!title) return null;
  const id = String(raw.id || "").trim().slice(0, 64) || `branch-${idx + 1}`;
  const status = VALID_FB_REFINE_BRANCH_STATUSES.has(raw.status) ? raw.status : "pending";
  const summary = redactPotentialSecrets(raw.summary || "", 400);
  return {
    id,
    title,
    status,
    ...(summary ? { summary } : {}),
  };
}

function sanitizeFbCodebaseFact(raw, idx = 0, existingOverride = "") {
  if (!raw || typeof raw !== "object") return null;
  const fact = redactPotentialSecrets(raw.fact || "", 600);
  if (!fact) return null;
  const id = String(raw.id || "").trim().slice(0, 64) || `fact-${idx + 1}`;
  const source = redactPotentialSecrets(raw.source || "", 200);
  const incomingOverride =
    raw.overriddenByUser !== undefined ? redactPotentialSecrets(raw.overriddenByUser || "", 600) : "";
  const overriddenByUser = existingOverride || incomingOverride;
  return {
    id,
    fact,
    ...(source ? { source } : {}),
    ...(overriddenByUser ? { overriddenByUser } : {}),
  };
}

function sanitizeFbRefinementOption(raw, idx = 0) {
  if (!raw || typeof raw !== "object") return null;
  const label = redactPotentialSecrets(raw.label || "", 180);
  if (!label) return null;
  const id = String(raw.id || "").trim().slice(0, 64) || `opt-${idx + 1}`;
  const description = redactPotentialSecrets(raw.description || "", 400);
  return {
    id,
    label,
    ...(description ? { description } : {}),
    recommended: Boolean(raw.recommended),
  };
}

function sanitizeFbRefinementQuestion(raw) {
  if (!raw || typeof raw !== "object") return null;
  const question = redactPotentialSecrets(raw.question || "", 600);
  if (!question) return null;
  const seenOptIds = new Set();
  const options = [];
  for (let i = 0; i < (Array.isArray(raw.options) ? raw.options.length : 0); i++) {
    const clean = sanitizeFbRefinementOption(raw.options[i], i);
    if (!clean || seenOptIds.has(clean.id)) continue;
    seenOptIds.add(clean.id);
    options.push(clean);
    if (options.length >= 6) break;
  }
  if (options.length < 2) return null;
  const id = String(raw.id || "").trim().slice(0, 64) || "Q-1";
  const branchId = String(raw.branchId || "").trim().slice(0, 64);
  const branchTitle = redactPotentialSecrets(raw.branchTitle || "", 160);
  const whyItMatters = redactPotentialSecrets(raw.whyItMatters || "", 600);
  return {
    id,
    ...(branchId ? { branchId } : {}),
    ...(branchTitle ? { branchTitle } : {}),
    question,
    ...(whyItMatters ? { whyItMatters } : {}),
    multiSelect: Boolean(raw.multiSelect),
    options,
    allowCustom: raw.allowCustom !== false,
    askedAt: raw.askedAt || utcNow(),
  };
}

function sanitizeFbRefinementHistoryEntry(raw, idx = 0) {
  if (!raw || typeof raw !== "object") return null;
  const question = redactPotentialSecrets(raw.question || "", 600);
  if (!question) return null;
  const id = String(raw.id || "").trim().slice(0, 64) || `Q-${idx + 1}`;
  const branchId = String(raw.branchId || "").trim().slice(0, 64);
  const branchTitle = redactPotentialSecrets(raw.branchTitle || "", 160);
  const whyItMatters = redactPotentialSecrets(raw.whyItMatters || "", 600);
  const selectedOptionIds = Array.isArray(raw.selectedOptionIds)
    ? [...new Set(raw.selectedOptionIds.map((v) => String(v || "").trim().slice(0, 64)).filter(Boolean))].slice(0, 12)
    : [];
  const selectedLabels = Array.isArray(raw.selectedLabels)
    ? raw.selectedLabels.map((v) => redactPotentialSecrets(v || "", 200)).filter(Boolean).slice(0, 12)
    : [];
  const customAnswer = redactPotentialSecrets(raw.customAnswer || "", 1200);
  const answerSummary =
    redactPotentialSecrets(raw.answerSummary || "", 1600) ||
    [selectedLabels.join("; "), customAnswer].filter(Boolean).join(" — ");
  return {
    id,
    ...(branchId ? { branchId } : {}),
    ...(branchTitle ? { branchTitle } : {}),
    question,
    ...(whyItMatters ? { whyItMatters } : {}),
    selectedOptionIds,
    selectedLabels,
    ...(customAnswer ? { customAnswer } : {}),
    answerSummary,
    answeredAt: raw.answeredAt || utcNow(),
  };
}

function sanitizeFbRefinementProposedReq(raw) {
  if (!raw || typeof raw !== "object") return null;
  const title = redactPotentialSecrets(raw.title || "", 160);
  const summary = redactPotentialSecrets(raw.summary || "", 260);
  const criteria = redactPotentialSecrets(raw.criteria || "", 600);
  const verify = redactPotentialSecrets(raw.verify || "", 600);
  if (!title || !criteria || !verify) return null;
  const rawPriority = String(raw.priority || "high").trim().toLowerCase();
  const priority = VALID_FB_REFINE_PRIORITIES.has(rawPriority) ? rawPriority : "high";
  const category = redactPotentialSecrets(raw.category || "Feature", 80) || "Feature";
  const touchedFiles = Array.isArray(raw.touchedFiles)
    ? [...new Set(raw.touchedFiles.map((f) => redactPotentialSecrets(f || "", 240)).filter(Boolean))].slice(0, 30)
    : [];
  return {
    title,
    ...(summary ? { summary } : {}),
    criteria,
    verify,
    priority,
    category,
    touchedFiles,
  };
}

function sanitizeFbRefinementStringList(list, maxItems = 40, maxLen = 500) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map((s) => redactPotentialSecrets(s || "", maxLen)).filter(Boolean))].slice(0, maxItems);
}

function sanitizeFbRefinementSpec(raw) {
  if (!raw || typeof raw !== "object") return null;
  const goal = redactPotentialSecrets(raw.goal || "", 1200);
  if (!goal) return null;
  const title = redactPotentialSecrets(raw.title || "", 160) || "Refined Feature Task";
  const proposedRequirements = Array.isArray(raw.proposedRequirements)
    ? raw.proposedRequirements.map((r) => sanitizeFbRefinementProposedReq(r)).filter(Boolean).slice(0, 40)
    : [];
  const technicalNotes = sanitizeFbRefinementStringList(raw.technicalNotes, 30, 500);
  return {
    title,
    goal,
    decisions: sanitizeFbRefinementStringList(raw.decisions, 40, 500),
    edgeCases: sanitizeFbRefinementStringList(raw.edgeCases, 40, 500),
    nonGoals: sanitizeFbRefinementStringList(raw.nonGoals, 40, 500),
    protectedAreas: sanitizeFbRefinementStringList(raw.protectedAreas, 40, 300),
    ...(technicalNotes.length > 0 ? { technicalNotes } : {}),
    proposedRequirements,
    compiledAt: raw.compiledAt || utcNow(),
  };
}

function normalizeFbRefinement(raw, fallbackTaskBrief = "") {
  const base = defaultFbRefinement(fallbackTaskBrief);
  if (!raw || typeof raw !== "object") return base;
  const status = VALID_FB_REFINE_STATUSES.has(raw.status) ? raw.status : base.status;
  const mode = VALID_FB_REFINE_MODES.has(raw.mode) ? raw.mode : base.mode;
  const seenBranches = new Set();
  const branches = [];
  for (let i = 0; i < (Array.isArray(raw.branches) ? raw.branches.length : 0); i++) {
    const clean = sanitizeFbRefinementBranch(raw.branches[i], i);
    if (!clean || seenBranches.has(clean.id)) continue;
    seenBranches.add(clean.id);
    branches.push(clean);
    if (branches.length >= 20) break;
  }
  const seenFacts = new Set();
  const codebaseFacts = [];
  for (let i = 0; i < (Array.isArray(raw.codebaseFacts) ? raw.codebaseFacts.length : 0); i++) {
    const clean = sanitizeFbCodebaseFact(raw.codebaseFacts[i], i);
    if (!clean || seenFacts.has(clean.id)) continue;
    seenFacts.add(clean.id);
    codebaseFacts.push(clean);
    if (codebaseFacts.length >= 40) break;
  }
  const history = Array.isArray(raw.history)
    ? raw.history.map((h, i) => sanitizeFbRefinementHistoryEntry(h, i)).filter(Boolean).slice(-40)
    : [];
  return {
    status,
    mode,
    taskBrief:
      raw.taskBrief !== undefined
        ? redactPotentialSecrets(raw.taskBrief || "", 2000)
        : base.taskBrief,
    branches,
    codebaseFacts,
    pendingQuestion: sanitizeFbRefinementQuestion(raw.pendingQuestion),
    history,
    spec: sanitizeFbRefinementSpec(raw.spec),
    userNotes: redactPotentialSecrets(raw.userNotes || "", 2000),
    awaitingAgent: Boolean(raw.awaitingAgent),
    awaitingMessage: redactPotentialSecrets(raw.awaitingMessage || "", 300),
    startedAt: raw.startedAt || null,
    updatedAt: raw.updatedAt || null,
    approvedAt: raw.approvedAt || null,
  };
}

function defaultOptimizationCriteria() {
  return {
    confirmed: false,
    confirmedAt: null,
    goals: { performance: true, efficiency: false, cost: false },
    tradeoffPriority: "pareto-choose",
    notes: "",
    perTargetTradeoffs: {},
    updatedAt: null,
  };
}

function normalizePerTargetTradeoffs(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k || "").trim().slice(0, 120);
    const val = String(v ?? "").trim().slice(0, 120);
    if (key && val) out[key] = val;
  }
  return out;
}

function normalizeOptimizationCriteria(raw) {
  const base = defaultOptimizationCriteria();
  if (!raw || typeof raw !== "object") return base;
  const rawGoals = raw.goals && typeof raw.goals === "object" ? raw.goals : {};
  let goals = {
    performance: rawGoals.performance !== undefined ? Boolean(rawGoals.performance) : base.goals.performance,
    efficiency: rawGoals.efficiency !== undefined ? Boolean(rawGoals.efficiency) : base.goals.efficiency,
    cost: rawGoals.cost !== undefined ? Boolean(rawGoals.cost) : base.goals.cost,
  };
  if (!goals.performance && !goals.efficiency && !goals.cost) {
    goals = { performance: true, efficiency: false, cost: false };
  }
  let tradeoffPriority = VALID_TRADEOFF_PRIORITIES.has(raw.tradeoffPriority)
    ? raw.tradeoffPriority
    : "pareto-choose";
  if (tradeoffPriority !== "pareto-choose" && !goals[tradeoffPriority]) {
    tradeoffPriority = "pareto-choose";
  }
  const confirmed = Boolean(raw.confirmed);
  return {
    confirmed,
    confirmedAt: confirmed ? (raw.confirmedAt || raw.updatedAt || null) : null,
    goals,
    tradeoffPriority,
    notes: redactPotentialSecrets(raw.notes || "", 1200),
    perTargetTradeoffs: normalizePerTargetTradeoffs(raw.perTargetTradeoffs),
    updatedAt: raw.updatedAt || null,
  };
}

function defaultCloudBaselines() {
  return {
    confirmed: false,
    confirmedAt: null,
    checkedAt: null,
    baselineMode: "estimates-only",
    providers: [],
    customMonthlyBudgetUsd: null,
    billingNotes: "",
    updatedAt: null,
  };
}

function sanitizeOptionalSpend(val) {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return null;
  return Number(Math.min(n, 100_000_000).toFixed(2));
}

function sanitizeCloudProviderAccount(raw, prevEntry = null) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.id || prevEntry?.id || "").trim().toLowerCase().slice(0, 48);
  if (!id) return null;
  const spec = SUPPORTED_CLOUD_PROVIDER_MAP.get(id) || null;
  const name = redactPotentialSecrets(
    raw.name || prevEntry?.name || spec?.name || id,
    80
  );
  const kind =
    raw.kind === "cloud" || raw.kind === "api"
      ? raw.kind
      : prevEntry?.kind || spec?.kind || "cloud";
  const authMethod = ["cli", "mcp", "env", "dashboard"].includes(raw.authMethod)
    ? raw.authMethod
    : prevEntry?.authMethod || spec?.authMethod || (kind === "api" ? "env" : "cli");
  const signInCommand = redactPotentialSecrets(
    raw.signInCommand || prevEntry?.signInCommand || spec?.signInCommand || "",
    160
  );
  const pluginHint = redactPotentialSecrets(
    raw.pluginHint ?? prevEntry?.pluginHint ?? spec?.pluginHint ?? "",
    160
  );
  const pluginInstallCmd = redactPotentialSecrets(
    raw.pluginInstallCmd ?? prevEntry?.pluginInstallCmd ?? spec?.pluginInstallCmd ?? "",
    160
  );
  const liveDocsMcp = redactPotentialSecrets(
    raw.liveDocsMcp ?? prevEntry?.liveDocsMcp ?? spec?.liveDocsMcp ?? "",
    120
  );
  const detectedInCode =
    raw.detectedInCode !== undefined ? Boolean(raw.detectedInCode) : Boolean(prevEntry?.detectedInCode);
  const addedManually =
    raw.addedManually !== undefined
      ? Boolean(raw.addedManually)
      : prevEntry?.addedManually !== undefined
        ? Boolean(prevEntry.addedManually)
        : !detectedInCode;
  const rawServices = Array.isArray(raw.detectedServices)
    ? raw.detectedServices
    : Array.isArray(prevEntry?.detectedServices)
      ? prevEntry.detectedServices
      : [];
  const detectedServices = [...new Set(rawServices.map((s) => redactPotentialSecrets(s, 48)).filter(Boolean))].slice(0, 12);
  const rawDrivers = Array.isArray(raw.detectedCostDrivers)
    ? raw.detectedCostDrivers
    : Array.isArray(prevEntry?.detectedCostDrivers)
      ? prevEntry.detectedCostDrivers
      : [];
  const detectedCostDrivers = [...new Set(rawDrivers.map((d) => redactPotentialSecrets(d, 96)).filter(Boolean))].slice(0, 12);
  const rawEvidence = Array.isArray(raw.evidence)
    ? raw.evidence
    : Array.isArray(prevEntry?.evidence)
      ? prevEntry.evidence
      : [];
  const evidence = [...new Set(rawEvidence.map((e) => redactPotentialSecrets(e, 96)).filter(Boolean))].slice(0, 8);
  const authStatus = VALID_CLOUD_AUTH_STATUSES.has(raw.authStatus)
    ? raw.authStatus
    : VALID_CLOUD_AUTH_STATUSES.has(prevEntry?.authStatus)
      ? prevEntry.authStatus
      : kind === "api"
        ? "dashboard-only"
        : "not-signed-in";
  const accountLabel = redactPotentialSecrets(
    raw.accountLabel !== undefined ? raw.accountLabel : prevEntry?.accountLabel || "",
    88
  );
  const monthlySpendUsd =
    raw.monthlySpendUsd !== undefined
      ? sanitizeOptionalSpend(raw.monthlySpendUsd)
      : sanitizeOptionalSpend(prevEntry?.monthlySpendUsd);
  const usageSummary = redactPotentialSecrets(
    raw.usageSummary !== undefined ? raw.usageSummary : prevEntry?.usageSummary || "",
    320
  );
  const baselineNote = redactPotentialSecrets(
    raw.baselineNote !== undefined ? raw.baselineNote : prevEntry?.baselineNote || "",
    240
  );
  const skipped = raw.skipped !== undefined ? Boolean(raw.skipped) : Boolean(prevEntry?.skipped);
  const checkedAt = raw.checkedAt || prevEntry?.checkedAt || null;

  return {
    id,
    name,
    kind,
    authMethod,
    signInCommand,
    ...(pluginHint ? { pluginHint } : {}),
    ...(pluginInstallCmd ? { pluginInstallCmd } : {}),
    ...(liveDocsMcp ? { liveDocsMcp } : {}),
    detectedInCode,
    addedManually,
    detectedServices,
    detectedCostDrivers,
    evidence,
    authStatus,
    accountLabel,
    monthlySpendUsd,
    usageSummary,
    ...(baselineNote ? { baselineNote } : {}),
    skipped,
    checkedAt,
  };
}

function normalizeCloudBaselines(raw) {
  const base = defaultCloudBaselines();
  if (!raw || typeof raw !== "object") return base;
  const seen = new Set();
  const providers = [];
  for (const item of Array.isArray(raw.providers) ? raw.providers : []) {
    const clean = sanitizeCloudProviderAccount(item);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    providers.push(clean);
  }
  const hasSignedIn = providers.some((p) => !p.skipped && p.authStatus === "signed-in");
  const baselineMode = VALID_CLOUD_BASELINE_MODES.has(raw.baselineMode)
    ? raw.baselineMode
    : hasSignedIn
      ? "live-cloud"
      : "estimates-only";
  const confirmed = Boolean(raw.confirmed);
  return {
    confirmed,
    confirmedAt: confirmed ? (raw.confirmedAt || raw.updatedAt || null) : null,
    checkedAt: raw.checkedAt || null,
    baselineMode,
    providers,
    customMonthlyBudgetUsd: sanitizeOptionalSpend(raw.customMonthlyBudgetUsd),
    billingNotes: redactPotentialSecrets(raw.billingNotes || "", 1200),
    updatedAt: raw.updatedAt || null,
  };
}

const ALLOWED_SCREENSHOT_MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};
const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_PREVIEW_BYTES = 256 * 1024;

function detectImageMagic(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return "image/webp";
  }
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
    return "image/gif";
  }
  return null;
}

const MAX_SYMLINK_HOPS = 16;

export function canonicalPath(p) {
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

export function isInsideRoot(targetPath, rootDir) {
  if (!targetPath || !rootDir) return false;
  const root = canonicalPath(rootDir);
  const target = canonicalPath(targetPath);
  if (!root || !target) return false;
  const cmpRoot = process.platform === "win32" || process.platform === "darwin" ? root.toLowerCase() : root;
  const cmpTarget = process.platform === "win32" || process.platform === "darwin" ? target.toLowerCase() : target;
  const rel = path.relative(cmpRoot, cmpTarget);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function sameCanonicalPath(a, b) {
  if (!a || !b) return false;
  const ca = canonicalPath(a);
  const cb = canonicalPath(b);
  if (!ca || !cb) return false;
  if (process.platform === "win32" || process.platform === "darwin") {
    return ca.toLowerCase() === cb.toLowerCase();
  }
  return ca === cb;
}

function isLikelyLocalPath(raw) {
  if (!raw || typeof raw !== "string") return false;
  const s = raw.trim();
  if (!s) return false;
  if (/^https?:\/\//i.test(s) || /^git@/i.test(s)) return false;
  if (path.isAbsolute(s) || /^[A-Za-z]:[\\/]/.test(s)) return true;
  if (s.startsWith("./") || s.startsWith("../") || s.startsWith(".\\") || s.startsWith("..\\")) return true;
  if (isDir(s) || isFile(s)) return true;
  return false;
}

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

export function writeBytesAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(8).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { flag: "wx", mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export function writeTextAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(8).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export function writeJsonAtomic(filePath, data) {
  writeTextAtomic(filePath, JSON.stringify(data, null, 2) + "\n");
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

const VALID_BENCH_MODES = new Set(["existing", "build-custom", "both"]);
const VALID_BENCH_SAVE_LOCATIONS = new Set(["repo-benchmarks", "campaign-only"]);
const VALID_BENCH_STATUSES = new Set(["idle", "draft", "designing", "ready-for-approval", "ready", "locked"]);
const MAX_BENCHMARK_CV_PCT = 15.0;

function canonicalRelPath(raw) {
  const s = String(raw || "").trim().replace(/\\/g, "/");
  if (!s) return "";
  let norm = path.posix.normalize(s).replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  if (norm === "") norm = ".";
  return norm;
}

function normCaseRel(p) {
  return process.platform === "darwin" || process.platform === "win32" ? String(p).toLowerCase() : String(p);
}

function fnmatchCase(name, pattern) {
  let re = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      re += ".*";
    } else if (ch === "?") {
      re += ".";
    } else if (ch === "[") {
      let j = i + 1;
      if (j < pattern.length && (pattern[j] === "!" || pattern[j] === "^")) j++;
      if (j < pattern.length && pattern[j] === "]") j++;
      while (j < pattern.length && pattern[j] !== "]") j++;
      if (j >= pattern.length) {
        re += "\\[";
      } else {
        let stuff = pattern.slice(i + 1, j).replace(/\\/g, "\\\\");
        if (stuff.startsWith("!")) stuff = "^" + stuff.slice(1);
        else if (stuff.startsWith("^")) stuff = "\\" + stuff;
        re += `[${stuff}]`;
        i = j;
      }
    } else {
      re += ch.replace(/[.+^${}()|\\]/g, "\\$&");
    }
  }
  re += "$";
  try {
    return new RegExp(re).test(name);
  } catch {
    return false;
  }
}

function matchBenchmarkAllowlist(relpath, allowlist) {
  const norm = canonicalRelPath(relpath);
  if (!norm) return false;
  const normCi = normCaseRel(norm);
  for (const pattern of allowlist || []) {
    const p = canonicalRelPath(pattern);
    if (!p) continue;
    if (p === ".") {
      if (norm !== ".." && !norm.startsWith("../")) return true;
      continue;
    }
    const pCi = normCaseRel(p);
    if (normCi === pCi || normCi.startsWith(`${pCi}/`)) return true;
    if (fnmatchCase(normCi, pCi)) return true;
    if (pCi.startsWith("**/") && fnmatchCase(normCi, pCi.slice(3))) return true;
  }
  return false;
}

function findAllowlistBenchmarkOverlaps(filePaths, allowlist, rootDir = "") {
  const overlaps = new Set();
  const rootRes = rootDir && isDir(rootDir) ? canonicalPath(rootDir) : "";
  for (const rawRel of [...(filePaths || [])].sort()) {
    const canonRel = canonicalRelPath(rawRel);
    if (!canonRel) continue;
    if (matchBenchmarkAllowlist(canonRel, allowlist)) {
      overlaps.add(canonRel);
      continue;
    }
    if (rootRes) {
      const lockedRes = canonicalPath(path.resolve(rootRes, canonRel));
      const lockedCi = normCaseRel(lockedRes).replace(/\\/g, "/");
      for (const pat of allowlist || []) {
        const patStr = String(pat || "").trim();
        if (!patStr || /[*?[\]]/.test(patStr)) continue;
        const patRes = canonicalPath(path.resolve(rootRes, patStr));
        const patCi = normCaseRel(patRes).replace(/\\/g, "/").replace(/\/+$/, "");
        if (lockedCi === patCi || lockedCi.startsWith(`${patCi}/`)) {
          overlaps.add(canonRel);
          break;
        }
      }
    }
  }
  return Array.from(overlaps).sort();
}

export function isBenchmarkSetupComplete(bench) {
  if (!bench || typeof bench !== "object") return false;
  if (bench.mode === "build-custom" || bench.mode === "both") {
    return (
      Boolean(bench.confirmed) &&
      bench.status === "locked" &&
      Boolean(bench.lockedFiles && Object.keys(bench.lockedFiles).length > 0)
    );
  }
  return bench.status === "ready" || Boolean(bench.confirmed);
}

function defaultCustomBenchmark() {
  return {
    checkedAt: null,
    detectedBenchmarks: [],
    filteredOutCount: 0,
    selectionGuidance: "",
    recommendedPackage: null,
    useRecommendedPackage: true,
    includeCustom: false,
    externalRepos: [],
    userWaitMoments: [],
    publishToGithubAtEnd: true,
    githubPublishRepoName: "",
    githubPublishVisibility: "public",
    mode: "build-custom",
    selectedExisting: [],
    customName: "",
    customWorkflow: "",
    customMetric: "",
    customUnit: "",
    customDirection: "minimize",
    customWorkload: "",
    proposedCommand: "",
    proposedFiles: [],
    saveLocation: "repo-benchmarks",
    status: "idle",
    confirmed: false,
    confirmedAt: null,
    lockedAt: null,
    calibration: null,
    lockedFiles: {},
    userNotes: "",
    updatedAt: null,
  };
}

export function sanitizeExternalBenchmarkRepo(raw) {
  if (!raw) return null;
  const rawUrl = typeof raw === "string" ? raw : String(raw.url || "").trim();
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  // Support shorthand owner/repo or https://... Git repository URLs; reject unsafe schemes or shell chars
  let candidate = trimmed;
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(candidate)) {
    candidate = `https://github.com/${candidate}`;
  }
  if (!/^https?:\/\//i.test(candidate)) return null;
  if (/[\s"'`$&;|<>\\]/.test(candidate)) return null;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  // Strip credentials, query, and hash for safety
  parsed.username = "";
  parsed.password = "";
  parsed.search = "";
  parsed.hash = "";
  const cleanPath = parsed.pathname.replace(/\/+$/, "").replace(/\.git$/i, "");
  if (!cleanPath || cleanPath === "/") return null;
  const parts = cleanPath.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const normalizedUrl = `${parsed.protocol}//${parsed.host}${cleanPath}`;
  const slug =
    parsed.host.toLowerCase() === "github.com"
      ? `${parts[0]}/${parts[1]}`
      : `${parsed.host}/${parts.slice(0, 2).join("/")}`;
  const notes =
    typeof raw === "object" && raw !== null
      ? redactPotentialSecrets(String(raw.notes || ""), 240)
      : "";
  const branch =
    typeof raw === "object" && raw !== null
      ? String(raw.branch || "")
          .trim()
          .replace(/[^A-Za-z0-9._/-]/g, "")
          .slice(0, 80)
      : "";
  const enabled = typeof raw === "object" && raw !== null && raw.enabled !== undefined ? Boolean(raw.enabled) : true;
  return {
    id: (typeof raw === "object" && raw?.id ? String(raw.id) : slugify(`ext-${slug}`)).slice(0, 80),
    url: normalizedUrl.slice(0, 300),
    slug: slug.slice(0, 120),
    branch,
    notes,
    enabled,
  };
}

function normalizeUserWaitMoments(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter((item) => item && typeof item === "object")
    .slice(0, 10)
    .map((item) => {
      const moment = redactPotentialSecrets(String(item.moment || item.title || ""), 120);
      if (!moment) return null;
      const boundaryRaw = String(
        item.measurementBoundary || item.measurement_boundary || item.boundary || "end-to-end"
      )
        .trim()
        .toLowerCase();
      const measurementBoundary = boundaryRaw === "engine-diagnostic" ? "engine-diagnostic" : "end-to-end";
      return {
        moment,
        trigger: redactPotentialSecrets(String(item.trigger || ""), 200),
        doneWhen: redactPotentialSecrets(String(item.doneWhen || item.done_when || ""), 240),
        measurementBoundary,
        trackId: String(item.trackId || item.track_id || "").trim().slice(0, 20) || undefined,
      };
    })
    .filter(Boolean);
}

function normalizeRecommendedPackage(raw) {
  if (!raw || typeof raw !== "object") return null;
  const name = redactPotentialSecrets(String(raw.name || ""), 140);
  if (!name) return null;
  const bullets = Array.isArray(raw.bullets)
    ? raw.bullets.map((b) => redactPotentialSecrets(String(b || ""), 220)).filter(Boolean).slice(0, 4)
    : [];
  const combinedMetrics = Array.isArray(raw.combinedMetrics || raw.combined_metrics)
    ? (raw.combinedMetrics || raw.combined_metrics)
        .map((m) => redactPotentialSecrets(String(m || ""), 80))
        .filter(Boolean)
        .slice(0, 8)
    : [];
  const tracks = Array.isArray(raw.tracks)
    ? raw.tracks
        .filter((t) => t && typeof t === "object")
        .slice(0, 6)
        .map((t, idx) => ({
          id: String(t.id || `T${idx + 1}`).slice(0, 16),
          title: redactPotentialSecrets(String(t.title || `Track ${idx + 1}`), 90),
          summary: redactPotentialSecrets(String(t.summary || ""), 220),
          measurementBoundary:
            String(t.measurementBoundary || t.measurement_boundary || "").toLowerCase() === "engine-diagnostic"
              ? "engine-diagnostic"
              : "end-to-end",
        }))
    : [];
  const userWaitMoments = normalizeUserWaitMoments(raw.userWaitMoments || raw.user_wait_moments);
  const absorbsLabels = Array.isArray(raw.absorbsDetectedLabels || raw.absorbs_detected_labels)
    ? (raw.absorbsDetectedLabels || raw.absorbs_detected_labels)
        .map((s) => redactPotentialSecrets(String(s || ""), 120))
        .filter(Boolean)
        .slice(0, 12)
    : [];
  const bestPractices = Array.isArray(raw.bestPractices || raw.best_practices)
    ? (raw.bestPractices || raw.best_practices)
        .map((s) => redactPotentialSecrets(String(s || ""), 60))
        .filter(Boolean)
        .slice(0, 8)
    : [];
  return {
    id: String(raw.id || slugify(name)).slice(0, 80),
    name,
    packageSlug: String(raw.packageSlug || raw.package_slug || slugify(name) || "app-benchmark")
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80),
    appDomain: String(raw.appDomain || raw.app_domain || "").slice(0, 40) || undefined,
    appDomainLabel: redactPotentialSecrets(String(raw.appDomainLabel || raw.app_domain_label || ""), 64) || undefined,
    tagline: redactPotentialSecrets(String(raw.tagline || ""), 240),
    whatItTests: redactPotentialSecrets(String(raw.whatItTests || raw.what_it_tests || ""), 260),
    howItTests: redactPotentialSecrets(String(raw.howItTests || raw.how_it_tests || ""), 260),
    bullets,
    combinedMetrics,
    tracks,
    userWaitMoments,
    absorbsDetectedCount: Math.max(
      0,
      Number(raw.absorbsDetectedCount ?? raw.absorbs_detected_count ?? absorbsLabels.length) || 0
    ),
    absorbsDetectedLabels: absorbsLabels,
    bestPractices,
    publishableReady: raw.publishableReady !== false && raw.publishable_ready !== false,
  };
}

function deriveBenchmarkModeFromMix({ useRecommendedPackage, includeCustom, selectedExisting, externalRepos, fallbackMode }) {
  const buildsHarness = Boolean(useRecommendedPackage || includeCustom);
  const hasExternalEnabled = Array.isArray(externalRepos) && externalRepos.some((r) => r && r.enabled !== false);
  const usesExistingOrExternal = (Array.isArray(selectedExisting) && selectedExisting.length > 0) || hasExternalEnabled;
  if (buildsHarness && usesExistingOrExternal) return "both";
  if (buildsHarness) return "build-custom";
  if (usesExistingOrExternal) return "existing";
  return VALID_BENCH_MODES.has(fallbackMode) ? fallbackMode : "build-custom";
}

function normalizeCustomBenchmark(raw) {
  const base = defaultCustomBenchmark();
  if (!raw || typeof raw !== "object") return base;
  const rawMode = VALID_BENCH_MODES.has(String(raw.mode || "").toLowerCase())
    ? String(raw.mode).toLowerCase()
    : base.mode;
  const saveLocation = VALID_BENCH_SAVE_LOCATIONS.has(String(raw.saveLocation || raw.save_location || "").toLowerCase())
    ? String(raw.saveLocation || raw.save_location).toLowerCase()
    : base.saveLocation;
  const status = VALID_BENCH_STATUSES.has(String(raw.status || "").toLowerCase())
    ? String(raw.status).toLowerCase()
    : base.status;
  const direction = String(raw.customDirection || raw.custom_direction || "minimize").toLowerCase() === "maximize"
    ? "maximize"
    : "minimize";
  const detectedRaw = Array.isArray(raw.detectedBenchmarks)
    ? raw.detectedBenchmarks
    : Array.isArray(raw.detected_benchmarks)
      ? raw.detected_benchmarks
      : [];
  const detectedBenchmarks = detectedRaw
    .filter((d) => d && typeof d === "object")
    .slice(0, 12)
    .map((d) => {
      const bullets = Array.isArray(d.bullets)
        ? d.bullets.map((b) => redactPotentialSecrets(String(b || ""), 220)).filter(Boolean).slice(0, 4)
        : [];
      const metricHints = Array.isArray(d.metricHints || d.metric_hints)
        ? (d.metricHints || d.metric_hints).map((m) => String(m || "").trim().slice(0, 60)).filter(Boolean).slice(0, 6)
        : [];
      return {
        id: String(d.id || slugify(d.path || d.command || "bench")),
        label: String(d.label || d.path || d.command || "Benchmark").slice(0, 140),
        plainTitle: redactPotentialSecrets(String(d.plainTitle || d.plain_title || ""), 120) || undefined,
        whatItTests: redactPotentialSecrets(String(d.whatItTests || d.what_it_tests || ""), 240) || undefined,
        howItTests: redactPotentialSecrets(String(d.howItTests || d.how_it_tests || ""), 240) || undefined,
        bullets: bullets.length > 0 ? bullets : undefined,
        metricHints: metricHints.length > 0 ? metricHints : undefined,
        category: String(d.category || "").slice(0, 48) || undefined,
        priority: d.priority === "primary" || d.priority === "secondary" ? d.priority : undefined,
        recommended: typeof d.recommended === "boolean" ? d.recommended : undefined,
        kind: String(d.kind || "script").slice(0, 40),
        path: String(d.path || "").slice(0, 240),
        command: String(d.command || "").slice(0, 260),
        framework: String(d.framework || "").slice(0, 60),
      };
    });
  const selectedExisting = Array.isArray(raw.selectedExisting || raw.selected_existing)
    ? (raw.selectedExisting || raw.selected_existing).map((s) => String(s || "").trim()).filter(Boolean).slice(0, 12)
    : [];
  const rawExt = Array.isArray(raw.externalRepos)
    ? raw.externalRepos
    : Array.isArray(raw.external_repos)
      ? raw.external_repos
      : [];
  const seenExt = new Set();
  const externalRepos = [];
  for (const item of rawExt) {
    const clean = sanitizeExternalBenchmarkRepo(item);
    if (!clean) continue;
    const key = clean.url.toLowerCase();
    if (seenExt.has(key) || externalRepos.length >= 12) continue;
    seenExt.add(key);
    externalRepos.push(clean);
  }
  const recommendedPackage = normalizeRecommendedPackage(raw.recommendedPackage || raw.recommended_package || null);
  const customWorkflow = redactPotentialSecrets(raw.customWorkflow || raw.custom_workflow || "", 1200);
  const hasExplicitMixFlags =
    raw.useRecommendedPackage !== undefined ||
    raw.use_recommended_package !== undefined ||
    raw.includeCustom !== undefined ||
    raw.include_custom !== undefined;
  const useRecommendedPackage =
    raw.useRecommendedPackage !== undefined
      ? Boolean(raw.useRecommendedPackage)
      : raw.use_recommended_package !== undefined
        ? Boolean(raw.use_recommended_package)
        : rawMode === "existing"
          ? false
          : !customWorkflow;
  const includeCustom =
    raw.includeCustom !== undefined
      ? Boolean(raw.includeCustom)
      : raw.include_custom !== undefined
        ? Boolean(raw.include_custom)
        : Boolean(customWorkflow) || (rawMode !== "existing" && !useRecommendedPackage);
  const mode = hasExplicitMixFlags || externalRepos.length > 0
    ? deriveBenchmarkModeFromMix({
        useRecommendedPackage,
        includeCustom,
        selectedExisting,
        externalRepos,
        fallbackMode: rawMode,
      })
    : rawMode;
  const publishToGithubAtEnd =
    raw.publishToGithubAtEnd !== undefined
      ? Boolean(raw.publishToGithubAtEnd)
      : raw.publish_to_github_at_end !== undefined
        ? Boolean(raw.publish_to_github_at_end)
        : base.publishToGithubAtEnd;
  const githubPublishRepoName = String(raw.githubPublishRepoName || raw.github_publish_repo_name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  const githubPublishVisibility =
    String(raw.githubPublishVisibility || raw.github_publish_visibility || "public").toLowerCase() === "private"
      ? "private"
      : "public";
  const proposedFiles = Array.isArray(raw.proposedFiles || raw.custom_files)
    ? (raw.proposedFiles || raw.custom_files)
        .map((s) => String(s || "").trim().replace(/\\/g, "/").replace(/^\.\/+/, ""))
        .filter(Boolean)
        .slice(0, 32)
    : [];
  const lockedFiles = {};
  const rawLocked = raw.lockedFiles || raw.locked_files;
  if (rawLocked && typeof rawLocked === "object" && !Array.isArray(rawLocked)) {
    for (const [k, v] of Object.entries(rawLocked)) {
      const ck = String(k || "").trim().replace(/\\/g, "/").replace(/^\.\/+/, "");
      const cv = String(v || "").trim();
      if (ck && cv) lockedFiles[ck] = cv;
    }
  }
  const calRaw = raw.calibration;
  let calibration = null;
  if (calRaw && typeof calRaw === "object") {
    const runs = Array.isArray(calRaw.runs)
      ? calRaw.runs.map((n) => Number(n)).filter((n) => Number.isFinite(n))
      : [];
    const rawMaxCv = Number(calRaw.max_cv_pct ?? calRaw.maxCvPct);
    const maxCvPct =
      Number.isFinite(rawMaxCv) && rawMaxCv > 0
        ? Math.min(MAX_BENCHMARK_CV_PCT, rawMaxCv)
        : MAX_BENCHMARK_CV_PCT;
    if (runs.length > 0) {
      // Server-side recomputation: never trust caller-supplied count/mean/median/stdev/cvPct/stable.
      const count = runs.length;
      const mean = runs.reduce((acc, v) => acc + v, 0) / count;
      const sorted = [...runs].sort((a, b) => a - b);
      const mid = Math.floor(count / 2);
      const median = count % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
      let stdev = 0;
      if (count >= 2) {
        const variance = runs.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (count - 1);
        stdev = Math.sqrt(variance);
      }
      let cvPct;
      let stable;
      if (Math.abs(mean) < 1e-12) {
        if (stdev > 1e-12) {
          cvPct = 999.99;
          stable = false;
        } else {
          cvPct = 0.0;
          stable = count >= 4 && cvPct <= maxCvPct;
        }
      } else {
        cvPct = (stdev / Math.abs(mean)) * 100.0;
        stable = count >= 4 && cvPct <= maxCvPct;
      }
      calibration = {
        count,
        runs,
        mean: Number(mean.toFixed(6)),
        median: Number(median.toFixed(6)),
        stdev: Number(stdev.toFixed(6)),
        cvPct: Number(cvPct.toFixed(3)),
        maxCvPct,
        stable,
      };
    } else {
      // Missing or empty runs can NEVER be considered stable.
      calibration = {
        count: 0,
        runs: [],
        mean: null,
        median: null,
        stdev: null,
        cvPct: null,
        maxCvPct,
        stable: false,
      };
    }
  }
  const hasLockedFiles = Object.keys(lockedFiles).length > 0;
  const normalizedStatus = mode === "existing" && status === "locked" && !hasLockedFiles ? "ready" : status;
  const normalizedConfirmed = normalizedStatus === "ready" ? true : Boolean(raw.confirmed);
  const normalizedLockedAt = normalizedStatus === "locked" ? raw.lockedAt || raw.locked_at || null : null;
  const filteredOutCount = Math.max(0, Number(raw.filteredOutCount ?? raw.filtered_out_count ?? 0) || 0);
  const selectionGuidance = redactPotentialSecrets(String(raw.selectionGuidance || raw.selection_guidance || ""), 320);
  const userWaitMoments = normalizeUserWaitMoments(raw.userWaitMoments || raw.user_wait_moments);
  return {
    checkedAt: raw.checkedAt || null,
    detectedBenchmarks,
    filteredOutCount,
    selectionGuidance,
    recommendedPackage,
    useRecommendedPackage,
    includeCustom,
    externalRepos,
    userWaitMoments,
    publishToGithubAtEnd,
    githubPublishRepoName,
    githubPublishVisibility,
    mode,
    selectedExisting,
    customName: redactPotentialSecrets(raw.customName || raw.custom_name || "", 140),
    customWorkflow,
    customMetric: redactPotentialSecrets(raw.customMetric || raw.custom_metric || "", 100),
    customUnit: redactPotentialSecrets(raw.customUnit || raw.custom_unit || "", 40),
    customDirection: direction,
    customWorkload: redactPotentialSecrets(raw.customWorkload || raw.custom_workload || "", 400),
    proposedCommand: redactPotentialSecrets(raw.proposedCommand || raw.custom_command || "", 300),
    proposedFiles,
    saveLocation,
    status: normalizedStatus,
    confirmed: normalizedConfirmed,
    confirmedAt: raw.confirmedAt || raw.confirmed_at || null,
    lockedAt: normalizedLockedAt,
    calibration,
    lockedFiles: normalizedStatus === "locked" ? lockedFiles : {},
    userNotes: redactPotentialSecrets(raw.userNotes || "", 600),
    updatedAt: raw.updatedAt || raw.updated_at || null,
  };
}

function humanizeBenchmarkTitle(rawLabel, relPath, kind) {
  const preferLabel = kind === "npm-script" || kind === "cargo-bench" || kind === "python-bench";
  const baseSource = String((preferLabel ? rawLabel : relPath || rawLabel) || "Benchmark")
    .replace(/^npm run\s+/i, "")
    .replace(/^(?:benchmarks?|benches|perf|tests?|src|scripts|tools)\//i, "")
    .replace(/\/(?:run[_-]?(?:[a-z0-9]+[_-])?benchmark(?:[_-]v\d+)?|benchmark[_-]?main|bench[_-]?main|main|index)\.[^.]+$/i, "")
    .replace(/\.(?:bench|benchmark)\.[^.]+$/i, "")
    .replace(/\.[^.]+$/, "");
  const cleanTokens = baseSource
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[/_.:-]+/g, " ")
    .replace(/\b(?:bench|benchmark|benchmarks|v\d+bench|v\d+|script|runner|run|main|hil|mactests|tests|test|otp)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const titleCore = cleanTokens
    ? cleanTokens
        .split(" ")
        .map((w) => {
          if (/^(?:api|cpu|gpu|ram|sql|db|io|ui|ux|hdr|fps|av|ssr|lcp|cls|ttfb|http|json|wasm|ai|ml|cdn|seo|ios|macos)$/i.test(w)) {
            return w.toUpperCase();
          }
          return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
        })
        .join(" ")
    : kind === "cargo-bench"
      ? "Core Engine Speed"
      : kind === "python-bench"
        ? "Python Workload Speed"
        : "Project Speed";
  return /benchmark|suite|test/i.test(titleCore) ? titleCore : `${titleCore} Benchmark`;
}

function explainDetectedBenchmarkPlainEnglish(item, sampleText = "", siblingReadmeText = "") {
  const pathTitleCorpus = `${item.label || ""} ${item.path || ""} ${item.command || ""}`.toLowerCase();
  const corpus = `${pathTitleCorpus} ${item.framework || ""} ${sampleText} ${siblingReadmeText}`.toLowerCase();
  const plainTitle = humanizeBenchmarkTitle(item.label, item.path, item.kind);

  const metricHints = [];
  const addHint = (h) => {
    if (!metricHints.includes(h)) metricHints.push(h);
  };
  if (/fps|frame|jitter|drop|playback|smooth|render|scrub|timeline|60hz|120hz/.test(corpus)) addHint("Frame Smoothness");
  if (/cold|warm|open[_ -]?to[_ -]?play|startup|launch|boot|first[_ -]?frame|ttfb|lcp/.test(corpus)) addHint("Startup & Launch Speed");
  if (/seek|scroll|input|interactive|responsiveness|typing|click/.test(corpus)) addHint("Interactive Responsiveness");
  if (/latency|p95|p99|ms\b|duration|elapsed|response[_ -]?time|throughput|req\/s|ops\/s/.test(corpus)) addHint("Response Speed");
  if (/color|delta[_ -]?e|ciede|ssim|psnr|upscal|quality|accuracy|fidelity|parity|lossless/.test(corpus)) addHint("Output Quality");
  if (/mem|memory|footprint|rss|leak|heap|alloc/.test(corpus)) addHint("Memory Usage");
  if (/cpu|gpu|watt|energy|power|battery|thermal|soak/.test(corpus)) addHint("CPU, GPU & Battery Efficiency");
  if (/cost|billing|token|egress|quota|api[_ -]?call|query[_ -]?count|firestore|database/.test(corpus)) addHint("Cloud & API Usage Cost");
  if (/bundle|lighthouse|web[_ -]?vitals|cls|fcp|page[_ -]?load/.test(corpus)) addHint("Page Load Speed");
  if (metricHints.length === 0) addHint("Overall Speed");

  let category = "General Speed";
  let whatItTests = "Measures how fast and consistently this part of your app completes a repeatable test task.";
  if (/open[_ -]?to[_ -]?play|startup|cold[_ -]?start|launch|boot|first[_ -]?frame/.test(pathTitleCorpus)) {
    category = "Startup & Open Speed";
    whatItTests = "Measures how fast the app opens a file or starts up until it is ready for the user.";
  } else if (/playback|video|codec|frame|render|gpu|metal|scrub|timeline/.test(corpus)) {
    category = "Playback & Rendering";
    whatItTests = "Measures how smoothly your app plays or renders visuals without stutters, freezes, or dropped frames.";
  } else if (/open[_ -]?to[_ -]?play|startup|cold[_ -]?start|launch|boot|first[_ -]?frame/.test(corpus)) {
    category = "Startup & Open Speed";
    whatItTests = "Measures how fast the app opens a file or starts up until it is ready for the user.";
  } else if (/upscal|color|delta[_ -]?e|image|vision|audio|quality|fidelity/.test(corpus)) {
    category = "Quality & Processing";
    whatItTests = "Measures processing speed while checking that visual, audio, or output quality does not drop.";
  } else if (/lighthouse|page[_ -]?load|lcp|cls|browser|playwright|frontend|web/.test(corpus)) {
    category = "Web Page Experience";
    whatItTests = "Measures how quickly pages load, paint, and respond to clicks in a real browser.";
  } else if (/api|http|server|route|endpoint|autocannon|k6|loadtest|query|sql|db|database/.test(corpus)) {
    category = "API & Data Speed";
    whatItTests = "Measures how quickly your backend or database answers requests under realistic traffic.";
  } else if (/seek|scrub|search|filter|scroll|interactive/.test(corpus)) {
    category = "Interactive Speed";
    whatItTests = "Measures how immediately the app responds when a user searches, jumps, or interacts with it.";
  } else if (/soak|leak|memory|energy|battery|power|thermal/.test(corpus)) {
    category = "Stability & Efficiency";
    whatItTests = "Measures whether the app stays steady on memory, processor, and battery during sustained use.";
  }

  let howItTests = "Runs a fixed test workload automatically and times how long each run takes.";
  if (/screencapture|optical|black[_ -]?box|playwright|puppeteer|lighthouse|browser|open -a|cgevent/.test(corpus)) {
    howItTests = "Drives the real app from the outside like a user instead of relying on internal shortcut timers.";
  } else if (/warmup|trials|repeat|iterations|median|p95|bootstrap|criterion|benchmarkdotnet|pytest-benchmark|tinybench|mitata/.test(corpus)) {
    howItTests = "Warms up the app and repeats the exact same test multiple times so background spikes do not skew the score.";
  } else if (/autocannon|k6|concurrent|loadtest|wrk/.test(corpus)) {
    howItTests = "Sends repeated simulated requests against your app and tracks both typical and worst-case response times.";
  } else if (item.kind === "npm-script" || item.kind === "cargo-bench" || item.kind === "python-bench") {
    howItTests = "Runs your project's built-in benchmark script with fixed inputs and records timing metrics automatically.";
  }

  const bullets = [
    `What it tests: ${whatItTests}`,
    `How it tests: ${howItTests}`,
    `Tracks: ${metricHints.slice(0, 4).join(", ")}.`,
  ];
  if (/parity|lossless|checksum|barcode|delta[_ -]?e|ssim|verify|assert|clean[_ -]?decode/.test(corpus)) {
    bullets.push("Quality guard: Verifies real output accuracy so speedups cannot cut corners.");
  } else if (/soak|leak|thermal|cooldown|interleav|cold/.test(corpus)) {
    bullets.push("Noise control: Accounts for warm/cold startup or sustained runs to keep results trustworthy.");
  }

  return {
    plainTitle,
    whatItTests,
    howItTests,
    bullets: bullets.slice(0, 4),
    metricHints: metricHints.slice(0, 5),
    category,
  };
}

function detectProjectBenchmarks(localPath) {
  const found = [];
  let filteredOutCount = 0;
  if (!localPath || !isDir(localPath)) {
    return { items: found, filteredOutCount: 0, selectionGuidance: "" };
  }
  const seen = new Set();
  const seenSuiteDirs = new Set();
  const pushItem = (item) => {
    const key = `${item.kind}:${item.command || item.path}`.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    found.push({
      id: slugify(`${item.kind}-${item.path || item.command}`),
      ...item,
    });
  };

  const readSnippetSafe = (filePath, maxBytes = 4096) => {
    try {
      const fd = fs.openSync(filePath, "r");
      try {
        const buf = Buffer.alloc(maxBytes);
        const n = fs.readSync(fd, buf, 0, maxBytes, 0);
        return buf.subarray(0, n).toString("utf8");
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return "";
    }
  };

  // 1. package.json benchmark scripts (skip raw dependency-only entries that aren't runnable suites)
  const pkgPath = path.join(localPath, "package.json");
  if (isFile(pkgPath)) {
    const pkg = readJson(pkgPath, null);
    if (pkg && typeof pkg === "object") {
      const scripts = pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {};
      for (const [name, cmd] of Object.entries(scripts)) {
        if (/^(?:bench|perf|lighthouse|loadtest|profile)|(?::|-)(?:bench|perf|loadtest)$/i.test(name)) {
          const item = {
            label: `npm run ${name}`,
            kind: "npm-script",
            path: "package.json",
            command: `npm run ${name}`,
            framework: "Node.js",
            priority: "primary",
            score: 95,
          };
          const explained = explainDetectedBenchmarkPlainEnglish(item, String(cmd || ""));
          pushItem({ ...item, ...explained });
        }
      }
    }
  }

  // 2. Cargo.toml [[bench]] entries
  const cargoPath = path.join(localPath, "Cargo.toml");
  if (isFile(cargoPath)) {
    try {
      const txt = fs.readFileSync(cargoPath, "utf8").slice(0, 65536);
      if (/\[\[bench\]\]|criterion|divan/i.test(txt)) {
        const item = {
          label: "Cargo benchmark suite (cargo bench)",
          kind: "cargo-bench",
          path: "Cargo.toml",
          command: "cargo bench",
          framework: /criterion/i.test(txt) ? "Criterion" : /divan/i.test(txt) ? "Divan" : "Cargo",
          priority: "primary",
          score: 94,
        };
        const explained = explainDetectedBenchmarkPlainEnglish(item, txt.slice(0, 2048));
        pushItem({ ...item, ...explained });
      }
    } catch {
      // ignore read errors
    }
  }

  // 3. pyproject.toml pytest-benchmark / asv
  const pyprojPath = path.join(localPath, "pyproject.toml");
  if (isFile(pyprojPath)) {
    try {
      const txt = fs.readFileSync(pyprojPath, "utf8").slice(0, 65536);
      if (/pytest-benchmark/i.test(txt)) {
        const item = {
          label: "pytest-benchmark suite",
          kind: "python-bench",
          path: "pyproject.toml",
          command: "pytest --benchmark-only",
          framework: "pytest-benchmark",
          priority: "primary",
          score: 92,
        };
        const explained = explainDetectedBenchmarkPlainEnglish(item, txt.slice(0, 2048));
        pushItem({ ...item, ...explained });
      } else if (/\basv\b/i.test(txt)) {
        const item = {
          label: "Airspeed Velocity (asv) benchmarks",
          kind: "python-bench",
          path: "pyproject.toml",
          command: "asv run",
          framework: "asv",
          priority: "primary",
          score: 90,
        };
        const explained = explainDetectedBenchmarkPlainEnglish(item, txt.slice(0, 2048));
        pushItem({ ...item, ...explained });
      }
    } catch {
      // ignore read errors
    }
  }

  // 4. Smart directory scan for RUNNABLE benchmark entry points only (skip docs, reports, data, helpers, artifacts)
  const SKIP_SCAN_DIRS = new Set([
    ".git",
    "node_modules",
    "dist",
    "build",
    ".next",
    ".nuxt",
    "target",
    ".qa",
    ".duodiscover",
    "__pycache__",
    ".venv",
    "venv",
    "DerivedData",
    "Pods",
    "artifacts",
    "results",
    "corpus",
    "work",
    "obj",
    "bin",
    "coverage",
    "vendor",
    "third_party",
    "drivers",
    "drivers_v3",
    "fixtures",
    "media",
    "assets",
    "docs",
  ]);
  const RUNNABLE_EXTS = new Set([".js", ".mjs", ".cjs", ".ts", ".tsx", ".py", ".rs", ".go", ".swift", ".cs", ".sh"]);
  const NON_ENTRYPOINT_NAME_RE =
    /^(?:__init__|conftest|test[_-]|spec[_-]|scoring|stats|report|generate[_-]|calibrate[_-]|verify[_-]|color[_-]|utils?|helpers?|common|types|schema|models|config|constants|fixtures?|driver|probe|setup|prepare[_-])/i;
  const NON_ENTRYPOINT_SUFFIX_RE = /(?:[_-](?:test|spec|helper|util|lib|common|types|schema|probe|driver))\.[^.]+$/i;
  const PRIMARY_RUNNER_NAME_RE = /^(?:run[_-]?benchmark|benchmark[_-]?main|bench[_-]?main|main[_-]?bench)/i;

  const candidates = [];
  const walk = (dir, depth) => {
    if (depth > 3 || candidates.length >= 60) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      const full = path.join(dir, ent.name);
      const rel = path.relative(localPath, full).replace(/\\/g, "/");
      if (ent.isDirectory()) {
        if (SKIP_SCAN_DIRS.has(ent.name)) continue;
        // Skip historical version subdirs inside benchmarks/ when parent already holds the primary suite
        if (/^(?:benchmarks?|benches|perf)\/.+\/(?:v\d+|old|legacy|archive|tests|rl_tuner)$/i.test(rel)) {
          filteredOutCount += 1;
          continue;
        }
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        const isBenchDir = /^(?:benchmarks?|benches|perf)\//i.test(rel);
        const isBenchFile = /(?:\.bench|_bench|benchmark)\.[^.]+$/i.test(ent.name) || /Bench\.cs$|BenchmarkMain\.swift$/i.test(ent.name);
        if (!isBenchDir && !isBenchFile) continue;

        const ext = path.extname(ent.name).toLowerCase();
        if (!RUNNABLE_EXTS.has(ext)) {
          filteredOutCount += 1;
          continue;
        }
        if (NON_ENTRYPOINT_NAME_RE.test(ent.name) || NON_ENTRYPOINT_SUFFIX_RE.test(ent.name)) {
          filteredOutCount += 1;
          continue;
        }
        // Inside a benchmark dir, require the filename itself to look like a runnable benchmark entry point
        if (
          isBenchDir &&
          !isBenchFile &&
          !PRIMARY_RUNNER_NAME_RE.test(ent.name) &&
          !/bench|perf|load|soak|latency|throughput/i.test(ent.name)
        ) {
          filteredOutCount += 1;
          continue;
        }

        const dirName = path.dirname(rel);
        const isPrimaryRunner = PRIMARY_RUNNER_NAME_RE.test(ent.name) || /run[_-]?bench/i.test(ent.name);
        let cmd = rel;
        let fw = "Script";
        if ([".js", ".mjs", ".cjs"].includes(ext)) {
          cmd = `node ${rel}`;
          fw = "Node.js";
        } else if (ext === ".ts" || ext === ".tsx") {
          cmd = `npx tsx ${rel}`;
          fw = "TypeScript";
        } else if (ext === ".py") {
          cmd = `python3 ${rel}`;
          fw = "Python";
        } else if (ext === ".go") {
          cmd = "go test -bench=. ./...";
          fw = "Go testing.B";
        } else if (ext === ".rs") {
          cmd = "cargo bench";
          fw = "Rust";
        } else if (ext === ".swift") {
          cmd = "swift test --filter Benchmark";
          fw = "Swift";
        } else if (ext === ".cs") {
          cmd = dirName && dirName !== "." ? `dotnet run --project ${dirName} -c Release` : "dotnet run -c Release";
          fw = ".NET";
        } else if (ext === ".sh") {
          cmd = `bash ${rel}`;
          fw = "Shell";
        }

        const score = (isPrimaryRunner ? 90 : 72) + (isBenchDir ? 8 : 0) - depth * 3;
        candidates.push({
          full,
          rel,
          dirName,
          cmd,
          fw,
          priority: isPrimaryRunner ? "primary" : "secondary",
          score,
        });
      }
    }
  };
  walk(localPath, 0);

  candidates.sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel));
  for (const c of candidates) {
    // Keep at most 1 primary entrypoint per dedicated benchmark suite folder to prevent version/helper spam
    const suiteDirKey = c.dirName.toLowerCase();
    if (/^(?:benchmarks?|benches|perf)\/[^/]+/i.test(c.dirName)) {
      if (seenSuiteDirs.has(suiteDirKey)) {
        filteredOutCount += 1;
        continue;
      }
      seenSuiteDirs.add(suiteDirKey);
    }
    const snippet = readSnippetSafe(c.full, 4096);
    const siblingReadmePath = path.join(path.dirname(c.full), "README.md");
    const siblingReadme =
      c.dirName !== "." && isFile(siblingReadmePath) ? readSnippetSafe(siblingReadmePath, 2048) : "";
    const baseItem = {
      label: c.rel,
      kind: "file",
      path: c.rel,
      command: c.cmd,
      framework: c.fw,
      priority: c.priority,
      score: c.score,
    };
    const explained = explainDetectedBenchmarkPlainEnglish(baseItem, snippet, siblingReadme);
    pushItem({ ...baseItem, ...explained });
  }

  found.sort((a, b) => (b.score || 0) - (a.score || 0));
  const curated = found.slice(0, 8).map(({ score: _score, ...rest }, idx) => ({
    ...rest,
    recommended: idx < 3 && rest.priority === "primary",
  }));
  const excessSkipped = Math.max(0, found.length - curated.length);
  const totalFiltered = filteredOutCount + excessSkipped;
  const selectionGuidance =
    curated.length === 0
      ? "No runnable benchmarks were found in this repo — the Recommended Unified Benchmark Package below will build one automatically."
      : curated.length > 3
        ? `Showing the top ${curated.length} runnable benchmarks (${totalFiltered > 0 ? `filtered out ${totalFiltered} helper, doc, and report files` : "curated for clean signal"}). Running 1 unified benchmark package is faster and more reliable than checking many separate scripts.`
        : totalFiltered > 0
          ? `Found ${curated.length} runnable benchmark${curated.length === 1 ? "" : "s"} (automatically filtered out ${totalFiltered} helper, doc, and report file${totalFiltered === 1 ? "" : "s"}).`
          : `Found ${curated.length} runnable benchmark${curated.length === 1 ? "" : "s"} in your repo — use the Recommended Unified Package, pick specific existing ones, or mix and match.`;

  return {
    items: curated,
    filteredOutCount: totalFiltered,
    selectionGuidance,
  };
}

function readFirstBytesSafe(filePath, maxBytes = 3072) {
  try {
    if (!isFile(filePath)) return "";
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(maxBytes);
      const n = fs.readSync(fd, buf, 0, maxBytes, 0);
      return buf.subarray(0, n).toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}

function inferAppDomainAndUserWaits(localPath, projState, detectedBenchmarks = []) {
  const platform = String(projState?.platform || "web").toLowerCase();
  const parts = [
    String(projState?.projectName || ""),
    ...(Array.isArray(projState?.frameworks) ? projState.frameworks : []),
    ...(Array.isArray(projState?.reasons) ? projState.reasons : []),
    ...(Array.isArray(detectedBenchmarks)
      ? detectedBenchmarks.map((d) => `${d.plainTitle || ""} ${d.label || ""} ${(d.metricHints || []).join(" ")}`)
      : []),
  ];

  // Fast read-only codebase signal inspection (README + manifest + shallow top-level/src/native names)
  if (localPath && isDir(localPath)) {
    for (const docName of ["README.md", "readme.md", "package.json", "Cargo.toml", "pyproject.toml", "Package.swift"]) {
      const snippet = readFirstBytesSafe(path.join(localPath, docName), 3072);
      if (snippet) parts.push(snippet);
    }
    try {
      const top = fs.readdirSync(localPath, { withFileTypes: true }).slice(0, 60);
      for (const ent of top) {
        if (ent.name.startsWith(".") || ent.name === "node_modules") continue;
        parts.push(ent.name);
        if (ent.isDirectory() && /^(?:src|app|apps|native|packages|Sources|cmd|lib)$/i.test(ent.name)) {
          try {
            const sub = fs.readdirSync(path.join(localPath, ent.name), { withFileTypes: true }).slice(0, 50);
            for (const s of sub) {
              parts.push(s.name);
              if (s.isDirectory() && !s.name.startsWith(".")) {
                try {
                  const sub2 = fs.readdirSync(path.join(localPath, ent.name, s.name), { withFileTypes: true }).slice(0, 40);
                  for (const s2 of sub2) parts.push(s2.name);
                } catch {
                  // ignore
                }
              }
            }
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
  }

  const corpus = parts.join(" ").toLowerCase();
  const countMatches = (re) => (corpus.match(re) || []).length;

  const scores = {
    "video-media": countMatches(/\b(?:video|playback|player|codec|ffmpeg|videotoolbox|avfoundation|prores|hevc|h\.?264|timeline|scrub|seek|cinema|audio|transcode|hdr|raw|color\s*grade|nle|frame\s*rate|fps|davinci|mpv)\b/g),
    "creative-design": countMatches(/\b(?:photo|image\s*editor|canvas|drawing|paint|vector|svg\s*editor|3d|cad|shader|blender|filter|retouch|upscal|pdf\s*editor|document\s*editor|figma|sketch|studio)\b/g),
    "ai-ml": countMatches(/\b(?:llm|inference|embedding|vector\s*db|rag|diffusion|whisper|pytorch|tensorflow|onnx|coreml|mlx|transformers|prompt|chat\s*completion|agentic|token\s*stream)\b/g),
    "web-saas": countMatches(/\b(?:next\.js|nextjs|react|vue|svelte|astro|nuxt|dashboard|saas|ecommerce|e-commerce|checkout|storefront|landing\s*page|browser|playwright|lighthouse|tailwind|html|web\s*app)\b/g),
    "cli-devtools": countMatches(/\b(?:cli|command[- ]line|compiler|bundler|linter|formatter|lsp|language\s*server|parser|static\s*analyzer|build\s*tool|terminal)\b/g),
    "backend-api": countMatches(/\b(?:express|fastify|hono|fastapi|flask|django|graphql|grpc|rest\s*api|microservice|postgres|mysql|redis|mongodb|firestore|bigquery|worker|queue|webhook|api\s*server)\b/g),
  };

  if (platform === "web") scores["web-saas"] += 3;
  if (platform === "backend") scores["backend-api"] += 3;

  const hasExport = /\b(?:export|render|transcode|encode|download\s*pdf|generate\s*report|compile|bundle)\b/.test(corpus);
  const hasSearch = /\b(?:search|filter|query|autocomplete|browse|grid|gallery|index)\b/.test(corpus);
  const hasCheckout = /\b(?:checkout|cart|stripe|billing|payment|order)\b/.test(corpus);
  const hasLoadingScreens = /(?:splash(?:screen|view)?|loading(?:screen|view|overlay|indicator|state|\.tsx|\.jsx)?|skeleton|shimmer|preloader|progress(?:overlay|view|ring)|activityindicator|suspense|init(?:screen|view))/i.test(corpus);

  let bestDomain = "general-app";
  let bestScore = 2;
  for (const [dom, sc] of Object.entries(scores)) {
    if (sc > bestScore) {
      bestScore = sc;
      bestDomain = dom;
    }
  }

  const labelMap = {
    "video-media": "Video & Media App",
    "creative-design": "Creative & Document App",
    "ai-ml": "AI / ML Application",
    "web-saas": hasCheckout ? "E-Commerce Web App" : "Web App / SaaS",
    "cli-devtools": "Developer Tool / CLI",
    "backend-api": "Backend API / Data Service",
    "general-app":
      platform === "macos" || platform === "windows"
        ? "Desktop App"
        : platform === "ios"
          ? "Mobile App"
          : "Software App",
  };

  return {
    appDomain: bestDomain,
    appDomainLabel: labelMap[bestDomain] || "Software App",
    hasExport,
    hasSearch,
    hasCheckout,
    hasLoadingScreens,
  };
}

function synthesizeRecommendedBenchmarkConcept(projState, criteria, detectedBenchmarks = [], localPath = "") {
  const projectName = String(projState?.projectName || "App").trim() || "App";
  const platform = String(projState?.platform || "web").toLowerCase();
  const frameworks = Array.isArray(projState?.frameworks) ? projState.frameworks : [];
  const goals = criteria?.goals || { performance: true, efficiency: false, cost: false };
  const detected = Array.isArray(detectedBenchmarks) ? detectedBenchmarks : [];
  const projectSlug = slugify(projectName) || "app";
  const packageSlug = `${projectSlug}-benchmark`;
  const domainInfo = inferAppDomainAndUserWaits(localPath, projState, detected);

  // Collect plain-English metric signals from detected benchmarks + active goals
  const detectedHints = [];
  for (const d of detected) {
    for (const h of d.metricHints || []) {
      if (!detectedHints.includes(h)) detectedHints.push(h);
    }
  }

  const tracks = [];
  const userWaitMoments = [];
  const combinedMetrics = [];
  const addMetric = (m) => {
    if (!combinedMetrics.includes(m)) combinedMetrics.push(m);
  };
  const addTrackWithWait = (title, summary, moment, trigger, doneWhen) => {
    const id = `T${tracks.length + 1}`;
    tracks.push({ id, title, summary, measurementBoundary: "end-to-end" });
    userWaitMoments.push({ moment, trigger, doneWhen, measurementBoundary: "end-to-end", trackId: id });
  };

  if (domainInfo.appDomain === "video-media") {
    addMetric("Click Open → Live Playback Wait");
    addMetric("Playback Smoothness & Seek Wait");
    addTrackWithWait(
      "Click Open → Live Playback Wait (Cold & Warm)",
      "Measures the full wait from opening a video file in the real shipping app until moving video frames and audio start playing on screen.",
      "Open File to Live Playback",
      "Launch or open a video file in the shipping app (cold & warm)",
      "Window displays advancing live frames (frame #2+) with active audio on screen"
    );
    addTrackWithWait(
      "Playback Smoothness & Interactive Seek Wait",
      "Measures real-time frame pacing, freeze/stutter count (>250 ms), and how long scrubbing or seeking takes to land cleanly.",
      "Active Playback & Seek/Scrub",
      "Play full-quality video and jump/seek across the timeline",
      "Target FPS sustained with zero >250 ms freezes and clean post-seek frames"
    );
    if (domainInfo.hasExport) {
      addMetric("Export / Render Wait");
      addTrackWithWait(
        "Export & Render Completion Wait",
        "Times how long exporting or rendering a test clip takes from clicking Export until the verified output file is ready on disk.",
        "Video Export to Disk",
        "Trigger a full-quality export/render job",
        "Complete output file written on disk passing lossless/visual parity"
      );
    }
    addTrackWithWait(
      "Lossless Visual, Color & Audio Parity",
      "Verifies rendered pixels, color accuracy, and active audio so no speedup can cut visual or playback quality.",
      "Rendered Output Quality Check",
      "Inspect rendered frames and audio output externally",
      "Exact lossless / colorimetric parity and active audio confirmed"
    );
  } else if (domainInfo.appDomain === "creative-design") {
    addMetric("Open File → Interactive Canvas Wait");
    addMetric("Edit / Filter Response Wait");
    addTrackWithWait(
      "Open Large File → Ready Canvas (Cold & Warm)",
      "Measures the full wait from opening a large project or image in the shipping app until it is painted and ready to edit.",
      "Open File to Ready Workspace",
      "Launch or open a large project/file in the shipping app (cold & warm)",
      "Full canvas/document painted on screen and responsive to input"
    );
    addTrackWithWait(
      "Interactive Edit, Zoom & Filter Wait",
      "Measures how quickly the app updates the screen after an edit, filter, pan/zoom, or view switch.",
      "Apply Edit / Navigate View",
      "Trigger common edits, filters, or viewport navigation in the live UI",
      "Updated high-resolution result visibly rendered without stutters"
    );
    if (domainInfo.hasExport) {
      addMetric("Save / Export Wait");
      addTrackWithWait(
        "Save & Export Completion Wait",
        "Times saving or exporting a large file from user click until the verified output file is flushed to disk.",
        "Save / Export to Disk",
        "Trigger save or export from the app",
        "Complete verified output file written on disk with zero quality loss"
      );
    }
    addTrackWithWait(
      "Lossless Visual & Output Parity",
      "Checks rendered pixels and exported files against untouched baselines so quality stays 100% intact.",
      "Visual & File Output Parity",
      "Compare rendered and exported output against untouched baseline",
      "Zero visual degradation or artifact drift"
    );
  } else if (domainInfo.appDomain === "web-saas") {
    addMetric("Page Load → Usable Screen Wait");
    addMetric("Click, Search & Action Wait");
    addTrackWithWait(
      "Page Load → Usable Screen Wait (Cold & Warm)",
      "Measures the full wait in a real browser from navigating to key pages until real content paints and controls respond.",
      "Open Page to Usable Screen",
      "Navigate to key routes in a real browser (cold & warm cache)",
      "Real data painted (not loading spinners) and page ready for clicks"
    );
    addTrackWithWait(
      domainInfo.hasCheckout
        ? "Search, Cart & Checkout Action Wait"
        : domainInfo.hasSearch
          ? "Search, Filter & Navigation Action Wait"
          : "Interactive Click & Form Action Wait",
      "Measures end-to-end user wait from typing, filtering, switching views, or submitting a form until real results render.",
      "Interactive User Action to Result",
      "Execute real browser clicks, searches, filters, or form submissions",
      "Updated UI and backend response fully rendered without errors"
    );
    addTrackWithWait(
      "Visual & Functional Parity Guard",
      "Verifies rendered pages, UI layout, and API data match untouched baselines with zero broken screens.",
      "Live UI & Data Parity",
      "Verify live rendered screens and API payloads against baseline",
      "Zero layout breakage or missing/altered data"
    );
  } else if (domainInfo.appDomain === "ai-ml") {
    addMetric("Cold Load → Ready Wait");
    addMetric("Prompt → First Token & Full Reply Wait");
    addTrackWithWait(
      "Cold Model / App Startup Wait",
      "Measures the full wait from starting the app or loading models until it is ready to accept the first real request.",
      "Startup to Ready State",
      "Cold-start the shipping app or model service",
      "Ready to serve the first real user request"
    );
    addTrackWithWait(
      "User Input → First Visible Output & Full Completion",
      "Measures both time-to-first-output and total wait until a complete, verified answer or generated artifact finishes.",
      "Prompt / Job to Complete Output",
      "Submit deterministic realistic user inputs through the real interface",
      "First output streams promptly and full verified response completes"
    );
    addTrackWithWait(
      "Output Quality & Accuracy Parity",
      "Verifies output quality, schema validity, and accuracy stay equal or better than baseline.",
      "Output Quality Verification",
      "Validate generated outputs against baseline accuracy/schema checks",
      "Zero quality or accuracy degradation"
    );
  } else if (domainInfo.appDomain === "cli-devtools") {
    addMetric("Cold Command Startup Wait");
    addMetric("Full & Incremental Run Wait");
    addTrackWithWait(
      "Cold Command Launch → Ready / First Output",
      "Measures how long the real shipping CLI or tool takes to start and produce its first response from a cold launch.",
      "Cold CLI Startup",
      "Invoke the real shipping binary from a fresh process",
      "First actionable output or ready state reached"
    );
    addTrackWithWait(
      "Full & Incremental Workload Completion Wait",
      "Times the full end-to-end wait for scanning, indexing, building, or processing a deterministic test project.",
      "End-to-End Task Completion",
      "Run the primary CLI command on a fixed deterministic repo/workload",
      "Process exits 0 with all output files written and verified"
    );
    addTrackWithWait(
      "Exact Output & Exit-Code Parity",
      "Verifies stdout, exit codes, and generated artifacts match untouched baselines exactly.",
      "Exact Output Parity",
      "Diff generated outputs and exit codes against baseline",
      "Byte-exact or schema-exact match with zero regressions"
    );
  } else if (domainInfo.appDomain === "backend-api") {
    addMetric("Cold Service Boot Wait");
    addMetric("End-to-End Request Wait (p50/p95)");
    addTrackWithWait(
      "Cold Server Boot → First Healthy Response",
      "Measures how long the real service takes to boot from scratch and answer its first real request.",
      "Cold Service Startup",
      "Start the real server/worker process from cold state",
      "First real endpoint returns a valid 200 response"
    );
    addTrackWithWait(
      "End-to-End Request & Heavy Query Wait (p50/p95)",
      "Measures typical and worst-case response wait over real HTTP/RPC calls under realistic concurrency.",
      "Live API / Query Round-Trip",
      "Send concurrent deterministic requests to the running server",
      "Complete verified responses returned within tail-latency budget"
    );
    addTrackWithWait(
      "Exact Response & Data Parity",
      "Verifies response payloads, status codes, and side effects stay 100% faithful to baseline.",
      "Response & Schema Parity",
      "Compare response schemas and deterministic values against baseline",
      "Zero altered results or dropped records"
    );
  } else {
    addMetric("Launch & Open Content Wait");
    addMetric("Primary Interaction Wait");
    addTrackWithWait(
      "App Launch & Open Content Wait (Cold & Warm)",
      "Measures the full wait from launching the shipping app or opening content until it is ready on screen.",
      "Launch & Open to Ready",
      "Launch the real shipping app and open primary content (cold & warm)",
      "Real content rendered on screen and ready for user input"
    );
    addTrackWithWait(
      "Core User Action & Responsiveness Wait",
      "Measures end-to-end wait for the app's main user interactions and screen transitions.",
      "Primary User Action Wait",
      "Perform core user actions in the live app",
      "Visible completed result with zero freezes >250 ms"
    );
    addTrackWithWait(
      "Lossless Visual & Functional Parity",
      "Verifies rendered UI and output accuracy stay 100% intact with zero regressions.",
      "Visual & Functional Parity",
      "Compare live outputs against untouched baseline",
      "Zero visual or functional regressions"
    );
  }

  for (const h of detectedHints.slice(0, 2)) addMetric(h);
  if (
    domainInfo.hasLoadingScreens &&
    (platform === "web" || platform === "macos" || platform === "windows" || platform === "ios") &&
    !userWaitMoments.some((m) => /loading screen/i.test(m.moment))
  ) {
    addMetric("Loading Screen → Usable Content Wait");
    addTrackWithWait(
      "Loading Screen & View-Transition Wait",
      "Times every non-trivial splash screen, loading overlay, or skeleton state from user trigger until the loading UI clears and real interactive content is painted.",
      "Loading Screen to Usable Content",
      "Trigger app startup, workspace load, or view transitions that show a loading screen",
      "Loading/splash screen completely cleared and real interactive content visibly painted"
    );
  }
  if (goals.efficiency) {
    addMetric("Sustained Memory, CPU & Battery Efficiency");
    addTrackWithWait(
      "Sustained Use, Memory-Leak & Energy Stability",
      "Measures memory growth, processor/battery draw, and freeze stability during sustained real-world use.",
      "Sustained Session Stability",
      "Run continuous realistic usage for 30–60s",
      "Steady speed, bounded memory slope, and lower resource/battery delta"
    );
  }
  if (goals.cost) {
    addMetric("Cloud & Metered API Cost per Flow");
    addTrackWithWait(
      "Cloud & Metered API Cost Efficiency",
      "Counts external API calls, database reads, tokens, and egress bytes per user action to prove real bill savings.",
      "Metered Cloud Usage per User Flow",
      "Run full end-to-end user journeys while metering external calls",
      "Lower metered cloud/API cost with identical output quality"
    );
  }
  addMetric("Lossless Output Quality Parity");

  const goalPhraseParts = [];
  if (goals.performance) goalPhraseParts.push("speed");
  if (goals.efficiency) goalPhraseParts.push("resource efficiency");
  if (goals.cost) goalPhraseParts.push("cloud/API cost savings");
  const goalPhrase =
    goalPhraseParts.length === 0
      ? "real-world speed"
      : goalPhraseParts.length === 1
        ? goalPhraseParts[0]
        : goalPhraseParts.length === 2
          ? `${goalPhraseParts[0]} and ${goalPhraseParts[1]}`
          : `${goalPhraseParts.slice(0, -1).join(", ")}, and ${goalPhraseParts[goalPhraseParts.length - 1]}`;

  const platformObserveDesc =
    platform === "macos" || platform === "windows" || platform === "ios"
      ? "Launches the real shipping app from the outside — timing every major user wait from trigger to visible on-screen completion across 4+ warm and cold runs."
      : platform === "web"
        ? "Drives your real web app in a browser and over real HTTP — timing every user wait from navigation or click to rendered results across 4+ runs."
        : "Runs your real shipping binary or live service from the outside — timing every user wait from invocation or request to verified completion across 4+ runs.";

  const absorbsLabels = detected.map((d) => d.plainTitle || d.label).slice(0, 6);
  const keyWaitsPhrase = userWaitMoments
    .slice(0, 2)
    .map((m) => m.moment)
    .join(" and ");
  const whatItTests =
    detected.length > 0
      ? `Studies ${projectName} as a ${domainInfo.appDomainLabel} and tests every non-trivial user wait (${keyWaitsPhrase}) plus your ${goalPhrase} goals — unifying signals from ${detected.length === 1 ? `your "${absorbsLabels[0]}" benchmark` : `your ${detected.length} detected benchmarks`}.`
      : `Studies ${projectName} as a ${domainInfo.appDomainLabel} and tests every non-trivial user wait (${keyWaitsPhrase}) aligned with your ${goalPhrase} goals.`;

  const bullets = [
    `What it tests: ${whatItTests}`,
    `How it tests: ${platformObserveDesc}`,
    "No fake shortcuts: Measures real end-to-end user waits (not internal library micro-timers alone) and verifies 100% lossless output quality on every run.",
    "Shareable by design: Zero large binaries or private data, built-in confidence-interval stats, and ready to publish to GitHub when you finish.",
  ];

  const stackHint = frameworks.length > 0 ? ` (${frameworks.slice(0, 2).join(" / ")})` : "";
  return {
    id: `unified-${projectSlug}`,
    name: `${projectName} Unified Benchmark Suite`,
    packageSlug,
    appDomain: domainInfo.appDomain,
    appDomainLabel: domainInfo.appDomainLabel,
    tagline: `Tailored for a ${domainInfo.appDomainLabel}${stackHint} — benchmarks every non-trivial moment that makes the user wait (${combinedMetrics.slice(0, 3).join(", ")}).`,
    whatItTests,
    howItTests: platformObserveDesc,
    bullets,
    combinedMetrics: combinedMetrics.slice(0, 6),
    tracks: tracks.slice(0, 5),
    userWaitMoments: userWaitMoments.slice(0, 6),
    absorbsDetectedCount: detected.length,
    absorbsDetectedLabels: absorbsLabels,
    bestPractices: [
      "Real end-to-end user waits",
      "Shipping-app black-box boundary",
      "Host calibration",
      "4+ warm & cold trials",
      "Lossless quality guard",
      "GitHub-ready package",
    ],
    publishableReady: true,
  };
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
  writeBytesAtomic(filePath, png);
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
    fs.mkdirSync(path.resolve(dataDir), { recursive: true });
    this.pluginRoot = canonicalPath(pluginRoot);
    this.dataDir = canonicalPath(dataDir);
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
    this.demoDir = path.join(this.dataDir, "demo");
    this.optDemoDir = path.join(this.demoDir, "kestrel-studio-opt");

    // Error Checker storage & cache
    this.ecRegistryFile = path.join(this.dataDir, "error-checker", "sessions.json");
    this.ecDemoRoot = path.join(this.demoDir, "kestrel-studio-qa");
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
    const normLocal = next.localPath ? canonicalPath(next.localPath) : "";
    const key = normLocal || next.githubUrl;
    const prev = this.readRecentProjects();
    const updated = [
      {
        projectName: next.projectName || path.basename(key),
        sourceType: next.sourceType || (normLocal ? "folder" : "github"),
        localPath: normLocal,
        githubUrl: next.githubUrl || "",
        githubSlug: next.githubSlug || "",
        platform: VALID_PLATFORM_IDS.has(next.platform) ? next.platform : "web",
        updatedAt: utcNow(),
      },
      ...prev.filter((r) => {
        if (normLocal && r.localPath) return !sameCanonicalPath(r.localPath, normLocal);
        return (r.localPath || r.githubUrl) !== key;
      }),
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
        contextMapSummary: null,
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
      contextMapSummary: raw.contextMapSummary || null,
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

    if (recent.length > 0) {
      const topScope = recent[0].localPath || recent[0].githubSlug || recent[0].githubUrl || "";
      if (topScope) {
        const topScoped = readJson(path.join(this.projectDirForScope(topScope), "project.json"), null);
        if (topScoped) return this._normalizeProjectRecord(topScoped, recent);
      }
    }
    const raw = readJson(this.projectFile, null);
    if (raw) return this._normalizeProjectRecord(raw, recent);
    return this._normalizeProjectRecord(null, recent);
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
    } else if (updateLastActive) {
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
      const resolvedFolder = canonicalPath(String(folderPath).trim());
      const existing = this.readProjectState(resolvedFolder);
      const isVerifiedDemo = Boolean(
        existing.sourceType === "demo" &&
          existing.localPath &&
          sameCanonicalPath(existing.localPath, this.ecDemoRoot) &&
          sameCanonicalPath(resolvedFolder, this.ecDemoRoot)
      );
      if (isVerifiedDemo) {
        if (preserveConfirmed) {
          return existing;
        }
        return this.saveProjectState(
          {
            ...existing,
            confirmed: Boolean(autoConfirm),
            confirmedAt: autoConfirm ? existing.confirmedAt || utcNow() : null,
          },
          { addToRecent: false, updateLastActive: true }
        );
      }
      const sameExisting = Boolean(existing.localPath && sameCanonicalPath(existing.localPath, resolvedFolder));
      if (preserveConfirmed && sameExisting && existing.confirmed) {
        if (!this.readContextMapSummary(resolvedFolder)) {
          this._tryRefreshContextMap(existing, resolvedFolder);
        }
        return existing;
      }
      const info = inspectLocalFolder(resolvedFolder);
      const sameProject = Boolean(existing.localPath && sameCanonicalPath(existing.localPath, info.localPath));
      const nextConfirmed = Boolean(autoConfirm || (sameProject && preserveConfirmed && existing.confirmed));
      const saved = this.saveProjectState(
        {
          ...info,
          localPath: canonicalPath(info.localPath),
          confirmed: nextConfirmed,
          confirmedAt: nextConfirmed ? existing.confirmedAt || utcNow() : null,
        },
        { addToRecent: true, updateLastActive: true }
      );
      this._tryRefreshContextMap(saved, saved.localPath);
      return saved;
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
      if (preserveConfirmed && sameProject && existing.confirmed) {
        if (existing.localPath && !this.readContextMapSummary(existing.localPath)) {
          this._tryRefreshContextMap(existing, existing.localPath);
        }
        return existing;
      }
      const nextConfirmed = Boolean(autoConfirm || (sameProject && preserveConfirmed && existing.confirmed));
      const saved = this.saveProjectState(
        {
          ...info,
          localPath: info.localPath ? canonicalPath(info.localPath) : "",
          confirmed: nextConfirmed,
          confirmedAt: nextConfirmed ? existing.confirmedAt || utcNow() : null,
        },
        { addToRecent: true, updateLastActive: true }
      );
      if (saved.localPath) this._tryRefreshContextMap(saved, saved.localPath);
      return saved;
    }

    // 3. Attached MCP conversation workspace root ALWAYS takes precedence over some OTHER thread's global project.json!
    const validRoots = (attachedRoots || []).filter((r) => isDir(r));
    if (validRoots.length > 0) {
      const primaryRoot = canonicalPath(validRoots[0]);
      const existingForRoot = this.readProjectState(primaryRoot);
      const sameProject = Boolean(
        existingForRoot.localPath && sameCanonicalPath(existingForRoot.localPath, primaryRoot)
      );
      if (preserveConfirmed && sameProject && existingForRoot.confirmed) {
        if (!this.readContextMapSummary(primaryRoot)) {
          this._tryRefreshContextMap(existingForRoot, primaryRoot);
        }
        return existingForRoot;
      }
      const info = inspectLocalFolder(primaryRoot);
      const nextConfirmed = Boolean(autoConfirm || (sameProject && existingForRoot.confirmed));
      const saved = this.saveProjectState(
        {
          ...info,
          localPath: canonicalPath(info.localPath),
          confirmed: nextConfirmed,
          confirmedAt: nextConfirmed ? existingForRoot.confirmedAt || utcNow() : null,
        },
        { addToRecent: true, updateLastActive: true }
      );
      this._tryRefreshContextMap(saved, saved.localPath);
      return saved;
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
    const cleanLocal = localPath && String(localPath).trim() ? canonicalPath(String(localPath).trim()) : "";
    const targetScope = cleanLocal || (parsedGh ? parsedGh.slug || parsedGh.url : "") || "";
    const prev = targetScope ? this.readProjectState(targetScope) : this.readProjectState();
    const resolvedPlatform = VALID_PLATFORM_IDS.has(platform) ? platform : prev.platform || "web";
    // Demo records are created strictly by seedFullSuiteDemo(); coerce/ignore any external sourceType: "demo",
    // while preserving an existing verified demo project strictly on ecDemoRoot across Reset -> Confirm.
    const rawSource = typeof sourceType === "string" ? sourceType.trim().toLowerCase() : "";
    const isVerifiedDemo = Boolean(
      prev.sourceType === "demo" && cleanLocal && sameCanonicalPath(cleanLocal, this.ecDemoRoot)
    );
    const sanitizedSource =
      rawSource === "github"
        ? "github"
        : rawSource === "folder" || rawSource === "local"
          ? "folder"
          : "";
    const prevNonDemoSource = prev.sourceType === "github" || prev.sourceType === "folder" ? prev.sourceType : "";
    const resolvedSource =
      isVerifiedDemo && rawSource !== "github"
        ? "demo"
        : sanitizedSource || (cleanLocal ? "folder" : parsedGh ? "github" : prevNonDemoSource || "folder");
    const cleanName =
      String(projectName || "").trim() ||
      prev.projectName ||
      (parsedGh ? parsedGh.repo : cleanLocal ? path.basename(cleanLocal) : "Untitled Project");

    if (!cleanLocal && !parsedGh) {
      throw new Error("Please select a local project folder or paste a GitHub repository URL before confirming.");
    }

    const saved = this.saveProjectState(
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
    if (cleanLocal && isDir(cleanLocal)) {
      this._tryRefreshContextMap(saved, cleanLocal);
    }
    return saved;
  }

  // --------------------------------------------------------------------------
  // 1B. SHARED CONCISE REPO CONTEXT MAP (Strictly Per-Project, Never Global!)
  // --------------------------------------------------------------------------
  readContextMapSummary(projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    if (!effScope) return null;
    const scopedDir = this.projectDirForScope(effScope);
    const mapPath = path.join(scopedDir, "context-map.md");
    if (!isFile(mapPath)) return null;
    const metaPath = path.join(scopedDir, "context-map.meta.json");
    const meta = readJson(metaPath, null);
    if (meta && typeof meta.lineCount === "number" && meta.generatedAt) {
      return {
        path: mapPath,
        lineCount: meta.lineCount,
        generatedAt: String(meta.generatedAt),
      };
    }
    try {
      const text = fs.readFileSync(mapPath, "utf8");
      const st = fs.statSync(mapPath);
      const lineCount = text.endsWith("\n") ? text.slice(0, -1).split("\n").length : text.split("\n").length;
      return {
        path: mapPath,
        lineCount,
        generatedAt: new Date(st.mtimeMs).toISOString().replace(/\.\d{3}Z$/, "Z"),
      };
    } catch {
      return null;
    }
  }

  _generateAndSaveContextMap(projState, effScope, { force = false } = {}) {
    const scopedDir = this.projectDirForScope(effScope);
    const mapPath = path.join(scopedDir, "context-map.md");
    const metaPath = path.join(scopedDir, "context-map.meta.json");

    if (!force && isFile(mapPath) && isFile(metaPath)) {
      const meta = readJson(metaPath, null);
      if (meta && typeof meta.lineCount === "number" && meta.generatedAt) {
        try {
          const markdown = fs.readFileSync(mapPath, "utf8");
          return {
            path: mapPath,
            markdown,
            lineCount: meta.lineCount,
            bytes: meta.bytes ?? Buffer.byteLength(markdown, "utf8"),
            generatedAt: meta.generatedAt,
            commands: meta.commands || { build: [], test: [], lint: [], dev: [], other: [] },
            topDirs: Array.isArray(meta.topDirs) ? meta.topDirs : [],
            cached: true,
          };
        } catch {
          // regenerate below
        }
      }
    }

    const localDir =
      projState?.localPath && isDir(projState.localPath)
        ? projState.localPath
        : isDir(effScope)
          ? effScope
          : "";

    let generated;
    if (localDir) {
      const savedCloud = this.optReadCloudBaselines(effScope);
      generated = generateRepoContextMap(localDir, {
        projectState: projState,
        cloudProviders: savedCloud.providers.length > 0 ? savedCloud.providers : null,
      });
    } else {
      const generatedAt = utcNow();
      const name = redactPotentialSecrets(projState?.projectName || effScope || "Project", 80);
      const platform = redactPotentialSecrets(projState?.platformLabel || projState?.platform || "Unknown", 40);
      const lines = [
        `# Repo Context Map — ${name}`,
        "",
        "## Identity",
        `- **Source:** ${redactPotentialSecrets(projState?.githubUrl || effScope || "Remote", 160)}`,
        `- **Platform:** ${platform}`,
        ...(Array.isArray(projState?.frameworks) && projState.frameworks.length > 0
          ? [`- **Stack / Frameworks:** ${projState.frameworks.slice(0, 12).join(", ")}`]
          : []),
        `- **Generated:** ${generatedAt}`,
        "",
        "_Attach a local clone of this repository to populate directory counts, commands, and entrypoints._",
      ];
      const markdown = lines.join("\n") + "\n";
      generated = {
        markdown,
        lineCount: lines.length,
        bytes: Buffer.byteLength(markdown, "utf8"),
        generatedAt,
        commands: { build: [], test: [], lint: [], dev: [], other: [] },
        topDirs: [],
      };
    }

    writeTextAtomic(mapPath, generated.markdown);
    writeJsonAtomic(metaPath, {
      path: mapPath,
      lineCount: generated.lineCount,
      bytes: generated.bytes,
      generatedAt: generated.generatedAt,
      commands: generated.commands,
      topDirs: generated.topDirs,
    });

    return {
      path: mapPath,
      ...generated,
      cached: false,
    };
  }

  _tryRefreshContextMap(projState, effScope) {
    try {
      if (!effScope) return null;
      const localDir =
        projState?.localPath && isDir(projState.localPath)
          ? projState.localPath
          : isDir(effScope)
            ? effScope
            : "";
      if (!localDir) return null;
      return this._generateAndSaveContextMap(projState, effScope, { force: true });
    } catch {
      return null;
    }
  }

  bsGetContextMap({ projectScope = null, refresh = false } = {}) {
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    if (!effScope) {
      throw new Error("Active project scope is required to generate or read a repo context map.");
    }
    const projState = this.readProjectState(effScope);
    return this._generateAndSaveContextMap(projState, effScope, { force: Boolean(refresh) });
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
    const effScope = cleanScope || this._resolveEffectiveProjectScope(null);
    let raw = null;
    if (effScope) {
      const scopeKey = this.projectScopeKey(effScope);
      raw = readJson(path.join(this.projectDirForScope(effScope), "workflow.json"), null);
      if (!raw) {
        // Legacy global workflow.json fallback ONLY if its projectKey strictly matches scopeKey
        // (or is a true pre-upgrade file with no projectKey whose legacy project.json matches scopeKey)
        const legacyWf = readJson(this.workflowFile, null);
        if (legacyWf) {
          if (legacyWf.projectKey) {
            if (legacyWf.projectKey === scopeKey) raw = legacyWf;
          } else {
            const legacyProj = readJson(this.projectFile, null);
            const legacyScope =
              legacyProj?.localPath || legacyProj?.githubSlug || legacyProj?.githubUrl || legacyProj?.projectName || "";
            if (legacyScope && this.projectScopeKey(legacyScope) === scopeKey) {
              raw = legacyWf;
            }
          }
        }
      }
    } else {
      const legacyWf = readJson(this.workflowFile, null);
      if (legacyWf && !legacyWf.projectKey) {
        raw = legacyWf;
      }
    }

    const defaults = defaultWorkflowState();
    const projForWorkflow = this.readProjectState(cleanScope || null);
    const isWebProject = projForWorkflow.platform === "web";
    const tools = {
      featureBuilder: raw?.tools?.featureBuilder !== undefined ? Boolean(raw.tools.featureBuilder) : defaults.tools.featureBuilder,
      optimizer: raw?.tools?.optimizer !== undefined ? Boolean(raw.tools.optimizer) : defaults.tools.optimizer,
      errorChecker: raw?.tools?.errorChecker !== undefined ? Boolean(raw.tools.errorChecker) : defaults.tools.errorChecker,
      securityAudit: isWebProject && raw?.tools?.securityAudit !== undefined ? Boolean(raw.tools.securityAudit) : false,
    };
    const order = [];
    if (tools.featureBuilder) order.push("feature-builder");
    if (tools.optimizer) order.push("optimizer");
    if (tools.errorChecker) order.push("error-checker");
    if (isWebProject && tools.securityAudit) order.push("security-audit");

    const rawActiveStage = raw?.activeStage || order[0] || "feature-builder";
    const activeStage = !isWebProject && rawActiveStage === "security-audit" ? order[0] || "feature-builder" : rawActiveStage;
    const rawStageStatus = raw?.stageStatus && typeof raw.stageStatus === "object" ? raw.stageStatus : {};
    const stageStatus = {
      ...defaults.stageStatus,
      ...rawStageStatus,
      "security-audit": isWebProject
        ? rawStageStatus["security-audit"] || (tools.securityAudit ? "idle" : "disabled")
        : "disabled",
    };

    return {
      ...defaults,
      confirmed: Boolean(raw?.confirmed),
      confirmedAt: raw?.confirmedAt || null,
      tools,
      order,
      optimizerScope: raw?.optimizerScope === "entire-app" ? "entire-app" : "task-area",
      errorCheckerScope: raw?.errorCheckerScope === "entire-app" ? "entire-app" : "task-area",
      errorCheckerMode: ["loop", "check", "baseline"].includes(raw?.errorCheckerMode)
        ? raw.errorCheckerMode
        : "loop",
      errorCheckerMaxRounds: clampErrorCheckerMaxRounds(raw?.errorCheckerMaxRounds, defaults.errorCheckerMaxRounds),
      securityAuditScope: VALID_SEC_AUDIT_SCOPES.has(raw?.securityAuditScope)
        ? raw.securityAuditScope
        : defaults.securityAuditScope,
      securityAuditUrl: isWebProject ? String(raw?.securityAuditUrl || "").trim() : "",
      taskBrief: String(raw?.taskBrief || ""),
      customFocusArea: String(raw?.customFocusArea || ""),
      branchStrategy: ["new", "current", "existing"].includes(raw?.branchStrategy) ? raw.branchStrategy : "new",
      targetBranch: String(raw?.targetBranch || ""),
      currentBranch: String(raw?.currentBranch || ""),
      orchestrationMode: ["swarm-teamwork", "swarm", "teamwork", "single"].includes(raw?.orchestrationMode)
        ? raw.orchestrationMode
        : "swarm-teamwork",
      assessmentDecision: raw?.assessmentDecision === "reuse" || raw?.assessmentDecision === "fresh" ? raw.assessmentDecision : null,
      activeStage,
      stageStatus,
      updatedAt: raw?.updatedAt || null,
    };
  }

  saveWorkflowState(next, projectScope = null) {
    const prev = this.readWorkflowState(projectScope);
    const projForWorkflow = this.readProjectState(projectScope || null);
    const isWebProject = projForWorkflow.platform === "web";
    const tools = {
      featureBuilder: Boolean(next.tools?.featureBuilder ?? prev.tools.featureBuilder),
      optimizer: Boolean(next.tools?.optimizer ?? prev.tools.optimizer),
      errorChecker: Boolean(next.tools?.errorChecker ?? prev.tools.errorChecker),
      securityAudit: isWebProject ? Boolean(next.tools?.securityAudit ?? prev.tools.securityAudit) : false,
    };
    const order = [];
    if (tools.featureBuilder) order.push("feature-builder");
    if (tools.optimizer) order.push("optimizer");
    if (tools.errorChecker) order.push("error-checker");
    if (isWebProject && tools.securityAudit) order.push("security-audit");

    const effScope =
      projectScope && String(projectScope).trim()
        ? String(projectScope).trim()
        : (() => {
            const p = this.readProjectState();
            return p.localPath || p.githubSlug || p.githubUrl || p.projectName || "";
          })();
    const nextSecScope = next.securityAuditScope ?? prev.securityAuditScope;
    const nextSecUrl =
      next.securityAuditUrl !== undefined ? String(next.securityAuditUrl || "").trim() : prev.securityAuditUrl || "";
    const nextActiveStage = next.activeStage ?? prev.activeStage;
    const nextStageStatus = {
      ...(prev.stageStatus || defaultWorkflowState().stageStatus),
      ...(next.stageStatus && typeof next.stageStatus === "object" ? next.stageStatus : {}),
      "security-audit": isWebProject
        ? next.stageStatus?.["security-audit"] ?? prev.stageStatus?.["security-audit"] ?? (tools.securityAudit ? "idle" : "disabled")
        : "disabled",
    };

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
      errorCheckerMaxRounds:
        next.errorCheckerMaxRounds !== undefined
          ? clampErrorCheckerMaxRounds(next.errorCheckerMaxRounds, prev.errorCheckerMaxRounds ?? 3)
          : clampErrorCheckerMaxRounds(prev.errorCheckerMaxRounds, 3),
      securityAuditScope: VALID_SEC_AUDIT_SCOPES.has(nextSecScope) ? nextSecScope : "repo-only",
      securityAuditUrl: isWebProject ? nextSecUrl : "",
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
      activeStage: !isWebProject && nextActiveStage === "security-audit" ? order[0] || "feature-builder" : nextActiveStage,
      stageStatus: nextStageStatus,
      updatedAt: utcNow(),
    };
    const scopedFile = this._workflowFileForScope(projectScope);
    writeJsonAtomic(scopedFile, merged);
    return merged;
  }

  confirmWorkflow({
    featureBuilder,
    optimizer,
    errorChecker,
    securityAudit,
    optimizerScope,
    errorCheckerScope,
    errorCheckerMode,
    errorCheckerMaxRounds,
    securityAuditScope,
    securityAuditUrl,
    taskBrief,
    customFocusArea,
    branchStrategy,
    targetBranch,
    orchestrationMode,
    assessmentDecision,
    projectPath,
  }) {
    const proj = this.readProjectState(projectPath || null);
    const isWebProject = proj.platform === "web";
    const secRequested = Boolean(securityAudit);
    const tools = {
      featureBuilder: Boolean(featureBuilder),
      optimizer: Boolean(optimizer),
      errorChecker: Boolean(errorChecker),
      securityAudit: isWebProject && secRequested,
    };
    if (!tools.featureBuilder && !tools.optimizer && !tools.errorChecker && !tools.securityAudit) {
      if (secRequested && !isWebProject) {
        throw new Error(
          `4. Security Audit is available exclusively for Web Apps (current platform: ${proj.platformLabel || proj.platform}). Select Feature Builder, Optimizer, or Error Checker instead.`
        );
      }
      throw new Error(
        isWebProject
          ? "Select at least one tool (Feature Builder, Optimizer, Error Checker, or Security Audit) to begin."
          : "Select at least one tool (Feature Builder, Optimizer, or Error Checker) to begin."
      );
    }
    const order = [];
    if (tools.featureBuilder) order.push("feature-builder");
    if (tools.optimizer) order.push("optimizer");
    if (tools.errorChecker) order.push("error-checker");
    if (isWebProject && tools.securityAudit) order.push("security-audit");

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

    const effSecScope = VALID_SEC_AUDIT_SCOPES.has(securityAuditScope) ? securityAuditScope : "repo-only";
    let cleanSecUrl = "";
    if (isWebProject && securityAuditUrl && String(securityAuditUrl).trim()) {
      cleanSecUrl = validateAuditUrl(String(securityAuditUrl).trim());
    }

    const scopeTarget = projectPath || proj.localPath || proj.githubSlug || proj.projectName || null;
    const liveGit = proj.localPath && proj.sourceType !== "demo" ? this.getLiveGitMetadata(proj.localPath) : null;
    const currentBranch = liveGit?.branch || proj.branch || "";
    const readOnlyOnly =
      !tools.featureBuilder &&
      !tools.optimizer &&
      ((tools.errorChecker && (errorCheckerMode || "loop") === "check") || (!tools.errorChecker && tools.securityAudit));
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
        errorCheckerMaxRounds: clampErrorCheckerMaxRounds(errorCheckerMaxRounds, 3),
        securityAuditScope: effSecScope,
        securityAuditUrl: cleanSecUrl,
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
          "security-audit":
            isWebProject && tools.securityAudit ? (order[0] === "security-audit" ? "active" : "queued") : "disabled",
        },
      },
      scopeTarget
    );

    if (isWebProject && tools.securityAudit && scopeTarget) {
      try {
        const prevSecCfg = this.secReadConfig(scopeTarget);
        this.secSaveConfig(
          {
            ...prevSecCfg,
            scope: effSecScope,
            liveUrl: cleanSecUrl || prevSecCfg.liveUrl,
          },
          scopeTarget
        );
      } catch {
        // non-fatal config pre-sync
      }
    }

    if (tools.featureBuilder && scopeTarget && String(taskBrief || "").trim()) {
      const prevRefine = this.fbReadRefinement(scopeTarget);
      if (prevRefine.status === "idle" && !prevRefine.taskBrief) {
        this.fbSaveRefinement(
          { ...prevRefine, taskBrief: redactPotentialSecrets(String(taskBrief || "").trim(), 2000) },
          scopeTarget
        );
      }
    }

    const firstTool = order[0];
    const optCriteriaUnconfirmed = Boolean(tools.optimizer && !this.optReadCriteria(scopeTarget).confirmed);
    const fbAwaitingRefine = Boolean(
      firstTool === "feature-builder" &&
        !this.fbResolveContract({ projectScope: scopeTarget }) &&
        (this.fbReadRefinement(scopeTarget).status || "idle") === "idle"
    );
    if (optCriteriaUnconfirmed || fbAwaitingRefine) {
      this.clearActivity(scopeTarget || null);
    } else {
      const firstLabel =
        firstTool === "feature-builder"
          ? "1. Feature Builder"
          : firstTool === "optimizer"
            ? "2. Optimizer"
            : firstTool === "error-checker"
              ? "3. Error Checker"
              : "4. Security Audit";
      const firstStepDetail =
        firstTool === "optimizer"
          ? `Platform: ${proj.platformLabel}. Starting Phase 00A full codebase survey → Phase 00B mandatory deep external research before proposing targets.`
          : firstTool === "security-audit"
            ? `Platform: ${proj.platformLabel}. Strictly defensive OWASP Top 10:2025 & ASVS 5.0 audit ready (${effSecScope}).`
            : `Platform: ${proj.platformLabel}. Live status, checks, and evidence will stream into this pane automatically once the agent begins.`;
      this.writeActivity({
        projectPath: scopeTarget || undefined,
        tool: firstTool,
        kind: "launching",
        title: `Starting ${firstLabel} on ${proj.projectName || "your project"}…`,
        step:
          firstTool === "optimizer"
            ? `Workflow confirmed — starting Phase 00A codebase study & Phase 00B deep research…`
            : firstTool === "security-audit"
              ? `Workflow confirmed — ready to run strictly defensive Security Audit…`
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
    }

    return saved;
  }

  // ==========================================================================
  // 3. UNIFIED LIVE ACTIVITY STREAM & PERSISTENT AGENT BRIEF (SCOPED PER-PROJECT!)
  // ==========================================================================
  projectScopeKey(projectPathOrName) {
    const isCaseInsensitiveFs = process.platform === "win32" || process.platform === "darwin";
    const normLocal = (p) => {
      const c = canonicalPath(p);
      return isCaseInsensitiveFs ? c.toLowerCase() : c;
    };
    const raw = String(projectPathOrName || "").trim();
    if (!raw) {
      const p = this.readProjectState();
      const fallback = p.localPath || p.githubSlug || p.projectName || "default";
      const normFallback = isLikelyLocalPath(fallback)
        ? normLocal(fallback)
        : String(fallback).trim().toLowerCase();
      return sha16(normFallback);
    }
    const norm = isLikelyLocalPath(raw) ? normLocal(raw) : raw.toLowerCase();
    return sha16(norm);
  }

  _resolveEffectiveProjectScope(projectScope = null) {
    const cleanScope = projectScope && String(projectScope).trim() ? String(projectScope).trim() : "";
    if (cleanScope) return cleanScope;
    const activeProj = this.readProjectState(null);
    if (!activeProj?.detected) return "";
    return activeProj.localPath || activeProj.githubSlug || activeProj.githubUrl || activeProj.projectName || "";
  }

  isGlobalRegistryPath(targetPath) {
    if (!targetPath || typeof targetPath !== "string" || targetPath.includes("\0")) return false;
    const canon = canonicalPath(targetPath);
    if (!canon) return false;
    const protectedFiles = [
      this.fbIndexFile,
      this.optRegistryFile,
      this.ecRegistryFile,
      this.projectFile,
      this.workflowFile,
      this.recentProjectsFile,
      this.activityFile,
      this.agentNoteFile,
    ];
    return protectedFiles.some((pf) => sameCanonicalPath(canon, pf));
  }

  activityFileForProject(projectPathOrName) {
    return path.join(this.activitiesDir, `${this.projectScopeKey(projectPathOrName)}.json`);
  }

  readRawActivity(projectPathOrName = null) {
    const effScope = this._resolveEffectiveProjectScope(projectPathOrName);
    const scoped = readJson(this.activityFileForProject(effScope || null), null);
    if (scoped) return scoped;
    // Fallback to legacy global activity.json ONLY if its projectKey strictly matches scopeKey
    const legacy = readJson(this.activityFile, null);
    if (!legacy) return null;
    if (effScope) {
      const scopeKey = this.projectScopeKey(effScope);
      if (!legacy.projectKey || legacy.projectKey !== scopeKey) {
        return null;
      }
      return legacy;
    }
    if (legacy.projectKey) return null;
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
    const proj = this.readProjectState(projectPath || null);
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
    const effScope = this._resolveEffectiveProjectScope(projectPathOrName);
    const key = this.projectScopeKey(effScope || null);
    if (raw.byProject && raw.byProject[key]?.note) return raw.byProject[key];
    if (raw.note && (raw.projectKey === key || (!effScope && !raw.projectKey))) return raw;
    return null;
  }

  clearAgentNote(projectPathOrName = null) {
    const raw = readJson(this.agentNoteFile, null);
    if (!raw || typeof raw !== "object") return;
    const effScope = this._resolveEffectiveProjectScope(projectPathOrName);
    const key = this.projectScopeKey(effScope || null);
    const byProject = raw.byProject && typeof raw.byProject === "object" ? { ...raw.byProject } : {};
    let changed = false;
    if (key in byProject) {
      delete byProject[key];
      changed = true;
    }
    const next = {
      latestKey: raw.latestKey === key ? null : raw.latestKey || null,
      byProject,
    };
    if (raw.note) {
      if (raw.projectKey === key || (!effScope && !raw.projectKey)) {
        changed = true;
      } else {
        next.note = raw.note;
        if (raw.projectKey) next.projectKey = raw.projectKey;
        if (raw.tool) next.tool = raw.tool;
        if (raw.updatedAt) next.updatedAt = raw.updatedAt;
      }
    }
    if (changed) {
      writeJsonAtomic(this.agentNoteFile, next);
    }
  }

  writeActivity(patch) {
    const scopeTarget = patch.projectPath && String(patch.projectPath).trim() ? String(patch.projectPath).trim() : null;
    const projForScope = this.readProjectState(scopeTarget);
    const effScope = scopeTarget || projForScope.localPath || projForScope.githubSlug || projForScope.githubUrl || projForScope.projectName || "";
    const key = this.projectScopeKey(effScope || null);
    const prev = this.readActivity(effScope || null) || {};
    const next = {
      active: true,
      done: false,
      projectKey: key,
      projectPath: scopeTarget || prev.projectPath || projForScope.localPath || "",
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
    writeJsonAtomic(this.activityFileForProject(effScope || null), next);
    if (!effScope) {
      writeJsonAtomic(this.activityFile, next);
    }
    return next;
  }

  completeActivity(patch = {}) {
    const scopeTarget = patch.projectPath && String(patch.projectPath).trim() ? String(patch.projectPath).trim() : null;
    const projForScope = this.readProjectState(scopeTarget);
    const effScope = scopeTarget || projForScope.localPath || projForScope.githubSlug || projForScope.githubUrl || projForScope.projectName || "";
    const key = this.projectScopeKey(effScope || null);
    const prev = this.readRawActivity(effScope || null) || {};
    const doneSteps = Array.isArray(patch.steps)
      ? patch.steps
      : Array.isArray(prev.steps)
        ? prev.steps.map((s) => ({ ...s, status: "done" }))
        : [];
    const next = {
      active: false,
      done: true,
      projectKey: key,
      projectPath: scopeTarget || prev.projectPath || projForScope.localPath || "",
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
    writeJsonAtomic(this.activityFileForProject(effScope || null), next);
    if (!effScope) {
      writeJsonAtomic(this.activityFile, next);
    }
    return next;
  }

  clearActivity(projectPathOrName = null) {
    const cleanScope = projectPathOrName && String(projectPathOrName).trim() ? String(projectPathOrName).trim() : "";
    const projForScope = this.readProjectState(cleanScope || null);
    const effScope = cleanScope || projForScope.localPath || projForScope.githubSlug || projForScope.githubUrl || projForScope.projectName || "";
    const cleared = { active: false, done: false, projectKey: this.projectScopeKey(effScope || null), clearedAt: utcNow() };
    writeJsonAtomic(this.activityFileForProject(effScope || null), cleared);
    if (!effScope) {
      writeJsonAtomic(this.activityFile, cleared);
    }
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

  fbIsPathAllowed(targetPath, projectScope = null) {
    if (!targetPath || typeof targetPath !== "string" || !targetPath.trim()) return false;
    if (targetPath.includes("\0")) return false;
    const canonTarget = canonicalPath(targetPath);
    if (!canonTarget) return false;
    if (this.isGlobalRegistryPath(canonTarget)) return false;

    const effScope = this._resolveEffectiveProjectScope(projectScope);
    if (!effScope) return false;

    const scopeKey = this.projectScopeKey(effScope);
    const projState = this.readProjectState(effScope);
    const allowedRoots = [
      path.join(this.dataDir, "projects", scopeKey),
      path.join(this.dataDir, "feature-builder", "contracts", scopeKey),
    ];
    if (
      projState?.sourceType === "demo" &&
      projState.localPath &&
      sameCanonicalPath(projState.localPath, this.ecDemoRoot)
    ) {
      allowedRoots.push(this.demoDir);
    }
    const projRoot =
      projState?.localPath && isDir(projState.localPath)
        ? projState.localPath
        : isDir(effScope)
          ? effScope
          : "";
    if (projRoot) {
      allowedRoots.push(projRoot);
    }
    return allowedRoots.some((root) => isInsideRoot(canonTarget, root));
  }

  fbAllowedScreenshotRoots(projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    if (!effScope) return [];
    const scopeKey = this.projectScopeKey(effScope);
    const projState = this.readProjectState(effScope);
    const roots = [
      path.join(this.dataDir, "projects", scopeKey),
      path.join(this.dataDir, "feature-builder", "contracts", scopeKey),
    ];
    const projRoot =
      projState?.localPath && isDir(projState.localPath)
        ? projState.localPath
        : isDir(effScope)
          ? effScope
          : "";
    if (projRoot) {
      roots.push(projRoot);
    }
    if (
      projState?.sourceType === "demo" &&
      projState.localPath &&
      sameCanonicalPath(projState.localPath, this.ecDemoRoot)
    ) {
      roots.push(path.join(this.demoDir, "fb-shots"));
    }
    return roots;
  }

  fbIsScreenshotPathAllowed(imagePath, projectScope = null) {
    if (!imagePath || typeof imagePath !== "string" || !imagePath.trim()) return false;
    if (imagePath.includes("\0")) return false;
    const canonImg = canonicalPath(imagePath);
    if (!canonImg) return false;
    const allowedRoots = this.fbAllowedScreenshotRoots(projectScope);
    if (allowedRoots.length === 0) return false;
    return allowedRoots.some((root) => isInsideRoot(canonImg, root));
  }

  fbValidateScreenshotPaths(paths, projectScope = null, label = "screenshots") {
    if (!Array.isArray(paths) || paths.length === 0) return [];
    for (const p of paths) {
      if (typeof p !== "string" || !p.trim() || p.includes("\0")) {
        throw new Error(`Invalid screenshot path in ${label}.`);
      }
      if (!this.fbIsScreenshotPathAllowed(p, projectScope)) {
        throw new Error(
          `Forbidden: screenshot path in ${label} is outside the active project's allowed roots: ${p}`
        );
      }
    }
    return paths;
  }

  fbContractMatchesScope(entry, projectScope = null) {
    if (!entry) return false;
    const cleanScope = projectScope && String(projectScope).trim() ? String(projectScope).trim() : "";
    if (!cleanScope) return false;
    const scopeKey = this.projectScopeKey(cleanScope);
    if (entry.projectKey) {
      return entry.projectKey === scopeKey;
    }
    const projState = this.readProjectState(cleanScope);
    const localRoot =
      projState.localPath && isDir(projState.localPath)
        ? projState.localPath
        : isDir(cleanScope)
          ? cleanScope
          : "";
    if (localRoot && entry.filePath && isInsideRoot(entry.filePath, localRoot)) {
      return true;
    }
    const scopedDir = path.join(this.projectsDir, scopeKey);
    if (entry.filePath && isInsideRoot(entry.filePath, scopedDir)) {
      return true;
    }
    const scopedContractsDir = path.join(this.fbContractsDir, scopeKey);
    if (entry.filePath && isInsideRoot(entry.filePath, scopedContractsDir)) {
      return true;
    }
    return false;
  }

  fbUpsertContract(filePath, { id, setActive = true, projectScope = null } = {}) {
    const resolved = canonicalPath(filePath);
    const ledger = this.engines.fbLedger.loadLedger(resolved);
    const idx = this.fbReadIndex();
    const projScope = this._resolveEffectiveProjectScope(projectScope);
    const projKey = projScope ? this.projectScopeKey(projScope) : null;
    let entry = idx.contracts.find((c) => sameCanonicalPath(c.filePath, resolved));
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
      entry.filePath = resolved;
      entry.title = ledger.title;
      entry.target = ledger.target;
      if (projKey) {
        entry.projectKey = projKey;
        entry.projectPath = projScope || entry.projectPath || "";
      }
      entry.updatedAt = ledger.updatedAt;
      idx.contracts = [entry, ...idx.contracts.filter((c) => c.id !== entry.id)];
    }
    if (setActive && projScope) {
      writeJsonAtomic(path.join(this.projectDirForScope(projScope), "feature-builder.json"), {
        activeContractId: entry.id,
        updatedAt: utcNow(),
      });
    }
    // Keep global activeContractId null so unscoped calls never inherit another project's contract.
    idx.activeContractId = null;
    this.fbWriteIndex(idx);
    return entry;
  }

  fbResolveContract(optsOrId = {}, scopeArg = null) {
    const opts =
      typeof optsOrId === "string"
        ? isFile(optsOrId)
          ? { contractPath: optsOrId, projectScope: scopeArg }
          : { contractId: optsOrId, projectScope: scopeArg }
        : { ...(optsOrId || {}), projectScope: optsOrId?.projectScope ?? scopeArg };
    const { contractId, contractPath, projectScope = null } = opts;
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    const idx = this.fbReadIndex();

    if (contractPath && String(contractPath).trim()) {
      const resolved = canonicalPath(String(contractPath).trim());
      if (!effScope || !this.fbIsPathAllowed(resolved, effScope)) {
        throw new Error(`Forbidden: Feature Builder contract path is outside the active project scope: ${resolved}`);
      }
      const existing = idx.contracts.find((c) => sameCanonicalPath(c.filePath, resolved));
      if (existing && !this.fbContractMatchesScope(existing, effScope)) {
        throw new Error(`Forbidden: Feature Builder contract belongs to a different project scope.`);
      }
      if (isFile(resolved)) return this.fbUpsertContract(resolved, { setActive: true, projectScope: effScope });
      throw new Error(`Feature Builder contract not found at ${resolved}`);
    }
    if (contractId && String(contractId).trim()) {
      if (!effScope) {
        throw new Error(`Forbidden: active project scope is required to resolve Feature Builder contract "${contractId}".`);
      }
      const found = idx.contracts.find((c) => c.id === String(contractId).trim());
      if (!found) throw new Error(`Feature Builder contract "${contractId}" not found.`);
      if (!this.fbContractMatchesScope(found, effScope)) {
        throw new Error(`Forbidden: Feature Builder contract "${contractId}" does not belong to the active project scope.`);
      }
      return found;
    }
    if (!effScope) {
      // Fail closed when unscoped and no active detected project exists — never fall back to global idx.activeContractId!
      return null;
    }
    const scoped = readJson(path.join(this.projectDirForScope(effScope), "feature-builder.json"), null);
    if (scoped?.activeContractId) {
      const hit = idx.contracts.find((c) => c.id === scoped.activeContractId);
      if (hit && this.fbContractMatchesScope(hit, effScope)) return hit;
    }
    const matching = idx.contracts.find((c) => this.fbContractMatchesScope(c, effScope));
    return matching || null;
  }

  fbBuildState(activeEntry = null, projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    const scopedActiveEntry =
      activeEntry && effScope && this.fbContractMatchesScope(activeEntry, effScope)
        ? activeEntry
        : null;
    const entry = scopedActiveEntry || (effScope ? this.fbResolveContract({ projectScope: effScope }) : null);
    const idx = this.fbReadIndex();
    const filteredList = effScope
      ? idx.contracts.filter((c) => this.fbContractMatchesScope(c, effScope))
      : [];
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

    const refinement = this.fbReadRefinement(effScope);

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
        refinement,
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
      refinement,
    };
  }

  fbInitContract({ title, target, contractPath } = {}, projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    if (!effScope) {
      throw new Error("Active project scope is required to initialize a Feature Builder contract.");
    }
    const cleanTitle = redactPotentialSecrets(title || "", 160);
    const cleanTarget = redactPotentialSecrets(target || "", 200);
    if (!cleanTitle) throw new Error("Contract title is required.");
    if (!cleanTarget) throw new Error("Contract target is required.");

    const id = `${slugify(cleanTitle)}-${crypto.randomBytes(2).toString("hex")}`;
    const defaultContractsDir = path.join(this.fbContractsDir, this.projectScopeKey(effScope));
    let filePath = path.join(defaultContractsDir, `${id}.json`);

    if (contractPath && String(contractPath).trim()) {
      const rawContractPath = String(contractPath).trim();
      if (rawContractPath.includes("\0")) {
        throw new Error("Invalid contractPath: NUL byte rejected.");
      }
      const absCandidate = path.resolve(rawContractPath);
      if (fs.existsSync(absCandidate) && fs.lstatSync(absCandidate).isSymbolicLink()) {
        throw new Error(`Forbidden: refusing to write through symlink: ${absCandidate}`);
      }
      filePath = canonicalPath(rawContractPath);
      if (!filePath) {
        throw new Error("Invalid contractPath: could not resolve canonical path.");
      }
      if (path.extname(filePath).toLowerCase() !== ".json") {
        throw new Error(`Forbidden: contractPath must have a .json extension: ${filePath}`);
      }
      if (this.isGlobalRegistryPath(filePath)) {
        throw new Error(`Forbidden: contractPath cannot overwrite a Builder Suite registry file: ${filePath}`);
      }
      if (!this.fbIsPathAllowed(filePath, effScope)) {
        throw new Error(
          `Forbidden: contractPath must be inside the active project root or its scoped Builder Suite directory: ${filePath}`
        );
      }
      const idx = this.fbReadIndex();
      const existing = idx.contracts.find((c) => sameCanonicalPath(c.filePath, filePath));
      if (existing && !this.fbContractMatchesScope(existing, effScope)) {
        throw new Error("Forbidden: contractPath belongs to a different project scope.");
      }
    }

    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    this.engines.fbLedger.initLedger(filePath, { title: cleanTitle, target: cleanTarget });
    return this.fbUpsertContract(filePath, { id, setActive: true, projectScope: effScope });
  }

  fbAddRequirement(input = {}, projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope || input?.projectPath || null);
    if (!effScope) {
      throw new Error("Active project scope is required to add a Feature Builder requirement.");
    }
    const entry = this.fbResolveContract({
      contractId: input.contractId,
      contractPath: input.contractPath,
      projectScope: effScope,
    });
    if (!entry) {
      throw new Error("No active Feature Builder contract. Call fb_init_contract first.");
    }
    this.fbValidateScreenshotPaths(input.beforeScreenshots || [], effScope, "beforeScreenshots");
    const { ledger, requirement } = this.engines.fbLedger.addRequirement(entry.filePath, {
      id: input.id,
      title: input.title,
      quote: input.quote,
      criteria: input.criteria,
      verify: input.verify,
      priority: input.priority || "medium",
      category: input.category || "General",
      beforeScreenshots: input.beforeScreenshots || [],
      touchedFiles: input.touchedFiles || [],
      actor: input.actor || "agent",
    });
    this.fbUpsertContract(entry.filePath, { id: entry.id, setActive: true, projectScope: effScope });
    return { entry, ledger, requirement };
  }

  fbSetAlignment(input = {}, projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope || input?.projectPath || null);
    if (!effScope) {
      throw new Error("Active project scope is required to update Feature Builder alignment.");
    }
    const entry = this.fbResolveContract({
      contractId: input.contractId,
      contractPath: input.contractPath,
      projectScope: effScope,
    });
    if (!entry) {
      throw new Error("No active Feature Builder contract.");
    }
    const ledger = this.engines.fbLedger.setAlignment(entry.filePath, {
      status: input.status,
      questions: input.questions,
      uiOptions: input.uiOptions,
      featureImpacts: input.featureImpacts,
      userFeedback: input.userFeedback !== undefined ? input.userFeedback : input.userNotes,
      actor: input.actor || "agent",
    });
    this.fbUpsertContract(entry.filePath, { id: entry.id, setActive: true, projectScope: effScope });
    return { entry, ledger };
  }

  // --------------------------------------------------------------------------
  // 4B. FEATURE BUILDER IN-UI GRILL ME+ TASK REFINEMENT (Strictly Per-Project!)
  // --------------------------------------------------------------------------
  fbRefinementFileFor(projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    if (!effScope) return "";
    const filePath = path.join(this.projectDirForScope(effScope), "feature-builder", "refinement.json");
    if (!isInsideRoot(filePath, this.projectsDir)) {
      throw new Error("Forbidden: resolved Feature Builder refinement path escapes Builder Suite projects root.");
    }
    return filePath;
  }

  fbReadRefinement(projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    if (!effScope) return defaultFbRefinement("");
    const filePath = this.fbRefinementFileFor(effScope);
    const raw = readJson(filePath, null);
    if (!raw) return defaultFbRefinement("");
    return normalizeFbRefinement(raw);
  }

  fbSaveRefinement(data, projectScope = null, { reset = false } = {}) {
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    if (!effScope) {
      throw new Error("Active project scope is required to save Feature Builder refinement state.");
    }
    const filePath = this.fbRefinementFileFor(effScope);
    const normalized = normalizeFbRefinement(data);
    normalized.updatedAt = reset ? null : utcNow();
    writeJsonAtomic(filePath, normalized);
    return normalized;
  }

  _fbMergeRefinementBranches(prevBranches, incomingBranches, activeBranchId = "") {
    const branchMap = new Map();
    for (const b of Array.isArray(prevBranches) ? prevBranches : []) {
      branchMap.set(b.id, { ...b });
    }
    if (Array.isArray(incomingBranches)) {
      for (let i = 0; i < incomingBranches.length; i++) {
        const clean = sanitizeFbRefinementBranch(incomingBranches[i], i);
        if (!clean) continue;
        const existing = branchMap.get(clean.id);
        branchMap.set(clean.id, {
          ...(existing || {}),
          ...clean,
          ...(clean.summary ? { summary: clean.summary } : existing?.summary ? { summary: existing.summary } : {}),
        });
      }
    }
    const merged = [...branchMap.values()].slice(0, 20);
    if (activeBranchId) {
      const target = merged.find((b) => b.id === activeBranchId);
      if (target && target.status === "pending") {
        target.status = "active";
      }
    }
    return merged;
  }

  _fbMergeCodebaseFacts(prevFacts, incomingFacts) {
    const factList = (Array.isArray(prevFacts) ? prevFacts : []).map((f) => ({ ...f }));
    const idxById = new Map();
    const idxByText = new Map();
    for (let i = 0; i < factList.length; i++) {
      idxById.set(factList[i].id, i);
      idxByText.set(factList[i].fact.toLowerCase(), i);
    }
    if (Array.isArray(incomingFacts)) {
      for (let i = 0; i < incomingFacts.length; i++) {
        const rawFact = incomingFacts[i];
        if (!rawFact || typeof rawFact !== "object") continue;
        const cleanText = redactPotentialSecrets(rawFact.fact || "", 600);
        if (!cleanText) continue;
        const rawId = String(rawFact.id || "").trim().slice(0, 64);
        const existingIdx =
          rawId && idxById.has(rawId)
            ? idxById.get(rawId)
            : idxByText.has(cleanText.toLowerCase())
              ? idxByText.get(cleanText.toLowerCase())
              : -1;
        if (existingIdx >= 0) {
          const existing = factList[existingIdx];
          const cleanSource = redactPotentialSecrets(rawFact.source || "", 200);
          factList[existingIdx] = {
            id: existing.id,
            fact: cleanText,
            ...(cleanSource ? { source: cleanSource } : existing.source ? { source: existing.source } : {}),
            ...(existing.overriddenByUser ? { overriddenByUser: existing.overriddenByUser } : {}),
          };
          idxByText.set(cleanText.toLowerCase(), existingIdx);
        } else if (factList.length < 40) {
          let nextId = rawId || `fact-${factList.length + 1}`;
          while (idxById.has(nextId)) {
            nextId = `fact-${sha16(`${nextId}|${cleanText}|${factList.length}`).slice(0, 6)}`;
          }
          const clean = sanitizeFbCodebaseFact({ ...rawFact, id: nextId, fact: cleanText }, factList.length);
          if (clean) {
            const newIdx = factList.length;
            factList.push(clean);
            idxById.set(clean.id, newIdx);
            idxByText.set(clean.fact.toLowerCase(), newIdx);
          }
        }
      }
    }
    return factList;
  }

  fbConfigureRefinement(input = {}, projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope || input?.projectPath || null);
    if (!effScope) {
      throw new Error("Active project scope is required to configure Feature Builder task refinement.");
    }
    const action = String(input?.action || "").trim().toLowerCase();
    const prev = this.fbReadRefinement(effScope);
    const now = utcNow();
    const next = { ...prev };

    if (action === "start") {
      const nextBrief =
        input?.taskBrief !== undefined ? redactPotentialSecrets(input.taskBrief || "", 2000) : prev.taskBrief;
      next.status = "interviewing";
      next.mode = input?.mode === "deep" ? "deep" : "quick";
      next.taskBrief = nextBrief;
      next.pendingQuestion = null;
      next.spec = null;
      next.approvedAt = null;
      if (input?.resetHistory === true) {
        next.branches = [];
        next.codebaseFacts = [];
        next.history = [];
      }
      next.awaitingAgent = true;
      next.awaitingMessage = "Studying codebase & mapping design-tree branches for Question 1…";
      next.startedAt = prev.startedAt || now;
      if (nextBrief) {
        this.saveWorkflowState({ taskBrief: nextBrief }, effScope);
      }
    } else if (action === "skip") {
      const nextBrief =
        input?.taskBrief !== undefined ? redactPotentialSecrets(input.taskBrief || "", 2000) : prev.taskBrief;
      next.status = "skipped";
      next.taskBrief = nextBrief;
      next.pendingQuestion = null;
      next.awaitingAgent = false;
      next.awaitingMessage = "";
      if (nextBrief) {
        this.saveWorkflowState({ taskBrief: nextBrief }, effScope);
      }
      this.startActivity(
        {
          tool: "feature-builder",
          kind: "building-tasks",
          title: "Turning your prompt into a verified task list…",
          step: "Reading prompt & codebase to break down atomic tasks",
          detail: "Gemini is capturing your pre-change baseline and populating 2. Tasks automatically.",
          percent: 22,
          steps: [
            { label: "Read prompt & codebase context", status: "active" },
            { label: "Break prompt into clear tasks", status: "pending" },
            { label: "Populate 2. Tasks & start building", status: "pending" },
          ],
        },
        effScope
      );
    } else if (action === "finish-early") {
      if (prev.status !== "interviewing") {
        throw new Error(
          `Cannot finish refinement early while status is "${prev.status}". Must be "interviewing".`
        );
      }
      next.pendingQuestion = null;
      next.awaitingAgent = true;
      next.awaitingMessage = "Compiling your Refined Task Spec from locked decisions…";
      if (input?.userNotes !== undefined) {
        next.userNotes = redactPotentialSecrets(input.userNotes || "", 2000);
      }
    } else if (action === "reopen") {
      next.status = "interviewing";
      if (input?.mode === "deep" || input?.mode === "quick") {
        next.mode = input.mode;
      }
      next.pendingQuestion = null;
      next.spec = null;
      next.approvedAt = null;
      next.awaitingAgent = true;
      next.awaitingMessage = "Preparing follow-up refinement question…";
      if (input?.userNotes !== undefined) {
        next.userNotes = redactPotentialSecrets(input.userNotes || "", 2000);
      }
      next.startedAt = prev.startedAt || now;
    } else if (action === "override-fact") {
      const factId = String(input?.factId || "").trim();
      if (!factId) {
        throw new Error("factId is required for override-fact.");
      }
      const idx = prev.codebaseFacts.findIndex((f) => f.id === factId);
      if (idx < 0) {
        throw new Error(`Codebase fact "${factId}" not found.`);
      }
      const overrideText = redactPotentialSecrets(input?.overrideText || "", 600);
      next.codebaseFacts = prev.codebaseFacts.map((f, i) => {
        if (i !== idx) return f;
        const updated = { id: f.id, fact: f.fact, ...(f.source ? { source: f.source } : {}) };
        if (overrideText) updated.overriddenByUser = overrideText;
        return updated;
      });
    } else if (action === "update-notes") {
      if (input?.userNotes !== undefined) {
        next.userNotes = redactPotentialSecrets(input.userNotes || "", 2000);
      }
      if (input?.taskBrief !== undefined) {
        const nextBrief = redactPotentialSecrets(input.taskBrief || "", 2000);
        next.taskBrief = nextBrief;
        if (nextBrief) {
          this.saveWorkflowState({ taskBrief: nextBrief }, effScope);
        }
      }
    } else {
      throw new Error(
        `Invalid refinement action "${input?.action}". Expected start, skip, finish-early, reopen, override-fact, or update-notes.`
      );
    }

    return this.fbSaveRefinement(next, effScope);
  }

  fbAskRefinementQuestion(input = {}, projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope || input?.projectPath || null);
    if (!effScope) {
      throw new Error("Active project scope is required to ask a Feature Builder refinement question.");
    }
    const cleanQuestion = redactPotentialSecrets(input?.question || "", 600);
    if (!cleanQuestion) {
      throw new Error("Refinement question text is required.");
    }
    if (!Array.isArray(input?.options) || input.options.length < 2 || input.options.length > 6) {
      throw new Error("Refinement question requires between 2 and 6 options.");
    }
    const seenOptIds = new Set();
    const cleanOptions = [];
    for (let i = 0; i < input.options.length; i++) {
      const opt = sanitizeFbRefinementOption(input.options[i], i);
      if (!opt) continue;
      if (seenOptIds.has(opt.id)) {
        opt.id = `${opt.id}-${i + 1}`;
      }
      seenOptIds.add(opt.id);
      cleanOptions.push(opt);
    }
    if (cleanOptions.length < 2 || cleanOptions.length > 6) {
      throw new Error("Refinement question requires between 2 and 6 valid options with non-empty labels.");
    }

    const prev = this.fbReadRefinement(effScope);
    const now = utcNow();
    const branchId = String(input?.branchId || "").trim().slice(0, 64);
    const mergedBranches = this._fbMergeRefinementBranches(prev.branches, input?.branches, branchId);
    const mergedFacts = this._fbMergeCodebaseFacts(prev.codebaseFacts, input?.codebaseFacts);
    const matchedBranch = branchId ? mergedBranches.find((b) => b.id === branchId) : null;
    const branchTitle = redactPotentialSecrets(input?.branchTitle || matchedBranch?.title || "", 160);
    const whyItMatters = redactPotentialSecrets(input?.whyItMatters || "", 600);
    const qId = String(input?.id || "").trim().slice(0, 64) || `Q-${prev.history.length + 1}`;

    const pendingQuestion = {
      id: qId,
      ...(branchId ? { branchId } : {}),
      ...(branchTitle ? { branchTitle } : {}),
      question: cleanQuestion,
      ...(whyItMatters ? { whyItMatters } : {}),
      multiSelect: Boolean(input?.multiSelect),
      options: cleanOptions,
      allowCustom: input?.allowCustom !== false,
      askedAt: now,
    };

    // Clear any stale feature-builder refining progress bar once a question is ready for the user
    const curAct = this.readActivity(effScope);
    if (curAct?.active && (!curAct.tool || curAct.tool === "feature-builder")) {
      this.clearActivity(effScope);
    }

    return this.fbSaveRefinement(
      {
        ...prev,
        status: "interviewing",
        mode: input?.mode === "deep" ? "deep" : input?.mode === "quick" ? "quick" : prev.mode || "quick",
        branches: mergedBranches,
        codebaseFacts: mergedFacts,
        pendingQuestion,
        awaitingAgent: false,
        awaitingMessage: "",
        startedAt: prev.startedAt || now,
      },
      effScope
    );
  }

  fbAnswerRefinement(input = {}, projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope || input?.projectPath || null);
    if (!effScope) {
      throw new Error("Active project scope is required to answer a Feature Builder refinement question.");
    }
    const prev = this.fbReadRefinement(effScope);
    const pq = prev.pendingQuestion;
    if (!pq) {
      throw new Error("No pending refinement question to answer.");
    }
    const reqQuestionId = String(input?.questionId || "").trim();
    if (reqQuestionId && reqQuestionId !== pq.id) {
      throw new Error(`Question ID mismatch: expected active question "${pq.id}", got "${reqQuestionId}".`);
    }

    const rawIds = [
      ...(Array.isArray(input?.selectedOptionIds) ? input.selectedOptionIds : []),
      ...(typeof input?.selectedOptionId === "string" && input.selectedOptionId.trim()
        ? [input.selectedOptionId.trim()]
        : []),
    ];
    const selectedOptionIds = [...new Set(rawIds.map((id) => String(id || "").trim()).filter(Boolean))];
    const optById = new Map((pq.options || []).map((o) => [o.id, o]));
    for (const optId of selectedOptionIds) {
      if (!optById.has(optId)) {
        throw new Error(`Option ID "${optId}" does not match any option on question "${pq.id}".`);
      }
    }
    if (!pq.multiSelect && selectedOptionIds.length > 1) {
      throw new Error(`Question "${pq.id}" allows selecting only one option.`);
    }

    const customAnswer = redactPotentialSecrets(input?.customAnswer || "", 1200);
    if (customAnswer && pq.allowCustom === false) {
      throw new Error(`Custom freeform answers are disabled for question "${pq.id}".`);
    }
    if (selectedOptionIds.length === 0 && !customAnswer) {
      throw new Error("Select at least one option or provide a custom answer before submitting.");
    }

    const selectedLabels = selectedOptionIds.map((id) => optById.get(id).label);
    const answerSummary =
      selectedLabels.length > 0 && customAnswer
        ? `${selectedLabels.join("; ")} — Note: ${customAnswer}`
        : selectedLabels.length > 0
          ? selectedLabels.join("; ")
          : customAnswer;

    const now = utcNow();
    const answeredEntry = {
      id: pq.id,
      ...(pq.branchId ? { branchId: pq.branchId } : {}),
      ...(pq.branchTitle ? { branchTitle: pq.branchTitle } : {}),
      question: pq.question,
      ...(pq.whyItMatters ? { whyItMatters: pq.whyItMatters } : {}),
      selectedOptionIds,
      selectedLabels,
      ...(customAnswer ? { customAnswer } : {}),
      answerSummary,
      answeredAt: now,
    };

    const nextBranches =
      Boolean(input?.resolveBranch) && pq.branchId
        ? prev.branches.map((b) =>
            b.id === pq.branchId
              ? { ...b, status: "resolved", summary: b.summary || answerSummary.slice(0, 240) }
              : b
          )
        : prev.branches;

    const refinement = this.fbSaveRefinement(
      {
        ...prev,
        status: "interviewing",
        branches: nextBranches,
        pendingQuestion: null,
        history: [...prev.history, answeredEntry],
        awaitingAgent: true,
        awaitingMessage: "Analyzing your answer & mapping the next design branch…",
      },
      effScope
    );

    return { refinement, answeredEntry };
  }

  fbFinalizeRefinement(input = {}, projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope || input?.projectPath || null);
    if (!effScope) {
      throw new Error("Active project scope is required to finalize Feature Builder task refinement.");
    }
    const cleanGoal = redactPotentialSecrets(input?.goal || "", 1200);
    if (!cleanGoal) {
      throw new Error("Refined Task Spec requires a non-empty goal.");
    }
    if (!Array.isArray(input?.proposedRequirements) || input.proposedRequirements.length === 0) {
      throw new Error("Refined Task Spec requires at least one proposed requirement.");
    }
    const proposedRequirements = [];
    for (let i = 0; i < input.proposedRequirements.length; i++) {
      const req = sanitizeFbRefinementProposedReq(input.proposedRequirements[i]);
      if (!req) {
        throw new Error(
          `Proposed requirement at index ${i} must include non-empty title, criteria, and verify fields.`
        );
      }
      proposedRequirements.push(req);
    }

    const prev = this.fbReadRefinement(effScope);
    const now = utcNow();
    const mergedBranches = this._fbMergeRefinementBranches(prev.branches, input?.branches).map((b) =>
      b.status === "pending" || b.status === "active" ? { ...b, status: "resolved" } : b
    );
    const mergedFacts = this._fbMergeCodebaseFacts(prev.codebaseFacts, input?.codebaseFacts);
    const title =
      redactPotentialSecrets(input?.title || "", 160) ||
      redactPotentialSecrets(prev.taskBrief || "", 120) ||
      "Refined Feature Task";

    const technicalNotes = sanitizeFbRefinementStringList(input?.technicalNotes, 30, 500);
    const spec = {
      title,
      goal: cleanGoal,
      decisions: sanitizeFbRefinementStringList(input?.decisions, 40, 500),
      edgeCases: sanitizeFbRefinementStringList(input?.edgeCases, 40, 500),
      nonGoals: sanitizeFbRefinementStringList(input?.nonGoals, 40, 500),
      protectedAreas: sanitizeFbRefinementStringList(input?.protectedAreas, 40, 300),
      ...(technicalNotes.length > 0 ? { technicalNotes } : {}),
      proposedRequirements,
      compiledAt: now,
    };

    // Clear any stale feature-builder refining progress bar now that the spec is ready for review
    const curAct = this.readActivity(effScope);
    if (curAct?.active && (!curAct.tool || curAct.tool === "feature-builder")) {
      this.clearActivity(effScope);
    }

    return this.fbSaveRefinement(
      {
        ...prev,
        status: "spec-ready",
        branches: mergedBranches,
        codebaseFacts: mergedFacts,
        pendingQuestion: null,
        spec,
        awaitingAgent: false,
        awaitingMessage: "",
        startedAt: prev.startedAt || now,
      },
      effScope
    );
  }

  fbApproveRefinement(input = {}, projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope || input?.projectPath || null);
    if (!effScope) {
      throw new Error("Active project scope is required to approve Feature Builder task refinement.");
    }
    const prev = this.fbReadRefinement(effScope);
    if (prev.status !== "spec-ready") {
      throw new Error(
        `Cannot approve refinement while status is "${prev.status}". Must be "spec-ready" with a compiled Refined Task Spec.`
      );
    }
    const spec = prev.spec;
    if (!spec || !spec.goal || !Array.isArray(spec.proposedRequirements) || spec.proposedRequirements.length === 0) {
      throw new Error(
        "No compiled Refined Task Spec exists yet. Run fb_finalize_refinement before approving."
      );
    }

    const nextUserNotes =
      input?.userNotes !== undefined ? redactPotentialSecrets(input.userNotes || "", 2000) : prev.userNotes || "";
    const now = utcNow();
    const projState = this.readProjectState(effScope);

    let entry = input?.createNewContract === true ? null : this.fbResolveContract({ projectScope: effScope });
    if (!entry) {
      entry = this.fbInitContract(
        {
          title: spec.title || "Refined Feature Task",
          target: `${projState.projectName || "App"} · ${projState.platformLabel || projState.platform || "App"}`,
        },
        effScope
      );
    }

    const currentLedger = this.engines.fbLedger.loadLedger(entry.filePath);
    const existingKeys = new Set(
      (currentLedger.requirements || []).map(
        (r) => `${String(r.title || "").trim().toLowerCase()}|${String(r.criteria || "").trim().toLowerCase()}`
      )
    );
    const existingTitles = new Set(
      (currentLedger.requirements || []).map((r) => String(r.title || "").trim().toLowerCase())
    );

    let seededRequirementsCount = 0;
    for (const r of spec.proposedRequirements) {
      const normTitle = String(r.title || "").trim().toLowerCase();
      const normKey = `${normTitle}|${String(r.criteria || "").trim().toLowerCase()}`;
      if (existingKeys.has(normKey) || existingTitles.has(normTitle)) continue;
      this.fbAddRequirement(
        {
          contractId: entry.id,
          title: r.title,
          quote: `${spec.goal} — ${r.title}`,
          criteria: r.criteria,
          verify: r.verify,
          priority: r.priority || "high",
          category: r.category || "Feature",
          touchedFiles: Array.isArray(r.touchedFiles) ? r.touchedFiles : [],
          actor: "user",
        },
        effScope
      );
      existingKeys.add(normKey);
      existingTitles.add(normTitle);
      seededRequirementsCount += 1;
    }

    const historySummary =
      prev.history.length > 0
        ? prev.history.map((h) => `${h.id}: ${h.question} -> ${h.answerSummary}`).join(" | ")
        : "Refined Task Spec reviewed and approved directly by user.";
    const decisionsSummary =
      spec.decisions.length > 0 ? spec.decisions.join("; ") : spec.goal;
    const impactParts = [];
    if (spec.protectedAreas.length > 0) {
      impactParts.push(`Protected Areas: ${spec.protectedAreas.join("; ")}`);
    }
    if (spec.nonGoals.length > 0) {
      impactParts.push(`Non-Goals: ${spec.nonGoals.join("; ")}`);
    }
    if (spec.edgeCases.length > 0) {
      impactParts.push(`Edge Cases: ${spec.edgeCases.join("; ")}`);
    }
    const protectedAndNonGoalsSummary =
      impactParts.join(" | ") || "Zero unapproved side effects outside locked spec.";

    const overriddenFacts = prev.codebaseFacts
      .filter((f) => Boolean(f.overriddenByUser))
      .map((f) => `Fact override (${f.id}): ${f.overriddenByUser}`);
    const mergedUserNotes =
      [nextUserNotes, ...overriddenFacts].filter(Boolean).join(" | ") ||
      "Approved Refined Task Spec via Grill Me+ in-UI refinement.";

    this.fbSetAlignment(
      {
        contractId: entry.id,
        status: "approved",
        questions: historySummary,
        uiOptions: decisionsSummary,
        featureImpacts: protectedAndNonGoalsSummary,
        userNotes: mergedUserNotes,
        actor: "user",
      },
      effScope
    );

    const refinement = this.fbSaveRefinement(
      {
        ...prev,
        status: "approved",
        userNotes: nextUserNotes,
        pendingQuestion: null,
        awaitingAgent: false,
        awaitingMessage: "",
        approvedAt: now,
      },
      effScope
    );

    return {
      refinement,
      seededRequirementsCount,
      contractId: entry.id,
    };
  }

  fbCollectAllowedImages(ledger) {
    const allowed = new Set();
    const add = (p) => {
      if (typeof p === "string" && p.trim()) allowed.add(canonicalPath(p.trim()));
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

  fbReadScreenshot({ contractId, imagePath, projectScope = null }) {
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    if (!effScope) {
      throw new Error("Forbidden: active project scope is required to read Feature Builder screenshots.");
    }
    const entry = this.fbResolveContract({ contractId, projectScope: effScope });
    if (!entry) throw new Error("No active Feature Builder contract.");
    const resolvedImg = canonicalPath(imagePath);
    if (!resolvedImg || !this.fbIsScreenshotPathAllowed(resolvedImg, effScope)) {
      throw new Error("Forbidden: screenshot path is outside the active project's allowed roots.");
    }
    const ledger = this.engines.fbLedger.loadLedger(entry.filePath);
    const allowed = this.fbCollectAllowedImages(ledger);
    if (![...allowed].some((a) => sameCanonicalPath(a, resolvedImg))) {
      throw new Error("Forbidden: image path is not registered in this Feature Builder contract.");
    }
    if (!isFile(resolvedImg)) throw new Error("Screenshot file not found on disk.");
    const stat = fs.statSync(resolvedImg);
    if (stat.size === 0 || stat.size > MAX_SCREENSHOT_BYTES) {
      throw new Error("Screenshot file is empty or exceeds 8 MiB limit.");
    }
    const ext = path.extname(resolvedImg).toLowerCase();
    const expectedMime = ALLOWED_SCREENSHOT_MIME[ext];
    if (!expectedMime) {
      throw new Error(`Rejected non-image screenshot extension "${ext || "(none)"}". Allowed: .png, .jpg, .jpeg, .webp, .gif.`);
    }
    const rawBuf = fs.readFileSync(resolvedImg);
    const detectedMime = detectImageMagic(rawBuf);
    if (!detectedMime) {
      throw new Error(`Rejected non-image screenshot "${path.basename(resolvedImg)}": file magic bytes do not match PNG, JPEG, WebP, or GIF.`);
    }
    const mimeType = detectedMime;
    const dataUri = `data:${mimeType};base64,${rawBuf.toString("base64")}`;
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
    const scopeStr = this._resolveEffectiveProjectScope(projectScope);
    if (!scopeStr) {
      return { activeCampaignDir: "", recentCampaigns: [] };
    }
    const key = this.projectScopeKey(scopeStr);
    const projState = this.readProjectState(scopeStr);
    const scoped = readJson(path.join(this.projectDirForScope(scopeStr), "optimizer.json"), null);
    const scopedRecent = (Array.isArray(scoped?.recentCampaigns) ? scoped.recentCampaigns : []).filter(
      (c) => c && c.dir && isDir(c.dir)
    );
    const matchingGlobal = globalRecent.filter((c) => c.projectKey === key);
    const mergedMap = new Map();
    for (const c of [...scopedRecent, ...matchingGlobal]) {
      const rd = canonicalPath(c.dir);
      if (!rd || mergedMap.has(rd)) continue;
      if (!projState.detected || !this.optCampaignMatchesProject(rd, projState)) continue;
      mergedMap.set(rd, { ...c, dir: rd });
    }
    const mergedRecent = [...mergedMap.values()];
    const activeCand = scoped?.activeCampaignDir && isDir(scoped.activeCampaignDir) ? canonicalPath(scoped.activeCampaignDir) : "";
    const active =
      activeCand && projState.detected && this.optCampaignMatchesProject(activeCand, projState)
        ? activeCand
        : mergedRecent[0]?.dir || "";
    return {
      activeCampaignDir: active,
      recentCampaigns: mergedRecent,
    };
  }

  _isSanctionedScratchDir(normCamp) {
    if (!normCamp) return false;
    // Allow Antigravity conversation scratch directories (~/.gemini/antigravity/brain/<conv-id>/scratch/...)
    const brainRoot = canonicalPath(path.join(os.homedir(), ".gemini", "antigravity", "brain"));
    if (brainRoot && isInsideRoot(normCamp, brainRoot)) {
      const rel = path.relative(brainRoot, normCamp).replace(/\\/g, "/");
      // Require <conversation-id>/scratch/<campaign-name> (at least 3 segments, 2nd segment === "scratch")
      const parts = rel.split("/").filter(Boolean);
      if (parts.length >= 3 && parts[1] === "scratch") {
        return true;
      }
    }
    // Allow OS temp scratch directories (both os.tmpdir() e.g. /var/folders/... on macOS AND /tmp -> /private/tmp)
    for (const rawTmp of [os.tmpdir(), "/tmp"]) {
      const tmpRoot = canonicalPath(rawTmp);
      if (tmpRoot && isInsideRoot(normCamp, tmpRoot) && !sameCanonicalPath(normCamp, tmpRoot)) {
        return true;
      }
    }
    return false;
  }

  _inferCampaignProjectPath(campaignDir, explicitProjectPath = "") {
    if (explicitProjectPath && String(explicitProjectPath).trim()) {
      const raw = String(explicitProjectPath).trim();
      return isLikelyLocalPath(raw) ? canonicalPath(raw) : raw;
    }
    const campMeta = readJson(path.join(campaignDir, "campaign_meta.json"), null);
    if (campMeta?.project_path && isDir(campMeta.project_path)) return canonicalPath(campMeta.project_path);
    const contract = readJson(path.join(campaignDir, "contract.json"), null);
    if (contract?.repo_root && isDir(contract.repo_root)) return canonicalPath(contract.repo_root);
    const customBench = readJson(path.join(campaignDir, "custom_benchmark.json"), null);
    if (customBench?.repo_root && isDir(customBench.repo_root)) return canonicalPath(customBench.repo_root);
    const discovery = readJson(path.join(campaignDir, "discovery_catalog.json"), null);
    if (discovery?.repo_root && isDir(discovery.repo_root)) return canonicalPath(discovery.repo_root);
    if (discovery?.project_path && isDir(discovery.project_path)) return canonicalPath(discovery.project_path);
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
    const resolved = canonicalPath(String(campaignDir || ""));
    if (!resolved) return this.optReadRegistry(opts.projectPath || null);
    const inferredProject = this._inferCampaignProjectPath(resolved, opts.projectPath || "");
    const targetProjState = inferredProject ? this.readProjectState(inferredProject) : this.readProjectState();
    if (!this.optCampaignMatchesProject(resolved, targetProjState, { allowRegisterScratch: Boolean(inferredProject) })) {
      return this.optReadRegistry(inferredProject || null);
    }
    fs.mkdirSync(resolved, { recursive: true });
    const projectKey = inferredProject ? this.projectScopeKey(inferredProject) : "";
    // Anchor sanctioned scratch campaigns to their owning project via campaign_meta.json (strict cross-project isolation)
    if (inferredProject && this._isSanctionedScratchDir(resolved)) {
      const metaPath = path.join(resolved, "campaign_meta.json");
      const prevMeta = readJson(metaPath, null);
      if (!prevMeta || !prevMeta.project_path || sameCanonicalPath(prevMeta.project_path, inferredProject)) {
        try {
          writeJsonAtomic(metaPath, {
            ...(prevMeta && typeof prevMeta === "object" ? prevMeta : {}),
            project_path: inferredProject,
            project_key: projectKey,
            project_name: targetProjState?.projectName || "",
            platform: targetProjState?.platform || "",
            registered_at: prevMeta?.registered_at || utcNow(),
            updated_at: utcNow(),
          });
        } catch {
          // non-fatal if directory is read-only
        }
      }
    }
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
        (c) => c && c.dir && !sameCanonicalPath(c.dir, resolved) && isDir(c.dir)
      );
      const updatedScoped = {
        activeCampaignDir: opts.setActive === false ? prevScoped?.activeCampaignDir || resolved : resolved,
        recentCampaigns: [entry, ...prevList].slice(0, 12),
      };
      writeJsonAtomic(scopedFile, updatedScoped);
    }

    // 2. Keep legacy global registry scoped-only (never set unscoped activeCampaignDir for multi-project safety)
    const rawGlobal = readJson(this.optRegistryFile, { activeCampaignDir: "", recentCampaigns: [] });
    const globalList = (Array.isArray(rawGlobal?.recentCampaigns) ? rawGlobal.recentCampaigns : []).filter(
      (c) => c && c.dir && isDir(c.dir)
    );
    const existing = globalList.filter((c) => !sameCanonicalPath(c.dir, resolved));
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

  _hasCampaignArtifacts(dir) {
    return (
      isFile(path.join(dir, "discovery_catalog.json")) ||
      isFile(path.join(dir, "research_dossier.json")) ||
      isFile(path.join(dir, "contract.json")) ||
      isFile(path.join(dir, "goals.json"))
    );
  }

  optDiscoverCampaignForProject(projectScope) {
    if (!projectScope || !isDir(projectScope)) return "";
    const root = canonicalPath(projectScope);
    const projState = this.readProjectState(projectScope);
    const candidates = [
      path.join(root, ".dd-opt"),
      path.join(root, ".teamwork-rl-optimize"),
      path.join(root, ".builder-suite", "optimizer"),
      path.join(root, ".duodiscover"),
    ];
    let bestDir = "";
    let bestTs = -1;
    const consider = (dir) => {
      if (!dir || !isDir(dir) || !this._hasCampaignArtifacts(dir)) return;
      if (!this.optCampaignMatchesProject(dir, projState)) return;
      const iso = this._optCampaignRecordedAt(dir, null);
      const ms = iso ? Date.parse(iso) : 0;
      const score = Number.isNaN(ms) ? 0 : ms;
      if (score > bestTs) {
        bestTs = score;
        bestDir = canonicalPath(dir);
      }
    };
    for (const dir of candidates) {
      if (!isDir(dir) || !isInsideRoot(dir, root)) continue;
      consider(dir);
    }
    // Also inspect sibling directories inside any previously registered sanctioned scratch parent folder
    // (strictly verified by optCampaignMatchesProject so zero cross-project leakage can occur!)
    const scoped = readJson(path.join(this.projectDirForScope(projectScope), "optimizer.json"), null);
    const knownScratchDirs = [
      scoped?.activeCampaignDir,
      ...(Array.isArray(scoped?.recentCampaigns) ? scoped.recentCampaigns.map((c) => c?.dir) : []),
    ]
      .filter((d) => typeof d === "string" && d.trim())
      .map((d) => canonicalPath(d))
      .filter((d) => d && this._isSanctionedScratchDir(d));
    const scratchParents = new Set(knownScratchDirs.map((d) => path.dirname(d)));
    for (const parentDir of scratchParents) {
      if (!isDir(parentDir)) continue;
      try {
        for (const ent of fs.readdirSync(parentDir, { withFileTypes: true }).slice(0, 500)) {
          if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
          const sib = path.join(parentDir, ent.name);
          consider(sib);
        }
      } catch {
        // ignore unreadable parent
      }
    }
    return bestDir;
  }

  optResolveCampaignDir(explicitDir, projectScope = null) {
    const cleanScope = projectScope && String(projectScope).trim() ? String(projectScope).trim() : "";
    const projState = this.readProjectState(cleanScope || null);
    if (explicitDir && String(explicitDir).trim()) {
      const resolved = canonicalPath(String(explicitDir).trim());
      if (!this.optCampaignMatchesProject(resolved, projState, { allowRegisterScratch: Boolean(cleanScope || projState.localPath) })) {
        return "";
      }
      this.optSetActiveCampaign(resolved, { projectPath: cleanScope || projState.localPath || "", setActive: true });
      return resolved;
    }
    if (cleanScope) {
      const scopedReg = this.optReadRegistry(cleanScope);
      const wf = this.readWorkflowState(cleanScope);
      const wfTs = Date.parse(wf?.confirmedAt || "");
      // Check if a newer matching campaign exists in workspace or sibling scratch (e.g. fresh v2 run!)
      const discovered = this.optDiscoverCampaignForProject(cleanScope);
      if (discovered && this.optCampaignMatchesProject(discovered, projState)) {
        const activeDir = scopedReg.activeCampaignDir;
        const activeTs = activeDir && isDir(activeDir) ? Date.parse(this._optCampaignRecordedAt(activeDir, null) || "") || 0 : 0;
        const discTs = Date.parse(this._optCampaignRecordedAt(discovered, null) || "") || 0;
        const activeIsStaleForFresh = Boolean(
          wf?.assessmentDecision === "fresh" && !Number.isNaN(wfTs) && activeTs > 0 && activeTs < wfTs - 5000
        );
        if (!activeDir || !isDir(activeDir) || (discTs > activeTs + 2000 && (activeIsStaleForFresh || !sameCanonicalPath(discovered, activeDir)))) {
          this.optSetActiveCampaign(discovered, { projectPath: cleanScope, setActive: true });
          return discovered;
        }
      }
      if (scopedReg.activeCampaignDir && isDir(scopedReg.activeCampaignDir) && this.optCampaignMatchesProject(scopedReg.activeCampaignDir, projState)) {
        return scopedReg.activeCampaignDir;
      }
      const matchedRecent = scopedReg.recentCampaigns.find((c) => c?.dir && isDir(c.dir) && this.optCampaignMatchesProject(c.dir, projState));
      if (matchedRecent) {
        return matchedRecent.dir;
      }
      // Do NOT fall back to a DIFFERENT project's Optimizer campaign!
      return "";
    }
    const reg = this.optReadRegistry();
    if (reg.activeCampaignDir && isDir(reg.activeCampaignDir) && this.optCampaignMatchesProject(reg.activeCampaignDir, projState)) {
      return reg.activeCampaignDir;
    }
    const matchedGlobal = reg.recentCampaigns.find((c) => c?.dir && isDir(c.dir) && this.optCampaignMatchesProject(c.dir, projState));
    if (matchedGlobal) return matchedGlobal.dir;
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

  optCampaignMatchesProject(campaignDir, projectState, { allowRegisterScratch = false } = {}) {
    // Fail closed when campaignDir or detected project state is missing
    if (!campaignDir || typeof campaignDir !== "string" || !campaignDir.trim() || !projectState?.detected) {
      return false;
    }
    const normCamp = canonicalPath(campaignDir);
    if (!normCamp) return false;

    const isDemoCamp = sameCanonicalPath(normCamp, this.optDemoDir) || isInsideRoot(normCamp, this.demoDir);
    if (projectState.sourceType === "demo") {
      return sameCanonicalPath(normCamp, this.optDemoDir) || isInsideRoot(normCamp, this.optDemoDir);
    }
    if (isDemoCamp) return false;

    const projLocal = projectState.localPath ? canonicalPath(projectState.localPath) : "";
    const projScopeId = projectState.localPath || projectState.githubSlug || projectState.githubUrl || projectState.projectName || "";
    const projKey = projScopeId ? this.projectScopeKey(projScopeId) : "";
    const inProjDataDir = Boolean(
      projKey &&
        (isInsideRoot(normCamp, path.join(this.projectsDir, projKey)) ||
          isInsideRoot(normCamp, path.join(this.dataDir, "optimizer", projKey)))
    );
    const inProjLocal = Boolean(projLocal && isInsideRoot(normCamp, projLocal));
    const inSanctionedScratch = this._isSanctionedScratchDir(normCamp);

    // Strict canonical containment: campaign dirs MUST reside inside projLocal, the project's own dataDir,
    // or a sanctioned Antigravity/OS scratch directory (with strict project ownership verified below!).
    if (!inProjLocal && !inProjDataDir && !inSanctionedScratch) {
      return false;
    }

    // If campaignDir does not exist yet on disk, allow inside projLocal, project dataDir, or explicit scratch registration
    if (!isDir(normCamp)) {
      if (projLocal && isDir(projLocal) && inProjLocal) return true;
      if (inProjDataDir) return true;
      if (inSanctionedScratch && allowRegisterScratch) return true;
      return false;
    }

    const contract = readJson(path.join(normCamp, "contract.json"), null);
    const discovery = readJson(path.join(normCamp, "discovery_catalog.json"), null);
    const dossier = readJson(path.join(normCamp, "research_dossier.json"), null);
    const customBench = readJson(path.join(normCamp, "custom_benchmark.json"), null);
    const campMeta = readJson(path.join(normCamp, "campaign_meta.json"), null);

    // Guard 1: If any campaign metadata specifies repo_root / project_path, ALL specified roots MUST match canonical projectState.localPath
    const campRootCandidates = [
      contract?.repo_root,
      discovery?.repo_root,
      discovery?.project_path,
      dossier?.repo_root,
      dossier?.project_path,
      customBench?.repo_root,
      customBench?.project_path,
      campMeta?.project_path,
    ].filter((v) => typeof v === "string" && v.trim());

    if (campRootCandidates.length > 0) {
      if (!projLocal) return false;
      for (const campRoot of campRootCandidates) {
        if (!sameCanonicalPath(campRoot, projLocal)) {
          return false;
        }
      }
    }

    // Guard 1B: If campaign_meta.json specifies project_key, it MUST match projKey
    if (campMeta?.project_key && projKey && String(campMeta.project_key) !== projKey) {
      return false;
    }

    // Guard 1C: For sanctioned scratch dirs outside projLocal/dataDir, require verifiable ownership to THIS project
    // (via matching repo_root/project_path, matching campaign_meta.json project_key, explicit registration, or existing scoped registry entry)
    if (inSanctionedScratch && !inProjLocal && !inProjDataDir) {
      const hasVerifiedRoot = campRootCandidates.length > 0;
      const hasVerifiedKey = Boolean(campMeta?.project_key && projKey && String(campMeta.project_key) === projKey);
      if (!hasVerifiedRoot && !hasVerifiedKey && !allowRegisterScratch) {
        const scopedReg = projScopeId ? readJson(path.join(this.projectDirForScope(projScopeId), "optimizer.json"), null) : null;
        const listedInScoped = Boolean(
          scopedReg &&
            ((scopedReg.activeCampaignDir && sameCanonicalPath(scopedReg.activeCampaignDir, normCamp)) ||
              (Array.isArray(scopedReg.recentCampaigns) &&
                scopedReg.recentCampaigns.some((c) => c?.dir && sameCanonicalPath(c.dir, normCamp))))
        );
        if (!listedInScoped) {
          return false;
        }
      }
    }

    // Guard 2: Platform mismatch guard across contract, discovery, dossier, and meta (when both non-empty)
    const projPlat = String(projectState.platform || "").trim().toLowerCase();
    const campPlats = [dossier?.platform, discovery?.platform, contract?.platform, campMeta?.platform]
      .map((v) => String(v || "").trim().toLowerCase())
      .filter((v) => v && v !== "core");
    if (projPlat && projPlat !== "core" && campPlats.some((cp) => cp !== projPlat)) {
      return false;
    }

    // Guard 3: If campaign lives inside a workspace marker dir outside Builder Suite's dataDir, owning root MUST match projectState.localPath
    if (!isInsideRoot(normCamp, this.dataDir) && !inSanctionedScratch) {
      const markerMatch = normCamp.match(/^(.*?)[\\/]\.(?:dd-opt|duodiscover|teamwork-rl-optimize|builder-suite)(?:[\\/]|$)/i);
      if (markerMatch && markerMatch[1]) {
        if (!projLocal || !sameCanonicalPath(markerMatch[1], projLocal)) {
          return false;
        }
      }
    }

    return true;
  }

  _optCampaignRecordedAt(campaignDir, stateObj = null) {
    const candidates = [
      stateObj?.research_dossier?.captured_at,
      stateObj?.research_dossier?.recorded_at,
      stateObj?.research_dossier?.updated_at,
      stateObj?.discovery?.captured_at,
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
          const parsed = readJson(fp, null);
          const jsonTs =
            parsed?.captured_at || parsed?.recorded_at || parsed?.updated_at || parsed?.created_at || "";
          if (jsonTs) {
            const jms = Date.parse(String(jsonTs));
            if (!Number.isNaN(jms) && jms > bestMs) {
              bestMs = jms;
              bestIso = String(jsonTs);
            }
          }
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

  async optExportPdf({ projectScope = null, campaignDir = "", outputPath = "", openAfterExport = true } = {}) {
    const payload = this.buildUnifiedPayload({
      projectScope,
      optOpts: { campaignDir: campaignDir || undefined },
    });
    if (!payload.optimizer?.has_campaign) {
      throw new Error("No optimization assessment found to export yet.");
    }
    const proj = payload.project || {};
    const scopeId =
      (projectScope && String(projectScope).trim()) ||
      proj.localPath ||
      proj.githubSlug ||
      proj.githubUrl ||
      proj.projectName ||
      "";
    const scopeKey = scopeId ? this.projectScopeKey(scopeId) : "";
    const scopedDataDirs = scopeKey
      ? [
          path.join(this.dataDir, "projects", scopeKey),
          path.join(this.dataDir, "optimizer", scopeKey),
        ]
      : [];
    return await exportOptimizerReportPdf({
      project: payload.project,
      workflow: payload.workflow,
      optimizer: payload.optimizer,
      outputPath,
      scopedDataDir: scopedDataDirs[0] || "",
      scopedDataDirs,
      dataDir: this.dataDir,
      demoDir: proj.sourceType === "demo" ? this.demoDir : "",
      openAfterExport,
    });
  }

  // --------------------------------------------------------------------------
  // 5A. OPTIMIZATION CRITERIA & CLOUD USAGE BASELINES (Strictly Per-Project!)
  // --------------------------------------------------------------------------
  optReadCriteria(projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    if (!effScope) return defaultOptimizationCriteria();
    const scopedFile = path.join(this.projectDirForScope(effScope), "optimization-criteria.json");
    return normalizeOptimizationCriteria(readJson(scopedFile, null));
  }

  optSaveCriteria(input = {}, projectScope = null, { reset = false, mirrorToCampaign = true } = {}) {
    const effScope = this._resolveEffectiveProjectScope(projectScope || input?.projectPath || null);
    if (!effScope) {
      throw new Error("Active project scope is required to save optimization criteria.");
    }
    const prev = reset ? defaultOptimizationCriteria() : this.optReadCriteria(effScope);
    const inGoals = input?.goals && typeof input.goals === "object" ? input.goals : {};
    const goals = {
      performance:
        input?.performance !== undefined
          ? Boolean(input.performance)
          : inGoals.performance !== undefined
            ? Boolean(inGoals.performance)
            : prev.goals.performance,
      efficiency:
        input?.efficiency !== undefined
          ? Boolean(input.efficiency)
          : inGoals.efficiency !== undefined
            ? Boolean(inGoals.efficiency)
            : prev.goals.efficiency,
      cost:
        input?.cost !== undefined
          ? Boolean(input.cost)
          : inGoals.cost !== undefined
            ? Boolean(inGoals.cost)
            : prev.goals.cost,
    };
    if (!goals.performance && !goals.efficiency && !goals.cost) {
      throw new Error("Select at least one optimization goal (Performance, Efficiency, or Lower Costs).");
    }

    let tradeoffPriority = prev.tradeoffPriority || "pareto-choose";
    if (input?.tradeoffPriority !== undefined && input.tradeoffPriority !== null) {
      const cand = String(input.tradeoffPriority).trim();
      if (!VALID_TRADEOFF_PRIORITIES.has(cand)) {
        throw new Error(
          `Invalid tradeoffPriority "${cand}". Expected one of: pareto-choose, performance, efficiency, cost.`
        );
      }
      tradeoffPriority = cand;
    }
    if (tradeoffPriority !== "pareto-choose" && !goals[tradeoffPriority]) {
      tradeoffPriority = "pareto-choose";
    }

    const mergedTradeoffs = { ...(prev.perTargetTradeoffs || {}) };
    if (input?.perTargetTradeoffs && typeof input.perTargetTradeoffs === "object" && !Array.isArray(input.perTargetTradeoffs)) {
      for (const [k, v] of Object.entries(input.perTargetTradeoffs)) {
        const key = String(k || "").trim().slice(0, 120);
        if (!key) continue;
        const val = v === null || v === undefined ? "" : String(v).trim().slice(0, 120);
        if (val) mergedTradeoffs[key] = val;
        else delete mergedTradeoffs[key];
      }
    }

    const notes =
      input?.notes !== undefined ? redactPotentialSecrets(input.notes, 1200) : prev.notes || "";
    const confirmed = input?.confirmed !== undefined ? Boolean(input.confirmed) : true;
    const now = utcNow();
    const saved = {
      confirmed,
      confirmedAt: confirmed ? prev.confirmedAt || now : null,
      goals,
      tradeoffPriority,
      notes,
      perTargetTradeoffs: mergedTradeoffs,
      updatedAt: now,
    };

    const scopedFile = path.join(this.projectDirForScope(effScope), "optimization-criteria.json");
    writeJsonAtomic(scopedFile, saved);

    // Mirror cleanly into active campaign directory if one exists and belongs to this exact project
    if (mirrorToCampaign) {
      const projState = this.readProjectState(effScope);
      const campDir = this.optResolveCampaignDir("", effScope);
      if (campDir && isDir(campDir) && this.optCampaignMatchesProject(campDir, projState)) {
        writeJsonAtomic(path.join(campDir, "optimization_criteria.json"), saved);
      }
    }

    return saved;
  }

  optReadCloudBaselines(projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    if (!effScope) return defaultCloudBaselines();
    const scopedFile = path.join(this.projectDirForScope(effScope), "cloud-accounts.json");
    return normalizeCloudBaselines(readJson(scopedFile, null));
  }

  optSaveCloudBaselines(input = {}, projectScope = null, { reset = false, mirrorToCampaign = true } = {}) {
    const effScope = this._resolveEffectiveProjectScope(projectScope || input?.projectPath || null);
    if (!effScope) {
      throw new Error("Active project scope is required to save cloud baselines.");
    }
    const prev = reset ? defaultCloudBaselines() : this.optReadCloudBaselines(effScope);
    const prevById = new Map(prev.providers.map((p) => [p.id, p]));

    let providers = prev.providers;
    if (Array.isArray(input?.providers)) {
      const seen = new Set();
      providers = [];
      for (const rawProv of input.providers) {
        const rawId = String(rawProv?.id || "").trim().toLowerCase();
        const clean = sanitizeCloudProviderAccount(rawProv, prevById.get(rawId) || null);
        if (!clean || seen.has(clean.id)) continue;
        seen.add(clean.id);
        providers.push(clean);
      }
    }

    const hasSignedIn = providers.some((p) => !p.skipped && p.authStatus === "signed-in");
    let baselineMode = prev.baselineMode || (hasSignedIn ? "live-cloud" : "estimates-only");
    if (input?.baselineMode !== undefined && input.baselineMode !== null) {
      const cand = String(input.baselineMode).trim();
      if (!VALID_CLOUD_BASELINE_MODES.has(cand)) {
        throw new Error(`Invalid baselineMode "${cand}". Expected "live-cloud" or "estimates-only".`);
      }
      baselineMode = cand;
    }

    const customMonthlyBudgetUsd =
      input?.customMonthlyBudgetUsd !== undefined
        ? sanitizeOptionalSpend(input.customMonthlyBudgetUsd)
        : prev.customMonthlyBudgetUsd;
    const billingNotes =
      input?.billingNotes !== undefined
        ? redactPotentialSecrets(input.billingNotes, 1200)
        : prev.billingNotes || "";
    const confirmed = input?.confirmed !== undefined ? Boolean(input.confirmed) : true;
    const now = utcNow();
    const saved = {
      confirmed,
      confirmedAt: confirmed ? prev.confirmedAt || now : null,
      checkedAt: input?.checkedAt ?? (reset ? null : prev.checkedAt || now),
      baselineMode,
      providers,
      customMonthlyBudgetUsd,
      billingNotes,
      updatedAt: now,
    };

    const scopedFile = path.join(this.projectDirForScope(effScope), "cloud-accounts.json");
    writeJsonAtomic(scopedFile, saved);

    // Mirror cleanly into active campaign directory if one exists and belongs to this exact project
    if (mirrorToCampaign) {
      const projState = this.readProjectState(effScope);
      const campDir = this.optResolveCampaignDir("", effScope);
      if (campDir && isDir(campDir) && this.optCampaignMatchesProject(campDir, projState)) {
        writeJsonAtomic(path.join(campDir, "cloud_baselines.json"), saved);
      }
    }

    return saved;
  }

  optDetectCloudProviders({ projectScope = null, extraProviderIds = [], probeAuth = true } = {}) {
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    if (!effScope) {
      return {
        ...defaultCloudBaselines(),
        supportedProviders: SUPPORTED_CLOUD_PROVIDERS,
      };
    }

    const projState = this.readProjectState(effScope);
    const prev = this.optReadCloudBaselines(effScope);
    const prevById = new Map(prev.providers.map((p) => [p.id, p]));
    const now = utcNow();

    const extraClean = (Array.isArray(extraProviderIds) ? extraProviderIds : [])
      .map((id) => String(id || "").trim().toLowerCase())
      .filter((id) => VALID_CLOUD_PROVIDER_IDS.has(id));

    // Demo mode NEVER probes real host cloud accounts — returns clean anonymized demo providers!
    if (projState.sourceType === "demo") {
      const demoSeed = [
        {
          id: "gcp",
          detectedInCode: true,
          addedManually: false,
          detectedServices: ["Cloud Storage", "Transcoder API", "Firestore"],
          detectedCostDrivers: [
            "Cloud Storage egress (180 GB/mo)",
            "Transcoder API (12k jobs/mo)",
            "Firestore enabled",
          ],
          evidence: ["firebase.json", "@google-cloud/storage in package.json"],
          authStatus: "signed-in",
          accountLabel: "kestrel-media-demo · dev@kestrel.demo",
          monthlySpendUsd: 420,
          usageSummary: "180 GB/mo Cloud Storage egress · 12k transcoder jobs/mo",
          skipped: false,
          checkedAt: now,
        },
        {
          id: "cloudflare",
          detectedInCode: true,
          addedManually: false,
          detectedServices: ["Workers", "R2"],
          detectedCostDrivers: ["Workers requests (4.2M/mo)", "R2 buckets (preview-cache)"],
          evidence: ["wrangler.toml", "wrangler in package.json"],
          authStatus: "signed-in",
          accountLabel: "kestrel-cdn-demo · dev@kestrel.demo",
          monthlySpendUsd: 85,
          usageSummary: "4.2M Workers requests/mo · R2 preview cache",
          skipped: false,
          checkedAt: now,
        },
      ];
      const byId = new Map();
      for (const d of demoSeed) {
        const old = prevById.get(d.id);
        byId.set(
          d.id,
          sanitizeCloudProviderAccount({
            ...d,
            monthlySpendUsd: old?.monthlySpendUsd !== undefined ? old.monthlySpendUsd : d.monthlySpendUsd,
            usageSummary: old?.usageSummary || d.usageSummary,
            detectedCostDrivers:
              Array.isArray(old?.detectedCostDrivers) && old.detectedCostDrivers.length > 0
                ? old.detectedCostDrivers
                : d.detectedCostDrivers,
            baselineNote: old?.baselineNote || "",
            skipped: old?.skipped ?? d.skipped,
          })
        );
      }
      for (const old of prev.providers) {
        if (!byId.has(old.id)) byId.set(old.id, sanitizeCloudProviderAccount({ ...old, checkedAt: now }));
      }
      for (const extraId of extraClean) {
        if (byId.has(extraId)) continue;
        const spec = SUPPORTED_CLOUD_PROVIDER_MAP.get(extraId);
        byId.set(
          extraId,
          sanitizeCloudProviderAccount({
            id: extraId,
            detectedInCode: false,
            addedManually: true,
            authStatus: spec?.kind === "api" ? "dashboard-only" : "not-signed-in",
            accountLabel: "",
            checkedAt: now,
          })
        );
      }
      return this.optSaveCloudBaselines(
        {
          checkedAt: now,
          baselineMode: prev.baselineMode || "live-cloud",
          providers: [...byId.values()].filter(Boolean),
          customMonthlyBudgetUsd: prev.customMonthlyBudgetUsd,
          billingNotes: prev.billingNotes,
          confirmed: prev.confirmed,
        },
        effScope
      );
    }

    const prevManualIds = prev.providers.filter((p) => p.addedManually).map((p) => p.id);
    const combinedExtras = [...new Set([...prevManualIds, ...extraClean])];
    const folderToScan =
      projState.localPath && isDir(projState.localPath)
        ? projState.localPath
        : isDir(effScope)
          ? effScope
          : "";

    const detected = detectCloudProviders(folderToScan, {
      probeAuth: probeAuth !== false,
      extraProviderIds: combinedExtras,
    });

    const mergedProviders = detected.providers.map((p) => {
      const old = prevById.get(p.id);
      return sanitizeCloudProviderAccount({
        ...p,
        addedManually: p.detectedInCode ? false : Boolean(old?.addedManually || extraClean.includes(p.id)),
        monthlySpendUsd: old?.monthlySpendUsd !== undefined ? old.monthlySpendUsd : p.monthlySpendUsd,
        usageSummary: old?.usageSummary || p.usageSummary,
        detectedCostDrivers:
          Array.isArray(old?.detectedCostDrivers) && old.detectedCostDrivers.length > 0
            ? old.detectedCostDrivers
            : p.detectedCostDrivers || [],
        baselineNote: old?.baselineNote || p.baselineNote || "",
        skipped: old?.skipped ?? false,
      });
    });

    const anySignedIn = mergedProviders.some((p) => !p.skipped && p.authStatus === "signed-in");
    const nextMode = prev.confirmed
      ? prev.baselineMode
      : anySignedIn
        ? "live-cloud"
        : prev.baselineMode || "estimates-only";

    return this.optSaveCloudBaselines(
      {
        checkedAt: detected.checkedAt,
        baselineMode: nextMode,
        providers: mergedProviders,
        customMonthlyBudgetUsd: prev.customMonthlyBudgetUsd,
        billingNotes: prev.billingNotes,
        confirmed: prev.confirmed,
      },
      effScope
    );
  }

  optCollectCloudBaselines({ projectScope = null } = {}) {
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    if (!effScope) {
      throw new Error("Active project scope is required to collect cloud usage baselines.");
    }
    const projState = this.readProjectState(effScope);
    let current = this.optReadCloudBaselines(effScope);
    if (!Array.isArray(current.providers) || current.providers.length === 0) {
      current = this.optDetectCloudProviders({ projectScope: effScope, probeAuth: true });
    }

    const folderPath =
      projState.localPath && isDir(projState.localPath)
        ? projState.localPath
        : isDir(effScope)
          ? effScope
          : "";

    const collected = collectCloudUsageBaselines({
      folderPath,
      providers: current.providers,
      isDemo: projState.sourceType === "demo",
    });

    const byId = new Map((collected.results || []).map((r) => [r.id, r]));
    const mergedProviders = current.providers.map((prov) => {
      const res = byId.get(prov.id);
      if (!res) return prov;
      const userHasSpend = prov.monthlySpendUsd !== null && prov.monthlySpendUsd !== undefined;
      const hasMeasuredSpend =
        typeof res.monthlySpendUsd === "number" && Number.isFinite(res.monthlySpendUsd) && res.monthlySpendUsd >= 0;
      const nextSpend =
        res.authoritativeSpend && hasMeasuredSpend
          ? res.monthlySpendUsd
          : !userHasSpend && hasMeasuredSpend
            ? res.monthlySpendUsd
            : prov.monthlySpendUsd;
      const nextSummary =
        res.collected && res.usageSummary ? res.usageSummary : prov.usageSummary || "";
      const nextDrivers =
        Array.isArray(res.detectedCostDrivers) && res.detectedCostDrivers.length > 0
          ? res.detectedCostDrivers
          : prov.detectedCostDrivers || [];
      return sanitizeCloudProviderAccount(
        {
          ...prov,
          usageSummary: nextSummary,
          detectedCostDrivers: nextDrivers,
          monthlySpendUsd: nextSpend,
          baselineNote: res.note || prov.baselineNote || "",
          checkedAt: collected.collectedAt,
        },
        prov
      );
    });

    const anyCollectedLive = (collected.results || []).some((r) => r.collected);
    const anySignedIn = mergedProviders.some((p) => !p.skipped && p.authStatus === "signed-in");
    const nextMode = current.confirmed
      ? current.baselineMode
      : anyCollectedLive || anySignedIn
        ? "live-cloud"
        : current.baselineMode || "estimates-only";

    const saved = this.optSaveCloudBaselines(
      {
        checkedAt: collected.collectedAt,
        baselineMode: nextMode,
        providers: mergedProviders,
        customMonthlyBudgetUsd: current.customMonthlyBudgetUsd,
        billingNotes: current.billingNotes,
        confirmed: current.confirmed,
      },
      effScope
    );

    return {
      ...saved,
      collection: collected,
    };
  }

  // --------------------------------------------------------------------------
  // 5B. CUSTOM BENCHMARK SETUP & SHA-256 HASH LOCK (Strictly Per-Project!)
  // --------------------------------------------------------------------------
  optReadBenchmarkPlan(projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    if (!effScope) return defaultCustomBenchmark();
    const scopedFile = path.join(this.projectDirForScope(effScope), "custom-benchmark.json");
    const saved = normalizeCustomBenchmark(readJson(scopedFile, null));
    const projState = this.readProjectState(effScope);
    const criteria = this.optReadCriteria(effScope);

    // Upgrade older saved plans lacking plain-English bullets or a unified package concept when not locked
    const folder = projState.localPath && isDir(projState.localPath)
      ? projState.localPath
      : isDir(effScope)
        ? effScope
        : "";
    if (!saved.checkedAt && !saved.confirmed) {
      if (folder && projState.sourceType !== "demo") {
        const scan = detectProjectBenchmarks(folder);
        const recPkg = synthesizeRecommendedBenchmarkConcept(projState, criteria, scan.items, folder);
        return {
          ...saved,
          checkedAt: utcNow(),
          detectedBenchmarks: scan.items,
          filteredOutCount: scan.filteredOutCount,
          selectionGuidance: scan.selectionGuidance,
          recommendedPackage: recPkg,
          useRecommendedPackage: true,
          includeCustom: false,
          publishToGithubAtEnd: true,
          githubPublishRepoName: saved.githubPublishRepoName || recPkg.packageSlug,
          mode: "build-custom",
          selectedExisting: [],
        };
      }
    }
    if (!saved.confirmed && saved.status !== "locked") {
      const recPkg = synthesizeRecommendedBenchmarkConcept(projState, criteria, saved.detectedBenchmarks, folder);
      const enrichedDetected = (saved.detectedBenchmarks || []).map((d) =>
        Array.isArray(d.bullets) && d.bullets.length > 0
          ? d
          : { ...d, ...explainDetectedBenchmarkPlainEnglish(d) }
      );
      return {
        ...saved,
        detectedBenchmarks: enrichedDetected,
        recommendedPackage: recPkg,
        githubPublishRepoName: saved.githubPublishRepoName || recPkg.packageSlug,
      };
    }
    if (!saved.recommendedPackage) {
      const recPkg = synthesizeRecommendedBenchmarkConcept(projState, criteria, saved.detectedBenchmarks, folder);
      return {
        ...saved,
        recommendedPackage: recPkg,
        githubPublishRepoName: saved.githubPublishRepoName || recPkg.packageSlug,
      };
    }
    return saved;
  }

  isBenchmarkSetupComplete(bench) {
    return isBenchmarkSetupComplete(bench);
  }

  _optResolveMatchingCampaignDir(effScope, { ignoreStaleForFresh = true } = {}) {
    const projState = this.readProjectState(effScope);
    const campDir = this.optResolveCampaignDir("", effScope);
    if (!campDir || !isDir(campDir) || !this.optCampaignMatchesProject(campDir, projState)) {
      return "";
    }
    if (ignoreStaleForFresh && projState.sourceType !== "demo") {
      const wf = this.readWorkflowState(effScope);
      // Right after Reset (before workflow confirmed), do not bind fresh wizard steps to a prior campaign on disk
      if (!wf?.confirmed) {
        return "";
      }
      // On a fresh assessment run, ignore older historical campaigns from prior sessions so their locked
      // custom_benchmark.json never blocks or gets overwritten by the new fresh run!
      if (wf.assessmentDecision !== "reuse") {
        const wfTs = Date.parse(wf.confirmedAt || "");
        const campIso = this._optCampaignRecordedAt(campDir, null);
        const campTs = Date.parse(campIso || "");
        if (!Number.isNaN(wfTs) && !Number.isNaN(campTs) && campTs < wfTs - 5000) {
          return "";
        }
      }
    }
    return campDir;
  }

  optDetectBenchmarks(projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    if (!effScope) return defaultCustomBenchmark();
    const prev = this.optReadBenchmarkPlan(effScope);
    const matchingCampDir = this._optResolveMatchingCampaignDir(effScope);
    const campBench = matchingCampDir ? readJson(path.join(matchingCampDir, "custom_benchmark.json"), null) : null;
    const campIsLocked = Boolean(
      campBench && typeof campBench === "object" && String(campBench.status || "").trim().toLowerCase() === "locked"
    );
    if (prev.status === "locked" || campIsLocked) {
      return prev.status === "locked" ? prev : normalizeCustomBenchmark(campBench);
    }
    const projState = this.readProjectState(effScope);
    const criteria = this.optReadCriteria(effScope);
    const folder = projState.localPath && isDir(projState.localPath)
      ? projState.localPath
      : isDir(effScope)
        ? effScope
        : "";
    const scan = folder
      ? detectProjectBenchmarks(folder)
      : { items: [], filteredOutCount: 0, selectionGuidance: "" };
    const recPkg = synthesizeRecommendedBenchmarkConcept(projState, criteria, scan.items, folder);
    const now = utcNow();
    const validKeySet = new Set(scan.items.map((d) => d.command || d.path || d.id).filter(Boolean));
    // Never blindly pre-check 20 detected scripts! Preserve user picks if already confirmed, otherwise default to Recommended Unified Package
    const nextSelected = prev.confirmed
      ? (prev.selectedExisting || []).filter((k) => validKeySet.has(k))
      : [];
    const nextUseRecommended = prev.confirmed ? prev.useRecommendedPackage : true;
    const nextIncludeCustom = prev.confirmed ? prev.includeCustom : Boolean(prev.customWorkflow);
    const nextMode = deriveBenchmarkModeFromMix({
      useRecommendedPackage: nextUseRecommended,
      includeCustom: nextIncludeCustom,
      selectedExisting: nextSelected,
      externalRepos: prev.externalRepos,
      fallbackMode: "build-custom",
    });
    return this.optSaveBenchmarkPlan(
      {
        ...prev,
        checkedAt: now,
        detectedBenchmarks: scan.items,
        filteredOutCount: scan.filteredOutCount,
        selectionGuidance: scan.selectionGuidance,
        recommendedPackage: recPkg,
        useRecommendedPackage: nextUseRecommended,
        includeCustom: nextIncludeCustom,
        githubPublishRepoName: prev.githubPublishRepoName || recPkg.packageSlug,
        mode: nextMode,
        selectedExisting: nextSelected,
      },
      effScope
    );
  }

  optSaveBenchmarkPlan(
    input = {},
    projectScope = null,
    { reset = false, mirrorToCampaign = true, allowUnlock = false, fromApproval = false } = {}
  ) {
    const effScope = this._resolveEffectiveProjectScope(projectScope || input?.projectPath || null);
    if (!effScope) {
      throw new Error("Active project scope is required to save benchmark plan.");
    }
    const prev = reset ? defaultCustomBenchmark() : this.optReadBenchmarkPlan(effScope);
    const matchingCampDir = this._optResolveMatchingCampaignDir(effScope);
    const campBenchPath = matchingCampDir ? path.join(matchingCampDir, "custom_benchmark.json") : "";
    const campBench = campBenchPath ? readJson(campBenchPath, null) : null;
    const campIsLocked = Boolean(
      campBench && typeof campBench === "object" && String(campBench.status || "").trim().toLowerCase() === "locked"
    );
    const prevIsLocked = prev.status === "locked";

    // Anti-gaming guard: once locked (either in scoped state OR in campDir/custom_benchmark.json on disk),
    // refuse ALL mutations via opt_save_benchmark_plan unless explicitly invoked with allowUnlock (UI revise/approve).
    if (!reset && (prevIsLocked || campIsLocked) && !allowUnlock) {
      throw new Error(
        "BENCHMARK_ALREADY_LOCKED: Cannot modify a SHA-256 hash-locked benchmark plan via opt_save_benchmark_plan. Use Builder Suite's user-approved Modify / Revise action instead."
      );
    }

    const now = utcNow();
    const explicitModeOnly =
      input?.mode !== undefined &&
      input?.useRecommendedPackage === undefined &&
      input?.includeCustom === undefined;
    const explicitModeLower = explicitModeOnly ? String(input.mode || "").toLowerCase() : "";
    const explicitBuildsHarness = explicitModeLower === "build-custom" || explicitModeLower === "both";
    const nextUseRecommended =
      input?.useRecommendedPackage !== undefined
        ? Boolean(input.useRecommendedPackage)
        : explicitModeLower === "existing"
          ? false
          : explicitBuildsHarness && !prev.useRecommendedPackage && !prev.includeCustom && !input?.customWorkflow && !(Array.isArray(input?.proposedFiles) && input.proposedFiles.length > 0)
            ? true
            : prev.useRecommendedPackage;
    const nextIncludeCustom =
      input?.includeCustom !== undefined
        ? Boolean(input.includeCustom)
        : explicitModeLower === "existing"
          ? false
          : explicitBuildsHarness && !nextUseRecommended && !prev.includeCustom
            ? true
            : prev.includeCustom;
    const unlockingToNonLocked = Boolean(
      allowUnlock && input?.status && String(input.status).trim().toLowerCase() !== "locked"
    );
    const merged = normalizeCustomBenchmark({
      ...prev,
      ...input,
      useRecommendedPackage: nextUseRecommended,
      includeCustom: nextIncludeCustom,
      detectedBenchmarks: Array.isArray(input?.detectedBenchmarks)
        ? input.detectedBenchmarks
        : prev.detectedBenchmarks,
      recommendedPackage:
        input?.recommendedPackage !== undefined ? input.recommendedPackage : prev.recommendedPackage,
      externalRepos: Array.isArray(input?.externalRepos) ? input.externalRepos : prev.externalRepos,
      userWaitMoments: Array.isArray(input?.userWaitMoments)
        ? input.userWaitMoments
        : prev.userWaitMoments,
      selectedExisting: Array.isArray(input?.selectedExisting)
        ? input.selectedExisting
        : prev.selectedExisting,
      proposedFiles: Array.isArray(input?.proposedFiles)
        ? input.proposedFiles
        : prev.proposedFiles,
      lockedAt: unlockingToNonLocked ? null : input?.lockedAt !== undefined ? input.lockedAt : prev.lockedAt,
      lockedFiles: unlockingToNonLocked
        ? {}
        : (reset || fromApproval) && input?.lockedFiles && typeof input.lockedFiles === "object"
          ? input.lockedFiles
          : prev.lockedFiles,
      calibration: input?.calibration !== undefined ? input.calibration : prev.calibration,
      confirmed: input?.confirmed !== undefined ? Boolean(input.confirmed) : prev.confirmed,
      confirmedAt:
        input?.confirmed === true
          ? prev.confirmedAt || now
          : input?.confirmed === false
            ? null
            : prev.confirmedAt,
      updatedAt: now,
    });
    if (merged.confirmed && (merged.mode === "build-custom" || merged.mode === "both") && merged.status === "idle") {
      merged.status = "designing";
    }
    // Existing-benchmark mode never produces a SHA-256 hash lock over empty files:
    // confirming mode="existing" sets status="ready", confirmed=true, lockedFiles={}.
    if (
      merged.mode === "existing" &&
      (merged.confirmed || merged.status === "ready" || merged.status === "locked")
    ) {
      merged.status = "ready";
      merged.confirmed = true;
      merged.confirmedAt = merged.confirmedAt || now;
      merged.lockedAt = null;
      merged.lockedFiles = {};
    }

    // Anti-gaming guard: custom harnesses MUST be hash-locked via user-clicked optApproveCustomBenchmark
    // and status="locked" MUST NEVER be persisted with empty lockedFiles.
    const mergedLockedCount = Object.keys(merged.lockedFiles || {}).length;
    if (!reset && !fromApproval && merged.status === "locked") {
      throw new Error(
        'Cannot set status="locked" via opt_save_benchmark_plan. Publish status="ready-for-approval" so the user can review and SHA-256 hash-lock it in Builder Suite.'
      );
    }
    if (merged.status === "locked" && mergedLockedCount === 0) {
      throw new Error(
        'CUSTOM_BENCHMARK_EMPTY_LOCK: Cannot persist status="locked" with empty lockedFiles.'
      );
    }

    const scopedFile = path.join(this.projectDirForScope(effScope), "custom-benchmark.json");
    writeJsonAtomic(scopedFile, merged);

    // Mirror to active campaign directory in dd_campaign.py schema if one belongs to this project
    // Never overwrite a locked campDir/custom_benchmark.json without allowUnlock!
    if (mirrorToCampaign && matchingCampDir) {
      if (campIsLocked && !allowUnlock) {
        throw new Error(
          "BENCHMARK_ALREADY_LOCKED: Refusing to overwrite SHA-256 hash-locked campaign custom_benchmark.json without explicit unlock."
        );
      }
      writeJsonAtomic(campBenchPath, {
        mode: merged.mode,
        detected_benchmarks: merged.detectedBenchmarks,
        filtered_out_count: merged.filteredOutCount,
        selection_guidance: merged.selectionGuidance,
        recommended_package: merged.recommendedPackage,
        use_recommended_package: merged.useRecommendedPackage,
        include_custom: merged.includeCustom,
        external_repos: merged.externalRepos,
        user_wait_moments: merged.userWaitMoments,
        publish_to_github_at_end: merged.publishToGithubAtEnd,
        github_publish_repo_name: merged.githubPublishRepoName,
        github_publish_visibility: merged.githubPublishVisibility,
        selected_existing: merged.selectedExisting,
        custom_name: merged.customName,
        custom_workflow: merged.customWorkflow,
        custom_metric: merged.customMetric,
        custom_unit: merged.customUnit,
        custom_direction: merged.customDirection,
        custom_workload: merged.customWorkload,
        custom_command: merged.proposedCommand,
        custom_files: merged.proposedFiles,
        save_location: merged.saveLocation,
        status: merged.status,
        confirmed: merged.confirmed,
        confirmed_at: merged.confirmedAt,
        locked_at: merged.lockedAt,
        calibration: merged.calibration
          ? {
              count: merged.calibration.count,
              runs: merged.calibration.runs,
              mean: merged.calibration.mean,
              median: merged.calibration.median,
              stdev: merged.calibration.stdev,
              cv_pct: merged.calibration.cvPct,
              max_cv_pct: merged.calibration.maxCvPct,
              stable: merged.calibration.stable,
            }
          : null,
        locked_files: merged.lockedFiles,
        updated_at: merged.updatedAt,
      });
    }
    return merged;
  }

  optApproveCustomBenchmark(input = {}, projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope || input?.projectPath || null);
    if (!effScope) {
      throw new Error("Active project scope is required to approve custom benchmark.");
    }
    const prev = this.optReadBenchmarkPlan(effScope);
    const action = String(input?.action || "approve").trim().toLowerCase();
    const userNotes = redactPotentialSecrets(input?.userNotes || "", 600);
    const now = utcNow();
    const isCustomMode = prev.mode === "build-custom" || prev.mode === "both";

    if (action === "revise") {
      return this.optSaveBenchmarkPlan(
        {
          ...prev,
          status: isCustomMode ? "designing" : "draft",
          confirmed: isCustomMode,
          lockedAt: null,
          lockedFiles: {},
          userNotes: userNotes || prev.userNotes,
        },
        effScope,
        { allowUnlock: true, fromApproval: true }
      );
    }

    // Existing-benchmark mode confirms as status="ready" with lockedFiles={} (never status="locked")
    if (!isCustomMode) {
      return this.optSaveBenchmarkPlan(
        {
          ...prev,
          status: "ready",
          confirmed: true,
          confirmedAt: prev.confirmedAt || now,
          lockedAt: null,
          lockedFiles: {},
          userNotes: userNotes || prev.userNotes,
        },
        effScope,
        { allowUnlock: true, fromApproval: true }
      );
    }

    // Custom benchmark modes ("build-custom" / "both") strictly require:
    // 1. Non-empty proposedFiles inside project root
    // 2. Server-verified calibration with >= 4 numeric runs AND stable === true
    // 3. Zero overlap between locked benchmark files and contract.json allowlist / target_files
    if (!Array.isArray(prev.proposedFiles) || prev.proposedFiles.length === 0) {
      throw new Error(
        "Cannot approve & SHA-256 hash-lock custom benchmark: proposedFiles must list at least one benchmark script or fixture file."
      );
    }

    const cal = prev.calibration;
    if (!cal || !Array.isArray(cal.runs) || cal.runs.length < 4 || cal.count < 4) {
      throw new Error(
        `Cannot approve & SHA-256 hash-lock custom benchmark: calibration requires >= 4 untouched numeric runs (got ${cal?.runs?.length ?? 0}). Run calibration passes and publish via opt_save_benchmark_plan first.`
      );
    }
    if (cal.stable !== true) {
      throw new Error(
        `Cannot approve & SHA-256 hash-lock custom benchmark: calibration is unstable (CV ${cal.cvPct ?? "n/a"}% exceeds ${cal.maxCvPct ?? MAX_BENCHMARK_CV_PCT}% threshold). Stabilize or revise the benchmark first.`
      );
    }

    // Clear any stale prev.lockedFiles and compute fresh SHA-256 digests strictly inside localPath
    const projState = this.readProjectState(effScope);
    const rootDir = projState.localPath && isDir(projState.localPath) ? canonicalPath(projState.localPath) : "";
    if (!rootDir) {
      throw new Error(
        "Cannot approve & SHA-256 hash-lock custom benchmark: active project has no local workspace directory on disk."
      );
    }
    const lockedFiles = {};
    const fileErrors = [];
    for (const rel of prev.proposedFiles) {
      const normRel = canonicalRelPath(rel);
      if (!normRel || normRel === "." || normRel === ".." || normRel.startsWith("../") || path.isAbsolute(rel)) {
        fileErrors.push(`Invalid or escaping benchmark file path: "${rel}"`);
        continue;
      }
      const abs = path.resolve(rootDir, normRel);
      const canonAbs = canonicalPath(abs);
      if (!isInsideRoot(canonAbs, rootDir)) {
        fileErrors.push(`Benchmark file "${rel}" escapes project root (or symlink escape).`);
        continue;
      }
      if (!isFile(canonAbs)) {
        fileErrors.push(`Benchmark file "${normRel}" does not exist on disk inside ${rootDir}.`);
        continue;
      }
      const canonicalRel = path.relative(rootDir, canonAbs).replace(/\\/g, "/");
      const digest = crypto.createHash("sha256").update(fs.readFileSync(canonAbs)).digest("hex");
      lockedFiles[canonicalRel] = digest;
    }

    if (fileErrors.length > 0) {
      throw new Error(`Cannot approve & SHA-256 hash-lock custom benchmark: ${fileErrors.join("; ")}`);
    }
    if (Object.keys(lockedFiles).length === 0) {
      throw new Error(
        "Cannot approve & SHA-256 hash-lock custom benchmark: no proposed benchmark file exists on disk inside the project folder to hash."
      );
    }

    // Anti-gaming guard: check campDir/contract.json allowlist / target_files for overlap
    const matchingCampDir = this._optResolveMatchingCampaignDir(effScope);
    if (matchingCampDir) {
      const contract = readJson(path.join(matchingCampDir, "contract.json"), null);
      if (contract && typeof contract === "object") {
        const editablePatterns = [
          ...(Array.isArray(contract.allowlist) ? contract.allowlist : []),
          ...(Array.isArray(contract.target_files) ? contract.target_files : []),
        ].filter((p) => typeof p === "string" && p.trim());
        if (editablePatterns.length > 0) {
          const overlaps = findAllowlistBenchmarkOverlaps(Object.keys(lockedFiles), editablePatterns, rootDir);
          if (overlaps.length > 0) {
            throw new Error(
              `ANTI_GAMING_ALLOWLIST_OVERLAP: Existing contract.json allowlist grants write access to custom benchmark file(s): ${overlaps.join(", ")}. Remove benchmark script/fixture paths from the editable allowlist before locking.`
            );
          }
        }
      }
    }

    return this.optSaveBenchmarkPlan(
      {
        ...prev,
        proposedFiles: Object.keys(lockedFiles).sort(),
        status: "locked",
        confirmed: true,
        lockedAt: now,
        lockedFiles,
        userNotes: userNotes || prev.userNotes,
      },
      effScope,
      { allowUnlock: true, fromApproval: true }
    );
  }

  optSaveLaunchPlan(input = {}, projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope || input?.projectPath || null);
    const resolved = this.optResolveCampaignDir(input?.campaignDir || "", effScope);
    if (!resolved) {
      throw new Error("No active Optimizer campaign directory.");
    }

    let selectedProjects = Array.isArray(input?.selected_projects) ? [...input.selected_projects] : [];
    if (selectedProjects.length === 0 && Array.isArray(input?.selectedItemIds) && input.selectedItemIds.length > 0) {
      const discovery = readJson(path.join(resolved, "discovery_catalog.json"), null);
      const discItems = Array.isArray(discovery?.items) ? discovery.items : [];
      const discById = new Map(discItems.map((it) => [it.id, it]));
      selectedProjects = input.selectedItemIds
        .map((rawId) => String(rawId || "").trim())
        .filter(Boolean)
        .map((id) => {
          const item = discById.get(id);
          return {
            id,
            title: item?.title || id,
            category: item?.category || "codebase",
            benchmark_metric: item?.benchmark_metric || "",
            hours: Number(item?.estimated_hours || 1.0),
            fleet_size: Number(item?.fleet_size || 2),
            allow_quality_degradation: false,
          };
        });
    }
    if (!selectedProjects.length) {
      throw new Error("Select at least one target before launching.");
    }

    const prevCriteria = this.optReadCriteria(effScope);
    if (input?.perTargetTradeoffs && Object.keys(input.perTargetTradeoffs).length > 0) {
      this.optSaveCriteria(
        {
          perTargetTradeoffs: input.perTargetTradeoffs,
          confirmed: prevCriteria.confirmed,
        },
        effScope
      );
    }

    const effectiveTradeoffs = this.optReadCriteria(effScope).perTargetTradeoffs || {};
    const pilotMode = Boolean(input?.pilotMode);
    const pilotTargetId = String(
      input?.pilotTargetId || (pilotMode ? selectedProjects[0]?.id || "" : "")
    ).trim();
    const selectedGoal = input?.selected_goal ?? input?.goalChoice ?? null;
    const totals = estimateSelectionTotals(selectedProjects, input?.assembly_addon);

    const selRecord = {
      submitted_at: utcNow(),
      required_model: REQUIRED_OPTIMIZER_MODEL,
      preset_id: String(input?.preset_id || (pilotMode ? "pilot" : "custom")),
      optimize_everything: Boolean(input?.optimize_everything),
      selected_goal: selectedGoal,
      pilotMode,
      pilotTargetId,
      selected_projects: selectedProjects,
      assembly_addon: input?.assembly_addon || { enabled: false },
      caps: input?.caps || {},
      per_target_tradeoffs: effectiveTradeoffs,
      totals,
    };

    writeJsonAtomic(path.join(resolved, "user_selection.json"), selRecord);
    writeTextAtomic(path.join(resolved, "selection_ready.flag"), utcNow() + "\n");

    const modeTag = pilotMode
      ? `Pilot 1 Target First (${pilotTargetId || selectedProjects[0]?.id})`
      : `${selectedProjects.length} targets`;
    this.optAppendThreadMessage(
      resolved,
      "user",
      `Confirmed RL launch plan (${modeTag} · ${totals.total_wall_hours}h · ~${totals.ultra_5x_weekly_pct.nominal}% U5x / ~${totals.ultra_20x_weekly_pct.nominal}% U20x · goal=${selectedGoal || "default"}).`,
      "launch"
    );

    return {
      campaignDir: resolved,
      selection: selRecord,
      totals,
    };
  }

  optBuildState(explicitDir = "", projectScope = null) {
    const projState = this.readProjectState(projectScope);
    const criteria = this.optReadCriteria(projectScope);
    const cloudBaselines = this.optReadCloudBaselines(projectScope);
    const customBenchmark = this.optReadBenchmarkPlan(projectScope);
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
        criteria,
        cloudBaselines,
        customBenchmark,
        supportedCloudProviders: SUPPORTED_CLOUD_PROVIDERS,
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
      const effectiveCriteria =
        !criteria.confirmed && state?.optimization_criteria?.confirmed
          ? normalizeOptimizationCriteria(state.optimization_criteria)
          : criteria;
      return {
        ...state,
        has_campaign: true,
        campaign_label: path.basename(campaignDir),
        assessment_recorded_at: recordedAt,
        criteria: effectiveCriteria,
        cloudBaselines,
        customBenchmark,
        supportedCloudProviders: SUPPORTED_CLOUD_PROVIDERS,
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
        criteria,
        cloudBaselines,
        customBenchmark,
        supportedCloudProviders: SUPPORTED_CLOUD_PROVIDERS,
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
  _ecPathAllowedForProject(candidatePath, projPath) {
    if (!candidatePath || !projPath) return false;
    const canonProj = canonicalPath(projPath);
    if (!canonProj) return false;
    const qaRoot = path.join(canonProj, this.engines.ecProject.QA_DIR);
    if (isInsideRoot(candidatePath, qaRoot)) return true;
    if (isInsideRoot(canonProj, this.ecDemoRoot) && isInsideRoot(candidatePath, this.ecDemoRoot)) return true;
    return false;
  }

  ecReadRegistry(projectScope = null) {
    const scopeStr = this._resolveEffectiveProjectScope(projectScope);
    if (!scopeStr) {
      return { activeTargetId: null, pinnedByUser: false, targets: [] };
    }
    const scopedFile = path.join(this.projectDirForScope(scopeStr), "error-checker.json");
    const scoped = readJson(scopedFile, null);
    if (scoped) {
      return {
        activeTargetId: scoped.activeTargetId || null,
        pinnedByUser: Boolean(scoped.pinnedByUser),
        targets: Array.isArray(scoped.targets) ? scoped.targets : [],
      };
    }
    // Check legacy global registry ONLY for targets whose canonical project equals this project's canonical localPath
    const projState = this.readProjectState(scopeStr);
    const localRoot = projState.localPath
      ? canonicalPath(projState.localPath)
      : isDir(scopeStr)
        ? canonicalPath(scopeStr)
        : "";
    if (localRoot) {
      const legacy = readJson(this.ecRegistryFile, null);
      const legacyTargets = Array.isArray(legacy?.targets) ? legacy.targets : [];
      const migrated = legacyTargets.filter(
        (t) =>
          t &&
          t.id &&
          t.project &&
          sameCanonicalPath(t.project, localRoot) &&
          ((t.session && this._ecPathAllowedForProject(t.session, localRoot)) ||
            (t.run && this._ecPathAllowedForProject(t.run, localRoot)))
      );
      if (migrated.length > 0) {
        const activeId =
          legacy?.activeTargetId && migrated.some((t) => t.id === legacy.activeTargetId)
            ? legacy.activeTargetId
            : migrated[0].id;
        const migratedReg = { activeTargetId: activeId, pinnedByUser: false, targets: migrated.slice(0, 10) };
        writeJsonAtomic(scopedFile, migratedReg);
        if (legacy && legacy.activeTargetId !== null) {
          writeJsonAtomic(this.ecRegistryFile, {
            activeTargetId: null,
            targets: legacyTargets.slice(0, 12),
          });
        }
        return migratedReg;
      }
    }
    // Never fall back to another project's legacy global error-checker/sessions.json!
    return { activeTargetId: null, pinnedByUser: false, targets: [] };
  }

  ecRememberTarget(target, projectScope = null, { pinnedByUser = false } = {}) {
    if (!target || !target.id) return;
    const scope = projectScope || target.project || "";
    if (scope && String(scope).trim()) {
      const scopeStr = String(scope).trim();
      if (isDir(scopeStr)) {
        if (!target.project || !sameCanonicalPath(target.project, scopeStr)) return;
        if (target.session && !this._ecPathAllowedForProject(target.session, scopeStr)) return;
        if (target.run && !this._ecPathAllowedForProject(target.run, scopeStr)) return;
      }
      const scopedFile = path.join(this.projectDirForScope(scopeStr), "error-checker.json");
      const prevScoped = readJson(scopedFile, { activeTargetId: null, pinnedByUser: false, targets: [] });
      const prevTargets = (Array.isArray(prevScoped?.targets) ? prevScoped.targets : []).filter((t) => t.id !== target.id);
      writeJsonAtomic(scopedFile, {
        activeTargetId: target.id,
        pinnedByUser: Boolean(pinnedByUser),
        targets: [target, ...prevTargets].slice(0, 10),
      });
    }
    // Keep legacy global registry strictly non-active (activeTargetId: null) so no project ever leaks into another!
    const rawGlobal = readJson(this.ecRegistryFile, { activeTargetId: null, targets: [] });
    const prevGlobalTargets = Array.isArray(rawGlobal?.targets) ? rawGlobal.targets : [];
    const rest = prevGlobalTargets.filter((t) => t && t.id !== target.id);
    writeJsonAtomic(this.ecRegistryFile, {
      activeTargetId: null,
      targets: [target, ...rest].slice(0, 12),
    });
  }

  _ecSessionFreshnessMtime(absDir, isSession) {
    let maxMtime = 0;
    const ignorableFsCodes = new Set(["ENOENT", "EACCES", "EPERM", "ENOTDIR"]);
    const bump = (p) => {
      if (!p || !fs.existsSync(p)) return;
      try {
        const st = fs.statSync(p);
        if (Number.isFinite(st.mtimeMs) && st.mtimeMs > maxMtime) {
          maxMtime = st.mtimeMs;
        }
      } catch (err) {
        if (!ignorableFsCodes.has(err?.code)) throw err;
      }
    };
    bump(absDir);
    if (isSession) {
      const sessionJson = path.join(absDir, "session.json");
      if (isFile(sessionJson)) bump(sessionJson);
      if (isDir(absDir)) {
        let entries = [];
        try {
          entries = fs.readdirSync(absDir, { withFileTypes: true });
        } catch (err) {
          if (!ignorableFsCodes.has(err?.code)) throw err;
        }
        for (const child of entries) {
          if (!child.isDirectory()) continue;
          const childDir = path.join(absDir, child.name);
          const ledgerPath = path.join(childDir, "ledger.jsonl");
          if (isFile(ledgerPath)) {
            bump(childDir);
            bump(ledgerPath);
          }
        }
      }
    } else {
      const singleLedger = path.join(absDir, "ledger.jsonl");
      if (isFile(singleLedger)) bump(singleLedger);
    }
    return maxMtime;
  }

  _ecReadActiveRunMarker(canonProject) {
    if (!canonProject || !isDir(canonProject)) return { exists: false, activePath: "", mtimeMs: 0 };
    const qaDir = path.join(canonProject, this.engines.ecProject.QA_DIR);
    const markerPath = path.join(qaDir, ".active-run");
    if (!isFile(markerPath)) return { exists: false, activePath: "", mtimeMs: 0 };
    const ignorableFsCodes = new Set(["ENOENT", "EACCES", "EPERM", "ENOTDIR"]);
    let mtimeMs = 0;
    let rawText = "";
    try {
      mtimeMs = fs.statSync(markerPath).mtimeMs || 0;
      rawText = fs.readFileSync(markerPath, "utf8").trim();
    } catch (err) {
      if (!ignorableFsCodes.has(err?.code)) throw err;
      return { exists: true, activePath: "", mtimeMs };
    }
    if (!rawText) return { exists: true, activePath: "", mtimeMs };
    let rawCandidate = "";
    if (rawText.startsWith("{")) {
      try {
        const parsed = JSON.parse(rawText);
        rawCandidate = String(
          parsed?.session || parsed?.sessionDir || parsed?.run || parsed?.runDir || parsed?.path || parsed?.dir || ""
        ).trim();
      } catch (err) {
        if (!(err instanceof SyntaxError)) throw err;
        return { exists: true, activePath: "", mtimeMs };
      }
    } else {
      rawCandidate = rawText.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || "";
    }
    if (!rawCandidate || rawCandidate.includes("\0")) {
      return { exists: true, activePath: "", mtimeMs };
    }
    const candidates = path.isAbsolute(rawCandidate)
      ? [rawCandidate]
      : [
          path.resolve(canonProject, rawCandidate),
          path.resolve(qaDir, rawCandidate),
          path.resolve(qaDir, "runs", rawCandidate),
        ];
    for (const cand of candidates) {
      const canon = canonicalPath(cand);
      if (canon && isDir(canon) && this._ecPathAllowedForProject(canon, canonProject)) {
        return { exists: true, activePath: canon, mtimeMs };
      }
    }
    return { exists: true, activePath: "", mtimeMs };
  }

  ecDiscoverSessionsForProject(projectRoot) {
    const out = [];
    if (!projectRoot || !isDir(projectRoot)) return out;
    const canonProject = canonicalPath(projectRoot);
    const qaDir = path.join(canonProject, this.engines.ecProject.QA_DIR);
    if (!isDir(qaDir)) return out;

    const profile = readJson(path.join(qaDir, "profile.json"), null);
    const appName = profile?.app || path.basename(canonProject);
    const activeMarker = this._ecReadActiveRunMarker(canonProject);

    const runsDir = path.join(qaDir, "runs");
    if (isDir(runsDir)) {
      for (const ent of fs.readdirSync(runsDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const abs = canonicalPath(path.join(runsDir, ent.name));
        if (!this._ecPathAllowedForProject(abs, canonProject)) continue;
        const isSession =
          isFile(path.join(abs, "session.json")) ||
          fs.readdirSync(abs, { withFileTypes: true }).some(
            (c) => c.isDirectory() && isFile(path.join(abs, c.name, "ledger.jsonl"))
          );
        const isSingle = isFile(path.join(abs, "ledger.jsonl"));
        if (!isSession && !isSingle) continue;
        const isActiveRun = Boolean(
          activeMarker.activePath &&
            (sameCanonicalPath(abs, activeMarker.activePath) || isInsideRoot(activeMarker.activePath, abs))
        );
        let mtime = this._ecSessionFreshnessMtime(abs, isSession);
        if (isActiveRun && activeMarker.mtimeMs > mtime) {
          mtime = activeMarker.mtimeMs;
        }
        out.push({
          id: sha16(`${isSession ? "session" : "run"}|${abs}`),
          label: `${appName} · ${ent.name}`,
          isDemo: isInsideRoot(abs, this.ecDemoRoot),
          mode: isSession ? "session" : "single",
          project: canonProject,
          session: isSession ? abs : null,
          run: isSingle ? abs : null,
          against: null,
          isActiveRun,
          hasActiveMarker: activeMarker.activePath ? isActiveRun : activeMarker.exists,
          mtime,
        });
      }
    }
    return out.sort((a, b) => b.mtime - a.mtime);
  }

  ecListSessions({ rootPaths = [], projectScope = null } = {}) {
    const seen = new Map();
    const cleanScope = projectScope && String(projectScope).trim() ? String(projectScope).trim() : "";
    if (cleanScope) {
      const projState = this.readProjectState(cleanScope);
      const resolvedScopeDir = isDir(cleanScope)
        ? canonicalPath(cleanScope)
        : projState.localPath && isDir(projState.localPath)
          ? canonicalPath(projState.localPath)
          : "";
      if (!resolvedScopeDir) return [];
      const isDemoScope = isInsideRoot(resolvedScopeDir, this.ecDemoRoot);

      for (const s of this.ecDiscoverSessionsForProject(resolvedScopeDir)) {
        seen.set(s.id, s);
      }
      // Include previously registered valid targets ONLY for THIS project!
      const scopedReg = this.ecReadRegistry(resolvedScopeDir);
      for (const t of scopedReg.targets) {
        if (!t?.id || seen.has(t.id)) continue;
        if (
          t.project &&
          sameCanonicalPath(t.project, resolvedScopeDir) &&
          isDir(t.project) &&
          ((t.session && isDir(t.session) && this._ecPathAllowedForProject(t.session, resolvedScopeDir)) ||
            (t.run && isDir(t.run) && this._ecPathAllowedForProject(t.run, resolvedScopeDir)))
        ) {
          const canonSess = t.session ? canonicalPath(t.session) : null;
          const canonRun = t.run ? canonicalPath(t.run) : null;
          seen.set(t.id, {
            ...t,
            project: canonicalPath(t.project),
            session: canonSess,
            run: canonRun,
            mtime: this._ecSessionFreshnessMtime(canonSess || canonRun, Boolean(canonSess)),
          });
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

    // Unscoped call: fail closed when no active detected project and no attached workspace roots exist.
    // NEVER dump all-projects ecRegistryFile or unrelated demo sessions!
    const projectState = this.readProjectState(null);
    const candidates = new Set([
      ...(projectState?.detected && projectState.localPath && isDir(projectState.localPath)
        ? [canonicalPath(projectState.localPath)]
        : []),
      ...(rootPaths || []).filter((r) => isDir(r)).map((r) => canonicalPath(r)),
    ]);

    if (candidates.size === 0) {
      return [];
    }

    for (const proj of candidates) {
      const isDemoCandidate = isInsideRoot(proj, this.ecDemoRoot);
      for (const s of this.ecDiscoverSessionsForProject(proj)) {
        if (isDemoCandidate) {
          s.isDemo = true;
          s.label = "Kestrel Studio (Demo) · QA Loop";
        }
        seen.set(s.id, s);
      }
      const scopedReg = this.ecReadRegistry(proj);
      for (const t of scopedReg.targets) {
        if (!t?.id || seen.has(t.id)) continue;
        if (
          t.project &&
          sameCanonicalPath(t.project, proj) &&
          isDir(t.project) &&
          ((t.session && isDir(t.session) && this._ecPathAllowedForProject(t.session, proj)) ||
            (t.run && isDir(t.run) && this._ecPathAllowedForProject(t.run, proj)))
        ) {
          const canonSess = t.session ? canonicalPath(t.session) : null;
          const canonRun = t.run ? canonicalPath(t.run) : null;
          seen.set(t.id, {
            ...t,
            project: canonicalPath(t.project),
            session: canonSess,
            run: canonRun,
            mtime: this._ecSessionFreshnessMtime(canonSess || canonRun, Boolean(canonSess)),
          });
        }
      }
    }

    return [...seen.values()];
  }

  ecResolveTarget(opts = {}, rootPaths = [], projectScope = null) {
    const cleanScope = projectScope && String(projectScope).trim() ? String(projectScope).trim() : "";
    const optProject = opts?.project && String(opts.project).trim() ? String(opts.project).trim() : "";
    const effScope = cleanScope || optProject || this._resolveEffectiveProjectScope(null) || null;
    const scopeProjState = effScope ? this.readProjectState(effScope) : null;
    const scopedLocal =
      scopeProjState?.localPath && isDir(scopeProjState.localPath)
        ? canonicalPath(scopeProjState.localPath)
        : effScope && isDir(effScope)
          ? canonicalPath(effScope)
          : "";

    if (!effScope && (!rootPaths || rootPaths.filter((r) => isDir(r)).length === 0)) {
      return { target: null, sessions: [] };
    }

    // Discard foreign opts if opts.project conflicts with effScope
    const foreignProjectOpt = Boolean(scopedLocal && optProject && !sameCanonicalPath(optProject, scopedLocal));
    const safeOpts = foreignProjectOpt ? {} : { ...(opts || {}) };

    if (scopedLocal && (safeOpts.session || safeOpts.run)) {
      const rawSess = safeOpts.session ? canonicalPath(safeOpts.session) : null;
      const rawRun = safeOpts.run ? canonicalPath(safeOpts.run) : null;
      const sess = rawSess && this._ecPathAllowedForProject(rawSess, scopedLocal) && isDir(rawSess) ? rawSess : null;
      const run = rawRun && this._ecPathAllowedForProject(rawRun, scopedLocal) && isDir(rawRun) ? rawRun : null;
      const against =
        safeOpts.against && this._ecPathAllowedForProject(safeOpts.against, scopedLocal) && isDir(safeOpts.against)
          ? canonicalPath(safeOpts.against)
          : null;
      if (sess || run) {
        const profile = readJson(path.join(scopedLocal, this.engines.ecProject.QA_DIR, "profile.json"), null);
        const target = {
          id: sha16(`${sess ? "session" : "run"}|${sess || run}`),
          label: `${profile?.app || path.basename(scopedLocal)} · ${path.basename(sess || run)}`,
          isDemo: isInsideRoot(scopedLocal, this.ecDemoRoot),
          mode: sess ? "session" : "single",
          project: scopedLocal,
          session: sess,
          run,
          against,
          hasActiveMarker: isFile(path.join(scopedLocal, this.engines.ecProject.QA_DIR, ".active-run")),
        };
        this.ecRememberTarget(target, scopedLocal, { pinnedByUser: true });
        return { target, sessions: this.ecListSessions({ rootPaths, projectScope: scopedLocal }) };
      }
    }

    const sessions = this.ecListSessions({ rootPaths, projectScope: scopedLocal || effScope });
    if (safeOpts.targetId) {
      const found = sessions.find((s) => s.id === safeOpts.targetId);
      if (found) {
        this.ecRememberTarget(found, scopedLocal || effScope, { pinnedByUser: true });
        return { target: found, sessions };
      }
    }

    const reg = this.ecReadRegistry(scopedLocal || effScope);
    const activeId = reg.activeTargetId;
    const pinnedByUser = Boolean(reg.pinnedByUser);
    const cachedTarget = activeId ? sessions.find((s) => s.id === activeId) : null;
    const realSessions = sessions.filter((s) => !s.isDemo);
    const candidatePool = realSessions.length > 0 ? realSessions : sessions;
    const freshestSession =
      candidatePool
        .slice()
        .sort((a, b) => (Number(b.mtime) || 0) - (Number(a.mtime) || 0))[0] || null;
    const activeRunSession = candidatePool.find((s) => s.isActiveRun) || sessions.find((s) => s.isActiveRun) || null;

    // 1. If `.active-run` points to a valid active session:
    //    - Respect an explicit user pin unless `.active-run` points to a strictly newer active run.
    //    - Otherwise prefer the active run (or an even newer non-demo session on disk).
    if (activeRunSession) {
      const activeMtime = Number(activeRunSession.mtime) || 0;
      const cachedMtime = Number(cachedTarget?.mtime) || 0;
      const freshestMtime = Number(freshestSession?.mtime) || 0;
      if (cachedTarget && pinnedByUser) {
        if (activeRunSession.id !== cachedTarget.id && activeMtime > cachedMtime) {
          this.ecRememberTarget(activeRunSession, scopedLocal || effScope, { pinnedByUser: false });
          return { target: activeRunSession, sessions };
        }
        return { target: cachedTarget, sessions };
      }
      const preferred =
        freshestSession && freshestSession.id !== activeRunSession.id && freshestMtime > activeMtime
          ? freshestSession
          : activeRunSession;
      if (!cachedTarget || preferred.id !== cachedTarget.id) {
        this.ecRememberTarget(preferred, scopedLocal || effScope, { pinnedByUser: false });
      }
      return { target: preferred, sessions };
    }

    // 2. If a cached target exists:
    //    - Keep explicit user pins (`pinnedByUser: true`) unless overridden above by a newer `.active-run`.
    //    - Otherwise auto-upgrade to any strictly newer discovered session on disk.
    if (cachedTarget) {
      if (pinnedByUser) {
        return { target: cachedTarget, sessions };
      }
      const cachedMtime = Number(cachedTarget.mtime) || 0;
      const freshestMtime = Number(freshestSession?.mtime) || 0;
      if (freshestSession && freshestSession.id !== cachedTarget.id && freshestMtime > cachedMtime) {
        this.ecRememberTarget(freshestSession, scopedLocal || effScope, { pinnedByUser: false });
        return { target: freshestSession, sessions };
      }
      return { target: cachedTarget, sessions };
    }

    const realFirst = freshestSession || sessions.find((s) => !s.isDemo) || sessions[0] || null;
    return { target: realFirst, sessions };
  }

  ecSynthesizeHumanSummary(target, rawState) {
    const ACRONYMS = new Set(["UI", "CTA", "DB", "CSS", "API", "URL", "HTTP", "WCAG", "IOS", "SQL", "PBT", "TLA", "404", "FPS", "DOM", "AX", "CLI", "SDK", "JWT", "SSR", "SPA", "PWA", "DPI", "HDR", "SDR", "E2E", "SUT", "ACH", "QA", "HTML", "JSON"]);
    const humanizeCause = (raw) => {
      const cleaned = String(raw || "")
        .replace(/^(?:CAUSE|PARKED)[-_]+/i, "")
        .replace(/([a-zA-Z])(\d+)$/g, (m, a, d) => (a.length >= 2 ? `${a} ${d}` : m))
        .replace(/[-_]+/g, " ")
        .replace(/\b(tier)(\d+)\b/gi, "$1 $2")
        .trim();
      if (!cleaned) return "Unnamed Issue";
      return cleaned
        .split(/\s+/)
        .map((w) => {
          const up = w.toUpperCase();
          if (up === "TOS") return "ToS";
          if (up === "TLA") return "TLA+";
          if (up === "AND") return "&";
          if (/^V\d+(?:\.\d+)?$/.test(up)) return w.toLowerCase();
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
          const rawDecisionNeeded = String(data.decision_needed || data.question || data.detail || "").trim();
          const rawSummary = String(data.summary || data.reason || "").trim();
          const summaryText =
            rawSummary && rawDecisionNeeded && rawSummary.toLowerCase() !== rawDecisionNeeded.toLowerCase()
              ? `${rawSummary} ${rawDecisionNeeded}`
              : rawDecisionNeeded || rawSummary || "Needs your decision before changing a locked test or spec file.";
          const lockedPaths = String(data.locked_path || data.file || "")
            .split(",")
            .map((p) => p.trim())
            .filter(Boolean);
          const rawOptions = Array.isArray(data.options)
            ? data.options
                .map((o) => (typeof o === "string" ? o.trim() : String(o?.label || o?.text || "").trim()))
                .filter(Boolean)
            : [];
          parkedMap.set(cause, {
            cause,
            humanTitle: String(data.title || "").trim() || meta?.title || humanizeCause(cause),
            reasonCode: String(data.reason_code || "NEEDS_DECISION"),
            summary: summaryText,
            lockedPaths,
            rawOptions,
            recommendedCommand: String(data.recommended_command || "").trim(),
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

    const isDeferOptionLabel = (txt) =>
      /\b(keep\b.*\b(unchanged|as-is|untouched)|leave\b.*\b(parked|untouched|as-is)|skip\b|defer\b|do nothing)\b/i.test(
        String(txt || "")
      );

    for (const pk of parkedMap.values()) {
      seenDecisionKeys.add(pk.cause);
      const isSpecDrift =
        /AMBIGUOUS|SPEC|DRIFT|TEST|CONFLICT/i.test(pk.reasonCode) ||
        /locked/i.test(pk.summary) ||
        (Array.isArray(pk.lockedPaths) && pk.lockedPaths.length > 0);
      let options = [];
      if (Array.isArray(pk.rawOptions) && pk.rawOptions.length > 0) {
        options = pk.rawOptions.map((raw, idx) => {
          const isRec = /\(\s*recommended\s*\)/i.test(raw) || /\brecommended\b/i.test(raw);
          const cleanLabel = raw.replace(/\s*\(\s*recommended\s*\)\s*/gi, "").trim() || raw;
          const isDefer = isDeferOptionLabel(cleanLabel);
          return {
            id: `opt-${idx}`,
            label: cleanLabel,
            recommended: isRec,
            isDefer,
            rulingText: cleanLabel,
          };
        });
        if (!options.some((o) => o.recommended) && options.length > 0 && !options[0].isDefer) {
          options[0].recommended = true;
        }
        if (!options.some((o) => o.isDefer)) {
          options.push({
            id: "skip",
            label: "Skip for now (leave both untouched)",
            recommended: false,
            isDefer: true,
            rulingText: "Skip for now — leave both the locked test/spec and production code untouched.",
          });
        }
      } else if (isSpecDrift) {
        options = [
          {
            id: "update-test",
            label: "Update the locked test/spec to match the new app code",
            recommended: true,
            isDefer: false,
            rulingText: "Confirmed: the new production behavior is intentional. Update the locked test/spec to match and re-verify.",
          },
          {
            id: "keep-spec",
            label: "Keep the original test/spec and change the app code instead",
            recommended: false,
            isDefer: false,
            rulingText: "Keep the original locked test/spec expectation and update production code to match it.",
          },
          {
            id: "skip",
            label: "Skip for now (leave untouched)",
            recommended: false,
            isDefer: true,
            rulingText: "Leave this item skipped for now without editing the locked test or code.",
          },
        ];
      } else {
        options = [
          {
            id: "approve",
            label: "Apply Gemini's recommended resolution",
            recommended: true,
            isDefer: false,
            rulingText: "Approved — proceed with the recommended resolution.",
          },
          {
            id: "skip",
            label: "Skip for now (leave untouched)",
            recommended: false,
            isDefer: true,
            rulingText: "Skip this item for now.",
          },
        ];
      }

      const kindLabel = /CONFLICT/i.test(pk.reasonCode)
        ? "Spec Conflict"
        : isSpecDrift
          ? "Locked Test / Spec"
          : "Decision Needed";
      decisionsNeeded.push({
        id: `parked:${pk.cause}`,
        cause: pk.cause,
        kind: kindLabel,
        title: pk.humanTitle,
        summary: pk.summary,
        lockedPaths: Array.isArray(pk.lockedPaths) ? pk.lockedPaths : [],
        recommendation: "",
        options,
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
      const options = [];
      if (item.copy_confirm) {
        options.push({
          id: "confirm",
          label: "Confirm & apply ruling",
          recommended: true,
          isDefer: false,
          rulingText: `Apply ruling: \`${item.copy_confirm}\``,
        });
      }
      if (item.copy_spot) {
        options.push({
          id: "spot",
          label: "Spot-check only",
          recommended: options.length === 0,
          isDefer: false,
          rulingText: `Apply ruling: \`${item.copy_spot}\``,
        });
      }
      if (item.copy_waive) {
        options.push({
          id: "waive",
          label: "Approve waiver",
          recommended: false,
          isDefer: false,
          rulingText: `Apply ruling: \`${item.copy_waive}\``,
        });
      }
      if (options.length === 0) {
        options.push({
          id: "approve",
          label: "Confirm & proceed",
          recommended: true,
          isDefer: false,
          rulingText: "Confirmed — proceed with recommended resolution.",
        });
      }
      options.push({
        id: "skip",
        label: "Skip for now",
        recommended: false,
        isDefer: true,
        rulingText: "Skip this item for now.",
      });
      decisionsNeeded.push({
        id: `inbox:${key}`,
        cause: key,
        kind: item._kind || "Owner Decision",
        title: item.title || humanizeCause(key),
        summary: item.detail || item.question || item.summary || "Waiting for your confirmation.",
        lockedPaths: item.locked_path ? String(item.locked_path).split(",").map((p) => p.trim()).filter(Boolean) : [],
        recommendation: "",
        options,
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

    const isStaleLaunchNote = (txt) =>
      typeof txt === "string" && /^\s*(?:starting|launching|initializing|running preflight)\b/i.test(txt);
    const nonLaunchAgentNote = agentNote?.note && !isStaleLaunchNote(agentNote.note) ? agentNote.note : "";
    const nonLaunchLoopReason = latestLoopExit?.reason && !isStaleLaunchNote(latestLoopExit.reason) ? latestLoopExit.reason : "";
    const nonLaunchCompletedDetail =
      lastCompleted?.detail && !isStaleLaunchNote(lastCompleted.detail) ? lastCompleted.detail : "";
    const latestSummary = nonLaunchAgentNote || nonLaunchCompletedDetail || nonLaunchLoopReason || "";

    const roundNum = rawState?.status?.round ?? 0;
    const conciseRunLine = (fallback) => {
      const bits = [`Round ${roundNum} complete`];
      if (fixedClusters.length > 0) bits.push(`${fixedClusters.length} fix${fixedClusters.length === 1 ? "" : "es"} verified`);
      if (openRealIssues.length > 0) bits.push(`${openRealIssues.length} bug${openRealIssues.length === 1 ? "" : "s"} identified`);
      if (decisionsNeeded.length > 0) bits.push(`${decisionsNeeded.length} decision${decisionsNeeded.length === 1 ? "" : "s"} waiting`);
      return bits.length > 1 ? `${bits.join(" · ")}.` : fallback;
    };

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
        scanComplete: false,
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
          fixedClusters.length > 0
            ? conciseRunLine("Every verification check and independent blind audit passed with zero regressions.")
            : "Every verification check and independent blind audit passed with zero regressions.",
        userActionTitle: fixedClusters.length > 0 ? "Ready for your review & terminal commit" : "No fixes needed — ready to ship",
        userActionText:
          fixedClusters.length > 0
            ? "All verified fixes are applied cleanly to your working tree (Builder Suite never commits automatically). Review what Gemini fixed below, inspect the patch diff if you'd like, and commit in your terminal when ready."
            : "All automated checks and blind verification passed cleanly. You're good to go.",
        isDone: true,
        scanComplete: true,
        percentDisplay: 100,
      };
    } else if (decisionsNeeded.length > 0 || exitCode === "NEEDS_YOU") {
      const hasOpenBugs = openRealIssues.length > 0;
      const bugPhrase = `${openRealIssues.length} Bug${openRealIssues.length === 1 ? "" : "s"}`;
      const decPhrase = `${decisionsNeeded.length} Decision${decisionsNeeded.length === 1 ? "" : "s"}`;
      truthfulStatus = {
        state: "completed_needs_you",
        badgeText: hasOpenBugs
          ? decisionsNeeded.length > 0
            ? `Scan Complete · ${decPhrase} & ${bugPhrase}`
            : `Scan Complete · ${bugPhrase} Ready to Fix`
          : decisionsNeeded.length > 0
            ? `Scan Complete · ${decPhrase} Needed`
            : "Finished · Your Review Needed",
        tone: "warning",
        headline: hasOpenBugs
          ? `Error Check Complete — ${bugPhrase} Identified${fixedClusters.length > 0 ? ` · ${fixedClusters.length} Fix${fixedClusters.length === 1 ? "" : "es"} Verified` : ""}${decisionsNeeded.length > 0 ? ` · ${decPhrase}` : ""}`
          : fixedClusters.length > 0 && decisionsNeeded.length > 0
            ? `Run Complete — ${fixedClusters.length} Fix${fixedClusters.length === 1 ? "" : "es"} Verified · ${decPhrase} Waiting on You`
            : decisionsNeeded.length > 0
              ? `Action Needed — ${decPhrase} Waiting on You`
              : "Run Complete — Ready for Your Review & Sign-Off",
        subtext: hasOpenBugs
          ? conciseRunLine(`Error identification is 100% complete (Round ${roundNum}).`)
          : conciseRunLine("Automated checks finished. Pick your options below and send them in one step."),
        userActionTitle: hasOpenBugs
          ? decisionsNeeded.length > 0
            ? `Pick your choices on the ${decPhrase.toLowerCase()} below to unlock "Fix All ${bugPhrase}"`
            : `Click "Fix All ${bugPhrase} Now →" above to apply & verify fixes`
          : decisionsNeeded.length > 0
            ? `Pick an option on each of the ${decPhrase.toLowerCase()} below, then click Send`
            : "Review the report below and commit when ready",
        userActionText: hasOpenBugs
          ? decisionsNeeded.length > 0
            ? `Error identification is 100% complete. Before Gemini fixes the ${bugPhrase.toLowerCase()}, pick an option on each locked test/spec card below (or click "Use Recommended for All" in 1 click) so everything is sent together in one prompt.`
            : `All ${bugPhrase.toLowerCase()} have been identified with repair plans ready. Click the highlighted "Fix All ${bugPhrase} Now →" button above so Gemini can apply and live-verify every fix.`
          : decisionsNeeded.length > 0
            ? "Gemini paused before touching locked tests or specs. Pick an option for each item below (or click \"Use Recommended for All\") and send all choices together."
            : "Review the verified fixes below or ask Gemini to run a final check.",
        isDone: true,
        scanComplete: true,
        percentDisplay: 100,
      };
    } else if (openRealIssues.length > 0) {
      const bugPhrase = `${openRealIssues.length} Bug${openRealIssues.length === 1 ? "" : "s"}`;
      truthfulStatus = {
        state: "needs_fixes",
        badgeText: `Scan Complete · ${bugPhrase} Ready to Fix`,
        tone: "warning",
        headline: `Error Check Complete — ${bugPhrase} Identified & Ready to Fix`,
        subtext: conciseRunLine(`Error identification is 100% complete in Round ${roundNum}. Review Gemini's repair plan below.`),
        userActionTitle: `Click "Fix All ${bugPhrase} Now →" above to fix all ${bugPhrase.toLowerCase()}`,
        userActionText:
          `All ${bugPhrase.toLowerCase()} have been identified with step-by-step repair plans below. Click the highlighted "Fix All ${bugPhrase} Now →" button above (or fix an individual bug) to apply and live-verify the fixes.`,
        isDone: false,
        scanComplete: true,
        percentDisplay: 100,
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
        subtext: conciseRunLine("Review the findings below or ask Gemini to continue the QA loop."),
        userActionTitle: "Review findings or resume QA in thread",
        userActionText: "Click 'Ask Gemini to Continue QA →' above to finish remaining checks and blind verification.",
        isDone: false,
        scanComplete: false,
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
          `Pick your preferred option on each of the ${decisionsNeeded.length} locked-test decision${decisionsNeeded.length === 1 ? "" : "s"} above (or click "Use Recommended for All" in 1 click).`
        );
      }
      if (openRealIssues.length > 0) {
        recommendedNextSteps.push(
          decisionsNeeded.length > 0
            ? `Click "Apply ${decisionsNeeded.length} Decision${decisionsNeeded.length === 1 ? "" : "s"} & Fix All ${openRealIssues.length} Bug${openRealIssues.length === 1 ? "" : "s"} →" to send your choices and bug fixes to Gemini in a single step.`
            : `Review the ${openRealIssues.length} bug${openRealIssues.length === 1 ? "" : "s"} and Gemini's planned fix steps below, then click "Fix All ${openRealIssues.length} Bugs Now →" to apply and verify them.`
        );
      } else if (decisionsNeeded.length > 0) {
        recommendedNextSteps.push(
          `Click "Send All ${decisionsNeeded.length} Decision${decisionsNeeded.length === 1 ? "" : "s"} →" to apply your rulings in a single step.`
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
      latestSummary,
      reviewHtmlPath: latestReviewHtml,
      combinedPatchPath: latestCombinedPatch || latestFallbackPatch,
    };
  }

  ecBuildState(opts = {}, rootPaths = [], projectScope = null) {
    const effScope =
      (projectScope && String(projectScope).trim() ? String(projectScope).trim() : "") ||
      (opts?.project && String(opts.project).trim() ? String(opts.project).trim() : "") ||
      null;
    const projState = this.readProjectState(effScope);
    const scopedLocal =
      projState.localPath && isDir(projState.localPath)
        ? canonicalPath(projState.localPath)
        : effScope && isDir(effScope)
          ? canonicalPath(effScope)
          : "";

    // Discard foreign opts.project / opts.session / opts.run when scoped to a project and fall back cleanly to effScope's own sessions!
    const safeOpts = { ...(opts || {}) };
    if (scopedLocal) {
      if (safeOpts.project && !sameCanonicalPath(safeOpts.project, scopedLocal)) {
        delete safeOpts.project;
        delete safeOpts.session;
        delete safeOpts.run;
        delete safeOpts.against;
        delete safeOpts.targetId;
      } else {
        if (safeOpts.session && !this._ecPathAllowedForProject(safeOpts.session, scopedLocal)) {
          delete safeOpts.session;
        }
        if (safeOpts.run && !this._ecPathAllowedForProject(safeOpts.run, scopedLocal)) {
          delete safeOpts.run;
        }
        if (safeOpts.against && !this._ecPathAllowedForProject(safeOpts.against, scopedLocal)) {
          delete safeOpts.against;
        }
      }
    }

    const { target: rawTarget, sessions } = this.ecResolveTarget(safeOpts, rootPaths, scopedLocal || effScope);
    // Triple-Lock guard for Error Checker: target.project and session/run MUST canonically belong to the active project's localPath!
    const target =
      rawTarget &&
      scopedLocal &&
      (!rawTarget.project ||
        !sameCanonicalPath(rawTarget.project, scopedLocal) ||
        (rawTarget.session && !this._ecPathAllowedForProject(rawTarget.session, scopedLocal)) ||
        (rawTarget.run && !this._ecPathAllowedForProject(rawTarget.run, scopedLocal)))
        ? null
        : rawTarget;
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

  ecReadMedia(optsOrToken, rootPathsOrScope = []) {
    const opts =
      typeof optsOrToken === "string"
        ? { token: optsOrToken, projectPath: typeof rootPathsOrScope === "string" ? rootPathsOrScope : undefined }
        : optsOrToken || {};
    const rootPaths = Array.isArray(rootPathsOrScope) ? rootPathsOrScope : [];
    const { token, targetId, projectPath, projectScope, offset = 0, chunkBytes = 512 * 1024, preview = false } = opts;
    const explicitScope =
      (projectScope && String(projectScope).trim()) ||
      (projectPath && String(projectPath).trim()) ||
      (rootPaths && rootPaths.find((r) => typeof r === "string" && r.trim())) ||
      "";
    const effScope = this._resolveEffectiveProjectScope(explicitScope);
    if (!effScope) {
      throw new Error("Forbidden: active project scope is required to read Error Checker media.");
    }
    const scopeKey = this.projectScopeKey(effScope);
    let reg = this.ecLastRegistryByProject.get(scopeKey);
    if (!reg || targetId) {
      this.ecBuildState({ targetId, project: effScope }, rootPaths, effScope);
      reg = this.ecLastRegistryByProject.get(scopeKey);
    }
    const entry = reg?.resolve(token);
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
      if (totalBytes === 0 || totalBytes > MAX_SCREENSHOT_BYTES) {
        throw new Error("Image is empty or exceeds 8 MiB MCP App payload limit.");
      }
      const rawBuf = fs.readFileSync(entry.absPath);
      const detectedMime = detectImageMagic(rawBuf);
      if (!detectedMime) {
        throw new Error(
          `Rejected non-image Error Checker media "${path.basename(entry.absPath)}": file magic bytes do not match PNG, JPEG, WebP, or GIF.`
        );
      }
      const b64 = rawBuf.toString("base64");
      return {
        token,
        kind: "image",
        mime: detectedMime,
        totalBytes: rawBuf.length,
        dataUri: `data:${detectedMime};base64,${b64}`,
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
  // 6B. SECURITY AUDIT ENGINE BRIDGE (Web Apps Only — Triple-Lock Per-Project!)
  // ==========================================================================
  secAuditDirFor(projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    if (!effScope) {
      throw new Error("Active project scope is required for Security Audit storage (fail-closed).");
    }
    const key = this.projectScopeKey(effScope);
    const dir = path.join(this.projectsDir, key, "security-audit");
    if (!isInsideRoot(dir, this.projectsDir)) {
      throw new Error("Forbidden: resolved security-audit directory escapes Builder Suite projects root.");
    }
    return dir;
  }

  _secRequireWebProject(projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    if (!effScope) {
      throw new Error("Active project scope is required for Security Audit. Confirm a Web App project on Screen 1 first.");
    }
    const projState = this.readProjectState(effScope);
    if (!projState.detected) {
      throw new Error("No active project detected. Confirm a Web App project on Screen 1 before running Security Audit.");
    }
    if (projState.platform !== "web") {
      throw new Error(
        `4. Security Audit is available exclusively for Web Apps (current platform: ${projState.platformLabel || projState.platform}). Switch to a Web App project to run OWASP 2025 / ASVS 5.0 website security audits.`
      );
    }
    return { effScope, projState, dir: this.secAuditDirFor(effScope) };
  }

  _secReadVerifiedNotes(projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    if (!effScope) {
      return { version: 1, statusOverrides: {}, agenticFindings: [], updatedAt: null };
    }
    const notesPath = path.join(this.secAuditDirFor(effScope), "verified-notes.json");
    const raw = readJson(notesPath, null);
    if (!raw || typeof raw !== "object") {
      return { version: 1, statusOverrides: {}, agenticFindings: [], updatedAt: null };
    }
    const statusOverrides =
      raw.statusOverrides && typeof raw.statusOverrides === "object" && !Array.isArray(raw.statusOverrides)
        ? { ...raw.statusOverrides }
        : {};
    const agenticFindings = Array.isArray(raw.agenticFindings) ? raw.agenticFindings.filter((f) => f && typeof f === "object") : [];
    return {
      version: 1,
      statusOverrides,
      agenticFindings,
      updatedAt: raw.updatedAt || null,
    };
  }

  _secWriteVerifiedNotes(notes, projectScope = null) {
    const dir = this.secAuditDirFor(projectScope);
    const notesPath = path.join(dir, "verified-notes.json");
    const payload = {
      version: 1,
      statusOverrides: notes?.statusOverrides && typeof notes.statusOverrides === "object" ? notes.statusOverrides : {},
      agenticFindings: Array.isArray(notes?.agenticFindings) ? notes.agenticFindings : [],
      updatedAt: utcNow(),
    };
    writeJsonAtomic(notesPath, payload);
    return payload;
  }

  secReadConfig(projectScope = null) {
    const defaults = defaultSecurityAuditConfig();
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    if (!effScope) return defaults;
    const cfgPath = path.join(this.secAuditDirFor(effScope), "config.json");
    const raw = readJson(cfgPath, null);
    if (!raw || typeof raw !== "object") return defaults;
    const rawExtra = Array.isArray(raw.extraUrls)
      ? raw.extraUrls.filter((u) => typeof u === "string" && u.trim()).map((u) => u.trim()).slice(0, 5)
      : [];
    return {
      scope: VALID_SEC_AUDIT_SCOPES.has(raw.scope) ? raw.scope : defaults.scope,
      liveUrl: typeof raw.liveUrl === "string" ? raw.liveUrl.trim() : "",
      extraUrls: rawExtra,
      allowLocalDev: Boolean(raw.allowLocalDev),
      runExternalTools: Boolean(raw.runExternalTools),
      skipTls: Boolean(raw.skipTls),
      skipDns: Boolean(raw.skipDns),
      useBaseline: raw.useBaseline !== undefined ? Boolean(raw.useBaseline) : defaults.useBaseline,
      confirmed: Boolean(raw.confirmed),
      updatedAt: raw.updatedAt || null,
    };
  }

  secSaveConfig(input = {}, projectScope = null, { reset = false } = {}) {
    if (reset) {
      const effScope = this._resolveEffectiveProjectScope(projectScope);
      if (!effScope) return defaultSecurityAuditConfig();
      const dir = this.secAuditDirFor(effScope);
      const cfgPath = path.join(dir, "config.json");
      const projState = this.readProjectState(effScope);
      const clean = {
        ...defaultSecurityAuditConfig(),
        ...(input && typeof input === "object"
          ? {
              scope: VALID_SEC_AUDIT_SCOPES.has(input.scope) ? input.scope : "repo-only",
              allowLocalDev: Boolean(input.allowLocalDev),
              runExternalTools: Boolean(input.runExternalTools),
              skipTls: Boolean(input.skipTls),
              skipDns: Boolean(input.skipDns),
              useBaseline: input.useBaseline !== undefined ? Boolean(input.useBaseline) : true,
              confirmed: Boolean(input.confirmed),
            }
          : {}),
        liveUrl: "",
        extraUrls: [],
        updatedAt: utcNow(),
      };
      if (isFile(cfgPath) || projState.platform === "web") {
        writeJsonAtomic(cfgPath, clean);
      }
      return clean;
    }

    const { effScope, dir } = this._secRequireWebProject(projectScope);
    const prev = this.secReadConfig(effScope);

    const nextScope = VALID_SEC_AUDIT_SCOPES.has(input.scope) ? input.scope : prev.scope;
    const allowLocalDev =
      input.allowLocalDev !== undefined ? Boolean(input.allowLocalDev) : Boolean(prev.allowLocalDev);
    const urlOpts = { allowLocalDev };
    const rawLiveUrl = input.liveUrl !== undefined ? String(input.liveUrl || "").trim() : prev.liveUrl;
    const cleanLiveUrl = rawLiveUrl ? validateAuditUrl(rawLiveUrl, urlOpts) : "";

    const rawExtras = input.extraUrls !== undefined ? input.extraUrls : prev.extraUrls;
    let cleanExtras = [];
    if (Array.isArray(rawExtras) && rawExtras.some((u) => typeof u === "string" && u.trim())) {
      cleanExtras = validateExtraUrls(cleanLiveUrl, rawExtras, urlOpts);
    }

    const merged = {
      scope: nextScope,
      liveUrl: cleanLiveUrl,
      extraUrls: cleanExtras,
      allowLocalDev,
      runExternalTools:
        input.runExternalTools !== undefined ? Boolean(input.runExternalTools) : prev.runExternalTools,
      skipTls: input.skipTls !== undefined ? Boolean(input.skipTls) : prev.skipTls,
      skipDns: input.skipDns !== undefined ? Boolean(input.skipDns) : prev.skipDns,
      useBaseline: input.useBaseline !== undefined ? Boolean(input.useBaseline) : prev.useBaseline,
      confirmed: input.confirmed !== undefined ? Boolean(input.confirmed) : prev.confirmed,
      updatedAt: utcNow(),
    };
    writeJsonAtomic(path.join(dir, "config.json"), merged);
    return merged;
  }

  _secBuildBaselineDiff(mergedFindings, currentScore, baselineData, rawBaselineDiff, useBaseline) {
    const briefFinding = (f) => ({
      fingerprint: f.fingerprint || computeFindingFingerprint(f.rule_id, f.location, f.title),
      rule_id: f.rule_id || "UNKNOWN",
      severity: String(f.severity || "INFO").toUpperCase(),
      title: f.title || "",
      location: f.location || "",
    });

    if (useBaseline !== false && baselineData && typeof baselineData === "object" && Array.isArray(baselineData.findings)) {
      const prevActive = baselineData.findings.filter(
        (f) => f && f.status !== "false-positive" && f.status !== "fixed"
      );
      const currActive = (mergedFindings || []).filter(
        (f) => f && f.status !== "false-positive" && f.status !== "fixed"
      );
      const prevByFp = new Map();
      for (const f of prevActive) {
        const fp = f.fingerprint || computeFindingFingerprint(f.rule_id, f.location, f.title);
        if (fp) prevByFp.set(fp, f);
      }
      const currByFp = new Map();
      for (const f of currActive) {
        const fp = f.fingerprint || computeFindingFingerprint(f.rule_id, f.location, f.title);
        if (fp) currByFp.set(fp, f);
      }

      const closed = [];
      for (const [fp, f] of prevByFp.entries()) {
        if (!currByFp.has(fp)) closed.push(briefFinding(f));
      }
      const newlyAdded = [];
      let persistingCount = 0;
      for (const [fp, f] of currByFp.entries()) {
        if (prevByFp.has(fp)) {
          persistingCount += 1;
        } else {
          newlyAdded.push(briefFinding(f));
        }
      }

      const baseScore = typeof baselineData.overall_score === "number" ? baselineData.overall_score : null;
      const scoreDelta = baseScore !== null && typeof currentScore === "number" ? currentScore - baseScore : null;

      return {
        baseline_timestamp: baselineData.timestamp_utc || "unknown",
        baseline_score: baseScore,
        previous_score: baseScore,
        previous_grade: baselineData.overall_grade || null,
        current_score: currentScore,
        score_delta: scoreDelta,
        closed_count: closed.length,
        persisting_count: persistingCount,
        new_count: newlyAdded.length,
        closed,
        closed_findings: closed,
        new: newlyAdded,
        new_findings: newlyAdded,
      };
    }

    if (rawBaselineDiff && typeof rawBaselineDiff === "object") {
      const baseScore =
        typeof rawBaselineDiff.baseline_score === "number"
          ? rawBaselineDiff.baseline_score
          : typeof rawBaselineDiff.previous_score === "number"
            ? rawBaselineDiff.previous_score
            : null;
      const scoreDelta =
        baseScore !== null && typeof currentScore === "number"
          ? currentScore - baseScore
          : typeof rawBaselineDiff.score_delta === "number"
            ? rawBaselineDiff.score_delta
            : null;
      const closedList = Array.isArray(rawBaselineDiff.closed)
        ? rawBaselineDiff.closed
        : Array.isArray(rawBaselineDiff.closed_findings)
          ? rawBaselineDiff.closed_findings
          : [];
      const newList = Array.isArray(rawBaselineDiff.new)
        ? rawBaselineDiff.new
        : Array.isArray(rawBaselineDiff.new_findings)
          ? rawBaselineDiff.new_findings
          : [];
      return {
        baseline_timestamp: rawBaselineDiff.baseline_timestamp || "unknown",
        baseline_score: baseScore,
        previous_score: baseScore,
        previous_grade: rawBaselineDiff.previous_grade || null,
        current_score: currentScore,
        score_delta: scoreDelta,
        closed_count: Number.isFinite(Number(rawBaselineDiff.closed_count))
          ? Number(rawBaselineDiff.closed_count)
          : closedList.length,
        persisting_count: Number.isFinite(Number(rawBaselineDiff.persisting_count))
          ? Number(rawBaselineDiff.persisting_count)
          : 0,
        new_count: Number.isFinite(Number(rawBaselineDiff.new_count))
          ? Number(rawBaselineDiff.new_count)
          : newList.length,
        closed: closedList,
        closed_findings: closedList,
        new: newList,
        new_findings: newList,
      };
    }

    return null;
  }

  secReadState(projectScope = null) {
    const effScope = this._resolveEffectiveProjectScope(projectScope);
    const projState = this.readProjectState(effScope || null);
    const supported = Boolean(projState?.detected && projState.platform === "web");
    if (!supported || !effScope) {
      return {
        supported: false,
        hasReport: false,
        config: defaultSecurityAuditConfig(),
        hasBaseline: false,
        baselineTimestamp: null,
        reportPath: null,
        report: null,
      };
    }

    const dir = this.secAuditDirFor(effScope);
    const config = this.secReadConfig(effScope);
    const reportJsonPath = path.join(dir, "latest-report.json");
    const reportMdPath = path.join(dir, "latest-report.md");
    const baselineJsonPath = path.join(dir, "baseline.json");

    const rawReport = readJson(reportJsonPath, null);
    const baselineData = readJson(baselineJsonPath, null);
    const notes = this._secReadVerifiedNotes(effScope);

    const hasBaseline = Boolean(baselineData && typeof baselineData === "object" && Array.isArray(baselineData.findings));
    const baselineTimestamp = hasBaseline ? baselineData.timestamp_utc || null : null;
    const reportPath = isFile(reportMdPath) ? reportMdPath : null;
    const localRepoDir =
      projState.localPath && isDir(projState.localPath)
        ? projState.localPath
        : isDir(effScope)
          ? effScope
          : "";
    const remediationVerification = this._secReadRemediationVerification(dir, localRepoDir);

    const hasRawReport = Boolean(rawReport && typeof rawReport === "object");
    const hasAgentic = notes.agenticFindings.length > 0;
    if (!hasRawReport && !hasAgentic) {
      return {
        supported: true,
        hasReport: false,
        config,
        hasBaseline,
        baselineTimestamp,
        reportPath,
        report: null,
        remediationVerification,
      };
    }

    const byFp = new Map();
    const rawFindings = Array.isArray(rawReport?.findings) ? rawReport.findings : [];
    for (const f of rawFindings) {
      if (!f || typeof f !== "object") continue;
      const fp = String(f.fingerprint || computeFindingFingerprint(f.rule_id, f.location, f.title));
      const override = notes.statusOverrides[fp];
      const status = VALID_SEC_FINDING_STATUSES.has(override?.status)
        ? override.status
        : VALID_SEC_FINDING_STATUSES.has(f.status)
          ? f.status
          : "open";
      const statusNote =
        override?.note !== undefined ? String(override.note) : String(f.statusNote || "");
      byFp.set(fp, {
        ...f,
        fingerprint: fp,
        severity: String(f.severity || "INFO").toUpperCase(),
        confidence: String(f.confidence || "MEDIUM").toUpperCase(),
        references: Array.isArray(f.references) ? f.references : [],
        status,
        statusNote,
        origin: f.origin === "agentic" ? "agentic" : "automated",
      });
    }

    for (const af of notes.agenticFindings) {
      if (!af || typeof af !== "object") continue;
      const fp = String(af.fingerprint || computeFindingFingerprint(af.rule_id, af.location, af.title));
      const override = notes.statusOverrides[fp];
      const status = VALID_SEC_FINDING_STATUSES.has(override?.status)
        ? override.status
        : VALID_SEC_FINDING_STATUSES.has(af.status)
          ? af.status
          : "confirmed";
      const statusNote =
        override?.note !== undefined ? String(override.note) : String(af.statusNote || "");
      byFp.set(fp, {
        ...af,
        fingerprint: fp,
        severity: String(af.severity || "MEDIUM").toUpperCase(),
        confidence: String(af.confidence || "HIGH").toUpperCase(),
        references: Array.isArray(af.references) ? af.references : [],
        status,
        statusNote,
        origin: "agentic",
      });
    }

    const mergedFindings = sortSecurityFindings(Array.from(byFp.values()));
    const scanErrors = Array.isArray(rawReport?.scan_errors)
      ? rawReport.scan_errors.map((e) => (typeof e === "string" ? redactSecurityEvidence(e, 400) : String(e)))
      : [];
    const primaryTargetFailed = Boolean(
      (rawReport?.target_repo && rawReport?.repo_scanned === false) ||
      (rawReport?.target_url && rawReport?.url_scanned === false) ||
      scanErrors.length > 0
    );
    const scanIncomplete = Boolean(
      rawReport?.scan_incomplete || rawReport?.overall_grade === "INCOMPLETE" || primaryTargetFailed
    );
    const repoScanned = Boolean(rawReport?.repo_scanned);
    const urlScanned = Boolean(rawReport?.url_scanned);
    const scores = recomputeSecurityAuditScores(mergedFindings, {
      scanIncomplete,
      repoScanned,
      urlScanned,
    });
    const baselineDiff = this._secBuildBaselineDiff(
      mergedFindings,
      scores.overall_score,
      baselineData,
      rawReport?.baseline_diff || null,
      config.useBaseline
    );

    const report = {
      tool_version: rawReport?.tool_version || "1.0.0",
      timestamp_utc: rawReport?.timestamp_utc || notes.updatedAt || utcNow(),
      target_repo: rawReport?.target_repo ?? (projState.localPath || null),
      target_url: rawReport?.target_url ?? (config.liveUrl || null),
      extra_urls: Array.isArray(rawReport?.extra_urls) ? rawReport.extra_urls : [],
      detected_stack: Array.isArray(rawReport?.detected_stack) ? rawReport.detected_stack : [],
      files_scanned: Number.isFinite(Number(rawReport?.files_scanned)) ? Number(rawReport.files_scanned) : 0,
      passive_requests_made: Number.isFinite(Number(rawReport?.passive_requests_made))
        ? Number(rawReport.passive_requests_made)
        : 0,
      repo_scanned: repoScanned,
      url_scanned: urlScanned,
      scan_incomplete: scanIncomplete,
      scan_errors: scanErrors,
      overall_score: scores.overall_score,
      overall_grade: scores.overall_grade,
      domain_scores: scores.domain_scores,
      summary_counts: scores.summary_counts,
      access_points: Array.isArray(rawReport?.access_points) ? rawReport.access_points : [],
      findings: mergedFindings,
      posture_checks: Array.isArray(rawReport?.posture_checks) ? rawReport.posture_checks : [],
      external_tools_used: Array.isArray(rawReport?.external_tools_used) ? rawReport.external_tools_used : [],
      warnings: Array.isArray(rawReport?.warnings) ? rawReport.warnings : [],
      baseline_diff: baselineDiff,
    };

    return {
      supported: true,
      hasReport: true,
      config,
      hasBaseline,
      baselineTimestamp,
      reportPath,
      report,
      remediationVerification,
    };
  }

  _secReadRemediationVerification(secDir, localRepoDir = "") {
    const receiptPath = path.join(secDir, "remediation-receipt.json");
    if (!isFile(receiptPath)) {
      return {
        hasReceipt: false,
        valid: false,
        code: "REMEDIATION_VERIFICATION_REQUIRED",
        reason: "Not verified yet — run sec_verify_remediation after security fixes to prove zero breakage.",
        verifiedAt: null,
        overallPass: false,
        executedStages: [],
        failedStages: [],
        browserTotals: null,
      };
    }
    const raw = readJson(receiptPath, null);
    const check = localRepoDir
      ? checkSecurityRemediationReceipt({
          pluginRoot: this.pluginRoot,
          repoPath: localRepoDir,
          receiptPath,
        })
      : {
          valid: Boolean(raw?.overall_pass),
          code: raw?.overall_pass ? "OK" : "REMEDIATION_VERIFICATION_FAILED",
          reason: raw?.overall_pass ? "Verified clean." : "Last verification run failed.",
          executedStages: Object.keys(raw?.stages || {}).filter((k) => raw?.stages?.[k]?.executed),
          failedStages: Object.keys(raw?.stages || {}).filter((k) => raw?.stages?.[k] && !raw?.stages?.[k]?.passed),
          receipt: raw,
        };
    const rcpt = check.receipt || raw || {};
    const stages = rcpt.stages && typeof rcpt.stages === "object" ? rcpt.stages : {};
    const executedStages =
      check.executedStages && check.executedStages.length > 0
        ? check.executedStages
        : Object.keys(stages).filter((k) => stages[k]?.executed);
    const failedStages =
      check.failedStages && check.failedStages.length > 0
        ? check.failedStages
        : Object.keys(stages).filter((k) => stages[k] && !stages[k]?.passed);
    const bs = stages.browser_smoke && typeof stages.browser_smoke === "object" ? stages.browser_smoke : null;
    const browserTotals = bs?.executed
      ? {
          routes_checked: Number(bs.routes_checked || 0),
          ...(bs.totals && typeof bs.totals === "object" ? bs.totals : {}),
        }
      : null;
    return {
      hasReceipt: true,
      valid: Boolean(check.valid),
      code: String(check.code || ""),
      reason: String(check.reason || ""),
      verifiedAt: rcpt.verified_at_utc || null,
      overallPass: Boolean(rcpt.overall_pass),
      executedStages,
      failedStages,
      browserTotals,
    };
  }

  secVerifyRemediation(opts = {}, projectScope = null) {
    const { effScope, projState, dir } = this._secRequireWebProject(projectScope);
    const localRepoDir =
      projState.localPath && isDir(projState.localPath)
        ? projState.localPath
        : isDir(effScope)
          ? effScope
          : "";
    if (!localRepoDir) {
      throw new Error("A local Web App repository folder is required to run sec_verify_remediation.");
    }
    const baselinePath = path.join(dir, "baseline.json");
    const result = runSecurityRemediationVerification({
      pluginRoot: this.pluginRoot,
      repoPath: localRepoDir,
      outDir: dir,
      buildCmd: opts.buildCmd || "",
      testCmd: opts.testCmd || "",
      smokeCmd: opts.smokeCmd || "",
      url: opts.url || "",
      routes: Array.isArray(opts.routes) ? opts.routes : [],
      allowLocalDev: Boolean(opts.allowLocalDev),
      allowStatuses: Array.isArray(opts.allowStatuses) ? opts.allowStatuses : [],
      baselinePath: isFile(baselinePath) ? baselinePath : "",
      skipSecurityRescan: Boolean(opts.skipSecurityRescan),
      timeoutSec: opts.timeoutSec,
    });
    return {
      passed: result.passed,
      receiptPath: result.receiptPath,
      receipt: result.receipt,
      state: this.secReadState(effScope),
    };
  }

  secRunAudit(opts = {}, projectScope = null) {
    const { effScope, projState, dir } = this._secRequireWebProject(projectScope);
    const prevConfig = this.secReadConfig(effScope);

    const rawLiveUrl = opts.liveUrl !== undefined ? String(opts.liveUrl || "").trim() : prevConfig.liveUrl || "";
    const rawExtraUrls = opts.extraUrls !== undefined ? opts.extraUrls : prevConfig.extraUrls || [];
    const localRepoDir =
      projState.localPath && isDir(projState.localPath)
        ? projState.localPath
        : isDir(effScope)
          ? effScope
          : "";

    let effScopeMode;
    if (VALID_SEC_AUDIT_SCOPES.has(opts.scope)) {
      effScopeMode = opts.scope;
    } else if (opts.scanRepo === false && rawLiveUrl) {
      effScopeMode = "url-only";
    } else if (opts.scanRepo === true && rawLiveUrl) {
      effScopeMode = "repo-and-url";
    } else if (opts.scanRepo === true && !rawLiveUrl) {
      effScopeMode = "repo-only";
    } else if (opts.liveUrl !== undefined && rawLiveUrl) {
      effScopeMode = localRepoDir ? "repo-and-url" : "url-only";
    } else {
      effScopeMode = prevConfig.scope || "repo-only";
    }

    const shouldScanRepo = opts.scanRepo !== undefined ? Boolean(opts.scanRepo) : effScopeMode !== "url-only";
    const shouldScanUrl = effScopeMode === "repo-and-url" || effScopeMode === "url-only";
    const effAllowLocalDev = Boolean(opts.allowLocalDev);
    const urlOpts = { allowLocalDev: effAllowLocalDev };

    let validatedLiveUrl = "";
    let validatedExtraUrls = [];
    if (shouldScanUrl) {
      if (!rawLiveUrl) {
        throw new Error(
          `A valid liveUrl (https://... or http://localhost:... with allowLocalDev: true) is required for "${effScopeMode}" Security Audit scope.`
        );
      }
      validatedLiveUrl = validateAuditUrl(rawLiveUrl, urlOpts);
      validatedExtraUrls = validateExtraUrls(validatedLiveUrl, rawExtraUrls, urlOpts);
    } else if (rawLiveUrl) {
      if (opts.liveUrl !== undefined) {
        // Validate explicitly supplied URL even in repo-only mode so unsafe/SSRF URLs are never persisted
        validatedLiveUrl = validateAuditUrl(rawLiveUrl, urlOpts);
        validatedExtraUrls = validateExtraUrls(validatedLiveUrl, rawExtraUrls, urlOpts);
      } else {
        // Previously stored URL (e.g. from an earlier allowLocalDev run): preserve only if valid under current policy
        try {
          validatedLiveUrl = validateAuditUrl(rawLiveUrl, urlOpts);
          validatedExtraUrls = validateExtraUrls(validatedLiveUrl, rawExtraUrls, urlOpts);
        } catch {
          validatedLiveUrl = "";
          validatedExtraUrls = [];
        }
      }
    }

    const repoPath = shouldScanRepo ? localRepoDir : "";
    if (shouldScanRepo && !repoPath) {
      throw new Error(
        "No local Web App repository folder is attached for static scanning. Attach a local folder or switch scope to url-only."
      );
    }
    if (!repoPath && !shouldScanUrl) {
      throw new Error("Provide a local Web App repository folder and/or a validated liveUrl to run Security Audit.");
    }

    const effRunExternal =
      opts.runExternalTools !== undefined ? Boolean(opts.runExternalTools) : prevConfig.runExternalTools;
    const effSkipTls = opts.skipTls !== undefined ? Boolean(opts.skipTls) : prevConfig.skipTls;
    const effSkipDns = opts.skipDns !== undefined ? Boolean(opts.skipDns) : prevConfig.skipDns;
    const effUseBaseline = opts.useBaseline !== undefined ? Boolean(opts.useBaseline) : prevConfig.useBaseline !== false;

    this.secSaveConfig(
      {
        scope: effScopeMode,
        liveUrl: validatedLiveUrl,
        extraUrls: validatedExtraUrls,
        allowLocalDev: effAllowLocalDev,
        runExternalTools: effRunExternal,
        skipTls: effSkipTls,
        skipDns: effSkipDns,
        useBaseline: effUseBaseline,
        confirmed: true,
      },
      effScope
    );

    const existingBaselineFile = path.join(dir, "baseline.json");
    const baselinePath = effUseBaseline && isFile(existingBaselineFile) ? existingBaselineFile : "";

    runWebsiteSecurityAudit({
      pluginRoot: this.pluginRoot,
      repoPath,
      liveUrl: shouldScanUrl ? validatedLiveUrl : "",
      extraUrls: shouldScanUrl ? validatedExtraUrls : [],
      allowLocalDev: effAllowLocalDev,
      outDir: dir,
      baselinePath,
      saveBaseline: false,
      runExternalTools: effRunExternal,
      skipTls: effSkipTls,
      skipDns: effSkipDns,
      timeoutSec: opts.timeoutSec,
    });

    let baselineSkippedWarning = "";
    if (opts.saveBaseline) {
      const postRunState = this.secReadState(effScope);
      const rep = postRunState.report;
      const isIncomplete = Boolean(
        !rep ||
        rep.scan_incomplete === true ||
        String(rep.overall_grade || "").trim().toUpperCase() === "INCOMPLETE"
      );
      if (isIncomplete) {
        baselineSkippedWarning =
          "Baseline was not saved because the security audit is INCOMPLETE — resolve target access/errors and re-run first.";
        const reportJsonPath = path.join(dir, "latest-report.json");
        const rawReport = readJson(reportJsonPath, null);
        if (rawReport && typeof rawReport === "object") {
          const prevWarnings = Array.isArray(rawReport.warnings) ? rawReport.warnings : [];
          if (!prevWarnings.includes(baselineSkippedWarning)) {
            rawReport.warnings = [...prevWarnings, baselineSkippedWarning];
            writeJsonAtomic(reportJsonPath, rawReport);
          }
        }
      } else {
        this.secSaveBaseline(effScope);
      }
    }

    const curAct = this.readActivity(effScope);
    if (curAct?.active && curAct.tool === "security-audit" && curAct.kind === "launching") {
      this.clearActivity(effScope);
    }

    const state = this.secReadState(effScope);
    if (baselineSkippedWarning && state.report) {
      const prevWarnings = Array.isArray(state.report.warnings) ? state.report.warnings : [];
      if (!prevWarnings.includes(baselineSkippedWarning)) {
        state.report.warnings = [...prevWarnings, baselineSkippedWarning];
      }
    }
    const openCriticalHigh = state.report
      ? (state.report.summary_counts?.CRITICAL || 0) + (state.report.summary_counts?.HIGH || 0)
      : 0;
    return {
      ...state,
      handoff: {
        securityAuditGrade: state.report?.overall_grade || null,
        securityAuditScore: state.report?.overall_score ?? null,
        securityAuditOpenCriticalHigh: openCriticalHigh,
      },
    };
  }

  secRecordFinding(input = {}, projectScope = null) {
    const { effScope } = this._secRequireWebProject(projectScope);

    const title = redactSecurityEvidence(input.title || "", 200);
    if (!title) throw new Error("Finding title is required.");
    const severity = String(input.severity || "MEDIUM").trim().toUpperCase();
    if (!VALID_SEC_SEVERITIES.has(severity)) {
      throw new Error(`Invalid finding severity "${input.severity}". Expected CRITICAL, HIGH, MEDIUM, LOW, or INFO.`);
    }
    const rawDomain = String(input.domain || "design_logic").trim().toLowerCase();
    const domain = rawDomain in SEC_DOMAIN_LABELS ? rawDomain : slugify(rawDomain).replace(/-/g, "_") || "design_logic";
    const location = redactSecurityEvidence(input.location || "", 240);
    if (!location) throw new Error("Finding location (file:line or URL) is required.");
    const evidence = redactSecurityEvidence(input.evidence || "", 400);
    if (!evidence) throw new Error("Redacted finding evidence is required.");
    const attackVector = redactSecurityEvidence(input.attack_vector || "", 600);
    if (!attackVector) throw new Error("Finding attack_vector description is required.");
    const remediation = redactSecurityEvidence(input.remediation || "", 800);
    if (!remediation) throw new Error("Finding remediation guidance is required.");

    const ruleId =
      String(input.rule_id || "").trim().slice(0, 64) ||
      `AGENTIC-${domain.toUpperCase().replace(/[^A-Z0-9]+/g, "_").slice(0, 14)}-${sha16(`${title}|${location}`).slice(0, 6).toUpperCase()}`;

    const fingerprint = computeFindingFingerprint(ruleId, location, title);
    const rawPhase = String(input.hardening_phase || "").trim().toUpperCase();
    const defaultPhase =
      severity === "CRITICAL" ? "P0" : severity === "HIGH" ? "P1" : severity === "MEDIUM" ? "P2" : "P3";
    const hardeningPhase = VALID_SEC_PHASES.has(rawPhase) ? rawPhase : defaultPhase;

    const now = utcNow();
    const record = {
      fingerprint,
      rule_id: ruleId,
      title,
      severity,
      confidence: "HIGH",
      domain,
      source: "agentic_review",
      owasp_2025: redactSecurityEvidence(input.owasp_2025 || "A01:2025", 40),
      asvs_5: redactSecurityEvidence(input.asvs_5 || "V1.1", 40),
      cwe: redactSecurityEvidence(input.cwe || "CWE-200", 40),
      location,
      evidence,
      attack_vector: attackVector,
      remediation,
      hardening_phase: hardeningPhase,
      api_top10: input.api_top10 ? redactSecurityEvidence(input.api_top10, 40) : null,
      llm_top10: input.llm_top10 ? redactSecurityEvidence(input.llm_top10, 40) : null,
      references: Array.isArray(input.references)
        ? input.references.map((r) => redactSecurityEvidence(r, 200)).filter(Boolean).slice(0, 8)
        : [],
      origin: "agentic",
      status: "confirmed",
      statusNote: "",
      recordedAt: now,
      updatedAt: now,
    };

    const notes = this._secReadVerifiedNotes(effScope);
    const idx = notes.agenticFindings.findIndex((f) => f.fingerprint === fingerprint);
    if (idx >= 0) {
      notes.agenticFindings[idx] = {
        ...notes.agenticFindings[idx],
        ...record,
        recordedAt: notes.agenticFindings[idx].recordedAt || now,
      };
    } else {
      notes.agenticFindings.push(record);
    }
    this._secWriteVerifiedNotes(notes, effScope);

    return {
      finding: record,
      state: this.secReadState(effScope),
    };
  }

  secUpdateFinding({ fingerprint, status, note, fromUi = false } = {}, projectScope = null) {
    const { effScope, projState, dir } = this._secRequireWebProject(projectScope);

    const fp = String(fingerprint || "").trim();
    if (!fp || !/^[A-Za-z0-9_-]{4,64}$/.test(fp)) {
      throw new Error("Invalid finding fingerprint.");
    }
    const cleanStatus = String(status || "").trim().toLowerCase();
    if (!VALID_SEC_FINDING_STATUSES.has(cleanStatus)) {
      throw new Error(`Invalid finding status "${status}". Expected open, confirmed, false-positive, or fixed.`);
    }

    const currentState = this.secReadState(effScope);
    const exists = Boolean(currentState.report?.findings?.some((f) => f.fingerprint === fp));
    if (!exists) {
      throw new Error(`Security Audit finding with fingerprint "${fp}" was not found in this project's report.`);
    }

    // Mechanical zero-breakage gate: agents cannot mark findings "fixed" without a fresh passing SHA-256 remediation receipt!
    if (cleanStatus === "fixed" && !fromUi) {
      const localRepoDir =
        projState.localPath && isDir(projState.localPath)
          ? projState.localPath
          : isDir(effScope)
            ? effScope
            : "";
      if (localRepoDir) {
        const receiptPath = path.join(dir, "remediation-receipt.json");
        const check = checkSecurityRemediationReceipt({
          pluginRoot: this.pluginRoot,
          repoPath: localRepoDir,
          receiptPath,
        });
        if (!check.valid) {
          throw new Error(
            `${check.code}: Cannot mark Security Audit finding "${fp}" as "fixed" — ${check.reason}`
          );
        }
      }
    }

    const cleanNote = note !== undefined ? redactSecurityEvidence(note, 600) : undefined;
    const notes = this._secReadVerifiedNotes(effScope);
    const prevOverride = notes.statusOverrides[fp] || {};
    notes.statusOverrides[fp] = {
      status: cleanStatus,
      note: cleanNote !== undefined ? cleanNote : prevOverride.note || "",
      updatedAt: utcNow(),
    };

    const agenticIdx = notes.agenticFindings.findIndex((f) => f.fingerprint === fp);
    if (agenticIdx >= 0) {
      notes.agenticFindings[agenticIdx] = {
        ...notes.agenticFindings[agenticIdx],
        status: cleanStatus,
        statusNote: notes.statusOverrides[fp].note,
        updatedAt: utcNow(),
      };
    }

    this._secWriteVerifiedNotes(notes, effScope);
    return {
      fingerprint: fp,
      status: cleanStatus,
      note: notes.statusOverrides[fp].note,
      state: this.secReadState(effScope),
    };
  }

  secSaveBaseline(projectScope = null) {
    const { effScope, dir } = this._secRequireWebProject(projectScope);
    const currentState = this.secReadState(effScope);
    if (!currentState.hasReport || !currentState.report) {
      throw new Error("No Security Audit report exists for this project yet. Run sec_run_audit before saving a baseline.");
    }
    if (
      currentState.report.scan_incomplete === true ||
      String(currentState.report.overall_grade || "").trim().toUpperCase() === "INCOMPLETE"
    ) {
      throw new Error(
        "Cannot save an INCOMPLETE security audit as baseline — resolve target access/errors and re-run first."
      );
    }
    const baselinePath = path.join(dir, "baseline.json");
    const snapshot = {
      ...currentState.report,
      baseline_diff: null,
      saved_as_baseline_at: utcNow(),
    };
    writeJsonAtomic(baselinePath, snapshot);
    return {
      baselinePath,
      baselineTimestamp: snapshot.timestamp_utc,
      state: this.secReadState(effScope),
    };
  }

  // ==========================================================================
  // 7. FULL-SUITE ANONYMIZED DEMO SEEDER ("Kestrel Studio (Demo)")
  // ==========================================================================
  seedFullSuiteDemo() {
    this.clearActivity(this.ecDemoRoot);

    // 1. Seed Feature Builder demo contract with Before/After PNGs
    const sampleDir = path.join(this.dataDir, "demo", "fb-shots");
    const beforeShot = path.join(sampleDir, "before_toolbar.png");
    const afterShot = path.join(sampleDir, "after_r2_toolbar.png");
    makeDemoMockupPng(beforeShot, false);
    makeDemoMockupPng(afterShot, true);

    const demoScopeKey = this.projectScopeKey(this.ecDemoRoot);
    const fbPath = path.join(this.fbContractsDir, demoScopeKey, "kestrel-studio-demo.json");
    fs.mkdirSync(path.dirname(fbPath), { recursive: true });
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
    const optDemoDir = this.optDemoDir;
    if (isDir(optDemoDir)) fs.rmSync(optDemoDir, { recursive: true, force: true });
    fs.mkdirSync(optDemoDir, { recursive: true });
    const dummyRepo = path.join(this.demoDir, "kestrel-studio-repo");
    fs.mkdirSync(path.join(dummyRepo, "Sources", "Engine"), { recursive: true });
    writeTextAtomic(path.join(dummyRepo, "Sources", "Engine", "RenderLoop.swift"), "// baseline\n");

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
        "external-provider": "Audited cloud preview sync & CDN paths: GCP Cloud Storage/Transcoder (~$420/mo) and Cloudflare Workers/R2 (~$85/mo).",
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
        criteria_impacts: {
          performance: "improves",
          efficiency: "improves",
          cost: "neutral",
        },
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
        criteria_impacts: {
          performance: "improves",
          efficiency: "improves",
          cost: "improves",
        },
      },
      {
        id: "waveform_ram_energy",
        category: "internal-resource",
        title: "Cloud Render Sync, Waveform RAM & Preview Egress",
        benchmark_metric: "energy_mj_per_clip",
        benchmark_unit: "mJ/clip",
        direction: "minimize",
        benchmark_summary: "Peak unified memory (MB), CPU energy (mJ), and Cloud Storage / R2 preview egress per imported clip.",
        researched_mechanisms: [
          "Aligned reusable PCM scratch slabs + Accelerate vDSP vectorized peak/RMS reduction",
          "Batched Cloudflare R2 preview caching vs. warm GCP Transcoder prefetch pool",
        ],
        research_refs: ["res_vdsp_waveform"],
        files_involved: ["Sources/Engine/Waveform.c"],
        estimated_hours: 1.25,
        cost_or_resource_driver: "Transient audio buffer allocations & Cloud Storage egress on remote clips",
        may_affect_output_quality: true,
        criteria_impacts: {
          performance: "tradeoff",
          efficiency: "improves",
          cost: "improves",
        },
        tradeoff_summary:
          "Speed vs. Cloud Bill trade-off: batching previews through Cloudflare R2 cuts GCP egress & transcoder spend by ~45%, whereas keeping warm transcoder instances speeds up remote preview loading by ~38%.",
        tradeoff_options: [
          {
            id: "cost_first",
            label: "Option A · Lower Cloud Bill",
            favors: "cost",
            gains: "-45% monthly GCP egress & transcoder spend (~$190/mo saved) + -18% peak RAM",
            tradeoff: "Adds ~140ms cold-start latency on first uncached remote clip preview",
          },
          {
            id: "speed_first",
            label: "Option B · Faster Response",
            favors: "performance",
            gains: "-38% remote preview latency (<45ms p95) via warm edge prefetch pool",
            tradeoff: "Keeps warm Cloud Run / Transcoder pool active (+$65/mo cloud bill, +80 MB RAM)",
          },
        ],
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
        criteria_impacts: { performance: "improves", efficiency: "improves", cost: "neutral" },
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
        criteria_impacts: { performance: "improves", efficiency: "improves", cost: "improves" },
      },
      {
        id: "waveform_ram_energy",
        title: "Cloud Render Sync, Waveform RAM & Preview Egress",
        baseline_display: "18.4 mJ/clip · $420/mo GCP egress",
        modest_display: "-45% cloud egress (~$190/mo saved)",
        ambitious_display: "-38% preview latency OR -$190/mo bill",
        expected_gain_summary: "Speed vs. Cost trade-off: pick Option A (Lower Cloud Bill) or Option B (Faster Response) on the Targets card.",
        roi_verdict: "Trade-Off Choice",
        recommended: false,
        modest_hours: 1.25,
        ambitious_hours: 2.25,
        fleet_size: 2,
        criteria_impacts: { performance: "tradeoff", efficiency: "improves", cost: "improves" },
        tradeoff_note: "Lower cloud egress bill (-$190/mo) trades ~140ms first-clip cold start vs. warm pool (+$65/mo).",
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

    let optDemoSeeded = false;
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
      // Ensure optional criteria_impacts / tradeoff_options are present in demo catalog even on older dd_campaign builds
      const demoDiscPath = path.join(optDemoDir, "discovery_catalog.json");
      const demoDisc = readJson(demoDiscPath, null);
      if (demoDisc && Array.isArray(demoDisc.items)) {
        const byId = new Map(optItems.map((it) => [it.id, it]));
        let patched = false;
        for (const item of demoDisc.items) {
          const src = byId.get(item.id);
          if (!src) continue;
          if (!item.criteria_impacts && src.criteria_impacts) {
            item.criteria_impacts = src.criteria_impacts;
            patched = true;
          }
          if (!item.tradeoff_options && src.tradeoff_options) {
            item.tradeoff_options = src.tradeoff_options;
            patched = true;
          }
          if (!item.tradeoff_summary && src.tradeoff_summary) {
            item.tradeoff_summary = src.tradeoff_summary;
            patched = true;
          }
        }
        if (patched) writeJsonAtomic(demoDiscPath, demoDisc);
      }
      const pyOkCmd = `${JSON.stringify(py.bin)} -c "print('ok')"`;
      runDd([
        "init", "--campaign-dir", optDemoDir, "--project-name", "Kestrel Studio (Demo)", "--platform", "macos",
        "--repo-root", dummyRepo, "--metric-name", "frames_per_sec", "--direction", "maximize",
        "--true-eval-cmd", pyOkCmd, "--correctness-cmd", pyOkCmd,
        "--surrounding-check-cmd", pyOkCmd, "--ui-check-cmd", pyOkCmd,
        "--quality-check-cmd", pyOkCmd, "--has-ui", "--allowlist", "Sources/",
        "--domain-profile", "desktop-app", "--budget-hours", "2.5", "--max-hours", "4.0", "--fleet-size", "3", "--force",
      ]);
      const baseSnapObj = JSON.parse(
        runDd(["snapshot", "--campaign-dir", optDemoDir, "--worktree", dummyRepo, "--label", "baseline"])
      );
      const demoBaseHash = baseSnapObj.snapshot_hash;
      runDd([
        "record-baseline", "--campaign-dir", optDemoDir, "--baseline-snapshot-hash", demoBaseHash,
        "--surrounding-features", JSON.stringify([
          { id: "feat_cmdk", name: "Cmd+K Command Palette", verified_on_baseline: true },
          { id: "feat_export", name: "Lossless ProRes Export", verified_on_baseline: true },
        ]),
        "--ui-checks", JSON.stringify([{ id: "ui_toolbar", view: "Timeline Toolbar", viewport: "1440x900", verified_on_baseline: true }]),
        "--quality-checks", JSON.stringify([{ id: "qual_sha256", output_artifact: "export_frame_sha256", tolerance: "exact", verified_on_baseline: true }]),
      ]);
      for (const sc of ["43.9", "44.5", "44.1", "44.3"]) {
        runDd([
          "record-eval", "--campaign-dir", optDemoDir, "--target-id", "baseline", "--snapshot-hash", demoBaseHash,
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
      let finalDemoWinHash = demoBaseHash;
      for (const [label, srcLine, yScore, trueScore] of [
        ["snap_1a_pool", "// v1: 12-slot MTLTexture ring buffer\n", 58.2, "58.4"],
        ["snap_1b_prefetch", "// v2: ring buffer + deterministic seek prefetch\n", 71.0, "71.5"],
        ["snap_2_combined", "// v3: ring buffer + seek prefetch + NEON blend\n", 85.8, "86.1"],
      ]) {
        writeTextAtomic(path.join(dummyRepo, "Sources", "Engine", "RenderLoop.swift"), srcLine);
        const snapObj = JSON.parse(
          runDd(["snapshot", "--campaign-dir", optDemoDir, "--worktree", dummyRepo, "--label", label])
        );
        const sh = snapObj.snapshot_hash;
        finalDemoWinHash = sh;
        runDd(["verify-iteration", "--campaign-dir", optDemoDir, "--snapshot-hash", sh, "--worktree", dummyRepo]);
        runDd(["record-yardstick-eval", "--campaign-dir", optDemoDir, "--yardstick-id", "y_metal_pool", "--worker-id", "w1", "--snapshot-hash", sh, "--score", String(yScore)]);
        runDd(["record-eval", "--campaign-dir", optDemoDir, "--target-id", "timeline_scrub_fps", "--yardstick-id", "y_metal_pool", "--snapshot-hash", sh, "--score", trueScore, "--func-verified", "--ui-verified", "--quality-verified", "--seconds", "18"]);
      }
      runDd([
        "document-win", "--campaign-dir", optDemoDir, "--snapshot-hash", finalDemoWinHash, "--target-id", "timeline_scrub_fps",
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
      optDemoSeeded = true;
    } catch {
      // keep demo resilient even if python3 is unavailable
    }

    // 3. Seed Error Checker multi-round synthetic demo session
    if (isDir(this.ecDemoRoot)) fs.rmSync(this.ecDemoRoot, { recursive: true, force: true });
    fs.mkdirSync(this.ecDemoRoot, { recursive: true });
    const ecDemo = this.engines.ecDemo.createDemoSession(this.ecDemoRoot, { includeRound1: true });
    const demoRootCanon = canonicalPath(ecDemo.root);
    const demoSessionCanon = canonicalPath(ecDemo.sessionDir);
    this.ecRememberTarget(
      {
        id: sha16(`session|${demoSessionCanon}`),
        label: "Kestrel Studio (Demo) · QA Loop",
        isDemo: true,
        mode: "session",
        project: demoRootCanon,
        session: demoSessionCanon,
        run: null,
        against: null,
        hasActiveMarker: false,
      },
      demoRootCanon
    );

    // 4. Confirm Demo Project & Full 1 -> 2 -> 3 Pipeline
    this.saveProjectState({
      detected: true,
      confirmed: true,
      confirmedAt: utcNow(),
      sourceType: "demo",
      projectName: "Kestrel Studio (Demo)",
      localPath: demoRootCanon,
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

    if (optDemoSeeded) {
      this.optSetActiveCampaign(optDemoDir, { label: "Kestrel Studio (Demo)", projectPath: demoRootCanon, setActive: true });
    }

    // 5. Seed Demo Optimization Criteria & Anonymized Cloud Usage Baselines (strictly per-project!)
    this.optSaveBenchmarkPlan(
      {
        checkedAt: utcNow(),
        detectedBenchmarks: [
          {
            id: "bench-timeline",
            label: "benchmarks/timeline-scrub.bench.mjs",
            plainTitle: "Timeline Scrub Speed Benchmark",
            whatItTests: "Measures how smoothly the app scrubs a 4K timeline without frame stutters.",
            howItTests: "Replays a fixed 120-frame scrub sequence repeatedly and records worst-case frame time.",
            bullets: [
              "What it tests: Measures how smoothly the app scrubs a 4K timeline without frame stutters.",
              "How it tests: Replays a fixed 120-frame scrub sequence repeatedly and records worst-case frame time.",
              "Tracks: Frame Smoothness, Interactive Responsiveness.",
              "Noise control: Runs warmup passes before timing so background spikes do not skew results.",
            ],
            metricHints: ["Frame Smoothness", "Interactive Responsiveness"],
            category: "Playback & Rendering",
            priority: "primary",
            recommended: true,
            kind: "file",
            path: "benchmarks/timeline-scrub.bench.mjs",
            command: "node benchmarks/timeline-scrub.bench.mjs --frames 120",
            framework: "Node.js",
          },
        ],
        filteredOutCount: 4,
        selectionGuidance: "Found 1 runnable benchmark in your repo (automatically filtered out 4 helper, doc, and report files).",
        useRecommendedPackage: true,
        includeCustom: true,
        externalRepos: [],
        publishToGithubAtEnd: true,
        githubPublishRepoName: "kestrel-studio-benchmark",
        githubPublishVisibility: "public",
        mode: "both",
        selectedExisting: ["node benchmarks/timeline-scrub.bench.mjs --frames 120"],
        customName: "Kestrel Studio Unified Playback & Cloud Export Suite",
        customWorkflow: "Scrub 120-frame 4K timeline smoothly and trim cloud export & CDN wait time without losing visual quality",
        customMetric: "p95 frame time",
        customUnit: "ms/frame",
        customDirection: "minimize",
        customWorkload: "Deterministic 120-frame 4K fixture (5 warmup + 4 measured runs)",
        proposedCommand: "node benchmarks/kestrel-custom-scrub.bench.mjs --seed 42",
        proposedFiles: ["benchmarks/kestrel-custom-scrub.bench.mjs"],
        saveLocation: "repo-benchmarks",
        status: "locked",
        confirmed: true,
        lockedAt: utcNow(),
        calibration: {
          count: 4,
          runs: [24.2, 24.1, 24.4, 24.2],
          mean: 24.225,
          median: 24.2,
          stdev: 0.1258,
          cvPct: 0.52,
          maxCvPct: 15,
          stable: true,
        },
        lockedFiles: {
          "benchmarks/kestrel-custom-scrub.bench.mjs": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        },
      },
      demoRootCanon,
      { reset: true, fromApproval: true, allowUnlock: true }
    );
    this.optSaveCriteria(
      {
        confirmed: true,
        goals: { performance: true, efficiency: true, cost: true },
        tradeoffPriority: "pareto-choose",
        notes: "Keep 60 fps scrubbing smooth while trimming cloud render & CDN costs.",
        perTargetTradeoffs: {},
      },
      demoRootCanon
    );
    this.optSaveCloudBaselines(
      {
        confirmed: true,
        checkedAt: utcNow(),
        baselineMode: "live-cloud",
        customMonthlyBudgetUsd: 550,
        billingNotes: "Focus on trimming Cloud Storage egress and transcoder cold starts without slowing 4K scrub previews.",
        providers: [
          {
            id: "gcp",
            detectedInCode: true,
            addedManually: false,
            detectedServices: ["Cloud Storage", "Transcoder API", "Firestore"],
            detectedCostDrivers: [
              "Cloud Storage egress (180 GB/mo)",
              "Transcoder API (12k jobs/mo)",
              "Firestore enabled",
            ],
            evidence: ["firebase.json", "@google-cloud/storage in package.json"],
            authStatus: "signed-in",
            accountLabel: "kestrel-media-demo · dev@kestrel.demo",
            monthlySpendUsd: 420,
            usageSummary: "180 GB/mo Cloud Storage egress · 12k transcoder jobs/mo",
            skipped: false,
          },
          {
            id: "cloudflare",
            detectedInCode: true,
            addedManually: false,
            detectedServices: ["Workers", "R2"],
            detectedCostDrivers: ["Workers requests (4.2M/mo)", "R2 buckets (preview-cache)"],
            evidence: ["wrangler.toml", "wrangler in package.json"],
            authStatus: "signed-in",
            accountLabel: "kestrel-cdn-demo · dev@kestrel.demo",
            monthlySpendUsd: 85,
            usageSummary: "4.2M Workers requests/mo · R2 preview cache",
            skipped: false,
          },
        ],
      },
      demoRootCanon
    );

    // 5B. Seed Demo Feature Builder Grill Me+ Completed Refinement (so 1. Refine tab displays a polished approved spec)
    const demoNow = utcNow();
    this.fbSaveRefinement(
      {
        status: "approved",
        mode: "quick",
        taskBrief: "Polish timeline toolbar geometry, maximize canvas layout, and export sheet responsiveness.",
        branches: [
          {
            id: "toolbar-geometry",
            title: "Toolbar Geometry & Alignment",
            status: "resolved",
            summary: "Tight 36px flush-right frosted button channel with zero dead padding.",
          },
          {
            id: "window-maximize",
            title: "Maximize Layout & Narrow Widths",
            status: "resolved",
            summary: "Keep 236px media sidebar pinned on maximize and prevent badge wrap at 760px width.",
          },
          {
            id: "a11y-protection",
            title: "Keyboard Focus & Protected Surfaces",
            status: "resolved",
            summary: "Restore firstResponder to Export trigger on Escape; protect Cmd+K palette and ProRes parity.",
          },
        ],
        codebaseFacts: [
          {
            id: "fact-1",
            fact: "TimelineToolbarView currently inherits an 84px min-height container with trailing Spacer padding.",
            source: "Sources/UI/TimelineToolbarView.swift:42",
          },
          {
            id: "fact-2",
            fact: "WorkspaceSplitView collapses the 236px left media sidebar whenever canvas maximize toggles full-width mode.",
            source: "Sources/UI/WorkspaceSplitView.swift:118",
          },
          {
            id: "fact-3",
            fact: "ExportSheetView does not restore keyboard focus to the Export button after Escape dismissal.",
            source: "Sources/UI/ExportSheetView.swift:204",
          },
        ],
        pendingQuestion: null,
        history: [
          {
            id: "Q-1",
            branchId: "toolbar-geometry",
            branchTitle: "Toolbar Geometry & Alignment",
            question: "How should the top timeline toolbar button channel align across wide and narrow windows?",
            whyItMatters: "TimelineToolbarView currently spans 84px tall with a right void that pushes preview controls off balance.",
            selectedOptionIds: ["opt-a"],
            selectedLabels: ["36px flush-right frosted channel"],
            answerSummary: "36px flush-right frosted channel",
            answeredAt: demoNow,
          },
          {
            id: "Q-2",
            branchId: "window-maximize",
            branchTitle: "Maximize Layout & Narrow Widths",
            question: "When maximizing the preview canvas, should the 236px left media sidebar stay pinned or auto-hide?",
            whyItMatters: "WorkspaceSplitView currently collapses the media sidebar on maximize, disrupting drag-and-drop editing.",
            selectedOptionIds: ["opt-a"],
            selectedLabels: ["Keep 236px media sidebar & sticky header pinned"],
            answerSummary: "Keep 236px media sidebar & sticky header pinned",
            answeredAt: demoNow,
          },
        ],
        spec: {
          title: "Kestrel Studio — Timeline Toolbar & Export Polish",
          goal: "Tighten the top timeline toolbar into a flush-right 36px frosted channel, keep the 236px media sidebar pinned on canvas maximize, eliminate export sheet clipping at 760px width, and restore keyboard focus on Escape.",
          decisions: [
            "Render the top toolbar as a flush-right 36px frosted button channel hugging 24px action buttons with <= 6px vertical padding.",
            "Keep the 236px left media sidebar and sticky top header pinned when maximizing the preview canvas.",
            "Ensure all Export sheet preset labels and codec chips fit cleanly on a single line down to 760px window width.",
            "Return keyboard firstResponder focus directly to the Export button within 100ms on Escape dismiss.",
          ],
          edgeCases: [
            "Narrow 760px window resize while Export sheet is open with long codec badges (ProRes 422 HQ).",
            "Rapid canvas maximize/restore toggling across both 1440x900 and 1920x1080 displays.",
            "Keyboard-only navigation opening Export sheet and dismissing via Escape.",
          ],
          nonGoals: [
            "Do not redesign the Cmd+K quick command palette layout or ranking.",
            "Do not modify ProRes encoder defaults or HDR color-space metadata.",
          ],
          protectedAreas: [
            "Left media browser sidebar",
            "Timeline playhead scrub",
            "Cmd+K quick command palette",
            "Lossless export bit-exact parity",
          ],
          proposedRequirements: [
            {
              title: "Tighten top toolbar button channel",
              criteria: "Toolbar channel height <= 36px hugging 24px buttons with <= 6px vertical padding and 0px empty right void",
              verify: "Capture live macOS window PNG, measure channel height & right margin in px, and diff against before_toolbar.png",
              priority: "critical",
              category: "Layout",
              touchedFiles: ["Sources/UI/TimelineToolbarView.swift", "Sources/UI/ThemeTokens.swift"],
            },
            {
              title: "Keep media sidebar pinned when maximizing canvas",
              criteria: "Maximized 1440x900 and 1920x1080 windows retain left sidebar (236px) and sticky header without collapsing",
              verify: "Toggle Maximize across Timeline & Export views and assert sidebar width >= 220px live",
              priority: "high",
              category: "Windowing",
              touchedFiles: ["Sources/UI/WorkspaceSplitView.swift"],
            },
            {
              title: "Prevent export sheet label truncation at narrow widths",
              criteria: "Zero horizontal overflow and all preset labels fit cleanly on one line with 0px clipping",
              verify: "Resize window to 760px width, open Export sheet, and confirm 0px overflow",
              priority: "high",
              category: "Responsive",
              touchedFiles: ["Sources/UI/ExportSheetView.swift"],
            },
            {
              title: "Restore keyboard focus on Esc dismiss of export sheet",
              criteria: "Escape closes sheet in < 100ms and focus returns directly to Export trigger",
              verify: "Open Export sheet via keyboard, press Escape, and assert firstResponder returns to Export button",
              priority: "medium",
              category: "Accessibility",
              touchedFiles: ["Sources/UI/ExportSheetView.swift"],
            },
          ],
          compiledAt: demoNow,
        },
        userNotes: "Approved Option A — keep the 36px flush-right frosted toolbar and verify narrow 760px layout.",
        awaitingAgent: false,
        awaitingMessage: "",
        startedAt: demoNow,
        approvedAt: demoNow,
      },
      demoRootCanon
    );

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
  // 8. SESSION RESET (Non-Destructive Return to Screen 1 — Scoped Per Project!)
  // ==========================================================================
  resetSession(projectScope = null, { attachedRoots = [] } = {}) {
    const validRoots = (attachedRoots || []).filter((r) => isDir(r));
    const effScope = this._resolveEffectiveProjectScope(projectScope || validRoots[0] || null);
    if (effScope) {
      const prevProj = this.readProjectState(effScope);
      if (prevProj.detected) {
        this.saveProjectState(
          {
            ...prevProj,
            confirmed: false,
            confirmedAt: null,
          },
          { addToRecent: false, updateLastActive: false }
        );
        // Keep legacy global project.json consistent if it happens to belong to this exact scope
        const legacyProj = readJson(this.projectFile, null);
        if (legacyProj) {
          const legacyScope =
            legacyProj.localPath || legacyProj.githubSlug || legacyProj.githubUrl || legacyProj.projectName || "";
          if (legacyScope && this.projectScopeKey(legacyScope) === this.projectScopeKey(effScope)) {
            writeJsonAtomic(this.projectFile, {
              ...legacyProj,
              confirmed: false,
              confirmedAt: null,
              updatedAt: utcNow(),
            });
          }
        }
      }
      this.saveWorkflowState(defaultWorkflowState(), effScope);
      this.fbSaveRefinement(defaultFbRefinement(""), effScope, { reset: true });
      this.optSaveCriteria(defaultOptimizationCriteria(), effScope, { reset: true, mirrorToCampaign: false });
      this.optSaveCloudBaselines(defaultCloudBaselines(), effScope, { reset: true, mirrorToCampaign: false });
      this.optSaveBenchmarkPlan(defaultCustomBenchmark(), effScope, { reset: true, mirrorToCampaign: false });
      this.secSaveConfig(defaultSecurityAuditConfig(), effScope, { reset: true });
      this.clearActivity(effScope);
      this.clearAgentNote(effScope);
    } else {
      this.clearActivity(null);
      this.clearAgentNote(null);
    }

    return this.buildUnifiedPayload({
      attachedRoots: validRoots,
      projectScope: effScope || null,
      focusScreen: "setup-project",
      reset: true,
    });
  }

  // ==========================================================================
  // 9. UNIFIED SUITE PAYLOAD (for open_builder_suite & bs_get_state — Strictly Scoped!)
  // ==========================================================================
  buildUnifiedPayload({
    attachedRoots = [],
    projectScope = null,
    focusScreen = null,
    focusSubview = null,
    focusId = null,
    optOpts = {},
    ecOpts = {},
    reset = false,
    promptResumeIfConfirmed = false,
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
    project.contextMapSummary = resolvedScope ? this.readContextMapSummary(resolvedScope) : null;
    const workflow = this.readWorkflowState(resolvedScope);
    let activity = this.readActivity(resolvedScope);
    const lastCompletedActivity = this.readLastCompletedActivity(resolvedScope);
    const agentNote = this.readAgentNote(resolvedScope);
    const featureBuilder = this.fbBuildState(null, resolvedScope);
    const optimizer = this.optBuildState(optOpts?.campaignDir || "", resolvedScope);
    workflow.optimizationCriteria = {
      confirmed: Boolean(optimizer?.criteria?.confirmed),
      confirmedAt: optimizer?.criteria?.confirmedAt || null,
      goals: optimizer?.criteria?.goals || { performance: true, efficiency: false, cost: false },
      tradeoffPriority: optimizer?.criteria?.tradeoffPriority || "pareto-choose",
      cloudConfirmed: Boolean(optimizer?.cloudBaselines?.confirmed),
      cloudProviderCount: Array.isArray(optimizer?.cloudBaselines?.providers)
        ? optimizer.cloudBaselines.providers.filter((p) => !p.skipped).length
        : 0,
    };
    const errorChecker = this.ecBuildState(
      { ...(ecOpts || {}), project: ecOpts?.project || project.localPath || undefined },
      validRoots,
      resolvedScope
    );
    const securityAudit = this.secReadState(resolvedScope);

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
    // Clear stale in-progress Feature Builder activity (e.g. "verify · 75%") once the current run's contract passes all 6 gates
    if (
      activity?.active &&
      (activity.tool === "feature-builder" || activity.tool === "suite") &&
      featureBuilder?.hasContract &&
      featureBuilder.evaluation?.passed
    ) {
      const fbTs = Date.parse(featureBuilder.ledger?.updatedAt || featureBuilder.ledger?.createdAt || "");
      const actStartTs = Date.parse(activity.startedAt || activity.updatedAt || "");
      const wfStartTs = Date.parse(workflow.confirmedAt || "");
      const contractBelongsToRun =
        project.sourceType === "demo" ||
        (!Number.isNaN(fbTs) && !Number.isNaN(actStartTs) && fbTs >= actStartTs - 5000) ||
        (activity.tool === "feature-builder" &&
          !Number.isNaN(fbTs) &&
          !Number.isNaN(wfStartTs) &&
          fbTs >= wfStartTs - 5000);
      if (contractBelongsToRun) {
        activity = null;
      }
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
    if (
      activity?.active &&
      activity.tool === "security-audit" &&
      activity.kind === "launching" &&
      securityAudit?.hasReport &&
      securityAudit.report?.timestamp_utc
    ) {
      const actTs = Date.parse(activity.startedAt || activity.updatedAt || "");
      const repTs = Date.parse(securityAudit.report.timestamp_utc);
      if (!Number.isNaN(actTs) && !Number.isNaN(repTs) && repTs >= actTs - 5000) {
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

    // Build a non-intrusive "Continue or Start Over?" prompt when opening Builder Suite fresh
    // on a project that already has a confirmed prior workflow (and nothing is actively running).
    let resumePrompt = null;
    if (
      promptResumeIfConfirmed &&
      !focusScreen &&
      !reset &&
      project.detected &&
      project.sourceType !== "demo" &&
      project.confirmed &&
      workflow.confirmed &&
      !activity?.active
    ) {
      const stageLabelFor = (id) =>
        id === "feature-builder"
          ? "1. Feature Builder"
          : id === "optimizer"
            ? "2. Optimizer"
            : id === "error-checker"
              ? "3. Error Checker"
              : id === "security-audit"
                ? "4. Security Audit"
                : id === "setup-tools"
                  ? "Tools & Scope"
                  : "Project & Platform";
      const scopeLabelFor = (sc) => (sc === "entire-app" ? "Entire App" : "Task Area");
      const pipelineLabels = (Array.isArray(workflow.order) ? workflow.order : []).map((id) => {
        if (id === "feature-builder") return "1. Feature Builder";
        if (id === "optimizer") return `2. Optimizer (${scopeLabelFor(workflow.optimizerScope)})`;
        if (id === "error-checker") return `3. Error Checker (${scopeLabelFor(workflow.errorCheckerScope)})`;
        if (id === "security-audit") return "4. Security Audit";
        return stageLabelFor(id);
      });
      const candidateTimestamps = [
        workflow.updatedAt,
        workflow.confirmedAt,
        lastCompletedActivity?.completedAt,
        lastCompletedActivity?.updatedAt,
        agentNote?.updatedAt,
        optimizer?.assessment_recorded_at,
        errorChecker?.humanSummary?.loopExit?.ts,
      ]
        .filter((t) => typeof t === "string" && !Number.isNaN(Date.parse(t)))
        .sort((a, b) => Date.parse(b) - Date.parse(a));
      const highlights = [];
      if (featureBuilder?.hasContract) {
        const reqs = Array.isArray(featureBuilder.ledger?.requirements) ? featureBuilder.ledger.requirements : [];
        const doneReqs = reqs.filter((r) => {
          const st = String(r.status || "").toUpperCase();
          return st === "PASS" || st === "VERIFIED" || st === "DONE";
        }).length;
        highlights.push(
          `Feature Builder: ${featureBuilder.ledger?.title || "Active contract"}${reqs.length > 0 ? ` (${doneReqs}/${reqs.length} verified)` : ""}`
        );
      }
      if (optimizer?.has_campaign) {
        const winsCount = (optimizer.wins || []).length;
        const targetsCount = (optimizer.discovery?.items || []).length;
        highlights.push(
          `Optimizer: ${winsCount > 0 ? `${winsCount} verified win${winsCount === 1 ? "" : "s"}` : `${targetsCount} target${targetsCount === 1 ? "" : "s"} discovered`}`
        );
      } else if (optimizer?.criteria?.confirmed) {
        const g = optimizer.criteria.goals || {};
        const picked = [g.performance && "Performance", g.efficiency && "Efficiency", g.cost && "Lower Costs"].filter(Boolean);
        if (picked.length > 0) highlights.push(`Optimizer goals saved: ${picked.join(", ")}`);
      }
      if (errorChecker?.hasSession) {
        const hs = errorChecker.humanSummary;
        const openN = hs?.openRealIssues?.length ?? 0;
        const fixedN = hs?.fixedClusters?.length ?? 0;
        const decN = hs?.decisionsNeeded?.length ?? 0;
        const bits = [`Round ${hs?.latestRound ?? errorChecker.state?.status?.round ?? 0}`];
        if (fixedN > 0) bits.push(`${fixedN} fixed`);
        if (openN > 0) bits.push(`${openN} open`);
        if (decN > 0) bits.push(`${decN} decision${decN === 1 ? "" : "s"}`);
        highlights.push(`Error Checker: ${bits.join(" · ")}`);
      }
      if (securityAudit?.hasReport && securityAudit.report) {
        highlights.push(
          `Security Audit: Grade ${securityAudit.report.overall_grade || "—"} (${securityAudit.report.overall_score ?? 0}/100)`
        );
      }
      resumePrompt = {
        token: `resume:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
        projectName: project.projectName,
        platformLabel: project.platformLabel,
        resumeScreen: recommendedScreen,
        resumeStageLabel: stageLabelFor(recommendedScreen),
        pipelineLabels,
        lastActiveAt: candidateTimestamps[0] || null,
        highlights: highlights.slice(0, 3),
      };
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
      protectedAreas: Array.from(
        new Set([
          ...(featureBuilder.ledger?.baseline?.protectedAreas || []),
          ...(featureBuilder.refinement?.status === "approved"
            ? featureBuilder.refinement?.spec?.protectedAreas || []
            : []),
        ])
      ),
      featureContractTitle: featureBuilder.ledger?.title || "",
      featureGatesPassed: featureBuilder.evaluation?.passed || false,
      optimizerWinsCount: (optimizer.wins || []).length,
      errorCheckerVerdict: errorChecker.state?.status?.exit_status || errorChecker.state?.status?.gate_status || null,
      securityAuditGrade: securityAudit.supported && securityAudit.report ? securityAudit.report.overall_grade : null,
      securityAuditScore: securityAudit.supported && securityAudit.report ? securityAudit.report.overall_score : null,
      securityAuditOpenCriticalHigh:
        securityAudit.supported && securityAudit.report
          ? (securityAudit.report.summary_counts?.CRITICAL || 0) + (securityAudit.report.summary_counts?.HIGH || 0)
          : 0,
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
      resumePrompt,
      focusScreen: focusScreen || recommendedScreen,
      focusSubview: focusSubview || null,
      focusId: focusId || null,
      featureBuilder,
      optimizer,
      errorChecker,
      securityAudit,
      ...(reset ? { reset: true } : {}),
    };
  }
}

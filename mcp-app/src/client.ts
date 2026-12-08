import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import {
  initFrostedRefraction,
  type FrostedRefractionHandle,
} from "./convex-squircle-refract";
import type {
  BranchStrategy,
  ChromeMode,
  CloudAuthStatus,
  CloudBaselineMode,
  EcView,
  FbView,
  OptCriterion,
  OptView,
  OrchestrationMode,
  PlatformId,
  RefractMode,
  SecScopeMode,
  SecView,
  SecurityFinding,
  SuiteModal,
  SuitePayload,
  TopScreen,
  TradeoffPriority,
} from "./types";
import { type ActionGuardState, esc, fmtElapsed, guardedBtn, ICONS, renderLiveProgressBar, showToast } from "./ui-helpers";
import {
  isReadOnlyWorkflowDraft,
  renderSetupProjectScreen,
  renderSetupToolsScreen,
  suggestDefaultBranchName,
  type SetupDraft,
} from "./views/setup-view";
import {
  renderFbRequirementDrawer,
  renderFeatureBuilderWorkspace,
  type FbUiState,
} from "./views/feature-builder-view";
import {
  computeOptTotals,
  getSupportedCloudProviders,
  renderOptimizerWorkspace,
  selectTopPilotTarget,
  type OptCloudProviderDraft,
  type OptUiState,
} from "./views/optimizer-view";
import {
  renderEcEvidenceDrawer,
  renderErrorCheckerWorkspace,
  type EcUiState,
} from "./views/error-checker-view";
import {
  renderSecFindingDrawer,
  renderSecurityAuditWorkspace,
  type SecUiState,
} from "./views/security-audit-view";

const app = new App({ name: "Builder Suite for Google Antigravity", version: "1.0.0" }, {});
let refractHandle: FrostedRefractionHandle | null = null;

const fbScreenshotCache = new Map<string, string>();
const fbScreenshotInFlight = new Set<string>();
const ecMediaCache = new Map<string, any>();
const ecMediaInFlight = new Set<string>();

// ── GLOBAL DOUBLE-CLICK & DUPLICATE-PROMPT GUARD ────────────────────────────
const RECENT_PROMPT_DEDUP_MS = 20_000;
const RECENT_GROUP_DEDUP_MS = 15_000;
const inFlightActions = new Set<string>();
const actionCooldownUntil = new Map<string, number>();
const recentSentPrompts = new Map<string, number>();
const recentSentGroups = new Map<string, number>();
let threadSendInFlight = false;
let cooldownTimer: number | null = null;

function normalizePromptKey(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

function getCooldownRemainingSec(key: string): number {
  const until = actionCooldownUntil.get(key) || 0;
  const remMs = until - Date.now();
  return remMs > 0 ? Math.ceil(remMs / 1000) : 0;
}

function getActionGuardState(): ActionGuardState {
  const cooldownSec: Record<string, number> = {};
  const now = Date.now();
  for (const [k, until] of actionCooldownUntil.entries()) {
    const rem = until - now;
    if (rem > 0) cooldownSec[k] = Math.ceil(rem / 1000);
    else actionCooldownUntil.delete(k);
  }
  return {
    busyKey: uiState.busyButtonId,
    cooldownSec,
    threadSending: threadSendInFlight,
  };
}

function ensureCooldownTimer(): void {
  if (cooldownTimer !== null) return;
  cooldownTimer = window.setInterval(() => {
    const now = Date.now();
    let expiredAny = false;
    let activeAny = false;
    for (const [key, until] of actionCooldownUntil.entries()) {
      const rem = until - now;
      if (rem <= 0) {
        actionCooldownUntil.delete(key);
        expiredAny = true;
      } else {
        activeAny = true;
        const sec = Math.ceil(rem / 1000);
        document.querySelectorAll<HTMLButtonElement>(`button[data-guard-key="${CSS.escape(key)}"]`).forEach((btn) => {
          const sentLabel = btn.dataset.sentLabel || "Sent";
          if (btn.classList.contains("mf-btn-sent")) {
            btn.textContent = `✓ ${sentLabel} (${sec}s)`;
          }
        });
      }
    }
    if (!activeAny && cooldownTimer !== null) {
      clearInterval(cooldownTimer);
      cooldownTimer = null;
    }
    if (expiredAny) {
      const activeTag = document.activeElement?.tagName;
      if (activeTag !== "INPUT" && activeTag !== "TEXTAREA" && activeTag !== "SELECT") {
        render();
      } else {
        // Re-enable expired buttons in place without disturbing active text input focus
        document.querySelectorAll<HTMLButtonElement>("button.mf-btn-sent[data-guard-key]").forEach((btn) => {
          const k = btn.dataset.guardKey || "";
          if (!actionCooldownUntil.has(k) && !inFlightActions.has(k)) {
            btn.disabled = false;
            btn.classList.remove("mf-btn-sent");
            btn.textContent = btn.dataset.sentLabel === "Sent" ? "Send →" : "Ready";
          }
        });
      }
    }
  }, 1000);
}

function setActionCooldown(key: string, ms: number): void {
  if (ms <= 0) return;
  actionCooldownUntil.set(key, Date.now() + ms);
  ensureCooldownTimer();
}

function clearActionCooldown(key: string): void {
  if (actionCooldownUntil.delete(key)) {
    const activeTag = document.activeElement?.tagName;
    if (activeTag !== "INPUT" && activeTag !== "TEXTAREA" && activeTag !== "SELECT") {
      render();
    } else {
      document.querySelectorAll<HTMLButtonElement>(`button.mf-btn-sent[data-guard-key="${CSS.escape(key)}"]`).forEach((btn) => {
        btn.disabled = false;
        btn.classList.remove("mf-btn-sent");
      });
    }
  }
}

async function runGuardedAction(
  actionKey: string,
  fn: () => Promise<boolean | void>,
  opts: {
    cooldownMs?: number;
    alsoCooldownKeys?: string[];
    sendsPrompt?: boolean;
    setGlobalBusy?: boolean;
  } = {}
): Promise<void> {
  if (inFlightActions.has(actionKey)) return;
  const cdSec = getCooldownRemainingSec(actionKey);
  if (cdSec > 0) {
    showToast(`Already sent — wait ${cdSec}s before triggering again.`, "default");
    return;
  }
  if (opts.sendsPrompt && threadSendInFlight) {
    showToast("A prompt is already being sent to your thread — please wait.", "default");
    return;
  }

  inFlightActions.add(actionKey);
  uiState.busyButtonId = actionKey;
  if (opts.setGlobalBusy) uiState.busy = true;
  // Synchronously disable matching buttons in DOM before any microtask/render
  document.querySelectorAll<HTMLButtonElement>(`button[data-guard-key="${CSS.escape(actionKey)}"]`).forEach((b) => {
    b.disabled = true;
  });
  render();

  let succeeded = false;
  try {
    const res = await fn();
    succeeded = res !== false;
  } finally {
    inFlightActions.delete(actionKey);
    if (uiState.busyButtonId === actionKey) uiState.busyButtonId = "";
    if (opts.setGlobalBusy) uiState.busy = false;
    if (succeeded && opts.cooldownMs) {
      setActionCooldown(actionKey, opts.cooldownMs);
      for (const extraKey of opts.alsoCooldownKeys || []) {
        setActionCooldown(extraKey, opts.cooldownMs);
      }
    }
    render();
  }
}

const uiState = {
  payload: null as SuitePayload | null,
  pinnedProjectPath: "",
  pinnedCampaignDir: "",
  pinnedEcSession: "",
  screen: "setup-project" as TopScreen,
  chrome: "frost" as ChromeMode,
  refract: "low" as RefractMode,
  connected: false,
  canMessage: false,
  canContext: false,
  canServerTools: false,
  busy: false,
  busyButtonId: "",
  lastLaunchPrompt: "",
  lastSentNote: "",
  feedbackBanner: null as null | {
    tone: "success" | "royal" | "warning" | "error";
    badge: string;
    title: string;
    detail: string;
    working?: boolean;
  },
  mobileDrawerOpen: false,
  modal: null as SuiteModal,
  modalError: "",

  setup: {
    sourceTab: "folder",
    folderInput: "",
    githubInput: "",
    projectName: "",
    platform: "web",
    sourceExpanded: null,
    platformExpanded: null,
    featureBuilder: true,
    optimizer: false,
    errorChecker: true,
    securityAudit: false,
    optimizerScope: "task-area",
    errorCheckerScope: "task-area",
    errorCheckerMode: "loop",
    errorCheckerMaxRounds: 3,
    securityAuditScope: "repo-only",
    securityAuditUrl: "",
    branchStrategy: "new",
    newBranchName: "",
    existingBranch: "",
    branchTouched: false,
    orchestrationMode: "swarm-teamwork",
    assessmentDecision: "fresh",
    taskBrief: "",
    customFocusArea: "",
    blockerMessage: "",
    pickingFolder: false,
    detecting: false,
  } as SetupDraft,

  fb: {
    view: "board" as FbView,
    search: "",
    priority: "ALL",
    openOnly: false,
    drawerReqId: null as string | null,
    drawerTab: "thread" as "thread" | "diff" | "history",
    composerDraft: "",
    alignFeedbackDraft: "",
  } as FbUiState,

  opt: {
    view: "criteria" as OptView,
    selectedTargetIds: new Set<string>(),
    selectedGoal: "ambitious" as "modest" | "ambitious" | "custom",
    customGoalValue: "",
    targetHours: {} as Record<string, number>,
    targetFleet: {} as Record<string, number>,
    assemblyEnabled: false,
    maxHoursCap: "",
    maxUltraPctCap: "",
    steeringDraft: "",
    initializedFromCampaign: "",
    initializedGoalsForCampaign: "",
    initializedScopeKey: "",
    openResearchIds: new Set<string>(),
    researchAccordionTouched: false,
    rejectedOpen: false,
    scopeDirtyForRerun: false,
    criteriaDraft: {
      performance: true,
      efficiency: false,
      cost: false,
      tradeoffPriority: "pareto-choose" as TradeoffPriority,
      notes: "",
    },
    criteriaDirty: false,
    perTargetTradeoffs: {} as Record<string, string>,
    cloudProvidersDraft: [] as OptCloudProviderDraft[],
    cloudBaselineMode: "live-cloud" as CloudBaselineMode,
    cloudCustomBudgetUsd: "",
    cloudBillingNotes: "",
    cloudDirty: false,
    cloudDetecting: false,
    cloudCollecting: false,
    cloudCheckedAt: null as string | null,
    freshAssessmentPending: false,
  } as OptUiState,

  ec: {
    view: "overview" as EcView,
    pillarFilter: "all",
    statusFilter: "all",
    search: "",
    drawerCauseId: null as string | null,
    drawerTabIndex: 0,
    compareSplit: 50,
    pixelZoom: false,
  } as EcUiState,

  sec: {
    view: "setup" as SecView,
    scope: "repo-only" as SecScopeMode,
    liveUrl: "",
    extraUrlsText: "",
    allowLocalDev: false,
    runExternalTools: false,
    skipTls: false,
    skipDns: false,
    useBaseline: true,
    severityFilter: "ALL",
    drawerFingerprint: null as string | null,
    scanning: false,
    configDirty: false,
    initializedScopeKey: "",
    errorMessage: "",
  } as SecUiState,
};

let projectPinEpoch = 0;
let receivedInitialToolResult = false;

const PROJECT_SCOPED_TOOLS = new Set([
  "bs_get_state",
  "bs_get_context_map",
  "bs_confirm_workflow",
  "bs_update_progress",
  "bs_reset_session",
  "fb_init_contract",
  "fb_switch_contract",
  "opt_select_goal",
  "opt_post_steering",
  "opt_save_benchmark_scope",
  "opt_save_launch_plan",
  "opt_switch_campaign",
  "opt_set_assessment_choice",
  "opt_save_criteria",
  "opt_detect_cloud_providers",
  "opt_collect_cloud_baselines",
  "opt_save_cloud_baselines",
  "opt_export_pdf",
  "ec_get_state",
  "ec_get_media",
  "sec_run_audit",
  "sec_record_finding",
  "sec_update_finding",
  "sec_save_baseline",
]);

const OPT_PROJECT_ONLY_TOOLS = new Set([
  "opt_set_assessment_choice",
  "opt_save_criteria",
  "opt_detect_cloud_providers",
  "opt_collect_cloud_baselines",
  "opt_save_cloud_baselines",
]);

function isValidTradeoffPriority(v: unknown): v is TradeoffPriority {
  return v === "pareto-choose" || v === "performance" || v === "efficiency" || v === "cost";
}

function normalizeAuthStatus(v: unknown): CloudAuthStatus {
  if (
    v === "signed-in" ||
    v === "not-signed-in" ||
    v === "cli-missing" ||
    v === "api-key-present" ||
    v === "dashboard-only"
  ) {
    return v;
  }
  return "dashboard-only";
}

function toCloudProviderDraft(raw: any): OptCloudProviderDraft {
  const spend =
    raw?.monthlySpendUsd != null && raw.monthlySpendUsd !== "" && Number.isFinite(Number(raw.monthlySpendUsd))
      ? String(raw.monthlySpendUsd)
      : "";
  return {
    id: String(raw?.id || ""),
    name: String(raw?.name || raw?.id || "Provider"),
    kind: raw?.kind === "api" ? "api" : "cloud",
    authMethod: raw?.authMethod,
    detectedInCode: Boolean(raw?.detectedInCode),
    addedManually: Boolean(raw?.addedManually),
    detectedServices: Array.isArray(raw?.detectedServices) ? raw.detectedServices.map(String) : [],
    detectedCostDrivers: Array.isArray(raw?.detectedCostDrivers) ? raw.detectedCostDrivers.map(String) : [],
    evidence: Array.isArray(raw?.evidence) ? raw.evidence.map(String) : [],
    authStatus: normalizeAuthStatus(raw?.authStatus),
    accountLabel: typeof raw?.accountLabel === "string" ? raw.accountLabel : "",
    signInCommand: typeof raw?.signInCommand === "string" ? raw.signInCommand : "",
    pluginHint: typeof raw?.pluginHint === "string" ? raw.pluginHint : "",
    pluginInstallCmd: typeof raw?.pluginInstallCmd === "string" ? raw.pluginInstallCmd : "",
    monthlySpendUsd: spend,
    usageSummary: typeof raw?.usageSummary === "string" ? raw.usageSummary : "",
    baselineNote: typeof raw?.baselineNote === "string" ? raw.baselineNote : "",
    skipped: Boolean(raw?.skipped),
  };
}

function serializeCloudProvidersDraft(list: OptCloudProviderDraft[]): Array<Record<string, any>> {
  return list
    .filter((p) => p.id)
    .map((p) => {
      const parsedSpend = p.monthlySpendUsd.trim() === "" ? null : Number(p.monthlySpendUsd.trim());
      const validAuthMethod =
        p.authMethod === "cli" || p.authMethod === "mcp" || p.authMethod === "env" || p.authMethod === "dashboard"
          ? p.authMethod
          : undefined;
      return {
        id: p.id,
        name: p.name,
        kind: p.kind,
        authMethod: validAuthMethod,
        detectedInCode: p.detectedInCode,
        addedManually: p.addedManually,
        detectedServices: p.detectedServices,
        detectedCostDrivers: p.detectedCostDrivers,
        authStatus: p.authStatus,
        accountLabel: p.accountLabel || undefined,
        signInCommand: p.signInCommand || undefined,
        pluginHint: p.pluginHint || undefined,
        pluginInstallCmd: p.pluginInstallCmd || undefined,
        monthlySpendUsd: parsedSpend !== null && Number.isFinite(parsedSpend) && parsedSpend >= 0 ? parsedSpend : null,
        usageSummary: p.usageSummary.trim(),
        baselineNote: p.baselineNote || undefined,
        skipped: p.skipped,
      };
    });
}

function mergeDetectedCloudIntoDraft(
  cloudBaselines: any,
  opts: { preferCollectedTelemetry?: boolean } = {}
): void {
  const preferCollected = Boolean(opts.preferCollectedTelemetry);
  const incoming: any[] = Array.isArray(cloudBaselines?.providers) ? cloudBaselines.providers : [];
  const prevById = new Map<string, OptCloudProviderDraft>(
    uiState.opt.cloudProvidersDraft.map((p) => [p.id, p])
  );
  const merged: OptCloudProviderDraft[] = [];
  const seen = new Set<string>();

  for (const raw of incoming) {
    const d = toCloudProviderDraft(raw);
    if (!d.id) continue;
    seen.add(d.id);
    const prev = prevById.get(d.id);
    if (prev) {
      merged.push({
        ...d,
        addedManually: prev.addedManually || d.addedManually,
        pluginInstallCmd: d.pluginInstallCmd || prev.pluginInstallCmd,
        detectedCostDrivers:
          d.detectedCostDrivers.length > 0 ? d.detectedCostDrivers : prev.detectedCostDrivers,
        baselineNote: d.baselineNote || prev.baselineNote,
        monthlySpendUsd: preferCollected
          ? d.monthlySpendUsd !== ""
            ? d.monthlySpendUsd
            : prev.monthlySpendUsd
          : prev.monthlySpendUsd !== ""
            ? prev.monthlySpendUsd
            : d.monthlySpendUsd,
        usageSummary: preferCollected
          ? d.usageSummary.trim() !== ""
            ? d.usageSummary
            : prev.usageSummary
          : prev.usageSummary.trim() !== ""
            ? prev.usageSummary
            : d.usageSummary,
        skipped: prev.skipped,
      });
    } else {
      merged.push(d);
    }
  }
  for (const prev of uiState.opt.cloudProvidersDraft) {
    if (!seen.has(prev.id)) {
      merged.push(prev);
    }
  }
  uiState.opt.cloudProvidersDraft = merged;
  if (cloudBaselines?.checkedAt) {
    uiState.opt.cloudCheckedAt = String(cloudBaselines.checkedAt);
  }
  if (!uiState.opt.cloudDirty) {
    if (cloudBaselines?.baselineMode === "live-cloud" || cloudBaselines?.baselineMode === "estimates-only") {
      uiState.opt.cloudBaselineMode = cloudBaselines.baselineMode;
    } else {
      uiState.opt.cloudBaselineMode = merged.some((x) => !x.skipped && x.authStatus === "signed-in")
        ? "live-cloud"
        : "estimates-only";
    }
  }
}

function optCriteriaWizardComplete(payload: SuitePayload | null): boolean {
  if (!payload?.optimizer) return false;
  const c = payload.optimizer.criteria;
  const cb = payload.optimizer.cloudBaselines;
  if (!c?.confirmed) return false;
  if (c.goals?.cost && !cb?.confirmed) return false;
  return true;
}

function buildOptCriteriaPromptLines(payload: SuitePayload): string[] {
  const d = uiState.opt.criteriaDraft;
  const goalsList: string[] = [];
  if (d.performance) goalsList.push("Improve Performance (speed: load times, latency, FPS/throughput)");
  if (d.efficiency) goalsList.push("Improve Efficiency (lower hardware footprint: CPU, RAM, GPU, battery, storage, bandwidth)");
  if (d.cost) goalsList.push("Lower Costs (lower bills from cloud providers & metered APIs with same or better service & quality)");

  const lines: string[] = [];
  if (goalsList.length > 0) {
    lines.push(`- Confirmed Optimization Goals: ${goalsList.join(" + ")}`);
  }
  if (goalsList.length >= 2) {
    const prioDesc =
      d.tradeoffPriority === "performance"
        ? "Speed Wins Ties (prioritize speed; take efficiency/cost wins that do not slow the app down)"
        : d.tradeoffPriority === "cost"
          ? "Lower Cloud Bills Win Ties (prioritize lowering bills while keeping speed equal or better)"
          : d.tradeoffPriority === "efficiency"
            ? "Hardware Efficiency Wins Ties (prioritize lower CPU/RAM/GPU/battery while keeping speed & bills steady or better)"
            : "Show Me Side-by-Side Trade-Offs (populate `criteria_impacts` and explicit Option A vs. Option B `tradeoff_options` on conflicting targets in `dd_campaign.py record-discovery` so I decide case-by-case)";
    lines.push(`- Trade-Off Priority: ${prioDesc}`);
  }
  if (d.notes.trim()) {
    lines.push(`- Guardrails / Constraints: ${d.notes.trim()}`);
  }
  if (d.cost) {
    const mode = uiState.opt.cloudBaselineMode;
    const providers = uiState.opt.cloudProvidersDraft;
    const active = providers.filter((p) => !p.skipped);
    const skipped = providers.filter((p) => p.skipped);
    lines.push(
      mode === "live-cloud"
        ? "- Cloud Usage Baseline Mode: **Pull Live Usage Baselines** — before designing Lower Costs benchmarks, inspect Antigravity connected accounts (`list_plugin_accounts`) and run safe read-only billing/usage CLI queries on signed-in providers (NEVER fabricate spend or print secrets!)."
        : "- Cloud Usage Baseline Mode: **Estimates Only** — skip live cloud sign-in and estimate baseline costs transparently from code call counts, published provider pricing, and the monthly spend notes below (clearly labeled as modeled estimates)."
    );
    if (active.length > 0) {
      const provSummaries = active.map((p) => {
        const parts: string[] = [p.name, `status=${p.authStatus}`];
        if (p.accountLabel) parts.push(`account=${p.accountLabel}`);
        if (p.detectedServices.length) parts.push(`services=[${p.detectedServices.join(", ")}]`);
        if (p.detectedCostDrivers.length) parts.push(`cost_drivers=[${p.detectedCostDrivers.join(", ")}]`);
        if (p.monthlySpendUsd.trim()) parts.push(`est_spend=$${p.monthlySpendUsd.trim()}/mo`);
        if (p.usageSummary.trim()) parts.push(`usage="${p.usageSummary.trim()}"`);
        if (p.pluginInstallCmd) parts.push(`live_docs_plugin=\`${p.pluginInstallCmd}\``);
        return parts.join(" · ");
      });
      lines.push(`- Cloud / Metered API Providers:\n  - ${provSummaries.join("\n  - ")}`);
    }
    if (skipped.length > 0) {
      lines.push(`- Skipped Cloud Providers: ${skipped.map((p) => p.name).join(", ")}`);
    }
  }
  return lines;
}

function buildTargetTradeoffPromptLines(selectedItems: any[]): string[] {
  const picks = uiState.opt.perTargetTradeoffs;
  const lines: string[] = [];
  for (const item of selectedItems) {
    const optId = picks[item.id];
    if (!optId) continue;
    const matchOpt = (Array.isArray(item.tradeoff_options) ? item.tradeoff_options : []).find(
      (o: any) => o.id === optId
    );
    const optLabel = matchOpt ? `${matchOpt.label} (${matchOpt.id})` : optId;
    lines.push(`- Trade-Off Pick for **${item.title || item.id}**: ${optLabel}`);
  }
  return lines;
}

let lastPollFingerprint = "";

function computePayloadFingerprint(payload: SuitePayload | null): string {
  if (!payload) return "";
  try {
    return JSON.stringify({
      project: payload.project,
      workflow: payload.workflow,
      activity: payload.activity,
      lastCompletedActivity: payload.lastCompletedActivity,
      agentNote: payload.agentNote,
      featureBuilder: payload.featureBuilder,
      optimizer: payload.optimizer ? { ...payload.optimizer, updated_at: "" } : null,
      errorChecker: payload.errorChecker,
      securityAudit: payload.securityAudit,
    });
  } catch {
    return String(Date.now());
  }
}

function parseSecExtraUrls(raw: string): string[] {
  return String(raw || "")
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 5);
}

function navigateToScreen(nextScreen: TopScreen): void {
  const prevScreen = uiState.screen;
  uiState.screen = nextScreen;
  if (nextScreen !== prevScreen) {
    if (nextScreen !== "feature-builder") uiState.fb.drawerReqId = null;
    if (nextScreen !== "error-checker") uiState.ec.drawerCauseId = null;
    if (nextScreen !== "security-audit") uiState.sec.drawerFingerprint = null;
    uiState.modal = null;
    uiState.modalError = "";
  }
  uiState.setup.blockerMessage = "";
  uiState.mobileDrawerOpen = false;
}

const VALID_TOP_SCREENS: ReadonlySet<TopScreen> = new Set([
  "setup-project",
  "setup-tools",
  "feature-builder",
  "optimizer",
  "error-checker",
  "security-audit",
]);

function syncDraftsFromPayload(payload: SuitePayload, forceScreen = false, pinProject = false): void {
  const prev = uiState.payload;
  uiState.payload = payload;
  lastPollFingerprint = computePayloadFingerprint(payload);

  const p = payload.project;
  const prevScope = prev ? prev.project.localPath || prev.project.githubUrl || "" : "";
  const nextScope = p.localPath || p.githubUrl || "";
  const projectChanged = Boolean(
    prev &&
      ((prev.project.localPath || "") !== (p.localPath || "") ||
        (prev.project.githubUrl || "") !== (p.githubUrl || "") ||
        (!prevScope && !nextScope && (prev.project.sourceType || "") !== (p.sourceType || "")))
  );
  if (nextScope && (pinProject || !uiState.pinnedProjectPath)) {
    if (uiState.pinnedProjectPath && uiState.pinnedProjectPath !== nextScope) {
      projectPinEpoch++;
      uiState.pinnedCampaignDir = "";
      uiState.pinnedEcSession = "";
    }
    uiState.pinnedProjectPath = nextScope;
  } else if (projectChanged && nextScope) {
    uiState.pinnedCampaignDir = "";
    uiState.pinnedEcSession = "";
  }
  if (payload.optimizer?.has_campaign && payload.optimizer.campaign_dir) {
    uiState.pinnedCampaignDir = payload.optimizer.campaign_dir;
  }
  if (payload.errorChecker?.hasSession && payload.errorChecker.activeTarget?.session) {
    uiState.pinnedEcSession = payload.errorChecker.activeTarget.session;
  }

  if (!prev || projectChanged) {
    uiState.setup.folderInput = p.localPath || "";
    uiState.setup.githubInput = p.githubUrl || "";
    uiState.setup.projectName = p.projectName || "";
    uiState.setup.platform = p.platform || "web";
    uiState.setup.sourceExpanded = null;
    uiState.setup.platformExpanded = null;
    uiState.setup.branchTouched = false;
    if (projectChanged) {
      uiState.fb.drawerReqId = null;
      uiState.ec.drawerCauseId = null;
      uiState.sec.drawerFingerprint = null;
    }
    const otherBranches = (p.gitBranches || []).filter((b) => b && b !== p.branch);
    uiState.setup.existingBranch = otherBranches[0] || p.branch || "";
    if (!p.localPath && p.githubUrl) uiState.setup.sourceTab = "github";
    else uiState.setup.sourceTab = "folder";
  }

  const wf = payload.workflow;
  if (!prev || prev.workflow.updatedAt !== wf.updatedAt || projectChanged) {
    uiState.setup.featureBuilder = wf.tools.featureBuilder;
    uiState.setup.optimizer = wf.tools.optimizer;
    uiState.setup.errorChecker = wf.tools.errorChecker;
    uiState.setup.securityAudit = p.platform === "web" && Boolean(wf.tools.securityAudit);
    uiState.setup.optimizerScope = wf.optimizerScope;
    uiState.setup.errorCheckerScope = wf.errorCheckerScope;
    uiState.setup.errorCheckerMode = wf.errorCheckerMode;
    uiState.setup.errorCheckerMaxRounds =
      typeof wf.errorCheckerMaxRounds === "number" &&
      Number.isFinite(wf.errorCheckerMaxRounds) &&
      wf.errorCheckerMaxRounds >= 1
        ? Math.min(10, Math.round(wf.errorCheckerMaxRounds))
        : 3;
    const rawSecScope = wf.securityAuditScope || payload.securityAudit?.config?.scope || "repo-only";
    uiState.setup.securityAuditScope =
      rawSecScope === "repo-and-url" || rawSecScope === "url-only" ? rawSecScope : "repo-only";
    uiState.setup.securityAuditUrl = wf.securityAuditUrl ?? payload.securityAudit?.config?.liveUrl ?? "";
    uiState.setup.taskBrief = wf.taskBrief || "";
    uiState.setup.customFocusArea = wf.customFocusArea || "";
    uiState.setup.orchestrationMode = wf.orchestrationMode || "swarm-teamwork";
    uiState.setup.assessmentDecision = wf.assessmentDecision === "reuse" ? "reuse" : "fresh";
    if (wf.confirmed && wf.branchStrategy) {
      uiState.setup.branchStrategy = wf.branchStrategy;
      if (wf.branchStrategy === "new" && wf.targetBranch) uiState.setup.newBranchName = wf.targetBranch;
      if (wf.branchStrategy === "existing" && wf.targetBranch) uiState.setup.existingBranch = wf.targetBranch;
      // Do not mark branchTouched on server hydration; only explicit user branch edits lock it
      uiState.setup.branchTouched = false;
    } else if (!uiState.setup.branchTouched) {
      uiState.setup.branchStrategy = isReadOnlyWorkflowDraft(uiState.setup) ? "current" : "new";
      uiState.setup.newBranchName = suggestDefaultBranchName(uiState.setup);
    }
  }

  // Hydrate Optimizer criteria & cloud baselines once per project scope (so live polls never clobber user toggles/typing!)
  const opt = payload.optimizer;
  const optScopeKey = `${p.localPath || p.githubUrl || p.sourceType || "none"}::${p.projectName || ""}`;
  const isNewOptScope = !prev || projectChanged || uiState.opt.initializedScopeKey !== optScopeKey;
  if (isNewOptScope) {
    uiState.opt.initializedScopeKey = optScopeKey;
    uiState.opt.criteriaDirty = false;
    uiState.opt.cloudDirty = false;
    uiState.opt.freshAssessmentPending = false;
    const c = opt?.criteria;
    uiState.opt.criteriaDraft = {
      performance: c?.goals ? Boolean(c.goals.performance) : true,
      efficiency: c?.goals ? Boolean(c.goals.efficiency) : false,
      cost: c?.goals ? Boolean(c.goals.cost) : false,
      tradeoffPriority: isValidTradeoffPriority(c?.tradeoffPriority) ? c.tradeoffPriority : "pareto-choose",
      notes: typeof c?.notes === "string" ? c.notes : "",
    };
    uiState.opt.perTargetTradeoffs =
      c?.perTargetTradeoffs && typeof c.perTargetTradeoffs === "object" ? { ...c.perTargetTradeoffs } : {};
    const cb = opt?.cloudBaselines;
    uiState.opt.cloudProvidersDraft = Array.isArray(cb?.providers)
      ? cb.providers.map((pr: any) => toCloudProviderDraft(pr))
      : [];
    uiState.opt.cloudBaselineMode =
      cb?.baselineMode === "estimates-only" || cb?.baselineMode === "live-cloud"
        ? cb.baselineMode
        : uiState.opt.cloudProvidersDraft.some((x) => !x.skipped && x.authStatus === "signed-in")
          ? "live-cloud"
          : "estimates-only";
    uiState.opt.cloudCustomBudgetUsd =
      cb?.customMonthlyBudgetUsd != null && Number.isFinite(Number(cb.customMonthlyBudgetUsd))
        ? String(cb.customMonthlyBudgetUsd)
        : "";
    uiState.opt.cloudBillingNotes = typeof cb?.billingNotes === "string" ? cb.billingNotes : "";
    uiState.opt.cloudCheckedAt = cb?.checkedAt || null;

    if (!opt?.has_campaign) {
      if (!c?.confirmed) uiState.opt.view = "criteria";
      else if (c.goals?.cost && !cb?.confirmed) uiState.opt.view = "cloud";
      else uiState.opt.view = "targets";
    }
  } else {
    // Sync server updates only when user does not have unsaved local draft edits
    const c = opt?.criteria;
    if (!uiState.opt.criteriaDirty && c && prev?.optimizer?.criteria?.updatedAt !== c.updatedAt) {
      uiState.opt.criteriaDraft = {
        performance: c.goals ? Boolean(c.goals.performance) : true,
        efficiency: c.goals ? Boolean(c.goals.efficiency) : false,
        cost: c.goals ? Boolean(c.goals.cost) : false,
        tradeoffPriority: isValidTradeoffPriority(c.tradeoffPriority) ? c.tradeoffPriority : "pareto-choose",
        notes: typeof c.notes === "string" ? c.notes : "",
      };
      if (c.perTargetTradeoffs && typeof c.perTargetTradeoffs === "object") {
        uiState.opt.perTargetTradeoffs = { ...c.perTargetTradeoffs };
      }
    }
    const cb = opt?.cloudBaselines;
    if (
      !uiState.opt.cloudDirty &&
      cb &&
      (prev?.optimizer?.cloudBaselines?.updatedAt !== cb.updatedAt ||
        prev?.optimizer?.cloudBaselines?.checkedAt !== cb.checkedAt)
    ) {
      uiState.opt.cloudProvidersDraft = Array.isArray(cb.providers)
        ? cb.providers.map((pr: any) => toCloudProviderDraft(pr))
        : [];
      if (cb.baselineMode === "estimates-only" || cb.baselineMode === "live-cloud") {
        uiState.opt.cloudBaselineMode = cb.baselineMode;
      }
      uiState.opt.cloudCheckedAt = cb.checkedAt || null;
    }
  }

  // Hydrate Optimizer local selection defaults once per campaign
  if (opt?.has_campaign && uiState.opt.initializedFromCampaign !== opt.campaign_dir) {
    uiState.opt.initializedFromCampaign = opt.campaign_dir || "";
    uiState.opt.initializedGoalsForCampaign = "";
    uiState.opt.openResearchIds = new Set<string>();
    uiState.opt.researchAccordionTouched = false;
    uiState.opt.rejectedOpen = false;
    uiState.opt.scopeDirtyForRerun = false;
    const items: any[] = opt.discovery?.items || [];
    uiState.opt.selectedTargetIds = new Set(items.map((i: any) => i.id));
    for (const it of items) {
      uiState.opt.targetHours[it.id] = Number(it.estimated_hours || 1.25);
      uiState.opt.targetFleet[it.id] = 3;
    }
    if (opt.criteria?.perTargetTradeoffs && typeof opt.criteria.perTargetTradeoffs === "object") {
      uiState.opt.perTargetTradeoffs = {
        ...opt.criteria.perTargetTradeoffs,
        ...uiState.opt.perTargetTradeoffs,
      };
    }
    if (opt.goals?.selected_goal === "modest" || opt.goals?.selected_goal === "ambitious") {
      uiState.opt.selectedGoal = opt.goals.selected_goal;
    }
    if ((opt.wins || []).length > 0) uiState.opt.view = "wins";
    else if ((opt.trajectory || []).length > 1) uiState.opt.view = "benchmarks";
    else if (opt.goals) uiState.opt.view = "roi";
    else uiState.opt.view = "targets";
  }

  // Hydrate per-target goal hours/workers once when Stage 2 ROI forecasts first arrive
  if (opt?.has_campaign && opt.goals?.project_forecasts?.length && uiState.opt.initializedGoalsForCampaign !== opt.campaign_dir) {
    uiState.opt.initializedGoalsForCampaign = opt.campaign_dir || "";
    if (opt.goals.selected_goal === "modest" || opt.goals.selected_goal === "ambitious") {
      uiState.opt.selectedGoal = opt.goals.selected_goal;
    }
    const goalChoice = uiState.opt.selectedGoal === "modest" ? "modest" : "ambitious";
    for (const f of opt.goals.project_forecasts) {
      const h =
        goalChoice === "modest"
          ? Number(f.modest_hours ?? f.est_hours_modest ?? uiState.opt.targetHours[f.id] ?? 1.0)
          : Number(f.ambitious_hours ?? f.est_hours_ambitious ?? uiState.opt.targetHours[f.id] ?? 2.0);
      uiState.opt.targetHours[f.id] = h;
      if (f.fleet_size) uiState.opt.targetFleet[f.id] = Number(f.fleet_size);
    }
  }

  // Hydrate Security Audit local config draft per project scope (so live polls never clobber user typing!)
  const sec = payload.securityAudit;
  const secScopeKey = `${p.localPath || p.githubUrl || p.sourceType || "none"}::${p.projectName || ""}::${p.platform}`;
  const isNewSecScope = !prev || projectChanged || uiState.sec.initializedScopeKey !== secScopeKey;
  if (isNewSecScope) {
    uiState.sec.initializedScopeKey = secScopeKey;
    uiState.sec.configDirty = false;
    uiState.sec.errorMessage = "";
    uiState.sec.drawerFingerprint = null;
    uiState.sec.severityFilter = "ALL";
    const scfg = sec?.config;
    uiState.sec.scope =
      scfg?.scope === "repo-and-url" || scfg?.scope === "url-only"
        ? scfg.scope
        : wf.securityAuditScope === "repo-and-url" || wf.securityAuditScope === "url-only"
          ? wf.securityAuditScope
          : "repo-only";
    uiState.sec.liveUrl = scfg?.liveUrl || wf.securityAuditUrl || "";
    uiState.sec.extraUrlsText = Array.isArray(scfg?.extraUrls) ? scfg.extraUrls.join("\n") : "";
    uiState.sec.allowLocalDev = Boolean(scfg?.allowLocalDev);
    uiState.sec.runExternalTools = Boolean(scfg?.runExternalTools);
    uiState.sec.skipTls = Boolean(scfg?.skipTls);
    uiState.sec.skipDns = Boolean(scfg?.skipDns);
    uiState.sec.useBaseline = scfg?.useBaseline !== false;
    uiState.sec.view = sec?.hasReport ? "findings" : "setup";
  } else if (
    !uiState.sec.configDirty &&
    sec?.config &&
    prev?.securityAudit?.config?.updatedAt !== sec.config.updatedAt
  ) {
    uiState.sec.scope =
      sec.config.scope === "repo-and-url" || sec.config.scope === "url-only"
        ? sec.config.scope
        : "repo-only";
    uiState.sec.liveUrl = sec.config.liveUrl || "";
    uiState.sec.extraUrlsText = Array.isArray(sec.config.extraUrls) ? sec.config.extraUrls.join("\n") : "";
    uiState.sec.allowLocalDev = Boolean(sec.config.allowLocalDev);
    uiState.sec.runExternalTools = Boolean(sec.config.runExternalTools);
    uiState.sec.skipTls = Boolean(sec.config.skipTls);
    uiState.sec.skipDns = Boolean(sec.config.skipDns);
    uiState.sec.useBaseline = sec.config.useBaseline !== false;
  }

  const prevScreen = uiState.screen;
  const explicitFocusScreen =
    typeof payload.focusScreen === "string" && VALID_TOP_SCREENS.has(payload.focusScreen as TopScreen)
      ? (payload.focusScreen as TopScreen)
      : null;
  if (!prev) {
    uiState.screen = explicitFocusScreen || "setup-project";
  } else if (forceScreen) {
    if (explicitFocusScreen) {
      uiState.screen = explicitFocusScreen;
    } else if (projectChanged) {
      uiState.screen = "setup-project";
    }
  }
  // Auto-redirect away from Security Audit if user switches from web to a non-web platform
  if (prev && prev.project.platform === "web" && p.platform !== "web" && uiState.screen === "security-audit") {
    uiState.screen = "setup-tools";
    uiState.sec.drawerFingerprint = null;
  }
  if (uiState.screen !== prevScreen) {
    if (uiState.screen !== "feature-builder") uiState.fb.drawerReqId = null;
    if (uiState.screen !== "error-checker") uiState.ec.drawerCauseId = null;
    if (uiState.screen !== "security-audit") uiState.sec.drawerFingerprint = null;
    uiState.mobileDrawerOpen = false;
    uiState.modal = null;
    uiState.modalError = "";
  }
  if (payload.focusSubview) {
    if (uiState.screen === "feature-builder" && ["board", "table", "gates", "verified"].includes(payload.focusSubview)) {
      uiState.fb.view = payload.focusSubview as FbView;
    }
    if (
      uiState.screen === "optimizer" &&
      ["criteria", "cloud", "targets", "roi", "tuning", "benchmarks", "wins"].includes(payload.focusSubview)
    ) {
      uiState.opt.view = payload.focusSubview as OptView;
    }
    if (uiState.screen === "error-checker") {
      if (payload.focusSubview === "overview" || payload.focusSubview === "inbox") {
        uiState.ec.view = "overview";
      } else if (["checklist", "matrix", "ledger"].includes(payload.focusSubview)) {
        uiState.ec.view = payload.focusSubview as EcView;
      }
    }
    if (
      uiState.screen === "security-audit" &&
      ["setup", "findings", "surface", "posture", "plan"].includes(payload.focusSubview)
    ) {
      uiState.sec.view = payload.focusSubview as SecView;
    }
  }
  if (payload.focusId) {
    if (uiState.screen === "feature-builder") uiState.fb.drawerReqId = payload.focusId;
    if (uiState.screen === "error-checker") uiState.ec.drawerCauseId = payload.focusId;
    if (uiState.screen === "security-audit") uiState.sec.drawerFingerprint = payload.focusId;
  }
}

async function callServer(name: string, args: Record<string, any> = {}): Promise<any> {
  if (!uiState.canServerTools) {
    throw new Error("MCP server tools are not connected in this preview context.");
  }
  const mergedArgs: Record<string, any> = { ...args };
  if (PROJECT_SCOPED_TOOLS.has(name) && uiState.pinnedProjectPath) {
    if (name === "ec_get_state") {
      if (!mergedArgs.project) mergedArgs.project = uiState.pinnedProjectPath;
    } else if (!mergedArgs.projectPath) {
      mergedArgs.projectPath = uiState.pinnedProjectPath;
    }
    if (name.startsWith("opt_") && !OPT_PROJECT_ONLY_TOOLS.has(name) && uiState.pinnedCampaignDir && !mergedArgs.campaignDir) {
      mergedArgs.campaignDir = uiState.pinnedCampaignDir;
    }
  }
  const res = await app.callServerTool({ name, arguments: mergedArgs });
  if (res?.isError) {
    const txt = (res.content as any[])?.[0]?.text || `Tool ${name} failed.`;
    throw new Error(txt);
  }
  return res?.structuredContent ?? null;
}

type SendOutcome = "sent" | "deduped" | "busy" | "no-thread" | "error";

function setFeedbackBanner(
  tone: "success" | "royal" | "warning" | "error",
  badge: string,
  title: string,
  detail: string,
  working = false
): void {
  uiState.feedbackBanner = { tone, badge, title, detail, working };
}

async function sendThreadMessage(text: string, groupKey?: string): Promise<SendOutcome> {
  const normalized = normalizePromptKey(text);
  uiState.lastLaunchPrompt = text;
  if (!uiState.canMessage) {
    uiState.lastSentNote = "Saved in Builder Suite — copy prompt below into any conversation thread to run.";
    setFeedbackBanner(
      "warning",
      "Ready to Paste",
      "Builder Suite is open outside a chat thread",
      "Click 'Copy Launch Prompt' below and paste it into any Antigravity chat thread to run this action."
    );
    showToast("Opened outside a thread — click 'Copy Launch Prompt' to paste into chat.", "default");
    return "no-thread";
  }
  if (threadSendInFlight) {
    showToast("Previous prompt is still sending — prevented duplicate send.", "default");
    return "busy";
  }
  const now = Date.now();
  // Prune stale dedup entries
  for (const [k, ts] of recentSentPrompts.entries()) {
    if (now - ts > RECENT_PROMPT_DEDUP_MS) recentSentPrompts.delete(k);
  }
  for (const [k, ts] of recentSentGroups.entries()) {
    if (now - ts > RECENT_GROUP_DEDUP_MS) recentSentGroups.delete(k);
  }
  const lastTs = recentSentPrompts.get(normalized);
  if (lastTs && now - lastTs < RECENT_PROMPT_DEDUP_MS) {
    const remSec = Math.ceil((RECENT_PROMPT_DEDUP_MS - (now - lastTs)) / 1000);
    setFeedbackBanner(
      "warning",
      "Duplicate Prevented",
      "That exact request was already sent to Gemini",
      `No duplicate prompt was sent. Gemini already has your instruction (re-enable cooldown: ${remSec}s).`
    );
    showToast(`Same prompt was already sent — duplicate blocked (${remSec}s cooldown).`, "default");
    return "deduped";
  }
  if (groupKey) {
    const grpTs = recentSentGroups.get(groupKey);
    if (grpTs && now - grpTs < RECENT_GROUP_DEDUP_MS) {
      const remSec = Math.ceil((RECENT_GROUP_DEDUP_MS - (now - grpTs)) / 1000);
      setFeedbackBanner(
        "warning",
        "Duplicate Prevented",
        "Your workflow launch was already sent to Gemini",
        `Gemini is already starting your workflow — no second prompt was sent (${remSec}s cooldown).`
      );
      showToast(`Workflow prompt was just sent — duplicate blocked (${remSec}s cooldown).`, "default");
      return "deduped";
    }
  }

  threadSendInFlight = true;
  setFeedbackBanner(
    "royal",
    "Sending to Gemini…",
    "Delivering your choice directly to your Antigravity thread…",
    "Hold tight — Gemini will receive this instruction in a moment and begin working automatically.",
    true
  );
  render();
  try {
    await app.sendMessage({ role: "user", content: [{ type: "text", text }] });
    const sentAt = Date.now();
    recentSentPrompts.set(normalized, sentAt);
    if (groupKey) recentSentGroups.set(groupKey, sentAt);
    uiState.lastSentNote = `Sent to Antigravity thread at ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })} ✓`;
    return "sent";
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    uiState.lastSentNote = `Could not auto-send (${msg}) — use Re-send or copy prompt.`;
    setFeedbackBanner(
      "error",
      "Could Not Auto-Send",
      "Builder Suite could not message your chat thread automatically",
      `${msg}. Use Re-send or Copy Prompt to send this instruction manually.`
    );
    showToast(`Could not message thread: ${msg}`, "error");
    return "error";
  } finally {
    threadSendInFlight = false;
  }
}

let pollTimer: number | null = null;
let tickTimer: number | null = null;
let pollInFlight = false;

const STALE_LAUNCH_POLL_MS = 10 * 60 * 1000;

function syncLivePolling(): void {
  const p = uiState.payload;
  const actActive = Boolean(p?.activity?.active);
  const doneTool = p?.lastCompletedActivity?.tool || "";
  const wfTs = Date.parse(p?.workflow?.confirmedAt || "");
  const wfFresh = Number.isNaN(wfTs) ? false : Date.now() - wfTs <= STALE_LAUNCH_POLL_MS;
  const optWaitingOnWizard =
    uiState.screen === "optimizer" &&
    (uiState.opt.view === "criteria" || uiState.opt.view === "cloud" || !optCriteriaWizardComplete(p));
  const wfLaunching = Boolean(
    p?.workflow?.confirmed &&
      wfFresh &&
      ((uiState.screen === "feature-builder" && !p.featureBuilder?.hasContract && doneTool !== "feature-builder") ||
        (uiState.screen === "optimizer" && !p.optimizer?.has_campaign && !optWaitingOnWizard && doneTool !== "optimizer") ||
        (uiState.screen === "error-checker" && !p.errorChecker?.hasSession && doneTool !== "error-checker") ||
        (uiState.screen === "security-audit" &&
          p.project.platform === "web" &&
          uiState.sec.view !== "setup" &&
          !p.securityAudit?.hasReport &&
          doneTool !== "security-audit"))
  );
  const shouldPoll = uiState.canServerTools && (actActive || wfLaunching);

  if (shouldPoll && pollTimer === null) {
    pollTimer = window.setInterval(async () => {
      if (uiState.busy || pollInFlight) return;
      pollInFlight = true;
      const epoch = projectPinEpoch;
      try {
        const res = await callServer("bs_get_state", { focusScreen: uiState.screen });
        if (epoch !== projectPinEpoch) return;
        if (res) {
          const nextFp = computePayloadFingerprint(res);
          // Skip redundant full-DOM re-renders when state did not actually change (prevents accordion collapse & scroll jump!)
          if (nextFp && nextFp === lastPollFingerprint) {
            return;
          }
          const prevFb = Boolean(uiState.payload?.featureBuilder?.hasContract);
          const prevOpt = Boolean(uiState.payload?.optimizer?.has_campaign);
          const prevCampDir = uiState.payload?.optimizer?.campaign_dir || "";
          const prevEc = Boolean(uiState.payload?.errorChecker?.hasSession);
          const prevSec = Boolean(uiState.payload?.securityAudit?.hasReport);
          syncDraftsFromPayload(res, false, false);
          // Clear initial "launching" banner automatically once real workspace data appears
          if (
            (!prevFb && res.featureBuilder?.hasContract) ||
            (!prevOpt && res.optimizer?.has_campaign) ||
            (prevCampDir && res.optimizer?.campaign_dir && res.optimizer.campaign_dir !== prevCampDir) ||
            (!prevEc && res.errorChecker?.hasSession) ||
            (!prevSec && res.securityAudit?.hasReport)
          ) {
            if (!prevSec && res.securityAudit?.hasReport && uiState.screen === "security-audit") {
              uiState.sec.view = "findings";
            }
            showToast("Fresh live workspace data received ✓", "success");
          }
          render();
        }
      } catch {
        // silent poll retry
      } finally {
        pollInFlight = false;
      }
    }, 2600);
  } else if (!shouldPoll && pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  if (shouldPoll && tickTimer === null) {
    tickTimer = window.setInterval(() => {
      if (uiState.payload?.activity?.active || wfLaunching) {
        const badges = document.querySelectorAll<HTMLElement>('[data-live-elapsed="true"]');
        if (badges.length > 0 && uiState.payload) {
          const started =
            uiState.payload.activity?.startedAt ||
            uiState.payload.activity?.updatedAt ||
            uiState.payload.workflow?.confirmedAt;
          if (started) {
            const elapsedStr = fmtElapsed(started);
            badges.forEach((badge) => {
              const prefix = badge.dataset.elapsedPrefix ?? "Running · ";
              badge.textContent = `${prefix}${elapsedStr}`;
            });
          }
        }
      }
    }, 1000);
  } else if (!shouldPoll && tickTimer !== null) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
}

async function ensureFbScreenshotsLoaded(reqId: string): Promise<void> {
  const fb = uiState.payload?.featureBuilder;
  if (!fb?.ledger || !uiState.canServerTools) return;
  const req = (fb.ledger.requirements || []).find((r: any) => r.id === reqId);
  if (!req) return;
  const paths = [
    ...(req.beforeScreenshots || []),
    ...(fb.ledger.baseline?.screenshots || []).slice(0, 1),
    ...(req.afterScreenshots || []).slice(-1),
  ].filter(Boolean);

  for (const imgPath of paths) {
    if (fbScreenshotCache.has(imgPath) || fbScreenshotInFlight.has(imgPath)) continue;
    fbScreenshotInFlight.add(imgPath);
    callServer("fb_get_screenshot", { contractId: fb.activeContractId, imagePath: imgPath })
      .then((res) => {
        if (res?.dataUri) {
          fbScreenshotCache.set(imgPath, res.dataUri);
          render();
        }
      })
      .catch(() => {
        // ignore missing preview
      })
      .finally(() => fbScreenshotInFlight.delete(imgPath));
  }
}

async function ensureEcMediaLoaded(causeId: string): Promise<void> {
  const ec = uiState.payload?.errorChecker;
  if (!ec?.state || !uiState.canServerTools) return;
  const iss = (ec.state.issues || []).find((i: any) => i.cause === causeId);
  if (!iss) return;

  const tokens = new Set<string>();
  for (const item of iss.evidence_items || []) {
    if (item.token) tokens.add(item.token);
    if (item.pair_token) tokens.add(item.pair_token);
  }
  for (const token of tokens) {
    if (ecMediaCache.has(token) || ecMediaInFlight.has(token)) continue;
    ecMediaInFlight.add(token);
    callServer("ec_get_media", { token, targetId: ec.activeTarget?.id, preview: false })
      .then((res) => {
        ecMediaCache.set(token, res && typeof res === "object" ? res : { unavailable: true });
        render();
      })
      .catch(() => {
        ecMediaCache.set(token, { unavailable: true });
        render();
      })
      .finally(() => ecMediaInFlight.delete(token));
  }
}

function toolNavBadge(
  id: "feature-builder" | "optimizer" | "error-checker" | "security-audit"
): { text: string; cls: string } {
  const p = uiState.payload;
  if (!p) return { text: "", cls: "" };
  const wf = p.workflow;
  if (id === "feature-builder") {
    if (!wf.tools.featureBuilder && wf.confirmed) return { text: "Off", cls: "mf-nav-badge-off" };
    const ev = p.featureBuilder?.evaluation;
    if (ev) return { text: `${ev.passedReqs}/${ev.totalReqs}`, cls: ev.passed ? "mf-nav-badge-ok" : "" };
    return { text: "1", cls: "" };
  }
  if (id === "optimizer") {
    if (!wf.tools.optimizer && wf.confirmed) return { text: "Off", cls: "mf-nav-badge-off" };
    const wins = p.optimizer?.wins?.length || 0;
    if (wins > 0) return { text: `${wins} win${wins === 1 ? "" : "s"}`, cls: "mf-nav-badge-ok" };
    return { text: "2", cls: "" };
  }
  if (id === "security-audit") {
    if (!wf.tools.securityAudit && wf.confirmed && !p.securityAudit?.hasReport) {
      return { text: "Off", cls: "mf-nav-badge-off" };
    }
    const rep = p.securityAudit?.report;
    if (p.securityAudit?.hasReport && rep) {
      const openCritHigh = (rep.findings || []).filter(
        (f) => f.status !== "fixed" && f.status !== "false-positive" && (f.severity === "CRITICAL" || f.severity === "HIGH")
      ).length;
      const g = rep.overall_grade || "—";
      const cls = openCritHigh > 0 ? "mf-nav-badge-warn" : g.startsWith("A") ? "mf-nav-badge-ok" : "";
      return { text: g, cls };
    }
    return { text: "4", cls: "" };
  }
  if (!wf.tools.errorChecker && wf.confirmed) return { text: "Off", cls: "mf-nav-badge-off" };
  const hs = p.errorChecker?.humanSummary;
  if (hs) {
    const decCount = (hs.decisionsNeeded || []).length;
    const fixCount = (hs.fixedClusters || []).length;
    if (decCount > 0) return { text: `${decCount}`, cls: "mf-nav-badge-warn" };
    if (hs.truthfulStatus?.state === "completed_clean") return { text: fixCount > 0 ? `${fixCount}✓` : "✓", cls: "mf-nav-badge-ok" };
    if (fixCount > 0) return { text: `${fixCount}✓`, cls: "mf-nav-badge-ok" };
  }
  const k = p.errorChecker?.state?.kpis;
  if (k) {
    const total = Math.max(0, (k.issues_total || 0) - (k.issues_dismissed || 0));
    return {
      text: `${k.issues_checked_off}/${total}`,
      cls: k.issues_checked_off === total && total > 0 ? "mf-nav-badge-ok" : "",
    };
  }
  return { text: "3", cls: "" };
}

function screenTitle(): string {
  switch (uiState.screen) {
    case "setup-project": return "Project & Platform Setup";
    case "setup-tools": return "Choose Tools & Pipeline Scope";
    case "feature-builder": return "1. Feature Builder";
    case "optimizer": return "2. Optimizer";
    case "error-checker": return "3. Error Checker";
    case "security-audit": return "4. Security Audit";
  }
}

function renderNavContent(isMobileDrawer = false): string {
  const p = uiState.payload;
  const proj = p?.project;
  const wf = p?.workflow;
  const isWeb = proj?.platform === "web";
  const fbBadge = toolNavBadge("feature-builder");
  const optBadge = toolNavBadge("optimizer");
  const ecBadge = toolNavBadge("error-checker");
  const secBadge = isWeb ? toolNavBadge("security-audit") : null;

  return `
    <div>
      <div class="mf-brand">
        <div class="mf-brand-mark">${ICONS.brand}</div>
        <div style="min-width:0;flex:1;">
          <div class="mf-brand-title">Builder Suite</div>
          <div class="mf-brand-sub">Google Antigravity</div>
        </div>
        ${isMobileDrawer ? `<button type="button" class="mf-icon-btn" id="btn-close-mobile-drawer" aria-label="Close navigation">✕</button>` : ""}
      </div>

      ${
        proj?.detected
          ? `
          <div class="mf-sidebar-project-box">
            <div class="mf-sidebar-project-name" title="${esc(proj.localPath || proj.githubUrl)}">${esc(proj.projectName)}</div>
            <div class="mf-sidebar-project-meta">
              <span>${esc(proj.platformLabel)}</span>
              <span>${proj.confirmed ? "Confirmed ✓" : "Unconfirmed"}</span>
            </div>
          </div>
        `
          : ""
      }

      <div class="mf-nav-group">
        <div class="mf-nav-label">Setup</div>
        <button type="button" class="mf-nav-item" data-nav-screen="setup-project" data-active="${uiState.screen === "setup-project"}">
          <span class="mf-nav-item-left">${ICONS.folder}<span>Project &amp; Platform</span></span>
          <span class="mf-nav-badge ${proj?.confirmed ? "mf-nav-badge-ok" : ""}">${proj?.confirmed ? "✓" : "1"}</span>
        </button>
        <button type="button" class="mf-nav-item" data-nav-screen="setup-tools" data-active="${uiState.screen === "setup-tools"}">
          <span class="mf-nav-item-left">${ICONS.setup}<span>Tools &amp; Scope</span></span>
          <span class="mf-nav-badge ${wf?.confirmed ? "mf-nav-badge-ok" : ""}">${wf?.confirmed ? `${wf.order.length}` : "2"}</span>
        </button>
      </div>

      <div class="mf-nav-group">
        <div class="mf-nav-label">${isWeb ? "Suite Tools (1 → 2 → 3 → 4)" : "Suite Tools (1 → 2 → 3)"}</div>
        <button type="button" class="mf-nav-item" data-nav-screen="feature-builder" data-active="${uiState.screen === "feature-builder"}" data-muted="${Boolean(wf?.confirmed && !wf.tools.featureBuilder)}">
          <span class="mf-nav-item-left">${ICONS.feature}<span>1. Feature Builder</span></span>
          <span class="mf-nav-badge ${fbBadge.cls}">${esc(fbBadge.text)}</span>
        </button>
        <button type="button" class="mf-nav-item" data-nav-screen="optimizer" data-active="${uiState.screen === "optimizer"}" data-muted="${Boolean(wf?.confirmed && !wf.tools.optimizer)}">
          <span class="mf-nav-item-left">${ICONS.optimizer}<span>2. Optimizer</span></span>
          <span class="mf-nav-badge ${optBadge.cls}">${esc(optBadge.text)}</span>
        </button>
        <button type="button" class="mf-nav-item" data-nav-screen="error-checker" data-active="${uiState.screen === "error-checker"}" data-muted="${Boolean(wf?.confirmed && !wf.tools.errorChecker)}">
          <span class="mf-nav-item-left">${ICONS.checker}<span>3. Error Checker</span></span>
          <span class="mf-nav-badge ${ecBadge.cls}">${esc(ecBadge.text)}</span>
        </button>
        ${
          isWeb && secBadge
            ? `<button type="button" class="mf-nav-item" data-nav-screen="security-audit" data-active="${uiState.screen === "security-audit"}" data-muted="${Boolean(wf?.confirmed && !wf.tools.securityAudit && !p?.securityAudit?.hasReport)}">
                <span class="mf-nav-item-left">${ICONS.security}<span>4. Security Audit</span></span>
                <span class="mf-nav-badge ${secBadge.cls}">${esc(secBadge.text)}</span>
              </button>`
            : ""
        }
      </div>
    </div>

    <div class="mf-sidebar-footer">
      ${
        isMobileDrawer
          ? `<button type="button" class="mf-btn mf-btn-frosted" data-reset-suite="true" style="width:100%;">
              ${ICONS.reset} Reset Builder Suite
            </button>`
          : ""
      }
      <button type="button" class="mf-btn mf-btn-frosted" data-toggle-chrome="true" style="width:100%;">
        Chrome: ${uiState.chrome === "frost" ? "Frost Light" : "Smoked Navy"}
      </button>
      <button type="button" class="mf-btn mf-btn-frosted" data-toggle-refract="true" style="width:100%;">
        Glass: ${uiState.refract === "low" ? "Low Refraction" : "Pure Frost"}
      </button>
      <div class="mf-sidebar-meta">
        <span>${uiState.canMessage ? "● Thread Connected" : "○ Global Sidebar View"}</span>
        <span>Wildwood Design v2027.4 · MIT</span>
      </div>
    </div>
  `;
}

function renderFloatingDock(guard: ActionGuardState): string {
  const p = uiState.payload;
  if (!p) return "";

  let statText = "";
  let ctaId = "";
  let ctaLabel = "";
  let actionKey = "";
  let busyText = "Working…";
  let sentText = "Sent";
  let sendsPrompt = false;
  let ctaToneCls = "mf-btn-primary";
  let ctaExtraAttrs = "";

  if (uiState.screen === "setup-project") {
    statText = `Step 1 of 2 · ${uiState.setup.projectName || "Pick a project"} · ${p.platforms.find((x) => x.id === uiState.setup.platform)?.shortLabel || uiState.setup.platform}`;
    ctaId = "btn-confirm-project";
    ctaLabel = uiState.setup.detecting ? "Detecting…" : "Confirm Project &amp; Platform →";
    actionKey = "confirm-project";
    busyText = "Confirming…";
    sentText = "Confirmed";
    if (uiState.setup.detecting) {
      ctaExtraAttrs = "disabled";
    }
  } else if (uiState.screen === "setup-tools") {
    const count =
      (uiState.setup.featureBuilder ? 1 : 0) +
      (uiState.setup.optimizer ? 1 : 0) +
      (uiState.setup.errorChecker ? 1 : 0) +
      (p.project.platform === "web" && uiState.setup.securityAudit ? 1 : 0);
    const optGoalsNext =
      !uiState.setup.featureBuilder &&
      uiState.setup.optimizer &&
      !(p.optimizer?.criteria?.confirmed || p.workflow?.optimizationCriteria?.confirmed);
    statText = `Step 2 of 2 · ${count} tool${count === 1 ? "" : "s"} selected`;
    ctaId = "dock-confirm-workflow";
    ctaLabel = optGoalsNext ? "Confirm Tools &amp; Pick Goals →" : "Confirm Tools &amp; Begin Workflow →";
    actionKey = "confirm-workflow";
    busyText = optGoalsNext ? "Saving Tools…" : "Launching Workflow…";
    sentText = optGoalsNext ? "Saved" : "Workflow Sent";
    sendsPrompt = !optGoalsNext;
  } else if (uiState.screen === "optimizer" && uiState.opt.view === "criteria") {
    const d = uiState.opt.criteriaDraft;
    const labels: string[] = [];
    if (d.performance) labels.push("Speed");
    if (d.efficiency) labels.push("Efficiency");
    if (d.cost) labels.push("Lower Costs");
    statText = labels.length === 0 ? "Select at least 1 goal to continue" : `Step 1 · ${labels.join(" + ")}`;
    if (d.cost) {
      ctaId = "dock-opt-criteria-next-cloud";
      ctaLabel = "Next: Connect Cloud Providers →";
      actionKey = "opt-criteria-next-cloud";
      busyText = "Scanning Cloud…";
      sentText = "Saved";
      sendsPrompt = false;
    } else {
      ctaId = "dock-opt-criteria-start";
      ctaLabel = "Save Goals &amp; Start Discovery →";
      actionKey = "opt-criteria-start";
      busyText = "Starting Discovery…";
      sentText = "Discovery Sent";
      sendsPrompt = true;
    }
    if (labels.length === 0) {
      ctaExtraAttrs = "disabled";
    }
  } else if (uiState.screen === "optimizer" && uiState.opt.view === "cloud") {
    const activeProvs = uiState.opt.cloudProvidersDraft.filter((pr) => !pr.skipped);
    const signedInCount = activeProvs.filter((pr) => pr.authStatus === "signed-in").length;
    statText =
      uiState.opt.cloudBaselineMode === "estimates-only"
        ? "Step 2 · Code & Spend Estimates Mode"
        : `Step 2 · ${signedInCount} of ${activeProvs.length} provider${activeProvs.length === 1 ? "" : "s"} signed in`;
    ctaId = "dock-opt-cloud-start";
    ctaLabel = "Save Cloud Baselines &amp; Start Discovery →";
    actionKey = "opt-cloud-start";
    busyText = "Starting Discovery…";
    sentText = "Discovery Sent";
    sendsPrompt = true;
  } else if (uiState.screen === "optimizer" && p.optimizer?.has_campaign) {
    const opt = p.optimizer;
    const wins: any[] = opt.wins || [];
    const baselinesRunning = Boolean(
      opt.baseline_progress &&
        (opt.baseline_progress.status === "starting" || opt.baseline_progress.status === "running")
    );
    const optActivityActive = Boolean(p.activity?.active && p.activity.tool === "optimizer");
    const isVerifiedComplete =
      wins.length > 0 &&
      !baselinesRunning &&
      !optActivityActive &&
      !opt.fresh_assessment_running &&
      !opt.is_previous_assessment;
    const nextToolId = p.workflow.order[p.workflow.order.indexOf("optimizer") + 1] || null;
    const t = computeOptTotals(opt, uiState.opt);

    if (baselinesRunning || optActivityActive) {
      // Do not display a conflicting launch button while baselines or optimization are actively running
    } else if (
      isVerifiedComplete &&
      (!uiState.opt.scopeDirtyForRerun || uiState.opt.view === "wins" || uiState.opt.view === "benchmarks")
    ) {
      if (nextToolId) {
        statText = `${wins.length} Lossless Win${wins.length === 1 ? "" : "s"} Verified · Ready for 3. Error Checker`;
        ctaId = "dock-opt-handoff";
        ctaLabel = "Proceed to 3. Error Checker →";
        actionKey = `handoff:${nextToolId}`;
        busyText = "Handing off…";
        sentText = "Sent to Thread";
        sendsPrompt = true;
        ctaToneCls = "mf-btn-success";
        ctaExtraAttrs = `data-handoff-next="${esc(nextToolId)}"`;
      } else if (uiState.opt.view !== "wins") {
        statText = `${wins.length} Lossless Win${wins.length === 1 ? "" : "s"} Verified`;
        ctaId = "dock-opt-view-wins";
        ctaLabel = `View Verified Wins (${wins.length}) →`;
        ctaExtraAttrs = `data-opt-view="wins"`;
      }
    } else if (uiState.opt.view === "targets") {
      statText = `Stage 1 · ${t.count} target${t.count === 1 ? "" : "s"} selected · No budget spent yet`;
      ctaId = "dock-opt-baselines";
      ctaLabel = "Run Baselines &amp; Forecast ROI →";
      actionKey = "opt-run-baselines";
      busyText = "Starting Baselines…";
      sentText = "Baselines Sent";
      sendsPrompt = true;
    } else if (uiState.opt.view === "roi" || uiState.opt.view === "tuning") {
      statText = `Stage 2 · ${t.hours}h · ~${t.u5}% U5x / ~${t.u20}% U20x`;
      ctaId = "dock-opt-launch";
      ctaLabel = "Confirm Budget &amp; Launch →";
      actionKey = "opt-launch";
      busyText = "Launching…";
      sentText = "Launch Sent";
      sendsPrompt = true;
    }
  } else if (uiState.screen === "security-audit" && p.project.platform === "web") {
    const sec = p.securityAudit;
    const rep = sec?.report;
    if (uiState.sec.view === "setup") {
      statText = "4. Security Audit · Strictly Defensive · OWASP 2025 + ASVS 5.0";
      ctaId = "dock-sec-run-scan";
      ctaLabel = "Run Deterministic Scan Now";
      actionKey = "sec-run-scan";
      busyText = "Scanning…";
      sentText = "Scan Complete";
    } else if (sec?.hasReport && rep) {
      const openCritHigh = (rep.findings || []).filter(
        (f) => f.status !== "fixed" && f.status !== "false-positive" && (f.severity === "CRITICAL" || f.severity === "HIGH")
      ).length;
      if (openCritHigh > 0 && uiState.canMessage) {
        statText = `Grade ${rep.overall_grade} (${rep.overall_score}/100) · ${openCritHigh} Critical/High open`;
        ctaId = "dock-sec-fix-p0";
        ctaLabel = "Fix Critical/High in Thread →";
        actionKey = "sec-fix-p0";
        busyText = "Sending…";
        sentText = "Sent to Thread";
        sendsPrompt = true;
      } else if (!sec.hasBaseline) {
        statText = `Grade ${rep.overall_grade} (${rep.overall_score}/100) · Ready to lock baseline`;
        ctaId = "dock-sec-save-baseline";
        ctaLabel = "Save as Baseline ✓";
        actionKey = "sec-save-baseline";
        busyText = "Saving…";
        sentText = "Baseline Saved";
      }
    }
  }

  if (!ctaId && !uiState.setup.blockerMessage) return "";
  const btn = actionKey ? guardedBtn(actionKey, guard, ctaLabel, { busyText, sentText, sendsPrompt }) : null;

  return `
    <footer class="mf-action-dock" aria-label="Primary Action Bar">
      ${
        uiState.setup.blockerMessage
          ? `<div class="mf-blocker-banner">
              <span><strong>Action Needed:</strong> ${esc(uiState.setup.blockerMessage)}</span>
              <button type="button" class="mf-btn mf-btn-frosted mf-btn-compact" id="btn-dismiss-blocker">Dismiss</button>
            </div>`
          : ""
      }
      ${
        ctaId
          ? `<div class="mf-floating-dock" data-soft-refract="true" data-radius="9999" data-blur="20" data-disp="7">
              <span class="mf-dock-stat mf-hide-xs">${esc(statText)}</span>
              <span class="mf-dock-divider"></span>
              <button type="button" class="mf-btn ${ctaToneCls} ${btn ? btn.extraCls : ""}" id="${ctaId}" ${ctaExtraAttrs} ${btn ? btn.attrs : ""}>
                ${btn ? btn.html : ctaLabel}
              </button>
            </div>`
          : ""
      }
    </footer>
  `;
}

function isShowingDedicatedLaunchCard(): boolean {
  const p = uiState.payload;
  if (!p) return false;
  const wf = p.workflow;
  if (uiState.screen === "feature-builder" && !p.featureBuilder?.hasContract) {
    return Boolean((wf.confirmed && wf.tools.featureBuilder) || (p.activity?.active && p.activity.tool === "feature-builder"));
  }
  if (uiState.screen === "optimizer" && !p.optimizer?.has_campaign) {
    if (uiState.opt.view === "criteria" || uiState.opt.view === "cloud" || !optCriteriaWizardComplete(p)) {
      return false;
    }
    return Boolean((wf.confirmed && wf.tools.optimizer && wf.activeStage === "optimizer") || (p.activity?.active && p.activity.tool === "optimizer"));
  }
  if (uiState.screen === "error-checker" && !p.errorChecker?.hasSession) {
    return Boolean((wf.confirmed && wf.tools.errorChecker && wf.activeStage === "error-checker") || (p.activity?.active && p.activity.tool === "error-checker"));
  }
  if (uiState.screen === "security-audit" && uiState.sec.view !== "setup" && !p.securityAudit?.hasReport) {
    return Boolean(p.activity?.active && p.activity.tool === "security-audit");
  }
  return false;
}

function renderJourneyStrip(): string {
  const p = uiState.payload;
  if (!p) return "";
  const wf = p.workflow;
  const isWeb = p.project.platform === "web";

  const toolSteps: Array<{ screen: TopScreen; label: string; done: boolean }> = [];
  const useLiveSetupDraft = uiState.screen === "setup-tools" || !wf.confirmed;
  const enabledOrder: Array<"feature-builder" | "optimizer" | "error-checker" | "security-audit"> = useLiveSetupDraft
    ? [
        ...(uiState.setup.featureBuilder ? (["feature-builder"] as const) : []),
        ...(uiState.setup.optimizer ? (["optimizer"] as const) : []),
        ...(uiState.setup.errorChecker ? (["error-checker"] as const) : []),
        ...(isWeb && uiState.setup.securityAudit ? (["security-audit"] as const) : []),
      ]
    : wf.order.filter((id) => isWeb || id !== "security-audit");

  const secDone = Boolean(
    p.securityAudit?.hasReport &&
      (p.securityAudit.report?.findings || []).filter(
        (f) => f.status !== "fixed" && f.status !== "false-positive" && (f.severity === "CRITICAL" || f.severity === "HIGH")
      ).length === 0
  );

  for (const id of enabledOrder) {
    if (id === "feature-builder") {
      toolSteps.push({
        screen: "feature-builder",
        label: "Feature Builder",
        done: Boolean(p.featureBuilder?.evaluation?.passed),
      });
    } else if (id === "optimizer") {
      toolSteps.push({
        screen: "optimizer",
        label: "Optimizer",
        done: (p.optimizer?.wins || []).length > 0,
      });
    } else if (id === "error-checker") {
      const ecClean = p.errorChecker?.humanSummary?.truthfulStatus?.state === "completed_clean";
      const ecExitTs = Date.parse(p.errorChecker?.humanSummary?.loopExit?.ts || "");
      const wfStartTs = Date.parse(wf.confirmedAt || "");
      const isQueuedFromPriorRun =
        wf.confirmed &&
        wf.stageStatus?.["error-checker"] === "queued" &&
        !Number.isNaN(ecExitTs) &&
        !Number.isNaN(wfStartTs) &&
        ecExitTs < wfStartTs;
      toolSteps.push({
        screen: "error-checker",
        label: "Error Checker",
        done: Boolean(ecClean && !isQueuedFromPriorRun),
      });
    } else if (id === "security-audit" && isWeb) {
      toolSteps.push({
        screen: "security-audit",
        label: "Security Audit",
        done: secDone,
      });
    }
  }
  // Ensure the active screen is always shown even if the user manually navigated to an un-enabled tool
  if (
    (uiState.screen === "feature-builder" ||
      uiState.screen === "optimizer" ||
      uiState.screen === "error-checker" ||
      (uiState.screen === "security-audit" && isWeb)) &&
    !toolSteps.some((s) => s.screen === uiState.screen)
  ) {
    toolSteps.push({
      screen: uiState.screen,
      label:
        uiState.screen === "feature-builder"
          ? "Feature Builder"
          : uiState.screen === "optimizer"
            ? "Optimizer"
            : uiState.screen === "security-audit"
              ? "Security Audit"
              : "Error Checker",
      done:
        uiState.screen === "feature-builder"
          ? Boolean(p.featureBuilder?.evaluation?.passed)
          : uiState.screen === "optimizer"
            ? (p.optimizer?.wins || []).length > 0
            : uiState.screen === "security-audit"
              ? secDone
              : p.errorChecker?.humanSummary?.truthfulStatus?.state === "completed_clean",
    });
    const canonicalOrder: Record<string, number> = {
      "feature-builder": 1,
      optimizer: 2,
      "error-checker": 3,
      "security-audit": 4,
    };
    toolSteps.sort((a, b) => (canonicalOrder[a.screen] || 9) - (canonicalOrder[b.screen] || 9));
  }

  const allSteps: Array<{ screen: TopScreen; label: string; done: boolean }> = [
    { screen: "setup-project", label: "Project", done: Boolean(p.project.confirmed) },
    { screen: "setup-tools", label: "Tools & Scope", done: Boolean(wf.confirmed) },
    ...toolSteps,
  ];

  const activeIdx = Math.max(0, allSteps.findIndex((s) => s.screen === uiState.screen));

  return `
    <nav class="mf-journey-strip" aria-label="Builder Suite Workflow Progress">
      <div class="mf-journey-steps">
        ${allSteps
          .map((st, idx) => {
            const isActive = st.screen === uiState.screen;
            const state = isActive ? "active" : st.done ? "done" : "pending";
            return `
              ${idx > 0 ? `<span class="mf-journey-arrow" aria-hidden="true">→</span>` : ""}
              <button type="button" class="mf-journey-step" data-nav-screen="${st.screen}" data-state="${state}">
                <span class="mf-journey-step-num">${st.done && !isActive ? "✓" : idx + 1}</span>
                <span>${esc(st.label)}</span>
              </button>
            `;
          })
          .join("")}
      </div>
      <span class="mf-status-pill mf-pill-royal mf-journey-counter">Step ${activeIdx + 1} of ${allSteps.length}</span>
    </nav>
  `;
}

function renderActionFeedbackBanner(): string {
  const fb = uiState.feedbackBanner;
  if (!fb) return "";
  const barCls =
    fb.tone === "royal"
      ? "mf-action-feedback-bar--royal"
      : fb.tone === "warning"
        ? "mf-action-feedback-bar--warning"
        : fb.tone === "error"
          ? "mf-action-feedback-bar--error"
          : "";
  const pillCls =
    fb.tone === "royal"
      ? "mf-pill-royal"
      : fb.tone === "warning"
        ? "mf-pill-warning"
        : fb.tone === "error"
          ? "mf-pill-danger"
          : "mf-pill-success";
  return `
    <div class="mf-action-feedback-bar ${barCls}" role="status" aria-live="polite"${fb.working ? ' aria-busy="true"' : ""}>
      <div class="mf-action-feedback-body">
        <div class="mf-action-feedback-head">
          ${fb.working ? `<span class="mf-pulse-dot" aria-hidden="true" role="presentation"></span>` : ""}
          <span class="mf-status-pill ${pillCls}">${esc(fb.badge)}</span>
          <span class="mf-action-feedback-title">${esc(fb.title)}</span>
        </div>
        <div class="mf-action-feedback-detail">${esc(fb.detail)}</div>
        ${
          fb.working
            ? `<div class="mf-progress-track mf-progress-track--live" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-busy="true" aria-label="${esc(fb.title)}" style="margin-top:6px;">
                <div class="mf-progress-fill mf-progress-fill--indeterminate"></div>
              </div>`
            : ""
        }
      </div>
      <button type="button" class="mf-icon-btn" id="btn-dismiss-feedback" aria-label="Dismiss status notice">✕</button>
    </div>
  `;
}

function renderActivityStrip(): string {
  if (isShowingDedicatedLaunchCard()) return "";
  const act = uiState.payload?.activity;
  if (!act || !act.active) return "";
  // Avoid duplicating status when Error Checker's own hero is already showing the live running state
  if (
    uiState.screen === "error-checker" &&
    uiState.payload?.errorChecker?.hasSession &&
    (act.tool === "error-checker" || uiState.payload.errorChecker.humanSummary?.truthfulStatus?.state === "running")
  ) {
    return "";
  }
  const ageMin = act.updatedAt ? Math.floor(Math.max(0, Date.now() - Date.parse(act.updatedAt)) / 60000) : 0;
  const freshness = ageMin >= 5 ? `Last update ${ageMin}m ago — check chat or click Refresh` : ageMin >= 1 ? `Updated ${ageMin}m ago` : "Live now";
  const elapsedStr = fmtElapsed(act.startedAt || act.updatedAt);
  const hasPercent = typeof act.percent === "number" && Number.isFinite(act.percent);
  const pct = hasPercent ? Math.max(0, Math.min(100, Math.round(act.percent!))) : null;
  const stepsHtml =
    Array.isArray(act.steps) && act.steps.length > 0
      ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:4px;">
          ${act.steps
            .map(
              (s) =>
                `<span class="mf-status-pill ${s.status === "done" ? "mf-pill-success" : s.status === "active" ? "mf-pill-royal" : ""}">${s.status === "done" ? "✓" : s.status === "active" ? "●" : "○"} ${esc(s.label)}</span>`
            )
            .join("")}
        </div>`
      : "";
  return `
    <div class="mf-activity-banner" role="status" aria-live="polite" aria-busy="true">
      <div class="mf-section-head">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="mf-pulse-dot" aria-hidden="true" role="presentation"></span>
          <strong style="font-size:13px;color:var(--mf-royal-600);">${esc(act.title || "Builder Suite is working…")}</strong>
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <span class="mf-status-pill" data-live-elapsed="true" data-elapsed-prefix="Elapsed ">Elapsed ${esc(elapsedStr)}</span>
          <span class="mf-status-pill ${ageMin >= 5 ? "mf-pill-warning" : ""}">${esc(freshness)}</span>
          ${act.etaText ? `<span class="mf-status-pill">${esc(act.etaText)}</span>` : ""}
          <span class="mf-status-pill mf-pill-royal">${pct !== null ? `${pct}%` : "Working…"}</span>
        </div>
      </div>
      ${act.step ? `<div style="font-size:12.5px;color:var(--mf-ink-strong);font-weight:600;">${esc(act.step)}</div>` : ""}
      ${act.detail ? `<div style="font-size:12px;color:var(--mf-ink-secondary);">${esc(act.detail)}</div>` : ""}
      ${stepsHtml}
      <div class="mf-progress-track mf-progress-track--live" role="progressbar" aria-valuemin="0" aria-valuemax="100"${
        pct !== null ? ` aria-valuenow="${pct}"` : ""
      } aria-busy="true" aria-label="${esc(act.title || act.step || "Builder Suite activity")}">
        ${
          pct !== null
            ? `<div class="mf-progress-fill mf-progress-fill--animated" style="width:${Math.max(4, pct)}%;"></div>`
            : `<div class="mf-progress-fill mf-progress-fill--indeterminate"></div>`
        }
      </div>
    </div>
  `;
}

function renderModals(guard: ActionGuardState): string {
  if (!uiState.modal) return "";
  if (uiState.modal === "confirm-reset") {
    const confirmResetBtn = guardedBtn("confirm-reset-suite", guard, "Yes, Restart from Screen 1", {
      busyText: "Restarting…",
    });
    return `
      <div class="mf-modal-backdrop" id="modal-backdrop">
        <div class="mf-modal" id="modal-confirm-reset" role="dialog" aria-modal="true" aria-labelledby="modal-reset-title">
          <div class="mf-section-head">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="mf-status-pill mf-pill-warning">Restart Suite</span>
              <h3 class="mf-section-title" id="modal-reset-title" style="margin:0;">Are you sure you want to restart?</h3>
            </div>
            <button type="button" class="mf-icon-btn" id="btn-close-modal" aria-label="Close dialog">✕</button>
          </div>
          ${uiState.modalError ? `<div class="mf-status-pill mf-pill-danger">${esc(uiState.modalError)}</div>` : ""}
          <p class="mf-section-sub" style="margin:0;color:var(--mf-ink-primary);font-size:13px;line-height:1.55;">
            This resets your Builder Suite setup and workflow confirmation and takes you back to Screen 1 (Project &amp; Platform) to start fresh. Your repository files, git branches, and saved reports on disk will not be deleted.
          </p>
          <div class="mf-card-footer">
            <button type="button" class="mf-btn mf-btn-frosted" id="btn-cancel-modal">Cancel</button>
            <button type="button" class="mf-btn mf-btn-primary ${confirmResetBtn.extraCls}" id="btn-confirm-reset-suite" ${confirmResetBtn.attrs}>
              ${confirmResetBtn.html}
            </button>
          </div>
        </div>
      </div>
    `;
  }
  if (uiState.modal === "new-contract") {
    const submitBtn = guardedBtn("submit-new-contract", guard, "Create Contract", { busyText: "Creating…" });
    return `
      <div class="mf-modal-backdrop" id="modal-backdrop">
        <div class="mf-modal" role="dialog" aria-label="New Feature Builder Contract">
          <div class="mf-section-head">
            <h3 class="mf-section-title">New Feature Builder Contract</h3>
            <button type="button" class="mf-icon-btn" id="btn-close-modal">✕</button>
          </div>
          ${uiState.modalError ? `<div class="mf-status-pill mf-pill-danger">${esc(uiState.modalError)}</div>` : ""}
          <div>
            <label class="mf-label" for="m-contract-title">Feature / Task Title</label>
            <input type="text" class="mf-input" id="m-contract-title" placeholder="e.g., Checkout Drawer Responsive Polish" value="${esc(uiState.setup.taskBrief.slice(0, 64))}" />
          </div>
          <div>
            <label class="mf-label" for="m-contract-target">Target App &amp; Feature Area</label>
            <input type="text" class="mf-input" id="m-contract-target" placeholder="e.g., Web App · Header & Checkout Drawer" value="${esc(`${uiState.payload?.project.projectName || "App"} · ${uiState.payload?.project.platformLabel || ""}`)}" />
          </div>
          <div class="mf-card-footer">
            <button type="button" class="mf-btn mf-btn-frosted" id="btn-cancel-modal">Cancel</button>
            <button type="button" class="mf-btn mf-btn-primary ${submitBtn.extraCls}" id="btn-submit-new-contract" ${submitBtn.attrs}>${submitBtn.html}</button>
          </div>
        </div>
      </div>
    `;
  }
  const reqBtn = guardedBtn("submit-new-req", guard, "Add Requirement", { busyText: "Adding…" });
  return `
    <div class="mf-modal-backdrop" id="modal-backdrop">
      <div class="mf-modal" role="dialog" aria-label="Add Requirement">
        <div class="mf-section-head">
          <h3 class="mf-section-title">Add Atomic Requirement</h3>
          <button type="button" class="mf-icon-btn" id="btn-close-modal">✕</button>
        </div>
        ${uiState.modalError ? `<div class="mf-status-pill mf-pill-danger">${esc(uiState.modalError)}</div>` : ""}
        <div>
          <label class="mf-label" for="m-req-title">Short Requirement Title</label>
          <input type="text" class="mf-input" id="m-req-title" placeholder="e.g., Keep sidebar pinned on maximize" />
        </div>
        <div>
          <label class="mf-label" for="m-req-quote">User Request Clause</label>
          <textarea class="mf-textarea" id="m-req-quote" rows="2" placeholder="Exact requirement asked by user…"></textarea>
        </div>
        <div>
          <label class="mf-label" for="m-req-criteria">Objective Pass Criteria</label>
          <input type="text" class="mf-input" id="m-req-criteria" placeholder="Measurable visual or behavioral pass condition…" />
        </div>
        <div>
          <label class="mf-label" for="m-req-verify">Live Runtime Verification Method</label>
          <input type="text" class="mf-input" id="m-req-verify" placeholder="How to verify live in the running app…" />
        </div>
        <div class="mf-card-grid-2">
          <div>
            <label class="mf-label" for="m-req-priority">Priority</label>
            <select class="mf-select" id="m-req-priority">
              <option value="critical">Critical</option>
              <option value="high" selected>High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
          </div>
          <div>
            <label class="mf-label" for="m-req-category">Category</label>
            <input type="text" class="mf-input" id="m-req-category" value="Feature" />
          </div>
        </div>
        <div class="mf-card-footer">
          <button type="button" class="mf-btn mf-btn-frosted" id="btn-cancel-modal">Cancel</button>
          <button type="button" class="mf-btn mf-btn-primary ${reqBtn.extraCls}" id="btn-submit-new-req" ${reqBtn.attrs}>${reqBtn.html}</button>
        </div>
      </div>
    </div>
  `;
}

function render(): void {
  const root = document.getElementById("app");
  if (!root) return;

  // Preserve current scroll position and any live-expanded Research Dossier accordions before re-rendering DOM!
  const prevScrollX = window.scrollX;
  const prevScrollY = window.scrollY;
  const liveResearchEls = document.querySelectorAll<HTMLDetailsElement>("details[data-research-id]");
  if (liveResearchEls.length > 0 && uiState.opt.researchAccordionTouched) {
    liveResearchEls.forEach((el) => {
      const id = el.dataset.researchId || "";
      if (!id) return;
      if (el.open) uiState.opt.openResearchIds.add(id);
      else uiState.opt.openResearchIds.delete(id);
    });
  }
  const liveRej = document.getElementById("details-opt-rejected") as HTMLDetailsElement | null;
  if (liveRej) uiState.opt.rejectedOpen = liveRej.open;

  if (!uiState.payload) {
    root.innerHTML = `
      <div class="mf-stage mf-stage--app">
        <div class="mf-ambient-stage" aria-hidden="true">
          <div class="mf-ambient-orb mf-orb-1" aria-hidden="true"></div>
          <div class="mf-ambient-orb mf-orb-2" aria-hidden="true"></div>
        </div>
        <div class="mf-shell mf-shell--app" style="align-items:center;justify-content:center;padding:40px;">
          <div class="mf-card" style="max-width:460px;width:100%;text-align:center;align-items:center;">
            <div class="mf-brand-mark">${ICONS.brand}</div>
            <h2 class="mf-section-title">Connecting Builder Suite…</h2>
            <p class="mf-section-sub">Checking attached folder, GitHub repo, and platform context.</p>
            ${renderLiveProgressBar({
              label: "Initializing workspace context…",
              indeterminate: true,
              compact: true,
            })}
          </div>
        </div>
      </div>
    `;
    return;
  }

  const p = uiState.payload;
  const isWeb = p.project.platform === "web";
  const guard = getActionGuardState();
  const topRefreshBtn = guardedBtn("refresh-top", guard, `${ICONS.refresh} Refresh`, { busyText: "Refreshing…" });
  const topResetBtn = guardedBtn("reset-suite", guard, `${ICONS.reset} Reset`, { busyText: "Restarting…" });
  const topDemoBtn = guardedBtn("load-demo", guard, "Demo", { busyText: "Loading…" });
  let mainContent = "";
  if (uiState.screen === "setup-project") {
    mainContent = renderSetupProjectScreen(p, uiState.setup, uiState.canMessage, guard);
  } else if (uiState.screen === "setup-tools") {
    mainContent = renderSetupToolsScreen(p, uiState.setup, guard);
  } else if (uiState.screen === "feature-builder") {
    mainContent = renderFeatureBuilderWorkspace(p, uiState.fb, uiState.canMessage, guard, uiState.lastSentNote);
  } else if (uiState.screen === "optimizer") {
    mainContent = renderOptimizerWorkspace(p, uiState.opt, uiState.canMessage, guard, uiState.lastSentNote);
  } else if (uiState.screen === "security-audit") {
    mainContent = renderSecurityAuditWorkspace(p, uiState.sec, uiState.canMessage, guard, uiState.lastSentNote);
  } else {
    mainContent = renderErrorCheckerWorkspace(p, uiState.ec, uiState.canMessage, guard, uiState.lastSentNote);
  }

  root.innerHTML = `
    <div class="mf-stage mf-stage--app" data-chrome="${uiState.chrome}">
      <div class="mf-ambient-stage" aria-hidden="true">
        <div class="mf-ambient-orb mf-orb-1" aria-hidden="true"></div>
        <div class="mf-ambient-orb mf-orb-2" aria-hidden="true"></div>
        <div class="mf-ambient-orb mf-orb-3" aria-hidden="true"></div>
      </div>

      <!-- Sticky Mobile Header (<= 768px) -->
      <header class="mf-mobile-header">
        <div class="mf-mobile-header-left">
          <button type="button" class="mf-icon-btn" id="btn-open-mobile-drawer" aria-label="Open menu">${ICONS.menu}</button>
          <h1 class="mf-mobile-header-title">${esc(screenTitle())}</h1>
        </div>
        <div class="mf-mobile-header-actions">
          <button type="button" class="mf-icon-btn" id="btn-mobile-refresh" aria-label="Refresh">${ICONS.refresh}</button>
          <button type="button" class="mf-icon-btn" id="btn-mobile-reset" aria-label="Reset Builder Suite">${ICONS.reset}</button>
        </div>
      </header>

      <div class="mf-shell mf-shell--app" data-chrome="${uiState.chrome}">
        <!-- Desktop Wayfinding Sidebar -->
        <aside class="mf-sidebar">
          <div class="mf-sidebar-inner">
            ${renderNavContent(false)}
          </div>
        </aside>

        <!-- Main Workspace Column -->
        <div class="mf-workspace-col">
          <header class="mf-topbar">
            <div class="mf-topbar-left">
              <h1 class="mf-page-title">${esc(screenTitle())}</h1>
              ${
                p.project.confirmed
                  ? `<span class="mf-status-pill mf-pill-royal">${esc(p.project.projectName)} · ${esc(p.project.platformLabel)}</span>`
                  : ""
              }
            </div>
            <div class="mf-toolbar-group">
              <button type="button" class="mf-btn mf-btn-frosted ${topRefreshBtn.extraCls}" id="btn-refresh-suite" ${topRefreshBtn.attrs}>
                ${topRefreshBtn.html}
              </button>
              <button type="button" class="mf-btn mf-btn-frosted ${topResetBtn.extraCls}" id="btn-reset-suite" ${topResetBtn.attrs}>
                ${topResetBtn.html}
              </button>
              <button type="button" class="mf-btn mf-btn-frosted ${topDemoBtn.extraCls}" id="btn-top-demo" ${topDemoBtn.attrs}>
                ${topDemoBtn.html}
              </button>
            </div>
          </header>

          <!-- Tablet / Narrow Side-Pane Top Pill Bar -->
          <div class="mf-mobile-nav-wrap">
            <div class="mf-pill-track" data-soft-refract="true" data-radius="9999" data-blur="16" data-disp="6">
              <button type="button" class="mf-pill-item" data-nav-screen="setup-project" data-active="${uiState.screen === "setup-project" || uiState.screen === "setup-tools"}">Setup</button>
              <button type="button" class="mf-pill-item" data-nav-screen="feature-builder" data-active="${uiState.screen === "feature-builder"}">1. Feature Builder</button>
              <button type="button" class="mf-pill-item" data-nav-screen="optimizer" data-active="${uiState.screen === "optimizer"}">2. Optimizer</button>
              <button type="button" class="mf-pill-item" data-nav-screen="error-checker" data-active="${uiState.screen === "error-checker"}">3. Error Checker</button>
              ${
                isWeb
                  ? `<button type="button" class="mf-pill-item" data-nav-screen="security-audit" data-active="${uiState.screen === "security-audit"}">4. Security Audit</button>`
                  : ""
              }
            </div>
          </div>

          <div class="mf-content-moat">
            <main class="mf-content-pane">
              ${renderJourneyStrip()}
              ${renderActionFeedbackBanner()}
              ${renderActivityStrip()}
              ${mainContent}
            </main>
          </div>

          ${renderFloatingDock(guard)}
        </div>
      </div>

      <!-- Fixed Mobile Bottom Nav (Mounted OUTSIDE .mf-shell per Wildwood Mobile Law 2) -->
      <nav class="mf-bottom-nav${isWeb ? " mf-bottom-nav--5" : ""}" aria-label="Builder Suite Navigation">
        <button type="button" class="mf-bottom-nav-item" data-nav-screen="setup-project" data-active="${uiState.screen === "setup-project" || uiState.screen === "setup-tools"}">
          ${ICONS.setup}<span>Setup</span>
        </button>
        <button type="button" class="mf-bottom-nav-item" data-nav-screen="feature-builder" data-active="${uiState.screen === "feature-builder"}">
          ${ICONS.feature}<span>Builder</span>
        </button>
        <button type="button" class="mf-bottom-nav-item" data-nav-screen="optimizer" data-active="${uiState.screen === "optimizer"}">
          ${ICONS.optimizer}<span>Optimizer</span>
        </button>
        <button type="button" class="mf-bottom-nav-item" data-nav-screen="error-checker" data-active="${uiState.screen === "error-checker"}">
          ${ICONS.checker}<span>Checker</span>
        </button>
        ${
          isWeb
            ? `<button type="button" class="mf-bottom-nav-item" data-nav-screen="security-audit" data-active="${uiState.screen === "security-audit"}">
                ${ICONS.security}<span>Security</span>
              </button>`
            : ""
        }
      </nav>

      <!-- Mobile Opaque Slide-Out Drawer (Mounted OUTSIDE .mf-shell per Wildwood Mobile Law 8) -->
      <dialog class="mf-mobile-drawer" id="bs-mobile-drawer" data-chrome="${uiState.chrome}">
        <div class="mf-mobile-drawer-inner">
          ${renderNavContent(true)}
        </div>
      </dialog>

      ${uiState.screen === "feature-builder" ? renderFbRequirementDrawer(p, uiState.fb, fbScreenshotCache, uiState.canMessage, guard) : ""}
      ${uiState.screen === "error-checker" ? renderEcEvidenceDrawer(p, uiState.ec, ecMediaCache, uiState.canServerTools) : ""}
      ${uiState.screen === "security-audit" ? renderSecFindingDrawer(p, uiState.sec, uiState.canMessage, guard) : ""}
      ${renderModals(guard)}
    </div>
  `;

  // Sync mobile dialog open state
  const dlg = document.getElementById("bs-mobile-drawer") as HTMLDialogElement | null;
  if (dlg) {
    if (uiState.mobileDrawerOpen && !dlg.open) dlg.showModal();
    if (!uiState.mobileDrawerOpen && dlg.open) dlg.close();
  }

  bindEvents();
  syncLivePolling();

  // Horizontally center active step/tab inside narrow scrollable ribbons without moving vertical scroll
  document.querySelectorAll<HTMLElement>(".mf-journey-steps, .mf-pill-track").forEach((strip) => {
    if (strip.scrollWidth <= strip.clientWidth + 1) return;
    const active = strip.querySelector<HTMLElement>('[data-state="active"], [data-active="true"]');
    if (!active) return;
    const targetLeft = active.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2;
    strip.scrollLeft = Math.max(0, targetLeft);
  });

  if (prevScrollY > 0 || prevScrollX > 0) {
    window.scrollTo(prevScrollX, prevScrollY);
  }

  if (refractHandle) refractHandle.refresh();
  else refractHandle = initFrostedRefraction({ mode: uiState.refract });
}

async function handleConfirmProject(): Promise<void> {
  uiState.setup.blockerMessage = "";
  const localPath = uiState.setup.sourceTab === "folder" ? uiState.setup.folderInput.trim() : uiState.payload?.project.localPath || "";
  const githubUrl = uiState.setup.sourceTab === "github" ? uiState.setup.githubInput.trim() : uiState.payload?.project.githubUrl || "";
  const projectName = uiState.setup.projectName.trim() || uiState.payload?.project.projectName || "";
  const isDemo = uiState.payload?.project.sourceType === "demo";

  if (!localPath && !githubUrl && !isDemo) {
    uiState.setup.blockerMessage = "Pick a local project folder or paste a GitHub repository URL before confirming.";
    render();
    return;
  }

  await runGuardedAction(
    "confirm-project",
    async () => {
      try {
        const res = await callServer("bs_confirm_project", {
          projectName: projectName || "Project",
          sourceType: isDemo ? undefined : uiState.setup.sourceTab,
          localPath: localPath || undefined,
          githubUrl: githubUrl || undefined,
          platform: uiState.setup.platform,
        });
        if (res) syncDraftsFromPayload(res, true, true);
        setFeedbackBanner(
          "success",
          "Step 1 Complete ✓",
          `Confirmed ${uiState.payload?.project.projectName || projectName} (${uiState.payload?.project.platformLabel || uiState.setup.platform})`,
          "Moved to Step 2: choose which tools to run below, then click 'Confirm Tools & Begin Workflow →' to start."
        );
        showToast("Project & platform confirmed — now choose your tools.", "success");
        return true;
      } catch (err) {
        uiState.setup.blockerMessage = err instanceof Error ? err.message : String(err);
        showToast(uiState.setup.blockerMessage, "error");
        return false;
      }
    },
    { cooldownMs: 2500, setGlobalBusy: true }
  );
}

async function handleConfirmWorkflow(): Promise<void> {
  uiState.setup.blockerMessage = "";
  const isWeb = uiState.payload?.project?.platform === "web";
  const secEnabled = Boolean(isWeb && uiState.setup.securityAudit);
  if (!uiState.setup.featureBuilder && !uiState.setup.optimizer && !uiState.setup.errorChecker && !secEnabled) {
    uiState.setup.blockerMessage = isWeb
      ? "Select at least one tool (Feature Builder, Optimizer, Error Checker, or Security Audit) above."
      : "Select at least one tool (Feature Builder, Optimizer, or Error Checker) above.";
    render();
    document.getElementById("tool-card-fb")?.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }

  const proj = uiState.payload?.project;
  const hasGitRepo = Boolean(proj?.isGitRepo || proj?.branch || proj?.sourceType === "github");
  const currentBranch = proj?.branch || "main";
  const resolvedBranchStrategy: BranchStrategy = hasGitRepo ? uiState.setup.branchStrategy : "current";
  const resolvedTargetBranch =
    resolvedBranchStrategy === "new"
      ? uiState.setup.newBranchName.trim() || suggestDefaultBranchName(uiState.setup)
      : resolvedBranchStrategy === "existing"
        ? uiState.setup.existingBranch.trim()
        : currentBranch;

  if (hasGitRepo && resolvedBranchStrategy === "new" && /\s/.test(resolvedTargetBranch)) {
    uiState.setup.blockerMessage = "New branch name cannot contain spaces (use hyphens or slashes, e.g. builder-suite/optimize).";
    render();
    document.getElementById("card-git-branch")?.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
  if (hasGitRepo && resolvedBranchStrategy === "existing" && !resolvedTargetBranch) {
    uiState.setup.blockerMessage = "Select or enter an existing Git branch name before confirming.";
    render();
    document.getElementById("card-git-branch")?.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }

  const optGoalsFirstBeforeCall =
    !uiState.setup.featureBuilder &&
    uiState.setup.optimizer &&
    !Boolean(
      uiState.payload?.optimizer?.criteria?.confirmed ||
        uiState.payload?.workflow?.optimizationCriteria?.confirmed
    );

  await runGuardedAction(
    "confirm-workflow",
    async () => {
      try {
        const res = await callServer("bs_confirm_workflow", {
          featureBuilder: uiState.setup.featureBuilder,
          optimizer: uiState.setup.optimizer,
          errorChecker: uiState.setup.errorChecker,
          securityAudit: secEnabled,
          optimizerScope: uiState.setup.optimizerScope,
          errorCheckerScope: uiState.setup.errorCheckerScope,
          errorCheckerMode: uiState.setup.errorCheckerMode,
          errorCheckerMaxRounds: uiState.setup.errorCheckerMaxRounds,
          securityAuditScope: secEnabled ? uiState.setup.securityAuditScope : undefined,
          securityAuditUrl: secEnabled ? uiState.setup.securityAuditUrl.trim() : undefined,
          taskBrief: uiState.setup.taskBrief.trim(),
          customFocusArea: uiState.setup.customFocusArea.trim(),
          branchStrategy: resolvedBranchStrategy,
          targetBranch: resolvedTargetBranch,
          orchestrationMode: uiState.setup.orchestrationMode,
          assessmentDecision: uiState.setup.assessmentDecision,
        });
        if (uiState.setup.assessmentDecision === "fresh") {
          uiState.pinnedCampaignDir = "";
        }
        if (secEnabled) {
          uiState.sec.scope = uiState.setup.securityAuditScope;
          if (uiState.setup.securityAuditUrl.trim()) {
            uiState.sec.liveUrl = uiState.setup.securityAuditUrl.trim();
          }
        }
        if (res) syncDraftsFromPayload(res, true, true);

        const p = uiState.payload!.project;
        const wf = uiState.payload!.workflow;
        const firstStage = wf.order[0];
        const optCriteriaConfirmed = Boolean(
          uiState.payload?.optimizer?.criteria?.confirmed || wf.optimizationCriteria?.confirmed
        );

        // Dedicated Optimizer Step 1 handoff: let user pick Optimization Goals (and Cloud Baselines) BEFORE discovery starts!
        if (firstStage === "optimizer" && !optCriteriaConfirmed) {
          uiState.screen = "optimizer";
          uiState.opt.view = "criteria";
          uiState.opt.freshAssessmentPending = uiState.setup.assessmentDecision === "fresh";
          setFeedbackBanner(
            "royal",
            "Tools Confirmed · Next Step",
            "Pick your Optimization Goals before discovery starts",
            "Choose Speed, Hardware Efficiency, and/or Lower Costs below. If you select Lower Costs, we'll connect your cloud providers next for a real usage baseline."
          );
          showToast("Tools confirmed — pick your Optimization Goals next", "success");
          return true;
        }

        const stepsText = wf.order
          .map((id) => {
            if (id === "feature-builder") return "1. Feature Builder (6-gate adherence & live verification)";
            if (id === "optimizer") {
              const sc = wf.optimizerScope === "entire-app" ? "Entire App" : "Task-Related Area Only";
              if (wf.assessmentDecision === "reuse" && uiState.payload?.optimizer?.has_campaign) {
                return `2. Optimizer (Scope: ${sc} — REUSE existing assessment \`${uiState.payload.optimizer.campaign_dir}\`, skip re-running Phase 00A/00B research and continue from existing targets/baselines)`;
              }
              return `2. Optimizer (Scope: ${sc} — START FRESH assessment in a new campaign directory: mandatory Phase 00A full codebase survey + Phase 00B deep external research via \`record-research\` before \`record-discovery\`)`;
            }
            if (id === "security-audit") {
              const secSc = wf.securityAuditScope || uiState.setup.securityAuditScope || "repo-only";
              const secUrl = (wf.securityAuditUrl || uiState.setup.securityAuditUrl || "").trim();
              const scopeLabel =
                secSc === "repo-and-url"
                  ? `Codebase + Live URL${secUrl ? ` (${secUrl})` : ""}`
                  : secSc === "url-only"
                    ? `Passive Live URL Only${secUrl ? ` (${secUrl})` : ""}`
                    : "Local Codebase Only";
              return `4. Security Audit (Web Apps Only — strictly defensive, non-exploitative 6-phase OWASP 2025 / ASVS 5.0 wrap-around, Scope: ${scopeLabel})`;
            }
            const sc = wf.errorCheckerScope === "entire-app" ? "Entire App" : "Feature / Changed Area Only";
            const ecMaxRounds = wf.errorCheckerMaxRounds ?? uiState.setup.errorCheckerMaxRounds ?? 3;
            const capNote =
              wf.errorCheckerMode === "loop"
                ? `, Max fix rounds cap: ${ecMaxRounds} round${ecMaxRounds === 1 ? "" : "s"} (stop and ask user before exceeding)`
                : "";
            return `3. Error Checker (Scope: ${sc}, Mode: ${wf.errorCheckerMode}${capNote})`;
          })
          .join("\n- ");

        const branchDirective = !hasGitRepo
          ? null
          : wf.branchStrategy === "new"
            ? `- Git Branch: Create and switch to new branch \`${wf.targetBranch || resolvedTargetBranch}\` from \`${wf.currentBranch || currentBranch}\` before editing any files.`
            : wf.branchStrategy === "existing"
              ? `- Git Branch: Switch to existing branch \`${wf.targetBranch || resolvedTargetBranch}\` before editing any files (protect any uncommitted changes first).`
              : `- Git Branch: Stay on current branch \`${wf.currentBranch || currentBranch}\` (do not switch branches).`;

        const orchMode = wf.orchestrationMode || uiState.setup.orchestrationMode || "swarm-teamwork";
        const orchDirective =
          orchMode === "single"
            ? "- Multi-Agent Execution: **Single Agent** (run sequentially in this thread without spawning `/swarm` or `/teamwork`)."
            : orchMode === "swarm"
              ? "- Multi-Agent Execution: **/swarm Only** — explicitly use Antigravity's native `swarm` tool (`swarm(action=\"title\")` + `swarm(action=\"add\")` with `model` omitted and `workspace=\"share\"` for disjoint authors / `inherit` for verifiers)."
              : orchMode === "teamwork"
                ? "- Multi-Agent Execution: **/teamwork Only** — delegate execution via `invoke_subagent(TypeName=\"teamwork\", Model=\"inherit\", Prompt=\"[skip-interview] ...\")` (falling back to native `swarm` if unavailable)."
                : "- Multi-Agent Execution: **/swarm + /teamwork (Default)** — explicitly use Antigravity's native `swarm` tool (parallel shared-board workers, `model` omitted) for live discovery/building/blind QA AND `invoke_subagent(TypeName=\"teamwork\", Model=\"inherit\", Prompt=\"[skip-interview] ...\")` for heavy autonomous campaigns (e.g. Optimizer Stage 3–4 RL loop & complex multi-module builds), keeping zero file collisions and zero autonomous `git commit`.";

        const criteriaLines = wf.tools.optimizer && optCriteriaConfirmed ? buildOptCriteriaPromptLines(uiState.payload!) : [];

        const msg = [
          `Confirmed Builder Suite workflow for **${p.projectName}** (${p.platformLabel}):`,
          p.localPath ? `- Local Folder: \`${p.localPath}\`` : null,
          p.githubUrl ? `- GitHub Repo: ${p.githubUrl}` : null,
          branchDirective,
          orchDirective,
          `- Enabled Pipeline:\n- ${stepsText}`,
          ...criteriaLines,
          wf.taskBrief ? `- Task Brief: ${wf.taskBrief}` : null,
          wf.customFocusArea ? `- Focus Area: ${wf.customFocusArea}` : null,
          `\nPlease begin the first enabled stage now using the Builder Suite skills and stream live progress via \`bs_update_progress\` + \`open_builder_suite\`.`,
        ]
          .filter(Boolean)
          .join("\n");

        const outcome = await sendThreadMessage(msg, "workflow-launch");
        if (outcome === "sent") {
          const firstTool =
            wf.order[0] === "feature-builder"
              ? "1. Feature Builder"
              : wf.order[0] === "optimizer"
                ? "2. Optimizer"
                : wf.order[0] === "security-audit"
                  ? "4. Security Audit"
                  : "3. Error Checker";
          setFeedbackBanner(
            "success",
            "Sent to Gemini ✓",
            `Workflow confirmed — Gemini is starting ${firstTool} now`,
            "Nothing else needed from you right now. Live progress and results will stream into this panel automatically.",
            true
          );
          showToast(`Sent workflow to Antigravity thread — starting ${wf.order[0].replace("-", " ")} ✓`, "success");
          return true;
        }
        return outcome === "deduped";
      } catch (err) {
        uiState.setup.blockerMessage = err instanceof Error ? err.message : String(err);
        showToast(uiState.setup.blockerMessage, "error");
        return false;
      }
    },
    optGoalsFirstBeforeCall
      ? {
          cooldownMs: 2000,
          sendsPrompt: false,
          setGlobalBusy: true,
        }
      : {
          cooldownMs: 15_000,
          alsoCooldownKeys: ["btn-fb-start-thread", "btn-opt-start-discovery", "btn-ec-start-qa", "sec-start-full-audit"],
          sendsPrompt: true,
          setGlobalBusy: true,
        }
  );
}

function bindEvents(): void {
  // Navigation clicks
  document.querySelectorAll<HTMLElement>("[data-nav-screen]").forEach((el) => {
    el.addEventListener("click", () => {
      navigateToScreen(el.dataset.navScreen as TopScreen);
      render();
    });
  });

  // Mobile drawer open/close
  document.getElementById("btn-open-mobile-drawer")?.addEventListener("click", () => {
    uiState.mobileDrawerOpen = true;
    render();
  });
  document.getElementById("btn-close-mobile-drawer")?.addEventListener("click", () => {
    uiState.mobileDrawerOpen = false;
    render();
  });

  // Chrome & refraction toggles
  document.querySelectorAll("[data-toggle-chrome]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.chrome = uiState.chrome === "frost" ? "navy" : "frost";
      render();
    });
  });
  document.querySelectorAll("[data-toggle-refract]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.refract = uiState.refract === "low" ? "off" : "low";
      refractHandle?.setMode(uiState.refract);
      render();
    });
  });

  // Refresh & Demo buttons
  const doRefresh = (actionKey = "refresh-top") =>
    runGuardedAction(
      actionKey,
      async () => {
        try {
          for (const [tok, val] of ecMediaCache.entries()) {
            if (val?.unavailable) ecMediaCache.delete(tok);
          }
          const res = await callServer("bs_get_state", { focusScreen: uiState.screen });
          if (res) syncDraftsFromPayload(res, false);
          if (uiState.screen === "error-checker" && uiState.ec.drawerCauseId) {
            ensureEcMediaLoaded(uiState.ec.drawerCauseId);
          }
          showToast("Refreshed Builder Suite state ✓", "success");
          return true;
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), "error");
          return false;
        }
      },
      { cooldownMs: 1200 }
    );
  document.getElementById("btn-refresh-suite")?.addEventListener("click", () => doRefresh("refresh-top"));
  document.getElementById("btn-mobile-refresh")?.addEventListener("click", () => doRefresh("refresh-top"));
  document.getElementById("btn-launch-refresh")?.addEventListener("click", () => doRefresh("refresh-launch"));

  const openResetConfirmModal = () => {
    uiState.mobileDrawerOpen = false;
    uiState.modal = "confirm-reset";
    uiState.modalError = "";
    render();
  };
  document.getElementById("btn-reset-suite")?.addEventListener("click", openResetConfirmModal);
  document.getElementById("btn-mobile-reset")?.addEventListener("click", openResetConfirmModal);
  document.querySelectorAll<HTMLElement>("[data-reset-suite]").forEach((btn) => {
    btn.addEventListener("click", openResetConfirmModal);
  });

  document.getElementById("btn-copy-launch-prompt")?.addEventListener("click", async () => {
    const p = uiState.payload!;
    const fallback = `Start Builder Suite on ${p.project.projectName} (${p.project.platformLabel}) for ${uiState.screen}.`;
    try {
      await navigator.clipboard.writeText(uiState.lastLaunchPrompt || fallback);
      showToast("Copied launch prompt — paste into any Antigravity chat thread ✓", "success");
    } catch {
      showToast("Could not access clipboard — copy from chat.", "error");
    }
  });

  const doDemo = () =>
    runGuardedAction(
      "load-demo",
      async () => {
        try {
          const res = await callServer("bs_load_demo", {});
          if (res) syncDraftsFromPayload(res, true, true);
          showToast("Loaded anonymized Kestrel Studio (Demo) across all 3 tools ✓", "success");
          return true;
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), "error");
          return false;
        }
      },
      { cooldownMs: 2500, setGlobalBusy: true }
    );
  document.getElementById("btn-top-demo")?.addEventListener("click", doDemo);
  document.getElementById("btn-load-suite-demo")?.addEventListener("click", doDemo);
  document.getElementById("btn-dismiss-blocker")?.addEventListener("click", () => {
    uiState.setup.blockerMessage = "";
    render();
  });
  document.getElementById("btn-dismiss-feedback")?.addEventListener("click", () => {
    uiState.feedbackBanner = null;
    render();
  });

  // ── SCREEN 1 EVENTS ───────────────────────────────────────────────────────
  document.getElementById("details-project-source")?.addEventListener("toggle", (e) => {
    uiState.setup.sourceExpanded = (e.target as HTMLDetailsElement).open;
  });
  document.getElementById("details-target-platform")?.addEventListener("toggle", (e) => {
    uiState.setup.platformExpanded = (e.target as HTMLDetailsElement).open;
  });

  document.querySelectorAll<HTMLElement>("[data-source-tab]").forEach((el) => {
    el.addEventListener("click", () => {
      uiState.setup.sourceTab = el.dataset.sourceTab as "folder" | "github";
      uiState.setup.sourceExpanded = true;
      uiState.setup.blockerMessage = "";
      setFeedbackBanner(
        "royal",
        "Source Switched",
        uiState.setup.sourceTab === "github" ? "Using GitHub Repository source" : "Using Local Project Folder source",
        uiState.setup.sourceTab === "github"
          ? "Paste a GitHub URL or owner/repo below and click 'Detect Repo', then confirm."
          : "Pick or enter a local folder path below and click 'Detect Folder', then confirm."
      );
      showToast(uiState.setup.sourceTab === "github" ? "Switched to GitHub Repository source" : "Switched to Local Folder source", "default");
      render();
    });
  });

  document.getElementById("bs-folder-input")?.addEventListener("input", (e) => {
    uiState.setup.folderInput = (e.target as HTMLInputElement).value;
  });
  document.getElementById("bs-github-input")?.addEventListener("input", (e) => {
    uiState.setup.githubInput = (e.target as HTMLInputElement).value;
  });
  document.getElementById("bs-project-name")?.addEventListener("input", (e) => {
    uiState.setup.projectName = (e.target as HTMLInputElement).value;
  });

  document.getElementById("btn-pick-folder")?.addEventListener("click", () =>
    runGuardedAction("pick-folder", async () => {
      uiState.setup.pickingFolder = true;
      uiState.setup.blockerMessage = "";
      render();
      try {
        const res = await callServer("bs_pick_folder", {});
        if (res?.cancelled) {
          showToast("Folder selection cancelled.");
        } else if (res?.unsupported) {
          uiState.setup.blockerMessage = res.reason || "Paste your project folder path below.";
        } else if (res?.project) {
          syncDraftsFromPayload(res, false, true);
          setFeedbackBanner(
            "success",
            "Folder Detected ✓",
            `Identified ${res.project.projectName} (${res.project.platformLabel})`,
            "Verify the selected platform card below, then click 'Confirm Project & Platform →' to move to Step 2."
          );
          showToast(`Detected ${res.project.projectName} (${res.project.platformLabel})`, "success");
        }
        return true;
      } catch (err) {
        uiState.setup.blockerMessage = err instanceof Error ? err.message : String(err);
        return false;
      } finally {
        uiState.setup.pickingFolder = false;
      }
    })
  );

  const scanFolder = (folderPath: string) => {
    if (!folderPath.trim()) {
      uiState.setup.blockerMessage = "Enter or pick a local folder path first.";
      render();
      return;
    }
    return runGuardedAction("scan-folder", async () => {
      uiState.setup.detecting = true;
      uiState.setup.blockerMessage = "";
      render();
      try {
        const res = await callServer("bs_detect_project", { folderPath: folderPath.trim() });
        if (res) {
          syncDraftsFromPayload(res, false, true);
          setFeedbackBanner(
            "success",
            "Folder Detected ✓",
            `Identified ${res.project.projectName} (${res.project.platformLabel})`,
            "Verify the selected platform card below, then click 'Confirm Project & Platform →' to move to Step 2."
          );
          showToast(`Detected ${res.project.projectName} (${res.project.platformLabel})`, "success");
        }
        return true;
      } catch (err) {
        uiState.setup.blockerMessage = err instanceof Error ? err.message : String(err);
        return false;
      } finally {
        uiState.setup.detecting = false;
      }
    });
  };
  document.getElementById("btn-scan-folder")?.addEventListener("click", () => scanFolder(uiState.setup.folderInput));
  document.querySelectorAll<HTMLElement>("[data-quick-folder]").forEach((btn) => {
    btn.addEventListener("click", () => scanFolder(btn.dataset.quickFolder || ""));
  });

  document.getElementById("btn-scan-github")?.addEventListener("click", () => {
    const gh = uiState.setup.githubInput.trim();
    if (!gh) {
      uiState.setup.blockerMessage = "Paste a GitHub repository URL or owner/repo first.";
      render();
      return;
    }
    return runGuardedAction("scan-github", async () => {
      uiState.setup.detecting = true;
      uiState.setup.blockerMessage = "";
      render();
      try {
        const res = await callServer("bs_detect_project", { githubUrl: gh });
        if (res) {
          syncDraftsFromPayload(res, false, true);
          setFeedbackBanner(
            "success",
            "GitHub Repo Detected ✓",
            `Identified ${res.project.projectName} (${res.project.platformLabel})`,
            "Verify the selected platform card below, then click 'Confirm Project & Platform →' to move to Step 2."
          );
          showToast(`Detected ${res.project.projectName} (${res.project.platformLabel})`, "success");
        }
        return true;
      } catch (err) {
        uiState.setup.blockerMessage = err instanceof Error ? err.message : String(err);
        return false;
      } finally {
        uiState.setup.detecting = false;
      }
    });
  });

  document.querySelectorAll<HTMLElement>("[data-select-platform]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.setup.platform = btn.dataset.selectPlatform as PlatformId;
      if (uiState.setup.platform !== "web") {
        uiState.setup.securityAudit = false;
      }
      uiState.setup.platformExpanded = true;
      const platLabel = uiState.payload?.platforms.find((x) => x.id === uiState.setup.platform)?.label || uiState.setup.platform;
      setFeedbackBanner(
        "success",
        "Choice Recorded ✓",
        `Target platform set to ${platLabel}`,
        "Next step: click 'Confirm Project & Platform →' below to continue to Step 2 (Tools & Scope)."
      );
      showToast(`Platform set to ${platLabel} ✓`, "success");
      render();
    });
  });

  document.getElementById("btn-confirm-project")?.addEventListener("click", handleConfirmProject);

  // ── SCREEN 2 EVENTS ───────────────────────────────────────────────────────
  const syncAutoBranchDefault = (wasReadOnly: boolean) => {
    const isReadOnly = isReadOnlyWorkflowDraft(uiState.setup);
    if (wasReadOnly !== isReadOnly) {
      uiState.setup.branchTouched = false;
    }
    if (!uiState.setup.branchTouched) {
      uiState.setup.branchStrategy = isReadOnly ? "current" : "new";
      uiState.setup.newBranchName = suggestDefaultBranchName(uiState.setup);
    }
  };

  document.querySelectorAll<HTMLElement>("[data-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const wasReadOnly = isReadOnlyWorkflowDraft(uiState.setup);
      const preset = btn.dataset.preset;
      if (preset === "all-web") {
        uiState.setup.featureBuilder = true;
        uiState.setup.optimizer = true;
        uiState.setup.errorChecker = true;
        uiState.setup.securityAudit = uiState.payload?.project?.platform === "web";
        uiState.setup.optimizerScope = "task-area";
        uiState.setup.errorCheckerScope = "task-area";
      } else if (preset === "only-sec") {
        uiState.setup.featureBuilder = false;
        uiState.setup.optimizer = false;
        uiState.setup.errorChecker = false;
        uiState.setup.securityAudit = uiState.payload?.project?.platform === "web";
      } else if (preset === "all") {
        uiState.setup.featureBuilder = true;
        uiState.setup.optimizer = true;
        uiState.setup.errorChecker = true;
        uiState.setup.securityAudit = false;
        uiState.setup.optimizerScope = "task-area";
        uiState.setup.errorCheckerScope = "task-area";
      } else if (preset === "build-qa") {
        uiState.setup.featureBuilder = true;
        uiState.setup.optimizer = false;
        uiState.setup.errorChecker = true;
        uiState.setup.securityAudit = false;
        uiState.setup.errorCheckerScope = "task-area";
      } else if (preset === "opt-qa") {
        uiState.setup.featureBuilder = false;
        uiState.setup.optimizer = true;
        uiState.setup.errorChecker = true;
        uiState.setup.securityAudit = false;
        uiState.setup.optimizerScope = "entire-app";
        uiState.setup.errorCheckerScope = "task-area";
      } else if (preset === "only-fb") {
        uiState.setup.featureBuilder = true;
        uiState.setup.optimizer = false;
        uiState.setup.errorChecker = false;
        uiState.setup.securityAudit = false;
      } else if (preset === "only-opt") {
        uiState.setup.featureBuilder = false;
        uiState.setup.optimizer = true;
        uiState.setup.errorChecker = false;
        uiState.setup.securityAudit = false;
        uiState.setup.optimizerScope = "entire-app";
      } else if (preset === "only-ec") {
        uiState.setup.featureBuilder = false;
        uiState.setup.optimizer = false;
        uiState.setup.errorChecker = true;
        uiState.setup.securityAudit = false;
        uiState.setup.errorCheckerScope = "entire-app";
      }
      uiState.setup.blockerMessage = "";
      syncAutoBranchDefault(wasReadOnly);
      const presetName = (btn.textContent || preset || "").replace(/^✓\s*/, "").trim();
      setFeedbackBanner(
        "success",
        "Preset Selected ✓",
        `Workflow preset applied: ${presetName}`,
        "Review your enabled tool cards, Git branch choice, and pipeline preview below, then click 'Confirm Tools & Begin Workflow →' to launch."
      );
      showToast(`Preset applied: ${presetName} ✓`, "success");
      render();
    });
  });

  document.getElementById("chk-tool-fb")?.addEventListener("change", (e) => {
    const wasReadOnly = isReadOnlyWorkflowDraft(uiState.setup);
    uiState.setup.featureBuilder = (e.target as HTMLInputElement).checked;
    uiState.setup.blockerMessage = "";
    syncAutoBranchDefault(wasReadOnly);
    setFeedbackBanner(
      "success",
      "Tool Updated ✓",
      `1. Feature Builder is now ${uiState.setup.featureBuilder ? "Enabled" : "Off"}`,
      "Your Execution Pipeline Preview below has updated. Click 'Confirm Tools & Begin Workflow →' when ready."
    );
    render();
  });
  document.getElementById("chk-tool-opt")?.addEventListener("change", (e) => {
    const wasReadOnly = isReadOnlyWorkflowDraft(uiState.setup);
    uiState.setup.optimizer = (e.target as HTMLInputElement).checked;
    if (!uiState.setup.featureBuilder) uiState.setup.optimizerScope = "entire-app";
    uiState.setup.blockerMessage = "";
    syncAutoBranchDefault(wasReadOnly);
    setFeedbackBanner(
      "success",
      "Tool Updated ✓",
      `2. Optimizer is now ${uiState.setup.optimizer ? "Enabled" : "Off"}`,
      "Your Execution Pipeline Preview below has updated. Click 'Confirm Tools & Begin Workflow →' when ready."
    );
    render();
  });
  document.getElementById("chk-tool-ec")?.addEventListener("change", (e) => {
    const wasReadOnly = isReadOnlyWorkflowDraft(uiState.setup);
    uiState.setup.errorChecker = (e.target as HTMLInputElement).checked;
    if (!uiState.setup.featureBuilder && !uiState.setup.optimizer) uiState.setup.errorCheckerScope = "entire-app";
    uiState.setup.blockerMessage = "";
    syncAutoBranchDefault(wasReadOnly);
    setFeedbackBanner(
      "success",
      "Tool Updated ✓",
      `3. Error Checker is now ${uiState.setup.errorChecker ? "Enabled" : "Off"}`,
      "Your Execution Pipeline Preview below has updated. Click 'Confirm Tools & Begin Workflow →' when ready."
    );
    render();
  });

  document.getElementById("chk-tool-sec")?.addEventListener("change", (e) => {
    if (uiState.payload?.project?.platform !== "web") return;
    const wasReadOnly = isReadOnlyWorkflowDraft(uiState.setup);
    uiState.setup.securityAudit = (e.target as HTMLInputElement).checked;
    uiState.setup.blockerMessage = "";
    syncAutoBranchDefault(wasReadOnly);
    setFeedbackBanner(
      "success",
      "Tool Updated ✓",
      `4. Security Audit is now ${uiState.setup.securityAudit ? "Enabled" : "Off"}`,
      "Your Execution Pipeline Preview below has updated. Click 'Confirm Tools & Begin Workflow →' when ready."
    );
    render();
  });

  document.querySelectorAll<HTMLElement>("[data-setup-sec-scope]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sc = btn.dataset.setupSecScope as SecScopeMode;
      if (sc !== "repo-only" && sc !== "repo-and-url" && sc !== "url-only") return;
      uiState.setup.securityAuditScope = sc;
      if (!uiState.sec.configDirty) uiState.sec.scope = sc;
      const scopeName =
        sc === "repo-and-url" ? "Codebase + Live URL" : sc === "url-only" ? "Live URL Only" : "Codebase Only";
      setFeedbackBanner(
        "success",
        "Security Scope Updated ✓",
        `4. Security Audit scope set to ${scopeName}`,
        "Pipeline preview updated below. Click 'Confirm Tools & Begin Workflow →' when ready."
      );
      render();
    });
  });

  document.getElementById("bs-setup-sec-url")?.addEventListener("input", (e) => {
    uiState.setup.securityAuditUrl = (e.target as HTMLInputElement).value;
    if (!uiState.sec.configDirty) uiState.sec.liveUrl = uiState.setup.securityAuditUrl;
  });

  document.querySelectorAll<HTMLElement>("[data-opt-scope]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.setup.optimizerScope = btn.dataset.optScope as "task-area" | "entire-app";
      setFeedbackBanner(
        "success",
        "Scope Updated ✓",
        `Optimizer scope set to ${uiState.setup.optimizerScope === "entire-app" ? "Entire App" : "Task-Related Area Only"}`,
        "Pipeline preview updated below. Click 'Confirm Tools & Begin Workflow →' when ready."
      );
      render();
    });
  });
  document.querySelectorAll<HTMLElement>("[data-ec-scope]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.setup.errorCheckerScope = btn.dataset.ecScope as "task-area" | "entire-app";
      setFeedbackBanner(
        "success",
        "Scope Updated ✓",
        `Error Checker scope set to ${uiState.setup.errorCheckerScope === "entire-app" ? "Entire App" : "Affected Area Only"}`,
        "Pipeline preview updated below. Click 'Confirm Tools & Begin Workflow →' when ready."
      );
      render();
    });
  });
  document.querySelectorAll<HTMLElement>("[data-ec-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const wasReadOnly = isReadOnlyWorkflowDraft(uiState.setup);
      uiState.setup.errorCheckerMode = btn.dataset.ecMode as "loop" | "check" | "baseline";
      syncAutoBranchDefault(wasReadOnly);
      const modeName =
        uiState.setup.errorCheckerMode === "loop"
          ? "QA + Guarded Fix Loop"
          : uiState.setup.errorCheckerMode === "check"
            ? "Check Only (Read-Only Report)"
            : "Baseline Setup";
      setFeedbackBanner(
        "success",
        "Mode Updated ✓",
        `Error Checker mode set to ${modeName}`,
        "Click 'Confirm Tools & Begin Workflow →' below whenever you're ready to start."
      );
      render();
    });
  });

  document.querySelectorAll<HTMLElement>("[data-ec-max-rounds]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const parsed = Number(btn.dataset.ecMaxRounds || 3);
      const cap = Number.isFinite(parsed) && parsed >= 1 && parsed <= 10 ? Math.round(parsed) : 3;
      uiState.setup.errorCheckerMaxRounds = cap;
      setFeedbackBanner(
        "success",
        "Max Fix Rounds Set ✓",
        `Error Checker cap set to ${cap} fix round${cap === 1 ? "" : "s"}`,
        `Error Checker will stop automatically after ${cap} fix round${cap === 1 ? "" : "s"} and check in with you before running more.`
      );
      render();
    });
  });

  document.querySelectorAll<HTMLElement>("[data-branch-strategy]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const strat = btn.dataset.branchStrategy as BranchStrategy;
      uiState.setup.branchStrategy = strat;
      uiState.setup.branchTouched = true;
      uiState.setup.blockerMessage = "";
      if (strat === "new" && !uiState.setup.newBranchName.trim()) {
        uiState.setup.newBranchName = suggestDefaultBranchName(uiState.setup);
      }
      const cur = uiState.payload?.project.branch || "main";
      if (strat === "existing" && !uiState.setup.existingBranch.trim()) {
        const others = (uiState.payload?.project.gitBranches || []).filter((b) => b && b !== cur);
        uiState.setup.existingBranch = others[0] || cur;
      }
      const desc =
        strat === "new"
          ? `Create new branch (${uiState.setup.newBranchName || suggestDefaultBranchName(uiState.setup)})`
          : strat === "existing"
            ? `Switch to branch ${uiState.setup.existingBranch || cur}`
            : `Work on current branch (${cur})`;
      setFeedbackBanner(
        "success",
        "Git Branch Set ✓",
        desc,
        "Your pipeline preview below has updated. Click 'Confirm Tools & Begin Workflow →' when ready."
      );
      render();
    });
  });

  document.getElementById("bs-new-branch-name")?.addEventListener("input", (e) => {
    uiState.setup.newBranchName = (e.target as HTMLInputElement).value;
    uiState.setup.branchTouched = true;
  });
  document.getElementById("bs-existing-branch")?.addEventListener("change", (e) => {
    uiState.setup.existingBranch = (e.target as HTMLSelectElement | HTMLInputElement).value;
    uiState.setup.branchTouched = true;
    render();
  });
  document.getElementById("bs-existing-branch")?.addEventListener("input", (e) => {
    if ((e.target as HTMLElement).tagName === "INPUT") {
      uiState.setup.existingBranch = (e.target as HTMLInputElement).value;
      uiState.setup.branchTouched = true;
    }
  });

  document.querySelectorAll<HTMLElement>("[data-orch-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.orchMode as OrchestrationMode;
      uiState.setup.orchestrationMode = mode;
      const modeLabel =
        mode === "swarm-teamwork"
          ? "/swarm + /teamwork (Default)"
          : mode === "swarm"
            ? "/swarm Only"
            : mode === "teamwork"
              ? "/teamwork Only"
              : "Single Agent";
      setFeedbackBanner(
        "success",
        "Execution Engine Updated ✓",
        `Multi-agent execution set to ${modeLabel}`,
        "Pipeline preview updated below. Click 'Confirm Tools & Begin Workflow →' when ready."
      );
      render();
    });
  });

  document.getElementById("bs-task-brief")?.addEventListener("input", (e) => {
    uiState.setup.taskBrief = (e.target as HTMLTextAreaElement).value;
  });
  document.getElementById("bs-custom-focus-opt")?.addEventListener("input", (e) => {
    uiState.setup.customFocusArea = (e.target as HTMLInputElement).value;
  });
  document.getElementById("bs-custom-focus-ec")?.addEventListener("input", (e) => {
    uiState.setup.customFocusArea = (e.target as HTMLInputElement).value;
  });

  document.getElementById("btn-confirm-workflow")?.addEventListener("click", handleConfirmWorkflow);
  document.getElementById("dock-confirm-workflow")?.addEventListener("click", handleConfirmWorkflow);

  // Cross-tool Handoff CTA
  document.querySelectorAll<HTMLElement>("[data-handoff-next]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.handoffNext as TopScreen;
      const pCur = uiState.payload!;
      if (next === "optimizer" && !pCur.optimizer?.criteria?.confirmed) {
        navigateToScreen("optimizer");
        uiState.opt.view = "criteria";
        setFeedbackBanner(
          "royal",
          "Next Stage · 2. Optimizer",
          "Pick your Optimization Goals before discovery starts",
          "Select Speed, Hardware Efficiency, and/or Lower Costs below so Optimizer benchmarks the exact outcomes you care about."
        );
        showToast("Pick your Optimization Goals next", "success");
        render();
        return;
      }
      const targetStartKey =
        next === "optimizer"
          ? "btn-opt-start-discovery"
          : next === "security-audit"
            ? "sec-start-full-audit"
            : "btn-ec-start-qa";
      return runGuardedAction(
        `handoff:${next}`,
        async () => {
          const p = uiState.payload!;
          navigateToScreen(next);
          const label =
            next === "optimizer"
              ? "2. Optimizer"
              : next === "security-audit"
                ? "4. Security Audit"
                : "3. Error Checker";
          const scope =
            next === "optimizer"
              ? p.workflow.optimizerScope === "entire-app"
                ? "Entire App"
                : "Task-Related Area Only"
              : next === "security-audit"
                ? p.workflow.securityAuditScope === "repo-and-url"
                  ? "Codebase + Live URL"
                  : p.workflow.securityAuditScope === "url-only"
                    ? "Passive Live URL Only"
                    : "Local Codebase Only"
                : p.workflow.errorCheckerScope === "entire-app"
                  ? "Entire App"
                  : "Feature / Changed Area Only";
          const files = p.handoff.touchedFiles.length ? ` Touched files: ${p.handoff.touchedFiles.join(", ")}.` : "";
          const ecMaxRounds = p.workflow.errorCheckerMaxRounds ?? uiState.setup.errorCheckerMaxRounds ?? 3;
          const ecCapNote =
            next === "error-checker" && p.workflow.errorCheckerMode === "loop"
              ? ` Max fix rounds cap: ${ecMaxRounds} round${ecMaxRounds === 1 ? "" : "s"} (stop and ask user before exceeding).`
              : "";
          const criteriaLines = next === "optimizer" ? buildOptCriteriaPromptLines(p) : [];
          const criteriaBlock = criteriaLines.length ? `\n${criteriaLines.join("\n")}` : "";
          const outcome = await sendThreadMessage(
            `Proceed to **${label}** on **${p.project.projectName}** (${p.project.platformLabel}) with scope: **${scope}**.${ecCapNote}${files}${criteriaBlock}`
          );
          if (outcome === "sent") {
            setFeedbackBanner(
              "success",
              "Handoff Sent ✓",
              `Handed off to ${label} (${scope})`,
              "Gemini received your handoff and is starting the next stage now. This panel updates automatically.",
              true
            );
            showToast(`Sent handoff to ${label} ✓`, "success");
          }
          return outcome === "sent" || outcome === "deduped";
        },
        { cooldownMs: 15_000, alsoCooldownKeys: [targetStartKey], sendsPrompt: true }
      );
    });
  });

  // ── FEATURE BUILDER EVENTS ────────────────────────────────────────────────
  document.querySelectorAll<HTMLElement>("[data-fb-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.fb.view = btn.dataset.fbView as FbView;
      render();
    });
  });
  document.getElementById("fb-search")?.addEventListener("input", (e) => {
    uiState.fb.search = (e.target as HTMLInputElement).value;
    render();
  });
  document.getElementById("fb-priority-filter")?.addEventListener("change", (e) => {
    uiState.fb.priority = (e.target as HTMLSelectElement).value;
    render();
  });
  document.getElementById("fb-open-only")?.addEventListener("change", (e) => {
    uiState.fb.openOnly = (e.target as HTMLInputElement).checked;
    render();
  });
  document.getElementById("fb-contract-switch")?.addEventListener("change", async (e) => {
    const id = (e.target as HTMLSelectElement).value;
    try {
      const res = await callServer("fb_switch_contract", { contractId: id });
      if (res) syncDraftsFromPayload(res, false);
      render();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), "error");
    }
  });
  document.querySelectorAll<HTMLElement>("[data-fb-open-req]").forEach((card) => {
    card.addEventListener("click", () => {
      uiState.fb.drawerReqId = card.dataset.fbOpenReq || null;
      uiState.fb.drawerTab = "thread";
      if (uiState.fb.drawerReqId) ensureFbScreenshotsLoaded(uiState.fb.drawerReqId);
      render();
    });
  });
  document.getElementById("btn-fb-close-drawer")?.addEventListener("click", () => {
    uiState.fb.drawerReqId = null;
    render();
  });
  document.getElementById("fb-drawer-backdrop")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) {
      uiState.fb.drawerReqId = null;
      render();
    }
  });
  document.querySelectorAll<HTMLElement>("[data-fb-dtab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.fb.drawerTab = btn.dataset.fbDtab as "thread" | "diff" | "history";
      if (uiState.fb.drawerReqId && uiState.fb.drawerTab === "diff") {
        ensureFbScreenshotsLoaded(uiState.fb.drawerReqId);
      }
      render();
    });
  });
  document.getElementById("fb-drawer-note-input")?.addEventListener("input", (e) => {
    uiState.fb.composerDraft = (e.target as HTMLInputElement).value;
    if (uiState.fb.drawerReqId) clearActionCooldown(`fb-send-note:${uiState.fb.drawerReqId}`);
  });
  document.getElementById("btn-fb-send-note")?.addEventListener("click", (e) => {
    const reqId = (e.currentTarget as HTMLElement).dataset.reqId || "";
    const note = uiState.fb.composerDraft.trim();
    if (!note) return;
    return runGuardedAction(
      `fb-send-note:${reqId}`,
      async () => {
        // Clear draft synchronously before awaiting so double-click can never duplicate the same note
        uiState.fb.composerDraft = "";
        try {
          const res = await callServer("fb_add_note", {
            contractId: uiState.payload?.featureBuilder?.activeContractId,
            id: reqId,
            note,
            author: "user",
          });
          if (res) syncDraftsFromPayload(res, false);
          const outcome = await sendThreadMessage(`[Feature Builder · ${reqId}] ${note}`);
          if (outcome === "sent") {
            setFeedbackBanner(
              "success",
              "Note Sent to Gemini ✓",
              `Added note on ${reqId} and notified your thread`,
              "Gemini has your note and will incorporate it into the active Feature Builder work."
            );
            showToast(`Sent note for ${reqId} to thread ✓`, "success");
          }
          return true;
        } catch (err) {
          uiState.fb.composerDraft = note;
          showToast(err instanceof Error ? err.message : String(err), "error");
          return false;
        }
      },
      { cooldownMs: 5000, sendsPrompt: uiState.canMessage }
    );
  });
  document.getElementById("btn-fb-work-thread")?.addEventListener("click", (e) => {
    const reqId = (e.currentTarget as HTMLElement).dataset.reqId || "";
    return runGuardedAction(
      `fb-work-thread:${reqId}`,
      async () => {
        const outcome = await sendThreadMessage(`Please work on and live-verify Feature Builder requirement **${reqId}** next.`);
        if (outcome === "sent") {
          setFeedbackBanner(
            "success",
            "Sent to Gemini ✓",
            `Asked Gemini to implement & live-verify ${reqId}`,
            "Gemini is working on this requirement now — watch the Kanban board update automatically.",
            true
          );
          showToast(`Sent ${reqId} directive to thread ✓`, "success");
        }
        return outcome === "sent" || outcome === "deduped";
      },
      { cooldownMs: 15_000, sendsPrompt: true }
    );
  });
  document.getElementById("fb-align-feedback")?.addEventListener("input", (e) => {
    uiState.fb.alignFeedbackDraft = (e.target as HTMLInputElement).value;
    clearActionCooldown("fb-approve-align");
  });
  document.getElementById("btn-fb-approve-align")?.addEventListener("click", () => {
    const fb = uiState.fb.alignFeedbackDraft.trim() || "Approved alignment — proceed to implementation.";
    return runGuardedAction(
      "fb-approve-align",
      async () => {
        uiState.fb.alignFeedbackDraft = "";
        try {
          const res = await callServer("fb_set_alignment", {
            contractId: uiState.payload?.featureBuilder?.activeContractId,
            status: "approved",
            userFeedback: fb,
            actor: "user",
          });
          if (res) syncDraftsFromPayload(res, false);
          const outcome = await sendThreadMessage(`[Feature Builder · Alignment Gate G2 Approved] ${fb}`);
          if (outcome === "sent") {
            setFeedbackBanner(
              "success",
              "Alignment Approved ✓",
              "Gate G2 approved — Gemini is starting implementation now",
              "Nothing needed right now. Gemini will build and live-verify each requirement and update this board automatically.",
              true
            );
            showToast("Approved Alignment Gate G2 & notified thread ✓", "success");
          }
          return true;
        } catch (err) {
          uiState.fb.alignFeedbackDraft = fb;
          showToast(err instanceof Error ? err.message : String(err), "error");
          return false;
        }
      },
      { cooldownMs: 15_000, sendsPrompt: true }
    );
  });
  document.getElementById("btn-fb-start-thread")?.addEventListener("click", () =>
    runGuardedAction(
      "btn-fb-start-thread",
      async () => {
        const p = uiState.payload!;
        const upd = await callServer("bs_update_progress", {
          tool: "feature-builder",
          kind: "launching",
          title: `Starting 1. Feature Builder on ${p.project.projectName}…`,
          step: "Sent Feature Builder start directive to your Antigravity thread…",
          percent: 15,
        }).catch(() => null);
        if (upd) syncDraftsFromPayload(upd, false);
        const orchMode = p.workflow.orchestrationMode || uiState.setup.orchestrationMode || "swarm-teamwork";
        const orchSuffix =
          orchMode === "single"
            ? ""
            : orchMode === "swarm"
              ? " Use native `/swarm` (`swarm` tool, `model` omitted) by default."
              : orchMode === "teamwork"
                ? " Delegate via `/teamwork` (`invoke_subagent(TypeName=\"teamwork\", Model=\"inherit\", Prompt=\"[skip-interview] ...\")`)."
                : " Use native `/swarm` (`swarm` tool, `model` omitted) + `/teamwork` (`[skip-interview]`, `Model=\"inherit\"`) by default.";
        const outcome = await sendThreadMessage(
          `Start **1. Feature Builder** on **${p.project.projectName}** (${p.project.platformLabel}): capture Phase 1 baseline, register atomic requirements, and keep the Side Pane updated.${orchSuffix}`,
          "workflow-launch"
        );
        if (outcome === "sent") {
          setFeedbackBanner(
            "success",
            "Sent to Gemini ✓",
            "Started 1. Feature Builder in your chat thread",
            "Gemini is capturing your baseline and breaking requirements into atomic checks. Updates stream here automatically.",
            true
          );
          showToast("Sent Feature Builder prompt to Antigravity thread ✓", "success");
        }
        return outcome === "sent" || outcome === "deduped";
      },
      { cooldownMs: 15_000, sendsPrompt: true }
    )
  );
  document.getElementById("btn-fb-audit-thread")?.addEventListener("click", () =>
    runGuardedAction(
      "fb-audit-thread",
      async () => {
        const outcome = await sendThreadMessage(
          "Run the Feature Builder 6-gate audit (`fb_evaluate_gate`) and confirm all requirements and regression checks pass."
        );
        if (outcome === "sent") {
          setFeedbackBanner(
            "success",
            "Audit Requested ✓",
            "Asked Gemini to run the 6-Gate Feature Builder Audit",
            "Gemini is evaluating G1–G6 and will refresh this view once all gates are verified.",
            true
          );
          showToast("Sent 6-gate audit request to thread ✓", "success");
        }
        return outcome === "sent" || outcome === "deduped";
      },
      { cooldownMs: 15_000, sendsPrompt: true }
    )
  );
  document.getElementById("btn-fb-copy-md")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(uiState.payload?.featureBuilder?.markdown || "");
      showToast("Copied PM Sign-Off Markdown!", "success");
    } catch {
      showToast("Select and copy the markdown text above.", "default");
    }
  });
  document.getElementById("btn-fb-new-contract")?.addEventListener("click", () => {
    uiState.modal = "new-contract";
    uiState.modalError = "";
    render();
  });
  document.getElementById("btn-fb-add-req")?.addEventListener("click", () => {
    uiState.modal = "new-req";
    uiState.modalError = "";
    render();
  });

  // Modals
  const closeModal = () => {
    uiState.modal = null;
    uiState.modalError = "";
    render();
  };
  document.getElementById("btn-close-modal")?.addEventListener("click", closeModal);
  document.getElementById("btn-cancel-modal")?.addEventListener("click", closeModal);
  document.getElementById("modal-backdrop")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) closeModal();
  });
  document.getElementById("btn-confirm-reset-suite")?.addEventListener("click", () =>
    runGuardedAction(
      "confirm-reset-suite",
      async () => {
        const projectPath = uiState.pinnedProjectPath || uiState.payload?.project.localPath || undefined;
        let serverPayload: SuitePayload | null = null;
        if (uiState.canServerTools) {
          try {
            const res = await callServer("bs_reset_session", projectPath ? { projectPath } : {});
            if (res && typeof res === "object") {
              serverPayload = res as SuitePayload;
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            uiState.modalError = msg || "Could not restart Builder Suite session.";
            showToast(uiState.modalError, "error");
            return false;
          }
        }

        // Invalidate any in-flight background poll so stale responses cannot overwrite Screen 1
        projectPinEpoch++;
        uiState.modal = null;
        uiState.modalError = "";
        uiState.mobileDrawerOpen = false;
        uiState.feedbackBanner = null;
        uiState.lastLaunchPrompt = "";
        uiState.lastSentNote = "";
        uiState.fb.drawerReqId = null;
        uiState.fb.composerDraft = "";
        uiState.fb.alignFeedbackDraft = "";
        uiState.ec.drawerCauseId = null;
        uiState.sec.drawerFingerprint = null;
        uiState.sec.configDirty = false;
        uiState.sec.errorMessage = "";
        uiState.sec.scanning = false;
        uiState.sec.allowLocalDev = false;
        uiState.opt.steeringDraft = "";
        uiState.opt.criteriaDirty = false;
        uiState.opt.cloudDirty = false;
        uiState.opt.scopeDirtyForRerun = false;
        uiState.opt.freshAssessmentPending = false;
        uiState.setup.blockerMessage = "";
        uiState.setup.branchTouched = false;
        uiState.setup.sourceExpanded = null;
        uiState.setup.platformExpanded = null;
        uiState.setup.taskBrief = "";
        uiState.setup.customFocusArea = "";
        recentSentPrompts.clear();
        recentSentGroups.clear();
        actionCooldownUntil.clear();

        if (serverPayload) {
          syncDraftsFromPayload(serverPayload, true, true);
        } else if (!uiState.canServerTools && uiState.payload) {
          uiState.payload = {
            ...uiState.payload,
            project: {
              ...uiState.payload.project,
              confirmed: false,
              confirmedAt: null,
            },
            workflow: {
              ...uiState.payload.workflow,
              confirmed: false,
              confirmedAt: null,
              taskBrief: "",
              customFocusArea: "",
              stageStatus: {},
            },
            activity: null,
            lastCompletedActivity: null,
            agentNote: null,
            focusScreen: "setup-project",
          };
          lastPollFingerprint = computePayloadFingerprint(uiState.payload);
        }

        uiState.screen = "setup-project";
        showToast("Restarted Builder Suite from Screen 1 ✓", "success");
        return true;
      },
      { cooldownMs: 1200, setGlobalBusy: true }
    )
  );
  document.getElementById("btn-submit-new-contract")?.addEventListener("click", () => {
    const title = (document.getElementById("m-contract-title") as HTMLInputElement)?.value.trim();
    const target = (document.getElementById("m-contract-target") as HTMLInputElement)?.value.trim();
    if (!title || !target) {
      uiState.modalError = "Both Title and Target are required.";
      render();
      return;
    }
    return runGuardedAction("submit-new-contract", async () => {
      try {
        const res = await callServer("fb_init_contract", { title, target });
        uiState.modal = null;
        if (res) syncDraftsFromPayload(res, false);
        showToast(`Created contract "${title}" ✓`, "success");
        return true;
      } catch (err) {
        uiState.modalError = err instanceof Error ? err.message : String(err);
        return false;
      }
    });
  });
  document.getElementById("btn-submit-new-req")?.addEventListener("click", () => {
    const title = (document.getElementById("m-req-title") as HTMLInputElement)?.value.trim();
    const quote = (document.getElementById("m-req-quote") as HTMLTextAreaElement)?.value.trim();
    const criteria = (document.getElementById("m-req-criteria") as HTMLInputElement)?.value.trim();
    const verify = (document.getElementById("m-req-verify") as HTMLInputElement)?.value.trim();
    const priority = (document.getElementById("m-req-priority") as HTMLSelectElement)?.value || "high";
    const category = (document.getElementById("m-req-category") as HTMLInputElement)?.value.trim() || "Feature";
    if (!quote || !criteria || !verify) {
      uiState.modalError = "Quote, Pass Criteria, and Verification Method are required.";
      render();
      return;
    }
    return runGuardedAction("submit-new-req", async () => {
      try {
        const res = await callServer("fb_add_requirement", {
          contractId: uiState.payload?.featureBuilder?.activeContractId,
          title: title || undefined,
          quote,
          criteria,
          verify,
          priority,
          category,
          actor: "user",
        });
        uiState.modal = null;
        if (res) syncDraftsFromPayload(res, false);
        showToast("Added requirement to Feature Builder ✓", "success");
        return true;
      } catch (err) {
        uiState.modalError = err instanceof Error ? err.message : String(err);
        return false;
      }
    });
  });

  document.querySelectorAll<HTMLElement>("[data-opt-assessment]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.setup.assessmentDecision = btn.dataset.optAssessment === "reuse" ? "reuse" : "fresh";
      setFeedbackBanner(
        "success",
        "Optimizer Mode Set ✓",
        uiState.setup.assessmentDecision === "reuse"
          ? "Will reuse your previous Optimizer assessment"
          : "Will start a brand-new fresh Optimizer assessment",
        "Click 'Confirm Tools & Begin Workflow →' below whenever you're ready."
      );
      render();
    });
  });

  // ── OPTIMIZER EVENTS ──────────────────────────────────────────────────────
  document.querySelectorAll<HTMLDetailsElement>("details[data-research-id]").forEach((el) => {
    el.addEventListener("toggle", () => {
      const id = el.dataset.researchId || "";
      if (!id) return;
      if (!uiState.opt.researchAccordionTouched) {
        // Seed initial open states from DOM before applying this toggle so other currently-open items stay open
        document.querySelectorAll<HTMLDetailsElement>("details[data-research-id]").forEach((other) => {
          const oid = other.dataset.researchId || "";
          if (oid && other.open) uiState.opt.openResearchIds.add(oid);
        });
        uiState.opt.researchAccordionTouched = true;
      }
      if (el.open) uiState.opt.openResearchIds.add(id);
      else uiState.opt.openResearchIds.delete(id);
    });
  });
  document.getElementById("details-opt-rejected")?.addEventListener("toggle", (e) => {
    uiState.opt.rejectedOpen = (e.target as HTMLDetailsElement).open;
  });

  document.getElementById("btn-opt-use-previous")?.addEventListener("click", () =>
    runGuardedAction(
      "opt-use-previous",
      async () => {
        const p = uiState.payload!;
        const wasRunningFresh = Boolean(p.optimizer?.fresh_assessment_running);
        const campDir = p.optimizer?.campaign_dir || "";
        const res = await callServer("opt_set_assessment_choice", {
          decision: "reuse",
          campaignDir: campDir || undefined,
        });
        if (res) syncDraftsFromPayload(res, false);
        if (wasRunningFresh && uiState.canMessage) {
          await sendThreadMessage(
            `[Optimizer Choice] Stop starting a new assessment and reuse the previous Optimizer assessment at \`${campDir}\` for **${p.project.projectName}**. Continue directly with those existing optimization targets/baselines.`
          );
        }
        setFeedbackBanner(
          "success",
          "Using Previous Assessment ✓",
          `Pinned existing optimizations (${p.optimizer?.campaign_label || "previous campaign"})`,
          wasRunningFresh
            ? "Notified Gemini in your chat thread to reuse these older optimizations instead of re-running research."
            : "You can inspect targets, run baselines, or export PDF right below."
        );
        showToast("Using previous Optimizer assessment ✓", "success");
        return true;
      },
      { cooldownMs: 4000 }
    )
  );

  document.getElementById("btn-opt-start-fresh")?.addEventListener("click", () => {
    const p = uiState.payload!;
    if (!p.optimizer?.fresh_assessment_running) {
      uiState.opt.freshAssessmentPending = true;
      uiState.opt.view = "criteria";
      setFeedbackBanner(
        "royal",
        "Fresh Assessment · Step 1",
        "Review or adjust your Optimization Goals before launching",
        "Check Speed, Hardware Efficiency, and/or Lower Costs below (plus Cloud Baselines if lowering costs), then launch your fresh assessment."
      );
      showToast("Review your Optimization Goals & Cloud settings before starting fresh", "default");
      render();
      return;
    }
    return runGuardedAction(
      "opt-start-fresh",
      async () => {
        const sc = p.workflow.optimizerScope === "entire-app" ? "Entire App" : "Task-Related Area Only";
        const orchMode = p.workflow.orchestrationMode || uiState.setup.orchestrationMode || "swarm-teamwork";
        const orchSuffix =
          orchMode === "single"
            ? ""
            : orchMode === "teamwork"
              ? " Use `/teamwork` (`invoke_subagent(TypeName=\"teamwork\", Model=\"inherit\", Prompt=\"[skip-interview] ...\")`)."
              : " Run Phase 00A/00B across parallel native `/swarm` workers (`swarm` tool, `model` omitted).";
        uiState.pinnedCampaignDir = "";
        const res = await callServer("opt_set_assessment_choice", { decision: "fresh" });
        if (res) syncDraftsFromPayload(res, false);
        const criteriaLines = buildOptCriteriaPromptLines(uiState.payload!);
        const promptParts = [
          `[Optimizer Fresh Assessment] Start a brand-new Optimizer assessment in a fresh campaign directory for **${p.project.projectName}** (${p.project.platformLabel}, Scope: **${sc}**).`,
          ...criteriaLines,
          `Run Phase 00A codebase study + Phase 00B external SOTA research (\`record-research\` → \`record-discovery\`) and register the new campaign via \`open_builder_suite(screen="optimizer", campaignDir="<newDir>")\`.${orchSuffix}`,
        ];
        const outcome = await sendThreadMessage(promptParts.join("\n"), "opt-fresh-assessment");
        if (outcome === "sent") {
          setFeedbackBanner(
            "success",
            "Fresh Assessment Started ✓",
            `Gemini is starting a fresh optimization assessment for ${p.project.projectName}`,
            "Previous optimizations remain marked in red for reference until the new assessment completes and replaces them automatically.",
            true
          );
          showToast("Started fresh Optimizer assessment in thread ✓", "success");
        }
        return outcome === "sent" || outcome === "deduped";
      },
      { cooldownMs: 15_000, sendsPrompt: true }
    );
  });

  document.getElementById("btn-opt-export-pdf")?.addEventListener("click", () =>
    runGuardedAction(
      "opt-export-pdf",
      async () => {
        try {
          const res = await callServer("opt_export_pdf", { openAfterExport: true });
          if (res?.ok) {
            const kb = Math.max(1, Math.round((res.bytes || 0) / 1024));
            setFeedbackBanner(
              "success",
              res.format === "pdf" ? "PDF Exported ✓" : "HTML Report Saved ✓",
              `Saved ${res.fileName} (${kb} KB)${res.opened ? " and opened automatically" : ""}`,
              `Full path: ${res.filePath}`
            );
            showToast(`Exported ${res.fileName} (${kb} KB) ✓`, "success");
            return true;
          }
          throw new Error("Could not generate optimization report PDF.");
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setFeedbackBanner("error", "Export Failed", "Could not export optimization PDF", msg);
          showToast(msg, "error");
          return false;
        }
      },
      { cooldownMs: 2500 }
    )
  );

  const triggerCloudDetection = async (extraIds: string[] = []): Promise<void> => {
    if (!uiState.canServerTools) return;
    uiState.opt.cloudDetecting = true;
    render();
    try {
      const manualIds = Array.from(
        new Set([
          ...uiState.opt.cloudProvidersDraft.filter((p) => p.addedManually).map((p) => p.id),
          ...extraIds,
        ])
      );
      const res = await callServer("opt_detect_cloud_providers", {
        probeAuth: true,
        extraProviderIds: manualIds.length > 0 ? manualIds : undefined,
      });
      if (res) {
        const cloudState = res.optimizer?.cloudBaselines || res.cloudBaselines || res;
        mergeDetectedCloudIntoDraft(cloudState);
        if (res.project && res.workflow) {
          // Keep payload fresh without clobbering local draft
          uiState.payload = res as SuitePayload;
          lastPollFingerprint = computePayloadFingerprint(uiState.payload);
        }
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      uiState.opt.cloudDetecting = false;
      render();
    }
  };

  document.querySelectorAll<HTMLElement>("[data-opt-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextView = btn.dataset.optView as OptView;
      uiState.opt.view = nextView;
      render();
      if (
        nextView === "cloud" &&
        uiState.opt.cloudProvidersDraft.length === 0 &&
        !uiState.opt.cloudCheckedAt &&
        uiState.canServerTools
      ) {
        triggerCloudDetection();
      }
    });
  });

  // ── OPTIMIZER SCREEN A (1. GOALS) & SCREEN B (2. CLOUD) EVENTS ───────────
  document.querySelectorAll<HTMLInputElement>("[data-opt-criterion-input]").forEach((chk) => {
    chk.addEventListener("change", () => {
      const key = chk.dataset.optCriterionInput as OptCriterion;
      if (!key) return;
      uiState.opt.criteriaDraft[key] = chk.checked;
      uiState.opt.criteriaDirty = true;
      const prio = uiState.opt.criteriaDraft.tradeoffPriority;
      if (prio !== "pareto-choose" && !uiState.opt.criteriaDraft[prio]) {
        uiState.opt.criteriaDraft.tradeoffPriority = "pareto-choose";
      }
      render();
    });
  });

  document.querySelectorAll<HTMLElement>("[data-opt-tradeoff-priority]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const prio = btn.dataset.optTradeoffPriority;
      if (!isValidTradeoffPriority(prio)) return;
      uiState.opt.criteriaDraft.tradeoffPriority = prio;
      uiState.opt.criteriaDirty = true;
      render();
    });
  });

  document.getElementById("opt-criteria-notes")?.addEventListener("input", (e) => {
    uiState.opt.criteriaDraft.notes = (e.target as HTMLInputElement).value;
    uiState.opt.criteriaDirty = true;
  });

  const handleCriteriaNextCloud = () => {
    const d = uiState.opt.criteriaDraft;
    if (!d.performance && !d.efficiency && !d.cost) {
      showToast("Select at least one optimization goal first.", "error");
      return;
    }
    return runGuardedAction(
      "opt-criteria-next-cloud",
      async () => {
        try {
          if (uiState.canServerTools) {
            const saved = await callServer("opt_save_criteria", {
              performance: d.performance,
              efficiency: d.efficiency,
              cost: d.cost,
              tradeoffPriority: d.tradeoffPriority,
              notes: d.notes.trim(),
              perTargetTradeoffs: uiState.opt.perTargetTradeoffs,
              confirmed: true,
            });
            if (saved) {
              uiState.opt.criteriaDirty = false;
              syncDraftsFromPayload(saved, false);
            }
          } else {
            uiState.opt.criteriaDirty = false;
            if (uiState.payload?.optimizer) {
              uiState.payload.optimizer.criteria = {
                confirmed: true,
                confirmedAt: new Date().toISOString(),
                goals: { performance: d.performance, efficiency: d.efficiency, cost: d.cost },
                tradeoffPriority: d.tradeoffPriority,
                notes: d.notes.trim(),
                perTargetTradeoffs: { ...uiState.opt.perTargetTradeoffs },
                updatedAt: new Date().toISOString(),
              };
            }
          }
          uiState.opt.view = "cloud";
          setFeedbackBanner(
            "royal",
            "Step 1 Saved · Cloud Baselines",
            "Connect your cloud providers for a real usage baseline",
            "Check your detected providers below, sign in read-only or enter quick monthly spend estimates, then start discovery."
          );
          showToast("Goals saved — review your cloud providers next ✓", "success");
          if (uiState.canServerTools) {
            await triggerCloudDetection();
          }
          return true;
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), "error");
          return false;
        }
      },
      { cooldownMs: 2000 }
    );
  };
  document.getElementById("btn-opt-criteria-next-cloud")?.addEventListener("click", handleCriteriaNextCloud);
  document.getElementById("dock-opt-criteria-next-cloud")?.addEventListener("click", handleCriteriaNextCloud);

  const launchDiscoveryWithGoals = async (includeCloudBaselines: boolean): Promise<boolean> => {
    const p = uiState.payload!;
    const d = uiState.opt.criteriaDraft;
    if (!d.performance && !d.efficiency && !d.cost) {
      showToast("Select at least one optimization goal first.", "error");
      return false;
    }
    if (uiState.canServerTools) {
      const savedCriteria = await callServer("opt_save_criteria", {
        performance: d.performance,
        efficiency: d.efficiency,
        cost: d.cost,
        tradeoffPriority: d.tradeoffPriority,
        notes: d.notes.trim(),
        perTargetTradeoffs: uiState.opt.perTargetTradeoffs,
        confirmed: true,
      });
      if (savedCriteria) {
        uiState.opt.criteriaDirty = false;
        syncDraftsFromPayload(savedCriteria, false);
      }
      if (includeCloudBaselines) {
        const budgetNum =
          uiState.opt.cloudCustomBudgetUsd.trim() === ""
            ? null
            : Number(uiState.opt.cloudCustomBudgetUsd.trim());
        const savedCloud = await callServer("opt_save_cloud_baselines", {
          baselineMode: uiState.opt.cloudBaselineMode,
          providers: serializeCloudProvidersDraft(uiState.opt.cloudProvidersDraft),
          customMonthlyBudgetUsd: budgetNum !== null && Number.isFinite(budgetNum) ? budgetNum : null,
          billingNotes: uiState.opt.cloudBillingNotes.trim(),
          confirmed: true,
        });
        if (savedCloud) {
          uiState.opt.cloudDirty = false;
          syncDraftsFromPayload(savedCloud, false);
        }
      }
      if (uiState.opt.freshAssessmentPending) {
        uiState.pinnedCampaignDir = "";
        const freshRes = await callServer("opt_set_assessment_choice", { decision: "fresh" }).catch(() => null);
        if (freshRes) syncDraftsFromPayload(freshRes, false);
      }
    } else {
      uiState.opt.criteriaDirty = false;
      if (uiState.payload?.optimizer) {
        uiState.payload.optimizer.criteria = {
          confirmed: true,
          confirmedAt: new Date().toISOString(),
          goals: { performance: d.performance, efficiency: d.efficiency, cost: d.cost },
          tradeoffPriority: d.tradeoffPriority,
          notes: d.notes.trim(),
          perTargetTradeoffs: { ...uiState.opt.perTargetTradeoffs },
          updatedAt: new Date().toISOString(),
        };
        if (includeCloudBaselines) {
          uiState.opt.cloudDirty = false;
          uiState.payload.optimizer.cloudBaselines = {
            confirmed: true,
            confirmedAt: new Date().toISOString(),
            checkedAt: uiState.opt.cloudCheckedAt,
            baselineMode: uiState.opt.cloudBaselineMode,
            providers: serializeCloudProvidersDraft(uiState.opt.cloudProvidersDraft),
            billingNotes: uiState.opt.cloudBillingNotes.trim(),
            updatedAt: new Date().toISOString(),
          };
        }
      }
    }

    const wasFresh = uiState.opt.freshAssessmentPending;
    uiState.opt.freshAssessmentPending = false;
    const sc = p.workflow.optimizerScope === "entire-app" ? "Entire App" : "Task-Related Area Only";
    const upd = await callServer("bs_update_progress", {
      tool: "optimizer",
      kind: "discovering",
      title: `Studying ${p.project.projectName} & Researching Optimizations…`,
      step: includeCloudBaselines
        ? `Confirmed goals & cloud baselines (${sc}) — launching Phase 00A/00B discovery…`
        : `Confirmed optimization goals (${sc}) — launching Phase 00A/00B discovery…`,
      percent: 15,
    }).catch(() => null);
    if (upd) syncDraftsFromPayload(upd, false);
    uiState.opt.view = "targets";

    const orchMode = p.workflow.orchestrationMode || uiState.setup.orchestrationMode || "swarm-teamwork";
    const orchSuffix =
      orchMode === "single"
        ? ""
        : orchMode === "teamwork"
          ? " Use `/teamwork` (`invoke_subagent(TypeName=\"teamwork\", Model=\"inherit\", Prompt=\"[skip-interview] ...\")`) by default."
          : " Run Phase 00A/00B across parallel native `/swarm` workers (`swarm` tool, `model` omitted) by default.";

    const criteriaLines = buildOptCriteriaPromptLines(uiState.payload!);
    const header = wasFresh
      ? `[Optimizer Fresh Assessment] Start a brand-new Optimizer assessment in a fresh campaign directory for **${p.project.projectName}** (${p.project.platformLabel}, Scope: **${sc}**).`
      : `Start **2. Optimizer** on **${p.project.projectName}** (${p.project.platformLabel}) with scope: **${sc}**.`;
    const body = includeCloudBaselines
      ? `Follow **Phase 00-Pre** (collect read-only cloud usage/billing baselines per the Cloud Usage Baseline Mode above), then execute **Phase 00A** (exhaustive read-only codebase study) and **Phase 00B** (mandatory deep external SOTA research via \`dd_campaign.py record-research\`), and publish evidence-backed targets with \`criteria_impacts\` and honest \`tradeoff_options\` where goals conflict via \`record-discovery\` to Builder Suite.${orchSuffix}`
      : `Execute **Phase 00A** (exhaustive read-only codebase study tailored to the confirmed goals above) followed by **Phase 00B** (mandatory very deep external research on SOTA lossless optimizations via \`dd_campaign.py record-research\`), then publish evidence-backed targets with \`criteria_impacts\` (and honest \`tradeoff_options\` wherever goals conflict) via \`record-discovery\` to Builder Suite.${orchSuffix}`;

    const outcome = await sendThreadMessage([header, ...criteriaLines, body].join("\n"), "workflow-launch");
    if (outcome === "sent") {
      setFeedbackBanner(
        "success",
        "Discovery Started ✓",
        includeCloudBaselines
          ? "Saved goals & cloud baselines — Gemini is collecting baselines & studying your codebase"
          : "Saved optimization goals — Gemini is studying your codebase & running deep research",
        "Zero RL budget spent yet. Your Research Dossier, targets, and any speed-vs-cost trade-off choices will appear here automatically.",
        true
      );
      showToast(
        includeCloudBaselines
          ? "Saved cloud baselines & started Optimizer discovery ✓"
          : "Saved optimization goals & started Optimizer discovery ✓",
        "success"
      );
    }
    return outcome === "sent" || outcome === "deduped";
  };

  const handleCriteriaStart = () =>
    runGuardedAction(
      "opt-criteria-start",
      async () => {
        try {
          return await launchDiscoveryWithGoals(false);
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), "error");
          return false;
        }
      },
      { cooldownMs: 15_000, alsoCooldownKeys: ["btn-opt-start-discovery"], sendsPrompt: true, setGlobalBusy: true }
    );
  document.getElementById("btn-opt-criteria-start")?.addEventListener("click", handleCriteriaStart);
  document.getElementById("dock-opt-criteria-start")?.addEventListener("click", handleCriteriaStart);

  document.getElementById("btn-opt-refresh-cloud")?.addEventListener("click", () =>
    runGuardedAction(
      "opt-refresh-cloud",
      async () => {
        await triggerCloudDetection();
        showToast("Re-checked cloud provider sign-in status ✓", "success");
        return true;
      },
      { cooldownMs: 2500 }
    )
  );

  document.getElementById("btn-opt-collect-cloud-baselines")?.addEventListener("click", () =>
    runGuardedAction(
      "opt-collect-cloud-baselines",
      async () => {
        if (!uiState.canServerTools) {
          showToast("Live cloud baseline collection requires an active MCP server connection.", "error");
          return false;
        }
        uiState.opt.cloudCollecting = true;
        render();
        try {
          if (uiState.opt.cloudDirty && uiState.opt.cloudProvidersDraft.length > 0) {
            const budgetNum =
              uiState.opt.cloudCustomBudgetUsd.trim() === ""
                ? null
                : Number(uiState.opt.cloudCustomBudgetUsd.trim());
            await callServer("opt_save_cloud_baselines", {
              baselineMode: uiState.opt.cloudBaselineMode,
              providers: serializeCloudProvidersDraft(uiState.opt.cloudProvidersDraft),
              customMonthlyBudgetUsd: budgetNum !== null && Number.isFinite(budgetNum) ? budgetNum : null,
              billingNotes: uiState.opt.cloudBillingNotes.trim(),
              confirmed: Boolean(uiState.payload?.optimizer?.cloudBaselines?.confirmed),
            }).catch(() => null);
          }
          const res = await callServer("opt_collect_cloud_baselines", {});
          if (res) {
            const cloudState = res.optimizer?.cloudBaselines || res.cloudBaselines || res;
            mergeDetectedCloudIntoDraft(cloudState, { preferCollectedTelemetry: true });
            if (res.project && res.workflow) {
              uiState.payload = res as SuitePayload;
              lastPollFingerprint = computePayloadFingerprint(uiState.payload);
            }
            uiState.opt.cloudDirty = false;
          }
          const driverCount = uiState.opt.cloudProvidersDraft
            .filter((pr) => !pr.skipped)
            .reduce((acc, pr) => acc + (pr.detectedCostDrivers?.length || 0), 0);
          setFeedbackBanner(
            "success",
            "Live Usage Baselines Pulled ✓",
            `Collected read-only cloud usage baselines${driverCount > 0 ? ` (${driverCount} cost driver${driverCount === 1 ? "" : "s"} detected)` : ""}`,
            "Review the populated usage summaries, cost-driver chips, and monthly spend fields below before starting Discovery."
          );
          showToast("Pulled live cloud usage baselines ✓", "success");
          return true;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setFeedbackBanner("error", "Baseline Pull Failed", "Could not pull live cloud usage baselines", msg);
          showToast(msg, "error");
          return false;
        } finally {
          uiState.opt.cloudCollecting = false;
        }
      },
      { cooldownMs: 3000 }
    )
  );

  document.querySelectorAll<HTMLElement>("[data-cloud-signin]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const provId = btn.dataset.cloudSignin || "";
      if (!provId) return;
      const prov =
        uiState.opt.cloudProvidersDraft.find((p) => p.id === provId) ||
        getSupportedCloudProviders(uiState.payload?.optimizer).find((p) => p.id === provId);
      const provName = prov?.name || provId;
      const cmd = prov?.signInCommand || "";
      const pluginHint = prov?.pluginHint || "";
      return runGuardedAction(
        `cloud-signin:${provId}`,
        async () => {
          const instructions: string[] = [
            `[Optimizer Cloud Sign-In · ${provName}] Please guide me through signing into **${provName}** (official read-only sign-in only) so Builder Suite can pull a real usage & spend baseline before designing Lower Costs benchmarks.`,
          ];
          if (cmd) instructions.push(`- Official CLI command: \`${cmd}\``);
          if (pluginHint) instructions.push(`- Alternative: ${pluginHint}`);
          instructions.push(
            `Once I'm signed in, re-check status with \`opt_detect_cloud_providers\` (never read or print secret tokens/keys).`
          );
          const outcome = await sendThreadMessage(instructions.join("\n"));
          if (outcome === "sent") {
            setFeedbackBanner(
              "royal",
              "Sign-In Guide Sent ✓",
              `Sent official ${provName} sign-in steps to your chat thread`,
              `After completing sign-in in your terminal or Plugins Manager, click "↻ Re-check Sign-In" above to verify connection.`
            );
            showToast(`Sent ${provName} sign-in guide to thread ✓`, "success");
          }
          return outcome === "sent" || outcome === "deduped";
        },
        { cooldownMs: 10_000, sendsPrompt: true }
      );
    });
  });

  document.querySelectorAll<HTMLInputElement>("[data-cloud-spend]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const id = inp.dataset.cloudSpend || "";
      const item = uiState.opt.cloudProvidersDraft.find((p) => p.id === id);
      if (item) {
        item.monthlySpendUsd = inp.value;
        uiState.opt.cloudDirty = true;
      }
    });
  });

  document.querySelectorAll<HTMLInputElement>("[data-cloud-usage]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const id = inp.dataset.cloudUsage || "";
      const item = uiState.opt.cloudProvidersDraft.find((p) => p.id === id);
      if (item) {
        item.usageSummary = inp.value;
        uiState.opt.cloudDirty = true;
      }
    });
  });

  document.querySelectorAll<HTMLInputElement>("[data-cloud-skip]").forEach((chk) => {
    chk.addEventListener("change", () => {
      const id = chk.dataset.cloudSkip || "";
      const item = uiState.opt.cloudProvidersDraft.find((p) => p.id === id);
      if (item) {
        item.skipped = chk.checked;
        uiState.opt.cloudDirty = true;
        render();
      }
    });
  });

  document.querySelectorAll<HTMLElement>("[data-cloud-add]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.cloudAdd || "";
      if (!id || uiState.opt.cloudProvidersDraft.some((p) => p.id === id)) return;
      const meta = getSupportedCloudProviders(uiState.payload?.optimizer).find((p) => p.id === id);
      if (!meta) return;
      uiState.opt.cloudProvidersDraft.push({
        id: meta.id,
        name: meta.name,
        kind: meta.kind,
        authMethod: meta.authMethod,
        detectedInCode: false,
        addedManually: true,
        detectedServices: [],
        detectedCostDrivers: [],
        evidence: [],
        authStatus: meta.authMethod === "cli" ? "not-signed-in" : "dashboard-only",
        accountLabel: "",
        signInCommand: meta.signInCommand || "",
        pluginHint: meta.pluginHint || "",
        pluginInstallCmd: meta.pluginInstallCmd || "",
        monthlySpendUsd: "",
        usageSummary: "",
        baselineNote: "",
        skipped: false,
      });
      uiState.opt.cloudDirty = true;
      render();
      if (uiState.canServerTools) {
        triggerCloudDetection([id]);
      }
    });
  });

  document.querySelectorAll<HTMLElement>("[data-cloud-baseline-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.cloudBaselineMode;
      if (mode !== "live-cloud" && mode !== "estimates-only") return;
      uiState.opt.cloudBaselineMode = mode;
      uiState.opt.cloudDirty = true;
      render();
    });
  });

  document.getElementById("btn-opt-cloud-back")?.addEventListener("click", () => {
    uiState.opt.view = "criteria";
    render();
  });

  const handleCloudStart = () =>
    runGuardedAction(
      "opt-cloud-start",
      async () => {
        try {
          return await launchDiscoveryWithGoals(true);
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), "error");
          return false;
        }
      },
      { cooldownMs: 15_000, alsoCooldownKeys: ["btn-opt-start-discovery"], sendsPrompt: true, setGlobalBusy: true }
    );
  document.getElementById("btn-opt-cloud-start")?.addEventListener("click", handleCloudStart);
  document.getElementById("dock-opt-cloud-start")?.addEventListener("click", handleCloudStart);

  document.querySelectorAll<HTMLElement>("[data-opt-target-tradeoff]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const targetId = btn.dataset.optTargetTradeoff || "";
      const optId = btn.dataset.tradeoffOpt || "";
      if (!targetId || !optId) return;
      uiState.opt.perTargetTradeoffs[targetId] = optId;
      uiState.opt.scopeDirtyForRerun = true;
      const items: any[] = uiState.payload?.optimizer?.discovery?.items || [];
      const item = items.find((i) => i.id === targetId);
      const matchOpt = (item?.tradeoff_options || []).find((o: any) => o.id === optId);
      const label = matchOpt?.label || optId;
      setFeedbackBanner(
        "success",
        "Trade-Off Chosen ✓",
        `${item?.title || targetId}: ${label}`,
        "Saved your direction for this target — Optimizer will benchmark and optimize strictly for your chosen trade-off."
      );
      showToast(`Selected "${label}" ✓`, "success");
      render();
      if (uiState.canServerTools) {
        try {
          await callServer("opt_save_criteria", {
            perTargetTradeoffs: uiState.opt.perTargetTradeoffs,
          });
        } catch {
          // non-fatal in offline/demo preview
        }
      }
    });
  });

  document.getElementById("btn-opt-start-discovery")?.addEventListener("click", () =>
    runGuardedAction(
      "btn-opt-start-discovery",
      async () => {
        const p = uiState.payload!;
        const sc = p.workflow.optimizerScope === "entire-app" ? "Entire App" : "Task-Related Area Only";
        const upd = await callServer("bs_update_progress", {
          tool: "optimizer",
          kind: "discovering",
          title: `Studying ${p.project.projectName} & Researching SOTA Optimizations…`,
          step: `Sent Optimizer Phase 00A codebase study + Phase 00B deep research directive (${sc}) to your Antigravity thread…`,
          percent: 15,
        }).catch(() => null);
        if (upd) syncDraftsFromPayload(upd, false);
        const orchMode = p.workflow.orchestrationMode || uiState.setup.orchestrationMode || "swarm-teamwork";
        const orchSuffix =
          orchMode === "single"
            ? ""
            : orchMode === "teamwork"
              ? " Use `/teamwork` (`invoke_subagent(TypeName=\"teamwork\", Model=\"inherit\", Prompt=\"[skip-interview] ...\")`) by default."
              : " Run Phase 00A/00B across parallel native `/swarm` workers (`swarm` tool, `model` omitted) by default.";
        const criteriaLines = buildOptCriteriaPromptLines(p);
        const outcome = await sendThreadMessage(
          [
            `Start **2. Optimizer** on **${p.project.projectName}** (${p.project.platformLabel}) with scope: **${sc}**.`,
            ...criteriaLines,
            `Execute **Phase 00A** (exhaustive read-only codebase study across all lenses) followed by **Phase 00B** (mandatory very deep external research on SOTA lossless optimizations, platform docs, and benchmarks via \`dd_campaign.py record-research\`), then publish evidence-backed targets with \`criteria_impacts\` and honest \`tradeoff_options\` where goals conflict via \`record-discovery\` to Builder Suite.${orchSuffix}`,
          ].join("\n"),
          "workflow-launch"
        );
        if (outcome === "sent") {
          setFeedbackBanner(
            "success",
            "Research Started ✓",
            "Gemini is studying your codebase & running deep SOTA research",
            "Phase 00A + 00B runs read-only with zero RL budget spent. Targets and citations will populate here automatically.",
            true
          );
          showToast("Sent Optimizer deep research & discovery prompt to Antigravity thread ✓", "success");
        }
        return outcome === "sent" || outcome === "deduped";
      },
      { cooldownMs: 15_000, sendsPrompt: true }
    )
  );
  document.getElementById("btn-opt-select-all")?.addEventListener("click", () => {
    const items: any[] = uiState.payload?.optimizer?.discovery?.items || [];
    uiState.opt.selectedTargetIds = new Set(items.map((i) => i.id));
    uiState.opt.scopeDirtyForRerun = true;
    setFeedbackBanner(
      "success",
      "Targets Selected ✓",
      `Selected all ${items.length} optimization target${items.length === 1 ? "" : "s"}`,
      "No weekly budget spent yet. Next: click 'Run Baselines & Forecast ROI →' to measure untouched baselines."
    );
    render();
  });
  document.querySelectorAll<HTMLElement>("[data-opt-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const optId = btn.dataset.optPreset;
      const option = (uiState.payload?.optimizer?.discovery?.options || []).find((o: any) => o.id === optId);
      if (option?.includes_items) {
        uiState.opt.selectedTargetIds = new Set(option.includes_items);
        uiState.opt.scopeDirtyForRerun = true;
        setFeedbackBanner(
          "success",
          "Target Preset Selected ✓",
          `Applied ${option.label || optId} (${option.includes_items.length} target${option.includes_items.length === 1 ? "" : "s"})`,
          "No weekly budget spent yet. Next: click 'Run Baselines & Forecast ROI →' to measure untouched baselines."
        );
        render();
      }
    });
  });
  document.getElementById("btn-opt-keep-recommended")?.addEventListener("click", () => {
    const recs = (uiState.payload?.optimizer?.goals?.project_forecasts || [])
      .filter((f: any) => f.recommended)
      .map((f: any) => f.id);
    if (recs.length) {
      uiState.opt.selectedTargetIds = new Set(recs);
      uiState.opt.scopeDirtyForRerun = true;
      setFeedbackBanner(
        "success",
        "Filtered to High-ROI ✓",
        `Kept ${recs.length} recommended high-ROI target${recs.length === 1 ? "" : "s"} (skipped low-ROI items)`,
        "Next: choose Modest or Ambitious goal below, then click 'Confirm Budget & Launch Optimizer →'."
      );
    }
    render();
  });
  document.querySelectorAll<HTMLInputElement>("[data-opt-target]").forEach((chk) => {
    chk.addEventListener("change", () => {
      const id = chk.dataset.optTarget || "";
      if (chk.checked) uiState.opt.selectedTargetIds.add(id);
      else uiState.opt.selectedTargetIds.delete(id);
      uiState.opt.scopeDirtyForRerun = true;
      const count = uiState.opt.selectedTargetIds.size;
      setFeedbackBanner(
        "success",
        "Selection Updated ✓",
        `${count} optimization target${count === 1 ? "" : "s"} currently checked`,
        uiState.opt.view === "targets"
          ? "Next: click 'Run Baselines & Forecast ROI →' to measure untouched baselines first."
          : "Cumulative quota estimate updated in the table footer. Click 'Confirm Budget & Launch Optimizer →' when ready."
      );
      render();
    });
  });
  document.querySelectorAll<HTMLElement>("[data-opt-goal]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const choice = btn.dataset.optGoal as "modest" | "ambitious";
      uiState.opt.selectedGoal = choice;
      uiState.opt.scopeDirtyForRerun = true;
      const forecasts: any[] = uiState.payload?.optimizer?.goals?.project_forecasts || [];
      for (const f of forecasts) {
        uiState.opt.targetHours[f.id] = choice === "modest" ? Number(f.modest_hours || 1.0) : Number(f.ambitious_hours || 2.25);
        if (f.fleet_size) uiState.opt.targetFleet[f.id] = Number(f.fleet_size);
      }
      const t = computeOptTotals(uiState.payload?.optimizer, uiState.opt);
      setFeedbackBanner(
        "success",
        "Goal Selected ✓",
        `Selected ${choice === "modest" ? "Modest — Quick, High-Certainty Wins" : "Ambitious — Deep Full-Stack Optimization"} · ~${t.hours}h (~${t.u5}% Ultra 5x · ~${t.u20}% Ultra 20x)`,
        "Budget & worker counts adjusted automatically. Next: click 'Confirm Budget & Launch Optimizer →' below."
      );
      render();
      try {
        await callServer("opt_select_goal", { choice });
      } catch {
        // ignore if demo/offline
      }
    });
  });
  document.getElementById("chk-opt-assembly")?.addEventListener("change", (e) => {
    uiState.opt.assemblyEnabled = (e.target as HTMLInputElement).checked;
    uiState.opt.scopeDirtyForRerun = true;
    const t = computeOptTotals(uiState.payload?.optimizer, uiState.opt);
    setFeedbackBanner(
      "success",
      "Assembly Pass Updated ✓",
      `Optional formal-proof Assembly pass is now ${uiState.opt.assemblyEnabled ? "ON" : "OFF"} (total ${t.hours}h · ~${t.u5}% U5x)`,
      "Next: click 'Confirm Budget & Launch Optimizer →' when your target scope and budget look right."
    );
    render();
  });
  document.querySelectorAll<HTMLInputElement>("[data-opt-hours]").forEach((el) => {
    el.addEventListener("input", () => {
      uiState.opt.targetHours[el.dataset.optHours || ""] = Number(el.value);
      uiState.opt.scopeDirtyForRerun = true;
      render();
    });
  });
  document.querySelectorAll<HTMLInputElement>("[data-opt-fleet]").forEach((el) => {
    el.addEventListener("input", () => {
      uiState.opt.targetFleet[el.dataset.optFleet || ""] = Number(el.value);
      uiState.opt.scopeDirtyForRerun = true;
      render();
    });
  });
  document.getElementById("opt-cap-hours")?.addEventListener("input", (e) => {
    uiState.opt.maxHoursCap = (e.target as HTMLInputElement).value;
    uiState.opt.scopeDirtyForRerun = true;
  });
  document.getElementById("opt-cap-ultra")?.addEventListener("input", (e) => {
    uiState.opt.maxUltraPctCap = (e.target as HTMLInputElement).value;
    uiState.opt.scopeDirtyForRerun = true;
  });

  const runOptBaselines = () => {
    const items: any[] = uiState.payload?.optimizer?.discovery?.items || [];
    const selected = items.filter((i) => uiState.opt.selectedTargetIds.has(i.id));
    if (!selected.length) {
      showToast("Check at least one optimization target first.", "error");
      return;
    }
    return runGuardedAction(
      "opt-run-baselines",
      async () => {
        try {
          const res = await callServer("opt_save_benchmark_scope", {
            preset_id: "custom",
            optimize_everything: selected.length === items.length,
            selected_projects: selected.map((i) => ({
              id: i.id,
              title: i.title,
              category: i.category,
              benchmark_metric: i.benchmark_metric,
            })),
            perTargetTradeoffs: uiState.opt.perTargetTradeoffs,
          });
          if (res) syncDraftsFromPayload(res, false);
          uiState.opt.scopeDirtyForRerun = false;
          uiState.opt.view = "roi";
          const tradeoffLines = buildTargetTradeoffPromptLines(selected);
          const criteriaLines = buildOptCriteriaPromptLines(uiState.payload!);
          const outcome = await sendThreadMessage(
            [
              `[Optimizer Stage 1 Confirmed] Run untouched baseline benchmarks & ROI forecasts on: ${selected.map((s) => s.title || s.id).join(", ")}.`,
              ...criteriaLines,
              ...tradeoffLines,
            ].join("\n")
          );
          if (outcome === "sent") {
            setFeedbackBanner(
              "success",
              "Baselines Started ✓",
              `Gemini is benchmarking ${selected.length} untouched target${selected.length === 1 ? "" : "s"} now`,
              "Zero RL budget spent yet. ROI forecasts and Modest vs. Ambitious goals will populate here automatically.",
              true
            );
            showToast("Sent untouched baseline benchmark request to thread ✓", "success");
          }
          return outcome === "sent" || outcome === "deduped";
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), "error");
          return false;
        }
      },
      { cooldownMs: 15_000, sendsPrompt: true, setGlobalBusy: true }
    );
  };
  document.getElementById("btn-opt-run-baselines")?.addEventListener("click", runOptBaselines);
  document.getElementById("dock-opt-baselines")?.addEventListener("click", runOptBaselines);

  const launchOptimizer = () => {
    const items: any[] = uiState.payload?.optimizer?.discovery?.items || [];
    const selected = items.filter((i) => uiState.opt.selectedTargetIds.has(i.id));
    if (!selected.length) {
      showToast("Select at least one target before launching Optimizer.", "error");
      return;
    }
    return runGuardedAction(
      "opt-launch",
      async () => {
        try {
          const res = await callServer("opt_save_launch_plan", {
            preset_id: "custom",
            optimize_everything: selected.length === items.length,
            selected_goal: uiState.opt.selectedGoal,
            selected_projects: selected.map((i) => ({
              id: i.id,
              title: i.title,
              category: i.category,
              benchmark_metric: i.benchmark_metric,
              hours: uiState.opt.targetHours[i.id] ?? i.estimated_hours ?? 1.25,
              fleet_size: uiState.opt.targetFleet[i.id] ?? 3,
              allow_quality_degradation: false,
            })),
            perTargetTradeoffs: uiState.opt.perTargetTradeoffs,
            assembly_addon: { enabled: uiState.opt.assemblyEnabled },
            caps: {
              max_hours: uiState.opt.maxHoursCap ? Number(uiState.opt.maxHoursCap) : null,
              max_ultra_pct: uiState.opt.maxUltraPctCap ? Number(uiState.opt.maxUltraPctCap) : null,
            },
          });
          if (res) syncDraftsFromPayload(res, false);
          uiState.opt.scopeDirtyForRerun = false;
          uiState.opt.view = "benchmarks";
          const t = computeOptTotals(uiState.payload?.optimizer, uiState.opt);
          const orchMode = uiState.payload?.workflow?.orchestrationMode || uiState.setup.orchestrationMode || "swarm-teamwork";
          const orchLaunchNote =
            orchMode === "single"
              ? " Execute sequentially in this thread (Single Agent mode)."
              : orchMode === "swarm"
                ? " Execute via Antigravity's native `/swarm` (`swarm` tool with `workspace=\"share\"` per target and `model` omitted, zero autonomous `git commit`)."
                : " Dispatch the full DuoDiscover autonomous optimization campaign via `/teamwork` (`invoke_subagent(TypeName=\"teamwork\", Model=\"inherit\", Prompt=\"[skip-interview] ...\")`, falling back to native `/swarm` if unavailable; zero autonomous `git commit`).";
          const tradeoffLines = buildTargetTradeoffPromptLines(selected);
          const criteriaLines = buildOptCriteriaPromptLines(uiState.payload!);
          const outcome = await sendThreadMessage(
            [
              `[Optimizer Budget Confirmed] Launch Gemini 4 Neon lossless RL optimization (${selected.length} target(s) · ${t.hours}h · goal=${uiState.opt.selectedGoal} · assembly=${uiState.opt.assemblyEnabled ? "ON" : "OFF"}).${orchLaunchNote}`,
              ...criteriaLines,
              ...tradeoffLines,
            ].join("\n")
          );
          if (outcome === "sent") {
            setFeedbackBanner(
              "success",
              "Optimizer Launched ✓",
              `Budget confirmed (${t.hours}h · ${uiState.opt.selectedGoal}) — Gemini 4 Neon is optimizing now`,
              "Nothing needed right now. Live benchmark trajectory and lossless verified wins will appear automatically.",
              true
            );
            showToast("Sent Optimizer launch confirmation to thread ✓", "success");
          }
          return outcome === "sent" || outcome === "deduped";
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), "error");
          return false;
        }
      },
      { cooldownMs: 15_000, sendsPrompt: true, setGlobalBusy: true }
    );
  };
  document.getElementById("btn-opt-launch")?.addEventListener("click", launchOptimizer);
  document.getElementById("dock-opt-launch")?.addEventListener("click", launchOptimizer);

  document.getElementById("btn-opt-pilot-top-target")?.addEventListener("click", () => {
    const opt = uiState.payload?.optimizer;
    const pilot = selectTopPilotTarget(opt, uiState.opt);
    if (!pilot) {
      showToast("Keep at least one optimization target before piloting.", "error");
      return;
    }
    const keptCount = Math.max(1, computeOptTotals(opt, uiState.opt).count);
    return runGuardedAction(
      "opt-pilot-top-target",
      async () => {
        try {
          const res = await callServer("opt_save_launch_plan", {
            preset_id: "pilot-single",
            optimize_everything: false,
            selected_goal: uiState.opt.selectedGoal,
            selected_projects: [
              {
                id: pilot.id,
                title: pilot.title,
                category: pilot.item?.category,
                benchmark_metric: pilot.item?.benchmark_metric,
                hours: pilot.hours,
                fleet_size: pilot.fleet,
                allow_quality_degradation: false,
              },
            ],
            pilotMode: true,
            pilotTargetId: pilot.id,
            perTargetTradeoffs: uiState.opt.perTargetTradeoffs,
            assembly_addon: { enabled: false },
            caps: {
              max_hours: uiState.opt.maxHoursCap ? Number(uiState.opt.maxHoursCap) : null,
              max_ultra_pct: uiState.opt.maxUltraPctCap ? Number(uiState.opt.maxUltraPctCap) : null,
            },
          });
          if (res) syncDraftsFromPayload(res, false);
          uiState.opt.scopeDirtyForRerun = false;
          uiState.opt.view = "benchmarks";
          const orchMode = uiState.payload?.workflow?.orchestrationMode || uiState.setup.orchestrationMode || "swarm-teamwork";
          const orchLaunchNote =
            orchMode === "single"
              ? " Execute sequentially in this thread (Single Agent mode)."
              : orchMode === "swarm"
                ? " Execute this single-target pilot cleanly via native `/swarm` (`model` omitted, zero autonomous `git commit`)."
                : " Run this single-target clean-room pilot (`pilotMode: true`) first before scaling out via `/teamwork` or `/swarm` (zero autonomous `git commit`).";
          const tradeoffLines = buildTargetTradeoffPromptLines([pilot.item]);
          const criteriaLines = buildOptCriteriaPromptLines(uiState.payload!);
          const remainingCount = Math.max(0, keptCount - 1);
          const outcome = await sendThreadMessage(
            [
              `[Optimizer Pilot 1 Target First] Launch a focused 1-target pilot on the highest-ROI target **${pilot.title}** (\`${pilot.id}\`) — \`pilotMode: true\`, \`pilotTargetId: "${pilot.id}"\` (~${pilot.hours}h · ~${pilot.u5}% Ultra 5x · ~${pilot.u20}% Ultra 20x · goal=${uiState.opt.selectedGoal}).`,
              `- Pilot Goal: Measure real lossless speedup and actual weekly quota burn on this single target first, report verified results back to me, and pause for my go-ahead before scaling out to the remaining ${remainingCount} kept target${remainingCount === 1 ? "" : "s"}.${orchLaunchNote}`,
              ...criteriaLines,
              ...tradeoffLines,
            ].join("\n")
          );
          if (outcome === "sent") {
            setFeedbackBanner(
              "success",
              "1-Target Pilot Launched ✓",
              `Piloting ${pilot.shortTitle} (~${pilot.hours}h · ~${pilot.u5}% U5x) before scaling`,
              `Gemini will measure real speedup and actual weekly quota burn on this single target first before scaling to the remaining ${remainingCount} target${remainingCount === 1 ? "" : "s"}.`,
              true
            );
            showToast(`Launched 1-target pilot (${pilot.shortTitle}) ✓`, "success");
          }
          return outcome === "sent" || outcome === "deduped";
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), "error");
          return false;
        }
      },
      { cooldownMs: 15_000, alsoCooldownKeys: ["opt-launch"], sendsPrompt: true, setGlobalBusy: true }
    );
  });

  document.getElementById("opt-steering-input")?.addEventListener("input", (e) => {
    uiState.opt.steeringDraft = (e.target as HTMLInputElement).value;
    clearActionCooldown("opt-send-steering");
  });
  document.getElementById("btn-opt-send-steering")?.addEventListener("click", () => {
    const note = uiState.opt.steeringDraft.trim();
    if (!note) return;
    return runGuardedAction(
      "opt-send-steering",
      async () => {
        uiState.opt.steeringDraft = "";
        try {
          const res = await callServer("opt_post_steering", { author: "user", note });
          if (res) syncDraftsFromPayload(res, false);
          const outcome = await sendThreadMessage(`[Optimizer Steering] ${note}`);
          if (outcome === "sent") {
            setFeedbackBanner(
              "success",
              "Steering Sent ✓",
              "Sent your steering note to the Optimizer fleet & chat thread",
              "Gemini logged your directive to MEMORY.md and will apply it on the next optimization iteration."
            );
            showToast("Sent steering note to Optimizer & thread ✓", "success");
          }
          return true;
        } catch (err) {
          uiState.opt.steeringDraft = note;
          showToast(err instanceof Error ? err.message : String(err), "error");
          return false;
        }
      },
      { cooldownMs: 5000, sendsPrompt: uiState.canMessage }
    );
  });

  document.querySelectorAll<HTMLElement>("[data-open-link]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const url = btn.dataset.openLink || "";
      if (!url) return;
      if (/^https?:\/\//i.test(url)) {
        try {
          await app.openLink({ url });
          showToast("Opened research source in browser ✓", "success");
          return;
        } catch {
          // fallback to clipboard
        }
      }
      try {
        await navigator.clipboard.writeText(url);
        showToast("Copied research citation URL ✓", "success");
      } catch {
        showToast(url, "default");
      }
    });
  });

  // ── ERROR CHECKER EVENTS ──────────────────────────────────────────────────
  document.querySelectorAll<HTMLElement>("[data-ec-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.ec.view = btn.dataset.ecView as EcView;
      render();
    });
  });
  document.getElementById("btn-ec-start-qa")?.addEventListener("click", () =>
    runGuardedAction(
      "btn-ec-start-qa",
      async () => {
        const p = uiState.payload!;
        const sc = p.workflow.errorCheckerScope === "entire-app" ? "Entire App" : "Feature / Changed Area Only";
        const upd = await callServer("bs_update_progress", {
          tool: "error-checker",
          kind: "launching",
          title: `Starting 3. Error Checker on ${p.project.projectName}…`,
          step: `Sent ${p.project.platformLabel} Error Checker directive (${sc} · ${p.workflow.errorCheckerMode}) to your Antigravity thread…`,
          percent: 15,
        }).catch(() => null);
        if (upd) syncDraftsFromPayload(upd, false);
        const orchMode = p.workflow.orchestrationMode || uiState.setup.orchestrationMode || "swarm-teamwork";
        const orchSuffix =
          orchMode === "single"
            ? ""
            : orchMode === "teamwork"
              ? " Use `/teamwork` (`invoke_subagent(TypeName=\"teamwork\", Model=\"inherit\", Prompt=\"[skip-interview] ...\")`) while keeping blind verifiers isolated."
              : " Orchestrate via native `/swarm` (`swarm` tool, `model` omitted, `#fixes` vs `#verify` blind-verifier isolation) by default.";
        const ecMaxRounds = p.workflow.errorCheckerMaxRounds ?? uiState.setup.errorCheckerMaxRounds ?? 3;
        const ecCapNote =
          p.workflow.errorCheckerMode === "loop"
            ? ` Max fix rounds cap: ${ecMaxRounds} round${ecMaxRounds === 1 ? "" : "s"} (stop and ask user before exceeding).`
            : "";
        const outcome = await sendThreadMessage(
          `Start **3. Error Checker** on **${p.project.projectName}** (${p.project.platformLabel}) — Scope: **${sc}**, Mode: **${p.workflow.errorCheckerMode}**.${ecCapNote} Stream live progress via \`bs_update_progress\` and update Builder Suite live.${orchSuffix}`,
          "workflow-launch"
        );
        if (outcome === "sent") {
          setFeedbackBanner(
            "success",
            "Error Checker Started ✓",
            `Gemini is running 3. Error Checker (${sc}) now`,
            "Nothing needed right now. Live findings, fix plans, and verified patches will stream into this panel automatically.",
            true
          );
          showToast("Sent Error Checker prompt to Antigravity thread ✓", "success");
        }
        return outcome === "sent" || outcome === "deduped";
      },
      { cooldownMs: 15_000, sendsPrompt: true }
    )
  );
  document.getElementById("ec-search")?.addEventListener("input", (e) => {
    uiState.ec.search = (e.target as HTMLInputElement).value;
    render();
  });
  document.getElementById("ec-pillar-filter")?.addEventListener("change", (e) => {
    uiState.ec.pillarFilter = (e.target as HTMLSelectElement).value;
    render();
  });
  document.getElementById("ec-status-filter")?.addEventListener("change", (e) => {
    uiState.ec.statusFilter = (e.target as HTMLSelectElement).value;
    render();
  });
  document.querySelectorAll<HTMLElement>("[data-ec-inspect]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.ec.drawerCauseId = btn.dataset.ecInspect || null;
      uiState.ec.drawerTabIndex = 0;
      if (uiState.ec.drawerCauseId) ensureEcMediaLoaded(uiState.ec.drawerCauseId);
      render();
    });
  });
  document.getElementById("btn-ec-close-drawer")?.addEventListener("click", () => {
    uiState.ec.drawerCauseId = null;
    render();
  });
  document.getElementById("ec-drawer-backdrop")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) {
      uiState.ec.drawerCauseId = null;
      render();
    }
  });
  document.querySelectorAll<HTMLElement>("[data-ec-dtab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.ec.drawerTabIndex = Number(btn.dataset.ecDtab || 0);
      render();
    });
  });
  document.getElementById("ec-compare-range")?.addEventListener("input", (e) => {
    uiState.ec.compareSplit = Number((e.target as HTMLInputElement).value);
    document.getElementById("ec-compare-stage")?.style.setProperty("--mf-split", `${uiState.ec.compareSplit}%`);
  });
  document.getElementById("btn-ec-pixel-zoom")?.addEventListener("click", () => {
    uiState.ec.pixelZoom = !uiState.ec.pixelZoom;
    render();
  });
  document.querySelectorAll<HTMLElement>("[data-open-file]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const filePath = btn.dataset.openFile || "";
      if (!filePath) return;
      const fileUri = filePath.startsWith("file://") ? filePath : `file://${encodeURI(filePath)}`;
      try {
        const res = (await (app as any).request(
          {
            method: "com.google.antigravity/toggle-aux-pane",
            params: { tabType: "fileView", uri: fileUri },
          },
          { parse: (v: any) => v }
        )) as any;
        if (!res?.isError) {
          setFeedbackBanner(
            "success",
            "Opened File ✓",
            `Opened ${filePath.split(/[\\/]/).pop() || filePath} in Antigravity`,
            "Check the file viewer pane to inspect the full patch diff or visual QA report."
          );
          showToast("Opened file in Antigravity pane ✓", "success");
          return;
        }
      } catch {
        // fallback to clipboard
      }
      try {
        await navigator.clipboard.writeText(filePath);
        showToast("Copied file path to clipboard ✓", "success");
      } catch {
        showToast(filePath, "default");
      }
    });
  });

  const handleEcFixAll = () =>
    runGuardedAction(
      "ec-fix-all",
      async () => {
        const p = uiState.payload!;
        const openBugs: any[] = p.errorChecker?.humanSummary?.openRealIssues || [];
        const listText = openBugs
          .map((b, i) => `${i + 1}. ${b.cause} — ${b.title}`)
          .join("\n");
        const ecMaxRounds = p.workflow.errorCheckerMaxRounds ?? uiState.setup.errorCheckerMaxRounds ?? 3;
        const prompt = `Proceed with fixing all ${openBugs.length} open bug(s) in **3. Error Checker** on **${p.project.projectName}** (${p.project.platformLabel}) following the planned fix steps:\n${listText}\nMax fix rounds cap: ${ecMaxRounds} round${ecMaxRounds === 1 ? "" : "s"} (stop and ask user before exceeding). Verify each fix live, run blind independent verification, and update Builder Suite live with plain-English status.`;
        const outcome = await sendThreadMessage(prompt);
        if (outcome === "sent") {
          setFeedbackBanner(
            "success",
            "Fix Request Sent ✓",
            `Asked Gemini to fix & blind-verify all ${openBugs.length} bug${openBugs.length === 1 ? "" : "s"}`,
            "Gemini is applying surgical patches and running independent blind verification now. This screen updates automatically.",
            true
          );
          showToast(`Sent fix request for ${openBugs.length} bug(s) to thread ✓`, "success");
        }
        return outcome === "sent" || outcome === "deduped";
      },
      { cooldownMs: 15_000, sendsPrompt: true }
    );

  document.getElementById("btn-ec-fix-all")?.addEventListener("click", handleEcFixAll);
  document.querySelectorAll<HTMLElement>("[data-ec-fix-all]").forEach((btn) => {
    btn.addEventListener("click", handleEcFixAll);
  });

  document.querySelectorAll<HTMLElement>("[data-ec-fix-cause]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cause = btn.dataset.ecFixCause || "";
      const title = btn.dataset.ecFixTitle || cause;
      if (!cause) return;
      return runGuardedAction(
        `ec-fix:${cause}`,
        async () => {
          const p = uiState.payload!;
          const ecMaxRounds = p.workflow.errorCheckerMaxRounds ?? uiState.setup.errorCheckerMaxRounds ?? 3;
          const prompt = `Fix **${cause}** (${title}) in **3. Error Checker** on **${p.project.projectName}**, verify the fix live with blind verification, and update Builder Suite live. Max fix rounds cap: ${ecMaxRounds} round${ecMaxRounds === 1 ? "" : "s"} (stop and ask user before exceeding).`;
          const outcome = await sendThreadMessage(prompt);
          if (outcome === "sent") {
            setFeedbackBanner(
              "success",
              "Fix Request Sent ✓",
              `Asked Gemini to fix ${cause} (${title})`,
              "Gemini is implementing the fix and running live + blind verification now. Updates will appear automatically.",
              true
            );
            showToast(`Sent fix request for ${cause} to thread ✓`, "success");
          }
          return outcome === "sent" || outcome === "deduped";
        },
        { cooldownMs: 15_000, sendsPrompt: true }
      );
    });
  });

  document.getElementById("btn-ec-ask-continue")?.addEventListener("click", () =>
    runGuardedAction(
      "ec-ask-continue",
      async () => {
        const p = uiState.payload!;
        const hs = p.errorChecker?.humanSummary;
        const prompt = hs?.truthfulStatus?.isDone
          ? `Review the current **3. Error Checker** status on **${p.project.projectName}**, summarize any remaining decisions or commit steps, or run a fresh verification check if ready.`
          : `Continue **3. Error Checker** on **${p.project.projectName}** (${p.project.platformLabel}) and update Builder Suite live with plain-English progress and next steps.`;
        const outcome = await sendThreadMessage(prompt);
        if (outcome === "sent") {
          setFeedbackBanner(
            "success",
            "Sent to Gemini ✓",
            hs?.truthfulStatus?.isDone ? "Asked Gemini to review / run a fresh verification check" : "Asked Gemini to continue Error Checker QA",
            "Gemini received your instruction and is working now. This panel will refresh automatically.",
            true
          );
          showToast("Sent request to Antigravity thread ✓", "success");
        }
        return outcome === "sent" || outcome === "deduped";
      },
      { cooldownMs: 15_000, sendsPrompt: true }
    )
  );

  document.querySelectorAll<HTMLElement>("[data-ec-decision-prompt]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const prompt = btn.dataset.ecDecisionPrompt || "";
      const key = btn.dataset.ecDecisionKey || `ec-dec:${prompt.slice(0, 40)}`;
      const choiceLabel = btn.textContent?.trim() || "your decision";
      if (!prompt) return;
      return runGuardedAction(
        key,
        async () => {
          if (uiState.canMessage) {
            const outcome = await sendThreadMessage(prompt);
            if (outcome === "sent") {
              setFeedbackBanner(
                "success",
                "Decision Sent ✓",
                `Sent your choice: "${choiceLabel}"`,
                "Gemini received your ruling and is applying it now. This screen will update automatically once verified.",
                true
              );
              showToast("Sent your decision to Antigravity thread ✓", "success");
            }
            return outcome === "sent" || outcome === "deduped";
          }
          try {
            await navigator.clipboard.writeText(prompt);
            showToast("Copied your decision — paste into chat thread ✓", "success");
          } catch {
            showToast(prompt, "default");
          }
          return true;
        },
        { cooldownMs: uiState.canMessage ? 15_000 : 2500, sendsPrompt: uiState.canMessage }
      );
    });
  });

  document.querySelectorAll<HTMLElement>("[data-ec-decide-cmd]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cmd = btn.dataset.ecDecideCmd || "";
      const key = btn.dataset.ecDecideKey || `ec-decide:${cmd}`;
      if (!cmd) return;
      return runGuardedAction(
        key,
        async () => {
          if (uiState.canMessage) {
            const outcome = await sendThreadMessage(`[Error Checker Owner Ruling] Please apply this ruling: \`${cmd}\``);
            if (outcome === "sent") {
              setFeedbackBanner(
                "success",
                "Ruling Sent ✓",
                "Sent your Error Checker ruling directly to Gemini",
                "Gemini is applying your ruling and updating the ledger now.",
                true
              );
              showToast("Sent ruling directly into conversation thread ✓", "success");
            }
            return outcome === "sent" || outcome === "deduped";
          }
          try {
            await navigator.clipboard.writeText(cmd);
            showToast("Copied Error Checker ruling command ✓", "success");
          } catch {
            showToast(cmd, "default");
          }
          return true;
        },
        { cooldownMs: uiState.canMessage ? 15_000 : 2500, sendsPrompt: uiState.canMessage }
      );
    });
  });

  // ── 4. SECURITY AUDIT EVENTS (WEB APPS ONLY) ──────────────────────────────
  document.querySelectorAll<HTMLElement>("[data-sec-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.secView as SecView;
      if (!next) return;
      uiState.sec.view = next;
      uiState.sec.errorMessage = "";
      render();
    });
  });

  document.querySelectorAll<HTMLElement>("[data-sec-scope]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sc = btn.dataset.secScope as SecScopeMode;
      if (sc !== "repo-only" && sc !== "repo-and-url" && sc !== "url-only") return;
      uiState.sec.scope = sc;
      uiState.sec.configDirty = true;
      uiState.sec.errorMessage = "";
      render();
    });
  });

  document.getElementById("sec-live-url")?.addEventListener("input", (e) => {
    uiState.sec.liveUrl = (e.target as HTMLInputElement).value;
    uiState.sec.configDirty = true;
    uiState.sec.errorMessage = "";
  });

  document.getElementById("sec-extra-urls")?.addEventListener("input", (e) => {
    uiState.sec.extraUrlsText = (e.target as HTMLTextAreaElement).value;
    uiState.sec.configDirty = true;
    uiState.sec.errorMessage = "";
  });

  document.getElementById("chk-sec-allow-local-dev")?.addEventListener("change", (e) => {
    uiState.sec.allowLocalDev = (e.target as HTMLInputElement).checked;
    uiState.sec.configDirty = true;
    uiState.sec.errorMessage = "";
    render();
  });

  document.getElementById("chk-sec-ext-tools")?.addEventListener("change", (e) => {
    uiState.sec.runExternalTools = (e.target as HTMLInputElement).checked;
    uiState.sec.configDirty = true;
  });

  document.getElementById("chk-sec-use-baseline")?.addEventListener("change", (e) => {
    uiState.sec.useBaseline = (e.target as HTMLInputElement).checked;
    uiState.sec.configDirty = true;
  });

  const validateSecLiveUrlInput = (liveUrl: string): string => {
    if (!liveUrl) {
      return uiState.sec.allowLocalDev
        ? "Enter an https:// URL (or http://localhost / 127.0.0.1) before scanning, or switch to Local Codebase Only."
        : "Enter a public https:// URL before scanning (or check 'Allow local dev server' for http://localhost / 127.0.0.1, or switch to Local Codebase Only).";
    }
    if (!uiState.sec.allowLocalDev && !/^https:\/\//i.test(liveUrl)) {
      return "Live URL must start with https:// by default. Check 'Allow local dev server (http://localhost / 127.0.0.1)' to audit a local dev server.";
    }
    if (uiState.sec.allowLocalDev && !/^https?:\/\//i.test(liveUrl)) {
      return "Enter a valid https:// URL or http://localhost / http://127.0.0.1 local dev URL.";
    }
    return "";
  };

  const handleSecRunScan = () => {
    const p = uiState.payload;
    if (!p || p.project.platform !== "web") {
      showToast("4. Security Audit is available exclusively for Web Apps.", "error");
      return;
    }
    const needsUrl = uiState.sec.scope === "repo-and-url" || uiState.sec.scope === "url-only";
    const liveUrl = uiState.sec.liveUrl.trim();
    if (needsUrl) {
      const urlErr = validateSecLiveUrlInput(liveUrl);
      if (urlErr) {
        uiState.sec.errorMessage = urlErr;
        render();
        document.getElementById("sec-live-url")?.focus();
        return;
      }
    }
    const extraUrls = needsUrl ? parseSecExtraUrls(uiState.sec.extraUrlsText) : [];
    return runGuardedAction(
      "sec-run-scan",
      async () => {
        if (!uiState.canServerTools) {
          uiState.sec.errorMessage = "Deterministic security scan requires an active Builder Suite MCP server connection.";
          showToast(uiState.sec.errorMessage, "error");
          return false;
        }
        uiState.sec.scanning = true;
        uiState.sec.errorMessage = "";
        render();
        try {
          const res = await callServer("sec_run_audit", {
            scope: uiState.sec.scope,
            scanRepo: uiState.sec.scope !== "url-only",
            liveUrl: needsUrl ? liveUrl : undefined,
            extraUrls: extraUrls.length > 0 ? extraUrls : undefined,
            allowLocalDev: uiState.sec.allowLocalDev,
            runExternalTools: uiState.sec.runExternalTools,
            skipTls: uiState.sec.skipTls,
            skipDns: uiState.sec.skipDns,
            useBaseline: uiState.sec.useBaseline,
          });
          if (res) {
            uiState.sec.configDirty = false;
            syncDraftsFromPayload(res, false);
          }
          uiState.sec.view = "findings";
          const rep = uiState.payload?.securityAudit?.report;
          const gradeStr = rep ? `Grade ${rep.overall_grade} (${rep.overall_score}/100)` : "Scan complete";
          const countStr = rep ? `${rep.findings?.length || 0} finding${rep.findings?.length === 1 ? "" : "s"} · ${rep.access_points?.length || 0} access point${rep.access_points?.length === 1 ? "" : "s"}` : "";
          setFeedbackBanner(
            "success",
            "Security Scan Complete ✓",
            `${gradeStr}${countStr ? ` · ${countStr}` : ""}`,
            "Review findings, access points, passive posture checks, and the phased P0–P3 hardening plan below."
          );
          showToast(`Security scan complete — ${gradeStr} ✓`, "success");
          return true;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          uiState.sec.errorMessage = msg;
          setFeedbackBanner("error", "Scan Failed", "Could not run deterministic security audit", msg);
          showToast(msg, "error");
          return false;
        } finally {
          uiState.sec.scanning = false;
        }
      },
      { cooldownMs: 2500, setGlobalBusy: true }
    );
  };
  document.getElementById("btn-sec-run-scan")?.addEventListener("click", handleSecRunScan);
  document.getElementById("dock-sec-run-scan")?.addEventListener("click", handleSecRunScan);

  document.getElementById("btn-sec-start-full-audit")?.addEventListener("click", () => {
    const p = uiState.payload;
    if (!p || p.project.platform !== "web") {
      showToast("4. Security Audit is available exclusively for Web Apps.", "error");
      return;
    }
    const needsUrl = uiState.sec.scope === "repo-and-url" || uiState.sec.scope === "url-only";
    const liveUrl = uiState.sec.liveUrl.trim();
    if (needsUrl) {
      const urlErr = validateSecLiveUrlInput(liveUrl);
      if (urlErr) {
        uiState.sec.errorMessage = urlErr;
        render();
        document.getElementById("sec-live-url")?.focus();
        return;
      }
    }
    const extraUrls = needsUrl ? parseSecExtraUrls(uiState.sec.extraUrlsText) : [];
    return runGuardedAction(
      "sec-start-full-audit",
      async () => {
        const scopeLabel =
          uiState.sec.scope === "repo-and-url"
            ? `Codebase + Live HTTPS URL (${liveUrl})`
            : uiState.sec.scope === "url-only"
              ? `Passive Live URL Only (${liveUrl})`
              : "Local Codebase Only (zero live network requests)";
        const upd = await callServer("bs_update_progress", {
          tool: "security-audit",
          kind: "auditing",
          title: `Running 6-Phase Defensive Security Audit on ${p.project.projectName}…`,
          step: `Launching 4. Security Audit (${scopeLabel}) via OWASP 2025 + ASVS 5.0…`,
          percent: 15,
        }).catch(() => null);
        if (upd) syncDraftsFromPayload(upd, false);

        const promptLines = [
          `Start **4. Security Audit (Web Apps Only)** on **${p.project.projectName}** (${p.project.platformLabel}) using the \`security-audit\` skill — strictly defensive, non-exploitative 6-phase 360° wrap-around:`,
          p.project.localPath ? `- Local Folder: \`${p.project.localPath}\`` : null,
          `- Scope: **${scopeLabel}**`,
          needsUrl ? `- Live URL: ${liveUrl}` : null,
          extraUrls.length > 0 ? `- Extra Same-Host Paths: ${extraUrls.join(", ")}` : null,
          `- Options: read-only npm audit=${uiState.sec.runExternalTools ? "ON" : "OFF"}, baseline comparison=${uiState.sec.useBaseline ? "ON" : "OFF"}${
            needsUrl ? `, allowLocalDev=${uiState.sec.allowLocalDev ? "ON" : "OFF"}` : ""
          }`,
          `- Run Phase 2 deterministic scan via \`sec_run_audit\`, then perform Phase 3 deep agentic access-point, BOLA/BFLA, auth, SSRF, API/LLM & business-logic review (promoting confirmed findings via \`sec_record_finding\`), update live progress via \`bs_update_progress\`, and open the results with \`open_builder_suite(screen="security-audit", subview="findings")\`. Never attack, exploit, fuzz, or expose raw secrets.`,
        ]
          .filter(Boolean)
          .join("\n");

        const outcome = await sendThreadMessage(promptLines, "workflow-launch");
        if (outcome === "sent") {
          uiState.sec.errorMessage = "";
          setFeedbackBanner(
            "success",
            "6-Phase Security Audit Started ✓",
            `Gemini is running the full defensive security audit on ${p.project.projectName}`,
            "Phase 2 deterministic checks and Phase 3 agentic BOLA/BFLA & OWASP 2025 / ASVS 5.0 analysis will stream into this panel automatically.",
            true
          );
          showToast("Launched full 6-phase Security Audit in thread ✓", "success");
        }
        return outcome === "sent" || outcome === "deduped";
      },
      { cooldownMs: 15_000, sendsPrompt: true }
    );
  });

  document.querySelectorAll<HTMLElement>("[data-sec-severity]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sev = btn.dataset.secSeverity as SecUiState["severityFilter"];
      if (!sev) return;
      uiState.sec.severityFilter = sev;
      render();
    });
  });

  document.querySelectorAll<HTMLElement>("[data-sec-open-finding]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const fp = el.dataset.secOpenFinding || null;
      if (!fp) return;
      uiState.sec.drawerFingerprint = fp;
      render();
    });
  });

  document.getElementById("btn-sec-close-drawer")?.addEventListener("click", () => {
    uiState.sec.drawerFingerprint = null;
    render();
  });

  document.getElementById("sec-drawer-backdrop")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) {
      uiState.sec.drawerFingerprint = null;
      render();
    }
  });

  const handleSecSaveBaseline = () =>
    runGuardedAction(
      "sec-save-baseline",
      async () => {
        if (!uiState.canServerTools) {
          showToast("Saving baseline requires an active MCP server connection.", "error");
          return false;
        }
        try {
          const res = await callServer("sec_save_baseline", {});
          if (res) syncDraftsFromPayload(res, false);
          setFeedbackBanner(
            "success",
            "Baseline Saved ✓",
            "Locked current security audit snapshot as your regression baseline",
            "Future scans will automatically diff new vs. closed findings and score deltas against this snapshot."
          );
          showToast("Saved security baseline ✓", "success");
          return true;
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), "error");
          return false;
        }
      },
      { cooldownMs: 2500 }
    );
  document.getElementById("btn-sec-save-baseline")?.addEventListener("click", handleSecSaveBaseline);
  document.getElementById("dock-sec-save-baseline")?.addEventListener("click", handleSecSaveBaseline);

  const sendSecFixGroup = (actionKey: string, mode: "crit-high" | "phase-0") =>
    runGuardedAction(
      actionKey,
      async () => {
        const p = uiState.payload!;
        const allFindings: SecurityFinding[] = p.securityAudit?.report?.findings || [];
        const openFindings = allFindings.filter((f) => f.status !== "fixed" && f.status !== "false-positive");
        let targets =
          mode === "phase-0"
            ? openFindings.filter((f) => String(f.hardening_phase || "").toUpperCase() === "P0")
            : openFindings.filter(
                (f) =>
                  String(f.severity || "").toUpperCase() === "CRITICAL" ||
                  String(f.severity || "").toUpperCase() === "HIGH"
              );
        if (targets.length === 0) targets = openFindings.slice(0, 8);
        if (targets.length === 0) {
          showToast("No open findings remain to remediate ✓", "success");
          return false;
        }
        const summaryLines = targets
          .slice(0, 12)
          .map(
            (f, i) =>
              `${i + 1}. [${f.severity} · ${f.hardening_phase || "P1"} · ${f.rule_id}] **${f.title}** at \`${f.location}\` (${[f.owasp_2025, f.asvs_5, f.cwe].filter(Boolean).join(" / ")})`
          )
          .join("\n");
        const heading =
          mode === "phase-0"
            ? `Implement **Phase 0** defensive security fixes (${targets.length} item${targets.length === 1 ? "" : "s"})`
            : `Remediate all **${targets.length} open Critical/High** security finding${targets.length === 1 ? "" : "s"}`;
        const prompt = `${heading} in **4. Security Audit** on **${p.project.projectName}**:\n${summaryLines}\n\nApply minimal, defensive fixes (strictly preserving functionality and zero regressions), mark resolved items via \`sec_update_finding(status="fixed")\`, and re-run \`sec_run_audit\` to verify score improvement.`;
        const outcome = await sendThreadMessage(prompt);
        if (outcome === "sent") {
          setFeedbackBanner(
            "success",
            "Remediation Sent ✓",
            `Asked Gemini to implement ${targets.length} defensive security fix${targets.length === 1 ? "" : "es"}`,
            "Gemini is applying surgical hardening patches and will re-scan to verify the updated security grade.",
            true
          );
          showToast(`Sent ${targets.length} security fix(es) to thread ✓`, "success");
        }
        return outcome === "sent" || outcome === "deduped";
      },
      { cooldownMs: 15_000, sendsPrompt: true }
    );

  document.getElementById("btn-sec-fix-p0")?.addEventListener("click", () => sendSecFixGroup("sec-fix-p0", "crit-high"));
  document.getElementById("dock-sec-fix-p0")?.addEventListener("click", () => sendSecFixGroup("sec-fix-p0", "crit-high"));
  document.getElementById("btn-sec-fix-p0-plan")?.addEventListener("click", () => sendSecFixGroup("sec-fix-p0-plan", "phase-0"));

  document.querySelectorAll<HTMLElement>("[data-sec-fix-one]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const fp = btn.dataset.secFixOne || "";
      const p = uiState.payload;
      const finding = (p?.securityAudit?.report?.findings || []).find((f) => f.fingerprint === fp);
      if (!p || !finding) return;
      return runGuardedAction(
        `sec-fix-one:${fp}`,
        async () => {
          const standards = [finding.owasp_2025, finding.asvs_5, finding.cwe, finding.api_top10, finding.llm_top10]
            .filter(Boolean)
            .join(" · ");
          const prompt = [
            `Fix this **4. Security Audit** finding on **${p.project.projectName}**:`,
            `- Finding: [${finding.severity} · ${finding.hardening_phase || "P1"} · \`${finding.rule_id}\`] **${finding.title}**`,
            `- Fingerprint: \`${finding.fingerprint}\``,
            `- Location: \`${finding.location}\``,
            standards ? `- Standards: ${standards}` : null,
            `- Recommended Defensive Fix: ${finding.remediation}`,
            `Implement the defensive fix cleanly, verify no functional regression, mark it fixed with \`sec_update_finding(fingerprint="${finding.fingerprint}", status="fixed")\`, and re-run \`sec_run_audit\`.`,
          ]
            .filter(Boolean)
            .join("\n");
          const outcome = await sendThreadMessage(prompt);
          if (outcome === "sent") {
            setFeedbackBanner(
              "success",
              "Fix Request Sent ✓",
              `Asked Gemini to fix ${finding.rule_id} (${finding.title})`,
              "Gemini is implementing the defensive hardening fix and will re-verify automatically.",
              true
            );
            showToast(`Sent remediation request for ${finding.rule_id} ✓`, "success");
          }
          return outcome === "sent" || outcome === "deduped";
        },
        { cooldownMs: 15_000, sendsPrompt: true }
      );
    });
  });

  document.querySelectorAll<HTMLElement>("[data-sec-mark-status]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const status = btn.dataset.secMarkStatus as "open" | "confirmed" | "false-positive" | "fixed";
      const fp = btn.dataset.secFingerprint || uiState.sec.drawerFingerprint || "";
      if (!status || !fp) return;
      return runGuardedAction(
        `sec-status:${fp}:${status}`,
        async () => {
          if (!uiState.canServerTools) {
            const list = uiState.payload?.securityAudit?.report?.findings || [];
            const target = list.find((f) => f.fingerprint === fp);
            if (target) target.status = status;
            showToast(`Updated finding status to ${status} ✓`, "success");
            return true;
          }
          try {
            const res = await callServer("sec_update_finding", {
              fingerprint: fp,
              status,
            });
            if (res) syncDraftsFromPayload(res, false);
            const label =
              status === "fixed"
                ? "Marked finding as Fixed ✓"
                : status === "false-positive"
                  ? "Dismissed as False Positive"
                  : "Re-opened finding";
            showToast(label, "success");
            return true;
          } catch (err) {
            showToast(err instanceof Error ? err.message : String(err), "error");
            return false;
          }
        },
        { cooldownMs: 1500 }
      );
    });
  });
}

// ============================================================================
// SEP-1865 MCP APP HANDSHAKE & STANDALONE PREVIEW BOOTSTRAP
// ============================================================================
async function boot(): Promise<void> {
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && uiState.modal) {
      uiState.modal = null;
      uiState.modalError = "";
      render();
    }
  });

  // Support direct static visual QA / screenshot rendering with injected state
  const previewPayload = (window as any).__BUILDER_SUITE_INITIAL_STATE__ as SuitePayload | undefined;
  if (previewPayload) {
    uiState.canMessage = true;
    uiState.canServerTools = false;
    syncDraftsFromPayload(previewPayload, true);
    render();
    return;
  }

  render();

  app.ontoolinput = () => {
    // Keep current view responsive while host executes tool
  };

  app.ontoolresult = (result: any) => {
    if (result?.structuredContent && typeof result.structuredContent === "object") {
      receivedInitialToolResult = true;
      projectPinEpoch++;
      syncDraftsFromPayload(result.structuredContent as SuitePayload, true, true);
      render();
    }
  };

  app.onhostcontextchanged = (ctx: any) => {
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  };

  try {
    await app.connect();
    uiState.connected = true;
    const caps = app.getHostCapabilities() as any;
    uiState.canMessage = Boolean(caps?.message);
    uiState.canContext = Boolean(caps?.updateModelContext);
    uiState.canServerTools = Boolean(caps?.serverTools);

    const ctx = app.getHostContext() as any;
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

    // Give the host's owning-thread `ontoolresult` a brief head start before falling back to `bs_get_state({})`
    if (!receivedInitialToolResult && !uiState.payload && uiState.canServerTools) {
      await new Promise((r) => setTimeout(r, 120));
    }
    if (!receivedInitialToolResult && !uiState.payload && uiState.canServerTools) {
      const epoch = projectPinEpoch;
      const state = await callServer("bs_get_state", {});
      if (state && !receivedInitialToolResult && epoch === projectPinEpoch) {
        syncDraftsFromPayload(state as SuitePayload, true, true);
        render();
      }
    }
  } catch {
    render();
  }
}

boot();

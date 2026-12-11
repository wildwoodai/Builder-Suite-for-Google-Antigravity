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
  BenchmarkSaveLocation,
  BenchmarkSetupMode,
  BranchStrategy,
  ChromeMode,
  CloudAuthStatus,
  CloudBaselineMode,
  CustomBenchmarkState,
  EcView,
  ExternalBenchmarkRepo,
  FbRefinementMode,
  FbView,
  OptCriterion,
  OptView,
  OrchestrationMode,
  PlatformId,
  RefractMode,
  ResumePromptState,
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
  renderResumeSessionPrompt,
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
  computeBenchmarkMixSummary,
  computeOptTotals,
  defaultOptUiState,
  getSupportedCloudProviders,
  isBenchmarkSetupComplete,
  parseExternalRepoUrlDraft,
  renderOptimizerWorkspace,
  selectTopPilotTarget,
  type OptCloudProviderDraft,
  type OptUiState,
} from "./views/optimizer-view";
import {
  normalizeEcDecisionOptions,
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
    completedPercent?: number;
    createdAt?: number;
    tool?: TopScreen;
    sawActiveRun?: boolean;
  },
  mobileDrawerOpen: false,
  modal: null as SuiteModal,
  modalError: "",
  activeResumePrompt: null as ResumePromptState | null,
  launchRefreshMisses: 0,
  launchRefreshKey: "",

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
    view: "table" as FbView,
    search: "",
    priority: "ALL",
    openOnly: false,
    drawerReqId: null as string | null,
    drawerTab: "thread" as "thread" | "diff" | "history",
    composerDraft: "",
    alignFeedbackDraft: "",
    refineChoice: "yes" as "yes" | "no",
    refineMode: "quick" as FbRefinementMode,
    refineBriefDraft: "",
    refineBriefDirty: false,
    refineSelectedOptions: {} as Record<string, string[]>,
    refineCustomDrafts: {} as Record<string, string>,
    refineSpecNotesDraft: "",
    refineSpecNotesDirty: false,
    refineFactsOpen: false,
    refineHistoryOpen: false,
    refineEditingFactId: null as string | null,
    refineFactDrafts: {} as Record<string, string>,
    initializedRefineScopeKey: "",
  } as FbUiState,

  opt: defaultOptUiState(),

  ec: {
    view: "overview" as EcView,
    pillarFilter: "all",
    statusFilter: "all",
    search: "",
    drawerCauseId: null as string | null,
    drawerTabIndex: 0,
    compareSplit: 50,
    pixelZoom: false,
    decisionSelections: {} as Record<string, string>,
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
const dismissedResumeTokens = new Set<string>();

const PROJECT_SCOPED_TOOLS = new Set([
  "bs_get_state",
  "bs_get_context_map",
  "bs_confirm_workflow",
  "bs_update_progress",
  "bs_reset_session",
  "fb_init_contract",
  "fb_switch_contract",
  "fb_get_screenshot",
  "fb_add_note",
  "fb_set_alignment",
  "fb_add_requirement",
  "fb_configure_refinement",
  "fb_answer_refinement",
  "fb_approve_refinement",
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
  "opt_detect_benchmarks",
  "opt_save_benchmark_plan",
  "opt_ui_save_benchmark_plan",
  "opt_approve_custom_benchmark",
  "opt_export_pdf",
  "ec_get_state",
  "ec_get_media",
  "sec_run_audit",
  "sec_record_finding",
  "sec_verify_remediation",
  "sec_update_finding",
  "sec_ui_update_finding",
  "sec_save_baseline",
]);

const OPT_PROJECT_ONLY_TOOLS = new Set([
  "opt_set_assessment_choice",
  "opt_save_criteria",
  "opt_detect_cloud_providers",
  "opt_collect_cloud_baselines",
  "opt_save_cloud_baselines",
  "opt_detect_benchmarks",
  "opt_save_benchmark_plan",
  "opt_ui_save_benchmark_plan",
  "opt_approve_custom_benchmark",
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

function hydrateBenchmarkDraftFromState(
  bench: CustomBenchmarkState | undefined,
  opts: { resetDirty?: boolean } = {}
): void {
  const detected = Array.isArray(bench?.detectedBenchmarks) ? bench.detectedBenchmarks : [];
  const rawMode = bench?.mode;
  const mode: BenchmarkSetupMode =
    rawMode === "existing" || rawMode === "build-custom" || rawMode === "both"
      ? rawMode
      : "build-custom";
  const validKeys = new Set(detected.map((d) => d.command || d.path || d.id).filter(Boolean));
  // Never blindly auto-check all detected scripts; only hydrate explicitly persisted selections.
  const selectedExisting = Array.isArray(bench?.selectedExisting)
    ? bench.selectedExisting.map(String).filter((k) => validKeys.has(k))
    : [];
  const externalRepos: ExternalBenchmarkRepo[] = Array.isArray(bench?.externalRepos)
    ? bench.externalRepos.map((r) => ({ ...r }))
    : [];
  const useRecommended =
    bench?.useRecommendedPackage !== undefined
      ? Boolean(bench.useRecommendedPackage)
      : bench?.confirmed
        ? mode !== "existing"
        : true;
  const includeCustom =
    bench?.includeCustom !== undefined
      ? Boolean(bench.includeCustom)
      : Boolean(bench?.customWorkflow && bench.customWorkflow.trim().length > 0);

  uiState.opt.benchMode = mode;
  uiState.opt.benchUseRecommended = useRecommended;
  uiState.opt.benchIncludeCustom = includeCustom;
  uiState.opt.benchExternalRepos = externalRepos;
  uiState.opt.benchExtUrlError = "";
  uiState.opt.benchPublishToGithub =
    bench?.publishToGithubAtEnd !== undefined ? Boolean(bench.publishToGithubAtEnd) : true;
  uiState.opt.benchGithubRepoName =
    typeof bench?.githubPublishRepoName === "string" && bench.githubPublishRepoName.trim()
      ? bench.githubPublishRepoName.trim()
      : bench?.recommendedPackage?.packageSlug || "";
  uiState.opt.benchGithubVisibility = bench?.githubPublishVisibility === "private" ? "private" : "public";
  uiState.opt.benchSelectedExisting = selectedExisting;
  uiState.opt.benchCustomName = typeof bench?.customName === "string" ? bench.customName : "";
  uiState.opt.benchCustomWorkflow = typeof bench?.customWorkflow === "string" ? bench.customWorkflow : "";
  uiState.opt.benchCustomMetric = typeof bench?.customMetric === "string" ? bench.customMetric : "";
  uiState.opt.benchCustomUnit = typeof bench?.customUnit === "string" ? bench.customUnit : "";
  uiState.opt.benchCustomDirection = bench?.customDirection === "maximize" ? "maximize" : "minimize";
  uiState.opt.benchCustomWorkload = typeof bench?.customWorkload === "string" ? bench.customWorkload : "";
  uiState.opt.benchSaveLocation = bench?.saveLocation === "campaign-only" ? "campaign-only" : "repo-benchmarks";
  if (opts.resetDirty) {
    uiState.opt.benchDirty = false;
    uiState.opt.benchExtUrlDraft = "";
    uiState.opt.benchExtNotesDraft = "";
  }
}

function resetLocalOptBenchmarkDrafts(): void {
  const fresh = defaultOptUiState();
  uiState.opt.benchMode = fresh.benchMode;
  uiState.opt.benchUseRecommended = fresh.benchUseRecommended;
  uiState.opt.benchIncludeCustom = fresh.benchIncludeCustom;
  uiState.opt.benchExternalRepos = [];
  uiState.opt.benchExtUrlDraft = "";
  uiState.opt.benchExtNotesDraft = "";
  uiState.opt.benchExtUrlError = "";
  uiState.opt.benchPublishToGithub = fresh.benchPublishToGithub;
  uiState.opt.benchGithubRepoName = "";
  uiState.opt.benchGithubVisibility = "public";
  uiState.opt.benchSelectedExisting = [];
  uiState.opt.benchCustomName = "";
  uiState.opt.benchCustomWorkflow = "";
  uiState.opt.benchCustomMetric = "";
  uiState.opt.benchCustomUnit = "";
  uiState.opt.benchCustomDirection = "minimize";
  uiState.opt.benchCustomWorkload = "";
  uiState.opt.benchSaveLocation = "repo-benchmarks";
  uiState.opt.benchRevisionNotes = "";
  uiState.opt.benchDetecting = false;
  uiState.opt.benchDirty = false;
  uiState.opt.benchHydratedScope = "";
  uiState.opt.benchEditMode = false;
}

function optCriteriaWizardComplete(payload: SuitePayload | null): boolean {
  if (!payload?.optimizer) return false;
  const c = payload.optimizer.criteria;
  const cb = payload.optimizer.cloudBaselines;
  const bench = payload.optimizer.customBenchmark;
  if (!c?.confirmed) return false;
  if (c.goals?.cost && !cb?.confirmed) return false;
  if (!isBenchmarkSetupComplete(bench)) return false;
  return true;
}

function isFbRefinementPendingAfterGoals(payload: SuitePayload | null): boolean {
  return Boolean(
    payload?.workflow?.tools?.featureBuilder &&
      !payload?.featureBuilder?.hasContract &&
      (payload?.featureBuilder?.refinement?.status || "idle") === "idle"
  );
}

function resetLocalFbRefinementDrafts(taskBrief = "", mode: FbRefinementMode = "quick", userNotes = ""): void {
  uiState.fb.refineChoice = "yes";
  uiState.fb.refineMode = mode;
  uiState.fb.refineBriefDraft = taskBrief;
  uiState.fb.refineBriefDirty = false;
  uiState.fb.refineSelectedOptions = {};
  uiState.fb.refineCustomDrafts = {};
  uiState.fb.refineSpecNotesDraft = userNotes;
  uiState.fb.refineSpecNotesDirty = false;
  uiState.fb.refineFactsOpen = false;
  uiState.fb.refineHistoryOpen = false;
  uiState.fb.refineEditingFactId = null;
  uiState.fb.refineFactDrafts = {};
}

function buildFbWorkflowContextLines(p: SuitePayload): string[] {
  const proj = p.project;
  const wf = p.workflow;
  const hasGitRepo = Boolean(proj.isGitRepo || proj.branch || proj.sourceType === "github");
  const currentBranch = proj.branch || "main";
  const branchDirective = !hasGitRepo
    ? null
    : wf.branchStrategy === "new"
      ? `- Git Branch: Create and switch to new branch \`${wf.targetBranch || suggestDefaultBranchName(uiState.setup)}\` from \`${wf.currentBranch || currentBranch}\` before editing any files.`
      : wf.branchStrategy === "existing"
        ? `- Git Branch: Switch to existing branch \`${wf.targetBranch || currentBranch}\` before editing any files (protect any uncommitted changes first).`
        : `- Git Branch: Stay on current branch \`${wf.currentBranch || currentBranch}\` (do not switch branches).`;

  const orchMode = wf.orchestrationMode || uiState.setup.orchestrationMode || "swarm-teamwork";
  const orchDirective =
    orchMode === "single"
      ? "- Multi-Agent Execution: **Single Agent** (run sequentially in this thread without spawning `/swarm` or `/teamwork`)."
      : orchMode === "swarm"
        ? "- Multi-Agent Execution: **/swarm Only** — explicitly use Antigravity's native `swarm` tool (`swarm(action=\"title\")` + `swarm(action=\"add\")` with `model` omitted and `workspace=\"share\"` for disjoint authors / `inherit` for verifiers)."
        : orchMode === "teamwork"
          ? "- Multi-Agent Execution: **/teamwork Only** — delegate execution via `invoke_subagent(TypeName=\"teamwork\", Model=\"inherit\", Prompt=\"[skip-interview] ...\")` (falling back to native `swarm` if unavailable)."
          : "- Multi-Agent Execution: **/swarm + /teamwork (Default)** — explicitly use Antigravity's native `swarm` tool (parallel shared-board workers, `model` omitted) for live discovery/building/blind QA AND `invoke_subagent(TypeName=\"teamwork\", Model=\"inherit\", Prompt=\"[skip-interview] ...\")` for heavy autonomous campaigns, keeping zero file collisions and zero autonomous `git commit`.";

  const optConfirmed = Boolean(p.optimizer?.criteria?.confirmed || wf.optimizationCriteria?.confirmed);
  const criteriaLines = wf.tools.optimizer && optConfirmed ? buildOptCriteriaPromptLines(p) : [];
  const downstream = (wf.order || []).filter((id) => id !== "feature-builder");
  const downstreamLine =
    downstream.length > 0
      ? `- Downstream Stages After Feature Builder: ${downstream
          .map((id) =>
            id === "optimizer"
              ? "2. Optimizer"
              : id === "security-audit"
                ? "4. Security Audit"
                : "3. Error Checker"
          )
          .join(" → ")}`
      : null;

  return [
    proj.localPath ? `- Local Folder: \`${proj.localPath}\`` : null,
    proj.githubUrl ? `- GitHub Repo: ${proj.githubUrl}` : null,
    branchDirective,
    orchDirective,
    downstreamLine,
    ...criteriaLines,
  ].filter((x): x is string => Boolean(x));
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
  const bench = payload.optimizer?.customBenchmark;
  if (bench?.confirmed) {
    const modeDesc =
      bench.mode === "existing"
        ? "Existing / External Benchmark(s)"
        : bench.mode === "both"
          ? "Combined Benchmark Stack (Unified/Custom + Existing/External)"
          : "Unified / Custom Hash-Locked Benchmark Package";
    lines.push(`- Confirmed Benchmark Mode: **${modeDesc}** (status: \`${bench.status}\`, save: \`${bench.saveLocation}\`)`);
    if (bench.useRecommendedPackage && bench.recommendedPackage?.name) {
      lines.push(`- Recommended Unified Benchmark Package: **${bench.recommendedPackage.name}** (\`${bench.recommendedPackage.packageSlug}\`)`);
    }
    const activeExt = (bench.externalRepos || []).filter((r) => r && r.enabled !== false);
    if (activeExt.length > 0) {
      lines.push(
        `- External GitHub Benchmark Repos (clone read-only to isolated scratch dir): ${activeExt
          .map((r) => `${r.url}${r.notes ? ` (${r.notes})` : ""}`)
          .join(", ")}`
      );
    }
    if (bench.selectedExisting?.length && (bench.mode === "existing" || bench.mode === "both")) {
      lines.push(`- Confirmed Existing Repo Benchmarks: ${bench.selectedExisting.map((c) => `\`${c}\``).join(", ")}`);
    }
    if (bench.proposedCommand && (bench.mode === "build-custom" || bench.mode === "both")) {
      lines.push(`- Locked Benchmark Command: \`${bench.proposedCommand}\``);
    }
    if (bench.calibration?.median != null) {
      const unit = bench.customUnit ? ` ${bench.customUnit}` : "";
      const cvPart = bench.calibration.cvPct != null ? `, CV=${bench.calibration.cvPct}%` : "";
      lines.push(
        `- Calibrated Baseline (${bench.calibration.count}× runs): Median \`${bench.calibration.median}${unit}\`${cvPart} (${bench.calibration.stable ? "Stable" : "High Variance"})`
      );
    }
    const lockedKeys = Object.keys(bench.lockedFiles || {});
    if (lockedKeys.length > 0) {
      lines.push(
        `- SHA-256 Hash-Locked Benchmark Files (READ-ONLY — NEVER MODIFY): ${lockedKeys
          .map((k) => `\`${k}\` (${String(bench.lockedFiles[k]).slice(0, 12)}…)`)
          .join(", ")}`
      );
    }
    if (bench.publishToGithubAtEnd && bench.mode !== "existing") {
      lines.push(
        `- Standalone GitHub Benchmark Publishing: **Offer at optimization conclusion** (suggested repo: \`${bench.githubPublishRepoName || bench.recommendedPackage?.packageSlug || "app-benchmark"}\`, visibility: \`${bench.githubPublishVisibility || "public"}\`; run privacy/hygiene check first and require explicit user confirmation).`
      );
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
      activity: payload.activity ? { ...payload.activity, updatedAt: "" } : null,
      lastCompletedActivity: payload.lastCompletedActivity,
      agentNote: payload.agentNote,
      resumePromptToken: payload.resumePrompt?.token || "",
      featureBuilder: payload.featureBuilder
        ? {
            ...payload.featureBuilder,
            refinement: payload.featureBuilder.refinement
              ? { ...payload.featureBuilder.refinement, updatedAt: "" }
              : null,
          }
        : null,
      optimizer: payload.optimizer
        ? {
            ...payload.optimizer,
            updated_at: "",
            customBenchmark: payload.optimizer.customBenchmark
              ? { ...payload.optimizer.customBenchmark, checkedAt: "" }
              : null,
          }
        : null,
      errorChecker: payload.errorChecker,
      securityAudit: payload.securityAudit,
    });
  } catch {
    return String(Date.now());
  }
}

// ============================================================================
// FOCUS-SAFE EDITING GUARD & NATIVE / WEB VOICE DICTATION CONTROLLER
// ============================================================================
let deferredRenderAfterBlur = false;
let blurFlushBound = false;

interface DictationClientState {
  active: boolean;
  starting: boolean;
  mode: "none" | "native" | "web-speech";
  targetId: string;
  sessionId: string;
  baseText: string;
  lastTranscript: string;
  startedAt: number;
  pollTimer: number | null;
  tickTimer: number | null;
  webRec: any;
  rms: number;
}

const dictationState: DictationClientState = {
  active: false,
  starting: false,
  mode: "none",
  targetId: "",
  sessionId: "",
  baseText: "",
  lastTranscript: "",
  startedAt: 0,
  pollTimer: null,
  tickTimer: null,
  webRec: null,
  rms: 0,
};

function isUserActivelyEditingText(): boolean {
  if (dictationState.active || dictationState.starting) return true;
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const t = ((el as HTMLInputElement).type || "text").toLowerCase();
    return !["checkbox", "radio", "button", "submit", "reset", "hidden"].includes(t);
  }
  return Boolean(el.isContentEditable);
}

function renderStatusRegionInPlace(): void {
  const slot = document.getElementById("bs-live-status-region");
  if (!slot) return;
  slot.innerHTML = `${renderActionFeedbackBanner()}${renderActivityStrip()}`;
  document.getElementById("btn-dismiss-feedback")?.addEventListener("click", () => {
    uiState.feedbackBanner = null;
    renderStatusRegionInPlace();
    syncLivePolling();
  });
}

function joinDictatedText(base: string, spoken: string): string {
  const cleanSpoken = String(spoken || "").trim();
  if (!cleanSpoken) return base;
  const trimmedBase = String(base || "").trimEnd();
  if (!trimmedBase) return cleanSpoken;
  const sep = /[\s\n]$/.test(base) ? "" : " ";
  return `${trimmedBase}${sep}${cleanSpoken}`;
}

function applyDictationToField(targetId: string, text: string): void {
  const el = document.getElementById(targetId) as HTMLTextAreaElement | HTMLInputElement | null;
  if (!el) return;
  const combined = joinDictatedText(dictationState.baseText, text);
  if (el.value !== combined) {
    el.value = combined;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    if (el instanceof HTMLTextAreaElement) {
      el.scrollTop = el.scrollHeight;
    }
  }
}

function syncDictationButtonsInPlace(): void {
  document.querySelectorAll<HTMLButtonElement>("button[data-dictate-target]").forEach((btn) => {
    const id = btn.dataset.dictateTarget || "";
    const isMe = Boolean(id && id === dictationState.targetId && (dictationState.active || dictationState.starting));
    const iconEl = btn.querySelector<HTMLElement>(".mf-dictate-icon");
    const labelEl = btn.querySelector<HTMLElement>(".mf-dictate-label");
    btn.classList.toggle("mf-dictate-btn--listening", isMe && dictationState.active);
    btn.classList.toggle("mf-dictate-btn--starting", isMe && dictationState.starting && !dictationState.active);
    btn.setAttribute("aria-pressed", isMe ? "true" : "false");
    btn.style.setProperty("--mic-level", isMe && dictationState.active ? String(Math.max(0.18, dictationState.rms)) : "0");
    if (iconEl) {
      iconEl.innerHTML = isMe && dictationState.active ? ICONS.micStop : ICONS.mic;
    }
    if (labelEl) {
      if (isMe && dictationState.starting && !dictationState.active) {
        labelEl.textContent = "Starting mic…";
      } else if (isMe && dictationState.active) {
        const sec = Math.max(0, Math.floor((Date.now() - dictationState.startedAt) / 1000));
        const mm = Math.floor(sec / 60);
        const ss = String(sec % 60).padStart(2, "0");
        labelEl.textContent = `Stop · ${mm}:${ss}`;
      } else {
        labelEl.textContent = "Dictate";
      }
    }
  });
}

function clearDictationTimers(): void {
  if (dictationState.pollTimer !== null) {
    clearInterval(dictationState.pollTimer);
    dictationState.pollTimer = null;
  }
  if (dictationState.tickTimer !== null) {
    clearInterval(dictationState.tickTimer);
    dictationState.tickTimer = null;
  }
}

async function stopActiveDictation(silent = false): Promise<void> {
  const prevMode = dictationState.mode;
  const prevTarget = dictationState.targetId;
  const prevSession = dictationState.sessionId;
  const prevWebRec = dictationState.webRec;

  clearDictationTimers();
  dictationState.active = false;
  dictationState.starting = false;
  dictationState.mode = "none";
  dictationState.sessionId = "";
  dictationState.webRec = null;
  dictationState.rms = 0;

  if (prevMode === "web-speech" && prevWebRec) {
    try {
      prevWebRec.onend = null;
      prevWebRec.onerror = null;
      prevWebRec.stop();
    } catch {
      // ignore
    }
  } else if (prevMode === "native" && prevSession && uiState.canServerTools) {
    try {
      const res = await callServer("bs_ui_dictate_stop", { sessionId: prevSession });
      const finalTxt = String(res?.finalText || res?.text || dictationState.lastTranscript || "").trim();
      if (finalTxt && prevTarget) {
        applyDictationToField(prevTarget, finalTxt);
      }
    } catch {
      // ignore stop errors
    }
  }

  dictationState.targetId = "";
  dictationState.lastTranscript = "";
  syncDictationButtonsInPlace();
  if (!silent && prevTarget) {
    const el = document.getElementById(prevTarget) as HTMLTextAreaElement | HTMLInputElement | null;
    if (el) el.focus({ preventScroll: true });
  }
  if (deferredRenderAfterBlur && !isUserActivelyEditingText()) {
    deferredRenderAfterBlur = false;
    render();
  }
}

function startWebSpeechFallback(targetId: string): boolean {
  const SpeechCtor = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  if (!SpeechCtor) return false;
  try {
    const rec = new SpeechCtor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = navigator.language || "en-US";
    let committed = "";

    rec.onstart = () => {
      dictationState.active = true;
      dictationState.starting = false;
      dictationState.mode = "web-speech";
      dictationState.startedAt = Date.now();
      dictationState.rms = 0.45;
      syncDictationButtonsInPlace();
      dictationState.tickTimer = window.setInterval(() => {
        if (dictationState.active) syncDictationButtonsInPlace();
      }, 500);
    };

    rec.onresult = (ev: any) => {
      let interim = "";
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const chunk = ev.results[i]?.[0]?.transcript || "";
        if (ev.results[i]?.isFinal) committed = joinDictatedText(committed, chunk);
        else interim += chunk;
      }
      const full = joinDictatedText(committed, interim);
      dictationState.lastTranscript = full;
      dictationState.rms = interim ? 0.85 : 0.35;
      applyDictationToField(targetId, full);
      syncDictationButtonsInPlace();
    };

    rec.onerror = (ev: any) => {
      const code = String(ev?.error || "");
      stopActiveDictation(true);
      if (code === "not-allowed" || code === "service-not-allowed") {
        showToast("Microphone blocked in webview — enable macOS Microphone for Antigravity or press Fn twice to dictate.", "error");
      } else if (code !== "aborted" && code !== "no-speech") {
        showToast(`Voice dictation stopped (${code || "unavailable"}). Tip: press Fn twice for macOS Dictation.`, "error");
      }
    };

    rec.onend = () => {
      if (dictationState.active && dictationState.mode === "web-speech") {
        stopActiveDictation(true);
      }
    };

    dictationState.webRec = rec;
    rec.start();
    return true;
  } catch {
    return false;
  }
}

async function toggleDictationForField(targetId: string): Promise<void> {
  if (!targetId) return;
  if ((dictationState.active || dictationState.starting) && dictationState.targetId === targetId) {
    await stopActiveDictation(false);
    return;
  }
  if (dictationState.active || dictationState.starting) {
    await stopActiveDictation(true);
  }

  const field = document.getElementById(targetId) as HTMLTextAreaElement | HTMLInputElement | null;
  if (!field) return;
  field.focus({ preventScroll: true });

  dictationState.starting = true;
  dictationState.targetId = targetId;
  dictationState.baseText = field.value || "";
  dictationState.lastTranscript = "";
  dictationState.startedAt = Date.now();
  syncDictationButtonsInPlace();

  // Primary path: native local MCP server dictation (macOS Apple Speech on-device — works inside sandboxed MCP iframes!)
  if (uiState.canServerTools) {
    try {
      const res = await callServer("bs_ui_dictate_start", {
        fieldId: targetId,
        locale: navigator.language || "en-US",
      });
      if (res?.ok && res.sessionId) {
        dictationState.starting = false;
        dictationState.active = true;
        dictationState.mode = "native";
        dictationState.sessionId = String(res.sessionId);
        dictationState.startedAt = Date.now();
        dictationState.rms = Number(res.rms || 0.25);
        syncDictationButtonsInPlace();
        showToast(res.onDevice ? "Listening (on-device macOS Speech) — click Stop when done." : "Listening — click Stop when done.", "success");

        let pollBusy = false;
        dictationState.pollTimer = window.setInterval(async () => {
          if (!dictationState.active || dictationState.mode !== "native" || pollBusy) return;
          pollBusy = true;
          try {
            const st = await callServer("bs_ui_dictate_poll", { sessionId: dictationState.sessionId });
            if (!dictationState.active) return;
            if (st?.text) {
              dictationState.lastTranscript = String(st.text);
              applyDictationToField(targetId, dictationState.lastTranscript);
            }
            if (typeof st?.rms === "number") {
              dictationState.rms = st.rms;
            }
            syncDictationButtonsInPlace();
            if (st?.active === false) {
              if (st.errorMessage && !st.finalText) {
                showToast(String(st.errorMessage), "error");
              }
              await stopActiveDictation(true);
            }
          } catch {
            // keep listening on transient poll error
          } finally {
            pollBusy = false;
          }
        }, 320);

        dictationState.tickTimer = window.setInterval(() => {
          if (dictationState.active) syncDictationButtonsInPlace();
        }, 500);
        return;
      }

      // If native returned an explicit macOS permission denial, surface the actionable fix instead of silent failure
      if (res?.code === "MIC_DENIED" || res?.code === "SPEECH_DENIED") {
        dictationState.starting = false;
        dictationState.targetId = "";
        syncDictationButtonsInPlace();
        showToast(String(res.message || "Enable Microphone & Speech Recognition in macOS System Settings, or press Fn twice."), "error");
        return;
      }
    } catch {
      // fall through cleanly to Web Speech API fallback
    }
  }

  // Secondary path: browser Web Speech API (Chrome / Edge / standalone preview / non-macOS)
  if (startWebSpeechFallback(targetId)) {
    return;
  }

  dictationState.starting = false;
  dictationState.targetId = "";
  syncDictationButtonsInPlace();
  showToast("Voice dictation isn't enabled in this window yet — press Fn twice to use macOS Dictation right inside this box.", "default");
}

function parseSecExtraUrls(raw: string): string[] {
  return String(raw || "")
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 5);
}

let lastRenderedPageKey = "";
let pendingScrollToTop = false;
let scrollTopRaf1: number | null = null;
let scrollTopRaf2: number | null = null;

function getActivePageKey(): string {
  if (uiState.activeResumePrompt) return "resume-prompt";
  const s = uiState.screen;
  if (s === "feature-builder") {
    if (uiState.fb.view === "refine") {
      const ref = uiState.payload?.featureBuilder?.refinement;
      const refStatus = ref?.status || "idle";
      const histLen = Array.isArray(ref?.history) ? ref.history.length : 0;
      const pendingKey = ref?.pendingQuestion?.id || (ref?.awaitingAgent ? "awaiting" : "none");
      return `fb:refine:${refStatus}:${histLen}:${pendingKey}`;
    }
    return `fb:${uiState.fb.view}`;
  }
  if (s === "optimizer") {
    if (uiState.opt.view === "benchmark-setup") {
      const benchStatus = uiState.payload?.optimizer?.customBenchmark?.status || "idle";
      return `opt:benchmark-setup:${benchStatus}:${uiState.opt.benchEditMode ? "edit" : "view"}`;
    }
    return `opt:${uiState.opt.view}`;
  }
  if (s === "error-checker") return `ec:${uiState.ec.view}`;
  if (s === "security-audit") return `sec:${uiState.sec.view}`;
  return s;
}

function cancelScheduledScrollToTop(): void {
  if (scrollTopRaf1 !== null) {
    window.cancelAnimationFrame(scrollTopRaf1);
    scrollTopRaf1 = null;
  }
  if (scrollTopRaf2 !== null) {
    window.cancelAnimationFrame(scrollTopRaf2);
    scrollTopRaf2 = null;
  }
}

function scrollViewportToTop(): void {
  window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  if (document.documentElement) {
    document.documentElement.scrollTop = 0;
    document.documentElement.scrollLeft = 0;
  }
  if (document.body) {
    document.body.scrollTop = 0;
    document.body.scrollLeft = 0;
  }
  const scrollingEl = document.scrollingElement;
  if (scrollingEl) {
    scrollingEl.scrollTop = 0;
    scrollingEl.scrollLeft = 0;
  }
  document
    .querySelectorAll<HTMLElement>(".mf-stage, .mf-shell, .mf-workspace-col, .mf-content-moat, .mf-content-pane")
    .forEach((el) => {
      if (el.scrollTop > 0) el.scrollTop = 0;
    });
  // Also bring the top-of-document sentinel into view so an auto-resized MCP App iframe
  // inside a scrollable host Side Pane container resets the outer pane scroll to the top too.
  try {
    const topAnchor = document.getElementById("bs-scroll-top-anchor") || document.getElementById("app");
    topAnchor?.scrollIntoView({ behavior: "auto", block: "start", inline: "nearest" });
  } catch {
    // ignore in restricted environments
  }
}

function scheduleScrollViewportToTop(): void {
  cancelScheduledScrollToTop();
  scrollViewportToTop();
  scrollTopRaf1 = window.requestAnimationFrame(() => {
    scrollTopRaf1 = null;
    scrollViewportToTop();
    scrollTopRaf2 = window.requestAnimationFrame(() => {
      scrollTopRaf2 = null;
      scrollViewportToTop();
    });
  });
}

function navigateToScreen(nextScreen: TopScreen): void {
  if (uiState.activeResumePrompt) {
    dismissedResumeTokens.add(uiState.activeResumePrompt.token);
    uiState.activeResumePrompt = null;
  }
  const prevScreen = uiState.screen;
  uiState.screen = nextScreen;
  if (nextScreen !== prevScreen) {
    pendingScrollToTop = true;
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

  // Hydrate Feature Builder refinement local drafts once per project scope (so live polls NEVER wipe user typing/selections!)
  const fb = payload.featureBuilder;
  const fbRef = fb?.refinement;
  const fbScopeKey = `${p.localPath || p.githubUrl || p.sourceType || "none"}::${p.projectName || ""}`;
  const isNewFbScope = !prev || projectChanged || uiState.fb.initializedRefineScopeKey !== fbScopeKey;
  if (isNewFbScope) {
    uiState.fb.initializedRefineScopeKey = fbScopeKey;
    resetLocalFbRefinementDrafts(
      fbRef?.taskBrief || wf.taskBrief || "",
      fbRef?.mode === "deep" ? "deep" : "quick",
      fbRef?.userNotes || ""
    );
    const refStatus = fbRef?.status || "idle";
    if (!fb?.hasContract && (refStatus === "idle" || refStatus === "interviewing" || refStatus === "spec-ready")) {
      uiState.fb.view = "refine";
    } else if (fb?.hasContract) {
      uiState.fb.view = "table";
    }
  } else {
    if (
      !uiState.fb.refineBriefDirty &&
      fbRef &&
      prev?.featureBuilder?.refinement?.taskBrief !== fbRef.taskBrief
    ) {
      uiState.fb.refineBriefDraft = fbRef.taskBrief || wf.taskBrief || "";
    }
    if (
      !uiState.fb.refineSpecNotesDirty &&
      fbRef &&
      prev?.featureBuilder?.refinement?.userNotes !== fbRef.userNotes
    ) {
      uiState.fb.refineSpecNotesDraft = fbRef.userNotes || "";
    }
    if (prev && !prev.featureBuilder?.hasContract && fb?.hasContract && !payload.focusSubview) {
      uiState.fb.view = "table";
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

    uiState.opt.benchHydratedScope = optScopeKey;
    uiState.opt.benchEditMode = false;
    uiState.opt.benchRevisionNotes = "";
    hydrateBenchmarkDraftFromState(opt?.customBenchmark, { resetDirty: true });

    if (!opt?.has_campaign) {
      if (!c?.confirmed) uiState.opt.view = "criteria";
      else if (c.goals?.cost && !cb?.confirmed) uiState.opt.view = "cloud";
      else if (!isBenchmarkSetupComplete(opt?.customBenchmark)) uiState.opt.view = "benchmark-setup";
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
    const bench = opt?.customBenchmark;
    const prevBench = prev?.optimizer?.customBenchmark;
    if (bench && prevBench?.status === "designing" && bench.status === "ready-for-approval") {
      uiState.opt.benchEditMode = false;
    }
    if (
      !uiState.opt.benchDirty &&
      bench &&
      (uiState.opt.benchHydratedScope !== optScopeKey ||
        prevBench?.updatedAt !== bench.updatedAt ||
        prevBench?.status !== bench.status ||
        (prevBench?.detectedBenchmarks?.length ?? 0) !== (bench.detectedBenchmarks?.length ?? 0))
    ) {
      uiState.opt.benchHydratedScope = optScopeKey;
      hydrateBenchmarkDraftFromState(bench);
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

  if (projectChanged) {
    uiState.ec.decisionSelections = {};
  } else if (payload.errorChecker?.hasSession) {
    const activeDecs: any[] = payload.errorChecker?.humanSummary?.decisionsNeeded || [];
    const nextSel: Record<string, string> = {};
    for (const dec of activeDecs) {
      const picked = uiState.ec.decisionSelections[dec.id];
      if (!picked) continue;
      const opts = normalizeEcDecisionOptions(dec);
      if (opts.some((o) => o.id === picked)) {
        nextSel[dec.id] = picked;
      }
    }
    uiState.ec.decisionSelections = nextSel;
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
    if (
      uiState.screen === "feature-builder" &&
      ["refine", "table", "board", "gates", "verified"].includes(payload.focusSubview)
    ) {
      uiState.fb.view = payload.focusSubview as FbView;
    }
    if (
      uiState.screen === "optimizer" &&
      ["criteria", "cloud", "benchmark-setup", "targets", "roi", "tuning", "benchmarks", "wins"].includes(
        payload.focusSubview
      )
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

  // Handle "Continue previous session or Start Over?" prompt cleanly
  if (payload.reset || payload.activity?.active) {
    if (uiState.activeResumePrompt) dismissedResumeTokens.add(uiState.activeResumePrompt.token);
    uiState.activeResumePrompt = null;
  } else if (payload.resumePrompt && !dismissedResumeTokens.has(payload.resumePrompt.token)) {
    uiState.activeResumePrompt = payload.resumePrompt;
  } else if (forceScreen && explicitFocusScreen && !payload.resumePrompt) {
    if (uiState.activeResumePrompt) dismissedResumeTokens.add(uiState.activeResumePrompt.token);
    uiState.activeResumePrompt = null;
  }

  const nextLaunchKey = `${p.localPath || p.githubUrl || p.projectName || ""}|${uiState.screen}|${payload.lastCompletedActivity?.completedAt || ""}`;
  const prevDoneAt = prev?.lastCompletedActivity?.completedAt || "";
  const nextDoneAt = payload.lastCompletedActivity?.completedAt || "";
  if (nextLaunchKey !== uiState.launchRefreshKey || !isActiveToolMissingArtifact(payload)) {
    uiState.launchRefreshKey = nextLaunchKey;
    uiState.launchRefreshMisses = 0;
    autoSyncUnchangedTicks = 0;
  }
  if (
    uiState.canServerTools &&
    getLaunchSyncState(payload).autoSyncing &&
    (!prev || prevDoneAt !== nextDoneAt)
  ) {
    scheduleImmediateAutoSyncCheck();
  }

  reconcileFeedbackBannerWithPayload(payload);
}

function humanizeProgressBannerText(
  rawTitle: string | undefined,
  rawStep: string | undefined,
  rawDetail: string | undefined,
  fallbackTitle: string,
  fallbackDetail: string
): { title: string; detail: string } {
  const isRawSlug = (s: string) => /^[a-z0-9_-]{1,22}$/.test(s);
  const slugTitles: Record<string, { title: string; detail: string }> = {
    refine: {
      title: "Refining your task & preparing the next step…",
      detail: "Gemini is checking your codebase and your answer to keep the next step crisp.",
    },
    interview: {
      title: "Preparing the next refinement question…",
      detail: "Studying your repo first so you never get asked anything already answered in code.",
    },
    spec: {
      title: "Compiling your plain-English plan & task list…",
      detail: "Turning your locked choices into short readable bullets and planned build steps.",
    },
    tasks: {
      title: "Turning your prompt into a verified task list…",
      detail: "Breaking your request into clear tasks in 2. Tasks automatically.",
    },
    baseline: {
      title: "Capturing your pre-change baseline…",
      detail: "Saving current layout & working features so nothing regresses while building.",
    },
    build: {
      title: "Building & verifying tasks…",
      detail: "Watch live spinners and green checkmarks update in 2. Tasks below.",
    },
    verify: {
      title: "Running live verification checks…",
      detail: "Checking real app behavior, screenshots, and zero regressions.",
    },
    discover: {
      title: "Studying codebase & researching lossless wins…",
      detail: "Mapping bottlenecks and evidence-backed optimization targets.",
    },
    benchmark: {
      title: "Running & calibrating benchmarks…",
      detail: "Measuring real end-to-end user waits cleanly.",
    },
    qa: {
      title: "Running 4-pillar Error Checker audit…",
      detail: "Testing user flows, UI adherence, and state invariants.",
    },
    audit: {
      title: "Running defensive Security Audit…",
      detail: "Checking static rules, access points, and security posture.",
    },
  };
  const t = String(rawTitle || "").trim();
  const s = String(rawStep || "").trim();
  const d = String(rawDetail || "").trim();
  const tSlug = slugTitles[t.toLowerCase()];
  const sSlug = slugTitles[s.toLowerCase()];

  // Never overwrite a rich human-readable fallback title with a cryptic 1-word slug like "refine"
  let nextTitle = fallbackTitle;
  if (t && !isRawSlug(t)) nextTitle = t;
  else if (tSlug && (!fallbackTitle || isRawSlug(fallbackTitle))) nextTitle = tSlug.title;

  let nextDetail = fallbackDetail;
  if (d && !isRawSlug(d) && d.toLowerCase() !== nextTitle.toLowerCase()) nextDetail = d;
  else if (s && !isRawSlug(s) && s.toLowerCase() !== nextTitle.toLowerCase()) nextDetail = s;
  else if (sSlug && (!fallbackDetail || isRawSlug(fallbackDetail) || fallbackDetail.toLowerCase() === nextTitle.toLowerCase())) {
    nextDetail = sSlug.detail;
  } else if (nextDetail.toLowerCase() === nextTitle.toLowerCase()) {
    nextDetail = "Live progress updates here automatically.";
  }

  return { title: nextTitle, detail: nextDetail };
}

function reconcileFeedbackBannerWithPayload(payload: SuitePayload | null): void {
  const fb = uiState.feedbackBanner;
  if (!fb || !fb.working || !payload) return;

  const act = payload.activity;
  const targetTool = fb.tool || uiState.screen;
  const createdAt = fb.createdAt || 0;

  // Feature Builder refinement & prompt-to-task-list transitions: immediately clear/complete waiting banners
  // so stale "Answer Recorded ✓" bars NEVER linger over the next question or trigger background polling while typing!
  if (targetTool === "feature-builder" || uiState.screen === "feature-builder") {
    const ref = payload.featureBuilder?.refinement;
    const refStatus = ref?.status || "idle";
    const isRefineWaitBanner =
      /answer recorded|compiling spec|interview|reopened|refin/i.test(`${fb.badge} ${fb.title}`);
    if (isRefineWaitBanner && refStatus === "interviewing" && !ref?.awaitingAgent && ref?.pendingQuestion) {
      uiState.feedbackBanner = null;
      return;
    }
    if (isRefineWaitBanner && refStatus === "spec-ready" && ref?.spec) {
      uiState.feedbackBanner = {
        tone: "success",
        badge: "Plan Ready ✓",
        title: "Your plain-English plan & build steps are ready for review",
        detail: "Scan the bullets below and click 'Approve Spec & Start Building →' when ready.",
        working: false,
        completedPercent: 100,
        createdAt,
        tool: "feature-builder",
        sawActiveRun: true,
      };
      return;
    }
    const isTaskGenBanner = /creating tasks|turning your prompt/i.test(`${fb.badge} ${fb.title}`);
    const fbLedger = payload.featureBuilder?.ledger;
    const fbEv = payload.featureBuilder?.evaluation;
    const fbLedgerTs = Date.parse(fbLedger?.updatedAt || fbLedger?.createdAt || "") || 0;
    const wfStartTs = Date.parse(payload.workflow?.confirmedAt || "") || 0;
    const fbPassedCurrentRun = Boolean(
      payload.featureBuilder?.hasContract &&
        fbEv?.passed &&
        isStageCompletedForCurrentRun(payload, "feature-builder") &&
        (fb.sawActiveRun || fbLedgerTs >= createdAt - 5000 || (wfStartTs > 0 && fbLedgerTs >= wfStartTs - 5000))
    );
    if (fbPassedCurrentRun) {
      const order = Array.isArray(payload.workflow?.order) ? payload.workflow.order : [];
      const nextToolId = order[order.indexOf("feature-builder") + 1] || null;
      const nextToolLabel =
        nextToolId === "optimizer"
          ? "2. Optimizer"
          : nextToolId === "security-audit"
            ? "4. Security Audit"
            : nextToolId === "error-checker"
              ? "3. Error Checker"
              : null;
      const totalReqs = fbEv?.totalReqs || fbLedger?.requirements?.length || 0;
      const totalGates = fbEv?.totalGates || 6;
      uiState.feedbackBanner = {
        tone: "success",
        badge: `100% Complete · ${totalGates}/${totalGates} Gates Passed ✓`,
        title: nextToolLabel
          ? `All ${totalReqs} Task${totalReqs === 1 ? "" : "s"} Live-Verified — Ready for ${nextToolLabel}`
          : `All ${totalReqs} Task${totalReqs === 1 ? "" : "s"} Built & Live-Verified ✓`,
        detail: nextToolLabel
          ? `Feature Builder finished with zero regressions. Click "Proceed to ${nextToolLabel} →" below to continue.`
          : "Every task passed live runtime verification with zero UI/output drift. Review below or commit in your terminal.",
        working: false,
        completedPercent: 100,
        createdAt,
        tool: "feature-builder",
        sawActiveRun: true,
      };
      return;
    }
    if (
      isTaskGenBanner &&
      payload.featureBuilder?.hasContract &&
      (fbLedger?.requirements?.length || 0) > 0 &&
      (fbLedgerTs >= createdAt - 3000 || !act?.active)
    ) {
      const cnt = fbLedger.requirements.length;
      uiState.feedbackBanner = {
        tone: "success",
        badge: "Tasks Ready ✓",
        title: `Created ${cnt} task${cnt === 1 ? "" : "s"} in 2. Tasks — live verification active`,
        detail: "Watch green checkmarks and active spinners update automatically as each task completes.",
        working: false,
        completedPercent: 100,
        createdAt,
        tool: "feature-builder",
        sawActiveRun: true,
      };
      return;
    }
  }

  // If the server reports active work for this tool, record that we observed the live run and update live status cleanly
  if (act?.active) {
    if (!act.tool || act.tool === "suite" || act.tool === targetTool || act.tool === uiState.screen) {
      fb.sawActiveRun = true;
      if (typeof act.percent === "number" && Number.isFinite(act.percent) && act.percent > 0 && act.percent < 100) {
        const clean = humanizeProgressBannerText(act.title, act.step, act.detail, fb.title, fb.detail);
        fb.title = clean.title;
        fb.detail = clean.detail;
      }
    }
    return;
  }

  // Activity is NOT active right now — determine whether the run that this banner launched has finished
  const lastDone = payload.lastCompletedActivity;
  const lastDoneMatchesTool = Boolean(
    lastDone?.done &&
      (!lastDone.tool || lastDone.tool === "suite" || lastDone.tool === targetTool || lastDone.tool === uiState.screen)
  );
  const lastDoneMs = lastDoneMatchesTool
    ? Math.max(Date.parse(lastDone?.completedAt || "") || 0, Date.parse(lastDone?.updatedAt || "") || 0)
    : 0;

  if (targetTool === "error-checker" || uiState.screen === "error-checker") {
    const ec = payload.errorChecker;
    const hs = ec?.humanSummary;
    const ts = hs?.truthfulStatus;
    const openCount = Array.isArray(hs?.openRealIssues) ? hs.openRealIssues.length : 0;
    const fixedCount = Array.isArray(hs?.fixedClusters) ? hs.fixedClusters.length : 0;
    const decCount = Array.isArray(hs?.decisionsNeeded) ? hs.decisionsNeeded.length : 0;
    const loopExitMs = Date.parse(hs?.loopExit?.ts || "") || 0;
    const noteMs = payload.agentNote?.tool === "error-checker" ? Date.parse(payload.agentNote.updatedAt || "") || 0 : 0;
    const ecCompletionMs = Math.max(lastDoneMs, loopExitMs, noteMs);
    const ecIsAtRest = Boolean(
      ec?.hasSession &&
        ts &&
        ts.state !== "running" &&
        (ts.isDone || ts.scanComplete || openCount > 0 || decCount > 0 || lastDoneMatchesTool)
    );
    const finishedSinceBanner = Boolean(
      fb.sawActiveRun || (ecCompletionMs > 0 && ecCompletionMs >= createdAt)
    );
    if (ecIsAtRest && finishedSinceBanner) {
      const decs: any[] = Array.isArray(hs?.decisionsNeeded) ? hs.decisionsNeeded : [];
      const unanswered = decs.filter((d: any) => {
        const picked = uiState.ec.decisionSelections[d.id];
        return !(picked && normalizeEcDecisionOptions(d).some((o) => o.id === picked));
      }).length;
      if (openCount > 0 || decCount > 0) {
        const bugPhrase = `${openCount} Bug${openCount === 1 ? "" : "s"}`;
        const decPhrase = `${decCount} Decision${decCount === 1 ? "" : "s"}`;
        const unifiedCta =
          decCount > 0 && openCount > 0
            ? `Apply ${decPhrase} & Fix All ${bugPhrase} →`
            : decCount > 0
              ? `Send All ${decPhrase} →`
              : `Fix All ${bugPhrase} Now →`;
        if (unanswered > 0) {
          uiState.feedbackBanner = {
            tone: "success",
            badge: "100% Complete · Choices Needed ✓",
            title:
              openCount > 0
                ? `All ${bugPhrase} Identified — Pick ${unanswered} Decision${unanswered === 1 ? "" : "s"} Below, Then Click Fix`
                : `Error Check Complete — Pick ${unanswered} Decision${unanswered === 1 ? "" : "s"} Below to Send`,
            detail: `Error identification is 100% complete.${fixedCount > 0 ? ` ${fixedCount} fix${fixedCount === 1 ? "" : "es"} already verified.` : ""} Pick an option for each locked-test decision below (or click "Use Recommended for All") to unlock "${unifiedCta}".`,
            working: false,
            completedPercent: 100,
            createdAt,
            tool: "error-checker",
            sawActiveRun: true,
          };
        } else {
          uiState.feedbackBanner = {
            tone: "success",
            badge: "100% Complete · Action Ready ✓",
            title:
              decCount > 0
                ? `All ${decPhrase} Picked — Click "${unifiedCta}" Below`
                : `All ${bugPhrase} Identified — Click "${unifiedCta}" Below`,
            detail: `Error identification is 100% complete.${fixedCount > 0 ? ` ${fixedCount} fix${fixedCount === 1 ? "" : "es"} already verified.` : ""} Click "${unifiedCta}" below to send everything to Gemini in one step.`,
            working: false,
            completedPercent: 100,
            createdAt,
            tool: "error-checker",
            sawActiveRun: true,
          };
        }
      } else {
        uiState.feedbackBanner = {
          tone: "success",
          badge: "100% Complete ✓",
          title:
            fixedCount > 0
              ? `Error Checker Complete — ${fixedCount} Fix${fixedCount === 1 ? "" : "es"} Independently Verified ✓`
              : "Error Checker Complete — Zero Open Bugs Found ✓",
          detail: "All checks and independent blind verification passed cleanly. Review your results below.",
          working: false,
          completedPercent: 100,
          createdAt,
          tool: "error-checker",
          sawActiveRun: true,
        };
      }
      return;
    }
  }

  // Generic completion reconciliation across Feature Builder, Optimizer, and Security Audit
  const genericFinished = Boolean(
    fb.sawActiveRun || (lastDoneMatchesTool && lastDoneMs > 0 && lastDoneMs >= createdAt)
  );
  if (genericFinished && lastDoneMatchesTool) {
    uiState.feedbackBanner = {
      tone: "success",
      badge: "100% Complete ✓",
      title: lastDone?.title || "Stage Complete — Ready for Your Review ✓",
      detail:
        (Array.isArray(lastDone?.nextSteps) && lastDone.nextSteps[0]) ||
        lastDone?.detail ||
        "All checks for this step are complete. Review the results and next action below.",
      working: false,
      completedPercent: 100,
      createdAt,
      tool: targetTool,
      sawActiveRun: true,
    };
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
  working = false,
  opts: { completedPercent?: number; tool?: TopScreen } = {}
): void {
  uiState.feedbackBanner = {
    tone,
    badge,
    title,
    detail,
    working,
    completedPercent: opts.completedPercent,
    createdAt: Date.now(),
    tool: opts.tool || uiState.screen,
    sawActiveRun: false,
  };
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
let autoSyncKickTimer: number | null = null;
let autoSyncUnchangedTicks = 0;
let lastVisibilityRefreshAt = 0;

const STALE_LAUNCH_POLL_MS = 10 * 60 * 1000;
const ACTIVE_BUILD_POLL_CEILING_MS = 6 * 60 * 60 * 1000;
const AUTO_SYNC_AFTER_DONE_MS = 90 * 1000;
const AUTO_SYNC_MAX_UNCHANGED_TICKS = 4;

function isFbContractActiveInCurrentRun(p: SuitePayload | null): boolean {
  if (!p?.featureBuilder?.hasContract || !p.featureBuilder.ledger || !p.featureBuilder.evaluation) {
    return false;
  }
  if (p.featureBuilder.evaluation.passed) return false;
  const ledger = p.featureBuilder.ledger;
  if (ledger.alignment?.status === "pending-user") return false;
  const wf = p.workflow;
  if (!wf?.confirmed || !wf.tools?.featureBuilder) return false;
  const wfStartTs = Date.parse(wf.confirmedAt || "");
  const fbTs = Date.parse(ledger.updatedAt || ledger.createdAt || "");
  if (
    p.project.sourceType !== "demo" &&
    !Number.isNaN(wfStartTs) &&
    !Number.isNaN(fbTs) &&
    fbTs < wfStartTs - 5000
  ) {
    return false;
  }
  const latestRefTs = Math.max(
    Number.isNaN(fbTs) ? 0 : fbTs,
    Number.isNaN(wfStartTs) ? 0 : wfStartTs,
    Date.parse(p.activity?.updatedAt || "") || 0
  );
  if (latestRefTs > 0 && Date.now() - latestRefTs > ACTIVE_BUILD_POLL_CEILING_MS) {
    return false;
  }
  return true;
}

function isOptRunActive(p: SuitePayload | null): boolean {
  if (!p?.optimizer) return false;
  const bpStatus = p.optimizer.baseline_progress?.status;
  return Boolean(
    bpStatus === "starting" ||
      bpStatus === "running" ||
      p.optimizer.fresh_assessment_running
  );
}

function isEcRunActive(p: SuitePayload | null): boolean {
  return Boolean(p?.errorChecker?.humanSummary?.truthfulStatus?.state === "running");
}

async function triggerSilentStateRefresh(source: "visibility" | "focus"): Promise<void> {
  const now = Date.now();
  if (now - lastVisibilityRefreshAt < 3000) return;
  if (!uiState.canServerTools || !uiState.payload || uiState.busy || pollInFlight) return;
  if (uiState.activeResumePrompt) return;
  lastVisibilityRefreshAt = now;
  pollInFlight = true;
  const epoch = projectPinEpoch;
  try {
    const res = await callServer("bs_get_state", { focusScreen: uiState.screen });
    if (epoch !== projectPinEpoch || !res) return;
    const nextFp = computePayloadFingerprint(res);
    if (!nextFp || nextFp === lastPollFingerprint) return;
    const prevFbPassed = Boolean(uiState.payload?.featureBuilder?.evaluation?.passed);
    const prevPageKey = getActivePageKey();
    syncDraftsFromPayload(res, false, false);
    const nextPageKey = getActivePageKey();
    const nextFbPassed = Boolean(res.featureBuilder?.evaluation?.passed);
    if (!prevFbPassed && nextFbPassed && isStageCompletedForCurrentRun(res, "feature-builder")) {
      showToast("Feature Builder complete — all 6 gates passed ✓", "success");
    } else if (source === "visibility" || source === "focus") {
      // Silent update without noisy toasts unless a major completion transition occurred
    }
    if (isUserActivelyEditingText() && nextPageKey === prevPageKey) {
      deferredRenderAfterBlur = true;
      renderStatusRegionInPlace();
      syncLivePolling();
    } else {
      deferredRenderAfterBlur = false;
      render();
    }
  } catch {
    // non-fatal background refresh
  } finally {
    pollInFlight = false;
  }
}

function isOptWaitingOnWizard(p: SuitePayload | null): boolean {
  if (!p || uiState.screen !== "optimizer") return false;
  return (
    uiState.opt.view === "criteria" ||
    uiState.opt.view === "cloud" ||
    uiState.opt.view === "benchmark-setup" ||
    !optCriteriaWizardComplete(p)
  );
}

function isActiveToolMissingArtifact(p: SuitePayload | null): boolean {
  if (!p) return false;
  if (uiState.screen === "feature-builder") {
    const fbRefStatus = p.featureBuilder?.refinement?.status || "idle";
    return Boolean(
      !p.featureBuilder?.hasContract &&
        (fbRefStatus === "skipped" ||
          fbRefStatus === "approved" ||
          p.lastCompletedActivity?.tool === "feature-builder")
    );
  }
  if (uiState.screen === "optimizer") {
    return Boolean(!p.optimizer?.has_campaign && !isOptWaitingOnWizard(p));
  }
  if (uiState.screen === "error-checker") {
    return Boolean(!p.errorChecker?.hasSession);
  }
  if (uiState.screen === "security-audit") {
    return Boolean(
      p.project.platform === "web" && uiState.sec.view !== "setup" && !p.securityAudit?.hasReport
    );
  }
  return false;
}

function getLaunchSyncState(p: SuitePayload | null): {
  doneMatchesScreen: boolean;
  missingArtifact: boolean;
  autoSyncing: boolean;
  refreshMisses: number;
} {
  const doneMatchesScreen = Boolean(
    p?.lastCompletedActivity?.done && p.lastCompletedActivity.tool === uiState.screen
  );
  const missingArtifact = isActiveToolMissingArtifact(p);
  const completedMs = Date.parse(p?.lastCompletedActivity?.completedAt || "");
  const doneAgeMs = Number.isNaN(completedMs) ? 0 : Math.max(0, Date.now() - completedMs);
  const autoSyncing = Boolean(
    uiState.canServerTools &&
      doneMatchesScreen &&
      missingArtifact &&
      !p?.activity?.active &&
      doneAgeMs <= AUTO_SYNC_AFTER_DONE_MS &&
      uiState.launchRefreshMisses === 0 &&
      autoSyncUnchangedTicks < AUTO_SYNC_MAX_UNCHANGED_TICKS
  );
  return {
    doneMatchesScreen,
    missingArtifact,
    autoSyncing,
    refreshMisses: uiState.launchRefreshMisses,
  };
}

function scheduleImmediateAutoSyncCheck(): void {
  if (autoSyncKickTimer !== null || !uiState.canServerTools) return;
  autoSyncKickTimer = window.setTimeout(async () => {
    autoSyncKickTimer = null;
    if (uiState.busy || pollInFlight) return;
    if (!getLaunchSyncState(uiState.payload).autoSyncing) return;
    pollInFlight = true;
    const epoch = projectPinEpoch;
    try {
      const res = await callServer("bs_get_state", { focusScreen: uiState.screen });
      if (epoch !== projectPinEpoch || !res) return;
      const missingBefore = isActiveToolMissingArtifact(uiState.payload);
      const missingAfter = isActiveToolMissingArtifact(res);
      const nextFp = computePayloadFingerprint(res);
      if (missingBefore && !missingAfter) {
        uiState.launchRefreshMisses = 0;
        autoSyncUnchangedTicks = 0;
        syncDraftsFromPayload(res, false, false);
        showToast("Loaded saved results automatically ✓", "success");
        render();
      } else if (nextFp && nextFp !== lastPollFingerprint) {
        syncDraftsFromPayload(res, false, false);
        render();
      }
    } catch {
      // non-fatal — regular interval poll continues
    } finally {
      pollInFlight = false;
    }
  }, 650);
}

function syncLivePolling(): void {
  const p = uiState.payload;
  const actActive = Boolean(p?.activity?.active);
  const doneTool = p?.lastCompletedActivity?.tool || "";
  const wfTs = Date.parse(p?.workflow?.confirmedAt || "");
  const wfFresh = Number.isNaN(wfTs) ? false : Date.now() - wfTs <= STALE_LAUNCH_POLL_MS;
  const optBenchStatus = p?.optimizer?.customBenchmark?.status || "idle";
  const optBenchDesigning = Boolean(uiState.screen === "optimizer" && optBenchStatus === "designing");
  const optWaitingOnWizard = isOptWaitingOnWizard(p);
  const fbRef = p?.featureBuilder?.refinement;
  const fbRefStatus = fbRef?.status || "idle";
  const fbAwaitingRefine = Boolean(
    uiState.screen === "feature-builder" &&
      fbRefStatus === "interviewing" &&
      (fbRef?.awaitingAgent || !fbRef?.pendingQuestion)
  );
  const wfLaunching = Boolean(
    p?.workflow?.confirmed &&
      wfFresh &&
      ((uiState.screen === "feature-builder" &&
        !p.featureBuilder?.hasContract &&
        (fbRefStatus === "skipped" || fbRefStatus === "approved") &&
        doneTool !== "feature-builder") ||
        (uiState.screen === "optimizer" && !p.optimizer?.has_campaign && !optWaitingOnWizard && doneTool !== "optimizer") ||
        (uiState.screen === "error-checker" && !p.errorChecker?.hasSession && doneTool !== "error-checker") ||
        (uiState.screen === "security-audit" &&
          p.project.platform === "web" &&
          uiState.sec.view !== "setup" &&
          !p.securityAudit?.hasReport &&
          doneTool !== "security-audit"))
  );
  const launchSync = getLaunchSyncState(p);
  const awaitingBannerWork = Boolean(uiState.feedbackBanner?.working);
  const fbBuildingActive = Boolean(uiState.screen === "feature-builder" && isFbContractActiveInCurrentRun(p));
  const optWorkActive = Boolean(uiState.screen === "optimizer" && isOptRunActive(p));
  const ecWorkActive = Boolean(uiState.screen === "error-checker" && isEcRunActive(p));
  const shouldPoll =
    uiState.canServerTools &&
    (actActive ||
      wfLaunching ||
      launchSync.autoSyncing ||
      fbAwaitingRefine ||
      fbBuildingActive ||
      optBenchDesigning ||
      optWorkActive ||
      ecWorkActive ||
      awaitingBannerWork);

  if (shouldPoll && pollTimer === null) {
    pollTimer = window.setInterval(async () => {
      if (uiState.busy || pollInFlight) return;
      pollInFlight = true;
      const epoch = projectPinEpoch;
      try {
        const res = await callServer("bs_get_state", { focusScreen: uiState.screen });
        if (epoch !== projectPinEpoch) return;
        if (res) {
          const wasAutoSyncing = getLaunchSyncState(uiState.payload).autoSyncing;
          const nextFp = computePayloadFingerprint(res);
          // Skip redundant full-DOM re-renders when state did not actually change (prevents accordion collapse & scroll jump!)
          if (nextFp && nextFp === lastPollFingerprint) {
            if (wasAutoSyncing && isActiveToolMissingArtifact(res)) {
              autoSyncUnchangedTicks += 1;
              if (autoSyncUnchangedTicks >= AUTO_SYNC_MAX_UNCHANGED_TICKS) {
                uiState.launchRefreshMisses = Math.max(uiState.launchRefreshMisses, 1);
                render();
              }
            }
            return;
          }
          const prevFb = Boolean(uiState.payload?.featureBuilder?.hasContract);
          const prevFbPassed = Boolean(uiState.payload?.featureBuilder?.evaluation?.passed);
          const prevRefQId = uiState.payload?.featureBuilder?.refinement?.pendingQuestion?.id || "";
          const prevRefStatus = uiState.payload?.featureBuilder?.refinement?.status || "idle";
          const prevBenchStatus = uiState.payload?.optimizer?.customBenchmark?.status || "idle";
          const prevOpt = Boolean(uiState.payload?.optimizer?.has_campaign);
          const prevCampDir = uiState.payload?.optimizer?.campaign_dir || "";
          const prevEc = Boolean(uiState.payload?.errorChecker?.hasSession);
          const prevSec = Boolean(uiState.payload?.securityAudit?.hasReport);
          if (!isActiveToolMissingArtifact(res)) {
            uiState.launchRefreshMisses = 0;
            autoSyncUnchangedTicks = 0;
          } else if (wasAutoSyncing) {
            autoSyncUnchangedTicks += 1;
            if (autoSyncUnchangedTicks >= AUTO_SYNC_MAX_UNCHANGED_TICKS) {
              uiState.launchRefreshMisses = Math.max(uiState.launchRefreshMisses, 1);
            }
          }
          const prevPageKey = getActivePageKey();
          syncDraftsFromPayload(res, false, false);
          const nextPageKey = getActivePageKey();
          const nextFbPassed = Boolean(res.featureBuilder?.evaluation?.passed);
          const nextRefQId = res.featureBuilder?.refinement?.pendingQuestion?.id || "";
          const nextRefStatus = res.featureBuilder?.refinement?.status || "idle";
          const nextBenchStatus = res.optimizer?.customBenchmark?.status || "idle";
          // Clear initial "launching" banner automatically once real workspace data appears
          if (!prevFbPassed && nextFbPassed && isStageCompletedForCurrentRun(res, "feature-builder")) {
            showToast("Feature Builder complete — all 6 gates passed ✓", "success");
          } else if (prevBenchStatus === "designing" && nextBenchStatus === "ready-for-approval") {
            uiState.opt.benchEditMode = false;
            showToast("Custom benchmark calibrated & ready for SHA-256 hash-lock ✓", "success");
          } else if (nextRefQId && nextRefQId !== prevRefQId) {
            showToast("Next refinement question is ready ✓", "success");
          } else if (nextRefStatus === "spec-ready" && prevRefStatus !== "spec-ready") {
            showToast("Plain-English task plan is ready for review ✓", "success");
          } else if (
            (!prevFb && res.featureBuilder?.hasContract) ||
            (!prevOpt && res.optimizer?.has_campaign) ||
            (prevCampDir && res.optimizer?.campaign_dir && res.optimizer.campaign_dir !== prevCampDir) ||
            (!prevEc && res.errorChecker?.hasSession) ||
            (!prevSec && res.securityAudit?.hasReport)
          ) {
            if (!prevSec && res.securityAudit?.hasReport && uiState.screen === "security-audit") {
              uiState.sec.view = "findings";
            }
            showToast(
              wasAutoSyncing ? "Loaded saved results automatically ✓" : "Fresh live workspace data received ✓",
              "success"
            );
          }
          // CRITICAL FOCUS PROTECTION: Never blow away root.innerHTML while the user is actively typing or dictating
          // on the same page! Surgically update ONLY the live status region and defer full redraw until blur.
          if (isUserActivelyEditingText() && nextPageKey === prevPageKey) {
            deferredRenderAfterBlur = true;
            renderStatusRegionInPlace();
            syncLivePolling();
          } else {
            deferredRenderAfterBlur = false;
            render();
          }
        }
      } catch (err) {
        if (err instanceof Error && err.message) {
          lastPollFingerprint = "";
        }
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
      if (uiState.payload?.activity?.active || wfLaunching || fbAwaitingRefine || optBenchDesigning) {
        const badges = document.querySelectorAll<HTMLElement>('[data-live-elapsed="true"]');
        if (badges.length > 0 && uiState.payload) {
          const started =
            (optBenchDesigning
              ? uiState.payload.optimizer?.customBenchmark?.updatedAt ||
                uiState.payload.optimizer?.customBenchmark?.confirmedAt
              : null) ||
            (fbAwaitingRefine
              ? uiState.payload.featureBuilder?.refinement?.updatedAt ||
                uiState.payload.featureBuilder?.refinement?.startedAt
              : null) ||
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

function isStageCompletedForCurrentRun(
  p: SuitePayload,
  stage: "feature-builder" | "optimizer" | "error-checker" | "security-audit"
): boolean {
  const wf = p.workflow;
  const isDemo = p.project.sourceType === "demo";
  // Before Tools & Scope is confirmed (fresh run or after Reset / Start Over),
  // NO downstream tool stage has completed in this session yet!
  if (!wf.confirmed) return false;
  const wfStartTs = Date.parse(wf.confirmedAt || "");
  const hasWfStart = !isDemo && !Number.isNaN(wfStartTs);
  const isOlderThanCurrentRun = (iso: unknown): boolean => {
    if (!hasWfStart) return false;
    const ts = Date.parse(typeof iso === "string" ? iso : "");
    return !Number.isNaN(ts) && ts < wfStartTs - 5000;
  };

  if (stage === "feature-builder") {
    if (!p.featureBuilder?.evaluation?.passed) return false;
    if (wf.stageStatus?.["feature-builder"] === "queued") return false;
    const fbTs = p.featureBuilder?.ledger?.updatedAt || p.featureBuilder?.ledger?.createdAt;
    if (isOlderThanCurrentRun(fbTs)) return false;
    return true;
  }
  if (stage === "optimizer") {
    if ((p.optimizer?.wins || []).length === 0) return false;
    if (p.optimizer?.is_previous_assessment) return false;
    if (wf.stageStatus?.optimizer === "queued") return false;
    if (wf.assessmentDecision !== "reuse") {
      const optTs = p.optimizer?.assessment_recorded_at || p.optimizer?.updated_at;
      if (isOlderThanCurrentRun(optTs)) return false;
    }
    return true;
  }
  if (stage === "error-checker") {
    const hs = p.errorChecker?.humanSummary;
    const ecClean = hs?.truthfulStatus?.state === "completed_clean";
    if (!ecClean) return false;
    if (wf.stageStatus?.["error-checker"] === "queued") return false;
    const ecTs =
      hs?.loopExit?.ts ||
      (p.lastCompletedActivity?.tool === "error-checker"
        ? p.lastCompletedActivity.completedAt || p.lastCompletedActivity.updatedAt
        : "") ||
      p.errorChecker?.state?.status?.updated_at;
    if (isOlderThanCurrentRun(ecTs)) return false;
    if (hasWfStart && !ecTs && wf.stageStatus?.["error-checker"] !== "done") return false;
    return true;
  }
  if (!p.securityAudit?.hasReport || !p.securityAudit.report) return false;
  if (wf.stageStatus?.["security-audit"] === "queued") return false;
  const openCritHigh = (p.securityAudit.report.findings || []).filter(
    (f) => f.status !== "fixed" && f.status !== "false-positive" && (f.severity === "CRITICAL" || f.severity === "HIGH")
  ).length;
  if (openCritHigh > 0) return false;
  if (isOlderThanCurrentRun(p.securityAudit.report.timestamp_utc)) return false;
  return true;
}

function toolNavBadge(
  id: "feature-builder" | "optimizer" | "error-checker" | "security-audit"
): { text: string; cls: string; title?: string } {
  const p = uiState.payload;
  if (!p) return { text: "", cls: "" };
  const wf = p.workflow;
  const defaultNum = id === "feature-builder" ? "1" : id === "optimizer" ? "2" : id === "error-checker" ? "3" : "4";
  // On a fresh / restarted setup (before workflow is confirmed), never display stale historical ✓ badges
  if (!wf.confirmed) {
    return { text: defaultNum, cls: "" };
  }
  const wfStartTs = Date.parse(wf.confirmedAt || "");
  const isDemo = p.project.sourceType === "demo";
  const isStaleHistory = (iso: unknown): boolean => {
    if (isDemo || Number.isNaN(wfStartTs)) return false;
    const ts = Date.parse(typeof iso === "string" ? iso : "");
    return !Number.isNaN(ts) && ts < wfStartTs - 5000;
  };
  if (id === "feature-builder") {
    if (!wf.tools.featureBuilder && wf.confirmed) return { text: "Off", cls: "mf-nav-badge-off" };
    const ev = p.featureBuilder?.evaluation;
    const fbTs = p.featureBuilder?.ledger?.updatedAt || p.featureBuilder?.ledger?.createdAt;
    if (ev && !isStaleHistory(fbTs)) return { text: `${ev.passedReqs}/${ev.totalReqs}`, cls: ev.passed ? "mf-nav-badge-ok" : "" };
    const refStatus = p.featureBuilder?.refinement?.status || "idle";
    if (refStatus === "spec-ready") return { text: "Spec", cls: "mf-nav-badge-warn" };
    if (refStatus === "interviewing") return { text: "Refine", cls: "" };
    return { text: "1", cls: "" };
  }
  if (id === "optimizer") {
    if (!wf.tools.optimizer && wf.confirmed) return { text: "Off", cls: "mf-nav-badge-off" };
    const wins = p.optimizer?.wins?.length || 0;
    const optTs = p.optimizer?.assessment_recorded_at || p.optimizer?.updated_at;
    if (wins > 0 && !p.optimizer?.is_previous_assessment && (wf.assessmentDecision === "reuse" || !isStaleHistory(optTs))) {
      return { text: `${wins} win${wins === 1 ? "" : "s"}`, cls: "mf-nav-badge-ok" };
    }
    return { text: "2", cls: "" };
  }
  if (id === "security-audit") {
    if (!wf.tools.securityAudit && wf.confirmed && !p.securityAudit?.hasReport) {
      return { text: "Off", cls: "mf-nav-badge-off" };
    }
    const rep = p.securityAudit?.report;
    if (p.securityAudit?.hasReport && rep && !isStaleHistory(rep.timestamp_utc)) {
      const openCritHigh = (rep.findings || []).filter(
        (f) => f.status !== "fixed" && f.status !== "false-positive" && (f.severity === "CRITICAL" || f.severity === "HIGH")
      ).length;
      const g = rep.overall_grade || "—";
      const isIncomplete = Boolean(
        rep.scan_incomplete === true || String(g).trim().toUpperCase() === "INCOMPLETE"
      );
      if (isIncomplete) {
        return { text: "INC", cls: "mf-nav-badge-warn", title: "Scan Incomplete" };
      }
      const cls = openCritHigh > 0 ? "mf-nav-badge-warn" : g.startsWith("A") ? "mf-nav-badge-ok" : "";
      return { text: g, cls };
    }
    return { text: "4", cls: "" };
  }
  if (!wf.tools.errorChecker && wf.confirmed) return { text: "Off", cls: "mf-nav-badge-off" };
  const hs = p.errorChecker?.humanSummary;
  const ecTs =
    hs?.loopExit?.ts ||
    (p.lastCompletedActivity?.tool === "error-checker"
      ? p.lastCompletedActivity.completedAt || p.lastCompletedActivity.updatedAt
      : "") ||
    p.errorChecker?.state?.status?.updated_at;
  if (hs && !isStaleHistory(ecTs) && wf.stageStatus?.["error-checker"] !== "queued") {
    const decCount = (hs.decisionsNeeded || []).length;
    const fixCount = (hs.fixedClusters || []).length;
    if (decCount > 0) return { text: `${decCount}`, cls: "mf-nav-badge-warn" };
    if (hs.truthfulStatus?.state === "completed_clean") return { text: fixCount > 0 ? `${fixCount}✓` : "✓", cls: "mf-nav-badge-ok" };
    if (fixCount > 0) return { text: `${fixCount}✓`, cls: "mf-nav-badge-ok" };
  }
  const k = p.errorChecker?.state?.kpis;
  if (k && !isStaleHistory(ecTs) && wf.stageStatus?.["error-checker"] !== "queued") {
    const total = Math.max(0, (k.issues_total || 0) - (k.issues_dismissed || 0));
    return {
      text: `${k.issues_checked_off}/${total}`,
      cls: k.issues_checked_off === total && total > 0 ? "mf-nav-badge-ok" : "",
    };
  }
  return { text: "3", cls: "" };
}

function screenTitle(): string {
  if (uiState.activeResumePrompt) return "Resume or Start Over";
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
                <span class="mf-nav-badge ${secBadge.cls}"${secBadge.title ? ` title="${esc(secBadge.title)}" aria-label="${esc(secBadge.title)}"` : ""}>${esc(secBadge.text)}</span>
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
  if (!p || uiState.activeResumePrompt) return "";

  let statText = "";
  let ctaId = "";
  let ctaLabel = "";
  let actionKey = "";
  let busyText = "Working…";
  let sentText = "Sent";
  let sendsPrompt = false;
  let ctaToneCls = "mf-btn-primary";
  let ctaExtraAttrs = "";
  let secondaryBtnHtml = "";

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
      uiState.setup.optimizer &&
      !(p.optimizer?.criteria?.confirmed || p.workflow?.optimizationCriteria?.confirmed);
    const fbRefineNext =
      !optGoalsNext &&
      uiState.setup.featureBuilder &&
      !p.featureBuilder?.hasContract &&
      (p.featureBuilder?.refinement?.status || "idle") === "idle";
    const wizardStepNext = optGoalsNext || fbRefineNext;
    statText = `Step 2 of 2 · ${count} tool${count === 1 ? "" : "s"} selected`;
    ctaId = "dock-confirm-workflow";
    ctaLabel = optGoalsNext
      ? "Confirm Tools &amp; Pick Goals →"
      : fbRefineNext
        ? "Confirm Tools &amp; Refine Task →"
        : "Confirm Tools &amp; Begin Workflow →";
    actionKey = "confirm-workflow";
    busyText = wizardStepNext ? "Saving Tools…" : "Launching Workflow…";
    sentText = wizardStepNext ? "Saved" : "Workflow Sent";
    sendsPrompt = !wizardStepNext;
  } else if (uiState.screen === "feature-builder") {
    const fb = p.featureBuilder;
    const ref = fb?.refinement;
    const refStatus = ref?.status || "idle";
    const showingRefine =
      uiState.fb.view === "refine" ||
      (!fb?.hasContract && (refStatus === "idle" || refStatus === "interviewing" || refStatus === "spec-ready"));
    if (showingRefine) {
      if (refStatus === "interviewing" && ref?.pendingQuestion && !ref.awaitingAgent) {
        const q = ref.pendingQuestion;
        const selCount = (uiState.fb.refineSelectedOptions[q.id] || []).length;
        const customLen = (uiState.fb.refineCustomDrafts[q.id] || "").trim().length;
        const canSubmit = selCount > 0 || customLen > 0;
        statText = `Question #${(ref.history || []).length + 1}${q.branchTitle ? ` · ${q.branchTitle}` : ""}`;
        ctaId = "dock-fb-refine-submit-answer";
        ctaLabel = "Submit Answer →";
        actionKey = "fb-refine-submit-answer";
        busyText = "Submitting…";
        sentText = "Answer Sent";
        sendsPrompt = true;
        if (!canSubmit) ctaExtraAttrs = "disabled";
      } else if (refStatus === "spec-ready" && ref?.spec) {
        const taskCount = (ref.spec.proposedRequirements || []).length;
        statText = `Refined Spec Ready · ${taskCount} atomic task${taskCount === 1 ? "" : "s"}`;
        ctaId = "dock-fb-refine-approve";
        ctaLabel = "Approve Spec &amp; Start Building →";
        actionKey = "fb-refine-approve";
        busyText = "Approving &amp; Seeding…";
        sentText = "Approved &amp; Sent";
        sendsPrompt = true;
      } else if (refStatus === "idle" || (refStatus === "skipped" && !ref?.spec)) {
        const isYes = uiState.fb.refineChoice === "yes";
        statText = isYes
          ? `Grill Me+ · ${uiState.fb.refineMode === "deep" ? "Deep Grill" : "Quick (3–5 Qs)"}`
          : "Fast Start · Skip Pre-Build Questions";
        ctaId = "dock-fb-refine-start";
        ctaLabel = isYes ? "Start Refinement Interview →" : "Skip &amp; Start Building →";
        actionKey = "fb-refine-start";
        busyText = isYes ? "Starting Interview…" : "Starting Build…";
        sentText = isYes ? "Interview Sent" : "Build Sent";
        sendsPrompt = true;
      }
    }
  } else if (uiState.screen === "optimizer" && uiState.opt.view === "criteria") {
    const d = uiState.opt.criteriaDraft;
    const labels: string[] = [];
    if (d.performance) labels.push("Speed");
    if (d.efficiency) labels.push("Efficiency");
    if (d.cost) labels.push("Lower Costs");
    const fbRefineNext = isFbRefinementPendingAfterGoals(p);
    const benchNeedsSetup = !isBenchmarkSetupComplete(p.optimizer?.customBenchmark);
    statText =
      labels.length === 0
        ? "Select at least 1 goal to continue"
        : `Step 1 of ${d.cost ? "3" : "2"} · ${labels.join(" + ")}`;
    if (d.cost) {
      ctaId = "dock-opt-criteria-next-cloud";
      ctaLabel = "Next: Connect Cloud Providers →";
      actionKey = "opt-criteria-next-cloud";
      busyText = "Scanning Cloud…";
      sentText = "Saved";
      sendsPrompt = false;
    } else if (benchNeedsSetup) {
      ctaId = "dock-opt-criteria-start";
      ctaLabel = "Next: Benchmark Setup →";
      actionKey = "opt-criteria-start";
      busyText = "Scanning Benchmarks…";
      sentText = "Saved";
      sendsPrompt = false;
    } else {
      ctaId = "dock-opt-criteria-start";
      ctaLabel = fbRefineNext ? "Save Goals &amp; Refine Feature Task →" : "Save Goals &amp; Start Discovery →";
      actionKey = "opt-criteria-start";
      busyText = fbRefineNext ? "Saving Goals…" : "Starting Discovery…";
      sentText = fbRefineNext ? "Goals Saved" : "Discovery Sent";
      sendsPrompt = !fbRefineNext;
    }
    if (labels.length === 0) {
      ctaExtraAttrs = "disabled";
    }
  } else if (uiState.screen === "optimizer" && uiState.opt.view === "cloud") {
    const activeProvs = uiState.opt.cloudProvidersDraft.filter((pr) => !pr.skipped);
    const signedInCount = activeProvs.filter((pr) => pr.authStatus === "signed-in").length;
    const fbRefineNext = isFbRefinementPendingAfterGoals(p);
    const benchNeedsSetup = !isBenchmarkSetupComplete(p.optimizer?.customBenchmark);
    statText =
      uiState.opt.cloudBaselineMode === "estimates-only"
        ? "Step 2 of 3 · Code & Spend Estimates Mode"
        : `Step 2 of 3 · ${signedInCount} of ${activeProvs.length} provider${activeProvs.length === 1 ? "" : "s"} signed in`;
    ctaId = "dock-opt-cloud-start";
    if (benchNeedsSetup) {
      ctaLabel = "Next: Benchmark Setup →";
      actionKey = "opt-cloud-start";
      busyText = "Scanning Benchmarks…";
      sentText = "Saved";
      sendsPrompt = false;
    } else {
      ctaLabel = fbRefineNext
        ? "Save Cloud &amp; Refine Feature Task →"
        : "Save Cloud Baselines &amp; Start Discovery →";
      actionKey = "opt-cloud-start";
      busyText = fbRefineNext ? "Saving Cloud…" : "Starting Discovery…";
      sentText = fbRefineNext ? "Cloud Saved" : "Discovery Sent";
      sendsPrompt = !fbRefineNext;
    }
  } else if (uiState.screen === "optimizer" && uiState.opt.view === "benchmark-setup") {
    const cb = p.optimizer?.customBenchmark;
    const status = cb?.status || "idle";
    const showCloud = Boolean(uiState.opt.criteriaDraft.cost || p.optimizer?.criteria?.goals?.cost);
    const stepPrefix = showCloud ? "Step 3 of 3" : "Step 2 of 2";
    const fbRefineNext = isFbRefinementPendingAfterGoals(p);
    const showStateA = uiState.opt.benchEditMode || status === "idle" || status === "draft";
    if (showStateA) {
      const mix = computeBenchmarkMixSummary(uiState.opt, cb);
      const isBuildingHarness = mix.buildsHarness;
      const shortParts: string[] = [];
      if (mix.useRecommended) shortParts.push("★ Unified");
      if (mix.totalExternalCount > 0) shortParts.push(`${mix.totalExternalCount} GitHub`);
      if (mix.includeCustom) shortParts.push("Custom");
      if (mix.selectedExisting.length > 0) shortParts.push(`${mix.selectedExisting.length} Repo`);
      statText =
        shortParts.length > 0
          ? `${stepPrefix} · ${shortParts.join(" + ")}`
          : `${stepPrefix} · Select at least 1 benchmark source`;
      ctaId = "dock-opt-bench-save";
      ctaLabel = isBuildingHarness
        ? "Save Plan &amp; Build Benchmark Package →"
        : "Confirm Benchmark Stack &amp; Continue →";
      actionKey = "opt-bench-save";
      busyText = isBuildingHarness ? "Starting Architect…" : fbRefineNext ? "Saving…" : "Starting Discovery…";
      sentText = isBuildingHarness ? "Sent to Gemini" : fbRefineNext ? "Saved" : "Discovery Sent";
      sendsPrompt = isBuildingHarness || !fbRefineNext;
      if (!mix.isValid) ctaExtraAttrs = "disabled";
    } else if (status === "designing") {
      statText = `${stepPrefix} · Calibrating custom benchmark (≥4× untouched runs)…`;
      ctaId = "dock-opt-bench-refresh";
      ctaLabel = "↻ Refresh Now";
      actionKey = "opt-bench-refresh";
      busyText = "Refreshing…";
      sentText = "Checked ✓";
    } else if (status === "ready-for-approval") {
      const cal = cb?.calibration;
      statText =
        cal && cal.cvPct != null
          ? `Calibrated (${cal.count}× runs · CV ${cal.cvPct}% · ${cal.stable ? "Stable ✓" : "High Variance"})`
          : "Custom benchmark ready for review & SHA-256 hash-lock";
      ctaId = "dock-opt-bench-approve";
      ctaLabel = "Approve &amp; SHA-256 Hash-Lock Benchmark →";
      actionKey = "opt-bench-approve";
      busyText = "Hash-Locking…";
      sentText = "Hash-Locked ✓";
      sendsPrompt = !fbRefineNext;
    } else if (status === "locked") {
      // State D card already displays the SHA-256 hash-locked badge & primary "Continue to Targets →" CTA;
      // omit duplicate dock CTA so two identical blue buttons are never stacked.
    }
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
    const nextToolLabel = nextToolId === "security-audit" ? "4. Security Audit" : "3. Error Checker";
    const t = computeOptTotals(opt, uiState.opt);

    if (baselinesRunning || optActivityActive) {
      // Do not display a conflicting launch button while baselines or optimization are actively running
    } else if (
      isVerifiedComplete &&
      (!uiState.opt.scopeDirtyForRerun || uiState.opt.view === "wins" || uiState.opt.view === "benchmarks")
    ) {
      if (nextToolId) {
        statText = `${wins.length} Lossless Win${wins.length === 1 ? "" : "s"} Verified · Ready for ${nextToolLabel}`;
        ctaId = "dock-opt-handoff";
        ctaLabel = `Proceed to ${nextToolLabel} →`;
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
      const isIncomplete = Boolean(rep.scan_incomplete || String(rep.overall_grade || "").toUpperCase() === "INCOMPLETE");
      const openActionableFindings = (rep.findings || []).filter((f) => {
        const st = String(f.status || "open").toLowerCase();
        const sev = String(f.severity || "").toUpperCase();
        return st !== "fixed" && st !== "false-positive" && (sev === "CRITICAL" || sev === "HIGH" || sev === "MEDIUM" || sev === "LOW");
      });
      const openActionable = openActionableFindings.length;
      const openCritHigh = openActionableFindings.filter(
        (f) => f.severity === "CRITICAL" || f.severity === "HIGH"
      ).length;
      if (isIncomplete) {
        statText = `Scan Incomplete (${rep.overall_score ?? 0}/100) · Target unverified`;
        ctaId = "dock-sec-configure-scope";
        ctaLabel = "Configure 1. Scope →";
      } else if (openActionable > 0 && uiState.canMessage) {
        statText = `Grade ${rep.overall_grade} (${rep.overall_score}/100) · ${openActionable} open`;
        ctaId = "dock-sec-fix-all";
        ctaLabel = openActionable === 1 ? "Fix Security Flaw →" : `Fix All ${openActionable} Flaws →`;
        actionKey = "sec-fix-all";
        busyText = "Sending…";
        sentText = "Sent to Thread";
        sendsPrompt = true;
        if (openCritHigh > 0 && openCritHigh < openActionable) {
          const secBtn = guardedBtn("sec-fix-p0", guard, `Fix Critical/High (${openCritHigh})`, {
            busyText: "Sending…",
            sentText: "Sent",
            sendsPrompt: true,
          });
          secondaryBtnHtml = `<button type="button" class="mf-btn mf-btn-frosted ${secBtn.extraCls}" id="dock-sec-fix-p0" ${secBtn.attrs}>${secBtn.html}</button>`;
        }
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
              ${secondaryBtnHtml}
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
    const refStatus = p.featureBuilder?.refinement?.status || "idle";
    if (
      uiState.fb.view === "refine" ||
      refStatus === "idle" ||
      refStatus === "interviewing" ||
      refStatus === "spec-ready"
    ) {
      return false;
    }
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
  if (!p || uiState.activeResumePrompt) return "";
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

  for (const id of enabledOrder) {
    if (id === "feature-builder") {
      toolSteps.push({
        screen: "feature-builder",
        label: "Feature Builder",
        done: isStageCompletedForCurrentRun(p, "feature-builder"),
      });
    } else if (id === "optimizer") {
      toolSteps.push({
        screen: "optimizer",
        label: "Optimizer",
        done: isStageCompletedForCurrentRun(p, "optimizer"),
      });
    } else if (id === "error-checker") {
      toolSteps.push({
        screen: "error-checker",
        label: "Error Checker",
        done: isStageCompletedForCurrentRun(p, "error-checker"),
      });
    } else if (id === "security-audit" && isWeb) {
      toolSteps.push({
        screen: "security-audit",
        label: "Security Audit",
        done: isStageCompletedForCurrentRun(p, "security-audit"),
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
      done: isStageCompletedForCurrentRun(p, uiState.screen),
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

  const isNonWebSecScreen = uiState.screen === "security-audit" && !isWeb;
  const foundIdx = allSteps.findIndex((s) => s.screen === uiState.screen);
  const activeIdx = foundIdx >= 0 ? foundIdx : 0;
  const journeyCounterHtml = isNonWebSecScreen
    ? `<span class="mf-status-pill mf-pill-warning mf-journey-pill-counter">Web Apps Only</span>`
    : `<span class="mf-status-pill mf-pill-royal mf-journey-pill-counter">Step ${activeIdx + 1} of ${allSteps.length}</span>`;

  return `
    <nav class="mf-journey-nav-wrap" aria-label="Builder Suite Workflow Progress">
      <div class="mf-pill-track mf-journey-pill-track" data-soft-refract="true" data-radius="9999" data-blur="16" data-disp="6">
        ${allSteps
          .map((st, idx) => {
            const isActive = st.screen === uiState.screen;
            const state = isActive ? "active" : st.done ? "done" : "pending";
            return `
              ${idx > 0 ? `<span class="mf-journey-pill-arrow" aria-hidden="true">→</span>` : ""}
              <button type="button" class="mf-pill-item mf-journey-pill-item" data-nav-screen="${st.screen}" data-state="${state}" data-active="${isActive}" data-done="${st.done}">
                <span class="mf-journey-pill-badge" aria-hidden="true">${st.done ? "✓" : idx + 1}</span>
                <span>${esc(st.label)}</span>
              </button>
            `;
          })
          .join("")}
        <span class="mf-journey-pill-divider" aria-hidden="true"></span>
        ${journeyCounterHtml}
      </div>
    </nav>
  `;
}

function renderActionFeedbackBanner(): string {
  reconcileFeedbackBannerWithPayload(uiState.payload);
  const fb = uiState.feedbackBanner;
  if (!fb) return "";
  // Avoid stacking two pulsing progress bars when the richer live activity strip (or Error Checker live hero) is already active
  const liveAct = uiState.payload?.activity;
  if (
    fb.working &&
    liveAct?.active &&
    (!liveAct.tool || liveAct.tool === "suite" || liveAct.tool === fb.tool || liveAct.tool === uiState.screen)
  ) {
    return "";
  }
  const isCompleteBar = !fb.working && fb.completedPercent === 100;
  const barCls = isCompleteBar
    ? "mf-action-feedback-bar--complete"
    : fb.tone === "royal"
      ? "mf-action-feedback-bar--royal"
      : fb.tone === "warning"
        ? "mf-action-feedback-bar--warning"
        : fb.tone === "error"
          ? "mf-action-feedback-bar--error"
          : "";
  const pillCls = isCompleteBar
    ? "mf-pill-success"
    : fb.tone === "royal"
      ? "mf-pill-royal"
      : fb.tone === "warning"
        ? "mf-pill-warning"
        : fb.tone === "error"
          ? "mf-pill-danger"
          : "mf-pill-success";
  const livePct =
    fb.working && liveAct?.active && typeof liveAct.percent === "number" && Number.isFinite(liveAct.percent)
      ? Math.max(4, Math.min(100, Math.round(liveAct.percent!)))
      : null;
  const cleanBanner = humanizeProgressBannerText(fb.title, "", fb.detail, fb.title, fb.detail);
  const displayTitle = cleanBanner.title;
  const displayDetail =
    cleanBanner.detail && cleanBanner.detail.toLowerCase() !== displayTitle.toLowerCase() ? cleanBanner.detail : "";
  const elapsedLabel = fb.working && fb.createdAt ? fmtElapsed(new Date(fb.createdAt).toISOString()) : "";
  return `
    <div class="mf-action-feedback-bar ${barCls}" role="status" aria-live="polite"${fb.working ? ' aria-busy="true"' : ""}>
      <div class="mf-action-feedback-body">
        <div class="mf-action-feedback-head">
          ${fb.working ? `<span class="mf-pulse-dot" aria-hidden="true" role="presentation"></span>` : ""}
          <span class="mf-status-pill ${pillCls}">${esc(fb.badge)}</span>
          <span class="mf-action-feedback-title">${esc(displayTitle)}</span>
          ${elapsedLabel ? `<span class="mf-action-feedback-elapsed" data-live-elapsed="true" data-elapsed-prefix="">${esc(elapsedLabel)}</span>` : ""}
        </div>
        ${displayDetail ? `<div class="mf-action-feedback-detail">${esc(displayDetail)}</div>` : ""}
        ${
          isCompleteBar
            ? `<div class="mf-progress-track mf-progress-track--complete" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100" aria-label="${esc(displayTitle)}" style="margin-top:8px;">
                <div class="mf-progress-fill mf-progress-fill--complete" style="width:100%;"></div>
              </div>`
            : fb.working
              ? `<div class="mf-progress-track mf-progress-track--live" role="progressbar" aria-valuemin="0" aria-valuemax="100"${livePct !== null ? ` aria-valuenow="${livePct}"` : ""} aria-busy="true" aria-label="${esc(displayTitle)}" style="margin-top:8px;">
                  ${
                    livePct !== null
                      ? `<div class="mf-progress-fill mf-progress-fill--animated" style="width:${livePct}%;"></div>`
                      : `<div class="mf-progress-fill mf-progress-fill--indeterminate"></div>`
                  }
                </div>`
              : ""
        }
      </div>
      <button type="button" class="mf-icon-btn mf-action-feedback-close" id="btn-dismiss-feedback" aria-label="Dismiss status notice">✕</button>
    </div>
  `;
}

function renderActivityStrip(): string {
  if (uiState.activeResumePrompt || isShowingDedicatedLaunchCard()) return "";
  const act = uiState.payload?.activity;
  if (!act || !act.active) return "";
  // Never display a stale in-progress Feature Builder activity banner once all 6 gates have passed for this run
  if (
    uiState.screen === "feature-builder" &&
    uiState.payload &&
    (act.tool === "feature-builder" || act.tool === "suite") &&
    isStageCompletedForCurrentRun(uiState.payload, "feature-builder")
  ) {
    return "";
  }
  // Avoid duplicating status when Error Checker's own hero is already showing the live running state
  if (
    uiState.screen === "error-checker" &&
    uiState.payload?.errorChecker?.hasSession &&
    (act.tool === "error-checker" || uiState.payload.errorChecker.humanSummary?.truthfulStatus?.state === "running")
  ) {
    return "";
  }
  const cleanAct = humanizeProgressBannerText(
    act.title,
    act.step,
    act.detail,
    act.title || "Builder Suite is working…",
    act.detail || ""
  );
  const displayActTitle = cleanAct.title || "Builder Suite is working…";
  const displayActStep =
    act.step &&
    !/^[a-z0-9_-]{1,22}$/.test(act.step.trim()) &&
    act.step.trim().toLowerCase() !== displayActTitle.toLowerCase()
      ? act.step.trim()
      : "";
  const displayActDetail =
    cleanAct.detail &&
    cleanAct.detail.toLowerCase() !== displayActTitle.toLowerCase() &&
    cleanAct.detail.toLowerCase() !== displayActStep.toLowerCase()
      ? cleanAct.detail
      : "";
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
          <strong style="font-size:13px;color:var(--mf-royal-600);">${esc(displayActTitle)}</strong>
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <span class="mf-status-pill" data-live-elapsed="true" data-elapsed-prefix="Elapsed ">Elapsed ${esc(elapsedStr)}</span>
          <span class="mf-status-pill ${ageMin >= 5 ? "mf-pill-warning" : ""}">${esc(freshness)}</span>
          ${act.etaText ? `<span class="mf-status-pill">${esc(act.etaText)}</span>` : ""}
          <span class="mf-status-pill mf-pill-royal">${pct !== null ? `${pct}%` : "Working…"}</span>
        </div>
      </div>
      ${displayActStep ? `<div style="font-size:12.5px;color:var(--mf-ink-strong);font-weight:600;">${esc(displayActStep)}</div>` : ""}
      ${displayActDetail ? `<div style="font-size:12px;color:var(--mf-ink-secondary);">${esc(displayActDetail)}</div>` : ""}
      ${stepsHtml}
      <div class="mf-progress-track mf-progress-track--live" role="progressbar" aria-valuemin="0" aria-valuemax="100"${
        pct !== null ? ` aria-valuenow="${pct}"` : ""
      } aria-busy="true" aria-label="${esc(displayActTitle)}">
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

  // Preserve current scroll position, active text-field focus/caret, and live-expanded accordions before re-rendering DOM!
  const prevScrollX = window.scrollX;
  const prevScrollY = window.scrollY;
  const activeElBefore = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
  const savedFocus =
    activeElBefore &&
    activeElBefore.id &&
    (activeElBefore.tagName === "TEXTAREA" || activeElBefore.tagName === "INPUT")
      ? {
          id: activeElBefore.id,
          start: typeof activeElBefore.selectionStart === "number" ? activeElBefore.selectionStart : null,
          end: typeof activeElBefore.selectionEnd === "number" ? activeElBefore.selectionEnd : null,
        }
      : null;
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
  const liveRefineFacts = document.getElementById("details-fb-refine-facts") as HTMLDetailsElement | null;
  if (liveRefineFacts) uiState.fb.refineFactsOpen = liveRefineFacts.open;
  const liveRefineHistory = document.getElementById("details-fb-refine-history") as HTMLDetailsElement | null;
  if (liveRefineHistory) uiState.fb.refineHistoryOpen = liveRefineHistory.open;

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
  reconcileFeedbackBannerWithPayload(p);
  const hasCompleteFeedbackBanner = Boolean(
    uiState.feedbackBanner && !uiState.feedbackBanner.working && uiState.feedbackBanner.completedPercent === 100
  );
  const nextPageKey = getActivePageKey();
  const pageChanged = Boolean(lastRenderedPageKey && nextPageKey !== lastRenderedPageKey);
  const shouldScrollTop = pageChanged || pendingScrollToTop;
  lastRenderedPageKey = nextPageKey;
  pendingScrollToTop = false;
  const isWeb = p.project.platform === "web";
  const guard = getActionGuardState();
  const topRefreshBtn = guardedBtn("refresh-top", guard, `${ICONS.refresh} Refresh`, { busyText: "Refreshing…" });
  const topResetBtn = guardedBtn("reset-suite", guard, `${ICONS.reset} Reset`, { busyText: "Restarting…" });
  const topDemoBtn = guardedBtn("load-demo", guard, "Demo", { busyText: "Loading…" });
  const launchSyncState = getLaunchSyncState(p);
  const launchSync = {
    autoSyncing: launchSyncState.autoSyncing,
    refreshMisses: launchSyncState.refreshMisses,
  };
  let mainContent = "";
  if (uiState.activeResumePrompt) {
    mainContent = renderResumeSessionPrompt(p, uiState.activeResumePrompt, uiState.canMessage, guard);
  } else if (uiState.screen === "setup-project") {
    mainContent = renderSetupProjectScreen(p, uiState.setup, uiState.canMessage, guard);
  } else if (uiState.screen === "setup-tools") {
    mainContent = renderSetupToolsScreen(p, uiState.setup, guard);
  } else if (uiState.screen === "feature-builder") {
    mainContent = renderFeatureBuilderWorkspace(p, uiState.fb, uiState.canMessage, guard, uiState.lastSentNote, launchSync);
  } else if (uiState.screen === "optimizer") {
    mainContent = renderOptimizerWorkspace(p, uiState.opt, uiState.canMessage, guard, uiState.lastSentNote, launchSync);
  } else if (uiState.screen === "security-audit") {
    mainContent = renderSecurityAuditWorkspace(p, uiState.sec, uiState.canMessage, guard, uiState.lastSentNote, launchSync);
  } else {
    mainContent = renderErrorCheckerWorkspace(
      p,
      uiState.ec,
      uiState.canMessage,
      guard,
      uiState.lastSentNote,
      hasCompleteFeedbackBanner,
      launchSync
    );
  }

  root.innerHTML = `
    <div class="mf-stage mf-stage--app" data-chrome="${uiState.chrome}">
      <div id="bs-scroll-top-anchor" class="mf-scroll-top-anchor" aria-hidden="true"></div>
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

          <!-- Unified Frosted Workflow & Navigation Pill Bar -->
          ${renderJourneyStrip()}

          <div class="mf-content-moat">
            <main class="mf-content-pane">
              <div id="bs-live-status-region">
                ${renderActionFeedbackBanner()}
                ${renderActivityStrip()}
              </div>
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
  syncDictationButtonsInPlace();
  syncLivePolling();

  // Restore focus & caret selection if the user was editing the exact same input across a non-navigation redraw
  if (savedFocus && !shouldScrollTop) {
    const restored = document.getElementById(savedFocus.id) as HTMLInputElement | HTMLTextAreaElement | null;
    if (restored && document.activeElement !== restored) {
      restored.focus({ preventScroll: true });
      if (savedFocus.start !== null && savedFocus.end !== null) {
        try {
          restored.setSelectionRange(savedFocus.start, savedFocus.end);
        } catch {
          // ignore non-selectable input types
        }
      }
    }
  }

  // Horizontally center active step/tab inside narrow scrollable ribbons without moving vertical scroll
  document.querySelectorAll<HTMLElement>(".mf-journey-steps, .mf-pill-track").forEach((strip) => {
    if (strip.scrollWidth <= strip.clientWidth + 1) return;
    const active = strip.querySelector<HTMLElement>('[data-state="active"], [data-active="true"]');
    if (!active) return;
    const targetLeft = active.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2;
    strip.scrollLeft = Math.max(0, targetLeft);
  });

  if (shouldScrollTop) {
    scheduleScrollViewportToTop();
  } else if (prevScrollY > 0 || prevScrollX > 0) {
    cancelScheduledScrollToTop();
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
        pendingScrollToTop = true;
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
    uiState.setup.optimizer &&
    !Boolean(
      uiState.payload?.optimizer?.criteria?.confirmed ||
        uiState.payload?.workflow?.optimizationCriteria?.confirmed
    );
  const fbRefineFirstBeforeCall =
    !optGoalsFirstBeforeCall &&
    uiState.setup.featureBuilder &&
    !uiState.payload?.featureBuilder?.hasContract &&
    (uiState.payload?.featureBuilder?.refinement?.status || "idle") === "idle";
  const wizardStepBeforeCall = optGoalsFirstBeforeCall || fbRefineFirstBeforeCall;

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
        pendingScrollToTop = true;

        const p = uiState.payload!.project;
        const wf = uiState.payload!.workflow;
        const optCriteriaConfirmed = Boolean(
          uiState.payload?.optimizer?.criteria?.confirmed || wf.optimizationCriteria?.confirmed
        );
        const fbRefStatus = uiState.payload?.featureBuilder?.refinement?.status || "idle";

        // Dedicated Optimizer Step 1 handoff: let user pick Optimization Goals (and Cloud Baselines) BEFORE Feature Builder Refinement or Discovery!
        if (wf.tools.optimizer && !optCriteriaConfirmed) {
          uiState.screen = "optimizer";
          uiState.opt.view = "criteria";
          uiState.opt.freshAssessmentPending = uiState.setup.assessmentDecision === "fresh";
          setFeedbackBanner(
            "royal",
            "Tools Confirmed · Next Step",
            "Pick your Optimization Goals before building or discovery starts",
            wf.tools.featureBuilder
              ? "Choose Speed, Hardware Efficiency, and/or Lower Costs below (and cloud baselines if lowering costs). Right after that, you'll refine your Feature Builder task before Stage 1 starts."
              : "Choose Speed, Hardware Efficiency, and/or Lower Costs below. If you select Lower Costs, we'll connect your cloud providers next for a real usage baseline."
          );
          showToast("Tools confirmed — pick your Optimization Goals next", "success");
          return true;
        }

        // Dedicated Feature Builder Phase 0 handoff: ask whether the user wants in-UI Grill Me+ refinement or to skip straight to building!
        if (wf.tools.featureBuilder && !uiState.payload?.featureBuilder?.hasContract && fbRefStatus === "idle") {
          uiState.screen = "feature-builder";
          uiState.fb.view = "refine";
          if (!uiState.fb.refineBriefDirty) {
            uiState.fb.refineBriefDraft =
              uiState.payload?.featureBuilder?.refinement?.taskBrief || wf.taskBrief || uiState.setup.taskBrief || "";
          }
          setFeedbackBanner(
            "royal",
            "Tools Confirmed · Next Step",
            "Refine your Feature Builder task or skip straight to building",
            "Decide below whether Gemini should ask codebase-grounded refinement questions (one at a time, right here in this pane) or jump straight into building."
          );
          showToast("Tools confirmed — refine your Feature Builder task next", "success");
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
    wizardStepBeforeCall
      ? {
          cooldownMs: 2000,
          sendsPrompt: false,
          setGlobalBusy: true,
        }
      : {
          cooldownMs: 15_000,
          alsoCooldownKeys: ["btn-fb-start-thread", "btn-opt-start-discovery", "btn-ec-start-qa", "btn-sec-start-full-audit"],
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
          const missingBefore = isActiveToolMissingArtifact(uiState.payload);
          const res = await callServer("bs_get_state", { focusScreen: uiState.screen });
          if (res) {
            syncDraftsFromPayload(res, false);
            const missingAfter = isActiveToolMissingArtifact(res);
            if (uiState.screen === "error-checker" && uiState.ec.drawerCauseId) {
              ensureEcMediaLoaded(uiState.ec.drawerCauseId);
            }
            if (missingBefore && !missingAfter) {
              uiState.launchRefreshMisses = 0;
              autoSyncUnchangedTicks = 0;
              showToast("Loaded saved results ✓", "success");
            } else if (
              missingBefore &&
              missingAfter &&
              (actionKey === "refresh-launch" || res.lastCompletedActivity?.tool === uiState.screen)
            ) {
              uiState.launchRefreshMisses += 1;
              autoSyncUnchangedTicks = AUTO_SYNC_MAX_UNCHANGED_TICKS;
              showToast("No saved results attached yet — click 'Ask Gemini to Reload Results' below.", "default");
            } else {
              showToast("Refreshed Builder Suite state ✓", "success");
            }
          } else {
            showToast("Refreshed Builder Suite state ✓", "success");
          }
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
    renderStatusRegionInPlace();
    syncLivePolling();
  });

  // Bind all voice dictation buttons (Setup brief, Refine brief, every Interview question, Spec notes)
  document.querySelectorAll<HTMLButtonElement>("button[data-dictate-target]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetId = btn.dataset.dictateTarget || "";
      if (targetId) void toggleDictationForField(targetId);
    });
  });

  if (!blurFlushBound) {
    blurFlushBound = true;
    document.addEventListener("focusout", () => {
      setTimeout(() => {
        if (deferredRenderAfterBlur && !isUserActivelyEditingText()) {
          deferredRenderAfterBlur = false;
          render();
        }
      }, 120);
    });
  }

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
      if (next === "optimizer" && !optCriteriaWizardComplete(pCur)) {
        navigateToScreen("optimizer");
        if (!pCur.optimizer?.criteria?.confirmed) {
          uiState.opt.view = "criteria";
          setFeedbackBanner(
            "royal",
            "Next Stage · 2. Optimizer",
            "Pick your Optimization Goals before discovery starts",
            "Select Speed, Hardware Efficiency, and/or Lower Costs below so Optimizer benchmarks the exact outcomes you care about."
          );
          showToast("Pick your Optimization Goals next", "success");
        } else if (pCur.optimizer?.criteria?.goals?.cost && !pCur.optimizer?.cloudBaselines?.confirmed) {
          uiState.opt.view = "cloud";
          setFeedbackBanner(
            "royal",
            "Next Stage · 2. Optimizer",
            "Connect your cloud providers before discovery starts",
            "Review your cloud providers or spend estimates below, then set up your benchmark harness."
          );
          showToast("Confirm Cloud Baselines next", "success");
        } else {
          uiState.opt.view = "benchmark-setup";
          setFeedbackBanner(
            "royal",
            "Next Stage · 2. Optimizer",
            "Confirm or build your SHA-256 hash-locked benchmark harness",
            "Reuse existing repo benchmarks or let Gemini build and calibrate a custom benchmark harness before discovery starts."
          );
          showToast("Set up your benchmark harness next", "success");
        }
        render();
        return;
      }
      const targetStartKey =
        next === "optimizer"
          ? "btn-opt-start-discovery"
          : next === "security-audit"
            ? "btn-sec-start-full-audit"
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
    card.addEventListener("click", (e) => {
      e.stopPropagation();
      uiState.fb.drawerReqId = card.dataset.fbOpenReq || null;
      uiState.fb.drawerTab = "thread";
      if (uiState.fb.drawerReqId) ensureFbScreenshotsLoaded(uiState.fb.drawerReqId);
      render();
    });
  });

  // ── FEATURE BUILDER IN-UI GRILL ME+ TASK REFINEMENT EVENTS ────────────────
  document.querySelectorAll<HTMLElement>("[data-fb-refine-choice]").forEach((card) => {
    const selectChoice = () => {
      const ch = card.dataset.fbRefineChoice === "no" ? "no" : "yes";
      uiState.fb.refineChoice = ch;
      render();
    };
    card.addEventListener("click", selectChoice);
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        selectChoice();
      }
    });
  });

  document.querySelectorAll<HTMLElement>("[data-fb-refine-mode]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const mode: FbRefinementMode = btn.dataset.fbRefineMode === "deep" ? "deep" : "quick";
      uiState.fb.refineChoice = "yes";
      uiState.fb.refineMode = mode;
      render();
    });
  });

  document.getElementById("fb-refine-brief")?.addEventListener("input", (e) => {
    uiState.fb.refineBriefDraft = (e.target as HTMLTextAreaElement).value;
    uiState.fb.refineBriefDirty = true;
  });

  const handleFbRefineStart = () =>
    runGuardedAction(
      "fb-refine-start",
      async () => {
        const p = uiState.payload!;
        const ref = p.featureBuilder?.refinement;
        const brief = (
          uiState.fb.refineBriefDirty
            ? uiState.fb.refineBriefDraft
            : ref?.taskBrief || p.workflow?.taskBrief || uiState.setup.taskBrief || ""
        ).trim();
        const isYes = uiState.fb.refineChoice === "yes";
        const mode = uiState.fb.refineMode;

        try {
          if (isYes) {
            if (uiState.canServerTools) {
              const res = await callServer("fb_configure_refinement", {
                action: "start",
                mode,
                taskBrief: brief,
              });
              uiState.fb.refineBriefDirty = false;
              if (res) syncDraftsFromPayload(res, false);
            } else if (uiState.payload?.featureBuilder) {
              const nowIso = new Date().toISOString();
              uiState.fb.refineBriefDirty = false;
              uiState.payload.featureBuilder.refinement = {
                ...(uiState.payload.featureBuilder.refinement || {
                  branches: [],
                  codebaseFacts: [],
                  history: [],
                  userNotes: "",
                  approvedAt: null,
                }),
                status: "interviewing",
                mode,
                taskBrief: brief,
                pendingQuestion: null,
                spec: null,
                awaitingAgent: true,
                awaitingMessage: "Studying codebase & mapping design-tree branches for Question 1…",
                startedAt: nowIso,
                updatedAt: nowIso,
              };
            }
            uiState.fb.view = "refine";
            const modeDesc =
              mode === "deep"
                ? "Deep Grill (walk every dependent branch of the design tree — edge cases, error states, UX details, non-goals, and protected areas)"
                : "Quick Mode (resolve the 3–5 highest-leverage architectural, UX, and edge-case decisions)";
            const prompt = [
              `[Feature Builder · Phase 0 In-UI Grill Me+ Task Refinement] Start a codebase-grounded task refinement interview for **${p.project.projectName}** (${p.project.platformLabel}):`,
              ...buildFbWorkflowContextLines(p),
              brief ? `- Task Brief: ${brief}` : "- Task Brief: (use the request in this thread)",
              `- Refinement Depth: **${modeDesc}**`,
              `\nInstructions:`,
              `1. Read \`skills/feature-builder/references/GRILL-ME-REFINEMENT.md\` first.`,
              `2. Call \`bs_get_context_map\` and read the relevant files/screens/routes/types in the codebase FIRST so you never ask anything already answered by code.`,
              `3. Map 3–5 dependency-ordered design-tree \`branches\` and record concrete \`codebaseFacts\` (with \`file:line\` citations).`,
              `4. Push **Question #1** directly into the Builder Suite UI using \`fb_ask_refinement_question\` (with \`whyItMatters\`, 2–4 concrete \`options\` with \`recommended: true\` on the strongest codebase-grounded choice, and \`allowCustom: true\`), then refresh \`open_builder_suite({ screen: "feature-builder", subview: "refine" })\`.`,
              `5. Do NOT dump a wall of questions into chat — post a concise 1-line note pointing me to the question card in the Builder Suite pane and pause for my selection.`,
            ].join("\n");

            const outcome = await sendThreadMessage(prompt, "fb-refine-start");
            if (outcome === "sent") {
              setFeedbackBanner(
                "royal",
                "Refinement Started ✓",
                `Gemini is studying ${p.project.projectName} for Question #1`,
                "Your first codebase-grounded question card will appear right here automatically — nothing needed in chat.",
                true
              );
              showToast("Started Grill Me+ task refinement interview ✓", "success");
            }
            return outcome === "sent" || outcome === "deduped";
          }

          // Skip refinement questions and start Feature Builder immediately!
          if (uiState.canServerTools) {
            const res = await callServer("fb_configure_refinement", {
              action: "skip",
              taskBrief: brief,
            });
            uiState.fb.refineBriefDirty = false;
            if (res) syncDraftsFromPayload(res, false);
            try {
              const upd = await callServer("bs_update_progress", {
                tool: "feature-builder",
                kind: "launching",
                title: `Starting 1. Feature Builder on ${p.project.projectName}…`,
                step: "Skipped Phase 0 refinement — capturing baseline & seeding 2. Tasks…",
                percent: 15,
              });
              if (upd) syncDraftsFromPayload(upd, false);
            } catch (progressErr) {
              const progressMsg = progressErr instanceof Error ? progressErr.message : String(progressErr);
              showToast(`Progress update warning: ${progressMsg}`, "default");
            }
          } else if (uiState.payload?.featureBuilder) {
            const nowIso = new Date().toISOString();
            uiState.fb.refineBriefDirty = false;
            uiState.payload.featureBuilder.refinement = {
              ...(uiState.payload.featureBuilder.refinement || {
                mode: "quick",
                branches: [],
                codebaseFacts: [],
                history: [],
                spec: null,
                userNotes: "",
                startedAt: null,
                approvedAt: null,
              }),
              status: "skipped",
              taskBrief: brief,
              pendingQuestion: null,
              awaitingAgent: false,
              awaitingMessage: "",
              updatedAt: nowIso,
            };
          }
          uiState.fb.view = "table";

          const skipPrompt = [
            `Start **1. Feature Builder** on **${p.project.projectName}** (${p.project.platformLabel}) — user chose to **skip Phase 0 refinement questions** and start building directly:`,
            ...buildFbWorkflowContextLines(p),
            brief ? `- Task Brief: ${brief}` : null,
            `\nPlease capture the Phase 1 baseline, initialize the contract & atomic requirements (\`REQ-01..REQ-N\`), keep **2. Tasks** (\`subview: "table"\`) live-updated (\`IN_PROGRESS\` via \`fb_update_requirement\` while working so the spinning indicator shows, and \`PASS\` via \`fb_record_check\` once live-verified so the green checkmark shows), stream progress via \`bs_update_progress\`, and call \`open_builder_suite({ screen: "feature-builder", subview: "table" })\`.`,
          ]
            .filter(Boolean)
            .join("\n");

          const outcome = await sendThreadMessage(skipPrompt, "workflow-launch");
          if (outcome === "sent") {
            setFeedbackBanner(
              "royal",
              "Creating Task List…",
              "Turning your prompt into a verified task list…",
              "Gemini is reading your prompt and codebase to populate 2. Tasks automatically with live progress indicators.",
              true,
              { tool: "feature-builder" }
            );
            showToast("Turning your prompt into tasks in 2. Tasks ✓", "success");
          }
          return outcome === "sent" || outcome === "deduped";
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setFeedbackBanner("error", "Could Not Start", "Could not save Feature Builder refinement choice", msg);
          showToast(msg, "error");
          return false;
        }
      },
      { cooldownMs: 12_000, alsoCooldownKeys: ["btn-fb-start-thread"], sendsPrompt: true, setGlobalBusy: true }
    );

  document.getElementById("btn-fb-refine-start")?.addEventListener("click", handleFbRefineStart);
  document.getElementById("dock-fb-refine-start")?.addEventListener("click", handleFbRefineStart);

  document.querySelectorAll<HTMLElement>("[data-fb-q-opt]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const optId = btn.dataset.fbQOpt || "";
      const qId = btn.dataset.questionId || "";
      const isMulti = btn.dataset.multi === "true";
      if (!optId || !qId) return;
      const cur = uiState.fb.refineSelectedOptions[qId] || [];
      if (isMulti) {
        uiState.fb.refineSelectedOptions[qId] = cur.includes(optId)
          ? cur.filter((id) => id !== optId)
          : [...cur, optId];
      } else {
        uiState.fb.refineSelectedOptions[qId] = [optId];
      }
      render();
    });
  });

  document.getElementById("fb-refine-custom-answer")?.addEventListener("input", (e) => {
    const el = e.target as HTMLTextAreaElement;
    const qId = el.dataset.questionId || uiState.payload?.featureBuilder?.refinement?.pendingQuestion?.id || "";
    if (!qId) return;
    uiState.fb.refineCustomDrafts[qId] = el.value;
    const hasSel = (uiState.fb.refineSelectedOptions[qId] || []).length > 0;
    const canSubmit = hasSel || el.value.trim().length > 0;
    const submitBtn = document.getElementById("btn-fb-refine-submit-answer") as HTMLButtonElement | null;
    if (submitBtn && !inFlightActions.has("fb-refine-submit-answer") && getCooldownRemainingSec("fb-refine-submit-answer") === 0) {
      submitBtn.disabled = !canSubmit;
    }
    const dockSubmitBtn = document.getElementById("dock-fb-refine-submit-answer") as HTMLButtonElement | null;
    if (dockSubmitBtn && !inFlightActions.has("fb-refine-submit-answer") && getCooldownRemainingSec("fb-refine-submit-answer") === 0) {
      dockSubmitBtn.disabled = !canSubmit;
    }
  });

  const handleFbRefineSubmitAnswer = () => {
    const q = uiState.payload?.featureBuilder?.refinement?.pendingQuestion;
    if (!q) return;
    const selectedOptionIds = uiState.fb.refineSelectedOptions[q.id] || [];
    const customAnswer = (uiState.fb.refineCustomDrafts[q.id] || "").trim();
    if (selectedOptionIds.length === 0 && !customAnswer) {
      showToast("Pick at least one option or enter a custom answer first.", "error");
      return;
    }
    const selectedLabels = (q.options || [])
      .filter((o) => selectedOptionIds.includes(o.id))
      .map((o) => o.label);

    return runGuardedAction(
      "fb-refine-submit-answer",
      async () => {
        const qNum = (uiState.payload?.featureBuilder?.refinement?.history?.length || 0) + 1;
        try {
          if (uiState.canServerTools) {
            const res = await callServer("fb_answer_refinement", {
              questionId: q.id,
              selectedOptionIds,
              customAnswer: customAnswer || undefined,
            });
            if (res) syncDraftsFromPayload(res, false);
          } else if (uiState.payload?.featureBuilder?.refinement) {
            const nowIso = new Date().toISOString();
            const refObj = uiState.payload.featureBuilder.refinement;
            const summaryParts = [...selectedLabels];
            if (customAnswer) summaryParts.push(customAnswer);
            refObj.history = [
              ...(refObj.history || []),
              {
                id: q.id,
                branchId: q.branchId,
                branchTitle: q.branchTitle,
                question: q.question,
                whyItMatters: q.whyItMatters,
                selectedOptionIds,
                selectedLabels,
                customAnswer: customAnswer || undefined,
                answerSummary: summaryParts.join(" — "),
                answeredAt: nowIso,
              },
            ];
            refObj.pendingQuestion = null;
            refObj.awaitingAgent = true;
            refObj.awaitingMessage = "Analyzing your answer & mapping the next design branch…";
            refObj.updatedAt = nowIso;
          }
          delete uiState.fb.refineSelectedOptions[q.id];
          delete uiState.fb.refineCustomDrafts[q.id];
          uiState.fb.view = "refine";

          const answerParts = [
            selectedLabels.length > 0 ? `Selected: **${selectedLabels.join(" + ")}**` : null,
            customAnswer ? `Custom nuance: ${customAnswer}` : null,
          ].filter(Boolean);

          const prompt = [
            `[Feature Builder Refinement · Answer to Question #${qNum}${q.branchTitle ? ` (${q.branchTitle})` : ""}]`,
            `- Question: ${q.question}`,
            `- User Answer: ${answerParts.join(" · ")}`,
            `\nPlease inspect any newly relevant files if needed, update the design-tree branches, and either push the next single codebase-grounded question via \`fb_ask_refinement_question\` (if meaningful ambiguity remains) OR compile the Refined Task Spec via \`fb_finalize_refinement\` (IMPORTANT: write \`goal\`, \`decisions\`, \`edgeCases\`, \`nonGoals\`, \`protectedAreas\`, and each task's \`summary\` as **short, plain-English bullets <= 110 chars each with zero raw filenames, HTTP status codes, or variable names**; put low-level routes/files/codes in \`technicalNotes\`), then refresh \`open_builder_suite({ screen: "feature-builder", subview: "refine" })\`.`,
          ].join("\n");

          const outcome = await sendThreadMessage(prompt);
          if (outcome === "sent") {
            setFeedbackBanner(
              "royal",
              "Answer Recorded ✓",
              `Preparing the next step after Question #${qNum}…`,
              "Your next question or plain-English plan summary will appear right here automatically.",
              true,
              { tool: "feature-builder" }
            );
            showToast(`Submitted answer for Question #${qNum} ✓`, "success");
          }
          return outcome === "sent" || outcome === "deduped";
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          showToast(msg, "error");
          return false;
        }
      },
      { cooldownMs: 4000, sendsPrompt: true }
    );
  };

  document.getElementById("btn-fb-refine-submit-answer")?.addEventListener("click", handleFbRefineSubmitAnswer);
  document.getElementById("dock-fb-refine-submit-answer")?.addEventListener("click", handleFbRefineSubmitAnswer);

  const handleFbRefineFinishEarly = () =>
    runGuardedAction(
      "fb-refine-finish-early",
      async () => {
        try {
          if (uiState.canServerTools) {
            const res = await callServer("fb_configure_refinement", { action: "finish-early" });
            if (res) syncDraftsFromPayload(res, false);
          } else if (uiState.payload?.featureBuilder?.refinement) {
            const refObj = uiState.payload.featureBuilder.refinement;
            refObj.pendingQuestion = null;
            refObj.awaitingAgent = true;
            refObj.awaitingMessage = "Compiling your Refined Task Spec from locked decisions…";
            refObj.updatedAt = new Date().toISOString();
          }
          uiState.fb.view = "refine";
          const prompt = [
            `[Feature Builder Refinement · Stop Asking & Compile Spec Now]`,
            `I have answered enough questions — please stop asking further refinement questions immediately.`,
            `Call \`fb_finalize_refinement\` now using all locked decisions from my answers (plus sensible codebase-grounded defaults for any minor branches). IMPORTANT: Write \`goal\`, \`decisions\`, \`edgeCases\`, \`nonGoals\`, \`protectedAreas\`, and each task's \`summary\` as **short, plain-English bullets (<= 110 chars each, zero raw file paths, HTTP status codes, or variable names)** so the plan is easy to scan; put implementation file paths, routes, and HTTP codes into \`technicalNotes\`. Then refresh \`open_builder_suite({ screen: "feature-builder", subview: "refine" })\`.`,
          ].join("\n");
          const outcome = await sendThreadMessage(prompt);
          if (outcome === "sent") {
            setFeedbackBanner(
              "royal",
              "Building Your Plan…",
              "Turning your answers into a plain-English plan & task list…",
              "Your readable bullet summary and planned steps will appear right here automatically for 1-click approval.",
              true,
              { tool: "feature-builder" }
            );
            showToast("Compiling your plain-English plan now ✓", "success");
          }
          return outcome === "sent" || outcome === "deduped";
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          showToast(msg, "error");
          return false;
        }
      },
      { cooldownMs: 6000, sendsPrompt: true }
    );

  document.querySelectorAll<HTMLElement>("[data-fb-refine-finish-early]").forEach((btn) => {
    btn.addEventListener("click", handleFbRefineFinishEarly);
  });

  document.getElementById("fb-refine-spec-notes")?.addEventListener("input", (e) => {
    uiState.fb.refineSpecNotesDraft = (e.target as HTMLInputElement).value;
    uiState.fb.refineSpecNotesDirty = true;
  });

  const handleFbRefineApprove = () =>
    runGuardedAction(
      "fb-refine-approve",
      async () => {
        const p = uiState.payload!;
        const ref = p.featureBuilder?.refinement;
        const userNotes = (
          uiState.fb.refineSpecNotesDirty ? uiState.fb.refineSpecNotesDraft : ref?.userNotes || ""
        ).trim();
        try {
          if (uiState.canServerTools) {
            const res = await callServer("fb_approve_refinement", {
              userNotes: userNotes || undefined,
            });
            uiState.fb.refineSpecNotesDirty = false;
            if (res) syncDraftsFromPayload(res, false);
          } else if (uiState.payload?.featureBuilder?.refinement) {
            const nowIso = new Date().toISOString();
            const refObj = uiState.payload.featureBuilder.refinement;
            refObj.status = "approved";
            refObj.userNotes = userNotes;
            refObj.approvedAt = nowIso;
            refObj.updatedAt = nowIso;
            refObj.awaitingAgent = false;
            refObj.awaitingMessage = "";
          }
          uiState.fb.view = "table";

          const spec = uiState.payload?.featureBuilder?.refinement?.spec;
          const seededCount =
            uiState.payload?.featureBuilder?.ledger?.requirements?.length ||
            spec?.proposedRequirements?.length ||
            0;
          const prompt = [
            `[Feature Builder · Refined Task Spec Approved — Start Building Now]`,
            `Approved Refined Task Spec **${spec?.title || p.project.projectName}** (${seededCount} atomic task${seededCount === 1 ? "" : "s"} seeded in **2. Tasks**):`,
            ...buildFbWorkflowContextLines(p),
            spec?.goal ? `- Goal: ${spec.goal}` : null,
            userNotes ? `- Final User Notes: ${userNotes}` : null,
            `- **Gate G3 Alignment is ALREADY APPROVED** via the Refined Task Spec — do NOT re-interview me in Phase 3.`,
            `\nPlease proceed directly to Phase 1 Baseline + Phase 4 Implementation & Live Verification:`,
            `- Before editing each task, mark it \`IN_PROGRESS\` via \`fb_update_requirement\` so **2. Tasks** shows the live spinning indicator.`,
            `- Once live-verified, record \`PASS\` via \`fb_record_check\` so **2. Tasks** shows the green checkmark.`,
            `- Stream progress via \`bs_update_progress\` and keep \`open_builder_suite({ screen: "feature-builder", subview: "table" })\` updated.`,
          ]
            .filter(Boolean)
            .join("\n");

          const outcome = await sendThreadMessage(prompt, "workflow-launch");
          if (outcome === "sent") {
            setFeedbackBanner(
              "success",
              "Spec Approved · Building Started ✓",
              `Seeded ${seededCount} task${seededCount === 1 ? "" : "s"} into 2. Tasks — Gemini is building now`,
              "Gate G3 Alignment is auto-cleared. Watch live spinners and green checkmarks update in 2. Tasks below.",
              true
            );
            showToast("Spec approved — building started in 2. Tasks ✓", "success");
          }
          return outcome === "sent" || outcome === "deduped";
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          showToast(msg, "error");
          return false;
        }
      },
      { cooldownMs: 12_000, alsoCooldownKeys: ["btn-fb-start-thread"], sendsPrompt: true, setGlobalBusy: true }
    );

  document.getElementById("btn-fb-refine-approve")?.addEventListener("click", handleFbRefineApprove);
  document.getElementById("dock-fb-refine-approve")?.addEventListener("click", handleFbRefineApprove);

  document.getElementById("btn-fb-refine-reopen")?.addEventListener("click", () =>
    runGuardedAction(
      "fb-refine-reopen",
      async () => {
        const notes = (
          uiState.fb.refineSpecNotesDirty
            ? uiState.fb.refineSpecNotesDraft
            : uiState.payload?.featureBuilder?.refinement?.userNotes || ""
        ).trim();
        try {
          if (uiState.canServerTools) {
            const res = await callServer("fb_configure_refinement", { action: "reopen" });
            if (res) syncDraftsFromPayload(res, false);
          } else if (uiState.payload?.featureBuilder?.refinement) {
            const refObj = uiState.payload.featureBuilder.refinement;
            refObj.status = "interviewing";
            refObj.pendingQuestion = null;
            refObj.awaitingAgent = true;
            refObj.awaitingMessage = "Preparing follow-up refinement question…";
            refObj.updatedAt = new Date().toISOString();
          }
          uiState.fb.view = "refine";
          const prompt = [
            `[Feature Builder Refinement · Reopen for Follow-Up Question]`,
            notes ? `- User Note: ${notes}` : null,
            `Please ask one focused follow-up refinement question via \`fb_ask_refinement_question\` (based on the current spec and my note above) and refresh \`open_builder_suite({ screen: "feature-builder", subview: "refine" })\`.`,
          ]
            .filter(Boolean)
            .join("\n");
          const outcome = await sendThreadMessage(prompt);
          if (outcome === "sent") {
            setFeedbackBanner(
              "royal",
              "Reopened Interview ✓",
              "Asked Gemini for a follow-up refinement question",
              "The follow-up question card will appear right here automatically.",
              true
            );
            showToast("Reopened refinement for a follow-up question ✓", "success");
          }
          return outcome === "sent" || outcome === "deduped";
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          showToast(msg, "error");
          return false;
        }
      },
      { cooldownMs: 6000, sendsPrompt: true }
    )
  );

  document.getElementById("details-fb-refine-facts")?.addEventListener("toggle", (e) => {
    uiState.fb.refineFactsOpen = (e.target as HTMLDetailsElement).open;
  });
  document.getElementById("details-fb-refine-history")?.addEventListener("toggle", (e) => {
    uiState.fb.refineHistoryOpen = (e.target as HTMLDetailsElement).open;
  });

  document.querySelectorAll<HTMLElement>("[data-fb-edit-fact]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const factId = btn.dataset.fbEditFact || "";
      if (!factId) return;
      const fact = (uiState.payload?.featureBuilder?.refinement?.codebaseFacts || []).find((f) => f.id === factId);
      uiState.fb.refineEditingFactId = factId;
      uiState.fb.refineFactDrafts[factId] = fact?.overriddenByUser || fact?.fact || "";
      uiState.fb.refineFactsOpen = true;
      render();
    });
  });

  document.querySelectorAll<HTMLInputElement>("[data-fb-fact-input]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const factId = inp.dataset.fbFactInput || "";
      if (factId) uiState.fb.refineFactDrafts[factId] = inp.value;
    });
  });

  document.querySelectorAll<HTMLElement>("[data-fb-cancel-fact]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.fb.refineEditingFactId = null;
      render();
    });
  });

  document.querySelectorAll<HTMLElement>("[data-fb-override-fact]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const factId = btn.dataset.fbOverrideFact || "";
      if (!factId) return;
      const overrideText = (uiState.fb.refineFactDrafts[factId] || "").trim();
      if (!overrideText) {
        showToast("Enter your correction before saving.", "error");
        return;
      }
      return runGuardedAction(
        `fb-override-fact:${factId}`,
        async () => {
          try {
            if (uiState.canServerTools) {
              const res = await callServer("fb_configure_refinement", {
                action: "override-fact",
                factId,
                overrideText,
              });
              if (res) syncDraftsFromPayload(res, false);
            } else if (uiState.payload?.featureBuilder?.refinement?.codebaseFacts) {
              const target = uiState.payload.featureBuilder.refinement.codebaseFacts.find((f) => f.id === factId);
              if (target) target.overriddenByUser = overrideText;
            }
            uiState.fb.refineEditingFactId = null;
            uiState.fb.refineFactsOpen = true;
            if (
              uiState.payload?.featureBuilder?.refinement?.status === "interviewing" &&
              uiState.canMessage
            ) {
              await sendThreadMessage(
                `[Feature Builder Refinement · Codebase Fact Corrected (${factId})] Please treat this user correction as authoritative: ${overrideText}`
              );
            }
            showToast("Saved codebase fact correction ✓", "success");
            return true;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            showToast(msg, "error");
            return false;
          }
        },
        { cooldownMs: 2000 }
      );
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
  const executeResetSessionToScreen1 = async (toastMsg: string): Promise<boolean> => {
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
    if (uiState.activeResumePrompt) dismissedResumeTokens.add(uiState.activeResumePrompt.token);
    uiState.activeResumePrompt = null;
    uiState.modal = null;
    uiState.modalError = "";
    uiState.mobileDrawerOpen = false;
    uiState.feedbackBanner = null;
    uiState.lastLaunchPrompt = "";
    uiState.lastSentNote = "";
    uiState.fb.drawerReqId = null;
    uiState.fb.composerDraft = "";
    uiState.fb.alignFeedbackDraft = "";
    uiState.fb.initializedRefineScopeKey = "";
    resetLocalFbRefinementDrafts();
    uiState.ec.drawerCauseId = null;
    uiState.ec.decisionSelections = {};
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
    resetLocalOptBenchmarkDrafts();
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
        resumePrompt: null,
        focusScreen: "setup-project",
        featureBuilder: {
          ...(uiState.payload.featureBuilder || { hasContract: false }),
          refinement: {
            status: "idle",
            mode: "quick",
            taskBrief: "",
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
          },
        },
      };
      lastPollFingerprint = computePayloadFingerprint(uiState.payload);
    }

    uiState.screen = "setup-project";
    pendingScrollToTop = true;
    showToast(toastMsg, "success");
    return true;
  };

  document.getElementById("btn-resume-continue")?.addEventListener("click", () => {
    const rp = uiState.activeResumePrompt;
    if (!rp) return;
    dismissedResumeTokens.add(rp.token);
    uiState.activeResumePrompt = null;
    uiState.screen = rp.resumeScreen;
    pendingScrollToTop = true;
    render();
    showToast(`Resumed in ${rp.resumeStageLabel} ✓`, "success");
  });

  document.getElementById("btn-resume-start-over")?.addEventListener("click", () =>
    runGuardedAction(
      "resume-start-over",
      () => executeResetSessionToScreen1("Started fresh at Screen 1 ✓"),
      { cooldownMs: 1200, setGlobalBusy: true }
    )
  );

  document.getElementById("btn-confirm-reset-suite")?.addEventListener("click", () =>
    runGuardedAction(
      "confirm-reset-suite",
      () => executeResetSessionToScreen1("Restarted Builder Suite from Screen 1 ✓"),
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

  const triggerBenchmarkDetection = async (): Promise<number> => {
    if (!uiState.canServerTools) {
      return uiState.payload?.optimizer?.customBenchmark?.detectedBenchmarks?.length || 0;
    }
    uiState.opt.benchDetecting = true;
    render();
    try {
      const res = await callServer("opt_detect_benchmarks", {});
      if (res) {
        if (res.project && res.workflow) {
          uiState.payload = res as SuitePayload;
          lastPollFingerprint = computePayloadFingerprint(uiState.payload);
        }
        const bench: CustomBenchmarkState | undefined = res.optimizer?.customBenchmark;
        if (bench) {
          if (!uiState.opt.benchDirty) {
            hydrateBenchmarkDraftFromState(bench);
          } else {
            // Preserve user's unsaved mix-and-match choices while pruning any vanished repo benchmark keys
            const detected = Array.isArray(bench.detectedBenchmarks) ? bench.detectedBenchmarks : [];
            const validKeys = new Set(detected.map((d) => d.command || d.path || d.id).filter(Boolean));
            uiState.opt.benchSelectedExisting = uiState.opt.benchSelectedExisting.filter((k) => validKeys.has(k));
          }
          return Array.isArray(bench.detectedBenchmarks) ? bench.detectedBenchmarks.length : 0;
        }
      }
      return 0;
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), "error");
      return 0;
    } finally {
      uiState.opt.benchDetecting = false;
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
      } else if (
        nextView === "benchmark-setup" &&
        !uiState.payload?.optimizer?.customBenchmark?.checkedAt &&
        uiState.canServerTools
      ) {
        triggerBenchmarkDetection();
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

    // If Feature Builder is enabled and hasn't refined or started a contract yet, route straight to 1. Refine (Stage 1 runs BEFORE Optimizer Stage 2!)
    if (isFbRefinementPendingAfterGoals(uiState.payload)) {
      navigateToScreen("feature-builder");
      uiState.fb.view = "refine";
      if (!uiState.fb.refineBriefDirty) {
        uiState.fb.refineBriefDraft =
          uiState.payload?.featureBuilder?.refinement?.taskBrief ||
          uiState.payload?.workflow?.taskBrief ||
          uiState.setup.taskBrief ||
          "";
      }
      setFeedbackBanner(
        "royal",
        includeCloudBaselines ? "Goals & Cloud Saved · Stage 1 Next" : "Optimization Goals Saved · Stage 1 Next",
        "Now refine your Feature Builder task before building starts",
        "Your Optimization Goals are locked in for Stage 2. Decide below whether Gemini should ask codebase-grounded refinement questions first or skip straight to building."
      );
      showToast(
        includeCloudBaselines
          ? "Saved cloud baselines — refine your Feature Builder task next ✓"
          : "Saved optimization goals — refine your Feature Builder task next ✓",
        "success"
      );
      return true;
    }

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

  const saveGoalsAndGoToBenchmarkSetup = async (includeCloudBaselines: boolean): Promise<boolean> => {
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
            providers: serializeCloudProvidersDraft(uiState.opt.cloudProvidersDraft) as any,
            billingNotes: uiState.opt.cloudBillingNotes.trim(),
            updatedAt: new Date().toISOString(),
          };
        }
      }
    }

    uiState.opt.view = "benchmark-setup";
    setFeedbackBanner(
      "royal",
      includeCloudBaselines ? "Step 2 Saved · Benchmark Setup" : "Step 1 Saved · Benchmark Setup",
      "Choose an existing benchmark or build a SHA-256 hash-locked custom benchmark",
      "Optimizer scans your repository for existing benchmark suites, or lets Gemini build and calibrate a deterministic custom harness automatically."
    );
    showToast(
      includeCloudBaselines
        ? "Cloud baselines saved — set up your benchmark harness next ✓"
        : "Goals saved — set up your benchmark harness next ✓",
      "success"
    );
    if (uiState.canServerTools && !uiState.payload?.optimizer?.customBenchmark?.checkedAt) {
      await triggerBenchmarkDetection();
    }
    return true;
  };

  const handleCriteriaStart = () => {
    const fbRefineNext = isFbRefinementPendingAfterGoals(uiState.payload);
    const benchNeedsSetup = !isBenchmarkSetupComplete(uiState.payload?.optimizer?.customBenchmark);
    return runGuardedAction(
      "opt-criteria-start",
      async () => {
        try {
          if (benchNeedsSetup) {
            return await saveGoalsAndGoToBenchmarkSetup(false);
          }
          return await launchDiscoveryWithGoals(false);
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), "error");
          return false;
        }
      },
      benchNeedsSetup || fbRefineNext
        ? { cooldownMs: 2000, sendsPrompt: false, setGlobalBusy: true }
        : { cooldownMs: 15_000, alsoCooldownKeys: ["btn-opt-start-discovery"], sendsPrompt: true, setGlobalBusy: true }
    );
  };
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

  const handleCloudStart = () => {
    const fbRefineNext = isFbRefinementPendingAfterGoals(uiState.payload);
    const benchNeedsSetup = !isBenchmarkSetupComplete(uiState.payload?.optimizer?.customBenchmark);
    return runGuardedAction(
      "opt-cloud-start",
      async () => {
        try {
          if (benchNeedsSetup) {
            return await saveGoalsAndGoToBenchmarkSetup(true);
          }
          return await launchDiscoveryWithGoals(true);
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), "error");
          return false;
        }
      },
      benchNeedsSetup || fbRefineNext
        ? { cooldownMs: 2000, sendsPrompt: false, setGlobalBusy: true }
        : { cooldownMs: 15_000, alsoCooldownKeys: ["btn-opt-start-discovery"], sendsPrompt: true, setGlobalBusy: true }
    );
  };
  document.getElementById("btn-opt-cloud-start")?.addEventListener("click", handleCloudStart);
  document.getElementById("dock-opt-cloud-start")?.addEventListener("click", handleCloudStart);

  // ── OPTIMIZER SCREEN C (BENCHMARK SETUP & SHA-256 HASH-LOCK) EVENTS ──────
  document.getElementById("btn-opt-detect-benchmarks")?.addEventListener("click", () =>
    runGuardedAction(
      "opt-detect-benchmarks",
      async () => {
        const count = await triggerBenchmarkDetection();
        showToast(
          count > 0
            ? `Found ${count} existing benchmark${count === 1 ? "" : "s"} in repository ✓`
            : "Repo scanned — no existing benchmark suite found (custom harness recommended)",
          "success"
        );
        return true;
      },
      { cooldownMs: 2500 }
    )
  );

  document.querySelectorAll<HTMLInputElement>("[data-opt-bench-existing]").forEach((chk) => {
    chk.addEventListener("change", () => {
      const key = chk.dataset.optBenchExisting || "";
      if (!key) return;
      const set = new Set(uiState.opt.benchSelectedExisting);
      if (chk.checked) set.add(key);
      else set.delete(key);
      uiState.opt.benchSelectedExisting = Array.from(set);
      uiState.opt.benchDirty = true;
      render();
    });
  });

  document.querySelectorAll<HTMLInputElement>("[data-opt-bench-toggle]").forEach((chk) => {
    chk.addEventListener("change", () => {
      const kind = chk.dataset.optBenchToggle;
      if (kind === "recommended") {
        uiState.opt.benchUseRecommended = chk.checked;
      } else if (kind === "custom") {
        uiState.opt.benchIncludeCustom = chk.checked;
        if (!chk.checked) {
          uiState.opt.benchCustomWorkflow = "";
        }
      }
      uiState.opt.benchDirty = true;
      render();
    });
  });

  document.getElementById("chk-opt-bench-publish-gh")?.addEventListener("change", (e) => {
    uiState.opt.benchPublishToGithub = (e.target as HTMLInputElement).checked;
    uiState.opt.benchDirty = true;
  });

  const addExternalRepoFromDraft = () => {
    const raw = uiState.opt.benchExtUrlDraft.trim();
    if (!raw) {
      uiState.opt.benchExtUrlError = "Paste a GitHub repository URL first (e.g., https://github.com/owner/repo).";
      render();
      return;
    }
    const parsed = parseExternalRepoUrlDraft(raw, uiState.opt.benchExtNotesDraft);
    if (!parsed) {
      uiState.opt.benchExtUrlError = "Please paste a valid https:// repository URL (e.g., https://github.com/owner/repo).";
      render();
      return;
    }
    const exists = uiState.opt.benchExternalRepos.some((r) => r.url.toLowerCase() === parsed.url.toLowerCase());
    if (exists) {
      uiState.opt.benchExtUrlError = "That benchmark repository is already in your list.";
      render();
      return;
    }
    uiState.opt.benchExternalRepos = [...uiState.opt.benchExternalRepos, parsed];
    uiState.opt.benchExtUrlDraft = "";
    uiState.opt.benchExtNotesDraft = "";
    uiState.opt.benchExtUrlError = "";
    uiState.opt.benchDirty = true;
    showToast(`Added ${parsed.slug} to your benchmark stack ✓`, "success");
    render();
  };

  document.getElementById("input-opt-bench-ext-url")?.addEventListener("input", (e) => {
    uiState.opt.benchExtUrlDraft = (e.target as HTMLInputElement).value;
    uiState.opt.benchExtUrlError = "";
    uiState.opt.benchDirty = true;
  });
  document.getElementById("input-opt-bench-ext-url")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addExternalRepoFromDraft();
    }
  });
  document.getElementById("input-opt-bench-ext-notes")?.addEventListener("input", (e) => {
    uiState.opt.benchExtNotesDraft = (e.target as HTMLInputElement).value;
    uiState.opt.benchDirty = true;
  });
  document.getElementById("input-opt-bench-ext-notes")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addExternalRepoFromDraft();
    }
  });
  document.getElementById("btn-opt-bench-add-ext")?.addEventListener("click", addExternalRepoFromDraft);

  document.querySelectorAll<HTMLInputElement>("[data-opt-bench-ext-toggle]").forEach((chk) => {
    chk.addEventListener("change", () => {
      const id = chk.dataset.optBenchExtToggle || "";
      uiState.opt.benchExternalRepos = uiState.opt.benchExternalRepos.map((r) =>
        r.id === id ? { ...r, enabled: chk.checked } : r
      );
      uiState.opt.benchDirty = true;
      render();
    });
  });

  document.querySelectorAll<HTMLElement>("[data-opt-bench-ext-remove]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.optBenchExtRemove || "";
      uiState.opt.benchExternalRepos = uiState.opt.benchExternalRepos.filter((r) => r.id !== id);
      uiState.opt.benchDirty = true;
      render();
    });
  });

  document.getElementById("btn-opt-bench-select-top")?.addEventListener("click", () => {
    const detected = uiState.payload?.optimizer?.customBenchmark?.detectedBenchmarks || [];
    uiState.opt.benchSelectedExisting = detected
      .slice(0, 3)
      .map((d) => d.command || d.path || d.id)
      .filter(Boolean);
    uiState.opt.benchDirty = true;
    render();
  });

  document.getElementById("btn-opt-bench-clear-existing")?.addEventListener("click", () => {
    uiState.opt.benchSelectedExisting = [];
    uiState.opt.benchDirty = true;
    render();
  });

  document.getElementById("input-opt-bench-workflow")?.addEventListener("input", (e) => {
    const val = (e.target as HTMLTextAreaElement).value;
    uiState.opt.benchCustomWorkflow = val;
    uiState.opt.benchDirty = true;
    if (val.trim().length > 0 && !uiState.opt.benchIncludeCustom) {
      uiState.opt.benchIncludeCustom = true;
      const chk = document.getElementById("chk-opt-bench-custom") as HTMLInputElement | null;
      if (chk) chk.checked = true;
      const saveEl = document.getElementById("btn-opt-bench-save") as HTMLButtonElement | null;
      if (saveEl) saveEl.disabled = false;
      const dockSaveEl = document.getElementById("dock-opt-bench-save") as HTMLButtonElement | null;
      if (dockSaveEl) dockSaveEl.disabled = false;
    }
  });
  document.getElementById("input-opt-bench-name")?.addEventListener("input", (e) => {
    uiState.opt.benchCustomName = (e.target as HTMLInputElement).value;
    uiState.opt.benchDirty = true;
  });
  document.getElementById("input-opt-bench-metric")?.addEventListener("input", (e) => {
    uiState.opt.benchCustomMetric = (e.target as HTMLInputElement).value;
    uiState.opt.benchDirty = true;
  });
  document.getElementById("input-opt-bench-unit")?.addEventListener("input", (e) => {
    uiState.opt.benchCustomUnit = (e.target as HTMLInputElement).value;
    uiState.opt.benchDirty = true;
  });
  document.getElementById("select-opt-bench-direction")?.addEventListener("change", (e) => {
    const val = (e.target as HTMLSelectElement).value;
    uiState.opt.benchCustomDirection = val === "maximize" ? "maximize" : "minimize";
    uiState.opt.benchDirty = true;
  });
  document.getElementById("input-opt-bench-workload")?.addEventListener("input", (e) => {
    uiState.opt.benchCustomWorkload = (e.target as HTMLInputElement).value;
    uiState.opt.benchDirty = true;
  });

  document.querySelectorAll<HTMLElement>("[data-opt-bench-save]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const loc = btn.dataset.optBenchSave;
      if (loc !== "repo-benchmarks" && loc !== "campaign-only") return;
      uiState.opt.benchSaveLocation = loc as BenchmarkSaveLocation;
      uiState.opt.benchDirty = true;
      render();
    });
  });

  document.getElementById("input-opt-bench-gh-repo")?.addEventListener("input", (e) => {
    uiState.opt.benchGithubRepoName = (e.target as HTMLInputElement).value;
  });
  document.getElementById("select-opt-bench-gh-vis")?.addEventListener("change", (e) => {
    uiState.opt.benchGithubVisibility = (e.target as HTMLSelectElement).value === "private" ? "private" : "public";
  });

  document.getElementById("btn-opt-publish-benchmark")?.addEventListener("click", () =>
    runGuardedAction(
      "opt-publish-benchmark",
      async () => {
        const p = uiState.payload!;
        const cb = p.optimizer?.customBenchmark;
        const repoSlug = (
          uiState.opt.benchGithubRepoName ||
          cb?.githubPublishRepoName ||
          cb?.recommendedPackage?.packageSlug ||
          `${(p.project.projectName || "app").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "app"}-benchmark`
        )
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, "-")
          .replace(/^-+|-+$/g, "");
        const visibility = uiState.opt.benchGithubVisibility === "private" ? "private" : "public";
        const lockedPaths = Object.keys(cb?.lockedFiles || {});
        const proposedPaths = Array.isArray(cb?.proposedFiles) ? cb.proposedFiles : [];
        const fileList = lockedPaths.length > 0 ? lockedPaths : proposedPaths;

        const prompt = [
          `[Optimizer · Publish Standalone Benchmark Package to GitHub] Package the benchmark harness built for **${p.project.projectName}** (${p.project.platformLabel}) as a clean standalone GitHub repository named **\`${repoSlug}\`** (visibility: **${visibility}**, license: **MIT**).`,
          cb?.customName || cb?.recommendedPackage?.name
            ? `- Benchmark Package Name: **${cb?.customName || cb?.recommendedPackage?.name}**`
            : null,
          fileList.length > 0 ? `- Source Harness Files: ${fileList.map((f) => `\`${f}\``).join(", ")}` : null,
          `Instructions: Delegate to \`opt-benchmark-architect\` (\`Model: "inherit"\`) following \`skills/optimizer/references/benchmark-architect.md\`:`,
          `1. Assemble a clean standalone directory containing \`README.md\` (plain-English overview + Quick Start), \`METHODOLOGY.md\`, \`CONTRIBUTING.md\`, \`LICENSE\`, calibration, deterministic synthetic fixture generator (ZERO large binaries), modular runner, anti-cheat scorer, zero-dep statistics, reporter, \`tests/test_scoring\`, and \`tests/test_repo_hygiene\`.`,
          `2. Run both unit tests and \`test_repo_hygiene\` to guarantee **0 secrets, 0 API keys, 0 local absolute paths, and 0 private data leaks**.`,
          `3. Show me the sanitized file tree and \`README.md\` summary, and ask for my explicit confirmation before creating the GitHub repo (\`gh repo create ${repoSlug} --${visibility}\`) or pushing signed commits.`,
        ]
          .filter((x): x is string => Boolean(x))
          .join("\n");

        const outcome = await sendThreadMessage(prompt, "opt-publish-benchmark");
        if (outcome === "sent") {
          setFeedbackBanner(
            "royal",
            "Packaging Benchmark for GitHub ✓",
            `Preparing standalone "${repoSlug}" package with privacy & hygiene audit`,
            "Nothing will be published to GitHub until you inspect the sanitized files and confirm.",
            true
          );
          showToast(`Sent GitHub benchmark packaging request for "${repoSlug}" ✓`, "success");
        }
        return outcome === "sent" || outcome === "deduped";
      },
      { cooldownMs: 12_000, sendsPrompt: true, setGlobalBusy: true }
    )
  );

  document.getElementById("btn-opt-bench-back")?.addEventListener("click", () => {
    uiState.opt.benchEditMode = false;
    const costOn = Boolean(uiState.opt.criteriaDraft.cost || uiState.payload?.optimizer?.criteria?.goals?.cost);
    uiState.opt.view = costOn ? "cloud" : "criteria";
    render();
  });

  document.getElementById("btn-opt-bench-cancel-edit")?.addEventListener("click", () => {
    uiState.opt.benchEditMode = false;
    uiState.opt.benchDirty = false;
    hydrateBenchmarkDraftFromState(uiState.payload?.optimizer?.customBenchmark, { resetDirty: true });
    render();
  });

  document.getElementById("btn-opt-bench-edit")?.addEventListener("click", () => {
    uiState.opt.benchEditMode = true;
    hydrateBenchmarkDraftFromState(uiState.payload?.optimizer?.customBenchmark, { resetDirty: true });
    render();
  });

  document.getElementById("input-opt-bench-revision-notes")?.addEventListener("input", (e) => {
    uiState.opt.benchRevisionNotes = (e.target as HTMLInputElement).value;
  });

  const handleBenchmarkSave = () => {
    const p = uiState.payload!;
    const cb = p.optimizer?.customBenchmark;
    const detected = Array.isArray(cb?.detectedBenchmarks) ? cb.detectedBenchmarks : [];
    const mix = computeBenchmarkMixSummary(uiState.opt, cb);
    // Auto-include any valid URL still typed in the paste box so users don't lose it if they skip "+ Add Repo"
    const mergedExternalRepos: ExternalBenchmarkRepo[] = [...uiState.opt.benchExternalRepos];
    if (mix.pendingDraftRepo) {
      mergedExternalRepos.push(mix.pendingDraftRepo);
    }
    const activeExternalRepos = mergedExternalRepos.filter((r) => r && r.enabled !== false);
    const effectiveMode = mix.effectiveMode;
    const isBuildingHarness = mix.buildsHarness;
    const validSelected = mix.selectedExisting;
    const fbRefineNext = isFbRefinementPendingAfterGoals(p);
    const recPkg = cb?.recommendedPackage || null;

    return runGuardedAction(
      "opt-bench-save",
      async () => {
        try {
          if (uiState.opt.benchExtUrlDraft.trim() && !mix.pendingDraftRepo) {
            uiState.opt.benchExtUrlError = "Please paste a valid https:// repository URL (e.g., https://github.com/owner/repo) or clear the box.";
            showToast("Check the pasted GitHub benchmark URL before continuing.", "error");
            render();
            return false;
          }
          if (!mix.isValid) {
            showToast("Select at least one benchmark source above before continuing.", "error");
            return false;
          }

          const finalCustomName =
            uiState.opt.benchCustomName.trim() ||
            (mix.useRecommended && recPkg?.name ? recPkg.name : "");
          const finalRepoName =
            uiState.opt.benchGithubRepoName.trim() ||
            recPkg?.packageSlug ||
            `${(p.project.projectName || "app").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "app"}-benchmark`;

          const nextStatus = isBuildingHarness ? "designing" : "ready";
          if (uiState.canServerTools) {
            // Use dedicated UI-only tool (`visibility: ["app"]`) so the human owner can always save or modify
            // a benchmark mix cleanly (including after a fresh run or prior locked campaign) while keeping
            // model-side `opt_save_benchmark_plan` strictly anti-tamper locked.
            const saved = await callServer("opt_ui_save_benchmark_plan", {
              mode: effectiveMode,
              useRecommendedPackage: mix.useRecommended,
              includeCustom: mix.includeCustom,
              externalRepos: mergedExternalRepos,
              publishToGithubAtEnd: uiState.opt.benchPublishToGithub,
              githubPublishRepoName: finalRepoName,
              githubPublishVisibility: uiState.opt.benchGithubVisibility,
              selectedExisting: validSelected,
              customName: finalCustomName,
              customWorkflow: uiState.opt.benchCustomWorkflow.trim(),
              customMetric: uiState.opt.benchCustomMetric.trim(),
              customUnit: uiState.opt.benchCustomUnit.trim(),
              customDirection: uiState.opt.benchCustomDirection,
              customWorkload: uiState.opt.benchCustomWorkload.trim(),
              saveLocation: uiState.opt.benchSaveLocation,
              status: nextStatus,
              confirmed: true,
            });
            if (saved) {
              uiState.opt.benchDirty = false;
              uiState.opt.benchEditMode = false;
              uiState.opt.benchExtUrlDraft = "";
              uiState.opt.benchExtNotesDraft = "";
              uiState.opt.benchExtUrlError = "";
              syncDraftsFromPayload(saved, false);
            }
          } else {
            uiState.opt.benchDirty = false;
            uiState.opt.benchEditMode = false;
            uiState.opt.benchExternalRepos = mergedExternalRepos;
            uiState.opt.benchExtUrlDraft = "";
            uiState.opt.benchExtNotesDraft = "";
            uiState.opt.benchExtUrlError = "";
            if (uiState.payload?.optimizer) {
              const now = new Date().toISOString();
              uiState.payload.optimizer.customBenchmark = {
                checkedAt: cb?.checkedAt || now,
                detectedBenchmarks: detected,
                filteredOutCount: cb?.filteredOutCount || 0,
                selectionGuidance: cb?.selectionGuidance || "",
                recommendedPackage: recPkg,
                useRecommendedPackage: mix.useRecommended,
                includeCustom: mix.includeCustom,
                externalRepos: mergedExternalRepos,
                publishToGithubAtEnd: uiState.opt.benchPublishToGithub,
                githubPublishRepoName: finalRepoName,
                githubPublishVisibility: uiState.opt.benchGithubVisibility,
                mode: effectiveMode,
                selectedExisting: validSelected,
                customName: finalCustomName,
                customWorkflow: uiState.opt.benchCustomWorkflow.trim(),
                customMetric: uiState.opt.benchCustomMetric.trim(),
                customUnit: uiState.opt.benchCustomUnit.trim(),
                customDirection: uiState.opt.benchCustomDirection,
                customWorkload: uiState.opt.benchCustomWorkload.trim(),
                proposedCommand: cb?.proposedCommand || "",
                proposedFiles: cb?.proposedFiles || [],
                saveLocation: uiState.opt.benchSaveLocation,
                status: nextStatus,
                confirmed: true,
                confirmedAt: now,
                lockedAt: null,
                calibration: cb?.calibration || null,
                lockedFiles: cb?.lockedFiles || {},
                userNotes: "",
                updatedAt: now,
              };
            }
          }

          const latestPayload = uiState.payload!;
          const sc = latestPayload.workflow.optimizerScope === "entire-app" ? "Entire App" : "Task-Related Area Only";

          if (isBuildingHarness) {
            uiState.opt.view = "benchmark-setup";
            await callServer("bs_update_progress", {
              tool: "optimizer",
              kind: "benchmark-design",
              title: `Designing & Calibrating Benchmark Package for ${latestPayload.project.projectName}…`,
              step: "Benchmark Architect is building a cohesive anti-cheat harness & running ≥4× untouched calibration runs…",
              percent: 15,
            }).catch(() => null);

            const criteriaLines = buildOptCriteriaPromptLines(latestPayload);
            const saveDesc =
              uiState.opt.benchSaveLocation === "campaign-only"
                ? "Campaign-Only (temporary inside Builder Suite campaign folder — zero working tree diff)"
                : `Keep in Repo (\`benchmarks/${finalRepoName}/\` — reusable for future CI & ready to publish to GitHub)`;
            const stackSpecLines = [
              `- Combined Benchmark Stack: **${mix.summaryPills.join(" + ")}** (mode: \`${effectiveMode}\`)`,
              mix.useRecommended && recPkg
                ? `- Recommended Unified Package Concept: **${recPkg.name}** (\`${recPkg.packageSlug}\`) — combine tracks: ${recPkg.tracks.map((t) => `${t.id} ${t.title}`).join(", ")}`
                : null,
              activeExternalRepos.length > 0
                ? `- External GitHub Benchmark Repos (clone read-only into isolated scratch folder, inspect README/methodology, and integrate cleanly): ${activeExternalRepos.map((r) => `${r.url}${r.notes ? ` — Note: ${r.notes}` : ""}`).join("; ")}`
                : null,
              validSelected.length > 0
                ? `- Selected Existing Repo Benchmarks: ${validSelected.map((c) => `\`${c}\``).join(", ")}`
                : null,
              mix.includeCustom && uiState.opt.benchCustomWorkflow.trim()
                ? `- Plain-English Custom Benchmark Request: ${uiState.opt.benchCustomWorkflow.trim()}`
                : mix.includeCustom
                  ? `- Custom Benchmark Request: *(User opted in without extra notes — auto-design the highest-signal deterministic workflow from the confirmed Goals & codebase scan)*`
                  : null,
              finalCustomName ? `- Benchmark Package Name: **${finalCustomName}**` : null,
              uiState.opt.benchCustomMetric.trim()
                ? `- Primary Metric: \`${uiState.opt.benchCustomMetric.trim()}\`${uiState.opt.benchCustomUnit.trim() ? ` (unit: \`${uiState.opt.benchCustomUnit.trim()}\`)` : ""} · Direction: **${uiState.opt.benchCustomDirection === "maximize" ? "Higher is better" : "Lower is better"}**`
                : `- Metric Direction Preference: **${uiState.opt.benchCustomDirection === "maximize" ? "Higher is better" : "Lower is better"}**`,
              uiState.opt.benchCustomWorkload.trim()
                ? `- Workload / Fixture Size: ${uiState.opt.benchCustomWorkload.trim()}`
                : null,
              `- Save Location: **${saveDesc}**`,
              uiState.opt.benchPublishToGithub
                ? `- Post-Optimization GitHub Publishing: **Enabled** (structure with standalone \`README.md\`, \`METHODOLOGY.md\`, \`CONTRIBUTING.md\`, \`LICENSE\`, zero large binaries, and \`test_repo_hygiene\` so we can offer to publish \`${finalRepoName}\` at conclusion).`
                : null,
            ].filter((x): x is string => Boolean(x));

            const prompt = [
              `[Optimizer Benchmark Architect Setup] Design, build, and calibrate the selected benchmark harness stack for **${latestPayload.project.projectName}** (${latestPayload.project.platformLabel}, Scope: **${sc}**).`,
              ...criteriaLines,
              ...stackSpecLines,
              `Instructions: Delegate harness design & calibration to specialist agent \`opt-benchmark-architect\` (\`Model: "inherit"\`) following \`skills/optimizer/references/benchmark-architect.md\`. Do NOT modify application source code yet.`,
              `1. **Phase 0 App-Purpose, Loading-Screen & User-Wait Discovery Audit (Mandatory First):** Study what this app actually is, audit all loading screens / splash screens / skeletons / blocking spinners (>150 ms in real use), and inventory **every non-trivial moment that makes a user wait** (launch/open-file-to-ready or active playback motion, loading-screen-to-usable-content, core interactions/search/seek, heavy export/save/build, sustained session stability, and cloud/API cost).`,
              `2. **True End-to-End Boundary (Zero Fake Shortcuts):** Measure every primary user-wait track **end-to-end through the real shipping app / browser / CLI / live server** from real user trigger until any loading/splash state is completely gone and real visible/interactive content (or advancing live frames + audio for media playback) renders — NEVER just an internal \`dlopen\` library call, Frame-0 memory copy, or hiding a spinner without speeding up underlying load work. Keep any internal library micro-probes clearly labeled as secondary \`engine-diagnostic\` tracks only.`,
              `3. **Live External GitHub Benchmark Execution:** If external GitHub benchmark repo(s) were attached above, clone read-only to scratch and **actually execute** their runnable benchmark tracks against the current build (never claim integration by only reading a stale pre-recorded summary JSON; surface missing prerequisites honestly if blocked).`,
              `4. **Calibrate & Publish User-Wait Proof:** Run **≥4× untouched calibration runs** (verifying CV% ≤ 15%), then call \`opt_save_benchmark_plan(status="ready-for-approval", customName, proposedCommand, proposedFiles, customMetric, customUnit, customDirection, customWorkload, userWaitMoments=[{ moment, trigger, doneWhen, measurementBoundary, trackId }], calibration={ count, runs, mean, median, stdev, cvPct, maxCvPct, stable }, confirmed=true)\` so I can inspect the exact User-Wait coverage & boundaries and 1-click SHA-256 hash-lock it in Builder Suite before Discovery/Optimization proceeds.`,
            ].join("\n");

            const outcome = await sendThreadMessage(prompt, "opt-bench-design");
            if (outcome === "sent") {
              setFeedbackBanner(
                "royal",
                "Benchmark Architect Started ✓",
                "Building & calibrating your cohesive benchmark package (≥4× untouched runs)",
                "Zero edits to your app code yet. Once calibrated, the exact command, files, and stability stats will appear here for your 1-click SHA-256 hash-lock.",
                true
              );
              showToast("Sent benchmark package build request to Benchmark Architect ✓", "success");
            }
            return outcome === "sent" || outcome === "deduped";
          }

          // Existing / External-only benchmark stack confirmed -> proceed cleanly to Feature Builder Refine (if pending) or Optimizer Discovery!
          if (uiState.opt.freshAssessmentPending && uiState.canServerTools) {
            uiState.pinnedCampaignDir = "";
            const freshRes = await callServer("opt_set_assessment_choice", { decision: "fresh" }).catch(() => null);
            if (freshRes) syncDraftsFromPayload(freshRes, false);
          }
          const wasFresh = uiState.opt.freshAssessmentPending;
          uiState.opt.freshAssessmentPending = false;

          if (isFbRefinementPendingAfterGoals(uiState.payload)) {
            navigateToScreen("feature-builder");
            uiState.fb.view = "refine";
            if (!uiState.fb.refineBriefDirty) {
              uiState.fb.refineBriefDraft =
                uiState.payload?.featureBuilder?.refinement?.taskBrief ||
                uiState.payload?.workflow?.taskBrief ||
                uiState.setup.taskBrief ||
                "";
            }
            setFeedbackBanner(
              "royal",
              "Benchmark Stack Confirmed · Stage 1 Next",
              "Now refine your Feature Builder task before building starts",
              "Your Optimizer goals and benchmark stack are locked in for Stage 2. Decide below whether Gemini should run pre-build refinement questions first."
            );
            showToast("Benchmark stack confirmed — refine your Feature Builder task next ✓", "success");
            return true;
          }

          const upd = await callServer("bs_update_progress", {
            tool: "optimizer",
            kind: "discovering",
            title: `Studying ${latestPayload.project.projectName} & Researching Optimizations…`,
            step: `Confirmed goals & benchmark stack (${sc}) — launching Phase 00A/00B discovery…`,
            percent: 15,
          }).catch(() => null);
          if (upd) syncDraftsFromPayload(upd, false);
          uiState.opt.view = "targets";

          const orchMode = latestPayload.workflow.orchestrationMode || uiState.setup.orchestrationMode || "swarm-teamwork";
          const orchSuffix =
            orchMode === "single"
              ? ""
              : orchMode === "teamwork"
                ? " Use `/teamwork` (`invoke_subagent(TypeName=\"teamwork\", Model=\"inherit\", Prompt=\"[skip-interview] ...\")`) by default."
                : " Run Phase 00A/00B across parallel native `/swarm` workers (`swarm` tool, `model` omitted) by default.";
          const criteriaLines = buildOptCriteriaPromptLines(uiState.payload!);
          const header = wasFresh
            ? `[Optimizer Fresh Assessment] Start a brand-new Optimizer assessment in a fresh campaign directory for **${latestPayload.project.projectName}** (${latestPayload.project.platformLabel}, Scope: **${sc}**).`
            : `Start **2. Optimizer** on **${latestPayload.project.projectName}** (${latestPayload.project.platformLabel}) with scope: **${sc}**.`;
          const extNote =
            activeExternalRepos.length > 0
              ? ` Clone any listed external GitHub benchmark repo(s) read-only into an isolated scratch directory and inspect their README/methodology before running them.`
              : "";
          const outcome = await sendThreadMessage(
            [
              header,
              ...criteriaLines,
              `Use the confirmed benchmark stack above as the integrity anchor.${extNote} Execute **Phase 00A** (exhaustive read-only codebase study) followed by **Phase 00B** (mandatory deep external SOTA research via \`dd_campaign.py record-research\`), then publish evidence-backed targets with \`criteria_impacts\` and honest \`tradeoff_options\` via \`record-discovery\` to Builder Suite.${orchSuffix}`,
            ].join("\n"),
            "workflow-launch"
          );
          if (outcome === "sent") {
            setFeedbackBanner(
              "success",
              "Benchmarks Confirmed & Discovery Started ✓",
              "Gemini is studying your codebase & running deep SOTA research",
              "Zero RL budget spent yet. Your Research Dossier and benchmarkable targets will populate here automatically.",
              true
            );
            showToast("Confirmed benchmark stack & started Optimizer discovery ✓", "success");
          }
          return outcome === "sent" || outcome === "deduped";
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), "error");
          return false;
        }
      },
      isBuildingHarness
        ? { cooldownMs: 12_000, sendsPrompt: true, setGlobalBusy: true }
        : fbRefineNext
          ? { cooldownMs: 2000, sendsPrompt: false, setGlobalBusy: true }
          : { cooldownMs: 15_000, alsoCooldownKeys: ["btn-opt-start-discovery"], sendsPrompt: true, setGlobalBusy: true }
    );
  };
  document.getElementById("btn-opt-bench-save")?.addEventListener("click", handleBenchmarkSave);
  document.getElementById("dock-opt-bench-save")?.addEventListener("click", handleBenchmarkSave);

  const handleBenchmarkRefresh = () =>
    runGuardedAction(
      "opt-bench-refresh",
      async () => {
        if (!uiState.canServerTools) {
          showToast("Live refresh requires an active MCP server connection.", "default");
          return false;
        }
        try {
          const prevStatus = uiState.payload?.optimizer?.customBenchmark?.status || "idle";
          const res = await callServer("bs_get_state", { focusScreen: "optimizer" });
          if (res) {
            syncDraftsFromPayload(res, false, false);
            const nextStatus = res.optimizer?.customBenchmark?.status || "idle";
            if (prevStatus === "designing" && nextStatus === "ready-for-approval") {
              uiState.opt.benchEditMode = false;
              showToast("Custom benchmark calibrated & ready for approval ✓", "success");
            } else if (nextStatus === "locked") {
              showToast("Custom benchmark is SHA-256 hash-locked ✓", "success");
            } else {
              showToast("Refreshed — Gemini is still calibrating your custom benchmark…", "default");
            }
          }
          return true;
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), "error");
          return false;
        }
      },
      { cooldownMs: 2000 }
    );
  document.getElementById("btn-opt-bench-refresh")?.addEventListener("click", handleBenchmarkRefresh);
  document.getElementById("dock-opt-bench-refresh")?.addEventListener("click", handleBenchmarkRefresh);

  const handleBenchmarkApprove = () => {
    const fbRefineNext = isFbRefinementPendingAfterGoals(uiState.payload);
    return runGuardedAction(
      "opt-bench-approve",
      async () => {
        try {
          const notes = uiState.opt.benchRevisionNotes.trim();
          if (uiState.canServerTools) {
            const res = await callServer("opt_approve_custom_benchmark", {
              action: "approve",
              userNotes: notes || undefined,
            });
            if (res) {
              uiState.opt.benchRevisionNotes = "";
              uiState.opt.benchDirty = false;
              uiState.opt.benchEditMode = false;
              syncDraftsFromPayload(res, true);
            }
          } else if (uiState.payload?.optimizer?.customBenchmark) {
            const now = new Date().toISOString();
            uiState.payload.optimizer.customBenchmark = {
              ...uiState.payload.optimizer.customBenchmark,
              status: "locked",
              confirmed: true,
              lockedAt: now,
              userNotes: notes || uiState.payload.optimizer.customBenchmark.userNotes,
              updatedAt: now,
            };
            uiState.opt.benchRevisionNotes = "";
            uiState.opt.benchDirty = false;
            uiState.opt.benchEditMode = false;
          }

          if (uiState.opt.freshAssessmentPending && uiState.canServerTools) {
            uiState.pinnedCampaignDir = "";
            const freshRes = await callServer("opt_set_assessment_choice", { decision: "fresh" }).catch(() => null);
            if (freshRes) syncDraftsFromPayload(freshRes, false);
          }
          const wasFresh = uiState.opt.freshAssessmentPending;
          uiState.opt.freshAssessmentPending = false;

          if (isFbRefinementPendingAfterGoals(uiState.payload)) {
            navigateToScreen("feature-builder");
            uiState.fb.view = "refine";
            if (!uiState.fb.refineBriefDirty) {
              uiState.fb.refineBriefDraft =
                uiState.payload?.featureBuilder?.refinement?.taskBrief ||
                uiState.payload?.workflow?.taskBrief ||
                uiState.setup.taskBrief ||
                "";
            }
            setFeedbackBanner(
              "success",
              "Benchmark SHA-256 Hash-Locked · Stage 1 Next ✓",
              "Your custom benchmark is locked read-only — now refine your Feature Builder task",
              "Optimizer will reuse this SHA-256 hash-locked benchmark automatically once Feature Builder completes."
            );
            showToast("Custom benchmark SHA-256 hash-locked — refine Feature Builder task next ✓", "success");
            return true;
          }

          const latestPayload = uiState.payload!;
          const sc = latestPayload.workflow.optimizerScope === "entire-app" ? "Entire App" : "Task-Related Area Only";
          const upd = await callServer("bs_update_progress", {
            tool: "optimizer",
            kind: "discovering",
            title: `Studying ${latestPayload.project.projectName} & Researching Optimizations…`,
            step: `Custom benchmark SHA-256 hash-locked (${sc}) — proceeding to Phase 00A/00B discovery…`,
            percent: 20,
          }).catch(() => null);
          if (upd) syncDraftsFromPayload(upd, false);
          uiState.opt.view = "targets";

          const orchMode = latestPayload.workflow.orchestrationMode || uiState.setup.orchestrationMode || "swarm-teamwork";
          const orchSuffix =
            orchMode === "single"
              ? ""
              : orchMode === "teamwork"
                ? " Use `/teamwork` (`invoke_subagent(TypeName=\"teamwork\", Model=\"inherit\", Prompt=\"[skip-interview] ...\")`) by default."
                : " Run Phase 00A/00B across parallel native `/swarm` workers (`swarm` tool, `model` omitted) by default.";
          const criteriaLines = buildOptCriteriaPromptLines(latestPayload);
          const header = wasFresh
            ? `[Optimizer Benchmark Approved & Fresh Assessment] Approved and SHA-256 hash-locked the custom benchmark for **${latestPayload.project.projectName}** (${latestPayload.project.platformLabel}, Scope: **${sc}**).`
            : `[Optimizer Benchmark Approved & Hash-Locked] Approved and SHA-256 hash-locked the custom benchmark for **${latestPayload.project.projectName}** (${latestPayload.project.platformLabel}, Scope: **${sc}**).`;
          const promptLines = [
            header,
            ...criteriaLines,
            notes ? `- Approval Note: ${notes}` : null,
            `Treat every SHA-256 hash-locked benchmark file above as strictly READ-ONLY (never edit or weaken it). Proceed immediately with **Phase 00A** (exhaustive codebase study) and **Phase 00B** (mandatory deep external SOTA research via \`dd_campaign.py record-research\`), then publish evidence-backed targets via \`record-discovery\` to Builder Suite.${orchSuffix}`,
          ].filter((x): x is string => Boolean(x));

          const outcome = await sendThreadMessage(promptLines.join("\n"), "opt-bench-approve");
          if (outcome === "sent") {
            setFeedbackBanner(
              "success",
              "Benchmark SHA-256 Hash-Locked ✓",
              "Approved & locked read-only — Gemini is now running Optimizer discovery",
              "Every candidate win will be verified against your hash-locked benchmark with zero benchmark tampering.",
              true
            );
            showToast("Custom benchmark SHA-256 hash-locked & discovery started ✓", "success");
          }
          return outcome === "sent" || outcome === "deduped";
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), "error");
          return false;
        }
      },
      fbRefineNext
        ? { cooldownMs: 2500, sendsPrompt: false, setGlobalBusy: true }
        : { cooldownMs: 12_000, alsoCooldownKeys: ["btn-opt-start-discovery"], sendsPrompt: true, setGlobalBusy: true }
    );
  };
  document.getElementById("btn-opt-bench-approve")?.addEventListener("click", handleBenchmarkApprove);
  document.getElementById("dock-opt-bench-approve")?.addEventListener("click", handleBenchmarkApprove);

  document.getElementById("btn-opt-bench-revise")?.addEventListener("click", () =>
    runGuardedAction(
      "opt-bench-revise",
      async () => {
        try {
          const notes = uiState.opt.benchRevisionNotes.trim();
          if (uiState.canServerTools) {
            const res = await callServer("opt_approve_custom_benchmark", {
              action: "revise",
              userNotes: notes || "Please refine the custom benchmark harness and re-calibrate.",
            });
            if (res) {
              uiState.opt.benchRevisionNotes = "";
              uiState.opt.benchEditMode = false;
              syncDraftsFromPayload(res, false);
            }
          } else if (uiState.payload?.optimizer?.customBenchmark) {
            uiState.payload.optimizer.customBenchmark = {
              ...uiState.payload.optimizer.customBenchmark,
              status: "designing",
              lockedAt: null,
              lockedFiles: {},
              userNotes: notes,
              updatedAt: new Date().toISOString(),
            };
            uiState.opt.benchRevisionNotes = "";
            uiState.opt.benchEditMode = false;
          }
          uiState.opt.view = "benchmark-setup";

          const p = uiState.payload!;
          const cb = p.optimizer?.customBenchmark;
          const prompt = [
            `[Optimizer Custom Benchmark Revision] Please revise the custom benchmark harness **${cb?.customName || "Custom Benchmark"}** for **${p.project.projectName}** before SHA-256 hash-locking.`,
            notes
              ? `- Requested Changes: ${notes}`
              : `- Requested Changes: Improve determinism / stability and tighten measurement accuracy.`,
            cb?.proposedCommand ? `- Current Command: \`${cb.proposedCommand}\`` : null,
            `Keep app source code untouched, update the benchmark harness, re-run **≥4× untouched calibration passes**, and publish the updated spec via \`opt_save_benchmark_plan(status="ready-for-approval", ...)\` for re-approval in Builder Suite.`,
          ]
            .filter((x): x is string => Boolean(x))
            .join("\n");

          const outcome = await sendThreadMessage(prompt, "opt-bench-revise");
          if (outcome === "sent") {
            setFeedbackBanner(
              "royal",
              "Revision Requested ✓",
              "Sent your custom benchmark revision notes to Gemini",
              "Gemini is updating the harness and re-running ≥4× untouched calibration passes. Updated results will appear here automatically.",
              true
            );
            showToast("Sent custom benchmark revision request to Gemini ✓", "success");
          }
          return outcome === "sent" || outcome === "deduped";
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), "error");
          return false;
        }
      },
      { cooldownMs: 10_000, sendsPrompt: true, setGlobalBusy: true }
    )
  );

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
        const isReloadOnly = Boolean(!p.optimizer?.has_campaign && p.lastCompletedActivity?.tool === "optimizer");
        uiState.launchRefreshMisses = 0;
        autoSyncUnchangedTicks = 0;
        if (isReloadOnly) {
          const upd = await callServer("bs_update_progress", {
            tool: "optimizer",
            kind: "discovering",
            title: `Re-attaching saved Optimizer results for ${p.project.projectName}…`,
            step: "Asking Gemini to attach the already-saved campaign directory into Builder Suite…",
            percent: 90,
          }).catch(() => null);
          if (upd) syncDraftsFromPayload(upd, false);
          const projPathArg = p.project.localPath || p.project.githubUrl || p.project.projectName;
          const outcome = await sendThreadMessage(
            [
              `Optimizer already finished Phase 00A–00C on **${p.project.projectName}** (${p.project.platformLabel}), but the saved campaign directory hasn't loaded into the Builder Suite Side Pane yet.`,
              `Do **NOT** re-run discovery or research from scratch. Simply locate the saved campaign directory (containing \`discovery_catalog.json\` and \`research_dossier.json\`) and re-attach it now by calling \`open_builder_suite(projectPath="${projPathArg}", campaignDir="<saved_campaign_dir>", screen="optimizer", subview="targets")\`.`,
            ].join("\n"),
            "workflow-reload"
          );
          if (outcome === "sent") {
            setFeedbackBanner(
              "royal",
              "Reload Requested ✓",
              "Asked Gemini to re-attach your saved Optimizer results",
              "Gemini will attach the existing campaign directory without re-running discovery. Results will load here automatically.",
              true
            );
            showToast("Asked Gemini to re-attach saved Optimizer results ✓", "success");
          }
          return outcome === "sent" || outcome === "deduped";
        }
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

  const jumpToFirstUnansweredDecision = () => {
    const firstUnanswered =
      document.querySelector<HTMLElement>(".mf-decision-card:not(.mf-decision-card--answered)") ||
      document.getElementById("ec-decisions-section");
    if (!firstUnanswered) return;
    firstUnanswered.scrollIntoView({ behavior: "smooth", block: "center" });
    if (firstUnanswered.classList.contains("mf-decision-card")) {
      firstUnanswered.classList.remove("mf-decision-card--attention");
      void firstUnanswered.offsetWidth;
      firstUnanswered.classList.add("mf-decision-card--attention");
      window.setTimeout(() => firstUnanswered.classList.remove("mf-decision-card--attention"), 1600);
    }
  };

  const syncEcCompletionBannerForChoices = () => {
    const fb = uiState.feedbackBanner;
    const p = uiState.payload;
    if (!fb || fb.working || fb.tool !== "error-checker" || !p) return;
    const hs = p.errorChecker?.humanSummary;
    const openCount = Array.isArray(hs?.openRealIssues) ? hs.openRealIssues.length : 0;
    const decs: any[] = Array.isArray(hs?.decisionsNeeded) ? hs.decisionsNeeded : [];
    const fixedCount = Array.isArray(hs?.fixedClusters) ? hs.fixedClusters.length : 0;
    if (decs.length === 0) return;
    const unanswered = decs.filter((d: any) => {
      const picked = uiState.ec.decisionSelections[d.id];
      return !(picked && normalizeEcDecisionOptions(d).some((o) => o.id === picked));
    }).length;
    const bugPhrase = `${openCount} Bug${openCount === 1 ? "" : "s"}`;
    const decPhrase = `${decs.length} Decision${decs.length === 1 ? "" : "s"}`;
    const unifiedCta =
      openCount > 0 ? `Apply ${decPhrase} & Fix All ${bugPhrase} →` : `Send All ${decPhrase} →`;
    if (unanswered === 0) {
      uiState.feedbackBanner = {
        ...fb,
        badge: "100% Complete · Action Ready ✓",
        title: `All ${decPhrase} Picked — Click "${unifiedCta}" Below`,
        detail: `Error identification is 100% complete.${fixedCount > 0 ? ` ${fixedCount} fix${fixedCount === 1 ? "" : "es"} already verified.` : ""} Click "${unifiedCta}" below to send everything to Gemini in one step.`,
      };
    } else {
      uiState.feedbackBanner = {
        ...fb,
        badge: "100% Complete · Choices Needed ✓",
        title:
          openCount > 0
            ? `All ${bugPhrase} Identified — Pick ${unanswered} Decision${unanswered === 1 ? "" : "s"} Below, Then Click Fix`
            : `Error Check Complete — Pick ${unanswered} Decision${unanswered === 1 ? "" : "s"} Below to Send`,
        detail: `Error identification is 100% complete.${fixedCount > 0 ? ` ${fixedCount} fix${fixedCount === 1 ? "" : "es"} already verified.` : ""} Pick an option for each locked-test decision below (or click "Use Recommended for All") to unlock "${unifiedCta}".`,
      };
    }
  };

  document.querySelectorAll<HTMLElement>("[data-ec-pick-decision]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const decId = btn.dataset.ecPickDecision || "";
      const optId = btn.dataset.ecPickOption || "";
      if (!decId || !optId) return;
      uiState.ec.decisionSelections = {
        ...uiState.ec.decisionSelections,
        [decId]: optId,
      };
      syncEcCompletionBannerForChoices();
      render();
    });
  });

  document.getElementById("btn-ec-select-all-rec")?.addEventListener("click", () => {
    const p = uiState.payload;
    const decs: any[] = p?.errorChecker?.humanSummary?.decisionsNeeded || [];
    if (decs.length === 0) return;
    const nextSel: Record<string, string> = { ...uiState.ec.decisionSelections };
    for (const dec of decs) {
      const opts = normalizeEcDecisionOptions(dec);
      const rec = opts.find((o) => o.recommended) || opts[0];
      if (rec) nextSel[dec.id] = rec.id;
    }
    uiState.ec.decisionSelections = nextSel;
    syncEcCompletionBannerForChoices();
    render();
    showToast(`Selected Gemini's recommended option for all ${decs.length} decision${decs.length === 1 ? "" : "s"} ✓`, "success");
  });

  document.querySelectorAll<HTMLElement>("[data-ec-jump-decisions]").forEach((btn) => {
    btn.addEventListener("click", () => {
      jumpToFirstUnansweredDecision();
    });
  });

  const handleEcFixAll = () =>
    runGuardedAction(
      "ec-fix-all",
      async () => {
        const p = uiState.payload!;
        const hs = p.errorChecker?.humanSummary;
        const openBugs: any[] = hs?.openRealIssues || [];
        const decisions: any[] = hs?.decisionsNeeded || [];
        const resolvedDecisions: Array<{ dec: any; opt: ReturnType<typeof normalizeEcDecisionOptions>[number] }> = [];
        let unansweredCount = 0;
        for (const dec of decisions) {
          const opts = normalizeEcDecisionOptions(dec);
          const pickedId = uiState.ec.decisionSelections[dec.id];
          const opt = opts.find((o) => o.id === pickedId);
          if (!opt) {
            unansweredCount += 1;
          } else {
            resolvedDecisions.push({ dec, opt });
          }
        }
        if (unansweredCount > 0) {
          jumpToFirstUnansweredDecision();
          showToast(
            `Choose an option for ${unansweredCount} remaining decision${unansweredCount === 1 ? "" : "s"} first (or click "Use Recommended for All").`,
            "error"
          );
          return false;
        }
        const ecMaxRounds = p.workflow.errorCheckerMaxRounds ?? uiState.setup.errorCheckerMaxRounds ?? 3;
        const parts: string[] = [];
        if (resolvedDecisions.length > 0 && openBugs.length > 0) {
          parts.push(
            `Apply all **${resolvedDecisions.length} owner-approved locked-test/spec decision(s)** AND fix all **${openBugs.length} open bug(s)** in **3. Error Checker** on **${p.project.projectName}** (${p.project.platformLabel}):`
          );
        } else if (resolvedDecisions.length > 0) {
          parts.push(
            `Apply all **${resolvedDecisions.length} owner-approved locked-test/spec decision(s)** in **3. Error Checker** on **${p.project.projectName}** (${p.project.platformLabel}):`
          );
        } else {
          parts.push(
            `Proceed with fixing all **${openBugs.length} open bug(s)** in **3. Error Checker** on **${p.project.projectName}** (${p.project.platformLabel}) following the planned fix steps:`
          );
        }
        if (resolvedDecisions.length > 0) {
          const decLines = resolvedDecisions
            .map(({ dec, opt }, i) => {
              const paths = Array.isArray(dec.lockedPaths) && dec.lockedPaths.length > 0 ? ` [\`${dec.lockedPaths.join(", ")}\`]` : "";
              const ruling = opt.rulingText && opt.rulingText !== opt.label ? ` — ${opt.rulingText}` : "";
              return `${i + 1}. **${dec.cause}** (${dec.title}${paths}): **${opt.label}**${ruling}`;
            })
            .join("\n");
          parts.push(`\n**Locked Test & Spec Decisions (Owner Approved):**\n${decLines}`);
        }
        if (openBugs.length > 0) {
          const listText = openBugs
            .map((b, i) => `${i + 1}. ${b.cause} — ${b.title}`)
            .join("\n");
          parts.push(`\n**Open Bugs to Fix & Verify (${openBugs.length}):**\n${listText}`);
        }
        parts.push(
          `\nMax fix rounds cap: ${ecMaxRounds} round${ecMaxRounds === 1 ? "" : "s"} (stop and ask user before exceeding). Verify each change live, run blind independent verification, and update Builder Suite live with plain-English status.`
        );
        const prompt = parts.join("\n");
        const outcome = await sendThreadMessage(prompt);
        if (outcome === "sent") {
          const bannerTitle =
            resolvedDecisions.length > 0 && openBugs.length > 0
              ? `Sent ${resolvedDecisions.length} decision${resolvedDecisions.length === 1 ? "" : "s"} & asked Gemini to fix all ${openBugs.length} bug${openBugs.length === 1 ? "" : "s"}`
              : resolvedDecisions.length > 0
                ? `Sent all ${resolvedDecisions.length} owner decision${resolvedDecisions.length === 1 ? "" : "s"} to Gemini`
                : `Asked Gemini to fix & blind-verify all ${openBugs.length} bug${openBugs.length === 1 ? "" : "s"}`;
          setFeedbackBanner(
            "success",
            resolvedDecisions.length > 0 ? "Decisions & Fixes Sent ✓" : "Fix Request Sent ✓",
            bannerTitle,
            "Gemini is applying your choices and surgical patches, then running independent blind verification now. This screen updates automatically.",
            true
          );
          showToast(bannerTitle + " ✓", "success");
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
      const p0 = uiState.payload;
      const decs: any[] = p0?.errorChecker?.humanSummary?.decisionsNeeded || [];
      const unanswered = decs.filter((d: any) => {
        const picked = uiState.ec.decisionSelections[d.id];
        return !(picked && normalizeEcDecisionOptions(d).some((o) => o.id === picked));
      }).length;
      if (unanswered > 0) {
        jumpToFirstUnansweredDecision();
        showToast(`Choose an option for ${unanswered} decision${unanswered === 1 ? "" : "s"} above first.`, "error");
        return;
      }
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
      "btn-sec-start-full-audit",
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
  document.getElementById("dock-sec-configure-scope")?.addEventListener("click", () => {
    uiState.sec.view = "setup";
    render();
  });

  const sendSecFixGroup = (actionKey: string, mode: "crit-high" | "all" | "phase-0") =>
    runGuardedAction(
      actionKey,
      async () => {
        const p = uiState.payload!;
        const allFindings: SecurityFinding[] = p.securityAudit?.report?.findings || [];
        const sevRank: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, INFO: 4 };
        const openFindings = allFindings
          .filter((f) => f.status !== "fixed" && f.status !== "false-positive")
          .sort((a, b) => (sevRank[String(a.severity || "").toUpperCase()] ?? 9) - (sevRank[String(b.severity || "").toUpperCase()] ?? 9));
        let targets =
          mode === "all"
            ? openFindings.filter((f) => {
                const sev = String(f.severity || "").toUpperCase();
                return sev === "CRITICAL" || sev === "HIGH" || sev === "MEDIUM" || sev === "LOW";
              })
            : mode === "phase-0"
              ? openFindings.filter((f) => String(f.hardening_phase || "").toUpperCase() === "P0")
              : openFindings.filter(
                  (f) =>
                    String(f.severity || "").toUpperCase() === "CRITICAL" ||
                    String(f.severity || "").toUpperCase() === "HIGH"
                );
        if (targets.length === 0) targets = openFindings.slice(0, mode === "all" ? openFindings.length : 8);
        if (targets.length === 0) {
          showToast("No open findings remain to remediate ✓", "success");
          return false;
        }
        const maxListed = mode === "all" ? 20 : 12;
        const summaryLines = targets
          .slice(0, maxListed)
          .map(
            (f, i) =>
              `${i + 1}. [${f.severity} · ${f.hardening_phase || "P1"} · ${f.rule_id}] **${f.title}** at \`${f.location}\` (${[f.owasp_2025, f.asvs_5, f.cwe].filter(Boolean).join(" / ")})`
          )
          .join("\n");
        const remainingNote =
          targets.length > maxListed
            ? `\n...and ${targets.length - maxListed} additional open finding${targets.length - maxListed === 1 ? "" : "s"} in the Security Audit report — fix ALL ${targets.length} open findings systematically (Critical/High first, then Medium, then Low).`
            : "";
        const countsBySev = (["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const)
          .map((sev) => {
            const n = targets.filter((f) => String(f.severity || "").toUpperCase() === sev).length;
            return n > 0 ? `${n} ${sev[0] + sev.slice(1).toLowerCase()}` : "";
          })
          .filter(Boolean)
          .join(" · ");
        const heading =
          mode === "all"
            ? `Remediate **all ${targets.length} open security flaw${targets.length === 1 ? "" : "s"}** (${countsBySev || "Critical/High/Medium/Low"})`
            : mode === "phase-0"
              ? `Implement **Phase 0** defensive security fixes (${targets.length} item${targets.length === 1 ? "" : "s"})`
              : `Remediate all **${targets.length} open Critical/High** security finding${targets.length === 1 ? "" : "s"}`;
        const prompt = `${heading} in **4. Security Audit** on **${p.project.projectName}**:\n${summaryLines}${remainingNote}\n\nWork through every open flaw in priority order (Critical → High → Medium → Low), applying minimal, defensive fixes that strictly preserve functionality, UI, auth/login, cookies, CORS, and zero CSP violations. Before marking ANY item fixed, run \`sec_verify_remediation\` (with the project's build/test commands and live local preview URL/routes via \`allowLocalDev: true\` when available to prove 0 CSP/console/network/asset breakage and 0 new security findings), then mark verified items via \`sec_update_finding(status="fixed")\` and re-run \`sec_run_audit\`.`;
        const outcome = await sendThreadMessage(prompt);
        if (outcome === "sent") {
          setFeedbackBanner(
            "success",
            "Remediation Sent ✓",
            `Asked Gemini to fix ${mode === "all" ? `all ${targets.length}` : targets.length} security flaw${targets.length === 1 ? "" : "s"} (${countsBySev || "defensive fixes"})`,
            "Gemini is applying surgical hardening patches (Critical → High → Medium → Low) with zero-breakage verification.",
            true
          );
          showToast(`Sent ${targets.length} security flaw fix(es) to thread ✓`, "success");
        }
        return outcome === "sent" || outcome === "deduped";
      },
      { cooldownMs: 15_000, sendsPrompt: true }
    );

  document.getElementById("btn-sec-fix-p0")?.addEventListener("click", () => sendSecFixGroup("sec-fix-p0", "crit-high"));
  document.getElementById("dock-sec-fix-p0")?.addEventListener("click", () => sendSecFixGroup("sec-fix-p0", "crit-high"));
  document.getElementById("dock-sec-fix-all")?.addEventListener("click", () => sendSecFixGroup("sec-fix-all", "all"));
  document.getElementById("btn-sec-fix-all-plan")?.addEventListener("click", () => sendSecFixGroup("sec-fix-all", "all"));
  document.getElementById("btn-sec-fix-p0-plan")?.addEventListener("click", () => sendSecFixGroup("sec-fix-p0-plan", "phase-0"));

  document.getElementById("btn-sec-verify-in-ec")?.addEventListener("click", () => {
    const p = uiState.payload;
    if (!p) return;
    return runGuardedAction(
      "btn-sec-verify-in-ec",
      async () => {
        const fixedItems = (p.securityAudit?.report?.findings || []).filter((f) => f.status === "fixed");
        const touched = Array.from(
          new Set(
            fixedItems
              .map((f) => String(f.location || "").split(":")[0].trim())
              .filter((loc) => loc && !/^https?:\/\//i.test(loc))
          )
        ).slice(0, 12);
        const focusLine = touched.length > 0 ? `\n- Recently hardened files: ${touched.map((t) => `\`${t}\``).join(", ")}` : "";
        const prompt =
          `Run a targeted **3. Error Checker** zero-breakage verification pass on **${p.project.projectName}** after Security Audit hardening:` +
          `${focusLine}\n- Verify all key web routes, auth/login/cookie flows, API requests, strict CSP compliance (0 CSP violations, 0 console/page errors, 0 broken images/assets, 0 unexpected 4xx/5xx), and UI visual adherence.\n- Open results in Builder Suite (\`open_builder_suite(screen="error-checker")\`).`;
        const outcome = await sendThreadMessage(prompt);
        if (outcome === "sent") {
          setFeedbackBanner(
            "success",
            "Error Checker Verification Sent ✓",
            `Requested full live zero-breakage QA on ${p.project.projectName}`,
            "Gemini is verifying CSP, auth/cookies, API flows, and UI adherence in 3. Error Checker.",
            true
          );
          showToast("Sent zero-breakage verification to Error Checker ✓", "success");
        }
        return outcome === "sent" || outcome === "deduped";
      },
      { cooldownMs: 12_000, sendsPrompt: true }
    );
  });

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
            `Implement the defensive fix cleanly, run \`sec_verify_remediation\` (with build/test commands and live preview URL/routes when available to prove 0 CSP/console/network/UI breakage and 0 new security findings), mark it fixed with \`sec_update_finding(fingerprint="${finding.fingerprint}", status="fixed")\`, and re-run \`sec_run_audit\`.`,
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
            const res = await callServer("sec_ui_update_finding", {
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
    if (e.key === "Escape") {
      if (dictationState.active || dictationState.starting) {
        void stopActiveDictation(false);
        return;
      }
      if (uiState.modal) {
        uiState.modal = null;
        uiState.modalError = "";
        render();
      }
    }
  });
  window.addEventListener("beforeunload", () => {
    if (dictationState.active) void stopActiveDictation(true);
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
      const prevKey = getActivePageKey();
      receivedInitialToolResult = true;
      projectPinEpoch++;
      syncDraftsFromPayload(result.structuredContent as SuitePayload, true, true);
      const nextKey = getActivePageKey();
      if (isUserActivelyEditingText() && prevKey && nextKey === prevKey) {
        deferredRenderAfterBlur = true;
        renderStatusRegionInPlace();
        syncLivePolling();
      } else {
        deferredRenderAfterBlur = false;
        render();
      }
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

    // If ontoolresult arrived before connect() resolved, re-render with live host capabilities so polling & thread actions activate immediately!
    if (uiState.payload) {
      render();
      if (uiState.canServerTools && getLaunchSyncState(uiState.payload).autoSyncing) {
        scheduleImmediateAutoSyncCheck();
      }
    }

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

    // Automatically refresh whenever the user returns to the Side Pane / window (recovers from OS background timer throttling)
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        void triggerSilentStateRefresh("visibility");
      }
    });
    window.addEventListener("focus", () => {
      void triggerSilentStateRefresh("focus");
    });
  } catch {
    render();
  }
}

boot();

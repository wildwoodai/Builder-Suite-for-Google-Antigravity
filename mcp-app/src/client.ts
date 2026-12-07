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
  ChromeMode,
  EcView,
  FbView,
  OptView,
  PlatformId,
  RefractMode,
  SuitePayload,
  TopScreen,
} from "./types";
import { esc, ICONS, showToast } from "./ui-helpers";
import {
  renderSetupProjectScreen,
  renderSetupToolsScreen,
  type SetupDraft,
} from "./views/setup-view";
import {
  renderFbRequirementDrawer,
  renderFeatureBuilderWorkspace,
  type FbUiState,
} from "./views/feature-builder-view";
import {
  computeOptTotals,
  renderOptimizerWorkspace,
  type OptUiState,
} from "./views/optimizer-view";
import {
  renderEcEvidenceDrawer,
  renderErrorCheckerWorkspace,
  type EcUiState,
} from "./views/error-checker-view";

const app = new App({ name: "Builder Suite for Google Antigravity", version: "1.0.0" }, {});
let refractHandle: FrostedRefractionHandle | null = null;

const fbScreenshotCache = new Map<string, string>();
const fbScreenshotInFlight = new Set<string>();
const ecMediaCache = new Map<string, any>();
const ecMediaInFlight = new Set<string>();

const uiState = {
  payload: null as SuitePayload | null,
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
  mobileDrawerOpen: false,
  modal: null as null | "new-contract" | "new-req",
  modalError: "",

  setup: {
    sourceTab: "folder",
    folderInput: "",
    githubInput: "",
    projectName: "",
    platform: "web",
    featureBuilder: true,
    optimizer: false,
    errorChecker: true,
    optimizerScope: "task-area",
    errorCheckerScope: "task-area",
    errorCheckerMode: "loop",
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
    view: "targets" as OptView,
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
  } as OptUiState,

  ec: {
    view: "checklist" as EcView,
    pillarFilter: "all",
    statusFilter: "all",
    search: "",
    drawerCauseId: null as string | null,
    drawerTabIndex: 0,
    compareSplit: 50,
    pixelZoom: false,
  } as EcUiState,
};

function syncDraftsFromPayload(payload: SuitePayload, forceScreen = false): void {
  const prev = uiState.payload;
  uiState.payload = payload;

  const p = payload.project;
  if (!prev || prev.project.localPath !== p.localPath || prev.project.githubUrl !== p.githubUrl) {
    uiState.setup.folderInput = p.localPath || "";
    uiState.setup.githubInput = p.githubUrl || "";
    uiState.setup.projectName = p.projectName || "";
    uiState.setup.platform = p.platform || "web";
    if (!p.localPath && p.githubUrl) uiState.setup.sourceTab = "github";
    else uiState.setup.sourceTab = "folder";
  }

  const wf = payload.workflow;
  if (!prev || prev.workflow.updatedAt !== wf.updatedAt) {
    uiState.setup.featureBuilder = wf.tools.featureBuilder;
    uiState.setup.optimizer = wf.tools.optimizer;
    uiState.setup.errorChecker = wf.tools.errorChecker;
    uiState.setup.optimizerScope = wf.optimizerScope;
    uiState.setup.errorCheckerScope = wf.errorCheckerScope;
    uiState.setup.errorCheckerMode = wf.errorCheckerMode;
    uiState.setup.taskBrief = wf.taskBrief || "";
    uiState.setup.customFocusArea = wf.customFocusArea || "";
  }

  // Hydrate Optimizer local selection defaults once per campaign
  const opt = payload.optimizer;
  if (opt?.has_campaign && uiState.opt.initializedFromCampaign !== opt.campaign_dir) {
    uiState.opt.initializedFromCampaign = opt.campaign_dir || "";
    const items: any[] = opt.discovery?.items || [];
    uiState.opt.selectedTargetIds = new Set(items.map((i: any) => i.id));
    for (const it of items) {
      uiState.opt.targetHours[it.id] = Number(it.estimated_hours || 1.25);
      uiState.opt.targetFleet[it.id] = 3;
    }
    if (opt.goals?.selected_goal === "modest" || opt.goals?.selected_goal === "ambitious") {
      uiState.opt.selectedGoal = opt.goals.selected_goal;
    }
    if ((opt.wins || []).length > 0) uiState.opt.view = "wins";
    else if ((opt.trajectory || []).length > 1) uiState.opt.view = "benchmarks";
    else if (opt.goals) uiState.opt.view = "roi";
    else uiState.opt.view = "targets";
  }

  if (forceScreen || !prev) {
    uiState.screen = payload.focusScreen || "setup-project";
  }
  if (payload.focusSubview) {
    if (uiState.screen === "feature-builder" && ["board", "table", "gates", "verified"].includes(payload.focusSubview)) {
      uiState.fb.view = payload.focusSubview as FbView;
    }
    if (uiState.screen === "optimizer" && ["targets", "roi", "tuning", "benchmarks", "wins"].includes(payload.focusSubview)) {
      uiState.opt.view = payload.focusSubview as OptView;
    }
    if (uiState.screen === "error-checker" && ["checklist", "matrix", "ledger", "inbox"].includes(payload.focusSubview)) {
      uiState.ec.view = payload.focusSubview as EcView;
    }
  }
  if (payload.focusId) {
    if (uiState.screen === "feature-builder") uiState.fb.drawerReqId = payload.focusId;
    if (uiState.screen === "error-checker") uiState.ec.drawerCauseId = payload.focusId;
  }
}

async function callServer(name: string, args: Record<string, any> = {}): Promise<any> {
  if (!uiState.canServerTools) {
    throw new Error("MCP server tools are not connected in this preview context.");
  }
  const res = await app.callServerTool({ name, arguments: args });
  if (res?.isError) {
    const txt = (res.content as any[])?.[0]?.text || `Tool ${name} failed.`;
    throw new Error(txt);
  }
  return res?.structuredContent ?? null;
}

async function sendThreadMessage(text: string): Promise<boolean> {
  uiState.lastLaunchPrompt = text;
  if (!uiState.canMessage) {
    uiState.lastSentNote = "Saved in Builder Suite — copy prompt below into any conversation thread to run.";
    showToast("Opened outside a thread — click 'Copy Launch Prompt' to paste into chat.", "default");
    return false;
  }
  try {
    await app.sendMessage({ role: "user", content: [{ type: "text", text }] });
    uiState.lastSentNote = `Sent to Antigravity thread at ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })} ✓`;
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    uiState.lastSentNote = `Could not auto-send (${msg}) — use Re-send or copy prompt.`;
    showToast(`Could not message thread: ${msg}`, "error");
    return false;
  }
}

let pollTimer: number | null = null;
let tickTimer: number | null = null;

function syncLivePolling(): void {
  const actActive = Boolean(uiState.payload?.activity?.active);
  const wfLaunching = Boolean(
    uiState.payload?.workflow?.confirmed &&
      ((uiState.screen === "feature-builder" && !uiState.payload.featureBuilder?.hasContract) ||
        (uiState.screen === "optimizer" && !uiState.payload.optimizer?.has_campaign) ||
        (uiState.screen === "error-checker" && !uiState.payload.errorChecker?.hasSession))
  );
  const shouldPoll = uiState.canServerTools && (actActive || wfLaunching);

  if (shouldPoll && pollTimer === null) {
    pollTimer = window.setInterval(async () => {
      if (uiState.busy) return;
      try {
        const res = await callServer("bs_get_state", { focusScreen: uiState.screen });
        if (res) {
          const prevFb = Boolean(uiState.payload?.featureBuilder?.hasContract);
          const prevOpt = Boolean(uiState.payload?.optimizer?.has_campaign);
          const prevEc = Boolean(uiState.payload?.errorChecker?.hasSession);
          syncDraftsFromPayload(res, false);
          // Clear initial "launching" banner automatically once real workspace data appears
          if (
            (!prevFb && res.featureBuilder?.hasContract) ||
            (!prevOpt && res.optimizer?.has_campaign) ||
            (!prevEc && res.errorChecker?.hasSession)
          ) {
            showToast("Live workspace data received ✓", "success");
          }
          render();
        }
      } catch {
        // silent poll retry
      }
    }, 2600);
  } else if (!shouldPoll && pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  if (shouldPoll && tickTimer === null) {
    tickTimer = window.setInterval(() => {
      if (uiState.payload?.activity?.active || wfLaunching) {
        const badges = document.querySelectorAll(".mf-launch-card .mf-pill-success");
        if (badges.length > 0 && uiState.payload) {
          const started = uiState.payload.activity?.startedAt || uiState.payload.workflow?.confirmedAt;
          if (started) {
            const ms = Math.max(0, Date.now() - Date.parse(started));
            const s = Math.floor(ms / 1000);
            badges[0].textContent = `Running · ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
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
        if (res) {
          ecMediaCache.set(token, res);
          render();
        }
      })
      .catch(() => {
        // ignore
      })
      .finally(() => ecMediaInFlight.delete(token));
  }
}

function toolNavBadge(id: "feature-builder" | "optimizer" | "error-checker"): { text: string; cls: string } {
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
  if (!wf.tools.errorChecker && wf.confirmed) return { text: "Off", cls: "mf-nav-badge-off" };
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
  }
}

function renderNavContent(isMobileDrawer = false): string {
  const p = uiState.payload;
  const proj = p?.project;
  const wf = p?.workflow;
  const fbBadge = toolNavBadge("feature-builder");
  const optBadge = toolNavBadge("optimizer");
  const ecBadge = toolNavBadge("error-checker");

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
        <div class="mf-nav-label">Suite Tools (1 → 2 → 3)</div>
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
      </div>
    </div>

    <div class="mf-sidebar-footer">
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

function renderFloatingDock(): string {
  const p = uiState.payload;
  if (!p) return "";

  let statText = "";
  let ctaId = "";
  let ctaLabel = "";

  if (uiState.screen === "setup-project") {
    statText = `${uiState.setup.projectName || "No project yet"} · ${p.platforms.find((x) => x.id === uiState.setup.platform)?.shortLabel || uiState.setup.platform}`;
    ctaId = "dock-confirm-project";
    ctaLabel = "Confirm Project & Platform →";
  } else if (uiState.screen === "setup-tools") {
    const count =
      (uiState.setup.featureBuilder ? 1 : 0) +
      (uiState.setup.optimizer ? 1 : 0) +
      (uiState.setup.errorChecker ? 1 : 0);
    statText = `${count} tool${count === 1 ? "" : "s"} selected`;
    ctaId = "dock-confirm-workflow";
    ctaLabel = "Confirm Tools & Begin Workflow →";
  } else if (uiState.screen === "optimizer" && p.optimizer?.has_campaign) {
    const t = computeOptTotals(p.optimizer, uiState.opt);
    if (uiState.opt.view === "targets") {
      statText = `${t.count} target${t.count === 1 ? "" : "s"} selected · No budget committed`;
      ctaId = "dock-opt-baselines";
      ctaLabel = "Run Baselines & Forecast ROI →";
    } else if (uiState.opt.view === "roi" || uiState.opt.view === "tuning") {
      statText = `${t.hours}h · ~${t.u5}% U5x / ~${t.u20}% U20x`;
      ctaId = "dock-opt-launch";
      ctaLabel = "Confirm Budget & Launch →";
    }
  }

  if (!ctaId) return "";

  return `
    <div class="mf-floating-dock-wrap">
      ${
        uiState.setup.blockerMessage
          ? `<div class="mf-blocker-banner">
              <span><strong>Action Needed:</strong> ${esc(uiState.setup.blockerMessage)}</span>
              <button type="button" class="mf-btn mf-btn-frosted" id="btn-dismiss-blocker" style="height:28px;padding:0 10px;font-size:11.5px;">Dismiss</button>
            </div>`
          : ""
      }
      <div class="mf-floating-dock" data-soft-refract="true" data-radius="9999" data-blur="20" data-disp="7">
        <span class="mf-dock-stat mf-hide-xs">${esc(statText)}</span>
        <span class="mf-dock-divider"></span>
        <button type="button" class="mf-btn mf-btn-primary" id="${ctaId}" ${uiState.busy ? "disabled" : ""}>
          ${uiState.busy ? `<span class="mf-spinner"></span> Working…` : ctaLabel}
        </button>
      </div>
    </div>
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
    return Boolean((wf.confirmed && wf.tools.optimizer && wf.activeStage === "optimizer") || (p.activity?.active && p.activity.tool === "optimizer"));
  }
  if (uiState.screen === "error-checker" && !p.errorChecker?.hasSession) {
    return Boolean((wf.confirmed && wf.tools.errorChecker && wf.activeStage === "error-checker") || (p.activity?.active && p.activity.tool === "error-checker"));
  }
  return false;
}

function renderActivityStrip(): string {
  if (isShowingDedicatedLaunchCard()) return "";
  const act = uiState.payload?.activity;
  if (!act || !act.active) return "";
  return `
    <div class="mf-activity-banner">
      <div class="mf-section-head">
        <strong style="font-size:13px;color:var(--mf-royal-600);">${esc(act.title || "Builder Suite is running…")}</strong>
        <div style="display:flex;gap:6px;align-items:center;">
          ${act.etaText ? `<span class="mf-status-pill">${esc(act.etaText)}</span>` : ""}
          <span class="mf-status-pill mf-pill-royal">${act.percent ?? 15}%</span>
        </div>
      </div>
      <div style="font-size:12.5px;color:var(--mf-ink-strong);font-weight:600;">${esc(act.step || "")}</div>
      ${act.detail ? `<div style="font-size:12px;color:var(--mf-ink-secondary);">${esc(act.detail)}</div>` : ""}
      <div class="mf-progress-track"><div class="mf-progress-fill" style="width:${act.percent ?? 15}%;"></div></div>
    </div>
  `;
}

function renderModals(): string {
  if (!uiState.modal) return "";
  if (uiState.modal === "new-contract") {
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
            <button type="button" class="mf-btn mf-btn-primary" id="btn-submit-new-contract">Create Contract</button>
          </div>
        </div>
      </div>
    `;
  }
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
          <button type="button" class="mf-btn mf-btn-primary" id="btn-submit-new-req">Add Requirement</button>
        </div>
      </div>
    </div>
  `;
}

function render(): void {
  const root = document.getElementById("app");
  if (!root) return;

  if (!uiState.payload) {
    root.innerHTML = `
      <div class="mf-stage mf-stage--app">
        <div class="mf-ambient-stage"><div class="mf-ambient-orb mf-orb-1"></div><div class="mf-ambient-orb mf-orb-2"></div></div>
        <div class="mf-shell mf-shell--app" style="align-items:center;justify-content:center;padding:40px;">
          <div class="mf-card" style="max-width:440px;text-align:center;align-items:center;">
            <div class="mf-brand-mark">${ICONS.brand}</div>
            <h2 class="mf-section-title">Connecting Builder Suite…</h2>
            <p class="mf-section-sub">Checking attached folder, GitHub repo, and platform context.</p>
          </div>
        </div>
      </div>
    `;
    return;
  }

  const p = uiState.payload;
  let mainContent = "";
  if (uiState.screen === "setup-project") {
    mainContent = renderSetupProjectScreen(p, uiState.setup, uiState.canMessage);
  } else if (uiState.screen === "setup-tools") {
    mainContent = renderSetupToolsScreen(p, uiState.setup, uiState.busyButtonId);
  } else if (uiState.screen === "feature-builder") {
    mainContent = renderFeatureBuilderWorkspace(p, uiState.fb, uiState.canMessage, uiState.busyButtonId, uiState.lastSentNote);
  } else if (uiState.screen === "optimizer") {
    mainContent = renderOptimizerWorkspace(p, uiState.opt, uiState.canMessage, uiState.busyButtonId, uiState.lastSentNote);
  } else {
    mainContent = renderErrorCheckerWorkspace(p, uiState.ec, uiState.canMessage, uiState.busyButtonId, uiState.lastSentNote);
  }

  root.innerHTML = `
    <div class="mf-stage mf-stage--app" data-chrome="${uiState.chrome}">
      <div class="mf-ambient-stage">
        <div class="mf-ambient-orb mf-orb-1"></div>
        <div class="mf-ambient-orb mf-orb-2"></div>
        <div class="mf-ambient-orb mf-orb-3"></div>
      </div>

      <!-- Sticky Mobile Header (<= 768px) -->
      <header class="mf-mobile-header">
        <div class="mf-mobile-header-left">
          <button type="button" class="mf-icon-btn" id="btn-open-mobile-drawer" aria-label="Open menu">${ICONS.menu}</button>
          <h1 class="mf-mobile-header-title">${esc(screenTitle())}</h1>
        </div>
        <button type="button" class="mf-icon-btn" id="btn-mobile-refresh" aria-label="Refresh">${ICONS.refresh}</button>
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
              <button type="button" class="mf-btn mf-btn-frosted" id="btn-refresh-suite" ${uiState.busyButtonId === "btn-refresh-suite" ? "disabled" : ""}>
                ${uiState.busyButtonId === "btn-refresh-suite" ? `<span class="mf-spinner"></span> Refreshing…` : `${ICONS.refresh} Refresh`}
              </button>
              <button type="button" class="mf-btn mf-btn-frosted" id="btn-top-demo" ${uiState.busyButtonId === "btn-top-demo" ? "disabled" : ""}>
                ${uiState.busyButtonId === "btn-top-demo" ? `<span class="mf-spinner"></span> Loading…` : "Demo"}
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
            </div>
          </div>

          <div class="mf-content-moat">
            <main class="mf-content-pane">
              ${renderActivityStrip()}
              ${mainContent}
            </main>
          </div>
        </div>
      </div>

      <!-- Fixed Mobile Bottom Nav (Mounted OUTSIDE .mf-shell per Wildwood Mobile Law 2) -->
      <nav class="mf-bottom-nav" aria-label="Builder Suite Navigation">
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
      </nav>

      <!-- Mobile Opaque Slide-Out Drawer (Mounted OUTSIDE .mf-shell per Wildwood Mobile Law 8) -->
      <dialog class="mf-mobile-drawer" id="bs-mobile-drawer" data-chrome="${uiState.chrome}">
        <div class="mf-mobile-drawer-inner">
          ${renderNavContent(true)}
        </div>
      </dialog>

      ${renderFloatingDock()}
      ${renderFbRequirementDrawer(p, uiState.fb, fbScreenshotCache, uiState.canMessage)}
      ${renderEcEvidenceDrawer(p, uiState.ec, ecMediaCache)}
      ${renderModals()}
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

  uiState.busy = true;
  render();
  try {
    const res = await callServer("bs_confirm_project", {
      projectName: projectName || "Project",
      sourceType: isDemo ? "demo" : uiState.setup.sourceTab,
      localPath: localPath || undefined,
      githubUrl: githubUrl || undefined,
      platform: uiState.setup.platform,
    });
    if (res) syncDraftsFromPayload(res, true);
    showToast("Project & platform confirmed — now choose your tools.", "success");
  } catch (err) {
    uiState.setup.blockerMessage = err instanceof Error ? err.message : String(err);
  } finally {
    uiState.busy = false;
    render();
  }
}

async function handleConfirmWorkflow(): Promise<void> {
  uiState.setup.blockerMessage = "";
  if (!uiState.setup.featureBuilder && !uiState.setup.optimizer && !uiState.setup.errorChecker) {
    uiState.setup.blockerMessage = "Select at least one tool (Feature Builder, Optimizer, or Error Checker) above.";
    render();
    document.getElementById("tool-card-fb")?.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }

  uiState.busy = true;
  uiState.busyButtonId = "btn-confirm-workflow";
  render();
  try {
    const res = await callServer("bs_confirm_workflow", {
      featureBuilder: uiState.setup.featureBuilder,
      optimizer: uiState.setup.optimizer,
      errorChecker: uiState.setup.errorChecker,
      optimizerScope: uiState.setup.optimizerScope,
      errorCheckerScope: uiState.setup.errorCheckerScope,
      errorCheckerMode: uiState.setup.errorCheckerMode,
      taskBrief: uiState.setup.taskBrief.trim(),
      customFocusArea: uiState.setup.customFocusArea.trim(),
    });
    if (res) syncDraftsFromPayload(res, true);

    const p = uiState.payload!.project;
    const wf = uiState.payload!.workflow;
    const stepsText = wf.order
      .map((id) => {
        if (id === "feature-builder") return "1. Feature Builder (6-gate adherence & live verification)";
        if (id === "optimizer") {
          const sc = wf.optimizerScope === "entire-app" ? "Entire App" : "Task-Related Area Only";
          return `2. Optimizer (Scope: ${sc})`;
        }
        const sc = wf.errorCheckerScope === "entire-app" ? "Entire App" : "Feature / Changed Area Only";
        return `3. Error Checker (Scope: ${sc}, Mode: ${wf.errorCheckerMode})`;
      })
      .join("\n- ");

    const msg = [
      `Confirmed Builder Suite workflow for **${p.projectName}** (${p.platformLabel}):`,
      p.localPath ? `- Local Folder: \`${p.localPath}\`` : null,
      p.githubUrl ? `- GitHub Repo: ${p.githubUrl}` : null,
      `- Enabled Pipeline:\n- ${stepsText}`,
      wf.taskBrief ? `- Task Brief: ${wf.taskBrief}` : null,
      wf.customFocusArea ? `- Focus Area: ${wf.customFocusArea}` : null,
      `\nPlease begin the first enabled stage now using the Builder Suite skills and stream live progress via \`bs_update_progress\` + \`open_builder_suite\`.`,
    ]
      .filter(Boolean)
      .join("\n");

    const sent = await sendThreadMessage(msg);
    if (sent) {
      showToast(`Sent workflow to Antigravity thread — starting ${wf.order[0].replace("-", " ")} ✓`, "success");
    }
  } catch (err) {
    uiState.setup.blockerMessage = err instanceof Error ? err.message : String(err);
    showToast(uiState.setup.blockerMessage, "error");
  } finally {
    uiState.busy = false;
    uiState.busyButtonId = "";
    render();
  }
}

function bindEvents(): void {
  // Navigation clicks
  document.querySelectorAll<HTMLElement>("[data-nav-screen]").forEach((el) => {
    el.addEventListener("click", () => {
      uiState.screen = el.dataset.navScreen as TopScreen;
      uiState.setup.blockerMessage = "";
      uiState.mobileDrawerOpen = false;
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
  const doRefresh = async (btnId = "btn-refresh-suite") => {
    uiState.busyButtonId = btnId;
    render();
    try {
      const res = await callServer("bs_get_state", { focusScreen: uiState.screen });
      if (res) syncDraftsFromPayload(res, false);
      showToast("Refreshed Builder Suite state ✓", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      uiState.busyButtonId = "";
      render();
    }
  };
  document.getElementById("btn-refresh-suite")?.addEventListener("click", () => doRefresh("btn-refresh-suite"));
  document.getElementById("btn-mobile-refresh")?.addEventListener("click", () => doRefresh("btn-refresh-suite"));
  document.getElementById("btn-launch-refresh")?.addEventListener("click", () => doRefresh("btn-launch-refresh"));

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

  const doDemo = async () => {
    uiState.busy = true;
    uiState.busyButtonId = "btn-top-demo";
    render();
    try {
      const res = await callServer("bs_load_demo", {});
      if (res) syncDraftsFromPayload(res, true);
      showToast("Loaded anonymized Kestrel Studio (Demo) across all 3 tools ✓", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      uiState.busy = false;
      uiState.busyButtonId = "";
      render();
    }
  };
  document.getElementById("btn-top-demo")?.addEventListener("click", doDemo);
  document.getElementById("btn-load-suite-demo")?.addEventListener("click", doDemo);
  document.getElementById("btn-dismiss-blocker")?.addEventListener("click", () => {
    uiState.setup.blockerMessage = "";
    render();
  });

  // ── SCREEN 1 EVENTS ───────────────────────────────────────────────────────
  document.querySelectorAll<HTMLElement>("[data-source-tab]").forEach((el) => {
    el.addEventListener("click", () => {
      uiState.setup.sourceTab = el.dataset.sourceTab as "folder" | "github";
      uiState.setup.blockerMessage = "";
      showToast(`Preset applied: ${btn.textContent?.trim() || preset} ✓`, "success");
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

  document.getElementById("btn-pick-folder")?.addEventListener("click", async () => {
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
        syncDraftsFromPayload(res, false);
        showToast(`Detected ${res.project.projectName} (${res.project.platformLabel})`, "success");
      }
    } catch (err) {
      uiState.setup.blockerMessage = err instanceof Error ? err.message : String(err);
    } finally {
      uiState.setup.pickingFolder = false;
      render();
    }
  });

  const scanFolder = async (folderPath: string) => {
    if (!folderPath.trim()) {
      uiState.setup.blockerMessage = "Enter or pick a local folder path first.";
      render();
      return;
    }
    uiState.setup.detecting = true;
    uiState.setup.blockerMessage = "";
    render();
    try {
      const res = await callServer("bs_detect_project", { folderPath: folderPath.trim() });
      if (res) {
        syncDraftsFromPayload(res, false);
        showToast(`Detected ${res.project.projectName} (${res.project.platformLabel})`, "success");
      }
    } catch (err) {
      uiState.setup.blockerMessage = err instanceof Error ? err.message : String(err);
    } finally {
      uiState.setup.detecting = false;
      render();
    }
  };
  document.getElementById("btn-scan-folder")?.addEventListener("click", () => scanFolder(uiState.setup.folderInput));
  document.querySelectorAll<HTMLElement>("[data-quick-folder]").forEach((btn) => {
    btn.addEventListener("click", () => scanFolder(btn.dataset.quickFolder || ""));
  });

  document.getElementById("btn-scan-github")?.addEventListener("click", async () => {
    const gh = uiState.setup.githubInput.trim();
    if (!gh) {
      uiState.setup.blockerMessage = "Paste a GitHub repository URL or owner/repo first.";
      render();
      return;
    }
    uiState.setup.detecting = true;
    uiState.setup.blockerMessage = "";
    render();
    try {
      const res = await callServer("bs_detect_project", { githubUrl: gh });
      if (res) {
        syncDraftsFromPayload(res, false);
        showToast(`Detected ${res.project.projectName} (${res.project.platformLabel})`, "success");
      }
    } catch (err) {
      uiState.setup.blockerMessage = err instanceof Error ? err.message : String(err);
    } finally {
      uiState.setup.detecting = false;
      render();
    }
  });

  document.querySelectorAll<HTMLElement>("[data-select-platform]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.setup.platform = btn.dataset.selectPlatform as PlatformId;
      const platLabel = uiState.payload?.platforms.find((x) => x.id === uiState.setup.platform)?.label || uiState.setup.platform;
      showToast(`Platform set to ${platLabel} ✓`, "success");
      render();
    });
  });

  document.getElementById("btn-confirm-project")?.addEventListener("click", handleConfirmProject);
  document.getElementById("dock-confirm-project")?.addEventListener("click", handleConfirmProject);

  // ── SCREEN 2 EVENTS ───────────────────────────────────────────────────────
  document.querySelectorAll<HTMLElement>("[data-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const preset = btn.dataset.preset;
      if (preset === "all") {
        uiState.setup.featureBuilder = true;
        uiState.setup.optimizer = true;
        uiState.setup.errorChecker = true;
        uiState.setup.optimizerScope = "task-area";
        uiState.setup.errorCheckerScope = "task-area";
      } else if (preset === "build-qa") {
        uiState.setup.featureBuilder = true;
        uiState.setup.optimizer = false;
        uiState.setup.errorChecker = true;
        uiState.setup.errorCheckerScope = "task-area";
      } else if (preset === "opt-qa") {
        uiState.setup.featureBuilder = false;
        uiState.setup.optimizer = true;
        uiState.setup.errorChecker = true;
        uiState.setup.optimizerScope = "entire-app";
        uiState.setup.errorCheckerScope = "task-area";
      } else if (preset === "only-fb") {
        uiState.setup.featureBuilder = true;
        uiState.setup.optimizer = false;
        uiState.setup.errorChecker = false;
      } else if (preset === "only-opt") {
        uiState.setup.featureBuilder = false;
        uiState.setup.optimizer = true;
        uiState.setup.errorChecker = false;
        uiState.setup.optimizerScope = "entire-app";
      } else if (preset === "only-ec") {
        uiState.setup.featureBuilder = false;
        uiState.setup.optimizer = false;
        uiState.setup.errorChecker = true;
        uiState.setup.errorCheckerScope = "entire-app";
      }
      uiState.setup.blockerMessage = "";
      showToast(`Preset applied: ${btn.textContent?.trim() || preset} ✓`, "success");
      render();
    });
  });

  document.getElementById("chk-tool-fb")?.addEventListener("change", (e) => {
    uiState.setup.featureBuilder = (e.target as HTMLInputElement).checked;
    uiState.setup.blockerMessage = "";
    render();
  });
  document.getElementById("chk-tool-opt")?.addEventListener("change", (e) => {
    uiState.setup.optimizer = (e.target as HTMLInputElement).checked;
    if (!uiState.setup.featureBuilder) uiState.setup.optimizerScope = "entire-app";
    uiState.setup.blockerMessage = "";
    render();
  });
  document.getElementById("chk-tool-ec")?.addEventListener("change", (e) => {
    uiState.setup.errorChecker = (e.target as HTMLInputElement).checked;
    if (!uiState.setup.featureBuilder && !uiState.setup.optimizer) uiState.setup.errorCheckerScope = "entire-app";
    uiState.setup.blockerMessage = "";
    render();
  });

  document.querySelectorAll<HTMLElement>("[data-opt-scope]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.setup.optimizerScope = btn.dataset.optScope as "task-area" | "entire-app";
      render();
    });
  });
  document.querySelectorAll<HTMLElement>("[data-ec-scope]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.setup.errorCheckerScope = btn.dataset.ecScope as "task-area" | "entire-app";
      render();
    });
  });
  document.querySelectorAll<HTMLElement>("[data-ec-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.setup.errorCheckerMode = btn.dataset.ecMode as "loop" | "check" | "baseline";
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
    btn.addEventListener("click", async () => {
      const next = btn.dataset.handoffNext as TopScreen;
      const p = uiState.payload!;
      uiState.screen = next;
      render();
      const label = next === "optimizer" ? "2. Optimizer" : "3. Error Checker";
      const scope =
        next === "optimizer"
          ? p.workflow.optimizerScope === "entire-app"
            ? "Entire App"
            : "Task-Related Area Only"
          : p.workflow.errorCheckerScope === "entire-app"
            ? "Entire App"
            : "Feature / Changed Area Only";
      const files = p.handoff.touchedFiles.length ? ` Touched files: ${p.handoff.touchedFiles.join(", ")}.` : "";
      await sendThreadMessage(`Proceed to **${label}** on **${p.project.projectName}** (${p.project.platformLabel}) with scope: **${scope}**.${files}`);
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
  });
  document.getElementById("btn-fb-send-note")?.addEventListener("click", async (e) => {
    const reqId = (e.currentTarget as HTMLElement).dataset.reqId || "";
    const note = uiState.fb.composerDraft.trim();
    if (!note) return;
    try {
      const res = await callServer("fb_add_note", {
        contractId: uiState.payload?.featureBuilder?.activeContractId,
        id: reqId,
        note,
        author: "user",
      });
      uiState.fb.composerDraft = "";
      if (res) syncDraftsFromPayload(res, false);
      render();
      await sendThreadMessage(`[Feature Builder · ${reqId}] ${note}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), "error");
    }
  });
  document.getElementById("btn-fb-work-thread")?.addEventListener("click", async (e) => {
    const reqId = (e.currentTarget as HTMLElement).dataset.reqId || "";
    await sendThreadMessage(`Please work on and live-verify Feature Builder requirement **${reqId}** next.`);
  });
  document.getElementById("fb-align-feedback")?.addEventListener("input", (e) => {
    uiState.fb.alignFeedbackDraft = (e.target as HTMLInputElement).value;
  });
  document.getElementById("btn-fb-approve-align")?.addEventListener("click", async () => {
    const fb = uiState.fb.alignFeedbackDraft.trim() || "Approved alignment — proceed to implementation.";
    try {
      const res = await callServer("fb_set_alignment", {
        contractId: uiState.payload?.featureBuilder?.activeContractId,
        status: "approved",
        userFeedback: fb,
        actor: "user",
      });
      uiState.fb.alignFeedbackDraft = "";
      if (res) syncDraftsFromPayload(res, false);
      render();
      await sendThreadMessage(`[Feature Builder · Alignment Gate G2 Approved] ${fb}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), "error");
    }
  });
  document.getElementById("btn-fb-start-thread")?.addEventListener("click", async () => {
    const p = uiState.payload!;
    uiState.busyButtonId = "btn-fb-start-thread";
    render();
    try {
      const upd = await callServer("bs_update_progress", {
        tool: "feature-builder",
        kind: "launching",
        title: `Starting 1. Feature Builder on ${p.project.projectName}…`,
        step: "Sent Feature Builder start directive to your Antigravity thread…",
        percent: 15,
      }).catch(() => null);
      if (upd) syncDraftsFromPayload(upd, false);
      const sent = await sendThreadMessage(
        `Start **1. Feature Builder** on **${p.project.projectName}** (${p.project.platformLabel}): capture Phase 1 baseline, register atomic requirements, and keep the Side Pane updated.`
      );
      if (sent) showToast("Sent Feature Builder prompt to Antigravity thread ✓", "success");
    } finally {
      uiState.busyButtonId = "";
      render();
    }
  });
  document.getElementById("btn-fb-audit-thread")?.addEventListener("click", async () => {
    await sendThreadMessage("Run the Feature Builder 6-gate audit (`fb_evaluate_gate`) and confirm all requirements and regression checks pass.");
  });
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
  document.getElementById("btn-submit-new-contract")?.addEventListener("click", async () => {
    const title = (document.getElementById("m-contract-title") as HTMLInputElement)?.value.trim();
    const target = (document.getElementById("m-contract-target") as HTMLInputElement)?.value.trim();
    if (!title || !target) {
      uiState.modalError = "Both Title and Target are required.";
      render();
      return;
    }
    try {
      const res = await callServer("fb_init_contract", { title, target });
      uiState.modal = null;
      if (res) syncDraftsFromPayload(res, false);
      showToast(`Created contract "${title}"`, "success");
      render();
    } catch (err) {
      uiState.modalError = err instanceof Error ? err.message : String(err);
      render();
    }
  });
  document.getElementById("btn-submit-new-req")?.addEventListener("click", async () => {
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
      showToast("Added requirement to Feature Builder.", "success");
      render();
    } catch (err) {
      uiState.modalError = err instanceof Error ? err.message : String(err);
      render();
    }
  });

  // ── OPTIMIZER EVENTS ──────────────────────────────────────────────────────
  document.querySelectorAll<HTMLElement>("[data-opt-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.opt.view = btn.dataset.optView as OptView;
      render();
    });
  });
  document.getElementById("btn-opt-start-discovery")?.addEventListener("click", async () => {
    const p = uiState.payload!;
    const sc = p.workflow.optimizerScope === "entire-app" ? "Entire App" : "Task-Related Area Only";
    uiState.busyButtonId = "btn-opt-start-discovery";
    render();
    try {
      const upd = await callServer("bs_update_progress", {
        tool: "optimizer",
        kind: "discovering",
        title: `Scanning ${p.project.projectName} for Optimizations…`,
        step: `Sent Optimizer discovery directive (${sc}) to your Antigravity thread…`,
        percent: 15,
      }).catch(() => null);
      if (upd) syncDraftsFromPayload(upd, false);
      const sent = await sendThreadMessage(
        `Start **2. Optimizer** Phase 00 read-only discovery on **${p.project.projectName}** (${p.project.platformLabel}) with scope: **${sc}**. Publish benchmarkable targets to Builder Suite.`
      );
      if (sent) showToast("Sent Optimizer discovery prompt to Antigravity thread ✓", "success");
    } finally {
      uiState.busyButtonId = "";
      render();
    }
  });
  document.getElementById("btn-opt-select-all")?.addEventListener("click", () => {
    const items: any[] = uiState.payload?.optimizer?.discovery?.items || [];
    uiState.opt.selectedTargetIds = new Set(items.map((i) => i.id));
    render();
  });
  document.querySelectorAll<HTMLElement>("[data-opt-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const optId = btn.dataset.optPreset;
      const option = (uiState.payload?.optimizer?.discovery?.options || []).find((o: any) => o.id === optId);
      if (option?.includes_items) {
        uiState.opt.selectedTargetIds = new Set(option.includes_items);
        render();
      }
    });
  });
  document.getElementById("btn-opt-keep-recommended")?.addEventListener("click", () => {
    const recs = (uiState.payload?.optimizer?.goals?.project_forecasts || [])
      .filter((f: any) => f.recommended)
      .map((f: any) => f.id);
    if (recs.length) uiState.opt.selectedTargetIds = new Set(recs);
    render();
  });
  document.querySelectorAll<HTMLInputElement>("[data-opt-target]").forEach((chk) => {
    chk.addEventListener("change", () => {
      const id = chk.dataset.optTarget || "";
      if (chk.checked) uiState.opt.selectedTargetIds.add(id);
      else uiState.opt.selectedTargetIds.delete(id);
      render();
    });
  });
  document.querySelectorAll<HTMLElement>("[data-opt-goal]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const choice = btn.dataset.optGoal as "modest" | "ambitious";
      uiState.opt.selectedGoal = choice;
      const forecasts: any[] = uiState.payload?.optimizer?.goals?.project_forecasts || [];
      for (const f of forecasts) {
        uiState.opt.targetHours[f.id] = choice === "modest" ? Number(f.modest_hours || 1.0) : Number(f.ambitious_hours || 2.25);
        if (f.fleet_size) uiState.opt.targetFleet[f.id] = Number(f.fleet_size);
      }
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
    render();
  });
  document.querySelectorAll<HTMLInputElement>("[data-opt-hours]").forEach((el) => {
    el.addEventListener("input", () => {
      uiState.opt.targetHours[el.dataset.optHours || ""] = Number(el.value);
      render();
    });
  });
  document.querySelectorAll<HTMLInputElement>("[data-opt-fleet]").forEach((el) => {
    el.addEventListener("input", () => {
      uiState.opt.targetFleet[el.dataset.optFleet || ""] = Number(el.value);
      render();
    });
  });
  document.getElementById("opt-cap-hours")?.addEventListener("input", (e) => {
    uiState.opt.maxHoursCap = (e.target as HTMLInputElement).value;
  });
  document.getElementById("opt-cap-ultra")?.addEventListener("input", (e) => {
    uiState.opt.maxUltraPctCap = (e.target as HTMLInputElement).value;
  });

  const runOptBaselines = async () => {
    const items: any[] = uiState.payload?.optimizer?.discovery?.items || [];
    const selected = items.filter((i) => uiState.opt.selectedTargetIds.has(i.id));
    if (!selected.length) {
      showToast("Check at least one optimization target first.", "error");
      return;
    }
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
      });
      if (res) syncDraftsFromPayload(res, false);
      uiState.opt.view = "roi";
      render();
      await sendThreadMessage(
        `[Optimizer Stage 1 Confirmed] Run untouched baseline benchmarks & ROI forecasts on: ${selected.map((s) => s.title || s.id).join(", ")}.`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), "error");
    }
  };
  document.getElementById("btn-opt-run-baselines")?.addEventListener("click", runOptBaselines);
  document.getElementById("dock-opt-baselines")?.addEventListener("click", runOptBaselines);

  const launchOptimizer = async () => {
    const items: any[] = uiState.payload?.optimizer?.discovery?.items || [];
    const selected = items.filter((i) => uiState.opt.selectedTargetIds.has(i.id));
    if (!selected.length) {
      showToast("Select at least one target before launching Optimizer.", "error");
      return;
    }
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
        assembly_addon: { enabled: uiState.opt.assemblyEnabled },
        caps: {
          max_hours: uiState.opt.maxHoursCap ? Number(uiState.opt.maxHoursCap) : null,
          max_ultra_pct: uiState.opt.maxUltraPctCap ? Number(uiState.opt.maxUltraPctCap) : null,
        },
      });
      if (res) syncDraftsFromPayload(res, false);
      uiState.opt.view = "benchmarks";
      render();
      const t = computeOptTotals(uiState.payload?.optimizer, uiState.opt);
      await sendThreadMessage(
        `[Optimizer Budget Confirmed] Launch Gemini 4 Neon lossless RL optimization (${selected.length} target(s) · ${t.hours}h · goal=${uiState.opt.selectedGoal} · assembly=${uiState.opt.assemblyEnabled ? "ON" : "OFF"}).`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), "error");
    }
  };
  document.getElementById("btn-opt-launch")?.addEventListener("click", launchOptimizer);
  document.getElementById("dock-opt-launch")?.addEventListener("click", launchOptimizer);

  document.getElementById("opt-steering-input")?.addEventListener("input", (e) => {
    uiState.opt.steeringDraft = (e.target as HTMLInputElement).value;
  });
  document.getElementById("btn-opt-send-steering")?.addEventListener("click", async () => {
    const note = uiState.opt.steeringDraft.trim();
    if (!note) return;
    try {
      const res = await callServer("opt_post_steering", { author: "user", note });
      uiState.opt.steeringDraft = "";
      if (res) syncDraftsFromPayload(res, false);
      render();
      await sendThreadMessage(`[Optimizer Steering] ${note}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), "error");
    }
  });

  // ── ERROR CHECKER EVENTS ──────────────────────────────────────────────────
  document.querySelectorAll<HTMLElement>("[data-ec-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.ec.view = btn.dataset.ecView as EcView;
      render();
    });
  });
  document.getElementById("btn-ec-start-qa")?.addEventListener("click", async () => {
    const p = uiState.payload!;
    const sc = p.workflow.errorCheckerScope === "entire-app" ? "Entire App" : "Feature / Changed Area Only";
    uiState.busyButtonId = "btn-ec-start-qa";
    render();
    try {
      const upd = await callServer("bs_update_progress", {
        tool: "error-checker",
        kind: "launching",
        title: `Starting 3. Error Checker on ${p.project.projectName}…`,
        step: `Sent ${p.project.platformLabel} Error Checker directive (${sc} · ${p.workflow.errorCheckerMode}) to your Antigravity thread…`,
        percent: 15,
      }).catch(() => null);
      if (upd) syncDraftsFromPayload(upd, false);
      const sent = await sendThreadMessage(
        `Start **3. Error Checker** on **${p.project.projectName}** (${p.project.platformLabel}) — Scope: **${sc}**, Mode: **${p.workflow.errorCheckerMode}**. Stream live progress via \`bs_update_progress\` and update Builder Suite live.`
      );
      if (sent) showToast("Sent Error Checker prompt to Antigravity thread ✓", "success");
    } finally {
      uiState.busyButtonId = "";
      render();
    }
  });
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
  document.querySelectorAll<HTMLElement>("[data-ec-decide-cmd]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const cmd = btn.dataset.ecDecideCmd || "";
      if (!cmd) return;
      if (uiState.canMessage) {
        await sendThreadMessage(`[Error Checker Owner Ruling] Please apply this ruling: \`${cmd}\``);
        showToast("Sent ruling directly into conversation thread.", "success");
      } else {
        try {
          await navigator.clipboard.writeText(cmd);
          showToast("Copied Error Checker ruling command!", "success");
        } catch {
          showToast(cmd, "default");
        }
      }
    });
  });
}

// ============================================================================
// SEP-1865 MCP APP HANDSHAKE & STANDALONE PREVIEW BOOTSTRAP
// ============================================================================
async function boot(): Promise<void> {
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
      syncDraftsFromPayload(result.structuredContent as SuitePayload, true);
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

    // If opened fresh without an initial tool result yet, fetch state cleanly
    if (!uiState.payload && uiState.canServerTools) {
      const state = await callServer("bs_get_state", {});
      if (state) {
        syncDraftsFromPayload(state as SuitePayload, true);
        render();
      }
    }
  } catch {
    render();
  }
}

boot();

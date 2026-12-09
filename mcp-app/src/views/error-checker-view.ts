import type { EcView, SuitePayload } from "../types";
import {
  type ActionGuardState,
  EMPTY_GUARD,
  esc,
  fmtElapsed,
  getPlatformToolCopy,
  guardedBtn,
  renderGeminiSummaryBox,
  renderLaunchingCard,
  renderLiveProgressBar,
  safeHex,
} from "../ui-helpers";

export interface EcUiState {
  view: EcView;
  pillarFilter: string;
  statusFilter: string;
  search: string;
  drawerCauseId: string | null;
  drawerTabIndex: number;
  compareSplit: number;
  pixelZoom: boolean;
  decisionSelections: Record<string, string>;
}

export interface EcDecisionOption {
  id: string;
  label: string;
  recommended: boolean;
  isDefer?: boolean;
  rulingText: string;
}

export function normalizeEcDecisionOptions(dec: any): EcDecisionOption[] {
  if (Array.isArray(dec?.options) && dec.options.length > 0) {
    return dec.options.map((o: any, idx: number) => ({
      id: String(o?.id || `opt-${idx}`),
      label: String(o?.label || o?.text || `Option ${idx + 1}`),
      recommended: Boolean(o?.recommended),
      isDefer: Boolean(o?.isDefer),
      rulingText: String(o?.rulingText || o?.label || o?.text || `Option ${idx + 1}`),
    }));
  }
  if (Array.isArray(dec?.actions) && dec.actions.length > 0) {
    return dec.actions.map((a: any, idx: number) => ({
      id: String(a?.key || `act-${idx}`),
      label: String(a?.label || `Option ${idx + 1}`).replace(/\s*→\s*$/, ""),
      recommended: a?.tone === "primary" || idx === 0,
      isDefer: /skip|park|leave/i.test(String(a?.label || "")),
      rulingText: String(a?.prompt || a?.label || ""),
    }));
  }
  return [
    {
      id: "approve",
      label: "Apply Gemini's recommended resolution",
      recommended: true,
      isDefer: false,
      rulingText: "Apply Gemini's recommended resolution.",
    },
    {
      id: "skip",
      label: "Skip for now (leave untouched)",
      recommended: false,
      isDefer: true,
      rulingText: "Skip for now — leave untouched.",
    },
  ];
}

function pmStatusPill(status: string): { label: string; cls: string; glyphCls: string; glyph: string } {
  switch (status) {
    case "verified_fixed":
      return { label: "Checked Off ✓", cls: "mf-pill-success", glyphCls: "mf-check-glyph-fixed", glyph: "✓" };
    case "fixing":
    case "retesting":
      return { label: status === "fixing" ? "Fixing" : "Retesting", cls: "mf-pill-royal", glyphCls: "mf-check-glyph-fixing", glyph: "↻" };
    case "parked":
      return { label: "Parked / Needs You", cls: "mf-pill-warning", glyphCls: "mf-check-glyph-parked", glyph: "!" };
    case "dismissed":
      return { label: "Dismissed", cls: "", glyphCls: "", glyph: "—" };
    default:
      return { label: status === "planned" ? "Planned" : "Open", cls: "mf-pill-danger", glyphCls: "mf-check-glyph-open", glyph: "!" };
  }
}

export function renderErrorCheckerWorkspace(
  payload: SuitePayload,
  ui: EcUiState,
  canMessage: boolean,
  guard: ActionGuardState = EMPTY_GUARD,
  lastSentNote = "",
  suppressCompleteBar = false,
  launchSync: { autoSyncing?: boolean; refreshMisses?: number } = {}
): string {
  const ec = payload.errorChecker;
  const wf = payload.workflow;
  const platform = ec?.state?.meta?.platform || payload.project.platform || "web";
  const copy = getPlatformToolCopy(platform);
  const PILLAR_LABELS = copy.ecPillarLabels;
  const scopeLabel =
    wf.errorCheckerScope === "entire-app"
      ? "Entire App QA"
      : wf.tools.featureBuilder
        ? "Feature Builder Area QA"
        : wf.tools.optimizer
          ? "Optimized Area QA"
          : "Focused Area QA";

  if (!ec?.hasSession || !ec.state) {
    const actForEc = payload.activity?.active && payload.activity.tool === "error-checker" ? payload.activity : null;
    const doneForEc = payload.lastCompletedActivity?.tool === "error-checker" ? payload.lastCompletedActivity : null;
    const alreadyLaunched =
      (wf.confirmed && wf.tools.errorChecker && wf.activeStage === "error-checker") ||
      Boolean(actForEc) ||
      Boolean(doneForEc);

    if (alreadyLaunched) {
      const refTs = Date.parse(actForEc?.updatedAt || actForEc?.startedAt || wf.confirmedAt || "");
      const isStale = !actForEc && !doneForEc && !Number.isNaN(refTs) && Date.now() - refTs > 10 * 60 * 1000;
      return renderLaunchingCard({
        toolBadge: "3. Error Checker",
        title: actForEc?.title || `Starting ${payload.project.platformLabel || platform} Error Checker on ${payload.project.projectName || "your project"}…`,
        projectName: payload.project.projectName || "Project",
        platformLabel: payload.project.platformLabel || platform,
        scopeLabel: `${scopeLabel} · ${wf.errorCheckerMode}`,
        detail: actForEc?.detail || copy.ecEmptyDesc,
        elapsed: fmtElapsed(actForEc?.startedAt || doneForEc?.completedAt || wf.confirmedAt),
        canMessage,
        resendBtnId: "btn-ec-start-qa",
        copyBtnId: "btn-copy-launch-prompt",
        guard,
        lastSentNote,
        stale: isStale,
        percent: typeof actForEc?.percent === "number" ? actForEc.percent : null,
        step: actForEc?.step,
        etaText: actForEc?.etaText,
        steps: actForEc?.steps,
        completedBrief: doneForEc,
        autoSyncing: launchSync.autoSyncing,
        refreshMisses: launchSync.refreshMisses,
      });
    }

    const startBtn = guardedBtn("btn-ec-start-qa", guard, "Start Error Checker in Thread →", {
      busyText: "Sending to Thread…",
      sentText: "Sent to Thread",
      sendsPrompt: true,
    });
    const demoBtn = guardedBtn("load-demo", guard, "Load Kestrel Studio Demo", { busyText: "Loading Demo…" });
    return `
      <div class="mf-card" style="text-align:center;align-items:center;padding:36px 24px;">
        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;">
          <span class="mf-status-pill mf-pill-royal">3. Error Checker</span>
          <span class="mf-status-pill">${esc(scopeLabel)}</span>
          <span class="mf-status-pill">${esc(copy.ecSetupBadge)}</span>
        </div>
        <h3 class="mf-section-title" style="font-size:18px;">${esc(copy.ecHeadline)}</h3>
        <p class="mf-section-sub" style="max-width:560px;">
          ${esc(copy.ecEmptyDesc)}
        </p>
        <div class="mf-mini-stepper" style="justify-content:center;margin:4px 0;">
          <span class="mf-mini-step">1. Run 4-Pillar Checks</span>
          <span class="mf-journey-arrow">→</span>
          <span class="mf-mini-step">2. Actionable Bug Report &amp; Plan</span>
          <span class="mf-journey-arrow">→</span>
          <span class="mf-mini-step">3. Patch &amp; Live-Verify</span>
          <span class="mf-journey-arrow">→</span>
          <span class="mf-mini-step">4. Independent Blind Sign-Off</span>
        </div>
        ${
          payload.handoff.touchedFiles.length > 0 && wf.errorCheckerScope === "task-area"
            ? `<div class="mf-chip-list" style="justify-content:center;">
                ${payload.handoff.touchedFiles.map((f) => `<span class="mf-chip mf-mono">${esc(f)}</span>`).join("")}
              </div>`
            : ""
        }
        <div class="mf-action-grid" style="margin-top:6px;">
          ${
            canMessage
              ? `<button type="button" class="mf-btn mf-btn-primary ${startBtn.extraCls}" id="btn-ec-start-qa" ${startBtn.attrs}>${startBtn.html}</button>`
              : ""
          }
          <button type="button" class="mf-btn mf-btn-frosted ${demoBtn.extraCls}" id="btn-load-suite-demo" ${demoBtn.attrs}>${demoBtn.html}</button>
        </div>
      </div>
    `;
  }

  const s = ec.state;
  const k = s.kpis;
  const hs = ec.humanSummary || null;
  const ts = hs?.truthfulStatus || {
    state: "paused",
    badgeText: s.status.exit_status !== "RUNNING" ? s.status.exit_status.replace(/_/g, " ") : "In Progress",
    tone: "neutral",
    headline: s.status.honest_summary || "Error Checker Session Active",
    subtext: s.status.honest_summary || "",
    isDone: false,
    percentDisplay: null,
  };
  const fixedClusters: any[] = hs?.fixedClusters || [];
  const decisionsNeeded: any[] = hs?.decisionsNeeded || [];
  const openRealIssues: any[] = hs?.openRealIssues || [];
  const styleLintGroups: any[] = hs?.styleLintGroups || [];
  const totalStyleLintNotices: number = hs?.totalStyleLintNotices || 0;
  const nextSteps: string[] = hs?.recommendedNextSteps || [];
  const issues: any[] = s.issues || [];

  const filteredIssues = issues.filter((iss) => {
    if (ui.pillarFilter !== "all" && iss.pillar !== ui.pillarFilter) return false;
    if (ui.statusFilter !== "all") {
      if (ui.statusFilter === "open" && !["open", "planned", "fixing", "retesting", "unconfirmed"].includes(iss.pm_status)) return false;
      if (ui.statusFilter === "fixed" && iss.pm_status !== "verified_fixed") return false;
      if (ui.statusFilter === "parked" && iss.pm_status !== "parked") return false;
    }
    if (ui.search.trim()) {
      const q = ui.search.trim().toLowerCase();
      const hay = `${iss.cause} ${iss.title} ${iss.pillar} ${(iss.findings || []).map((f: any) => f.ref + " " + f.detail).join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const actForEc = payload.activity?.active && payload.activity.tool === "error-checker" ? payload.activity : null;
  const isRunningState = Boolean(actForEc) || ts.state === "running";
  const agentNote = payload.agentNote?.tool === "error-checker" || !payload.agentNote?.tool ? payload.agentNote : null;
  const lastCompleted = payload.lastCompletedActivity?.tool === "error-checker" ? payload.lastCompletedActivity : null;

  // Detect when on-disk Error Checker results belong to an OLDER run before this fresh setup/confirmation
  const isDemoProj = payload.project.sourceType === "demo";
  const wfStartTs = Date.parse(wf.confirmedAt || "");
  const ecRunTs = Date.parse(
    hs?.loopExit?.ts ||
      (lastCompleted ? lastCompleted.completedAt || lastCompleted.updatedAt || "" : "") ||
      s.status?.updated_at ||
      ""
  );
  const isPreviousEcRun = Boolean(
    !isDemoProj &&
      !isRunningState &&
      (!wf.confirmed ||
        (wf.stageStatus?.["error-checker"] !== "done" &&
          !Number.isNaN(wfStartTs) &&
          (Number.isNaN(ecRunTs) || ecRunTs < wfStartTs - 5000)))
  );

  const heroTone = isRunningState
    ? "royal"
    : isPreviousEcRun
      ? "neutral"
      : ts.tone === "success"
        ? "success"
        : ts.tone === "warning"
          ? "warning"
          : ts.tone === "royal"
            ? "royal"
            : "neutral";
  const badgeCls =
    heroTone === "success"
      ? "mf-pill-success"
      : heroTone === "warning"
        ? "mf-pill-warning"
        : heroTone === "royal"
          ? "mf-pill-royal"
          : "";
  const heroBadgeText =
    actForEc && ts.state !== "running"
      ? "Running Live"
      : isPreviousEcRun
        ? "Previous Run · Reference Only"
        : ts.badgeText;

  const useLiveActivityHero = Boolean(actForEc && actForEc.title && actForEc.title.trim() !== "");
  const heroHeadline = useLiveActivityHero
    ? actForEc!.title!
    : isPreviousEcRun
      ? `Previous Error Checker Run (Round ${hs?.latestRound ?? s.status.round ?? 0})`
      : ts.headline;
  const heroSubtext = useLiveActivityHero
    ? ""
    : isPreviousEcRun
      ? "These results are from an earlier session on disk — this fresh run has not executed Error Checker yet."
      : ts.subtext;
  const livePercent =
    typeof actForEc?.percent === "number" && Number.isFinite(actForEc.percent)
      ? actForEc.percent
      : typeof ts.percentDisplay === "number" && Number.isFinite(ts.percentDisplay)
        ? ts.percentDisplay
        : null;
  const scanFinishedComplete = Boolean(
    !suppressCompleteBar && !isRunningState && !isPreviousEcRun && (ts.isDone || ts.scanComplete || openRealIssues.length > 0)
  );
  const decisionChoices = ui.decisionSelections || {};
  const normalizedDecisions = decisionsNeeded.map((dec: any) => {
    const options = normalizeEcDecisionOptions(dec);
    const pickedId = decisionChoices[dec.id] || "";
    const pickedOpt = options.find((o) => o.id === pickedId) || null;
    const recommendedOpt = options.find((o) => o.recommended) || options[0] || null;
    return { dec, options, pickedOpt, recommendedOpt };
  });
  const selectedDecisionCount = normalizedDecisions.filter((x) => Boolean(x.pickedOpt)).length;
  const unansweredDecisionCount = Math.max(0, normalizedDecisions.length - selectedDecisionCount);
  const hasDecisions = normalizedDecisions.length > 0;
  const hasUnansweredDecisions = hasDecisions && unansweredDecisionCount > 0;
  const allDecisionsChosen = hasDecisions && unansweredDecisionCount === 0;
  const allMatchingRecommended =
    allDecisionsChosen &&
    normalizedDecisions.every((x) => x.pickedOpt && x.recommendedOpt && x.pickedOpt.id === x.recommendedOpt.id);

  const unifiedFixLabel =
    hasDecisions && openRealIssues.length > 0
      ? `Apply ${normalizedDecisions.length} Decision${normalizedDecisions.length === 1 ? "" : "s"} & Fix All ${openRealIssues.length} Bug${openRealIssues.length === 1 ? "" : "s"} →`
      : hasDecisions
        ? `Send All ${normalizedDecisions.length} Decision${normalizedDecisions.length === 1 ? "" : "s"} →`
        : `Fix All ${openRealIssues.length} Bug${openRealIssues.length === 1 ? "" : "s"} Now →`;

  const completeBarLabel = hasUnansweredDecisions
    ? openRealIssues.length > 0
      ? `All ${openRealIssues.length} Bug${openRealIssues.length === 1 ? "" : "s"} Identified — Pick ${unansweredDecisionCount} Decision${unansweredDecisionCount === 1 ? "" : "s"} Below to Unlock Fixing`
      : `Error Check Complete — Pick ${unansweredDecisionCount} Decision${unansweredDecisionCount === 1 ? "" : "s"} Below to Send`
    : allDecisionsChosen
      ? `All ${normalizedDecisions.length} Decision${normalizedDecisions.length === 1 ? "" : "s"} Picked — Click "${unifiedFixLabel}"`
      : openRealIssues.length > 0
        ? `All ${openRealIssues.length} Bug${openRealIssues.length === 1 ? "" : "s"} Identified — Click "Fix All ${openRealIssues.length} Bug${openRealIssues.length === 1 ? "" : "s"} Now →" Above`
        : ts.state === "completed_clean"
          ? "All Verification Checks & Blind Audits Passed"
          : "Error Identification Complete";
  const liveProgressHtml = isRunningState
    ? renderLiveProgressBar({
        label: actForEc?.step || (ts.state === "running" ? ts.badgeText : "") || "Error Checker is running live…",
        detail: actForEc?.detail || undefined,
        percent: livePercent,
        indeterminate: livePercent === null,
        elapsed: fmtElapsed(actForEc?.startedAt || actForEc?.updatedAt || wf.confirmedAt),
        etaText: actForEc?.etaText,
        steps: actForEc?.steps,
      })
    : scanFinishedComplete
      ? `
        <div class="mf-complete-progress-box" role="status" aria-live="polite">
          <div class="mf-complete-progress-head">
            <span class="mf-complete-progress-label">✓ ${esc(completeBarLabel)}</span>
            <span class="mf-status-pill mf-pill-success">100% Complete</span>
          </div>
          <div class="mf-progress-track mf-progress-track--complete" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100" aria-label="${esc(completeBarLabel)}">
            <div class="mf-progress-fill mf-progress-fill--complete" style="width:100%;"></div>
          </div>
        </div>
      `
      : "";
  const effectiveActionTitle =
    actForEc && ts.state !== "running"
      ? "Nothing needed from you right now — Gemini is running this check"
      : isPreviousEcRun
        ? wf.confirmed
          ? 'Ready for a fresh check — click "Start Fresh Error Checker →" above'
          : "Finish Setup (Project & Tools) to start a fresh Error Checker run"
        : !isRunningState && hasUnansweredDecisions
          ? `Pick your choices on ${unansweredDecisionCount} remaining decision${unansweredDecisionCount === 1 ? "" : "s"} below first`
          : !isRunningState && allDecisionsChosen
            ? `All ${normalizedDecisions.length} decision${normalizedDecisions.length === 1 ? "" : "s"} selected — click "${unifiedFixLabel}"`
            : ts.userActionTitle || "";
  const effectiveActionText =
    actForEc && ts.state !== "running"
      ? "Live progress is streaming above. Updated findings, fix plans, and verification results will appear here automatically."
      : isPreviousEcRun
        ? "Previous findings and fixes below are kept read-only for reference until a new Error Checker run starts for this session."
        : !isRunningState && hasUnansweredDecisions
          ? `Gemini locks test & spec files so fixes can't weaken your tests without approval. Pick an option on each card below — or click "Use Recommended for All" — to unlock "${unifiedFixLabel}".`
          : !isRunningState && allDecisionsChosen
            ? `Your ${normalizedDecisions.length} decision${normalizedDecisions.length === 1 ? "" : "s"}${openRealIssues.length > 0 ? ` and all ${openRealIssues.length} bug fix${openRealIssues.length === 1 ? "" : "es"}` : ""} will be sent together in one prompt so Gemini applies everything cleanly.`
            : ts.userActionText || "";
  const startFreshEcBtn = guardedBtn("btn-ec-start-qa", guard, "Start Fresh Error Checker →", {
    busyText: "Starting…",
    sentText: "Started",
    sendsPrompt: true,
  });
  const fixAllBtn = guardedBtn("ec-fix-all", guard, unifiedFixLabel, {
    busyText: hasDecisions ? "Sending Decisions & Fixes…" : "Starting Fixes…",
    sentText: hasDecisions ? "Sent to Gemini" : "Sent Fix Request",
    sendsPrompt: true,
  });
  const continueBtn = guardedBtn(
    "ec-ask-continue",
    guard,
    ts.isDone ? "Re-Run Fresh Check →" : "Continue QA in Thread →",
    { busyText: "Sending…", sentText: "Sent to Thread", sendsPrompt: true }
  );

  const heroPrimaryCta = !canMessage
    ? ""
    : isRunningState
      ? ""
      : isPreviousEcRun
        ? wf.confirmed
          ? `<button type="button" class="mf-btn mf-btn-primary ${startFreshEcBtn.extraCls}" id="btn-ec-start-qa" ${startFreshEcBtn.attrs}>${startFreshEcBtn.html}</button>`
          : `<button type="button" class="mf-btn mf-btn-primary" data-nav-screen="setup-project">Return to Setup →</button>`
        : hasUnansweredDecisions
          ? `<button type="button" class="mf-btn mf-btn-warning-gate" id="btn-ec-jump-decisions" data-ec-jump-decisions="true">Choose ${unansweredDecisionCount} Decision${unansweredDecisionCount === 1 ? "" : "s"} Below First ↓</button>`
          : openRealIssues.length > 0 || allDecisionsChosen
            ? `<button type="button" class="mf-btn mf-btn-primary mf-btn-ready-cta ${fixAllBtn.extraCls}" id="btn-ec-fix-all" ${fixAllBtn.attrs}>${fixAllBtn.html}</button>`
            : `<button type="button" class="mf-btn ${ts.isDone ? "mf-btn-frosted" : "mf-btn-primary"} ${continueBtn.extraCls}" id="btn-ec-ask-continue" ${continueBtn.attrs}>${continueBtn.html}</button>`;

  const round0StillRunning = isRunningState && (hs?.latestRound ?? s.status.round ?? 0) === 0;
  const plansReady =
    !round0StillRunning &&
    (ts.state === "completed_clean" ||
      fixedClusters.length > 0 ||
      (openRealIssues.length > 0 && openRealIssues.every((b: any) => (b.planSteps?.length || 0) > 0 || Boolean(b.rootCause))));
  const patchStageDone =
    !round0StillRunning &&
    (ts.state === "completed_clean" ||
      (openRealIssues.length === 0 && decisionsNeeded.length === 0 && fixedClusters.length > 0 && !isRunningState));
  const ecPhases = isPreviousEcRun
    ? [
        { label: "1. Run Checks", state: "pending" },
        { label: "2. Plan Fixes", state: "pending" },
        { label: "3. Patch & Live-Verify", state: "pending" },
        { label: "4. Blind Sign-Off", state: "pending" },
      ]
    : [
        { label: "1. Run Checks", state: round0StillRunning ? "active" : "done" },
        { label: "2. Plan Fixes", state: round0StillRunning ? "pending" : plansReady ? "done" : "active" },
        {
          label: "3. Patch & Live-Verify",
          state: round0StillRunning ? "pending" : patchStageDone ? "done" : plansReady ? "active" : "pending",
        },
        {
          label: "4. Blind Sign-Off",
          state:
            ts.state === "completed_clean"
              ? "done"
              : patchStageDone
                ? "active"
                : "pending",
        },
      ];

  const rawGeminiSummary = (() => {
    const isLaunchMsg = (s: unknown) =>
      typeof s === "string" && /^\s*(?:starting|launching|initializing|running preflight)\b/i.test(s);
    const candidates = [agentNote?.note, lastCompleted?.detail, hs?.latestSummary];
    for (const c of candidates) {
      const txt = typeof c === "string" ? c.trim() : "";
      if (txt && !isLaunchMsg(txt) && txt !== ts.subtext) return txt;
    }
    return "";
  })();

  const heroHtml = `
    <div class="mf-status-hero mf-status-hero--${heroTone}">
      <div class="mf-section-head" style="flex-wrap:wrap;align-items:center;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          ${heroTone === "royal" ? `<span class="mf-pulse-dot" aria-hidden="true" role="presentation"></span>` : ""}
          <span class="mf-status-pill ${badgeCls}">${esc(heroBadgeText)}</span>
          <span class="mf-status-pill">${esc(scopeLabel)} · Round ${hs?.latestRound ?? s.status.round ?? 0}</span>
          ${
            hs?.totalLedgerEntries
              ? `<span class="mf-status-pill">${hs.totalLedgerEntries} verified log entries</span>`
              : ""
          }
        </div>
        <div class="mf-action-grid">
          ${
            hs?.reviewHtmlPath
              ? `<button type="button" class="mf-btn mf-btn-frosted" data-open-file="${esc(hs.reviewHtmlPath)}">Open Visual Report ↗</button>`
              : ""
          }
          ${
            hs?.combinedPatchPath
              ? `<button type="button" class="mf-btn mf-btn-frosted" data-open-file="${esc(hs.combinedPatchPath)}">View Patch Diff ↗</button>`
              : ""
          }
          ${heroPrimaryCta}
        </div>
      </div>

      <div class="mf-mini-stepper">
        ${ecPhases
          .map(
            (ph, i) => `
            ${i > 0 ? `<span class="mf-journey-arrow" aria-hidden="true">→</span>` : ""}
            <span class="mf-mini-step ${ph.state === "done" ? "mf-mini-step--done" : ph.state === "active" ? "mf-mini-step--active" : ""}">
              ${ph.state === "done" ? "✓ " : ph.state === "active" ? "● " : ""}${esc(ph.label)}
            </span>
          `
          )
          .join("")}
      </div>

      <div>
        <h2 class="mf-hero-headline">${esc(heroHeadline)}</h2>
        ${heroSubtext ? `<p class="mf-hero-subtext">${esc(heroSubtext)}</p>` : ""}
      </div>

      ${liveProgressHtml}

      ${
        effectiveActionTitle || effectiveActionText
          ? `
          <div class="mf-action-now-box mf-action-now-box--${heroTone}">
            <div class="mf-action-now-label">What You Should Do Right Now</div>
            <div class="mf-action-now-title">${esc(effectiveActionTitle)}</div>
            ${effectiveActionText ? `<div class="mf-action-now-text">${esc(effectiveActionText)}</div>` : ""}
          </div>
        `
          : ""
      }

      ${!isRunningState && rawGeminiSummary ? renderGeminiSummaryBox(rawGeminiSummary) : ""}

      <div class="mf-hero-metrics">
        <div class="mf-hero-metric ${openRealIssues.length > 0 ? "mf-hero-metric--warn" : "mf-hero-metric--ok"}">
          <span class="mf-hero-metric-lbl">Bugs To Fix</span>
          <span class="mf-hero-metric-val">${openRealIssues.length} bug${openRealIssues.length === 1 ? "" : "s"}</span>
          <span class="mf-hero-metric-sub">${
            actForEc && ts.state !== "running"
              ? "Live scan in progress…"
              : openRealIssues.length > 0
                ? isRunningState
                  ? "Gemini is fixing these right now"
                  : "See Gemini's fix plan below"
                : "Zero open real bugs ✓"
          }</span>
        </div>
        <div class="mf-hero-metric ${fixedClusters.length > 0 ? "mf-hero-metric--ok" : ""}">
          <span class="mf-hero-metric-lbl">Fixed &amp; Verified</span>
          <span class="mf-hero-metric-val">${fixedClusters.length} fix${fixedClusters.length === 1 ? "" : "es"}</span>
          <span class="mf-hero-metric-sub">${fixedClusters.length > 0 ? "Blind-reviewed &amp; live-verified ✓" : "Waiting for first verified patch"}</span>
        </div>
        <div class="mf-hero-metric ${hasUnansweredDecisions ? "mf-hero-metric--warn" : "mf-hero-metric--ok"}">
          <span class="mf-hero-metric-lbl">Waiting On You</span>
          <span class="mf-hero-metric-val">${
            hasDecisions
              ? allDecisionsChosen
                ? `${normalizedDecisions.length}/${normalizedDecisions.length} picked ✓`
                : `${selectedDecisionCount}/${normalizedDecisions.length} picked`
              : "0 items"
          }</span>
          <span class="mf-hero-metric-sub">${
            hasUnansweredDecisions
              ? `Pick ${unansweredDecisionCount} more below to unlock Fix`
              : allDecisionsChosen
                ? "All choices ready to send ✓"
                : totalStyleLintNotices > 0
                  ? `${styleLintGroups.length} grouped style notice${styleLintGroups.length === 1 ? "" : "s"}`
                  : "Nothing blocking on you ✓"
          }</span>
        </div>
      </div>
    </div>
  `;

  let subHtml = "";

  if (ui.view === "overview") {
    const decisionsCardHtml =
      hasDecisions
        ? `
        <div class="mf-card" id="ec-decisions-section">
          <div class="mf-section-head" style="flex-wrap:wrap;align-items:flex-start;gap:10px;">
            <div style="min-width:240px;flex:1;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
                <h3 class="mf-section-title" style="margin:0;">Decisions Needed Before Fixing (${selectedDecisionCount}/${normalizedDecisions.length} Picked)</h3>
                <span class="mf-status-pill ${allDecisionsChosen ? "mf-pill-success" : "mf-pill-warning"}">
                  ${allDecisionsChosen ? "All Picked ✓" : `${unansweredDecisionCount} Remaining`}
                </span>
              </div>
              <p class="mf-section-sub" style="margin:0;">
                Error Checker locks test and spec files so AI can't cheat failing checks by deleting tests. Confirm each conflict below — or click <strong>Use Recommended for All</strong> — then send everything together in one step.
              </p>
            </div>
            ${
              !isRunningState
                ? `<button type="button" class="mf-btn ${allMatchingRecommended ? "mf-btn-frosted" : "mf-btn-primary"} mf-btn-compact" id="btn-ec-select-all-rec">
                    ${allMatchingRecommended ? "✓ Recommended Selected" : "✓ Use Recommended for All"}
                  </button>`
                : ""
            }
          </div>
          <div style="display:flex;flex-direction:column;gap:12px;">
            ${normalizedDecisions
              .map(({ dec, options, pickedOpt }, idx: number) => {
                const isAnswered = Boolean(pickedOpt);
                const lockedPaths: string[] = Array.isArray(dec.lockedPaths) ? dec.lockedPaths : [];
                return `
                  <div class="mf-decision-card ${isAnswered ? "mf-decision-card--answered" : ""}" data-ec-decision-card="${esc(dec.id)}">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;">
                        <span class="mf-status-pill ${isAnswered ? "mf-pill-success" : "mf-pill-warning"}">
                          ${isAnswered ? `✓ #${idx + 1} Picked` : `Decision #${idx + 1}`}
                        </span>
                        <span class="mf-status-pill">${esc(dec.kind || "Locked Test / Spec")}</span>
                        <strong style="font-size:14px;color:var(--mf-ink-strong);">${esc(dec.title)}</strong>
                      </div>
                    </div>
                    ${
                      lockedPaths.length > 0
                        ? `<div class="mf-decision-paths">
                            <span class="mf-decision-path-lbl">Locked file${lockedPaths.length === 1 ? "" : "s"}:</span>
                            ${lockedPaths
                              .map((lp) => `<span class="mf-chip mf-mono mf-decision-path-chip">${esc(lp)}</span>`)
                              .join("")}
                          </div>`
                        : ""
                    }
                    <div style="font-size:13px;color:var(--mf-ink-primary);line-height:1.55;">${esc(dec.summary)}</div>
                    <div class="mf-decision-options" role="radiogroup" aria-label="${esc(dec.title)}">
                      ${options
                        .map((opt) => {
                          const isSelected = pickedOpt?.id === opt.id;
                          return `
                            <button
                              type="button"
                              role="radio"
                              aria-checked="${isSelected ? "true" : "false"}"
                              class="mf-decision-opt ${isSelected ? "is-selected" : ""} ${opt.isDefer ? "is-defer" : ""}"
                              data-ec-pick-decision="${esc(dec.id)}"
                              data-ec-pick-option="${esc(opt.id)}"
                            >
                              <span class="mf-decision-radio" aria-hidden="true">${isSelected ? "✓" : ""}</span>
                              <span class="mf-decision-opt-label">${esc(opt.label)}</span>
                              ${
                                opt.recommended
                                  ? `<span class="mf-status-pill mf-pill-success mf-decision-rec-pill">Recommended</span>`
                                  : ""
                              }
                            </button>
                          `;
                        })
                        .join("")}
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
          ${
            !isRunningState && canMessage
              ? `
              <div class="mf-decision-footer">
                <div class="mf-decision-footer-note">
                  ${
                    hasUnansweredDecisions
                      ? `Pick <strong>${unansweredDecisionCount} more option${unansweredDecisionCount === 1 ? "" : "s"}</strong> above (or click <strong>Use Recommended for All</strong>) to unlock sending.`
                      : `All <strong>${normalizedDecisions.length} decision${normalizedDecisions.length === 1 ? "" : "s"}</strong> selected ✓ — clicking sends your rulings${openRealIssues.length > 0 ? ` and all ${openRealIssues.length} bug fixes` : ""} in one prompt.`
                  }
                </div>
                ${
                  hasUnansweredDecisions
                    ? `<button type="button" class="mf-btn mf-btn-primary" disabled aria-disabled="true">Pick ${unansweredDecisionCount} More Decision${unansweredDecisionCount === 1 ? "" : "s"} to Unlock →</button>`
                    : `<button type="button" class="mf-btn mf-btn-primary mf-btn-ready-cta ${fixAllBtn.extraCls}" data-ec-fix-all="true" ${fixAllBtn.attrs}>${fixAllBtn.html}</button>`
                }
              </div>
            `
              : ""
          }
        </div>
      `
        : "";

    const nextStepsCardHtml =
      nextSteps.length > 0
        ? `
        <div class="mf-card">
          <div class="mf-section-head">
            <div>
              <h3 class="mf-section-title">What To Do Next</h3>
              <p class="mf-section-sub">Clear step-by-step guide from where things stand right now.</p>
            </div>
          </div>
          <ol class="mf-next-steps">
            ${nextSteps
              .map(
                (st: string, i: number) => `
                <li class="mf-next-step">
                  <span class="mf-step-num">${i + 1}</span>
                  <span>${esc(st)}</span>
                </li>
              `
              )
              .join("")}
          </ol>
        </div>
      `
        : "";

    const actionableBugsCardHtml =
      openRealIssues.length > 0
        ? `
        <div class="mf-card">
          <div class="mf-section-head" style="flex-wrap:wrap;align-items:flex-start;">
            <div style="min-width:0;flex:1;">
              <h3 class="mf-section-title">Actionable Bug Report — What Needs Fixed &amp; What Gemini Will Do (${openRealIssues.length})</h3>
              <p class="mf-section-sub">${
                isRunningState
                  ? "Gemini is actively working through these bugs right now. Each card shows what's broken and Gemini's exact repair plan."
                  : "Plain-English breakdown of each bug found and the exact steps Gemini will take to fix and verify it."
              }</p>
            </div>
            ${
              !isRunningState && canMessage
                ? hasUnansweredDecisions
                  ? `<button type="button" class="mf-btn mf-btn-warning-gate" data-ec-jump-decisions="true">Choose ${unansweredDecisionCount} Decision${unansweredDecisionCount === 1 ? "" : "s"} Above First ↑</button>`
                  : `<button type="button" class="mf-btn mf-btn-primary ${allDecisionsChosen ? "mf-btn-ready-cta" : ""} ${fixAllBtn.extraCls}" data-ec-fix-all="true" ${fixAllBtn.attrs}>${fixAllBtn.html}</button>`
                : `<span class="mf-status-pill mf-pill-royal">${isRunningState ? "Fixing Now…" : `${openRealIssues.length} Open`}</span>`
            }
          </div>

          <div style="display:flex;flex-direction:column;gap:12px;">
            ${openRealIssues
              .map((ri: any) => {
                const rankLabel = ri.rank === 1 ? "Critical" : ri.rank === 2 ? "High Priority" : "UI / Polish";
                const rankCls = ri.rank === 1 ? "mf-pill-danger" : ri.rank === 2 ? "mf-pill-warning" : "mf-pill-royal";
                const stMeta = pmStatusPill(ri.pmStatus);
                const fixOneBtn = guardedBtn(`ec-fix:${ri.cause}`, guard, "Fix This Bug in Thread →", {
                  busyText: "Sending…",
                  sentText: "Sent to Thread",
                  sendsPrompt: true,
                });
                const steps: any[] = Array.isArray(ri.planSteps) ? ri.planSteps : [];
                const files: string[] = Array.isArray(ri.targetFiles) ? ri.targetFiles : [];
                return `
                  <div class="mf-bug-report-card">
                    <div class="mf-section-head" style="flex-wrap:wrap;align-items:flex-start;gap:8px;">
                      <div style="min-width:0;flex:1;">
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:5px;">
                          <span class="mf-status-pill ${rankCls}">${rankLabel}</span>
                          <span class="mf-status-pill ${stMeta.cls}">${esc(stMeta.label)}</span>
                          <span class="mf-status-pill">${esc(PILLAR_LABELS[ri.pillar] || ri.pillar)}</span>
                          <span class="mf-mono" style="font-size:11px;color:var(--mf-ink-muted);">${esc(ri.cause)}</span>
                        </div>
                        <strong style="font-size:14.5px;color:var(--mf-ink-strong);line-height:1.35;">${esc(ri.title)}</strong>
                      </div>
                      <div class="mf-action-grid">
                        <button type="button" class="mf-btn mf-btn-frosted" data-ec-inspect="${esc(ri.cause)}">Inspect Evidence${ri.evidenceCount ? ` (${ri.evidenceCount})` : ""}</button>
                        ${
                          canMessage && !isRunningState
                            ? hasUnansweredDecisions
                              ? `<button type="button" class="mf-btn mf-btn-frosted" disabled aria-disabled="true" title="Pick options on the ${unansweredDecisionCount} decision(s) above first">Pick Decisions First</button>`
                              : `<button type="button" class="mf-btn mf-btn-primary ${fixOneBtn.extraCls}" data-ec-fix-cause="${esc(ri.cause)}" data-ec-fix-title="${esc(ri.title)}" ${fixOneBtn.attrs}>${fixOneBtn.html}</button>`
                            : ""
                        }
                      </div>
                    </div>

                    <div class="mf-bug-split-grid">
                      <div class="mf-plan-box">
                        <div class="mf-research-label">What Needs to Be Fixed</div>
                        <div style="font-size:12.5px;color:var(--mf-ink-primary);line-height:1.5;">
                          ${esc(ri.whatIsBroken || ri.title)}
                        </div>
                        ${
                          ri.expectedBehavior
                            ? `<div style="font-size:12px;color:var(--mf-ink-secondary);margin-top:6px;line-height:1.45;"><strong>Expected:</strong> ${esc(ri.expectedBehavior)}</div>`
                            : ""
                        }
                      </div>

                      <div class="mf-plan-box mf-plan-box--gemini">
                        <div class="mf-research-label">${isRunningState ? "What Gemini Is Doing to Fix It" : "What Gemini Will Do to Fix It"}</div>
                        ${
                          ri.rootCause
                            ? `<div style="font-size:12px;color:var(--mf-ink-secondary);margin-bottom:6px;line-height:1.45;"><strong>Root Cause:</strong> ${esc(ri.rootCause)}</div>`
                            : ""
                        }
                        ${
                          steps.length > 0
                            ? `
                              <ol class="mf-plan-step-list">
                                ${steps
                                  .map(
                                    (st: any, idx: number) => `
                                    <li>
                                      <span class="mf-plan-step-dot ${st.done ? "mf-plan-step-dot--done" : ""}">${st.done ? "✓" : idx + 1}</span>
                                      <span>${esc(st.text)}</span>
                                    </li>
                                  `
                                  )
                                  .join("")}
                              </ol>
                            `
                            : `<div style="font-size:12.5px;color:var(--mf-ink-primary);line-height:1.5;">Gemini will isolate the root cause, write a minimal rollback-safe patch, verify the fix live against this failure, and pass it through an independent blind reviewer before marking it done.</div>`
                        }
                        ${
                          files.length > 0
                            ? `<div class="mf-chip-list" style="margin-top:8px;">
                                ${files.slice(0, 4).map((f: string) => `<span class="mf-chip mf-mono">${esc(f.split(/[\\/]/).pop() || f)}</span>`).join("")}
                              </div>`
                            : ""
                        }
                      </div>
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
        </div>
      `
        : "";

    const fixedCardHtml =
      fixedClusters.length > 0
        ? `
        <div class="mf-card">
          <div class="mf-section-head">
            <div>
              <h3 class="mf-section-title">What Gemini Fixed &amp; Verified (${fixedClusters.length})</h3>
              <p class="mf-section-sub">Each bug below was patched cleanly in your working tree, audited against regressions, and verified live.</p>
            </div>
            <span class="mf-status-pill mf-pill-success">All Verified ✓</span>
          </div>
          <div style="display:flex;flex-direction:column;gap:12px;">
            ${fixedClusters
              .map((fx: any) => {
                const steps: any[] = Array.isArray(fx.planSteps) ? fx.planSteps : [];
                return `
                  <div class="mf-fixed-row">
                    <div style="display:flex;align-items:flex-start;gap:12px;min-width:0;flex:1;">
                      <span class="mf-check-glyph mf-check-glyph-fixed" style="width:22px;height:22px;font-size:12px;">✓</span>
                      <div style="min-width:0;flex:1;">
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                          <strong style="font-size:13.5px;color:var(--mf-ink-strong);line-height:1.35;">${esc(fx.humanTitle)}</strong>
                          <span class="mf-mono" style="font-size:11px;color:var(--mf-ink-muted);">${esc(fx.cause)}</span>
                          ${fx.blindAccepted ? `<span class="mf-status-pill mf-pill-success">Blind Checker Agreed ✓</span>` : ""}
                          ${fx.f2pVerified ? `<span class="mf-status-pill mf-pill-royal">Live Verified ✓</span>` : ""}
                          <span class="mf-status-pill">Round ${fx.round ?? 0}</span>
                        </div>
                        ${
                          fx.rootCause
                            ? `<div style="font-size:12px;color:var(--mf-ink-secondary);margin-top:4px;line-height:1.45;"><strong>Root Cause Fixed:</strong> ${esc(fx.rootCause)}</div>`
                            : fx.summary
                              ? `<div style="font-size:12.5px;color:var(--mf-ink-secondary);margin-top:4px;line-height:1.45;">${esc(fx.summary)}</div>`
                              : ""
                        }
                        ${
                          steps.length > 0
                            ? `
                              <ol class="mf-plan-step-list" style="margin-top:6px;">
                                ${steps
                                  .map(
                                    (st: any) => `
                                    <li>
                                      <span class="mf-plan-step-dot mf-plan-step-dot--done">✓</span>
                                      <span>${esc(st.text)}</span>
                                    </li>
                                  `
                                  )
                                  .join("")}
                              </ol>
                            `
                            : ""
                        }
                      </div>
                    </div>
                    <div class="mf-action-grid">
                      ${
                        fx.patchPath
                          ? `<button type="button" class="mf-source-link" data-open-file="${esc(fx.patchPath)}" title="${esc(fx.patchPath)}">${esc(fx.patchFile || "View Patch")} ↗</button>`
                          : ""
                      }
                      <button type="button" class="mf-btn mf-btn-frosted" data-ec-inspect="${esc(fx.cause)}">Inspect Evidence</button>
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
        </div>
      `
        : "";

    const styleLintCardHtml =
      styleLintGroups.length > 0
        ? `
        <div class="mf-card">
          <div class="mf-section-head">
            <div>
              <h3 class="mf-section-title">Automated UI &amp; Style Rule Notices (${styleLintGroups.length} rule groups)</h3>
              <p class="mf-section-sub">Grouped by rule so repetitive automated DOM/style notices stay out of the way of real bugs.</p>
            </div>
            <button type="button" class="mf-btn mf-btn-frosted" data-ec-view="checklist">Inspect All ${issues.length} Raw Checks →</button>
          </div>
          <details class="mf-research-accordion">
            <summary class="mf-research-summary">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="mf-status-pill">${totalStyleLintNotices} notices</span>
                <strong style="font-size:13px;color:var(--mf-ink-strong);">Expand grouped style/lint notices (${styleLintGroups.length} groups)</strong>
              </div>
              <span style="font-size:11.5px;color:var(--mf-ink-muted);">Expand ▾</span>
            </summary>
            <div class="mf-research-body">
              ${styleLintGroups
                .map(
                  (g: any) => `
                  <div class="mf-card-subtle">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                      <strong style="font-size:13px;color:var(--mf-ink-strong);">${esc(g.humanName)}</strong>
                      <span class="mf-status-pill">${g.count} match${g.count === 1 ? "" : "es"} · <span class="mf-mono">${esc(g.ruleId)}</span></span>
                    </div>
                    <div style="font-size:12px;color:var(--mf-ink-secondary);line-height:1.4;">${esc(g.sampleDetail)}</div>
                    ${
                      g.screens?.length
                        ? `<div style="font-size:11.5px;color:var(--mf-ink-muted);">Screens: ${esc(g.screens.join(", "))}${g.count > g.screens.length ? "…" : ""}</div>`
                        : ""
                    }
                  </div>
                `
                )
                .join("")}
            </div>
          </details>
        </div>
      `
        : "";

    subHtml = `
      ${decisionsCardHtml}
      ${actionableBugsCardHtml}
      ${fixedCardHtml}
      ${nextStepsCardHtml}
      ${styleLintCardHtml}
    `;
  } else if (ui.view === "checklist") {
    subHtml = `
      <div class="mf-card-subtle">
        <div class="mf-section-head">
          <div class="mf-input-row" style="max-width:680px;flex:1;">
            <input type="text" class="mf-input mf-input-compact" id="ec-search" placeholder="Filter raw checks by ID, title, or finding…" value="${esc(ui.search)}" />
            <select class="mf-select mf-select-compact" id="ec-pillar-filter" style="max-width:165px;">
              <option value="all" ${ui.pillarFilter === "all" ? "selected" : ""}>All 4 Pillars</option>
              <option value="features" ${ui.pillarFilter === "features" ? "selected" : ""}>${esc(PILLAR_LABELS.features)}</option>
              <option value="real-world" ${ui.pillarFilter === "real-world" ? "selected" : ""}>${esc(PILLAR_LABELS["real-world"])}</option>
              <option value="ui-adherence" ${ui.pillarFilter === "ui-adherence" ? "selected" : ""}>${esc(PILLAR_LABELS["ui-adherence"])}</option>
              <option value="state-pbt" ${ui.pillarFilter === "state-pbt" ? "selected" : ""}>${esc(PILLAR_LABELS["state-pbt"])}</option>
            </select>
            <select class="mf-select mf-select-compact" id="ec-status-filter" style="max-width:135px;">
              <option value="all" ${ui.statusFilter === "all" ? "selected" : ""}>All Statuses</option>
              <option value="open" ${ui.statusFilter === "open" ? "selected" : ""}>Open / Active</option>
              <option value="fixed" ${ui.statusFilter === "fixed" ? "selected" : ""}>Checked Off</option>
              <option value="parked" ${ui.statusFilter === "parked" ? "selected" : ""}>Parked</option>
            </select>
          </div>
          <span class="mf-status-pill">${filteredIssues.length} of ${issues.length} raw checks</span>
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:12px;">
        ${
          filteredIssues.length === 0
            ? `<div class="mf-card-subtle"><span class="mf-kpi-sub">No checks match the current filters.</span></div>`
            : filteredIssues
                .slice(0, 80)
                .map((iss) => {
                  const st = pmStatusPill(iss.pm_status);
                  const firstFinding = iss.findings?.[0];
                  const firstUiDev = firstFinding?.ui_deviations?.[0];
                  const expHex = firstUiDev ? safeHex(firstUiDev.expected) : null;
                  const actHex = firstUiDev ? safeHex(firstUiDev.actual) : null;

                  return `
                    <div class="mf-issue-card ${iss.pm_status === "verified_fixed" ? "mf-issue-card-fixed" : ""}">
                      <div class="mf-section-head">
                        <div style="display:flex;align-items:flex-start;gap:12px;min-width:0;">
                          <span class="mf-check-glyph ${st.glyphCls}">${st.glyph}</span>
                          <div style="min-width:0;">
                            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                              <span class="mf-mono" style="font-weight:700;color:var(--mf-royal-600);">${esc(iss.cause)}</span>
                              <span class="mf-status-pill ${st.cls}">${st.label}</span>
                              <span class="mf-status-pill">${esc(PILLAR_LABELS[iss.pillar] || iss.pillar)}</span>
                              <span class="mf-status-pill">Priority ${iss.rank}</span>
                            </div>
                            <div style="font-size:14px;font-weight:700;color:var(--mf-ink-strong);margin-top:4px;">${esc(iss.title)}</div>
                          </div>
                        </div>
                        <button type="button" class="mf-btn mf-btn-frosted" data-ec-inspect="${esc(iss.cause)}">
                          Inspect Evidence (${(iss.evidence_items || []).length})
                        </button>
                      </div>

                      ${
                        firstUiDev
                          ? `
                          <div class="mf-card-subtle" style="flex-direction:row;align-items:center;flex-wrap:wrap;gap:8px;padding:8px 12px;">
                            <span class="mf-mono" style="font-weight:700;color:var(--mf-royal-600);">${esc(firstUiDev.element)}.${esc(firstUiDev.property)}</span>
                            ${expHex ? `<span class="mf-swatch" style="background:${expHex};"></span>` : ""}
                            <span class="mf-mono">expected ${esc(firstUiDev.expected)}</span>
                            <span>→</span>
                            ${actHex ? `<span class="mf-swatch" style="background:${actHex};"></span>` : ""}
                            <span class="mf-mono" style="color:var(--mf-danger);font-weight:700;">got ${esc(firstUiDev.actual)}</span>
                          </div>
                        `
                          : firstFinding?.detail
                            ? `<div style="font-size:12.5px;color:var(--mf-ink-secondary);line-height:1.45;">${esc(firstFinding.detail)}</div>`
                            : ""
                      }
                    </div>
                  `;
                })
                .join("")
        }
      </div>
    `;
  } else if (ui.view === "matrix") {
    const bm = s.baseline_matrix;
    const roundCols: any[] = bm?.rounds || [];
    const rows: any[] = bm?.rows || [];

    subHtml = `
      <div class="mf-card">
        <div class="mf-section-head">
          <div>
            <h3 class="mf-section-title">Round-by-Round Regression Guard</h3>
            <p class="mf-section-sub">Proves that previously working features stayed green across every fix round.</p>
          </div>
          <span class="mf-status-pill ${k.protected_broken > 0 ? "mf-pill-danger" : "mf-pill-success"}">
            ${k.protected_intact}/${k.protected_total} Protected Intact · ${k.protected_broken} Newly Broken
          </span>
        </div>

        <div class="mf-table-wrap">
          <table class="mf-table">
            <thead>
              <tr>
                <th>Check Item</th>
                <th>Pillar</th>
                <th>Protected</th>
                ${roundCols.map((r) => `<th>${esc(r.label)}</th>`).join("")}
              </tr>
            </thead>
            <tbody>
              ${
                rows.length === 0
                  ? `<tr><td colspan="${3 + roundCols.length}" style="color:var(--mf-ink-muted);">No baseline matrix entries recorded yet.</td></tr>`
                  : rows
                      .map(
                        (row) => `
                        <tr>
                          <td>
                            <div style="font-weight:600;color:var(--mf-ink-strong);">${esc(row.label || row.id)}</div>
                            <div class="mf-mono" style="font-size:11px;color:var(--mf-ink-muted);">${esc(row.id)}</div>
                          </td>
                          <td><span class="mf-status-pill">${esc(PILLAR_LABELS[row.pillar] || row.pillar)}</span></td>
                          <td>${row.protected ? `<span class="mf-status-pill mf-pill-royal">Protected</span>` : "—"}</td>
                          ${(row.cells || [])
                            .map((c: any) => {
                              const cls =
                                c.state === "ok"
                                  ? "mf-mat-ok"
                                  : c.state === "fail"
                                    ? "mf-mat-fail"
                                    : "mf-mat-incomplete";
                              const txt = c.state === "ok" ? "PASS" : c.state === "fail" ? "FAIL" : esc(c.state || "—");
                              return `<td><span class="mf-mat-cell ${cls}">${txt}</span></td>`;
                            })
                            .join("")}
                        </tr>
                      `
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>
    `;
  } else {
    const feed: any[] = [...(s.ledger_feed || [])].reverse();
    subHtml = `
      <div class="mf-card">
        <div class="mf-section-head">
          <div>
            <h3 class="mf-section-title">Verified Audit Log (${feed.length} Entries)</h3>
            <p class="mf-section-sub">Every check, blind review, patch attempt, and verdict is cryptographically SHA-256 hash-chained.</p>
          </div>
          <span class="mf-status-pill ${s.integrity.ok ? "mf-pill-success" : "mf-pill-danger"}">
            ${s.integrity.ok ? `Tamper-Proof Chain Verified ✓` : `Integrity Alert (${s.integrity.integrity_lines.length})`}
          </span>
        </div>

        <div class="mf-table-wrap">
          <table class="mf-table">
            <thead>
              <tr>
                <th>Seq</th>
                <th>Round</th>
                <th>Event</th>
                <th>Summary</th>
                <th>Hash</th>
              </tr>
            </thead>
            <tbody>
              ${feed
                .slice(0, 80)
                .map(
                  (e) => `
                  <tr>
                    <td class="mf-mono">#${e.seq}</td>
                    <td class="mf-mono">R${e.round ?? 0}</td>
                    <td><span class="mf-status-pill">${esc(e.type)}</span></td>
                    <td style="font-size:12.5px;">${esc(e.summary)}</td>
                    <td class="mf-mono" style="color:var(--mf-ink-muted);">${esc(String(e.hash || "").slice(0, 10))}</td>
                  </tr>
                `
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  const showSecHandoff =
    !isRunningState &&
    !isPreviousEcRun &&
    wf.confirmed &&
    payload.project.platform === "web" &&
    Array.isArray(wf.order) &&
    wf.order.includes("security-audit");
  const secScopeDesc =
    wf.securityAuditScope === "repo-and-url"
      ? "Codebase + Live URL"
      : wf.securityAuditScope === "url-only"
        ? "Passive Live URL Only"
        : "Codebase Only";
  const secHandoffBtn = showSecHandoff
    ? guardedBtn("handoff:security-audit", guard, "Proceed to 4. Security Audit →", {
        busyText: "Handing off…",
        sentText: "Sent to Thread",
        sendsPrompt: true,
      })
    : null;
  const secHandoffBanner =
    showSecHandoff && secHandoffBtn
      ? `
      <div class="mf-handoff-banner">
        <div>
          <strong style="font-size:13.5px;color:var(--mf-success);">${
            ts.state === "completed_clean"
              ? "QA Sign-Off Complete · Ready for 4. Security Audit"
              : "Next Pipeline Stage · 4. Security Audit"
          }</strong>
          <div style="font-size:12px;color:var(--mf-ink-primary);margin-top:2px;">
            Ready to hand off to <strong>4. Security Audit (${esc(secScopeDesc)})</strong> for strictly defensive OWASP Top 10:2025 &amp; ASVS 5.0 hardening.
          </div>
        </div>
        <button type="button" class="mf-btn mf-btn-success ${secHandoffBtn.extraCls}" data-handoff-next="security-audit" ${secHandoffBtn.attrs}>
          ${secHandoffBtn.html}
        </button>
      </div>
    `
      : "";

  return `
    ${heroHtml}
    ${secHandoffBanner}

    <div class="mf-section-head">
      <div class="mf-pill-track" data-soft-refract="true" data-radius="9999" data-blur="16" data-disp="6">
        <button type="button" class="mf-pill-item" data-ec-view="overview" data-active="${ui.view === "overview"}">Summary &amp; Next Steps${unansweredDecisionCount > 0 ? ` (${unansweredDecisionCount})` : ""}</button>
        <button type="button" class="mf-pill-item" data-ec-view="checklist" data-active="${ui.view === "checklist"}">All Raw Checks (${issues.length})</button>
        ${
          (k.protected_total || 0) > 0 || (s.baseline_matrix?.rows?.length || 0) > 0
            ? `<button type="button" class="mf-pill-item" data-ec-view="matrix" data-active="${ui.view === "matrix"}">Regression Guard</button>`
            : ""
        }
        <button type="button" class="mf-pill-item" data-ec-view="ledger" data-active="${ui.view === "ledger"}">Audit Log (${(s.ledger_feed || []).length})</button>
      </div>
    </div>

    ${subHtml}
  `;
}

export function renderEcEvidenceDrawer(
  payload: SuitePayload,
  ui: EcUiState,
  mediaCache: Map<string, any>,
  canServerTools = true
): string {
  if (!ui.drawerCauseId || !payload.errorChecker?.state) return "";
  const iss = (payload.errorChecker.state.issues || []).find((i: any) => i.cause === ui.drawerCauseId);
  if (!iss) return "";
  const drawerPlatform = payload.errorChecker.state.meta?.platform || payload.project.platform || "web";
  const PILLAR_LABELS = getPlatformToolCopy(drawerPlatform).ecPillarLabels;

  const uiDeviations = (iss.findings || []).flatMap((f: any) => f.ui_deviations || []);
  const tabs: Array<{ type: "ui" | "media"; label: string; item?: any }> = [];
  if (uiDeviations.length > 0) tabs.push({ type: "ui", label: `UI Deviations (${uiDeviations.length})` });
  for (const item of iss.evidence_items || []) {
    tabs.push({ type: "media", label: item.label || item.kind, item });
  }

  const activeIdx = Math.min(ui.drawerTabIndex, Math.max(0, tabs.length - 1));
  const curTab = tabs[activeIdx];

  let bodyHtml = `<div class="mf-kpi-sub">No media evidence attached to this issue yet.</div>`;
  if (curTab?.type === "ui") {
    bodyHtml = `
      <div style="display:flex;flex-direction:column;gap:12px;">
        ${uiDeviations
          .map((dv: any) => {
            const expHex = safeHex(dv.expected);
            const actHex = safeHex(dv.actual);
            return `
              <div class="mf-card-subtle">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                  <strong class="mf-mono" style="color:var(--mf-royal-600);">${esc(dv.element)}.${esc(dv.property)}</strong>
                  <span class="mf-status-pill">${esc(dv.how || "measured")}</span>
                </div>
                <div class="mf-card-grid-2">
                  <div class="mf-card" style="padding:12px;">
                    <div class="mf-kpi-label">Expected</div>
                    <div style="display:flex;align-items:center;gap:8px;">
                      ${expHex ? `<span class="mf-swatch" style="background:${expHex};"></span>` : ""}
                      <span class="mf-mono" style="font-weight:700;">${esc(dv.expected)}</span>
                    </div>
                  </div>
                  <div class="mf-card" style="padding:12px;border-color:rgba(185,28,28,0.34);">
                    <div class="mf-kpi-label" style="color:var(--mf-danger);">Measured</div>
                    <div style="display:flex;align-items:center;gap:8px;">
                      ${actHex ? `<span class="mf-swatch" style="background:${actHex};"></span>` : ""}
                      <span class="mf-mono" style="font-weight:700;color:var(--mf-danger);">${esc(dv.actual)}</span>
                    </div>
                  </div>
                </div>
              </div>
            `;
          })
          .join("")}
      </div>
    `;
  } else if (curTab?.type === "media" && curTab.item) {
    const item = curTab.item;
    const loaded = mediaCache.get(item.token);
    const pairLoaded = item.pair_token ? mediaCache.get(item.pair_token) : null;
    const anomaliesHtml = item.anomalies?.length
      ? `<div class="mf-chip-list">${item.anomalies.map((a: any) => `<span class="mf-status-pill mf-pill-danger">${esc(a.type)} @ ${Number(a.peak_sec || 0).toFixed(2)}s</span>`).join("")}</div>`
      : "";

    if (!loaded && !canServerTools) {
      bodyHtml = `
        <div class="mf-card-subtle">
          <div style="font-size:12.5px;font-weight:600;color:var(--mf-ink-strong);">${esc(item.label)}</div>
          <div class="mf-kpi-sub">Preview unavailable offline — connect the Builder Suite MCP server to inspect this evidence artifact.</div>
          ${anomaliesHtml}
        </div>
      `;
    } else if (!loaded) {
      bodyHtml = `<div class="mf-card-subtle"><span class="mf-kpi-sub">Loading ${esc(item.label)} via capability token…</span></div>`;
    } else if (item.kind === "before-after" && loaded.dataUri && pairLoaded?.dataUri) {
      bodyHtml = `
        <div style="display:flex;flex-direction:column;gap:12px;">
          <div style="font-size:12px;font-weight:600;color:var(--mf-ink-secondary);">Drag slider to compare Before (Left) vs. After (Right)</div>
          <div class="mf-compare-wrap" id="ec-compare-stage" style="--mf-split:${ui.compareSplit}%;">
            <img src="${loaded.dataUri}" alt="After capture" />
            <div class="mf-compare-before"><img src="${pairLoaded.dataUri}" alt="Before capture" /></div>
            <div class="mf-compare-divider"></div>
          </div>
          <input type="range" class="mf-range" id="ec-compare-range" min="0" max="100" value="${ui.compareSplit}" />
        </div>
      `;
    } else if (loaded.kind === "image" && loaded.dataUri) {
      bodyHtml = `
        <div style="display:flex;flex-direction:column;gap:12px;">
          <div class="mf-section-head">
            <span style="font-size:12px;font-weight:600;">${esc(item.label)}</span>
            <button type="button" class="mf-btn mf-btn-frosted" id="btn-ec-pixel-zoom">
              ${ui.pixelZoom ? "Fit Width" : "1:1 Crisp Pixels"}
            </button>
          </div>
          <div style="overflow:auto;border:1px solid var(--mf-border-hairline);border-radius:var(--mf-r-control);padding:8px;background:var(--mf-alabaster-50);">
            <img src="${loaded.dataUri}" alt="${esc(item.label)}" style="${ui.pixelZoom ? "image-rendering:pixelated;width:auto;max-width:none;" : "width:100%;height:auto;"}border-radius:var(--mf-r-thumb);" />
          </div>
        </div>
      `;
    } else if (loaded.kind === "text") {
      bodyHtml = `
        <div style="display:flex;flex-direction:column;gap:8px;">
          <div class="mf-kpi-label">${esc(item.label)} ${loaded.truncated ? "(preview truncated)" : ""}</div>
          <pre class="mf-code-block">${esc(loaded.text || "")}</pre>
        </div>
      `;
    } else {
      const metaParts = [loaded.mime, Number.isFinite(loaded.totalBytes) ? `${loaded.totalBytes} bytes` : ""].filter(Boolean);
      const metaText = metaParts.length ? ` (${esc(metaParts.join(", "))})` : "";
      bodyHtml = `
        <div class="mf-card-subtle">
          <div style="font-size:12.5px;font-weight:600;color:var(--mf-ink-strong);">${esc(item.label)}${metaText}</div>
          <div class="mf-kpi-sub">Preview unavailable offline — connect the Builder Suite MCP server to inspect this evidence artifact.</div>
          ${anomaliesHtml}
        </div>
      `;
    }
  }

  return `
    <div class="mf-backdrop" id="ec-drawer-backdrop">
      <div class="mf-drawer" role="dialog" aria-label="${esc(iss.cause)} Evidence">
        <div class="mf-drawer-head">
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="mf-mono" style="font-weight:700;color:var(--mf-royal-600);">${esc(iss.cause)}</span>
              <span class="mf-status-pill">${esc(PILLAR_LABELS[iss.pillar] || iss.pillar)}</span>
            </div>
            <h3 class="mf-section-title" style="margin-top:6px;">${esc(iss.title)}</h3>
          </div>
          <button type="button" class="mf-icon-btn" id="btn-ec-close-drawer" aria-label="Close drawer">✕</button>
        </div>
        <div class="mf-drawer-body">
          ${
            tabs.length > 0
              ? `<div class="mf-subnav-scroll">
                  ${tabs
                    .map(
                      (t, i) =>
                        `<button type="button" class="mf-btn ${i === activeIdx ? "mf-btn-primary" : "mf-btn-frosted"}" style="height:30px;padding:0 10px;font-size:11.5px;" data-ec-dtab="${i}">${esc(t.label)}</button>`
                    )
                    .join("")}
                </div>`
              : ""
          }
          ${bodyHtml}
        </div>
      </div>
    </div>
  `;
}

import type { OptView, SuitePayload } from "../types";
import { type ActionGuardState, EMPTY_GUARD, esc, fmtElapsed, fmtTime, guardedBtn, renderLaunchingCard, renderLineChartSvg } from "../ui-helpers";

export interface OptUiState {
  view: OptView;
  selectedTargetIds: Set<string>;
  selectedGoal: "modest" | "ambitious" | "custom";
  customGoalValue: string;
  targetHours: Record<string, number>;
  targetFleet: Record<string, number>;
  assemblyEnabled: boolean;
  maxHoursCap: string;
  maxUltraPctCap: string;
  steeringDraft: string;
  initializedFromCampaign: string;
  initializedGoalsForCampaign: string;
  openResearchIds: Set<string>;
  researchAccordionTouched: boolean;
  rejectedOpen: boolean;
}

function isCompositeIndexUnit(unit?: string, metricName?: string): boolean {
  return /\bindex\b|x0\s*=\s*100|composite|weighted/i.test(`${unit || ""} ${metricName || ""}`);
}

function formatPerformanceGainBadge(f: any): { label: string; cls: string } {
  const raw = String(f?.roi_verdict || "").trim();
  const norm = raw.toLowerCase();
  if (norm === "high" || norm === "high roi" || norm === "high gain" || norm === "strong") {
    return { label: "High Gain", cls: "mf-pill-success" };
  }
  if (norm === "medium" || norm === "med" || norm === "moderate" || norm === "medium roi" || norm === "moderate gain") {
    return { label: "Moderate Gain", cls: "mf-pill-royal" };
  }
  if (norm === "low" || norm === "small" || norm === "low roi" || norm === "small gain") {
    return { label: "Small Gain", cls: "mf-pill-warning" };
  }
  if (norm === "skip" || norm === "none" || norm === "noise" || f?.recommended === false) {
    return { label: "Skip (Low ROI)", cls: "mf-pill-warning" };
  }
  return {
    label: raw || (f?.recommended ? "High Gain" : "Skip (Low ROI)"),
    cls: f?.recommended ? "mf-pill-success" : "mf-pill-warning",
  };
}

function shortenTargetName(title: string): string {
  const clean = String(title || "").trim();
  if (!clean) return "Target";
  const colonIdx = clean.indexOf(": ");
  if (colonIdx > 4 && colonIdx <= 34) return clean.slice(0, colonIdx).trim();
  if (clean.length <= 42) return clean;
  return `${clean.slice(0, 39).trim()}…`;
}

function computeGoalBudgetEstimate(
  opt: any,
  ui: OptUiState,
  choice: "modest" | "ambitious"
): { hours: number; workers: number; u5: number; u20: number } {
  const forecasts: any[] = opt?.goals?.project_forecasts || [];
  const kept = forecasts.filter((f: any) => ui.selectedTargetIds.has(f.id));
  if (kept.length > 0) {
    let hours = 0;
    let usd = 0;
    let maxFleet = 2;
    for (const f of kept) {
      const h =
        choice === "modest"
          ? Number(f.modest_hours ?? f.est_hours_modest ?? 0.75)
          : Number(f.ambitious_hours ?? f.est_hours_ambitious ?? 1.5);
      const fl = Math.max(1, Number(f.fleet_size || 2));
      maxFleet = Math.max(maxFleet, fl);
      hours += h;
      usd += estimateLocalNeonUsd(h, fl).usd;
    }
    return {
      hours: Number(hours.toFixed(1)),
      workers: maxFleet,
      u5: Number(((usd / 350.0) * 100.0).toFixed(1)),
      u20: Number(((usd / 1400.0) * 100.0).toFixed(1)),
    };
  }
  const g = opt?.goals?.[choice];
  const hours = Number(g?.estimated_hours || (choice === "modest" ? 1.25 : 2.5));
  const workers = Number(g?.fleet_size || g?.budget_estimate?.fleet_size || (choice === "modest" ? 2 : 3));
  const est = estimateLocalNeonUsd(hours, workers);
  return {
    hours: Number(hours.toFixed(1)),
    workers,
    u5: Number((g?.budget_estimate?.ultra_5x_weekly_pct?.nominal ?? est.u5).toFixed(1)),
    u20: Number((g?.budget_estimate?.ultra_20x_weekly_pct?.nominal ?? est.u20).toFixed(1)),
  };
}

function formatGoalHeadlinePill(goals: any, choice: "modest" | "ambitious", isComposite: boolean): string {
  const g = goals?.[choice];
  const pct = Math.round(Math.abs(Number(g?.pct_improvement ?? 0)));
  const isMinimize = String(goals?.direction || "").toLowerCase() === "minimize";
  if (isComposite) {
    if (pct > 0) return isMinimize ? `~${pct}% avg reduction` : `~${pct}% avg speedup`;
    return choice === "modest" ? "Quick Wins" : "Maximum Gains";
  }
  const baseVal = goals?.baseline_value;
  const targVal = g?.target_value;
  const unit = String(goals?.unit || "").trim();
  const arrow = baseVal != null && targVal != null ? `${baseVal} → ${targVal}` : `${targVal ?? ""}`;
  const pctPart = pct > 0 ? ` (${isMinimize ? "-" : "+"}${pct}%)` : "";
  return `${arrow}${unit ? ` ${unit}` : ""}${pctPart}`.trim();
}

function renderGoalHighlights(
  choice: "modest" | "ambitious",
  forecasts: any[],
  selectedIds: Set<string>,
  rationale: string
): string {
  const kept = forecasts.filter((f: any) => selectedIds.has(f.id));
  if (kept.length > 1) {
    const top = kept.slice(0, 4);
    const remaining = kept.length - top.length;
    return `
      <ul class="mf-goal-bullets">
        ${top
          .map((f: any) => {
            const val = choice === "modest" ? f.modest_display || f.modest_label || "—" : f.ambitious_display || f.ambitious_label || "—";
            return `<li><strong>${esc(shortenTargetName(f.title || f.id))}:</strong> ${esc(val)}</li>`;
          })
          .join("")}
        ${remaining > 0 ? `<li class="mf-goal-more">+ ${remaining} more target${remaining === 1 ? "" : "s"} shown in the table above</li>` : ""}
      </ul>
    `;
  }
  if (rationale) {
    return `<div style="font-size:12.5px;color:var(--mf-ink-secondary);line-height:1.5;">${esc(rationale)}</div>`;
  }
  return "";
}

function estimateLocalNeonUsd(hours: number, fleet: number): { usd: number; u5: number; u20: number } {
  const eff = Math.max(0.05, hours) * Math.max(1, fleet) * 1.15;
  const outM = eff * 0.1375;
  const totalInM = eff * (0.425 + 8.084);
  const apiUsd = totalInM * 0.15 * 3.0 + totalInM * 0.85 * 0.15 + outM * 15.0;
  return {
    usd: apiUsd,
    u5: (apiUsd / 350.0) * 100.0,
    u20: (apiUsd / 1400.0) * 100.0,
  };
}

export function computeOptTotals(opt: any, ui: OptUiState): { hours: number; u5: number; u20: number; count: number } {
  const items: any[] = opt?.discovery?.items || [];
  let hours = 0;
  let usd = 0;
  let count = 0;
  for (const item of items) {
    if (!ui.selectedTargetIds.has(item.id)) continue;
    count++;
    const h = ui.targetHours[item.id] ?? item.estimated_hours ?? 1.25;
    const f = ui.targetFleet[item.id] ?? 3;
    hours += h;
    usd += estimateLocalNeonUsd(h, f).usd;
  }
  if (ui.assemblyEnabled && opt?.discovery?.assembly_addon) {
    const ah = opt.discovery.assembly_addon.extra_hours || 2.5;
    const af = opt.discovery.assembly_addon.fleet_size || 2;
    hours += ah;
    usd += estimateLocalNeonUsd(ah, af).usd;
  }
  return {
    hours: Number(hours.toFixed(2)),
    u5: Number(((usd / 350.0) * 100.0).toFixed(1)),
    u20: Number(((usd / 1400.0) * 100.0).toFixed(1)),
    count,
  };
}

export function renderOptimizerWorkspace(
  payload: SuitePayload,
  ui: OptUiState,
  canMessage: boolean,
  guard: ActionGuardState = EMPTY_GUARD,
  lastSentNote = ""
): string {
  const opt = payload.optimizer;
  const wf = payload.workflow;
  const scopeLabel =
    wf.optimizerScope === "entire-app"
      ? "Entire App Scope"
      : wf.tools.featureBuilder
        ? "Task-Related Area Scope"
        : "Focused Module Scope";

  if (!opt?.has_campaign) {
    const actForOpt = payload.activity?.active && payload.activity.tool === "optimizer" ? payload.activity : null;
    const doneForOpt = payload.lastCompletedActivity?.tool === "optimizer" ? payload.lastCompletedActivity : null;
    const alreadyLaunched =
      (wf.confirmed && wf.tools.optimizer && wf.activeStage === "optimizer") ||
      Boolean(actForOpt) ||
      Boolean(doneForOpt);
    if (alreadyLaunched) {
      const refTs = Date.parse(actForOpt?.updatedAt || actForOpt?.startedAt || wf.confirmedAt || "");
      const isStale = !actForOpt && !doneForOpt && !Number.isNaN(refTs) && Date.now() - refTs > 10 * 60 * 1000;
      return renderLaunchingCard({
        toolBadge: "2. Optimizer",
        title: `Studying Codebase & Researching Optimizations for ${payload.project.projectName || "your project"}…`,
        projectName: payload.project.projectName || "Project",
        platformLabel: payload.project.platformLabel || payload.project.platform,
        scopeLabel,
        detail:
          "Phase 00A: Auditing your full scoped codebase → Phase 00B: Mandatory deep external research on SOTA lossless optimizations (no files edited, no RL budget committed yet). Your Research Dossier & benchmarkable targets will appear here automatically.",
        elapsed: fmtElapsed(actForOpt?.startedAt || doneForOpt?.completedAt || wf.confirmedAt),
        canMessage,
        resendBtnId: "btn-opt-start-discovery",
        copyBtnId: "btn-copy-launch-prompt",
        guard,
        lastSentNote,
        stale: isStale,
        completedBrief: doneForOpt,
      });
    }

    const startBtn = guardedBtn("btn-opt-start-discovery", guard, "Study, Research &amp; Identify Optimizations →", {
      busyText: "Sending…",
      sentText: "Sent to Thread",
      sendsPrompt: true,
    });
    const demoBtn = guardedBtn("load-demo", guard, "Load Kestrel Studio Demo", { busyText: "Loading Demo…" });
    return `
      <div class="mf-card" style="text-align:center;align-items:center;padding:36px 24px;">
        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;">
          <span class="mf-status-pill mf-pill-royal">2. Optimizer</span>
          <span class="mf-status-pill">${esc(scopeLabel)}</span>
          <span class="mf-status-pill">Deep Research First · Gemini 4 Neon · Lossless</span>
        </div>
        <h3 class="mf-section-title" style="font-size:18px;">Study Codebase, Run Deep Research &amp; Discover Lossless Wins</h3>
        <p class="mf-section-sub" style="max-width:580px;">
          Optimizer first studies your entire confirmed scope across code, local resources, and external APIs, then runs mandatory deep external research on SOTA lossless techniques before proposing benchmarkable targets, measuring untouched baselines, and forecasting Modest vs. Ambitious ROI.
        </p>
        <div class="mf-mini-stepper" style="justify-content:center;margin:4px 0;">
          <span class="mf-mini-step">1. Study &amp; Deep Research</span>
          <span class="mf-journey-arrow">→</span>
          <span class="mf-mini-step">2. Measure Untouched Baselines</span>
          <span class="mf-journey-arrow">→</span>
          <span class="mf-mini-step">3. Approve ROI &amp; Budget</span>
          <span class="mf-journey-arrow">→</span>
          <span class="mf-mini-step">4. Verified Lossless Wins</span>
        </div>
        ${
          payload.handoff.touchedFiles.length > 0 && wf.optimizerScope === "task-area"
            ? `<div class="mf-chip-list" style="justify-content:center;">
                ${payload.handoff.touchedFiles.map((f) => `<span class="mf-chip mf-mono">${esc(f)}</span>`).join("")}
              </div>`
            : ""
        }
        <div class="mf-action-grid" style="margin-top:6px;">
          ${
            canMessage
              ? `<button type="button" class="mf-btn mf-btn-primary ${startBtn.extraCls}" id="btn-opt-start-discovery" ${startBtn.attrs}>${startBtn.html}</button>`
              : ""
          }
          <button type="button" class="mf-btn mf-btn-frosted ${demoBtn.extraCls}" id="btn-load-suite-demo" ${demoBtn.attrs}>${demoBtn.html}</button>
        </div>
      </div>
    `;
  }

  const items: any[] = opt.discovery?.items || [];
  const options: any[] = opt.discovery?.options || [];
  const forecasts: any[] = opt.goals?.project_forecasts || [];
  const wins: any[] = opt.wins || [];
  const trajectory: any[] = opt.trajectory || [];
  const yardsticks: any[] = opt.yardsticks || [];
  const totals = computeOptTotals(opt, ui);
  const nextToolId = wf.order[wf.order.indexOf("optimizer") + 1] || null;

  const handoffBtn = nextToolId
    ? guardedBtn(`handoff:${nextToolId}`, guard, "Proceed to 3. Error Checker →", {
        busyText: "Handing off…",
        sentText: "Sent to Thread",
        sendsPrompt: true,
      })
    : null;
  const handoffBanner =
    wins.length > 0 && nextToolId && handoffBtn
      ? `
      <div class="mf-handoff-banner">
        <div>
          <strong style="font-size:13.5px;color:var(--mf-success);">${wins.length} Lossless Optimization Win${wins.length === 1 ? "" : "s"} Verified</strong>
          <div style="font-size:12px;color:var(--mf-ink-primary);margin-top:2px;">
            Ready to hand off to <strong>3. Error Checker (${wf.errorCheckerScope === "entire-app" ? "Entire App" : "Affected Area Only"})</strong> for full 4-pillar QA sign-off.
          </div>
        </div>
        <button type="button" class="mf-btn mf-btn-success ${handoffBtn.extraCls}" data-handoff-next="${nextToolId}" ${handoffBtn.attrs}>
          ${handoffBtn.html}
        </button>
      </div>
    `
      : "";

  const isPreviousAssessment = Boolean(opt.is_previous_assessment);
  const freshAssessmentRunning = Boolean(opt.fresh_assessment_running);
  const recordedTimeLabel = opt.assessment_recorded_at ? fmtTime(opt.assessment_recorded_at) : "an earlier run";

  const useOldBtn = guardedBtn("opt-use-previous", guard, "Use These Older Optimizations", {
    busyText: "Switching…",
    sentText: "Using Previous ✓",
  });
  const startFreshBtn = guardedBtn("opt-start-fresh", guard, "Start Fresh Assessment →", {
    busyText: "Starting…",
    sentText: "Fresh Run Sent",
    sendsPrompt: true,
  });
  const exportPdfBtn = guardedBtn("opt-export-pdf", guard, "Export PDF", {
    busyText: "Generating PDF…",
    sentText: "PDF Saved ✓",
  });

  const staleAssessmentBanner = isPreviousAssessment
    ? `
      <div class="mf-stale-opt-banner" id="opt-stale-assessment-banner" role="alert">
        <div class="mf-section-head" style="align-items:flex-start;">
          <div style="display:flex;flex-direction:column;gap:4px;min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="mf-status-pill mf-pill-danger">⚠ Old Optimizations</span>
              ${
                freshAssessmentRunning
                  ? `<span class="mf-status-pill mf-pill-royal"><span class="mf-pulse-dot" aria-hidden="true"></span> Fresh Assessment Running…</span>`
                  : ""
              }
              ${opt.campaign_label ? `<span class="mf-status-pill mf-mono">${esc(opt.campaign_label)}</span>` : ""}
            </div>
            <div class="mf-stale-opt-title">
              These are the OLD optimizations from a previous assessment (${esc(recordedTimeLabel)})
            </div>
            <div class="mf-stale-opt-text">
              ${
                freshAssessmentRunning
                  ? "Your fresh assessment is still running in your chat thread right now. These older results are shown only for reference until the new research finishes — or click below if you want to skip the fresh run and use these older optimizations instead."
                  : "These optimizations were discovered in an earlier run and may not reflect your latest code changes. Choose whether to start a fresh assessment or keep using these older optimizations."
              }
            </div>
          </div>
        </div>
        <div class="mf-action-grid">
          <button type="button" class="mf-btn mf-btn-frosted ${useOldBtn.extraCls}" id="btn-opt-use-previous" ${useOldBtn.attrs}>
            ${useOldBtn.html}
          </button>
          ${
            !freshAssessmentRunning
              ? `<button type="button" class="mf-btn mf-btn-danger ${startFreshBtn.extraCls}" id="btn-opt-start-fresh" ${startFreshBtn.attrs}>
                  ${startFreshBtn.html}
                </button>`
              : `<button type="button" class="mf-btn mf-btn-frosted ${startFreshBtn.extraCls}" id="btn-opt-start-fresh" ${startFreshBtn.attrs}>
                  Re-send Fresh Assessment Prompt
                </button>`
          }
        </div>
      </div>
    `
    : "";

  let subHtml = "";

  if (ui.view === "targets") {
    const dossier = opt.research_dossier || null;
    const survey = dossier?.codebase_survey || null;
    const findings: any[] = dossier?.research_findings || [];
    const rejectedIdeas: any[] = dossier?.rejected_ideas || [];
    const stats = dossier?.stats || {};

    const dossierHtml = dossier
      ? `
      <div class="mf-card">
        <div class="mf-section-head" style="flex-wrap:nowrap;align-items:flex-start;">
          <div style="min-width:0;flex:1;">
            <h3 class="mf-section-title">Phase 00A &amp; 00B · Codebase Survey &amp; Deep Research Dossier</h3>
            <p class="mf-section-sub">${esc(survey?.survey_summary || "Completed full scoped codebase study and external SOTA optimization research before proposing targets.")}</p>
          </div>
          ${
            isPreviousAssessment
              ? `<span class="mf-status-pill mf-pill-danger">Previous Assessment (Old)</span>`
              : `<span class="mf-status-pill mf-pill-success">Research Verified ✓</span>`
          }
        </div>

        <div class="mf-chip-list">
          <span class="mf-status-pill mf-pill-royal">${esc(stats.files_scanned_count ?? survey?.files_scanned_count ?? 0)} files studied</span>
          <span class="mf-status-pill">${esc(stats.subsystems_count ?? survey?.subsystems_mapped?.length ?? 0)} subsystems mapped</span>
          <span class="mf-status-pill mf-pill-success">${esc(stats.findings_count ?? findings.length)} deep research findings</span>
          <span class="mf-status-pill">${esc(stats.distinct_queries_count ?? 0)} queries · ${esc(stats.sources_count ?? 0)} cited sources</span>
          ${
            Array.isArray(survey?.dependencies_audited) && survey.dependencies_audited.length > 0
              ? survey.dependencies_audited
                  .slice(0, 5)
                  .map((d: string) => `<span class="mf-chip">${esc(d)}</span>`)
                  .join("")
              : ""
          }
        </div>

        <div style="display:flex;flex-direction:column;gap:8px;">
          ${findings
            .map((f: any, idx: number) => {
              const fid = String(f.id || f.topic || `finding-${idx}`);
              const isOpen = ui.researchAccordionTouched ? ui.openResearchIds.has(fid) : idx === 0;
              return `
              <details class="mf-research-accordion" data-research-id="${esc(fid)}" ${isOpen ? "open" : ""}>
                <summary class="mf-research-summary">
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;">
                    <span class="mf-status-pill mf-pill-royal">${esc(f.category || "codebase")}</span>
                    <strong style="font-size:13px;color:var(--mf-ink-strong);">${esc(f.topic || f.id)}</strong>
                  </div>
                  <span style="font-size:11.5px;color:var(--mf-ink-muted);white-space:nowrap;">${(f.sources || []).length} source${(f.sources || []).length === 1 ? "" : "s"} · ${(f.key_techniques || []).length} technique${(f.key_techniques || []).length === 1 ? "" : "s"}</span>
                </summary>
                <div class="mf-research-body">
                  ${
                    Array.isArray(f.key_techniques) && f.key_techniques.length
                      ? `
                      <div>
                        <div class="mf-research-label">Researched Lossless Techniques</div>
                        <ul class="mf-research-list">
                          ${f.key_techniques.map((t: string) => `<li>${esc(t)}</li>`).join("")}
                        </ul>
                      </div>
                    `
                      : ""
                  }
                  <div class="mf-card-grid-3">
                    <div class="mf-card-subtle">
                      <div class="mf-research-label">Expected Roofline / Impact</div>
                      <div style="font-size:12px;color:var(--mf-ink-primary);line-height:1.45;">${esc(f.expected_impact || "—")}</div>
                    </div>
                    <div class="mf-card-subtle">
                      <div class="mf-research-label">Lossless Guarantee</div>
                      <div style="font-size:12px;color:var(--mf-ink-primary);line-height:1.45;">${esc(f.lossless_guarantees || "Bit-exact / lossless parity required.")}</div>
                    </div>
                    <div class="mf-card-subtle">
                      <div class="mf-research-label">Pitfalls &amp; Tradeoffs</div>
                      <div style="font-size:12px;color:var(--mf-ink-primary);line-height:1.45;">${esc(f.pitfalls_and_tradeoffs || "—")}</div>
                    </div>
                  </div>
                  ${
                    Array.isArray(f.sources) && f.sources.length
                      ? `
                      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        <span class="mf-research-label" style="margin:0;">Sources:</span>
                        ${f.sources
                          .map(
                            (s: any) => `
                            <button type="button" class="mf-source-link" data-open-link="${esc(s.url || "")}" title="${esc(s.url || "")}">
                              ${esc(s.title || s.url)} ↗
                            </button>
                          `
                          )
                          .join("")}
                      </div>
                    `
                      : ""
                  }
                </div>
              </details>
            `;
            })
            .join("")}

          ${
            rejectedIdeas.length > 0
              ? `
              <details class="mf-research-accordion" id="details-opt-rejected" ${ui.rejectedOpen ? "open" : ""}>
                <summary class="mf-research-summary">
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <span class="mf-status-pill mf-pill-warning">Ruled Out (${rejectedIdeas.length})</span>
                    <strong style="font-size:12.5px;color:var(--mf-ink-strong);">Researched Ideas Explicitly Rejected (Lossy or Low-ROI)</strong>
                  </div>
                  <span style="font-size:11.5px;color:var(--mf-ink-muted);">Inspect ▾</span>
                </summary>
                <div class="mf-research-body">
                  <ul class="mf-research-list">
                    ${rejectedIdeas
                      .map((r: any) => `<li><strong>${esc(r.idea || "")}:</strong> ${esc(r.reason_rejected || "")}</li>`)
                      .join("")}
                  </ul>
                </div>
              </details>
            `
              : ""
          }
        </div>
      </div>
    `
      : "";

    subHtml = `
      ${dossierHtml}
      <div class="mf-card">
        <div class="mf-section-head">
          <div>
            <h3 class="mf-section-title">Stage 1 · Select Research-Backed Benchmarkable Targets (No RL Budget Committed Yet)</h3>
            <p class="mf-section-sub">Pick which researched opportunities to benchmark untouched first so we can compute honest ROI before you commit weekly quota.</p>
          </div>
          <div class="mf-action-grid">
            ${(() => {
              const hasFullCoverageOption = options.some((o: any) => {
                const inc: string[] = Array.isArray(o.includes_items) ? o.includes_items : [];
                return items.length > 0 && items.every((it: any) => inc.includes(it.id));
              });
              const allSelected = items.length > 0 && items.every((i: any) => ui.selectedTargetIds.has(i.id));
              const fallbackAllBtn = !hasFullCoverageOption
                ? `<button type="button" class="mf-btn mf-btn-frosted ${allSelected ? "mf-btn-preset-active" : ""}" id="btn-opt-select-all">${allSelected ? "✓ " : ""}Select All (${items.length})</button>`
                : "";
              const optBtns = options
                .map((o: any) => {
                  const inc: string[] = Array.isArray(o.includes_items) ? o.includes_items : [];
                  const matches =
                    inc.length > 0 &&
                    inc.length === ui.selectedTargetIds.size &&
                    inc.every((id: string) => ui.selectedTargetIds.has(id));
                  const baseLabel = String(o.label || o.id);
                  const countSuffix = inc.length > 0 && !/\(\d+\b/.test(baseLabel) ? ` (${inc.length})` : "";
                  return `<button type="button" class="mf-btn mf-btn-frosted ${matches ? "mf-btn-preset-active" : ""}" data-opt-preset="${esc(o.id)}">${matches ? "✓ " : ""}${esc(baseLabel)}${esc(countSuffix)}</button>`;
                })
                .join("");
              return `${fallbackAllBtn}${optBtns}`;
            })()}
          </div>
        </div>

        <div class="mf-card-grid-2">
          ${items
            .map((it: any) => {
              const checked = ui.selectedTargetIds.has(it.id);
              const mechs: string[] = Array.isArray(it.researched_mechanisms) ? it.researched_mechanisms : [];
              const refs: string[] = Array.isArray(it.research_refs) ? it.research_refs : [];
              return `
                <label class="mf-card ${checked ? "mf-card-selected" : ""}" style="cursor:pointer;">
                  <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <input type="checkbox" class="mf-checkbox" data-opt-target="${esc(it.id)}" ${checked ? "checked" : ""} />
                      <strong style="font-size:13.5px;color:var(--mf-ink-strong);">${esc(it.title || it.id)}</strong>
                    </div>
                    <span class="mf-status-pill mf-pill-royal">${esc(it.category || "codebase")}</span>
                  </div>
                  <div style="font-size:12.5px;color:var(--mf-ink-secondary);line-height:1.45;">${esc(it.benchmark_summary || "")}</div>
                  ${
                    mechs.length > 0
                      ? `
                      <div class="mf-card-subtle" style="padding:8px 10px;">
                        <div class="mf-research-label" style="margin-bottom:4px;">Researched Lossless Approach${refs.length ? ` (${refs.length} ref${refs.length === 1 ? "" : "s"})` : ""}</div>
                        <ul class="mf-research-list">
                          ${mechs.slice(0, 3).map((m: string) => `<li>${esc(m)}</li>`).join("")}
                        </ul>
                      </div>
                    `
                      : ""
                  }
                  <div class="mf-card-footer">
                    <span class="mf-mono" style="color:var(--mf-ink-muted);">${esc(it.benchmark_metric || "")} (${esc(it.direction || "improve")})</span>
                    <span class="mf-status-pill">${it.may_affect_output_quality ? "Lossless Guarded" : "Pure Speed"}</span>
                  </div>
                </label>
              `;
            })
            .join("")}
        </div>

        <div class="mf-card-footer">
          <span style="font-size:12.5px;color:var(--mf-ink-secondary);">
            ${totals.count} of ${items.length} target(s) checked for untouched baseline benchmarking.
          </span>
          ${(() => {
            const b = guardedBtn("opt-run-baselines", guard, "Run Baselines &amp; Forecast ROI →", {
              busyText: "Starting Baselines…",
              sentText: "Baselines Sent",
              sendsPrompt: true,
            });
            return `<button type="button" class="mf-btn mf-btn-primary ${b.extraCls}" id="btn-opt-run-baselines" ${b.attrs}>${b.html}</button>`;
          })()}
        </div>
      </div>
    `;
  } else if (ui.view === "roi") {
    const bp = opt.baseline_progress;
    const progressHtml =
      bp && (bp.status === "starting" || bp.status === "running")
        ? `
        <div class="mf-activity-banner">
          <div class="mf-section-head">
            <strong style="font-size:13px;color:var(--mf-royal-600);">Running Untouched Baselines (${bp.completed || 0}/${bp.total || 0})…</strong>
            <span class="mf-status-pill mf-pill-royal">${esc(bp.current_project || "")}</span>
          </div>
          <div style="font-size:12.5px;color:var(--mf-ink-primary);">${esc(bp.message || "")}</div>
          <div class="mf-progress-track">
            <div class="mf-progress-fill" style="width:${bp.total ? Math.round(((bp.completed || 0) / bp.total) * 100) : 15}%;"></div>
          </div>
        </div>
      `
        : "";

    const goals = opt.goals;
    const isWebTarget = (opt.platform || payload.project.platform) === "web";
    const asm = isWebTarget ? null : opt.discovery?.assembly_addon;

    subHtml = `
      ${progressHtml}

      <div class="mf-card">
        <div class="mf-section-head">
          <div>
            <h3 class="mf-section-title">Stage 2 · Measured Baselines &amp; Expected Lossless ROI</h3>
            <p class="mf-section-sub">Uncheck any low-ROI target so you never waste weekly quota chasing noise.</p>
          </div>
          <button type="button" class="mf-btn mf-btn-frosted" id="btn-opt-keep-recommended">Keep Recommended Only</button>
        </div>

        <div class="mf-table-wrap">
          <table class="mf-table">
            <thead>
              <tr>
                <th>Keep</th>
                <th>Target &amp; Lossless Mechanism</th>
                <th>Measured Baseline</th>
                <th>Expected Improvement</th>
                <th>Performance Gains</th>
              </tr>
            </thead>
            <tbody>
              ${
                forecasts.length === 0
                  ? `<tr><td colspan="5" style="color:var(--mf-ink-muted);">Run Stage 1 untouched baselines to populate ROI forecasts.</td></tr>`
                  : forecasts
                      .map((f: any) => {
                        const kept = ui.selectedTargetIds.has(f.id);
                        const gainBadge = formatPerformanceGainBadge(f);
                        return `
                          <tr>
                            <td><input type="checkbox" class="mf-checkbox" data-opt-target="${esc(f.id)}" ${kept ? "checked" : ""} /></td>
                            <td>
                              <div style="font-weight:700;color:var(--mf-ink-strong);">${esc(f.title || f.id)}</div>
                              <div style="font-size:11.5px;color:var(--mf-ink-secondary);">${esc(f.expected_gain_summary || "")}</div>
                            </td>
                            <td class="mf-mono">${esc(f.baseline_display || "—")}</td>
                            <td>
                              <div style="font-size:12px;"><strong>Modest:</strong> ${esc(f.modest_display || "—")}</div>
                              <div style="font-size:12px;color:var(--mf-royal-600);"><strong>Ambitious:</strong> ${esc(f.ambitious_display || "—")}</div>
                            </td>
                            <td><span class="mf-status-pill ${gainBadge.cls}">${esc(gainBadge.label)}</span></td>
                          </tr>
                        `;
                      })
                      .join("")
              }
            </tbody>
            <tfoot>
              <tr>
                <td colspan="3">Kept Scope (${totals.count} target${totals.count === 1 ? "" : "s"})</td>
                <td colspan="2">Est. ${totals.hours}h · ~${totals.u5}% Ultra 5x · ~${totals.u20}% Ultra 20x</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      ${
        goals
          ? (() => {
              const isComposite = isCompositeIndexUnit(goals.unit, goals.metric_name);
              const modestEst = computeGoalBudgetEstimate(opt, ui, "modest");
              const ambitiousEst = computeGoalBudgetEstimate(opt, ui, "ambitious");
              const modestPct = Math.round(Math.abs(Number(goals.modest?.pct_improvement ?? 0)));
              const ambitiousPct = Math.round(Math.abs(Number(goals.ambitious?.pct_improvement ?? 0)));
              const extraPct = Math.max(0, ambitiousPct - modestPct);
              const timeRatio = modestEst.hours > 0 ? Number((ambitiousEst.hours / modestEst.hours).toFixed(1)) : 1.8;
              const modestPill = formatGoalHeadlinePill(goals, "modest", isComposite);
              const ambitiousPill = formatGoalHeadlinePill(goals, "ambitious", isComposite);
              const isMinimize = String(goals.direction || "").toLowerCase() === "minimize";
              const goalSubtitle = isComposite
                ? `Both choices optimize all ${totals.count || forecasts.length} checked target${(totals.count || forecasts.length) === 1 ? "" : "s"} with zero quality loss. The percentage is the projected average ${isMinimize ? "reduction in load time, database reads, compute, and API costs" : "performance speedup"} compared to your app today.`
                : `Both choices keep 100% lossless output quality and zero UI regressions. Compare expected speedup against estimated time and weekly quota below.`;

              return `
          <div class="mf-card" id="card-opt-goal-choice">
            <div class="mf-section-head">
              <div>
                <h3 class="mf-section-title">Choose How Deep to Optimize</h3>
                <p class="mf-section-sub">${esc(goalSubtitle)}</p>
              </div>
            </div>

            <div class="mf-card-grid-2">
              <button type="button" class="mf-card mf-card-clickable mf-goal-card ${ui.selectedGoal === "modest" ? "mf-card-selected" : ""}" data-opt-goal="modest">
                <div class="mf-goal-card-head">
                  <div>
                    <div class="mf-goal-kicker">Option 1 · Faster &amp; Lower Risk</div>
                    <strong class="mf-goal-title">Modest — Quick, High-Certainty Wins</strong>
                  </div>
                  <span class="mf-status-pill mf-pill-success">${esc(modestPill)}</span>
                </div>

                <div class="mf-goal-best-for">
                  <strong>Best if you want:</strong> the biggest wins quickly with smaller, low-risk code edits and lower weekly quota.
                </div>

                <div class="mf-goal-stat-strip">
                  <div class="mf-goal-stat">
                    <span class="mf-goal-stat-label">Est. Time</span>
                    <strong class="mf-goal-stat-val">~${esc(modestEst.hours)}h</strong>
                  </div>
                  <div class="mf-goal-stat">
                    <span class="mf-goal-stat-label">Weekly Quota</span>
                    <strong class="mf-goal-stat-val">~${esc(modestEst.u5)}% U5x · ~${esc(modestEst.u20)}% U20x</strong>
                  </div>
                  <div class="mf-goal-stat">
                    <span class="mf-goal-stat-label">Changes</span>
                    <strong class="mf-goal-stat-val">Surgical fixes</strong>
                  </div>
                </div>

                ${renderGoalHighlights("modest", forecasts, ui.selectedTargetIds, goals.modest?.rationale || "")}

                <div class="mf-card-footer" style="width:100%;">
                  <span class="mf-goal-footer-meta">${esc(modestEst.workers)} Gemini 4 Neon workers</span>
                  <span class="mf-status-pill ${ui.selectedGoal === "modest" ? "mf-pill-success" : ""}">${ui.selectedGoal === "modest" ? "✓ Selected" : "Choose Modest"}</span>
                </div>
              </button>

              <button type="button" class="mf-card mf-card-clickable mf-goal-card ${ui.selectedGoal === "ambitious" ? "mf-card-selected" : ""}" data-opt-goal="ambitious">
                <div class="mf-goal-card-head">
                  <div>
                    <div class="mf-goal-kicker">Option 2 · Maximum Savings</div>
                    <strong class="mf-goal-title">Ambitious — Deep Full-Stack Optimization</strong>
                  </div>
                  <span class="mf-status-pill mf-pill-royal">${esc(ambitiousPill)}</span>
                </div>

                <div class="mf-goal-best-for">
                  <strong>Best if you want:</strong> every last drop of speed &amp; cost savings via deeper refactors and are okay using more time &amp; quota.
                </div>

                <div class="mf-goal-stat-strip">
                  <div class="mf-goal-stat">
                    <span class="mf-goal-stat-label">Est. Time</span>
                    <strong class="mf-goal-stat-val">~${esc(ambitiousEst.hours)}h</strong>
                  </div>
                  <div class="mf-goal-stat">
                    <span class="mf-goal-stat-label">Weekly Quota</span>
                    <strong class="mf-goal-stat-val">~${esc(ambitiousEst.u5)}% U5x · ~${esc(ambitiousEst.u20)}% U20x</strong>
                  </div>
                  <div class="mf-goal-stat">
                    <span class="mf-goal-stat-label">Changes</span>
                    <strong class="mf-goal-stat-val">Deep refactors</strong>
                  </div>
                </div>

                ${renderGoalHighlights("ambitious", forecasts, ui.selectedTargetIds, goals.ambitious?.rationale || "")}

                <div class="mf-card-footer" style="width:100%;">
                  <span class="mf-goal-footer-meta">${esc(ambitiousEst.workers)} Gemini 4 Neon workers</span>
                  <span class="mf-status-pill ${ui.selectedGoal === "ambitious" ? "mf-pill-success" : ""}">${ui.selectedGoal === "ambitious" ? "✓ Selected" : "Choose Ambitious"}</span>
                </div>
              </button>
            </div>

            <div class="mf-mode-hint" id="opt-goal-decision-guide">
              <strong>How to decide:</strong>
              Pick <strong>Modest</strong> to capture ~${esc(modestPct)}% average gains in ~${esc(modestEst.hours)}h (~${esc(modestEst.u5)}% Ultra 5x) with surgical, low-risk changes.
              Pick <strong>Ambitious</strong> to push ${extraPct > 0 ? `+${extraPct} points further (~${ambitiousPct}% total)` : "to the maximum stretch target"} via deeper architectural refactors (~${esc(ambitiousEst.hours)}h / ~${esc(ambitiousEst.u5)}% Ultra 5x — about ${esc(timeRatio)}× the time &amp; quota).
              Both guarantee lossless quality and zero UI regressions.
            </div>
          </div>
        `;
            })()
          : ""
      }

      ${
        asm
          ? `
          <div class="mf-card-subtle">
            <div class="mf-section-head">
              <div>
                <strong style="font-size:13.5px;color:var(--mf-ink-strong);">Optional Assembly-Level Optimization Pass (Formal Proof Guarded · Off by Default)</strong>
                <div style="font-size:12px;color:var(--mf-ink-secondary);margin-top:2px;">${esc(asm.summary || "")}</div>
              </div>
              <label style="display:inline-flex;align-items:center;gap:8px;font-size:12.5px;font-weight:700;cursor:pointer;">
                <input type="checkbox" class="mf-checkbox" id="chk-opt-assembly" ${ui.assemblyEnabled ? "checked" : ""} />
                <span>${ui.assemblyEnabled ? `ON (+${asm.extra_hours || 2.5}h)` : "OFF"}</span>
              </label>
            </div>
          </div>
        `
          : ""
      }

      <div class="mf-card-footer" style="padding:0;border:none;">
        <button type="button" class="mf-btn mf-btn-frosted" data-opt-view="tuning">Fine-Tune Sliders (Optional)</button>
        ${(() => {
          const b = guardedBtn("opt-launch", guard, "Confirm Budget &amp; Launch Optimizer →", {
            busyText: "Launching…",
            sentText: "Launch Sent",
            sendsPrompt: true,
          });
          return `<button type="button" class="mf-btn mf-btn-primary ${b.extraCls}" id="btn-opt-launch" ${b.attrs}>${b.html}</button>`;
        })()}
      </div>
    `;
  } else if (ui.view === "tuning") {
    subHtml = `
      <div class="mf-card">
        <div class="mf-section-head">
          <div>
            <h3 class="mf-section-title">Stage 3 · Optional Budget &amp; Gemini 4 Neon Worker Tuning</h3>
            <p class="mf-section-sub">Adjust per-target wall hours, worker concurrency, and hard stop caps.</p>
          </div>
          <span class="mf-status-pill mf-pill-royal">${totals.hours}h · ~${totals.u5}% U5x / ~${totals.u20}% U20x</span>
        </div>

        <div class="mf-card-grid-2">
          ${items
            .filter((it: any) => ui.selectedTargetIds.has(it.id))
            .map((it: any) => {
              const h = ui.targetHours[it.id] ?? it.estimated_hours ?? 1.25;
              const f = ui.targetFleet[it.id] ?? 3;
              const est = estimateLocalNeonUsd(h, f);
              return `
                <div class="mf-card-subtle">
                  <strong style="font-size:13px;color:var(--mf-ink-strong);">${esc(it.title || it.id)}</strong>
                  <div>
                    <div style="display:flex;justify-content:space-between;font-size:12px;">
                      <span>Time Budget</span><strong class="mf-mono">${h.toFixed(2)}h</strong>
                    </div>
                    <input type="range" class="mf-range" min="0.25" max="6" step="0.25" value="${h}" data-opt-hours="${esc(it.id)}" />
                  </div>
                  <div>
                    <div style="display:flex;justify-content:space-between;font-size:12px;">
                      <span>Gemini 4 Neon Workers</span><strong class="mf-mono">${f}</strong>
                    </div>
                    <input type="range" class="mf-range" min="1" max="8" step="1" value="${f}" data-opt-fleet="${esc(it.id)}" />
                  </div>
                  <div style="font-size:11.5px;color:var(--mf-ink-muted);">
                    Est. ~${est.u5.toFixed(1)}% Ultra 5x · ~${est.u20.toFixed(1)}% Ultra 20x
                  </div>
                </div>
              `;
            })
            .join("")}
        </div>

        <div class="mf-card-grid-2">
          <div>
            <label class="mf-label" for="opt-cap-hours">Hard Max Hours Cap (Optional)</label>
            <input type="number" step="0.5" min="0.5" class="mf-input mf-input-compact" id="opt-cap-hours" placeholder="e.g., 4.0" value="${esc(ui.maxHoursCap)}" />
          </div>
          <div>
            <label class="mf-label" for="opt-cap-ultra">Hard Max Ultra 5x % Cap (Optional)</label>
            <input type="number" step="5" min="5" max="100" class="mf-input mf-input-compact" id="opt-cap-ultra" placeholder="e.g., 25" value="${esc(ui.maxUltraPctCap)}" />
          </div>
        </div>

        <div class="mf-card-footer">
          <button type="button" class="mf-btn mf-btn-frosted" data-opt-view="roi">← Back to ROI &amp; Goals</button>
          ${(() => {
            const b = guardedBtn("opt-launch", guard, "Confirm Budget &amp; Launch Optimizer →", {
              busyText: "Launching…",
              sentText: "Launch Sent",
              sendsPrompt: true,
            });
            return `<button type="button" class="mf-btn mf-btn-primary ${b.extraCls}" id="btn-opt-launch" ${b.attrs}>${b.html}</button>`;
          })()}
        </div>
      </div>
    `;
  } else if (ui.view === "benchmarks") {
    const pts = trajectory.map((t: any, idx: number) => ({
      label: t.snapshot_hash ? String(t.snapshot_hash).slice(0, 8) : `#${idx + 1}`,
      value: Number(t.raw_score ?? t.score ?? 0),
      good: !t.disqualified,
    }));

    subHtml = `
      <div class="mf-card">
        <div class="mf-section-head">
          <div>
            <h3 class="mf-section-title">Clean-Room Benchmark Trajectory</h3>
            <p class="mf-section-sub">Only candidates passing all 5 stages (audit, unit, surrounding features, UI, lossless quality) advance.</p>
          </div>
          <span class="mf-status-pill ${opt.ledger_chain_valid ? "mf-pill-success" : "mf-pill-danger"}">
            ${opt.ledger_chain_valid ? `Hash Chain Valid (${opt.ledger_count || 0})` : "Ledger Tamper Alert"}
          </span>
        </div>
        ${renderLineChartSvg(pts, opt.goals?.unit || "", opt.baseline_raw_median ?? opt.baseline_median)}
      </div>

      <div class="mf-card">
        <h3 class="mf-section-title">Co-Discovered Yardsticks &amp; Kendall's τ Fidelity</h3>
        <div class="mf-table-wrap">
          <table class="mf-table">
            <thead>
              <tr>
                <th>Yardstick</th>
                <th>Kind</th>
                <th>Amdahl w_T</th>
                <th>Speedup</th>
                <th>Kendall's τ</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              ${
                yardsticks.length === 0
                  ? `<tr><td colspan="6" style="color:var(--mf-ink-muted);">No yardsticks registered yet.</td></tr>`
                  : yardsticks
                      .map(
                        (y: any) => `
                        <tr>
                          <td class="mf-mono" style="font-weight:700;">${esc(y.yardstick_id)}</td>
                          <td>${esc(y.kind)}</td>
                          <td class="mf-mono">${y.w_t != null ? `${Math.round(y.w_t * 100)}%` : "—"}</td>
                          <td class="mf-mono">${y.speedup_ratio_r ? `${Number(y.speedup_ratio_r).toFixed(1)}×` : "—"}</td>
                          <td class="mf-mono">${y.fidelity?.tau != null ? Number(y.fidelity.tau).toFixed(2) : "—"}</td>
                          <td><span class="mf-status-pill ${y.fidelity?.verdict === "INVALIDATED" ? "mf-pill-danger" : "mf-pill-success"}">${esc(y.fidelity?.verdict || "ACTIVE")}</span></td>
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
    // Confirmed Wins & Live Thread Steering
    const msgs: any[] = opt.thread_messages || [];
    subHtml = `
      <div class="mf-card">
        <h3 class="mf-section-title">Confirmed Lossless Wins (${wins.length})</h3>
        ${
          wins.length === 0
            ? `<div class="mf-kpi-sub">No confirmed wins documented yet — wins appear automatically once clean-room 5-stage parity passes.</div>`
            : `<div style="display:flex;flex-direction:column;gap:12px;">
                ${wins
                  .map(
                    (w: any) => `
                    <div class="mf-card-subtle">
                      <div class="mf-section-head">
                        <strong style="font-size:14px;color:var(--mf-ink-strong);">${esc(w.title || w.snapshot_hash)}</strong>
                        <span class="mf-status-pill mf-pill-success">${esc(w.before_value)} → ${esc(w.after_value)} ${esc(w.unit || "")} ${w.lift_pct ? `(${w.lift_pct > 0 ? "+" : ""}${Number(w.lift_pct).toFixed(1)}%)` : ""}</span>
                      </div>
                      <div style="font-size:12.5px;color:var(--mf-ink-primary);"><strong>What Changed:</strong> ${esc(w.what_changed || "")}</div>
                      <div style="font-size:12.5px;color:var(--mf-ink-secondary);"><strong>Why It Worked:</strong> ${esc(w.why_it_worked || "")}</div>
                      ${
                        w.files_changed?.length
                          ? `<div class="mf-chip-list">${w.files_changed.map((f: string) => `<span class="mf-chip mf-mono">${esc(f)}</span>`).join("")}</div>`
                          : ""
                      }
                    </div>
                  `
                  )
                  .join("")}
              </div>`
        }
      </div>

      <div class="mf-card">
        <h3 class="mf-section-title">Live Steering &amp; MEMORY.md Thread Sync</h3>
        <div class="mf-thread-list">
          ${
            msgs.length === 0
              ? `<div class="mf-kpi-sub">Post a steering directive below to guide the Optimizer fleet mid-run.</div>`
              : msgs
                  .map(
                    (m: any) => `
                    <div class="mf-thread-msg ${m.author === "user" ? "mf-thread-msg-user" : ""}">
                      <div style="display:flex;justify-content:space-between;font-size:11px;font-weight:700;color:var(--mf-ink-muted);margin-bottom:4px;">
                        <span>${esc(String(m.author || "agent").toUpperCase())}</span>
                        <span>${esc(fmtTime(m.createdAt))}</span>
                      </div>
                      <div>${esc(m.text)}</div>
                    </div>
                  `
                  )
                  .join("")
          }
        </div>
        <div class="mf-input-row">
          <input type="text" class="mf-input mf-input-compact" id="opt-steering-input" placeholder="Steer Optimizer (e.g., focus on cold startup latency next)…" value="${esc(ui.steeringDraft)}" />
          ${(() => {
            const b = guardedBtn("opt-send-steering", guard, canMessage ? "Steer in Thread →" : "Log to MEMORY.md", {
              busyText: "Sending…",
              sentText: "Sent",
              sendsPrompt: canMessage,
            });
            return `<button type="button" class="mf-btn mf-btn-primary ${b.extraCls}" id="btn-opt-send-steering" ${b.attrs}>${b.html}</button>`;
          })()}
        </div>
      </div>
    `;
  }

  const baselinesRunning = Boolean(
    opt.baseline_progress && (opt.baseline_progress.status === "starting" || opt.baseline_progress.status === "running")
  );
  const optStageTone =
    wins.length > 0 ? "success" : baselinesRunning ? "royal" : opt.goals ? "warning" : items.length > 0 ? "warning" : "royal";
  const optStageBadge =
    wins.length > 0
      ? `Verified Wins Ready · ${wins.length} Win${wins.length === 1 ? "" : "s"} ✓`
      : baselinesRunning
        ? "Benchmarking Untouched Baselines…"
        : opt.goals
          ? "Step 2 of 3 · Your Budget Approval Needed"
          : "Step 1 of 3 · Pick Targets to Benchmark";
  const optStageBadgeCls =
    optStageTone === "success" ? "mf-pill-success" : optStageTone === "warning" ? "mf-pill-warning" : "mf-pill-royal";
  const optStageHeadline =
    wins.length > 0
      ? `${wins.length} Lossless Optimization${wins.length === 1 ? "" : "s"} Verified & Ready`
      : baselinesRunning
        ? "Measuring Untouched App Baselines (Zero Budget Spent Yet)"
        : opt.goals
          ? "Untouched Baselines & ROI Ready — Pick Your Goal Below"
          : `Codebase Studied & Researched — ${items.length} Benchmarkable ${items.length === 1 ? "Opportunity" : "Opportunities"} Found`;
  const optStageSub =
    wins.length > 0
      ? "Review the verified lossless speedups in '5. Wins' below, or proceed to 3. Error Checker for final sign-off."
      : baselinesRunning
        ? "Gemini is measuring untouched baseline metrics before computing honest Modest vs. Ambitious ROI."
        : opt.goals
          ? "Check which high-ROI targets to keep, pick Modest or Ambitious, and click 'Confirm Budget & Launch Optimizer →'."
          : "Review the Deep Research Dossier below, check the targets you want measured untouched first, and click 'Run Baselines & Forecast ROI →' (zero budget spent yet).";

  const optActionNowTitle =
    wins.length > 0
      ? nextToolId
        ? 'Review verified wins below or click "Proceed to 3. Error Checker →"'
        : "Review your verified lossless wins below & commit in your terminal when ready"
      : baselinesRunning
        ? "Nothing needed right now — Gemini is running untouched baseline benchmarks"
        : opt.goals
          ? 'Select your kept targets & Modest/Ambitious goal, then click "Confirm Budget & Launch Optimizer →"'
          : 'Check your target opportunities below & click "Run Baselines & Forecast ROI →"';
  const optActionNowText =
    wins.length > 0
      ? "Every documented win passed 5-stage clean-room verification with bit-exact / lossless parity and zero UI regressions."
      : baselinesRunning
        ? "No weekly RL budget is being spent during baseline measurements. Modest vs. Ambitious forecasts will appear here automatically."
        : opt.goals
          ? "Use 'Keep Recommended Only' to skip low-ROI targets and save weekly quota. You can fine-tune hours/workers or launch directly."
          : "Nothing is edited and no weekly quota is committed yet — Stage 1 only benchmarks your untouched code so you see real ROI first.";

  const optPhases = [
    { label: "1. Research & Targets", state: items.length > 0 ? "done" : "active" },
    { label: "2. Untouched Baselines", state: opt.goals ? "done" : baselinesRunning ? "active" : items.length > 0 ? "active" : "pending" },
    { label: "3. Budget & Optimize", state: wins.length > 0 ? "done" : opt.goals ? "active" : "pending" },
    { label: "4. Verified Wins", state: wins.length > 0 ? "done" : "pending" },
  ];

  return `
    ${staleAssessmentBanner}

    <div class="mf-status-hero mf-status-hero--${optStageTone}">
      <div class="mf-section-head">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          ${baselinesRunning ? `<span class="mf-pulse-dot" aria-hidden="true"></span>` : ""}
          <span class="mf-status-pill ${optStageBadgeCls}">${esc(optStageBadge)}</span>
          <span class="mf-status-pill">${esc(scopeLabel)}</span>
        </div>
        <span class="mf-status-pill">Lossless &amp; Zero-Regression Locked ✓</span>
      </div>
      <div class="mf-mini-stepper">
        ${optPhases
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
        <h2 class="mf-hero-headline">${esc(optStageHeadline)}</h2>
        <p class="mf-hero-subtext">${esc(optStageSub)}</p>
      </div>
      <div class="mf-action-now-box mf-action-now-box--${optStageTone}">
        <div class="mf-action-now-label">What You Should Do Right Now</div>
        <div class="mf-action-now-title">${esc(optActionNowTitle)}</div>
        <div class="mf-action-now-text">${esc(optActionNowText)}</div>
      </div>
    </div>

    ${handoffBanner}

    <div class="mf-kpi-grid">
      ${(() => {
        const unit = String(opt.goals?.unit || "").trim();
        const isComposite = isCompositeIndexUnit(unit, opt.goals?.metric_name);
        let baselineValueHtml = `<span style="font-size:18px;color:var(--mf-ink-muted);">Not measured yet</span>`;
        let baselineSub = "Run Stage 1 to measure untouched app baselines";
        if (opt.baseline_raw_median != null && !isComposite) {
          baselineValueHtml = `${esc(opt.baseline_raw_median)}${unit ? ` ${esc(unit)}` : ""}`;
          baselineSub = "Untouched baseline · lossless parity locked";
        } else if (forecasts.length > 0) {
          baselineValueHtml = `<span style="font-size:19px;">${forecasts.length} target${forecasts.length === 1 ? "" : "s"} measured</span>`;
          baselineSub = "Untouched baselines recorded · lossless parity locked";
        } else if (opt.goals?.baseline_value != null && !isComposite) {
          baselineValueHtml = `${esc(opt.goals.baseline_value)}${unit ? ` ${esc(unit)}` : ""}`;
          baselineSub = "Untouched baseline · lossless parity locked";
        }

        let bestValueHtml = `<span style="font-size:18px;color:var(--mf-ink-muted);">Not run yet</span>`;
        let bestSub = opt.goals
          ? "Pick Modest or Ambitious below to begin"
          : `${wins.length} confirmed lossless win${wins.length === 1 ? "" : "s"}`;
        if (opt.best_lcb?.median_raw_score != null) {
          if (isComposite && opt.baseline_raw_median) {
            const base = Number(opt.baseline_raw_median);
            const best = Number(opt.best_lcb.median_raw_score);
            const isMin = String(opt.goals?.direction || "").toLowerCase() === "minimize";
            const pct = base > 0 ? Math.round(((isMin ? base - best : best - base) / base) * 100) : 0;
            bestValueHtml = `<span style="color:var(--mf-success);">${pct >= 0 ? `${pct}% avg ${isMin ? "reduction" : "speedup"}` : `${esc(best)}`}</span>`;
          } else {
            bestValueHtml = `<span style="color:var(--mf-success);">${esc(opt.best_lcb.median_raw_score)}${unit ? ` ${esc(unit)}` : ""}</span>`;
          }
          bestSub = `${wins.length} confirmed lossless win${wins.length === 1 ? "" : "s"}`;
        }

        return `
      <div class="mf-card">
        <div class="mf-kpi-label">Optimizer Scope</div>
        <div class="mf-kpi-value" style="font-size:17px;">${esc(scopeLabel)}</div>
        <div class="mf-kpi-sub">${esc(opt.contract?.project_name || payload.project.projectName || "Campaign")}</div>
      </div>
      <div class="mf-card">
        <div class="mf-kpi-label">Untouched Baseline</div>
        <div class="mf-kpi-value">${baselineValueHtml}</div>
        <div class="mf-kpi-sub">${esc(baselineSub)}</div>
      </div>
      <div class="mf-card">
        <div class="mf-kpi-label">Best Verified Result</div>
        <div class="mf-kpi-value">${bestValueHtml}</div>
        <div class="mf-kpi-sub">${esc(bestSub)}</div>
      </div>
      <div class="mf-card">
        <div class="mf-kpi-label">Estimated Budget</div>
        <div class="mf-kpi-value">${totals.hours}h</div>
        <div class="mf-kpi-sub">~${totals.u5}% Ultra 5x · ~${totals.u20}% Ultra 20x</div>
      </div>
        `;
      })()}
    </div>

    <div class="mf-section-head mf-opt-toolbar-row">
      <div class="mf-pill-track" data-soft-refract="true" data-radius="9999" data-blur="16" data-disp="6">
        <button type="button" class="mf-pill-item" data-opt-view="targets" data-active="${ui.view === "targets"}">1. Targets</button>
        <button type="button" class="mf-pill-item" data-opt-view="roi" data-active="${ui.view === "roi"}">2. ROI &amp; Goals</button>
        <button type="button" class="mf-pill-item" data-opt-view="tuning" data-active="${ui.view === "tuning"}">3. Tuning</button>
        <button type="button" class="mf-pill-item" data-opt-view="benchmarks" data-active="${ui.view === "benchmarks"}">4. Benchmarks</button>
        <button type="button" class="mf-pill-item" data-opt-view="wins" data-active="${ui.view === "wins"}">5. Wins (${wins.length})</button>
      </div>
      <div class="mf-action-grid">
        <button type="button" class="mf-btn mf-btn-frosted ${exportPdfBtn.extraCls}" id="btn-opt-export-pdf" ${exportPdfBtn.attrs}>
          ${exportPdfBtn.html}
        </button>
      </div>
    </div>

    ${subHtml}
  `;
}

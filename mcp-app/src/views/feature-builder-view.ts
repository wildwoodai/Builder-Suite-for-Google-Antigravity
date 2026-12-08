import type { FbView, SuitePayload } from "../types";
import { type ActionGuardState, EMPTY_GUARD, esc, fmtElapsed, fmtTime, guardedBtn, renderLaunchingCard, renderLineChartSvg, shortFile } from "../ui-helpers";

export interface FbUiState {
  view: FbView;
  search: string;
  priority: string;
  openOnly: boolean;
  drawerReqId: string | null;
  drawerTab: "thread" | "diff" | "history";
  composerDraft: string;
  alignFeedbackDraft: string;
}

const KANBAN_COLS = [
  { key: "backlog", title: "Backlog / Pending", statuses: ["PENDING"] },
  { key: "active", title: "In Progress / Review", statuses: ["IN_PROGRESS", "IN_REVIEW"] },
  { key: "needs-fix", title: "Needs Fix", statuses: ["FAIL", "PARTIAL"] },
  { key: "verified", title: "Verified (Pass)", statuses: ["PASS"] },
];

function reqPillClass(status: string): string {
  if (status === "PASS") return "mf-pill-success";
  if (status === "FAIL") return "mf-pill-danger";
  if (status === "PARTIAL") return "mf-pill-warning";
  if (status === "IN_PROGRESS" || status === "IN_REVIEW") return "mf-pill-royal";
  return "";
}

function reqStatusLabel(status: string): string {
  switch (status) {
    case "IN_PROGRESS": return "In Progress";
    case "IN_REVIEW": return "In Review";
    case "PASS": return "Verified";
    case "FAIL": return "Needs Fix";
    case "PARTIAL": return "Partial";
    default: return "Pending";
  }
}

function priorityPillClass(p: string): string {
  if (p === "critical") return "mf-pill-danger";
  if (p === "high") return "mf-pill-warning";
  if (p === "medium") return "mf-pill-royal";
  return "";
}

export function renderFeatureBuilderWorkspace(
  payload: SuitePayload,
  ui: FbUiState,
  canMessage: boolean,
  guard: ActionGuardState = EMPTY_GUARD,
  lastSentNote = ""
): string {
  const fb = payload.featureBuilder;
  const wf = payload.workflow;

  if (!fb?.hasContract || !fb.ledger || !fb.evaluation) {
    const actForFb = payload.activity?.active && payload.activity.tool === "feature-builder" ? payload.activity : null;
    const doneForFb = payload.lastCompletedActivity?.tool === "feature-builder" ? payload.lastCompletedActivity : null;
    const alreadyLaunched =
      (wf.confirmed && wf.tools.featureBuilder && wf.activeStage === "feature-builder") ||
      Boolean(actForFb) ||
      Boolean(doneForFb);
    if (alreadyLaunched) {
      const refTs = Date.parse(actForFb?.updatedAt || actForFb?.startedAt || wf.confirmedAt || "");
      const isStale = !actForFb && !doneForFb && !Number.isNaN(refTs) && Date.now() - refTs > 10 * 60 * 1000;
      return renderLaunchingCard({
        toolBadge: "1. Feature Builder",
        title: actForFb?.title || `Starting Feature Builder on ${payload.project.projectName || "your project"}…`,
        projectName: payload.project.projectName || "Project",
        platformLabel: payload.project.platformLabel || payload.project.platform,
        scopeLabel: "6-Gate Adherence",
        detail:
          actForFb?.detail ||
          "Feature Builder is initializing your pre-change baseline and breaking requirements into atomic REQ items. The Kanban board will populate here automatically.",
        elapsed: fmtElapsed(actForFb?.startedAt || doneForFb?.completedAt || wf.confirmedAt),
        canMessage,
        resendBtnId: "btn-fb-start-thread",
        copyBtnId: "btn-copy-launch-prompt",
        guard,
        lastSentNote,
        stale: isStale,
        percent: typeof actForFb?.percent === "number" ? actForFb.percent : null,
        step: actForFb?.step,
        etaText: actForFb?.etaText,
        steps: actForFb?.steps,
        completedBrief: doneForFb,
      });
    }

    const startBtn = guardedBtn("btn-fb-start-thread", guard, "Start Feature Builder in Thread →", {
      busyText: "Starting…",
      sentText: "Sent to Thread",
      sendsPrompt: true,
    });
    const demoBtn = guardedBtn("load-demo", guard, "Load Kestrel Studio Demo", { busyText: "Loading Demo…" });
    return `
      <div class="mf-card" style="text-align:center;align-items:center;padding:36px 24px;">
        <span class="mf-status-pill mf-pill-royal">1. Feature Builder</span>
        <h3 class="mf-section-title" style="font-size:18px;">Ready to Build &amp; Verify Your Feature</h3>
        <p class="mf-section-sub" style="max-width:540px;">
          Feature Builder turns every clause of your request into atomic requirements, captures a pre-change visual or runtime baseline, confirms scope alignment, and proves 100% completion live across 6 mechanical gates (G1–G6).
        </p>
        <div class="mf-mini-stepper" style="justify-content:center;margin:4px 0;">
          <span class="mf-mini-step">1. Capture Baseline</span>
          <span class="mf-journey-arrow">→</span>
          <span class="mf-mini-step">2. Align Scope With You</span>
          <span class="mf-journey-arrow">→</span>
          <span class="mf-mini-step">3. Build &amp; Live-Verify</span>
          <span class="mf-journey-arrow">→</span>
          <span class="mf-mini-step">4. 6-Gate Sign-Off</span>
        </div>
        <div class="mf-action-grid" style="margin-top:6px;">
          ${
            canMessage
              ? `<button type="button" class="mf-btn mf-btn-primary ${startBtn.extraCls}" id="btn-fb-start-thread" ${startBtn.attrs}>${startBtn.html}</button>`
              : ""
          }
          <button type="button" class="mf-btn mf-btn-frosted" id="btn-fb-new-contract">+ Create Contract</button>
          <button type="button" class="mf-btn mf-btn-frosted ${demoBtn.extraCls}" id="btn-load-suite-demo" ${demoBtn.attrs}>${demoBtn.html}</button>
        </div>
      </div>
    `;
  }

  const ledger = fb.ledger;
  const ev = fb.evaluation;
  const reqs: any[] = ledger.requirements || [];
  const filtered = reqs.filter((r) => {
    if (ui.priority !== "ALL" && r.priority !== ui.priority) return false;
    if (ui.openOnly && r.status === "PASS") return false;
    if (ui.search.trim()) {
      const q = ui.search.trim().toLowerCase();
      const hay = `${r.id} ${r.title} ${r.quote} ${r.category} ${r.criteria}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  // Next-tool handoff banner when Feature Builder reaches 6/6 gates PASS
  const nextToolId = wf.order[wf.order.indexOf("feature-builder") + 1] || null;
  const handoffBtn = nextToolId
    ? guardedBtn(`handoff:${nextToolId}`, guard, `Proceed to ${nextToolId === "optimizer" ? "2. Optimizer" : "3. Error Checker"} →`, {
        busyText: "Handing off…",
        sentText: "Sent to Thread",
        sendsPrompt: true,
      })
    : null;
  const handoffBanner =
    ev.passed && nextToolId && handoffBtn
      ? `
      <div class="mf-handoff-banner">
        <div>
          <strong style="font-size:13.5px;color:var(--mf-success);">All 6 Feature Builder Gates Passed (${ev.passedReqs}/${ev.totalReqs} Verified)</strong>
          <div style="font-size:12px;color:var(--mf-ink-primary);margin-top:2px;">
            ${fb.touchedFiles?.length ? `${fb.touchedFiles.length} touched file(s) ready for scoped handoff.` : "Ready to continue to the next stage in your pipeline."}
          </div>
        </div>
        <button type="button" class="mf-btn mf-btn-success ${handoffBtn.extraCls}" data-handoff-next="${nextToolId}" ${handoffBtn.attrs}>
          ${handoffBtn.html}
        </button>
      </div>
    `
      : "";

  // Alignment Gate G2 Banner
  const alignBtn = guardedBtn("fb-approve-align", guard, "Approve &amp; Continue Thread →", {
    busyText: "Approving…",
    sentText: "Approved & Sent",
    sendsPrompt: true,
  });
  const alignBanner =
    ledger.alignment?.status === "pending-user"
      ? `
      <div class="mf-align-banner">
        <div class="mf-section-head">
          <strong style="font-size:13.5px;color:var(--mf-warning);">Phase 3 Alignment Gate (G2) — Needs Your Input</strong>
          <span class="mf-status-pill mf-pill-warning">Pending Approval</span>
        </div>
        ${ledger.alignment.questions ? `<div style="font-size:12.5px;"><strong>Questions:</strong> ${esc(ledger.alignment.questions)}</div>` : ""}
        ${ledger.alignment.uiOptions ? `<div style="font-size:12.5px;"><strong>UI Options:</strong> ${esc(ledger.alignment.uiOptions)}</div>` : ""}
        ${ledger.alignment.featureImpacts ? `<div style="font-size:12.5px;"><strong>Feature Impact:</strong> ${esc(ledger.alignment.featureImpacts)}</div>` : ""}
        <div class="mf-input-row">
          <input type="text" class="mf-input mf-input-compact" id="fb-align-feedback" placeholder="Choose an option or add approval notes…" value="${esc(ui.alignFeedbackDraft)}" />
          <button type="button" class="mf-btn mf-btn-primary ${alignBtn.extraCls}" id="btn-fb-approve-align" ${alignBtn.attrs}>
            ${alignBtn.html}
          </button>
        </div>
      </div>
    `
      : "";

  // Subview content
  let bodyHtml = "";
  if (ui.view === "board") {
    bodyHtml = `
      <div class="mf-card-subtle">
        <div class="mf-section-head">
          <div class="mf-input-row" style="max-width:460px;">
            <input type="text" class="mf-input mf-input-compact" id="fb-search" placeholder="Filter requirements by ID, title, or quote…" value="${esc(ui.search)}" />
            <select class="mf-select mf-select-compact" id="fb-priority-filter" style="max-width:140px;">
              <option value="ALL" ${ui.priority === "ALL" ? "selected" : ""}>All Priorities</option>
              <option value="critical" ${ui.priority === "critical" ? "selected" : ""}>Critical</option>
              <option value="high" ${ui.priority === "high" ? "selected" : ""}>High</option>
              <option value="medium" ${ui.priority === "medium" ? "selected" : ""}>Medium</option>
              <option value="low" ${ui.priority === "low" ? "selected" : ""}>Low</option>
            </select>
          </div>
          <div class="mf-toolbar-group">
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;cursor:pointer;">
              <input type="checkbox" class="mf-checkbox" id="fb-open-only" ${ui.openOnly ? "checked" : ""} /> Open only
            </label>
            <button type="button" class="mf-btn mf-btn-frosted" id="btn-fb-add-req">+ Add Requirement</button>
          </div>
        </div>
      </div>

      <div class="mf-kanban">
        ${KANBAN_COLS.map((col) => {
          const items = filtered.filter((r) => col.statuses.includes(r.status));
          return `
            <div class="mf-kanban-col">
              <div class="mf-kanban-col-head">
                <span>${esc(col.title)}</span>
                <span class="mf-status-pill" style="height:20px;padding:0 7px;">${items.length}</span>
              </div>
              ${
                items.length === 0
                  ? `<div style="font-size:12px;color:var(--mf-ink-muted);padding:10px 4px;">No items</div>`
                  : items
                      .map(
                        (r) => `
                        <div class="mf-kanban-card" data-fb-open-req="${esc(r.id)}">
                          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                            <span class="mf-mono" style="font-weight:700;color:var(--mf-royal-600);">${esc(r.id)}</span>
                            <span class="mf-status-pill ${priorityPillClass(r.priority)}" style="height:20px;font-size:10px;">${esc(r.priority)}</span>
                          </div>
                          <div style="font-size:13px;font-weight:600;color:var(--mf-ink-strong);line-height:1.35;">${esc(r.title)}</div>
                          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                            <span class="mf-chip" style="padding:2px 7px;font-size:10.5px;">${esc(r.category)}</span>
                            <span class="mf-status-pill ${reqPillClass(r.status)}" style="height:20px;font-size:10.5px;">${reqStatusLabel(r.status)}</span>
                          </div>
                          ${
                            r.latestBeforeVsAfter
                              ? `<div style="font-size:11px;color:var(--mf-success);font-weight:600;">${esc(r.latestBeforeVsAfter)}</div>`
                              : ""
                          }
                          ${
                            r.notes?.length
                              ? `<div style="font-size:11px;color:var(--mf-ink-muted);">💬 ${r.notes.length} note${r.notes.length === 1 ? "" : "s"}</div>`
                              : ""
                          }
                        </div>
                      `
                      )
                      .join("")
              }
            </div>
          `;
        }).join("")}
      </div>
    `;
  } else if (ui.view === "table") {
    bodyHtml = `
      <div class="mf-table-wrap">
        <table class="mf-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Requirement</th>
              <th>Priority</th>
              <th>Status</th>
              <th>Before → After</th>
              <th>Round</th>
            </tr>
          </thead>
          <tbody>
            ${filtered
              .map(
                (r) => `
                <tr style="cursor:pointer;" data-fb-open-req="${esc(r.id)}">
                  <td class="mf-mono" style="font-weight:700;color:var(--mf-royal-600);">${esc(r.id)}</td>
                  <td>
                    <div style="font-weight:600;color:var(--mf-ink-strong);">${esc(r.title)}</div>
                    <div style="font-size:11.5px;color:var(--mf-ink-muted);">${esc(r.criteria)}</div>
                  </td>
                  <td><span class="mf-status-pill ${priorityPillClass(r.priority)}">${esc(r.priority)}</span></td>
                  <td><span class="mf-status-pill ${reqPillClass(r.status)}">${reqStatusLabel(r.status)}</span></td>
                  <td style="font-size:12px;">${esc(r.latestBeforeVsAfter || "—")}</td>
                  <td class="mf-mono">R${r.latestRound || 0}</td>
                </tr>
              `
              )
              .join("")}
          </tbody>
        </table>
      </div>
    `;
  } else if (ui.view === "gates") {
    // Build verification progress trajectory from history rounds
    const maxRound = Math.max(1, ...reqs.map((r) => r.latestRound || 0));
    const trajPoints = [];
    for (let round = 1; round <= maxRound; round++) {
      let passCount = 0;
      for (const r of reqs) {
        const upTo = (r.history || []).filter((h: any) => h.round <= round).at(-1);
        if (upTo?.status === "PASS") passCount++;
      }
      trajPoints.push({
        label: `Round ${round}`,
        value: reqs.length ? Math.round((passCount / reqs.length) * 100) : 0,
      });
    }

    bodyHtml = `
      <div class="mf-card">
        <div class="mf-section-head">
          <div>
            <h3 class="mf-section-title">Mechanical 6-Gate Adherence Audit (G1–G6)</h3>
            <p class="mf-section-sub">Every gate is evaluated deterministically from verified ledger evidence.</p>
          </div>
          <span class="mf-status-pill ${ev.passed ? "mf-pill-success" : "mf-pill-warning"}">
            ${ev.gatesPassed}/${ev.totalGates} Gates Passed
          </span>
        </div>
        <div class="mf-card-grid-3">
          ${(ev.gates || [])
            .map(
              (g: any) => `
              <div class="mf-card-subtle">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                  <strong style="font-size:13px;color:var(--mf-ink-strong);">${esc(g.id)} · ${esc(g.name)}</strong>
                  <span class="mf-status-pill ${g.passed ? "mf-pill-success" : "mf-pill-danger"}">${g.passed ? "PASS" : "OPEN"}</span>
                </div>
                <div style="font-size:12px;color:var(--mf-ink-secondary);line-height:1.45;">${esc(g.detail)}</div>
              </div>
            `
            )
            .join("")}
        </div>
      </div>

      <div class="mf-card-grid-2">
        <div class="mf-card">
          <h3 class="mf-section-title">Verification Pass Rate Trajectory (%)</h3>
          ${renderLineChartSvg(trajPoints, "%")}
        </div>
        <div class="mf-card">
          <h3 class="mf-section-title">Regression &amp; UI-Drift Checks (G5–G6)</h3>
          ${
            (ledger.regressions || []).length === 0
              ? `<div class="mf-kpi-sub">No regression checks recorded yet.</div>`
              : `<div style="display:flex;flex-direction:column;gap:8px;">
                  ${ledger.regressions
                    .map(
                      (reg: any) => `
                      <div class="mf-card-subtle" style="padding:10px 12px;">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                          <strong style="font-size:12.5px;">${esc(reg.area)}</strong>
                          <span class="mf-status-pill ${reg.status === "PASS" ? "mf-pill-success" : "mf-pill-danger"}">${esc(reg.kind)} · ${esc(reg.status)}</span>
                        </div>
                        <div style="font-size:12px;color:var(--mf-ink-secondary);">${esc(reg.evidence)}</div>
                      </div>
                    `
                    )
                    .join("")}
                </div>`
          }
        </div>
      </div>
    `;
  } else {
    // Verified Sign-Off markdown report
    const auditBtn = guardedBtn("fb-audit-thread", guard, "Run 6-Gate Audit in Thread →", {
      busyText: "Sending…",
      sentText: "Sent to Thread",
      sendsPrompt: true,
    });
    bodyHtml = `
      <div class="mf-card">
        <div class="mf-section-head">
          <div>
            <h3 class="mf-section-title">PM Benchmark Sign-Off Report</h3>
            <p class="mf-section-sub">Copyable Markdown verification ledger for PR descriptions or release sign-off.</p>
          </div>
          <div class="mf-action-grid">
            <button type="button" class="mf-btn mf-btn-frosted" id="btn-fb-copy-md">Copy Markdown</button>
            ${
              canMessage
                ? `<button type="button" class="mf-btn mf-btn-primary ${auditBtn.extraCls}" id="btn-fb-audit-thread" ${auditBtn.attrs}>${auditBtn.html}</button>`
                : ""
            }
          </div>
        </div>
        <pre class="mf-code-block">${esc(fb.markdown || "No report generated yet.")}</pre>
      </div>
    `;
  }

  const fbHeroTone = ev.passed
    ? "success"
    : ledger.alignment?.status === "pending-user"
      ? "warning"
      : "royal";
  const fbHeroBadge = ev.passed
    ? "Completed · All 6 Gates Passed ✓"
    : ledger.alignment?.status === "pending-user"
      ? "Waiting On Your Approval"
      : `In Progress · ${ev.passedReqs} of ${ev.totalReqs} Verified`;
  const fbHeroBadgeCls =
    fbHeroTone === "success" ? "mf-pill-success" : fbHeroTone === "warning" ? "mf-pill-warning" : "mf-pill-royal";
  const fbHeroHeadline = ev.passed
    ? `All ${ev.totalReqs} Requirement${ev.totalReqs === 1 ? "" : "s"} Built & Live-Verified`
    : ledger.alignment?.status === "pending-user"
      ? "Action Needed: Approve Scope & UI Alignment Below"
      : `${ev.passedReqs} of ${ev.totalReqs} Requirements Verified · ${Math.max(0, ev.totalReqs - ev.passedReqs)} Remaining`;
  const fbHeroSub = ev.passed
    ? "Every clause passed live runtime verification with zero UI/output drift or broken regressions. Proceed to your next tool or commit your changes in your terminal."
    : ledger.alignment?.status === "pending-user"
      ? "Review Gemini's alignment questions directly below and click 'Approve & Continue Thread' so implementation can begin."
      : ev.blockers?.length
        ? `Current focus: ${ev.blockers[0]}. Click any requirement card below to inspect live Before/After proof or add a note.`
        : "Gemini is implementing and live-verifying each requirement. Click any card to view proof or send feedback.";

  const fbActionNowTitle = ev.passed
    ? nextToolId
      ? `All 6 gates passed — click "Proceed to ${nextToolId === "optimizer" ? "2. Optimizer" : "3. Error Checker"} →" below`
      : "All 6 gates passed — ready to review & commit in your terminal"
    : ledger.alignment?.status === "pending-user"
      ? 'Review Gemini\'s alignment options below & click "Approve & Continue Thread →"'
      : "Nothing required right now — or click any card below to inspect proof / send a note";
  const fbActionNowText = ev.passed
    ? nextToolId
      ? "Every requirement is verified live with zero regressions. Click the green handoff button below to pass touched files straight into the next stage."
      : "Every requirement is live-verified with zero UI/output drift. Inspect the Sign-Off tab or commit your changes in your terminal when ready."
    : ledger.alignment?.status === "pending-user"
      ? "Gemini paused at Gate G2 to confirm UI and scope choices before editing files. Add any notes and click Approve so implementation starts immediately."
      : `Gemini has verified ${ev.passedReqs} of ${ev.totalReqs} requirements (${Math.max(0, ev.totalReqs - ev.passedReqs)} remaining). Click any Kanban card to see live Before/After proof or ask Gemini to prioritize it.`;

  const hasBaseline = Boolean(ledger.baseline?.ui || ledger.baseline?.functionality);
  const alignDone = ledger.alignment?.status === "approved";
  const fbPhases = [
    { label: "1. Baseline", state: hasBaseline ? "done" : "active" },
    { label: "2. Align Scope", state: alignDone ? "done" : hasBaseline ? "active" : "pending" },
    { label: "3. Build & Live-Verify", state: ev.passed ? "done" : alignDone ? "active" : "pending" },
    { label: "4. 6-Gate Sign-Off", state: ev.passed ? "done" : "pending" },
  ];

  return `
    <div class="mf-status-hero mf-status-hero--${fbHeroTone}">
      <div class="mf-section-head">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="mf-status-pill ${fbHeroBadgeCls}">${esc(fbHeroBadge)}</span>
          <span class="mf-status-pill">${esc(ledger.title)}</span>
        </div>
        <span class="mf-status-pill">${ev.gatesPassed}/${ev.totalGates} Quality Gates Passed</span>
      </div>
      <div class="mf-mini-stepper">
        ${fbPhases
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
        <h2 class="mf-hero-headline">${esc(fbHeroHeadline)}</h2>
        <p class="mf-hero-subtext">${esc(fbHeroSub)}</p>
      </div>
      <div class="mf-action-now-box mf-action-now-box--${fbHeroTone}">
        <div class="mf-action-now-label">What You Should Do Right Now</div>
        <div class="mf-action-now-title">${esc(fbActionNowTitle)}</div>
        <div class="mf-action-now-text">${esc(fbActionNowText)}</div>
      </div>
      <div class="mf-progress-track"><div class="mf-progress-fill mf-progress-fill-success" style="width:${ev.completionPct}%;"></div></div>
    </div>

    ${handoffBanner}
    ${alignBanner}

    <div class="mf-kpi-grid">
      <div class="mf-card">
        <div class="mf-kpi-label">Active Contract</div>
        <div class="mf-kpi-value" style="font-size:16px;line-height:1.3;">${esc(ledger.title)}</div>
        <div class="mf-kpi-sub">${esc(ledger.target)}</div>
      </div>
      <div class="mf-card">
        <div class="mf-kpi-label">Requirements Verified</div>
        <div class="mf-kpi-value">${ev.passedReqs} / ${ev.totalReqs}</div>
        <div class="mf-progress-track"><div class="mf-progress-fill mf-progress-fill-success" style="width:${ev.completionPct}%;"></div></div>
      </div>
      <div class="mf-card">
        <div class="mf-kpi-label">Verification Gates</div>
        <div class="mf-kpi-value">${ev.gatesPassed} / ${ev.totalGates}</div>
        <div class="mf-kpi-sub">${ev.passed ? "All 6 gates passed ✓" : `${ev.blockers.length} remaining check(s)`}</div>
      </div>
      <div class="mf-card">
        <div class="mf-kpi-label">Files Touched</div>
        <div class="mf-kpi-value">${fb.touchedFiles?.length || 0}</div>
        <div class="mf-kpi-sub">${fb.touchedFiles?.length ? "Shared with Optimizer & Error Checker" : "Tracked automatically as edits land"}</div>
      </div>
    </div>

    <div class="mf-section-head">
      <div class="mf-pill-track" data-soft-refract="true" data-radius="9999" data-blur="16" data-disp="6">
        <button type="button" class="mf-pill-item" data-fb-view="board" data-active="${ui.view === "board"}">Kanban Board</button>
        <button type="button" class="mf-pill-item" data-fb-view="table" data-active="${ui.view === "table"}">Table</button>
        <button type="button" class="mf-pill-item" data-fb-view="gates" data-active="${ui.view === "gates"}">Gates (G1–G6)</button>
        <button type="button" class="mf-pill-item" data-fb-view="verified" data-active="${ui.view === "verified"}">Sign-Off Report</button>
      </div>
      ${
        fb.contracts?.length > 1
          ? `
          <select class="mf-select mf-select-compact" id="fb-contract-switch" style="max-width:260px;">
            ${fb.contracts
              .map(
                (c: any) =>
                  `<option value="${esc(c.id)}" ${c.id === fb.activeContractId ? "selected" : ""}>${esc(c.title)} (${c.passedReqs}/${c.totalReqs})</option>`
              )
              .join("")}
          </select>
        `
          : ""
      }
    </div>

    ${bodyHtml}
  `;
}

export function renderFbRequirementDrawer(
  payload: SuitePayload,
  ui: FbUiState,
  screenshotCache: Map<string, string>,
  canMessage: boolean,
  guard: ActionGuardState = EMPTY_GUARD
): string {
  if (!ui.drawerReqId || !payload.featureBuilder?.ledger) return "";
  const req = (payload.featureBuilder.ledger.requirements || []).find((r: any) => r.id === ui.drawerReqId);
  if (!req) return "";

  const beforePath = req.beforeScreenshots?.[0] || payload.featureBuilder.ledger.baseline?.screenshots?.[0] || "";
  const afterPath = req.afterScreenshots?.at(-1) || "";
  const beforeUri = beforePath ? screenshotCache.get(beforePath) : "";
  const afterUri = afterPath ? screenshotCache.get(afterPath) : "";

  let tabContent = "";
  if (ui.drawerTab === "thread") {
    tabContent = `
      <div class="mf-card-subtle">
        <div class="mf-kpi-label">Verbatim User Request</div>
        <div style="font-size:13px;color:var(--mf-ink-strong);line-height:1.5;">"${esc(req.quote)}"</div>
        <div class="mf-kpi-label" style="margin-top:6px;">Pass Criteria</div>
        <div style="font-size:12.5px;color:var(--mf-ink-primary);">${esc(req.criteria)}</div>
        ${
          req.touchedFiles?.length
            ? `<div class="mf-chip-list" style="margin-top:6px;">${req.touchedFiles.map((f: string) => `<span class="mf-chip mf-mono">${esc(f)}</span>`).join("")}</div>`
            : ""
        }
      </div>

      <div style="display:flex;flex-direction:column;gap:8px;">
        <div class="mf-kpi-label">Thread Chat &amp; PM Notes (${(req.notes || []).length})</div>
        <div class="mf-thread-list">
          ${
            (req.notes || []).length === 0
              ? `<div class="mf-kpi-sub">No thread notes yet — send an instruction below to steer the agent on ${esc(req.id)}.</div>`
              : req.notes
                  .map(
                    (n: any) => `
                    <div class="mf-thread-msg ${n.author === "user" ? "mf-thread-msg-user" : ""}">
                      <div style="display:flex;justify-content:space-between;font-size:11px;font-weight:700;color:var(--mf-ink-muted);margin-bottom:4px;">
                        <span>${esc(n.author.toUpperCase())}</span>
                        <span>${esc(fmtTime(n.createdAt))}</span>
                      </div>
                      <div>${esc(n.text)}</div>
                    </div>
                  `
                  )
                  .join("")
          }
        </div>
        <div class="mf-input-row">
          <input type="text" class="mf-input mf-input-compact" id="fb-drawer-note-input" placeholder="Send note or change request for ${esc(req.id)}…" value="${esc(ui.composerDraft)}" />
          ${(() => {
            const noteBtn = guardedBtn(`fb-send-note:${req.id}`, guard, canMessage ? "Send to Thread →" : "Save Note", {
              busyText: "Sending…",
              sentText: "Sent",
              sendsPrompt: canMessage,
            });
            return `<button type="button" class="mf-btn mf-btn-primary ${noteBtn.extraCls}" id="btn-fb-send-note" data-req-id="${esc(req.id)}" ${noteBtn.attrs}>${noteBtn.html}</button>`;
          })()}
        </div>
      </div>
    `;
  } else if (ui.drawerTab === "diff") {
    tabContent = `
      <div class="mf-card-subtle">
        <div class="mf-kpi-label">Before → After Summary</div>
        <div style="font-size:13px;font-weight:600;color:var(--mf-ink-strong);">${esc(req.latestBeforeVsAfter || "No visual delta recorded yet.")}</div>
        <div style="font-size:12px;color:var(--mf-ink-secondary);">${esc(req.latestEvidence || "Awaiting live runtime verification.")}</div>
      </div>

      <div class="mf-card-grid-2">
        <div class="mf-card-subtle">
          <div class="mf-kpi-label">BEFORE (${beforePath ? esc(shortFile(beforePath)) : "none"})</div>
          ${
            beforeUri
              ? `<img src="${beforeUri}" alt="Before" style="width:100%;border-radius:var(--mf-r-control);border:1px solid var(--mf-border-hairline);" />`
              : `<div class="mf-kpi-sub">${beforePath ? "Loading screenshot…" : "No BEFORE screenshot attached."}</div>`
          }
        </div>
        <div class="mf-card-subtle">
          <div class="mf-kpi-label">AFTER (${afterPath ? esc(shortFile(afterPath)) : "none"})</div>
          ${
            afterUri
              ? `<img src="${afterUri}" alt="After" style="width:100%;border-radius:var(--mf-r-control);border:1px solid var(--mf-border-hairline);" />`
              : `<div class="mf-kpi-sub">${afterPath ? "Loading screenshot…" : "No AFTER screenshot recorded yet."}</div>`
          }
        </div>
      </div>
    `;
  } else {
    tabContent = `
      <div style="display:flex;flex-direction:column;gap:10px;">
        ${
          (req.history || []).length === 0
            ? `<div class="mf-kpi-sub">No verification rounds recorded yet.</div>`
            : [...req.history]
                .reverse()
                .map(
                  (h: any) => `
                  <div class="mf-card-subtle">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                      <strong style="font-size:13px;">Round ${h.round}</strong>
                      <span class="mf-status-pill ${reqPillClass(h.status)}">${esc(h.status)}</span>
                    </div>
                    <div style="font-size:12.5px;color:var(--mf-ink-primary);line-height:1.45;">${esc(h.evidence)}</div>
                    ${h.beforeVsAfter ? `<div style="font-size:11.5px;font-weight:600;color:var(--mf-success);">${esc(h.beforeVsAfter)}</div>` : ""}
                  </div>
                `
                )
                .join("")
        }
      </div>
    `;
  }

  return `
    <div class="mf-backdrop" id="fb-drawer-backdrop">
      <div class="mf-drawer" role="dialog" aria-label="${esc(req.id)} Details">
        <div class="mf-drawer-head">
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="mf-mono" style="font-weight:700;color:var(--mf-royal-600);">${esc(req.id)}</span>
              <span class="mf-status-pill ${reqPillClass(req.status)}">${reqStatusLabel(req.status)}</span>
              <span class="mf-status-pill ${priorityPillClass(req.priority)}">${esc(req.priority)}</span>
            </div>
            <h3 class="mf-section-title" style="margin-top:6px;">${esc(req.title)}</h3>
          </div>
          <button type="button" class="mf-icon-btn" id="btn-fb-close-drawer" aria-label="Close drawer">✕</button>
        </div>

        <div class="mf-drawer-body">
          <div class="mf-pill-track">
            <button type="button" class="mf-pill-item" data-fb-dtab="thread" data-active="${ui.drawerTab === "thread"}">Spec &amp; Thread</button>
            <button type="button" class="mf-pill-item" data-fb-dtab="diff" data-active="${ui.drawerTab === "diff"}">Before / After Diff</button>
            <button type="button" class="mf-pill-item" data-fb-dtab="history" data-active="${ui.drawerTab === "history"}">History (${(req.history || []).length})</button>
          </div>

          ${tabContent}

          ${
            canMessage
              ? (() => {
                  const workBtn = guardedBtn(`fb-work-thread:${req.id}`, guard, `Work on ${esc(req.id)} in Thread →`, {
                    busyText: "Sending…",
                    sentText: "Sent to Thread",
                    sendsPrompt: true,
                  });
                  return `
              <div class="mf-card-footer" style="margin-top:auto;">
                <button type="button" class="mf-btn mf-btn-frosted ${workBtn.extraCls}" id="btn-fb-work-thread" data-req-id="${esc(req.id)}" ${workBtn.attrs}>
                  ${workBtn.html}
                </button>
              </div>
            `;
                })()
              : ""
          }
        </div>
      </div>
    </div>
  `;
}

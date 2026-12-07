import type { EcView, SuitePayload } from "../types";
import { type ActionGuardState, EMPTY_GUARD, esc, fmtElapsed, getPlatformToolCopy, guardedBtn, renderLaunchingCard, safeHex } from "../ui-helpers";

export interface EcUiState {
  view: EcView;
  pillarFilter: string;
  statusFilter: string;
  search: string;
  drawerCauseId: string | null;
  drawerTabIndex: number;
  compareSplit: number;
  pixelZoom: boolean;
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
  lastSentNote = ""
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
    const alreadyLaunched =
      (wf.confirmed && wf.tools.errorChecker && wf.activeStage === "error-checker") ||
      (payload.activity?.active && payload.activity.tool === "error-checker");

    if (alreadyLaunched) {
      return renderLaunchingCard({
        toolBadge: "3. Error Checker",
        title: `Starting ${payload.project.platformLabel || platform} Error Checker on ${payload.project.projectName || "your project"}…`,
        projectName: payload.project.projectName || "Project",
        platformLabel: payload.project.platformLabel || platform,
        scopeLabel: `${scopeLabel} · ${wf.errorCheckerMode}`,
        detail: copy.ecEmptyDesc,
        elapsed: fmtElapsed(payload.activity?.startedAt || wf.confirmedAt),
        canMessage,
        resendBtnId: "btn-ec-start-qa",
        copyBtnId: "btn-copy-launch-prompt",
        guard,
        lastSentNote,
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

  const verdict = s.status.exit_status !== "RUNNING" ? s.status.exit_status.replace(/_/g, " ") : s.status.gate_status;
  const verdictCls =
    verdict === "PASS" || verdict === "CLEAN"
      ? "mf-pill-success"
      : verdict === "FAIL" || verdict === "OSCILLATION"
        ? "mf-pill-danger"
        : "mf-pill-warning";

  const openTotal =
    (k.issues_open_by_rank?.r1 || 0) +
    (k.issues_open_by_rank?.r2 || 0) +
    (k.issues_open_by_rank?.r3 || 0) +
    (k.issues_open_by_rank?.r4 || 0);

  let subHtml = "";

  if (ui.view === "checklist") {
    subHtml = `
      <div class="mf-card-subtle">
        <div class="mf-section-head">
          <div class="mf-input-row" style="max-width:680px;flex:1;">
            <input type="text" class="mf-input mf-input-compact" id="ec-search" placeholder="Filter issues by ID, title, or finding…" value="${esc(ui.search)}" />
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
          <span class="mf-status-pill">${filteredIssues.length} of ${issues.length} issues</span>
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:12px;">
        ${
          filteredIssues.length === 0
            ? `<div class="mf-card-subtle"><span class="mf-kpi-sub">No issues match the current filters.</span></div>`
            : filteredIssues
                .map((iss) => {
                  const st = pmStatusPill(iss.pm_status);
                  const firstFinding = iss.findings?.[0];
                  const firstUiDev = firstFinding?.ui_deviations?.[0];
                  const expHex = firstUiDev ? safeHex(firstUiDev.expected) : null;
                  const actHex = firstUiDev ? safeHex(firstUiDev.actual) : null;

                  return `
                    <div class="mf-issue-card ${iss.pm_status === "verified_fixed" ? "mf-issue-card-fixed" : ""}">
                      <div class="mf-section-head">
                        <div style="display:flex;align-items:flex-start;gap:10px;min-width:0;">
                          <span class="mf-check-glyph ${st.glyphCls}">${st.glyph}</span>
                          <div style="min-width:0;">
                            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                              <span class="mf-mono" style="font-weight:700;color:var(--mf-royal-600);">${esc(iss.cause)}</span>
                              <span class="mf-status-pill ${st.cls}">${st.label}</span>
                              <span class="mf-status-pill">${esc(PILLAR_LABELS[iss.pillar] || iss.pillar)}</span>
                              <span class="mf-status-pill">Rank ${iss.rank}</span>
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
            <h3 class="mf-section-title">Round-by-Round Protected Baseline Matrix</h3>
            <p class="mf-section-sub">Guarantees every working feature, real-world clip, UI rule, and state spec stays green across fixes.</p>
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
                  ? `<tr><td colspan="${3 + roundCols.length}" style="color:var(--mf-ink-muted);">No matrix entries recorded yet.</td></tr>`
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
  } else if (ui.view === "ledger") {
    const feed: any[] = [...(s.ledger_feed || [])].reverse();
    subHtml = `
      <div class="mf-card">
        <div class="mf-section-head">
          <div>
            <h3 class="mf-section-title">SHA-256 Append-Only Evidence Ledger</h3>
            <p class="mf-section-sub">Every check, blind reading, patch attempt, and verifier verdict is cryptographically hash-chained.</p>
          </div>
          <span class="mf-status-pill ${s.integrity.ok ? "mf-pill-success" : "mf-pill-danger"}">
            ${s.integrity.ok ? `Chain Verified ✓ (${feed.length} entries)` : `Integrity Alert (${s.integrity.integrity_lines.length})`}
          </span>
        </div>

        <div class="mf-table-wrap">
          <table class="mf-table">
            <thead>
              <tr>
                <th>Seq</th>
                <th>Round</th>
                <th>Type</th>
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
  } else {
    // Owner Inbox
    const inbox: any[] = s.owner_inbox || [];
    subHtml = `
      <div class="mf-card">
        <div class="mf-section-head">
          <div>
            <h3 class="mf-section-title">Owner Decisions Inbox (${inbox.length})</h3>
            <p class="mf-section-sub">Inferred UI rules, code-only checks, disputes, or parked fixes awaiting your ruling.</p>
          </div>
        </div>

        ${
          inbox.length === 0
            ? `<div class="mf-card-subtle"><span class="mf-kpi-sub">Zero items waiting on owner decisions.</span></div>`
            : `<div style="display:flex;flex-direction:column;gap:12px;">
                ${inbox
                  .map(
                    (item, idx) => `
                    <div class="mf-card-subtle">
                      <div class="mf-section-head">
                        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                          <span class="mf-status-pill mf-pill-warning">${esc(item.kind || "decision")}</span>
                          <strong style="font-size:13.5px;color:var(--mf-ink-strong);">${esc(item.title || item.id)}</strong>
                        </div>
                      </div>
                      <div style="font-size:12.5px;color:var(--mf-ink-secondary);line-height:1.45;">${esc(item.detail || item.question || "")}</div>
                      <div class="mf-action-grid">
                        ${
                          item.copy_confirm
                            ? (() => {
                                const k = `ec-decide:${idx}:confirm`;
                                const b = guardedBtn(k, guard, "Confirm Rule / Row →", {
                                  busyText: "Sending…",
                                  sentText: "Ruling Sent",
                                  sendsPrompt: canMessage,
                                });
                                return `<button type="button" class="mf-btn mf-btn-primary ${b.extraCls}" data-ec-decide-cmd="${esc(item.copy_confirm)}" data-ec-decide-key="${esc(k)}" ${b.attrs}>${b.html}</button>`;
                              })()
                            : ""
                        }
                        ${
                          item.copy_spot
                            ? (() => {
                                const k = `ec-decide:${idx}:spot`;
                                const b = guardedBtn(k, guard, "Spot-Check Only", {
                                  busyText: "Sending…",
                                  sentText: "Ruling Sent",
                                  sendsPrompt: canMessage,
                                });
                                return `<button type="button" class="mf-btn mf-btn-frosted ${b.extraCls}" data-ec-decide-cmd="${esc(item.copy_spot)}" data-ec-decide-key="${esc(k)}" ${b.attrs}>${b.html}</button>`;
                              })()
                            : ""
                        }
                        ${
                          item.copy_waive
                            ? (() => {
                                const k = `ec-decide:${idx}:waive`;
                                const b = guardedBtn(k, guard, "Approve Waiver", {
                                  busyText: "Sending…",
                                  sentText: "Waiver Sent",
                                  sendsPrompt: canMessage,
                                });
                                return `<button type="button" class="mf-btn mf-btn-frosted ${b.extraCls}" data-ec-decide-cmd="${esc(item.copy_waive)}" data-ec-decide-key="${esc(k)}" ${b.attrs}>${b.html}</button>`;
                              })()
                            : ""
                        }
                      </div>
                    </div>
                  `
                  )
                  .join("")}
              </div>`
        }
      </div>
    `;
  }

  return `
    <div class="mf-kpi-grid">
      <div class="mf-card">
        <div class="mf-kpi-label">QA Scope &amp; Verdict</div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="mf-status-pill ${verdictCls}">${esc(verdict)}</span>
          <span class="mf-status-pill mf-pill-royal">R${s.status.round}/${s.status.max_rounds}</span>
        </div>
        <div class="mf-kpi-sub">${esc(scopeLabel)} · ${esc(s.meta.app)}</div>
      </div>

      <div class="mf-card">
        <div class="mf-kpi-label">Checked Off</div>
        <div class="mf-kpi-value" style="color:var(--mf-success);">${k.issues_checked_off} / ${Math.max(0, k.issues_total - k.issues_dismissed)}</div>
        <div class="mf-progress-track"><div class="mf-progress-fill mf-progress-fill-success" style="width:${k.completion_pct || 0}%;"></div></div>
      </div>

      <div class="mf-card">
        <div class="mf-kpi-label">Open / Parked</div>
        <div class="mf-kpi-value">${openTotal}${k.issues_parked ? ` <span style="font-size:13px;color:var(--mf-warning);">+${k.issues_parked} parked</span>` : ""}</div>
        <div class="mf-kpi-sub">${k.rollbacks_total || 0} rollback(s) caught · Checker: ${esc(s.status.verifier?.verdict || "pending")}</div>
      </div>

      <div class="mf-card">
        <div class="mf-kpi-label">Protected Baseline</div>
        <div class="mf-kpi-value">${k.protected_intact} / ${k.protected_total}</div>
        <div class="mf-kpi-sub">${k.protected_broken > 0 ? `${k.protected_broken} newly broken` : "0 newly broken regressions"}</div>
      </div>
    </div>

    <div class="mf-card-subtle">
      <div style="font-size:12.5px;color:var(--mf-ink-primary);line-height:1.45;">
        <strong>Honest Gate Summary:</strong> ${esc(s.status.honest_summary)}
      </div>
    </div>

    <div class="mf-section-head">
      <div class="mf-pill-track" data-soft-refract="true" data-radius="9999" data-blur="16" data-disp="6">
        <button type="button" class="mf-pill-item" data-ec-view="checklist" data-active="${ui.view === "checklist"}">Issues (${issues.length})</button>
        <button type="button" class="mf-pill-item" data-ec-view="matrix" data-active="${ui.view === "matrix"}">Baseline Matrix</button>
        <button type="button" class="mf-pill-item" data-ec-view="ledger" data-active="${ui.view === "ledger"}">Live Ledger (${(s.ledger_feed || []).length})</button>
        <button type="button" class="mf-pill-item" data-ec-view="inbox" data-active="${ui.view === "inbox"}">Owner Inbox (${k.owner_inbox_count || 0})</button>
      </div>
    </div>

    ${subHtml}
  `;
}

export function renderEcEvidenceDrawer(
  payload: SuitePayload,
  ui: EcUiState,
  mediaCache: Map<string, any>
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
      <div style="display:flex;flex-direction:column;gap:10px;">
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
                  <div class="mf-card" style="padding:10px 12px;">
                    <div class="mf-kpi-label">Expected</div>
                    <div style="display:flex;align-items:center;gap:8px;">
                      ${expHex ? `<span class="mf-swatch" style="background:${expHex};"></span>` : ""}
                      <span class="mf-mono" style="font-weight:700;">${esc(dv.expected)}</span>
                    </div>
                  </div>
                  <div class="mf-card" style="padding:10px 12px;border-color:rgba(185,28,28,0.34);">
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

    if (!loaded) {
      bodyHtml = `<div class="mf-card-subtle"><span class="mf-kpi-sub">Loading ${esc(item.label)} via capability token…</span></div>`;
    } else if (item.kind === "before-after" && loaded.dataUri && pairLoaded?.dataUri) {
      bodyHtml = `
        <div style="display:flex;flex-direction:column;gap:10px;">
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
        <div style="display:flex;flex-direction:column;gap:10px;">
          <div class="mf-section-head">
            <span style="font-size:12px;font-weight:600;">${esc(item.label)}</span>
            <button type="button" class="mf-btn mf-btn-frosted" id="btn-ec-pixel-zoom">
              ${ui.pixelZoom ? "Fit Width" : "1:1 Crisp Pixels"}
            </button>
          </div>
          <div style="overflow:auto;border:1px solid var(--mf-border-hairline);border-radius:var(--mf-r-control);padding:6px;background:var(--mf-alabaster-50);">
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
      bodyHtml = `
        <div class="mf-card-subtle">
          <div style="font-size:12.5px;font-weight:600;">${esc(item.label)} (${esc(loaded.mime)}, ${loaded.totalBytes} bytes)</div>
          ${
            item.anomalies?.length
              ? `<div class="mf-chip-list">${item.anomalies.map((a: any) => `<span class="mf-status-pill mf-pill-danger">${esc(a.type)} @ ${Number(a.peak_sec || 0).toFixed(2)}s</span>`).join("")}</div>`
              : ""
          }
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

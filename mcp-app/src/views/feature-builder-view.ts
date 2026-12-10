import type {
  FbCodebaseFact,
  FbRefinementBranch,
  FbRefinementHistoryEntry,
  FbRefinementMode,
  FbRefinementState,
  FbView,
  SuitePayload,
} from "../types";
import {
  type ActionGuardState,
  EMPTY_GUARD,
  esc,
  fmtElapsed,
  fmtTime,
  guardedBtn,
  ICONS,
  renderDictateButton,
  renderLaunchingCard,
  renderLineChartSvg,
  renderLiveProgressBar,
  shortFile,
} from "../ui-helpers";

export interface FbUiState {
  view: FbView;
  search: string;
  priority: string;
  openOnly: boolean;
  drawerReqId: string | null;
  drawerTab: "thread" | "diff" | "history";
  composerDraft: string;
  alignFeedbackDraft: string;
  refineChoice: "yes" | "no";
  refineMode: FbRefinementMode;
  refineBriefDraft: string;
  refineBriefDirty: boolean;
  refineSelectedOptions: Record<string, string[]>;
  refineCustomDrafts: Record<string, string>;
  refineSpecNotesDraft: string;
  refineSpecNotesDirty: boolean;
  refineFactsOpen: boolean;
  refineHistoryOpen: boolean;
  refineEditingFactId: string | null;
  refineFactDrafts: Record<string, string>;
  initializedRefineScopeKey: string;
}

const KANBAN_COLS = [
  { key: "backlog", title: "Upcoming", statuses: ["PENDING"] },
  { key: "active", title: "Working Now", statuses: ["IN_PROGRESS", "IN_REVIEW"] },
  { key: "needs-fix", title: "Needs Fix", statuses: ["FAIL", "PARTIAL"] },
  { key: "verified", title: "Completed", statuses: ["PASS"] },
];

const DEFAULT_REFINEMENT: FbRefinementState = {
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
};

function getRefinementState(payload: SuitePayload): FbRefinementState {
  const raw = payload.featureBuilder?.refinement;
  if (!raw || typeof raw !== "object") return DEFAULT_REFINEMENT;
  return {
    ...DEFAULT_REFINEMENT,
    ...raw,
    branches: Array.isArray(raw.branches) ? raw.branches : [],
    codebaseFacts: Array.isArray(raw.codebaseFacts) ? raw.codebaseFacts : [],
    history: Array.isArray(raw.history) ? raw.history : [],
  };
}

function reqPillClass(status: string): string {
  if (status === "PASS") return "mf-pill-success";
  if (status === "FAIL") return "mf-pill-danger";
  if (status === "PARTIAL") return "mf-pill-warning";
  if (status === "IN_PROGRESS" || status === "IN_REVIEW") return "mf-pill-royal";
  return "mf-pm-pill-upcoming";
}

function reqStatusLabel(status: string, round?: number): string {
  const roundSuffix = round && round > 0 ? ` · R${round}` : "";
  switch (status) {
    case "IN_PROGRESS":
      return round && round > 0 ? `Working${roundSuffix}` : "Working now";
    case "IN_REVIEW":
      return `In Review${roundSuffix}`;
    case "PASS":
      return "Completed ✓";
    case "FAIL":
      return `Needs Fix${roundSuffix}`;
    case "PARTIAL":
      return `Partial${roundSuffix}`;
    default:
      return "Upcoming";
  }
}

function priorityPillClass(p: string): string {
  if (p === "critical") return "mf-pill-danger";
  if (p === "high") return "mf-pill-warning";
  if (p === "medium") return "mf-pill-royal";
  return "";
}

function renderTaskStatusIcon(status: string, size: "md" | "sm" = "md"): string {
  const sizeCls = size === "sm" ? " mf-task-status-icon--sm" : "";
  if (status === "PASS") {
    return `
      <span class="mf-task-status-icon mf-task-status-icon--done${sizeCls}" role="img" aria-label="Completed" title="Completed &amp; Verified">
        <svg width="${size === "sm" ? 12 : 14}" height="${size === "sm" ? 12 : 14}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="3.2 8.4 6.5 11.7 12.8 4.6" />
        </svg>
      </span>
    `;
  }
  if (status === "IN_PROGRESS" || status === "IN_REVIEW") {
    return `
      <span class="mf-task-status-icon mf-task-status-icon--working${sizeCls}" role="img" aria-label="Working on this task now" title="Working on this task now">
        <span class="mf-task-status-spinner" aria-hidden="true"></span>
      </span>
    `;
  }
  if (status === "FAIL" || status === "PARTIAL") {
    const partialCls = status === "PARTIAL" ? " mf-task-status-icon--partial" : "";
    return `
      <span class="mf-task-status-icon mf-task-status-icon--attention${partialCls}${sizeCls}" role="img" aria-label="Needs fix" title="${status === "PARTIAL" ? "Partially complete — needs attention" : "Needs fix"}">
        <svg width="${size === "sm" ? 12 : 14}" height="${size === "sm" ? 12 : 14}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <line x1="8" y1="3.8" x2="8" y2="8.8" />
          <circle cx="8" cy="11.8" r="0.95" fill="currentColor" stroke="none" />
        </svg>
      </span>
    `;
  }
  return `
    <span class="mf-task-status-icon mf-task-status-icon--upcoming${sizeCls}" role="img" aria-label="Upcoming" title="Upcoming — not started yet"></span>
  `;
}

function renderTaskRowClass(status: string): string {
  if (status === "PASS") return "mf-pm-row mf-pm-row--done";
  if (status === "IN_PROGRESS" || status === "IN_REVIEW") return "mf-pm-row mf-pm-row--working";
  if (status === "FAIL" || status === "PARTIAL") return "mf-pm-row mf-pm-row--attention";
  return "mf-pm-row mf-pm-row--upcoming";
}

function renderRefinementAccordions(
  ref: FbRefinementState,
  ui: FbUiState,
  guard: ActionGuardState
): string {
  const facts: FbCodebaseFact[] = ref.codebaseFacts || [];
  const history: FbRefinementHistoryEntry[] = ref.history || [];

  const factsHtml =
    facts.length === 0
      ? `<div class="mf-kpi-sub">Codebase facts discovered by Gemini will appear here with file citations so you can verify or correct any assumption.</div>`
      : `
        <div class="mf-refine-fact-list">
          ${facts
            .map((f) => {
              const isEditing = ui.refineEditingFactId === f.id;
              const draftVal =
                ui.refineFactDrafts[f.id] !== undefined
                  ? ui.refineFactDrafts[f.id]
                  : f.overriddenByUser || f.fact;
              const saveFactBtn = guardedBtn(`fb-override-fact:${f.id}`, guard, "Save Correction", {
                busyText: "Saving…",
                sentText: "Saved ✓",
              });
              return `
                <div class="mf-refine-fact-row ${f.overriddenByUser ? "mf-refine-fact-row--overridden" : ""}">
                  <div class="mf-refine-fact-main">
                    <div class="mf-refine-fact-head">
                      ${
                        f.overriddenByUser
                          ? `<span class="mf-status-pill mf-pill-warning">Corrected by You</span>`
                          : `<span class="mf-status-pill mf-pill-royal">Auto-Discovered</span>`
                      }
                      ${f.source ? `<span class="mf-chip mf-mono mf-refine-source-chip">${esc(f.source)}</span>` : ""}
                    </div>
                    ${
                      f.overriddenByUser
                        ? `
                          <div class="mf-refine-fact-text">${esc(f.overriddenByUser)}</div>
                          <div class="mf-refine-fact-orig">Original scan: ${esc(f.fact)}</div>
                        `
                        : `<div class="mf-refine-fact-text">${esc(f.fact)}</div>`
                    }
                    ${
                      isEditing
                        ? `
                          <div class="mf-refine-fact-editor">
                            <input
                              type="text"
                              class="mf-input mf-input-compact"
                              data-fb-fact-input="${esc(f.id)}"
                              placeholder="Enter the accurate codebase behavior or constraint…"
                              value="${esc(draftVal)}"
                            />
                            <div class="mf-refine-fact-editor-actions">
                              <button type="button" class="mf-btn mf-btn-primary mf-btn-compact ${saveFactBtn.extraCls}" data-fb-override-fact="${esc(f.id)}" ${saveFactBtn.attrs}>
                                ${saveFactBtn.html}
                              </button>
                              <button type="button" class="mf-btn mf-btn-frosted mf-btn-compact" data-fb-cancel-fact="${esc(f.id)}">
                                Cancel
                              </button>
                            </div>
                          </div>
                        `
                        : ""
                    }
                  </div>
                  ${
                    !isEditing
                      ? `<button type="button" class="mf-btn mf-btn-frosted mf-btn-compact" data-fb-edit-fact="${esc(f.id)}">Correct</button>`
                      : ""
                  }
                </div>
              `;
            })
            .join("")}
        </div>
      `;

  const historyHtml =
    history.length === 0
      ? `<div class="mf-kpi-sub">Your answered refinement questions will be logged here as locked decisions.</div>`
      : `
        <div class="mf-refine-history-list">
          ${history
            .map(
              (h, idx) => `
              <div class="mf-refine-history-row">
                <div class="mf-refine-history-head">
                  <span class="mf-status-pill mf-pill-success">Q${idx + 1} ✓</span>
                  ${h.branchTitle ? `<span class="mf-chip">${esc(h.branchTitle)}</span>` : ""}
                  ${h.answeredAt ? `<span class="mf-refine-history-time">${esc(fmtTime(h.answeredAt))}</span>` : ""}
                </div>
                <div class="mf-refine-history-q">${esc(h.question)}</div>
                <div class="mf-refine-history-a">
                  <strong>Locked Answer:</strong> ${esc(h.answerSummary || (h.selectedLabels || []).join(", ") || h.customAnswer || "—")}
                </div>
              </div>
            `
            )
            .join("")}
        </div>
      `;

  return `
    <div class="mf-refine-accordions">
      <details class="mf-research-accordion" id="details-fb-refine-facts" ${ui.refineFactsOpen ? "open" : ""}>
        <summary class="mf-research-summary">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;">
            <strong style="font-size:13px;color:var(--mf-ink-strong);">Auto-Discovered From Your Codebase (${facts.length})</strong>
            <span class="mf-status-pill">${facts.length > 0 ? "Verify or Correct" : "Scanning…"}</span>
          </div>
          <span class="mf-collapsible-cue">
            <span class="mf-collapsible-cue-closed">View ▾</span>
            <span class="mf-collapsible-cue-open">Hide ▴</span>
          </span>
        </summary>
        <div class="mf-research-body">
          ${factsHtml}
        </div>
      </details>

      <details class="mf-research-accordion" id="details-fb-refine-history" ${ui.refineHistoryOpen ? "open" : ""}>
        <summary class="mf-research-summary">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;">
            <strong style="font-size:13px;color:var(--mf-ink-strong);">Locked Decisions So Far (${history.length})</strong>
            <span class="mf-status-pill ${history.length > 0 ? "mf-pill-success" : ""}">${history.length} answered</span>
          </div>
          <span class="mf-collapsible-cue">
            <span class="mf-collapsible-cue-closed">View ▾</span>
            <span class="mf-collapsible-cue-open">Hide ▴</span>
          </span>
        </summary>
        <div class="mf-research-body">
          ${historyHtml}
        </div>
      </details>
    </div>
  `;
}

function renderRefinementScreen(
  payload: SuitePayload,
  ui: FbUiState,
  canMessage: boolean,
  guard: ActionGuardState
): string {
  const fb = payload.featureBuilder;
  const wf = payload.workflow;
  const ref = getRefinementState(payload);
  const status = ref.status || "idle";

  // ── STATE C · REFINED SPEC REVIEW ("spec-ready" or "approved") ───────────
  if ((status === "spec-ready" || status === "approved") && ref.spec) {
    const spec = ref.spec;
    const isApproved = status === "approved";
    const proposed = Array.isArray(spec.proposedRequirements) ? spec.proposedRequirements : [];
    const liveReqs: any[] = fb?.ledger?.requirements || [];
    const specNotesValue = ui.refineSpecNotesDirty ? ui.refineSpecNotesDraft : ref.userNotes || "";

    const reopenBtn = guardedBtn("fb-refine-reopen", guard, "Ask Follow-Up Question", {
      busyText: "Reopening…",
      sentText: "Sent to Thread",
      sendsPrompt: true,
    });
    const approveBtn = guardedBtn("fb-refine-approve", guard, "Approve Spec &amp; Start Building →", {
      busyText: "Approving &amp; Seeding Tasks…",
      sentText: "Approved &amp; Sent",
      sendsPrompt: true,
    });

    const stripLongParens = (txt: string, minLen = 22): string => {
      let out = "";
      let depth = 0;
      let buf = "";
      for (let i = 0; i < txt.length; i++) {
        const ch = txt[i];
        if (ch === "(") {
          if (depth === 0) buf = "(";
          else buf += ch;
          depth++;
        } else if (ch === ")" && depth > 0) {
          buf += ch;
          depth--;
          if (depth === 0) {
            if (buf.length < minLen) out += buf;
            buf = "";
          }
        } else if (depth > 0) {
          buf += ch;
        } else {
          out += ch;
        }
      }
      if (buf) out += buf;
      return out.replace(/\s+([,.;:])/g, "$1").replace(/\s{2,}/g, " ").trim();
    };

    const splitPlainBullets = (raw: string): string[] => {
      const text = String(raw || "").trim();
      if (!text) return [];
      const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
      const byNewline = text
        .split(/\r?\n+/)
        .map((s) => cap(s.replace(/^[-•*]\s+/, "").trim()))
        .filter(Boolean);
      if (byNewline.length > 1) return byNewline;
      if (text.length <= 155) return [cap(text)];
      // Break dense multi-clause goal paragraphs into clean scannable bullets
      const clauses = text
        .split(/(?:;\s+|\.\s+(?=[A-Z])|,\s+(?:then|and\s+(?:wire|connect|add|support|show|build|include|integrate|update))\s+)/i)
        .map((s) => cap(s.trim().replace(/[.;]+$/, "")))
        .filter((s) => s.length >= 12);
      return clauses.length > 1 ? clauses.slice(0, 5) : [cap(text)];
    };

    const formatReadableBulletHtml = (rawItem: string): string => {
      const clean = String(rawItem || "").trim().replace(/^[-•*]\s+/, "");
      if (!clean) return "";
      const leadMatch = clean.match(/^([A-Za-z0-9 &/+''"-]{2,42}):\s+(.+)$/);
      const renderSpan = (txt: string) => {
        const m = txt.match(/^([A-Za-z0-9 &/+''"-]{2,42}):\s+(.+)$/);
        if (m) return `<strong>${esc(m[1])}:</strong> ${esc(m[2])}`;
        return esc(txt);
      };
      if (clean.length <= 165) {
        return `<li class="mf-refine-spec-li">${renderSpan(clean)}</li>`;
      }
      // Trim verbose parenthetical implementation jargon (balanced for nested parens!) for the scannable surface
      const strippedParens = stripLongParens(clean, 22);
      const previewBase = strippedParens.length >= 40 && strippedParens.length < clean.length - 18 ? strippedParens : clean;
      const cutAt = previewBase.length > 155 ? previewBase.lastIndexOf(" ", 150) : -1;
      const shortText = cutAt > 70 ? `${previewBase.slice(0, cutAt).replace(/[,;:]+$/, "")}…` : previewBase;
      const showMore = shortText !== clean;
      return `
        <li class="mf-refine-spec-li">
          <span>${leadMatch && shortText.startsWith(`${leadMatch[1]}:`) ? renderSpan(shortText) : esc(shortText)}</span>
          ${
            showMore
              ? `<details class="mf-spec-more">
                  <summary>Full detail</summary>
                  <div class="mf-spec-more-body">${esc(clean)}</div>
                </details>`
              : ""
          }
        </li>
      `;
    };

    const renderBulletCard = (title: string, items: string[], emptyText: string, badge?: string) => `
      <div class="mf-card-subtle mf-refine-spec-box">
        <div class="mf-section-head">
          <div class="mf-kpi-label" style="margin:0;">${esc(title)}</div>
          ${badge ? `<span class="mf-status-pill">${esc(badge)}</span>` : ""}
        </div>
        ${
          Array.isArray(items) && items.length > 0
            ? `<ul class="mf-refine-spec-list">
                ${items.map((item) => formatReadableBulletHtml(item)).join("")}
              </ul>`
            : `<div class="mf-kpi-sub">${esc(emptyText)}</div>`
        }
      </div>
    `;

    const goalBullets = splitPlainBullets(spec.goal || ref.taskBrief || "No goal summary recorded.");
    const techNotes = Array.isArray(spec.technicalNotes) ? spec.technicalNotes.filter(Boolean) : [];

    return `
      <div class="mf-card mf-refine-spec-card" id="fb-refine-spec-card">
        <div class="mf-section-head" style="align-items:flex-start;">
          <div style="display:flex;flex-direction:column;gap:6px;min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="mf-status-pill mf-pill-royal">1. Refine · Plan Summary</span>
              <span class="mf-status-pill ${isApproved ? "mf-pill-success" : "mf-pill-warning"}">
                ${isApproved ? "✓ Approved &amp; Synced to Tasks" : "Ready to Approve"}
              </span>
              ${spec.compiledAt ? `<span class="mf-status-pill">Compiled ${esc(fmtTime(spec.compiledAt))}</span>` : ""}
            </div>
            <h2 class="mf-hero-headline">${esc(spec.title || "Refined Task Plan")}</h2>
            <p class="mf-section-sub" style="margin:0;">
              ${
                isApproved
                  ? "Approved — all tasks below are synced to 2. Tasks."
                  : "Quick plain-English summary of what Gemini will build. Approve below to seed 2. Tasks and start right away."
              }
            </p>
          </div>
        </div>

        <div class="mf-refine-goal-box">
          <div class="mf-kpi-label" style="margin-bottom:6px;">What You Get (Goal)</div>
          ${
            goalBullets.length > 1
              ? `<ul class="mf-refine-goal-bullets">
                  ${goalBullets.map((b) => `<li>${esc(b)}</li>`).join("")}
                </ul>`
              : `<div class="mf-refine-goal-text">${esc(goalBullets[0] || "No goal summary recorded.")}</div>`
          }
        </div>

        <div class="mf-card-grid-2">
          ${renderBulletCard("Key Decisions", spec.decisions || [], "No explicit decisions recorded.")}
          ${renderBulletCard("Edge Cases & Safety", spec.edgeCases || [], "Standard edge-case handling applies.")}
        </div>

        <div class="mf-card-grid-2">
          ${renderBulletCard("Out of Scope", spec.nonGoals || [], "No explicit non-goals listed.")}
          ${renderBulletCard("Must Not Break", spec.protectedAreas || [], "Existing UI layout and surrounding flows remain protected.", "Protected")}
        </div>

        ${
          techNotes.length > 0
            ? `
              <details class="mf-research-accordion" id="details-fb-spec-tech-notes">
                <summary class="mf-research-summary">
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <strong style="font-size:12.5px;color:var(--mf-ink-strong);">Technical Implementation Notes (for Gemini)</strong>
                    <span class="mf-status-pill">${techNotes.length} note${techNotes.length === 1 ? "" : "s"}</span>
                  </div>
                  <span class="mf-collapsible-cue">
                    <span class="mf-collapsible-cue-closed">View ▾</span>
                    <span class="mf-collapsible-cue-open">Hide ▴</span>
                  </span>
                </summary>
                <div class="mf-research-body">
                  <ul class="mf-refine-spec-list">
                    ${techNotes.map((n) => `<li class="mf-refine-spec-li">${esc(n)}</li>`).join("")}
                  </ul>
                </div>
              </details>
            `
            : ""
        }

        <div class="mf-refine-proposed-section">
          <div class="mf-section-head">
            <div>
              <h3 class="mf-section-title">Planned Build Steps (${proposed.length} Task${proposed.length === 1 ? "" : "s"})</h3>
              <p class="mf-section-sub" style="margin:2px 0 0 0;">
                ${
                  isApproved
                    ? "Synced to 2. Tasks — live progress updates automatically as Gemini builds and verifies each step."
                    : "Read-only preview — clicking Approve below creates these tasks in 2. Tasks and begins building."
                }
              </p>
            </div>
            <span class="mf-status-pill mf-pill-royal">${proposed.length} step${proposed.length === 1 ? "" : "s"}</span>
          </div>

          <div class="mf-refine-proposed-list">
            ${
              proposed.length === 0
                ? `<div class="mf-kpi-sub">No planned tasks compiled yet.</div>`
                : proposed
                    .map((item, idx) => {
                      const reqNum = `REQ-${String(idx + 1).padStart(2, "0")}`;
                      const liveMatch = isApproved
                        ? liveReqs.find(
                            (lr) =>
                              lr.id === reqNum ||
                              String(lr.title || "").trim().toLowerCase() === String(item.title || "").trim().toLowerCase()
                          )
                        : null;
                      const rawSummary = String(item.summary || item.criteria || "").trim();
                      const strippedSummary = stripLongParens(rawSummary, 22);
                      const summaryBase = strippedSummary.length >= 28 ? strippedSummary : rawSummary;
                      const cutAt = summaryBase.length > 118 ? summaryBase.lastIndexOf(" ", 114) : -1;
                      const oneLineSummary =
                        cutAt > 50 ? `${summaryBase.slice(0, cutAt).replace(/[,;:]+$/, "")}…` : summaryBase;
                      const hasExtraDetail =
                        Boolean(item.summary && item.criteria && item.criteria !== item.summary) ||
                        oneLineSummary !== rawSummary ||
                        Boolean(item.verify) ||
                        Boolean(item.touchedFiles?.length);
                      const leadingBadge =
                        isApproved && liveMatch
                          ? `<div class="mf-refine-proposed-icon">${renderTaskStatusIcon(liveMatch.status || "PENDING", "sm")}</div>`
                          : `<span class="mf-refine-step-num" aria-hidden="true">${idx + 1}</span>`;
                      return `
                        <div class="mf-refine-proposed-row">
                          ${leadingBadge}
                          <div class="mf-refine-proposed-body">
                            <div class="mf-refine-proposed-title-row">
                              <strong class="mf-refine-proposed-title">${esc(item.title)}</strong>
                            </div>
                            ${oneLineSummary ? `<div class="mf-refine-proposed-criteria">${esc(oneLineSummary)}</div>` : ""}
                            ${
                              hasExtraDetail
                                ? `<details class="mf-refine-task-details">
                                    <summary>Details</summary>
                                    <div class="mf-refine-task-details-body">
                                      ${item.criteria ? `<div><strong>Pass check:</strong> ${esc(item.criteria)}</div>` : ""}
                                      ${item.verify ? `<div><strong>Live check:</strong> ${esc(item.verify)}</div>` : ""}
                                      ${
                                        item.touchedFiles?.length
                                          ? `<div class="mf-chip-list" style="margin-top:4px;">${item.touchedFiles.slice(0, 6).map((f) => `<span class="mf-chip mf-mono">${esc(shortFile(f))}</span>`).join("")}</div>`
                                          : ""
                                      }
                                    </div>
                                  </details>`
                                : ""
                            }
                          </div>
                          <div class="mf-refine-proposed-meta">
                            <span class="mf-status-pill ${priorityPillClass(item.priority || "high")}">${esc(item.priority || "high")}</span>
                          </div>
                        </div>
                      `;
                    })
                    .join("")
            }
          </div>
        </div>

        ${
          !isApproved
            ? `
              <div class="mf-refine-notes-wrap">
                <div class="mf-field-label-row">
                  <label class="mf-label" for="fb-refine-spec-notes" style="margin-bottom:0;">
                    Final Notes or Tweaks <span style="font-weight:400;color:var(--mf-ink-muted);">(Optional — type or dictate)</span>
                  </label>
                  ${renderDictateButton("fb-refine-spec-notes", "Dictate")}
                </div>
                <input
                  type="text"
                  class="mf-input mf-input-compact"
                  id="fb-refine-spec-notes"
                  placeholder="Optional: add any final nuance or constraint before building starts…"
                  value="${esc(specNotesValue)}"
                />
              </div>
              <div class="mf-card-footer">
                <button type="button" class="mf-btn mf-btn-frosted ${reopenBtn.extraCls}" id="btn-fb-refine-reopen" ${reopenBtn.attrs}>
                  ${reopenBtn.html}
                </button>
                <button type="button" class="mf-btn mf-btn-primary ${approveBtn.extraCls}" id="btn-fb-refine-approve" ${approveBtn.attrs}>
                  ${approveBtn.html}
                </button>
              </div>
            `
            : `
              ${
                ref.userNotes
                  ? `<div class="mf-mode-hint"><strong>Your Approval Notes:</strong> ${esc(ref.userNotes)}</div>`
                  : ""
              }
              <div class="mf-card-footer">
                <button type="button" class="mf-btn mf-btn-frosted ${reopenBtn.extraCls}" id="btn-fb-refine-reopen" ${reopenBtn.attrs}>
                  ${reopenBtn.html}
                </button>
                <button type="button" class="mf-btn mf-btn-primary" data-fb-view="table">
                  Open 2. Tasks →
                </button>
              </div>
            `
        }
      </div>

      ${(ref.codebaseFacts.length > 0 || ref.history.length > 0) ? renderRefinementAccordions(ref, ui, guard) : ""}
    `;
  }

  // ── STATE B · ACTIVE IN-UI INTERVIEW ("interviewing") ────────────────────
  if (status === "interviewing") {
    const branches: FbRefinementBranch[] = ref.branches || [];
    const resolvedCount = branches.filter((b) => b.status === "resolved" || b.status === "skipped").length;
    const totalBranches = branches.length;
    const q = ref.pendingQuestion;
    const isWaiting = Boolean(ref.awaitingAgent || !q);

    const finishEarlyBtn = guardedBtn("fb-refine-finish-early", guard, "Enough Questions — Lock Spec Now →", {
      busyText: "Compiling Spec…",
      sentText: "Compiling Spec",
      sendsPrompt: true,
    });
    const refreshBtn = guardedBtn("refresh-launch", guard, `${ICONS.refresh} Refresh Now`, {
      busyText: "Refreshing…",
      sentText: "Refreshed",
    });

    const branchStripHtml =
      totalBranches > 0
        ? branches
            .map((b, idx) => {
              const stepCls =
                b.status === "resolved"
                  ? "mf-mini-step--done"
                  : b.status === "active"
                    ? "mf-mini-step--active"
                    : "";
              const glyph =
                b.status === "resolved" ? "✓ " : b.status === "active" ? "● " : b.status === "skipped" ? "— " : "○ ";
              return `
                ${idx > 0 ? `<span class="mf-journey-arrow" aria-hidden="true">→</span>` : ""}
                <span class="mf-mini-step ${stepCls}" title="${esc(b.summary || b.title)}">${glyph}${esc(b.title)}</span>
              `;
            })
            .join("")
        : `
            <span class="mf-mini-step mf-mini-step--active">● Codebase Pre-Scan</span>
            <span class="mf-journey-arrow" aria-hidden="true">→</span>
            <span class="mf-mini-step">○ Design Decisions</span>
            <span class="mf-journey-arrow" aria-hidden="true">→</span>
            <span class="mf-mini-step">○ Refined Spec</span>
          `;

    let questionAreaHtml = "";
    if (isWaiting) {
      questionAreaHtml = `
        <div class="mf-card mf-refine-wait-card">
          ${renderLiveProgressBar({
            label: ref.awaitingMessage || "Studying your codebase & preparing the next refinement question…",
            detail:
              "Gemini is reading your repo first so you never get asked anything already answered in code. The next question card will appear right here automatically.",
            indeterminate: true,
            elapsed: fmtElapsed(ref.updatedAt || ref.startedAt),
          })}
          <div class="mf-card-footer" style="border-top:none;padding-top:0;margin-top:0;">
            <span style="font-size:12px;color:var(--mf-ink-secondary);">
              ${
                canMessage
                  ? "Auto-refreshing every few seconds — no action needed while Gemini studies your code."
                  : "Opened outside an active thread — paste the refinement prompt into chat or click Refresh once Gemini replies."
              }
            </span>
            <button type="button" class="mf-btn mf-btn-frosted ${refreshBtn.extraCls}" id="btn-launch-refresh" ${refreshBtn.attrs}>
              ${refreshBtn.html}
            </button>
          </div>
        </div>
      `;
    } else if (q) {
      const selectedIds = ui.refineSelectedOptions[q.id] || [];
      const customDraft = ui.refineCustomDrafts[q.id] || "";
      const canSubmit = selectedIds.length > 0 || customDraft.trim().length > 0;
      const submitBtn = guardedBtn("fb-refine-submit-answer", guard, "Submit Answer →", {
        busyText: "Submitting…",
        sentText: "Answer Sent",
        sendsPrompt: true,
      });

      questionAreaHtml = `
        <div class="mf-card mf-refine-question-card" id="fb-refine-question-card">
          <div class="mf-section-head">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="mf-status-pill mf-pill-royal">Question #${ref.history.length + 1}</span>
              ${q.branchTitle ? `<span class="mf-status-pill">${esc(q.branchTitle)}</span>` : ""}
              <span class="mf-status-pill">${q.multiSelect ? "Select All That Apply" : "One Question at a Time"}</span>
            </div>
          </div>

          <h2 class="mf-refine-question-title">${esc(q.question)}</h2>

          ${
            q.whyItMatters
              ? `
                <div class="mf-refine-why-box">
                  <div class="mf-refine-why-label">Why this matters</div>
                  <div class="mf-refine-why-text">${esc(q.whyItMatters)}</div>
                </div>
              `
              : ""
          }

          <div class="mf-refine-options-grid" role="${q.multiSelect ? "group" : "radiogroup"}" aria-label="${esc(q.question)}">
            ${(q.options || [])
              .map((opt) => {
                const isSel = selectedIds.includes(opt.id);
                return `
                  <button
                    type="button"
                    class="mf-refine-option-card ${isSel ? "mf-refine-option-card--selected" : ""}"
                    data-fb-q-opt="${esc(opt.id)}"
                    data-question-id="${esc(q.id)}"
                    data-multi="${Boolean(q.multiSelect)}"
                    data-selected="${isSel}"
                    aria-pressed="${isSel}"
                  >
                    <span class="mf-refine-opt-control ${q.multiSelect ? "mf-refine-opt-control--check" : "mf-refine-opt-control--radio"}" aria-hidden="true">
                      ${
                        isSel
                          ? `<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="3.2 8.4 6.5 11.7 12.8 4.6" /></svg>`
                          : ""
                      }
                    </span>
                    <span class="mf-refine-opt-content">
                      <span class="mf-refine-opt-head">
                        <strong class="mf-refine-opt-label">${esc(opt.label)}</strong>
                        ${
                          isSel
                            ? `<span class="mf-status-pill mf-pill-success">✓ Selected</span>`
                            : opt.recommended
                              ? `<span class="mf-status-pill mf-pill-royal">✓ Recommended</span>`
                              : ""
                        }
                      </span>
                      ${opt.description ? `<span class="mf-refine-opt-desc">${esc(opt.description)}</span>` : ""}
                    </span>
                  </button>
                `;
              })
              .join("")}
          </div>

          <div class="mf-refine-custom-wrap">
            <div class="mf-field-label-row">
              <label class="mf-label" for="fb-refine-custom-answer" style="margin-bottom:0;">
                ${q.allowCustom !== false ? "Custom Answer or Nuance" : "Additional Notes"} <span style="font-weight:400;color:var(--mf-ink-muted);">(Optional — type or dictate your answer)</span>
              </label>
              ${renderDictateButton("fb-refine-custom-answer", "Dictate")}
            </div>
            <textarea
              class="mf-textarea mf-refine-custom-input"
              id="fb-refine-custom-answer"
              data-question-id="${esc(q.id)}"
              rows="2"
              placeholder="Or type / dictate your own answer, nuance, or constraint…"
            >${esc(customDraft)}</textarea>
          </div>

          <div class="mf-card-footer">
            <button
              type="button"
              class="mf-btn mf-btn-frosted ${finishEarlyBtn.extraCls}"
              data-fb-refine-finish-early="true"
              ${finishEarlyBtn.attrs}
            >
              ${finishEarlyBtn.html}
            </button>
            <button
              type="button"
              class="mf-btn mf-btn-primary ${submitBtn.extraCls}"
              id="btn-fb-refine-submit-answer"
              ${!canSubmit ? "disabled" : submitBtn.attrs}
            >
              ${submitBtn.html}
            </button>
          </div>
        </div>
      `;
    }

    return `
      <div class="mf-card mf-refine-progress-card" id="fb-refine-branch-header">
        <div class="mf-section-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="mf-status-pill mf-pill-royal">1. Refine · Grill Me+ Interview</span>
            <span class="mf-status-pill">${ref.mode === "deep" ? "Deep Grill" : "Quick Mode"}</span>
            <span class="mf-status-pill mf-pill-success">
              ${
                totalBranches > 0
                  ? `${resolvedCount} of ${totalBranches} branches resolved`
                  : `${ref.history.length} answered`
              }
            </span>
          </div>
          <button
            type="button"
            class="mf-btn mf-btn-frosted mf-btn-compact ${finishEarlyBtn.extraCls}"
            id="btn-fb-refine-finish-early"
            data-fb-refine-finish-early="true"
            ${finishEarlyBtn.attrs}
          >
            ${finishEarlyBtn.html}
          </button>
        </div>
        <div class="mf-mini-stepper mf-refine-branch-strip">
          ${branchStripHtml}
        </div>
      </div>

      ${questionAreaHtml}

      ${renderRefinementAccordions(ref, ui, guard)}
    `;
  }

  // ── STATE A · OUTSET DECISION ("idle" or "skipped" without spec) ─────────
  const briefValue = ui.refineBriefDirty ? ui.refineBriefDraft : ref.taskBrief || wf.taskBrief || "";
  const isYes = ui.refineChoice === "yes";
  const startBtn = guardedBtn(
    "fb-refine-start",
    guard,
    isYes ? "Start Refinement Interview →" : "Skip &amp; Start Building →",
    {
      busyText: isYes ? "Starting Interview…" : "Starting Build…",
      sentText: isYes ? "Interview Sent" : "Build Sent",
      sendsPrompt: true,
    }
  );

  return `
    <div class="mf-card mf-refine-card" id="fb-refine-outset-card">
      <div class="mf-section-head" style="align-items:flex-start;">
        <div style="display:flex;flex-direction:column;gap:6px;min-width:0;flex:1;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="mf-status-pill mf-pill-royal">1. Refine · Grill Me+</span>
            <span class="mf-status-pill">Codebase-Grounded Design Interview</span>
            ${status === "skipped" ? `<span class="mf-status-pill">Previously Skipped</span>` : ""}
          </div>
          <h2 class="mf-hero-headline">Refine Your Task Before Building?</h2>
          <p class="mf-section-sub" style="margin:0;">
            Before writing code, Gemini can study your codebase and ask one focused question at a time right here in this pane to nail down edge cases, UX details, and protected areas — or you can skip straight to building.
          </p>
        </div>
      </div>

      <div>
        <div class="mf-field-label-row">
          <label class="mf-label" for="fb-refine-brief" style="margin-bottom:0;">
            Task Brief <span style="font-weight:400;color:var(--mf-ink-muted);">(Pre-filled from setup — type or dictate edits before starting)</span>
          </label>
          ${renderDictateButton("fb-refine-brief", "Dictate")}
        </div>
        <textarea
          class="mf-textarea"
          id="fb-refine-brief"
          rows="3"
          placeholder="Describe what you want to build, change, or polish (or leave blank to use your chat prompt)…"
        >${esc(briefValue)}</textarea>
      </div>

      <div class="mf-refine-choice-grid">
        <div
          class="mf-refine-choice-card ${isYes ? "mf-refine-choice-card--selected" : ""}"
          role="button"
          tabindex="0"
          data-fb-refine-choice="yes"
          data-selected="${isYes}"
          aria-pressed="${isYes}"
        >
          <div class="mf-refine-choice-head">
            <strong class="mf-refine-choice-title">Yes — Ask Me Refinement Questions</strong>
            <span class="mf-status-pill ${isYes ? "mf-pill-success" : "mf-pill-royal"}">
              ${isYes ? "✓ Selected" : "Recommended"}
            </span>
          </div>
          <ul class="mf-refine-bullets">
            <li>Reads your codebase first — zero redundant questions</li>
            <li>Clickable recommended answers right inside this UI</li>
            <li>Live design-tree progress — stop &amp; build anytime</li>
            <li>Auto-seeds <strong>2. Tasks</strong> and clears Gate G3 with zero double-interview</li>
          </ul>
          <div class="mf-refine-mode-box">
            <span class="mf-refine-mode-label">Interview Depth</span>
            <div class="mf-pill-track" data-soft-refract="true" data-radius="9999" data-blur="14" data-disp="6">
              <button
                type="button"
                class="mf-pill-item"
                data-fb-refine-mode="quick"
                data-active="${ui.refineMode === "quick"}"
              >
                Quick (3–5 Questions)
              </button>
              <button
                type="button"
                class="mf-pill-item"
                data-fb-refine-mode="deep"
                data-active="${ui.refineMode === "deep"}"
              >
                Deep Grill (Full Design Tree)
              </button>
            </div>
          </div>
        </div>

        <div
          class="mf-refine-choice-card ${!isYes ? "mf-refine-choice-card--selected" : ""}"
          role="button"
          tabindex="0"
          data-fb-refine-choice="no"
          data-selected="${!isYes}"
          aria-pressed="${!isYes}"
        >
          <div class="mf-refine-choice-head">
            <strong class="mf-refine-choice-title">No — Skip Questions &amp; Start Building</strong>
            <span class="mf-status-pill ${!isYes ? "mf-pill-success" : ""}">
              ${!isYes ? "✓ Selected" : "Fast Start"}
            </span>
          </div>
          <p class="mf-refine-choice-desc">
            Jumps straight into Phase 1 Baseline, populates your <strong>2. Tasks</strong> PM to-do list, and runs the full 6-Gate Feature Builder workflow immediately.
          </p>
          <ul class="mf-refine-bullets">
            <li>Immediate pre-change baseline &amp; requirement breakdown</li>
            <li>Live green checks, active spinners &amp; upcoming task checkboxes</li>
            <li>Steer or inspect any requirement anytime in <strong>2. Tasks</strong></li>
          </ul>
        </div>
      </div>

      <div class="mf-card-footer">
        <div class="mf-action-grid">
          <button type="button" class="mf-btn mf-btn-frosted" data-nav-screen="setup-tools">
            ← Edit Tools / Scope
          </button>
          ${
            !fb?.hasContract
              ? `<button type="button" class="mf-btn mf-btn-frosted" id="btn-fb-new-contract">+ Create Contract</button>`
              : `<button type="button" class="mf-btn mf-btn-frosted" data-fb-view="table">Open 2. Tasks →</button>`
          }
        </div>
        <button type="button" class="mf-btn mf-btn-primary ${startBtn.extraCls}" id="btn-fb-refine-start" ${startBtn.attrs}>
          ${startBtn.html}
        </button>
      </div>
    </div>
  `;
}

function renderPmTasksView(reqs: any[], filtered: any[], ui: FbUiState): string {
  const doneCount = reqs.filter((r) => r.status === "PASS").length;
  const workingCount = reqs.filter((r) => r.status === "IN_PROGRESS" || r.status === "IN_REVIEW").length;
  const attentionCount = reqs.filter((r) => r.status === "FAIL" || r.status === "PARTIAL").length;
  const upcomingCount = Math.max(0, reqs.length - doneCount - workingCount - attentionCount);
  const pct = reqs.length > 0 ? Math.round((doneCount / reqs.length) * 100) : 0;

  return `
    <div class="mf-card-subtle mf-pm-toolbar-card">
      <div class="mf-pm-summary-head">
        <div class="mf-pm-summary-pills" aria-label="Task status summary">
          <span class="mf-pm-stat-chip mf-pm-stat-chip--done">
            <span class="mf-pm-stat-dot mf-pm-stat-dot--done" aria-hidden="true">✓</span>
            <span><strong>${doneCount}</strong> Completed</span>
          </span>
          <span class="mf-pm-stat-chip mf-pm-stat-chip--working">
            <span class="mf-pm-stat-dot mf-pm-stat-dot--working" aria-hidden="true"></span>
            <span><strong>${workingCount}</strong> Working Now</span>
          </span>
          <span class="mf-pm-stat-chip mf-pm-stat-chip--upcoming">
            <span class="mf-pm-stat-dot mf-pm-stat-dot--upcoming" aria-hidden="true"></span>
            <span><strong>${upcomingCount}</strong> Upcoming</span>
          </span>
          ${
            attentionCount > 0
              ? `<span class="mf-pm-stat-chip mf-pm-stat-chip--attention">
                  <span class="mf-pm-stat-dot mf-pm-stat-dot--attention" aria-hidden="true">!</span>
                  <span><strong>${attentionCount}</strong> Needs Fix</span>
                </span>`
              : ""
          }
        </div>
        <div class="mf-pm-summary-pct">
          <strong>${doneCount}</strong> of <strong>${reqs.length}</strong> done · ${pct}%
        </div>
      </div>

      <div class="mf-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Task completion progress">
        <div class="mf-progress-fill mf-progress-fill-success" style="width:${pct}%;"></div>
      </div>

      <div class="mf-section-head mf-pm-filter-bar">
        <div class="mf-input-row mf-pm-filter-inputs">
          <input
            type="text"
            class="mf-input mf-input-compact"
            id="fb-search"
            placeholder="Filter tasks by ID, title, or pass criteria…"
            value="${esc(ui.search)}"
          />
          <select class="mf-select mf-select-compact" id="fb-priority-filter" style="max-width:148px;">
            <option value="ALL" ${ui.priority === "ALL" ? "selected" : ""}>All Priorities</option>
            <option value="critical" ${ui.priority === "critical" ? "selected" : ""}>Critical</option>
            <option value="high" ${ui.priority === "high" ? "selected" : ""}>High</option>
            <option value="medium" ${ui.priority === "medium" ? "selected" : ""}>Medium</option>
            <option value="low" ${ui.priority === "low" ? "selected" : ""}>Low</option>
          </select>
        </div>
        <div class="mf-toolbar-group">
          <label class="mf-pm-open-toggle">
            <input type="checkbox" class="mf-checkbox" id="fb-open-only" ${ui.openOnly ? "checked" : ""} />
            <span>Open only</span>
          </label>
          <button type="button" class="mf-btn mf-btn-frosted" id="btn-fb-add-req">+ Add Task</button>
        </div>
      </div>
    </div>

    <div class="mf-table-wrap mf-pm-table-wrap">
      <table class="mf-table mf-pm-table">
        <thead>
          <tr>
            <th class="mf-pm-col-status">Status</th>
            <th>Task</th>
            <th>Category</th>
            <th>Priority</th>
            <th>Progress</th>
            <th class="mf-pm-col-action">Action</th>
          </tr>
        </thead>
        <tbody>
          ${
            filtered.length === 0
              ? `
                <tr class="mf-pm-empty-row">
                  <td colspan="6" style="text-align:center;padding:28px 16px;color:var(--mf-ink-muted);">
                    ${
                      reqs.length === 0
                        ? "No tasks added yet — approve your Refined Spec or click + Add Task above."
                        : "No tasks match your current search or filters."
                    }
                  </td>
                </tr>
              `
              : filtered
                  .map((r) => {
                    const filesCount = Array.isArray(r.touchedFiles) ? r.touchedFiles.length : 0;
                    const notesCount = Array.isArray(r.notes) ? r.notes.length : 0;
                    const isDone = r.status === "PASS";
                    return `
                      <tr class="${renderTaskRowClass(r.status)}" data-fb-open-req="${esc(r.id)}">
                        <td class="mf-pm-cell-status">
                          ${renderTaskStatusIcon(r.status)}
                        </td>
                        <td class="mf-pm-cell-task">
                          <div class="mf-pm-task-head">
                            <span class="mf-mono mf-pm-task-id">${esc(r.id)}</span>
                            <span class="mf-pm-task-title ${isDone ? "mf-pm-task-title--done" : ""}">${esc(r.title)}</span>
                          </div>
                          ${
                            r.criteria
                              ? `<div class="mf-pm-task-sub">${esc(r.criteria)}</div>`
                              : ""
                          }
                          ${
                            r.latestBeforeVsAfter || filesCount > 0 || notesCount > 0
                              ? `
                                <div class="mf-pm-task-meta">
                                  ${
                                    r.latestBeforeVsAfter
                                      ? `<span class="mf-pm-delta-tag">${esc(r.latestBeforeVsAfter)}</span>`
                                      : ""
                                  }
                                  ${
                                    filesCount > 0
                                      ? `<span class="mf-pm-meta-chip">${filesCount} file${filesCount === 1 ? "" : "s"}</span>`
                                      : ""
                                  }
                                  ${
                                    notesCount > 0
                                      ? `<span class="mf-pm-meta-chip">💬 ${notesCount} note${notesCount === 1 ? "" : "s"}</span>`
                                      : ""
                                  }
                                </div>
                              `
                              : ""
                          }
                        </td>
                        <td class="mf-pm-cell-cat">
                          <span class="mf-chip mf-pm-cat-chip">${esc(r.category || "Feature")}</span>
                        </td>
                        <td class="mf-pm-cell-prio">
                          <span class="mf-status-pill ${priorityPillClass(r.priority || "medium")}">${esc(r.priority || "medium")}</span>
                        </td>
                        <td class="mf-pm-cell-progress">
                          <span class="mf-status-pill ${reqPillClass(r.status)}">${esc(reqStatusLabel(r.status, r.latestRound))}</span>
                        </td>
                        <td class="mf-pm-cell-action">
                          <button type="button" class="mf-btn mf-btn-frosted mf-btn-compact mf-pm-inspect-btn" data-fb-open-req="${esc(r.id)}">
                            Inspect →
                          </button>
                        </td>
                      </tr>
                    `;
                  })
                  .join("")
          }
        </tbody>
      </table>
    </div>
  `;
}

export function renderFeatureBuilderWorkspace(
  payload: SuitePayload,
  ui: FbUiState,
  canMessage: boolean,
  guard: ActionGuardState = EMPTY_GUARD,
  lastSentNote = "",
  launchSync: { autoSyncing?: boolean; refreshMisses?: number } = {}
): string {
  const fb = payload.featureBuilder;
  const wf = payload.workflow;
  const ref = getRefinementState(payload);
  const refStatus = ref.status || "idle";

  if (!fb?.hasContract || !fb.ledger || !fb.evaluation) {
    const showRefinePreContract =
      ui.view === "refine" ||
      refStatus === "idle" ||
      refStatus === "interviewing" ||
      refStatus === "spec-ready";

    if (showRefinePreContract) {
      return `
        <div class="mf-section-head">
          <div class="mf-pill-track" data-soft-refract="true" data-radius="9999" data-blur="16" data-disp="6">
            <button type="button" class="mf-pill-item" data-fb-view="refine" data-active="true">1. Refine</button>
            <button type="button" class="mf-pill-item" data-fb-view="table" data-active="false">2. Tasks</button>
          </div>
          <span class="mf-status-pill ${refStatus === "interviewing" ? "mf-pill-royal" : refStatus === "spec-ready" ? "mf-pill-warning" : ""}">
            ${
              refStatus === "interviewing"
                ? "Interview In Progress"
                : refStatus === "spec-ready"
                  ? "Spec Ready for Approval"
                  : "Phase 0 · Task Refinement"
            }
          </span>
        </div>
        ${renderRefinementScreen(payload, ui, canMessage, guard)}
      `;
    }

    const actForFb = payload.activity?.active && payload.activity.tool === "feature-builder" ? payload.activity : null;
    const doneForFb = payload.lastCompletedActivity?.tool === "feature-builder" ? payload.lastCompletedActivity : null;
    const alreadyLaunched =
      (wf.confirmed && wf.tools.featureBuilder && wf.activeStage === "feature-builder") ||
      Boolean(actForFb) ||
      Boolean(doneForFb);
    if (alreadyLaunched) {
      const refTs = Date.parse(actForFb?.updatedAt || actForFb?.startedAt || wf.confirmedAt || "");
      const isStale = !actForFb && !doneForFb && !Number.isNaN(refTs) && Date.now() - refTs > 10 * 60 * 1000;
      return `
        <div class="mf-section-head">
          <div class="mf-pill-track" data-soft-refract="true" data-radius="9999" data-blur="16" data-disp="6">
            <button type="button" class="mf-pill-item" data-fb-view="refine" data-active="false">1. Refine</button>
            <button type="button" class="mf-pill-item" data-fb-view="table" data-active="true">2. Tasks</button>
          </div>
        </div>
        ${renderLaunchingCard({
          toolBadge: "1. Feature Builder",
          title: actForFb?.title || `Turning your prompt into a verified task list…`,
          projectName: payload.project.projectName || "Project",
          platformLabel: payload.project.platformLabel || payload.project.platform,
          scopeLabel: "Building Task List",
          detail:
            actForFb?.detail ||
            "Gemini is reading your prompt and codebase, capturing a pre-change baseline, and turning your request into clear tasks in 2. Tasks automatically.",
          elapsed: fmtElapsed(actForFb?.startedAt || doneForFb?.completedAt || wf.confirmedAt),
          canMessage,
          resendBtnId: "btn-fb-start-thread",
          copyBtnId: "btn-copy-launch-prompt",
          guard,
          lastSentNote,
          stale: isStale,
          percent: typeof actForFb?.percent === "number" ? actForFb.percent : null,
          step: actForFb?.step || "Breaking your prompt into clear, verifiable tasks…",
          etaText: actForFb?.etaText,
          steps:
            Array.isArray(actForFb?.steps) && actForFb.steps.length > 0
              ? actForFb.steps
              : [
                  { label: "Read prompt & codebase context", status: "done" },
                  { label: "Turn prompt into atomic task list", status: "active" },
                  { label: "Populate 2. Tasks & start building", status: "pending" },
                ],
          completedBrief: doneForFb,
          autoSyncing: launchSync.autoSyncing,
          refreshMisses: launchSync.refreshMisses,
        })}
      `;
    }

    const startBtn = guardedBtn("btn-fb-start-thread", guard, "Start Feature Builder in Thread →", {
      busyText: "Starting…",
      sentText: "Sent to Thread",
      sendsPrompt: true,
    });
    const demoBtn = guardedBtn("load-demo", guard, "Load Kestrel Studio Demo", { busyText: "Loading Demo…" });
    return `
      <div class="mf-section-head">
        <div class="mf-pill-track" data-soft-refract="true" data-radius="9999" data-blur="16" data-disp="6">
          <button type="button" class="mf-pill-item" data-fb-view="refine" data-active="false">1. Refine</button>
          <button type="button" class="mf-pill-item" data-fb-view="table" data-active="true">2. Tasks</button>
        </div>
      </div>
      <div class="mf-card" style="text-align:center;align-items:center;padding:36px 24px;">
        <span class="mf-status-pill mf-pill-royal">1. Feature Builder</span>
        <h3 class="mf-section-title" style="font-size:18px;">Ready to Build &amp; Verify Your Feature</h3>
        <p class="mf-section-sub" style="max-width:540px;">
          Feature Builder turns every clause of your request into atomic tasks with live status indicators, captures a pre-change baseline, and proves 100% completion across 6 mechanical gates (G1–G6).
        </p>
        <div class="mf-mini-stepper" style="justify-content:center;margin:4px 0;">
          <span class="mf-mini-step">1. Refine Task</span>
          <span class="mf-journey-arrow">→</span>
          <span class="mf-mini-step">2. Capture Baseline</span>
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
          <button type="button" class="mf-btn mf-btn-frosted" data-fb-view="refine">Open 1. Refine</button>
          <button type="button" class="mf-btn mf-btn-frosted" id="btn-fb-new-contract">+ Create Contract</button>
          <button type="button" class="mf-btn mf-btn-frosted ${demoBtn.extraCls}" id="btn-load-suite-demo" ${demoBtn.attrs}>${demoBtn.html}</button>
        </div>
      </div>
    `;
  }

  const ledger = fb.ledger;
  const ev = fb.evaluation;
  const isDemoProj = payload.project.sourceType === "demo";
  const wfStartTs = Date.parse(wf.confirmedAt || "");
  const fbLedgerTs = Date.parse(ledger.updatedAt || ledger.createdAt || "");
  const actForFb = payload.activity?.active && payload.activity.tool === "feature-builder" ? payload.activity : null;
  const isPreviousFbContract = Boolean(
    !isDemoProj &&
      !actForFb &&
      (!wf.confirmed ||
        (wf.stageStatus?.["feature-builder"] !== "done" &&
          !Number.isNaN(wfStartTs) &&
          !Number.isNaN(fbLedgerTs) &&
          fbLedgerTs < wfStartTs - 5000))
  );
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
    ? guardedBtn(
        `handoff:${nextToolId}`,
        guard,
        `Proceed to ${
          nextToolId === "optimizer"
            ? "2. Optimizer"
            : nextToolId === "security-audit"
              ? "4. Security Audit"
              : "3. Error Checker"
        } →`,
        {
          busyText: "Handing off…",
          sentText: "Sent to Thread",
          sendsPrompt: true,
        }
      )
    : null;
  const handoffBanner =
    ev.passed && !isPreviousFbContract && wf.confirmed && nextToolId && handoffBtn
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

  // Alignment Gate G2/G3 Banner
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
  if (ui.view === "refine") {
    bodyHtml = renderRefinementScreen(payload, ui, canMessage, guard);
  } else if (ui.view === "table") {
    bodyHtml = renderPmTasksView(reqs, filtered, ui);
  } else if (ui.view === "board") {
    bodyHtml = `
      <div class="mf-card-subtle">
        <div class="mf-section-head">
          <div class="mf-input-row" style="max-width:460px;">
            <input type="text" class="mf-input mf-input-compact" id="fb-search" placeholder="Filter tasks by ID, title, or quote…" value="${esc(ui.search)}" />
            <select class="mf-select mf-select-compact" id="fb-priority-filter" style="max-width:140px;">
              <option value="ALL" ${ui.priority === "ALL" ? "selected" : ""}>All Priorities</option>
              <option value="critical" ${ui.priority === "critical" ? "selected" : ""}>Critical</option>
              <option value="high" ${ui.priority === "high" ? "selected" : ""}>High</option>
              <option value="medium" ${ui.priority === "medium" ? "selected" : ""}>Medium</option>
              <option value="low" ${ui.priority === "low" ? "selected" : ""}>Low</option>
            </select>
          </div>
          <div class="mf-toolbar-group">
            <label class="mf-pm-open-toggle">
              <input type="checkbox" class="mf-checkbox" id="fb-open-only" ${ui.openOnly ? "checked" : ""} /> Open only
            </label>
            <button type="button" class="mf-btn mf-btn-frosted" id="btn-fb-add-req">+ Add Task</button>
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
                        <div class="mf-kanban-card ${r.status === "IN_PROGRESS" || r.status === "IN_REVIEW" ? "mf-kanban-card--working" : ""}" data-fb-open-req="${esc(r.id)}">
                          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                            <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                              ${renderTaskStatusIcon(r.status, "sm")}
                              <span class="mf-mono" style="font-weight:700;color:var(--mf-royal-600);">${esc(r.id)}</span>
                            </div>
                            <span class="mf-status-pill ${priorityPillClass(r.priority)}" style="height:20px;font-size:10px;">${esc(r.priority)}</span>
                          </div>
                          <div style="font-size:13px;font-weight:600;color:var(--mf-ink-strong);line-height:1.35;">${esc(r.title)}</div>
                          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                            <span class="mf-chip" style="padding:2px 7px;font-size:10.5px;">${esc(r.category)}</span>
                            <span class="mf-status-pill ${reqPillClass(r.status)}" style="height:20px;font-size:10.5px;">${esc(reqStatusLabel(r.status, r.latestRound))}</span>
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
  } else if (ui.view === "gates") {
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

  const fbHeroTone = isPreviousFbContract
    ? "neutral"
    : ev.passed
      ? "success"
      : ledger.alignment?.status === "pending-user"
        ? "warning"
        : "royal";
  const fbHeroBadge = isPreviousFbContract
    ? "Previous Contract · Reference Only"
    : ev.passed
      ? "Completed · All 6 Gates Passed ✓"
      : ledger.alignment?.status === "pending-user"
        ? "Waiting On Your Approval"
        : `In Progress · ${ev.passedReqs} of ${ev.totalReqs} Verified`;
  const fbHeroBadgeCls =
    fbHeroTone === "success"
      ? "mf-pill-success"
      : fbHeroTone === "warning"
        ? "mf-pill-warning"
        : fbHeroTone === "royal"
          ? "mf-pill-royal"
          : "";
  const fbHeroHeadline = isPreviousFbContract
    ? `Previous Feature Contract: ${ledger.title}`
    : ev.passed
      ? `All ${ev.totalReqs} Task${ev.totalReqs === 1 ? "" : "s"} Built & Live-Verified`
      : ledger.alignment?.status === "pending-user"
        ? "Action Needed: Approve Scope & UI Alignment Below"
        : `${ev.passedReqs} of ${ev.totalReqs} Tasks Verified · ${Math.max(0, ev.totalReqs - ev.passedReqs)} Remaining`;
  const fbHeroSub = isPreviousFbContract
    ? "This contract is from an earlier session on disk. Open 1. Refine or finish Setup to start a fresh feature build."
    : ev.passed
      ? "Every task passed live runtime verification with zero UI/output drift or broken regressions. Proceed to your next tool or commit your changes in your terminal."
      : ledger.alignment?.status === "pending-user"
        ? "Review Gemini's alignment questions directly below and click 'Approve & Continue Thread' so implementation can begin."
        : ev.blockers?.length
          ? `Current focus: ${ev.blockers[0]}. Click any task below to inspect live Before/After proof or add a note.`
          : "Gemini is implementing and live-verifying each task. Watch the green checks and live spinners update in 2. Tasks below.";

  const nextToolLabel =
    nextToolId === "optimizer"
      ? "2. Optimizer"
      : nextToolId === "security-audit"
        ? "4. Security Audit"
        : "3. Error Checker";
  const fbActionNowTitle = isPreviousFbContract
    ? wf.confirmed
      ? 'Open "1. Refine" below to start a new feature contract for this run'
      : "Finish Setup (Project & Tools) to start a fresh Feature Builder run"
    : ev.passed
      ? nextToolId
        ? `All 6 gates passed — click "Proceed to ${nextToolLabel} →" below`
        : "All 6 gates passed — ready to review & commit in your terminal"
      : ledger.alignment?.status === "pending-user"
        ? 'Review Gemini\'s alignment options below & click "Approve & Continue Thread →"'
        : "Nothing required right now — or click any task below to inspect proof / send a note";
  const fbActionNowText = isPreviousFbContract
    ? "Older verified tasks below are shown read-only for reference so you can review prior work without confusing it with a new build."
    : ev.passed
      ? nextToolId
        ? "Every requirement is verified live with zero regressions. Click the green handoff button below to pass touched files straight into the next stage."
        : "Every requirement is live-verified with zero UI/output drift. Inspect the 5. Sign-Off tab or commit your changes in your terminal when ready."
      : ledger.alignment?.status === "pending-user"
        ? "Gemini paused at Gate G2 to confirm UI and scope choices before editing files. Add any notes and click Approve so implementation starts immediately."
        : `Gemini has verified ${ev.passedReqs} of ${ev.totalReqs} tasks (${Math.max(0, ev.totalReqs - ev.passedReqs)} remaining). Click any row in 2. Tasks to see live Before/After proof or ask Gemini to prioritize it.`;

  const hasBaseline = Boolean(ledger.baseline?.ui || ledger.baseline?.functionality);
  const alignDone = ledger.alignment?.status === "approved";
  const refineDone = refStatus === "approved" || refStatus === "skipped" || Boolean(ledger.id);
  const fbPhases = isPreviousFbContract
    ? [
        { label: "1. Refine", state: "pending" },
        { label: "2. Baseline", state: "pending" },
        { label: "3. Align Scope", state: "pending" },
        { label: "4. Build & Verify", state: "pending" },
        { label: "5. 6-Gate Sign-Off", state: "pending" },
      ]
    : (() => {
        const s1 = refStatus === "interviewing" || refStatus === "spec-ready" ? "active" : refineDone ? "done" : "active";
        const s2 = s1 !== "done" ? "pending" : hasBaseline ? "done" : "active";
        const s3 = s2 !== "done" ? "pending" : alignDone ? "done" : "active";
        const s4 = s3 !== "done" ? "pending" : ev.passed ? "done" : "active";
        const s5 = s4 !== "done" ? "pending" : ev.passed ? "done" : "active";
        return [
          { label: "1. Refine", state: s1 },
          { label: "2. Baseline", state: s2 },
          { label: "3. Align Scope", state: s3 },
          { label: "4. Build & Verify", state: s4 },
          { label: "5. 6-Gate Sign-Off", state: s5 },
        ];
      })();
  const fbBarFillCls = isPreviousFbContract
    ? ""
    : ev.passed
      ? "mf-progress-fill-success"
      : ev.completionPct >= 100
        ? "mf-progress-fill--warning"
        : "mf-progress-fill-success";

  const buildingTaskListNow = Boolean(
    isPreviousFbContract &&
      wf.confirmed &&
      wf.tools.featureBuilder &&
      (actForFb || refStatus === "skipped" || (refStatus === "approved" && reqs.length === 0))
  );
  const taskListProgressBanner = buildingTaskListNow
    ? `
      <div class="mf-card mf-fb-taskgen-card" id="fb-turning-prompt-card">
        ${renderLiveProgressBar({
          label: actForFb?.title || "Turning your prompt into a verified task list…",
          detail:
            actForFb?.detail ||
            "Gemini is reading your prompt and codebase to create fresh tasks in 2. Tasks. The older contract below is shown for reference only until the new tasks appear.",
          percent: typeof actForFb?.percent === "number" ? actForFb.percent : null,
          indeterminate: typeof actForFb?.percent !== "number",
          elapsed: fmtElapsed(actForFb?.startedAt || wf.confirmedAt),
        })}
      </div>
    `
    : "";

  return `
    ${taskListProgressBanner}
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
      ${
        isPreviousFbContract
          ? ""
          : `<div class="mf-progress-track"><div class="mf-progress-fill ${fbBarFillCls}" style="width:${ev.completionPct}%;"></div></div>`
      }
    </div>

    ${handoffBanner}
    ${alignBanner}

    <div class="mf-kpi-grid">
      <div class="mf-card">
        <div class="mf-kpi-label">${isPreviousFbContract ? "Previous Contract" : "Active Contract"}</div>
        <div class="mf-kpi-value" style="font-size:16px;line-height:1.3;">${esc(ledger.title)}</div>
        <div class="mf-kpi-sub">${esc(ledger.target)}</div>
      </div>
      <div class="mf-card">
        <div class="mf-kpi-label">Tasks Verified</div>
        <div class="mf-kpi-value">${ev.passedReqs} / ${ev.totalReqs}</div>
        ${
          isPreviousFbContract
            ? `<div class="mf-kpi-sub">From earlier session (reference only)</div>`
            : `<div class="mf-progress-track"><div class="mf-progress-fill ${fbBarFillCls}" style="width:${ev.completionPct}%;"></div></div>`
        }
      </div>
      <div class="mf-card">
        <div class="mf-kpi-label">Verification Gates</div>
        <div class="mf-kpi-value">${ev.gatesPassed} / ${ev.totalGates}</div>
        <div class="mf-kpi-sub">${(() => {
          if (ev.passed) return `All ${ev.totalGates} gates passed ✓`;
          const failedGates = Math.max(0, (ev.totalGates || 6) - (ev.gatesPassed || 0));
          const blockerCount = Array.isArray(ev.blockers) ? ev.blockers.length : 0;
          const gatePart = `${failedGates} gate${failedGates === 1 ? "" : "s"} remaining`;
          return blockerCount > 0 && blockerCount !== failedGates
            ? `${gatePart} · ${blockerCount} blocker${blockerCount === 1 ? "" : "s"}`
            : gatePart;
        })()}</div>
      </div>
      <div class="mf-card">
        <div class="mf-kpi-label">Files Touched</div>
        <div class="mf-kpi-value">${fb.touchedFiles?.length || 0}</div>
        <div class="mf-kpi-sub">${fb.touchedFiles?.length ? "Shared with Optimizer & Error Checker" : "Tracked automatically as edits land"}</div>
      </div>
    </div>

    <div class="mf-section-head">
      <div class="mf-pill-track" data-soft-refract="true" data-radius="9999" data-blur="16" data-disp="6">
        <button type="button" class="mf-pill-item" data-fb-view="refine" data-active="${ui.view === "refine"}">1. Refine</button>
        <button type="button" class="mf-pill-item" data-fb-view="table" data-active="${ui.view === "table"}">2. Tasks</button>
        <button type="button" class="mf-pill-item" data-fb-view="board" data-active="${ui.view === "board"}">3. Kanban</button>
        <button type="button" class="mf-pill-item" data-fb-view="gates" data-active="${ui.view === "gates"}">4. Gates (G1–G6)</button>
        <button type="button" class="mf-pill-item" data-fb-view="verified" data-active="${ui.view === "verified"}">5. Sign-Off</button>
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
              ${renderTaskStatusIcon(req.status, "sm")}
              <span class="mf-mono" style="font-weight:700;color:var(--mf-royal-600);">${esc(req.id)}</span>
              <span class="mf-status-pill ${reqPillClass(req.status)}">${esc(reqStatusLabel(req.status, req.latestRound))}</span>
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

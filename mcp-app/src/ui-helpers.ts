export function esc(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function shortFile(p: string): string {
  const parts = String(p || "").split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  } catch {
    return "";
  }
}

export function safeHex(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(s) ? s : null;
}

export function showToast(msg: string, tone: "default" | "success" | "error" = "default"): void {
  let stack = document.getElementById("mf-toast-stack");
  if (!stack) {
    stack = document.createElement("div");
    stack.id = "mf-toast-stack";
    stack.className = "mf-toast-stack";
    document.body.appendChild(stack);
  }
  const el = document.createElement("div");
  el.className = `mf-toast ${tone === "error" ? "mf-toast-error" : tone === "success" ? "mf-toast-success" : ""}`;
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity 240ms ease";
    setTimeout(() => el.remove(), 260);
  }, 3400);
}

export function fmtElapsed(startedAt: string | null | undefined): string {
  if (!startedAt) return "0:00";
  const ms = Math.max(0, Date.now() - Date.parse(startedAt));
  if (Number.isNaN(ms)) return "0:00";
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export interface PlatformToolCopy {
  fbSetupBadge: string;
  fbSetupDesc: string;
  optSetupBadge: string;
  optSetupDesc: string;
  ecSetupBadge: string;
  ecSetupDesc: string;
  ecHeadline: string;
  ecEmptyDesc: string;
  ecPillarLabels: Record<string, string>;
  secSetupBadge?: string;
  secSetupDesc?: string;
  secHeadline?: string;
  secEmptyDesc?: string;
}

export function getPlatformToolCopy(platform: string): PlatformToolCopy {
  switch (platform) {
    case "web":
      return {
        fbSetupBadge: "6-Gate Adherence & Live DOM Verify",
        fbSetupDesc:
          "Captures pre-change browser screenshots, breaks every request into atomic requirements, confirms UI/scope alignment, builds the feature, and proves 100% completion live with Before/After diffs and zero UI drift.",
        optSetupBadge: "Gemini 4 Neon · Core Web Vitals & API",
        optSetupDesc:
          "Studies your full scoped codebase, conducts mandatory deep external research on SOTA lossless techniques, benchmarks Core Web Vitals/bundle/queries/API spend untouched first, forecasts ROI, and optimizes with zero UI regressions.",
        ecSetupBadge: "Web QA · DOM Adherence & Fix Loop",
        ecSetupDesc:
          "Audits interactive user flows, Chrome/Playwright rendering & frame pacing, computed-DOM UI design adherence, and async/multi-tab state & PBT invariants — with blind independent verification and rollback-safe patches.",
        ecHeadline: "Run Live Web QA & Guarded Fix Loop",
        ecEmptyDesc:
          "Error Checker audits interactive browser flows, rendering & frame pacing, computed-DOM UI design adherence, and async/multi-tab state invariants into a SHA-256 hash-chained ledger with blind verification and rollback-safe patches.",
        ecPillarLabels: {
          features: "User Flows",
          "real-world": "Browser Rendering",
          "state-pbt": "Async & State / PBT",
          "ui-adherence": "DOM UI Adherence",
        },
        secSetupBadge: "OWASP 2025 + ASVS 5.0 · Defensive",
        secSetupDesc:
          "Strictly non-exploitative 360° security wrap-around: maps every route & API access point, checks OWASP Top 10:2025, ASVS 5.0, redacted secrets, passive TLS/headers/CSP/cookies/CORS/DNS, and generates a phased P0–P3 hardening plan.",
        secHeadline: "Run Defensive 360° Web Security Audit",
        secEmptyDesc:
          "Inspects your local web codebase and optional live HTTPS perimeter passively (zero exploit payloads or state mutations) across OWASP Top 10:2025, ASVS 5.0, API/LLM endpoints, HTTP headers, TLS, cookies, CORS, and DNS.",
      };
    case "ios":
      return {
        fbSetupBadge: "6-Gate Adherence & Simulator Verify",
        fbSetupDesc:
          "Captures pre-change Simulator baselines, breaks every request into atomic requirements, confirms UI/scope alignment, builds your feature, and proves completion live with Before/After visual diffs.",
        optSetupBadge: "Gemini 4 Neon · Lossless iOS RL",
        optSetupDesc:
          "Studies your full scoped codebase, runs mandatory deep external research on Apple/SwiftUI/UIKit/memory/GPU lossless techniques, benchmarks responsiveness/launch/memory/API spend untouched first, forecasts ROI, and optimizes with zero regressions.",
        ecSetupBadge: "iOS Simulator QA & Guarded Fix Loop",
        ecSetupDesc:
          "Audits SwiftUI/UIKit flows on Simulator, real-world touch & animation capture, Display-P3 & 44pt UI adherence, and multi-touch/lifecycle state invariants with blind verification and safe patches.",
        ecHeadline: "Run Live iOS Simulator QA & Guarded Fix Loop",
        ecEmptyDesc:
          "Error Checker drives the iOS Simulator across interactive features, touch/animation recording, Display-P3 & 44pt UI adherence, and concurrency/lifecycle state invariants with blind verification.",
        ecPillarLabels: {
          features: "Features",
          "real-world": "Simulator Recording",
          "state-pbt": "Touch & State / PBT",
          "ui-adherence": "UI Adherence",
        },
      };
    case "windows":
      return {
        fbSetupBadge: "6-Gate Adherence & Live Verify",
        fbSetupDesc:
          "Captures pre-change Windows app baselines, tracks atomic requirements, confirms UI/scope alignment, builds your feature, and proves completion live with Before/After visual diffs.",
        optSetupBadge: "Gemini 4 Neon · Lossless RL",
        optSetupDesc:
          "Studies your full scoped codebase, runs mandatory deep external research on .NET/WinUI/native/SIMD/GPU techniques, benchmarks latency/startup/RAM/API spend untouched first, forecasts ROI, and optimizes losslessly with zero regressions.",
        ecSetupBadge: "Windows QA & Guarded Fix Loop",
        ecSetupDesc:
          "Audits WinUI/WPF/Win32/Electron features, real-world interaction (plus opt-in 60fps DXGI capture for media/canvas apps), DPI-normalized UI adherence, and DispatcherQueue/file-lock state invariants with blind verification and rollback-safe patches.",
        ecHeadline: "Run Live Windows QA & Guarded Fix Loop",
        ecEmptyDesc:
          "Error Checker audits Windows desktop features, real-world interaction (and opt-in 60fps DXGI capture for media/canvas apps), DPI-normalized UI adherence, and concurrency/file-lock state invariants into a SHA-256 hash-chained ledger.",
        ecPillarLabels: {
          features: "Features",
          "real-world": "Real-World Capture",
          "state-pbt": "State / PBT",
          "ui-adherence": "UI Adherence",
        },
      };
    case "backend":
      return {
        fbSetupBadge: "6-Gate Adherence & Live Verify",
        fbSetupDesc:
          "Captures pre-change API/CLI baselines, tracks every requirement atomically, confirms contract alignment, implements changes, and verifies live behavior with zero regressions.",
        optSetupBadge: "Gemini 4 Neon · Throughput & Cost RL",
        optSetupDesc:
          "Studies your full scoped codebase, runs mandatory deep external research on SOTA algorithms & runtime flags, benchmarks throughput/p99/memory/API spend untouched first, forecasts ROI, and optimizes losslessly.",
        ecSetupBadge: "Contract QA · State/PBT & Fix Loop",
        ecSetupDesc:
          "Audits CLI/API contracts, end-to-end workloads, regression suites, and formal TLA+/PBT concurrency & security invariants with blind independent verification and rollback-safe patches.",
        ecHeadline: "Run Automated Verification & Guarded Fix Loop",
        ecEmptyDesc:
          "Error Checker verifies CLI/API contracts, end-to-end workloads, and formal TLA+/PBT concurrency & security invariants into a SHA-256 hash-chained ledger with blind verification.",
        ecPillarLabels: {
          features: "Contracts & APIs",
          "real-world": "E2E Workloads",
          "state-pbt": "State / PBT",
          "ui-adherence": "Output Format",
        },
      };
    default: // macos
      return {
        fbSetupBadge: "6-Gate Adherence & Live Verify",
        fbSetupDesc:
          "Captures pre-change macOS window baselines, breaks every request into atomic requirements, confirms UI/scope alignment, builds your feature, and proves 100% completion live with Before/After diffs.",
        optSetupBadge: "Gemini 4 Neon · Lossless RL",
        optSetupDesc:
          "Studies your full scoped codebase, runs mandatory deep external research on platform/runtime/compiler/SIMD/GPU techniques, benchmarks latency/throughput/startup/RAM/API spend untouched first, forecasts ROI, and optimizes losslessly.",
        ecSetupBadge: "macOS 4-Pillar QA & Guarded Fix Loop",
        ecSetupDesc:
          "Audits AppKit/SwiftUI/Electron/Uno features, real-world interaction (plus opt-in 60fps capture for media/canvas apps), AX/Display-P3 UI adherence, and concurrency/state invariants — with blind independent verification and rollback-safe patches.",
        ecHeadline: "Run Live macOS QA & Guarded Fix Loop",
        ecEmptyDesc:
          "Error Checker audits macOS desktop features, real-world interaction (and opt-in 60fps capture for media/canvas apps), AX/Display-P3 UI adherence, and concurrency/state invariants into a SHA-256 hash-chained ledger with blind verification.",
        ecPillarLabels: {
          features: "Features",
          "real-world": "Real-World Capture",
          "state-pbt": "State / PBT",
          "ui-adherence": "UI Adherence",
        },
      };
  }
}

export interface ActionGuardState {
  busyKey: string;
  cooldownSec: Record<string, number>;
  threadSending: boolean;
}

export const EMPTY_GUARD: ActionGuardState = {
  busyKey: "",
  cooldownSec: {},
  threadSending: false,
};

export function guardedBtn(
  actionKey: string,
  guard: ActionGuardState,
  defaultHtml: string,
  opts: {
    busyText?: string;
    sentText?: string;
    sendsPrompt?: boolean;
  } = {}
): { attrs: string; html: string; extraCls: string } {
  const isBusy = guard.busyKey === actionKey;
  const cd = guard.cooldownSec[actionKey] || 0;
  const sentText = opts.sentText || "Sent";
  const blockedByThread = Boolean(opts.sendsPrompt && guard.threadSending && !isBusy);
  if (isBusy) {
    return {
      attrs: `disabled data-guard-key="${esc(actionKey)}"`,
      html: `<span class="mf-spinner"></span> ${esc(opts.busyText || "Sending…")}`,
      extraCls: "",
    };
  }
  if (cd > 0) {
    return {
      attrs: `disabled data-guard-key="${esc(actionKey)}" data-sent-label="${esc(sentText)}"`,
      html: `✓ ${esc(sentText)} (${cd}s)`,
      extraCls: "mf-btn-sent",
    };
  }
  if (blockedByThread) {
    return {
      attrs: `disabled data-guard-key="${esc(actionKey)}"`,
      html: defaultHtml,
      extraCls: "",
    };
  }
  return {
    attrs: `data-guard-key="${esc(actionKey)}"`,
    html: defaultHtml,
    extraCls: "",
  };
}

export function renderLiveProgressBar(opts: {
  label?: string;
  detail?: string;
  percent?: number | null;
  indeterminate?: boolean;
  elapsed?: string;
  etaText?: string;
  steps?: Array<{ label: string; status: string }>;
  compact?: boolean;
  tone?: "royal" | "warning" | "danger";
}): string {
  const hasPercent =
    !opts.indeterminate && typeof opts.percent === "number" && Number.isFinite(opts.percent);
  const clampedPct = hasPercent ? Math.max(0, Math.min(100, Math.round(opts.percent!))) : null;
  const tone = opts.tone || "royal";
  const boxToneCls =
    tone === "warning"
      ? " mf-wait-progress-box--warning"
      : tone === "danger"
        ? " mf-wait-progress-box--danger"
        : "";
  const fillToneCls =
    tone === "warning"
      ? " mf-progress-fill--warning"
      : tone === "danger"
        ? " mf-progress-fill--danger"
        : "";
  const pillToneCls =
    tone === "warning" ? "mf-pill-warning" : tone === "danger" ? "mf-pill-danger" : "mf-pill-royal";
  const ariaLabel = opts.label || "Operation in progress";

  const stepsHtml =
    Array.isArray(opts.steps) && opts.steps.length > 0
      ? `<div class="mf-wait-progress-steps">
          ${opts.steps
            .map((s) => {
              const cls =
                s.status === "done"
                  ? "mf-pill-success"
                  : s.status === "active"
                    ? "mf-pill-royal"
                    : "";
              const glyph = s.status === "done" ? "✓" : s.status === "active" ? "●" : "○";
              return `<span class="mf-status-pill ${cls}">${glyph} ${esc(s.label)}</span>`;
            })
            .join("")}
        </div>`
      : "";

  const metaPills: string[] = [];
  if (opts.elapsed) {
    metaPills.push(
      `<span class="mf-status-pill" data-live-elapsed="true" data-elapsed-prefix="Elapsed ">Elapsed ${esc(opts.elapsed)}</span>`
    );
  }
  if (opts.etaText) {
    metaPills.push(`<span class="mf-status-pill">${esc(opts.etaText)}</span>`);
  }
  if (clampedPct !== null) {
    metaPills.push(`<span class="mf-status-pill ${pillToneCls}">${clampedPct}%</span>`);
  } else {
    metaPills.push(`<span class="mf-status-pill ${pillToneCls}">Working…</span>`);
  }

  return `
    <div class="mf-wait-progress-box${opts.compact ? " mf-wait-progress-box--compact" : ""}${boxToneCls}" role="status" aria-live="polite" aria-busy="true">
      ${
        opts.label || metaPills.length > 0
          ? `<div class="mf-wait-progress-head">
              <div class="mf-wait-progress-title-wrap">
                <span class="mf-pulse-dot" aria-hidden="true" role="presentation"></span>
                ${opts.label ? `<span class="mf-wait-progress-label">${esc(opts.label)}</span>` : ""}
              </div>
              ${metaPills.length > 0 ? `<div class="mf-wait-progress-meta">${metaPills.join("")}</div>` : ""}
            </div>`
          : ""
      }
      ${opts.detail ? `<div class="mf-wait-progress-detail">${esc(opts.detail)}</div>` : ""}
      ${stepsHtml}
      <div class="mf-progress-track mf-progress-track--live" role="progressbar" aria-valuemin="0" aria-valuemax="100"${
        clampedPct !== null ? ` aria-valuenow="${clampedPct}"` : ""
      } aria-busy="true" aria-label="${esc(ariaLabel)}">
        ${
          clampedPct !== null
            ? `<div class="mf-progress-fill mf-progress-fill--animated${fillToneCls}" style="width:${Math.max(4, clampedPct)}%;"></div>`
            : `<div class="mf-progress-fill mf-progress-fill--indeterminate${fillToneCls}"></div>`
        }
      </div>
    </div>
  `;
}

export interface SummaryBulletsResult {
  bullets: string[];
  truncated: boolean;
  fullText: string;
}

const ABBREV_SENTINEL = "\u0001";

function splitSafeSentences(text: string): string[] {
  const protectedText = text.replace(/\b(e\.g|i\.e|vs|etc|No|Dr|Mr|Mrs|Ms|St)\./gi, (m) => m.slice(0, -1) + ABBREV_SENTINEL);
  const parts = protectedText
    .split(/(?<=[.!?])\s+(?=[A-Z0-9])/)
    .map((s) => s.replaceAll(ABBREV_SENTINEL, ".").trim())
    .filter(Boolean);
  const expanded: string[] = [];
  for (const p of parts) {
    if (p.length > 155 && p.includes("; ")) {
      // Split top-level semicolon clauses outside parentheses
      let depth = 0;
      let start = 0;
      let didSplit = false;
      for (let i = 0; i < p.length; i++) {
        const ch = p[i];
        if (ch === "(") depth++;
        else if (ch === ")" && depth > 0) depth--;
        else if (depth === 0 && ch === ";" && p[i + 1] === " ") {
          const seg = p.slice(start, i).trim();
          if (seg) expanded.push(seg);
          start = i + 2;
          didSplit = true;
        }
      }
      if (didSplit) {
        const tail = p.slice(start).trim();
        if (tail) expanded.push(tail);
        continue;
      }
    }
    expanded.push(p);
  }
  return expanded;
}

function tightenSummaryBullet(raw: string, maxChars: number): { text: string; trimmed: boolean } {
  let s = raw
    .replace(/^(?:[-*•▸▹✓✔→]+|\d+[.)])\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
  let trimmed = false;

  // Compact verbose status boilerplate into direct plain English
  s = s
    .replace(/^Exited cleanly as NEEDS_YOU(?:\s+pending)?\s*/i, "Waiting on you: ")
    .replace(/^Stopping at Round \d+(?:\/\d+)? as NEEDS_YOU(?:\s+because)?\s*/i, "Waiting on you: ")
    .replace(/\bwere independently verified clean by blind [a-z0-9_-]+/gi, "verified clean")
    .replace(/\bwere independently verified clean with\b/gi, "verified clean —")
    .replace(/\bwith independent blind [a-z0-9_-]+ and blind [a-z0-9_-]+ audits\b/gi, "with blind QA audits");

  // Drop long parenthetical asides (>= 24 chars inside) when bullet is still long
  if (s.length > 105) {
    const stripped = s
      .replace(/\s*\([^()]{24,}\)/g, "")
      .replace(/\s{2,}/g, " ")
      .replace(/\s+([,;:])/g, "$1")
      .replace(/\s+\.(?=\s|$)/g, ".")
      .trim();
    if (stripped.length < s.length) {
      s = stripped;
      trimmed = true;
    }
  }

  s = s.replace(/[.]+$/, "").trim();

  if (s.length > maxChars) {
    const slice = s.slice(0, maxChars - 1);
    const lastComma = slice.lastIndexOf(", ");
    const lastSpace = slice.lastIndexOf(" ");
    const cut = lastComma >= Math.floor(maxChars * 0.58) ? lastComma : lastSpace >= Math.floor(maxChars * 0.55) ? lastSpace : slice.length;
    s = `${slice.slice(0, cut).replace(/[,;:\s]+$/, "")}…`;
    trimmed = true;
  }

  return { text: s, trimmed };
}

export function extractConciseSummaryBullets(
  rawText: string,
  opts: { maxBullets?: number; maxBulletChars?: number } = {}
): SummaryBulletsResult {
  const maxBullets = opts.maxBullets ?? 4;
  const maxBulletChars = opts.maxBulletChars ?? 135;
  const fullText = String(rawText || "").trim();
  if (!fullText) return { bullets: [], truncated: false, fullText: "" };

  let rawItems: string[] = [];
  const lines = fullText
    .split(/\r?\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length >= 2) {
    rawItems = lines;
  } else if (fullText.includes(" • ")) {
    rawItems = fullText
      .split(/\s+•\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
  } else {
    rawItems = splitSafeSentences(fullText);
  }

  let truncated = rawItems.length > maxBullets;
  const bullets: string[] = [];
  const seen = new Set<string>();
  for (const item of rawItems) {
    if (bullets.length >= maxBullets) break;
    const { text, trimmed } = tightenSummaryBullet(item, maxBulletChars);
    if (!text) continue;
    const norm = text.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    if (trimmed) truncated = true;
    bullets.push(text);
  }

  return { bullets, truncated, fullText };
}

export function renderGeminiSummaryBox(
  rawText: string,
  opts: { label?: string; maxBullets?: number; maxBulletChars?: number } = {}
): string {
  const { bullets, truncated, fullText } = extractConciseSummaryBullets(rawText, opts);
  if (bullets.length === 0) return "";
  const label = opts.label || "Latest Gemini Summary";
  return `
    <div class="mf-agent-note-box">
      <div class="mf-agent-note-head">
        <span class="mf-agent-note-title">${esc(label)}</span>
      </div>
      <ul class="mf-agent-note-list">
        ${bullets.map((b) => `<li>${esc(b)}</li>`).join("")}
      </ul>
      ${
        truncated
          ? `<details class="mf-agent-note-more">
              <summary>Show full details</summary>
              <div class="mf-agent-note-full">${esc(fullText)}</div>
            </details>`
          : ""
      }
    </div>
  `;
}

export function renderLaunchingCard(opts: {
  toolBadge: string;
  title: string;
  projectName: string;
  platformLabel: string;
  scopeLabel: string;
  detail: string;
  elapsed: string;
  canMessage: boolean;
  resendBtnId: string;
  copyBtnId: string;
  guard: ActionGuardState;
  lastSentNote: string;
  stale?: boolean;
  percent?: number | null;
  step?: string;
  etaText?: string;
  steps?: Array<{ label: string; status: string }>;
  completedBrief?: {
    title?: string;
    step?: string;
    detail?: string;
    steps?: Array<{ label: string; status: string }>;
  } | null;
  autoSyncing?: boolean;
  refreshMisses?: number;
}): string {
  const refreshMisses = Math.max(0, Number(opts.refreshMisses || 0));
  const hasDoneBrief = Boolean(opts.completedBrief);
  const isAutoSyncingDone = Boolean(hasDoneBrief && opts.autoSyncing && refreshMisses === 0);
  const isDoneReloadRequired = Boolean(hasDoneBrief && refreshMisses >= 1);
  const isIdleStale = Boolean(opts.stale && !hasDoneBrief);
  const isActivelyRunning = !hasDoneBrief && !isIdleStale;

  const refreshBtn = guardedBtn("refresh-launch", opts.guard, `${ICONS.refresh} Refresh Now`, {
    busyText: "Refreshing…",
    sentText: "Checked",
  });
  const resendBtn = guardedBtn(
    opts.resendBtnId,
    opts.guard,
    hasDoneBrief ? "Ask Gemini to Reload Results" : "Re-send Prompt to Thread",
    {
      busyText: "Sending…",
      sentText: "Sent to Thread",
      sendsPrompt: true,
    }
  );

  const statusPillHtml = isAutoSyncingDone
    ? `<span class="mf-status-pill mf-pill-royal">Agent Finished · Auto-Syncing…</span>`
    : isDoneReloadRequired
      ? `<span class="mf-status-pill mf-pill-warning">Sync Needed · Reload Required</span>`
      : hasDoneBrief
        ? `<span class="mf-status-pill mf-pill-warning">Agent Finished · Sync Needed</span>`
        : isIdleStale
          ? `<span class="mf-status-pill mf-pill-warning">Waiting · No live update (${esc(opts.elapsed)})</span>`
          : `<span class="mf-status-pill mf-pill-success" data-live-elapsed="true" data-elapsed-prefix="Running · ">Running · ${esc(opts.elapsed)}</span>`;

  const headline = hasDoneBrief
    ? opts.completedBrief?.title || `${opts.toolBadge} Finished on ${opts.projectName}`
    : isIdleStale
      ? `${opts.toolBadge} hasn't reported new results yet (${opts.projectName})`
      : opts.title;

  const subDetail = hasDoneBrief
    ? opts.completedBrief?.detail || opts.completedBrief?.step || opts.detail
    : isIdleStale
      ? "No recent live status update has arrived from your chat thread. Gemini may have finished, paused for your reply in chat, or restarted — check your thread, click Refresh Now, or re-send the prompt."
      : opts.detail;

  const actionTone =
    !opts.canMessage || (hasDoneBrief && !isAutoSyncingDone) || isIdleStale
      ? "mf-action-now-box--warning"
      : "mf-action-now-box--royal";
  const actionTitle = !opts.canMessage
    ? "Copy & paste the launch prompt into a chat thread"
    : isAutoSyncingDone
      ? "Gemini finished — loading saved results automatically…"
      : isDoneReloadRequired
        ? "Saved results didn't attach automatically after refresh"
        : hasDoneBrief
          ? "Gemini reported finishing — sync saved results"
          : isIdleStale
            ? "Check your chat thread or click Refresh Now"
            : "Nothing needed from you right now — Gemini is working";
  const actionText = !opts.canMessage
    ? "Builder Suite was opened from the global sidebar without an attached chat thread. Click 'Copy Launch Prompt for Chat' below and paste it into any Antigravity thread."
    : isAutoSyncingDone
      ? "No click needed. This panel is automatically syncing the saved workspace artifact and will open your results as soon as they load."
      : isDoneReloadRequired
        ? "Refresh checked disk state and found no newly attached artifact for this project yet. Click 'Ask Gemini to Reload Results' below so Gemini re-attaches its saved output folder without re-running work."
        : hasDoneBrief
          ? "Gemini already completed this phase, but the saved workspace artifact hasn't loaded into this pane yet. Click 'Refresh Now' once to check disk state, or click 'Ask Gemini to Reload Results' below to re-attach it."
          : isIdleStale
            ? "Auto-polling paused after inactivity so this screen doesn't falsely look busy forever. Click 'Refresh Now' to pull the latest state, or click 'Re-send Prompt to Thread' to resume."
            : "Your confirmed workflow is already running in your chat thread. Sit tight — this panel auto-refreshes every few seconds and will alert you if your input is needed.";

  const refreshPrimary = Boolean((hasDoneBrief && !isAutoSyncingDone && !isDoneReloadRequired) || isIdleStale);
  const resendPrimary = Boolean(isDoneReloadRequired);

  const completedSteps = Array.isArray(opts.completedBrief?.steps) ? opts.completedBrief!.steps! : [];

  return `
    <div class="mf-launch-card">
      <div class="mf-section-head">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          ${isActivelyRunning || isAutoSyncingDone ? `<span class="mf-pulse-dot" aria-hidden="true" role="presentation"></span>` : ""}
          <span class="mf-status-pill mf-pill-royal">${esc(opts.toolBadge)}</span>
          <span class="mf-status-pill">${esc(opts.scopeLabel)}</span>
          ${statusPillHtml}
        </div>
        <button type="button" class="mf-btn ${refreshPrimary ? "mf-btn-primary" : "mf-btn-frosted"} ${refreshBtn.extraCls}" id="btn-launch-refresh" ${refreshBtn.attrs}>
          ${refreshBtn.html}
        </button>
      </div>

      <div>
        <h3 class="mf-section-title" style="font-size:16.5px;">${esc(headline)}</h3>
        ${
          hasDoneBrief && subDetail && (subDetail.includes("\n") || subDetail.length > 140)
            ? renderGeminiSummaryBox(subDetail, { label: "Latest Gemini Summary" })
            : `<p class="mf-section-sub">${esc(subDetail)}</p>`
        }
      </div>

      ${
        isActivelyRunning
          ? renderLiveProgressBar({
              label: opts.step || `${opts.toolBadge} is running live…`,
              percent: typeof opts.percent === "number" && Number.isFinite(opts.percent) ? opts.percent : null,
              indeterminate: !(typeof opts.percent === "number" && Number.isFinite(opts.percent)),
              elapsed: opts.elapsed,
              etaText: opts.etaText,
              steps: opts.steps,
            })
          : isAutoSyncingDone
            ? renderLiveProgressBar({
                label: "Syncing saved results into this pane automatically…",
                indeterminate: true,
                compact: true,
              })
            : ""
      }

      <div class="mf-action-now-box ${actionTone}">
        <div class="mf-action-now-label">What You Should Do Right Now</div>
        <div class="mf-action-now-title">${actionTitle}</div>
        <div class="mf-action-now-text">${actionText}</div>
      </div>

      <div class="mf-launch-checklist">
        ${
          completedSteps.length > 0
            ? completedSteps
                .map((st) => {
                  const isDone = st.status === "done";
                  return `
                    <div class="mf-launch-row">
                      <span class="mf-check-glyph ${isDone ? "mf-check-glyph-fixed" : "mf-check-glyph-parked"}" style="width:20px;height:20px;font-size:11px;">${isDone ? "✓" : "•"}</span>
                      <span>${esc(st.label)}</span>
                    </div>
                  `;
                })
                .join("")
            : `
              <div class="mf-launch-row">
                <span class="mf-check-glyph mf-check-glyph-fixed" style="width:20px;height:20px;font-size:11px;">✓</span>
                <span>Confirmed <strong>${esc(opts.projectName)}</strong> (${esc(opts.platformLabel)}) and tool scope</span>
              </div>
              <div class="mf-launch-row">
                <span class="mf-check-glyph ${opts.canMessage ? "mf-check-glyph-fixed" : "mf-check-glyph-parked"}" style="width:20px;height:20px;font-size:11px;">${opts.canMessage ? "✓" : "!"}</span>
                <span>${
                  opts.canMessage
                    ? esc(opts.lastSentNote || "Launch directive sent to your active Antigravity thread — no second confirmation needed")
                    : "Opened in Global Sidebar (no active chat thread attached) — copy the prompt below into any conversation thread"
                }</span>
              </div>
              <div class="mf-launch-row">
                ${
                  isActivelyRunning
                    ? `<span class="mf-spinner" style="color:var(--mf-royal-500);margin:3px;"></span><span>Auto-polling live — results, checks, and evidence will appear here automatically as the agent runs</span>`
                    : isAutoSyncingDone
                      ? `<span class="mf-spinner" style="color:var(--mf-royal-500);margin:3px;"></span><span>Auto-syncing saved results now — this panel will switch automatically as soon as they load</span>`
                      : hasDoneBrief
                        ? `<span class="mf-check-glyph mf-check-glyph-parked" style="width:20px;height:20px;font-size:11px;">!</span><span>Disk check complete — click <strong>Ask Gemini to Reload Results</strong> below to re-attach the output folder</span>`
                        : `<span class="mf-check-glyph mf-check-glyph-parked" style="width:20px;height:20px;font-size:11px;">!</span><span>Auto-polling paused after inactivity — click <strong>Refresh Now</strong> or check your Antigravity thread</span>`
                }
              </div>
            `
        }
      </div>

      <div class="mf-card-footer">
        <button type="button" class="mf-btn mf-btn-frosted" data-nav-screen="setup-tools">
          ← Edit Tools / Scope
        </button>
        <div class="mf-action-grid">
          ${
            opts.canMessage
              ? `<button type="button" class="mf-btn ${resendPrimary ? "mf-btn-primary" : "mf-btn-frosted"} ${resendBtn.extraCls}" id="${esc(opts.resendBtnId)}" ${resendBtn.attrs}>
                  ${resendBtn.html}
                </button>`
              : `<button type="button" class="mf-btn mf-btn-primary" id="${esc(opts.copyBtnId)}">
                  Copy Launch Prompt for Chat
                </button>`
          }
        </div>
      </div>
    </div>
  `;
}

export const ICONS = {
  brand: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M8 9h8M8 13h5M8 17h6"/></svg>`,
  setup: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  feature: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>`,
  optimizer: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
  checker: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>`,
  lock: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
  security: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><rect x="9" y="11" width="6" height="5" rx="1"/><path d="M10 11V9.5a2 2 0 1 1 4 0V11"/></svg>`,
  folder: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
  github: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22"/></svg>`,
  menu: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>`,
  close: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
  refresh: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>`,
  reset: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>`,
  mic: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>`,
  micStop: `<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><rect x="3" y="3" width="10" height="10" rx="2"/></svg>`,
};

export function renderDictateButton(targetId: string, label = "Dictate"): string {
  return `
    <button
      type="button"
      class="mf-dictate-btn"
      data-dictate-target="${esc(targetId)}"
      aria-pressed="false"
      title="Speak your answer aloud (uses native macOS on-device Speech or browser voice dictation)"
    >
      <span class="mf-dictate-icon" aria-hidden="true">${ICONS.mic}</span>
      <span class="mf-dictate-label">${esc(label)}</span>
      <span class="mf-dictate-meter" aria-hidden="true"><span></span><span></span><span></span></span>
    </button>
  `;
}

/**
 * Render a clean SVG line chart for Optimizer benchmarks or Feature Builder pass trajectory.
 */
export function renderLineChartSvg(
  points: Array<{ label: string; value: number; good?: boolean }>,
  unit = "",
  baseline?: number | null
): string {
  if (!points.length) {
    return `<div class="mf-card-subtle"><span class="mf-kpi-sub">No evaluation points recorded yet.</span></div>`;
  }
  const W = 620;
  const H = 190;
  const padL = 48;
  const padR = 20;
  const padT = 18;
  const padB = 30;
  const vals = points.map((p) => p.value);
  if (typeof baseline === "number" && Number.isFinite(baseline)) vals.push(baseline);
  let minV = Math.min(...vals);
  let maxV = Math.max(...vals);
  if (minV === maxV) {
    minV = minV * 0.9 - 1;
    maxV = maxV * 1.1 + 1;
  }
  const range = maxV - minV;
  const xOf = (i: number) =>
    points.length === 1 ? (padL + W - padR) / 2 : padL + (i / (points.length - 1)) * (W - padL - padR);
  const yOf = (v: number) => padT + (1 - (v - minV) / range) * (H - padT - padB);

  const pathD = points.map((p, i) => `${i === 0 ? "M" : "L"} ${xOf(i).toFixed(1)} ${yOf(p.value).toFixed(1)}`).join(" ");
  const baseLineHtml =
    typeof baseline === "number" && Number.isFinite(baseline)
      ? `<line x1="${padL}" y1="${yOf(baseline).toFixed(1)}" x2="${W - padR}" y2="${yOf(baseline).toFixed(1)}" stroke="#586c85" stroke-dasharray="4 4" stroke-width="1.2"/>
         <text x="${W - padR}" y="${(yOf(baseline) - 5).toFixed(1)}" text-anchor="end" font-size="10" fill="#586c85">Baseline ${baseline}${unit ? " " + esc(unit) : ""}</text>`
      : "";

  const dots = points
    .map((p, i) => {
      const cx = xOf(i).toFixed(1);
      const cy = yOf(p.value).toFixed(1);
      const fill = p.good === false ? "#b91c1c" : "#1f5698";
      return `<circle cx="${cx}" cy="${cy}" r="4.5" fill="${fill}" stroke="#ffffff" stroke-width="1.8"><title>${esc(p.label)}: ${p.value} ${esc(unit)}</title></circle>
              <text x="${cx}" y="${H - 8}" text-anchor="middle" font-size="10" fill="#586c85">${esc(p.label)}</text>`;
    })
    .join("");

  return `
    <div style="width:100%;overflow-x:auto;">
      <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;max-height:210px;display:block;">
        <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="#e2eaf3" stroke-width="1"/>
        <line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="#e2eaf3" stroke-width="1"/>
        <text x="${padL - 6}" y="${padT + 4}" text-anchor="end" font-size="10" fill="#586c85">${maxV.toFixed(0)}</text>
        <text x="${padL - 6}" y="${H - padB}" text-anchor="end" font-size="10" fill="#586c85">${minV.toFixed(0)}</text>
        ${baseLineHtml}
        <path d="${pathD}" fill="none" stroke="#1f5698" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
        ${dots}
      </svg>
    </div>
  `;
}

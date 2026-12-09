import type {
  SecScopeMode,
  SecView,
  SecurityAccessPoint,
  SecurityFinding,
  SecurityPostureCheck,
  SuitePayload,
} from "../types";
import {
  type ActionGuardState,
  EMPTY_GUARD,
  esc,
  fmtElapsed,
  fmtTime,
  getPlatformToolCopy,
  guardedBtn,
  ICONS,
  renderLaunchingCard,
  renderLiveProgressBar,
} from "../ui-helpers";

export interface SecUiState {
  view: SecView;
  scope: SecScopeMode;
  liveUrl: string;
  extraUrlsText: string;
  allowLocalDev: boolean;
  runExternalTools: boolean;
  skipTls: boolean;
  skipDns: boolean;
  useBaseline: boolean;
  severityFilter: "ALL" | "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  drawerFingerprint: string | null;
  scanning: boolean;
  configDirty: boolean;
  initializedScopeKey: string;
  errorMessage: string;
}

const DOMAIN_LABELS: Record<string, string> = {
  access_control: "Access Control & SSRF (A01)",
  misconfiguration: "Security Misconfiguration & Headers (A02)",
  supply_chain: "Supply Chain & CI/CD (A03)",
  crypto_secrets: "Cryptography & Secrets (A04)",
  injection_xss: "Injection & Client-Side Security (A05)",
  design_logic: "Secure Design, API & Webhooks (A06)",
  auth_sessions: "Authentication & Session Security (A07)",
  integrity: "Software & Data Integrity (A08)",
  logging_monitoring: "Logging, Alerting & Privacy (A09)",
  resilience_errors: "Exception Handling & Fail-Safe Design (A10)",
  transport_dns: "Transport (TLS) & Domain/DNS Security",
  ai_endpoints: "AI / LLM Endpoint Security",
};

const POSTURE_CATEGORY_ORDER = [
  "tls",
  "headers",
  "cookies",
  "cors",
  "html",
  "dns",
  "repo_hygiene",
];

const POSTURE_CATEGORY_META: Record<string, { title: string; subtitle: string }> = {
  tls: {
    title: "TLS & Transport Security",
    subtitle: "HTTPS enforcement, protocol version, cipher strength, and certificate health.",
  },
  headers: {
    title: "HTTP Security Headers",
    subtitle: "HSTS, Content-Security-Policy, X-Frame-Options, nosniff, Referrer & Permissions policies.",
  },
  cookies: {
    title: "Cookie Hardening",
    subtitle: "HttpOnly, Secure, SameSite attributes and __Host-/__Secure- prefix hygiene.",
  },
  cors: {
    title: "CORS Policy",
    subtitle: "Origin reflection, credential sharing, and wildcard isolation boundaries.",
  },
  html: {
    title: "HTML & Client-Side Hygiene",
    subtitle: "Subresource Integrity (SRI), mixed content, inline script exposure, and form targets.",
  },
  dns: {
    title: "DNS & Email Security (CAA / SPF / DMARC / DNSSEC)",
    subtitle: "Domain authorization records, anti-spoofing policies, and certificate issuance controls.",
  },
  repo_hygiene: {
    title: "Repository & Supply-Chain Hygiene",
    subtitle: "Lockfiles, CI/CD pinning, security policy files, and read-only dependency posture.",
  },
};

const PHASE_META: Array<{
  id: "P0" | "P1" | "P2" | "P3";
  title: string;
  window: string;
  desc: string;
  tone: "danger" | "warning" | "royal" | "ok";
}> = [
  {
    id: "P0",
    title: "P0 Immediate",
    window: "24–48h",
    desc: "Critical exposures, leaked secrets, unguarded auth boundaries, SSRF, and high-impact injection risks.",
    tone: "danger",
  },
  {
    id: "P1",
    title: "P1 Short-Term",
    window: "Week 1",
    desc: "HTTP security headers, CSP, cookie flags, strict CORS allowlists, and high-severity supply-chain fixes.",
    tone: "warning",
  },
  {
    id: "P2",
    title: "P2 Medium-Term",
    window: "Month 1",
    desc: "Defense-in-depth ASVS 5.0 controls, rate limiting, structured security logging, and resilient error handling.",
    tone: "royal",
  },
  {
    id: "P3",
    title: "P3 Ongoing Governance",
    window: "Continuous",
    desc: "Automated CI/CD security gates, baseline regression tracking, and periodic passive perimeter reviews.",
    tone: "ok",
  },
];

const SEVERITY_RANK: Record<string, number> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
  INFO: 4,
};

function severityPillClass(severity: string): string {
  const s = String(severity || "").toUpperCase();
  if (s === "CRITICAL" || s === "HIGH") return "mf-pill-danger";
  if (s === "MEDIUM") return "mf-pill-warning";
  if (s === "LOW") return "mf-pill-royal";
  return "";
}

function severityCardTone(finding: SecurityFinding): string {
  if (finding.status === "fixed" || finding.status === "false-positive") {
    return "mf-sec-finding-card--resolved";
  }
  const s = String(finding.severity || "").toUpperCase();
  if (s === "CRITICAL") return "mf-sec-finding-card--critical";
  if (s === "HIGH") return "mf-sec-finding-card--high";
  if (s === "MEDIUM") return "mf-sec-finding-card--medium";
  return "mf-sec-finding-card--low";
}

function findingStatusMeta(status: string): { label: string; cls: string } {
  switch (status) {
    case "fixed":
      return { label: "Fixed ✓", cls: "mf-pill-success" };
    case "false-positive":
      return { label: "False Positive", cls: "" };
    case "confirmed":
      return { label: "Confirmed", cls: "mf-pill-warning" };
    default:
      return { label: "Open", cls: "mf-pill-danger" };
  }
}

function gradeTone(grade: string, score: number): "ok" | "royal" | "warn" | "danger" {
  const g = String(grade || "").trim().toUpperCase();
  if (g === "INCOMPLETE") return "danger";
  if (g.startsWith("A") || score >= 85) return "ok";
  if (g.startsWith("B") || score >= 70) return "royal";
  if (g.startsWith("C") || score >= 55) return "warn";
  return "danger";
}

function isReportIncomplete(report: { scan_incomplete?: boolean; overall_grade?: string } | null | undefined): boolean {
  if (!report) return false;
  return Boolean(report.scan_incomplete || String(report.overall_grade || "").trim().toUpperCase() === "INCOMPLETE");
}

function scoreBarClass(score: number): string {
  if (score >= 85) return "mf-progress-fill-success";
  if (score >= 65) return "";
  if (score >= 45) return "mf-progress-fill-warning";
  return "mf-progress-fill-danger";
}

function posturePillClass(status: string): string {
  const s = String(status || "").toUpperCase();
  if (s === "PASS") return "mf-pill-success";
  if (s === "FAIL") return "mf-pill-danger";
  if (s === "WARN") return "mf-pill-warning";
  if (s === "INFO") return "mf-pill-royal";
  return "";
}

function authGuardMeta(auth: string): { label: string; cls: string; needsReview: boolean } {
  switch (auth) {
    case "detected":
      return { label: "Auth Detected ✓", cls: "mf-pill-success", needsReview: false };
    case "middleware_only":
      return { label: "Middleware Only", cls: "mf-pill-warning", needsReview: true };
    case "public_expected":
      return { label: "Public Expected", cls: "", needsReview: false };
    default:
      return { label: "Unverified", cls: "mf-pill-danger", needsReview: true };
  }
}

function formatKindLabel(kind: string): string {
  return String(kind || "route")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function isFindingOpen(f: SecurityFinding): boolean {
  return f.status !== "fixed" && f.status !== "false-positive";
}

function normalizePhase(phase: string | undefined): "P0" | "P1" | "P2" | "P3" {
  const p = String(phase || "P1").toUpperCase();
  if (p === "P0" || p === "P1" || p === "P2" || p === "P3") return p;
  return "P1";
}

function renderNonWebCard(payload: SuitePayload): string {
  const platLabel = payload.project.platformLabel || payload.project.platform || "this platform";
  return `
    <div class="mf-card" style="text-align:center;align-items:center;padding:36px 24px;">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:center;">
        <span class="mf-status-pill mf-pill-royal">${ICONS.security} Web Apps Only</span>
        <span class="mf-status-pill">${esc(platLabel)}</span>
      </div>
      <h3 class="mf-section-title" style="font-size:18px;max-width:580px;">
        4. Security Audit is available exclusively for Web Apps (OWASP 2025 / ASVS 5.0 / HTTP/TLS/DNS).
      </h3>
      <p class="mf-section-sub" style="max-width:540px;">
        <strong>${esc(payload.project.projectName || "This project")}</strong> is currently configured as a <strong>${esc(platLabel)}</strong> project. Switch to a Web App project on Step 1, or return to Tools &amp; Scope to continue with Feature Builder, Optimizer, and Error Checker.
      </p>
      <div class="mf-action-grid" style="margin-top:4px;">
        <button type="button" class="mf-btn mf-btn-frosted" data-nav-screen="setup-project">
          ← Project &amp; Platform
        </button>
        <button type="button" class="mf-btn mf-btn-primary" data-nav-screen="setup-tools">
          Back to Tools &amp; Scope
        </button>
      </div>
    </div>
  `;
}

function renderScopeTab(
  payload: SuitePayload,
  ui: SecUiState,
  canMessage: boolean,
  guard: ActionGuardState
): string {
  const sec = payload.securityAudit;
  const report = sec?.report || null;
  const copy = getPlatformToolCopy("web");
  const needsUrl = ui.scope === "repo-and-url" || ui.scope === "url-only";
  const runScanBtn = guardedBtn("sec-run-scan", guard, `${ICONS.security} Run Deterministic Scan Now`, {
    busyText: "Scanning…",
    sentText: "Scan Complete",
  });
  const fullAuditBtn = guardedBtn(
    "btn-sec-start-full-audit",
    guard,
    "Run Full 6-Phase Audit in Thread →",
    {
      busyText: "Launching Audit…",
      sentText: "Sent to Thread",
      sendsPrompt: true,
    }
  );

  const existingBanner =
    sec?.hasReport && report
      ? (() => {
          const incomplete = isReportIncomplete(report);
          const tone = gradeTone(report.overall_grade, report.overall_score);
          const openCritHigh = (report.findings || []).filter(
            (f) => isFindingOpen(f) && (f.severity === "CRITICAL" || f.severity === "HIGH")
          ).length;
          return `
            <div class="mf-card-subtle" style="flex-direction:row;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;${incomplete ? "border-color:rgba(185, 28, 28, 0.34);background:var(--mf-danger-soft);" : ""}">
              <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;min-width:0;">
                <span class="mf-sec-grade-badge mf-sec-grade-badge--sm mf-sec-grade-badge--${tone}" ${incomplete ? 'style="font-size:11px;letter-spacing:0.02em;padding:0 10px;"' : ""}>${esc(report.overall_grade)}</span>
                <div style="min-width:0;">
                  <div style="font-size:13px;font-weight:700;color:${incomplete ? "var(--mf-danger)" : "var(--mf-ink-strong)"};">
                    ${
                      incomplete
                        ? "Scan Incomplete — Target Unreachable or Blocked"
                        : `Latest Scan Ready · ${report.overall_score}/100${openCritHigh > 0 ? ` · ${openCritHigh} Critical/High Open` : " · Zero Critical/High Open ✓"}`
                    }
                  </div>
                  <div style="font-size:11.5px;color:var(--mf-ink-secondary);">
                    ${report.files_scanned} files scanned · ${report.access_points?.length || 0} access points${report.timestamp_utc ? ` · ${esc(fmtTime(report.timestamp_utc) || report.timestamp_utc)}` : ""}
                  </div>
                </div>
              </div>
              <button type="button" class="mf-btn mf-btn-frosted" data-sec-view="findings">
                View Findings (${report.findings?.length || 0}) →
              </button>
            </div>
          `;
        })()
      : "";

  return `
    <div class="mf-card">
      <div class="mf-section-head">
        <div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
            <span class="mf-status-pill mf-pill-royal">Web Apps Only</span>
            <span class="mf-status-pill mf-pill-success">Strictly Non-Exploitative</span>
            <span class="mf-status-pill">OWASP 2025 + ASVS 5.0</span>
            <span class="mf-status-pill">Secrets Redacted</span>
          </div>
          <h3 class="mf-section-title" style="font-size:16px;">${esc(copy.secHeadline || "Run Defensive 360° Web Security Audit")}</h3>
          <p class="mf-section-sub">
            ${esc(copy.secEmptyDesc || "Choose what to inspect below. Every check is strictly defensive and read-only — zero exploit payloads, fuzzing, or state mutations.")}
          </p>
        </div>
      </div>

      ${existingBanner}

      ${
        ui.errorMessage
          ? `<div class="mf-align-banner" role="alert">
              <div style="font-size:12.5px;font-weight:600;color:var(--mf-warning);">${esc(ui.errorMessage)}</div>
            </div>`
          : ""
      }

      <div class="mf-sec-scope-grid" role="radiogroup" aria-label="Security Audit Scope">
        <button type="button" class="mf-platform-card mf-sec-scope-card" data-sec-scope="repo-only" data-selected="${ui.scope === "repo-only"}" aria-pressed="${ui.scope === "repo-only"}">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
            <span style="font-size:13.5px;font-weight:700;color:var(--mf-ink-strong);">Local Codebase Only</span>
            ${
              ui.scope === "repo-only"
                ? `<span class="mf-status-pill mf-pill-success" style="height:20px;padding:0 7px;font-size:10px;">✓ Selected</span>`
                : `<span class="mf-status-pill" style="height:20px;padding:0 7px;font-size:10px;">Zero Network</span>`
            }
          </div>
          <div style="font-size:12px;color:var(--mf-ink-secondary);line-height:1.42;">
            Static code, access points, redacted secrets, configs &amp; CI/CD — zero live network requests.
          </div>
        </button>

        <button type="button" class="mf-platform-card mf-sec-scope-card" data-sec-scope="repo-and-url" data-selected="${ui.scope === "repo-and-url"}" aria-pressed="${ui.scope === "repo-and-url"}">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
            <span style="font-size:13.5px;font-weight:700;color:var(--mf-ink-strong);">Codebase + Live HTTPS URL</span>
            ${
              ui.scope === "repo-and-url"
                ? `<span class="mf-status-pill mf-pill-success" style="height:20px;padding:0 7px;font-size:10px;">✓ Selected</span>`
                : `<span class="mf-status-pill mf-pill-royal" style="height:20px;padding:0 7px;font-size:10px;">Full 360°</span>`
            }
          </div>
          <div style="font-size:12px;color:var(--mf-ink-secondary);line-height:1.42;">
            Full 360° static + passive TLS, HTTP headers, CSP, cookies, CORS &amp; DNS wrap-around.
          </div>
        </button>

        <button type="button" class="mf-platform-card mf-sec-scope-card" data-sec-scope="url-only" data-selected="${ui.scope === "url-only"}" aria-pressed="${ui.scope === "url-only"}">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
            <span style="font-size:13.5px;font-weight:700;color:var(--mf-ink-strong);">Passive Live URL Only</span>
            ${
              ui.scope === "url-only"
                ? `<span class="mf-status-pill mf-pill-success" style="height:20px;padding:0 7px;font-size:10px;">✓ Selected</span>`
                : `<span class="mf-status-pill" style="height:20px;padding:0 7px;font-size:10px;">Read-Only Perimeter</span>`
            }
          </div>
          <div style="font-size:12px;color:var(--mf-ink-secondary);line-height:1.42;">
            Read-only external perimeter check across TLS, response headers, cookies, CORS, HTML &amp; DNS.
          </div>
        </button>
      </div>

      ${
        needsUrl
          ? `
          <div class="mf-scope-box">
            <div>
              <label class="mf-label" for="sec-live-url">Live HTTPS URL${
                ui.allowLocalDev
                  ? ` <span style="font-weight:400;color:var(--mf-ink-muted);">(local dev opt-in enabled: http://localhost / 127.0.0.1 allowed)</span>`
                  : ` <span style="font-weight:400;color:var(--mf-ink-muted);">(public https:// required by default)</span>`
              }</label>
              <input type="url" class="mf-input" id="sec-live-url" placeholder="${
                ui.allowLocalDev ? "https://your-site.com or http://localhost:3000" : "https://your-site.com"
              }" value="${esc(ui.liveUrl)}" />
              <div style="font-size:11.5px;color:var(--mf-ink-secondary);margin-top:4px;">
                Strictly passive GET/HEAD/TLS/DNS checks on your own domain. Cloud metadata and private SSRF targets are always blocked.
              </div>
            </div>
            <label class="mf-sec-option-toggle" for="chk-sec-allow-local-dev">
              <input type="checkbox" class="mf-checkbox" id="chk-sec-allow-local-dev" ${ui.allowLocalDev ? "checked" : ""} />
              <span>Allow local dev server (<code>http://localhost</code> / <code>127.0.0.1</code>)</span>
            </label>
            <div>
              <label class="mf-label" for="sec-extra-urls">Extra Same-Host Paths <span style="font-weight:400;color:var(--mf-ink-muted);">(Optional, up to 5 — one per line or comma-separated)</span></label>
              <textarea class="mf-textarea" id="sec-extra-urls" rows="2" placeholder="https://your-site.com/login&#10;https://your-site.com/api/health">${esc(ui.extraUrlsText)}</textarea>
            </div>
          </div>
        `
          : ""
      }

      <div class="mf-sec-options-row">
        <label class="mf-sec-option-toggle" for="chk-sec-ext-tools">
          <input type="checkbox" class="mf-checkbox" id="chk-sec-ext-tools" ${ui.runExternalTools ? "checked" : ""} />
          <span>Include read-only <code>npm audit</code></span>
        </label>
        ${
          sec?.hasBaseline
            ? `
            <label class="mf-sec-option-toggle" for="chk-sec-use-baseline">
              <input type="checkbox" class="mf-checkbox" id="chk-sec-use-baseline" ${ui.useBaseline ? "checked" : ""} />
              <span>Compare against saved baseline${sec.baselineTimestamp ? ` (${esc(fmtTime(sec.baselineTimestamp) || sec.baselineTimestamp)})` : ""}</span>
            </label>
          `
            : ""
        }
      </div>

      ${
        ui.scanning
          ? renderLiveProgressBar({
              label: "Running strictly defensive OWASP 2025 / ASVS 5.0 security scan…",
              detail:
                "Mapping access points, checking redacted secret & configuration hygiene, and inspecting passive perimeter posture (zero exploit payloads or mutations).",
              indeterminate: true,
            })
          : ""
      }

      <div class="mf-card-footer">
        <button type="button" class="mf-btn mf-btn-frosted ${runScanBtn.extraCls}" id="btn-sec-run-scan" ${ui.scanning ? "disabled" : runScanBtn.attrs}>
          ${ui.scanning ? `<span class="mf-spinner"></span> Scanning…` : runScanBtn.html}
        </button>
        ${
          canMessage
            ? `<button type="button" class="mf-btn mf-btn-primary ${fullAuditBtn.extraCls}" id="btn-sec-start-full-audit" ${fullAuditBtn.attrs}>
                ${fullAuditBtn.html}
              </button>`
            : `<span class="mf-status-pill">Connect a chat thread for full 6-phase agentic audit</span>`
        }
      </div>
    </div>
  `;
}

function renderNoReportPlaceholder(
  payload: SuitePayload,
  tabName: string,
  canMessage: boolean,
  guard: ActionGuardState,
  lastSentNote: string,
  launchSync: { autoSyncing?: boolean; refreshMisses?: number } = {}
): string {
  const actForSec = payload.activity?.active && payload.activity.tool === "security-audit" ? payload.activity : null;
  const doneForSec = payload.lastCompletedActivity?.tool === "security-audit" ? payload.lastCompletedActivity : null;
  if (actForSec || doneForSec) {
    return renderLaunchingCard({
      toolBadge: "4. Security Audit",
      title: actForSec?.title || `Running Defensive 360° Security Audit on ${payload.project.projectName || "your web app"}…`,
      projectName: payload.project.projectName || "Web App",
      platformLabel: payload.project.platformLabel || "Web App",
      scopeLabel: payload.securityAudit?.config?.scope || "repo-only",
      detail:
        actForSec?.detail ||
        "Scanning codebase, mapping access points, evaluating OWASP 2025 & ASVS 5.0 controls, and building your phased P0–P3 hardening plan.",
      elapsed: fmtElapsed(actForSec?.startedAt || doneForSec?.completedAt || payload.workflow?.confirmedAt),
      canMessage,
      resendBtnId: "btn-sec-start-full-audit",
      copyBtnId: "btn-copy-launch-prompt",
      guard,
      lastSentNote,
      percent: typeof actForSec?.percent === "number" ? actForSec.percent : null,
      step: actForSec?.step,
      etaText: actForSec?.etaText,
      steps: actForSec?.steps,
      completedBrief: doneForSec,
      autoSyncing: launchSync.autoSyncing,
      refreshMisses: launchSync.refreshMisses,
    });
  }

  return `
    <div class="mf-card" style="text-align:center;align-items:center;padding:32px 24px;">
      <span class="mf-status-pill mf-pill-royal">${ICONS.security} ${esc(tabName)}</span>
      <h3 class="mf-section-title" style="font-size:16.5px;">No security audit results yet</h3>
      <p class="mf-section-sub" style="max-width:480px;">
        Configure your scope on <strong>1. Scope</strong> and run a deterministic scan or launch the full 6-phase defensive audit to populate findings, access points, posture checks, and your hardening plan.
      </p>
      <button type="button" class="mf-btn mf-btn-primary" data-sec-view="setup">
        Go to 1. Scope →
      </button>
    </div>
  `;
}

function renderFindingsTab(
  payload: SuitePayload,
  ui: SecUiState,
  canMessage: boolean,
  guard: ActionGuardState
): string {
  const sec = payload.securityAudit;
  const report = sec?.report;
  if (!sec?.hasReport || !report) return "";

  const findings: SecurityFinding[] = Array.isArray(report.findings) ? report.findings : [];
  const incomplete = isReportIncomplete(report);
  const incompleteDetails = Array.from(
    new Set(
      [
        ...(Array.isArray(report.scan_errors) ? report.scan_errors : []),
        ...(Array.isArray(report.warnings) ? report.warnings : []),
      ]
        .filter((msg): msg is string => typeof msg === "string" && msg.trim().length > 0)
        .map((msg) => msg.trim())
    )
  );
  const openFindings = findings.filter(isFindingOpen);
  const openCrit = openFindings.filter((f) => String(f.severity).toUpperCase() === "CRITICAL").length;
  const openHigh = openFindings.filter((f) => String(f.severity).toUpperCase() === "HIGH").length;
  const openMed = openFindings.filter((f) => String(f.severity).toUpperCase() === "MEDIUM").length;
  const openLow = openFindings.filter((f) => String(f.severity).toUpperCase() === "LOW").length;
  const resolvedCount = findings.length - openFindings.length;
  const openCritHigh = openCrit + openHigh;

  const counts = {
    ALL: findings.length,
    CRITICAL: findings.filter((f) => String(f.severity).toUpperCase() === "CRITICAL").length,
    HIGH: findings.filter((f) => String(f.severity).toUpperCase() === "HIGH").length,
    MEDIUM: findings.filter((f) => String(f.severity).toUpperCase() === "MEDIUM").length,
    LOW: findings.filter((f) => String(f.severity).toUpperCase() === "LOW").length,
  };

  const filtered = findings
    .filter((f) => {
      if (ui.severityFilter === "ALL") return true;
      return String(f.severity).toUpperCase() === ui.severityFilter;
    })
    .sort((a, b) => {
      const aResolved = isFindingOpen(a) ? 0 : 1;
      const bResolved = isFindingOpen(b) ? 0 : 1;
      if (aResolved !== bResolved) return aResolved - bResolved;
      const sa = SEVERITY_RANK[String(a.severity).toUpperCase()] ?? 9;
      const sb = SEVERITY_RANK[String(b.severity).toUpperCase()] ?? 9;
      if (sa !== sb) return sa - sb;
      return String(a.title).localeCompare(String(b.title));
    });

  const tone = gradeTone(report.overall_grade, report.overall_score);
  const diff = report.baseline_diff;
  const scoreDeltaPill = diff
    ? `<span class="mf-status-pill ${diff.score_delta > 0 ? "mf-pill-success" : diff.score_delta < 0 ? "mf-pill-danger" : ""}">${diff.score_delta > 0 ? `+${diff.score_delta}` : diff.score_delta} vs baseline</span>`
    : "";

  const domainEntries = Object.entries(report.domain_scores || {});
  const saveBaseBtn = guardedBtn("sec-save-baseline", guard, sec.hasBaseline ? "Update Baseline" : "Save as Baseline", {
    busyText: "Saving…",
    sentText: "Baseline Saved",
  });
  const wf = payload.workflow;
  const wfStartTs = Date.parse(wf.confirmedAt || "");
  const repTs = Date.parse(report.timestamp_utc || "");
  const actForSec = payload.activity?.active && payload.activity.tool === "security-audit";
  const isPreviousSecReport = Boolean(
    payload.project.sourceType !== "demo" &&
      !actForSec &&
      (!wf.confirmed ||
        (wf.stageStatus?.["security-audit"] !== "done" &&
          !Number.isNaN(wfStartTs) &&
          !Number.isNaN(repTs) &&
          repTs < wfStartTs - 5000))
  );
  const previousSecBanner = isPreviousSecReport
    ? `
      <div class="mf-stale-run-banner" id="sec-stale-report-banner" role="status">
        <div style="min-width:0;flex:1;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:2px;">
            <span class="mf-status-pill mf-pill-warning">Previous Report · Reference Only</span>
            ${report.timestamp_utc ? `<span class="mf-status-pill">${esc(fmtTime(report.timestamp_utc))}</span>` : ""}
          </div>
          <div style="font-size:12.5px;color:var(--mf-ink-primary);line-height:1.45;">
            These security findings are from an earlier scan on disk — this fresh session has not run a new Security Audit yet.
          </div>
        </div>
        <button type="button" class="mf-btn mf-btn-primary mf-btn-compact" data-sec-view="setup">
          Run Fresh Scan on 1. Scope →
        </button>
      </div>
    `
    : "";

  return `
    ${previousSecBanner}
    <!-- 4-Card KPI Strip -->
    <div class="mf-kpi-grid">
      <div class="mf-card">
        <div class="mf-kpi-label">Security Grade</div>
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
          <span class="mf-sec-grade-badge mf-sec-grade-badge--${tone}" ${incomplete ? 'style="font-size:12px;letter-spacing:0.02em;padding:0 10px;"' : ""}>${esc(report.overall_grade || "—")}</span>
          <div>
            <div class="mf-kpi-value">${report.overall_score ?? 0}<span style="font-size:13px;font-weight:600;color:var(--mf-ink-muted);">/100</span></div>
            ${scoreDeltaPill}
          </div>
        </div>
      </div>

      <div class="mf-card">
        <div class="mf-kpi-label">Critical / High</div>
        <div class="mf-kpi-value" style="color:${openCritHigh > 0 || incomplete ? "var(--mf-danger)" : "var(--mf-success)"};">${openCritHigh}</div>
        <div class="mf-kpi-sub">${incomplete && openCritHigh === 0 ? "Incomplete scan — target unverified" : `${openCrit} Critical · ${openHigh} High open`}</div>
      </div>

      <div class="mf-card">
        <div class="mf-kpi-label">Medium / Low</div>
        <div class="mf-kpi-value">${openMed + openLow}</div>
        <div class="mf-kpi-sub">${openMed} Medium · ${openLow} Low${resolvedCount > 0 ? ` · ${resolvedCount} resolved` : ""}</div>
      </div>

      <div class="mf-card">
        <div class="mf-kpi-label">Files / Requests</div>
        <div class="mf-kpi-value">${report.files_scanned ?? 0}</div>
        <div class="mf-kpi-sub">
          ${report.passive_requests_made ?? 0} passive req${report.passive_requests_made === 1 ? "" : "s"}
          ${
            diff
              ? `<div style="margin-top:4px;display:flex;gap:4px;flex-wrap:wrap;">
                  <span class="mf-status-pill ${diff.new_count > 0 ? "mf-pill-danger" : "mf-pill-success"}" style="height:20px;font-size:10px;padding:0 7px;">${diff.new_count} new</span>
                  <span class="mf-status-pill mf-pill-success" style="height:20px;font-size:10px;padding:0 7px;">${diff.closed_count} closed</span>
                </div>`
              : ""
          }
        </div>
      </div>
    </div>

    ${
      incomplete && findings.length > 0
        ? `
        <div class="mf-card" role="alert" data-sec-incomplete="true" style="border-color:rgba(185, 28, 28, 0.36);background:var(--mf-danger-soft);gap:8px;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="mf-status-pill mf-pill-danger">Scan Incomplete</span>
            <strong style="font-size:14px;color:var(--mf-danger);">Scan Incomplete — Target Unreachable or Blocked</strong>
          </div>
          <div style="font-size:12.5px;color:var(--mf-ink-strong);line-height:1.5;">
            ${
              incompleteDetails.length > 0
                ? esc(incompleteDetails.join(" · "))
                : "One or more primary audit targets could not be scanned. Zero findings does NOT mean the target is secure — check the target URL or repository path on 1. Scope and re-run."
            }
          </div>
        </div>
      `
        : ""
    }

    ${
      (report.detected_stack?.length || 0) > 0 || (!incomplete && (report.warnings?.length || 0) > 0)
        ? `
        <div class="mf-card-subtle" style="gap:8px;">
          ${
            (report.detected_stack?.length || 0) > 0
              ? `<div class="mf-chip-list">
                  <span style="font-size:11.5px;font-weight:700;color:var(--mf-ink-muted);align-self:center;">Detected Stack:</span>
                  ${report.detected_stack.map((s) => `<span class="mf-chip">${esc(s)}</span>`).join("")}
                  ${(report.external_tools_used || []).map((t) => `<span class="mf-chip mf-mono">${esc(t)}</span>`).join("")}
                </div>`
              : ""
          }
          ${
            !incomplete && (report.warnings?.length || 0) > 0
              ? `<div style="font-size:12px;color:var(--mf-warning);line-height:1.45;">
                  <strong>Audit Notes:</strong> ${report.warnings.map((w) => esc(w)).join(" · ")}
                </div>`
              : ""
          }
        </div>
      `
        : ""
    }

    ${(() => {
      const rv = sec.remediationVerification;
      const fixedCount = findings.filter((f) => f.status === "fixed").length;
      if (!rv || (!rv.hasReceipt && fixedCount === 0)) return "";
      const stageLabel = (s: string) =>
        s === "build"
          ? "Build"
          : s === "tests"
            ? "Tests"
            : s === "smoke"
              ? "Smoke"
              : s === "browser_smoke"
                ? "Browser / CSP"
                : s === "security_rescan"
                  ? "Security Re-Scan"
                  : s;
      const pillCls = rv.valid ? "mf-pill-success" : rv.code === "REMEDIATION_RECEIPT_STALE" ? "mf-pill-warning" : "mf-pill-danger";
      const pillText = rv.valid
        ? "Zero-Breakage Verified ✓"
        : rv.code === "REMEDIATION_RECEIPT_STALE"
          ? "Code Changed — Re-Verify"
          : rv.hasReceipt
            ? "Verification Failed"
            : "Unverified Fixes";
      const bt = rv.browserTotals;
      const browserDetail = bt
        ? `Live Browser (${bt.routes_checked ?? 0} route${bt.routes_checked === 1 ? "" : "s"}): ${bt.csp_violations ?? 0} CSP · ${bt.console_errors ?? 0} console · ${bt.http_errors ?? 0} HTTP · ${bt.broken_images ?? 0} broken img`
        : "";
      return `
        <div class="mf-card-subtle" data-sec-remediation-gate="${rv.valid ? "pass" : "warn"}" style="gap:6px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="mf-status-pill ${pillCls}">${esc(pillText)}</span>
              ${(rv.executedStages || [])
                .map((st) => {
                  const failed = (rv.failedStages || []).includes(st);
                  return `<span class="mf-chip ${failed ? "mf-pill-danger" : ""}">${esc(stageLabel(st))} ${failed ? "✕" : "✓"}</span>`;
                })
                .join("")}
            </div>
            ${
              rv.verifiedAt
                ? `<span class="mf-mono" style="font-size:11px;color:var(--mf-ink-muted);">${esc(rv.verifiedAt)}</span>`
                : ""
            }
          </div>
          <div style="font-size:12px;color:var(--mf-ink-secondary);line-height:1.45;">
            ${esc(browserDetail || rv.reason)}
          </div>
        </div>
      `;
    })()}

    <!-- Filter & Actions Bar (Primary Fix CTA lives in sticky bottom dock to avoid duplicate buttons) -->
    <div class="mf-card-subtle">
      <div class="mf-section-head">
        <div class="mf-pill-track mf-sec-filter-group" role="group" aria-label="Filter findings by severity">
          ${(["ALL", "CRITICAL", "HIGH", "MEDIUM", "LOW"] as const)
            .map((sev) => {
              const label = sev === "ALL" ? "All" : sev[0] + sev.slice(1).toLowerCase();
              return `<button type="button" class="mf-pill-item" data-sec-severity="${sev}" data-active="${ui.severityFilter === sev}">${label} (${counts[sev]})</button>`;
            })
            .join("")}
        </div>
        <div class="mf-action-grid">
          ${
            sec.reportPath
              ? `<button type="button" class="mf-btn mf-btn-frosted" data-open-file="${esc(sec.reportPath)}">Report .md ↗</button>`
              : ""
          }
          ${
            canMessage && !incomplete
              ? `<button type="button" class="mf-btn mf-btn-frosted" id="btn-sec-verify-in-ec">Verify in Error Checker →</button>`
              : ""
          }
          ${
            !incomplete
              ? `<button type="button" class="mf-btn mf-btn-frosted ${saveBaseBtn.extraCls}" id="btn-sec-save-baseline" ${saveBaseBtn.attrs}>
                  ${saveBaseBtn.html}
                </button>`
              : ""
          }
        </div>
      </div>
    </div>

    <!-- Finding Cards (Shown above OWASP domain breakdown so findings appear immediately above the fold) -->
    <div class="mf-sec-findings-list">
      ${
        filtered.length === 0
          ? incomplete && findings.length === 0
            ? `
            <div class="mf-card" role="alert" data-sec-incomplete="true" style="text-align:center;align-items:center;padding:28px 20px;border-color:rgba(185, 28, 28, 0.34);background:var(--mf-danger-soft);">
              <span class="mf-status-pill mf-pill-danger">Scan Incomplete</span>
              <div style="font-size:14px;font-weight:700;color:var(--mf-danger);">
                Scan Incomplete — Target Unreachable or Blocked
              </div>
              <div class="mf-kpi-sub" style="max-width:520px;color:var(--mf-ink-strong);">
                ${
                  incompleteDetails.length > 0
                    ? esc(incompleteDetails.join(" · "))
                    : "The audit did not complete scanning the target. Verify your URL or local repository path on 1. Scope and re-run."
                }
              </div>
              <button type="button" class="mf-btn mf-btn-frosted" data-sec-view="setup">
                Configure 1. Scope →
              </button>
            </div>
          `
            : `
            <div class="mf-card" style="text-align:center;align-items:center;padding:28px 20px;">
              <span class="mf-status-pill mf-pill-success">Clean ✓</span>
              <div style="font-size:14px;font-weight:700;color:var(--mf-ink-strong);">
                ${findings.length === 0 ? "Zero findings reported in this scan" : `No ${ui.severityFilter.toLowerCase()} findings match this filter`}
              </div>
              <div class="mf-kpi-sub">
                ${findings.length === 0 ? "Run the full 6-phase audit in chat to also review deep BOLA/BFLA and business-logic invariants." : "Switch the severity filter above to inspect other findings."}
              </div>
            </div>
          `
          : filtered
              .map((f) => {
                const stMeta = findingStatusMeta(f.status);
                const phase = normalizePhase(f.hardening_phase);
                return `
                  <article class="mf-sec-finding-card ${severityCardTone(f)}" data-sec-open-finding="${esc(f.fingerprint)}">
                    <div class="mf-section-head" style="align-items:flex-start;">
                      <div style="min-width:0;flex:1;display:flex;flex-direction:column;gap:6px;">
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                          <span class="mf-status-pill ${severityPillClass(f.severity)}">${esc(String(f.severity).toUpperCase())}</span>
                          <span class="mf-status-pill mf-pill-navy">${esc(phase)}</span>
                          <span class="mf-status-pill ${stMeta.cls}">${esc(stMeta.label)}</span>
                          ${f.origin === "agentic" ? `<span class="mf-status-pill mf-pill-royal">Agentic Review</span>` : ""}
                          <span class="mf-mono" style="font-size:11px;color:var(--mf-ink-muted);">${esc(f.rule_id)}</span>
                        </div>
                        <h4 class="mf-sec-finding-title">${esc(f.title)}</h4>
                        <div class="mf-mono" style="font-size:11.5px;color:var(--mf-ink-secondary);">${esc(f.location)}</div>
                      </div>
                      <button type="button" class="mf-btn mf-btn-frosted" data-sec-open-finding="${esc(f.fingerprint)}">
                        Inspect &amp; Remediate →
                      </button>
                    </div>

                    <div class="mf-chip-list">
                      ${f.owasp_2025 ? `<span class="mf-chip">${esc(f.owasp_2025)}</span>` : ""}
                      ${f.asvs_5 ? `<span class="mf-chip">ASVS ${esc(f.asvs_5)}</span>` : ""}
                      ${f.cwe ? `<span class="mf-chip">${esc(f.cwe)}</span>` : ""}
                      ${f.api_top10 ? `<span class="mf-chip">${esc(f.api_top10)}</span>` : ""}
                      ${f.llm_top10 ? `<span class="mf-chip">${esc(f.llm_top10)}</span>` : ""}
                    </div>

                    ${
                      f.evidence
                        ? `<div class="mf-sec-evidence-preview mf-mono">${esc(f.evidence)}</div>`
                        : ""
                    }
                  </article>
                `;
              })
              .join("")
      }
    </div>

    <!-- OWASP Domain Score Grid (Collapsible disclosure, collapsed by default when findings exist) -->
    ${
      domainEntries.length > 0
        ? `
        <details class="mf-card" ${findings.length === 0 ? "open" : ""}>
          <summary class="mf-section-head" style="cursor:pointer;list-style:none;">
            <div>
              <h3 class="mf-section-title">OWASP 2025 &amp; Security Domain Scores</h3>
              <p class="mf-section-sub">Per-domain posture (0–100) weighted by severity and confidence.</p>
            </div>
            <span class="mf-status-pill">${domainEntries.length} domains ▾</span>
          </summary>
          <div class="mf-sec-domain-grid" style="margin-top:12px;">
            ${domainEntries
              .map(([key, score]) => {
                const s = Math.max(0, Math.min(100, Number(score ?? 0)));
                const label = DOMAIN_LABELS[key] || formatKindLabel(key);
                return `
                  <div class="mf-sec-domain-card">
                    <div class="mf-sec-domain-head" style="align-items:flex-start;">
                      <span class="mf-sec-domain-name" style="white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere;line-height:1.35;">${esc(label)}</span>
                      <span class="mf-sec-domain-score">${s}/100</span>
                    </div>
                    <div class="mf-progress-track">
                      <div class="mf-progress-fill ${scoreBarClass(s)}" style="width:${s}%;"></div>
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
        </details>
      `
        : ""
    }
  `;
}

function renderSurfaceTab(payload: SuitePayload): string {
  const report = payload.securityAudit?.report;
  if (!report) return "";
  const aps: SecurityAccessPoint[] = Array.isArray(report.access_points) ? report.access_points : [];
  const highRiskUnverified = aps.filter((ap) => {
    const risk = String(ap.risk_tier || "").toUpperCase();
    const isHigh = risk === "CRITICAL" || risk === "HIGH";
    const isWeakAuth = ap.auth_detected === "unverified" || ap.auth_detected === "middleware_only";
    return isHigh && isWeakAuth;
  }).length;

  const sortedAps = [...aps].sort((a, b) => {
    const ra = SEVERITY_RANK[String(a.risk_tier).toUpperCase()] ?? 9;
    const rb = SEVERITY_RANK[String(b.risk_tier).toUpperCase()] ?? 9;
    if (ra !== rb) return ra - rb;
    const aa = a.auth_detected === "unverified" ? 0 : a.auth_detected === "middleware_only" ? 1 : 2;
    const ab = b.auth_detected === "unverified" ? 0 : b.auth_detected === "middleware_only" ? 1 : 2;
    if (aa !== ab) return aa - ab;
    return String(a.path_or_symbol).localeCompare(String(b.path_or_symbol));
  });

  return `
    <div class="mf-card">
      <div class="mf-section-head">
        <div>
          <h3 class="mf-section-title">Discovered Access Points &amp; Entry Surface (${aps.length})</h3>
          <p class="mf-section-sub">
            Every route, API handler, server action, webhook, upload, GraphQL, WebSocket, auth, and admin entry point detected across your web codebase.
          </p>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span class="mf-status-pill mf-pill-royal">${aps.length} Entry Point${aps.length === 1 ? "" : "s"}</span>
          ${
            highRiskUnverified > 0
              ? `<span class="mf-status-pill mf-pill-danger">${highRiskUnverified} High-Risk Unverified</span>`
              : `<span class="mf-status-pill mf-pill-success">Zero High-Risk Unverified ✓</span>`
          }
        </div>
      </div>

      <div class="mf-table-wrap">
        <table class="mf-table mf-table--responsive">
          <thead>
            <tr>
              <th>Kind</th>
              <th>Method &amp; Path</th>
              <th>Location</th>
              <th>Auth Guard</th>
              <th>Risk Tier</th>
            </tr>
          </thead>
          <tbody>
            ${
              sortedAps.length === 0
                ? `<tr><td colspan="5" data-cell-kind="empty" style="color:var(--mf-ink-muted);">No route or API access points were discovered (e.g. URL-only scan or static site).</td></tr>`
                : sortedAps
                    .map((ap) => {
                      const authMeta = authGuardMeta(ap.auth_detected);
                      const risk = String(ap.risk_tier || "MEDIUM").toUpperCase();
                      const highlightRow =
                        (risk === "CRITICAL" || risk === "HIGH") && authMeta.needsReview;
                      const loc = ap.line ? `${ap.file_path}:${ap.line}` : ap.file_path;
                      return `
                        <tr class="${highlightRow ? "mf-sec-row-alert" : ""}">
                          <td data-label="Kind">
                            <span class="mf-status-pill">${esc(formatKindLabel(ap.kind))}</span>
                          </td>
                          <td data-label="Method & Path" data-cell-kind="primary">
                            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                              <span class="mf-status-pill mf-pill-royal mf-mono" style="height:20px;font-size:10.5px;">${esc(ap.method || "ALL")}</span>
                              <strong class="mf-mono" style="color:var(--mf-ink-strong);">${esc(ap.path_or_symbol)}</strong>
                            </div>
                            ${
                              ap.notes || ap.framework
                                ? `<div style="font-size:11.5px;color:var(--mf-ink-secondary);margin-top:2px;">${esc([ap.framework, ap.notes].filter(Boolean).join(" · "))}</div>`
                                : ""
                            }
                          </td>
                          <td data-label="Location">
                            <span class="mf-mono" style="font-size:11.5px;color:var(--mf-ink-secondary);">${esc(loc)}</span>
                          </td>
                          <td data-label="Auth Guard">
                            <span class="mf-status-pill ${authMeta.cls}">${esc(authMeta.label)}</span>
                          </td>
                          <td data-label="Risk Tier">
                            <span class="mf-status-pill ${severityPillClass(risk)}">${esc(risk)}</span>
                          </td>
                        </tr>
                      `;
                    })
                    .join("")
            }
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderPostureTab(payload: SuitePayload): string {
  const report = payload.securityAudit?.report;
  if (!report) return "";
  const checks: SecurityPostureCheck[] = Array.isArray(report.posture_checks) ? report.posture_checks : [];

  if (checks.length === 0) {
    return `
      <div class="mf-card" style="text-align:center;align-items:center;padding:28px 20px;">
        <span class="mf-status-pill mf-pill-royal">Passive Posture Checks</span>
        <div style="font-size:14px;font-weight:700;color:var(--mf-ink-strong);">No passive perimeter checks recorded yet</div>
        <div class="mf-kpi-sub" style="max-width:500px;">
          Include a Live HTTPS URL on <strong>1. Scope</strong> to inspect TLS, HTTP security headers, CSP, cookies, CORS, HTML hygiene, and DNS (CAA/SPF/DMARC/DNSSEC).
        </div>
        <button type="button" class="mf-btn mf-btn-frosted" data-sec-view="setup">Configure Scope →</button>
      </div>
    `;
  }

  const grouped = new Map<string, SecurityPostureCheck[]>();
  for (const pc of checks) {
    const cat = String(pc.category || "repo_hygiene").toLowerCase();
    const list = grouped.get(cat) || [];
    list.push(pc);
    grouped.set(cat, list);
  }

  const orderedCategories = [
    ...POSTURE_CATEGORY_ORDER.filter((c) => grouped.has(c)),
    ...Array.from(grouped.keys()).filter((c) => !POSTURE_CATEGORY_ORDER.includes(c)),
  ];

  return `
    <div style="display:flex;flex-direction:column;gap:16px;">
      ${orderedCategories
        .map((cat) => {
          const items = grouped.get(cat) || [];
          const meta = POSTURE_CATEGORY_META[cat] || {
            title: formatKindLabel(cat),
            subtitle: "Passive defensive posture checks.",
          };
          const passCnt = items.filter((i) => String(i.status).toUpperCase() === "PASS").length;
          const failCnt = items.filter((i) => String(i.status).toUpperCase() === "FAIL").length;
          const warnCnt = items.filter((i) => String(i.status).toUpperCase() === "WARN").length;
          return `
            <section class="mf-card">
              <div class="mf-section-head">
                <div>
                  <h3 class="mf-section-title">${esc(meta.title)}</h3>
                  <p class="mf-section-sub">${esc(meta.subtitle)}</p>
                </div>
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  ${passCnt > 0 ? `<span class="mf-status-pill mf-pill-success">${passCnt} Pass</span>` : ""}
                  ${warnCnt > 0 ? `<span class="mf-status-pill mf-pill-warning">${warnCnt} Warn</span>` : ""}
                  ${failCnt > 0 ? `<span class="mf-status-pill mf-pill-danger">${failCnt} Fail</span>` : ""}
                </div>
              </div>
              <div class="mf-sec-posture-list">
                ${items
                  .map(
                    (pc) => `
                    <div class="mf-sec-posture-row">
                      <div class="mf-sec-posture-main">
                        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                          <span class="mf-status-pill ${posturePillClass(pc.status)}">${esc(String(pc.status).toUpperCase())}</span>
                          <strong style="font-size:13px;color:var(--mf-ink-strong);">${esc(pc.name)}</strong>
                        </div>
                        <div style="font-size:12.5px;color:var(--mf-ink-primary);line-height:1.45;">${esc(pc.detail)}</div>
                        ${
                          pc.recommendation
                            ? `<div style="font-size:12px;color:var(--mf-ink-secondary);line-height:1.42;"><strong>Recommendation:</strong> ${esc(pc.recommendation)}</div>`
                            : ""
                        }
                      </div>
                    </div>
                  `
                  )
                  .join("")}
              </div>
            </section>
          `;
        })
        .join("")}
    </div>
  `;
}

function renderPlanTab(
  payload: SuitePayload,
  canMessage: boolean,
  guard: ActionGuardState
): string {
  const report = payload.securityAudit?.report;
  if (!report) return "";
  const findings: SecurityFinding[] = Array.isArray(report.findings) ? report.findings : [];

  const byPhase: Record<"P0" | "P1" | "P2" | "P3", SecurityFinding[]> = {
    P0: [],
    P1: [],
    P2: [],
    P3: [],
  };
  for (const f of findings) {
    byPhase[normalizePhase(f.hardening_phase)].push(f);
  }
  const openP0Count = byPhase.P0.filter(isFindingOpen).length;
  const openActionableCount = findings.filter((f) => {
    const sev = String(f.severity || "").toUpperCase();
    return isFindingOpen(f) && (sev === "CRITICAL" || sev === "HIGH" || sev === "MEDIUM" || sev === "LOW");
  }).length;
  const openAnyCount = findings.filter(isFindingOpen).length;
  const fixAllPlanBtn = guardedBtn(
    "sec-fix-all",
    guard,
    openActionableCount > 0 ? `Fix All ${openActionableCount} Flaws →` : "Fix All Security Flaws →",
    {
      busyText: "Sending…",
      sentText: "Sent to Thread",
      sendsPrompt: true,
    }
  );
  const fixPlanBtn = guardedBtn("sec-fix-p0-plan", guard, "Implement Phase 0 Fixes →", {
    busyText: "Sending…",
    sentText: "Sent to Thread",
    sendsPrompt: true,
  });

  return `
    <div class="mf-card">
      <div class="mf-section-head">
        <div>
          <h3 class="mf-section-title">Phased Defense-in-Depth Hardening Plan (P0 → P3)</h3>
          <p class="mf-section-sub">
            Findings grouped by urgency and remediation window so you eliminate immediate critical exposures before layering longer-term ASVS 5.0 controls.
          </p>
        </div>
        ${
          canMessage
            ? `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                ${
                  openP0Count > 0
                    ? `<button type="button" class="mf-btn mf-btn-frosted ${fixPlanBtn.extraCls}" id="btn-sec-fix-p0-plan" ${fixPlanBtn.attrs}>
                        ${fixPlanBtn.html}
                      </button>`
                    : ""
                }
                <button type="button" class="mf-btn mf-btn-primary ${fixAllPlanBtn.extraCls}" id="btn-sec-fix-all-plan" ${openAnyCount === 0 ? "disabled" : fixAllPlanBtn.attrs}>
                  ${fixAllPlanBtn.html}
                </button>
              </div>`
            : ""
        }
      </div>
      ${
        openP0Count === 0 && openAnyCount > 0
          ? `<div class="mf-mode-hint"><strong>Phase 0 is clear ✓</strong> Clicking "Implement Phase 0 Fixes in Thread →" will target your highest-priority open P1/P2 hardening items next.</div>`
          : ""
      }
    </div>

    <div style="display:flex;flex-direction:column;gap:16px;">
      ${PHASE_META.map((phase) => {
        const items = byPhase[phase.id];
        const openItems = items.filter(isFindingOpen);
        const doneItems = items.length - openItems.length;
        return `
          <section class="mf-sec-phase-card mf-sec-phase-card--${phase.tone}">
            <div class="mf-section-head">
              <div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <h4 class="mf-section-title">${esc(phase.title)} · ${esc(phase.window)}</h4>
                  <span class="mf-status-pill ${openItems.length > 0 ? (phase.tone === "danger" ? "mf-pill-danger" : phase.tone === "warning" ? "mf-pill-warning" : "mf-pill-royal") : "mf-pill-success"}">
                    ${openItems.length} Open${doneItems > 0 ? ` · ${doneItems} Resolved` : ""}
                  </span>
                </div>
                <p class="mf-section-sub">${esc(phase.desc)}</p>
              </div>
            </div>

            ${
              items.length === 0
                ? `<div class="mf-card-subtle" style="padding:12px;"><span class="mf-kpi-sub">No findings assigned to ${esc(phase.id)} ✓</span></div>`
                : `
                <div class="mf-sec-phase-list">
                  ${items
                    .map((f) => {
                      const stMeta = findingStatusMeta(f.status);
                      return `
                        <div class="mf-sec-phase-row">
                          <div style="min-width:0;flex:1;display:flex;flex-direction:column;gap:4px;">
                            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                              <span class="mf-status-pill ${severityPillClass(f.severity)}" style="height:20px;font-size:10px;padding:0 7px;">${esc(String(f.severity).toUpperCase())}</span>
                              <span class="mf-status-pill ${stMeta.cls}" style="height:20px;font-size:10px;padding:0 7px;">${esc(stMeta.label)}</span>
                              <strong style="font-size:13px;color:var(--mf-ink-strong);">${esc(f.title)}</strong>
                            </div>
                            <div class="mf-mono" style="font-size:11px;color:var(--mf-ink-muted);">${esc(f.location)}</div>
                            <div style="font-size:12px;color:var(--mf-ink-secondary);line-height:1.42;">${esc(f.remediation)}</div>
                          </div>
                          <button type="button" class="mf-btn mf-btn-frosted mf-btn-compact" data-sec-open-finding="${esc(f.fingerprint)}">
                            Inspect →
                          </button>
                        </div>
                      `;
                    })
                    .join("")}
                </div>
              `
            }
          </section>
        `;
      }).join("")}
    </div>
  `;
}

export function renderSecurityAuditWorkspace(
  payload: SuitePayload,
  ui: SecUiState,
  canMessage: boolean,
  guard: ActionGuardState = EMPTY_GUARD,
  lastSentNote = "",
  launchSync: { autoSyncing?: boolean; refreshMisses?: number } = {}
): string {
  // Strictly Web Apps Only!
  if (payload.project.platform !== "web" || payload.securityAudit?.supported === false) {
    return renderNonWebCard(payload);
  }

  const sec = payload.securityAudit;
  const report = sec?.report || null;
  const findingsCount = report?.findings?.length || 0;
  const surfaceCount = report?.access_points?.length || 0;

  let bodyHtml = "";
  if (ui.view === "setup") {
    bodyHtml = renderScopeTab(payload, ui, canMessage, guard);
  } else if (!sec?.hasReport || !report) {
    const tabTitle =
      ui.view === "findings"
        ? "2. Findings"
        : ui.view === "surface"
          ? "3. Access Points"
          : ui.view === "posture"
            ? "4. Posture"
            : "5. Hardening Plan";
    bodyHtml = renderNoReportPlaceholder(payload, tabTitle, canMessage, guard, lastSentNote, launchSync);
  } else if (ui.view === "findings") {
    bodyHtml = renderFindingsTab(payload, ui, canMessage, guard);
  } else if (ui.view === "surface") {
    bodyHtml = renderSurfaceTab(payload);
  } else if (ui.view === "posture") {
    bodyHtml = renderPostureTab(payload);
  } else {
    bodyHtml = renderPlanTab(payload, canMessage, guard);
  }

  return `
    <div class="mf-section-head">
      <div class="mf-pill-track" role="tablist" aria-label="Security Audit Views" data-soft-refract="true" data-radius="9999" data-blur="16" data-disp="6">
        <button type="button" class="mf-pill-item" role="tab" aria-selected="${ui.view === "setup"}" data-sec-view="setup" data-active="${ui.view === "setup"}">
          1. Scope
        </button>
        <button type="button" class="mf-pill-item" role="tab" aria-selected="${ui.view === "findings"}" data-sec-view="findings" data-active="${ui.view === "findings"}">
          2. Findings (${findingsCount})
        </button>
        <button type="button" class="mf-pill-item" role="tab" aria-selected="${ui.view === "surface"}" data-sec-view="surface" data-active="${ui.view === "surface"}">
          3. Access Points (${surfaceCount})
        </button>
        <button type="button" class="mf-pill-item" role="tab" aria-selected="${ui.view === "posture"}" data-sec-view="posture" data-active="${ui.view === "posture"}">
          4. Posture
        </button>
        <button type="button" class="mf-pill-item" role="tab" aria-selected="${ui.view === "plan"}" data-sec-view="plan" data-active="${ui.view === "plan"}">
          5. Hardening Plan
        </button>
      </div>
    </div>

    ${bodyHtml}
  `;
}

export function renderSecFindingDrawer(
  payload: SuitePayload,
  ui: SecUiState,
  canMessage: boolean,
  guard: ActionGuardState = EMPTY_GUARD
): string {
  if (!ui.drawerFingerprint || payload.project.platform !== "web") return "";
  const findings: SecurityFinding[] = payload.securityAudit?.report?.findings || [];
  const finding = findings.find((f) => f.fingerprint === ui.drawerFingerprint);
  if (!finding) return "";

  const stMeta = findingStatusMeta(finding.status);
  const phase = normalizePhase(finding.hardening_phase);
  const fixOneBtn = guardedBtn(`sec-fix-one:${finding.fingerprint}`, guard, "Fix This Finding in Thread →", {
    busyText: "Sending…",
    sentText: "Sent to Thread",
    sendsPrompt: true,
  });
  const markFixedBtn = guardedBtn(`sec-status:${finding.fingerprint}:fixed`, guard, "Mark Fixed ✓", {
    busyText: "Saving…",
    sentText: "Fixed",
  });
  const markFpBtn = guardedBtn(`sec-status:${finding.fingerprint}:false-positive`, guard, "Dismiss False Positive", {
    busyText: "Saving…",
    sentText: "Dismissed",
  });
  const reopenBtn = guardedBtn(`sec-status:${finding.fingerprint}:open`, guard, "Re-Open Finding", {
    busyText: "Saving…",
    sentText: "Re-Opened",
  });

  const refs: string[] = Array.isArray(finding.references) ? finding.references.filter(Boolean) : [];

  return `
    <div class="mf-backdrop" id="sec-drawer-backdrop">
      <div class="mf-drawer" role="dialog" aria-label="${esc(finding.title)} Remediation">
        <div class="mf-drawer-head">
          <div style="min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="mf-status-pill ${severityPillClass(finding.severity)}">${esc(String(finding.severity).toUpperCase())}</span>
              <span class="mf-status-pill mf-pill-navy">${esc(phase)}</span>
              <span class="mf-status-pill ${stMeta.cls}">${esc(stMeta.label)}</span>
              <span class="mf-status-pill">${finding.origin === "agentic" ? "Agentic Review" : "Automated"}</span>
              <span class="mf-mono" style="font-size:11px;color:var(--mf-ink-muted);">${esc(finding.rule_id)}</span>
            </div>
            <h3 class="mf-section-title" style="margin-top:8px;font-size:15.5px;">${esc(finding.title)}</h3>
          </div>
          <button type="button" class="mf-icon-btn" id="btn-sec-close-drawer" aria-label="Close drawer">✕</button>
        </div>

        <div class="mf-drawer-body">
          <!-- Location & Standards -->
          <div class="mf-sec-drawer-section">
            <div class="mf-kpi-label">Location</div>
            <div class="mf-mono" style="font-size:12.5px;color:var(--mf-ink-strong);">${esc(finding.location)}</div>
            <div class="mf-chip-list" style="margin-top:4px;">
              ${finding.owasp_2025 ? `<span class="mf-chip">${esc(finding.owasp_2025)}</span>` : ""}
              ${finding.asvs_5 ? `<span class="mf-chip">ASVS ${esc(finding.asvs_5)}</span>` : ""}
              ${finding.cwe ? `<span class="mf-chip">${esc(finding.cwe)}</span>` : ""}
              ${finding.api_top10 ? `<span class="mf-chip">${esc(finding.api_top10)}</span>` : ""}
              ${finding.llm_top10 ? `<span class="mf-chip">${esc(finding.llm_top10)}</span>` : ""}
              ${finding.confidence ? `<span class="mf-chip">Confidence: ${esc(finding.confidence)}</span>` : ""}
              ${finding.source ? `<span class="mf-chip">${esc(formatKindLabel(finding.source))}</span>` : ""}
            </div>
          </div>

          <!-- Redacted Evidence -->
          ${
            finding.evidence
              ? `
              <div class="mf-sec-drawer-section">
                <div class="mf-kpi-label">Redacted Evidence</div>
                <pre class="mf-code-block">${esc(finding.evidence)}</pre>
              </div>
            `
              : ""
          }

          <!-- Theoretical Attack Vector -->
          <div class="mf-card-subtle">
            <div class="mf-kpi-label">Theoretical Attack Vector (Defensive Analysis)</div>
            <div style="font-size:12.5px;color:var(--mf-ink-primary);line-height:1.52;">
              ${esc(finding.attack_vector || "Weakness may allow unauthorized access, data exposure, or integrity violation if unmitigated.")}
            </div>
          </div>

          <!-- Concrete Defensive Remediation -->
          <div class="mf-card" style="border-color:rgba(4, 120, 87, 0.30);background:var(--mf-success-soft);">
            <div class="mf-kpi-label" style="color:var(--mf-success);">Concrete Defensive Remediation</div>
            <div style="font-size:12.5px;color:var(--mf-ink-strong);line-height:1.55;">
              ${esc(finding.remediation || "Apply strict server-side validation, least-privilege authorization, and defense-in-depth headers.")}
            </div>
          </div>

          ${
            finding.statusNote
              ? `
              <div class="mf-card-subtle">
                <div class="mf-kpi-label">Verification Note</div>
                <div style="font-size:12.5px;color:var(--mf-ink-primary);line-height:1.45;">${esc(finding.statusNote)}</div>
              </div>
            `
              : ""
          }

          <!-- References -->
          ${
            refs.length > 0
              ? `
              <div class="mf-sec-drawer-section">
                <div class="mf-kpi-label">Standards &amp; References</div>
                <div class="mf-chip-list">
                  ${refs
                    .map((ref) =>
                      /^https?:\/\//i.test(ref)
                        ? `<button type="button" class="mf-source-link" data-open-link="${esc(ref)}">${esc(ref.replace(/^https?:\/\//i, "").slice(0, 48))} ↗</button>`
                        : `<span class="mf-chip">${esc(ref)}</span>`
                    )
                    .join("")}
                </div>
              </div>
            `
              : ""
          }

          <!-- Actions -->
          <div class="mf-sec-drawer-actions">
            ${
              canMessage
                ? `<button type="button" class="mf-btn mf-btn-primary ${fixOneBtn.extraCls}" data-sec-fix-one="${esc(finding.fingerprint)}" ${fixOneBtn.attrs}>
                    ${fixOneBtn.html}
                  </button>`
                : ""
            }
            ${
              finding.status !== "fixed"
                ? `<button type="button" class="mf-btn mf-btn-success ${markFixedBtn.extraCls}" data-sec-mark-status="fixed" data-sec-fingerprint="${esc(finding.fingerprint)}" ${markFixedBtn.attrs}>
                    ${markFixedBtn.html}
                  </button>`
                : ""
            }
            ${
              finding.status !== "false-positive"
                ? `<button type="button" class="mf-btn mf-btn-frosted ${markFpBtn.extraCls}" data-sec-mark-status="false-positive" data-sec-fingerprint="${esc(finding.fingerprint)}" ${markFpBtn.attrs}>
                    ${markFpBtn.html}
                  </button>`
                : ""
            }
            ${
              finding.status === "fixed" || finding.status === "false-positive"
                ? `<button type="button" class="mf-btn mf-btn-frosted ${reopenBtn.extraCls}" data-sec-mark-status="open" data-sec-fingerprint="${esc(finding.fingerprint)}" ${reopenBtn.attrs}>
                    ${reopenBtn.html}
                  </button>`
                : ""
            }
          </div>
        </div>
      </div>
    </div>
  `;
}

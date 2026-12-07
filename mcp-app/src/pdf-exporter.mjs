/**
 * pdf-exporter.mjs — Wildwood Design System v2027.4 Print-Quality PDF Exporter for Builder Suite Optimizer
 *
 * Generates a beautifully formatted, self-contained HTML report matching Builder Suite's
 * Midnight Navy & Alabaster Frost aesthetic and renders it to a crisp vector PDF using
 * locally installed Chrome / Chromium / Edge (`--print-to-pdf`). Falls back cleanly to a
 * print-ready standalone HTML file if no Chromium binary is installed.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";

function esc(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function slugify(str) {
  return (
    String(str || "project")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "project"
  );
}

function isCompositeIndexUnit(unit, metricName) {
  return /\bindex\b|x0\s*=\s*100|composite|weighted/i.test(`${unit || ""} ${metricName || ""}`);
}

function formatGainBadge(f) {
  const raw = String(f?.roi_verdict || "").trim();
  const norm = raw.toLowerCase();
  if (norm === "high" || norm === "high roi" || norm === "high gain" || norm === "strong") {
    return { label: "High Gain", cls: "pill-success" };
  }
  if (norm === "medium" || norm === "med" || norm === "moderate" || norm === "medium roi" || norm === "moderate gain") {
    return { label: "Moderate Gain", cls: "pill-royal" };
  }
  if (norm === "low" || norm === "small" || norm === "low roi" || norm === "small gain") {
    return { label: "Small Gain", cls: "pill-warning" };
  }
  if (norm === "skip" || norm === "none" || norm === "noise" || f?.recommended === false) {
    return { label: "Skip (Low ROI)", cls: "pill-warning" };
  }
  return {
    label: raw || (f?.recommended ? "High Gain" : "Skip (Low ROI)"),
    cls: f?.recommended ? "pill-success" : "pill-warning",
  };
}

function formatReadableDate(iso) {
  if (!iso) return new Date().toLocaleString();
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function findChromeBinary() {
  const candidates =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        ]
      : process.platform === "win32"
        ? [
            path.join(process.env["PROGRAMFILES"] || "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
            path.join(process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
            path.join(process.env["LOCALAPPDATA"] || "", "Google", "Chrome", "Application", "chrome.exe"),
            path.join(process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", "Microsoft", "Edge", "Application", "msedge.exe"),
          ]
        : [
            "/usr/bin/google-chrome",
            "/usr/bin/google-chrome-stable",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/snap/bin/chromium",
          ];

  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

export function buildOptimizerReportHtml({ project, workflow, optimizer }) {
  const projectName = optimizer?.contract?.project_name || project?.projectName || "Project";
  const platformLabel = project?.platformLabel || project?.platform || "App";
  const scopeLabel =
    workflow?.optimizerScope === "entire-app"
      ? "Entire App Scope"
      : workflow?.tools?.featureBuilder
        ? "Task-Related Area Scope"
        : "Focused Module Scope";

  const dossier = optimizer?.research_dossier || null;
  const survey = dossier?.codebase_survey || null;
  const findings = Array.isArray(dossier?.research_findings) ? dossier.research_findings : [];
  const rejected = Array.isArray(dossier?.rejected_ideas) ? dossier.rejected_ideas : [];
  const stats = dossier?.stats || {};
  const items = Array.isArray(optimizer?.discovery?.items) ? optimizer.discovery.items : [];
  const options = Array.isArray(optimizer?.discovery?.options) ? optimizer.discovery.options : [];
  const goals = optimizer?.goals || null;
  const forecasts = Array.isArray(goals?.project_forecasts) ? goals.project_forecasts : [];
  const wins = Array.isArray(optimizer?.wins) ? optimizer.wins : [];

  const unit = String(goals?.unit || "").trim();
  const isComposite = isCompositeIndexUnit(unit, goals?.metric_name);
  const isMinimize = String(goals?.direction || "").toLowerCase() === "minimize";

  let baselineText = "Not measured yet";
  if (optimizer?.baseline_raw_median != null && !isComposite) {
    baselineText = `${optimizer.baseline_raw_median}${unit ? ` ${unit}` : ""}`;
  } else if (forecasts.length > 0) {
    baselineText = `${forecasts.length} target${forecasts.length === 1 ? "" : "s"} measured`;
  } else if (goals?.baseline_value != null && !isComposite) {
    baselineText = `${goals.baseline_value}${unit ? ` ${unit}` : ""}`;
  }

  let bestText = "Not run yet";
  if (optimizer?.best_lcb?.median_raw_score != null) {
    if (isComposite && optimizer?.baseline_raw_median) {
      const base = Number(optimizer.baseline_raw_median);
      const best = Number(optimizer.best_lcb.median_raw_score);
      const pct = base > 0 ? Math.round(((isMinimize ? base - best : best - base) / base) * 100) : 0;
      bestText = `${pct}% avg ${isMinimize ? "reduction" : "speedup"}`;
    } else {
      bestText = `${optimizer.best_lcb.median_raw_score}${unit ? ` ${unit}` : ""}`;
    }
  }

  const modestPct = Math.round(Math.abs(Number(goals?.modest?.pct_improvement ?? 0)));
  const ambitiousPct = Math.round(Math.abs(Number(goals?.ambitious?.pct_improvement ?? 0)));
  const modestPill = isComposite
    ? `~${modestPct}% avg ${isMinimize ? "reduction" : "speedup"}`
    : `${goals?.baseline_value ?? ""} → ${goals?.modest?.target_value ?? ""} ${unit} (${isMinimize ? "-" : "+"}${modestPct}%)`.trim();
  const ambitiousPill = isComposite
    ? `~${ambitiousPct}% avg ${isMinimize ? "reduction" : "speedup"}`
    : `${goals?.baseline_value ?? ""} → ${goals?.ambitious?.target_value ?? ""} ${unit} (${isMinimize ? "-" : "+"}${ambitiousPct}%)`.trim();

  const recordedAt = formatReadableDate(optimizer?.assessment_recorded_at || optimizer?.updated_at);
  const exportedAt = formatReadableDate(new Date().toISOString());

  const targetsHtml = items.length
    ? `
    <section class="section">
      <div class="section-head">
        <h2>1. Research-Backed Optimization Targets (${items.length})</h2>
        ${
          options.length
            ? `<div class="chip-row">${options
                .map((o) => `<span class="pill pill-royal">${esc(o.label || o.id)} (${(o.includes_items || []).length})</span>`)
                .join("")}</div>`
            : ""
        }
      </div>
      <div class="card-grid-2">
        ${items
          .map((it, idx) => {
            const mechs = Array.isArray(it.researched_mechanisms) ? it.researched_mechanisms : [];
            return `
            <article class="card avoid-break">
              <div class="card-head">
                <div class="card-title"><span class="idx-badge">${idx + 1}</span>${esc(it.title || it.id)}</div>
                <span class="pill pill-royal">${esc(it.category || "codebase")}</span>
              </div>
              <p class="body-text">${esc(it.benchmark_summary || "")}</p>
              ${
                mechs.length
                  ? `
                  <div class="sub-box">
                    <div class="mini-label">Researched Lossless Approach</div>
                    <ul class="bullet-list">
                      ${mechs.map((m) => `<li>${esc(m)}</li>`).join("")}
                    </ul>
                  </div>
                `
                  : ""
              }
              <div class="card-foot">
                <span class="mono">${esc(it.benchmark_metric || "")}${it.direction ? ` (${esc(it.direction)})` : ""}</span>
                <span class="pill">${it.may_affect_output_quality ? "Lossless Guarded" : "Pure Speed"}</span>
              </div>
            </article>
          `;
          })
          .join("")}
      </div>
    </section>
  `
    : "";

  const roiHtml =
    forecasts.length || goals
      ? `
    <section class="section">
      <h2>2. Measured Baselines &amp; Expected Performance Gains</h2>
      ${
        forecasts.length
          ? `
        <table class="roi-table">
          <thead>
            <tr>
              <th style="width:36%;">Target &amp; Lossless Mechanism</th>
              <th style="width:24%;">Measured Baseline</th>
              <th style="width:26%;">Expected Improvement</th>
              <th style="width:14%;">Performance Gains</th>
            </tr>
          </thead>
          <tbody>
            ${forecasts
              .map((f) => {
                const badge = formatGainBadge(f);
                return `
                <tr class="avoid-break">
                  <td>
                    <div class="td-title">${esc(f.title || f.id)}</div>
                    <div class="td-sub">${esc(f.expected_gain_summary || "")}</div>
                  </td>
                  <td class="mono">${esc(f.baseline_display || "—")}</td>
                  <td>
                    <div><strong>Modest:</strong> ${esc(f.modest_display || "—")}</div>
                    <div style="color:#153d72;margin-top:2px;"><strong>Ambitious:</strong> ${esc(f.ambitious_display || "—")}</div>
                  </td>
                  <td><span class="pill ${badge.cls}">${esc(badge.label)}</span></td>
                </tr>
              `;
              })
              .join("")}
          </tbody>
        </table>
      `
          : ""
      }

      ${
        goals
          ? `
        <div class="card-grid-2" style="margin-top:12px;">
          <div class="card avoid-break">
            <div class="card-head">
              <div>
                <div class="mini-label">Option 1 · Faster &amp; Lower Risk</div>
                <div class="card-title">Modest — Quick, High-Certainty Wins</div>
              </div>
              <span class="pill pill-success">${esc(modestPill)}</span>
            </div>
            <p class="body-text">${esc(goals.modest?.rationale || "Surgical, high-certainty fixes with minimal code churn.")}</p>
            <div class="card-foot">
              <span class="mono">~${esc(goals.modest?.estimated_hours || 1.25)}h wall time</span>
              <span class="pill pill-success">Surgical fixes</span>
            </div>
          </div>
          <div class="card card-accent avoid-break">
            <div class="card-head">
              <div>
                <div class="mini-label">Option 2 · Maximum Savings</div>
                <div class="card-title">Ambitious — Deep Full-Stack Optimization</div>
              </div>
              <span class="pill pill-royal">${esc(ambitiousPill)}</span>
            </div>
            <p class="body-text">${esc(goals.ambitious?.rationale || "Deep end-to-end architectural refactors for maximum lossless savings.")}</p>
            <div class="card-foot">
              <span class="mono">~${esc(goals.ambitious?.estimated_hours || 2.5)}h wall time</span>
              <span class="pill pill-royal">Deep refactors</span>
            </div>
          </div>
        </div>
      `
          : ""
      }
    </section>
  `
      : "";

  const dossierHtml = dossier
    ? `
    <section class="section">
      <h2>3. Phase 00A &amp; 00B · Codebase Survey &amp; Deep Research Dossier</h2>
      <div class="card avoid-break" style="margin-bottom:10px;">
        <p class="body-text" style="margin:0;">${esc(survey?.survey_summary || "Exhaustive scoped codebase study and external SOTA lossless research.")}</p>
        <div class="chip-row" style="margin-top:8px;">
          <span class="pill pill-royal">${esc(stats.files_scanned_count ?? survey?.files_scanned_count ?? 0)} files studied</span>
          <span class="pill">${esc(stats.subsystems_count ?? survey?.subsystems_mapped?.length ?? 0)} subsystems mapped</span>
          <span class="pill pill-success">${esc(stats.findings_count ?? findings.length)} research findings</span>
          <span class="pill">${esc(stats.distinct_queries_count ?? 0)} queries · ${esc(stats.sources_count ?? 0)} cited sources</span>
        </div>
      </div>

      ${findings
        .map(
          (f, i) => `
          <article class="card avoid-break" style="margin-bottom:10px;">
            <div class="card-head">
              <div class="card-title"><span class="idx-badge">${i + 1}</span>${esc(f.topic || f.id)}</div>
              <span class="pill pill-royal">${esc(f.category || "codebase")}</span>
            </div>
            ${
              Array.isArray(f.key_techniques) && f.key_techniques.length
                ? `
                <div class="sub-box">
                  <div class="mini-label">Researched Lossless Techniques</div>
                  <ul class="bullet-list">${f.key_techniques.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
                </div>
              `
                : ""
            }
            <div class="card-grid-3">
              <div class="sub-box">
                <div class="mini-label">Expected Roofline / Impact</div>
                <div class="small-text">${esc(f.expected_impact || "—")}</div>
              </div>
              <div class="sub-box">
                <div class="mini-label">Lossless Guarantee</div>
                <div class="small-text">${esc(f.lossless_guarantees || "Bit-exact / lossless parity required.")}</div>
              </div>
              <div class="sub-box">
                <div class="mini-label">Pitfalls &amp; Tradeoffs</div>
                <div class="small-text">${esc(f.pitfalls_and_tradeoffs || "—")}</div>
              </div>
            </div>
            ${
              Array.isArray(f.sources) && f.sources.length
                ? `<div class="sources-row"><span class="mini-label" style="margin:0;">Sources:</span> ${f.sources
                    .map((s) => `<a class="source-link" href="${esc(s.url || "#")}">${esc(s.title || s.url)}</a>`)
                    .join(" · ")}</div>`
                : ""
            }
          </article>
        `
        )
        .join("")}

      ${
        rejected.length
          ? `
          <div class="card avoid-break">
            <div class="card-head">
              <div class="card-title">Ruled-Out Ideas (Lossy or Low-ROI)</div>
              <span class="pill pill-warning">${rejected.length} rejected</span>
            </div>
            <ul class="bullet-list">
              ${rejected.map((r) => `<li><strong>${esc(r.idea || "")}:</strong> ${esc(r.reason_rejected || "")}</li>`).join("")}
            </ul>
          </div>
        `
          : ""
      }
    </section>
  `
    : "";

  const winsHtml = wins.length
    ? `
    <section class="section">
      <h2>4. Verified Lossless Wins (${wins.length})</h2>
      ${wins
        .map(
          (w) => `
          <article class="card avoid-break" style="margin-bottom:10px;border-color:rgba(4,120,87,0.35);">
            <div class="card-head">
              <div class="card-title">${esc(w.title || w.snapshot_hash)}</div>
              <span class="pill pill-success">${esc(w.before_value)} → ${esc(w.after_value)} ${esc(w.unit || "")} ${w.lift_pct ? `(${w.lift_pct > 0 ? "+" : ""}${Number(w.lift_pct).toFixed(1)}%)` : ""}</span>
            </div>
            <p class="body-text"><strong>What Changed:</strong> ${esc(w.what_changed || "")}</p>
            <p class="body-text"><strong>Why It Worked:</strong> ${esc(w.why_it_worked || "")}</p>
            ${
              Array.isArray(w.files_changed) && w.files_changed.length
                ? `<div class="chip-row">${w.files_changed.map((fp) => `<span class="pill mono">${esc(fp)}</span>`).join("")}</div>`
                : ""
            }
          </article>
        `
        )
        .join("")}
    </section>
  `
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${esc(projectName)} — Builder Suite Optimization Report</title>
<style>
  @page {
    size: letter portrait;
    margin: 0.48in 0.5in;
  }
  * {
    box-sizing: border-box;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  body {
    margin: 0;
    padding: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif;
    color: #08182e;
    background: #ffffff;
    font-size: 11px;
    line-height: 1.48;
  }
  .hero {
    background: linear-gradient(145deg, #051122 0%, #091d38 58%, #153d72 100%);
    color: #ffffff;
    border-radius: 12px;
    padding: 20px 22px;
    margin-bottom: 14px;
  }
  .hero-top {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
  }
  .brand-kicker {
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: rgba(226, 236, 248, 0.78);
    margin-bottom: 4px;
  }
  .hero h1 {
    margin: 0;
    font-size: 20px;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: #ffffff;
  }
  .hero-sub {
    margin: 5px 0 0 0;
    font-size: 11px;
    color: rgba(226, 236, 248, 0.86);
  }
  .hero-pills {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    margin-top: 12px;
  }
  .hero-pill {
    display: inline-flex;
    align-items: center;
    padding: 3px 9px;
    border-radius: 9999px;
    background: rgba(255, 255, 255, 0.14);
    border: 1px solid rgba(255, 255, 255, 0.22);
    color: #ffffff;
    font-size: 10px;
    font-weight: 600;
  }
  .hero-pill-warn {
    background: #fef2f2;
    border-color: #fca5a5;
    color: #b91c1c;
  }
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
    margin-bottom: 16px;
  }
  .kpi {
    background: #f7fafe;
    border: 1px solid #e2eaf3;
    border-radius: 10px;
    padding: 10px 12px;
  }
  .kpi-label {
    font-size: 9px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: #586c85;
  }
  .kpi-val {
    font-size: 15px;
    font-weight: 700;
    color: #08182e;
    margin-top: 3px;
  }
  .kpi-sub {
    font-size: 9.5px;
    color: #3d516b;
    margin-top: 2px;
  }
  .section {
    margin-bottom: 16px;
  }
  .section-head {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-bottom: 8px;
  }
  h2 {
    margin: 0 0 8px 0;
    font-size: 13.5px;
    font-weight: 700;
    color: #08182e;
    padding-bottom: 5px;
    border-bottom: 1.5px solid #e2eaf3;
    break-after: avoid;
    page-break-after: avoid;
  }
  .card-grid-2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
  .card-grid-3 {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
  }
  .card {
    background: #ffffff;
    border: 1px solid #d8e2ee;
    border-radius: 10px;
    padding: 11px 12px;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .card-accent {
    border-color: #1f5698;
    background: #f9fbff;
  }
  .avoid-break {
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .card-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 8px;
  }
  .card-title {
    font-size: 11.5px;
    font-weight: 700;
    color: #08182e;
    line-height: 1.35;
  }
  .idx-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 17px;
    height: 17px;
    border-radius: 9999px;
    background: #e6effa;
    color: #153d72;
    font-size: 9.5px;
    font-weight: 700;
    margin-right: 6px;
    vertical-align: middle;
  }
  .body-text {
    margin: 0;
    font-size: 10.5px;
    color: #1e3148;
  }
  .small-text {
    font-size: 9.8px;
    color: #1e3148;
    line-height: 1.42;
  }
  .sub-box {
    background: #f7fafe;
    border: 1px solid #e2eaf3;
    border-radius: 7px;
    padding: 7px 9px;
  }
  .mini-label {
    font-size: 8.8px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: #586c85;
    margin-bottom: 3px;
  }
  .bullet-list {
    margin: 0;
    padding-left: 15px;
    font-size: 10px;
    color: #1e3148;
  }
  .bullet-list li {
    margin-bottom: 2px;
  }
  .card-foot {
    margin-top: auto;
    padding-top: 6px;
    border-top: 1px solid #edf2f8;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .chip-row {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: 9999px;
    border: 1px solid #d8e2ee;
    background: #f7fafe;
    color: #1e3148;
    font-size: 9.5px;
    font-weight: 600;
    white-space: nowrap;
  }
  .pill-royal {
    background: #e6effa;
    border-color: rgba(31, 86, 152, 0.25);
    color: #153d72;
  }
  .pill-success {
    background: #ecfdf5;
    border-color: rgba(4, 120, 87, 0.28);
    color: #047857;
  }
  .pill-warning {
    background: #fffbeb;
    border-color: rgba(154, 52, 18, 0.28);
    color: #9a3412;
  }
  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 9.5px;
    color: #3d516b;
  }
  .roi-table {
    width: 100%;
    border-collapse: collapse;
    border: 1px solid #d8e2ee;
    border-radius: 10px;
    overflow: hidden;
    font-size: 10px;
  }
  .roi-table th {
    text-align: left;
    background: #f1f5fa;
    color: #3d516b;
    font-size: 9px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    padding: 7px 9px;
    border-bottom: 1px solid #d8e2ee;
  }
  .roi-table td {
    padding: 8px 9px;
    border-bottom: 1px solid #edf2f8;
    vertical-align: top;
  }
  .td-title {
    font-weight: 700;
    color: #08182e;
    margin-bottom: 2px;
  }
  .td-sub {
    font-size: 9.5px;
    color: #3d516b;
  }
  .sources-row {
    font-size: 9.5px;
    color: #3d516b;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
  }
  .source-link {
    color: #153d72;
    text-decoration: none;
    font-weight: 600;
  }
  .footer {
    margin-top: 14px;
    padding-top: 8px;
    border-top: 1px solid #e2eaf3;
    display: flex;
    justify-content: space-between;
    font-size: 9px;
    color: #586c85;
  }
</style>
</head>
<body>
  <header class="hero">
    <div class="hero-top">
      <div>
        <div class="brand-kicker">Builder Suite for Google Antigravity · Optimizer Report</div>
        <h1>${esc(projectName)} — Lossless Optimization Plan</h1>
        <p class="hero-sub">${esc(platformLabel)} · ${esc(scopeLabel)}${project?.branch ? ` · Branch: ${esc(project.branch)}` : ""}</p>
      </div>
      <div style="text-align:right;font-size:9.5px;color:rgba(226,236,248,0.82);">
        <div>Assessment: ${esc(recordedAt)}</div>
        <div>Exported: ${esc(exportedAt)}</div>
      </div>
    </div>
    <div class="hero-pills">
      <span class="hero-pill">Lossless &amp; Zero-Regression Locked ✓</span>
      <span class="hero-pill">${items.length} Optimization Target${items.length === 1 ? "" : "s"}</span>
      ${findings.length ? `<span class="hero-pill">${findings.length} Deep Research Finding${findings.length === 1 ? "" : "s"}</span>` : ""}
      ${wins.length ? `<span class="hero-pill">${wins.length} Verified Win${wins.length === 1 ? "" : "s"}</span>` : ""}
      ${optimizer?.is_previous_assessment ? `<span class="hero-pill hero-pill-warn">Previous Assessment Snapshot</span>` : ""}
    </div>
  </header>

  <section class="kpi-grid">
    <div class="kpi">
      <div class="kpi-label">Optimizer Scope</div>
      <div class="kpi-val">${esc(scopeLabel)}</div>
      <div class="kpi-sub">${esc(projectName)}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Untouched Baseline</div>
      <div class="kpi-val">${esc(baselineText)}</div>
      <div class="kpi-sub">Lossless parity locked</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Best Verified Result</div>
      <div class="kpi-val" style="color:${wins.length ? "#047857" : "#3d516b"};">${esc(bestText)}</div>
      <div class="kpi-sub">${wins.length} confirmed lossless win${wins.length === 1 ? "" : "s"}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Research Coverage</div>
      <div class="kpi-val">${esc(stats.files_scanned_count ?? survey?.files_scanned_count ?? items.length)} ${stats.files_scanned_count || survey?.files_scanned_count ? "files" : "targets"}</div>
      <div class="kpi-sub">${esc(stats.sources_count ?? 0)} cited sources · ${findings.length} findings</div>
    </div>
  </section>

  ${targetsHtml}
  ${roiHtml}
  ${dossierHtml}
  ${winsHtml}

  <footer class="footer">
    <span>Generated by Builder Suite for Google Antigravity (Wildwood Design System v2027.4)</span>
    <span>${esc(projectName)} · ${esc(exportedAt)}</span>
  </footer>
</body>
</html>`;
}

export function exportOptimizerReportPdf({
  project,
  workflow,
  optimizer,
  outputPath = "",
  openAfterExport = true,
}) {
  const projectName = optimizer?.contract?.project_name || project?.projectName || "project";
  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}-${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`;
  const downloadsDir = path.join(os.homedir(), "Downloads");
  const baseDir = outputPath
    ? path.dirname(path.resolve(outputPath))
    : fs.existsSync(downloadsDir)
      ? downloadsDir
      : os.tmpdir();
  fs.mkdirSync(baseDir, { recursive: true });

  const html = buildOptimizerReportHtml({ project, workflow, optimizer });
  const chromeBin = findChromeBinary();

  let targetFile = "";
  let format = "pdf";

  if (chromeBin) {
    targetFile = outputPath
      ? path.resolve(outputPath)
      : path.join(baseDir, `${slugify(projectName)}-optimizations-${stamp}.pdf`);
    const tmpHtml = path.join(os.tmpdir(), `bs-opt-pdf-${process.pid}-${Date.now()}.html`);
    fs.writeFileSync(tmpHtml, html, "utf8");
    try {
      execFileSync(
        chromeBin,
        [
          "--headless=new",
          "--disable-gpu",
          "--no-sandbox",
          "--no-pdf-header-footer",
          `--print-to-pdf=${targetFile}`,
          `file://${tmpHtml}`,
        ],
        { timeout: 30000, stdio: ["ignore", "pipe", "pipe"] }
      );
    } finally {
      try {
        fs.rmSync(tmpHtml, { force: true });
      } catch {
        // ignore
      }
    }
  } else {
    format = "html";
    targetFile = outputPath
      ? path.resolve(outputPath).replace(/\.pdf$/i, ".html")
      : path.join(baseDir, `${slugify(projectName)}-optimizations-${stamp}.html`);
    fs.writeFileSync(targetFile, html, "utf8");
  }

  let opened = false;
  if (openAfterExport && fs.existsSync(targetFile)) {
    try {
      const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
      const args = process.platform === "win32" ? ["/c", "start", "", targetFile] : [targetFile];
      const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
      child.unref();
      opened = true;
    } catch {
      opened = false;
    }
  }

  const stat = fs.existsSync(targetFile) ? fs.statSync(targetFile) : null;
  return {
    ok: Boolean(stat && stat.size > 0),
    format,
    filePath: targetFile,
    fileName: path.basename(targetFile),
    bytes: stat ? stat.size : 0,
    opened,
  };
}

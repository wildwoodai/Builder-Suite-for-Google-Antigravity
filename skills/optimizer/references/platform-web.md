---
name: optimizer-web
description: >-
  Web app, SPA, PWA, and full-stack optimization playbook for Builder Suite
  2. Optimizer (React, Next.js, Vue, Svelte, Node/Bun/Cloudflare Workers) on
  Gemini 4 Neon exclusively. Enforces Phase 00A full codebase study + Phase 00B
  mandatory deep external research before benchmarkable discovery inside Builder
  Suite (open_builder_suite), lossless visual/media quality, and zero browser
  UI/a11y/console regressions via Playwright & Chrome DevTools MCP.
---

# Web App & Full-Stack RL Optimization (`optimizer` · Web Playbook)

Specialized web application optimization playbook for Builder Suite **2. Optimizer** ([SKILL.md](../SKILL.md)), running **exclusively on Gemini 4 Neon** with `Model: "inherit"`.

> **Hard Guarantees:**
> 1. **Gemini 4 Neon Only** (`Model: "inherit"` across all subagents/teamwork roles).
> 2. **Mandatory Phase 00A/00B Deep Codebase Survey + Deep External Research FIRST:** Study the entire scoped web codebase, then conduct deep external research (`search_web` + web.dev/framework/bundler/DB/cloud docs & benchmarks) and run `dd_campaign.py record-research` BEFORE `record-discovery`.
> 3. **Lossless Visual, Media & Output Quality by Default:** Never silently degrade image/video compression quality (WebP/AVIF lossy drops), remove visual polish/animations, strip accessibility (`aria-*`), or drop features to boost Lighthouse/LCP without explicit user opt-in.
> 4. **Zero Web UI, Responsive & Runtime Regressions:** Desktop (`1440×900`) and mobile (`390×844`) layouts, interactive flows, auth/cookies, SSR hydration, a11y landmarks, and zero new console/network errors must remain 100% intact.
> 5. **No Native Assembly Tier on Pure Web Targets:** Skip `lean_asm_gate.py` / `--assembly-addon` on web JS/TS/SPA/PWA apps (the assembly optimizer applies strictly to compiled native executables/kernels).

---

## 1. Shared Engine & Native Builder Suite Side Pane

All scripts & playbooks live inside Builder Suite (`OPT_DIR="$HOME/.gemini/config/plugins/builder-suite/engines/optimizer"`):
- Native MCP App (Primary UI): `open_builder_suite({ screen: "optimizer", subview: ... })`, `bs_update_progress`, & `opt_post_steering` (`builder-suite_suite`)
- Campaign CLI: `"$OPT_DIR/dd_campaign.py"` (pass `--platform web`; run `schema record-research` and `schema record-discovery` for exact JSON templates)
- Playbooks: `discovery-and-budgeting.md`, `regression-parity-and-repair.md`, `roles-and-prompts.md`

---

## 2. Stage 1 (Phase 00A → 00B → 00C) — Full Codebase Study, Deep Research & Scope Selection *(NO BUDGET COMMITTED YET)*

1. **Phase 00A — Exhaustive Web Codebase Survey (`bs_update_progress`):**
   - Call `bs_update_progress({ tool: "optimizer", kind: "discovering", title: "Phase 00A · Studying Web Codebase…", step: "Mapping routes, bundles, rendering/hydration hot paths, DB queries, and external API calls…", percent: 20 })`.
   - **`codebase`:** Core Web Vitals (**LCP** ms, **INP** ms, **CLS**, **TTFB** ms), Lighthouse Performance score, JS/CSS gzipped bundle size (`KB`), SSR/hydration time, React/Vue/Svelte re-render count & main-thread long tasks, client canvas/WebGL/WASM FPS, API/GraphQL/SQL query p95 latency.
   - **`internal-resource`:** Browser JS heap growth & detached-DOM memory leaks (pair with `memory-leak-debugging`), server/Worker CPU-ms per request, build/HMR compile time, Redis/DB connection pool saturation.
   - **`external-provider`:** Paid LLM/AI API token spend, serverless/edge invocation & CPU billing, cloud DB read/write units (Firestore/BigQuery/Postgres), CDN/storage egress `MB` per session, paid third-party API calls & uncached polling/retries.
2. **Phase 00B — Mandatory Very Deep Web Optimization Research (`record-research`):**
   - Call `bs_update_progress({ tool: "optimizer", kind: "discovering", title: "Phase 00B · Running Deep Web Research…", step: "Researching web.dev CWV, V8/React/Next/Vite/Worker docs, SQL/edge caching, and provider cost docs…", percent: 55 })`.
   - Use `search_web` (and parallel read-only `research` subagents with `Model: "inherit"` on large codebases) to research the **exact stack & versions** found in Phase 00A:
     - `web.dev` / Chrome DevTools / V8 optimization guidance (LCP preload/fetchpriority, INP `scheduler.yield()`/content-visibility, zero-CLS layout containment, streaming SSR, code-splitting, tree-shaking).
     - Exact framework/bundler/runtime release docs (React Compiler/Server Components, Next.js/Vite/Rollup/esbuild, Cloudflare Workers/D1/R2/KV caching, Node/Bun/Postgres query planner & indexing).
     - Metered cloud/AI provider docs (context/prompt caching, batching, deduplication, edge CDN cache headers, read-unit reduction) with strict output parity.
     - Pitfalls & lossy shortcuts to reject (e.g., aggressive lossy image drops or hydration-breaking deferral).
   - Persist `research_dossier.json` via `"$OPT_DIR/dd_campaign.py" record-research --campaign-dir "$CAMPAIGN_DIR" --platform web --scope <entire-app|task-area> --codebase-survey @survey.json --research-findings @findings.json --rejected-ideas @rejected.json`.
3. **Phase 00C — Register Evidence-Backed Catalog & Open Builder Suite (`subview: "targets"`):**
   - Use a git-clean `--campaign-dir` (scratch/temp or `.git/info/exclude`).
   - Run `"$OPT_DIR/dd_campaign.py" record-discovery --campaign-dir "$CAMPAIGN_DIR" --platform web --items @items.json --options @options.json` (each item citing `research_refs` + `researched_mechanisms`).
   - Call `open_builder_suite({ screen: "optimizer", subview: "targets", campaignDir: "$CAMPAIGN_DIR" })`.
   - **Do NOT ask for budget or RL launch confirmation yet!** Wait for the user to review the Research Dossier + Targets and click **`Run Baselines & Forecast ROI →`**.

---

## 3. Stage 2 & 3 (Phase 0, 0.5 & 0.75) — Baselines, Per-Project ROI Forecast & Budget Confirmation

1. **Run Untouched $x_0$ Baselines ONLY on User-Selected Options *(With Live `"Running"` Status in Side Pane!)*:**
   - Immediately call `dd_campaign.py baseline-progress --campaign-dir "$CAMPAIGN_DIR" --status running ...` and refresh `open_builder_suite({ screen: "optimizer", subview: "roi", campaignDir: "$CAMPAIGN_DIR" })` as targets complete so the Side Pane shows **`Running Untouched 4× Clean-Room Baselines…`** live.
   - **Unit & Integration Tests ($C_{\text{unit}}$):** Vitest / Jest / Bun test / pytest / Go test.
   - **Surrounding Web Features ($I_{\text{func}}$):** Every route, form submission, auth/session cookie flow, search/filter/sort, export/download, multi-tab sync (`BroadcastChannel`/IndexedDB), API response schema.
   - **Web UI, Responsive & A11y Parity ($I_{\text{UI}}$):** Playwright + Chrome DevTools MCP + Antigravity `browser` subagent (`Model: "inherit"`) capturing baseline screenshots at **`1440×900`** and **`390×844`**, computed layout/overflow checks, ARIA/keyboard-focus parity (pair with `a11y-debugging`), **0 new console errors**, **0 uncaught page errors**, **0 hydration mismatches**, and **0 new `>=400` network responses**.
   - **Lossless Visual & Output Quality ($I_{\text{qual}}$):** Pixel/visual diff within strict anti-aliasing tolerance, lossless image/export/canvas fidelity, unchanged LLM/API output quality on held-out evals.
   - **Statistical Repeat Count:** Run **≥ 4 baseline repeats** for `< 30s` evals (or ≥ 2 for slow Lighthouse/E2E suites) so `df ≥ 3` avoids `15.95×` noise-floor blowup.
2. **Publish Per-Project Measured ROI Comparison Table & Modest vs. Ambitious Goals (Screen 2):**
   - Run `dd_campaign.py set-goals --project-forecasts '<JSON>' ...` and call `open_builder_suite({ screen: "optimizer", subview: "roi", campaignDir: "$CAMPAIGN_DIR" })` populating **ROI & Goals** with the side-by-side **Measured Baselines & Expected Lossless ROI Table** (with cumulative footer and Skip badges on low-ROI items) plus calibrated **Modest Goal** / **Ambitious Goal** cards that auto-set recommended hours & Neon workers.
3. **Confirm Budget & Launch RL Optimization (Screen 2 + Optional Screen 3 — ONLY After Reviewing Baselines & ROI):**
   - On Screen 2, the user reviews the ROI table, picks Modest or Ambitious, and clicks **`Confirm Budget & Launch RL Optimization`** — saving `user_selection.json` AND automatically messaging this thread via `app.sendMessage()`! Users can optionally open **Screen 3 (`3. Budget Tuning`)** to fine-tune individual `0.25h` budgets, `1–8` Neon workers, or Hard Caps. Only after confirmation freeze `contract.json` via `dd_campaign.py init` and launch RL search (falling back to Mode B Self-Hosted Fleet if `TypeName="teamwork"` is not registered).

---

## 4. Phase 1–4 — DuoDiscover RL Loop, Repair Loop & Victory Gate

1. **Fast Inner Loop Yardsticks:** Build fast local proxies (single-route Playwright trace, isolated component/query microbenchmark, bundle-size analyzer, or static SQL/API cost model) with a fast smoke assertion so broken UI edits die in seconds.
2. **Five-Stage Clean-Room Gate & Keep-Gains-Fix-Regressions Repair Loop:**
   - Enforce `C_unit ∧ I_func ∧ I_UI ∧ I_qual ∧ A_cleanroom` on every true evaluation (`record-eval`).
   - If a high-speedup edit (e.g., aggressive memoization, SSR streaming, virtualization, or lazy loading) breaks a modal, responsive layout, hydration, or adjacent route, route it through the bounded **Regression-Repair Worker** (max 3 attempts) to preserve the speedup while restoring 100% parity — or quarantine it!
   - Record crisp `"What Changed & Why"` cards via `dd_campaign.py document-win` for the Visual Project Manager.
3. **Phase 4 Victory Auditor Gate:**
   - Re-run full unit tests, repeated canonical benchmarks/Lighthouse traces ($\ge 2\text{–}3\times$ for Student-$t$ LCB), full Playwright E2E + visual screenshot diffing at desktop & mobile viewports, zero console/hydration/network errors, lossless quality checks, and `dd_campaign.py victory-check` before publishing.

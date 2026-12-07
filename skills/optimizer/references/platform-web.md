---
name: teamwork-rl-optimize-web
description: >-
  RL-grounded autonomous optimization for web apps, SPAs, PWAs, and full-stack
  web services (React, Next.js, Vue, Svelte, Node/Bun/Cloudflare Workers) on
  Gemini 4 Neon exclusively. Opens the native Antigravity MCP App
  (open_rl_manager) in Midnight Navy Frosted Glassmorphism UI directly in the
  Side Pane with two-way thread messaging for benchmarkable discovery (Core Web
  Vitals LCP/INP/CLS/TTFB, bundle size, hydration, memory leaks, API/DB
  latency, and paid cloud/LLM/egress costs), tiered Option A/B/C Ultra 5x/20x
  cost estimates, Phase 0.5 Modest vs. Ambitious goals, lossless visual/media
  quality, and zero browser UI/a11y/console regressions via Playwright & Chrome
  DevTools MCP. Don't use for macOS, Windows, iOS, or pure backend/kernel repos
  (use the matching sibling skill).
---

# Web App & Full-Stack RL Optimization (`teamwork-rl-optimize-web`)

Specialized web application optimization workflow built on the core DuoDiscover + Teamwork RL engine in [teamwork-rl-optimize](../teamwork-rl-optimize/SKILL.md) (running **exclusively on Gemini 4 Neon** with `Model: "inherit"`).

> **Hard Guarantees:**
> 1. **Gemini 4 Neon Only** (`Model: "inherit"` across all subagents/teamwork roles).
> 2. **Lossless Visual, Media & Output Quality by Default:** Never silently degrade image/video compression quality (WebP/AVIF lossy drops), remove visual polish/animations, strip accessibility (`aria-*`), or drop features to boost Lighthouse/LCP without explicit user opt-in.
> 3. **Zero Web UI, Responsive & Runtime Regressions:** Desktop (`1440×900`) and mobile (`390×844`) layouts, interactive flows, auth/cookies, SSR hydration, a11y landmarks, and zero new console/network errors must remain 100% intact.

---

## 1. Shared Engine & Native Antigravity MCP App

All scripts & playbooks live in the sibling core directory (`CORE=~/.gemini/config/plugins/teamwork-rl-optimize/skills/teamwork-rl-optimize`):
- Native MCP App (Primary UI): `open_rl_manager`, `rlpm_update_progress` & `rlpm_post_steering` (`teamwork-rl-optimize_rlpm` — Wildwood Design System UI directly inside Antigravity's Side Pane with live progress streaming and two-way `app.sendMessage()` thread interaction)
- Campaign CLI: `"$CORE/scripts/dd_campaign.py"` (pass `--platform web`; run `schema` for exact JSON templates)
- Browser Fallback (only outside MCP host): `"$CORE/scripts/pm_server.py"`
- Playbooks: `"$CORE/references/{discovery-and-budgeting,regression-parity-and-repair,roles-and-prompts}.md"`

---

## 2. Stage 1 (Phase 00) — Web App Discovery & Scope Selection *(NO BUDGET COMMITTED YET)*

1. **Stream Live Progress (`rlpm_update_progress`) & Profile/Audit the Web App Across 3 Lenses (Benchmarkable Only!):**
   - Call `rlpm_update_progress({ "kind": "discovering", "step": "Scanning Core Web Vitals, bundle size, memory leaks, and external API costs…", "percent": 35, "etaText": "About 30–60 seconds remaining" })` as you scan so the user sees immediate live progress inside the Side Pane!
   - **`codebase`:** Core Web Vitals (**LCP** ms, **INP** ms, **CLS**, **TTFB** ms), Lighthouse Performance score, JS/CSS gzipped bundle size (`KB`), SSR/hydration time, React/Vue/Svelte re-render count & main-thread long tasks, client canvas/WebGL/WASM FPS, API/GraphQL/SQL query p95 latency.
   - **`internal-resource`:** Browser JS heap growth & detached-DOM memory leaks (pair with `memory-leak-debugging`), server/Worker CPU-ms per request, build/HMR compile time, Redis/DB connection pool saturation.
   - **`external-provider`:** Paid LLM/AI API token spend, serverless/edge invocation & CPU billing, cloud DB read/write units (Firestore/BigQuery/Postgres), CDN/storage egress `MB` per session, paid third-party API calls & uncached polling/retries.
2. **Register Benchmarkable Catalog & Open Native MCP App (Screen 1 — Pick Scope First!):**
   - Use a git-clean `--campaign-dir` (scratch/temp or `.git/info/exclude`).
   - Run `"$CORE/scripts/dd_campaign.py" record-discovery --campaign-dir "$CAMPAIGN_DIR" --platform web --items '<JSON>' --options '<JSON>'`.
   - Present tiered options (e.g., **Option A**: query/caching/code-splitting/LCP tuning vs. **Option B**: everything in A + WASM/edge-caching/database engine rewrite vs. **Select All**).
   - Call `open_rl_manager({ "campaignDir": "$CAMPAIGN_DIR", "screen": "projects" })` (fallback to `pm_server.py` only if MCP Apps are unavailable).
   - **Do NOT ask for budget or RL launch confirmation yet!** The user checks which options to benchmark and clicks **`Run Baselines & Forecast ROI →`**, saving `benchmark_scope.json` AND automatically messaging this thread via `app.sendMessage()`!

---

## 3. Stage 2 & 3 (Phase 0, 0.5 & 0.75) — Baselines, Per-Project ROI Forecast & Budget Confirmation

1. **Run Untouched $x_0$ Baselines ONLY on User-Selected Options *(With Live `"Running"` Status in Side Pane!)*:**
   - Immediately call `dd_campaign.py baseline-progress --campaign-dir "$CAMPAIGN_DIR" --status running ...` and refresh `open_rl_manager({ "campaignDir": "$CAMPAIGN_DIR", "screen": "roi" })` as targets complete so the Side Pane shows **`Running Untouched 4× Clean-Room Baselines…`** live.
   - **Unit & Integration Tests ($C_{\text{unit}}$):** Vitest / Jest / Bun test / pytest / Go test.
   - **Surrounding Web Features ($I_{\text{func}}$):** Every route, form submission, auth/session cookie flow, search/filter/sort, export/download, multi-tab sync (`BroadcastChannel`/IndexedDB), API response schema.
   - **Web UI, Responsive & A11y Parity ($I_{\text{UI}}$):** Playwright + Chrome DevTools MCP + Antigravity `browser` subagent (`Model: "inherit"`) capturing baseline screenshots at **`1440×900`** and **`390×844`**, computed layout/overflow checks, ARIA/keyboard-focus parity (pair with `a11y-debugging`), **0 new console errors**, **0 uncaught page errors**, **0 hydration mismatches**, and **0 new `>=400` network responses**.
   - **Lossless Visual & Output Quality ($I_{\text{qual}}$):** Pixel/visual diff within strict anti-aliasing tolerance, lossless image/export/canvas fidelity, unchanged LLM/API output quality on held-out evals.
   - **Statistical Repeat Count:** Run **≥ 4 baseline repeats** for `< 30s` evals (or ≥ 2 for slow Lighthouse/E2E suites) so `df ≥ 3` avoids `15.95×` noise-floor blowup.
2. **Publish Per-Project Measured ROI Comparison Table & Modest vs. Ambitious Goals (Screen 2):**
   - Run `dd_campaign.py set-goals --project-forecasts '<JSON>' ...` and call `open_rl_manager({ "campaignDir": "$CAMPAIGN_DIR", "screen": "roi", "note": "Measured baselines and lossless ROI forecasts are ready." })` populating **Screen 2 (`2. ROI & Goals`)** with the side-by-side **Measured Baselines & Expected Lossless ROI Table** (with cumulative footer and Skip badges on low-ROI items) plus calibrated **Modest Goal** / **Ambitious Goal** cards that auto-set recommended hours & Neon workers.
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

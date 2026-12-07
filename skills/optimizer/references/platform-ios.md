---
name: teamwork-rl-optimize-ios
description: >-
  RL-grounded autonomous optimization for iOS and iPadOS apps (SwiftUI, UIKit,
  Metal, AVFoundation, CoreML/ANE) on Gemini 4 Neon exclusively. Opens the
  native Antigravity MCP App (open_rl_manager) in Midnight Navy Frosted
  Glassmorphism UI directly in the Side Pane with two-way thread messaging for
  benchmarkable discovery (60/120 Hz ProMotion hitch rate, launch time, peak
  memory vs. Jetsam ceiling, battery/thermal, IPA size, paid API costs), tiered
  Option A/B/C Ultra 5x/20x cost estimates, Phase 0.5 Modest vs. Ambitious
  goals, lossless visual/output quality, and zero iOS UI/gesture/restoration
  regressions via XCUITest + simctl. Don't use for macOS, Windows, web, or
  backend-only apps (use the matching sibling skill).
---

# iOS & iPadOS RL Optimization (`teamwork-rl-optimize-ios`)

Specialized iOS and iPadOS optimization workflow built on the core DuoDiscover + Teamwork RL engine in [teamwork-rl-optimize](../teamwork-rl-optimize/SKILL.md) (running **exclusively on Gemini 4 Neon** with `Model: "inherit"`).

> **Hard Guarantees:**
> 1. **Gemini 4 Neon Only** (`Model: "inherit"` across all subagents/teamwork roles).
> 2. **Lossless Visual & Output Quality by Default:** Never degrade rendered media, Retina resolution, HDR/Display P3 accuracy, animation smoothness, or exported outputs without explicit user opt-in.
> 3. **Zero iOS UI, Touch & Lifecycle Regressions:** Multi-touch gestures, `@MainActor` responsiveness, navigation stacks/modals, Dynamic Type, Dark Mode, Split View/rotation, and background/Jetsam state restoration must work identically.

---

## 1. Shared Engine & Native Antigravity MCP App

All scripts & playbooks live in the sibling core directory (`CORE=~/.gemini/config/plugins/teamwork-rl-optimize/skills/teamwork-rl-optimize`):
- Native MCP App (Primary UI): `open_rl_manager`, `rlpm_update_progress` & `rlpm_post_steering` (`teamwork-rl-optimize_rlpm` — Wildwood Design System UI directly inside Antigravity's Side Pane with live progress streaming and two-way `app.sendMessage()` thread interaction)
- Campaign CLI: `"$CORE/scripts/dd_campaign.py"` (pass `--platform ios`; run `schema` for exact JSON templates)
- Browser Fallback (only outside MCP host): `"$CORE/scripts/pm_server.py"`
- Playbooks: `"$CORE/references/{discovery-and-budgeting,regression-parity-and-repair,roles-and-prompts}.md"`

---

## 2. Stage 1 (Phase 00) — iOS/iPadOS Discovery & Scope Selection *(NO BUDGET COMMITTED YET)*

1. **Stream Live Progress (`rlpm_update_progress`) & Profile/Audit the iOS/iPadOS App Across 3 Lenses (Benchmarkable Only!):**
   - Call `rlpm_update_progress({ "kind": "discovering", "step": "Scanning iOS/iPadOS frame hitches, launch time, Jetsam memory, and API costs…", "percent": 35, "etaText": "About 30–60 seconds remaining" })` as you scan so the user sees immediate live progress inside the Side Pane!
   - **`codebase`:** Scroll/playback FPS & hitch rate (`ms/s` on 60/120 Hz ProMotion via `CADisplayLink` / Instruments Animation Hitches), cold & warm app launch latency (`ms` via `OSSignposter` / XCTMetric), SwiftUI view diffing/re-render storms, CoreData/SwiftData/SQLite query latency, AVFoundation/Metal pipeline latency, CoreML/ANE inference time.
   - **`internal-resource`:** Peak physical memory footprint vs. **Jetsam kill limit** (`XCTMemoryMetric` / `phys_footprint`), GPU/Metal utilization, battery & thermal state (`ProcessInfo.thermalState`), disk I/O & IPA download/install binary size (`MB`).
   - **`external-provider`:** Paid backend/AI API token spend, redundant cellular/Wi-Fi payload egress, uncached image/media fetches, background refresh polling.
2. **Register Benchmarkable Catalog & Open Native MCP App (Screen 1 — Pick Scope First!):**
   - Use a git-clean `--campaign-dir` (scratch/temp or `.git/info/exclude`).
   - Run `"$CORE/scripts/dd_campaign.py" record-discovery --campaign-dir "$CAMPAIGN_DIR" --platform ios --items '<JSON>' --options '<JSON>'`.
   - Call `open_rl_manager({ "campaignDir": "$CAMPAIGN_DIR", "screen": "projects" })` (fallback to `pm_server.py` only if MCP Apps are unavailable).
   - **Do NOT ask for budget or RL launch confirmation yet!** The user simply checks which options to benchmark (or picks Option A/B/C / **Select All**) and clicks **`Run Baselines & Forecast ROI →`**, saving `benchmark_scope.json` AND automatically messaging this thread via `app.sendMessage()`!

---

## 3. Stage 2 & 3 (Phase 0, 0.5 & 0.75) — Baselines, Per-Project ROI Forecast & Budget Confirmation

1. **Run Untouched $x_0$ Baselines ONLY on User-Selected Options *(With Live `"Running"` Status in Side Pane!)*:**
   - Immediately call `dd_campaign.py baseline-progress --campaign-dir "$CAMPAIGN_DIR" --status running ...` and refresh `open_rl_manager({ "campaignDir": "$CAMPAIGN_DIR", "screen": "roi" })` as targets complete so the Side Pane shows **`Running Untouched 4× Clean-Room Baselines…`** live.
   - **Unit & Performance Tests ($C_{\text{unit}}$):** `swift test` / `xcodebuild test` (`XCTMetric`: `XCTClockMetric`, `XCTMemoryMetric`, `XCTCPUMetric`, `XCTOSSignpostMetric`).
   - **Surrounding iOS Features ($I_{\text{func}}$):** Offline caching, Keychain/UserDefaults/SwiftData persistence, push/deep-link routing, share/export extensions, background/Jetsam kill state restoration (`simctl terminate` + relaunch).
   - **iOS UI & Visual Parity ($I_{\text{UI}}$):** XCUITest flows on iOS Simulator (`simctl`) capturing baseline screenshots across iPhone + iPad orientations, Light/Dark Mode, Dynamic Type accessibility sizes, multi-touch/scroll/modal/sheet interactions, and zero `@MainActor` runtime warnings/crashes.
   - **Lossless Output Quality ($I_{\text{qual}}$):** Bit-exact rendered frames/exports, lossless image/audio fidelity, Display P3/HDR integrity.
   - **Statistical Repeat Count:** Run **≥ 4 baseline repeats** for `< 30s` evals (or ≥ 2 for slow Simulator suites) so `df ≥ 3` avoids `15.95×` noise-floor blowup.
2. **Publish Per-Project Measured ROI Comparison Table & Modest vs. Ambitious Goals (Screen 2):**
   - Run `dd_campaign.py set-goals --project-forecasts '<JSON>' ...` and call `open_rl_manager({ "campaignDir": "$CAMPAIGN_DIR", "screen": "roi", "note": "Measured baselines and lossless ROI forecasts are ready." })` populating **Screen 2 (`2. ROI & Goals`)** with the side-by-side **Measured Baselines & Expected Lossless ROI Table** (with cumulative footer and Skip badges on low-ROI items) plus calibrated **Modest Goal** / **Ambitious Goal** cards that auto-set recommended hours & Neon workers.
3. **Confirm Budget & Launch RL Optimization (Screen 2 + Optional Screen 3 — ONLY After Reviewing Baselines & ROI):**
   - On Screen 2, the user reviews the ROI table, picks Modest or Ambitious, and clicks **`Confirm Budget & Launch RL Optimization`** — saving `user_selection.json` AND automatically messaging this thread via `app.sendMessage()`! Users can optionally open **Screen 3 (`3. Budget Tuning`)** to fine-tune individual `0.25h` budgets, `1–8` Neon workers, or Hard Caps. Only after confirmation freeze `contract.json` via `dd_campaign.py init` and launch RL search (falling back to Mode B Self-Hosted Fleet if `TypeName="teamwork"` is not registered).

---

## 4. Phase 1–4 — DuoDiscover RL Loop, Repair Loop & Victory Gate

1. **Fast Inner Loop Yardsticks:** Prefer Tier-1 SwiftPM microbenchmarks (`profiling-harness` / `reduced-inputs` / `filtered-tests`) running in seconds before spending full `xcodebuild` Simulator/device true evaluations.
2. **Five-Stage Clean-Room Gate & Keep-Gains-Fix-Regressions Repair Loop:**
   - Enforce `C_unit ∧ I_func ∧ I_UI ∧ I_qual ∧ A_cleanroom` on every true evaluation (`record-eval`).
   - Salvage high-gain lossless candidates that trigger SwiftUI layout/gesture/modal regressions via the bounded Regression-Repair Worker (max 3 attempts), or quarantine if unrepairable.
   - Record crisp `"What Changed & Why"` cards via `dd_campaign.py document-win` so the Visual Project Manager updates live.
3. **Phase 4 Victory Auditor Gate:**
   - Re-run full XCTest + XCUITest + Simulator visual/restoration checks + repeated benchmark runs ($\ge 2\text{–}3\times$ for Student-$t$ LCB) + `dd_campaign.py victory-check` before publishing. *(Note: if profiling uncovers a pure CPU C/Rust/Swift Arm64 DSP/codec loop, the user may optionally invoke the Lean 4 Arm64 equivalence flow from `../teamwork-rl-optimize/references/lean-arm64-equivalence.md` with explicit extra-token approval.)*

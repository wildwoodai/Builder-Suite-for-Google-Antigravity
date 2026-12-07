---
name: optimizer-ios
description: >-
  iOS and iPadOS optimization playbook for Builder Suite 2. Optimizer (SwiftUI,
  UIKit, Metal, AVFoundation, CoreML/ANE) on Gemini 4 Neon exclusively. Enforces
  Phase 00A full codebase study + Phase 00B mandatory deep external research
  before benchmarkable discovery inside Builder Suite (open_builder_suite),
  lossless visual/output quality, and zero iOS UI/gesture/restoration
  regressions via XCUITest + simctl.
---

# iOS & iPadOS RL Optimization (`optimizer` · iOS Playbook)

Specialized iOS and iPadOS optimization playbook for Builder Suite **2. Optimizer** ([SKILL.md](../SKILL.md)), running **exclusively on Gemini 4 Neon** with `Model: "inherit"`.

> **Hard Guarantees:**
> 1. **Gemini 4 Neon Only** (`Model: "inherit"` across all subagents/teamwork roles).
> 2. **Mandatory Phase 00A/00B Deep Codebase Survey + Deep External Research FIRST:** Study the entire scoped iOS codebase, then conduct deep external research (`search_web` + Apple WWDC/SwiftUI/Metal/CoreML/Jetsam docs) and run `dd_campaign.py record-research` BEFORE `record-discovery`.
> 3. **Lossless Visual & Output Quality by Default:** Never degrade rendered media, Retina resolution, HDR/Display P3 accuracy, animation smoothness, or exported outputs without explicit user opt-in.
> 4. **Zero iOS UI, Touch & Lifecycle Regressions:** Multi-touch gestures, `@MainActor` responsiveness, navigation stacks/modals, Dynamic Type, Dark Mode, Split View/rotation, and background/Jetsam state restoration must work identically.

---

## 1. Shared Engine & Native Builder Suite Side Pane

All scripts & playbooks live inside Builder Suite (`OPT_DIR="$HOME/.gemini/config/plugins/builder-suite/engines/optimizer"`):
- Native MCP App (Primary UI): `open_builder_suite({ screen: "optimizer", subview: ... })`, `bs_update_progress`, & `opt_post_steering` (`builder-suite_suite`)
- Campaign CLI: `"$OPT_DIR/dd_campaign.py"` (pass `--platform ios`; run `schema record-research` and `schema record-discovery` for exact JSON templates)
- Playbooks: `discovery-and-budgeting.md`, `regression-parity-and-repair.md`, `roles-and-prompts.md`

---

## 2. Stage 1 (Phase 00A → 00B → 00C) — Full Codebase Study, Deep Research & Scope Selection *(NO BUDGET COMMITTED YET)*

1. **Phase 00A — Exhaustive iOS/iPadOS Codebase Survey (`bs_update_progress`):**
   - Call `bs_update_progress({ tool: "optimizer", kind: "discovering", title: "Phase 00A · Studying iOS Codebase…", step: "Mapping SwiftUI/UIKit views, Metal/AVFoundation pipelines, Jetsam memory, and API calls…", percent: 20 })`.
   - **`codebase`:** Scroll/playback FPS & hitch rate (`ms/s` on 60/120 Hz ProMotion via `CADisplayLink` / Instruments Animation Hitches), cold & warm app launch latency (`ms` via `OSSignposter` / XCTMetric), SwiftUI view diffing/re-render storms, CoreData/SwiftData/SQLite query latency, AVFoundation/Metal pipeline latency, CoreML/ANE inference time.
   - **`internal-resource`:** Peak physical memory footprint vs. **Jetsam kill limit** (`XCTMemoryMetric` / `phys_footprint`), GPU/Metal utilization, battery & thermal state (`ProcessInfo.thermalState`), disk I/O & IPA download/install binary size (`MB`).
   - **`external-provider`:** Paid backend/AI API token spend, redundant cellular/Wi-Fi payload egress, uncached image/media fetches, background refresh polling.
2. **Phase 00B — Mandatory Very Deep iOS Optimization Research (`record-research`):**
   - Call `bs_update_progress({ tool: "optimizer", kind: "discovering", title: "Phase 00B · Running Deep iOS Research…", step: "Researching Apple ProMotion hitch docs, SwiftUI diffing, Metal/ANE optimization, and Jetsam ceilings…", percent: 55 })`.
   - Use `search_web` (and parallel read-only `research` subagents with `Model: "inherit"`) to deeply research the **exact iOS stack & bottlenecks** found in Phase 00A: Apple WWDC Animation Hitches / `CADisplayLink` 120Hz budgeting, SwiftUI `@Observable` / view identity / `EquatableView` diff reduction, `ImageIO` downsampling without visual loss, Metal TBDR memoryless render targets, CoreML/ANE compute units, and Jetsam physical footprint limits.
   - Persist `research_dossier.json` via `"$OPT_DIR/dd_campaign.py" record-research --campaign-dir "$CAMPAIGN_DIR" --platform ios --scope <entire-app|task-area> --codebase-survey @survey.json --research-findings @findings.json --rejected-ideas @rejected.json`.
3. **Phase 00C — Register Evidence-Backed Catalog & Open Builder Suite (`subview: "targets"`):**
   - Use a git-clean `--campaign-dir` (scratch/temp or `.git/info/exclude`).
   - Run `"$OPT_DIR/dd_campaign.py" record-discovery --campaign-dir "$CAMPAIGN_DIR" --platform ios --items @items.json --options @options.json` (each item citing `research_refs` + `researched_mechanisms`).
   - Call `open_builder_suite({ screen: "optimizer", subview: "targets", campaignDir: "$CAMPAIGN_DIR" })`.
   - **Do NOT ask for budget or RL launch confirmation yet!** Wait for the user to review the Research Dossier + Targets and click **`Run Baselines & Forecast ROI →`**.

---

## 3. Stage 2 & 3 (Phase 0, 0.5 & 0.75) — Baselines, Per-Project ROI Forecast & Budget Confirmation

1. **Run Untouched $x_0$ Baselines ONLY on User-Selected Options *(With Live `"Running"` Status in Side Pane!)*:**
   - Immediately call `dd_campaign.py baseline-progress --campaign-dir "$CAMPAIGN_DIR" --status running ...` and refresh `open_builder_suite({ screen: "optimizer", subview: "roi", campaignDir: "$CAMPAIGN_DIR" })` as targets complete so the Side Pane shows **`Running Untouched 4× Clean-Room Baselines…`** live.
   - **Unit & Performance Tests ($C_{\text{unit}}$):** `swift test` / `xcodebuild test` (`XCTMetric`: `XCTClockMetric`, `XCTMemoryMetric`, `XCTCPUMetric`, `XCTOSSignpostMetric`).
   - **Surrounding iOS Features ($I_{\text{func}}$):** Offline caching, Keychain/UserDefaults/SwiftData persistence, push/deep-link routing, share/export extensions, background/Jetsam kill state restoration (`simctl terminate` + relaunch).
   - **iOS UI & Visual Parity ($I_{\text{UI}}$):** XCUITest flows on iOS Simulator (`simctl`) capturing baseline screenshots across iPhone + iPad orientations, Light/Dark Mode, Dynamic Type accessibility sizes, multi-touch/scroll/modal/sheet interactions, and zero `@MainActor` runtime warnings/crashes.
   - **Lossless Output Quality ($I_{\text{qual}}$):** Bit-exact rendered frames/exports, lossless image/audio fidelity, Display P3/HDR integrity.
   - **Statistical Repeat Count:** Run **≥ 4 baseline repeats** for `< 30s` evals (or ≥ 2 for slow Simulator suites) so `df ≥ 3` avoids `15.95×` noise-floor blowup.
2. **Publish Per-Project Measured ROI Comparison Table & Modest vs. Ambitious Goals (Screen 2):**
   - Run `dd_campaign.py set-goals --project-forecasts '<JSON>' ...` and call `open_builder_suite({ screen: "optimizer", subview: "roi", campaignDir: "$CAMPAIGN_DIR" })` populating **ROI & Goals** with the side-by-side **Measured Baselines & Expected Lossless ROI Table** (with cumulative footer and Skip badges on low-ROI items) plus calibrated **Modest Goal** / **Ambitious Goal** cards that auto-set recommended hours & Neon workers.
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
   - Re-run full XCTest + XCUITest + Simulator visual/restoration checks + repeated benchmark runs ($\ge 2\text{–}3\times$ for Student-$t$ LCB) + `dd_campaign.py victory-check` before publishing. *(Note: if profiling uncovers a pure CPU C/Rust/Swift Arm64 loop inside a compiled native binary, the user may optionally invoke the Lean 4 Arm64 equivalence flow from [lean-arm64-equivalence.md](./lean-arm64-equivalence.md) with explicit extra-token approval.)*

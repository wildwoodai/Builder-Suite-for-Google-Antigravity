---
name: optimizer
description: >-
  Stage 2 of Builder Suite: runs multi-agent autonomous DuoDiscover RL
  optimization exclusively on Gemini 4 Neon across macOS, Windows, iOS, Web, and
  Backend/Kernels with benchmark-first Modest vs. Ambitious ROI forecasting,
  Ultra 5x/20x cost guards, lossless output-quality parity, and zero regressions
  (scoped either to the Feature Builder task area or the entire app).
---

# 2. Optimizer (`optimizer`)

Runs RL-grounded, evaluation-bottlenecked optimization (**DuoDiscover**, arXiv:2610.17184 + `/autoresearch` L1–L4 escalation + non-bypassable 5-stage lossless zero-regression parity) inside **Builder Suite → 2. Optimizer** (`builder-suite_suite`).

> **Absolute Guarantees:**
> 1. **Gemini 4 Neon Exclusively (`Model: "inherit"`):** Never downgrade or switch models across workers, evaluators, or critics.
> 2. **Zero Output-Quality Degradation (Lossless by Default):** Never degrade visual, audio, numerical, or eval quality without explicit user opt-in.
> 3. **Zero Regressions:** Any candidate breaking unit tests, surrounding features ($I_{\text{func}}$), UI ($I_{\text{UI}}$), or quality ($I_{\text{qual}}$) is strictly disqualified.
> 4. **Zero Autonomous `git commit`:** Use isolated worktrees + `dd_campaign.py snapshot` (SHA-256 + `.patch`).

---

## Platform Playbooks (Load Matching Confirmed Platform)

Read the platform reference matching the confirmed project platform from Screen 1:
- **macOS Desktop:** [references/platform-macos.md](./references/platform-macos.md) *(includes opt-in Lean 4 Arm64 assembly tier)*
- **Windows Desktop:** [references/platform-windows.md](./references/platform-windows.md) *(includes opt-in ARM64 Lean 4 / x86-64 Alive2 tier)*
- **iOS / iPadOS:** [references/platform-ios.md](./references/platform-ios.md)
- **Web App / SPA / PWA / Workers:** [references/platform-web.md](./references/platform-web.md)
- **Backend / CLI / Kernels:** Core loop below + [references/rl-workloads-playbook.md](./references/rl-workloads-playbook.md)

---

## Respecting Builder Suite Scope (`task-area` vs `entire-app`)

Check the confirmed `workflow.optimizerScope`:
- **`task-area` (Task-Related Area Only):** Focus Phase 00 read-only discovery, profiling, and `dd_campaign.py init --allowlist` strictly on the files/components touched by **1. Feature Builder** (or the user's `customFocusArea`). Surrounding-feature and UI parity checks STILL run across the app to prevent regressions.
- **`entire-app` (Entire App):** Scan the full application across all 3 lenses: `codebase`, `internal-resource`, and `external-provider`.

---

## Execution Procedure (`engines/optimizer/dd_campaign.py`)

CLI path:
```bash
OPT_CLI="$HOME/.gemini/config/plugins/builder-suite/engines/optimizer/dd_campaign.py"
python3 "$OPT_CLI" --help
```

1. **Stage 1 (Phase 00) — Benchmarkable Discovery (NO Budget Committed Yet):**
   - Read [references/discovery-and-budgeting.md](./references/discovery-and-budgeting.md).
   - Stream live progress via `bs_update_progress({ tool: "optimizer", kind: "discovering", step: "...", percent: 30 })`.
   - Record ONLY objectively benchmarkable targets via `python3 "$OPT_CLI" record-discovery --campaign-dir "$CAMPAIGN_DIR" --platform <plat> --items '<JSON>' --options '<JSON>'`.
   - Open the Side Pane: `open_builder_suite({ screen: "optimizer", subview: "targets" })`.
   - Wait for the user to check options and click **`Run Baselines & Forecast ROI →`** (which writes `benchmark_scope.json` and messages this thread directly!).
2. **Stage 2 (Phase 0 & 0.5) — Untouched Baselines & Honest ROI Table:**
   - Read [references/regression-parity-and-repair.md](./references/regression-parity-and-repair.md).
   - Stream live baseline progress via `dd_campaign.py baseline-progress` and `bs_update_progress`.
   - Measure $\ge 4\times$ untouched baseline repeats on user-selected targets (avoiding `df=1` noise blowup), verify baseline $I_{\text{func}}$, $I_{\text{UI}}$, $I_{\text{qual}}$, and publish Modest vs. Ambitious goals + per-target ROI verdicts (`High ROI` / `Medium ROI` / `Low ROI · Skip`) via `dd_campaign.py set-goals`.
   - Refresh `open_builder_suite({ screen: "optimizer", subview: "roi" })`.
   - Wait for the user to confirm goal/budget and click **`Confirm Budget & Launch Optimizer →`**.
3. **Stage 3 (Phases 1–3) — Fleet Search, 5-Stage Clean-Room Gate & Keep-Gains-Fix-Regressions:**
   - Read [references/roles-and-prompts.md](./references/roles-and-prompts.md) and [references/cleanroom-antigaming-spec.md](./references/cleanroom-antigaming-spec.md).
   - Run `dd_campaign.py init`, `snapshot`, `record-baseline`, and `record-eval` (sole ledger writer: Clean-Room Evaluator).
   - Run `dd_campaign.py bandit-allocate` after every true eval (exact Eq. 1 Kendall's $\tau$ yardstick fidelity, L1–L4 escalation, bounded repair workers, hard cap enforcement).
   - Refresh `open_builder_suite({ screen: "optimizer", subview: "benchmarks" })` and document confirmed wins via `dd_campaign.py document-win` + `open_builder_suite({ screen: "optimizer", subview: "wins" })`.
4. **Stage 4 (Phase 4) — Student-$t$ LCB Selection & Victory Auditor Gate:**
   - Independent Victory Auditor verifies all 5 stages from scratch and runs `dd_campaign.py victory-check --min-reevals 2`. Publish ONLY on `CONFIRM`.
   - If **3. Error Checker** is queued next in Builder Suite, hand off all `files_changed` from confirmed wins cleanly!

### References (Load On Demand)
- [references/discovery-and-budgeting.md](./references/discovery-and-budgeting.md)
- [references/regression-parity-and-repair.md](./references/regression-parity-and-repair.md)
- [references/duodiscover-rl-architecture.md](./references/duodiscover-rl-architecture.md)
- [references/roles-and-prompts.md](./references/roles-and-prompts.md)
- [references/cleanroom-antigaming-spec.md](./references/cleanroom-antigaming-spec.md)
- [references/rl-workloads-playbook.md](./references/rl-workloads-playbook.md)
- [references/lean-arm64-equivalence.md](./references/lean-arm64-equivalence.md)
- [references/macos-desktop-integration.md](./references/macos-desktop-integration.md)

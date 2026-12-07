---
name: optimizer
description: >-
  Stage 2 of Builder Suite: runs multi-agent autonomous DuoDiscover RL
  optimization exclusively on Gemini 4 Neon across macOS, Windows, Linux, iOS,
  Web, and Backend/CLI/Library projects with benchmark-first Modest vs.
  Ambitious ROI forecasting, Ultra 5x/20x cost guards, lossless output-quality
  parity, and zero regressions (scoped either to the Feature Builder task area
  or the entire app).
---

# 2. Optimizer (`optimizer`)

Runs RL-grounded, evaluation-bottlenecked optimization (**DuoDiscover**, arXiv:2610.17184 + `/autoresearch` L1–L4 escalation + non-bypassable 5-stage lossless zero-regression parity) inside **Builder Suite → 2. Optimizer** (`builder-suite_suite`).

> **Absolute Guarantees:**
> 1. **Gemini 4 Neon Exclusively (`Model: "inherit"`):** Never downgrade or switch models across workers, evaluators, or critics.
> 2. **Mandatory Deep Codebase Study + Very Deep External Research FIRST (Phase 00A → 00B):** Before telling the user *anything* that can be optimized, you MUST thoroughly study the entire scoped codebase (Phase 00A) and then run very deep external research (Phase 00B: `search_web`, official platform/framework/compiler docs, hardware/browser optimization guides, SOTA papers/benchmarks, release notes, and external provider caching/pricing docs) and persist the dossier via `dd_campaign.py record-research`. **`dd_campaign.py record-discovery` mechanically blocks until `research_dossier.json` is recorded and every candidate cites concrete researched mechanisms & sources!**
> 3. **Zero Output-Quality Degradation (Lossless by Default):** Never degrade visual, audio, numerical, or eval quality without explicit user opt-in.
> 4. **Zero Regressions:** Any candidate breaking unit tests, surrounding features ($I_{\text{func}}$), UI ($I_{\text{UI}}$), or quality ($I_{\text{qual}}$) is strictly disqualified.
> 5. **Zero Autonomous `git commit`:** Use isolated worktrees + `dd_campaign.py snapshot` (SHA-256 + `.patch`).
> 6. **Default Multi-Agent Execution (`/swarm` + `/teamwork`):** Unless `workflow.orchestrationMode === "single"`, **explicitly invoke native `/swarm` (`swarm` tool, omitting `model`) AND `/teamwork` (`invoke_subagent(TypeName="teamwork", Model="inherit", Prompt="[skip-interview] ...")`) by default**:
>    - **Phase 00A/00B (Codebase Study + Deep Research) & Stage 1 (Untouched Baselines):** Spawn a native `/swarm` (`swarm(action="title", ...)` + parallel read-only lens auditors/researchers/benchmarkers via `swarm(action="add", ..., workspace="inherit")` with `model` omitted) so all 3 lenses (`codebase`, `internal-resource`, `external-provider`) and external SOTA research finish in parallel while the coordinator streams `bs_update_progress`.
>    - **Stage 3–4 (Autonomous DuoDiscover RL Optimization & Victory Audit):** Once the user confirms budget/goal on Stage 2, dispatch the full DuoDiscover campaign brief (`[skip-interview]` + frozen contract + campaign dir + confirmed Git branch) via `invoke_subagent(TypeName="teamwork", Model="inherit")` by default (when `orchestrationMode` is `swarm-teamwork` or `teamwork`), or run directly as a native `/swarm` worker fleet (`workspace: "share"` per target + isolated Clean-Room Evaluator) when `orchestrationMode === "swarm"` or if `teamwork` is unavailable.

---

## Platform Playbooks (Load Matching Confirmed Platform)

Read the platform reference matching the confirmed project platform from Screen 1:
- **macOS Desktop:** [references/platform-macos.md](./references/platform-macos.md) *(includes opt-in Lean 4 Arm64 assembly tier)*
- **Windows Desktop:** [references/platform-windows.md](./references/platform-windows.md) *(includes opt-in ARM64 Lean 4 / x86-64 Alive2 tier)*
- **iOS / iPadOS:** [references/platform-ios.md](./references/platform-ios.md)
- **Web App / SPA / PWA / Workers:** [references/platform-web.md](./references/platform-web.md)
- **Backend / API / CLI / Libraries / Linux:** [references/platform-backend.md](./references/platform-backend.md) *(+ [references/rl-workloads-playbook.md](./references/rl-workloads-playbook.md) for ML/RL systems)*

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

1. **Stage 1 (Phase 00A → 00B → 00C) — Full Codebase Study, Very Deep External Research & Evidence-Backed Discovery (NO Budget Committed Yet):**
   - Read [references/discovery-and-budgeting.md](./references/discovery-and-budgeting.md) and run `python3 "$OPT_CLI" schema record-research` / `schema record-discovery`.
   - **Phase 00A — Exhaustive Codebase & Architecture Survey:** Stream live progress via `bs_update_progress({ tool: "optimizer", kind: "discovering", title: "Phase 00A · Studying Full Codebase…", step: "Mapping subsystems, hot paths, dependencies, build flags, and external calls…", percent: 20 })`. Audit every subsystem, dependency version, runtime/GPU/memory usage, and paid external provider call across the confirmed scope (all 3 lenses: `codebase`, `internal-resource`, `external-provider` for `entire-app`; focused module + callers for `task-area`). Do NOT stop after glancing at a single file.
   - **Phase 00B — Mandatory Very Deep External Optimization Research:** Stream live progress via `bs_update_progress({ tool: "optimizer", kind: "discovering", title: "Phase 00B · Running Deep Optimization Research…", step: "Researching SOTA lossless algorithms, platform/runtime APIs, compiler flags, papers, and provider caching docs…", percent: 55 })`. After studying the codebase, actively research the exact stack, dependencies, and bottlenecks found in Phase 00A using `search_web` (and, for multi-bottleneck or large codebases, parallel read-only `research` subagents with `Model: "inherit"`). Investigate:
     1. Official platform, hardware, framework, runtime, and compiler optimization docs & latest release features.
     2. Peer-reviewed papers, engineering deep dives, and empirical benchmarks for the exact algorithmic/memory/rendering/I/O bottlenecks.
     3. Alternative zero-overhead or native/SIMD/GPU/WASM/DB-engine options & exact roofline ceilings.
     4. Metered external provider optimization docs (prompt/context caching, batch APIs, deduplication, cheaper lossless tiers, egress reduction).
     5. Known pitfalls, hardware/browser caveats, and lossy shortcuts to explicitly reject.
   - **Persist Research Dossier (Machine Gate):** Save the full survey + deep research findings (≥ 2 substantive findings, ≥ 3 distinct research queries, ≥ 2 cited authoritative URLs, concrete lossless mechanisms, roofline expectations, lossless guarantees, pitfalls, and rejected ideas) via:
     ```bash
     python3 "$OPT_CLI" record-research --campaign-dir "$CAMPAIGN_DIR" --platform <plat> --scope <entire-app|task-area> \
       --codebase-survey @survey.json --research-findings @findings.json --rejected-ideas @rejected.json
     ```
   - **Phase 00C — Evidence-Backed Benchmarkable Catalog:** Stream `bs_update_progress(..., step: "Publishing research-backed benchmarkable targets…", percent: 85)`. Record ONLY objectively benchmarkable targets — each linked via `research_refs` + `researched_mechanisms` to `research_dossier.json` — via `python3 "$OPT_CLI" record-discovery --campaign-dir "$CAMPAIGN_DIR" --platform <plat> --items @items.json --options @options.json` (`record-discovery` rejects any item missing research provenance!).
   - Open the Side Pane: `open_builder_suite({ screen: "optimizer", subview: "targets" })`.
   - Wait for the user to inspect the Research Dossier + Targets, check options, and click **`Run Baselines & Forecast ROI →`** (which writes `benchmark_scope.json` and messages this thread directly!).
2. **Stage 2 (Phase 0 & 0.5) — Untouched Baselines & Honest ROI Table:**
   - Read [references/regression-parity-and-repair.md](./references/regression-parity-and-repair.md).
   - Stream live baseline progress via `dd_campaign.py baseline-progress` and `bs_update_progress`.
   - Measure $\ge 4\times$ untouched baseline repeats on user-selected targets (avoiding `df=1` noise blowup), verify baseline $I_{\text{func}}$, $I_{\text{UI}}$, $I_{\text{qual}}$, and publish Modest vs. Ambitious goals + per-target Performance Gains ratings (`High Gain` / `Moderate Gain` / `Small Gain` / `Skip`) via `dd_campaign.py set-goals`.
   - **Plain-English Copy Rule:** Write `--modest-rationale` and `--ambitious-rationale` in crisp, plain English explaining the tradeoff between Modest (faster, surgical, lower-risk fixes) and Ambitious (deeper architectural refactors for extra gains) — avoid opaque internal jargon or walls of dense symbols.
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

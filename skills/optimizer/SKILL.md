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
> 2. **Mandatory Optimization Goals & Cloud Baselines FIRST (Phase 00-Pre):** Before running Phase 00A/00B discovery or designing a single benchmark, the user MUST confirm their optimization criteria on the dedicated **`1. Goals`** screen (`opt_save_criteria`) — and, whenever **Lower Costs** is checked, complete **`2. Cloud`** (`opt_detect_cloud_providers` / `opt_save_cloud_baselines`) to establish a real or transparently modeled usage baseline. When multiple criteria conflict (especially Speed vs. Lower Cloud Bills), surface oppositional trade-offs honestly with side-by-side options.
> 3. **Existing Benchmarks & Hash-Locked Custom Benchmark Harness (Phase 00-Bench):** Right after `1. Goals` (and `2. Cloud` when Cost is checked), scan for existing benchmark suites (`opt_detect_benchmarks`) on the **`Benchmark`** tab (`subview: "benchmark-setup"`). If no existing suite fits — or the user selects `Build a Custom Benchmark Harness` / `Both` — build a deterministic harness, calibrate across `>= 4` untouched runs (`CV% <= 15%`), obtain 1-click user approval (`opt_approve_custom_benchmark`), and SHA-256 hash-lock it via `dd_campaign.py lock-benchmark` so `init` and `cleanroom-audit` mechanically prevent worker tampering.
> 4. **Mandatory Deep Codebase Study + Very Deep External Research Before Targets (Phase 00A → 00B):** After goals, cloud baselines, and benchmark setup are confirmed, thoroughly study the entire scoped codebase (Phase 00A) and run very deep external research (Phase 00B: `search_web`, official platform/framework/compiler docs, hardware/browser optimization guides, SOTA papers/benchmarks, release notes, and external provider caching/pricing docs) and persist the dossier via `dd_campaign.py record-research`. **`dd_campaign.py record-discovery` mechanically blocks until `research_dossier.json` is recorded and every candidate cites concrete researched mechanisms & sources!**
> 5. **Zero Output-Quality Degradation (Lossless by Default):** Never degrade visual, audio, numerical, or eval quality without explicit user opt-in.
> 6. **Zero Regressions:** Any candidate breaking unit tests, surrounding features ($I_{\text{func}}$), UI ($I_{\text{UI}}$), or quality ($I_{\text{qual}}$) is strictly disqualified.
> 7. **Zero Autonomous `git commit`:** Use isolated worktrees + `dd_campaign.py snapshot` (SHA-256 + `.patch`).
> 8. **Default Multi-Agent Execution (`/swarm` + `/teamwork`):** Unless `workflow.orchestrationMode === "single"`, **explicitly invoke native `/swarm` (`swarm` tool, omitting `model`) AND `/teamwork` (`invoke_subagent(TypeName="teamwork", Model="inherit", Prompt="[skip-interview] ...")`) by default**:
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

0. **Phase 00-Pre · Confirm Optimization Goals & Cloud Usage Baselines (BEFORE Discovery or Benchmarks):**
   - **NEVER design benchmarks or run Phase 00A/00B discovery before the user confirms their criteria on the dedicated `1. Goals` screen** (`open_builder_suite({ screen: "optimizer", subview: "criteria" })`, persisted via `opt_save_criteria` and mirrored to `dd_campaign.py record-criteria` once the campaign dir exists).
   - **The 3 Optimization Criteria** (users may select 1, 2, or all 3):
     1. **Improve Performance** (`performance`) — make the app faster (lower latency, quicker load times, higher throughput/FPS, snappier UX).
     2. **Improve Efficiency** (`efficiency`) — use less hardware resources (lower CPU, RAM, GPU, battery, storage, and bandwidth footprint).
     3. **Lower Costs** (`cost`) — lower bills from cloud providers and metered APIs while keeping the same or better service & quality.
   - **Honest Multi-Goal Trade-Off Rule:** When the user checks 2 or all 3 criteria — especially **Performance + Lower Costs** — explicitly evaluate and present oppositional trade-offs honestly: you can usually maximize 1 criterion (sometimes 2) at once, because lower cloud bills and faster speed frequently pull in opposite directions (e.g., always-warm instances/larger caches/faster tiers vs. scale-to-zero/batching/compression).
     - Populate `criteria_impacts` (`performance` / `efficiency` / `cost` → `improves` | `neutral` | `tradeoff`) and explicit `tradeoff_options` (e.g., `Option A · Lower Cloud Bill` vs. `Option B · Faster Speed`) on every conflicting target in `dd_campaign.py record-discovery`.
     - Honor the user's chosen `tradeoffPriority` (`pareto-choose`, `performance`, `efficiency`, `cost`) and per-target picks (`perTargetTradeoffs`) throughout Stage 2 ROI forecasting (`dd_campaign.py set-goals`) and Stage 3 DuoDiscover RL optimization.
   - **Cloud Provider Sign-In & Usage Baseline Rule (Mandatory when `Lower Costs` is selected):**
     - Direct the user to the dedicated **`2. Cloud`** screen (`open_builder_suite({ screen: "optimizer", subview: "cloud" })`, backed by `opt_detect_cloud_providers`, `opt_collect_cloud_baselines`, and `opt_save_cloud_baselines`).
     - When `baselineMode === "live-cloud"`, **run `opt_collect_cloud_baselines` FIRST** (deterministic read-only baseline collector for signed-in providers — GCP enabled APIs & warm Cloud Run instances, AWS Cost Explorer 30-day spend, Cloudflare `wrangler` bindings, Vercel/Fly/Supabase/Azure inventory) BEFORE composing any ad-hoc cloud CLI commands. **NEVER fabricate cloud spend, NEVER bypass or spoof auth, and NEVER read, print, or store secrets/tokens/credentials.**
     - Check Antigravity's connected plugin accounts (`list_plugin_accounts`) and official live-docs plugins — **`google-cloud-developer`** (Google Developer Knowledge MCP, `agy plugin install google-cloud-developer`), **`data-agent-kit-plugin`**, **`cloudflare`**, and **`stripe`** — so Phase 00B research can ground recommendations in live official provider documentation alongside `search_web`.
     - If a detected cloud provider is NOT signed in and the user asks to sign in, guide them cleanly through the official sign-in flow (`gcloud auth login`, `aws sso login`, `wrangler login`, `vercel login`, `supabase login`, or Plugins Manager OAuth) and re-check status via `opt_detect_cloud_providers`.
     - If the user chose `baselineMode === "estimates-only"`, proceed transparently using code call-count analysis + published provider pricing + any monthly spend estimates they entered on `2. Cloud`, clearly labeling every cost figure as a modeled estimate rather than invoice telemetry.
0b. **Phase 00-Bench · Existing Benchmarks & Custom Benchmark Harness (`Benchmark` tab / `subview: "benchmark-setup"`):**
   - Immediately after `1. Goals` (and `2. Cloud` when `Lower Costs` is checked), run **`opt_detect_benchmarks({ projectPath? })`** to scan the repository read-only for existing benchmark suites (`package.json` bench scripts, `benchmarks/`/`benches/`, `Cargo.toml` `[[bench]]`, `pytest-benchmark`/`asv`, `BenchmarkDotNet`, `XCTMetric`, etc.) and open `open_builder_suite({ screen: "optimizer", subview: "benchmark-setup" })`.
   - The user chooses one of 3 modes via `opt_save_benchmark_plan`:
     1. **`Use Existing Benchmark(s)` (`existing`)** — pick from detected benchmark commands/suites.
     2. **`Build a Custom Benchmark Harness` (`build-custom`)** — let Optimizer craft a deterministic benchmark tailored to their goals & platform (with optional custom workflow, metric, unit, direction, workload, and `saveLocation`: `repo-benchmarks` under `benchmarks/` vs. `campaign-only` inside `$CAMPAIGN_DIR`).
     3. **`Both` (`both`)** — combine selected existing benchmark(s) with a new custom hash-locked harness.
   - Mirror the confirmed plan into the campaign directory once `$CAMPAIGN_DIR` exists via:
     ```bash
     python3 "$OPT_CLI" record-benchmark-plan --campaign-dir "$CAMPAIGN_DIR" \
       --mode <existing|build-custom|both> [--detected-benchmarks @detected.json] \
       [--selected-existing "<csv>"] [--custom-name "<str>"] [--custom-workflow "<str>"] \
       [--custom-metric "<str>"] [--custom-unit "<str>"] [--custom-direction <minimize|maximize>] \
       [--custom-workload "<str>"] [--save-location <repo-benchmarks|campaign-only>] \
       --status <designing|locked> [--confirmed]
     ```
   - **Designing, Calibrating & Hash-Locking a Custom Benchmark (`mode` is `build-custom` or `both` and `status === "designing"`):**
     1. Write a deterministic, realistic, repeatable benchmark script (plus synthetic or pinned fixture if needed) aligned with the confirmed `optimization_criteria` and target platform.
     2. Calibrate the harness across **`>= 4` untouched baseline runs** and verify noise stability (**`CV% <= 15%`**; refine warmups/iterations or isolate variance before proposing).
     3. Push the proposed harness and calibration statistics to the Side Pane via:
        ```json
        opt_save_benchmark_plan({
          "status": "ready-for-approval",
          "proposedCommand": "<exact repeatable command>",
          "proposedFiles": ["benchmarks/bench_hotpath.mjs", "benchmarks/fixture.json"],
          "calibration": { "count": 4, "runs": [r1, r2, r3, r4], "mean": ..., "median": ..., "stdev": ..., "cvPct": ..., "maxCvPct": 15.0, "stable": true }
        })
        ```
        and **pause cleanly** for the user's 1-click **`Approve & SHA-256 Hash-Lock Benchmark →`** (`opt_approve_custom_benchmark({ action: "approve" })`) — or iterate cleanly if the user requests a revision (`opt_approve_custom_benchmark({ action: "revise", userNotes })`).
     4. **Mirror the SHA-256 Lock into `dd_campaign.py` (`lock-benchmark`):** As soon as `$CAMPAIGN_DIR` exists (and ALWAYS before `dd_campaign.py init` / Stage 2 / Stage 3), run:
        ```bash
        python3 "$OPT_CLI" lock-benchmark \
          --campaign-dir "$CAMPAIGN_DIR" --repo-root "<REPO>" \
          --command "<proposedCommand>" --files "<csv-of-repo-relative-paths>" \
          --calibration-runs "[r1,r2,r3,r4]" --max-cv-pct 15.0 \
          --name "<customName>" --metric "<customMetric>" --unit "<customUnit>" \
          --direction <minimize|maximize> --workload "<customWorkload>" \
          --save-location <repo-benchmarks|campaign-only>
        ```
        `lock-benchmark` mechanically enforces `>= 4` finite untouched calibration runs, checks `CV% <= 15%`, computes SHA-256 digests strictly inside `--repo-root` (rejecting traversal/symlinks), and writes `custom_benchmark.json` (`status: "locked"`). Thereafter:
        - `dd_campaign.py init` mechanically rejects (`exit 2`, `ANTI_GAMING_ALLOWLIST_OVERLAP`) any `--allowlist` overlapping locked benchmark files.
        - `dd_campaign.py cleanroom-audit` mechanically rejects (`exit 2`, `CUSTOM_BENCHMARK_TAMPERING` / `CUSTOM_BENCHMARK_HASH_MISMATCH`) any candidate `.patch` or on-disk worktree modification touching locked benchmark files!
   - **Post-Benchmark Routing:** Once Benchmark setup is confirmed (and `status === "locked"` when building a custom harness), if **1. Feature Builder** is also enabled with no active contract and `refinement.status === "idle"`, Builder Suite routes cleanly to **`1. Feature Builder → 1. Refine`** first; otherwise it proceeds to **Stage 1 (`Targets`)**.
1. **Stage 1 (Phase 00A → 00B → 00C) — Shared Context Map, Full Codebase Study, Very Deep External Research & Evidence-Backed Discovery (NO Budget Committed Yet):**
   - Read [references/discovery-and-budgeting.md](./references/discovery-and-budgeting.md) and run `python3 "$OPT_CLI" schema record-research` / `schema record-discovery`.
   - **Shared Context Map (Before Phase 00A):** Call **`bs_get_context_map`** once and include the concise `<200`-line repo map path/summary in every parallel Phase 00A lens auditor brief (`codebase`, `internal-resource`, `external-provider`) so workers share one grounded map instead of re-scanning the repository.
   - **Phase 00A — Exhaustive Codebase & Architecture Survey:** Stream live progress via `bs_update_progress({ tool: "optimizer", kind: "discovering", title: "Phase 00A · Studying Full Codebase…", step: "Mapping subsystems, hot paths, dependencies, build flags, and external calls…", percent: 20 })`. Tailor discovery depth to the confirmed `optimization_criteria` (and any captured cloud baselines) while still auditing every subsystem, dependency version, runtime/GPU/memory usage, and paid external provider call across the confirmed scope (all 3 lenses: `codebase`, `internal-resource`, `external-provider` for `entire-app`; focused module + callers for `task-area`). Do NOT stop after glancing at a single file.
   - **Phase 00B — Mandatory Very Deep External Optimization Research:** Stream live progress via `bs_update_progress({ tool: "optimizer", kind: "discovering", title: "Phase 00B · Running Deep Optimization Research…", step: "Researching SOTA lossless algorithms, platform/runtime APIs, compiler flags, papers, and provider caching docs…", percent: 55 })`. After studying the codebase, actively research the exact stack, dependencies, and bottlenecks found in Phase 00A using `search_web`, any connected official live-docs MCP plugins (`google-cloud-developer` Developer Knowledge MCP, `data-agent-kit-plugin`, `cloudflare`, `stripe`), and (for multi-bottleneck or large codebases) parallel read-only `research` subagents with `Model: "inherit"`. Investigate:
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
   - **Phase 00C — Evidence-Backed Benchmarkable Catalog:** Stream `bs_update_progress(..., step: "Publishing research-backed benchmarkable targets…", percent: 85)`. Record ONLY objectively benchmarkable targets — each linked via `research_refs` + `researched_mechanisms` to `research_dossier.json`, annotated with `criteria_impacts`, and carrying explicit `tradeoff_options` whenever a target opposes selected goals (e.g., Cost vs. Speed) — via `python3 "$OPT_CLI" record-discovery --campaign-dir "$CAMPAIGN_DIR" --platform <plat> --items @items.json --options @options.json` (`record-discovery` rejects any item missing research provenance!).
   - Open the Side Pane: `open_builder_suite({ screen: "optimizer", subview: "targets" })`.
   - Wait for the user to inspect the Research Dossier + Targets, pick any per-target trade-off options, check options, and click **`Run Baselines & Forecast ROI →`** (which writes `benchmark_scope.json` with `perTargetTradeoffs` and messages this thread directly!).
2. **Stage 2 (Phase 0 & 0.5) — Untouched Baselines & Honest ROI Table:**
   - Read [references/regression-parity-and-repair.md](./references/regression-parity-and-repair.md).
   - Stream live baseline progress via `dd_campaign.py baseline-progress` and `bs_update_progress`.
   - Measure $\ge 4\times$ untouched baseline repeats on user-selected targets (avoiding `df=1` noise blowup), verify baseline $I_{\text{func}}$, $I_{\text{UI}}$, $I_{\text{qual}}$, and publish Modest vs. Ambitious goals + per-target Performance Gains ratings (`High Gain` / `Moderate Gain` / `Small Gain` / `Skip`) + per-target `criteria_impacts` / `tradeoff_note` and optional `--tradeoff-summary` via `dd_campaign.py set-goals`, strictly honoring `tradeoffPriority` and `perTargetTradeoffs`.
   - **Plain-English Copy Rule:** Write `--modest-rationale` and `--ambitious-rationale` in crisp, plain English explaining the tradeoff between Modest (faster, surgical, lower-risk fixes) and Ambitious (deeper architectural refactors for extra gains) — avoid opaque internal jargon or walls of dense symbols.
   - Refresh `open_builder_suite({ screen: "optimizer", subview: "roi" })`.
   - Wait for the user to confirm goal/budget and click **`Confirm Budget & Launch Optimizer →`** or **`Pilot 1 Top Target First →`**.
   - **Pilot 1 Top Target First (`pilotMode: true`):** When `user_selection.json` has `pilotMode: true` (with `pilotTargetId`), execute the full clean-room Stage 3–4 loop on that single piloted target first, report the **measured speedup/cost reduction** and **actual quota/time spent**, and let the user decide whether to scale out to the remaining targets.
3. **Stage 3 (Phases 1–3) — Fleet Search, 5-Stage Clean-Room Gate & Keep-Gains-Fix-Regressions:**
   - Read [references/roles-and-prompts.md](./references/roles-and-prompts.md) and [references/cleanroom-antigaming-spec.md](./references/cleanroom-antigaming-spec.md).
   - Run `dd_campaign.py init`, `snapshot`, `record-baseline`, and `record-eval` (sole ledger writer: Clean-Room Evaluator), enforcing the confirmed criteria, `tradeoffPriority`, and per-target trade-off picks in every worker prompt and yardstick objective.
   - Run `dd_campaign.py bandit-allocate` after every true eval (exact Eq. 1 Kendall's $\tau$ yardstick fidelity, L1–L4 escalation, bounded repair workers, hard cap enforcement).
   - Refresh `open_builder_suite({ screen: "optimizer", subview: "benchmarks" })` and document confirmed wins via `dd_campaign.py document-win` + `open_builder_suite({ screen: "optimizer", subview: "wins" })`.
4. **Stage 4 (Phase 4) — Student-$t$ LCB Selection, Victory Auditor Gate & "Lock & Learn" Closure:**
   - Independent Victory Auditor verifies all 5 stages from scratch and runs `dd_campaign.py victory-check --min-reevals 2`. Publish ONLY on `CONFIRM`.
   - **"Lock & Learn" Closure:** Promote verified wins and recorded dead-ends into durable guardrails so future changes never regress the speedup or retry failed paths:
     ```bash
     node "$HOME/.gemini/config/plugins/builder-suite/engines/error-checker/scripts/mqa.mjs" lock-and-learn \
       --project "<dir>" --campaign-dir "$CAMPAIGN_DIR" --json
     ```
     Apply the suggested `.qa/master-qa-loop/diff-rules.json` checks, add/confirm regression tests for any gaps flagged in `regressionTestAudit`, and persist concise `AGENTS.md` / `/learn` guardrails.
   - If **3. Error Checker** is queued next in Builder Suite, hand off all `files_changed` from confirmed wins cleanly!

---

## Optional Proactive Recipe · Weekly Cloud Cost Drift Watch (`/schedule`)

Pair Optimizer with Antigravity's native **`/schedule`** command (e.g., weekly on Monday morning, strictly read-only — zero file edits or cloud mutations) to catch cloud cost creep early:
1. Call `opt_collect_cloud_baselines` for the project against signed-in providers (`gcp`, `aws`, `cloudflare`, etc.).
2. Diff active billable APIs, warm instance counts, `detectedCostDrivers`, and 30-day spend against the saved `cloud-accounts.json` baseline.
3. Report a concise drift alert in chat if spend or cost drivers grew, recommending a targeted **Optimizer (`Lower Costs`)** run.

### References (Load On Demand)
- [references/discovery-and-budgeting.md](./references/discovery-and-budgeting.md)
- [references/regression-parity-and-repair.md](./references/regression-parity-and-repair.md)
- [references/duodiscover-rl-architecture.md](./references/duodiscover-rl-architecture.md)
- [references/roles-and-prompts.md](./references/roles-and-prompts.md)
- [references/cleanroom-antigaming-spec.md](./references/cleanroom-antigaming-spec.md)
- [references/rl-workloads-playbook.md](./references/rl-workloads-playbook.md)
- [references/lean-arm64-equivalence.md](./references/lean-arm64-equivalence.md)
- [references/macos-desktop-integration.md](./references/macos-desktop-integration.md)

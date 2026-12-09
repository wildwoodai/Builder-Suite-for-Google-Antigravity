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

RL-grounded, evaluation-bottlenecked optimization (**DuoDiscover**, arXiv:2610.17184 + `/autoresearch` L1–L4 escalation + non-bypassable 5-stage lossless zero-regression parity) inside **Builder Suite → 2. Optimizer** (`builder-suite_suite`).

> **Absolute Guarantees:**
> 1. **Gemini 4 Neon Exclusively (`Model: "inherit"`):** Never downgrade or switch models across workers, evaluators, or critics.
> 2. **Goals & Cloud Baselines First (Phase 00-Pre):** Never design benchmarks or start Phase 00A/00B discovery before the user confirms criteria on **`1. Goals`** (`opt_save_criteria`) — and **`2. Cloud`** (`opt_detect_cloud_providers` / `opt_save_cloud_baselines`) whenever **Lower Costs** is checked. Present oppositional trade-offs (e.g., Speed vs. Lower Costs) honestly with side-by-side options.
> 3. **Mix-and-Match Benchmark Harness & Benchmark Architect (Phase 00-Bench):** Right after `1. Goals` (and `2. Cloud` if Cost checked), run `opt_detect_benchmarks` on **`Benchmark`** (`subview: "benchmark-setup"`). Builder Suite filters out non-runnable helper/doc/report files, explains every detected benchmark in plain English (`<= 4` bullets), and synthesizes a **Recommended Unified Benchmark Package** concept combining the app's key metrics into one cohesive, anti-cheat suite. Users can mix & match any combination of: the Recommended Unified Package, pasted external GitHub benchmark repo URL(s), a plain-English custom benchmark description, and specific repo benchmarks. Delegate harness authoring & calibration to **`opt-benchmark-architect`** (`Model: "inherit"`, following [references/benchmark-architect.md](./references/benchmark-architect.md)), calibrate `>= 4` untouched runs (`CV% <= 15%`), wait for 1-click user approval (`opt_approve_custom_benchmark`), and SHA-256 hash-lock via `dd_campaign.py lock-benchmark` so `init` and `cleanroom-audit` mechanically block worker tampering.
> 4. **Deep Codebase Study + Very Deep External Research First (Phase 00A → 00B):** Study the full confirmed scope, run multi-source external research, and persist `research_dossier.json` via `dd_campaign.py record-research`. **`record-discovery` mechanically blocks until `research_dossier.json` exists and every candidate cites researched mechanisms & sources.**
> 5. **Zero Output-Quality Degradation (Lossless Default):** Never degrade visual, audio, numerical, or eval quality without explicit user opt-in.
> 6. **Zero Regressions:** Disqualify any candidate breaking unit tests, surrounding features ($I_{\text{func}}$), UI ($I_{\text{UI}}$), or quality ($I_{\text{qual}}$).
> 7. **Zero Autonomous `git commit`:** Use isolated worktrees + `dd_campaign.py snapshot` (SHA-256 + `.patch`).
> 8. **Default Multi-Agent Execution (`/swarm` + `/teamwork`):** Unless `workflow.orchestrationMode === "single"`, explicitly invoke native `/swarm` (`swarm`, omitting `model`) AND `/teamwork` (`invoke_subagent(TypeName="teamwork", Model="inherit", Prompt="[skip-interview] ...")`):
>    - **Phase 00A/00B & Stage 1 Baselines:** Spawn native `/swarm` (`workspace="inherit"`, `model` omitted) so all 3 lenses (`codebase`, `internal-resource`, `external-provider`) and external SOTA research run in parallel while the coordinator streams `bs_update_progress`.
>    - **Stage 3–4 RL Optimization & Victory Audit:** After Stage 2 budget approval, dispatch the DuoDiscover campaign brief (`[skip-interview]` + frozen contract + campaign dir + Git branch) via `invoke_subagent(TypeName="teamwork", Model="inherit")` (for `swarm-teamwork` / `teamwork`), or run a native `/swarm` fleet (`workspace="share"` per target + isolated Clean-Room Evaluator) for `swarm` mode or if `teamwork` is unavailable.

---

## Platform Playbooks (Load Matching Confirmed Platform)

Read the reference matching Screen 1's confirmed platform:
- **macOS Desktop:** [references/platform-macos.md](./references/platform-macos.md) *(opt-in Lean 4 Arm64 assembly tier)*
- **Windows Desktop:** [references/platform-windows.md](./references/platform-windows.md) *(opt-in ARM64 Lean 4 / x86-64 Alive2 tier)*
- **iOS / iPadOS:** [references/platform-ios.md](./references/platform-ios.md)
- **Web App / SPA / PWA / Workers:** [references/platform-web.md](./references/platform-web.md)
- **Backend / API / CLI / Libraries / Linux:** [references/platform-backend.md](./references/platform-backend.md) *(+ [references/rl-workloads-playbook.md](./references/rl-workloads-playbook.md) for ML/RL systems)*

---

## Respecting Builder Suite Scope (`task-area` vs `entire-app`)

Check confirmed `workflow.optimizerScope`:
- **`task-area` (Task-Related Area Only):** Restrict Phase 00 discovery, profiling, and `dd_campaign.py init --allowlist` strictly to files/components touched by **1. Feature Builder** (or `customFocusArea`). App-wide surrounding-feature and UI parity checks STILL run to prevent regressions.
- **`entire-app` (Entire App):** Audit the full app across all 3 lenses: `codebase`, `internal-resource`, and `external-provider`.

---

## Execution Procedure (`engines/optimizer/dd_campaign.py`)

```bash
OPT_CLI="$HOME/.gemini/config/plugins/builder-suite/engines/optimizer/dd_campaign.py"
python3 "$OPT_CLI" --help
```

0. **Phase 00-Pre · Confirm Optimization Goals & Cloud Usage Baselines (BEFORE Discovery or Benchmarks):**
   - **Never design benchmarks or run Phase 00A/00B before the user confirms criteria on `1. Goals`** (`open_builder_suite({ screen: "optimizer", subview: "criteria" })`, saved via `opt_save_criteria` and mirrored to `dd_campaign.py record-criteria` once `$CAMPAIGN_DIR` exists).
   - **3 Optimization Criteria** (pick 1, 2, or all 3):
     1. **Improve Performance** (`performance`) — faster latency, load times, throughput/FPS, snappier UX.
     2. **Improve Efficiency** (`efficiency`) — lower CPU, RAM, GPU, battery, storage, and bandwidth usage.
     3. **Lower Costs** (`cost`) — lower cloud and metered API bills with the same or better service & quality.
   - **Honest Multi-Goal Trade-Off Rule:** When 2 or 3 criteria are checked — especially **Performance + Lower Costs** — present oppositional trade-offs honestly (e.g., always-warm instances/larger caches vs. scale-to-zero/batching/compression). Populate `criteria_impacts` (`improves` | `neutral` | `tradeoff`) and side-by-side `tradeoff_options` on conflicting targets in `record-discovery`, and honor `tradeoffPriority` (`pareto-choose`, `performance`, `efficiency`, `cost`) + `perTargetTradeoffs` across `set-goals` and Stage 3 RL search.
   - **Cloud Provider Sign-In & Baselines (Mandatory when `Lower Costs` is selected):**
     - Open **`2. Cloud`** (`subview: "cloud"`, backed by `opt_detect_cloud_providers`, `opt_collect_cloud_baselines`, `opt_save_cloud_baselines`).
     - In `live-cloud` mode, **run `opt_collect_cloud_baselines` FIRST** (deterministic read-only collector for signed-in GCP/AWS/Cloudflare/Vercel/Fly/Supabase/Azure accounts) before any ad-hoc cloud CLI checks. **Never fabricate spend, bypass/spoof auth, or print/store secrets or credentials.**
     - Check `list_plugin_accounts` and official live-docs plugins (`google-cloud-developer` via `agy plugin install google-cloud-developer`, `data-agent-kit-plugin`, `cloudflare`, `stripe`) to ground Phase 00B research in live provider docs alongside `search_web`.
     - Guide official CLI/OAuth sign-in (`gcloud auth login`, `aws sso login`, `wrangler login`, `vercel login`, `supabase login`, or Plugins Manager) if requested, then re-check with `opt_detect_cloud_providers`.
     - In `estimates-only` mode, use code call-count analysis + published pricing + user monthly spend inputs, clearly labeling every figure as a modeled estimate.
0b. **Phase 00-Bench · Mix-and-Match Benchmark Harness, External GitHub Repos & Benchmark Architect (`Benchmark` tab / `subview: "benchmark-setup"`):**
   - Read [references/benchmark-architect.md](./references/benchmark-architect.md) whenever designing, calibrating, or packaging a benchmark harness.
   - Right after `1. Goals` (and `2. Cloud` if Cost checked), run **`opt_detect_benchmarks({ projectPath? })`** to scan read-only for runnable benchmark entry points (automatically skipping helper scripts, docs, configs, and report files), explain each in plain English (`<= 4` bullets), and draft a **Recommended Unified Benchmark Package** combining the confirmed goals and repo signals into one cohesive suite. Open `open_builder_suite({ screen: "optimizer", subview: "benchmark-setup" })`.
   - User builds any **mix-and-match** benchmark stack via `opt_save_benchmark_plan`:
     1. **Recommended Unified Benchmark Package** (`useRecommendedPackage: true`, default ON — with optional `publishToGithubAtEnd: true` to offer publishing a standalone MIT repo at conclusion)
     2. **External / GitHub Benchmark Repo URL(s)** (`externalRepos` — cloned read-only into an isolated scratch folder outside the user's repo working tree, audited before running)
     3. **Plain-English Custom Benchmark Description** (`includeCustom` + `customWorkflow` — non-technical users describe what feels slow or matters in everyday words and `opt-benchmark-architect` translates it into concrete tracks, workloads, metrics, and lossless parity checks)
     4. **Curated Auto-Detected Repo Benchmarks** (`selectedExisting` — unchecked by default so users never get stuck running 20 noisy micro-scripts)
   - Mirror into `$CAMPAIGN_DIR` once created:
     ```bash
     python3 "$OPT_CLI" record-benchmark-plan --campaign-dir "$CAMPAIGN_DIR" \
       --mode <existing|build-custom|both> [--use-recommended-package] [--include-custom] \
       [--external-repos @ext_repos.json] [--publish-to-github-at-end] \
       [--detected-benchmarks @detected.json] [--selected-existing "<csv>"] \
       [--custom-name "<str>"] [--custom-workflow "<str>"] \
       [--custom-metric "<str>"] [--custom-unit "<str>"] [--custom-direction <minimize|maximize>] \
       [--custom-workload "<str>"] [--save-location <repo-benchmarks|campaign-only>] \
       --status <designing|ready> [--confirmed]
     ```
   - **Designing, Calibrating & Hash-Locking via `opt-benchmark-architect` (`build-custom` / `both` with `status === "designing"`):**
     1. Delegate to **`opt-benchmark-architect`** (`invoke_subagent(TypeName="opt-benchmark-architect", Model="inherit", ...)`) following the **Phase 0 User-Wait Discovery Framework** and 10-pillar methodology in [references/benchmark-architect.md](./references/benchmark-architect.md):
        - **Study the app first & inventory every non-trivial User-Wait Moment** across all app types — including a **Loading-Screen, Splash & Blocking-State Audit** (scanning UI views/routes/components for every loading screen, splash screen, skeleton, or spinner that lasts `> 150 ms` in real use), launch/open-file-to-ready or live playback, interactive actions/search/seek, export/save/build, sustained stability, and metered cloud/API flows.
        - **Measure primary user waits strictly end-to-end** through the real shipping app, browser, CLI, or live server — NEVER fake "black-box shipping-app open/startup" via `dlopen`/internal library micro-probes, NEVER stop at a splash screen / loading skeleton / Frame-0 RAM copy without visible ready content or motion, and NEVER allow hiding a spinner without speeding up the underlying load/hydration/init work.
        - **Execute attached external GitHub benchmark repos live** against the current build (never pretend parsing a stale cached `summary.json` is a live measurement).
        - Structure with host/idle calibration, zero-bloat deterministic synthetic fixtures, modular `--preset smoke|standard|full`, built-in anti-cheat parity, zero-dep stats, and standalone GitHub-publishable layout (`README.md`, `METHODOLOGY.md`, `CONTRIBUTING.md`, `LICENSE`, `tests/test_scoring`, `tests/test_repo_hygiene`).
     2. Calibrate across **`>= 4` untouched runs** and verify **`CV% <= 15%`** (tune warmups/iterations to isolate noise before proposing).
     3. Publish stats AND the explicit `userWaitMoments` boundary matrix to the Side Pane via:
        ```json
        opt_save_benchmark_plan({
          "status": "ready-for-approval",
          "proposedCommand": "<exact repeatable command>",
          "proposedFiles": ["benchmarks/<slug>/run_benchmark.py", "benchmarks/<slug>/scoring.py"],
          "userWaitMoments": [
            { "trackId": "T1", "moment": "Open File to Live Playback", "trigger": "Open file in shipping app (cold & warm)", "doneWhen": "Live advancing frames + audio on screen", "measurementBoundary": "end-to-end" }
          ],
          "calibration": { "count": 4, "runs": [r1, r2, r3, r4], "mean": ..., "median": ..., "stdev": ..., "cvPct": ..., "maxCvPct": 15.0, "stable": true }
        })
        ```
        and **pause** for the user's 1-click **`Approve & SHA-256 Hash-Lock Benchmark →`** (UI-only `opt_approve_custom_benchmark({ action: "approve" })`) — or iterate on `action: "revise"` with `userNotes`.
     4. **Mirror SHA-256 Lock into `dd_campaign.py` (`lock-benchmark`):** Before `dd_campaign.py init` / Stage 2 / Stage 3, run:
        ```bash
        python3 "$OPT_CLI" lock-benchmark \
          --campaign-dir "$CAMPAIGN_DIR" --repo-root "<REPO>" \
          --command "<proposedCommand>" --files "<csv-of-repo-relative-paths>" \
          --calibration-runs "[r1,r2,r3,r4]" --max-cv-pct 15.0 \
          --name "<customName>" --metric "<customMetric>" --unit "<customUnit>" \
          --direction <minimize|maximize> --workload "<customWorkload>" \
          --save-location <repo-benchmarks|campaign-only>
        ```
        Enforces `>= 4` finite runs, `CV% <= 15%`, and in-repo SHA-256 digests (`custom_benchmark.json`, `status: "locked"`). `init` mechanically blocks overlapping `--allowlist` (`exit 2`, `ANTI_GAMING_ALLOWLIST_OVERLAP`); `cleanroom-audit` blocks any patch/worktree edit to locked files (`exit 2`, `CUSTOM_BENCHMARK_TAMPERING` / `CUSTOM_BENCHMARK_HASH_MISMATCH`).
   - **Post-Benchmark Routing:** Once confirmed (and `locked` for custom harnesses), if **1. Feature Builder** is enabled with no contract and `refinement.status === "idle"`, Builder Suite routes to `feature-builder` (`1. Refine`) first; else proceeds to Stage 1 (`Targets`).
1. **Stage 1 (Phase 00A → 00B → 00C) — Context Map, Codebase Study, Deep External Research & Evidence-Backed Discovery (Zero Budget Committed):**
   - Read [references/discovery-and-budgeting.md](./references/discovery-and-budgeting.md) and check `python3 "$OPT_CLI" schema record-research` / `schema record-discovery`.
   - **Shared Context Map:** Call **`bs_get_context_map`** once and pass the `<200`-line map to every parallel Phase 00A lens worker (`codebase`, `internal-resource`, `external-provider`).
   - **Phase 00A — Exhaustive Scoped Codebase Study:** Stream `bs_update_progress({ tool: "optimizer", kind: "discovering", title: "Phase 00A · Studying Full Codebase…", step: "Mapping subsystems, hot paths, dependencies, build flags, and external calls…", percent: 20 })`. Audit every subsystem, dependency, resource hot path, and paid API call across the confirmed scope (tailored to criteria & cloud baselines).
   - **Phase 00B — Mandatory Deep External Research:** Stream `bs_update_progress(..., title: "Phase 00B · Running Deep Optimization Research…", percent: 55)`. Research the exact stack and bottlenecks using `search_web`, connected live-docs MCP plugins (`google-cloud-developer`, `data-agent-kit-plugin`, `cloudflare`, `stripe`), and parallel read-only `research` subagents (`Model: "inherit"`):
     1. Official platform, hardware, framework, runtime, and compiler optimization docs & latest releases.
     2. Peer-reviewed papers, engineering deep dives, and empirical benchmarks for the exact bottlenecks.
     3. Zero-overhead native/SIMD/GPU/WASM/DB-engine options & roofline ceilings.
     4. Metered provider docs (prompt/context caching, batch APIs, dedup, cheaper lossless tiers, egress reduction).
     5. Known pitfalls, caveats, and lossy shortcuts to explicitly reject.
   - **Persist Research Dossier (Machine Gate):** Save ≥ 2 substantive findings, ≥ 3 distinct queries, ≥ 2 cited authoritative URLs, concrete lossless mechanisms, roofline bounds, pitfalls, and rejected ideas:
     ```bash
     python3 "$OPT_CLI" record-research --campaign-dir "$CAMPAIGN_DIR" --platform <plat> --scope <entire-app|task-area> \
       --codebase-survey @survey.json --research-findings @findings.json --rejected-ideas @rejected.json
     ```
   - **Phase 00C — Evidence-Backed Catalog:** Stream `bs_update_progress(..., percent: 85)`. Record ONLY objectively benchmarkable targets — each citing `research_refs` + `researched_mechanisms`, `criteria_impacts`, and `tradeoff_options` when opposing goals conflict — via `python3 "$OPT_CLI" record-discovery --campaign-dir "$CAMPAIGN_DIR" --platform <plat> --items @items.json --options @options.json`.
   - Refresh `open_builder_suite({ screen: "optimizer", subview: "targets" })` and pause for the user to inspect targets, select per-target trade-offs, and click **`Run Baselines & Forecast ROI →`** (`benchmark_scope.json` with `perTargetTradeoffs`).
2. **Stage 2 (Phase 0 & 0.5) — Untouched Baselines & Honest ROI Table:**
   - Read [references/regression-parity-and-repair.md](./references/regression-parity-and-repair.md).
   - Stream progress via `dd_campaign.py baseline-progress` and `bs_update_progress`.
   - Run $\ge 4\times$ untouched baseline repeats on user-selected targets (avoiding `df=1` noise blowup), verify baseline $I_{\text{func}}$, $I_{\text{UI}}$, $I_{\text{qual}}$, and publish Modest vs. Ambitious goals + Performance Gains ratings (`High Gain` / `Moderate Gain` / `Small Gain` / `Skip`) + `criteria_impacts` / `tradeoff_note` / `--tradeoff-summary` via `dd_campaign.py set-goals` honoring `tradeoffPriority` and `perTargetTradeoffs`.
   - **Plain-English Copy Rule:** Keep `--modest-rationale` and `--ambitious-rationale` in crisp plain English (Modest = surgical lower-risk fixes vs. Ambitious = deeper architectural refactors).
   - Refresh `open_builder_suite({ screen: "optimizer", subview: "roi" })` and wait for **`Confirm Budget & Launch Optimizer →`** or **`Pilot 1 Top Target First →`**.
   - **Pilot Mode (`pilotMode: true`):** Execute full clean-room Stage 3–4 on `pilotTargetId` first, report measured gain + actual quota/time, and let the user decide whether to scale out.
3. **Stage 3 (Phases 1–3) — Fleet Search, 5-Stage Clean-Room Gate & Keep-Gains-Fix-Regressions:**
   - Read [references/roles-and-prompts.md](./references/roles-and-prompts.md) and [references/cleanroom-antigaming-spec.md](./references/cleanroom-antigaming-spec.md).
   - Run `dd_campaign.py init` (`has_ui` auto-enables on `web`/`macos`/`windows`/`ios` unless explicit `--no-ui`; requires non-empty `--surrounding-check-cmd` and, when `has_ui`, `--ui-check-cmd`), `snapshot`, and `record-baseline` (requires non-empty verified surrounding, UI, and lossless quality checks).
   - Every worker yardstick registered via `register-yardstick` MUST include `--includes-regression-smoke` (and `--includes-quality-guard` unless quality degradation was explicitly approved) so inner-loop edits catch breakage immediately.
   - Before logging ANY non-baseline passing evaluation via `record-eval` (sole ledger writer: Clean-Room Evaluator), run **`dd_campaign.py verify-iteration --campaign-dir "$CAMPAIGN_DIR" --snapshot-hash <HASH> --worktree <CLEANROOM_WT>`** — this mechanically executes Stage A (`cleanroom-audit`), Stage B (`correctness_cmd`), Stage C (`surrounding_check_cmd`), Stage D (`ui_check_cmd`), and Stage E (`quality_check_cmd`) against the exact snapshot hash and writes a tamper-evident SHA-256 verification receipt (`verification_receipts/<HASH>.json`) enforced by both `record-eval` and `victory-check`.
   - Run `dd_campaign.py bandit-allocate` after every true eval (exact Eq. 1 Kendall's $\tau$ yardstick fidelity, L1–L4 escalation, bounded repair workers, hard cap enforcement).
   - Refresh `open_builder_suite({ screen: "optimizer", subview: "benchmarks" })` (`Live Runs`) and publish verified wins via `dd_campaign.py document-win` + `open_builder_suite({ screen: "optimizer", subview: "wins" })`.
4. **Stage 4 (Phase 4) — Student-$t$ LCB Selection, Victory Auditor Gate & "Lock & Learn" Closure:**
   - Independent Victory Auditor verifies all 5 stages from scratch and runs `dd_campaign.py victory-check --min-reevals 2`. Publish ONLY on `CONFIRM`.
   - **"Lock & Learn" Closure:** Promote verified wins and dead-ends into durable guardrails:
     ```bash
     node "$HOME/.gemini/config/plugins/builder-suite/engines/error-checker/scripts/mqa.mjs" lock-and-learn \
       --project "<dir>" --campaign-dir "$CAMPAIGN_DIR" --json
     ```
     Apply suggested `.qa/master-qa-loop/diff-rules.json` checks, add regression tests for gaps in `regressionTestAudit`, and persist concise `AGENTS.md` / `/learn` guardrails.
   - **Optional Standalone GitHub Benchmark Release (at Conclusion):** When `customBenchmark.publishToGithubAtEnd` is enabled (or the user clicks **`Prepare & Publish Benchmark to GitHub →`** in the **Wins** tab), delegate to `opt-benchmark-architect` (`Model: "inherit"`) to assemble a standalone sanitized benchmark repo (`README.md`, `METHODOLOGY.md`, `CONTRIBUTING.md`, `LICENSE`, zero large binaries, unit + hygiene tests passing with `0` secrets/local paths) and pause for explicit user review before creating or pushing any GitHub repository.
   - Hand off all `files_changed` from confirmed wins to **3. Error Checker** (or **4. Security Audit**) if queued next.

---

## Optional Proactive Recipe · Weekly Cloud Cost Drift Watch (`/schedule`)

Pair Optimizer with `/schedule` (strictly read-only — zero file edits or cloud mutations) to catch cloud cost creep early:
1. Run `opt_collect_cloud_baselines` against signed-in providers (`gcp`, `aws`, `cloudflare`, etc.).
2. Diff active billable APIs, warm instance counts, `detectedCostDrivers`, and 30-day spend against saved `cloud-accounts.json`.
3. Report drift alerts in chat, recommending a targeted **Optimizer (`Lower Costs`)** run.

### References (Load On Demand)
- [references/benchmark-architect.md](./references/benchmark-architect.md)
- [references/discovery-and-budgeting.md](./references/discovery-and-budgeting.md)
- [references/regression-parity-and-repair.md](./references/regression-parity-and-repair.md)
- [references/duodiscover-rl-architecture.md](./references/duodiscover-rl-architecture.md)
- [references/roles-and-prompts.md](./references/roles-and-prompts.md)
- [references/cleanroom-antigaming-spec.md](./references/cleanroom-antigaming-spec.md)
- [references/rl-workloads-playbook.md](./references/rl-workloads-playbook.md)
- [references/lean-arm64-equivalence.md](./references/lean-arm64-equivalence.md)
- [references/macos-desktop-integration.md](./references/macos-desktop-integration.md)

# 3-Stage Research-Backed, Benchmark-First Discovery, Expected ROI Forecasting, Lossless Quality & Gemini Ultra Quota Budgeting

Before writing a single optimization edit — and **BEFORE running discovery or presenting any candidate optimization list to the user** — Builder Suite **2. Optimizer** follows a **Goals-First, Research-Backed, Benchmark-First Flow** inside the native **Builder Suite MCP App (`open_builder_suite`)**:
0. **Phase 00-Pre (Optimization Goals, Trade-Offs & Cloud Usage Baselines — BEFORE Discovery):** Confirm the user's criteria (`performance`, `efficiency`, `cost`) and tie-breaker (`tradeoffPriority`) on **`1. Goals`** (`subview: "criteria"`, saved via `opt_save_criteria`). When **`Lower Costs`** is selected, advance to **`2. Cloud`** (`subview: "cloud"`, powered by `opt_detect_cloud_providers` / `opt_save_cloud_baselines`) to inspect signed-in cloud providers and pull real read-only usage baselines (`baselineMode: "live-cloud"`) or explicitly agree to modeled code/pricing estimates (`baselineMode: "estimates-only"`).
0b. **Phase 00-Bench (User-Wait-First Mix-and-Match Benchmark Harness, External GitHub Repos & Benchmark Architect — `Benchmark` tab / `subview: "benchmark-setup"`):** Right after `1. Goals` (and `2. Cloud` when Cost is checked), call `opt_detect_benchmarks` to scan read-only for runnable benchmark entry points (skipping helper scripts, docs, and report files), explain each in plain non-jargon English (`<= 4` bullets), infer the app's domain, and draft a **Recommended Unified Benchmark Package** covering every non-trivial moment that makes the user wait. The user mixes and matches any combination of: the Recommended Unified Package, pasted external GitHub benchmark repo URL(s), a plain-English custom benchmark description, and specific repo benchmarks (`opt_save_benchmark_plan`, mirrored via `dd_campaign.py record-benchmark-plan`). When building a unified or custom package, delegate to **`opt-benchmark-architect`** (`Model: "inherit"`, [benchmark-architect.md](./benchmark-architect.md)) to complete a Phase 0 User-Wait Discovery Audit, measure every primary user wait **end-to-end through the real shipping app / browser / CLI / live server** (never faking shipping-app open/startup via internal `dlopen`/library probes or parsing stale cached external JSONs), calibrate across `>= 4` untouched runs (`CV% <= 15%`), publish `userWaitMoments` for transparent boundary review, pause for 1-click **`Approve & SHA-256 Hash-Lock Benchmark →`** (`opt_approve_custom_benchmark`), mirror the lock via `dd_campaign.py lock-benchmark`, and offer standalone sanitized GitHub publishing in the **Wins** tab when optimization concludes.
1. **Stage 1 (Phase 00A → 00B → 00C — Deep Codebase Study, Mandatory Deep External Research & Scope Selection):**
   - **Phase 00A (Exhaustive Codebase Study):** Study the entire scoped codebase, runtime configs, dependencies, build/compiler flags, memory/GPU/I/O hot paths, and external SDK/API clients across all 3 lenses (`codebase`, `internal-resource`, `external-provider`), tailored to the confirmed `optimization_criteria`.
   - **Phase 00B (Mandatory Very Deep External Research):** After finishing the codebase study, run deep multi-source external research (`search_web`, official platform/runtime/compiler docs, papers, engineering benchmarks, release notes, and provider caching/pricing docs — using parallel read-only `research` subagents with `Model: "inherit"` on large stacks) specifically tailored to the bottlenecks and versions discovered in Phase 00A. Persist the complete survey & cited findings via **`dd_campaign.py record-research`**.
   - **Phase 00C (Evidence-Backed Target Menu):** Call **`dd_campaign.py record-discovery`** (mechanically gated on `research_dossier.json` and valid `research_refs` + `researched_mechanisms` per item, with `criteria_impacts` and explicit `tradeoff_options` wherever selected criteria oppose each other!). Present *everything worthwhile, researched, and benchmarkable* inside **2. Optimizer → Targets** with the collapsible Research Dossier right above the targets. **Do NOT ask for budget/RL confirmation yet!** The user inspects the research, picks any per-target trade-offs, checks which options to benchmark, and clicks **`Run Baselines & Forecast ROI →`** — saving `benchmark_scope.json` (including `perTargetTradeoffs`) AND immediately messaging the active Antigravity thread via `app.sendMessage()`.
2. **Stage 2 (Phase 0 & 0.5 — Measure Baselines & Forecast Expected ROI):** Run untouched $x_0$ baselines (`≥ 4×` repeats for `< 30s` evals so `df ≥ 3` avoids `15.95×` noise-floor blowup) ONLY on the user's selected options, stream `dd_campaign.py baseline-progress` + `bs_update_progress`, compute honest per-project expected ROI forecasts (`--project-forecasts`, explicitly flagging low-ROI items to skip) + Modest vs. Ambitious goals via `dd_campaign.py set-goals`, and refresh `open_builder_suite({ screen: "optimizer", subview: "roi" })`.
3. **Stage 3 (Phase 0.75 — Review ROI, Set Budget & Launch RL):** ONLY AFTER seeing real measured baselines and expected ROI does the user choose their Modest/Ambitious/Custom goal, optionally tune per-project Time Budgets (`0.25h` steps), Neon Worker sliders, Hard Caps, Lossless Quality policy, and Assembly opt-in on Budget Tuning, and click **`Confirm Budget & Launch Optimizer →`** — saving `user_selection.json` AND immediately notifying the active Antigravity thread via `app.sendMessage()`.

> **Git Hygiene:** Always place `--campaign-dir` in a scratch/temp folder outside the git repo (e.g. `<scratch>/duodiscover`) OR add `.duodiscover/` to `.git/info/exclude` so campaign artifacts never dirty `git status`.

---

## 1. Model Requirement: Gemini 4 Neon Exclusively

- This skill runs **exclusively on Gemini 4 Neon** (passing `Model: "inherit"` on every subagent/teamwork invocation so all workers, orchestrators, critics, evaluators, and auditors inherit the active Gemini 4 Neon model & effort level).
- **Never** downgrade workers to Flash, Hydrogen, Lite, or any other model tier.
- If the active session is not currently on Gemini 4 Neon, inform the user to switch to **Gemini 4 Neon** before starting optimization.

---

## 1.5. Phase 00-Pre — Optimization Criteria, Honest Trade-Offs & Cloud Usage Baselines

Never start Phase 00A/00B discovery or invent benchmark metrics before `optimization_criteria` is confirmed via `opt_save_criteria` (and mirrored into the campaign via `dd_campaign.py record-criteria --campaign-dir "$CAMPAIGN_DIR" --goals <csv> --tradeoff-priority <priority>`).

### Tailoring Phase 00A/00B Lenses to Confirmed `optimization_criteria`

| Confirmed Criterion | Primary Discovery Lenses | Primary Benchmark Metrics & Phase 00B Research Focus |
|---|---|---|
| **`performance`** *(Improve Speed)* | `codebase` (primary), `internal-resource` | Latency (`p50`/`p95`/`p99` ms), cold start, LCP/INP, throughput (`ops/s`), frame pacing/FPS; research SOTA lossless algorithms, SIMD/GPU offload, concurrency, zero-copy pipelines, compiler/JIT flags. |
| **`efficiency`** *(Less Hardware)* | `internal-resource` (primary), `codebase` | Peak & steady-state RAM/VRAM MB, CPU utilization/wattage, battery/thermal draw, disk read/write amplification, binary/bundle KB, thread/pool footprint; research compact layouts (SoA/arenas), streaming I/O, backpressure, idle eviction. |
| **`cost`** *(Lower Cloud Bills)* | `external-provider` (primary), `internal-resource` | Metered \$ per 1k requests/jobs or projected \$/month across cloud compute, DB reads/writes, storage egress, and AI/API tokens (with **same or better** service & quality); research prompt/context caching, batch APIs, deduplication, query/egress elimination, zero-egress tiers, right-sized serverless/caching. |

- **When 2 or all 3 criteria are checked (Honest Trade-Off Rule):**
  - **You can usually maximize 1 criterion — sometimes 2 — at once.** Never pretend an optimization is a "free win" across all 3 when it trades one against another (e.g., always-warm replicas or larger RAM caches speed up responses while raising monthly cloud bills or memory footprint; request batching or heavier compression cuts bills while adding tail latency).
  - Always check `tradeoffPriority`:
    - `pareto-choose` *(Recommended)*: Present explicit side-by-side `tradeoff_options` on conflicting targets so the user picks Option A vs. Option B case-by-case.
    - `performance` / `efficiency` / `cost`: Favor that winning criterion on ties, while still surfacing explicit `tradeoff_options` whenever a high-impact alternative exists in the opposite direction.
  - Record per-target `criteria_impacts` and `tradeoff_options` in `dd_campaign.py record-discovery`, and propagate the user's `perTargetTradeoffs` into `dd_campaign.py set-goals` (`criteria_impacts`, `tradeoff_note`, and `--tradeoff-summary`).

### Concrete `record-discovery` JSON Example (`criteria_impacts` & `tradeoff_options`)

```json
{
  "id": "api_inference_tier",
  "title": "Document Enrichment Pipeline — Caching, Batching & Provisioning",
  "category": "external-provider",
  "benchmarkable": true,
  "benchmark_metric": "cost_usd_per_1k_docs_and_p95_ms",
  "benchmark_unit": "USD/1k docs & ms",
  "benchmark_direction": "lower_is_better",
  "benchmark_summary": "Measures metered API + cloud compute USD per 1,000 documents alongside end-to-end p95 response latency (ms) on a fixed 200-document fixture asserting byte-identical structured JSON outputs.",
  "researched_mechanisms": [
    "Content-hash deduplication + provider prompt/context caching for shared system prefixes",
    "Async micro-batching on provider batch endpoint vs. always-warm low-latency pool"
  ],
  "research_refs": ["res_provider_caching_01"],
  "criteria_impacts": {
    "performance": "tradeoff",
    "efficiency": "improves",
    "cost": "improves"
  },
  "tradeoff_summary": "Batching + scale-to-zero cuts monthly cloud & API bills by ~55%, whereas keeping warm workers + synchronous calls cuts p95 latency by ~45% at higher monthly spend.",
  "tradeoff_options": [
    {
      "id": "opt_lower_bill",
      "label": "Option A · Lower Cloud Bill",
      "favors": "cost",
      "gains": "Cuts metered API + compute spend ~55% via prompt caching, batch endpoint, and scale-to-zero workers with identical output quality.",
      "tradeoff": "Adds ~400–900 ms cold/batch wait time on uncached requests."
    },
    {
      "id": "opt_faster_speed",
      "label": "Option B · Faster Speed",
      "favors": "performance",
      "gains": "Cuts p95 latency ~45% via warm worker instances, in-memory prefix cache, and parallel fan-out.",
      "tradeoff": "Keeps warm-instance billing active (+~$90/mo vs. Option A) and increases steady-state RAM."
    }
  ]
}
```
*(Schema constraints enforced by `dd_campaign.py`: `criteria_impacts` keys must be in `{"performance", "efficiency", "cost"}` and values in `{"improves", "neutral", "tradeoff"}`; each entry in `tradeoff_options` requires unique non-empty `id`, `label`, `favors` in `{"performance", "efficiency", "cost", "balanced"}`, `gains`, and `tradeoff`.)*

### Safe, Read-Only Cloud Usage Baseline Commands & Zero-Secret Hygiene

When **`Lower Costs`** is selected and `baselineMode === "live-cloud"`:
1. **Check connected Antigravity plugins first:** Call `list_plugin_accounts` to see which cloud/SaaS providers are already authenticated via Plugins Manager OAuth (e.g., Cloudflare, Stripe, Google Cloud).
2. **Inspect project providers via `opt_detect_cloud_providers`**, then run ONLY official **read-only** CLI queries for signed-in providers to gather real 30-day usage & spend telemetry before proposing cost benchmarks:
   - **GCP / Firebase (Cloud Billing, BigQuery, Firestore, Cloud Storage):**
     ```bash
     gcloud auth list --filter=status:ACTIVE --format="value(account)"
     gcloud config get-value project
     gcloud beta billing projects describe "<PROJECT_ID>" --format="yaml(billingAccountName,billingEnabled)"
     # If BigQuery Billing Export is configured (read-only query on user's export table):
     bq query --use_legacy_sql=false --nouse_cache \
       'SELECT service.description, ROUND(SUM(cost), 2) AS usd_30d FROM `<PROJECT_ID>.<BILLING_DATASET>.gcp_billing_export_v1_*` WHERE usage_start_time >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 30 DAY) GROUP BY 1 ORDER BY 2 DESC LIMIT 15'
     # Read-only service usage metrics (e.g. Firestore reads, Storage egress, Cloud Run requests):
     gcloud monitoring time-series list --project="<PROJECT_ID>" --filter='metric.type="firestore.googleapis.com/document/read_count"' --interval-start-time="<ISO8601_30D_AGO>" --format=json
     ```
   - **Cloudflare (Workers, R2, D1, KV):**
     ```bash
     wrangler whoami
     # For Workers/R2/D1 analytics & request volumes, prefer the connected Cloudflare MCP plugin (if signed in via list_plugin_accounts) or read-only Wrangler inspection (`wrangler deployments list`, `wrangler d1 info <DB>`).
     ```
   - **AWS (Cost Explorer & STS):**
     ```bash
     aws sts get-caller-identity --output json
     aws ce get-cost-and-usage \
       --time-period Start=YYYY-MM-DD,End=YYYY-MM-DD \
       --granularity MONTHLY \
       --metrics UnblendedCost UsageQuantity \
       --group-by Type=DIMENSION,Key=SERVICE
     ```
   - **Vercel / Supabase / Metered AI & SaaS APIs (OpenAI, Anthropic, Gemini API, Stripe, etc.):**
     ```bash
     vercel whoami && vercel ls --limit 10
     supabase projects list
     # For metered AI/SaaS APIs without a read-only billing CLI, combine codebase call-site/token-volume instrumentation + published per-token/per-call pricing + user-entered monthly spend notes from `2. Cloud`.
     ```
3. **If a provider is NOT signed in:** Never bypass auth or read credential files. Guide the user cleanly through the official login flow (`gcloud auth login`, `aws sso login`, `wrangler login`, `vercel login`, `supabase login`, or Plugins Manager OAuth), then re-verify with `opt_detect_cloud_providers`.
4. **If `baselineMode === "estimates-only"`:** Compute cost baselines transparently from code call counts + published provider pricing + user monthly spend notes from `opt_save_cloud_baselines`, and state explicitly in Targets & ROI that dollar figures are **modeled estimates** rather than live invoice telemetry.
5. **Strict Zero-Secret Hygiene:**
   - **NEVER** read `.env`, `.env.local`, service-account JSON keys, `~/.aws/credentials`, or OAuth tokens to pull billing data.
   - **NEVER** print, log, or persist API keys, bearer tokens, cookies, full account secrets, or raw credentials into `cloud_baselines.json`, `MEMORY.md`, or chat replies. Record only safe public labels (e.g., masked AWS account `****1234`, GCP project ID, service names, aggregate counts, and monthly USD totals).

---

## 1.6. Phase 00-Bench — Existing Benchmark Detection & Custom Hash-Locked Benchmark Harness

Immediately after **`1. Goals`** (and **`2. Cloud`** when `Lower Costs` is checked), ensure the campaign has a repeatable, tamper-proof benchmark foundation on the **`Benchmark`** tab (`open_builder_suite({ screen: "optimizer", subview: "benchmark-setup" })`):

1. **Read-Only Benchmark Detection (`opt_detect_benchmarks`):**
   - Call `opt_detect_benchmarks({ projectPath? })` to scan the project root read-only for existing benchmark harnesses (`package.json` bench scripts, `benchmarks/`/`benches/`, `Cargo.toml` `[[bench]]`, `pytest-benchmark`/`asv`, `BenchmarkDotNet`, `XCTMetric`, Go `Benchmark*`, etc.).
2. **User Mode & Storage Choice (`opt_save_benchmark_plan` + `dd_campaign.py record-benchmark-plan`):**
   - Let the user choose **`existing`** (*Use Existing Benchmark(s)*), **`build-custom`** (*Build a Custom Benchmark Harness*), or **`both`** (*combine existing + new custom harness*).
   - For `build-custom` / `both`, capture any optional user specification (`customName`, `customWorkflow`, `customMetric`, `customUnit`, `customDirection`, `customWorkload`) and storage location:
     - **`repo-benchmarks`:** Save the harness permanently under `benchmarks/` in the repository so the team can re-run it after the campaign.
     - **`campaign-only`:** Keep the harness isolated inside `$CAMPAIGN_DIR` for this optimization run only.
3. **Design, Calibrate (`>= 4×`, `CV% <= 15%`), Approve & SHA-256 Hash-Lock:**
   - When `status === "designing"`, build a deterministic, realistic benchmark script (+ pinned/synthetic fixture when needed) tailored to the user's confirmed goals & platform.
   - Run **`>= 4` untouched baseline repeats** and compute mean, median, stdev, and `CV%`. Verify **`CV% <= 15%`** (if noisy, tighten warmups/iterations or isolate I/O before proposing).
   - Call `opt_save_benchmark_plan({ status: "ready-for-approval", proposedCommand, proposedFiles, calibration, ... })` and **pause cleanly** for the user's 1-click **`Approve & SHA-256 Hash-Lock Benchmark →`** (`opt_approve_custom_benchmark({ action: "approve" })`) — or revise if they click revise with `userNotes`.
   - Mirror the lock via **`dd_campaign.py lock-benchmark`** once `$CAMPAIGN_DIR` exists (always BEFORE `dd_campaign.py init` / Stage 2 / Stage 3):
     ```bash
     OPT_CLI="$HOME/.gemini/config/plugins/builder-suite/engines/optimizer/dd_campaign.py"
     python3 "$OPT_CLI" lock-benchmark \
       --campaign-dir "$CAMPAIGN_DIR" --repo-root "<REPO>" \
       --command "<exact repeatable command>" \
       --files "<csv of repo-relative script & fixture paths>" \
       --calibration-runs "[r1,r2,r3,r4]" --max-cv-pct 15.0 \
       --name "<name>" --metric "<metric>" --unit "<unit>" \
       --direction <minimize|maximize> --workload "<workload>" \
       --save-location <repo-benchmarks|campaign-only>
     ```
4. **Mechanical Anti-Gaming Protections (Enforced by `dd_campaign.py`):**
   - `lock-benchmark` rejects `< 4` finite calibration runs, rejects `CV% > max-cv-pct` (default `15.0%`), rejects path traversal or symlinks escaping `--repo-root`, and writes `custom_benchmark.json` (`status: "locked"`) with per-file SHA-256 digests.
   - `dd_campaign.py init` mechanically blocks (`exit 2`, `ANTI_GAMING_ALLOWLIST_OVERLAP`) if `--allowlist` overlaps any locked custom benchmark file.
   - `dd_campaign.py cleanroom-audit` mechanically blocks (`exit 2`, `CUSTOM_BENCHMARK_TAMPERING` / `CUSTOM_BENCHMARK_HASH_MISMATCH`) if any candidate `.patch` or on-disk worktree modifies or tampers with locked benchmark files.

---

## 2. Phase 00A — Exhaustive Codebase Study Across 3 Optimization Lenses

Before running any research query or listing a single target, study the **entire scoped repository** (every subsystem, entry point, hot loop, dependency manifest, build/compiler configuration, profiler/benchmark fixture, and external SDK/API client) across **three lenses**:

| Category (`category`) | What to Scan For | Concrete Examples |
|---|---|---|
| **`codebase`** *(Always included)* | Compute hot paths, startup/load time, latency, throughput, memory allocations, DB queries/indexes, bundle/binary size, lock contention, render loops | API/SQL query p95; Web LCP/INP & bundle KB; cold start ms; parser/job throughput; UI frame pacing or video FPS |
| **`internal-resource`** | Expensive local compute & hardware resources: RAM/heap/VRAM spikes, CPU/GPU/battery/thermal burn, disk I/O thrashing, redundant background threads/caches | Peak heap/RAM MB; CPU/wattage under load; DB connection saturation; disk read amplification; worker pool idle memory |
| **`external-provider`** | Paid external services & metered usage: LLM/AI API token spend, redundant external API calls, uncached cloud DB/storage/egress queries, polling loops, excessive retries, cloud GPU/compute hours | Paid LLM/transcription API \$ per 100 jobs; redundant cloud DB reads/sec; S3/GCS egress MB per session; paid third-party webhook/geocoding calls |

*(In `entire-app` scope, `record-research` requires ALL 3 lenses to be explicitly audited and listed in `lenses_covered` — if a lens has no opportunities, e.g., an offline app with zero paid APIs, record that confirmation explicitly in `lens_notes` rather than silently skipping it.)*

---

## 2.5. Phase 00B — Mandatory Very Deep External Research (BEFORE Showing Targets!)

**NEVER rely solely on static memory or quick guesswork.** Once Phase 00A has mapped the real codebase architecture, exact library/compiler/SDK versions, and concrete bottlenecks, conduct **very deep, multi-angle external research** BEFORE running `record-discovery`:

1. **Research Every Major Bottleneck & Stack Dependency Deeply:**
   - Use `search_web` directly — and for large codebases or ≥ 3 distinct bottlenecks, fan out parallel read-only **`research` subagents** (`Model: "inherit"`, never downgraded) to investigate separate subsystems simultaneously!
   - Search across at least **4 authoritative angles**:
     1. **Official Platform / Framework / Runtime Docs & Release Notes:** Latest zero-copy APIs, compiler/JIT/AOT flags (e.g., Metal 3 `MTLHeap`, `.NET` Dynamic PGO / NativeAOT, Swift `Span`/ownership, React Compiler / streaming SSR, Cloudflare Workers/R2/D1 caching).
     2. **SOTA Lossless Algorithms, Data Structures & Papers:** Recent academic papers (arXiv/SIGGRAPH/OSDI/VLDB/PLDI), engineering deep dives, SIMD/vectorization, lock-free structures, cache-conscious layouts (SoA, arena/slab pools, incremental indexing).
     3. **Hardware / Browser / Engine Roofline Ceilings & Empirical Benchmarks:** What theoretical throughput or latency floor the target hardware/runtime can actually achieve, and which widely-cited tricks actually fail or regress in practice.
     4. **External Provider Efficiency & Pricing Docs (if applicable):** Context/prompt caching, batch APIs, deduplication, streaming, local pre-filtering (VAD/hashing), query batching, and egress-free storage tiers that keep output quality 100% identical.
2. **Document Rejected / Lossy Ideas Explicitly:**
   - Record promising-sounding ideas you researched and intentionally **rejected** (e.g., lossy downscaling, unsafe shortcuts, already-saturated I/O bottlenecks, or deprecated APIs) in `--rejected-ideas` so the user gets full transparency and workers don't waste search budget re-discovering dead ends.
3. **Pass the Machine Gate (`dd_campaign.py record-research`):**
   ```bash
   OPT_CLI="$HOME/.gemini/config/plugins/builder-suite/engines/optimizer/dd_campaign.py"
   python3 "$OPT_CLI" record-research \
     --campaign-dir "$CAMPAIGN_DIR" \
     --platform <backend|web|macos|windows|ios|linux|core> \
     --scope <entire-app|task-area> \
     --codebase-survey @/path/to/survey.json \
     --research-findings @/path/to/findings.json \
     --rejected-ideas @/path/to/rejected.json
   ```
   *(The CLI mechanically enforces: `files_scanned_count >= 1`, mapped subsystems, audited dependencies, all 3 lenses covered for `entire-app`, substantive `survey_summary`, `>= 2` deep research findings, `>= 3` distinct `queries_run`, `>= 2` cited authoritative `sources` with valid URLs, concrete `key_techniques`, `expected_impact`, `lossless_guarantees`, and `pitfalls_and_tradeoffs`. Supports inline JSON or `@path/to/file.json`.)*

### Hard Benchmarkability & Research-Provenance Filter (Phase 00C)
- **NEVER list anything that cannot be objectively benchmarked** with a repeatable, automated scalar (or multi-objective geometric mean) command.
- **NEVER silently drop a worthwhile high-impact target simply because no pre-existing benchmark suite exists in the repo!** Whenever a real bottleneck lacks an existing benchmark, Optimizer offers to **build, calibrate (`>= 4×`, `CV% <= 15%`), and SHA-256 hash-lock a custom benchmark harness in Phase 00-Bench** (`opt_save_benchmark_plan` / `opt_approve_custom_benchmark` + `dd_campaign.py lock-benchmark`) so the target is measured repeatably and protected from tampering.
- **NEVER list an item without linking it to Phase 00B research:** Every item passed to `record-discovery` MUST include `researched_mechanisms` (≥ 1 concrete lossless technique discovered in Phase 00B) and `research_refs` (≥ 1 valid finding ID from `research_dossier.json`).
- Skip vague hygiene items ("cleaner code", "better readability", "general refactoring") unless they directly move a measurable benchmark.
- Every listed item MUST include a **brief, plain-English explanation of what will be benchmarked** (exact metric, unit, direction, workload/fixture, and how it is measured):
  - *Examples across app types:*
    1. **Web / SaaS — Largest Contentful Paint & Bundle Size** (`codebase`) — *Benchmarked on:* median LCP (`ms`) and gzipped main-bundle `KB` on built production preview under identical visual/DOM parity.
    2. **Backend / API — Order Search p95 Latency** (`codebase`) — *Benchmarked on:* p95 SQL + JSON response latency (`ms`) on a realistic 500k-row fixture asserting byte-identical query results.
    3. **Desktop / Native — Cold Launch & Document Open Latency** (`internal-resource`) — *Benchmarked on:* elapsed milliseconds from process launch / document open to interactive window ready, with identical UI & file fidelity.

---

## 3. Tiered Scope-vs-Cost Options (Option A / B / C / Optimize Everything)

Always present **both**:
1. **Individual benchmarkable items** (so the user can cherry-pick specific items OR choose **"Optimize Everything"**), AND
2. **Tiered Depth / Architecture Options** showing incremental scope against estimated **wall-clock hours** and **% of weekly quota for Gemini Ultra 5× and Ultra 20×**:

*Illustrative Example (Backend / Data App):*

| Option | Scope | Est. Hours | Ultra 5× Weekly % | Ultra 20× Weekly % |
|---|---|---|---|---|
| **Option A** *(Recommended baseline)* | Query plans, indexing, connection pooling & benchmarking candidate DB engines (`codebase` + `internal-resource`) | ~1.5 h | ~12% *(10–14%)* | ~3.0% *(2.5–3.5%)* |
| **Option B** | **Everything in Option A** + rewriting the hot query/ingest engine in Rust with FFI benchmarks | ~4.0 h | ~32% *(27–37%)* | ~8.0% *(6.7–9.3%)* |
| **Option C — Optimize Everything** | Option B + paid external API call caching & token-spend reduction (`external-provider`) | ~5.5 h | ~44% *(37–51%)* | ~11.0% *(9.2–12.8%)* |

Validate and compute exact estimates automatically using `dd_campaign.py record-discovery` (after `record-research` has passed!):
```bash
OPT_CLI="$HOME/.gemini/config/plugins/builder-suite/engines/optimizer/dd_campaign.py"
python3 "$OPT_CLI" record-discovery \
  --campaign-dir "$CAMPAIGN_DIR" \
  --fleet-size 4 \
  --items @/path/to/items.json \
  --options @/path/to/options.json
```
*(The CLI blocks with exit code 2 if `research_dossier.json` is missing, or if any item is missing `benchmark_metric`, `benchmark_unit`, `benchmark_summary`, `researched_mechanisms`, valid `research_refs`, or is marked `benchmarkable: false`.)*

---

## 4. Gemini 4 Neon Quota Calibration (Ultra 5× & Ultra 20×) & User Caps

Use `dd_campaign.py estimate-budget` to compute transparent, calibrated estimates before asking the user for approval:

```bash
OPT_CLI="$HOME/.gemini/config/plugins/builder-suite/engines/optimizer/dd_campaign.py"
python3 "$OPT_CLI" estimate-budget \
  --hours 4.0 --fleet-size 4 --num-targets 1
```

### Reference Table (4-Agent Gemini 4 Neon Fleet, ~85% Prompt Cache Hit Rate, 1.15× Orchestrator/Evaluator Overhead)

| Wall-Clock Budget | Est. API-Equiv (Gemini 4 Neon) | Est. Ultra 5× Weekly Limit | Est. Ultra 20× Weekly Limit | Typical Campaign Scope |
|---|---|---|---|---|
| **1.0 hour** | ~\$28 | ~8% *(6.7–9.4%)* | ~2.0% *(1.7–2.3%)* | Single focused bottleneck / quick L1–L2 pass |
| **2.0 hours** | ~\$56 | ~16% *(13–19%)* | ~4.0% *(3.4–4.7%)* | Standard single-feature DuoDiscover run |
| **4.0 hours** | ~\$113 | ~32% *(27–38%)* | ~8.0% *(6.7–9.4%)* | Multi-target optimization or targeted native rewrite |
| **8.0 hours** | ~\$225 | ~64% *(54–75%)* | ~16.1% *(13.4–18.8%)* | Full deep DuoDiscover campaign across codebase |

*Calibration transparency:* Derived from Gemini 4 Neon published API rates (\$3.00 / \$0.15 / \$15.00 per 1M uncached input / cached input / output tokens) and DuoDiscover Appendix F.3 multi-agent turn volume. Because Google AI Ultra weekly pools are dynamic, **always remind the user to verify current headroom with `/usage`** and **explicitly ask if they want to set a hard cap** (`--max-hours`, `--max-true-evals`, `--max-ultra-5x-pct`, or `--max-ultra-20x-pct`). Once set in `contract.json`, `dd_campaign.py bandit-allocate` automatically halts search and triggers Phase 4 Victory Audit as soon as the cap is reached.

---

## 5. Strict Zero-Output-Quality-Degradation Policy (Lossless by Default)

- **Default Rule = ALWAYS NO** to any optimization that degrades output quality — visual fidelity, rendered frames, color/HDR accuracy, audio quality, model/LLM output quality, compression quality, or numerical precision.
- For example, whether optimizing a web app, backend service, or desktop app:
  - **ALLOWED:** Better algorithms, query indexing/batching, caching with exact invalidation, zero-copy memory/texture reuse, reduced lock contention, SIMD/compiler tuning, and code-splitting that produce **identical visual, functional, and data output**.
  - **STRICTLY FORBIDDEN (unless explicitly approved by the user):** Lossy image/media downscaling, dropping frames, skipping validation/a11y/error guards, loosening numerical tolerances, or returning approximate results.
- During the Phase 00 selection prompt, **flag any discovered item where `may_affect_output_quality=true`** and state:
  > *"By default, all optimizations will be strictly lossless (zero degradation to visual, audio, numerical, or exported output quality). Would you like to keep lossless quality strictly enforced (Recommended), or are you open to any controlled quality trade-offs on specific items?"*
- Only pass `--allow-quality-degradation` to `dd_campaign.py init` if the user explicitly opts in; otherwise `allow_quality_degradation=false` is frozen in `contract.json` and machine-enforced by `record-eval`, `fidelity-test`, `cleanroom-audit`, `select-best`, and `victory-check`.

---

## 6. Native Antigravity MCP App (`open_builder_suite` — Wildwood Design System v2027.4)

To avoid dumping giant walls of text into chat and to enable true two-way interaction with your active Antigravity thread, open **Builder Suite → 2. Optimizer** (`builder-suite_suite`) right after `record-research` + `record-discovery`:

```json
open_builder_suite({
  "screen": "optimizer",
  "subview": "targets",
  "campaignDir": "<CAMPAIGN_DIR>"
})
```

*(Optional standalone browser fallback only when running outside an MCP App host: `PYTHONDONTWRITEBYTECODE=1 python3 "$HOME/.gemini/config/plugins/builder-suite/engines/optimizer/pm_server.py" --campaign-dir "$CAMPAIGN_DIR" --port 0`.)*

- **Multi-Screen Goals-First Workflow, Deep Research Dossier & Two-Way Thread Messaging:**
  - **1. Goals (`subview: "criteria"`):** Clean, dedicated outset screen where the user picks 1, 2, or all 3 optimization criteria (**Improve Performance**, **Improve Efficiency**, **Lower Costs**), sees the honest multi-goal trade-off warning when criteria conflict, chooses `tradeoffPriority` (`pareto-choose`, `performance`, `efficiency`, `cost`), and adds optional guardrails (`opt_save_criteria`).
  - **2. Cloud (`subview: "cloud"` — shown when `Lower Costs` is checked):** Dedicated cloud provider screen showing auto-detected services, live CLI/plugin sign-in status (`opt_detect_cloud_providers`), guided official sign-in actions, monthly spend/usage notes, and `live-cloud` vs. `estimates-only` baseline selection (`opt_save_cloud_baselines`).
  - **Benchmark (`subview: "benchmark-setup"`):** Dedicated existing-benchmark detection & custom benchmark harness screen (`opt_detect_benchmarks`, `opt_save_benchmark_plan`, `opt_approve_custom_benchmark`). Lets the user choose `Use Existing Benchmark(s)`, `Build a Custom Benchmark Harness`, or `Both` (`repo-benchmarks` vs. `campaign-only`), displays `>= 4×` calibration stability (`CV% <= 15%`), and provides 1-click **`Approve & SHA-256 Hash-Lock Benchmark →`** before discovery/baselines (and before Feature Builder `1. Refine` when Feature Builder is also enabled).
  - **Targets (`subview: "targets"`):** Displays the active Goals & Cloud strip + **Phase 00A/00B Deep Codebase Survey & Research Dossier** (files scanned, subsystems mapped, dependencies audited, expandable researched techniques with cited URLs, and rejected ideas) right above the selectable benchmarkable targets — including `criteria_impacts` pills and interactive **Choose Your Trade-Off** (`Option A` vs. `Option B`) pickers on conflicting targets. Zero budget slider clutter; user checks which targets to benchmark and clicks **`Run Baselines & Forecast ROI →`**, saving `benchmark_scope.json` (with `perTargetTradeoffs`) and messaging the active thread directly!
  - **ROI & Goals (`subview: "roi"`):** Streams live **`Running Untouched 4× Clean-Room Baselines…`** progress, then renders the **Measured Baselines & Expected Lossless ROI Table** (with `criteria_impacts` & `tradeoff_note`) + Modest vs. Ambitious Goal cards + optional Assembly-Level Optimization Explainer (compiled native executables only — never web JS/TS — OFF by default).
  - **Budget Tuning (`subview: "budget"`):** Optional fine-tuning of per-target `0.25h` Time Budgets, `1–8` Neon Worker counts, Hard Caps (`Max Wall-Clock Hours`, `Max Weekly Ultra Quota %`), and lossless quality policy.
  - **Live Benchmarks (`subview: "benchmarks"`):** Active Goal Progress Banner, KPI cards, clean-room SVG trajectory chart, Co-Discovered Yardsticks (`Eq. 1 Kendall's τ`), Bandit Directives, and the Regression-Repair Loop tracker.
  - **Wins & Thread (`subview: "wins"`):** Live Thread Steering box (persists directly to `MEMORY.md` AND calls `app.sendMessage()`), documented lossless optimization cards (`dd_campaign.py document-win`), and confirmed `LESSONS.md`.

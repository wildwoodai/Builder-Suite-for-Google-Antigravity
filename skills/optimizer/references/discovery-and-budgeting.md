# 3-Stage Research-Backed, Benchmark-First Discovery, Expected ROI Forecasting, Lossless Quality & Gemini Ultra Quota Budgeting

Before writing a single optimization edit — and **BEFORE presenting any candidate optimization list to the user** — Builder Suite **2. Optimizer** follows a **3-Stage Research-Backed, Benchmark-First Flow** inside the native **Builder Suite MCP App (`open_builder_suite`)**:
1. **Stage 1 (Phase 00A → 00B → 00C — Deep Codebase Study, Mandatory Deep External Research & Scope Selection):**
   - **Phase 00A (Exhaustive Codebase Study):** Study the entire scoped codebase, runtime configs, dependencies, build/compiler flags, memory/GPU/I/O hot paths, and external SDK/API clients across all 3 lenses (`codebase`, `internal-resource`, `external-provider`).
   - **Phase 00B (Mandatory Very Deep External Research):** After finishing the codebase study, run deep multi-source external research (`search_web`, official platform/runtime/compiler docs, papers, engineering benchmarks, release notes, and provider caching/pricing docs — using parallel read-only `research` subagents with `Model: "inherit"` on large stacks) specifically tailored to the bottlenecks and versions discovered in Phase 00A. Persist the complete survey & cited findings via **`dd_campaign.py record-research`**.
   - **Phase 00C (Evidence-Backed Target Menu):** Call **`dd_campaign.py record-discovery`** (mechanically gated on `research_dossier.json` and valid `research_refs` + `researched_mechanisms` per item!). Present *everything worthwhile, researched, and benchmarkable* inside **2. Optimizer → Targets** with the collapsible Research Dossier right above the targets. **Do NOT ask for budget/RL confirmation yet!** The user inspects the research & checks which options to benchmark, then clicks **`Run Baselines & Forecast ROI →`** — saving `benchmark_scope.json` AND immediately messaging the active Antigravity thread via `app.sendMessage()`.
2. **Stage 2 (Phase 0 & 0.5 — Measure Baselines & Forecast Expected ROI):** Run untouched $x_0$ baselines (`≥ 4×` repeats for `< 30s` evals so `df ≥ 3` avoids `15.95×` noise-floor blowup) ONLY on the user's selected options, stream `dd_campaign.py baseline-progress` + `bs_update_progress`, compute honest per-project expected ROI forecasts (`--project-forecasts`, explicitly flagging low-ROI items to skip) + Modest vs. Ambitious goals via `dd_campaign.py set-goals`, and refresh `open_builder_suite({ screen: "optimizer", subview: "roi" })`.
3. **Stage 3 (Phase 0.75 — Review ROI, Set Budget & Launch RL):** ONLY AFTER seeing real measured baselines and expected ROI does the user choose their Modest/Ambitious/Custom goal, optionally tune per-project Time Budgets (`0.25h` steps), Neon Worker sliders, Hard Caps, Lossless Quality policy, and Assembly opt-in on Budget Tuning, and click **`Confirm Budget & Launch Optimizer →`** — saving `user_selection.json` AND immediately notifying the active Antigravity thread via `app.sendMessage()`.

> **Git Hygiene:** Always place `--campaign-dir` in a scratch/temp folder outside the git repo (e.g. `<scratch>/duodiscover`) OR add `.duodiscover/` to `.git/info/exclude` so campaign artifacts never dirty `git status`.

---

## 1. Model Requirement: Gemini 4 Neon Exclusively

- This skill runs **exclusively on Gemini 4 Neon** (passing `Model: "inherit"` on every subagent/teamwork invocation so all workers, orchestrators, critics, evaluators, and auditors inherit the active Gemini 4 Neon model & effort level).
- **Never** downgrade workers to Flash, Hydrogen, Lite, or any other model tier.
- If the active session is not currently on Gemini 4 Neon, inform the user to switch to **Gemini 4 Neon** before starting optimization.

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

- **5-Subview Workflow, Deep Research Dossier & Two-Way Thread Messaging:**
  - **Targets (`subview: "targets"`):** Displays the **Phase 00A/00B Deep Codebase Survey & Research Dossier** (files scanned, subsystems mapped, dependencies audited, expandable researched techniques with cited URLs, and rejected ideas) right above the selectable benchmarkable targets (each showing its linked researched mechanisms). Zero budget slider clutter; user checks which targets to benchmark and clicks **`Run Baselines & Forecast ROI →`**, saving `benchmark_scope.json` and messaging the active thread directly!
  - **ROI & Goals (`subview: "roi"`):** Streams live **`Running Untouched 4× Clean-Room Baselines…`** progress, then renders the **Measured Baselines & Expected Lossless ROI Table** + Modest vs. Ambitious Goal cards + optional Assembly-Level Optimization Explainer (compiled native executables only — never web JS/TS — OFF by default).
  - **Budget Tuning (`subview: "budget"`):** Optional fine-tuning of per-target `0.25h` Time Budgets, `1–8` Neon Worker counts, Hard Caps (`Max Wall-Clock Hours`, `Max Weekly Ultra Quota %`), and lossless quality policy.
  - **Live Benchmarks (`subview: "benchmarks"`):** Active Goal Progress Banner, KPI cards, clean-room SVG trajectory chart, Co-Discovered Yardsticks (`Eq. 1 Kendall's τ`), Bandit Directives, and the Regression-Repair Loop tracker.
  - **Wins & Thread (`subview: "wins"`):** Live Thread Steering box (persists directly to `MEMORY.md` AND calls `app.sendMessage()`), documented lossless optimization cards (`dd_campaign.py document-win`), and confirmed `LESSONS.md`.

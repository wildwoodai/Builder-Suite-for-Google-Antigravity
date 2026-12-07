# 3-Stage Benchmark-First Discovery, Expected ROI Forecasting, Lossless Quality & Gemini Ultra Quota Budgeting

Before writing a single optimization edit (and before asking the user to commit a time budget or launch RL optimization), `teamwork-rl-optimize` follows a **3-Stage Benchmark-First Flow** inside the native **Antigravity MCP App (`open_rl_manager`)**:
1. **Stage 1 (Phase 00 — Pick Options to Benchmark):** Present *everything worthwhile and benchmarkable* across the app (`codebase`, `internal-resource`, `external-provider`) with clear explanations of what will be benchmarked. **Do NOT ask for budget/RL confirmation yet!** The user simply checks which options to benchmark and clicks **`Run Baselines & Forecast ROI →`** — saving `benchmark_scope.json` AND immediately messaging the active Antigravity thread via `app.sendMessage()`.
2. **Stage 2 (Phase 0 & 0.5 — Measure Baselines & Forecast Expected ROI):** Run untouched $x_0$ baselines (`≥ 4×` repeats for `< 30s` evals so `df ≥ 3` avoids `15.95×` noise-floor blowup) ONLY on the user's selected options, stream `dd_campaign.py baseline-progress`, compute honest per-project expected ROI forecasts (`--project-forecasts`, explicitly flagging low-ROI items to skip) + Modest vs. Ambitious goals via `dd_campaign.py set-goals`, and refresh `open_rl_manager(screen="roi")`.
3. **Stage 3 (Phase 0.75 — Review ROI, Set Budget & Launch RL):** ONLY AFTER seeing real measured baselines and expected ROI does the user choose their Modest/Ambitious/Custom goal, optionally tune per-project Time Budgets (`0.25h` steps), Neon Worker sliders, Hard Caps, Lossless Quality policy, and Assembly opt-in on Screen 3, and click **`Confirm Budget & Launch RL Optimization`** — saving `user_selection.json` AND immediately notifying the active Antigravity thread via `app.sendMessage()`.

> **Git Hygiene:** Always place `--campaign-dir` in a scratch/temp folder outside the git repo (e.g. `<scratch>/duodiscover`) OR add `.duodiscover/` to `.git/info/exclude` so campaign artifacts never dirty `git status`.

---

## 1. Model Requirement: Gemini 4 Neon Exclusively

- This skill runs **exclusively on Gemini 4 Neon** (passing `Model: "inherit"` on every subagent/teamwork invocation so all workers, orchestrators, critics, evaluators, and auditors inherit the active Gemini 4 Neon model & effort level).
- **Never** downgrade workers to Flash, Hydrogen, Lite, or any other model tier.
- If the active session is not currently on Gemini 4 Neon, inform the user to switch to **Gemini 4 Neon** before starting optimization.

---

## 2. Studying the Application: 3 Optimization Lenses (Benchmarkable Only!)

Study the full repository, runtime configs, dependencies, build scripts, and external SDK/API clients across **three lenses**:

| Category (`category`) | What to Scan For | Concrete Examples |
|---|---|---|
| **`codebase`** *(Always included)* | Compute hot paths, render/playback loops, startup/load time, latency, throughput, memory allocations, DB queries/indexes, bundle/binary size, lock contention | Video playback FPS; file-open-to-playback-ready latency; SQL query p95; parser throughput; cold start ms; bundle KB |
| **`internal-resource`** | Expensive local compute & hardware resources: RAM/VRAM spikes, GPU/Metal/CUDA utilization, disk I/O thrashing, CPU/battery/thermal burn, redundant background threads/caches | Peak VRAM MB during 4K decode; CPU wattage/utilization during idle/playback; disk read amplification; worker pool idle memory |
| **`external-provider`** | Paid external services & metered usage: LLM/AI API token spend, redundant external API calls, uncached cloud DB/storage/egress queries, polling loops, excessive retries, cloud GPU/compute hours | Paid LLM/transcription API \$ per 100 jobs; redundant cloud DB reads/sec; S3/GCS egress MB per session; paid third-party webhook/geocoding calls |

### Hard Benchmarkability Filter
- **NEVER list anything that cannot be objectively benchmarked** with a repeatable, automated scalar (or multi-objective geometric mean) command.
- Skip vague hygiene items ("cleaner code", "better readability", "general refactoring") unless they directly move a measurable benchmark.
- Every listed item MUST include a **brief, plain-English explanation of what will be benchmarked** (exact metric, unit, direction, workload/fixture, and how it is measured):
  - *Example (desktop video app):*
    1. **Video Playback FPS** (`codebase`) — *Benchmarked on:* median sustained FPS and 1% low frame-pacing jitter playing canonical 4K/60 test clips under strict bit-exact / lossless visual frame parity.
    2. **File-Open to Playback-Ready Time** (`internal-resource`) — *Benchmarked on:* elapsed milliseconds from file-open trigger to first decoded playable frame rendered on cold & warm cache.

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

Validate and compute exact estimates automatically using `dd_campaign.py record-discovery`:
```bash
python3 ~/.gemini/config/plugins/teamwork-rl-optimize/skills/teamwork-rl-optimize/scripts/dd_campaign.py record-discovery \
  --campaign-dir .duodiscover \
  --fleet-size 4 \
  --items '<JSON_ARRAY_OF_BENCHMARKABLE_ITEMS>' \
  --options '<JSON_ARRAY_OF_OPTION_A_B_C_PACKAGES>'
```
*(The CLI rejects any item missing `benchmark_metric`, `benchmark_unit`, or `benchmark_summary`, or marked `benchmarkable: false`.)*

---

## 4. Gemini 4 Neon Quota Calibration (Ultra 5× & Ultra 20×) & User Caps

Use `dd_campaign.py estimate-budget` to compute transparent, calibrated estimates before asking the user for approval:

```bash
python3 ~/.gemini/config/plugins/teamwork-rl-optimize/skills/teamwork-rl-optimize/scripts/dd_campaign.py estimate-budget \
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
- For example, when optimizing video playback FPS on a desktop video editor:
  - **ALLOWED:** Zero-copy GPU texture uploads, better decode queue pipelining, hardware decoder reuse, reduced mutex contention, smarter frame prefetching, SIMD/memory-layout optimizations that produce **identical visual output**.
  - **STRICTLY FORBIDDEN (unless explicitly approved by the user):** Dropping frames, lowering decode resolution/bitrate, disabling HDR/tone-mapping/anti-aliasing, aggressive chroma subsampling, or loosening visual quality tolerances.
- During the Phase 00 selection prompt, **flag any discovered item where `may_affect_output_quality=true`** and state:
  > *"By default, all optimizations will be strictly lossless (zero degradation to visual, audio, numerical, or exported output quality). Would you like to keep lossless quality strictly enforced (Recommended), or are you open to any controlled quality trade-offs on specific items?"*
- Only pass `--allow-quality-degradation` to `dd_campaign.py init` if the user explicitly opts in; otherwise `allow_quality_degradation=false` is frozen in `contract.json` and machine-enforced by `record-eval`, `fidelity-test`, `cleanroom-audit`, `select-best`, and `victory-check`.

---

## 6. Native Antigravity MCP App (`open_rl_manager` — Midnight Navy · Frosted Glassmorphism)

To avoid dumping giant walls of text into chat and to enable true two-way interaction with your active Antigravity thread, open the native **Midnight Navy · Frosted Glassmorphism MCP App** (`teamwork-rl-optimize_rlpm`) right after `record-discovery`:

```json
open_rl_manager({
  "campaignDir": "<CAMPAIGN_DIR>",
  "screen": "projects",
  "note": "Discovered benchmarkable targets. Pick which options to benchmark first."
})
```

*(Optional standalone browser fallback only when running outside an MCP App host: `PYTHONDONTWRITEBYTECODE=1 python3 ~/.gemini/config/plugins/teamwork-rl-optimize/skills/teamwork-rl-optimize/scripts/pm_server.py --campaign-dir "$CAMPAIGN_DIR" --port 0`.)*

- **5-Screen Workflow, Two-Way Thread Messaging & Actionable Cross-Screen Blocker Alerts:**
  - **Screen 1 (`1. Pick Options` — `select_scope` → `running_baselines`):** Clean scope selection with zero budget slider clutter; user checks which benchmarkable projects to benchmark (or uses Option A/B/C / Select All) and clicks **`Run Baselines & Forecast ROI →`**, which writes `benchmark_scope.json`, switches immediately to live baseline tracking, and directly messages the active Antigravity thread via `app.sendMessage()`.
  - **Screen 2 (`2. ROI & Goals` — Live Baselines → ROI Table & Goals):** Streams live **`Running Untouched 4× Clean-Room Baselines…`** progress, then renders the **Measured Baselines & Expected Lossless ROI Table** (`Keep` checkbox, `Target & Lossless Mechanism`, `Measured Baseline`, `Expected Lossless Gain`, `ROI Verdict`, `Budget Est.` + **`Keep Recommended Only`** + dynamic **Cumulative Kept Scope** summary footer), **Modest vs. Ambitious Goal** cards (clicking either automatically sets recommended per-project hours & Neon workers so the user can immediately click **`Confirm Budget & Launch RL Optimization`**!), and the **Plain-English 3-Card Assembly-Level Optimization Explainer** (macOS/Windows only, OFF by default).
  - **Screen 3 (`3. Budget Tuning` — Optional):** Optional fine-tuning screen — users never have to change anything here unless they want to adjust individual `0.25h`-step Time Budgets, `1–8` Neon Worker counts, Hard Caps (`Max Wall-Clock Hours`, `Max Weekly Ultra Quota %`), or lossless quality overrides, with one-click Modest/Ambitious preset reset buttons.
  - **Zero Silent Disabled Buttons:** Clicking the primary CTA when prerequisites are missing raises an amber **Blocker Alert Bar** above the floating capsule dock listing every missing item with a one-click **`Jump to ... →`** button that switches screens if needed, smooth-scrolls to, and pulses the exact control.
  - **Screen 4 (`4. Live Benchmarks`):** Active **Goal Progress Banner**, 4-column equal-track KPI cards, clean-room SVG trajectory chart (with dashed Baseline + Target Goal lines), Co-Discovered Yardsticks (`Eq. 1 Kendall's τ`), Bandit Directives, and the Regression-Repair Loop tracker.
  - **Screen 5 (`5. Wins & Thread`):** Embedded **Live Thread Steering & Antigravity Chat** (messages persist directly to `MEMORY.md` AND call `app.sendMessage()`, plus `Sync Model Context` via `app.updateModelContext()`), documented lossless optimization cards (`dd_campaign.py document-win`), and confirmed `LESSONS.md`.

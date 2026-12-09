# Benchmark Architect Methodology (Publication-Grade, Anti-Cheat Harnesses)

This reference defines the benchmark engineering methodology used by **Builder Suite → 2. Optimizer** and the `opt-benchmark-architect` specialist agent when designing cohesive unified benchmark packages, translating non-technical custom descriptions into concrete harnesses, integrating external GitHub benchmark repos, and packaging standalone open-source benchmarks.

---

## Why One Cohesive Benchmark Package Beats 20 Scattered Micro-Benchmarks

Running 15–20 unrelated or auto-scraped benchmark scripts during autonomous optimization creates four severe failure modes:

1. **Diluted Signal & Reward Hacking:** Optimizing one narrow micro-benchmark often shifts work elsewhere or degrades real end-to-end latency.
2. **Slow, Noisy Evaluation Loops:** Running dozens of uncalibrated scripts multiplies wall time and variance (`CV%`), wasting weekly model quota chasing noise.
3. **Helper/Doc Misclassification:** Naively scanning `benchmarks/` picks up helper utilities, corpus generators, reports, and unit tests that are not runnable end-to-end benchmarks.
4. **Missing Parity Checks:** Isolated micro-benchmarks rarely verify that the real shipping app still produces identical output quality, visual fidelity, and stability.

**Default Strategy:** Synthesize **one cohesive, modular multi-track benchmark package** that combines the user's confirmed goals (`Speed`, `Efficiency`, `Lower Costs`) and key repo signals — while allowing users to **mix and match** it with curated existing repo benchmarks, pasted GitHub benchmark repositories, and plain-English custom descriptions.

---

## The 10 Pillars of Publication-Grade Benchmark Design

### 1. Strict Black-Box Measurement Boundary
- Measure the **real shipping artifact** (compiled binary, app bundle, local production build, HTTP API server, or CLI entrypoint) through uniform external instrumentation.
- Never trust self-reported internal timers, debug-only shortcuts, or flags that disable real user work (for example, muting audio decoding, skipping response serialization, bypassing GPU compositing, or disabling database durability).
- Record exact software versions, build flags, and launch invocations in every raw result JSON.

### 2. Host & Environment Calibration First (`calibrate`)
Before measuring candidates, run a deterministic calibration pass that captures:
- **Hardware & OS Profile:** CPU core counts (performance/efficiency if applicable), RAM, GPU, OS/runtime version, power source (AC vs. battery), and initial thermal state.
- **Probe & Idle Overhead Baselines:** Measure idle CPU, idle physical memory footprint, idle power/energy, and capture/timer quantization floor (`q_cal`) so active deltas subtract probe overhead uniformly.
- **I/O & Dependency Ceilings:** Measure local storage read throughput (or baseline network RTT for API/cloud workloads) and emit a transparent environment warning if a host bottleneck could skew high-throughput tracks.

### 3. Deterministic, Zero-Bloat Synthetic Workloads + External Manifest
- **Zero Large Binaries Committed:** Never check giant media files, raw datasets, or proprietary customer data into the benchmark package.
- **Seeded Generator (`generate_corpus` / `generate_fixtures`):** Generate deterministic, high-entropy synthetic workloads on demand using a fixed PRNG seed so anyone on any machine gets byte-identical test inputs.
- **Optional Real-World Manifest:** When real third-party assets are useful (real documents, camera samples, public datasets), reference them strictly via original public URLs + `SHA-256` checksums in a manifest (`fixtures_manifest.json`) with a local verifier script.

### 4. Cohesive Multi-Track Modular Design (`--preset` & `--tracks`)
Organize the unified package into clear, composable tracks tailored to the confirmed platform and goals:

| Track | Purpose | Examples Across Platforms |
|---|---|---|
| **T1 — Core Steady-State Speed & Throughput** | Primary user-facing workload under realistic load | Rendering/playback fluency (FPS & pacing), API req/s & p50/p95 latency, query/build throughput |
| **T2 — Cold & Warm Startup / Open Latency** | Time from user launch/request to first usable response | Cold/warm app launch to first painted frame, SSR TTFB/LCP, CLI cold start, serverless cold boot |
| **T3 — Output Quality & Lossless Parity** | Objective proof that output did not degrade | Optical color/pixel diff (`ΔE2000` / SSIM), exact JSON/numerical tolerance, audio/media presence, schema parity |
| **T4 — Real-World Edge Cases & Stress** | Hard inputs that expose shortcuts | High-concurrency bursts, malformed/large inputs, variable frame rates / complex layouts, cache misses |
| **T5 — Interactive / Random-Access Tail Latency** | Responsiveness to live user actions | Seek/scrub latency, filter/search typing latency, p99 tail latency under load |
| **T6 — Sustained Soak, Memory-Leak & Energy/Cost** | Stability over sustained runs | 30–60s soak FPS/throughput retention, physical memory slope (`MB/min`), stall events (`>250 ms`), CPU/GPU Watts or metered API/DB calls per operation |

Provide **`--preset smoke`** (fast 15–45 s loop for rapid RL iteration), **`--preset standard`** (full clean-room confirmation), and **`--tracks T1,T2,...`** selectors.

### 5. Built-In Anti-Cheat & Content Verification
Embed objective verification right inside the scorer so no candidate can game the number:
- Verify the app actually completed the work (deterministic payload checksum, rendered frame/barcode/perceptual-hash progression, non-silent output, exact row counts, schema assertions).
- Apply explicit **stall / freeze / timeout penalties** (never silently drop slow outliers or multi-second freezes).
- Apply **degenerate-output guards** (if output fails parity, is empty, or completes suspiciously below physical I/O minimums, mark `unverified` / `disqualified`).

### 6. Multi-Trial Cache, Warmup & Thermal Control
- **Warm-Cache Trials:** Discard explicit warmup runs, then record `N >= 4` untouched measured trials (`CV% <= 15%` stability guard required before SHA-256 hash-locking).
- **Cold-Start Trials:** When cold launch matters, run `N >= 2` clean restarts with full process exit and short thermal cooldown between runs.
- **Interleaved Order:** When comparing baseline vs. candidate (or multiple targets), interleave trial order (`A, B, A, B, ...`) to neutralize thermal throttling and background OS drift.

### 7. Decoupled Multi-Lens Scoring (Never Hide Trade-Offs)
Report distinct dimensions transparently rather than collapsing everything into one opaque score:
- **Primary Speed / Quality Lens** (e.g., p95 latency, FPS/fluency score)
- **Efficiency & Resource Lens** — use **hybrid absolute + incremental delta** memory/CPU/energy scoring (`50% peak footprint + 50% active delta over idle`) so full-featured apps are rewarded for lean memory without unfair idle-shell distortion
- **Cost Lens** (when `Lower Costs` is active) — metered API tokens/calls, DB reads/writes, egress bytes, or estimated monthly spend per 1,000 operations
- **Coverage & Parity Lens** — % of tracks/cases passed with lossless output parity
- **Transparent Weighted Composite** — published *alongside* (never replacing) the individual lenses

### 8. Publication-Grade Statistics (Zero Heavy Dependencies)
Implement statistics using the platform's standard library (Python `math`/`statistics`/`random`, Node `node:crypto`, etc.) so anyone can run the benchmark without fragile dependency chains:
- **Location & Spread:** Median (primary anchor), arithmetic mean, sample stdev (`ddof=1`), p95/p99, and `CV%` (`stdev / |mean| * 100`).
- **Confidence Intervals:** Seeded bootstrap 95% confidence intervals (e.g., 10,000 deterministic resamples) across trials/cases.
- **Paired Hypothesis Testing:** Two-sided paired Wilcoxon signed-rank test (or Student-$t$ lower confidence bound in `dd_campaign.py`) on matched workloads.
- **Weight Sensitivity:** Optional Dirichlet weight perturbation (`±25%`, 1,000 draws) to verify that winners remain stable (`rank_stability_pct`) and aren't artifacts of arbitrary weight choices.

### 9. External GitHub Benchmark Repository Integration
When a user pastes one or more external benchmark repo URLs (e.g., `https://github.com/org/benchmark-suite`):
1. **Validate & Clone Read-Only to Scratch:** Only accept `https://` Git URLs without embedded credentials. Clone shallowly (`--depth 1`) into an isolated scratch folder outside the user's repository working tree (e.g., inside the campaign folder's `.external-benchmarks/`).
2. **Audit Before Executing:** Read `README.md`, `METHODOLOGY.md`, and entry scripts first to confirm safe non-destructive execution and check prerequisites. Never execute uninspected shell commands or modify the external repo.
3. **Wrap Cleanly into Unified Evaluation:** Capture structured JSON metrics from the external benchmark alongside any unified/custom/existing benchmarks so all active harness sources participate in untouched baselines and 5-stage clean-room verification.

### 10. Standalone GitHub-Publishable Package Layout & Hygiene Gate
When packaging a benchmark for reuse in `benchmarks/<package-slug>/` — and especially when the user opts to **Publish Benchmark to GitHub** at optimization conclusion — structure it as a clean, self-contained repository:

```text
<package-slug>/
├── README.md                 # Plain-English overview, Quick Start, results table template
├── METHODOLOGY.md            # Invariants, tracks, scoring math, anti-cheat & statistical rigor
├── CONTRIBUTING.md           # How to add drivers/targets or reproduce runs
├── LICENSE                   # MIT (default for public open-source release)
├── .gitignore
├── calibrate.<ext>           # Host hardware & idle-overhead calibration
├── generate_fixtures.<ext>   # Deterministic zero-bloat synthetic workload generator
├── run_benchmark.<ext>       # Modular CLI (--preset smoke|standard|full --tracks ...)
├── scoring.<ext>             # Anti-cheat parity checks & decoupled multi-lens scorer
├── stats.<ext>               # Zero-dep median, CV%, seeded bootstrap CI, paired significance
├── report.<ext>              # Markdown + JSON + optional SVG Pareto/summary charts
└── tests/
    ├── test_scoring.<ext>    # Deterministic scoring & anti-cheat unit tests
    └── test_repo_hygiene.<ext> # Fails if secrets, absolute local paths, or large binaries exist
```

**Mandatory Pre-Publish Hygiene Gate (Before Creating or Pushing Any GitHub Repo):**
1. Run `test_scoring` and `test_repo_hygiene` — **0 failures required**.
2. Scan every file in the export folder for:
   - API keys, tokens, `.env` values, credentials, private emails
   - Local usernames or absolute paths (`/Users/...`, `/Volumes/...`, `C:\Users\...`)
   - Private company/app internals that the user did not explicitly choose to disclose
   - Committed binary media/dataset bloat (`> 1 MB`)
3. Show the user the sanitized file list, `README.md` preview, and exact target repo name + visibility (`public` vs `private`). **Never push or create a public GitHub repo without explicit user confirmation.**

---

## Translating Plain-English User Descriptions (Non-Technical Mode)

When a user writes a non-technical request in the custom benchmark box — for example:
- *"Opening a big document feels sluggish and scrolling stutters on my laptop"*
- *"Checkout takes way too long and our cloud database bill jumps during busy hours"*
- *"Exporting a video heats up the fans and drains battery fast"*

Translate it systematically into:
1. **Plain-English Summary (≤ 4 bullets):**
   - **What it tests:** Exact user action in everyday words
   - **How it tests:** Exact repeatable measurement setup (synthetic workload, warm/cold trials)
   - **What counts as better:** Primary metric + resource/cost lens
   - **Quality safeguard:** Proof that visual/output quality stays 100% intact
2. **Concrete Technical Spec:** Target workflow, primary metric, unit, direction (`minimize` / `maximize`), fixture generator, warmup/trial count (`>= 4` runs, `CV% <= 15%`), and lossless parity check.

# Benchmark Architect Methodology (User-Wait First, End-to-End, Anti-Cheat)

This reference defines the benchmark engineering methodology used by **Builder Suite → 2. Optimizer** and the `opt-benchmark-architect` specialist agent across **all types of applications** (Desktop GUI, Video/Media, Creative/Document, Web/SPA/SaaS, Mobile, CLI/DevTools, and Backend/API/AI Services).

---

## Core Philosophy: Anything That Makes the User Wait Must Be Benchmarked End-to-End

A benchmark is only useful if improving its score makes the real app tangibly faster, leaner, or cheaper for a real person.

Before designing tracks or writing code, **study the actual app** (`README.md`, UI views/routes, entrypoints, file/media/data/export/API handlers) and complete a **Phase 0 User-Wait Discovery Audit**:

1. **Understand the Product First:** What does a human open this app to do?
2. **Walk the Full User Journey & Capture Every Non-Trivial Wait:** Anywhere a user clicks, launches, opens a file, types, scrolls, seeks, saves, exports, submits, or sends a request — and has to wait a noticeable amount of time — is a **mandatory benchmark candidate**.
3. **Measure From User Trigger → User-Visible Completion:** Always time the *entire* real stack the human sits through (launcher + runtime boot + UI framework + file/network I/O + decode/compute + on-screen render/audio/output flush), **not** just an isolated internal C function or helper class.

---

## Phase 0: Universal User-Wait Taxonomy (All App Types)

Every application — regardless of stack — exhibits a subset of **6 Universal User-Wait Moments**. Identify every one that is non-trivial in the target app:

| App Type | 1. Cold & Warm Launch | 2. Open File / Load Content → Ready | 3. Interactive Action → Settled Response | 4. Heavy Work / Export / Build → Done | 5. Sustained Use & Stability | 6. Cloud / API / Metered Cost |
|---|---|---|---|---|---|---|
| **Video / Audio / Media Player or Editor** | App launch → usable window (cold & warm) | **Click/Open media file → live moving frames (frame #2+) & active audio on screen** | Seek/scrub/switch clip → clean landed frame; scroll media bin | Export/transcode/render clip → verified output file on disk | 30–60s playback FPS retention, `>250 ms` freeze count, memory-leak slope, GPU/battery Watts | Cloud proxy/transcode/CDN egress per session |
| **Photo / Design / CAD / Document App** | Launch → ready workspace | Open large photo/canvas/doc → fully painted & interactive | Pan/zoom, apply filter/adjustment, undo/redo → painted frame | Export/save high-res/PDF → verified file on disk | Multi-edit memory growth, GPU/thermal steadiness | Cloud sync/storage/AI filter API calls |
| **Web App / SPA / SaaS / E-Commerce** | First navigation → interactive UI (TTFB, FCP, LCP, INP) | Open key screen/dashboard/record → real data painted (not spinner) | Search/filter/sort/tab-switch/add-to-cart → updated DOM | Checkout, report export, file upload/import, AI generation → complete | Multi-route session JS heap growth, layout shift (CLS), frame drops | DB reads/writes, edge/serverless invocations, AI tokens, CDN egress |
| **Mobile (iOS / Android)** | Tap icon → interactive home screen (cold & warm) | Tap item/media/document → loaded/playing on screen | Scroll feed, switch tab, gesture/search → settled 60/120 Hz UI | Upload/export/offline sync → complete | Sustained scroll/playback thermal state, battery/memory slope | Mobile API calls, payload bytes, push/storage usage |
| **Developer Tool / IDE / CLI / Compiler** | Cold invocation → prompt/ready | Open/index repo or large file → symbols/UI ready | Search/autocomplete/jump/lint → results displayed | Full & incremental build/test/bundle/migrate → exit 0 + verified artifacts | Watch-mode memory leak & incremental latency drift | Remote cache/CI minutes/registry bandwidth |
| **Backend / API / Data / AI Pipeline** | Cold container/worker boot → first healthy response | Load model/cache/connection pool → first real query served | End-to-end HTTP/RPC request → verified response (`p50`/`p95`/`p99`, TTFT for streaming) | Batch/ETL/training/inference job → verified output table/file | Sustained RPS soak, tail-latency drift, GC/RSS leak slope | Compute instance-hours, DB read units, LLM tokens, network egress |

### Mandatory Rule for Selecting Tracks from the User-Wait Inventory
- Every **High** or **Medium** wait moment discovered in Phase 0 MUST be covered by a real **`end-to-end`** track in the unified benchmark package.
- If a wait moment only takes `< 1 ms` in real usage, skip it and focus on the waits users actually feel.
- Publish the **User-Wait Coverage Matrix** (`moment`, `trigger`, `doneWhen`, `measurementBoundary`) in `README.md`, `METHODOLOGY.md`, and the `opt_save_benchmark_plan(status="ready-for-approval")` payload so the user can visually confirm every real wait moment is measured end-to-end **before** SHA-256 hash-locking.

### Loading-Screen, Splash & Blocking-State Audit (Direct Wait Signposts)
Anywhere developers built a loading screen, splash screen, skeleton/shimmer, blocking progress overlay, or spinner is a direct signpost that a real user waits there:
1. **Scan the UI & Navigation Layer First:** Inspect splash screens, route/view loaders (`loading.tsx`, `Suspense`, skeleton views, `LoadingView`, `ProgressView`, `ProgressRing`, `ActivityIndicator`, `isLoading` / `isInitializing` overlays, model/workspace/auth/library initialization gates).
2. **Benchmark Every Non-Trivial Loading Screen (`> 150 ms`):** For each loading screen that remains visible for a noticeable duration during realistic usage (startup, switching views/projects, loading libraries/dashboards, initializing local AI/indexes, signing in), create an **`end-to-end`** track measuring from **user trigger → loading state completely cleared AND real interactive content rendered**.
3. **Require Real Underlying Speedups (Anti-Cheat):** Scorers MUST verify real domain content is visibly rendered and responsive — never allow an optimization to "win" by hiding, skipping, or shortening a loading indicator while leaving the screen blank, frozen, or still loading in the background. Only genuine improvements to the underlying startup, I/O, network, hydration, indexing, decode, or compute work count.

---

## Explicitly Banned Shortcuts & Anti-Patterns

The Benchmark Architect MUST NEVER take these shortcuts:

| Banned Shortcut | Why It Misleads Users | Required Honest Practice |
|---|---|---|
| **Calling internal dylibs/modules (`dlopen`, private C ABI, direct service calls) and claiming "black-box shipping-app open/startup"** | Skips launcher, runtime startup (`.NET`/JVM/Electron/Node), UI framework mount, file-open permissions/events, window creation, and GPU/screen presentation — reporting e.g. `15 ms` when the user actually waits `150–450 ms`. | Launch the **real shipping `.app` / executable / browser / HTTP server / CLI** via standard OS mechanisms and observe externally from trigger to user-visible completion. Label any library-level micro-probe strictly as a secondary `engine-diagnostic` track. |
| **Stopping an open-to-play test at an in-memory Frame-0 buffer copy** | Proves a decoder produced 1 buffer in RAM, NOT that the user saw live moving playback with audio in a window. | Wait for **visible on-screen presentation AND live motion** (at least 2 distinct advancing rendered frames, plus non-silent audio when audio is present). |
| **Stopping a web or GUI load test at `DOMContentLoaded`, a splash screen, or a loading skeleton** | Measures empty chrome while the user is still staring at a spinner waiting for real data. | Wait until the loading/splash/skeleton state is completely gone AND real rendered content rows/elements are visible and interactive. |
| **Optimizing a loading screen by hiding or removing the spinner/splash indicator** | Looks "faster" on a naive spinner-disappear timer while leaving the UI blank, frozen, or still loading underneath. | Gate completion on **real interactive content visibly painted** (plus lossless parity checks) so only genuine speedups to underlying startup/load/hydration/init work improve the score. |
| **"Integrating" an attached GitHub benchmark repo by reading an old `summary.json` without executing it** | Measures a historical past version instead of the code currently being optimized! | Clone read-only into scratch and **execute** the external repo's runnable benchmark command against the current build (or explicitly report `not_executed_live` if blocked by missing permissions/tools). |
| **Checking 15–20 scattered micro-scripts & docs into one run** | Noisy, slow, full of helper/doc files, encourages reward hacking. | Unify the discovered User-Wait moments into **one modular multi-track package** (`--preset smoke|standard|full`, `--tracks ...`). |

---

## The 10 Pillars of Publication-Grade Benchmark Architecture

### 1. Strict End-to-End Black-Box Measurement Boundary
- Primary User-Wait tracks observe the **unmodified shipping artifact** externally:
  - **macOS Desktop:** Launch shipping `.app` (`open -a` / OS open event / `CGEvent`) + external optical/window/audio capture (`ScreenCaptureKit` / Accessibility / process-tree `proc_pid_rusage`) — zero internal self-reported timers or audio-muting/quality-lowering flags.
  - **Windows Desktop:** Launch shipping executable + external DXGI/UIA3/ETW observation.
  - **Web / SPA:** Real headless/headed browser (Playwright / CDP) against the real production build + external HTTP load probe.
  - **iOS:** Shipping Simulator `.app` via `simctl` + XCUITest / screen capture.
  - **Backend / CLI:** Real compiled binary or live HTTP server process tested over real stdio/sockets.
- Optional `engine-diagnostic` sub-tracks (for fast inner-loop profiling of a specific codec, kernel, or SQL engine) may accompany the end-to-end tracks, **never replace them**.

### 2. Host & Environment Calibration First (`calibrate`)
Before running measurements, record:
- Hardware/OS profile (CPU topology, RAM, GPU, OS/runtime version, AC power, initial thermal state).
- Probe & idle baselines (idle CPU, idle physical memory footprint, idle power/energy, timer/capture quantization floor `q_cal`) so active deltas subtract probe overhead uniformly.
- Local storage sequential read throughput (or network RTT for API workloads) with transparent warnings if a host ceiling could skew results.

### 3. Deterministic, Zero-Bloat Synthetic Workloads + External Manifest
- Never commit giant media files, datasets, or private user data into the benchmark package.
- Generate deterministic seeded synthetic inputs on demand (`generate_fixtures` / `generate_corpus`) with realistic complexity (e.g., high-entropy motion + embedded optical verification markers + active audio for media; realistic distributions for DB/API/UI).
- Reference optional real-world third-party assets strictly via a SHA-256 URL manifest (`fixtures_manifest.json`) with a local verifier script.

### 4. Cohesive Modular Tracks (`--preset` & `--tracks`)
Organize all discovered User-Wait moments cleanly under one CLI entrypoint:
- `--preset smoke`: Fast representative subset covering every primary User-Wait moment (for crisp calibration & rapid RL iteration).
- `--preset standard`: Full clean-room confirmation matrix.
- `--preset full`: Deep stress/soak/edge-case matrix.
- `--tracks ...`: Run any individual track cleanly.

### 5. Built-In Anti-Cheat & Lossless Output Parity Gate
Embed hard verification directly inside the scorer so any shortcut disqualifies the run (`status = "disqualified"`):
- Exact output verification (checksum/MAD == 0 for lossless paths, objective optical colorimetry `ΔE2000` / SSIM for rendered visuals, exact JSON/schema/row parity for APIs/data, non-silent audio verification).
- Live-motion / non-blank / non-spinner guards (proving real work rendered on screen).
- Explicit stall/freeze/timeout penalties (never silently discarding slow outliers).

### 6. Multi-Trial Cache, Warmup & Thermal-Order Control
- Separate **Cold-Start** trials (`N >= 2` clean quit + cooldown) from **Warm** trials (explicit discarded warmup + `N >= 4` timed runs with `CV% <= 15%`).
- Interleave baseline vs. candidate trial order (`A, B, A, B, ...`) to cancel thermal throttling and cache drift.

### 7. Decoupled Multi-Lens Scoring (Never Hide Trade-Offs)
Publish independent lenses transparently alongside any composite score:
- **User-Wait Speed Lens** (per wait moment: cold/warm open-to-ready, interactive latency, throughput/smoothness)
- **Efficiency & Resource Lens** (hybrid `50% peak + 50% active delta over idle` physical memory, CPU/GPU/energy)
- **Cost Lens** (when `Lower Costs` is active: metered API calls/tokens, DB reads, egress bytes, $/1k ops)
- **Parity & Coverage Lens** (% of tracks passed with 100% lossless quality)

### 8. Publication-Grade Zero-Dependency Statistics
Pure standard-library implementation (`math`, `statistics`, `random`):
- Median (primary anchor), mean, sample stdev (`ddof=1`), p95/p99, `CV%` (`<= 15%` guard).
- **Seeded Bootstrap 95% Confidence Intervals** (10,000 resamples).
- **Paired Non-Parametric Significance** (two-sided paired Wilcoxon signed-rank test / Student-$t$ LCB).
- **Weight Sensitivity** (1,000-draw Dirichlet perturbation `±25%` reporting `rank_stability_pct`).

### 9. Live External GitHub Benchmark Repository Integration
When the user attaches external GitHub benchmark URL(s):
1. Validate `https://` URL (no credentials or shell metacharacters) and shallow-clone read-only into an isolated scratch folder outside the user's repo.
2. Audit `README.md`, `METHODOLOGY.md`, and entry scripts before running.
3. **Execute live** against the current app build (e.g., matching tracks/preset) and unify the newly measured metrics into the run output. Never pretend a static cached `summary.json` is a live measurement of the current build; if host prerequisites prevent live execution, report `status: "not_executed_live"` with exact missing prerequisites.

### 10. Standalone GitHub-Publishable Package Layout & Hygiene Gate
Structure `benchmarks/<package-slug>/` cleanly so it can be published standalone to GitHub when optimization concludes:
- `README.md` (plain-English overview, **User-Wait Coverage Matrix**, Quick Start, results template)
- `METHODOLOGY.md` (invariants, end-to-end boundaries, tracks, scoring math, statistical rigor)
- `CONTRIBUTING.md`, `LICENSE` (MIT), `.gitignore`
- Modular scripts (`calibrate`, `generate_fixtures`, `run_benchmark`, `scoring`, `stats`, `report`)
- `tests/test_scoring` + `tests/test_repo_hygiene` (fails on any secret, credential, absolute local path, or committed binary `> 1 MB`)
- **Explicit Owner Review Gate:** Always show the sanitized file list and README preview and wait for explicit user approval before creating or pushing any GitHub repository.

---

## Translating Plain-English User Descriptions (Non-Technical Mode)

When a user describes what feels slow in everyday words (e.g., *"Opening a video takes too long"*, *"Checkout feels sluggish"*, *"Exporting heats up my laptop"*):
1. Map their description directly into the **Phase 0 User-Wait Inventory** as a top-priority **`end-to-end`** wait moment.
2. Explain **What it tests**, **How it tests**, **What counts as better**, and **How quality is protected** in **≤ 4 plain-English bullets**.
3. Never downgrade their end-to-end wait request into an internal unit/library micro-benchmark.

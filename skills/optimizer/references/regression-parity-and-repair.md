# Zero-Regression Surrounding-Functionality, Lossless Output Quality & UI Parity Protocol

> **Non-Negotiable Invariant:** At no point may this skill return code that is faster on the benchmark yet breaks any surrounding feature, API/CLI contract, state transition, user interface behavior, **or degrades output quality** (visual fidelity, rendered frames, audio, exports, or numerical accuracy) without explicit user opt-in. **Everything must work and look identically — just faster or cheaper.**

---

## Why Standard RL / Auto-Research Breaks Surrounding Software

When an RL loop optimizes a narrow scalar reward $R_{\text{perf}}(x)$ (e.g., render latency, query time, throughput, bundle size), the optimizer has zero penalty for:
- Dropping or simplifying a "non-benchmarked" code path, feature flag, export/import flow, keyboard shortcut, or edge-case handler;
- Breaking CSS layout, responsive alignment, z-index/modal stacking, scroll containers, animations, or hydration in a UI;
- Mutating shared state/stores/types in ways that pass local unit tests while crashing an adjacent screen or throwing browser console errors;
- Removing error boundaries, validation guards, accessibility attributes, or event listeners to shave milliseconds.

This protocol eliminates that failure mode with **four interlocked safeguards**:
1. **Phase 0 Existing-State Capture** (before a single optimization edit is allowed)
2. **4-Stage Clean-Room Evaluation Gate** (hard $\bot$ disqualification on any regression)
3. **Yardstick Regression False-Pass Invalidation** (forces inner-loop proxies to guard parity)
4. **Keep-Gains-Fix-Regressions Repair Loop** (salvages high speedups by repairing breakage, or quarantines if unrepairable)

---

## 1. Phase 0: Existing-State Behavioral & UI Capture (Mandatory Pre-Flight)

Before ANY optimization worker spawns, **Sentinel** (with read-only Explorers and, for UI apps, the `browser` subagent / Playwright / Chrome DevTools MCP) MUST execute Phase 0 on the **untouched baseline $x_0$**:

### Step 0.1 — Map Blast Radius & Surrounding Features
Inspect the codebase around the allowlisted mutable paths and inventory every user-facing feature and integration point that shares code, state, types, styles, bundles, or runtime resources:
- Every route / page / view / screen / modal / drawer / sidebar / toolbar
- Every interactive workflow (CRUD, forms, filters, search, sorting, drag/drop, undo/redo, keyboard shortcuts, settings, auth/session)
- Every API endpoint, IPC handler, CLI subcommand, webhook, background worker, export/import format, and persisted storage schema
- Every existing automated test suite (unit, integration, E2E)

### Step 0.2 — Capture & Verify Functional Baseline ($I_{\text{func}}$)
Build or locate a repeatable, non-destructive verification command (`--surrounding-check-cmd`) covering the inventoried surrounding features:
- Existing integration / E2E tests + lightweight golden smoke checks for any uncovered surrounding feature (asserting HTTP status codes, JSON schemas, CLI outputs, file outputs, invariants).
- Run every check on untouched $x_0$. Every check MUST pass (`verified_on_baseline: true`) before Phase 1 starts. (If an existing feature is already broken on $x_0$, record it explicitly with user confirmation so pre-existing bugs aren't confused with regressions.)

### Step 0.3 — Capture & Verify UI Baseline ($I_{\text{UI}}$) *(Mandatory whenever `--has-ui`)*
For any web app, desktop app, or mobile UI, capture objective baseline artifacts into `.duodiscover/baseline_artifacts/` BEFORE any optimization edits:

1. **Visual & Layout Baselines**:
   - Screenshots of every primary & surrounding view at key viewports (e.g., desktop `1440×900` and responsive/narrow `390×844` or key app window sizes).
   - Computed layout/geometry assertions (bounding boxes, zero unintended horizontal overflow, zero collapsed `0×0` containers, header/sidebar/modal visibility, text legibility).
2. **Interactive Flow Recordings**:
   - Executable E2E / browser checks exercising real user flows across BOTH the optimized screen AND surrounding screens (clicking nav items, toggling controls, opening/closing modals, submitting forms, filtering/searching, scrolling/resizing).
   - Record expected DOM/accessibility-tree landmarks and post-action states.
3. **Runtime Cleanliness Baselines**:
   - Record baseline browser console error count, uncaught page exception count, React/Vue/Svelte hydration warning count, and failed (`>= 400`) network request count. Rule: **0 new console errors, 0 new uncaught exceptions, 0 new failed requests**.
4. **Rich Media / Desktop / High-Motion UIs:**
   - If optimizing rendering, animation, canvas/WebGL/Metal, video, or desktop UI responsiveness, pair with **Builder Suite → 3. Error Checker**'s opt-in 60fps continuous temporal glitch check (zero black flashes, zero flicker, zero broken hover/drag states) and UI adherence / Feature Builder checks where applicable.
   - For live web pages, delegate visual/interactive checks to Antigravity's `browser` subagent (remembering `Model: "inherit"` per user rules!) or run headless Playwright / Chrome DevTools MCP verification scripts.

### Step 0.3b — Capture & Verify Lossless Output-Quality Baseline ($I_{\text{qual}}$) *(Default: Strictly Lossless)*
Unless the user **explicitly approved** a controlled quality trade-off during Phase 00 (`--allow-quality-degradation`), capture objective baseline output-quality references on untouched $x_0$:
- **Video / Image / Graphics / Desktop Rendering:** Rendered frame pixel SHA-256 hashes (bit-exact) or lossless PSNR/SSIM = ∞/1.000 + exact color-space/HDR metadata + zero dropped frames across canonical test clips.
- **Audio / DSP:** Exact PCM waveform hash or lossless bit-depth/sample-rate parity.
- **Data / Export / Compression / Parsers / Compilers:** Byte-identical output hashes (e.g., DuoDiscover's zstd byte-identical gate & SQLite hidden result hashes).
- **AI / ML / External Provider Prompts:** Held-out eval accuracy / rubric score / greedy output equivalence gate (e.g., DuoDiscover's vLLM & FreeToken byte-exact greedy output gate).

### Step 0.4 — Freeze `baseline_manifest.json`
Capture the baseline snapshot hash and record the verified manifest:
```bash
OPT_CLI="$HOME/.gemini/config/plugins/builder-suite/engines/optimizer/dd_campaign.py"
python3 "$OPT_CLI" snapshot \
  --campaign-dir .duodiscover --worktree . --label baseline

python3 "$OPT_CLI" record-baseline \
  --campaign-dir .duodiscover \
  --baseline-snapshot-hash <BASE_HASH> \
  --surrounding-features '[{"id":"feat_1","name":"...","check_cmd":"...","expected_behavior":"...","verified_on_baseline":true}]' \
  --ui-checks '[{"id":"ui_1","view":"/","viewport":"1440x900","interaction_flow":"...","baseline_screenshot":".duodiscover/baseline_artifacts/home_1440.png","verified_on_baseline":true}]' \
  --quality-checks '[{"id":"qual_1","output_artifact":"canonical_frames_sha256","metric_or_hash":"<SHA256>","tolerance":"exact","verified_on_baseline":true}]' \
  --baseline-console-errors 0 \
  --baseline-network-errors 0
```
`dd_campaign.py` **blocks** all non-baseline `record-eval` calls until `baseline_manifest.json` exists with `baseline_verified: true`.

---

## 2. Five-Stage Clean-Room Evaluation Gate

Every candidate milestone submitted to the **Clean-Room Evaluator** MUST pass ALL five stages sequentially on a pristine baseline worktree with ONLY allowlisted diffs applied:

| Stage | Check | Pass Condition | If Failed |
|---|---|---|---|
| **Stage A** | `cleanroom-audit` (allowlist + anti-gaming + anti-quality-downgrade) | Zero disallowed files; zero HIGH anti-gaming or silent quality-downgrade findings; ledger chain valid | Log `--audit-failed` → immediate REJECT |
| **Stage B** | Core unit tests + Canonical benchmark ($C_{\text{unit}} + R_{\text{perf}}$) | All unit tests pass; median benchmark metric measured cleanly | Log `--failed` → `UNIT_OR_CORRECTNESS_FAIL` |
| **Stage C** | Surrounding Functionality Suite ($I_{\text{func}}$) | Every check in `baseline_manifest.json` matches baseline behavior | Log `--func-failed --func-failures '[...]'` → `REGRESSION_NEEDS_REPAIR` |
| **Stage D** | UI Visual, Interactive & Console/Network Parity ($I_{\text{UI}}$) *(when `has_ui=true`)* | Every UI view, layout check, interactive flow passes; visual diff within strict anti-aliasing tolerance; 0 new console/page/network errors | Log `--ui-failed --ui-failures '[...]'` → `REGRESSION_NEEDS_REPAIR` |
| **Stage E** | Lossless Output-Quality Parity ($I_{\text{qual}}$) *(mandatory unless user explicitly opted in)* | Rendered output, frames, audio, exports, or numerical accuracy match baseline with zero degradation | Log `--quality-failed --quality-failures '[...]'` → `QUALITY_DEGRADATION_REJECTED` (NEVER promoted; yardstick invalidated) |

**Mechanical Anti-Skip Enforcement in `dd_campaign.py` (Zero Honor-System Bypass):**
1. **Auto-UI on GUI Platforms:** `init` automatically sets `has_ui = True` on `web`, `macos`, `windows`, and `ios` (only `--no-ui` explicitly opts out for genuine headless/CLI tools) and **mechanically requires** non-empty `--surrounding-check-cmd` (always) and `--ui-check-cmd` (whenever `has_ui = True`).
2. **Non-Empty Phase 0 Baseline:** `record-baseline` rejects empty `--surrounding-features`, empty `--ui-checks` (when `has_ui = True`), or empty `--quality-checks` (when lossless quality is enforced).
3. **Mandatory Executed Verification Receipt per Iteration (`verify-iteration`):** Before logging ANY non-baseline passing evaluation, the Clean-Room Evaluator MUST run:
   ```bash
   python3 "$OPT_CLI" verify-iteration \
     --campaign-dir "$CAMPAIGN_DIR" \
     --snapshot-hash <HASH> \
     --worktree <CLEANROOM_WORKTREE>
   ```
   `verify-iteration` verifies the worktree's allowlisted files match `<HASH>` (`SNAPSHOT_HASH_MISMATCH` otherwise), executes Stage A (`cleanroom-audit`), Stage B (`correctness_cmd`), Stage C (`surrounding_check_cmd`), Stage D (`ui_check_cmd`), and Stage E (`quality_check_cmd`), and writes a tamper-evident SHA-256 receipt to `verification_receipts/<HASH>.json` bound to the frozen contract fingerprint. Both `record-eval` and `victory-check` reject (`exit 2`) any passing iteration lacking a valid passing receipt (as well as omitting `--func-verified`, `--quality-verified`, or `--ui-verified`).
4. **Inner-Loop Smoke Guard on Worker Yardsticks:** `register-yardstick` rejects any worker proxy yardstick that lacks `--includes-regression-smoke` (and `--includes-quality-guard` under lossless mode) so broken features and UI regressions are caught during fast inner-loop edits.

---

## 3. Keep-Gains-Fix-Regressions Repair Loop

When an optimization delivers a **genuine performance gain** ($R_{\text{perf}}(x) > R_{\text{perf}}(x_{\text{best}}) \cdot (1 + 2\hat{\sigma})$) and passes Stage A + Stage B, **but breaks surrounding functionality (Stage C) or UI parity (Stage D)**:

```text
  High-Gain Candidate (2.6× faster, breaks sidebar UI / export feature)
         │
         ▼
  Clean-Room Evaluator records:
    correctness_ok = False (⊥ — NEVER eligible for Best or delivery!)
    regression_status = "REGRESSION_NEEDS_REPAIR"
    perf_candidate_score = 2.60
    func_failures / ui_failures = [exact diagnostics + screenshot diffs]
         │
         ▼
  Fidelity Test automatically INVALIDATES the worker's yardstick
    reason = "SURROUNDING_OR_UI_REGRESSION_VIOLATION"
    (forces worker to add a fast local regression smoke guard!)
         │
         ▼
  Bandit Allocator emits HIGH-PRIORITY: `spawn_regression_repair`
         │
         ▼
  Regression-Repair Worker (bounded: max_repair_attempts = 3)
    1. Seeds isolated worktree from the high-gain regressed snapshot
    2. Reads baseline_manifest.json + exact failure diagnostics + baseline screenshots
    3. Diagnoses root cause (e.g., over-aggressive memoization, dropped CSS class,
       mutated shared store, missing event flush, altered return shape)
    4. Applies minimal targeted fix that PRESERVES the performance architecture
    5. Verifies locally on BOTH yardstick (speed preserved?) AND broken feature/UI check
    6. Submits repaired snapshot to Clean-Room Evaluator with:
         --parent-snapshot <PREV> --repair-root-snapshot <ORIGIN> --repair-attempt <k>
         │
         ├──► Passes Stages A + B + C + D AND retains > 2σ̂ speedup?
         │       YES → PROMOTED! Broadcast repair lesson to fleet (`brief`).
         │
         └──► Still regressed after max_repair_attempts OR fix erases speedup?
                 → PERMANENTLY QUARANTINED (`quarantine_unrepairable_regression`).
                 → Log failure pattern to Avoid memory.
                 → Best zero-regression snapshot (or baseline x_0) remains sole deliverable.
```

### Concrete Repair Guidelines for UI & App Regressions
- **Do NOT "fix" a UI regression by hiding elements, mutating tests, or loosening visual thresholds** (caught by `cleanroom-audit` + On-Demand Critic + Victory Auditor).
- **Root-cause common performance-induced UI breakages**:
  - *Stale UI after caching/memoization*: add exact dependency invalidation / version keys rather than caching unconditionally.
  - *Broken layout/flicker after virtualization or lazy rendering*: preserve explicit container dimensions, sticky/scroll anchors, and SSR/hydration structure.
  - *Dropped side-effects after batching/debouncing*: flush pending updates synchronously on blur/submit/route-change/unmount.
  - *Broken adjacent callers after internal data-structure rewrite*: keep a thin zero-copy adapter or preserve exact public return shapes, field names, and error types.

---

## 4. Final Release Guarantee (Victory Auditor)

Before finishing, the **Victory Auditor** runs:
1. Full end-to-end re-execution from scratch of unit tests, canonical benchmark ($\ge 2\text{–}3$ runs for Student-$t$ LCB), **all surrounding functionality checks**, and **all UI baseline checks** (screenshots + interactions + console/network cleanliness) on the final workspace.
2. `dd_campaign.py victory-check --campaign-dir .duodiscover --worktree . --min-reevals 2`
3. **If ANY surrounding feature or UI check fails**: Victory Auditor returns **`REJECT`**, blocks delivery, and either re-enters the Regression-Repair Loop or rolls back the workspace cleanly to the highest-LCB zero-regression snapshot (falling back all the way to untouched baseline $x_0$ if no zero-regression gain exists).

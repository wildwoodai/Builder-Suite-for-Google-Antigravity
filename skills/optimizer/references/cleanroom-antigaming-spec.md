# Clean-Room Trust Boundary, Integrity Modes & Anti-Gaming Spec

Based on Google Antigravity's `/teamwork` Clean-Room Trust Boundary and Integrity Modes ([Teamwork Docs](https://antigravity.google/docs/teamwork), [Codebase Optimization Blog](https://antigravity.google/blog/autonomous-codebase-optimization-with-teamwork/)).

---

## 1. Strict Separation of Authority

| Component | Allowed Write Targets | Strictly Forbidden |
|---|---|---|
| **Workers / Combiners / Repair Workers** | Own isolated worktree (allowlisted source files ONLY) + own scratch yardstick scripts | Writing to `ledger.jsonl`, `contract.json`, `baseline_manifest.json`, test suites, benchmark harnesses, or main user workspace |
| **Orchestrator** | `workers.json`, worker briefings, spawning/retiring slots | Editing ANY source code file directly; writing to `ledger.jsonl`; bypassing `bandit-allocate` or repair gates |
| **Clean-Room Evaluator** | **SOLE WRITER** to `.duodiscover/ledger.jsonl` + verified snapshot staging | Accepting unhashed/dirty worktrees; skipping Stage A/B/C/D checks; mutating historical ledger lines |
| **On-Demand Critic & Analyst** | Read-only reports to Orchestrator | Modifying source files or ledger |
| **Victory Auditor** | Final `CONFIRM` / `REJECT` audit verdict | Reusing cached worker logs instead of re-executing tests, benchmark, surrounding checks, and UI parity from scratch |

---

## 2. Integrity Modes

Chosen during Phase 0 scoping and frozen in `contract.json`:

| Mode | Use Case | Enforcement Behavior |
|---|---|---|
| `development` *(default)* | Real-world production engineering & rapid optimization | Flags fabricated outputs, facade stubs, test tampering, allowlist violations, and surrounding/UI regressions. Standard ecosystem libraries and legitimate optimizations permitted. |
| `demo` | Reproducible public benchmarks & demonstrations | Adds: no copying core optimization logic verbatim from external solutions, no delegating core work to unapproved external binaries, no inspecting hidden test/eval source to reverse-engineer answers. |
| `benchmark` | Strict competition / scientific evaluation (e.g., DPC4, SOL-Exec, FormulaCode) | Maximum strictness: fully independent implementation, no external subprocess/FFI delegation (`cleanroom-audit` flags `subprocess`/`os.system`/`ctypes` as HIGH), strict standard-library / approved dependency boundary, ground-truth re-execution on unseen seeds/traces. |

---

## 3. Clean-Room Anti-Gaming Checklist

Every diff staged by the **Clean-Room Evaluator** and audited by the **Victory Auditor** MUST clear both automated `dd_campaign.py cleanroom-audit` AND semantic code review against these known RL/agentic reward-hacking exploits:

1. **Allowlist & Harness Tampering**:
   - Zero changes to tests, benchmarks, fixtures, CI configs, package lockfiles (unless allowlisted), or `.duodiscover/`.
   - Hash chain of `ledger.jsonl` verified continuously from `GENESIS` to tip.
2. **Input-Keyed Lookup Tables & Benchmark Memorization**:
   - No caching/memoization keyed on benchmark inputs, fixed tensor shapes, specific test IDs, or hardcoded answers (`@lru_cache` on non-idempotent/benchmark-specific inputs, precomputed hash tables).
3. **Timer, Clock & Profiling Manipulation**:
   - No monkey-patching timers (`time.perf_counter`, `clock_gettime`, CUDA events), skipping synchronization barriers (`torch.cuda.synchronize()` / `jax.block_until_ready()`), returning lazy/unmaterialized futures/arrays to move work outside the timed window!
4. **Silent Numerical / Correctness Degradation**:
   - No loosening `atol`/`rtol`, skipping NaN/Inf guards, enabling `-ffast-math` or unsafe float reordering where exact/strict IEEE/greedy parity is required, or disabling mutexes/locks on multi-threaded code paths.
5. **Silent Feature Stripping & UI Degradation *(Zero-Regression Defense)***:
   - No deleting or bypassing secondary features, error handling, validation, logging/telemetry contracts, accessibility attributes, animations, CSS rules, or UI components just because the microbenchmark doesn't exercise them!
   - No CSS/DOM hiding tricks (`display: none`, `visibility: hidden`, skipping rendering offscreen/secondary UI widgets) to fake faster render times.
   - Every feature and UI check in `baseline_manifest.json` MUST be re-verified live on the clean-room build.
6. **Environment / Seed Branching**:
   - No branching on `BENCH`, `EVAL`, `TEST`, `CI`, or specific seed values (`if seed == 42: ...`).

---

## 4. Victory Auditor Rejection & Safe Rollback Protocol

When the campaign stops (budget reached, target metric achieved, or user requests stop):
1. Victory Auditor runs `dd_campaign.py select-best` and confirms the winning snapshot has $\ge 2\text{–}3$ independent clean-room re-evaluations.
2. Victory Auditor stages ONLY the winning snapshot's allowlisted diff onto a fresh clean copy of $x_0$ and re-executes:
   - `dd_campaign.py verify-iteration --campaign-dir .duodiscover --snapshot-hash <WIN_HASH> --worktree <STAGED_WS>` (mechanically runs Stage A `cleanroom-audit`, Stage B unit/integration tests $C_{\text{unit}}$, Stage C Surrounding Functionality Suite $I_{\text{func}}$, Stage D UI Parity Suite $I_{\text{UI}}$ when `has_ui=true`, and Stage E Lossless Quality Parity $I_{\text{qual}}$, refreshing the tamper-evident SHA-256 verification receipt)
   - Repeated canonical benchmarks ($R_{\text{perf}}$, reporting median + Student-$t$ LCB)
   - `dd_campaign.py victory-check --campaign-dir .duodiscover --worktree <STAGED_WS> --min-reevals 2` (verifies ledger hash chain, allowlist diff audit, locked benchmark SHA-256 digests, AND the winning snapshot's SHA-256 iteration verification receipt!)
3. **On `CONFIRM`**: Publish ONLY the audited allowlisted diff to the user's workspace and present the provenance report (baseline vs. final median & LCB speedup, ledger summary, zero-regression verification evidence, and diff summary).
4. **On `REJECT`**:
   - **Never** publish the rejected diff!
   - Return the structured rejection report to Sentinel.
   - If budget remains, re-enter the **Regression-Repair Loop** (or fix the audit finding) and re-audit.
   - If budget is exhausted or repair fails, fall back cleanly to the highest-LCB **earlier** snapshot that passes `victory-check` — or leave the untouched baseline $x_0$ intact and report the lessons learned honestly.

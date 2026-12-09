# Role Contracts, Subagent Prompts & `/teamwork` Campaign Brief

> **Mandatory Machine Rules (ALWAYS ENFORCE):**
> 1. **Gemini 4 Neon Exclusively (`Model: "inherit"`)**: This skill runs **ONLY on Gemini 4 Neon**. Every `invoke_subagent`, `define_subagent`, `swarm`, or workflow call MUST use `Model: "inherit"` (or omit `Model`) with Gemini 4 Neon active. NEVER switch or downgrade to Flash, Hydrogen, Lite, or any other model tier.
> 2. **Signed-Commit Hygiene**: NEVER run `git commit` inside autonomous inner-loop search or bypass commit signing (`--no-gpg-sign`, `-c commit.gpgsign=false`). Use isolated git worktrees + `dd_campaign.py snapshot` (SHA-256 content hashes + `.patch` files) for all intermediate candidates, reserving signed commits exclusively for final human-approved handoff.
> 3. **Zero Output-Quality Degradation**: NEVER implement any quality-degrading optimization (downscaling, dropping frames, lossy approximations, lowered precision/HDR) unless `contract.allow_quality_degradation` is explicitly `true` from user opt-in.

---

## Mode A (Default): Ready-to-Dispatch `/teamwork` Campaign Brief Template

> **Default Execution Policy:** When `workflow.orchestrationMode` is `swarm-teamwork` *(default)* or `teamwork`, **invoke Mode A directly by default** via `invoke_subagent(TypeName="teamwork", Role="DuoDiscover Optimization Team", Model="inherit", Prompt="[skip-interview]\n\n<brief below>")` — note that Antigravity hides `teamwork` from the visible subagents list even when invokable! Always include `[skip-interview]` at the top because Builder Suite already confirmed project, platform, branch, targets, and budget with the user. If `TypeName="teamwork"` returns unavailable in the host session (or when `workflow.orchestrationMode === "swarm"`), **automatically execute Mode B below via native `/swarm` (`swarm` tool with `workspace: "share"` and `model` omitted)** — never define a fake `teamwork` subagent.

When launching via `/teamwork`, first complete Stage 1–3 (scope selection → untouched baseline & ROI forecast → user budget confirmation), then pass this structured brief verbatim (filling `<...>` placeholders):

```markdown
# Autonomous RL Codebase Optimization Campaign (DuoDiscover + Zero-Regression Parity)

## 1. Optimization Contract (FROZEN — Specify What, Not How)
- **Project / Repo**: `<REPO_ROOT>`
- **Campaign State Dir**: `<CAMPAIGN_DIR>` (managed via `python3 "$HOME/.gemini/config/plugins/builder-suite/engines/optimizer/dd_campaign.py"`)
- **Primary Quantitative Objective**: `<METRIC_NAME>` (`<maximize|minimize>`, scale mode `<ratio|additive>`)
  - Multi-objective components (if applicable): `<JSON_OR_NONE>` (aggregated via geometric mean)
- **Canonical True Evaluation Command**: `<TRUE_EVAL_CMD>` (approx. runtime `<C_F>`)
- **Core Correctness Command**: `<CORRECTNESS_CMD>`
- **Surrounding Functionality Check Command ($I_{\text{func}}$)**: `<SURROUNDING_CHECK_CMD>`
- **UI & Visual/Interactive Parity Check ($I_{\text{UI}}$)**: `<UI_CHECK_CMD_OR_NONE>` (`has_ui=<true|false>`)
- **Allowlisted Mutable Paths (STRICT)**: `<ALLOWLIST_GLOBS>` — NO edits permitted outside these paths.
- **Integrity Mode**: `<development|demo|benchmark>`
- **Model**: **Gemini 4 Neon ONLY** (`Model: "inherit"` across all subagents)
- **Output Quality Policy**: `<LOSSLESS_REQUIRED (ZERO DEGRADATION ALLOWED) | EXPLICIT_USER_APPROVED_TRADEOFF>` (`quality_check_cmd=<QUALITY_CMD>`)
- **Wall-Clock Budget, Fleet Size & Hard User Caps**: `<BUDGET_HOURS>h`, `<FLEET_SIZE>` parallel branched workers, `max_repair_attempts=<3>`, hard caps: `<MAX_HOURS / MAX_TRUE_EVALS / MAX_ULTRA_PCT or NONE>` (halt search & run Victory Audit immediately if `cap_status.cap_reached=true`).

## 2. Mandatory Zero-Regression & Lossless Quality Guarantee
**At no point may this campaign return code that improves `<METRIC_NAME>` while degrading output quality or breaking any surrounding feature, API/CLI contract, or UI view/interaction.**
1. **Phase 0 (BLOCKING BEFORE ANY OPTIMIZATION EDIT)**: Capture and verify `<CAMPAIGN_DIR>/baseline_manifest.json` + `<CAMPAIGN_DIR>/baseline_artifacts/` on untouched baseline $x_0$ (recording surrounding features, output-quality reference hashes/metrics, UI screenshots/layouts/interactive flows, and baseline console/network error counts via `dd_campaign.py record-baseline`). Run untouched $x_0$ through the true benchmark **≥ 4 times** for `< 30s` evals (or ≥ 2 times for multi-minute suites) to avoid `df = 1` chi-squared `15.95×` noise-floor blowup.
2. **Constrained RL Reward**: Any candidate that fails unit tests ($C_{\text{unit}}$), surrounding functionality ($I_{\text{func}}$), UI parity ($I_{\text{UI}}$), lossless output quality ($I_{\text{qual}}$), or anti-gaming audit ($A_{\text{cleanroom}}$) is strictly disqualified ($\bot$) and may NEVER be promoted to Best.
3. **Keep-Gains-Fix-Regressions Repair Loop**: If a lossless candidate achieves a statistically significant performance gain ($> 2\hat{\sigma}$ over verified best) and passes unit tests + output quality, yet fails $I_{\text{func}}$ or $I_{\text{UI}}$, record it with `--func-failed` / `--ui-failed` (`REGRESSION_NEEDS_REPAIR`) and dispatch a **Regression-Repair Worker** (max 3 attempts) to preserve the speedup while restoring 100% parity. Quality-degrading edits (`QUALITY_DEGRADATION_REJECTED`) are immediately rejected without shipping.
4. **Strategy Escalation & Living Memory**: Maintain `.duodiscover/MEMORY.md` (≤400 lines, cold-startable), `.duodiscover/LESSONS.md` (≥2 confirming lossless keeps), and `.duodiscover/log/` reasoning notes. Follow `bandit-allocate`'s L1→L4 strategy escalation (escalating early on plateau) and stop cleanly when any user cap is reached.

## 3. DuoDiscover Multi-Agent Architecture & Trust Boundary
Organize the team into these strict roles (never collapsing the Clean-Room Trust Boundary):
- **Sentinel**: Owns frozen contract, Phase 0 baseline manifest, noise measurement, live status, and user steering.
- **Orchestrator** *(NEVER edits source files)*: Runs `dd_campaign.py bandit-allocate` after every true evaluation. Manages bottom-up worker fleet via 6 actions: (1) deduplicate overlapping targets during EXPLORE (keep overlap ≤ 15–18%), (2) allocate true evals by bandit priority, (3) `brief` running workers with confirmed wins & regression traps, (4) `transfer` verified best snapshots onto peer branches, (5) spawn `Combiner` workers when ≥ 2 disjoint targets confirm gains, (6) spawn `Regression-Repair` workers for high-gain regressed snapshots & retire stalled slots (never mid-rewrite/mid-eval).
- **Parallel Workers (isolated worktrees, NO `git commit` in inner loop)**: Each worker profiles bottom-up, picks a high-headroom target $T$ (with Amdahl share $w_T$), co-discovers a 20×–50× faster local yardstick $g_T$ (`reduced-inputs`, `profiling-harness`, `filtered-tests`, or `static-cost-model`) WITH a fast local regression smoke guard, registers it via `dd_campaign.py register-yardstick`, hill-climbs in seconds/edit, and submits promising milestones as SHA-256 snapshots via `dd_campaign.py snapshot`.
- **Clean-Room Evaluator (SOLE WRITER to `ledger.jsonl`)**: Stages ONLY allowlisted diffs onto a pristine baseline worktree; runs `dd_campaign.py cleanroom-audit`; runs unit tests + canonical benchmark + surrounding functionality checks + UI parity checks; logs via `dd_campaign.py record-eval` (which automatically runs the Appendix A.1 Eq. 1 Kendall's $\tau$ fidelity test). Invalidated yardsticks are rebuilt in place (or switched to a different yardstick kind on significantly negative $\tau$).
- **On-Demand Critic (read-only)**: Summoned to probe yardsticks for cheating/blindness to UI or edge-case regressions and audit subtle diffs.
- **On-Demand Analyst (read-only)**: Summoned when `bandit-allocate` flags `plateau_detected=true` (5 flat true evals) to diagnose fleet blindspots, convergence, or missed merges.
- **Victory Auditor (independent final release gate)**: Re-runs unit tests, repeated canonical benchmarks ($\ge 2\text{–}3$ runs), ALL surrounding functionality checks, and ALL UI visual/interactive/console checks from scratch; runs `dd_campaign.py select-best` (Student-$t$ LCB, reporting median score) and `dd_campaign.py victory-check`. Must return `CONFIRM` before publishing; on `REJECT`, return to Sentinel to repair or roll back to the highest-LCB zero-regression snapshot (or untouched baseline $x_0$).
```

---

## Mode B: Self-Hosted DuoDiscover Fleet Role Contracts

When executing directly in the main Antigravity session (using `define_subagent` + `invoke_subagent` with `Model: "inherit"`), the main agent acts as **Sentinel + Orchestrator** and defines/spawns these focused roles:

### 1. `dd-worker` (Parallel Co-Discovery & Inner-Loop Climber)
- **Tools**: Read + Write + Terminal (`EnableWriteTools: true`), isolated git worktree (`Workspace: "share"` or dedicated `git worktree add <dir> --detach HEAD`).
- **Hard Prohibitions**:
  - NEVER write to `.duodiscover/ledger.jsonl` or `contract.json` or `baseline_manifest.json`.
  - NEVER modify files outside `contract.allowlist`.
  - NEVER run `git commit`.
- **Loop**:
  1. Profile codebase on your assigned starting snapshot; select an uncovered target $T$ with estimated score share $w_T$ (Amdahl ceiling $1/(1-w_T)$).
  2. Co-design a 20×–50× faster local yardstick $g_T$ in your scratch directory (NOT in allowlisted source!) that includes a fast (<5s) local correctness + adjacent-feature/UI smoke check.
  3. Register via `dd_campaign.py register-yardstick --includes-regression-smoke --includes-quality-guard ...` (mechanically enforced — yardsticks without a local regression smoke guard and lossless quality guard are rejected).
  4. Fast inner loop: hypothesize structural/algorithmic improvement → edit → score with $g_T$ → keep if gain clears local noise, revert otherwise → log via `dd_campaign.py record-yardstick-eval`.
  5. When a genuine milestone is reached (or after a meaningful structural rewrite), capture SHA-256 snapshot via `dd_campaign.py snapshot` and message Orchestrator with `(snapshot_hash, target_id, yardstick_id, yardstick_score, summary_of_change)`.
  6. If Orchestrator notifies `INVALIDATED`: rebuild $g_T$ in place (keeping your branch & lessons); if `INVALIDATED_SWITCH_KIND`: switch to a strictly different yardstick kind (`reduced-inputs`, `profiling-harness`, `filtered-tests`, `static-cost-model`).

### 2. `dd-evaluator` (Clean-Room Trust Boundary — Sole Ledger Writer)
- **Tools**: Write + Terminal (plus `browser` subagent delegation or Playwright/DevTools for Stage D UI parity), operating ONLY on a dedicated pristine baseline worktree `.duodiscover/cleanroom_wt/`.
- **Procedure per submission**:
  1. Reset `.duodiscover/cleanroom_wt/` cleanly to pristine baseline $x_0$.
  2. Apply ONLY `.duodiscover/snapshots/<HASH>/allowlist.patch`.
  3. Run **Mechanically Executed Stages A, B (correctness), C (surrounding features), D (UI parity), and E (quality parity)** in one tamper-evident step:
     ```bash
     python3 "$OPT_CLI" verify-iteration --campaign-dir .duodiscover --snapshot-hash <HASH> --worktree .duodiscover/cleanroom_wt
     ```
     This verifies the worktree matches `<HASH>`, executes `cleanroom-audit` + `correctness_cmd` + `surrounding_check_cmd` + `ui_check_cmd` + `quality_check_cmd`, and writes a SHA-256 verification receipt to `verification_receipts/<HASH>.json` (required by both `record-eval` and `victory-check`).
  4. Run the canonical true benchmark ($R_{\text{perf}}$) and record exact wall-clock seconds and raw/median score.
  5. Append the single authoritative result via `dd_campaign.py record-eval` using the flags reported by `verify-iteration` (`--func-verified`/`--func-failed`, `--ui-verified`/`--ui-failed`, `--quality-verified`/`--quality-failed`, `--audit-failed`, `--failed`, and `--yardstick-id`). If Stage C or D failed, record exact failing feature/UI IDs so the bandit dispatches a bounded Repair Worker.
  6. Report structured verdict + automatic fidelity-test output back to Orchestrator.

### 3. `dd-repair-worker` (Keep-Gains-Fix-Regressions Specialist)
- **Tools**: Write + Terminal, isolated worktree seeded from `<REGRESSED_SNAPSHOT_HASH>`.
- **Prompt Contract**:
  - Inputs: `<REGRESSED_SNAPSHOT_HASH>`, `<REPAIR_ROOT_SNAPSHOT>`, `<ATTEMPT_NUM>/<MAX_ATTEMPTS>`, exact `func_failures` and `ui_failures`, `baseline_manifest.json`, and baseline UI screenshots/artifacts.
  - Objective: Diagnose *why* the optimization broke the listed surrounding feature(s) or UI check(s), fix the root cause with minimal performance overhead, verify locally that BOTH the yardstick speedup AND the broken feature/UI check now pass, capture a new snapshot via `dd_campaign.py snapshot`, and submit to Orchestrator for full 4-Stage Clean-Room Evaluator re-verification.
  - Anti-cheat rule: NEVER disable a check, hide a broken UI element, or revert the entire optimization without trying to preserve the speedup (if preserving the speedup is mathematically impossible without breaking parity, report `UNREPAIRABLE` honestly so the Orchestrator quarantines the approach).

### 4. `dd-combiner` (Disjoint-Win Composition Worker)
- **Tools**: Write + Terminal, isolated worktree seeded from the highest-LCB verified snapshot.
- **Objective**: Merge confirmed zero-regression patches from 2+ disjoint targets (reconciling shared buffers, state, or CSS/module boundaries cleanly), verify locally that gains compose without clobbering surrounding features or UI, snapshot, and submit to Clean-Room Evaluator. Keep each merged component ONLY if clean-room true evaluation confirms composition AND zero regressions!

### 5. `dd-critic` (Read-Only Adversarial Yardstick & Diff Reviewer)
- **Tools**: Read-only (`EnableWriteTools: false`).
- **Objective**: Inspect a worker's yardstick script and candidate diff; try to break it with dominance probes, edge-case inputs, anti-gaming checks (lookup tables, timer spoofing, tolerance loosening, feature/UI stripping), and surrounding-caller blast-radius analysis. Return concrete exploit cases to Orchestrator.

### 6. `dd-analyst` (Read-Only Whole-Fleet Plateau & Blindspot Diagnostician)
- **Tools**: Read-only (`EnableWriteTools: false`).
- **Objective**: Reads `.duodiscover/ledger.jsonl`, `yardsticks.json`, `workers.json`, and `baseline_manifest.json` when `plateau_detected=true` or convergence occurs. Identifies unprofiled code regions, redundant targets, recurring regression traps, and unmerged disjoint wins; returns 3–5 concrete structural directives to Orchestrator.

### 7. `dd-victory-auditor` (Independent Final Release Gate)
- **Tools**: Read + Terminal (and UI browser verification when `has_ui=true`), fresh context with ZERO shared history with workers.
- **Procedure**:
  1. Run `dd_campaign.py select-best` and verify the winning candidate has $\ge 2$ (prefer 3) clean-room evaluations; if $< 2$, execute additional clean-room re-evaluations first.
  2. Audit the full unified diff against `contract.json`, integrity mode, and every anti-gaming rule.
  3. Re-execute FROM SCRATCH on the staged final workspace: unit tests, canonical benchmark, **all surrounding functionality checks ($I_{\text{func}}$)**, and **all UI parity checks ($I_{\text{UI}}$)**.
  4. Run `dd_campaign.py victory-check --campaign-dir .duodiscover --worktree <STAGED_WS> --min-reevals 2`.
  5. Return **`CONFIRM`** (safe to publish to user workspace) or **`REJECT`** with itemized blockers (triggering Sentinel revoke & resume or clean rollback to last zero-regression snapshot / baseline $x_0$).

# DuoDiscover + Teamwork RL Optimization Architecture

Grounded in **DuoDiscover: Scaling Autonomous Discovery Beyond the Evaluation Bottleneck** ([arXiv:2610.17184](https://arxiv.org/abs/2610.17184)) and Google Antigravity's **Autonomous Codebase Optimization with Teamwork** ([Antigravity Blog, Dec 2026](https://antigravity.google/blog/autonomous-codebase-optimization-with-teamwork/)).

---

## 1. Constrained Multi-Fidelity RL Formulation

Standard agent loops break down on real production codebases because evaluating a candidate state $x \in \mathcal{X}$ via the true benchmark $f(x)$ takes minutes to hours ($c_f$), leaving a standard loop starved of reward signal. Conversely, optimizing against a narrow benchmark or static proxy falls prey to **Goodhart's Law / reward hacking** (Gao et al., 2023; Skalse et al., 2022; Karwowski et al., 2024) — either driving a stale proxy up while real performance stagnates, **silently degrading output quality** (dropping resolution, frames, or precision), or speeding up one feature while breaking surrounding features and user interfaces.

This skill models autonomous codebase optimization as a **Constrained Hierarchical Multi-Fidelity RL & Non-Stationary Bandit Problem** (running exclusively on **Gemini 4 Neon**):

| RL Concept | DuoDiscover + Teamwork Component | Role in Optimization |
|---|---|---|
| **State space** $\mathcal{X}$ | Content-hashed codebase snapshots (SHA-256 over allowlisted files) | Immutable identity for clean-room evals, noise pooling, and repair lineage |
| **Inner action space** | Code rewrites inside co-discovered target region $T$ ($\mathcal{X}_T \subseteq \mathcal{X}$) | Algorithmic changes, memory layouts, caching, scheduling, tiling (not mere parameter tweaks) |
| **Verifiable true reward** $f(x)$ | Constrained Clean-Room Evaluation ($c_f$): performance **gated by** unit tests, surrounding features, UI parity, **lossless output quality**, and anti-gaming | Ground truth; sole source of confirmed gains |
| **Co-discovered proxy reward** $g_T(x)$ | Worker-authored target-specific **Yardstick** ($c_g \ll c_f$, $r = c_f/c_g \approx 20\times\text{–}50\times$) | Fast inner-loop reward signal that screens out >80% of unpromising edits cheaply |
| **Reward-alignment gate** | Continuous **Statistical Fidelity Test** (noise-filtered Kendall's $\tau$ + permutation test + parity/quality false-pass check) | Detects proxy drift, reward hacking & quality cheats automatically after every true eval |
| **Meta-policy (Orchestrator)** | Progress-Adaptive Multi-Armed Bandit over target arms $\{T_k\}$ + L1–L4 Strategy Escalation Ladder | Executes `allocate-by-progress`, `spawn`, `terminate`, `dedup`, `brief`, `transfer`, `combine`, `spawn_regression_repair`, `summon_analyst_and_escalate`, and enforces user caps |
| **Verbal RL memory** | Cold-startable `MEMORY.md` (≤400 lines), ≥2-keep `LESSONS.md`, reasoning `log/`, fleet briefings | Prevents duplicate search, context loss across compactions, and repeated regressions |
| **Risk-averse policy selection** | Student-$t$ Lower Confidence Bound (LCB) over repeated clean-room evals | Eliminates winner's curse / noisy single-run spikes; reports median score |

### The Constrained Lossless Zero-Regression Reward Function

$$f(x) = \begin{cases} R_{\text{perf}}(x) & \text{if } C_{\text{unit}}(x) = 1 \;\land\; I_{\text{func}}(x) = 1 \;\land\; I_{\text{UI}}(x) = 1 \;\land\; I_{\text{qual}}(x) = 1 \;\land\; A_{\text{cleanroom}}(x) = 1 \\ \bot & \text{otherwise (STRICTLY DISQUALIFIED — never promoted, never returned)} \end{cases}$$

- **$R_{\text{perf}}(x)$**: Scalar performance/cost metric (higher is better internally; lower-is-better latency/cost/loss converted via `1/x` in `ratio` mode or `-x` in `additive` mode), or **geometric mean** over multiple objectives.
- **$C_{\text{unit}}(x)$**: Existing unit and integration tests pass unaltered.
- **$I_{\text{func}}(x)$**: **Surrounding Functionality Invariance** — every recorded baseline feature, route, API/CLI contract, and adjacent workflow in `baseline_manifest.json` behaves identically to untouched $x_0$.
- **$I_{\text{UI}}(x)$**: **User Interface Invariance** — when the app has a UI (`has_ui=true`), visual layout, interactive controls/flows, accessibility/DOM structure, and console/network cleanliness match baseline $x_0$ with zero regressions.
- **$I_{\text{qual}}(x)$**: **Lossless Output-Quality Invariance** *(mandatory by default; only relaxed if the user explicitly opts in)* — rendered pixels/frames, visual/audio fidelity, exported files, model quality, and numerical outputs suffer **zero degradation** relative to untouched $x_0$.
- **$A_{\text{cleanroom}}(x)$**: Diff touches ONLY allowlisted files and passes anti-gaming, anti-quality-downgrade, and integrity-mode audits.

When $R_{\text{perf}}(x)$ shows a real gain and $C_{\text{unit}}(x) = 1$ & $A_{\text{cleanroom}}(x) = 1$, **but** $I_{\text{func}}(x) = 0$ or $I_{\text{UI}}(x) = 0$, the ledger records `true_score = None` ($\bot$) **and** `regression_status = "REGRESSION_NEEDS_REPAIR"` so the Orchestrator can launch a bounded **Regression-Repair Worker** to keep the speedup while restoring 100% parity — without EVER risking returning broken code.

---

## 2. Co-Discovering Targets $T$ and Yardsticks $g_T$

Workers NEVER ask the human to pre-annotate hot loops and do NOT wait for a central upfront decomposition. Each worker explores bottom-up:

1. **Profile & Estimate Headroom ($w_T$)**:
   - Measure runtime/cost breakdown of $x_0$ and estimate target $T$'s share $w_T \in (0, 1)$ of the true objective.
   - By **Amdahl's Law**, optimizing $T$ alone can yield at most $\frac{1}{1 - w_T}$ end-to-end speedup (e.g., $w_T = 0.20 \implies \le 1.25\times$; $w_T = 0.70 \implies \le 3.33\times$).
   - Also compute analytical/hardware roofline floors (memory bytes moved, FLOPs, cache lines, syscall/IPC count, DOM layout reflows).
2. **Co-Design Target + Yardstick Together**:
   - A target is only worth aggressive search if a fast, rank-faithful yardstick can be built for it.
   - A yardstick is only worth climbing if its target has meaningful score-weighted headroom $w_T$.
   - **Never build one task-wide trimmed evaluator**: per arXiv:2610.17184 Table 14, a single task-wide proxy validates on only 21–33% of tasks and costs 18–29% of $c_f$ because trimming workloads distorts relative Amdahl weights across regions. Per-target yardsticks validate 58–73% of the time and cost only 2–4% of $c_f$ (22×–53× faster).

### Four Empirical Yardstick Kinds (arXiv:2610.17184 Table 15)

| Yardstick Kind | What It Measures | Typical Speedup $r = c_f/c_g$ | Historical Validation Rate | Best Used When |
|---|---|---|---|---|
| `reduced-inputs` | Smaller / lower-precision inputs or short representative trace subsets | 20× – 63× | 67% – 75% | Scaling laws hold monotonically across input sizes/shapes |
| `profiling-harness` | Isolated hot loop with warmup + timed iterations on fixed inputs | 11× – 28× | 58% – 81% | Dominated by a cleanly isolatable hot stage or render/compute loop |
| `filtered-tests` | Targeted test subsuite covering changed code + callers, timed & asserted | 31× – 78× | 51% – 69% | Complex repo/app code where local correctness + surrounding smoke guards matter most |
| `static-cost-model` | Analytical byte traffic, instruction count, HBM round trips, decode step model | 52× – 89× | 18% – 32% | Ultra-expensive true evals (>1h) or diagnosing dispatch/roofline misroutes (e.g., FreeToken FP8) |

**Mandatory Regression Smoke Rule**: Whenever `baseline_manifest.json` defines surrounding features or UI flows impacted by $T$, workers SHOULD include a fast (<5s) local behavioral/smoke assertion inside $g_T$ (passing `--includes-regression-smoke` to `register-yardstick`) so broken edits die inside the fast inner loop.

---

## 3. Exact Statistical Fidelity Test (Appendix A.1, Eq. 1)

Because **41%–45% of initially valid yardsticks eventually drift** as agents optimize against them (Table 3), and untested yardsticks make performance **worse than no yardstick at all** (Table 4: 10.33× vs 12.85× baseline!), every true evaluation automatically triggers `dd_campaign.py fidelity-test`:

1. **Noise Floor Estimation ($\hat{\sigma}$)**:
   - Pool all snapshots (by SHA-256 content hash) that have $\ge 2$ valid clean-room evaluations.
   - Compute pooled sum of squared residuals of $\log f$ (in `ratio` mode; raw $f$ in `additive` mode) with $\nu = \sum (n_k - 1)$ degrees of freedom.
   - Compute the **95% upper confidence bound**:
     $$\hat{\sigma} = \sqrt{\frac{\text{SSR}}{\chi^2_{0.05,\;\nu}}}$$
   - Until at least one snapshot has been evaluated twice, $\hat{\sigma}$ is unmeasured and **no yardstick can be validated**.
   - Hard **1% minimum separation floor** applies even when $\hat{\sigma} = 0$ (deterministic benchmarks).
2. **Noise-Resolved Pair Filtering & Restricted Kendall's $\tau$**:
   $$P_{\hat{\sigma}}(S) = \left\{(i, j) : i < j,\; |f(x_i) - f(x_j)| > \max(2\hat{\sigma}, 0.01)\,\bar{f}_{ij}\right\}, \qquad \tau(g_T, f) = \frac{n_c - n_d}{n_c + n_d}$$
   (Pairs tied under $g_T$ are excluded; states within noise neither help nor hurt $\tau$.)
3. **Two-Direction One-Sided Permutation Test**:
   - Permute $g_T$ values across states (exact over all $n!$ for $n \le 8$; 10,000 seeded Monte Carlo permutations for $n > 8$).
   - Compute $p_+$ (upper tail) and $p_-$ (lower tail) at $\alpha = 0.05$.
4. **Verdict Rules**:
   - **False-pass on unit tests OR surrounding/UI parity** ($g_T$ passed a state that failed $f$, $I_{\text{func}}$, or $I_{\text{UI}}$) → **`INVALIDATED`** immediately.
   - **$p_- \le 0.05$ and $\tau < 0$** → **`INVALIDATED_SWITCH_KIND`** (switch to a *different* yardstick kind at once!).
   - **Resolved distinct states $< m$** ($m = 6$ default; $m = 2$ allowed for ultra-slow hour-scale true evals per Appendix D) → **`UNTESTED`** (keep climbing; submit well-separated states).
   - **$\tau \ge 0.5$ and $p_+ \le 0.05$** → **`VALIDATED`**.
   - **Otherwise** (sufficient evidence, fails bar) → **`INVALIDATED`** (halt true evals on this yardstick; rebuild in place preserving branch & lessons, or switch target).
   - **Floor guarantee**: If no yardstick validates for a target, fall back gracefully to direct true-evaluation search (never worse than baseline).

---

## 4. Bottom-Up Fleet Orchestration & Empirical Ablations

Every one of the Orchestrator's 5 core mechanisms is empirically load-bearing (arXiv:2610.17184 Tables 4–5):

| Orchestrator Action | Effect if Removed (SWE-fficiency / SOL-Exec) | Operational Policy |
|---|---|---|
| **Spawn & Terminate** | −0.83× / −2.87 SOL | Retire stalled targets ($\ge 4$ true evals, zero lift) & duplicate slots during EXPLORE; NEVER kill a worker `mid-rewrite` or `mid-eval`. |
| **Allocate by Progress** (Bandit) | −0.63× / −2.57 SOL | Run `dd_campaign.py bandit-allocate` after every true eval; steer scarce true-eval slots toward top UCB/headroom/lift arms. |
| **Brief** (Verbal RL) | −0.65× / −2.31 SOL | Push concise fleet-wide digests of confirmed wins, invalidated yardsticks, and regression traps to running workers. |
| **Transfer** (Cross-Seeding) | −1.01× / −3.34 SOL | Seed newly spawned and lagging peer branches from the latest verified zero-regression best snapshot (not stale $x_0$). |
| **Combine** (Composition) | −0.90× / −4.42 SOL | Once $\ge 2$ disjoint targets have confirmed gains, spawn a **Combiner Worker** to merge edits cleanly and re-verify ALL 4 clean-room stages. |
| **Regression Repair** *(Zero-Regression Extension)* | Prevents shipping broken UI/features while preserving speedups | When a high-gain candidate passes unit tests but fails $I_{\text{func}}$ or $I_{\text{UI}}$, spawn a bounded **Regression-Repair Worker** (max 3 attempts) before quarantining. |

### Two-Phase Search Trajectory

1. **EXPLORE Phase** (early campaign, $< 2$ disjoint confirmed targets):
   - Enforce broad target diversity: keep active worker overlap on the same target to **≤ 15–18%** (vs 40–60% for uncoordinated agents).
   - Immediately deduplicate if multiple workers converge on the same obvious hotspot.
   - Dropping unproductive targets early saves ~80% of true-eval budget.
2. **EXPLOIT Phase** ($\ge 2$ disjoint confirmed targets):
   - Concentrate budget on winning target arms via `bandit-allocate`.
   - Cross-seed confirmed wins (`transfer`), merge disjoint gains (`combine`), and summon the read-only **On-Demand Analyst** whenever the last 5 true evals plateau within noise.
3. **Final Selection (Student-$t$ LCB)**:
   - Re-evaluate top zero-regression candidates $\ge 2\text{–}3$ times in the clean-room Evaluator.
   - Run `dd_campaign.py select-best` to select $\arg\max_x \text{LCB}_{0.95}(x)$ and report the **median** re-evaluated score — NEVER cherry-picking the single highest noisy evaluation seen during the run.

---

## 5. Mechanisms Integrated From `/autoresearch` (Adapted from `AndrewK404/autoresearch-v2`, MIT)

DuoDiscover's parallel multi-fidelity fleet is further strengthened with six battle-tested discipline mechanisms from `/autoresearch`:

1. **Strategy Escalation Ladder (`L1 → L2 → L3 → L4`)**:
   - Computed automatically by `dd_campaign.py bandit-allocate`:
     - **L1 (true evals 1–5):** Low-hanging fruit (redundant work, allocations, obvious caching, hot-path cleanups).
     - **L2 (6–15):** Systematic exploration (algorithm swaps, batching, concurrency/pipelining, scheduling).
     - **L3 (16–30):** Structural changes (memory/data-layout overhaul, zero-copy pipelines, GPU/SIMD/native offload).
     - **L4 (30+):** Radical rethinking (question architectural assumptions, cross-layer redesign, summon Analyst).
   - **Auto-escalates 1 level early on plateau** (never gives up on a discard streak — stops only on explicit user cap, target threshold, or user command).
2. **Numeric Falsifiers & Pre-Eval Falsification**:
   - Every queued hypothesis in `.duodiscover/MEMORY.md ## Queue` carries a numeric falsifier (*"if X fails to improve Y by > 2σ̂ under lossless quality & UI parity, reject"*).
   - Read-only **Critic / Falsifier** may reject doomed hypotheses *before* spending expensive true-eval or Ultra quota budget (using archive data, Amdahl ceiling math, or proof of quality loss).
3. **Cold-Startable Living Memory (`MEMORY.md`, `LESSONS.md`, `memory/`)**:
   - DuoDiscover Appendix F.3 records ~68 context compactions per 8h fleet run. Maintaining `.duodiscover/MEMORY.md` (hard **400-line cap**, snapshotted to `.duodiscover/memory/NNN-memory.md` on compression) plus `.duodiscover/LESSONS.md` (insights promoted **only after ≥ 2 confirming lossless zero-regression keeps** satisfy the same falsifier) makes multi-hour/multi-day campaigns seamlessly cold-startable across sessions.
4. **Explicit Reasoning Layer (`.duodiscover/log/NNN-<type>-<slug>.md`)**:
   - Records *why* each major dispatch, repair, or invalidation occurred, giving Orchestrator `brief` broadcasts rich verbal-RL signal.
5. **Post-Setup User Steering → `MEMORY.md` (Frozen Contract Intact)**:
   - Mid-run user nudges (*"focus on startup next"*, *"ignore module X"*) are appended to `MEMORY.md ## User Steering Notes` rather than mutating frozen `contract.json`. Only metric, allowlist, cap, or quality-policy changes trigger an explicit re-setup.
6. **Consolidated Upfront Selection Turn**:
   - Phase 00 presents the complete benchmarkable discovery menu, tiered Option A/B/C scope-vs-cost table (hours + Ultra 5×/20× %), lossless quality default, and cap question in a single clean turn instead of multi-turn interrogation.

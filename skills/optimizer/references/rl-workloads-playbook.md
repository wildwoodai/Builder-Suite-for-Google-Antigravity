# RL Workloads & Stochastic Objective Playbook

Use this reference when the codebase being optimized **is itself an RL system, policy/training pipeline, reward/environment stack, or stochastic multi-objective system** (e.g., PPO, GRPO, SAC, RSL-RL, MuJoCo/Isaac/Gymnasium environments, vLLM/serving inference under SLOs, or test-time RL / verifier-guided search).

---

## 1. Two Distinct RL Optimization Regimes

Always clarify during Phase 0 which regime applies (or whether both apply):

| Regime | Goal | True Reward $f(x)$ | Hard Invariance Gate ($I_{\text{func}} \land I_{\text{UI}}$) |
|---|---|---|---|
| **A. RL Systems & Throughput Optimization** | Speed up rollout collection, env stepping, replay buffer, GAE/advantage computation, PPO/GRPO update kernels, distributed sync, or policy inference | Steps/sec, wall-clock time per $N$ updates, tokens/sec/watt, or multi-objective geomean | **Exact/statistical numerical equivalence** on fixed-seed trajectories (loss/KL/gradient/return within tight tolerance), plus intact logging, checkpointing, dashboard/TensorBoard UI, and CLI flags |
| **B. RL Algorithm, Policy & Reward Optimization** | Raise true task return, sample efficiency, generalization, or win rate under fixed compute/env-step budget | Held-out evaluation return across $K$ fixed unseen eval seeds (or multi-task geomean) | **Zero constraint/safety/reward-hacking violations**: safety guardrails, action/torque limits, held-out unseen environments/tasks, surrounding eval harness, and visualization/UI tools remain intact |

---

## 2. Handling Stochastic Variance in RL Evaluations

RL training & policy rollouts exhibit far higher run-to-run variance than deterministic code benchmarks. Configure `dd_campaign.py` accordingly:

1. **Choose the right `--scale-mode`**:
   - Use `--scale-mode ratio` for strictly positive metrics (steps/sec, speedup over baseline, win rate > 0, positive normalized score).
   - Use `--scale-mode additive` when RL returns can be zero or negative (e.g., MuJoCo/Gymnasium episode returns ranging from `-500` to `+200`).
2. **Establish a True Multi-Seed Noise Floor ($\hat{\sigma}$)**:
   - Run the untouched baseline $x_0$ at least **2–3 times** (on the canonical fixed eval seed suite) in Clean-Room Evaluator so $\hat{\sigma}$ (95% chi-squared UCB) accurately absorbs stochastic rollout jitter.
   - Because `fidelity-test` ignores all pairs separated by $\le \max(2\hat{\sigma}, 1\%)$, noisy RL runs will **never** hallucinate false yardstick validation or false policy improvements.
3. **Held-Out Evaluation Seeds (Anti-Seed-Overfitting)**:
   - Keep a **private / held-out seed set** inside the Clean-Room Evaluator that worker yardsticks NEVER see (just as DuoDiscover's JAXBench, SQLite, and DPC4 evaluations check hidden seeds/hashes/traces!).
   - If a worker overfits hyperparameters or policy heuristics to its yardstick's training seeds, the Clean-Room Evaluator catches the divergence immediately via `fidelity-test` rank inversion!
4. **Adjust `--min-states` for Multi-Hour RL Runs**:
   - Standard benchmarks (5–30 min true eval): keep `--min-states 6` (Appendix A.1 default).
   - Ultra-slow RL training evals (1–28 hours per full run): set `--min-states 2` per Appendix D (vLLM / FreeToken / DPC4 setting) so validated yardsticks unlock fast inner-loop climbing after baseline + first confirmed milestone while still re-checking after every subsequent true eval.

---

## 3. High-Leverage Yardsticks for RL Codebases

| Target $T$ in an RL Codebase | Recommended Yardstick Kind | Fast Proxy $g_T$ | Typical $r = c_f / c_g$ | Watch Out For (Drift / Gaming) |
|---|---|---|---|---|
| Vectorized env step / physics / observation builder | `profiling-harness` | 500–2,000 steps on 16–64 envs with fixed action sequence + bit/tol output check | 20× – 60× | Cache/memory behavior changes at 4,096+ envs (caught by fidelity test) |
| PPO / GRPO / SAC policy update & loss kernel | `reduced-inputs` | 5–10 mini-batch updates on real tensor shapes + gradient-norm parity check | 25× – 80× | Altered precision/reductions silently destabilizing long-horizon training |
| Rollout–learner pipeline / async buffer / IPC | `profiling-harness` | Short 30s steady-state throughput & queue-wait harness + staleness assertion | 15× – 40× | Silent off-policy staleness drift hurting final policy return |
| Reward shaping / exploration / advantage estimator / hyperparams | `reduced-inputs` | Short-horizon training proxy (10–20% total env steps on subset of training seeds) + early-slope & KL sanity gate | 5× – 15× | Short-horizon greedy hacks that collapse late in training → On-Demand Critic + fidelity recheck catches drift! |
| Analytical memory/PCIe/GPU roofline | `static-cost-model` | Byte-traffic / kernel-launch / step-time roofline model | 50× – 100× | Always verify with `fidelity-test` (only ~18–32% validate alone, but uncover huge structural bottlenecks) |

---

## 4. RL-Specific Adversarial Critic Probes (Stopping Reward Hacking)

Summon the read-only **On-Demand Critic** whenever a candidate improves RL return or training speed dramatically (>1.5× or >10% return jump):
1. **Reward-Function & Wrapper Integrity**: Did the candidate alter the true reward computation, termination condition, episode horizon, observation scaling, or reward clipping inside evaluation code? (Immediate REJECT if outside policy/training scope!)
2. **KL / Entropy Collapse Check**: Did a "faster convergence" edit collapse policy entropy early or spike KL divergence, overfitting the eval seed subset?
3. **Training-vs-Eval Leakage**: Did the worker inspect held-out eval seeds, hardcode initial states, or leak privileged simulator state into observations?
4. **Surrounding Pipeline & UI Parity**: Do checkpoint save/load, resume-from-checkpoint, eval-only inference mode, TensorBoard/W&B/metrics dashboards, visualization renderers, and CLI argument parsing still work identically to `baseline_manifest.json`?

---

## 5. Multi-Objective Geometric Mean Formulation (vLLM-Style SLOs)

When optimizing competing objectives (e.g., throughput vs. p99 latency vs. power, or RL return vs. wall-clock training time vs. safety constraint margin):
- Express each objective $m_i$ as a positive improvement ratio over untouched baseline $x_0$ (higher is better for every $m_i$: `cand / base` for throughput/return, `base / cand` for latency/power/time).
- Pass `--sub-metrics '{"return_ratio": 1.18, "sps_ratio": 1.45, "mem_ratio": 1.12}'` to `dd_campaign.py record-eval`; the engine automatically computes the geometric mean:
  $$R_{\text{perf}}(x) = \left(\prod_{i=1}^M m_i(x)\right)^{1/M}$$
- Enforce hard SLO floors (e.g., throughput $\ge 0.99\times$ baseline, safety violations $= 0$) as hard constraints ($\bot$ if violated) so no worker can sacrifice one critical objective to game another.

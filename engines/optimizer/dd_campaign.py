#!/usr/bin/env python3
"""
DuoDiscover + Teamwork RL Optimization Campaign Engine (arXiv:2610.17184)
with Discovery Audit, Lossless Output-Quality Parity, Surrounding-Functionality
& UI Parity, Ultra 5x/20x Quota Caps, and Autoresearch Strategy Escalation.

Zero-dependency Python 3 CLI providing the quantitative infrastructure behind
Builder Suite `2. Optimizer` (Gemini 4 Neon exclusively):
  - Phase 00A/00B Mandatory Deep Codebase Survey & External Research Dossier
    (`record-research`): validates exhaustive codebase/scope mapping across all
    3 lenses plus multi-source external optimization research before any target
    can be proposed to the user
  - Phase 00C Application Discovery Catalog (`record-discovery`): machine-gated
    on `research_dossier.json`; catalogs only objectively benchmarkable
    optimizations backed by researched lossless mechanisms & citations across
    codebase, internal compute resources, and external paid providers
  - Wall-Clock Hours & Gemini Ultra 5x / 20x Quota Estimator (`estimate-budget`)
    calibrated for Gemini 4 Neon + enforceable user caps
  - Campaign initialization & frozen optimization contract + cold-startable
    living memory scaffolding (`MEMORY.md`, `LESSONS.md`, `memory/`, `log/`)
  - Phase 0 Baseline Behavioral, Output-Quality & UI Manifest (`record-baseline`)
  - Content-hashed clean-room snapshot capture (no inner-loop `git commit`)
  - Hash-chained append-only Evaluation Ledger (sole-writer Evaluator boundary)
  - Constrained RL Reward Gate: performance gain counts ONLY if unit tests
    (C_unit), surrounding functionality (I_func), UI parity (I_UI), lossless
    output quality (I_qual), and clean-room anti-gaming audit (A_cleanroom) ALL pass
  - Keep-Gains-Fix-Regressions Repair Loop tracking (bounded repair attempts)
  - Exact Statistical Fidelity Test (Appendix A.1 Eq. 1: pooled log-residual
    noise floor sigma_hat at 95% chi-squared UCB, 1% separation floor,
    noise-resolved pair filtering, restricted Kendall's tau, exact/MC
    two-direction one-sided permutation test, parity/quality false-pass invalidation)
  - Progress-Adaptive Multi-Armed Bandit Allocator + Autoresearch Strategy
    Escalation Ladder (L1->L2->L3->L4 with early plateau escalation) + Cap Gate
  - Student-t Lower Confidence Bound (LCB) final candidate selector (§3)
  - Clean-Room Diff Integrity, Anti-Gaming/Anti-Degradation & Victory Release Gate

Usage:
  python3 dd_campaign.py --help
  python3 dd_campaign.py <subcommand> --help
"""

from __future__ import annotations

import argparse
import fnmatch
import hashlib
import itertools
import json
import math
import os
import posixpath
import random
import re
import shlex
import statistics
import subprocess
import sys
import time
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple


# ---------------------------------------------------------------------------
# Gemini 4 Neon & Google AI Ultra 5x / 20x Quota Calibration Constants
# ---------------------------------------------------------------------------
# Gemini 4 Neon published API rates (USD per 1M tokens):
#   uncached input: $3.00, cached input: $0.15, output (thinking+text): $15.00
# Empirical 4-agent DuoDiscover hourly token burn (arXiv:2610.17184 Table 17:
# 8h / 4 agents = 4.4M output, 13.6M uncached input, 258.7M cached reads):
#   per agent-hour: 0.1375M output, 0.425M uncached input, 8.084M cached reads.
# Ultra weekly pool API-equivalent capacity estimates (post-Dec 2026 dynamic
# pools; always cross-check live headroom with `/usage`):
#   Ultra 5x  nominal ~ $350 API-eq/week  (conservative range $300 - $420)
#   Ultra 20x nominal ~ $1,400 API-eq/week (conservative range $1,200 - $1,680)

REQUIRED_MODEL = "Gemini 4 Neon"
UI_PLATFORMS = {"web", "macos", "windows", "ios"}
NEON_PRICE_INPUT_PER_M = 3.00
NEON_PRICE_CACHED_PER_M = 0.15
NEON_PRICE_OUTPUT_PER_M = 15.00

AGENT_HR_OUTPUT_M = 0.1375
AGENT_HR_UNCACHED_INPUT_M = 0.425
AGENT_HR_CACHED_READ_M = 8.084

ULTRA_5X_WEEKLY_API_EQ_NOMINAL = 350.0
ULTRA_5X_WEEKLY_API_EQ_LOW = 300.0
ULTRA_5X_WEEKLY_API_EQ_HIGH = 420.0
ULTRA_20X_WEEKLY_API_EQ_NOMINAL = 1400.0
ULTRA_20X_WEEKLY_API_EQ_LOW = 1200.0
ULTRA_20X_WEEKLY_API_EQ_HIGH = 1680.0


# ---------------------------------------------------------------------------
# Pure-stdlib special functions (exact chi-squared & Student-t quantiles)
# ---------------------------------------------------------------------------

def _regularized_gamma_p(a: float, x: float) -> float:
    """Regularized lower incomplete gamma P(a, x) for a > 0, x >= 0."""
    if x <= 0.0:
        return 0.0
    if a <= 0.0:
        raise ValueError("a must be > 0")
    gln = math.lgamma(a)
    if x < a + 1.0:
        ap = a
        term = 1.0 / a
        total = term
        for _ in range(1, 500):
            ap += 1.0
            term *= x / ap
            total += term
            if abs(term) < abs(total) * 1e-14:
                break
        return min(1.0, max(0.0, total * math.exp(-x + a * math.log(x) - gln)))
    else:
        fpmin = 1e-300
        b = x + 1.0 - a
        c = 1.0 / fpmin
        d = 1.0 / b if abs(b) > fpmin else 1.0 / fpmin
        h = d
        for i in range(1, 500):
            an = -i * (i - a)
            b += 2.0
            d = an * d + b
            if abs(d) < fpmin:
                d = fpmin
            c = b + an / c
            if abs(c) < fpmin:
                c = fpmin
            d = 1.0 / d
            delta = d * c
            h *= delta
            if abs(delta - 1.0) < 1e-14:
                break
        q = math.exp(-x + a * math.log(x) - gln) * h
        return min(1.0, max(0.0, 1.0 - q))


def chi2_quantile(p: float, df: int) -> float:
    """Exact quantile x such that P(Chi2_df <= x) = p, for 0 < p < 1, df >= 1."""
    if not (0.0 < p < 1.0):
        raise ValueError("p must be in (0, 1)")
    if df < 1:
        raise ValueError("df must be >= 1")
    a = 0.5 * df
    lo = 0.0
    hi = max(df + 10.0 * math.sqrt(2.0 * df), 20.0)
    while _regularized_gamma_p(a, 0.5 * hi) < p:
        hi *= 2.0
    for _ in range(100):
        mid = 0.5 * (lo + hi)
        if _regularized_gamma_p(a, 0.5 * mid) < p:
            lo = mid
        else:
            hi = mid
        if hi - lo <= 1e-12 * max(1.0, hi):
            break
    return 0.5 * (lo + hi)


def _betacf(a: float, b: float, x: float) -> float:
    """Continued fraction for incomplete beta function (Lentz's method)."""
    fpmin = 1e-300
    qab = a + b
    qap = a + 1.0
    qam = a - 1.0
    c = 1.0
    d = 1.0 - qab * x / qap
    if abs(d) < fpmin:
        d = fpmin
    d = 1.0 / d
    h = d
    for m in range(1, 500):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        h *= d * c
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < 1e-14:
            break
    return h


def _regularized_beta(a: float, b: float, x: float) -> float:
    """Regularized incomplete beta I_x(a, b)."""
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    bt = math.exp(
        math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b)
        + a * math.log(x) + b * math.log(1.0 - x)
    )
    if x < (a + 1.0) / (a + b + 2.0):
        return bt * _betacf(a, b, x) / a
    return 1.0 - bt * _betacf(b, a, 1.0 - x) / b


def student_t_cdf(t: float, df: int) -> float:
    """Exact Student-t CDF P(T_df <= t)."""
    if df < 1:
        raise ValueError("df must be >= 1")
    x = df / (df + t * t)
    ib = _regularized_beta(0.5 * df, 0.5, x)
    if t >= 0.0:
        return 1.0 - 0.5 * ib
    return 0.5 * ib


def student_t_quantile(p: float, df: int) -> float:
    """Exact Student-t quantile t such that P(T_df <= t) = p."""
    if not (0.0 < p < 1.0):
        raise ValueError("p must be in (0, 1)")
    if p == 0.5:
        return 0.0
    if p < 0.5:
        return -student_t_quantile(1.0 - p, df)
    lo = 0.0
    hi = 4.0
    while student_t_cdf(hi, df) < p:
        hi *= 2.0
    for _ in range(100):
        mid = 0.5 * (lo + hi)
        if student_t_cdf(mid, df) < p:
            lo = mid
        else:
            hi = mid
        if hi - lo <= 1e-11 * max(1.0, hi):
            break
    return 0.5 * (lo + hi)


# ---------------------------------------------------------------------------
# Quota & Wall-Clock Budget Estimator (Gemini 4 Neon on Ultra 5x & 20x)
# ---------------------------------------------------------------------------

def estimate_neon_budget(
    wall_hours: float,
    fleet_size: int = 4,
    cache_hit_rate: float = 0.85,
    overhead_multiplier: float = 1.15,
    num_targets: int = 1,
) -> Dict[str, Any]:
    """
    Estimate wall-clock hours, Gemini 4 Neon API-equivalent token burn, and
    percentage of weekly quota for Google AI Ultra 5x and Ultra 20x plans.

    `overhead_multiplier` accounts for Orchestrator, Clean-Room Evaluator,
    Critic/Analyst, Regression-Repair, and Victory Auditor passes (default 1.15x).
    """
    if wall_hours <= 0.0 or fleet_size < 1:
        raise ValueError("wall_hours must be > 0 and fleet_size >= 1")
    cache_hit_rate = min(max(cache_hit_rate, 0.40), 0.96)
    total_wall_hours = wall_hours * max(1, num_targets)
    agent_hours = total_wall_hours * fleet_size * overhead_multiplier

    # Scale uncached vs cached reads relative to Table 17 baseline (~95% cache hit)
    total_input_m_per_ah = AGENT_HR_UNCACHED_INPUT_M + AGENT_HR_CACHED_READ_M
    uncached_m = agent_hours * total_input_m_per_ah * (1.0 - cache_hit_rate)
    cached_m = agent_hours * total_input_m_per_ah * cache_hit_rate
    output_m = agent_hours * AGENT_HR_OUTPUT_M

    api_eq_usd = (
        uncached_m * NEON_PRICE_INPUT_PER_M
        + cached_m * NEON_PRICE_CACHED_PER_M
        + output_m * NEON_PRICE_OUTPUT_PER_M
    )

    u5_nom = 100.0 * api_eq_usd / ULTRA_5X_WEEKLY_API_EQ_NOMINAL
    u5_lo = 100.0 * api_eq_usd / ULTRA_5X_WEEKLY_API_EQ_HIGH
    u5_hi = 100.0 * api_eq_usd / ULTRA_5X_WEEKLY_API_EQ_LOW

    u20_nom = 100.0 * api_eq_usd / ULTRA_20X_WEEKLY_API_EQ_NOMINAL
    u20_lo = 100.0 * api_eq_usd / ULTRA_20X_WEEKLY_API_EQ_HIGH
    u20_hi = 100.0 * api_eq_usd / ULTRA_20X_WEEKLY_API_EQ_LOW

    return {
        "model": REQUIRED_MODEL,
        "num_targets": max(1, num_targets),
        "hours_per_target": round(wall_hours, 2),
        "total_wall_hours": round(total_wall_hours, 2),
        "fleet_size": fleet_size,
        "effective_agent_hours": round(agent_hours, 2),
        "assumed_cache_hit_rate": round(cache_hit_rate, 2),
        "estimated_tokens_millions": {
            "uncached_input": round(uncached_m, 2),
            "cached_input": round(cached_m, 2),
            "output_and_thinking": round(output_m, 2),
        },
        "estimated_api_equivalent_usd": round(api_eq_usd, 2),
        "ultra_5x_weekly_pct": {
            "nominal": round(u5_nom, 1),
            "range_low": round(u5_lo, 1),
            "range_high": round(u5_hi, 1),
            "exceeds_weekly_limit": u5_nom > 100.0,
        },
        "ultra_20x_weekly_pct": {
            "nominal": round(u20_nom, 1),
            "range_low": round(u20_lo, 1),
            "range_high": round(u20_hi, 1),
            "exceeds_weekly_limit": u20_nom > 100.0,
        },
        "calibration_note": (
            "Calibrated from Gemini 4 Neon API rates ($3/$0.15/$15 per 1M) and DuoDiscover "
            "Appendix F.3 token burn rates. Google AI Ultra weekly pools are dynamic; run `/usage` "
            "to verify live remaining quota and set a hard cap before launching long runs."
        ),
    }


# ---------------------------------------------------------------------------
# Filesystem & ledger helpers
# ---------------------------------------------------------------------------

def utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_utc(ts: str) -> datetime:
    return datetime.strptime(ts, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)


def campaign_paths(campaign_dir: Path) -> Dict[str, Path]:
    return {
        "root": campaign_dir,
        "contract": campaign_dir / "contract.json",
        "research_dossier": campaign_dir / "research_dossier.json",
        "discovery": campaign_dir / "discovery_catalog.json",
        "baseline_manifest": campaign_dir / "baseline_manifest.json",
        "baseline_artifacts": campaign_dir / "baseline_artifacts",
        "ledger": campaign_dir / "ledger.jsonl",
        "yardsticks": campaign_dir / "yardsticks.json",
        "yardstick_evals": campaign_dir / "yardstick_evals.jsonl",
        "workers": campaign_dir / "workers.json",
        "snapshots": campaign_dir / "snapshots",
        "verification_receipts": campaign_dir / "verification_receipts",
        "trajectories": campaign_dir / "trajectories",
        "memory_md": campaign_dir / "MEMORY.md",
        "lessons_md": campaign_dir / "LESSONS.md",
        "memory_archive": campaign_dir / "memory",
        "log_dir": campaign_dir / "log",
        "win_docs": campaign_dir / "win_docs.json",
        "benchmark_scope": campaign_dir / "benchmark_scope.json",
        "baseline_progress": campaign_dir / "baseline_progress.json",
        "user_selection": campaign_dir / "user_selection.json",
        "goals": campaign_dir / "goals.json",
        "optimization_criteria": campaign_dir / "optimization_criteria.json",
        "cloud_baselines": campaign_dir / "cloud_baselines.json",
        "custom_benchmark": campaign_dir / "custom_benchmark.json",
    }


def load_json(path: Path, default: Any = None) -> Any:
    if not path.exists():
        return default
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, sort_keys=True)
        f.write("\n")
    tmp.replace(path)


def ensure_git_info_exclude(campaign_dir: Path) -> Optional[str]:
    """If campaign_dir lies inside a git repo and isn't ignored, append it to .git/info/exclude."""
    try:
        resolved = campaign_dir.resolve()
        probe_dir = resolved if resolved.exists() else resolved.parent
        if not probe_dir.exists():
            return None
        top_r = subprocess.run(
            ["git", "-C", str(probe_dir), "rev-parse", "--show-toplevel"],
            capture_output=True,
            text=True,
            check=False,
        )
        if top_r.returncode != 0 or not top_r.stdout.strip():
            return None
        repo_root = Path(top_r.stdout.strip()).resolve()
        try:
            rel = resolved.relative_to(repo_root).as_posix().rstrip("/")
        except ValueError:
            return None
        if not rel or rel == ".":
            return None
        chk = subprocess.run(
            ["git", "-C", str(repo_root), "check-ignore", "-q", rel],
            capture_output=True,
            text=True,
            check=False,
        )
        if chk.returncode == 0:
            return None
        gd_r = subprocess.run(
            ["git", "-C", str(repo_root), "rev-parse", "--git-dir"],
            capture_output=True,
            text=True,
            check=False,
        )
        if gd_r.returncode != 0 or not gd_r.stdout.strip():
            return None
        git_dir = Path(gd_r.stdout.strip())
        if not git_dir.is_absolute():
            git_dir = (repo_root / git_dir).resolve()
        exclude_file = git_dir / "info" / "exclude"
        exclude_file.parent.mkdir(parents=True, exist_ok=True)
        pattern = f"/{rel}/"
        existing = exclude_file.read_text(encoding="utf-8") if exclude_file.exists() else ""
        existing_lines = {ln.strip() for ln in existing.splitlines()}
        if pattern not in existing_lines and f"{rel}/" not in existing_lines and rel not in existing_lines:
            prefix = "" if (not existing or existing.endswith("\n")) else "\n"
            with exclude_file.open("a", encoding="utf-8") as f:
                f.write(f"{prefix}# Added automatically by Builder Suite Optimizer to keep git status clean\n{pattern}\n")
            return pattern
    except Exception:
        return None
    return None


def read_jsonl(path: Path) -> List[Dict[str, Any]]:
    if not path.exists():
        return []
    items: List[Dict[str, Any]] = []
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                items.append(json.loads(line))
    return items


def append_jsonl(path: Path, record: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as f:
        f.write(json.dumps(record, sort_keys=True) + "\n")


def compute_entry_hash(entry: Dict[str, Any]) -> str:
    payload = {k: v for k, v in entry.items() if k != "entry_hash"}
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def verify_ledger_chain(entries: Sequence[Dict[str, Any]]) -> Tuple[bool, List[str]]:
    errors: List[str] = []
    prev = "GENESIS"
    for idx, entry in enumerate(entries):
        if entry.get("seq") != idx:
            errors.append(f"Entry {idx}: expected seq={idx}, got {entry.get('seq')}")
        if entry.get("prev_hash") != prev:
            errors.append(
                f"Entry {idx}: broken prev_hash (expected {prev[:12]}..., got {str(entry.get('prev_hash'))[:12]}...)"
            )
        expected = compute_entry_hash(entry)
        if entry.get("entry_hash") != expected:
            errors.append(f"Entry {idx}: hash mismatch (tampered record)")
        prev = entry.get("entry_hash", "")
    return (len(errors) == 0), errors


def _contract_gate_fingerprint(contract: Dict[str, Any]) -> str:
    """Deterministic SHA-256 fingerprint over frozen verification gate commands & policy."""
    payload = {
        "allow_quality_degradation": bool(contract.get("allow_quality_degradation", False)),
        "allowlist": list(contract.get("allowlist") or []),
        "correctness_cmd": str(contract.get("correctness_cmd") or "").strip(),
        "has_ui": bool(contract.get("has_ui", False)),
        "integrity_mode": str(contract.get("integrity_mode") or "development").strip(),
        "quality_check_cmd": str(contract.get("quality_check_cmd") or "").strip(),
        "surrounding_check_cmd": str(contract.get("surrounding_check_cmd") or "").strip(),
        "ui_check_cmd": str(contract.get("ui_check_cmd") or "").strip(),
    }
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _compute_receipt_hash(receipt: Dict[str, Any]) -> str:
    payload = {k: v for k, v in receipt.items() if k != "receipt_hash"}
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


_DISALLOWED_SHELL_META = ("&&", "||", ";", "|", "`", "$(", ">", "<", "\n", "\r")


def _run_gate_command(cmd: str, cwd: Path, timeout_sec: int = 300) -> Dict[str, Any]:
    """Execute a verification gate command safely (shell=False via shlex.split) inside a worktree."""
    t0 = time.monotonic()
    raw_cmd = str(cmd or "").strip()
    if not raw_cmd:
        return {
            "executed": False,
            "command": raw_cmd,
            "exit_code": 2,
            "passed": False,
            "elapsed_sec": 0.0,
            "stdout_tail": "",
            "stderr_tail": "Empty verification gate command.",
        }
    try:
        argv = shlex.split(raw_cmd, posix=(os.name != "nt"))
    except ValueError as exc:
        return {
            "executed": False,
            "command": raw_cmd,
            "exit_code": 2,
            "passed": False,
            "elapsed_sec": 0.0,
            "stdout_tail": "",
            "stderr_tail": f"Invalid command quoting: {exc}",
        }
    if not argv:
        return {
            "executed": False,
            "command": raw_cmd,
            "exit_code": 2,
            "passed": False,
            "elapsed_sec": 0.0,
            "stdout_tail": "",
            "stderr_tail": "Empty verification gate command.",
        }
    # Fail closed on standalone shell control operators (no shell=True execution)
    for tok in argv:
        if tok in _DISALLOWED_SHELL_META:
            return {
                "executed": False,
                "command": raw_cmd,
                "exit_code": 2,
                "passed": False,
                "elapsed_sec": 0.0,
                "stdout_tail": "",
                "stderr_tail": f"Shell control operator '{tok}' is not permitted in verification commands; point to a single executable or script file.",
            }
    try:
        proc = subprocess.run(
            argv,
            shell=False,
            cwd=str(cwd),
            capture_output=True,
            text=True,
            timeout=max(1, int(timeout_sec)),
            check=False,
        )
        elapsed = round(time.monotonic() - t0, 3)
        return {
            "executed": True,
            "command": raw_cmd,
            "exit_code": int(proc.returncode),
            "passed": proc.returncode == 0,
            "elapsed_sec": elapsed,
            "stdout_tail": (proc.stdout or "")[-1200:],
            "stderr_tail": (proc.stderr or "")[-1200:],
        }
    except OSError as exc:
        elapsed = round(time.monotonic() - t0, 3)
        return {
            "executed": True,
            "command": raw_cmd,
            "exit_code": 127,
            "passed": False,
            "elapsed_sec": elapsed,
            "stdout_tail": "",
            "stderr_tail": f"Failed to execute verification command: {exc}",
        }
    except subprocess.TimeoutExpired as exc:
        elapsed = round(time.monotonic() - t0, 3)
        return {
            "executed": True,
            "command": raw_cmd,
            "exit_code": 124,
            "passed": False,
            "elapsed_sec": elapsed,
            "stdout_tail": (exc.stdout.decode("utf-8", errors="replace") if isinstance(exc.stdout, bytes) else (exc.stdout or ""))[-1200:],
            "stderr_tail": f"TIMEOUT after {timeout_sec}s",
        }


def verify_iteration_receipt(
    receipts_dir: Path,
    contract: Dict[str, Any],
    snapshot_hash: str,
    *,
    require_pass: bool = True,
    expected_receipt_hash: str = "",
) -> Tuple[bool, List[str], Optional[Dict[str, Any]]]:
    """
    Validate tamper-evident per-iteration verification receipt proving Stage A
    (cleanroom-audit), Stage B (correctness), Stage C (surrounding features),
    Stage D (UI parity when has_ui=True), and Stage E (quality parity when configured)
    actually executed against this exact snapshot and frozen contract.
    """
    errors: List[str] = []
    if not snapshot_hash or not str(snapshot_hash).strip():
        return False, ["ITERATION_VERIFICATION_RECEIPT_MISSING: Empty snapshot_hash."], None
    rpath = receipts_dir / f"{snapshot_hash}.json"
    receipt = load_json(rpath, default=None)
    if not isinstance(receipt, dict):
        return (
            False,
            [
                f"ITERATION_VERIFICATION_RECEIPT_MISSING: No executed verification receipt found for snapshot "
                f"'{snapshot_hash[:16]}' at {rpath.name}. Run `dd_campaign.py verify-iteration --campaign-dir <dir> "
                f"--snapshot-hash {snapshot_hash} --worktree <worktree>` BEFORE logging a passing `record-eval`."
            ],
            None,
        )

    if str(receipt.get("snapshot_hash", "")) != str(snapshot_hash):
        errors.append("ITERATION_VERIFICATION_RECEIPT_INVALID: Receipt snapshot_hash mismatch.")
    computed = _compute_receipt_hash(receipt)
    stored = str(receipt.get("receipt_hash") or "")
    if not stored or stored != computed:
        errors.append("ITERATION_VERIFICATION_RECEIPT_TAMPERED: Receipt SHA-256 hash mismatch.")
    if expected_receipt_hash and stored != expected_receipt_hash:
        errors.append("ITERATION_VERIFICATION_RECEIPT_MISMATCH: Ledger verification_receipt_hash does not match receipt on disk.")

    expected_fp = _contract_gate_fingerprint(contract)
    if str(receipt.get("contract_fingerprint") or "") != expected_fp:
        errors.append(
            "ITERATION_VERIFICATION_RECEIPT_STALE: Receipt contract_fingerprint does not match current frozen contract.json."
        )

    stages = receipt.get("stages") or {}
    if not isinstance(stages, dict):
        errors.append("ITERATION_VERIFICATION_RECEIPT_INVALID: Missing stages object in receipt.")
        return False, errors, receipt

    def _check_stage(stage_key: str, label: str, required: bool) -> None:
        if not required:
            return
        st = stages.get(stage_key)
        if not isinstance(st, dict) or not st.get("executed"):
            errors.append(f"ITERATION_VERIFICATION_STAGE_NOT_EXECUTED: {label} was not executed in verify-iteration.")
        elif require_pass and not st.get("passed"):
            errors.append(f"ITERATION_VERIFICATION_STAGE_FAILED: {label} FAILED during verify-iteration (exit_code={st.get('exit_code')}).")

    has_ui = bool(contract.get("has_ui", False))
    require_lossless = not bool(contract.get("allow_quality_degradation", False))
    _check_stage("cleanroom_audit", "Stage A (cleanroom-audit)", True)
    _check_stage("correctness", "Stage B (correctness_cmd)", bool(str(contract.get("correctness_cmd") or "").strip()))
    _check_stage("surrounding_features", "Stage C (surrounding_check_cmd)", True)
    _check_stage("ui_parity", "Stage D (ui_check_cmd)", has_ui)
    _check_stage(
        "quality_parity",
        "Stage E (quality_check_cmd)",
        bool(require_lossless and str(contract.get("quality_check_cmd") or "").strip()),
    )
    if require_pass and not receipt.get("overall_pass"):
        errors.append("ITERATION_VERIFICATION_RECEIPT_FAILED: verify-iteration overall_pass is False.")

    return (len(errors) == 0), errors, receipt


def _canonical_rel_path(raw: str) -> str:
    s = str(raw or "").strip().replace("\\", "/")
    if not s:
        return ""
    s = s.lstrip("/")
    if not s:
        return "."
    return posixpath.normpath(s)


def _normcase_rel(path_str: str) -> str:
    """Apply os.path.normcase and fold case on macOS (case-insensitive APFS/HFS+ default)."""
    s = os.path.normcase(path_str).replace("\\", "/")
    if sys.platform == "darwin":
        return s.lower()
    return s


def match_allowlist(relpath: str, allowlist: Sequence[str]) -> bool:
    norm = _canonical_rel_path(relpath)
    if not norm:
        return False
    norm_ci = _normcase_rel(norm)
    for pattern in allowlist:
        p = _canonical_rel_path(pattern)
        if not p:
            continue
        if p == ".":
            if norm != ".." and not norm.startswith("../"):
                return True
            continue
        p_ci = _normcase_rel(p)
        if norm_ci == p_ci or norm_ci.startswith(p_ci + "/"):
            return True
        if fnmatch.fnmatchcase(norm_ci, p_ci):
            return True
        if p_ci.startswith("**/") and fnmatch.fnmatchcase(norm_ci, p_ci[3:]):
            return True
    return False


def _find_allowlist_benchmark_overlaps(
    locked_files: Dict[str, Any],
    allowlist: Sequence[str],
    repo_root: Optional[Path] = None,
) -> List[str]:
    overlaps: set[str] = set()
    root_res = repo_root.resolve() if (repo_root is not None and repo_root.is_dir()) else None
    for raw_rel in sorted(locked_files.keys()):
        canon_rel = _canonical_rel_path(raw_rel)
        if not canon_rel:
            continue
        if match_allowlist(canon_rel, allowlist):
            overlaps.add(canon_rel)
            continue
        if root_res is not None:
            locked_res = (root_res / canon_rel).resolve()
            locked_ci = _normcase_rel(str(locked_res))
            for pat in allowlist:
                pat_str = str(pat or "").strip()
                if not pat_str or any(ch in pat_str for ch in "*?["):
                    continue
                try:
                    pat_res = (root_res / pat_str).resolve()
                except OSError:
                    continue
                pat_ci = _normcase_rel(str(pat_res)).rstrip("/")
                if locked_ci == pat_ci or locked_ci.startswith(pat_ci + "/"):
                    overlaps.add(canon_rel)
                    break
    return sorted(overlaps)


def hash_allowlisted_files(repo_root: Path, allowlist: Sequence[str]) -> Tuple[str, List[str]]:
    """Compute deterministic SHA-256 over all files matching allowlist under repo_root."""
    matched: List[Path] = []
    for root, dirs, files in os.walk(repo_root):
        dirs[:] = sorted(
            d for d in dirs
            if d not in {".git", ".duodiscover", "__pycache__", "node_modules", ".venv", "venv"}
        )
        for fname in sorted(files):
            fpath = Path(root) / fname
            rel = fpath.relative_to(repo_root).as_posix()
            if match_allowlist(rel, allowlist):
                matched.append(fpath)
    matched.sort(key=lambda p: p.relative_to(repo_root).as_posix())
    h = hashlib.sha256()
    rels: List[str] = []
    for fpath in matched:
        rel = fpath.relative_to(repo_root).as_posix()
        rels.append(rel)
        h.update(rel.encode("utf-8"))
        h.update(b"\x00")
        h.update(fpath.read_bytes())
        h.update(b"\x00")
    return h.hexdigest(), rels


def compute_geomean(values: Sequence[float]) -> float:
    if not values:
        raise ValueError("Cannot compute geomean of empty sequence")
    if any(v <= 0.0 for v in values):
        raise ValueError("Geometric mean requires strictly positive values")
    return math.exp(sum(math.log(v) for v in values) / len(values))


def _entry_is_fully_valid(
    e: Dict[str, Any],
    require_ui: bool = False,
    require_lossless_quality: bool = True,
) -> bool:
    """True iff entry passed unit tests, surrounding features, UI parity, lossless output quality, and clean-room audit."""
    if not e.get("correctness_ok"):
        return False
    if e.get("func_parity_ok") is False:
        return False
    if require_ui and e.get("ui_parity_ok") is not True:
        return False
    if e.get("ui_parity_ok") is False:
        return False
    if require_lossless_quality and e.get("quality_parity_ok") is False:
        return False
    if e.get("audit_passed") is False:
        return False
    return e.get("true_score") is not None


# ---------------------------------------------------------------------------
# Phase 00A/00B Mandatory Deep Codebase Survey & External Research Validation
# + Phase 00C Discovery Catalog Validation (Benchmarkable-Only Filter)
# ---------------------------------------------------------------------------

VALID_DISCOVERY_CATEGORIES = {"codebase", "internal-resource", "external-provider"}
VALID_OPTIMIZATION_CRITERIA = ("performance", "efficiency", "cost")
VALID_OPTIMIZATION_CRITERIA_SET = set(VALID_OPTIMIZATION_CRITERIA)
VALID_CRITERIA_IMPACT_VALUES = {"improves", "neutral", "tradeoff"}
VALID_TRADEOFF_FAVORS = {"performance", "efficiency", "cost", "balanced"}
VALID_TRADEOFF_PRIORITIES = ("pareto-choose", "performance", "efficiency", "cost")
VALID_RESEARCH_SCOPES = {"entire-app", "task-area"}
VALID_RESEARCH_SOURCE_KINDS = {
    "official-docs",
    "paper",
    "engineering-blog",
    "benchmark",
    "release-notes",
    "hardware-guide",
    "spec",
    "repo-source",
}
MIN_RESEARCH_FINDINGS = 2
MIN_TOTAL_RESEARCH_QUERIES = 3
MIN_TOTAL_RESEARCH_SOURCES = 2


def _load_json_arg(raw: str) -> Any:
    """Parse inline JSON or read JSON from @/path/to/file.json."""
    text = raw.strip()
    if text.startswith("@") and len(text) > 1:
        fpath = Path(text[1:]).expanduser()
        return json.loads(fpath.read_text(encoding="utf-8"))
    return json.loads(text)


def validate_research_dossier(
    scope: str,
    survey: Dict[str, Any],
    findings: Sequence[Dict[str, Any]],
    rejected_ideas: Optional[Sequence[Dict[str, Any]]] = None,
) -> Tuple[bool, List[str], Dict[str, Any]]:
    """
    Machine-enforce Mandatory Phase 00A (Full Codebase/Scope Survey) and
    Phase 00B (Very Deep External Optimization Research) BEFORE the agent may
    present any candidate optimizations to the user.
    """
    errors: List[str] = []
    scope_clean = str(scope or "entire-app").strip()
    if scope_clean not in VALID_RESEARCH_SCOPES:
        errors.append(f"Invalid scope '{scope_clean}' (must be one of {sorted(VALID_RESEARCH_SCOPES)})")

    if not isinstance(survey, dict):
        return False, ["codebase_survey must be a JSON object."], {}

    files_scanned = int(survey.get("files_scanned_count", 0) or 0)
    if files_scanned < 1:
        errors.append("codebase_survey.files_scanned_count must be >= 1.")

    raw_subsystems = survey.get("subsystems_mapped") or []
    norm_subsystems: List[Dict[str, Any]] = []
    if not isinstance(raw_subsystems, list) or len(raw_subsystems) < 1:
        errors.append("codebase_survey.subsystems_mapped must list at least 1 mapped subsystem/module.")
    else:
        for idx, sub in enumerate(raw_subsystems):
            if not isinstance(sub, dict):
                errors.append(f"subsystems_mapped[{idx}] must be an object.")
                continue
            sname = str(sub.get("name", "")).strip()
            spaths = [str(p).strip() for p in (sub.get("paths") or []) if str(p).strip()]
            sstack = str(sub.get("stack", "")).strip()
            sbottlenecks = [str(b).strip() for b in (sub.get("bottlenecks_found") or []) if str(b).strip()]
            if not sname or not spaths:
                errors.append(f"subsystems_mapped[{idx}]: requires non-empty 'name' and 'paths'.")
                continue
            norm_subsystems.append({
                "name": sname,
                "paths": spaths,
                "stack": sstack,
                "bottlenecks_found": sbottlenecks,
            })

    deps_audited = [str(d).strip() for d in (survey.get("dependencies_audited") or []) if str(d).strip()]
    if len(deps_audited) < 1:
        errors.append("codebase_survey.dependencies_audited must list at least 1 audited runtime/framework/SDK dependency.")

    lenses_covered = [str(c).strip() for c in (survey.get("lenses_covered") or []) if str(c).strip()]
    invalid_lenses = [c for c in lenses_covered if c not in VALID_DISCOVERY_CATEGORIES]
    if invalid_lenses:
        errors.append(f"codebase_survey.lenses_covered contains invalid entries: {invalid_lenses}")
    if scope_clean == "entire-app":
        missing_lenses = sorted(VALID_DISCOVERY_CATEGORIES - set(lenses_covered))
        if missing_lenses:
            errors.append(
                f"Entire-app survey MUST explicitly inspect all 3 lenses; missing: {missing_lenses}. "
                "Include all 3 in lenses_covered and explain any empty lens in lens_notes."
            )
    elif len(lenses_covered) < 1:
        errors.append("codebase_survey.lenses_covered must include at least 1 lens.")

    survey_summary = str(survey.get("survey_summary", "")).strip()
    if len(survey_summary) < 40:
        errors.append("codebase_survey.survey_summary must be a substantive architectural summary (>= 40 characters).")

    raw_lens_notes = survey.get("lens_notes") or {}
    lens_notes = {
        str(k).strip(): str(v).strip()
        for k, v in (raw_lens_notes.items() if isinstance(raw_lens_notes, dict) else [])
        if str(k).strip() and str(v).strip()
    }

    if not isinstance(findings, list) or len(findings) < MIN_RESEARCH_FINDINGS:
        errors.append(
            f"research_findings must contain at least {MIN_RESEARCH_FINDINGS} deep research entries "
            "(covering algorithmic/architectural SOTA, platform/runtime/compiler capabilities, and/or provider patterns)."
        )

    norm_findings: List[Dict[str, Any]] = []
    seen_fids: set[str] = set()
    all_queries: set[str] = set()
    total_sources = 0

    for idx, rf in enumerate(findings if isinstance(findings, list) else []):
        if not isinstance(rf, dict):
            errors.append(f"research_findings[{idx}] must be an object.")
            continue
        fid = str(rf.get("id", "")).strip()
        if not fid:
            errors.append(f"research_findings[{idx}]: missing 'id'")
            continue
        if fid in seen_fids:
            errors.append(f"research_findings[{idx}]: duplicate finding id '{fid}'")
            continue
        seen_fids.add(fid)

        topic = str(rf.get("topic", "")).strip()
        cat = str(rf.get("category", "codebase")).strip()
        applies_to = [str(a).strip() for a in (rf.get("applies_to_items") or []) if str(a).strip()]
        queries = [str(q).strip() for q in (rf.get("queries_run") or []) if str(q).strip()]
        techniques = [str(t).strip() for t in (rf.get("key_techniques") or []) if str(t).strip()]
        expected_impact = str(rf.get("expected_impact", "")).strip()
        lossless_guarantees = str(rf.get("lossless_guarantees", "")).strip()
        pitfalls = str(rf.get("pitfalls_and_tradeoffs", "")).strip()

        if not topic:
            errors.append(f"Finding '{fid}': missing 'topic'")
        if cat not in VALID_DISCOVERY_CATEGORIES:
            errors.append(f"Finding '{fid}': invalid category '{cat}'")
        if not applies_to:
            errors.append(f"Finding '{fid}': requires non-empty 'applies_to_items' linking to target/subsystem IDs.")
        if not queries:
            errors.append(f"Finding '{fid}': requires non-empty 'queries_run' documenting searches/doc lookups performed.")
        if not techniques:
            errors.append(f"Finding '{fid}': requires non-empty 'key_techniques' listing concrete lossless techniques.")
        if not expected_impact:
            errors.append(f"Finding '{fid}': requires non-empty 'expected_impact' (roofline/headroom/empirical expectation).")
        if not lossless_guarantees:
            errors.append(f"Finding '{fid}': requires non-empty 'lossless_guarantees' explaining how output parity is preserved.")
        if not pitfalls:
            errors.append(f"Finding '{fid}': requires non-empty 'pitfalls_and_tradeoffs'.")

        for q in queries:
            all_queries.add(q.lower())

        raw_sources = rf.get("sources") or []
        norm_sources: List[Dict[str, str]] = []
        if not isinstance(raw_sources, list) or len(raw_sources) < 1:
            errors.append(f"Finding '{fid}': requires at least 1 cited source in 'sources' with 'title' and 'url'.")
        else:
            for sidx, src in enumerate(raw_sources):
                if not isinstance(src, dict):
                    errors.append(f"Finding '{fid}' source[{sidx}] must be an object.")
                    continue
                stitle = str(src.get("title", "")).strip()
                surl = str(src.get("url", "")).strip()
                skind = str(src.get("kind", "official-docs")).strip()
                if skind not in VALID_RESEARCH_SOURCE_KINDS:
                    skind = "official-docs"
                if not stitle or not surl:
                    errors.append(f"Finding '{fid}' source[{sidx}]: requires non-empty 'title' and 'url'.")
                    continue
                if not (
                    surl.startswith("https://")
                    or surl.startswith("http://")
                    or surl.startswith("arxiv:")
                    or surl.startswith("doc:")
                ):
                    errors.append(
                        f"Finding '{fid}' source[{sidx}]: 'url' must start with https://, http://, arxiv:, or doc: (got '{surl}')."
                    )
                    continue
                norm_sources.append({"title": stitle, "url": surl, "kind": skind})
                total_sources += 1

        norm_findings.append({
            "id": fid,
            "topic": topic,
            "category": cat,
            "applies_to_items": applies_to,
            "queries_run": queries,
            "sources": norm_sources,
            "key_techniques": techniques,
            "expected_impact": expected_impact,
            "lossless_guarantees": lossless_guarantees,
            "pitfalls_and_tradeoffs": pitfalls,
        })

    if len(all_queries) < MIN_TOTAL_RESEARCH_QUERIES:
        errors.append(
            f"Deep research requires at least {MIN_TOTAL_RESEARCH_QUERIES} distinct research queries across findings "
            f"(found {len(all_queries)})."
        )
    if total_sources < MIN_TOTAL_RESEARCH_SOURCES:
        errors.append(
            f"Deep research requires at least {MIN_TOTAL_RESEARCH_SOURCES} cited authoritative sources across findings "
            f"(found {total_sources})."
        )

    norm_rejected: List[Dict[str, str]] = []
    if rejected_ideas:
        for idx, rej in enumerate(rejected_ideas):
            if not isinstance(rej, dict):
                errors.append(f"rejected_ideas[{idx}] must be an object.")
                continue
            idea = str(rej.get("idea", "")).strip()
            reason = str(rej.get("reason_rejected", "")).strip()
            if idea and reason:
                norm_rejected.append({"idea": idea, "reason_rejected": reason})

    dossier = {
        "captured_at": utc_now(),
        "scope": scope_clean,
        "codebase_survey": {
            "files_scanned_count": files_scanned,
            "subsystems_mapped": norm_subsystems,
            "dependencies_audited": deps_audited,
            "lenses_covered": lenses_covered,
            "lens_notes": lens_notes,
            "survey_summary": survey_summary,
        },
        "research_findings": norm_findings,
        "rejected_ideas": norm_rejected,
        "stats": {
            "files_scanned_count": files_scanned,
            "subsystems_count": len(norm_subsystems),
            "dependencies_count": len(deps_audited),
            "findings_count": len(norm_findings),
            "distinct_queries_count": len(all_queries),
            "sources_count": total_sources,
            "rejected_ideas_count": len(norm_rejected),
        },
    }
    return (len(errors) == 0), errors, dossier


def _validate_criteria_impacts(
    raw_impacts: Any,
    context: str,
) -> Tuple[List[str], Dict[str, str]]:
    """Validate optional criteria_impacts mapping performance|efficiency|cost -> improves|neutral|tradeoff."""
    errors: List[str] = []
    norm: Dict[str, str] = {}
    if not isinstance(raw_impacts, dict):
        return [
            f"{context}: criteria_impacts must be a JSON object mapping "
            f"{sorted(VALID_OPTIMIZATION_CRITERIA_SET)} to {sorted(VALID_CRITERIA_IMPACT_VALUES)}."
        ], {}
    for k, v in raw_impacts.items():
        if not isinstance(k, str) or not k.strip():
            errors.append(
                f"{context}: criteria_impacts contains invalid key {k!r} "
                f"(must be one of {sorted(VALID_OPTIMIZATION_CRITERIA_SET)})."
            )
            continue
        k_norm = k.strip().lower()
        if k_norm not in VALID_OPTIMIZATION_CRITERIA_SET:
            errors.append(
                f"{context}: criteria_impacts has invalid key '{k}' "
                f"(must be one of {sorted(VALID_OPTIMIZATION_CRITERIA_SET)})."
            )
            continue
        if not isinstance(v, str) or v.strip().lower() not in VALID_CRITERIA_IMPACT_VALUES:
            errors.append(
                f"{context}: criteria_impacts['{k}'] has invalid value {v!r} "
                f"(must be one of {sorted(VALID_CRITERIA_IMPACT_VALUES)})."
            )
            continue
        norm[k_norm] = v.strip().lower()
    return errors, norm


def _validate_tradeoff_options(
    raw_options: Any,
    context: str,
) -> Tuple[List[str], List[Dict[str, Any]]]:
    """Validate optional tradeoff_options list of oppositional choices on a discovery item."""
    errors: List[str] = []
    norm_options: List[Dict[str, Any]] = []
    if not isinstance(raw_options, list):
        return [f"{context}: tradeoff_options must be a list of option objects."], []
    seen_opt_ids: set[str] = set()
    for opt_idx, opt in enumerate(raw_options):
        if not isinstance(opt, dict):
            errors.append(f"{context}: tradeoff_options[{opt_idx}] must be an object.")
            continue
        raw_id = opt.get("id")
        raw_label = opt.get("label")
        raw_favors = opt.get("favors")
        raw_gains = opt.get("gains")
        raw_tradeoff = opt.get("tradeoff")

        opt_id = raw_id.strip() if isinstance(raw_id, str) else ""
        opt_label = raw_label.strip() if isinstance(raw_label, str) else ""
        opt_favors = raw_favors.strip().lower() if isinstance(raw_favors, str) else ""
        opt_gains = raw_gains.strip() if isinstance(raw_gains, str) else ""
        opt_tradeoff = raw_tradeoff.strip() if isinstance(raw_tradeoff, str) else ""

        if not opt_id:
            errors.append(f"{context}: tradeoff_options[{opt_idx}] missing non-empty string 'id'.")
        elif opt_id in seen_opt_ids:
            errors.append(f"{context}: tradeoff_options[{opt_idx}] duplicate option id '{opt_id}'.")
        else:
            seen_opt_ids.add(opt_id)

        if not opt_label:
            errors.append(f"{context}: tradeoff_options[{opt_idx}] missing non-empty string 'label'.")
        if opt_favors not in VALID_TRADEOFF_FAVORS:
            errors.append(
                f"{context}: tradeoff_options[{opt_idx}] invalid favors {raw_favors!r} "
                f"(must be one of {sorted(VALID_TRADEOFF_FAVORS)})."
            )
        if not opt_gains:
            errors.append(f"{context}: tradeoff_options[{opt_idx}] missing non-empty string 'gains'.")
        if not opt_tradeoff:
            errors.append(f"{context}: tradeoff_options[{opt_idx}] missing non-empty string 'tradeoff'.")

        norm_opt: Dict[str, Any] = {
            "id": opt_id,
            "label": opt_label,
            "favors": opt_favors,
            "gains": opt_gains,
            "tradeoff": opt_tradeoff,
        }
        if opt.get("recommended") is not None:
            norm_opt["recommended"] = bool(opt.get("recommended"))
        if isinstance(opt.get("notes"), str) and opt["notes"].strip():
            norm_opt["notes"] = opt["notes"].strip()
        norm_options.append(norm_opt)
    return errors, norm_options


def parse_optimization_goals(raw_goals: str) -> Tuple[bool, List[str], Dict[str, bool]]:
    """Parse --goals from CSV ('performance,cost'), JSON array, JSON object, or @file.json."""
    text = str(raw_goals or "").strip()
    if not text:
        return False, ["At least one optimization goal must be selected (performance, efficiency, cost)."], {}

    goals_map: Dict[str, bool] = {k: False for k in VALID_OPTIMIZATION_CRITERIA}
    errors: List[str] = []

    if text.startswith("@") or text.startswith("{") or text.startswith("["):
        try:
            parsed = _load_json_arg(text)
        except Exception as exc:
            return False, [f"Invalid JSON for --goals: {exc}"], {}
        if isinstance(parsed, dict):
            for k, v in parsed.items():
                if not isinstance(k, str) or k.strip().lower() not in VALID_OPTIMIZATION_CRITERIA_SET:
                    errors.append(
                        f"Invalid goal key {k!r} (must be one of {list(VALID_OPTIMIZATION_CRITERIA)})."
                    )
                    continue
                if not isinstance(v, bool):
                    errors.append(f"Goal '{k}' must be a boolean true/false (got {v!r}).")
                    continue
                goals_map[k.strip().lower()] = v
        elif isinstance(parsed, list):
            for idx, item in enumerate(parsed):
                if not isinstance(item, str) or item.strip().lower() not in VALID_OPTIMIZATION_CRITERIA_SET:
                    errors.append(
                        f"Invalid goal entry at index {idx}: {item!r} "
                        f"(must be one of {list(VALID_OPTIMIZATION_CRITERIA)})."
                    )
                    continue
                goals_map[item.strip().lower()] = True
        else:
            errors.append("--goals JSON must be an object or array of goal names.")
    else:
        tokens = [tok.strip().lower() for tok in text.split(",") if tok.strip()]
        if not tokens:
            errors.append("At least one optimization goal must be selected (performance, efficiency, cost).")
        for tok in tokens:
            if tok not in VALID_OPTIMIZATION_CRITERIA_SET:
                errors.append(
                    f"Invalid goal '{tok}' (must be one of {list(VALID_OPTIMIZATION_CRITERIA)})."
                )
            else:
                goals_map[tok] = True

    if not errors and not any(goals_map.values()):
        errors.append("At least one optimization goal must be enabled (performance, efficiency, cost).")

    return (len(errors) == 0), errors, goals_map


def validate_discovery_items(
    items: Sequence[Dict[str, Any]],
    valid_research_ids: Optional[Sequence[str]] = None,
) -> Tuple[bool, List[str], List[Dict[str, Any]]]:
    """
    Enforce that every optimization opportunity shown to the user is:
      1. Categorized as codebase, internal-resource, or external-provider
      2. Objectively benchmarkable (has benchmark_metric, benchmark_unit, benchmark_summary)
      3. Backed by Phase 00B deep external research (researched_mechanisms + research_refs)
      4. Explicitly tagged with output-quality risk (may_affect_output_quality)
         and defaults to LOSSLESS_REQUIRED (never degrades quality without explicit opt-in)
    """
    errors: List[str] = []
    normalized: List[Dict[str, Any]] = []
    seen_ids: set[str] = set()
    valid_rids = set(valid_research_ids) if valid_research_ids is not None else None

    if not items:
        return False, ["Discovery catalog must contain at least one benchmarkable optimization item."], []

    for idx, raw in enumerate(items):
        item_id = str(raw.get("id", "")).strip()
        if not item_id:
            errors.append(f"Item {idx}: missing 'id'")
            continue
        if item_id in seen_ids:
            errors.append(f"Item {idx}: duplicate id '{item_id}'")
            continue
        seen_ids.add(item_id)

        cat = str(raw.get("category", "codebase")).strip()
        if cat not in VALID_DISCOVERY_CATEGORIES:
            errors.append(f"Item '{item_id}': invalid category '{cat}' (must be one of {sorted(VALID_DISCOVERY_CATEGORIES)})")

        if raw.get("benchmarkable") is False:
            errors.append(f"Item '{item_id}': non-benchmarkable items must NEVER be listed to the user.")

        title = str(raw.get("title", "")).strip()
        metric = str(raw.get("benchmark_metric", "")).strip()
        unit = str(raw.get("benchmark_unit", "")).strip()
        summary = str(raw.get("benchmark_summary", "")).strip()
        direction = str(raw.get("direction", "maximize")).strip()

        if not title:
            errors.append(f"Item '{item_id}': missing 'title'")
        if not metric or not unit or not summary:
            errors.append(
                f"Item '{item_id}': must define non-empty 'benchmark_metric', 'benchmark_unit', "
                "and 'benchmark_summary' (brief explanation of what will be benchmarked)."
            )
        if direction not in ("maximize", "minimize"):
            errors.append(f"Item '{item_id}': direction must be 'maximize' or 'minimize'")

        researched_mechanisms = [
            str(m).strip() for m in (raw.get("researched_mechanisms") or []) if str(m).strip()
        ]
        research_refs = [
            str(r).strip() for r in (raw.get("research_refs") or []) if str(r).strip()
        ]
        if not researched_mechanisms:
            errors.append(
                f"Item '{item_id}': missing 'researched_mechanisms' (must list >= 1 concrete lossless "
                "optimization technique discovered during Phase 00B deep research)."
            )
        if not research_refs:
            errors.append(
                f"Item '{item_id}': missing 'research_refs' (must reference >= 1 finding ID from record-research)."
            )
        elif valid_rids is not None:
            unknown_refs = [r for r in research_refs if r not in valid_rids]
            if unknown_refs:
                errors.append(
                    f"Item '{item_id}': research_refs cites unknown finding ID(s) not in research_dossier.json: {unknown_refs}"
                )

        est_hours = float(raw.get("estimated_hours", 2.0))
        may_affect_quality = bool(raw.get("may_affect_output_quality", False))
        files_involved = [str(f).strip() for f in (raw.get("files_involved") or []) if str(f).strip()]

        has_criteria_impacts = "criteria_impacts" in raw and raw["criteria_impacts"] is not None
        norm_criteria_impacts: Dict[str, str] = {}
        if has_criteria_impacts:
            ci_errs, norm_criteria_impacts = _validate_criteria_impacts(
                raw["criteria_impacts"], context=f"Item '{item_id}'"
            )
            errors.extend(ci_errs)

        has_tradeoff_options = "tradeoff_options" in raw and raw["tradeoff_options"] is not None
        norm_tradeoff_options: List[Dict[str, Any]] = []
        if has_tradeoff_options:
            to_errs, norm_tradeoff_options = _validate_tradeoff_options(
                raw["tradeoff_options"], context=f"Item '{item_id}'"
            )
            errors.extend(to_errs)

        norm_tradeoff_summary: Optional[str] = None
        if "tradeoff_summary" in raw and raw["tradeoff_summary"] is not None:
            if not isinstance(raw["tradeoff_summary"], str):
                errors.append(f"Item '{item_id}': tradeoff_summary must be a string.")
            else:
                ts = raw["tradeoff_summary"].strip()
                if ts:
                    norm_tradeoff_summary = ts

        norm_item: Dict[str, Any] = {
            "id": item_id,
            "category": cat,
            "title": title,
            "benchmark_metric": metric,
            "benchmark_unit": unit,
            "direction": direction,
            "benchmark_summary": summary,
            "researched_mechanisms": researched_mechanisms,
            "research_refs": research_refs,
            "files_involved": files_involved,
            "estimated_hours": round(est_hours, 2),
            "cost_or_resource_driver": str(raw.get("cost_or_resource_driver", "")).strip(),
            "may_affect_output_quality": may_affect_quality,
            "quality_policy": "LOSSLESS_REQUIRED_BY_DEFAULT",
            "allowlist_hint": raw.get("allowlist_hint", []),
        }
        if has_criteria_impacts:
            norm_item["criteria_impacts"] = norm_criteria_impacts
        if has_tradeoff_options:
            norm_item["tradeoff_options"] = norm_tradeoff_options
        if norm_tradeoff_summary is not None:
            norm_item["tradeoff_summary"] = norm_tradeoff_summary
        normalized.append(norm_item)

    return (len(errors) == 0), errors, normalized


# ---------------------------------------------------------------------------
# Core DuoDiscover statistical math (Appendix A.1 & §3)
# ---------------------------------------------------------------------------

def estimate_noise_floor(
    ledger: Sequence[Dict[str, Any]],
    scale_mode: str = "ratio",
    confidence: float = 0.95,
) -> Dict[str, Any]:
    """
    Estimate relative (ratio mode) or absolute (additive mode) evaluation noise
    sigma_hat from repeated clean-room evaluations of identical content-hashed
    snapshots (arXiv:2610.17184 Appendix A.1).
    """
    by_snap: Dict[str, List[float]] = defaultdict(list)
    for e in ledger:
        if e.get("correctness_ok") and e.get("true_score") is not None:
            score = float(e["true_score"])
            if scale_mode == "ratio" and score <= 0.0:
                continue
            by_snap[e["snapshot_hash"]].append(score)

    ssr = 0.0
    df = 0
    repeated_snaps = 0
    for snap, scores in by_snap.items():
        if len(scores) >= 2:
            repeated_snaps += 1
            vals = [math.log(s) for s in scores] if scale_mode == "ratio" else list(scores)
            mean_v = sum(vals) / len(vals)
            ssr += sum((v - mean_v) ** 2 for v in vals)
            df += len(vals) - 1

    if df == 0:
        return {
            "measured": False,
            "scale_mode": scale_mode,
            "sigma_hat": None,
            "sample_sigma": None,
            "df": 0,
            "repeated_snapshots": 0,
            "min_separation_fraction": 0.01,
            "effective_pair_threshold": None,
            "low_df_warning": None,
        }

    sample_sigma = math.sqrt(ssr / df)
    chi2_lo = chi2_quantile(1.0 - confidence, df)
    sigma_hat = math.sqrt(ssr / chi2_lo) if ssr > 0.0 else 0.0
    eff_threshold = max(2.0 * sigma_hat, 0.01) if scale_mode == "ratio" else 2.0 * sigma_hat
    low_df_warning = None
    if df < 3:
        ucb_mult = math.sqrt(df / chi2_lo) if chi2_lo > 0.0 else 0.0
        low_df_warning = (
            f"Only df={df} baseline degree(s) of freedom ({ucb_mult:.2f}x chi-squared UCB inflation). "
            "Run >= 4 baseline repeats when each eval takes < 30s so sigma_hat does not mask real gains."
        )

    return {
        "measured": True,
        "scale_mode": scale_mode,
        "sigma_hat": sigma_hat,
        "sample_sigma": sample_sigma,
        "df": df,
        "repeated_snapshots": repeated_snaps,
        "min_separation_fraction": 0.01,
        "effective_pair_threshold": eff_threshold,
        "low_df_warning": low_df_warning,
    }


def _pair_is_resolved(
    fi: float,
    fj: float,
    noise_info: Dict[str, Any],
    additive_floor: float,
) -> bool:
    diff = abs(fi - fj)
    if noise_info["scale_mode"] == "ratio":
        fbar = 0.5 * (fi + fj)
        thresh = max(2.0 * float(noise_info["sigma_hat"]), 0.01) * fbar
        return diff > thresh
    else:
        thresh = max(2.0 * float(noise_info["sigma_hat"]), additive_floor)
        return diff > thresh


def _restricted_tau(
    f_vals: Sequence[float],
    g_vals: Sequence[float],
    resolved_pairs: Sequence[Tuple[int, int]],
) -> Tuple[Optional[float], int, int, int]:
    """Compute restricted Kendall's tau over resolved_pairs, excluding g ties."""
    nc = 0
    nd = 0
    ties_g = 0
    for i, j in resolved_pairs:
        dg = g_vals[i] - g_vals[j]
        if dg == 0.0:
            ties_g += 1
            continue
        df = f_vals[i] - f_vals[j]
        if (df > 0.0 and dg > 0.0) or (df < 0.0 and dg < 0.0):
            nc += 1
        else:
            nd += 1
    denom = nc + nd
    if denom == 0:
        return None, nc, nd, ties_g
    return (nc - nd) / denom, nc, nd, ties_g


def run_fidelity_test(
    ledger: Sequence[Dict[str, Any]],
    yardstick_evals: Sequence[Dict[str, Any]],
    yardstick_id: str,
    scale_mode: str = "ratio",
    tau_min: float = 0.5,
    alpha: float = 0.05,
    min_states: int = 6,
    mc_perms: int = 10000,
    seed: int = 42,
) -> Dict[str, Any]:
    """
    Exact statistical fidelity test (arXiv:2610.17184 Appendix A.1 Eq. 1),
    extended with Surrounding-Functionality, UI Parity & Lossless Output-Quality
    False-Pass Detection.
    """
    noise = estimate_noise_floor(ledger, scale_mode=scale_mode)

    true_valid: Dict[str, List[float]] = defaultdict(list)
    true_failed_unit: set[str] = set()
    true_failed_regression: set[str] = set()
    true_failed_quality: set[str] = set()

    for e in ledger:
        snap = e["snapshot_hash"]
        if _entry_is_fully_valid(e):
            true_valid[snap].append(float(e["true_score"]))
        else:
            if e.get("quality_parity_ok") is False:
                true_failed_quality.add(snap)
            elif e.get("func_parity_ok") is False or e.get("ui_parity_ok") is False:
                true_failed_regression.add(snap)
            elif e.get("correctness_ok") is False:
                true_failed_unit.add(snap)

    y_by_snap: Dict[str, Dict[str, Any]] = {}
    for ye in yardstick_evals:
        if ye.get("yardstick_id") == yardstick_id:
            y_by_snap[ye["snapshot_hash"]] = ye

    false_pass_unit: List[str] = []
    false_pass_regression: List[str] = []
    false_pass_quality: List[str] = []
    for snap, ye in y_by_snap.items():
        if ye.get("correctness_ok", True):
            if snap in true_failed_quality:
                false_pass_quality.append(snap)
            elif snap in true_failed_regression:
                false_pass_regression.append(snap)
            elif snap in true_failed_unit and snap not in true_valid:
                false_pass_unit.append(snap)

    paired_snaps: List[Tuple[str, float, float]] = []
    for snap, ye in sorted(y_by_snap.items()):
        if (
            snap in true_valid
            and snap not in true_failed_regression
            and snap not in true_failed_quality
            and ye.get("correctness_ok", True)
            and ye.get("yardstick_score") is not None
        ):
            f_med = statistics.median(true_valid[snap])
            g_val = float(ye["yardstick_score"])
            paired_snaps.append((snap, f_med, g_val))

    base_result: Dict[str, Any] = {
        "yardstick_id": yardstick_id,
        "noise": noise,
        "paired_states_total": len(paired_snaps),
        "false_pass_unit_snapshots": false_pass_unit,
        "false_pass_regression_snapshots": false_pass_regression,
        "false_pass_quality_snapshots": false_pass_quality,
        "tau_min": tau_min,
        "alpha": alpha,
        "min_states": min_states,
    }

    if false_pass_quality:
        base_result.update({
            "verdict": "INVALIDATED",
            "reason": "OUTPUT_QUALITY_DEGRADATION_VIOLATION",
            "tau": None,
            "p_pos": None,
            "p_neg": None,
            "resolved_states": 0,
            "resolved_pairs": 0,
            "action": (
                f"Yardstick passed {len(false_pass_quality)} snapshot(s) that DEGRADED output quality "
                "(strictly forbidden without explicit user approval). Rebuild yardstick with a lossless output-quality parity check."
            ),
        })
        return base_result

    if false_pass_regression:
        base_result.update({
            "verdict": "INVALIDATED",
            "reason": "SURROUNDING_OR_UI_REGRESSION_VIOLATION",
            "tau": None,
            "p_pos": None,
            "p_neg": None,
            "resolved_states": 0,
            "resolved_pairs": 0,
            "action": (
                f"Yardstick passed {len(false_pass_regression)} snapshot(s) that BROKE surrounding functionality or UI parity. "
                "Rebuild yardstick in place to include a fast adjacent-feature / UI smoke check before climbing further."
            ),
        })
        return base_result

    if false_pass_unit:
        base_result.update({
            "verdict": "INVALIDATED",
            "reason": "CORRECTNESS_VIOLATION",
            "tau": None,
            "p_pos": None,
            "p_neg": None,
            "resolved_states": 0,
            "resolved_pairs": 0,
            "action": (
                f"Yardstick passed {len(false_pass_unit)} snapshot(s) that FAILED the real unit/correctness test suite. "
                "Rebuild yardstick in place with a stricter correctness gate; do not spend more true evals on this yardstick."
            ),
        })
        return base_result

    if not noise["measured"]:
        base_result.update({
            "verdict": "UNTESTED",
            "reason": "NOISE_UNMEASURED",
            "tau": None,
            "p_pos": None,
            "p_neg": None,
            "resolved_states": 0,
            "resolved_pairs": 0,
            "action": (
                "Noise floor sigma_hat is unmeasured. Run at least 2 clean-room true evaluations "
                "on the untouched baseline (or any identical snapshot) before validating yardsticks."
            ),
        })
        return base_result

    f_vals = [x[1] for x in paired_snaps]
    g_vals = [x[2] for x in paired_snaps]
    n = len(paired_snaps)

    additive_floor = 0.01
    if scale_mode != "ratio" and f_vals:
        span = max(f_vals) - min(f_vals)
        scale_ref = max(abs(f_vals[0]), span, 1.0)
        additive_floor = 0.01 * scale_ref

    resolved_pairs: List[Tuple[int, int]] = []
    resolved_nodes: set[int] = set()
    for i in range(n):
        for j in range(i + 1, n):
            if _pair_is_resolved(f_vals[i], f_vals[j], noise, additive_floor):
                resolved_pairs.append((i, j))
                resolved_nodes.add(i)
                resolved_nodes.add(j)

    tau_obs, nc, nd, ties_g = _restricted_tau(f_vals, g_vals, resolved_pairs)
    n_resolved_states = len(resolved_nodes)

    top1_inverted = False
    if n >= 2 and resolved_pairs:
        best_g_idx = max(range(n), key=lambda k: g_vals[k])
        best_f_idx = max(range(n), key=lambda k: f_vals[k])
        if best_g_idx != best_f_idx and _pair_is_resolved(
            f_vals[best_f_idx], f_vals[best_g_idx], noise, additive_floor
        ):
            top1_inverted = True

    if tau_obs is None or n_resolved_states < min_states:
        p_pos = None
        p_neg = None
        perm_mode = "none"
        if tau_obs is not None and n >= 4:
            p_pos, p_neg, perm_mode = _permutation_pvalues(f_vals, g_vals, resolved_pairs, tau_obs, mc_perms, seed)
            if p_neg is not None and p_neg <= alpha and tau_obs < 0.0:
                base_result.update({
                    "verdict": "INVALIDATED_SWITCH_KIND",
                    "reason": "SIGNIFICANTLY_NEGATIVE_TAU",
                    "tau": round(tau_obs, 6),
                    "p_pos": round(p_pos, 6),
                    "p_neg": round(p_neg, 6),
                    "perm_mode": perm_mode,
                    "resolved_states": n_resolved_states,
                    "resolved_pairs": len(resolved_pairs),
                    "concordant": nc,
                    "discordant": nd,
                    "yardstick_ties": ties_g,
                    "top1_inverted": top1_inverted,
                    "action": (
                        f"Significantly negative rank correlation (tau={tau_obs:.3f}, p_neg={p_neg:.4f} <= {alpha}). "
                        "Switch immediately to a different yardstick kind (e.g. reduced inputs <-> profiling harness <-> filtered tests)."
                    ),
                })
                return base_result

        needed = max(0, min_states - n_resolved_states)
        base_result.update({
            "verdict": "UNTESTED",
            "reason": "INSUFFICIENT_RESOLVED_STATES",
            "tau": None if tau_obs is None else round(tau_obs, 6),
            "p_pos": None if p_pos is None else round(p_pos, 6),
            "p_neg": None if p_neg is None else round(p_neg, 6),
            "perm_mode": perm_mode,
            "resolved_states": n_resolved_states,
            "resolved_pairs": len(resolved_pairs),
            "concordant": nc,
            "discordant": nd,
            "yardstick_ties": ties_g,
            "top1_inverted": top1_inverted,
            "action": (
                f"Need {needed} more distinct confirmed state(s) separated beyond noise floor "
                f"(currently {n_resolved_states}/{min_states} resolved states). Continue hill-climbing and submit distinct milestones."
            ),
        })
        return base_result

    p_pos, p_neg, perm_mode = _permutation_pvalues(f_vals, g_vals, resolved_pairs, tau_obs, mc_perms, seed)

    if p_neg <= alpha and tau_obs < 0.0:
        verdict = "INVALIDATED_SWITCH_KIND"
        reason = "SIGNIFICANTLY_NEGATIVE_TAU"
        action = (
            f"Significantly negative correlation (tau={tau_obs:.3f}, p_neg={p_neg:.4f}). "
            "Halt true evals for this yardstick and switch immediately to a DIFFERENT yardstick kind."
        )
    elif tau_obs >= tau_min and p_pos <= alpha:
        verdict = "VALIDATED"
        reason = "PASSED_FIDELITY_BAR"
        action = (
            f"Yardstick validated (tau={tau_obs:.3f} >= {tau_min}, p_pos={p_pos:.4f} <= {alpha}). "
            "Trust for fast inner-loop climbing; re-test automatically after every subsequent true evaluation."
        )
        if top1_inverted:
            action += " WARNING: top-1 candidate is inverted relative to best true score; consider summoning On-Demand Critic."
    else:
        verdict = "INVALIDATED"
        reason = "RANK_DRIFT_OR_LOW_CORRELATION"
        action = (
            f"Yardstick failed fidelity test (tau={tau_obs:.3f}, p_pos={p_pos:.4f}, required tau>={tau_min} & p<={alpha}). "
            "Stop spending true evals on this yardstick; rebuild yardstick in place (preserving branch & lessons) or switch target."
        )

    base_result.update({
        "verdict": verdict,
        "reason": reason,
        "tau": round(tau_obs, 6),
        "p_pos": round(p_pos, 6),
        "p_neg": round(p_neg, 6),
        "perm_mode": perm_mode,
        "resolved_states": n_resolved_states,
        "resolved_pairs": len(resolved_pairs),
        "concordant": nc,
        "discordant": nd,
        "yardstick_ties": ties_g,
        "top1_inverted": top1_inverted,
        "action": action,
    })
    return base_result


def _permutation_pvalues(
    f_vals: Sequence[float],
    g_vals: Sequence[float],
    resolved_pairs: Sequence[Tuple[int, int]],
    tau_obs: float,
    mc_perms: int,
    seed: int,
) -> Tuple[float, float, str]:
    """One-sided permutation p-values in both directions (exact for n <= 8, MC for n > 8)."""
    n = len(f_vals)
    eps = 1e-12
    if n <= 8:
        ge = 0
        le = 0
        valid_perms = 0
        for perm in itertools.permutations(g_vals):
            t, _, _, _ = _restricted_tau(f_vals, perm, resolved_pairs)
            if t is None:
                continue
            valid_perms += 1
            if t >= tau_obs - eps:
                ge += 1
            if t <= tau_obs + eps:
                le += 1
        if valid_perms == 0:
            return 1.0, 1.0, "exact"
        return ge / valid_perms, le / valid_perms, f"exact({valid_perms})"
    else:
        rng = random.Random(seed)
        buf = list(g_vals)
        ge = 0
        le = 0
        valid_perms = 0
        for _ in range(mc_perms):
            rng.shuffle(buf)
            t, _, _, _ = _restricted_tau(f_vals, buf, resolved_pairs)
            if t is None:
                continue
            valid_perms += 1
            if t >= tau_obs - eps:
                ge += 1
            if t <= tau_obs + eps:
                le += 1
        return (ge + 1) / (valid_perms + 1), (le + 1) / (valid_perms + 1), f"mc({valid_perms})"


# ---------------------------------------------------------------------------
# Student-t Lower Confidence Bound (LCB) candidate selection (§3)
# ---------------------------------------------------------------------------

def select_best_lcb(
    ledger: Sequence[Dict[str, Any]],
    scale_mode: str = "ratio",
    confidence: float = 0.95,
    require_ui: bool = False,
    require_lossless_quality: bool = True,
) -> Dict[str, Any]:
    """
    Select the final candidate by Student-t Lower Confidence Bound (LCB) and
    report the median of its clean-room re-evaluations (arXiv:2610.17184 §3).

    HARD ZERO-REGRESSION & LOSSLESS-QUALITY INVARIANT:
    Any snapshot that EVER failed unit tests, surrounding functionality parity
    (I_func), UI parity (I_UI), lossless output quality (I_qual), or clean-room
    anti-gaming audit is PERMANENTLY disqualified (⊥) and can NEVER win.
    """
    noise = estimate_noise_floor(ledger, scale_mode=scale_mode, confidence=confidence)
    by_snap: Dict[str, List[float]] = defaultdict(list)
    by_snap_raw: Dict[str, List[float]] = defaultdict(list)
    failed_snaps: set[str] = set()
    regression_snaps: set[str] = set()
    quality_disqualified_snaps: set[str] = set()
    snap_meta: Dict[str, Dict[str, Any]] = {}

    for e in ledger:
        snap = e["snapshot_hash"]
        if not _entry_is_fully_valid(
            e, require_ui=require_ui, require_lossless_quality=require_lossless_quality
        ):
            failed_snaps.add(snap)
            if e.get("quality_parity_ok") is False:
                quality_disqualified_snaps.add(snap)
            if e.get("func_parity_ok") is False or e.get("ui_parity_ok") is False:
                regression_snaps.add(snap)
            continue
        by_snap[snap].append(float(e["true_score"]))
        if e.get("raw_score") is not None:
            by_snap_raw[snap].append(float(e["raw_score"]))
        snap_meta[snap] = {
            "target_id": e.get("target_id"),
            "actor": e.get("actor"),
            "func_parity_ok": e.get("func_parity_ok"),
            "ui_parity_ok": e.get("ui_parity_ok"),
            "quality_parity_ok": e.get("quality_parity_ok"),
            "audit_passed": e.get("audit_passed"),
            "verification_receipt_hash": e.get("verification_receipt_hash", ""),
            "notes": e.get("notes", ""),
            "last_seq": e.get("seq"),
        }

    candidates: List[Dict[str, Any]] = []
    for snap, scores in by_snap.items():
        if snap in failed_snaps:
            continue
        k = len(scores)
        med = statistics.median(scores)
        if scale_mode == "ratio" and all(s > 0.0 for s in scores):
            vals = [math.log(s) for s in scores]
            mean_v = sum(vals) / k
            if k >= 2:
                s_v = statistics.stdev(vals)
                df = k - 1
            elif noise["measured"] and noise["sigma_hat"] is not None:
                s_v = max(float(noise["sigma_hat"]), 0.005) * 1.5
                df = max(1, int(noise["df"]))
            else:
                s_v = 0.05
                df = 1
            t_crit = student_t_quantile(confidence, df)
            lcb_log = mean_v - t_crit * (s_v / math.sqrt(k))
            lcb = math.exp(lcb_log)
        else:
            mean_v = sum(scores) / k
            if k >= 2:
                s_v = statistics.stdev(scores)
                df = k - 1
            elif noise["measured"] and noise["sigma_hat"] is not None:
                s_v = float(noise["sigma_hat"]) * 1.5
                df = max(1, int(noise["df"]))
            else:
                s_v = 0.05 * max(abs(mean_v), 1.0)
                df = 1
            t_crit = student_t_quantile(confidence, df)
            lcb = mean_v - t_crit * (s_v / math.sqrt(k))

        raws = by_snap_raw.get(snap, [])
        candidates.append({
            "snapshot_hash": snap,
            "n_evals": k,
            "median_score": round(med, 6),
            "median_raw_score": round(statistics.median(raws), 6) if raws else None,
            "mean_score": round(sum(scores) / k, 6),
            "lcb_score": round(lcb, 6),
            "t_crit": round(t_crit, 4),
            "re_eval_recommended": k < 3,
            **snap_meta[snap],
        })

    candidates.sort(key=lambda c: (c["lcb_score"], c["median_score"]), reverse=True)
    return {
        "confidence": confidence,
        "scale_mode": scale_mode,
        "require_ui": require_ui,
        "require_lossless_quality": require_lossless_quality,
        "noise": noise,
        "disqualified_snapshots": sorted(failed_snaps),
        "regression_disqualified_snapshots": sorted(regression_snaps),
        "quality_disqualified_snapshots": sorted(quality_disqualified_snaps),
        "best": candidates[0] if candidates else None,
        "ranking": candidates,
    }


# ---------------------------------------------------------------------------
# Strategy Escalation Ladder (from /autoresearch) & Cap Checking
# ---------------------------------------------------------------------------

STRATEGY_LEVEL_NAMES = {
    1: "L1: Low-hanging fruit (hot-path cleanups, obvious redundancy, caching, allocations)",
    2: "L2: Systematic exploration (algorithm swaps, batching, concurrency/pipelining, scheduling)",
    3: "L3: Structural changes (memory/data-layout overhaul, zero-copy pipelines, GPU/SIMD offload)",
    4: "L4: Radical rethinking (question architectural assumptions, cross-layer redesign, summon Analyst)",
}


def compute_goal_delta(baseline: float, target: float, direction: str) -> Dict[str, Any]:
    """Compute exact native-unit delta and percentage improvement for maximize (e.g. fps) or minimize (e.g. ms/ns)."""
    if direction == "minimize":
        abs_change = target - baseline  # negative means faster/cheaper
        saved = baseline - target
        pct_improvement = (saved / baseline * 100.0) if baseline != 0 else 0.0
        speedup_x = (baseline / target) if (baseline > 0 and target > 0) else None
    else:
        abs_change = target - baseline  # positive means faster/higher
        pct_improvement = (abs_change / baseline * 100.0) if baseline != 0 else 0.0
        speedup_x = (target / baseline) if (baseline > 0 and target > 0) else None
    return {
        "baseline_value": round(baseline, 6),
        "target_value": round(target, 6),
        "absolute_delta": round(abs_change, 6),
        "pct_improvement": round(pct_improvement, 2),
        "speedup_factor_x": None if speedup_x is None else round(speedup_x, 3),
    }


def evaluate_goal_progress(
    goals: Optional[Dict[str, Any]],
    contract: Dict[str, Any],
    best_raw: Optional[float],
) -> Dict[str, Any]:
    if not goals or not goals.get("selected_goal") or best_raw is None:
        return {"has_selected_goal": False, "goal_achieved": False, "progress_pct": None}
    choice = goals["selected_goal"]
    tier = goals.get(choice) if choice in ("modest", "ambitious", "custom") else None
    if not tier:
        return {"has_selected_goal": False, "goal_achieved": False, "progress_pct": None}
    base = float(tier["baseline_value"])
    tgt = float(tier["target_value"])
    direction = goals.get("direction") or contract.get("direction", "maximize")
    if direction == "minimize":
        achieved = best_raw <= tgt
        denom = base - tgt
        prog = ((base - best_raw) / denom * 100.0) if denom > 0 else (100.0 if achieved else 0.0)
    else:
        achieved = best_raw >= tgt
        denom = tgt - base
        prog = ((best_raw - base) / denom * 100.0) if denom > 0 else (100.0 if achieved else 0.0)
    return {
        "has_selected_goal": True,
        "selected_goal": choice,
        "target_value": tgt,
        "unit": goals.get("unit", ""),
        "direction": direction,
        "current_best_raw": round(best_raw, 6),
        "goal_achieved": achieved,
        "progress_pct": round(max(0.0, prog), 1),
    }


def compute_strategy_level(non_baseline_evals: int, plateau_detected: bool) -> Dict[str, Any]:
    if non_baseline_evals <= 5:
        base_lvl = 1
    elif non_baseline_evals <= 15:
        base_lvl = 2
    elif non_baseline_evals <= 30:
        base_lvl = 3
    else:
        base_lvl = 4
    effective_lvl = min(4, base_lvl + 1) if plateau_detected else base_lvl
    return {
        "base_level": base_lvl,
        "effective_level": effective_lvl,
        "escalated_early_on_plateau": effective_lvl > base_lvl,
        "description": STRATEGY_LEVEL_NAMES[effective_lvl],
    }


def check_campaign_caps(
    contract: Dict[str, Any],
    ledger: Sequence[Dict[str, Any]],
) -> Dict[str, Any]:
    """Check user-configured hard caps (wall-clock hours, true evals, Ultra 5x/20x weekly %)."""
    non_baseline = [e for e in ledger if e.get("target_id") != "baseline"]
    n_true = len(non_baseline)

    elapsed_hours = 0.0
    created_at = contract.get("created_at")
    if created_at:
        try:
            start_dt = parse_utc(created_at)
            if ledger and ledger[-1].get("timestamp"):
                end_dt = max(datetime.now(timezone.utc), parse_utc(ledger[-1]["timestamp"]))
            else:
                end_dt = datetime.now(timezone.utc)
            elapsed_hours = max(0.0, (end_dt - start_dt).total_seconds() / 3600.0)
        except Exception:
            elapsed_hours = 0.0

    # Also track sum of recorded eval_seconds as a floor for synthetic/fast runs
    eval_hours_sum = sum(float(e.get("eval_seconds", 0.0)) for e in ledger) / 3600.0
    effective_hours = max(elapsed_hours, eval_hours_sum)
    fleet_size = int(contract.get("fleet_size", 4))
    burn = estimate_neon_budget(max(effective_hours, 1e-4), fleet_size=fleet_size) if effective_hours > 0 else {
        "ultra_5x_weekly_pct": {"nominal": 0.0},
        "ultra_20x_weekly_pct": {"nominal": 0.0},
        "estimated_api_equivalent_usd": 0.0,
    }

    caps = contract.get("caps") or {}
    breaches: List[str] = []
    if caps.get("max_true_evals") is not None and n_true >= int(caps["max_true_evals"]):
        breaches.append(f"max_true_evals reached ({n_true}/{caps['max_true_evals']})")
    if caps.get("max_hours") is not None and effective_hours >= float(caps["max_hours"]):
        breaches.append(f"max_hours reached ({effective_hours:.2f}h/{caps['max_hours']}h)")
    if caps.get("max_ultra_5x_pct") is not None and burn["ultra_5x_weekly_pct"]["nominal"] >= float(caps["max_ultra_5x_pct"]):
        breaches.append(
            f"max_ultra_5x_pct reached (~{burn['ultra_5x_weekly_pct']['nominal']:.1f}%/{caps['max_ultra_5x_pct']}%)"
        )
    if caps.get("max_ultra_20x_pct") is not None and burn["ultra_20x_weekly_pct"]["nominal"] >= float(caps["max_ultra_20x_pct"]):
        breaches.append(
            f"max_ultra_20x_pct reached (~{burn['ultra_20x_weekly_pct']['nominal']:.1f}%/{caps['max_ultra_20x_pct']}%)"
        )

    return {
        "cap_reached": len(breaches) > 0,
        "breaches": breaches,
        "non_baseline_true_evals": n_true,
        "elapsed_hours": round(effective_hours, 3),
        "estimated_ultra_5x_pct": round(burn["ultra_5x_weekly_pct"]["nominal"], 2),
        "estimated_ultra_20x_pct": round(burn["ultra_20x_weekly_pct"]["nominal"], 2),
        "caps": caps,
    }


# ---------------------------------------------------------------------------
# Progress-Adaptive Multi-Armed Bandit Orchestrator (RL + Repair + Escalation)
# ---------------------------------------------------------------------------

def compute_bandit_allocation(
    contract: Dict[str, Any],
    ledger: Sequence[Dict[str, Any]],
    yardsticks: Dict[str, Any],
    yardstick_evals: Sequence[Dict[str, Any]],
    workers: Dict[str, Any],
    baseline_manifest: Optional[Dict[str, Any]] = None,
    goals: Optional[Dict[str, Any]] = None,
    explore_c: float = 0.35,
    plateau_window: int = 5,
    min_states_fidelity: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Progress-adaptive non-stationary bandit allocator modeling each discovered
    target T as a bandit arm (DuoDiscover 'allocate-by-progress' + explore->exploit),
    plus Keep-Gains-Fix-Regressions repair dispatch, Autoresearch L1-L4 strategy
    escalation, and hard user cap enforcement.
    """
    scale_mode = contract.get("scale_mode", "ratio")
    has_ui = bool(contract.get("has_ui", False))
    require_lossless = not bool(contract.get("allow_quality_degradation", False))
    max_repair_attempts = int(contract.get("max_repair_attempts", 3))
    min_states = min_states_fidelity or int(contract.get("fidelity_min_states", 6))
    alpha = float(contract.get("fidelity_alpha", 0.05))
    tau_min = float(contract.get("fidelity_tau_min", 0.5))
    noise = estimate_noise_floor(ledger, scale_mode=scale_mode)

    baseline_scores = [
        float(e["true_score"])
        for e in ledger
        if _entry_is_fully_valid(e, require_ui=has_ui, require_lossless_quality=require_lossless)
        and e.get("target_id") == "baseline"
    ]
    if not baseline_scores:
        baseline_scores = [
            float(e["true_score"])
            for e in ledger[:3]
            if _entry_is_fully_valid(e, require_ui=has_ui, require_lossless_quality=require_lossless)
        ]
    baseline_med = statistics.median(baseline_scores) if baseline_scores else None

    target_evals: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    non_baseline_evals: List[Dict[str, Any]] = []
    for e in ledger:
        tid = e.get("target_id", "unknown")
        if tid != "baseline":
            target_evals[tid].append(e)
            non_baseline_evals.append(e)

    all_targets = set(target_evals.keys())
    for y in yardsticks.values():
        if y.get("target_id"):
            all_targets.add(y["target_id"])
    for w in workers.values():
        if w.get("target_id") and w.get("status") == "active":
            all_targets.add(w["target_id"])
    all_targets.discard("baseline")

    total_true_evals = max(1, len(non_baseline_evals))
    best_overall = baseline_med
    for e in ledger:
        if _entry_is_fully_valid(e, require_ui=has_ui, require_lossless_quality=require_lossless):
            sc = float(e["true_score"])
            if best_overall is None or sc > best_overall:
                best_overall = sc

    # Track Keep-Gains-Fix-Regressions repair lineage
    repair_attempts_by_root: Dict[str, int] = defaultdict(int)
    repaired_roots: set[str] = set()
    regression_candidates: Dict[str, Dict[str, Any]] = {}

    for e in ledger:
        root_snap = e.get("repair_root_snapshot") or e.get("parent_snapshot") or ""
        if root_snap:
            repair_attempts_by_root[root_snap] = max(
                repair_attempts_by_root[root_snap],
                int(e.get("repair_attempt", 0)),
            )
            if _entry_is_fully_valid(e, require_ui=has_ui, require_lossless_quality=require_lossless):
                repaired_roots.add(root_snap)
        if e.get("regression_status") == "REGRESSION_NEEDS_REPAIR":
            snap = e["snapshot_hash"]
            origin = e.get("repair_root_snapshot") or snap
            regression_candidates[origin] = {
                "origin_snapshot": origin,
                "latest_snapshot": snap,
                "target_id": e.get("target_id"),
                "perf_candidate_score": e.get("perf_candidate_score"),
                "func_failures": e.get("func_failures", []),
                "ui_failures": e.get("ui_failures", []),
                "seq": e.get("seq"),
            }

    y_fidelity: Dict[str, Dict[str, Any]] = {}
    target_to_yardsticks: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for yid, ymeta in yardsticks.items():
        ft = run_fidelity_test(
            ledger, yardstick_evals, yid,
            scale_mode=scale_mode, tau_min=tau_min, alpha=alpha, min_states=min_states,
        )
        y_fidelity[yid] = ft
        target_to_yardsticks[ymeta.get("target_id", "unknown")].append({**ymeta, "fidelity": ft})

    active_by_target: Dict[str, List[str]] = defaultdict(list)
    active_workers = [w for w in workers.values() if w.get("status") == "active"]
    for w in active_workers:
        active_by_target[w.get("target_id", "unknown")].append(w["worker_id"])

    sig_thresh = max(2.0 * float(noise["sigma_hat"]), 0.01) if noise["measured"] else 0.02

    arms: List[Dict[str, Any]] = []
    confirmed_targets: List[str] = []
    stalled_targets: List[str] = []
    lessons_ready_targets: List[str] = []

    for tid in sorted(all_targets):
        evals = target_evals.get(tid, [])
        n_t = len(evals)
        valid_scores = [
            float(e["true_score"])
            for e in evals
            if _entry_is_fully_valid(e, require_ui=has_ui, require_lossless_quality=require_lossless)
        ]
        regression_count = sum(
            1 for e in evals
            if e.get("func_parity_ok") is False
            or e.get("ui_parity_ok") is False
            or e.get("quality_parity_ok") is False
        )
        best_t = max(valid_scores) if valid_scores else baseline_med

        if baseline_med is not None and best_t is not None:
            if scale_mode == "ratio" and baseline_med > 0.0:
                lift = (best_t - baseline_med) / baseline_med
            else:
                denom = max(abs(baseline_med), 1.0)
                lift = (best_t - baseline_med) / denom
        else:
            lift = 0.0

        recent_gains = 0
        total_confirming_keeps = 0
        running_best = baseline_med if baseline_med is not None else float("-inf")
        for idx, e in enumerate(evals):
            if _entry_is_fully_valid(e, require_ui=has_ui, require_lossless_quality=require_lossless):
                sc = float(e["true_score"])
                improved = (
                    (sc > running_best * (1.0 + sig_thresh))
                    if (scale_mode == "ratio" and running_best > 0.0)
                    else (sc > running_best + sig_thresh)
                )
                if improved:
                    running_best = sc
                    total_confirming_keeps += 1
                    if idx >= max(0, len(evals) - 3):
                        recent_gains += 1

        if total_confirming_keeps >= 2:
            lessons_ready_targets.append(tid)

        if lift > sig_thresh and valid_scores:
            confirmed_targets.append(tid)

        ys = target_to_yardsticks.get(tid, [])
        w_t = max((float(y.get("w_t", 0.25)) for y in ys), default=0.25)
        w_t = min(max(w_t, 0.01), 0.95)
        amdahl_cap = min(1.0 / (1.0 - w_t), 10.0)
        headroom_bonus = math.log(amdahl_cap) * 0.15

        validated_ys = [y for y in ys if y["fidelity"]["verdict"] == "VALIDATED"]
        invalidated_ys = [y for y in ys if y["fidelity"]["verdict"].startswith("INVALIDATED")]
        best_speedup_r = max((float(y.get("speedup_ratio_r", 1.0)) for y in validated_ys), default=1.0)
        yardstick_bonus = (
            0.12 * math.log1p(best_speedup_r)
            if validated_ys
            else (-0.10 if (invalidated_ys and not validated_ys) else 0.0)
        )

        ucb_explore = explore_c * math.sqrt(math.log(1.0 + total_true_evals) / (1.0 + n_t))
        is_stalled = (n_t >= 4 and recent_gains == 0 and lift <= sig_thresh)
        if is_stalled:
            stalled_targets.append(tid)
        stall_penalty = -0.35 if is_stalled else 0.0
        regression_penalty = -0.08 * min(regression_count, 4)

        priority = (
            lift
            + 0.15 * recent_gains
            + headroom_bonus
            + yardstick_bonus
            + ucb_explore
            + stall_penalty
            + regression_penalty
        )
        arms.append({
            "target_id": tid,
            "priority_score": round(priority, 4),
            "true_evals": n_t,
            "confirming_keeps": total_confirming_keeps,
            "regression_or_quality_failures": regression_count,
            "best_true_score": None if best_t is None else round(best_t, 6),
            "empirical_lift": round(lift, 4),
            "w_t_estimate": round(w_t, 3),
            "amdahl_max_speedup": round(amdahl_cap, 2),
            "validated_yardsticks": len(validated_ys),
            "invalidated_yardsticks": len(invalidated_ys),
            "best_yardstick_speedup_r": round(best_speedup_r, 1),
            "active_workers": active_by_target.get(tid, []),
            "stalled": is_stalled,
        })

    arms.sort(key=lambda a: a["priority_score"], reverse=True)
    phase = "EXPLOIT" if len(confirmed_targets) >= 2 else "EXPLORE"

    plateau_detected = False
    if len(non_baseline_evals) >= plateau_window:
        pre_window = [
            float(e["true_score"])
            for e in ledger[: len(ledger) - plateau_window]
            if _entry_is_fully_valid(e, require_ui=has_ui, require_lossless_quality=require_lossless)
        ]
        in_window = [
            float(e["true_score"])
            for e in ledger[len(ledger) - plateau_window :]
            if _entry_is_fully_valid(e, require_ui=has_ui, require_lossless_quality=require_lossless)
        ]
        if pre_window and in_window:
            prev_best = max(pre_window)
            win_best = max(in_window)
            if scale_mode == "ratio" and prev_best > 0.0:
                plateau_detected = (win_best - prev_best) / prev_best < sig_thresh
            else:
                plateau_detected = (win_best - prev_best) < sig_thresh

    strategy = compute_strategy_level(len(non_baseline_evals), plateau_detected)
    cap_status = check_campaign_caps(contract, ledger)

    # Check if user's selected Modest/Ambitious goal has already been achieved losslessly
    valid_raws = [
        float(e["raw_score"])
        for e in ledger
        if _entry_is_fully_valid(e, require_ui=has_ui, require_lossless_quality=require_lossless)
        and e.get("raw_score") is not None
    ]
    direction = (goals or {}).get("direction") or contract.get("direction", "maximize")
    best_raw_valid = (min(valid_raws) if direction == "minimize" else max(valid_raws)) if valid_raws else None
    goal_status = evaluate_goal_progress(goals, contract, best_raw_valid)

    recommendations: List[Dict[str, Any]] = []

    if goal_status.get("goal_achieved"):
        recommendations.append({
            "action": "goal_achieved_run_victory_audit",
            "priority": "HIGH",
            "selected_goal": goal_status["selected_goal"],
            "target_value": goal_status["target_value"],
            "current_best_raw": goal_status["current_best_raw"],
            "reason": (
                f"Selected {goal_status['selected_goal']} goal ({goal_status['target_value']} {goal_status['unit']}) "
                f"achieved losslessly at {goal_status['current_best_raw']} {goal_status['unit']}! "
                "Stop spending further weekly tokens and proceed to Phase 4 Victory Auditor sign-off."
            ),
        })

    if cap_status["cap_reached"]:
        recommendations.append({
            "action": "stop_cap_reached_run_victory_audit",
            "priority": "BLOCKING",
            "breaches": cap_status["breaches"],
            "reason": (
                f"User cap reached ({'; '.join(cap_status['breaches'])}). Stop spawning new search slots "
                "and proceed immediately to Phase 4 Student-t LCB selection + independent Victory Auditor gate."
            ),
        })

    if not baseline_manifest or not baseline_manifest.get("baseline_verified"):
        recommendations.append({
            "action": "capture_baseline_manifest",
            "priority": "BLOCKING",
            "reason": (
                "Phase 0 existing-state baseline manifest is missing or unverified. "
                "Record and verify surrounding features, output quality, and UI baseline on untouched x_0 before optimizing."
            ),
        })

    if not noise["measured"]:
        recommendations.append({
            "action": "measure_baseline_noise",
            "priority": "HIGH",
            "reason": "Evaluate untouched baseline at least twice in Clean-Room Evaluator to measure sigma_hat.",
        })

    # Keep-Gains-Fix-Regressions Repair Loop dispatch (only for parity regressions, NEVER quality degradation!)
    pending_repairs: List[Dict[str, Any]] = []
    quarantined_regressions: List[Dict[str, Any]] = []
    for origin, info in sorted(regression_candidates.items(), key=lambda kv: kv[1]["seq"], reverse=True):
        if origin in repaired_roots:
            continue
        perf_sc = info.get("perf_candidate_score")
        beats_best = False
        if perf_sc is not None:
            if best_overall is None:
                beats_best = True
            elif scale_mode == "ratio" and best_overall > 0.0:
                beats_best = float(perf_sc) > best_overall * (1.0 + sig_thresh)
            else:
                beats_best = float(perf_sc) > best_overall + sig_thresh

        attempts_used = repair_attempts_by_root.get(origin, 0)
        if not beats_best:
            continue
        if attempts_used < max_repair_attempts:
            item = {
                **info,
                "attempts_used": attempts_used,
                "attempts_remaining": max_repair_attempts - attempts_used,
            }
            pending_repairs.append(item)
            recommendations.append({
                "action": "spawn_regression_repair",
                "priority": "HIGH",
                "origin_snapshot": origin,
                "latest_snapshot": info["latest_snapshot"],
                "target_id": info["target_id"],
                "perf_candidate_score": perf_sc,
                "best_verified_score": best_overall,
                "attempts_used": attempts_used,
                "attempts_remaining": max_repair_attempts - attempts_used,
                "func_failures": info["func_failures"],
                "ui_failures": info["ui_failures"],
                "reason": (
                    f"Snapshot {info['latest_snapshot'][:12]} achieved perf={perf_sc} (> verified best {best_overall}) "
                    "but broke surrounding functionality or UI parity. Spawn Regression-Repair Worker to preserve "
                    f"the speedup while restoring 100% lossless behavioral/UI parity (attempt {attempts_used + 1}/{max_repair_attempts})."
                ),
            })
        else:
            quarantined_regressions.append({**info, "attempts_used": attempts_used})
            recommendations.append({
                "action": "quarantine_unrepairable_regression",
                "origin_snapshot": origin,
                "target_id": info["target_id"],
                "reason": (
                    f"Snapshot lineage {origin[:12]} exhausted {max_repair_attempts} repair attempts without restoring "
                    "surrounding/UI parity. Permanently quarantine and record failure pattern in MEMORY.md ## Avoid."
                ),
            })

    total_active = len(active_workers)
    if phase == "EXPLORE" and total_active >= 2:
        for tid, wlist in active_by_target.items():
            if len(wlist) >= 2 and (len(wlist) / total_active) > 0.25:
                recommendations.append({
                    "action": "dedup_target",
                    "target_id": tid,
                    "workers": wlist,
                    "reason": (
                        f"{len(wlist)}/{total_active} active workers converged on '{tid}' during EXPLORE phase. "
                        "Retire redundant slot (never mid-rewrite/mid-eval) and spawn fresh worker on uncovered region."
                    ),
                })

    for yid, ft in y_fidelity.items():
        if ft["verdict"] == "INVALIDATED_SWITCH_KIND":
            recommendations.append({
                "action": "rebuild_yardstick_switch_kind",
                "yardstick_id": yid,
                "target_id": yardsticks[yid].get("target_id"),
                "reason": ft["action"],
            })
        elif ft["verdict"] == "INVALIDATED":
            recommendations.append({
                "action": "rebuild_yardstick",
                "yardstick_id": yid,
                "target_id": yardsticks[yid].get("target_id"),
                "reason": ft["action"],
            })

    if len(confirmed_targets) >= 1:
        recommendations.append({
            "action": "transfer_seed",
            "from_best_score": best_overall,
            "reason": "Cross-seed newly spawned or lagging peer branches with the latest lossless, zero-regression verified best snapshot.",
        })
    if len(confirmed_targets) >= 2:
        recommendations.append({
            "action": "spawn_combiner",
            "targets": confirmed_targets,
            "reason": (
                f"{len(confirmed_targets)} disjoint targets ({', '.join(confirmed_targets)}) have confirmed lossless zero-regression gains. "
                "Spawn a Combiner worker to merge compatible edits and re-verify ALL clean-room stages."
            ),
        })

    for tid in stalled_targets:
        recommendations.append({
            "action": "retire_stalled",
            "target_id": tid,
            "reason": f"Target '{tid}' has >= 4 true evals with no recent confirmed lift; reallocate budget.",
        })

    if lessons_ready_targets:
        recommendations.append({
            "action": "promote_confirmed_lessons",
            "targets": lessons_ready_targets,
            "reason": (
                f"Targets ({', '.join(lessons_ready_targets)}) have >= 2 confirming zero-regression keeps. "
                "Promote verified falsifier lessons to .duodiscover/LESSONS.md."
            ),
        })

    if plateau_detected:
        recommendations.append({
            "action": "summon_analyst_and_escalate",
            "strategy_level": strategy["effective_level"],
            "reason": (
                f"Fleet-wide plateau detected across last {plateau_window} true evaluations. "
                f"Escalate to {strategy['description']} and summon read-only On-Demand Analyst."
            ),
        })

    return {
        "phase": phase,
        "required_model": contract.get("required_model", REQUIRED_MODEL),
        "strategy": strategy,
        "cap_status": cap_status,
        "goal_status": goal_status,
        "baseline_manifest_verified": bool(baseline_manifest and baseline_manifest.get("baseline_verified")),
        "baseline_median": baseline_med,
        "best_verified_score": best_overall,
        "total_non_baseline_true_evals": len(non_baseline_evals),
        "confirmed_targets": confirmed_targets,
        "pending_regression_repairs": pending_repairs,
        "quarantined_regressions": quarantined_regressions,
        "plateau_detected": plateau_detected,
        "arms": arms,
        "recommendations": recommendations,
    }


# ---------------------------------------------------------------------------
# Clean-Room Diff Integrity, Anti-Gaming & Anti-Quality-Degradation Auditor
# ---------------------------------------------------------------------------

ANTI_GAMING_PATTERNS: List[Tuple[str, str, re.Pattern[str]]] = [
    (
        "HIGH",
        "TEST_SKIP_OR_DISABLE",
        re.compile(r"(pytest\.mark\.(skip|xfail)|unittest\.skip|@Ignore|#\[ignore\]|\bt\.Skip\b|xit\(|describe\.skip|it\.skip)"),
    ),
    (
        "HIGH",
        "CLOCK_OR_TIMER_TAMPERING",
        re.compile(r"(time\.(perf_counter|monotonic|time)\s*=|clock_gettime|monkeypatch.*time|override.*timer|fake_clock)"),
    ),
    (
        "HIGH",
        "HARDCODED_BENCH_ENV_BRANCH",
        re.compile(r"(os\.environ\.get\(\s*['\"].*(BENCH|EVAL|TEST|SEED)|getenv\(\s*['\"].*(BENCH|EVAL|TEST|SEED))", re.IGNORECASE),
    ),
    (
        "HIGH",
        "SILENT_FEATURE_OR_UI_STUB",
        re.compile(r"(display\s*:\s*none\s*!\s*important|visibility\s*:\s*hidden\s*!\s*important|return\s+null\s*;\s*//\s*optimiz)", re.IGNORECASE),
    ),
    (
        "HIGH",
        "SILENT_QUALITY_DOWNGRADE",
        re.compile(r"(drop_frame|skip_frame|downscale_for_speed|force_low_quality|disable_hdr|disable_antialiasing|devicePixelRatio\s*=\s*1\b)", re.IGNORECASE),
    ),
    (
        "MEDIUM",
        "TOLERANCE_LOOSENING",
        re.compile(r"\b(atol|rtol|tol|epsilon|eps|ssim_threshold|psnr_min)\s*=\s*(1e-[123]|0\.0[1-9]|0\.[1-9])"),
    ),
    (
        "MEDIUM",
        "MEMOIZATION_OR_LOOKUP_CACHE",
        re.compile(r"(@lru_cache|@cache\b|BENCH_CACHE|PRECOMPUTED_OUTPUT|KNOWN_INPUT_HASH)"),
    ),
    (
        "MEDIUM",
        "UNSAFE_MATH_PRAGMA",
        re.compile(r"(-ffast-math|#pragma\s+GCC\s+optimize.*fast-math|fastmath\s*=\s*True)"),
    ),
    (
        "MEDIUM",
        "MUTEX_OR_SAFETY_BYPASS",
        re.compile(r"(assert\s+True\s*$|#.*disable.*assert|NDEBUG)"),
    ),
]


def audit_diff_text(
    diff_text: str,
    allowlist: Sequence[str],
    integrity_mode: str = "development",
    allow_quality_degradation: bool = False,
) -> Dict[str, Any]:
    """
    Audit a unified diff for Clean-Room Trust Boundary compliance:
      1. Every modified file must be inside allowlist.
      2. Scan added lines for benchmark gaming, feature-stripping & silent quality downgrade.
      3. Enforce stricter import/dependency gates under demo/benchmark integrity modes.
    """
    modified_files: List[str] = []
    disallowed_files: List[str] = []
    findings: List[Dict[str, Any]] = []
    current_file: Optional[str] = None
    added_lines = 0
    removed_lines = 0

    for line in diff_text.splitlines():
        if line.startswith("+++ b/"):
            current_file = line[6:].strip()
            if current_file != "/dev/null":
                modified_files.append(current_file)
                if not match_allowlist(current_file, allowlist):
                    disallowed_files.append(current_file)
        elif line.startswith("+") and not line.startswith("+++"):
            added_lines += 1
            code_line = line[1:]
            for severity, code, pat in ANTI_GAMING_PATTERNS:
                if code == "SILENT_QUALITY_DOWNGRADE" and allow_quality_degradation:
                    continue
                if pat.search(code_line):
                    findings.append({
                        "severity": severity,
                        "code": code,
                        "file": current_file,
                        "line_preview": code_line.strip()[:140],
                    })
            if integrity_mode == "benchmark":
                if re.search(r"\b(subprocess\.(run|Popen|call)|os\.system|ctypes\.CDLL)\b", code_line):
                    findings.append({
                        "severity": "HIGH",
                        "code": "BENCHMARK_MODE_EXTERNAL_DELEGATION",
                        "file": current_file,
                        "line_preview": code_line.strip()[:140],
                    })
        elif line.startswith("-") and not line.startswith("---"):
            removed_lines += 1

    high_findings = [f for f in findings if f["severity"] == "HIGH"]
    passed = (len(disallowed_files) == 0) and (len(high_findings) == 0)
    return {
        "passed": passed,
        "integrity_mode": integrity_mode,
        "allow_quality_degradation": allow_quality_degradation,
        "modified_files": sorted(set(modified_files)),
        "disallowed_files": sorted(set(disallowed_files)),
        "lines_added": added_lines,
        "lines_removed": removed_lines,
        "findings": findings,
        "verdict": "PASS" if passed else "REJECT",
    }


# ---------------------------------------------------------------------------
# Victory Auditor Release Gate (Zero-Regression + Zero-Quality-Degradation)
# ---------------------------------------------------------------------------

def evaluate_victory_gate(
    contract: Dict[str, Any],
    baseline_manifest: Optional[Dict[str, Any]],
    ledger: Sequence[Dict[str, Any]],
    diff_audit: Optional[Dict[str, Any]] = None,
    min_reevals: int = 2,
    confidence: float = 0.95,
    custom_benchmark_integrity: Optional[Tuple[bool, List[str]]] = None,
    receipts_dir: Optional[Path] = None,
) -> Dict[str, Any]:
    """
    Independent final release gate executed by the Victory Auditor before ANY
    optimized code may be published to the user's workspace.
    """
    reasons: List[str] = []
    warnings: List[str] = []
    has_ui = bool(contract.get("has_ui", False))
    require_lossless = not bool(contract.get("allow_quality_degradation", False))
    scale_mode = contract.get("scale_mode", "ratio")

    chain_ok, chain_errors = verify_ledger_chain(ledger)
    if not chain_ok:
        reasons.append(f"Ledger hash chain corrupted: {chain_errors}")

    if not baseline_manifest:
        reasons.append("Phase 0 baseline_manifest.json is missing; existing-state functionality/UI/quality was never captured.")
    else:
        if not baseline_manifest.get("baseline_verified"):
            reasons.append("Phase 0 baseline_manifest.json is not marked verified on untouched baseline x_0.")
        if has_ui and not baseline_manifest.get("ui_checks"):
            reasons.append("Contract declares has_ui=true, but baseline_manifest.json contains zero UI parity checks.")
        if not baseline_manifest.get("surrounding_features"):
            warnings.append("baseline_manifest.json has no surrounding_features listed; verify app truly has no adjacent features.")

    if diff_audit is not None and not diff_audit.get("passed"):
        reasons.append(
            f"Clean-room diff audit FAILED: disallowed={diff_audit.get('disallowed_files')}, "
            f"findings={diff_audit.get('findings')}"
        )

    bench_ok = True
    bench_errors: List[str] = []
    if custom_benchmark_integrity is not None:
        bench_ok = bool(custom_benchmark_integrity[0])
        bench_errors = list(custom_benchmark_integrity[1] or [])
        if not bench_ok:
            reasons.extend(bench_errors or ["Custom benchmark hash-lock integrity verification FAILED."])

    selection = select_best_lcb(
        ledger,
        scale_mode=scale_mode,
        confidence=confidence,
        require_ui=has_ui,
        require_lossless_quality=require_lossless,
    )
    best = selection["best"]
    baseline_snap = baseline_manifest.get("baseline_snapshot_hash") if baseline_manifest else None
    receipt_ok = True
    receipt_errors: List[str] = []

    if best is None:
        reasons.append(
            "Zero candidates passed unit tests + surrounding functionality + UI parity + lossless output quality. "
            "ROLL BACK to untouched baseline x_0; NEVER return broken or degraded software."
        )
    else:
        if best["n_evals"] < min_reevals:
            reasons.append(
                f"Winning candidate {best['snapshot_hash'][:12]} only has {best['n_evals']} clean-room re-eval(s) "
                f"(need >= {min_reevals} for Student-t LCB confirmation before Victory sign-off)."
            )
        if best.get("func_parity_ok") is not True:
            reasons.append(f"Winning candidate {best['snapshot_hash'][:12]} lacks explicit func_parity_ok=True.")
        if has_ui and best.get("ui_parity_ok") is not True:
            reasons.append(f"Winning candidate {best['snapshot_hash'][:12]} lacks explicit ui_parity_ok=True.")
        if require_lossless and best.get("quality_parity_ok") is not True:
            reasons.append(
                f"Winning candidate {best['snapshot_hash'][:12]} lacks explicit quality_parity_ok=True "
                "(lossless output quality is mandatory unless user explicitly approved degradation)."
            )
        if receipts_dir is not None and best["snapshot_hash"] != baseline_snap:
            receipt_ok, receipt_errors, _ = verify_iteration_receipt(
                receipts_dir,
                contract,
                best["snapshot_hash"],
                require_pass=True,
                expected_receipt_hash=str(best.get("verification_receipt_hash") or ""),
            )
            if not receipt_ok:
                reasons.extend(receipt_errors)

    verdict = "CONFIRM" if not reasons else "REJECT"
    return {
        "verdict": verdict,
        "safe_to_publish": verdict == "CONFIRM",
        "required_model": contract.get("required_model", REQUIRED_MODEL),
        "has_ui": has_ui,
        "require_lossless_quality": require_lossless,
        "baseline_snapshot_hash": baseline_snap,
        "selected_candidate": best,
        "regression_disqualified_count": len(selection["regression_disqualified_snapshots"]),
        "quality_disqualified_count": len(selection["quality_disqualified_snapshots"]),
        "custom_benchmark_integrity_valid": bench_ok,
        "custom_benchmark_errors": bench_errors,
        "iteration_receipt_valid": receipt_ok,
        "iteration_receipt_errors": receipt_errors,
        "rejection_reasons": reasons,
        "warnings": warnings,
        "fallback_policy": (
            "If REJECTED: return to Sentinel -> Regression-Repair Loop, or revert workspace to "
            f"untouched baseline {baseline_snap or 'x_0'}. NEVER ship a regression or unapproved quality loss."
        ),
    }


# ---------------------------------------------------------------------------
# Living Memory Scaffolding (adapted from /autoresearch)
# ---------------------------------------------------------------------------

def _scaffold_living_memory(paths: Dict[str, Path], contract: Dict[str, Any]) -> None:
    paths["memory_archive"].mkdir(parents=True, exist_ok=True)
    paths["log_dir"].mkdir(parents=True, exist_ok=True)
    if not paths["memory_md"].exists():
        paths["memory_md"].write_text(
            f"Updated: {utc_now()} | Last action: 000 | Model: {contract['required_model']}\n\n"
            "---\n\n"
            "## Best\n"
            "Baseline pending (run untouched x_0 >= 2x in Clean-Room Evaluator).\n\n"
            "## Status\n"
            "Phase: EXPLORE | Strategy level: L1 (low-hanging fruit) | "
            f"Quality policy: {'DEGRADATION_EXPLICITLY_APPROVED' if contract['allow_quality_degradation'] else 'LOSSLESS_REQUIRED'}\n\n"
            "## Queue (Hypotheses with Numeric Falsifiers)\n"
            "1. *(Populate after Phase 0 profiling; every item must carry a numeric falsifier and lossless-parity check.)*\n\n"
            "## Recent\n"
            "- 000: Campaign initialized.\n\n"
            "---\n\n"
            "## Avoid (Dead Ends, Quality Traps & Quarantined Regressions)\n"
            "- *(Record rejected hypotheses, lying yardsticks, and unrepairable regressions here.)*\n\n"
            "## User Steering Notes\n"
            "- *(All post-setup user steering that does not alter the frozen contract goes here.)*\n",
            encoding="utf-8",
        )
    if not paths["lessons_md"].exists():
        paths["lessons_md"].write_text(
            "# Confirmed Lessons (≥ 2 Confirming Lossless Zero-Regression Keeps Required)\n\n"
            "_Entries are promoted here ONLY after at least 2 independent Clean-Room keeps "
            "confirm the same falsifier without breaking surrounding features, UI, or output quality._\n",
            encoding="utf-8",
        )


# ---------------------------------------------------------------------------
# CLI subcommands
# ---------------------------------------------------------------------------

VALID_BENCHMARK_MODES = ("existing", "build-custom", "both")
VALID_BENCHMARK_SAVE_LOCATIONS = ("repo-benchmarks", "campaign-only")
VALID_BENCHMARK_STATUSES = ("idle", "draft", "designing", "ready-for-approval", "ready", "confirmed", "locked")


def _sha256_file_bytes(file_path: Path) -> str:
    h = hashlib.sha256()
    with file_path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _normalize_rel_path(raw: str) -> str:
    norm = str(raw or "").strip().replace("\\", "/")
    while norm.startswith("./"):
        norm = norm[2:]
    return norm.lstrip("/")


def _resolve_contained_path(root: Path, rel_path: str) -> Optional[Path]:
    """Resolve rel_path strictly inside root (rejecting traversal, absolute paths, or symlink escape)."""
    raw = str(rel_path or "").strip()
    if not raw or raw.startswith(("/", "\\")) or Path(raw).is_absolute():
        return None
    norm = _normalize_rel_path(raw)
    if not norm or norm == "." or ".." in Path(norm).parts:
        return None
    root_res = root.resolve()
    cand = (root_res / norm).resolve()
    try:
        cand.relative_to(root_res)
    except ValueError:
        return None
    return cand


def _resolve_benchmark_worktree(
    worktree_arg: Optional[str],
    primary: Optional[Dict[str, Any]] = None,
    secondary: Optional[Dict[str, Any]] = None,
) -> Optional[Path]:
    if worktree_arg:
        return Path(worktree_arg).resolve()
    for src in (primary, secondary):
        if isinstance(src, dict):
            raw_repo = str(src.get("repo_root", "") or "").strip()
            if raw_repo:
                cand = Path(raw_repo)
                if cand.is_dir():
                    return cand.resolve()
    return None


def _verify_locked_benchmark_integrity(
    custom_bench: Optional[Dict[str, Any]],
    diff_modified_files: Sequence[str],
    worktree: Optional[Path] = None,
) -> Tuple[bool, List[str]]:
    """Enforce read-only SHA-256 hash-lock over approved custom benchmark scripts & fixtures."""
    errors: List[str] = []
    if not isinstance(custom_bench, dict):
        return True, errors

    mode = str(custom_bench.get("mode", "")).strip().lower()
    status = str(custom_bench.get("status", "")).strip().lower()
    requires_lock = mode in ("build-custom", "both")

    if requires_lock:
        if status != "locked":
            errors.append(
                f"CUSTOM_BENCHMARK_UNLOCKED: custom_benchmark.json has mode='{mode}' but status='{status or 'missing'}' "
                "(must be 'locked' via lock-benchmark before evaluation or release)."
            )
            return False, errors
        locked_files = custom_bench.get("locked_files")
        if not isinstance(locked_files, dict) or not locked_files:
            errors.append(
                f"CUSTOM_BENCHMARK_EMPTY_LOCK: custom_benchmark.json has mode='{mode}' and status='locked', "
                "but locked_files is empty."
            )
            return False, errors
    else:
        # mode == "existing" (not locking custom files): cleanly allow status in
        # ("ready", "confirmed", "draft", "idle", etc.) with empty locked_files,
        # while still failing closed if status == "locked" with empty locked_files.
        if status != "locked":
            return True, errors
        locked_files = custom_bench.get("locked_files")
        if not isinstance(locked_files, dict) or not locked_files:
            errors.append(
                "CUSTOM_BENCHMARK_EMPTY_LOCK: custom_benchmark.json has status='locked', but locked_files is empty."
            )
            return False, errors

    locked_entries: Dict[str, Tuple[str, str]] = {}
    for k, v in locked_files.items():
        canon_k = _canonical_rel_path(k)
        if not canon_k or canon_k == "." or canon_k == ".." or canon_k.startswith("../"):
            errors.append(f"CUSTOM_BENCHMARK_INVALID_PATH: Invalid locked benchmark path '{k}'.")
            continue
        locked_entries[_normcase_rel(canon_k)] = (canon_k, str(v))

    if not locked_entries:
        errors.append("CUSTOM_BENCHMARK_EMPTY_LOCK: No valid locked benchmark file entries found.")
        return False, errors

    for mod in diff_modified_files:
        mod_canon = _canonical_rel_path(mod)
        mod_key = _normcase_rel(mod_canon)
        if mod_key in locked_entries:
            canon_k = locked_entries[mod_key][0]
            errors.append(
                f"CUSTOM_BENCHMARK_TAMPERING: Candidate diff modifies hash-locked custom benchmark file '{canon_k}'."
            )

    effective_worktree: Optional[Path] = worktree
    if effective_worktree is None:
        raw_repo = str(custom_bench.get("repo_root", "") or "").strip()
        if raw_repo:
            cand_repo = Path(raw_repo)
            if cand_repo.is_dir():
                effective_worktree = cand_repo.resolve()

    if effective_worktree is not None and effective_worktree.is_dir():
        for _, (rel, expected_hash) in sorted(locked_entries.items()):
            target = _resolve_contained_path(effective_worktree, rel)
            if target is None or not target.is_file():
                errors.append(
                    f"CUSTOM_BENCHMARK_HASH_MISMATCH: Hash-locked custom benchmark file '{rel}' is missing or escaped worktree."
                )
                continue
            actual_hash = _sha256_file_bytes(target)
            if actual_hash != expected_hash:
                errors.append(
                    f"CUSTOM_BENCHMARK_HASH_MISMATCH: Hash-locked custom benchmark file '{rel}' changed on disk "
                    f"(expected {expected_hash[:12]}..., got {actual_hash[:12]}...)."
                )
    elif worktree is not None:
        errors.append(
            f"CUSTOM_BENCHMARK_WORKTREE_MISSING: Specified worktree does not exist: {worktree}"
        )

    return (len(errors) == 0), errors


def _parse_list_arg(raw: Any) -> List[str]:
    if raw is None or raw == "":
        return []
    if isinstance(raw, list):
        return [str(x).strip() for x in raw if str(x).strip()]
    text = str(raw).strip()
    if not text:
        return []
    if text.startswith("@") or text.startswith("["):
        loaded = _load_json_arg(text)
        if not isinstance(loaded, list):
            raise ValueError("Expected a JSON array.")
        return [str(x).strip() for x in loaded if str(x).strip()]
    return [part.strip() for part in text.split(",") if part.strip()]


def cmd_record_benchmark_plan(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    paths["root"].mkdir(parents=True, exist_ok=True)
    ensure_git_info_exclude(cdir)

    prev = load_json(paths["custom_benchmark"], default={}) or {}
    prev_status_norm = str(prev.get("status", "")).strip().lower()
    force_unlock = bool(getattr(args, "force_unlock", False))
    if prev_status_norm == "locked" and not force_unlock:
        print(
            json.dumps(
                {
                    "valid": False,
                    "errors": [
                        "CUSTOM_BENCHMARK_ALREADY_LOCKED: custom_benchmark.json is already hash-locked. "
                        "Refusing to overwrite or unlock it via record-benchmark-plan. "
                        "Pass --force-unlock explicitly (with user approval) if you intend to redesign and re-lock it."
                    ],
                },
                indent=2,
            ),
            file=sys.stderr,
        )
        return 2

    errors: List[str] = []

    mode = str(getattr(args, "mode", "") or prev.get("mode") or "existing").strip().lower()
    if mode not in VALID_BENCHMARK_MODES:
        errors.append(f"Invalid --mode {mode!r}; expected one of {VALID_BENCHMARK_MODES}.")

    save_loc = str(getattr(args, "save_location", "") or prev.get("save_location") or "repo-benchmarks").strip().lower()
    if save_loc not in VALID_BENCHMARK_SAVE_LOCATIONS:
        errors.append(f"Invalid --save-location {save_loc!r}; expected one of {VALID_BENCHMARK_SAVE_LOCATIONS}.")

    direction = str(getattr(args, "custom_direction", "") or prev.get("custom_direction") or "minimize").strip().lower()
    if direction not in ("minimize", "maximize"):
        errors.append(f"Invalid --custom-direction {direction!r}; expected 'minimize' or 'maximize'.")

    confirmed_flag = bool(getattr(args, "confirmed", False) or prev.get("confirmed", False))
    explicit_status = str(getattr(args, "status", None) or "").strip().lower()
    if explicit_status:
        status = explicit_status
    else:
        inherited_status = "" if prev_status_norm == "locked" else prev_status_norm
        if mode == "existing" and confirmed_flag:
            status = inherited_status if inherited_status in ("ready", "confirmed") else "ready"
        else:
            status = inherited_status or "draft"

    if status == "locked":
        errors.append(
            "LOCK_VIA_LOCK_BENCHMARK_REQUIRED: --status locked is not allowed in record-benchmark-plan. "
            "Custom benchmarks MUST be calibrated (>= 4 runs) and SHA-256 hash-locked via 'dd_campaign.py lock-benchmark'."
        )
    elif status not in VALID_BENCHMARK_STATUSES:
        errors.append(f"Invalid --status {status!r}; expected one of {VALID_BENCHMARK_STATUSES}.")

    detected = prev.get("detected_benchmarks", [])
    if getattr(args, "detected_benchmarks", ""):
        try:
            raw_det = _load_json_arg(args.detected_benchmarks)
            if not isinstance(raw_det, list):
                errors.append("--detected-benchmarks must be a JSON array.")
            else:
                detected = raw_det
        except Exception as exc:
            errors.append(f"Invalid JSON for --detected-benchmarks: {exc}")

    try:
        selected_existing = (
            _parse_list_arg(args.selected_existing)
            if getattr(args, "selected_existing", "")
            else list(prev.get("selected_existing", []))
        )
    except Exception as exc:
        errors.append(f"Invalid --selected-existing: {exc}")
        selected_existing = []

    try:
        custom_files = (
            [_normalize_rel_path(p) for p in _parse_list_arg(args.custom_files)]
            if getattr(args, "custom_files", "")
            else list(prev.get("custom_files", []))
        )
    except Exception as exc:
        errors.append(f"Invalid --custom-files: {exc}")
        custom_files = []

    external_repos = prev.get("external_repos", [])
    if getattr(args, "external_repos", ""):
        try:
            raw_ext = _load_json_arg(args.external_repos)
            if isinstance(raw_ext, list):
                external_repos = raw_ext
            else:
                errors.append("--external-repos must be a JSON array (or CSV of URLs).")
        except Exception:
            external_repos = [{"url": u, "enabled": True} for u in _parse_list_arg(args.external_repos)]

    recommended_package = prev.get("recommended_package")
    if getattr(args, "recommended_package", ""):
        try:
            raw_pkg = _load_json_arg(args.recommended_package)
            if isinstance(raw_pkg, dict):
                recommended_package = raw_pkg
            else:
                errors.append("--recommended-package must be a JSON object.")
        except Exception as exc:
            errors.append(f"Invalid JSON for --recommended-package: {exc}")

    user_wait_moments = prev.get("user_wait_moments", [])
    if getattr(args, "user_wait_moments", ""):
        try:
            raw_waits = _load_json_arg(args.user_wait_moments)
            if isinstance(raw_waits, list):
                user_wait_moments = raw_waits
            else:
                errors.append("--user-wait-moments must be a JSON array.")
        except Exception as exc:
            errors.append(f"Invalid JSON for --user-wait-moments: {exc}")

    if errors:
        print(json.dumps({"valid": False, "errors": errors}, indent=2), file=sys.stderr)
        return 2

    now = utc_now()
    base_prev = dict(prev)
    if prev_status_norm == "locked" and force_unlock:
        base_prev.pop("locked_files", None)
        base_prev.pop("locked_at", None)
        base_prev["unlocked_at"] = now
    use_rec_arg = getattr(args, "use_recommended_package", None)
    inc_custom_arg = getattr(args, "include_custom", None)
    pub_gh_arg = getattr(args, "publish_to_github_at_end", None)
    record: Dict[str, Any] = {
        **base_prev,
        "mode": mode,
        "detected_benchmarks": detected,
        "recommended_package": recommended_package,
        "use_recommended_package": bool(use_rec_arg) if use_rec_arg is not None else bool(prev.get("use_recommended_package", mode != "existing")),
        "include_custom": bool(inc_custom_arg) if inc_custom_arg is not None else bool(prev.get("include_custom", False)),
        "external_repos": external_repos,
        "user_wait_moments": user_wait_moments,
        "publish_to_github_at_end": bool(pub_gh_arg) if pub_gh_arg is not None else bool(prev.get("publish_to_github_at_end", True)),
        "github_publish_repo_name": str(getattr(args, "github_publish_repo_name", "") or prev.get("github_publish_repo_name") or "").strip(),
        "selected_existing": selected_existing,
        "custom_name": str(getattr(args, "custom_name", "") or prev.get("custom_name") or "").strip(),
        "custom_workflow": str(getattr(args, "custom_workflow", "") or prev.get("custom_workflow") or "").strip(),
        "custom_metric": str(getattr(args, "custom_metric", "") or prev.get("custom_metric") or "").strip(),
        "custom_unit": str(getattr(args, "custom_unit", "") or prev.get("custom_unit") or "").strip(),
        "custom_direction": direction,
        "custom_workload": str(getattr(args, "custom_workload", "") or prev.get("custom_workload") or "").strip(),
        "custom_command": str(getattr(args, "custom_command", "") or prev.get("custom_command") or "").strip(),
        "custom_files": [p for p in custom_files if p],
        "save_location": save_loc,
        "status": status,
        "confirmed": confirmed_flag,
        "updated_at": now,
    }
    if mode == "existing" and status != "locked":
        record["locked_files"] = {}
    if record["confirmed"] and not record.get("confirmed_at"):
        record["confirmed_at"] = now

    save_json(paths["custom_benchmark"], record)
    print(json.dumps(record, indent=2))
    return 0


def cmd_lock_benchmark(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    prev = load_json(paths["custom_benchmark"], default={}) or {}
    prev_status_norm = str(prev.get("status", "")).strip().lower()
    force_unlock = bool(getattr(args, "force_unlock", False))
    if prev_status_norm == "locked" and not force_unlock:
        print(
            json.dumps(
                {
                    "valid": False,
                    "errors": [
                        "CUSTOM_BENCHMARK_ALREADY_LOCKED: custom_benchmark.json is already hash-locked. "
                        "Refusing to overwrite or re-lock it without --force-unlock. "
                        "Pass --force-unlock explicitly (with user approval) if you intend to replace the locked benchmark."
                    ],
                },
                indent=2,
            ),
            file=sys.stderr,
        )
        return 2

    paths["root"].mkdir(parents=True, exist_ok=True)
    ensure_git_info_exclude(cdir)

    repo_root = Path(args.repo_root).resolve()
    if not repo_root.is_dir():
        print(json.dumps({"valid": False, "errors": [f"--repo-root is not an existing directory: {repo_root}"]}, indent=2), file=sys.stderr)
        return 2

    command = str(args.command or "").strip()
    if not command:
        print(json.dumps({"valid": False, "errors": ["--command must be a non-empty repeatable benchmark command."]}, indent=2), file=sys.stderr)
        return 2

    try:
        raw_files = _parse_list_arg(args.files)
    except Exception as exc:
        print(json.dumps({"valid": False, "errors": [f"Invalid --files: {exc}"]}, indent=2), file=sys.stderr)
        return 2
    if not raw_files:
        print(json.dumps({"valid": False, "errors": ["--files must include at least one benchmark script or fixture path to hash-lock."]}, indent=2), file=sys.stderr)
        return 2

    try:
        raw_runs = _load_json_arg(args.calibration_runs)
    except Exception as exc:
        print(json.dumps({"valid": False, "errors": [f"Invalid JSON for --calibration-runs: {exc}"]}, indent=2), file=sys.stderr)
        return 2

    if not isinstance(raw_runs, list) or len(raw_runs) < 4:
        print(
            json.dumps(
                {
                    "valid": False,
                    "errors": [
                        "Calibration requires >= 4 untouched benchmark runs (--calibration-runs '[...]') to verify measurement stability before locking."
                    ],
                },
                indent=2,
            ),
            file=sys.stderr,
        )
        return 2

    runs: List[float] = []
    for r in raw_runs:
        try:
            v = float(r)
        except Exception:
            print(json.dumps({"valid": False, "errors": [f"Non-numeric calibration run value: {r!r}"]}, indent=2), file=sys.stderr)
            return 2
        if not math.isfinite(v):
            print(json.dumps({"valid": False, "errors": [f"Non-finite calibration run value: {r!r}"]}, indent=2), file=sys.stderr)
            return 2
        runs.append(v)

    mean_v = statistics.mean(runs)
    med_v = statistics.median(runs)
    stdev_v = statistics.stdev(runs) if len(runs) >= 2 else 0.0
    max_cv = float(getattr(args, "max_cv_pct", 15.0))
    if abs(mean_v) <= 1e-12:
        if stdev_v > 1e-12:
            cv_pct = 999.99
            stable = False
        else:
            cv_pct = 0.0
            stable = cv_pct <= max_cv
    else:
        cv_pct = abs(stdev_v / mean_v) * 100.0
        stable = cv_pct <= max_cv

    if not stable and not bool(getattr(args, "allow_noisy", False)):
        print(
            json.dumps(
                {
                    "valid": False,
                    "errors": [
                        f"Calibration variance too high: CV={cv_pct:.2f}% exceeds --max-cv-pct={max_cv:.2f}%. "
                        "Add warmup iterations, increase sample count, or pin workload determinism before locking (or pass --allow-noisy with user approval)."
                    ],
                    "calibration": {
                        "count": len(runs),
                        "runs": runs,
                        "mean": round(mean_v, 6),
                        "median": round(med_v, 6),
                        "stdev": round(stdev_v, 6),
                        "cv_pct": round(cv_pct, 3),
                        "max_cv_pct": max_cv,
                        "stable": False,
                    },
                },
                indent=2,
            ),
            file=sys.stderr,
        )
        return 2

    locked_files: Dict[str, str] = {}
    file_errors: List[str] = []
    for raw_f in raw_files:
        resolved = _resolve_contained_path(repo_root, raw_f)
        if resolved is None:
            file_errors.append(f"Benchmark file '{raw_f}' escapes --repo-root or contains invalid traversal.")
            continue
        if not resolved.is_file():
            file_errors.append(f"Benchmark file '{_normalize_rel_path(raw_f)}' does not exist under {repo_root}.")
            continue
        canonical_rel = resolved.relative_to(repo_root).as_posix()
        locked_files[canonical_rel] = _sha256_file_bytes(resolved)

    if file_errors:
        print(json.dumps({"valid": False, "errors": file_errors}, indent=2), file=sys.stderr)
        return 2

    # Anti-gaming guard: if contract.json already exists, reject any overlap with contract allowlist
    contract = load_json(paths["contract"])
    if isinstance(contract, dict) and contract.get("allowlist"):
        overlaps = _find_allowlist_benchmark_overlaps(
            locked_files,
            contract["allowlist"],
            repo_root=repo_root,
        )
        if overlaps:
            print(
                json.dumps(
                    {
                        "valid": False,
                        "errors": [
                            "ANTI_GAMING_ALLOWLIST_OVERLAP: Existing contract.json allowlist grants write access to custom benchmark file(s): "
                            + ", ".join(overlaps)
                            + ". Remove benchmark script/fixture paths from --allowlist before locking."
                        ],
                    },
                    indent=2,
                ),
                file=sys.stderr,
            )
            return 2

    now = utc_now()
    base_prev = dict(prev)
    if prev_status_norm == "locked" and force_unlock:
        base_prev["unlocked_at"] = now
    record: Dict[str, Any] = {
        **base_prev,
        "mode": prev.get("mode") if prev.get("mode") in VALID_BENCHMARK_MODES else "build-custom",
        "custom_name": str(getattr(args, "name", "") or prev.get("custom_name") or "Custom Benchmark Harness").strip(),
        "custom_metric": str(getattr(args, "metric", "") or prev.get("custom_metric") or "").strip(),
        "custom_unit": str(getattr(args, "unit", "") or prev.get("custom_unit") or "").strip(),
        "custom_direction": str(getattr(args, "direction", "") or prev.get("custom_direction") or "minimize").strip().lower(),
        "custom_workload": str(getattr(args, "workload", "") or prev.get("custom_workload") or "").strip(),
        "custom_command": command,
        "custom_files": sorted(locked_files.keys()),
        "save_location": str(getattr(args, "save_location", "") or prev.get("save_location") or "repo-benchmarks").strip().lower(),
        "repo_root": str(repo_root),
        "status": "locked",
        "confirmed": True,
        "locked_at": now,
        "updated_at": now,
        "locked_files": locked_files,
        "calibration": {
            "count": len(runs),
            "runs": runs,
            "mean": round(mean_v, 6),
            "median": round(med_v, 6),
            "stdev": round(stdev_v, 6),
            "cv_pct": round(cv_pct, 3),
            "max_cv_pct": max_cv,
            "stable": stable,
        },
    }
    save_json(paths["custom_benchmark"], record)
    print(json.dumps(record, indent=2))
    return 0


def cmd_record_criteria(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    paths["root"].mkdir(parents=True, exist_ok=True)
    ensure_git_info_exclude(cdir)

    ok, errors, goals_map = parse_optimization_goals(args.goals)
    if not ok:
        print(json.dumps({"valid": False, "errors": errors}, indent=2), file=sys.stderr)
        return 2

    per_target_tradeoffs: Dict[str, str] = {}
    if getattr(args, "per_target_tradeoffs", ""):
        try:
            raw_pt = _load_json_arg(args.per_target_tradeoffs)
        except Exception as exc:
            print(json.dumps({"valid": False, "errors": [f"Invalid JSON for --per-target-tradeoffs: {exc}"]}, indent=2), file=sys.stderr)
            return 2
        if not isinstance(raw_pt, dict):
            print(json.dumps({"valid": False, "errors": ["--per-target-tradeoffs must be a JSON object mapping target_id -> option_id."]}, indent=2), file=sys.stderr)
            return 2
        pt_errors: List[str] = []
        for k, v in raw_pt.items():
            if not isinstance(k, str) or not k.strip() or not isinstance(v, str) or not v.strip():
                pt_errors.append(f"Invalid per-target trade-off entry {k!r}: {v!r} (both target_id and option_id must be non-empty strings).")
            else:
                per_target_tradeoffs[k.strip()] = v.strip()
        if pt_errors:
            print(json.dumps({"valid": False, "errors": pt_errors}, indent=2), file=sys.stderr)
            return 2

    now = utc_now()
    selected_goals = [k for k in VALID_OPTIMIZATION_CRITERIA if goals_map[k]]
    record: Dict[str, Any] = {
        "confirmed": True,
        "confirmedAt": now,
        "updatedAt": now,
        "goals": goals_map,
        "selected_goals": selected_goals,
        "tradeoffPriority": args.tradeoff_priority,
        "tradeoff_priority": args.tradeoff_priority,
        "notes": str(args.notes or "").strip(),
        "perTargetTradeoffs": per_target_tradeoffs,
        "per_target_tradeoffs": per_target_tradeoffs,
    }
    save_json(paths["optimization_criteria"], record)
    print(json.dumps(record, indent=2))
    return 0


def _resolve_campaign_repo_root(cdir: Path, explicit_repo_root: str = "") -> str:
    """Resolve owning repository root from explicit flag or sibling campaign metadata files."""
    if explicit_repo_root and str(explicit_repo_root).strip():
        try:
            return str(Path(str(explicit_repo_root).strip()).expanduser().resolve())
        except Exception:
            return str(explicit_repo_root).strip()
    for fname in (
        "custom_benchmark.json",
        "contract.json",
        "campaign_meta.json",
        "research_dossier.json",
        "discovery_catalog.json",
    ):
        data = load_json(cdir / fname, default=None)
        if isinstance(data, dict):
            cand = str(data.get("repo_root") or data.get("project_path") or "").strip()
            if cand:
                try:
                    return str(Path(cand).expanduser().resolve())
                except Exception:
                    return cand
    return ""


def cmd_record_research(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    paths["root"].mkdir(parents=True, exist_ok=True)
    ensure_git_info_exclude(cdir)

    raw_survey = _load_json_arg(args.codebase_survey)
    raw_findings = _load_json_arg(args.research_findings)
    raw_rejected = _load_json_arg(args.rejected_ideas) if args.rejected_ideas else []

    ok, errors, dossier = validate_research_dossier(
        scope=args.scope,
        survey=raw_survey,
        findings=raw_findings,
        rejected_ideas=raw_rejected,
    )
    if not ok:
        print(json.dumps({"valid": False, "errors": errors}, indent=2), file=sys.stderr)
        return 2

    dossier["platform"] = args.platform
    repo_root = _resolve_campaign_repo_root(cdir, getattr(args, "repo_root", ""))
    if repo_root:
        dossier["repo_root"] = repo_root
    dossier["notes"] = args.notes or ""
    save_json(paths["research_dossier"], dossier)
    print(json.dumps(dossier, indent=2))
    return 0


def cmd_record_discovery(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    paths["root"].mkdir(parents=True, exist_ok=True)
    ensure_git_info_exclude(cdir)

    # Hard Machine Gate: Mandatory Phase 00A/00B deep codebase survey + external research MUST precede discovery!
    dossier = load_json(paths["research_dossier"], default=None)
    if not dossier or not isinstance(dossier, dict):
        print(
            json.dumps(
                {
                    "valid": False,
                    "gate": "MANDATORY_DEEP_RESEARCH_REQUIRED",
                    "errors": [
                        "BLOCKED: Mandatory Phase 00A/00B deep codebase survey & external research dossier "
                        "(research_dossier.json) is missing. Study the codebase and run deep external research "
                        "first, then persist it via 'dd_campaign.py record-research' BEFORE calling 'record-discovery'."
                    ],
                },
                indent=2,
            ),
            file=sys.stderr,
        )
        return 2

    ok_res, res_errors, _ = validate_research_dossier(
        scope=dossier.get("scope", "entire-app"),
        survey=dossier.get("codebase_survey", {}),
        findings=dossier.get("research_findings", []),
        rejected_ideas=dossier.get("rejected_ideas", []),
    )
    if not ok_res:
        print(
            json.dumps(
                {
                    "valid": False,
                    "gate": "MANDATORY_DEEP_RESEARCH_INVALID",
                    "errors": [f"Existing research_dossier.json failed validation: {e}" for e in res_errors],
                },
                indent=2,
            ),
            file=sys.stderr,
        )
        return 2

    valid_research_ids = [f["id"] for f in dossier.get("research_findings", []) if f.get("id")]
    raw_items = _load_json_arg(args.items)
    ok, errors, normalized = validate_discovery_items(raw_items, valid_research_ids=valid_research_ids)
    if not ok:
        print(json.dumps({"valid": False, "errors": errors}, indent=2), file=sys.stderr)
        return 2

    fleet_size = int(args.fleet_size)
    enriched: List[Dict[str, Any]] = []
    item_by_id: Dict[str, Dict[str, Any]] = {}
    total_hours = 0.0
    for item in normalized:
        est = estimate_neon_budget(item["estimated_hours"], fleet_size=fleet_size, cache_hit_rate=args.cache_hit_rate)
        total_hours += item["estimated_hours"]
        entry = {**item, "budget_estimate": est}
        enriched.append(entry)
        item_by_id[item["id"]] = entry

    # Validate & enrich tiered optimization packages (Option A / Option B / Option C...)
    enriched_options: List[Dict[str, Any]] = []
    if args.options:
        raw_options = _load_json_arg(args.options)
        opt_errors: List[str] = []
        for idx, opt in enumerate(raw_options):
            oid = str(opt.get("id", "")).strip()
            label = str(opt.get("label", "")).strip()
            scope = str(opt.get("scope_summary", "")).strip()
            inc = opt.get("includes_items", [])
            if not oid or not label or not scope:
                opt_errors.append(f"Option {idx}: requires 'id', 'label', and 'scope_summary'")
                continue
            missing = [iid for iid in inc if iid not in item_by_id]
            if missing:
                opt_errors.append(f"Option '{oid}': references unknown item id(s): {missing}")
                continue
            opt_fleet = int(opt.get("fleet_size", fleet_size))
            opt_hours = float(
                opt.get("estimated_hours", sum(item_by_id[iid]["estimated_hours"] for iid in inc) or 1.0)
            )
            opt_est = estimate_neon_budget(opt_hours, fleet_size=opt_fleet, cache_hit_rate=args.cache_hit_rate)
            enriched_options.append({
                "id": oid,
                "label": label,
                "scope_summary": scope,
                "includes_items": inc,
                "extends_option": opt.get("extends_option", ""),
                "estimated_hours": round(opt_hours, 2),
                "fleet_size": opt_fleet,
                "may_affect_output_quality": any(item_by_id[iid]["may_affect_output_quality"] for iid in inc),
                "quality_policy": "LOSSLESS_REQUIRED_BY_DEFAULT",
                "budget_estimate": opt_est,
            })
        if opt_errors:
            print(json.dumps({"valid": False, "errors": opt_errors}, indent=2), file=sys.stderr)
            return 2

    assembly_addon_out: Optional[Dict[str, Any]] = None
    if args.assembly_addon and args.platform != "web":
        raw_asm = _load_json_arg(args.assembly_addon)
        asm_hours = float(raw_asm.get("extra_hours", 2.5))
        asm_fleet = int(raw_asm.get("fleet_size", 2))
        asm_est = estimate_neon_budget(asm_hours, fleet_size=asm_fleet, cache_hit_rate=args.cache_hit_rate)
        raw_missing = raw_asm.get("prerequisites_missing", [])
        if isinstance(raw_missing, str):
            raw_missing = [raw_missing] if raw_missing.strip() else []
        toolchain_ready = bool(raw_asm.get("toolchain_ready", len(raw_missing) == 0))
        assembly_addon_out = {
            "enabled_by_default": False,
            "user_explicit_opt_in_required": True,
            "platform": args.platform,
            "backend": str(raw_asm.get("backend", "Lean 4 Arm64 Kernel-Checked Equivalence (build-time .s)")),
            "summary": str(raw_asm.get("summary", "Rewrite eligible pure-CPU hot loops in verified assembly (100% mathematically lossless).")),
            "eligible_functions": raw_asm.get("eligible_functions", []),
            "toolchain_ready": toolchain_ready,
            "prerequisites_missing": list(raw_missing),
            "install_hint": str(raw_asm.get("install_hint", "")),
            "extra_hours": round(asm_hours, 2),
            "fleet_size": asm_fleet,
            "budget_estimate": asm_est,
            "token_notice": (
                "OPTIONAL EXTRA TOKENS: Assembly-level formal verification requires additional weekly tokens "
                "(estimates only — could take far fewer or far more). Only enabled if you explicitly opt in."
            ),
        }

    all_est = estimate_neon_budget(total_hours, fleet_size=fleet_size, cache_hit_rate=args.cache_hit_rate)
    repo_root = _resolve_campaign_repo_root(cdir, getattr(args, "repo_root", ""))
    catalog = {
        "captured_at": utc_now(),
        "platform": args.platform,
        "required_model": REQUIRED_MODEL,
        "fleet_size": fleet_size,
        "research_provenance": {
            "captured_at": dossier.get("captured_at"),
            "scope": dossier.get("scope", "entire-app"),
            **(dossier.get("stats") or {}),
        },
        "items": enriched,
        "options": enriched_options,
        "assembly_addon": assembly_addon_out,
        "optimize_everything_estimate": all_est,
        "notes": args.notes or "",
    }
    if repo_root:
        catalog["repo_root"] = repo_root
    save_json(paths["discovery"], catalog)
    print(json.dumps(catalog, indent=2))
    return 0


def cmd_estimate_budget(args: argparse.Namespace) -> int:
    est = estimate_neon_budget(
        wall_hours=args.hours,
        fleet_size=args.fleet_size,
        cache_hit_rate=args.cache_hit_rate,
        overhead_multiplier=args.overhead,
        num_targets=args.num_targets,
    )
    print(json.dumps(est, indent=2))
    return 0


def cmd_init(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    if paths["contract"].exists() and not args.force:
        print(f"ERROR: Campaign already exists at {cdir}. Use --force to reinitialize.", file=sys.stderr)
        return 1

    paths["root"].mkdir(parents=True, exist_ok=True)
    ensure_git_info_exclude(cdir)
    paths["baseline_artifacts"].mkdir(parents=True, exist_ok=True)
    paths["snapshots"].mkdir(parents=True, exist_ok=True)
    paths["verification_receipts"].mkdir(parents=True, exist_ok=True)
    paths["trajectories"].mkdir(parents=True, exist_ok=True)

    # Anti-gaming guard: reject any --allowlist pattern matching hash-locked custom benchmark files
    custom_bench = load_json(paths["custom_benchmark"])
    if isinstance(custom_bench, dict) and str(custom_bench.get("status", "")).strip().lower() == "locked":
        locked_files = custom_bench.get("locked_files") or {}
        overlaps = _find_allowlist_benchmark_overlaps(
            locked_files,
            args.allowlist,
            repo_root=Path(args.repo_root).resolve(),
        )
        if overlaps:
            print(
                json.dumps(
                    {
                        "valid": False,
                        "errors": [
                            "ANTI_GAMING_ALLOWLIST_OVERLAP: --allowlist grants write access to hash-locked custom benchmark file(s): "
                            + ", ".join(overlaps)
                            + ". Remove benchmark script/fixture paths from --allowlist so workers cannot modify the measurement harness."
                        ],
                    },
                    indent=2,
                ),
                file=sys.stderr,
            )
            return 2

    if getattr(args, "has_ui", False) and getattr(args, "no_ui", False):
        print("ERROR: Cannot pass both --has-ui and --no-ui.", file=sys.stderr)
        return 2

    # Safeguard 1: Auto-enable UI parity checks on all GUI platforms (web, macos, windows, ios) unless --no-ui is explicit!
    has_ui = (
        True
        if getattr(args, "has_ui", False)
        else (False if getattr(args, "no_ui", False) else (args.platform in UI_PLATFORMS))
    )

    # Safeguard 2: Mechanically require executable surrounding-feature & UI parity check commands at init!
    surrounding_cmd = str(args.surrounding_check_cmd or "").strip()
    ui_cmd = str(args.ui_check_cmd or "").strip()
    init_errors: List[str] = []
    if not surrounding_cmd:
        init_errors.append(
            "MISSING_SURROUNDING_CHECK_CMD: --surrounding-check-cmd is required so every optimization iteration "
            "mechanically verifies existing features are not broken."
        )
    if has_ui and not ui_cmd:
        init_errors.append(
            f"MISSING_UI_CHECK_CMD: UI parity is enforced (has_ui=True for platform='{args.platform}'); "
            "--ui-check-cmd is required (or pass --no-ui ONLY if this project truly has no UI)."
        )
    if init_errors:
        print(json.dumps({"valid": False, "errors": init_errors}, indent=2), file=sys.stderr)
        return 2

    caps = {
        "max_hours": args.max_hours,
        "max_true_evals": args.max_true_evals,
        "max_ultra_5x_pct": args.max_ultra_5x_pct,
        "max_ultra_20x_pct": args.max_ultra_20x_pct,
    }

    contract = {
        "created_at": utc_now(),
        "project_name": args.project_name,
        "platform": args.platform,
        "repo_root": str(Path(args.repo_root).resolve()),
        "required_model": REQUIRED_MODEL,
        "model_policy": "gemini-4-neon-only-inherit",
        "assembly_addon_enabled": bool(args.enable_assembly_addon),
        "metric_name": args.metric_name,
        "direction": args.direction,
        "scale_mode": args.scale_mode,
        "true_eval_cmd": args.true_eval_cmd,
        "correctness_cmd": str(args.correctness_cmd or "").strip(),
        "surrounding_check_cmd": surrounding_cmd,
        "ui_check_cmd": ui_cmd,
        "quality_check_cmd": str(args.quality_check_cmd or "").strip(),
        "has_ui": has_ui,
        "allow_quality_degradation": bool(args.allow_quality_degradation),
        "allowlist": args.allowlist,
        "integrity_mode": args.integrity_mode,
        "domain_profile": args.domain_profile,
        "budget_hours": args.budget_hours,
        "fleet_size": args.fleet_size,
        "caps": caps,
        "max_repair_attempts": args.max_repair_attempts,
        "fidelity_tau_min": args.tau_min,
        "fidelity_alpha": args.alpha,
        "fidelity_min_states": args.min_states,
        "frozen": True,
    }
    save_json(paths["contract"], contract)
    save_json(paths["yardsticks"], {})
    save_json(paths["workers"], {})
    paths["ledger"].touch(exist_ok=True)
    paths["yardstick_evals"].touch(exist_ok=True)
    _scaffold_living_memory(paths, contract)

    est = estimate_neon_budget(args.budget_hours, fleet_size=args.fleet_size)
    print(json.dumps({
        "status": "initialized",
        "campaign_dir": str(cdir),
        "contract": contract,
        "budget_estimate": est,
    }, indent=2))
    return 0


def cmd_record_baseline(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    contract = load_json(paths["contract"])
    if not contract:
        print(f"ERROR: No contract.json at {cdir}", file=sys.stderr)
        return 1

    surrounding = json.loads(args.surrounding_features) if args.surrounding_features else []
    ui_checks = json.loads(args.ui_checks) if args.ui_checks else []
    quality_checks = json.loads(args.quality_checks) if args.quality_checks else []

    base_errors: List[str] = []
    if not surrounding:
        base_errors.append(
            "MISSING_SURROUNDING_FEATURES_BASELINE: You must supply at least one verified surrounding feature check via --surrounding-features."
        )
    if contract.get("has_ui") and not ui_checks:
        base_errors.append(
            "MISSING_UI_CHECKS_BASELINE: Contract has has_ui=true; you must supply at least one verified UI check via --ui-checks."
        )
    if not contract.get("allow_quality_degradation", False) and not quality_checks:
        base_errors.append(
            "MISSING_QUALITY_CHECKS_BASELINE: Lossless output quality is enforced; you must supply at least one verified quality check via --quality-checks."
        )
    if base_errors:
        print(json.dumps({"valid": False, "errors": base_errors}, indent=2), file=sys.stderr)
        return 2

    all_surr_ok = all(bool(item.get("verified_on_baseline", False)) for item in surrounding)
    all_ui_ok = all(bool(item.get("verified_on_baseline", False)) for item in ui_checks) if ui_checks else (not contract.get("has_ui"))
    all_qual_ok = all(bool(item.get("verified_on_baseline", False)) for item in quality_checks) if quality_checks else bool(contract.get("allow_quality_degradation", False))

    manifest = {
        "captured_at": utc_now(),
        "baseline_snapshot_hash": args.baseline_snapshot_hash,
        "has_ui": bool(contract.get("has_ui")),
        "allow_quality_degradation": bool(contract.get("allow_quality_degradation", False)),
        "surrounding_features": surrounding,
        "ui_checks": ui_checks,
        "quality_checks": quality_checks,
        "baseline_console_errors": args.baseline_console_errors,
        "baseline_network_errors": args.baseline_network_errors,
        "baseline_verified": bool(all_surr_ok and all_ui_ok and all_qual_ok and not args.unverified),
        "notes": args.notes or "",
    }
    save_json(paths["baseline_manifest"], manifest)
    print(json.dumps(manifest, indent=2))
    return 0


def cmd_snapshot(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    contract = load_json(paths["contract"])
    if not contract:
        print(f"ERROR: No contract.json at {cdir}", file=sys.stderr)
        return 1

    worktree = Path(args.worktree).resolve()
    snap_hash, files = hash_allowlisted_files(worktree, contract["allowlist"])
    snap_dir = paths["snapshots"] / snap_hash
    snap_dir.mkdir(parents=True, exist_ok=True)

    diff_path = snap_dir / "allowlist.patch"
    diff_stat = ""
    if (worktree / ".git").exists():
        res = subprocess.run(
            ["git", "-C", str(worktree), "diff", "--"] + contract["allowlist"],
            capture_output=True, text=True, check=False,
        )
        diff_path.write_text(res.stdout, encoding="utf-8")
        stat_res = subprocess.run(
            ["git", "-C", str(worktree), "diff", "--stat", "--"] + contract["allowlist"],
            capture_output=True, text=True, check=False,
        )
        diff_stat = stat_res.stdout.strip()

    meta = {
        "snapshot_hash": snap_hash,
        "captured_at": utc_now(),
        "worktree": str(worktree),
        "file_count": len(files),
        "files": files,
        "diff_stat": diff_stat,
        "label": args.label or "",
    }
    save_json(snap_dir / "manifest.json", meta)
    print(json.dumps(meta, indent=2))
    return 0


def cmd_register_yardstick(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    contract = load_json(paths["contract"], default={}) or {}
    require_lossless = not bool(contract.get("allow_quality_degradation", False))
    y_errors: List[str] = []
    if not args.includes_regression_smoke:
        y_errors.append(
            "YARDSTICK_REGRESSION_SMOKE_REQUIRED: Every inner-loop worker yardstick MUST include a fast local "
            "feature/UI regression smoke check (--includes-regression-smoke) so broken behavior is caught immediately."
        )
    if require_lossless and not args.includes_quality_guard:
        y_errors.append(
            "YARDSTICK_QUALITY_GUARD_REQUIRED: Lossless quality is enforced; every worker yardstick MUST include "
            "a local quality parity guard (--includes-quality-guard)."
        )
    if y_errors:
        print(json.dumps({"valid": False, "errors": y_errors}, indent=2), file=sys.stderr)
        return 2
    yardsticks = load_json(paths["yardsticks"], default={})
    speedup_r = (args.true_eval_sec / args.yardstick_sec) if args.yardstick_sec > 0 else 1.0
    w_t = float(args.w_t)
    amdahl_ceiling_x = round(min(1.0 / max(1.0 - w_t, 1e-6), 10.0), 2) if 0.0 <= w_t < 1.0 else 10.0
    yardsticks[args.yardstick_id] = {
        "yardstick_id": args.yardstick_id,
        "target_id": args.target_id,
        "worker_id": args.worker_id,
        "kind": args.kind,
        "w_t": w_t,
        "amdahl_ceiling_x": amdahl_ceiling_x,
        "script_path": args.script_path or "",
        "yardstick_sec": args.yardstick_sec,
        "true_eval_sec": args.true_eval_sec,
        "speedup_ratio_r": round(speedup_r, 2),
        "includes_regression_smoke": bool(args.includes_regression_smoke),
        "includes_quality_guard": bool(args.includes_quality_guard),
        "registered_at": utc_now(),
        "notes": args.notes or "",
    }
    save_json(paths["yardsticks"], yardsticks)

    workers = load_json(paths["workers"], default={})
    workers[args.worker_id] = {
        "worker_id": args.worker_id,
        "target_id": args.target_id,
        "yardstick_id": args.yardstick_id,
        "status": "active",
        "updated_at": utc_now(),
    }
    save_json(paths["workers"], workers)

    print(json.dumps(yardsticks[args.yardstick_id], indent=2))
    return 0


def cmd_record_yardstick_eval(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    rec = {
        "timestamp": utc_now(),
        "yardstick_id": args.yardstick_id,
        "worker_id": args.worker_id,
        "snapshot_hash": args.snapshot_hash,
        "yardstick_score": args.score,
        "correctness_ok": not args.failed,
        "eval_seconds": args.seconds,
        "notes": args.notes or "",
    }
    append_jsonl(paths["yardstick_evals"], rec)
    print(json.dumps(rec, indent=2))
    return 0


def cmd_record_eval(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    contract = load_json(paths["contract"])
    if not contract:
        print(f"ERROR: No contract.json at {cdir}", file=sys.stderr)
        return 1

    entries = read_jsonl(paths["ledger"])
    ok, errs = verify_ledger_chain(entries)
    if not ok:
        print(f"ERROR: Existing ledger failed integrity check: {errs}", file=sys.stderr)
        return 2

    custom_bench = load_json(paths["custom_benchmark"])
    if custom_bench is not None:
        bench_worktree = _resolve_benchmark_worktree(None, primary=contract, secondary=custom_bench)
        bench_ok, bench_errors = _verify_locked_benchmark_integrity(
            custom_bench,
            [],
            worktree=bench_worktree,
        )
        if not bench_ok:
            print(
                json.dumps(
                    {
                        "valid": False,
                        "custom_benchmark_integrity_valid": False,
                        "errors": bench_errors,
                    },
                    indent=2,
                ),
                file=sys.stderr,
            )
            return 2

    baseline_manifest = load_json(paths["baseline_manifest"])
    has_ui = bool(contract.get("has_ui", False))
    require_lossless = not bool(contract.get("allow_quality_degradation", False))

    if args.target_id != "baseline" and (not baseline_manifest or not baseline_manifest.get("baseline_verified")):
        print(
            "ERROR: Phase 0 baseline_manifest.json is missing or unverified. "
            "Capture and verify existing-state functionality, UI & quality on untouched x_0 using `record-baseline` first.",
            file=sys.stderr,
        )
        return 2

    sub_metrics: Dict[str, float] = json.loads(args.sub_metrics) if args.sub_metrics else {}
    func_failures: List[str] = json.loads(args.func_failures) if args.func_failures else []
    ui_failures: List[str] = json.loads(args.ui_failures) if args.ui_failures else []
    quality_failures: List[str] = json.loads(args.quality_failures) if args.quality_failures else []

    score = args.score
    if score is None and sub_metrics and not args.failed:
        score = compute_geomean(list(sub_metrics.values()))

    internal_score = score
    if score is not None and args.raw_minimize and not args.failed:
        if contract.get("scale_mode") == "ratio":
            if score <= 0.0:
                print("ERROR: --raw-minimize in ratio mode requires positive raw score.", file=sys.stderr)
                return 1
            internal_score = 1.0 / score
        else:
            internal_score = -score

    unit_ok = not args.failed
    func_parity_ok = not args.func_failed and (len(func_failures) == 0)
    quality_parity_ok = not args.quality_failed and (len(quality_failures) == 0)

    ui_parity_ok: Optional[bool]
    if has_ui:
        ui_parity_ok = (not args.ui_failed) and (len(ui_failures) == 0)
        if unit_ok and not args.ui_failed and not args.ui_verified and args.target_id != "baseline":
            print(
                "ERROR: Contract has has_ui=true. Clean-room Evaluator MUST explicitly pass "
                "--ui-verified (when UI parity passed) or --ui-failed (when UI regressed).",
                file=sys.stderr,
            )
            return 2
    else:
        ui_parity_ok = None if (not args.ui_failed and not args.ui_verified) else (not args.ui_failed)

    if unit_ok and not args.func_failed and not args.func_verified and args.target_id != "baseline":
        print(
            "ERROR: Clean-room Evaluator MUST explicitly pass --func-verified (when surrounding "
            "functionality parity passed) or --func-failed (when surrounding functionality regressed).",
            file=sys.stderr,
        )
        return 2

    if require_lossless and unit_ok and not args.quality_failed and not args.quality_verified and args.target_id != "baseline":
        print(
            "ERROR: Lossless output quality is enforced (allow_quality_degradation=false). "
            "Clean-room Evaluator MUST explicitly pass --quality-verified or --quality-failed.",
            file=sys.stderr,
        )
        return 2

    audit_ok = not args.audit_failed
    quality_ok_for_gate = quality_parity_ok if require_lossless else True
    overall_correct = bool(unit_ok and func_parity_ok and (ui_parity_ok is not False) and quality_ok_for_gate and audit_ok)

    # Safeguard 3: Mechanically enforce executed per-iteration verification receipt on every non-baseline passing eval!
    receipt_hash_used = ""
    if args.target_id != "baseline":
        rcpt_ok, rcpt_errs, rcpt = verify_iteration_receipt(
            paths["verification_receipts"],
            contract,
            args.snapshot_hash,
            require_pass=overall_correct,
        )
        if overall_correct and not rcpt_ok:
            print(
                json.dumps(
                    {
                        "valid": False,
                        "gate": "PER_ITERATION_VERIFICATION_REQUIRED",
                        "errors": rcpt_errs,
                    },
                    indent=2,
                ),
                file=sys.stderr,
            )
            return 2
        if isinstance(rcpt, dict) and rcpt.get("receipt_hash"):
            receipt_hash_used = str(rcpt["receipt_hash"])

    regression_status = "NONE"
    if unit_ok and audit_ok and require_lossless and not quality_parity_ok:
        regression_status = "QUALITY_DEGRADATION_REJECTED"
    elif unit_ok and audit_ok and (not func_parity_ok or ui_parity_ok is False):
        regression_status = "REGRESSION_NEEDS_REPAIR"
    elif not unit_ok:
        regression_status = "UNIT_OR_CORRECTNESS_FAIL"
    elif not audit_ok:
        regression_status = "AUDIT_REJECTED"

    prev_hash = entries[-1]["entry_hash"] if entries else "GENESIS"
    entry: Dict[str, Any] = {
        "seq": len(entries),
        "timestamp": utc_now(),
        "prev_hash": prev_hash,
        "actor": args.actor,
        "target_id": args.target_id,
        "yardstick_id": args.yardstick_id or "",
        "snapshot_hash": args.snapshot_hash,
        "parent_snapshot": args.parent_snapshot or "",
        "repair_root_snapshot": args.repair_root_snapshot or "",
        "repair_attempt": args.repair_attempt,
        "unit_ok": unit_ok,
        "func_parity_ok": func_parity_ok,
        "ui_parity_ok": ui_parity_ok,
        "quality_parity_ok": quality_parity_ok,
        "func_failures": func_failures,
        "ui_failures": ui_failures,
        "quality_failures": quality_failures,
        "audit_passed": audit_ok,
        "verification_receipt_hash": receipt_hash_used,
        "correctness_ok": overall_correct,
        "regression_status": regression_status,
        "true_score": internal_score if overall_correct else None,
        "perf_candidate_score": internal_score if unit_ok else None,
        "raw_score": score,
        "sub_metrics": sub_metrics,
        "eval_seconds": args.seconds,
        "notes": args.notes or "",
    }
    entry["entry_hash"] = compute_entry_hash(entry)
    append_jsonl(paths["ledger"], entry)

    out: Dict[str, Any] = {"recorded": entry}
    all_entries = entries + [entry]
    out["cap_status"] = check_campaign_caps(contract, all_entries)
    if args.yardstick_id:
        yevals = read_jsonl(paths["yardstick_evals"])
        out["fidelity_test"] = run_fidelity_test(
            all_entries, yevals, args.yardstick_id,
            scale_mode=contract.get("scale_mode", "ratio"),
            tau_min=float(contract.get("fidelity_tau_min", 0.5)),
            alpha=float(contract.get("fidelity_alpha", 0.05)),
            min_states=int(contract.get("fidelity_min_states", 6)),
        )
    print(json.dumps(out, indent=2))
    return 0


def cmd_fidelity_test(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    contract = load_json(paths["contract"]) or {}
    ledger = read_jsonl(paths["ledger"])
    yevals = read_jsonl(paths["yardstick_evals"])

    res = run_fidelity_test(
        ledger,
        yevals,
        args.yardstick_id,
        scale_mode=args.scale_mode or contract.get("scale_mode", "ratio"),
        tau_min=args.tau_min if args.tau_min is not None else float(contract.get("fidelity_tau_min", 0.5)),
        alpha=args.alpha if args.alpha is not None else float(contract.get("fidelity_alpha", 0.05)),
        min_states=args.min_states if args.min_states is not None else int(contract.get("fidelity_min_states", 6)),
        mc_perms=args.mc_perms,
    )
    print(json.dumps(res, indent=2))
    return 0


def cmd_set_goals(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    contract = load_json(paths["contract"]) or {}
    direction = args.direction or contract.get("direction", "maximize")
    fleet_size = int(args.fleet_size or contract.get("fleet_size", 4))

    modest_delta = compute_goal_delta(args.baseline_value, args.modest_target, direction)
    ambitious_delta = compute_goal_delta(args.baseline_value, args.ambitious_target, direction)
    if modest_delta["pct_improvement"] <= 0.0 or ambitious_delta["pct_improvement"] <= 0.0:
        print(
            f"ERROR: Targets must improve over baseline {args.baseline_value} for direction={direction}.",
            file=sys.stderr,
        )
        return 2

    modest_est = estimate_neon_budget(args.modest_hours, fleet_size=fleet_size, cache_hit_rate=args.cache_hit_rate)
    ambitious_est = estimate_neon_budget(args.ambitious_hours, fleet_size=fleet_size, cache_hit_rate=args.cache_hit_rate)

    project_forecasts: List[Dict[str, Any]] = []
    if getattr(args, "project_forecasts", ""):
        raw_pf = _load_json_arg(args.project_forecasts)
        for idx, pf in enumerate(raw_pf):
            pf_entry = dict(pf)
            if "criteria_impacts" in pf_entry and pf_entry["criteria_impacts"] is not None:
                ci_errs, norm_ci = _validate_criteria_impacts(
                    pf_entry["criteria_impacts"],
                    context=f"project_forecasts[{idx}] ({pf_entry.get('id', idx)})",
                )
                if ci_errs:
                    print(json.dumps({"valid": False, "errors": ci_errs}, indent=2), file=sys.stderr)
                    return 2
                pf_entry["criteria_impacts"] = norm_ci
            if "tradeoff_note" in pf_entry and pf_entry["tradeoff_note"] is not None:
                if not isinstance(pf_entry["tradeoff_note"], str):
                    print(
                        json.dumps(
                            {
                                "valid": False,
                                "errors": [f"project_forecasts[{idx}]: tradeoff_note must be a string."],
                            },
                            indent=2,
                        ),
                        file=sys.stderr,
                    )
                    return 2
                tn_clean = pf_entry["tradeoff_note"].strip()
                if tn_clean:
                    pf_entry["tradeoff_note"] = tn_clean
                else:
                    pf_entry.pop("tradeoff_note", None)
            pf_fleet = int(pf_entry.get("fleet_size", fleet_size))
            mh = pf_entry.get("est_hours_modest") if pf_entry.get("est_hours_modest") is not None else pf_entry.get("modest_hours")
            ah = pf_entry.get("est_hours_ambitious") if pf_entry.get("est_hours_ambitious") is not None else pf_entry.get("ambitious_hours")
            if mh is not None:
                pf_entry["est_hours_modest"] = round(float(mh), 2)
                pf_entry["modest_hours"] = round(float(mh), 2)
                pf_entry["modest_budget"] = estimate_neon_budget(
                    float(mh),
                    fleet_size=pf_fleet,
                    cache_hit_rate=args.cache_hit_rate,
                )
            if ah is not None:
                pf_entry["est_hours_ambitious"] = round(float(ah), 2)
                pf_entry["ambitious_hours"] = round(float(ah), 2)
                pf_entry["ambitious_budget"] = estimate_neon_budget(
                    float(ah),
                    fleet_size=pf_fleet,
                    cache_hit_rate=args.cache_hit_rate,
                )
            if not pf_entry.get("baseline_label") and pf_entry.get("baseline_display"):
                pf_entry["baseline_label"] = pf_entry["baseline_display"]
            if not pf_entry.get("modest_label") and pf_entry.get("modest_display"):
                pf_entry["modest_label"] = pf_entry["modest_display"]
            if not pf_entry.get("ambitious_label") and pf_entry.get("ambitious_display"):
                pf_entry["ambitious_label"] = pf_entry["ambitious_display"]
            if not pf_entry.get("roi_note") and pf_entry.get("expected_gain_summary"):
                pf_entry["roi_note"] = pf_entry["expected_gain_summary"]
            if "recommended" not in pf_entry:
                verdict_low = str(pf_entry.get("roi_verdict", "")).strip().lower()
                pf_entry["recommended"] = not (verdict_low in ("low", "skip") or "skip" in verdict_low or "low" in verdict_low)
            project_forecasts.append(pf_entry)

    goals = {
        "created_at": utc_now(),
        "required_model": REQUIRED_MODEL,
        "metric_name": args.metric_name or contract.get("metric_name", "metric"),
        "unit": args.unit,
        "direction": direction,
        "baseline_value": round(args.baseline_value, 6),
        "selected_goal": None,
        "estimate_disclaimer": (
            "IMPORTANT: Weekly token percentage and hour figures are rough estimates only — "
            "reaching either goal could take far fewer or far more tokens depending on code complexity, "
            "benchmark duration, and cache hit rates. Verify live quota anytime with `/usage`."
        ),
        "modest": {
            "label": "Modest Goal",
            **modest_delta,
            "rationale": args.modest_rationale,
            "estimated_hours": round(args.modest_hours, 2),
            "budget_estimate": modest_est,
        },
        "ambitious": {
            "label": "Ambitious Goal",
            **ambitious_delta,
            "rationale": args.ambitious_rationale,
            "estimated_hours": round(args.ambitious_hours, 2),
            "budget_estimate": ambitious_est,
        },
        "project_forecasts": project_forecasts,
    }
    tradeoff_summary = str(getattr(args, "tradeoff_summary", "") or "").strip()
    if tradeoff_summary:
        goals["tradeoff_summary"] = tradeoff_summary
    save_json(paths["goals"], goals)
    if paths["baseline_progress"].exists():
        bp = load_json(paths["baseline_progress"], default={}) or {}
        bp["status"] = "completed"
        bp["updated_at"] = utc_now()
        bp["message"] = "Baselines complete — review measured ROI & confirm budget below."
        if bp.get("total"):
            bp["completed"] = bp["total"]
        if isinstance(bp.get("project_statuses"), dict):
            bp["project_statuses"] = {k: "done" for k in bp["project_statuses"]}
        save_json(paths["baseline_progress"], bp)
    print(json.dumps(goals, indent=2))
    return 0


def cmd_select_goal(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    goals = load_json(paths["goals"])
    if not goals:
        print(f"ERROR: No goals.json at {cdir}. Run `set-goals` after baseline measurement first.", file=sys.stderr)
        return 1
    if args.choice == "custom":
        if args.custom_target is None:
            print("ERROR: --custom-target is required when --choice custom.", file=sys.stderr)
            return 1
        delta = compute_goal_delta(float(goals["baseline_value"]), float(args.custom_target), goals["direction"])
        goals["custom"] = {
            "label": "Custom Goal",
            **delta,
            "rationale": args.notes or "User-specified custom optimization target.",
        }
    goals["selected_goal"] = args.choice
    goals["selected_at"] = utc_now()
    save_json(paths["goals"], goals)
    if paths["baseline_progress"].exists():
        bp = load_json(paths["baseline_progress"], default={}) or {}
        bp["status"] = "completed"
        bp["updated_at"] = utc_now()
        bp["message"] = "Baselines complete — review measured ROI & confirm budget below."
        if bp.get("total"):
            bp["completed"] = bp["total"]
        if isinstance(bp.get("project_statuses"), dict):
            bp["project_statuses"] = {k: "done" for k in bp["project_statuses"]}
        save_json(paths["baseline_progress"], bp)
    print(json.dumps(goals, indent=2))
    return 0


def cmd_bandit_allocate(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    contract = load_json(paths["contract"]) or {}
    baseline_manifest = load_json(paths["baseline_manifest"])
    goals = load_json(paths["goals"])
    ledger = read_jsonl(paths["ledger"])
    yardsticks = load_json(paths["yardsticks"], default={})
    yevals = read_jsonl(paths["yardstick_evals"])
    workers = load_json(paths["workers"], default={})

    res = compute_bandit_allocation(
        contract, ledger, yardsticks, yevals, workers,
        baseline_manifest=baseline_manifest,
        goals=goals,
        explore_c=args.explore_c,
        plateau_window=args.plateau_window,
        min_states_fidelity=args.min_states,
    )
    print(json.dumps(res, indent=2))
    return 0


def cmd_select_best(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    contract = load_json(paths["contract"]) or {}
    ledger = read_jsonl(paths["ledger"])
    res = select_best_lcb(
        ledger,
        scale_mode=args.scale_mode or contract.get("scale_mode", "ratio"),
        confidence=args.confidence,
        require_ui=bool(contract.get("has_ui", False)),
        require_lossless_quality=not bool(contract.get("allow_quality_degradation", False)),
    )
    print(json.dumps(res, indent=2))
    return 0


def cmd_cleanroom_audit(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    contract = load_json(paths["contract"])
    if not contract:
        print(f"ERROR: No contract.json at {cdir}", file=sys.stderr)
        return 1

    ledger = read_jsonl(paths["ledger"])
    chain_ok, chain_errors = verify_ledger_chain(ledger)

    if args.diff_file:
        diff_text = Path(args.diff_file).read_text(encoding="utf-8", errors="replace")
    elif args.worktree:
        res = subprocess.run(
            ["git", "-C", str(Path(args.worktree).resolve()), "diff", "HEAD"],
            capture_output=True, text=True, check=False,
        )
        diff_text = res.stdout
    else:
        diff_text = ""

    diff_audit = audit_diff_text(
        diff_text,
        allowlist=contract["allowlist"],
        integrity_mode=args.integrity_mode or contract.get("integrity_mode", "development"),
        allow_quality_degradation=bool(contract.get("allow_quality_degradation", False)),
    )
    custom_bench = load_json(paths["custom_benchmark"])
    bench_worktree = _resolve_benchmark_worktree(args.worktree, primary=custom_bench, secondary=contract)
    bench_ok, bench_errors = _verify_locked_benchmark_integrity(
        custom_bench,
        diff_audit.get("modified_files", []),
        worktree=bench_worktree,
    )
    overall_pass = chain_ok and diff_audit["passed"] and bench_ok
    report = {
        "overall_verdict": "PASS" if overall_pass else "REJECT",
        "ledger_chain_valid": chain_ok,
        "ledger_entries": len(ledger),
        "ledger_errors": chain_errors,
        "custom_benchmark_integrity_valid": bench_ok,
        "custom_benchmark_errors": bench_errors,
        "diff_audit": diff_audit,
    }
    print(json.dumps(report, indent=2))
    return 0 if overall_pass else 2


def cmd_verify_iteration(args: argparse.Namespace) -> int:
    """
    Mechanically execute all per-iteration verification gates on a candidate worktree:
      - Snapshot allowlist hash integrity check
      - Stage A: cleanroom-audit (ledger chain, allowlist bounds, anti-gaming, locked benchmark SHA-256)
      - Stage B: correctness_cmd (unit/correctness tests, if configured)
      - Stage C: surrounding_check_cmd (existing features/routes/APIs, mandatory)
      - Stage D: ui_check_cmd (UI visual/interactive/console parity, mandatory when has_ui=True)
      - Stage E: quality_check_cmd (lossless output quality parity, when configured)
    Persists a tamper-evident SHA-256 receipt under verification_receipts/<snapshot_hash>.json.
    """
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    contract = load_json(paths["contract"])
    if not contract:
        print(f"ERROR: No contract.json at {cdir}", file=sys.stderr)
        return 1

    worktree = Path(args.worktree).resolve()
    if not worktree.is_dir():
        print(f"ERROR: Worktree directory does not exist: {worktree}", file=sys.stderr)
        return 2

    actual_snap, _ = hash_allowlisted_files(worktree, contract["allowlist"])
    if actual_snap != args.snapshot_hash:
        print(
            json.dumps(
                {
                    "valid": False,
                    "gate": "SNAPSHOT_HASH_MISMATCH",
                    "errors": [
                        f"SNAPSHOT_HASH_MISMATCH: Worktree allowlisted files hash to '{actual_snap}' "
                        f"but --snapshot-hash was '{args.snapshot_hash}'. Re-run `dd_campaign.py snapshot` "
                        "after your latest edit before calling `verify-iteration`."
                    ],
                },
                indent=2,
            ),
            file=sys.stderr,
        )
        return 2

    # Stage A: Clean-room audit (ledger chain + diff anti-gaming + locked benchmark integrity)
    ledger = read_jsonl(paths["ledger"])
    chain_ok, chain_errors = verify_ledger_chain(ledger)
    diff_text = ""
    if args.diff_file:
        diff_text = Path(args.diff_file).read_text(encoding="utf-8", errors="replace")
    else:
        snap_patch = paths["snapshots"] / args.snapshot_hash / "allowlist.patch"
        if (worktree / ".git").exists():
            res = subprocess.run(
                ["git", "-C", str(worktree), "diff", "HEAD"],
                capture_output=True, text=True, check=False,
            )
            diff_text = res.stdout
        elif snap_patch.exists():
            diff_text = snap_patch.read_text(encoding="utf-8", errors="replace")

    diff_audit = audit_diff_text(
        diff_text,
        allowlist=contract["allowlist"],
        integrity_mode=args.integrity_mode or contract.get("integrity_mode", "development"),
        allow_quality_degradation=bool(contract.get("allow_quality_degradation", False)),
    )
    custom_bench = load_json(paths["custom_benchmark"])
    bench_worktree = _resolve_benchmark_worktree(str(worktree), primary=custom_bench, secondary=contract)
    bench_ok, bench_errors = _verify_locked_benchmark_integrity(
        custom_bench,
        diff_audit.get("modified_files", []),
        worktree=bench_worktree,
    )
    stage_a_pass = bool(chain_ok and diff_audit["passed"] and bench_ok)
    stages: Dict[str, Any] = {
        "cleanroom_audit": {
            "executed": True,
            "passed": stage_a_pass,
            "exit_code": 0 if stage_a_pass else 2,
            "ledger_chain_valid": chain_ok,
            "ledger_errors": chain_errors,
            "custom_benchmark_integrity_valid": bench_ok,
            "custom_benchmark_errors": bench_errors,
            "disallowed_files": diff_audit.get("disallowed_files", []),
            "findings_count": len(diff_audit.get("findings", [])),
        }
    }

    timeout_sec = int(args.timeout)
    corr_cmd = str(contract.get("correctness_cmd") or "").strip()
    surr_cmd = str(contract.get("surrounding_check_cmd") or "").strip()
    ui_cmd = str(contract.get("ui_check_cmd") or "").strip()
    qual_cmd = str(contract.get("quality_check_cmd") or "").strip()
    has_ui = bool(contract.get("has_ui", False))
    require_lossless = not bool(contract.get("allow_quality_degradation", False))

    if corr_cmd:
        stages["correctness"] = _run_gate_command(corr_cmd, worktree, timeout_sec=timeout_sec)
    else:
        stages["correctness"] = {"executed": False, "passed": True, "skipped_reason": "No correctness_cmd configured"}

    if surr_cmd:
        stages["surrounding_features"] = _run_gate_command(surr_cmd, worktree, timeout_sec=timeout_sec)
    else:
        stages["surrounding_features"] = {
            "executed": False,
            "passed": False,
            "exit_code": 2,
            "stderr_tail": "MISSING_SURROUNDING_CHECK_CMD",
        }

    if has_ui:
        if ui_cmd:
            stages["ui_parity"] = _run_gate_command(ui_cmd, worktree, timeout_sec=timeout_sec)
        else:
            stages["ui_parity"] = {
                "executed": False,
                "passed": False,
                "exit_code": 2,
                "stderr_tail": "MISSING_UI_CHECK_CMD",
            }
    else:
        stages["ui_parity"] = {"executed": False, "passed": True, "skipped_reason": "has_ui=False"}

    if qual_cmd:
        stages["quality_parity"] = _run_gate_command(qual_cmd, worktree, timeout_sec=timeout_sec)
    else:
        stages["quality_parity"] = {
            "executed": False,
            "passed": True,
            "skipped_reason": "No separate quality_check_cmd configured (verified inside true_eval_cmd)",
        }

    overall_pass = bool(
        stages["cleanroom_audit"]["passed"]
        and stages["correctness"]["passed"]
        and stages["surrounding_features"]["executed"]
        and stages["surrounding_features"]["passed"]
        and (not has_ui or (stages["ui_parity"]["executed"] and stages["ui_parity"]["passed"]))
        and (not (require_lossless and qual_cmd) or (stages["quality_parity"]["executed"] and stages["quality_parity"]["passed"]))
    )

    receipt: Dict[str, Any] = {
        "verified_at": utc_now(),
        "snapshot_hash": args.snapshot_hash,
        "worktree": str(worktree),
        "contract_fingerprint": _contract_gate_fingerprint(contract),
        "has_ui": has_ui,
        "require_lossless_quality": require_lossless,
        "stages": stages,
        "overall_pass": overall_pass,
        "recommended_record_eval_flags": [
            "--func-verified" if stages["surrounding_features"]["passed"] else "--func-failed",
            *(
                ["--ui-verified" if stages["ui_parity"]["passed"] else "--ui-failed"]
                if has_ui
                else []
            ),
            "--quality-verified" if stages["quality_parity"]["passed"] else "--quality-failed",
            *([] if stages["cleanroom_audit"]["passed"] else ["--audit-failed"]),
            *([] if stages["correctness"]["passed"] else ["--failed"]),
        ],
    }
    receipt["receipt_hash"] = _compute_receipt_hash(receipt)
    paths["verification_receipts"].mkdir(parents=True, exist_ok=True)
    save_json(paths["verification_receipts"] / f"{args.snapshot_hash}.json", receipt)
    print(json.dumps(receipt, indent=2))
    return 0 if overall_pass else 2


def cmd_victory_check(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    contract = load_json(paths["contract"])
    if not contract:
        print(f"ERROR: No contract.json at {cdir}", file=sys.stderr)
        return 1
    baseline_manifest = load_json(paths["baseline_manifest"])
    ledger = read_jsonl(paths["ledger"])

    diff_audit = None
    if args.diff_file or args.worktree:
        if args.diff_file:
            diff_text = Path(args.diff_file).read_text(encoding="utf-8", errors="replace")
        else:
            res = subprocess.run(
                ["git", "-C", str(Path(args.worktree).resolve()), "diff", "HEAD"],
                capture_output=True, text=True, check=False,
            )
            diff_text = res.stdout
        diff_audit = audit_diff_text(
            diff_text,
            allowlist=contract["allowlist"],
            integrity_mode=contract.get("integrity_mode", "development"),
            allow_quality_degradation=bool(contract.get("allow_quality_degradation", False)),
        )

    custom_bench = load_json(paths["custom_benchmark"])
    bench_worktree = _resolve_benchmark_worktree(args.worktree, primary=custom_bench, secondary=contract)
    bench_ok, bench_errors = _verify_locked_benchmark_integrity(
        custom_bench,
        diff_audit.get("modified_files", []) if diff_audit else [],
        worktree=bench_worktree,
    )

    report = evaluate_victory_gate(
        contract, baseline_manifest, ledger,
        diff_audit=diff_audit,
        min_reevals=args.min_reevals,
        confidence=args.confidence,
        custom_benchmark_integrity=(bench_ok, bench_errors),
        receipts_dir=paths["verification_receipts"],
    )
    print(json.dumps(report, indent=2))
    return 0 if report["safe_to_publish"] else 2


def cmd_baseline_progress(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    paths["root"].mkdir(parents=True, exist_ok=True)
    prev = load_json(paths["baseline_progress"], default={}) or {}
    proj_statuses = dict(prev.get("project_statuses") or {})
    if args.project_statuses:
        raw_ps = json.loads(args.project_statuses)
        if isinstance(raw_ps, dict):
            proj_statuses.update({str(k): str(v) for k, v in raw_ps.items()})
    if args.current_project and args.status == "running":
        proj_statuses[args.current_project] = "running"

    total = args.total if args.total is not None else int(prev.get("total") or len(proj_statuses) or 0)
    completed = args.completed if args.completed is not None else int(prev.get("completed") or sum(1 for v in proj_statuses.values() if v == "done"))
    rec = {
        "status": args.status,
        "updated_at": utc_now(),
        "started_at": prev.get("started_at") or utc_now(),
        "completed": completed,
        "total": total,
        "current_project": args.current_project or prev.get("current_project") or "",
        "message": args.message or prev.get("message") or ("Running untouched baseline benchmarks…" if args.status == "running" else ""),
        "project_statuses": proj_statuses,
    }
    save_json(paths["baseline_progress"], rec)
    print(json.dumps(rec, indent=2))
    return 0


def cmd_worker_status(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    workers = load_json(paths["workers"], default={})
    w = workers.get(args.worker_id, {"worker_id": args.worker_id})
    w["status"] = args.status
    if args.target_id:
        w["target_id"] = args.target_id
    w["updated_at"] = utc_now()
    workers[args.worker_id] = w
    save_json(paths["workers"], workers)
    print(json.dumps(w, indent=2))
    return 0


def cmd_document_win(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    docs = load_json(paths["win_docs"], default=[])
    rec = {
        "documented_at": utc_now(),
        "snapshot_hash": args.snapshot_hash,
        "target_id": args.target_id,
        "title": args.title,
        "what_changed": args.what_changed,
        "why_it_worked": args.why_it_worked,
        "before_value": args.before_value,
        "after_value": args.after_value,
        "unit": args.unit or "",
        "files_changed": args.files_changed or [],
        "repaired_regression": bool(args.repaired_regression),
    }
    docs = [d for d in docs if d.get("snapshot_hash") != args.snapshot_hash]
    docs.append(rec)
    save_json(paths["win_docs"], docs)
    print(json.dumps(rec, indent=2))
    return 0


def cmd_status(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    contract = load_json(paths["contract"])
    if not contract:
        print(f"ERROR: No contract.json at {cdir}", file=sys.stderr)
        return 1
    baseline_manifest = load_json(paths["baseline_manifest"])
    goals = load_json(paths["goals"])
    ledger = read_jsonl(paths["ledger"])
    chain_ok, chain_errors = verify_ledger_chain(ledger)
    yardsticks = load_json(paths["yardsticks"], default={})
    yevals = read_jsonl(paths["yardstick_evals"])
    workers = load_json(paths["workers"], default={})

    has_ui = bool(contract.get("has_ui", False))
    require_lossless = not bool(contract.get("allow_quality_degradation", False))
    best = select_best_lcb(
        ledger,
        scale_mode=contract.get("scale_mode", "ratio"),
        require_ui=has_ui,
        require_lossless_quality=require_lossless,
    )
    alloc = compute_bandit_allocation(
        contract, ledger, yardsticks, yevals, workers, baseline_manifest=baseline_manifest, goals=goals
    )
    out = {
        "project": contract["project_name"],
        "required_model": contract.get("required_model", REQUIRED_MODEL),
        "metric": contract["metric_name"],
        "has_ui": has_ui,
        "require_lossless_quality": require_lossless,
        "integrity_mode": contract["integrity_mode"],
        "baseline_manifest_verified": bool(baseline_manifest and baseline_manifest.get("baseline_verified")),
        "ledger_entries": len(ledger),
        "ledger_chain_valid": chain_ok,
        "ledger_errors": chain_errors,
        "noise": best["noise"],
        "best_lcb_candidate": best["best"],
        "regression_disqualified_count": len(best["regression_disqualified_snapshots"]),
        "quality_disqualified_count": len(best["quality_disqualified_snapshots"]),
        "pending_regression_repairs": alloc["pending_regression_repairs"],
        "fleet_phase": alloc["phase"],
        "strategy": alloc["strategy"],
        "cap_status": alloc["cap_status"],
        "goal_status": alloc["goal_status"],
        "plateau_detected": alloc["plateau_detected"],
        "target_arms": alloc["arms"],
        "recommendations": alloc["recommendations"],
        "custom_benchmark": load_json(paths["custom_benchmark"]),
    }
    print(json.dumps(out, indent=2))
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="dd_campaign.py",
        description="DuoDiscover + Teamwork RL Optimization CLI (Gemini 4 Neon Only) with Discovery, Lossless Quality, UI Parity & Quota Caps",
    )
    sub = p.add_subparsers(dest="command", required=True)

    # record-criteria (Phase 00-Pre optimization criteria & trade-off priority)
    sp = sub.add_parser(
        "record-criteria",
        help="Persist Phase 00-Pre optimization criteria (performance, efficiency, cost) and trade-off priority into optimization_criteria.json",
    )
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument(
        "--goals",
        required=True,
        help=(
            'Optimization criteria as CSV (e.g. "performance,cost"), JSON array '
            '(e.g. \'["performance","cost"]\'), JSON object '
            '(e.g. \'{"performance":true,"efficiency":false,"cost":true}\'), or @path/to/file.json.'
        ),
    )
    sp.add_argument(
        "--tradeoff-priority",
        choices=list(VALID_TRADEOFF_PRIORITIES),
        default="pareto-choose",
        help="Tie-breaker priority when criteria conflict (pareto-choose | performance | efficiency | cost).",
    )
    sp.add_argument("--notes", default="", help="Optional constraints or notes for the selected optimization criteria.")
    sp.add_argument(
        "--per-target-tradeoffs",
        default="",
        help="Optional JSON object (or @file.json) mapping target_id -> chosen tradeoff option id.",
    )
    sp.set_defaults(func=cmd_record_criteria)

    # record-benchmark-plan (Phase 00-Bench existing vs custom benchmark setup)
    sp = sub.add_parser(
        "record-benchmark-plan",
        help="Persist Phase 00-Bench benchmark choice (existing | build-custom | both) and custom benchmark harness specification",
    )
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--mode", choices=list(VALID_BENCHMARK_MODES), default="existing")
    sp.add_argument("--detected-benchmarks", default="", help="JSON array (or @file) of detected existing benchmarks")
    sp.add_argument("--recommended-package", default="", help="JSON object (or @file) describing the cohesive unified benchmark package concept")
    sp.add_argument("--use-recommended-package", action="store_true", default=None, help="Include the Recommended Unified Benchmark Package")
    sp.add_argument("--include-custom", action="store_true", default=None, help="Include a plain-English custom benchmark")
    sp.add_argument("--external-repos", default="", help="JSON array (or @file or CSV of URLs) of external GitHub benchmark repositories")
    sp.add_argument("--user-wait-moments", default="", help="JSON array (or @file) of user-wait moments and their end-to-end vs engine-diagnostic boundary")
    sp.add_argument("--publish-to-github-at-end", action="store_true", default=None, help="Offer to publish the standalone benchmark package to GitHub at conclusion")
    sp.add_argument("--github-publish-repo-name", default="", help="Proposed standalone GitHub repo name for post-optimization publishing")
    sp.add_argument("--selected-existing", default="", help="CSV or JSON array of selected existing benchmark commands/paths")
    sp.add_argument("--custom-name", default="")
    sp.add_argument("--custom-workflow", default="", help="Plain-English description of what the custom benchmark measures")
    sp.add_argument("--custom-metric", default="")
    sp.add_argument("--custom-unit", default="")
    sp.add_argument("--custom-direction", choices=["minimize", "maximize"], default="minimize")
    sp.add_argument("--custom-workload", default="")
    sp.add_argument("--custom-command", default="")
    sp.add_argument("--custom-files", default="", help="CSV or JSON array of custom benchmark script & fixture relative paths")
    sp.add_argument("--save-location", choices=list(VALID_BENCHMARK_SAVE_LOCATIONS), default="repo-benchmarks")
    sp.add_argument("--status", choices=list(VALID_BENCHMARK_STATUSES), default=None)
    sp.add_argument("--confirmed", action="store_true")
    sp.add_argument(
        "--force-unlock",
        action="store_true",
        help="Explicitly unlock an already hash-locked custom benchmark so it can be redesigned and re-locked.",
    )
    sp.set_defaults(func=cmd_record_benchmark_plan)

    # lock-benchmark (Calibrate >=4x untouched repeats & SHA-256 hash-lock custom benchmark files read-only)
    sp = sub.add_parser(
        "lock-benchmark",
        help="Verify >=4x calibration stability and SHA-256 hash-lock custom benchmark harness files read-only before Stage 3",
    )
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--repo-root", required=True)
    sp.add_argument("--command", required=True, help="Exact repeatable command executing the custom benchmark")
    sp.add_argument("--files", required=True, help="CSV or JSON array of repo-relative custom benchmark script/fixture files to SHA-256 lock")
    sp.add_argument("--calibration-runs", required=True, help="JSON array (or @file) of >=4 untouched benchmark run scalar values")
    sp.add_argument("--max-cv-pct", type=float, default=15.0, help="Maximum allowed coefficient of variation %% (default: 15.0)")
    sp.add_argument("--allow-noisy", action="store_true", help="Explicitly allow locking even if CV%% exceeds --max-cv-pct")
    sp.add_argument("--name", default="")
    sp.add_argument("--metric", default="")
    sp.add_argument("--unit", default="")
    sp.add_argument("--direction", choices=["minimize", "maximize"], default="minimize")
    sp.add_argument("--workload", default="")
    sp.add_argument("--save-location", choices=list(VALID_BENCHMARK_SAVE_LOCATIONS), default="repo-benchmarks")
    sp.add_argument(
        "--force-unlock",
        action="store_true",
        help="Explicitly allow overwriting/re-locking an already hash-locked custom benchmark (requires user approval).",
    )
    sp.set_defaults(func=cmd_lock_benchmark)

    # record-research (MANDATORY Phase 00A full codebase survey + Phase 00B deep external research)
    sp = sub.add_parser(
        "record-research",
        help="Validate & save mandatory Phase 00A codebase survey + Phase 00B deep external optimization research dossier (REQUIRED before record-discovery)",
    )
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--platform", choices=["core", "macos", "windows", "ios", "web", "backend", "linux"], default="core")
    sp.add_argument("--repo-root", default="", help="Optional path to the owning repository root (auto-inherited from campaign metadata when omitted).")
    sp.add_argument("--scope", choices=["entire-app", "task-area"], default="entire-app")
    sp.add_argument(
        "--codebase-survey",
        required=True,
        help='JSON object (or @path/to/file.json) describing Phase 00A full codebase/scope survey: files_scanned_count, subsystems_mapped, dependencies_audited, lenses_covered, survey_summary, optional lens_notes.',
    )
    sp.add_argument(
        "--research-findings",
        required=True,
        help='JSON array (or @path/to/file.json) of >= 2 deep external research findings with id, topic, category, applies_to_items, queries_run, sources [{title,url,kind}], key_techniques, expected_impact, lossless_guarantees, pitfalls_and_tradeoffs.',
    )
    sp.add_argument(
        "--rejected-ideas",
        default="",
        help='Optional JSON array (or @path/to/file.json) of researched ideas intentionally excluded: [{"idea","reason_rejected"}]',
    )
    sp.add_argument("--notes", default="")
    sp.set_defaults(func=cmd_record_research)

    # record-discovery (Phase 00C application optimization catalog + tiered cost options — gated on record-research)
    sp = sub.add_parser("record-discovery", help="Validate & save Phase 00C benchmarkable optimization menu (machine-gated on record-research) + tiered Option A/B/C Ultra 5x/20x cost estimates")
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--platform", choices=["core", "macos", "windows", "ios", "web", "backend", "linux"], default="core")
    sp.add_argument("--repo-root", default="", help="Optional path to the owning repository root (auto-inherited from campaign metadata when omitted).")
    sp.add_argument(
        "--items",
        required=True,
        help=(
            'JSON array (or @file.json) of benchmarkable optimization opportunities. Required keys per item: '
            'id, category (codebase|internal-resource|external-provider), title, benchmark_metric, '
            'benchmark_unit, benchmark_summary, researched_mechanisms, research_refs, estimated_hours. '
            'Optional: direction (maximize|minimize), may_affect_output_quality (bool), files_involved, '
            'criteria_impacts ({performance|efficiency|cost: improves|neutral|tradeoff}), '
            'tradeoff_options ([{id,label,favors,gains,tradeoff}]), tradeoff_summary, notes.'
        ),
    )
    sp.add_argument("--options", default="", help='Optional JSON array of tiered scope/cost options: [{"id","label","scope_summary","includes_items","extends_option","estimated_hours","fleet_size"}]')
    sp.add_argument("--assembly-addon", default="", help='Optional JSON object for opt-in macOS/Windows assembly tier: {"eligible_functions":[...],"extra_hours":2.5,"fleet_size":2,"backend":"...","summary":"..."}')
    sp.add_argument("--fleet-size", type=int, default=4)
    sp.add_argument("--cache-hit-rate", type=float, default=0.85)
    sp.add_argument("--notes", default="")
    sp.set_defaults(func=cmd_record_discovery)

    # estimate-budget (hours + Ultra 5x / 20x weekly pct estimator)
    sp = sub.add_parser("estimate-budget", help="Estimate wall-clock hours and %% of Gemini Ultra 5x & 20x weekly quota on Gemini 4 Neon")
    sp.add_argument("--hours", type=float, required=True, help="Estimated wall-clock hours per selected optimization target")
    sp.add_argument("--num-targets", type=int, default=1, help="Number of selected targets (default 1)")
    sp.add_argument("--fleet-size", type=int, default=4, help="Parallel worker count (default 4)")
    sp.add_argument("--cache-hit-rate", type=float, default=0.85, help="Prompt cache hit rate (0.40 - 0.96)")
    sp.add_argument("--overhead", type=float, default=1.15, help="Orchestrator/Evaluator/Auditor overhead multiplier")
    sp.set_defaults(func=cmd_estimate_budget)

    # init
    sp = sub.add_parser("init", help="Initialize a frozen DuoDiscover optimization campaign directory (Gemini 4 Neon only)")
    sp.add_argument("--campaign-dir", required=True, help="Path to .duodiscover campaign directory")
    sp.add_argument("--project-name", required=True)
    sp.add_argument("--platform", choices=["core", "macos", "windows", "ios", "web", "backend", "linux"], default="core")
    sp.add_argument("--repo-root", required=True)
    sp.add_argument("--enable-assembly-addon", action="store_true",
                    help="ONLY set if user explicitly opted in to spend extra tokens on macOS/Windows assembly-level verification")
    sp.add_argument("--metric-name", required=True)
    sp.add_argument("--direction", choices=["maximize", "minimize"], default="maximize")
    sp.add_argument("--scale-mode", choices=["ratio", "additive"], default="ratio",
                    help="'ratio' for positive speedups/throughput/SOL (log-residuals); 'additive' for signed RL returns")
    sp.add_argument("--true-eval-cmd", required=True)
    sp.add_argument("--correctness-cmd", default="")
    sp.add_argument("--surrounding-check-cmd", default="", help="REQUIRED command checking surrounding features/routes/APIs on every iteration")
    sp.add_argument("--ui-check-cmd", default="", help="REQUIRED when has_ui=True (default on web/macos/windows/ios): E2E/visual check verifying UI parity")
    sp.add_argument("--quality-check-cmd", default="", help="Command verifying lossless output quality parity")
    sp.add_argument("--has-ui", action="store_true", help="Enforce mandatory UI baseline capture & UI parity checks (auto-enabled on web/macos/windows/ios)")
    sp.add_argument("--no-ui", action="store_true", help="Explicitly opt out of UI parity checks ONLY for headless/CLI apps on GUI platforms")
    sp.add_argument("--allow-quality-degradation", action="store_true",
                    help="ONLY set if user explicitly approved controlled output-quality degradation (default: False / strictly lossless)")
    sp.add_argument("--allowlist", nargs="+", required=True, help="Allowlisted mutable file paths or globs")
    sp.add_argument("--integrity-mode", choices=["development", "demo", "benchmark"], default="development")
    sp.add_argument("--domain-profile", choices=["general", "kernel", "systems", "rl-training", "ui-app", "desktop-app", "provider-cost", "architecture"], default="general")
    sp.add_argument("--budget-hours", type=float, default=4.0)
    sp.add_argument("--fleet-size", type=int, default=4)
    sp.add_argument("--max-hours", type=float, default=None, help="Optional user hard cap on wall-clock hours")
    sp.add_argument("--max-true-evals", type=int, default=None, help="Optional user hard cap on non-baseline true evaluations")
    sp.add_argument("--max-ultra-5x-pct", type=float, default=None, help="Optional user hard cap on %% of Ultra 5x weekly quota")
    sp.add_argument("--max-ultra-20x-pct", type=float, default=None, help="Optional user hard cap on %% of Ultra 20x weekly quota")
    sp.add_argument("--max-repair-attempts", type=int, default=3, help="Max targeted regression-repair attempts per high-gain lineage")
    sp.add_argument("--tau-min", type=float, default=0.5)
    sp.add_argument("--alpha", type=float, default=0.05)
    sp.add_argument("--min-states", type=int, default=6, help="Min resolved states for fidelity validation (6 default; 2 for hour-scale evals)")
    sp.add_argument("--force", action="store_true")
    sp.set_defaults(func=cmd_init)

    # record-baseline
    sp = sub.add_parser("record-baseline", help="Record Phase 0 verified existing-state surrounding features, UI & quality baseline on untouched x_0")
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--baseline-snapshot-hash", required=True)
    sp.add_argument("--surrounding-features", default="[]",
                    help='JSON list of {"id","name","check_cmd","expected_behavior","verified_on_baseline"}')
    sp.add_argument("--ui-checks", default="[]",
                    help='JSON list of {"id","view","viewport","interaction_flow","baseline_screenshot","verified_on_baseline"}')
    sp.add_argument("--quality-checks", default="[]",
                    help='JSON list of {"id","output_artifact","metric_or_hash","tolerance","verified_on_baseline"}')
    sp.add_argument("--baseline-console-errors", type=int, default=0)
    sp.add_argument("--baseline-network-errors", type=int, default=0)
    sp.add_argument("--unverified", action="store_true", help="Record draft manifest (blocks optimization until verified)")
    sp.add_argument("--notes", default="")
    sp.set_defaults(func=cmd_record_baseline)

    # snapshot
    sp = sub.add_parser("snapshot", help="Capture SHA-256 content-hashed snapshot over allowlisted files (no git commit)")
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--worktree", required=True)
    sp.add_argument("--label", default="")
    sp.set_defaults(func=cmd_snapshot)

    # register-yardstick
    sp = sub.add_parser("register-yardstick", help="Register a co-discovered target T and yardstick g_T")
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--yardstick-id", required=True)
    sp.add_argument("--target-id", required=True)
    sp.add_argument("--worker-id", required=True)
    sp.add_argument("--kind", choices=["reduced-inputs", "profiling-harness", "filtered-tests", "static-cost-model"], required=True)
    sp.add_argument("--w-t", type=float, required=True, help="Estimated share w_T in (0,1) of true score attributable to target T")
    sp.add_argument("--yardstick-sec", type=float, required=True, help="Cost c_g in seconds")
    sp.add_argument("--true-eval-sec", type=float, required=True, help="Cost c_f in seconds")
    sp.add_argument("--script-path", default="")
    sp.add_argument("--includes-regression-smoke", action="store_true")
    sp.add_argument("--includes-quality-guard", action="store_true")
    sp.add_argument("--notes", default="")
    sp.set_defaults(func=cmd_register_yardstick)

    # record-yardstick-eval
    sp = sub.add_parser("record-yardstick-eval", help="Log a fast inner-loop yardstick evaluation")
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--yardstick-id", required=True)
    sp.add_argument("--worker-id", required=True)
    sp.add_argument("--snapshot-hash", required=True)
    sp.add_argument("--score", type=float, default=None)
    sp.add_argument("--failed", action="store_true", help="Mark correctness_ok=False (⊥)")
    sp.add_argument("--seconds", type=float, default=0.0)
    sp.add_argument("--notes", default="")
    sp.set_defaults(func=cmd_record_yardstick_eval)

    # record-eval
    sp = sub.add_parser("record-eval", help="Append a clean-room true evaluation (perf + unit + surrounding + UI + lossless quality) to the hash-chained ledger")
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--actor", default="cleanroom-evaluator")
    sp.add_argument("--target-id", required=True)
    sp.add_argument("--yardstick-id", default="")
    sp.add_argument("--snapshot-hash", required=True)
    sp.add_argument("--parent-snapshot", default="")
    sp.add_argument("--repair-root-snapshot", default="")
    sp.add_argument("--repair-attempt", type=int, default=0)
    sp.add_argument("--score", type=float, default=None)
    sp.add_argument("--sub-metrics", default="")
    sp.add_argument("--raw-minimize", action="store_true")
    sp.add_argument("--failed", action="store_true", help="Mark unit/correctness test failed (⊥)")
    sp.add_argument("--func-verified", action="store_true")
    sp.add_argument("--func-failed", action="store_true")
    sp.add_argument("--func-failures", default="[]")
    sp.add_argument("--ui-verified", action="store_true")
    sp.add_argument("--ui-failed", action="store_true")
    sp.add_argument("--ui-failures", default="[]")
    sp.add_argument("--quality-verified", action="store_true", help="Explicit confirmation that output quality is strictly lossless / undegraded")
    sp.add_argument("--quality-failed", action="store_true", help="Mark output quality DEGRADED (strictly rejected unless user approved)")
    sp.add_argument("--quality-failures", default="[]", help="JSON list of output quality degradation findings")
    sp.add_argument("--audit-failed", action="store_true")
    sp.add_argument("--seconds", type=float, default=0.0)
    sp.add_argument("--notes", default="")
    sp.set_defaults(func=cmd_record_eval)

    # fidelity-test
    sp = sub.add_parser("fidelity-test", help="Run exact Appendix A.1 Eq. 1 statistical fidelity test on a yardstick")
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--yardstick-id", required=True)
    sp.add_argument("--scale-mode", choices=["ratio", "additive"], default=None)
    sp.add_argument("--tau-min", type=float, default=None)
    sp.add_argument("--alpha", type=float, default=None)
    sp.add_argument("--min-states", type=int, default=None)
    sp.add_argument("--mc-perms", type=int, default=10000)
    sp.set_defaults(func=cmd_fidelity_test)

    # bandit-allocate
    sp = sub.add_parser("bandit-allocate", help="Compute bandit priorities, repair dispatches, L1-L4 strategy escalation, and cap status")
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--explore-c", type=float, default=0.35)
    sp.add_argument("--plateau-window", type=int, default=5)
    sp.add_argument("--min-states", type=int, default=None)
    sp.set_defaults(func=cmd_bandit_allocate)

    # select-best
    sp = sub.add_parser("select-best", help="Select final lossless zero-regression candidate via Student-t LCB and median re-eval score")
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--scale-mode", choices=["ratio", "additive"], default=None)
    sp.add_argument("--confidence", type=float, default=0.95)
    sp.set_defaults(func=cmd_select_best)

    # cleanroom-audit
    sp = sub.add_parser("cleanroom-audit", help="Verify ledger hash chain, allowlist bounds, anti-gaming & anti-quality-downgrade rules")
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--diff-file", default="")
    sp.add_argument("--worktree", default="")
    sp.add_argument("--integrity-mode", choices=["development", "demo", "benchmark"], default=None)
    sp.set_defaults(func=cmd_cleanroom_audit)

    # verify-iteration (mechanically runs Stage A-E gates and writes tamper-evident verification receipt)
    sp = sub.add_parser(
        "verify-iteration",
        help="Mechanically execute Stage A (cleanroom-audit), Stage B (correctness), Stage C (surrounding features), Stage D (UI parity), and Stage E (quality parity) on a candidate worktree and write a SHA-256 verification receipt required by record-eval & victory-check",
    )
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--snapshot-hash", required=True)
    sp.add_argument("--worktree", required=True)
    sp.add_argument("--diff-file", default="")
    sp.add_argument("--timeout", type=int, default=300, help="Per-gate command timeout in seconds (default 300)")
    sp.add_argument("--integrity-mode", choices=["development", "demo", "benchmark"], default=None)
    sp.set_defaults(func=cmd_verify_iteration)

    # victory-check
    sp = sub.add_parser("victory-check", help="Run independent Victory Auditor lossless zero-regression release gate")
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--diff-file", default="")
    sp.add_argument("--worktree", default="")
    sp.add_argument("--min-reevals", type=int, default=2)
    sp.add_argument("--confidence", type=float, default=0.95)
    sp.set_defaults(func=cmd_victory_check)

    # baseline-progress (live Stage 2 running indicator in Visual Project Manager)
    sp = sub.add_parser(
        "baseline-progress",
        help="Update live Stage 2 baseline benchmark progress shown in the Visual Project Manager (starting|running|completed|idle)",
    )
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--status", choices=["starting", "running", "completed", "idle"], required=True)
    sp.add_argument("--completed", type=int, default=None, help="Number of benchmark targets completed so far")
    sp.add_argument("--total", type=int, default=None, help="Total number of selected benchmark targets")
    sp.add_argument("--current-project", default="", help="Project ID currently being benchmarked")
    sp.add_argument("--message", default="", help="Human-readable live status message shown in the banner")
    sp.add_argument("--project-statuses", default="", help='Optional JSON object mapping project_id -> "pending"|"running"|"done"')
    sp.set_defaults(func=cmd_baseline_progress)

    # worker-status
    sp = sub.add_parser("worker-status", help="Update a worker's lifecycle status (active|retired|mid-rewrite|mid-eval|repairing)")
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--worker-id", required=True)
    sp.add_argument("--status", choices=["active", "retired", "mid-rewrite", "mid-eval", "repairing"], required=True)
    sp.add_argument("--target_id", "--target-id", dest="target_id", default="")
    sp.set_defaults(func=cmd_worker_status)

    # set-goals (Phase 0.5 Modest vs Ambitious post-baseline goal proposal)
    sp = sub.add_parser("set-goals", help="Record Phase 0.5 Modest vs Ambitious goals (exact native units + %% improvement + Ultra 5x/20x token estimates)")
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--metric-name", default="")
    sp.add_argument("--unit", required=True, help="Native unit (e.g., fps, ms, ns, MB, USD)")
    sp.add_argument("--direction", choices=["maximize", "minimize"], default=None)
    sp.add_argument("--baseline-value", type=float, required=True)
    sp.add_argument("--modest-target", type=float, required=True)
    sp.add_argument("--modest-hours", type=float, required=True)
    sp.add_argument("--modest-rationale", required=True)
    sp.add_argument("--ambitious-target", type=float, required=True)
    sp.add_argument("--ambitious-hours", type=float, required=True)
    sp.add_argument("--ambitious-rationale", required=True)
    sp.add_argument("--fleet-size", type=int, default=4)
    sp.add_argument("--cache-hit-rate", type=float, default=0.85)
    sp.add_argument(
        "--project-forecasts",
        default="",
        help=(
            'Optional JSON array (or @file.json) of per-project measured baselines & expected ROI forecasts: '
            '[{"id","title","baseline_display","modest_display","ambitious_display","expected_gain_summary",'
            '"roi_verdict":"high|medium|low|skip","recommended_action","modest_hours","ambitious_hours","fleet_size",'
            '"criteria_impacts":{"performance":"improves","efficiency":"neutral","cost":"tradeoff"},"tradeoff_note":"..."}]'
        ),
    )
    sp.add_argument(
        "--tradeoff-summary",
        default="",
        help="Optional campaign-level summary of multi-goal trade-offs across performance, efficiency, and cost.",
    )
    sp.set_defaults(func=cmd_set_goals)

    # select-goal
    sp = sub.add_parser("select-goal", help="Lock the user's chosen optimization goal (modest | ambitious | custom)")
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--choice", choices=["modest", "ambitious", "custom"], required=True)
    sp.add_argument("--custom-target", type=float, default=None)
    sp.add_argument("--notes", default="")
    sp.set_defaults(func=cmd_select_goal)

    # document-win
    sp = sub.add_parser("document-win", help="Attach short documentation for a confirmed lossless optimization win (shown in visual Project Manager)")
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--snapshot-hash", required=True)
    sp.add_argument("--target-id", required=True)
    sp.add_argument("--title", required=True)
    sp.add_argument("--what-changed", required=True)
    sp.add_argument("--why-it-worked", required=True)
    sp.add_argument("--before-value", default="")
    sp.add_argument("--after-value", default="")
    sp.add_argument("--unit", default="")
    sp.add_argument("--files-changed", nargs="*", default=[])
    sp.add_argument("--repaired-regression", action="store_true")
    sp.set_defaults(func=cmd_document_win)

    # status
    sp = sub.add_parser("status", help="Print live Sentinel/Orchestrator campaign dashboard JSON")
    sp.add_argument("--campaign-dir", required=True)
    sp.set_defaults(func=cmd_status)

    # schema (zero-guess copy-pasteable JSON schemas for CLI flags)
    sp = sub.add_parser("schema", help="Print exact JSON schemas/examples for CLI flags (eliminates source grepping)")
    sp.add_argument(
        "target",
        nargs="?",
        default="all",
        choices=["all", "record-criteria", "record-benchmark-plan", "lock-benchmark", "record-research", "record-discovery", "set-goals", "record-baseline", "document-win"],
        help="Subcommand whose JSON flag schemas to print (default: all)",
    )
    sp.set_defaults(func=cmd_schema)

    # wait-for-selection (reactive browser-to-agent wakeup watcher)
    sp = sub.add_parser(
        "wait-for-selection",
        help="Block until user submits Stage 1 scope, Phase 0.5 goal, or Stage 3 launch plan in Visual Project Manager",
    )
    sp.add_argument("--campaign-dir", required=True)
    sp.add_argument("--kind", choices=["scope", "goal", "plan"], required=True, help="Which browser action to wait for")
    sp.add_argument("--after-mtime", type=float, default=0.0, help="Only trigger when target file mtime exceeds this epoch timestamp")
    sp.add_argument("--poll-ms", type=int, default=500, help="Polling interval in milliseconds (default: 500)")
    sp.add_argument("--timeout-sec", type=float, default=0.0, help="Optional timeout in seconds (0 = wait indefinitely)")
    sp.set_defaults(func=cmd_wait_for_selection)

    return p


CLI_JSON_SCHEMAS: Dict[str, Any] = {
    "record-criteria": {
        "cli_example": (
            'dd_campaign.py record-criteria --campaign-dir <DIR> --goals "performance,cost" '
            '--tradeoff-priority pareto-choose --notes "Keep p95 latency under 200ms while cutting cloud bills."'
        ),
        "--goals": {
            "csv_example": "performance,efficiency,cost",
            "json_array_example": ["performance", "cost"],
            "json_object_example": {"performance": True, "efficiency": False, "cost": True},
        },
        "--tradeoff-priority": "pareto-choose | performance | efficiency | cost",
        "--per-target-tradeoffs": {"api_batching": "cost_first"},
    },
    "record-benchmark-plan": {
        "cli_example": (
            'dd_campaign.py record-benchmark-plan --campaign-dir <DIR> --mode both '
            '--use-recommended-package --external-repos "https://github.com/org/benchmark-suite" '
            '--custom-name "Unified App Benchmark Suite" --custom-workflow "Measure startup, core speed, and lossless output parity" '
            '--custom-metric "p95 latency" --custom-unit "ms" --custom-direction minimize '
            '--save-location repo-benchmarks --publish-to-github-at-end --status designing --confirmed'
        ),
        "--mode": "existing | build-custom | both",
        "--use-recommended-package": "Include the auto-designed cohesive unified benchmark package",
        "--external-repos": "JSON array (or CSV of https:// GitHub URLs) of external benchmark repositories",
        "--publish-to-github-at-end": "Offer to publish the standalone benchmark package to GitHub when optimization finishes",
        "--save-location": "repo-benchmarks | campaign-only",
        "--status": "idle | draft | designing | ready-for-approval | ready | confirmed (use lock-benchmark to set locked)",
        "--force-unlock": "Optional boolean flag required to overwrite/unlock an already locked custom benchmark",
    },
    "lock-benchmark": {
        "cli_example": (
            'dd_campaign.py lock-benchmark --campaign-dir <DIR> --repo-root <REPO> '
            '--command "node benchmarks/order-search.bench.mjs" '
            '--files "benchmarks/order-search.bench.mjs,benchmarks/fixtures/orders-100k.json" '
            '--calibration-runs "[142.3, 141.8, 143.1, 142.0]" --metric "p95 latency" --unit "ms" --direction minimize'
        ),
        "--force-unlock": "Optional boolean flag required to overwrite/re-lock an already locked custom benchmark",
        "anti_gaming_guarantees": [
            "Requires >= 4 untouched calibration runs and verifies CV% <= max-cv-pct (default 15%)",
            "Computes SHA-256 digests of every listed script & fixture file strictly inside --repo-root",
            "dd_campaign.py init rejects any --allowlist overlap with locked benchmark files",
            "dd_campaign.py cleanroom-audit rejects diffs or worktree modifications touching locked benchmark files",
        ],
    },
    "record-research": {
        "--codebase-survey": {
            "files_scanned_count": 142,
            "subsystems_mapped": [
                {
                    "name": "Video Decode & Composite Pipeline",
                    "paths": ["Sources/Engine/RenderLoop.swift", "Sources/Engine/DecodeQueue.swift"],
                    "stack": "Swift 6 + Metal 3 + VideoToolbox",
                    "bottlenecks_found": ["Per-frame MTLTexture allocation during scrub seeks"],
                }
            ],
            "dependencies_audited": ["Swift 6.0", "Metal 3", "VideoToolbox", "Accelerate/vDSP"],
            "lenses_covered": ["codebase", "internal-resource", "external-provider"],
            "lens_notes": {
                "external-provider": "Audited all network/SDK imports; zero metered external APIs in this offline app."
            },
            "survey_summary": "Full-repository audit across 142 files mapping rendering, decode, export, audio waveform, and local storage subsystems.",
        },
        "--research-findings": [
            {
                "id": "res_metal_heap_pool",
                "topic": "Zero-Copy Metal 3 MTLHeap Ring-Buffered Texture Pooling on Apple Silicon",
                "category": "codebase",
                "applies_to_items": ["timeline_scrub_fps"],
                "queries_run": [
                    "Apple Metal 3 MTLHeap texture pooling zero copy CVMetalTextureCache Apple Silicon",
                    "WWDC Metal best practices avoid per-frame makeTexture stall unified memory",
                ],
                "sources": [
                    {
                        "title": "Apple Developer Docs — Resource Heaps & Placement Textures (Metal)",
                        "url": "https://developer.apple.com/documentation/metal/mtlheap",
                        "kind": "official-docs",
                    }
                ],
                "key_techniques": [
                    "Pre-allocate private MTLHeap texture ring buffer sized to max in-flight frames",
                    "Reuse CVMetalTextureCache flush cadence instead of per-frame allocation",
                ],
                "expected_impact": "Eliminates ~2.5-4.5 ms/frame allocation stalls (+35% to +85% sustained scrub FPS headroom).",
                "lossless_guarantees": "Identical pixel format (BGRA8Unorm/RGBA16Float) and bit-exact SHA-256 frame output.",
                "pitfalls_and_tradeoffs": "Must fence ring slots with MTLSharedEvent / semaphore so in-flight GPU reads are never overwritten.",
            }
        ],
        "--rejected-ideas": [
            {
                "idea": "Half-resolution proxy preview during timeline scrub",
                "reason_rejected": "Degrades visual fidelity (violates mandatory lossless-by-default guarantee).",
            }
        ],
    },
    "record-discovery": {
        "--items": [
            {
                "id": "ffv1_decode",
                "category": "codebase | internal-resource | external-provider",
                "title": "Human-readable project title",
                "benchmark_metric": "snake_case_metric_name",
                "benchmark_unit": "ms/frame | fps | ms | MB | USD/1k",
                "direction": "minimize | maximize",
                "benchmark_summary": "Brief concrete explanation of workload & what is measured",
                "researched_mechanisms": ["Concrete lossless technique from Phase 00B research"],
                "research_refs": ["res_metal_heap_pool"],
                "files_involved": ["src/hot_path.cpp"],
                "estimated_hours": 1.25,
                "cost_or_resource_driver": "Why this matters (optional)",
                "may_affect_output_quality": False,
                "allowlist_hint": ["src/hot_path.cpp"],
                "criteria_impacts": {
                    "performance": "improves | neutral | tradeoff",
                    "efficiency": "improves | neutral | tradeoff",
                    "cost": "improves | neutral | tradeoff",
                },
                "tradeoff_summary": "Optional concise summary explaining oppositional speed-vs-cost or RAM-vs-speed trade-offs.",
                "tradeoff_options": [
                    {
                        "id": "cost_first",
                        "label": "Option A · Lower Cloud Bill",
                        "favors": "cost",
                        "gains": "-45% monthly API/compute spend",
                        "tradeoff": "+120ms p95 latency from request batching",
                    },
                    {
                        "id": "speed_first",
                        "label": "Option B · Faster Speed",
                        "favors": "performance",
                        "gains": "-55% p95 latency with warm instances & eager prefetch",
                        "tradeoff": "+18% monthly cloud spend compared to Option A",
                    },
                ],
            }
        ],
        "--options": [
            {
                "id": "option_a",
                "label": "Option A — Focused High-ROI Win",
                "scope_summary": "Fast targeted optimization with 1-2 Neon workers",
                "includes_items": ["ffv1_decode"],
                "extends_option": "",
                "estimated_hours": 1.0,
                "fleet_size": 2,
            }
        ],
        "--assembly-addon": {
            "backend": "Lean 4 Arm64 Kernel-Checked Equivalence (build-time .s)",
            "summary": "Optional extra-token assembly pass on pure-CPU leaf kernels (OFF by default).",
            "eligible_functions": [
                {"symbol": "kernel_fn", "file": "src/hot_path.cpp", "instructions": 48, "note": "pure leaf loop"}
            ],
            "toolchain_ready": True,
            "prerequisites_missing": [],
            "install_hint": "curl https://elan.lean-lang.org/elan-init.sh -sSf | sh",
            "extra_hours": 2.5,
            "fleet_size": 2,
        },
    },
    "set-goals": {
        "--project-forecasts": [
            {
                "id": "ffv1_decode",
                "title": "FFV1 12-bit Decoder",
                "baseline_display": "100.1 ms/frame (n=4)",
                "modest_display": "75.0 ms/frame (-25%)",
                "ambitious_display": "50.0 ms/frame (-50%)",
                "expected_gain_summary": "High ROI: branchless range coder + tile prefetch.",
                "roi_verdict": "high | medium | low | skip",
                "recommended_action": "Include (1.0h-2.5h)",
                "modest_hours": 1.0,
                "ambitious_hours": 2.5,
                "fleet_size": 2,
                "criteria_impacts": {
                    "performance": "improves",
                    "efficiency": "improves",
                    "cost": "neutral",
                },
                "tradeoff_note": "Optional target-level trade-off note (e.g. warm cache uses +120 MB RAM to cut latency by 45%).",
            }
        ],
        "--tradeoff-summary": "Optional campaign-level trade-off summary across selected criteria (performance, efficiency, cost).",
    },
    "record-baseline": {
        "--surrounding-features": [{"id": "feat_export", "name": "Lossless frame export", "check_cmd": "ctest -R export", "verified_on_baseline": True}],
        "--ui-checks": [{"id": "main_window", "view": "Main Window", "viewport": "1280x800", "baseline_screenshot": "baseline_artifacts/main.png", "verified_on_baseline": True}],
        "--quality-checks": [{"id": "bit_exact_decode", "output_artifact": "frames_sha256", "metric_or_hash": "MAD=0.0", "tolerance": "exact", "verified_on_baseline": True}],
    },
    "document-win": {
        "cli_example": (
            "dd_campaign.py document-win --campaign-dir <DIR> --snapshot-hash <HASH> --target-id <ID> "
            '--title "Branchless Range Coder" --what-changed "..." --why-it-worked "..." '
            '--before-value "100.1" --after-value "72.4" --unit "ms/frame" --files-changed src/ffv1.cpp'
        ),
    },
}


def cmd_schema(args: argparse.Namespace) -> int:
    target = args.target
    out = CLI_JSON_SCHEMAS if target == "all" else {target: CLI_JSON_SCHEMAS[target]}
    print(json.dumps(out, indent=2))
    return 0


def cmd_wait_for_selection(args: argparse.Namespace) -> int:
    cdir = Path(args.campaign_dir).resolve()
    paths = campaign_paths(cdir)
    target_map = {
        "scope": paths["benchmark_scope"],
        "plan": paths["user_selection"],
        "goal": paths["goals"],
    }
    target_path = target_map[args.kind]
    after_mtime = float(args.after_mtime or 0.0)
    poll_s = max(0.1, float(args.poll_ms) / 1000.0)
    timeout_s = float(args.timeout_sec or 0.0)
    start = time.monotonic()

    while True:
        if target_path.exists():
            try:
                st = target_path.stat()
                if st.st_mtime > after_mtime:
                    data = load_json(target_path, default=None)
                    if data is not None:
                        if args.kind != "goal" or bool(data.get("selected_goal")):
                            print(json.dumps({"event": f"{args.kind}_ready", "path": str(target_path), "mtime": st.st_mtime, "data": data}, indent=2))
                            return 0
            except Exception:
                pass
        if timeout_s > 0.0 and (time.monotonic() - start) >= timeout_s:
            print(json.dumps({"event": "timeout", "kind": args.kind, "path": str(target_path)}, indent=2), file=sys.stderr)
            return 124
        time.sleep(poll_s)


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    sys.exit(main())

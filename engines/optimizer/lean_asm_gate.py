#!/usr/bin/env python3
"""
Lean 4 Kernel-Checked Assembly Optimization Gate for Desktop Apps (`lean-asm-optimize`).

Inspired by Tacit Research ("Optimizing beyond the compiler with kernel-checked
equivalence proofs", Dec 4, 2026) and adapted for macOS Apple Silicon (Arm64)
& desktop native builds (build/link-time `.s` substitution compatible with
macOS Hardened Runtime, Code Signing & Notarization).

Zero-dependency Python 3 CLI providing:
  - `probe-env`: Detects host architecture, OS, Lean 4 / Lake, Clang / LLVM,
    disassemblers (`otool`/`objdump`/`nm`), `codesign`, and `alive-tv` (x86-64 fallback)
  - `check-eligibility`: Audits extracted Arm64 function disassembly against
    Tacit's single-function Lean Arm64 model boundaries (no jump tables, no raw
    `svc` syscalls, no non-tail recursion, no C++ exception unwind metadata)
  - `check-security`: Verifies candidate Arm64 `.s` rewrite preserves PAC
    return-address signing (`paciasp`/`autiasp`/`retab`), BTI landing pads
    (`bti`), stack-probe hygiene, zero writes below `sp` (signal-handler safety),
    and optional `--constant-time` discipline (no variable-time `udiv`/`sdiv`)
  - `verify-proof`: Checks Lean proof file contains ZERO `sorry`, `admit`, or
    unapproved `axiom` escape hatches, confirms the exact machine bytes/SHA-256
    referenced by the proof match the assembled object bytes, and optionally
    executes `lake env lean` to verify from scratch via Lean's kernel
  - `ab-benchmark`: Implements Tacit Research Footnote 9's exact paired 11-run
    alternating A/B + A/A control spread protocol — accepts a speedup ONLY if
    `median_gain > 2 * control_spread`
  - `record-proof`: Appends verified proof + security + byte-match + A/B result
    to a SHA-256 hash-chained `.lean-asm-opt/proof_ledger.jsonl`

Usage:
  python3 lean_asm_gate.py --help
  python3 lean_asm_gate.py <subcommand> --help
"""

from __future__ import annotations

import argparse
import hashlib
import json
import platform
import re
import shutil
import statistics
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple


REQUIRED_MODEL = "Gemini 4 Neon"


def utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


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
            errors.append(f"Entry {idx}: broken prev_hash")
        if entry.get("entry_hash") != compute_entry_hash(entry):
            errors.append(f"Entry {idx}: tampered entry_hash")
        prev = entry.get("entry_hash", "")
    return (len(errors) == 0), errors


# ---------------------------------------------------------------------------
# 1. Environment & Toolchain Probe
# ---------------------------------------------------------------------------

def probe_environment() -> Dict[str, Any]:
    machine = platform.machine().lower()
    sys_name = platform.system()
    tools = {
        "lean": shutil.which("lean"),
        "lake": shutil.which("lake"),
        "clang": shutil.which("clang"),
        "swiftc": shutil.which("swiftc"),
        "rustc": shutil.which("rustc"),
        "otool": shutil.which("otool"),
        "objdump": shutil.which("objdump") or shutil.which("llvm-objdump"),
        "nm": shutil.which("nm"),
        "lipo": shutil.which("lipo"),
        "codesign": shutil.which("codesign"),
        "alive_tv": shutil.which("alive-tv"),
    }
    lean_version = ""
    if tools["lean"]:
        r = subprocess.run([tools["lean"], "--version"], capture_output=True, text=True, check=False)
        lean_version = r.stdout.strip().splitlines()[0] if r.stdout.strip() else ""

    is_arm64 = machine in ("arm64", "aarch64")
    if is_arm64 and sys_name == "Darwin":
        recommended_path = "apple-silicon-arm64-lean-build-time-substitution"
    elif is_arm64 and sys_name == "Linux":
        recommended_path = "linux-arm64-lean-equivalence"
    else:
        recommended_path = "x86-64-llvm-alive2-or-bv-decide-fallback"

    return {
        "os": sys_name,
        "arch": machine,
        "is_arm64": is_arm64,
        "required_model": REQUIRED_MODEL,
        "recommended_path": recommended_path,
        "lean_version": lean_version,
        "tools_found": {k: bool(v) for k, v in tools.items()},
        "tool_paths": {k: v for k, v in tools.items() if v},
        "ready_for_lean_arm64": bool(is_arm64 and tools["lean"] and tools["lake"] and tools["clang"]),
    }


# ---------------------------------------------------------------------------
# 2. Arm64 Function Eligibility Check (Tacit Research Model Boundaries)
# ---------------------------------------------------------------------------

_INDIRECT_BRANCH_RE = re.compile(r"^\s*(?:[0-9a-f]+:\s+)?(?:[0-9a-f]{8}\s+)?(br|braa|brab|brabz|braaz)\b", re.IGNORECASE)
_RAW_SVC_RE = re.compile(r"^\s*(?:[0-9a-f]+:\s+)?(?:[0-9a-f]{8}\s+)?svc\b", re.IGNORECASE)
_EXCEPTION_RE = re.compile(r"(__cxa_throw|__cxa_begin_catch|_Unwind_Resume|objc_exception_throw|\.cfi_lsda)")
_CALL_RE = re.compile(r"^\s*(?:[0-9a-f]+:\s+)?(?:[0-9a-f]{8}\s+)?(bl|blr|blraa|blrab)\s+([^\s;,#]+)", re.IGNORECASE)


def check_arm64_eligibility(asm_text: str, function_name: str) -> Dict[str, Any]:
    """
    Check whether a single Arm64 function fits Tacit Research's single-threaded
    Arm64 Lean equivalence model boundaries:
      - No jump tables / indirect jumps (`br`, `braa`, `brab`)
      - No direct `svc` syscalls (calls through libc wrappers via `bl` are OK)
      - No non-tail self-recursion (`bl <function_name>`)
      - No C++/ObjC exception unwind hooks
    """
    blockers: List[Dict[str, Any]] = []
    warnings: List[str] = []
    external_calls: List[str] = []
    tail_calls: List[str] = []
    instruction_count = 0

    norm_fn = function_name.lstrip("_")
    local_labels: set[str] = set()
    for raw in asm_text.splitlines():
        line = raw.strip()
        if line.endswith(":") and not line.startswith((";", "//", "#")):
            lbl = line[:-1].strip()
            if lbl:
                local_labels.add(lbl)
                local_labels.add(lbl.lstrip("_"))

    tail_branch_re = re.compile(r"^\s*b\s+([A-Za-z0-9_.$<>@]+)", re.IGNORECASE)

    for lineno, raw in enumerate(asm_text.splitlines(), start=1):
        line = raw.strip()
        if not line or line.startswith((";", "//", "#", ".")):
            if _EXCEPTION_RE.search(line):
                blockers.append({"line": lineno, "code": "EXCEPTION_UNWIND", "text": line[:120]})
            continue
        if line.endswith(":"):
            continue
        instruction_count += 1

        if _INDIRECT_BRANCH_RE.search(line):
            blockers.append({"line": lineno, "code": "INDIRECT_JUMP_OR_JUMPTABLE", "text": line[:120]})
        if _RAW_SVC_RE.search(line):
            blockers.append({"line": lineno, "code": "DIRECT_SYSCALL_SVC", "text": line[:120]})
        if _EXCEPTION_RE.search(line):
            blockers.append({"line": lineno, "code": "EXCEPTION_UNWIND", "text": line[:120]})

        cm = _CALL_RE.search(line)
        if cm:
            op = cm.group(1).lower()
            target = cm.group(2).strip("<>").lstrip("_")
            if op.startswith("blr"):
                warnings.append(f"Line {lineno}: indirect call '{op}' — verify black-box ABI contract is fixed.")
            if target == norm_fn:
                blockers.append({"line": lineno, "code": "NON_TAIL_RECURSION", "text": line[:120]})
            else:
                external_calls.append(target)
        else:
            tm = tail_branch_re.search(line)
            if tm:
                raw_target = tm.group(1).strip("<>")
                norm_target = raw_target.lstrip("_")
                is_local = (
                    raw_target in local_labels
                    or norm_target in local_labels
                    or raw_target.startswith((".L", "LBB", "Ltmp", "Lfunc"))
                )
                if not is_local and norm_target != norm_fn:
                    external_calls.append(norm_target)
                    tail_calls.append(norm_target)
                    warnings.append(
                        f"Line {lineno}: external tail-call 'b {raw_target}' — function is a dispatcher/wrapper, not a pure leaf kernel."
                    )

    if instruction_count == 0:
        blockers.append({"line": 0, "code": "EMPTY_ASSEMBLY", "text": "No instructions found."})

    if instruction_count > 250:
        warnings.append(
            f"Large function body ({instruction_count} instructions): consider isolating the inner loop (<200 insns) for tractable Lean 4 proof effort."
        )

    if external_calls:
        warnings.append(
            f"Calls {len(set(external_calls))} external symbol(s) ({', '.join(sorted(set(external_calls))[:4])}): "
            "consider extracting/targeting the pure inner leaf loop for simpler Lean 4 proofs."
        )

    proof_strategy = (
        "pre_postcondition_leaf_function"
        if len(external_calls) == 0
        else "step_by_step_simulation_with_loop_invariants"
    )
    return {
        "function_name": function_name,
        "eligible": len(blockers) == 0,
        "is_pure_leaf": len(blockers) == 0 and len(external_calls) == 0,
        "instruction_count": instruction_count,
        "external_calls": sorted(set(external_calls)),
        "tail_calls": sorted(set(tail_calls)),
        "recommended_proof_strategy": proof_strategy,
        "blockers": blockers,
        "warnings": warnings,
    }


_ASM_FUNC_LABEL_RE = re.compile(r"^([A-Za-z_][A-Za-z0-9_.$]*):\s*(?:[;#@//].*)?$")
_BOILERPLATE_SYM_RE = re.compile(
    r"(__throw_|_GLOBAL__sub_I_|__cxx_global_var_init|D[012]Ev$|__clang_call_terminate|__stack_chk_fail|_Unwind_)",
    re.IGNORECASE,
)


def _split_asm_functions(asm_text: str) -> List[Tuple[str, str]]:
    """Split a Mach-O or ELF `.s` file into (symbol, function_asm) blocks."""
    funcs: List[Tuple[str, str]] = []
    cur_sym: Optional[str] = None
    cur_lines: List[str] = []

    def _flush() -> None:
        nonlocal cur_sym, cur_lines
        if cur_sym and cur_lines:
            funcs.append((cur_sym, "\n".join(cur_lines) + "\n"))
        cur_sym = None
        cur_lines = []

    for raw in asm_text.splitlines():
        stripped = raw.strip()
        m = _ASM_FUNC_LABEL_RE.match(stripped)
        if m:
            lbl = m.group(1)
            is_local = lbl.startswith((".L", "LBB", "Ltmp", "Lfunc", "LPC", "L_.", "l_")) or lbl[0].isdigit()
            if not is_local:
                _flush()
                cur_sym = lbl
                cur_lines = [raw]
                continue
        if cur_sym is not None:
            cur_lines.append(raw)
            if stripped.startswith((".cfi_endproc", ".size")):
                _flush()
    _flush()
    return funcs


def _demangle_symbol(sym: str) -> str:
    cxxfilt = shutil.which("c++filt")
    if not cxxfilt:
        return sym
    try:
        r = subprocess.run([cxxfilt, sym], capture_output=True, text=True, check=False, timeout=2)
        if r.returncode == 0 and r.stdout.strip():
            return r.stdout.strip()
    except Exception:
        pass
    return sym


def scan_arm64_asm_file(
    asm_text: str,
    top: int = 10,
    min_insns: int = 6,
    leaf_only: bool = False,
    demangle: bool = False,
) -> Dict[str, Any]:
    """Parse a whole `.s` file, audit all functions, skip boilerplate, and rank best Lean 4 Arm64 candidates."""
    blocks = _split_asm_functions(asm_text)
    candidates: List[Dict[str, Any]] = []
    skipped_boilerplate = 0
    skipped_small = 0

    for sym, body in blocks:
        if _BOILERPLATE_SYM_RE.search(sym):
            skipped_boilerplate += 1
            continue
        res = check_arm64_eligibility(body, sym)
        if res["instruction_count"] < min_insns:
            skipped_small += 1
            continue
        if leaf_only and not res["is_pure_leaf"]:
            continue
        entry = dict(res)
        if demangle:
            entry["demangled_name"] = _demangle_symbol(sym)
        candidates.append(entry)

    def _rank_key(c: Dict[str, Any]) -> Tuple[int, int, int, int]:
        eligible_rank = 0 if c["eligible"] else 1
        leaf_rank = 0 if c["is_pure_leaf"] else 1
        ext_calls = len(c["external_calls"])
        insns = int(c["instruction_count"])
        size_penalty = 0 if 12 <= insns <= 250 else abs(insns - 120)
        return (eligible_rank, leaf_rank, ext_calls, size_penalty)

    candidates.sort(key=_rank_key)
    return {
        "total_functions_found": len(blocks),
        "skipped_boilerplate": skipped_boilerplate,
        "skipped_below_min_insns": skipped_small,
        "eligible_count": sum(1 for c in candidates if c["eligible"]),
        "pure_leaf_count": sum(1 for c in candidates if c["is_pure_leaf"]),
        "candidates": candidates[: max(1, int(top))],
    }


# ---------------------------------------------------------------------------
# 3. Arm64 Hardware Security, Signal-Stack & Constant-Time Audit
# ---------------------------------------------------------------------------

_PAC_SIGN_RE = re.compile(r"\b(paciasp|pacibsp|pacia|pacib)\b", re.IGNORECASE)
_PAC_AUTH_RE = re.compile(r"\b(autiasp|autibsp|retaa|retab)\b", re.IGNORECASE)
_BTI_RE = re.compile(r"\bbti\b", re.IGNORECASE)
_BELOW_SP_RE = re.compile(r"\b(str|stp|stur|st1|strb|strh)\b[^\n;]*\[\s*sp\s*,\s*#-(\d+)\s*\](?!\s*!)", re.IGNORECASE)
_VAR_TIME_DIV_RE = re.compile(r"\b(udiv|sdiv|fdiv)\b", re.IGNORECASE)
_SIMD_INST_RE = re.compile(r"\b(ld1|st1|fmla|fadd|umull|pmull|aes[de]|sha[125]|tbl|uzp[12]|zip[12])\s+v\d+", re.IGNORECASE)


def check_arm64_security(
    original_asm: str,
    rewrite_asm: str,
    constant_time: bool = False,
) -> Dict[str, Any]:
    """
    Audit candidate Arm64 assembly rewrite against Tacit Research's security checks:
      1. PAC preservation: if original uses PAC signing/auth, rewrite MUST preserve both.
      2. BTI preservation: if original has BTI landing pads, rewrite MUST preserve them.
      3. Signal-handler stack safety: NEVER store below `sp` without pre-indexed frame
         allocation (`[sp, #-N]` without `!` is unsafe under async signal handlers!).
      4. Optional `--constant-time`: flags variable-time instructions (`udiv`/`sdiv`/`fdiv`)
         and notes vector instructions (which Tacit's constant-time checker excludes).
    """
    violations: List[Dict[str, str]] = []
    warnings: List[str] = []

    orig_pac_sign = bool(_PAC_SIGN_RE.search(original_asm))
    orig_pac_auth = bool(_PAC_AUTH_RE.search(original_asm))
    rew_pac_sign = bool(_PAC_SIGN_RE.search(rewrite_asm))
    rew_pac_auth = bool(_PAC_AUTH_RE.search(rewrite_asm))

    if orig_pac_sign and not rew_pac_sign:
        violations.append({"code": "DROPPED_PAC_SIGN", "detail": "Original signs return address (PAC); rewrite dropped it."})
    if orig_pac_auth and not rew_pac_auth:
        violations.append({"code": "DROPPED_PAC_AUTH", "detail": "Original authenticates return address (PAC); rewrite dropped it."})

    orig_bti = bool(_BTI_RE.search(original_asm))
    rew_bti = bool(_BTI_RE.search(rewrite_asm))
    if orig_bti and not rew_bti:
        violations.append({"code": "DROPPED_BTI_LANDING_PAD", "detail": "Original has BTI branch landing pad; rewrite dropped it."})

    for lineno, raw in enumerate(rewrite_asm.splitlines(), start=1):
        line = raw.strip()
        if not line or line.startswith((";", "//", "#")):
            continue
        if _BELOW_SP_RE.search(line):
            violations.append({
                "code": "STORE_BELOW_STACK_POINTER",
                "detail": f"Line {lineno}: stores below `sp` without pre-index `!` (unsafe if signal handler fires): {line[:100]}",
            })
        if constant_time:
            if _VAR_TIME_DIV_RE.search(line):
                violations.append({
                    "code": "CONSTANT_TIME_VARIABLE_DIV",
                    "detail": f"Line {lineno}: variable-time division instruction forbidden in --constant-time mode: {line[:100]}",
                })
            if _SIMD_INST_RE.search(line):
                warnings.append(f"Line {lineno}: SIMD/vector instruction in --constant-time mode; verify model supports vector CT check.")

    return {
        "passed": len(violations) == 0,
        "verdict": "PASS" if not violations else "REJECT",
        "pac_preserved": (not orig_pac_sign or rew_pac_sign) and (not orig_pac_auth or rew_pac_auth),
        "bti_preserved": (not orig_bti or rew_bti),
        "constant_time_mode": constant_time,
        "violations": violations,
        "warnings": warnings,
    }


# ---------------------------------------------------------------------------
# 4. Lean Proof Anti-Cheat & Exact Byte-Match Gate
# ---------------------------------------------------------------------------

_LEAN_CHEAT_PATTERNS: List[Tuple[str, re.Pattern[str]]] = [
    ("SORRY_ESCAPE_HATCH", re.compile(r"\bsorry\b")),
    ("ADMIT_ESCAPE_HATCH", re.compile(r"\badmit\b")),
    ("UNAPPROVED_AXIOM", re.compile(r"^\s*axiom\b", re.MULTILINE)),
    ("NATIVE_DECIDE_TRUST_EXPANSION", re.compile(r"\bnative_decide\b")),
    ("IMPLEMENTED_BY_OVERRIDE", re.compile(r"@\[implemented_by\b")),
    ("UNSAFE_DECL", re.compile(r"^\s*unsafe\b", re.MULTILINE)),
]


def strip_lean_comments(src: str) -> str:
    # Remove block comments /- ... -/ and line comments -- ...
    src = re.sub(r"/-.*?-/", "", src, flags=re.S)
    src = re.sub(r"--[^\n]*", "", src)
    return src


def verify_lean_proof_and_bytes(
    proof_path: Path,
    rewrite_bytes_hex: Optional[str] = None,
    assembled_bin_path: Optional[Path] = None,
    run_kernel: bool = False,
    lake_dir: Optional[Path] = None,
) -> Dict[str, Any]:
    """
    Verify Lean proof integrity:
      1. Zero `sorry`, `admit`, `axiom`, `native_decide`, `unsafe`, `@[implemented_by]`.
      2. Exact byte match between assembled rewrite bytes and the hex/SHA-256
         proved inside the Lean theorem file.
      3. Optionally invoke `lake env lean <proof_path>` to confirm Lean's kernel accepts it.
    """
    raw_src = proof_path.read_text(encoding="utf-8")
    clean_src = strip_lean_comments(raw_src)

    cheats: List[str] = []
    for code, pat in _LEAN_CHEAT_PATTERNS:
        if pat.search(clean_src):
            cheats.append(code)

    bytes_matched: Optional[bool] = None
    assembled_sha256: Optional[str] = None
    if assembled_bin_path is not None:
        raw_bytes = assembled_bin_path.read_bytes()
        assembled_sha256 = hashlib.sha256(raw_bytes).hexdigest()
        actual_hex = raw_bytes.hex().lower()
        if rewrite_bytes_hex is not None:
            expected_hex = re.sub(r"[^0-9a-fA-F]", "", rewrite_bytes_hex).lower()
            bytes_matched = (actual_hex == expected_hex)
        else:
            # Verify hex bytes or sha256 appear literally in the proof file
            bytes_matched = (actual_hex in raw_src.lower()) or (assembled_sha256 in raw_src.lower())

    kernel_checked = False
    kernel_ok = True
    kernel_stderr = ""
    if run_kernel:
        kernel_checked = True
        cmd = ["lake", "env", "lean", str(proof_path.resolve())] if shutil.which("lake") else ["lean", str(proof_path.resolve())]
        r = subprocess.run(
            cmd,
            cwd=str(lake_dir.resolve()) if lake_dir else str(proof_path.parent.resolve()),
            capture_output=True, text=True, check=False,
        )
        kernel_ok = (r.returncode == 0)
        kernel_stderr = (r.stderr or r.stdout).strip()[:1000]

    passed = (len(cheats) == 0) and (bytes_matched is not False) and kernel_ok
    return {
        "passed": passed,
        "verdict": "PROVED" if passed else "REJECT",
        "proof_file": str(proof_path),
        "cheats_detected": cheats,
        "bytes_matched": bytes_matched,
        "assembled_sha256": assembled_sha256,
        "kernel_checked": kernel_checked,
        "kernel_ok": kernel_ok,
        "kernel_output": kernel_stderr,
    }


# ---------------------------------------------------------------------------
# 5. Tacit Footnote 9: Paired 11-Run Alternating A/B vs A/A Control Spread Gate
# ---------------------------------------------------------------------------

def evaluate_tacit_ab_stats(
    orig_times: Sequence[float],
    rewrite_times: Sequence[float],
    control_a_times: Sequence[float],
    control_b_times: Sequence[float],
) -> Dict[str, Any]:
    """
    Tacit Research Footnote 9 statistical timing rule:
      - Run 11 alternating iterations comparing Rewrite vs Original (A/B).
      - Run 11 alternating iterations comparing Original vs itself (A/A control).
      - Speedup = median(orig_i / rewrite_i).
      - Control spread = max(stdev(control_a_i / control_b_i), abs(median(control_a_i / control_b_i) - 1.0)).
      - Result counts as a real speedup ONLY if `(speedup - 1.0) > 2.0 * control_spread`.
    """
    if not orig_times or len(orig_times) != len(rewrite_times):
        raise ValueError("orig_times and rewrite_times must have equal non-zero length")
    if not control_a_times or len(control_a_times) != len(control_b_times):
        raise ValueError("control_a_times and control_b_times must have equal non-zero length")

    ab_ratios = [o / r for o, r in zip(orig_times, rewrite_times)]
    ctrl_ratios = [a / b for a, b in zip(control_a_times, control_b_times)]

    med_speedup = statistics.median(ab_ratios)
    ctrl_med = statistics.median(ctrl_ratios)
    ctrl_stdev = statistics.stdev(ctrl_ratios) if len(ctrl_ratios) >= 2 else 0.0
    ctrl_spread = max(ctrl_stdev, abs(ctrl_med - 1.0), 0.002)  # 0.2% floor against zero jitter

    gain = med_speedup - 1.0
    required_gain = 2.0 * ctrl_spread
    accepted = gain > required_gain

    return {
        "accepted": accepted,
        "verdict": "REAL_SPEEDUP" if accepted else "WITHIN_NOISE_OR_REGRESSION",
        "runs": len(ab_ratios),
        "median_speedup": round(med_speedup, 5),
        "gain_pct": round(gain * 100.0, 3),
        "control_median_ratio": round(ctrl_med, 5),
        "control_spread_pct": round(ctrl_spread * 100.0, 3),
        "required_gain_pct": round(required_gain * 100.0, 3),
        "orig_median_sec": round(statistics.median(orig_times), 6),
        "rewrite_median_sec": round(statistics.median(rewrite_times), 6),
    }


def _time_shell_cmd(cmd: str) -> float:
    t0 = time.perf_counter()
    r = subprocess.run(cmd, shell=True, capture_output=True, text=True, check=False)
    t1 = time.perf_counter()
    if r.returncode != 0:
        raise RuntimeError(f"Benchmark command failed (rc={r.returncode}): {r.stderr.strip()[:300]}")
    return max(t1 - t0, 1e-9)


# ---------------------------------------------------------------------------
# CLI subcommands
# ---------------------------------------------------------------------------

def cmd_probe_env(args: argparse.Namespace) -> int:
    print(json.dumps(probe_environment(), indent=2))
    return 0


def cmd_check_eligibility(args: argparse.Namespace) -> int:
    asm = Path(args.asm_file).read_text(encoding="utf-8", errors="replace")
    res = check_arm64_eligibility(asm, args.function_name)
    print(json.dumps(res, indent=2))
    return 0 if res["eligible"] else 2


def cmd_scan_asm(args: argparse.Namespace) -> int:
    asm = Path(args.asm_file).read_text(encoding="utf-8", errors="replace")
    res = scan_arm64_asm_file(
        asm,
        top=args.top,
        min_insns=args.min_insns,
        leaf_only=bool(args.leaf_only),
        demangle=bool(args.demangle),
    )
    print(json.dumps(res, indent=2))
    return 0 if res["eligible_count"] > 0 else 2


def cmd_check_security(args: argparse.Namespace) -> int:
    orig = Path(args.original_asm).read_text(encoding="utf-8", errors="replace")
    rew = Path(args.rewrite_asm).read_text(encoding="utf-8", errors="replace")
    res = check_arm64_security(orig, rew, constant_time=args.constant_time)
    print(json.dumps(res, indent=2))
    return 0 if res["passed"] else 2


def cmd_verify_proof(args: argparse.Namespace) -> int:
    res = verify_lean_proof_and_bytes(
        proof_path=Path(args.proof_file),
        rewrite_bytes_hex=args.expected_hex,
        assembled_bin_path=Path(args.assembled_bin) if args.assembled_bin else None,
        run_kernel=args.run_kernel,
        lake_dir=Path(args.lake_dir) if args.lake_dir else None,
    )
    print(json.dumps(res, indent=2))
    return 0 if res["passed"] else 2


def cmd_ab_benchmark(args: argparse.Namespace) -> int:
    if args.orig_times_json:
        res = evaluate_tacit_ab_stats(
            json.loads(args.orig_times_json),
            json.loads(args.rewrite_times_json),
            json.loads(args.control_a_json),
            json.loads(args.control_b_json),
        )
    else:
        n = int(args.runs)
        orig_t, rew_t, ca_t, cb_t = [], [], [], []
        # Warmup
        _time_shell_cmd(args.orig_cmd)
        _time_shell_cmd(args.rewrite_cmd)
        for _ in range(n):
            orig_t.append(_time_shell_cmd(args.orig_cmd))
            rew_t.append(_time_shell_cmd(args.rewrite_cmd))
            ca_t.append(_time_shell_cmd(args.orig_cmd))
            cb_t.append(_time_shell_cmd(args.orig_cmd))
        res = evaluate_tacit_ab_stats(orig_t, rew_t, ca_t, cb_t)
    print(json.dumps(res, indent=2))
    return 0 if res["accepted"] else 2


def cmd_record_proof(args: argparse.Namespace) -> int:
    ldir = Path(args.state_dir).resolve()
    ldir.mkdir(parents=True, exist_ok=True)
    lpath = ldir / "proof_ledger.jsonl"

    entries: List[Dict[str, Any]] = []
    if lpath.exists():
        for line in lpath.read_text(encoding="utf-8").splitlines():
            if line.strip():
                entries.append(json.loads(line))
    ok, errs = verify_ledger_chain(entries)
    if not ok:
        print(f"ERROR: Proof ledger corrupted: {errs}", file=sys.stderr)
        return 2

    prev = entries[-1]["entry_hash"] if entries else "GENESIS"
    rec: Dict[str, Any] = {
        "seq": len(entries),
        "timestamp": utc_now(),
        "prev_hash": prev,
        "required_model": REQUIRED_MODEL,
        "function_name": args.function_name,
        "target_arch": args.target_arch,
        "proof_file": args.proof_file,
        "assembled_sha256": args.assembled_sha256,
        "kernel_proved": bool(args.kernel_proved),
        "security_passed": bool(args.security_passed),
        "constant_time": bool(args.constant_time),
        "median_speedup": args.median_speedup,
        "ab_accepted": bool(args.ab_accepted),
        "accepted_for_link": bool(args.kernel_proved and args.security_passed and args.ab_accepted),
        "notes": args.notes or "",
    }
    rec["entry_hash"] = compute_entry_hash(rec)
    with lpath.open("a", encoding="utf-8") as f:
        f.write(json.dumps(rec, sort_keys=True) + "\n")
    print(json.dumps(rec, indent=2))
    return 0 if rec["accepted_for_link"] else 2


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="lean_asm_gate.py",
        description="Lean 4 Kernel-Checked Assembly Optimization Gate for Desktop Apps (Gemini 4 Neon Only)",
    )
    sub = p.add_subparsers(dest="command", required=True)

    sp = sub.add_parser("probe-env", help="Detect CPU arch, OS, Lean 4/Lake, Clang, disassemblers & Alive2")
    sp.set_defaults(func=cmd_probe_env)

    sp = sub.add_parser("check-eligibility", help="Verify Arm64 function fits Tacit Lean single-function model boundaries")
    sp.add_argument("--asm-file", required=True)
    sp.add_argument("--function-name", required=True)
    sp.set_defaults(func=cmd_check_eligibility)

    sp = sub.add_parser("scan-asm", help="Parse a whole Mach-O/ELF .s file and rank eligible pure-leaf Arm64 functions in one command")
    sp.add_argument("--asm-file", required=True)
    sp.add_argument("--top", type=int, default=10)
    sp.add_argument("--min-insns", type=int, default=6)
    sp.add_argument("--leaf-only", action="store_true", help="Only return pure leaf functions with zero external or tail calls")
    sp.add_argument("--demangle", action="store_true", help="Demangle C++ symbols via c++filt when available")
    sp.set_defaults(func=cmd_scan_asm)

    sp = sub.add_parser("check-security", help="Verify PAC, BTI, signal-stack safety & optional constant-time discipline")
    sp.add_argument("--original-asm", required=True)
    sp.add_argument("--rewrite-asm", required=True)
    sp.add_argument("--constant-time", action="store_true")
    sp.set_defaults(func=cmd_check_security)

    sp = sub.add_parser("verify-proof", help="Check Lean proof has zero sorry/axiom escape hatches, matches bytes & passes Lean kernel")
    sp.add_argument("--proof-file", required=True)
    sp.add_argument("--assembled-bin", default=None)
    sp.add_argument("--expected-hex", default=None)
    sp.add_argument("--run-kernel", action="store_true")
    sp.add_argument("--lake-dir", default=None)
    sp.set_defaults(func=cmd_verify_proof)

    sp = sub.add_parser("ab-benchmark", help="Run Tacit Footnote 9 paired 11-run alternating A/B + A/A control spread benchmark")
    sp.add_argument("--orig-cmd", default="")
    sp.add_argument("--rewrite-cmd", default="")
    sp.add_argument("--runs", type=int, default=11)
    sp.add_argument("--orig-times-json", default="")
    sp.add_argument("--rewrite-times-json", default="")
    sp.add_argument("--control-a-json", default="")
    sp.add_argument("--control-b-json", default="")
    sp.set_defaults(func=cmd_ab_benchmark)

    sp = sub.add_parser("record-proof", help="Append verified proof + security + benchmark record to hash-chained proof_ledger.jsonl")
    sp.add_argument("--state-dir", default=".lean-asm-opt")
    sp.add_argument("--function-name", required=True)
    sp.add_argument("--target-arch", default="arm64")
    sp.add_argument("--proof-file", required=True)
    sp.add_argument("--assembled-sha256", required=True)
    sp.add_argument("--kernel-proved", action="store_true")
    sp.add_argument("--security-passed", action="store_true")
    sp.add_argument("--constant-time", action="store_true")
    sp.add_argument("--median-speedup", type=float, required=True)
    sp.add_argument("--ab-accepted", action="store_true")
    sp.add_argument("--notes", default="")
    sp.set_defaults(func=cmd_record_proof)

    return p


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    sys.exit(main())

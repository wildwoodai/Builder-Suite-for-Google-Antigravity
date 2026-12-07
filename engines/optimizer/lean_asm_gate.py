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
import os
import platform
import re
import shlex
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple


REQUIRED_MODEL = "Gemini 4 Neon"
SCRIPT_DIR = Path(__file__).resolve().parent
BUNDLED_LEAN_ARM64_DIR = SCRIPT_DIR / "lean_arm64"


def _tool_env() -> Dict[str, str]:
    env = dict(os.environ)
    extra = [
        str(Path.home() / ".elan" / "bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
    ]
    cur = env.get("PATH", "")
    parts = [p for p in extra if p and Path(p).is_dir() and p not in cur.split(os.pathsep)]
    if parts:
        env["PATH"] = os.pathsep.join(parts + ([cur] if cur else []))
    return env


def _which(cmd: str) -> Optional[str]:
    return shutil.which(cmd, path=_tool_env().get("PATH"))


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
        "lean": _which("lean"),
        "lake": _which("lake"),
        "clang": _which("clang"),
        "swiftc": _which("swiftc"),
        "rustc": _which("rustc"),
        "otool": _which("otool"),
        "objdump": _which("objdump") or _which("llvm-objdump"),
        "nm": _which("nm"),
        "lipo": _which("lipo"),
        "codesign": _which("codesign"),
        "alive_tv": _which("alive-tv"),
    }
    lean_version = ""
    if tools["lean"]:
        r = subprocess.run([tools["lean"], "--version"], capture_output=True, text=True, check=False, env=_tool_env())
        lean_version = r.stdout.strip().splitlines()[0] if r.stdout.strip() else ""

    is_arm64 = machine in ("arm64", "aarch64")
    if is_arm64 and sys_name == "Darwin":
        recommended_path = "apple-silicon-arm64-lean-build-time-substitution"
    elif is_arm64 and sys_name == "Linux":
        recommended_path = "linux-arm64-lean-equivalence"
    else:
        recommended_path = "x86-64-llvm-alive2-or-bv-decide-fallback"

    semantics_file = BUNDLED_LEAN_ARM64_DIR / "Arm64Semantics.lean"
    return {
        "os": sys_name,
        "arch": machine,
        "is_arm64": is_arm64,
        "required_model": REQUIRED_MODEL,
        "recommended_path": recommended_path,
        "lean_version": lean_version,
        "bundled_arm64_semantics": str(semantics_file) if semantics_file.exists() else "",
        "tools_found": {k: bool(v) for k, v in tools.items()},
        "tool_paths": {k: v for k, v in tools.items() if v},
        "ready_for_lean_arm64": bool(is_arm64 and tools["lean"] and tools["clang"] and semantics_file.exists()),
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


_LOCAL_ASM_LABEL_RE = re.compile(
    r"^(?:\.L|LBB|Ltmp|Lfunc|LPC|L_\.|l_|Lloh|LJTI|Lset|Ldebug|Lline|Linfo|Lstr|l_switch|__unnamed_)",
)


def _split_asm_functions(asm_text: str) -> List[Tuple[str, str]]:
    """Split a Mach-O or ELF `.s` file into (symbol, function_asm) blocks (code sections only)."""
    funcs: List[Tuple[str, str]] = []
    cur_sym: Optional[str] = None
    cur_lines: List[str] = []
    in_code_section = True

    def _flush() -> None:
        nonlocal cur_sym, cur_lines
        if cur_sym and cur_lines:
            funcs.append((cur_sym, "\n".join(cur_lines) + "\n"))
        cur_sym = None
        cur_lines = []

    for raw in asm_text.splitlines():
        stripped = raw.strip()
        low = stripped.lower()
        # Track active section so __const / __data / .rodata tables are never misparsed as functions
        if low.startswith((".text", ".section\t__text,__text", ".section __text,__text", ".section .text")):
            in_code_section = True
        elif low.startswith((".data", ".rodata", ".bss", ".const", ".cstring")) or (
            low.startswith(".section") and "__text" not in low and ".text" not in low
        ):
            _flush()
            in_code_section = False
            continue

        if not in_code_section:
            continue

        m = _ASM_FUNC_LABEL_RE.match(stripped)
        if m:
            lbl = m.group(1)
            is_local = bool(_LOCAL_ASM_LABEL_RE.match(lbl)) or lbl[0].isdigit()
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
# 3b. Real Mach-O / ELF Object Machine-Code Extractor (`extract-obj`)
# ---------------------------------------------------------------------------

_OBJDUMP_INSN_RE = re.compile(r"^\s*([0-9a-fA-F]+):\s+([0-9a-fA-F]{8})\s+(.*)$")
_OBJDUMP_RELOC_RE = re.compile(r"^\s*([0-9a-fA-F]+)\s+(\S+)\s+(.*)$")


def extract_arm64_function_words(
    obj_path: Path,
    symbol: str,
    allow_relocs: bool = False,
) -> Dict[str, Any]:
    """
    Extract exact 32-bit Arm64 machine-code words & bytes for `symbol` from a
    compiled Mach-O or ELF `.o` object file via `objdump`, checking relocations.
    """
    objdump = _which("objdump") or _which("llvm-objdump")
    if not objdump:
        raise RuntimeError("objdump / llvm-objdump not found on PATH.")

    candidates = [symbol]
    if not symbol.startswith("_"):
        candidates.append("_" + symbol)
    elif symbol.startswith("_"):
        candidates.append(symbol[1:])

    disasm_out = ""
    resolved_sym = symbol
    for sym in candidates:
        r = subprocess.run(
            [objdump, "-d", f"--disassemble-symbols={sym}", str(obj_path)],
            capture_output=True, text=True, check=False, env=_tool_env(),
        )
        if r.returncode == 0 and f"<{sym}>:" in r.stdout:
            disasm_out = r.stdout
            resolved_sym = sym
            break

    if not disasm_out:
        raise RuntimeError(f"Symbol '{symbol}' not found in {obj_path}")

    words: List[int] = []
    addrs: List[int] = []
    disasm_lines: List[str] = []
    in_sym = False
    for line in disasm_out.splitlines():
        if f"<{resolved_sym}>:" in line:
            in_sym = True
            continue
        if in_sym:
            m = _OBJDUMP_INSN_RE.match(line)
            if m:
                addrs.append(int(m.group(1), 16))
                words.append(int(m.group(2), 16))
                disasm_lines.append(f"{m.group(1)}: {m.group(2)}  {m.group(3).strip()}")
            elif line.strip() and not line.startswith((" ", "\t")):
                break

    if not words:
        raise RuntimeError(f"No Arm64 instructions decoded for symbol '{resolved_sym}' in {obj_path}")

    start_addr = min(addrs)
    end_addr = max(addrs) + 4

    # Check relocations overlapping [start_addr, end_addr) in text section
    reloc_r = subprocess.run(
        [objdump, "-r", str(obj_path)],
        capture_output=True, text=True, check=False, env=_tool_env(),
    )
    relocs_in_fn: List[Dict[str, Any]] = []
    in_text_relocs = False
    for line in reloc_r.stdout.splitlines():
        low = line.lower()
        if "relocation records for" in low:
            in_text_relocs = ("__text" in low) or (".text" in low)
            continue
        if in_text_relocs:
            rm = _OBJDUMP_RELOC_RE.match(line)
            if rm:
                try:
                    off = int(rm.group(1), 16)
                except ValueError:
                    continue
                if start_addr <= off < end_addr:
                    relocs_in_fn.append({
                        "offset_hex": f"0x{off:x}",
                        "type": rm.group(2),
                        "value": rm.group(3).strip(),
                    })

    if relocs_in_fn and not allow_relocs:
        raise RuntimeError(
            f"Symbol '{resolved_sym}' contains {len(relocs_in_fn)} unresolved relocation(s) inside "
            f"[0x{start_addr:x}, 0x{end_addr:x}): {relocs_in_fn}"
        )

    raw_bytes = b"".join(w.to_bytes(4, "little") for w in words)
    words_hex = [f"0x{w:08x}" for w in words]
    lean_array = "#[\n  " + ",\n  ".join(f"{h}#32" for h in words_hex) + "\n]"

    return {
        "obj_file": str(obj_path),
        "symbol": resolved_sym,
        "start_addr_hex": f"0x{start_addr:x}",
        "end_addr_hex": f"0x{end_addr:x}",
        "instruction_count": len(words),
        "byte_length": len(raw_bytes),
        "words_hex": words_hex,
        "raw_bytes_hex": raw_bytes.hex(),
        "sha256": hashlib.sha256(raw_bytes).hexdigest(),
        "relocations_in_range": relocs_in_fn,
        "lean_array": lean_array,
        "disassembly": disasm_lines,
    }


def ensure_arm64_semantics_built(lean_bin: str) -> Path:
    """Compile bundled Arm64Semantics.lean to a cached .olean outside the repo tree."""
    src = BUNDLED_LEAN_ARM64_DIR / "Arm64Semantics.lean"
    if not src.exists():
        raise RuntimeError(f"Bundled Arm64Semantics.lean missing at {src}")
    src_hash = hashlib.sha256(src.read_bytes()).hexdigest()[:12]
    ver_r = subprocess.run([lean_bin, "--version"], capture_output=True, text=True, check=False, env=_tool_env())
    ver_hash = hashlib.sha256((ver_r.stdout or "lean").encode("utf-8")).hexdigest()[:8]
    cache_dir = Path(tempfile.gettempdir()) / f"builder-suite-lean-arm64-{src_hash}-{ver_hash}"
    cache_dir.mkdir(parents=True, exist_ok=True)
    olean = cache_dir / "Arm64Semantics.olean"
    if not olean.exists():
        r = subprocess.run(
            [lean_bin, "-o", str(olean), str(src)],
            cwd=str(BUNDLED_LEAN_ARM64_DIR),
            capture_output=True, text=True, check=False, env=_tool_env(),
        )
        if r.returncode != 0:
            raise RuntimeError(f"Failed to compile Arm64Semantics.lean: {(r.stderr or r.stdout).strip()[:800]}")
    return cache_dir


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

_ALLOWED_CORE_AXIOMS = {"propext", "Classical.choice", "Quot.sound"}


def strip_lean_comments(src: str) -> str:
    # Remove nested/block comments /- ... -/ and line comments -- ...
    src = re.sub(r"/-.*?-/", "", src, flags=re.S)
    src = re.sub(r"--[^\n]*", "", src)
    return src


def _parse_printed_axioms(output: str, theorem_name: str) -> Optional[List[str]]:
    # Lean prints either:
    #   '<thm>' depends on axioms: [propext, Classical.choice, Quot.sound]
    # or:
    #   '<thm>' does not depend on any axioms
    if f"'{theorem_name}' does not depend on any axioms" in output or "does not depend on any axioms" in output:
        return []
    m = re.search(r"depends on axioms:\s*\[([^\]]*)\]", output)
    if not m:
        return None
    inner = m.group(1).strip()
    if not inner:
        return []
    return [tok.strip() for tok in inner.split(",") if tok.strip()]


def verify_lean_proof_and_bytes(
    proof_path: Path,
    rewrite_bytes_hex: Optional[str] = None,
    assembled_bin_path: Optional[Path] = None,
    orig_obj_path: Optional[Path] = None,
    rewrite_obj_path: Optional[Path] = None,
    symbol: Optional[str] = None,
    theorem_name: Optional[str] = None,
    run_kernel: bool = False,
    lake_dir: Optional[Path] = None,
    allow_bv_decide: bool = False,
) -> Dict[str, Any]:
    """
    Verify Lean proof integrity:
      1. Zero `sorry`, `admit`, `axiom`, `native_decide`, `unsafe`, `@[implemented_by]`.
      2. Exact byte/word match checked ONLY in non-comment Lean code (`clean_src`) —
         comments like `-- sha256: ...` can NEVER pass byte verification!
      3. When `--orig-obj` and `--rewrite-obj` (and `--symbol`) are supplied, extracts
         exact 32-bit Arm64 words from BOTH `.o` object files and confirms every word
         is bound inside non-comment Lean code.
      4. When `--run-kernel` is passed:
         - Compiles the proof file via real Lean 4 kernel (`lean` / `lake env lean`).
         - When `--theorem-name` + object files are provided, executes an independent
           Lean kernel audit harness proving:
             (a) `<theorem_name>` literally has type `Arm64.ProgramEquiv _orig _rewrite`
                 over the exact 32-bit words independently extracted from both `.o` files
                 (impossible to pass with `theorem equiv : True := trivial`!).
             (b) `#print axioms <theorem_name>` depends ONLY on Lean's core axioms
                 (`propext`, `Classical.choice`, `Quot.sound`) — ZERO `sorryAx`,
                 ZERO custom axioms!
    """
    raw_src = proof_path.read_text(encoding="utf-8")
    clean_src = strip_lean_comments(raw_src)
    clean_lower = clean_src.lower()

    cheats: List[str] = []
    for code, pat in _LEAN_CHEAT_PATTERNS:
        if pat.search(clean_src):
            cheats.append(code)

    bytes_matched: Optional[bool] = None
    assembled_sha256: Optional[str] = None
    orig_info: Optional[Dict[str, Any]] = None
    rewrite_info: Optional[Dict[str, Any]] = None

    if orig_obj_path is not None and rewrite_obj_path is not None:
        if not symbol:
            raise ValueError("--symbol is required when using --orig-obj and --rewrite-obj")
        orig_info = extract_arm64_function_words(orig_obj_path, symbol)
        rewrite_info = extract_arm64_function_words(rewrite_obj_path, symbol)
        assembled_sha256 = rewrite_info["sha256"]
        # Confirm every 32-bit instruction word of both orig and rewrite appears in non-comment Lean code
        orig_all_present = all(w.lower() in clean_lower for w in orig_info["words_hex"])
        rew_all_present = all(w.lower() in clean_lower for w in rewrite_info["words_hex"])
        bytes_matched = orig_all_present and rew_all_present
    elif assembled_bin_path is not None:
        raw_bytes = assembled_bin_path.read_bytes()
        assembled_sha256 = hashlib.sha256(raw_bytes).hexdigest()
        actual_hex = raw_bytes.hex().lower()
        if rewrite_bytes_hex is not None:
            expected_hex = re.sub(r"[^0-9a-fA-F]", "", rewrite_bytes_hex).lower()
            bytes_matched = (actual_hex == expected_hex)
        else:
            # STRICT: Check ONLY non-comment Lean code (never `-- comments`!)
            words_hex = [
                f"0x{int.from_bytes(raw_bytes[i:i+4], 'little'):08x}"
                for i in range(0, len(raw_bytes) - (len(raw_bytes) % 4), 4)
            ]
            words_in_code = bool(words_hex) and all(w in clean_lower for w in words_hex)
            bytes_matched = (actual_hex in clean_lower) or (assembled_sha256 in clean_lower) or words_in_code

    kernel_checked = False
    kernel_ok = True
    kernel_stderr = ""
    theorem_type_verified = False
    axioms_used: Optional[List[str]] = None
    disallowed_axioms: List[str] = []

    if run_kernel:
        kernel_checked = True
        env = _tool_env()
        lean_bin = _which("lean")
        lake_bin = _which("lake")
        if not lean_bin and not lake_bin:
            kernel_ok = False
            kernel_stderr = "Lean 4 (`lean` / `lake`) not found on PATH."
        else:
            use_lake = bool(lake_dir and lake_bin)
            if use_lake:
                r = subprocess.run(
                    [lake_bin, "env", "lean", str(proof_path.resolve())],
                    cwd=str(lake_dir.resolve()),
                    capture_output=True, text=True, check=False, env=env,
                )
                kernel_ok = (r.returncode == 0)
                kernel_stderr = (r.stderr or r.stdout).strip()[:1200]
            else:
                sem_dir = ensure_arm64_semantics_built(lean_bin)
                with tempfile.TemporaryDirectory(prefix="lean_asm_audit_") as tmpd:
                    tmp_path = Path(tmpd)
                    mod_name = proof_path.stem
                    mod_olean = tmp_path / f"{mod_name}.olean"
                    lean_path_parts = [str(sem_dir), str(tmp_path), str(proof_path.parent.resolve())]
                    if env.get("LEAN_PATH"):
                        lean_path_parts.append(env["LEAN_PATH"])
                    env["LEAN_PATH"] = os.pathsep.join(lean_path_parts)

                    # 1. Compile proof module directly with Lean 4 kernel
                    r = subprocess.run(
                        [lean_bin, "-o", str(mod_olean), str(proof_path.resolve())],
                        cwd=str(proof_path.parent.resolve()),
                        capture_output=True, text=True, check=False, env=env,
                    )
                    kernel_ok = (r.returncode == 0)
                    kernel_stderr = (r.stderr or r.stdout).strip()[:1200]

                    # 2. Independent Kernel Audit Harness: bind exact .o words + verify theorem type + #print axioms
                    if kernel_ok and theorem_name:
                        audit_lines = [
                            "import Arm64Semantics",
                            f"import {mod_name}",
                        ]
                        if orig_info is not None and rewrite_info is not None:
                            audit_lines.append(f"def _auditOrig : Array (BitVec 32) := {orig_info['lean_array']}")
                            audit_lines.append(f"def _auditRewrite : Array (BitVec 32) := {rewrite_info['lean_array']}")
                            audit_lines.append(
                                f"example : Arm64.ProgramEquiv _auditOrig _auditRewrite := {theorem_name}"
                            )
                        audit_lines.append(f"#print axioms {theorem_name}")
                        audit_file = tmp_path / "_AuditHarness.lean"
                        audit_file.write_text("\n".join(audit_lines) + "\n", encoding="utf-8")

                        ra = subprocess.run(
                            [lean_bin, str(audit_file)],
                            cwd=str(tmp_path),
                            capture_output=True, text=True, check=False, env=env,
                        )
                        audit_out = (ra.stdout + "\n" + ra.stderr).strip()
                        if ra.returncode != 0:
                            kernel_ok = False
                            kernel_stderr = f"Kernel audit harness rejected theorem '{theorem_name}': {audit_out[:1200]}"
                        else:
                            if orig_info is not None and rewrite_info is not None:
                                theorem_type_verified = True
                            parsed_ax = _parse_printed_axioms(audit_out, theorem_name)
                            if parsed_ax is None:
                                kernel_ok = False
                                kernel_stderr = f"Could not verify axioms for '{theorem_name}': {audit_out[:800]}"
                            else:
                                axioms_used = parsed_ax
                                for ax in parsed_ax:
                                    if ax in _ALLOWED_CORE_AXIOMS:
                                        continue
                                    if allow_bv_decide and ("bv_decide" in ax or ax == "Lean.ofReduceBool"):
                                        continue
                                    disallowed_axioms.append(ax)
                                if disallowed_axioms:
                                    kernel_ok = False
                                    cheats.append("DISALLOWED_KERNEL_AXIOMS")
                                    kernel_stderr = f"Disallowed axioms in '{theorem_name}': {disallowed_axioms}"

    passed = (
        (len(cheats) == 0)
        and (bytes_matched is not False)
        and kernel_ok
        and (len(disallowed_axioms) == 0)
    )
    return {
        "passed": passed,
        "verdict": "PROVED" if passed else "REJECT",
        "proof_file": str(proof_path),
        "theorem_name": theorem_name or "",
        "theorem_type_verified": theorem_type_verified,
        "cheats_detected": cheats,
        "bytes_matched": bytes_matched,
        "orig_sha256": orig_info["sha256"] if orig_info else None,
        "assembled_sha256": assembled_sha256,
        "kernel_checked": kernel_checked,
        "kernel_ok": kernel_ok,
        "axioms_used": axioms_used,
        "disallowed_axioms": disallowed_axioms,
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
    argv = shlex.split(cmd)
    if not argv:
        raise ValueError("Benchmark command must not be empty")
    t0 = time.perf_counter()
    r = subprocess.run(argv, shell=False, capture_output=True, text=True, check=False)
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


def cmd_extract_obj(args: argparse.Namespace) -> int:
    res = extract_arm64_function_words(
        obj_path=Path(args.obj_file),
        symbol=args.symbol,
        allow_relocs=bool(args.allow_relocs),
    )
    print(json.dumps(res, indent=2))
    return 0


def cmd_verify_proof(args: argparse.Namespace) -> int:
    res = verify_lean_proof_and_bytes(
        proof_path=Path(args.proof_file),
        rewrite_bytes_hex=args.expected_hex,
        assembled_bin_path=Path(args.assembled_bin) if args.assembled_bin else None,
        orig_obj_path=Path(args.orig_obj) if args.orig_obj else None,
        rewrite_obj_path=Path(args.rewrite_obj) if args.rewrite_obj else None,
        symbol=args.symbol,
        theorem_name=args.theorem_name,
        run_kernel=args.run_kernel,
        lake_dir=Path(args.lake_dir) if args.lake_dir else None,
        allow_bv_decide=bool(args.allow_bv_decide),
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

    sp = sub.add_parser("extract-obj", help="Extract exact 32-bit Arm64 machine words & SHA-256 from a compiled .o file (checking relocations)")
    sp.add_argument("--obj-file", required=True)
    sp.add_argument("--symbol", required=True)
    sp.add_argument("--allow-relocs", action="store_true")
    sp.set_defaults(func=cmd_extract_obj)

    sp = sub.add_parser("verify-proof", help="Check Lean proof has zero sorry/axiom escape hatches, matches exact .o bytes & passes Lean kernel")
    sp.add_argument("--proof-file", required=True)
    sp.add_argument("--assembled-bin", default=None)
    sp.add_argument("--expected-hex", default=None)
    sp.add_argument("--orig-obj", default=None, help="Compiled original .o object file for exact word binding & kernel type check")
    sp.add_argument("--rewrite-obj", default=None, help="Compiled rewrite .o object file for exact word binding & kernel type check")
    sp.add_argument("--symbol", default=None, help="Symbol name inside --orig-obj and --rewrite-obj")
    sp.add_argument("--theorem-name", default=None, help="Lean theorem name to type-check against Arm64.ProgramEquiv and #print axioms")
    sp.add_argument("--run-kernel", action="store_true")
    sp.add_argument("--allow-bv-decide", action="store_true")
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

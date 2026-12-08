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
import atexit
import hashlib
import json
import os
import platform
import re
import secrets
import shlex
import shutil
import stat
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


_FALLBACK_TEMP_DIRS: List[tempfile.TemporaryDirectory[str]] = []


def _cleanup_fallback_temp_dirs() -> None:
    while _FALLBACK_TEMP_DIRS:
        td = _FALLBACK_TEMP_DIRS.pop()
        try:
            td.cleanup()
        except Exception:
            pass


atexit.register(_cleanup_fallback_temp_dirs)


def _is_private_user_dir(path: Path) -> bool:
    """Verify path exists, is a real directory (not a symlink), owned by current user, and mode 0o700."""
    try:
        st = os.lstat(path)
    except OSError:
        return False
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
        return False
    if hasattr(os, "getuid"):
        if st.st_uid != os.getuid():
            return False
        if stat.S_IMODE(st.st_mode) != 0o700:
            return False
    return True


def _prepare_private_cache_dir(base_dir: Path, leaf_name: str) -> Optional[Path]:
    """Create or verify a private user-owned 0o700 cache dir, refusing symlinks."""
    try:
        base_dir.parent.mkdir(parents=True, exist_ok=True)
        for target in (base_dir, base_dir / leaf_name):
            if os.path.lexists(target):
                st = os.lstat(target)
                if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
                    return None
                if hasattr(os, "getuid") and st.st_uid != os.getuid():
                    return None
                if hasattr(os, "getuid") and stat.S_IMODE(st.st_mode) != 0o700:
                    os.chmod(target, 0o700)
            else:
                os.mkdir(target, 0o700)
                if hasattr(os, "getuid"):
                    os.chmod(target, 0o700)
            if not _is_private_user_dir(target):
                return None
        return base_dir / leaf_name
    except OSError:
        return None


def _new_private_temp_cache_dir(uid_tag: str) -> Path:
    td = tempfile.TemporaryDirectory(prefix=f"lean-arm64-{uid_tag}-")
    _FALLBACK_TEMP_DIRS.append(td)
    cache_dir = Path(td.name)
    try:
        os.chmod(cache_dir, 0o700)
    except OSError:
        pass
    return cache_dir


def ensure_arm64_semantics_built(lean_bin: str) -> Path:
    """Compile bundled Arm64Semantics.lean to a private user-owned 0o700 cached .olean."""
    src = BUNDLED_LEAN_ARM64_DIR / "Arm64Semantics.lean"
    if not src.exists():
        raise RuntimeError(f"Bundled Arm64Semantics.lean missing at {src}")
    src_hash = hashlib.sha256(src.read_bytes()).hexdigest()[:12]
    ver_r = subprocess.run([lean_bin, "--version"], capture_output=True, text=True, check=False, env=_tool_env())
    ver_hash = hashlib.sha256((ver_r.stdout or "lean").encode("utf-8")).hexdigest()[:8]

    xdg = os.environ.get("XDG_CACHE_HOME", "").strip()
    cache_home = Path(xdg) if (xdg and Path(xdg).is_absolute()) else (Path.home() / ".cache")
    uid_tag = f"u{os.getuid()}" if hasattr(os, "getuid") else "user"
    cache_root = cache_home / f"lean-arm64-cache-{uid_tag}"
    leaf_name = f"arm64-sem-{src_hash}-{ver_hash}"
    cache_dir = _prepare_private_cache_dir(cache_root, leaf_name)
    if cache_dir is None:
        cache_dir = _new_private_temp_cache_dir(uid_tag)

    olean = cache_dir / "Arm64Semantics.olean"
    need_build = True
    if os.path.lexists(olean):
        try:
            st_o = os.lstat(olean)
            valid_olean = (
                not stat.S_ISLNK(st_o.st_mode)
                and stat.S_ISREG(st_o.st_mode)
                and (not hasattr(os, "getuid") or st_o.st_uid == os.getuid())
            )
        except OSError:
            valid_olean = False
        if not valid_olean:
            cache_dir = _new_private_temp_cache_dir(uid_tag)
            olean = cache_dir / "Arm64Semantics.olean"
        else:
            need_build = False

    if need_build:
        tmp_olean = cache_dir / f"Arm64Semantics.{os.getpid()}.tmp.olean"
        r = subprocess.run(
            [lean_bin, "-o", str(tmp_olean), str(src)],
            cwd=str(BUNDLED_LEAN_ARM64_DIR),
            capture_output=True, text=True, check=False, env=_tool_env(),
        )
        if r.returncode != 0:
            try:
                tmp_olean.unlink(missing_ok=True)
            except OSError:
                pass
            raise RuntimeError(f"Failed to compile Arm64Semantics.lean: {(r.stderr or r.stdout).strip()[:800]}")
        tmp_olean.replace(olean)
    return cache_dir


# ---------------------------------------------------------------------------
# 4. Lean Proof Anti-Cheat & Exact Byte-Match Gate
# ---------------------------------------------------------------------------

_LEAN_CHEAT_PATTERNS: List[Tuple[str, re.Pattern[str]]] = [
    ("SORRY_ESCAPE_HATCH", re.compile(r"\bsorry\b")),
    ("ADMIT_ESCAPE_HATCH", re.compile(r"\badmit\b")),
    ("UNAPPROVED_AXIOM", re.compile(r"\baxiom\b")),
    ("NATIVE_DECIDE_TRUST_EXPANSION", re.compile(r"\bnative_decide\b")),
    (
        "IMPLEMENTED_BY_OVERRIDE",
        re.compile(r"(?:@\[[^\]]*\bimplemented_by\b|\battribute\s*\[[^\]]*\bimplemented_by\b)"),
    ),
    (
        "EXTERN_OVERRIDE",
        re.compile(r"(?:@\[[^\]]*\bextern\b|\battribute\s*\[[^\]]*\bextern\b)"),
    ),
    ("UNSAFE_DECL", re.compile(r"\bunsafe\b")),
    ("CUSTOM_INTERPOLATED_STR_SYNTAX", re.compile(r"\binterpolatedStr\b")),
]

_LEAN_INTERP_STR_KEYWORDS = frozenset({
    "s!", "m!", "f!", "v!", "println!",
    "reportIssue!", "reportDbgIssue!", "reportEMatchIssue!",
    "dbg_trace", "throwError", "logInfo", "logWarning", "logError",
})
_LEAN_INTERP_STR_1ARG_KEYWORDS = frozenset({
    "throwErrorAt", "logInfoAt", "logWarningAt", "logErrorAt",
    "throwNamedError", "logNamedError", "logNamedWarning",
})
_LEAN_INTERP_STR_2ARG_KEYWORDS = frozenset({
    "throwNamedErrorAt", "logNamedErrorAt", "logNamedWarningAt",
})
_LEAN_INTERP_STR_BRACKET_KEYWORDS = frozenset({
    "trace", "trace_goal",
})
_LEAN_INTERP_ARG_DELIMS = {"(": ")", "[": "]", "{": "}", "⟨": "⟩", "‹": "›"}
_PURE_LEAN_IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")

_ALLOWED_CORE_AXIOMS = frozenset({"propext", "Classical.choice", "Quot.sound"})
_ALLOWED_BV_DECIDE_AXIOMS = frozenset({"Lean.ofReduceBool", "Lean.trustCompiler"})
_RESERVED_LEAN_MODULE_NAMES = frozenset({
    "Init", "Std", "Lean", "Lake", "Arm64Semantics", "_AuditHarness",
})
_THEOREM_NAME_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_.]*")
_KERNEL_SORRY_WARNING_RE = re.compile(
    r"(?:declaration\s+[^\n]*uses\s+[`'\"«]?(?:sorry|admit)[`'\"»]?|uses\s+[`'\"«](?:sorry|admit)[`'\"»])",
    re.IGNORECASE,
)
_SHADOW_ARM64_FILENAMES = {"arm64semantics.lean", "arm64semantics.olean"}


def _validate_theorem_name(theorem_name: str) -> bool:
    if not isinstance(theorem_name, str) or not theorem_name or not _THEOREM_NAME_RE.fullmatch(theorem_name):
        return False
    if ".." in theorem_name or theorem_name.endswith("."):
        return False
    return True


def _is_lean_ident_char(ch: str) -> bool:
    return bool(ch) and (ch.isalnum() or ch in "_'»")


def _plain_lex_desyncs_at_end(snippet: str) -> bool:
    """Return True iff plain (non-interpolated) Lean 4 lexing of `snippet` ends inside an
    unclosed string, raw string, char literal, guillemet, block comment, or line comment."""
    i = 0
    n = len(snippet)
    depth = 0
    in_string = False
    in_char = False
    in_guillemet = False
    in_line_comment = False
    raw_hashes = 0
    while i < n:
        ch = snippet[i]
        nxt = snippet[i + 1] if i + 1 < n else ""
        if in_line_comment:
            if ch == "\n":
                in_line_comment = False
            i += 1
            continue
        if depth > 0:
            if ch == "/" and nxt == "-":
                depth += 1
                i += 2
            elif ch == "-" and nxt == "/":
                depth -= 1
                i += 2
            else:
                i += 1
            continue
        if in_guillemet:
            if ch == "»":
                in_guillemet = False
            i += 1
            continue
        if raw_hashes > 0:
            if ch == '"':
                j = i + 1
                eh = 0
                while j < n and snippet[j] == "#" and eh < raw_hashes:
                    eh += 1
                    j += 1
                if eh == raw_hashes:
                    raw_hashes = 0
                    i = j
                    continue
            i += 1
            continue
        if in_string:
            if ch == "\\" and i + 1 < n:
                i += 2
                continue
            if ch == '"':
                in_string = False
            i += 1
            continue
        if in_char:
            if ch == "\\" and i + 1 < n:
                i += 2
                continue
            if ch in ("'", "\n"):
                in_char = False
            i += 1
            continue
        prev = snippet[i - 1] if i > 0 else ""
        if ch == "«":
            in_guillemet = True
            i += 1
        elif ch == "r" and nxt == "#" and not _is_lean_ident_char(prev):
            j = i + 1
            while j < n and snippet[j] == "#":
                j += 1
            if j < n and snippet[j] == '"':
                raw_hashes = j - (i + 1)
                i = j + 1
            else:
                i += 1
        elif ch == '"':
            in_string = True
            i += 1
        elif ch == "'" and not _is_lean_ident_char(prev):
            in_char = True
            i += 1
        elif ch == "-" and nxt == "-":
            in_line_comment = True
            i += 2
        elif ch == "/" and nxt == "-":
            depth = 1
            i += 2
        else:
            i += 1
    return bool(in_string or in_char or in_guillemet or in_line_comment or depth > 0 or raw_hashes > 0)


_NON_INTERP_BANG_MACROS = frozenset({"panic!", "unreachable!", "assert!", "debug_assert!"})
_LEAN_NON_MACRO_PREFIX_KEYWORDS = frozenset({
    "return", "in", "then", "else", "do", "where", "with", "by", "from", "at",
    "of", "as", "is", "let", "have", "match", "fun", "show", "if", "unless",
    "for", "while", "repeat", "try", "catch", "finally", "mut", "pure",
})
_LEAN_CORE_IMPORT_ROOTS = frozenset({"Init", "Std", "Lean", "Arm64Semantics"})
_LEAN_IMPORT_RE = re.compile(
    r"(?<!\.)\bimport\s+(?:(?:all|meta|public)\s+)*([^\s;(){}\[\],\"']+)"
)
_LEAN_BUILTIN_INTERP_MACRO_RE = re.compile(
    r"\b(?:throwErrorAt|throwNamedErrorAt|logInfoAt|logWarningAt|logErrorAt|"
    r"logNamedInfoAt|logNamedWarningAt|logNamedErrorAt|throwError|throwNamedError|"
    r"logInfo|logWarning|logError|dbg_trace)\b"
)


def _has_non_core_lean_import(masked_src: str) -> bool:
    """Return True if comment- and literal-masked `masked_src` imports any external module outside
    Lean core (`Init`/`Std`/`Lean`) and `Arm64Semantics` (including same-line `import Init import Foo`
    and `prelude import ...`), which could introduce custom `interpolatedStr` syntax/macros."""
    for m in _LEAN_IMPORT_RE.finditer(masked_src):
        mod = m.group(1).strip("«»")
        root = mod.split(".", 1)[0]
        if root not in _LEAN_CORE_IMPORT_ROOTS:
            return True
    return False


def _preceded_by_custom_macro_token(stripped_prefix: str, *, allow_prefix_ops: bool = False) -> bool:
    """Return True if the comment-stripped prefix immediately before `"` ends with a token
    that can legally invoke a custom `interpolatedStr` macro (e.g. `myMacro`, `foo!`, `(arg)`,
    `[arg]`, `«macro»`, or when `allow_prefix_ops=True` an operator like `%` or `:`), rather
    than a plain-string context (`:=`, `=`, `[`, `(`, `{`, `,`, `;`, `++`, `return`, `panic!`, etc.)."""
    k = len(stripped_prefix) - 1
    while k >= 0 and stripped_prefix[k].isspace():
        k -= 1
    if k < 0:
        return False
    ch = stripped_prefix[k]
    if ch in (")", "]", "}", "»", "⟩", "›", "?"):
        return True
    if ch == "!":
        j = k - 1
        while j >= 0 and _is_lean_ident_char(stripped_prefix[j]):
            j -= 1
        tok = stripped_prefix[j + 1 : k + 1]
        return tok not in _NON_INTERP_BANG_MACROS
    if _is_lean_ident_char(ch) or ch.isdigit():
        j = k
        while j >= 0 and (_is_lean_ident_char(stripped_prefix[j]) or stripped_prefix[j].isdigit()):
            j -= 1
        tok = stripped_prefix[j + 1 : k + 1]
        return tok not in _LEAN_NON_MACRO_PREFIX_KEYWORDS
    if allow_prefix_ops:
        two = stripped_prefix[k - 1 : k + 1] if k >= 1 else ""
        if two in (":=", "++", "=>", "<-") or ch in ("=", "(", "[", "{", ",", ";", "→", "←", "⟨", "|"):
            return False
        return True
    return False


def _scan_interp_str_end(
    src: str,
    start: int,
    *,
    _depth: int = 0,
    allow_any_nested_interp: bool = False,
) -> Tuple[int, bool, bool]:
    """
    Speculative recursive Lean 4 interpolated-string scanner starting at `src[start] == '"'`.
    Returns `(end_idx, saw_nested_quote, saw_comment_marker)` where `end_idx` is the index
    immediately after the balanced closing `"` (or `-1` if unbalanced).
    Handles arbitrary nesting of interpolated strings (`s!"{ "}" }"`, `myMacro "{ "}" }"`),
    raw strings (`r#"..."#`), char literals (`'"'`), guillemets (`«...»`), comments, and
    Lean 4 `SDiff` `\\` binary operators (accepting `\\"` as `SDiff` only when preceded by an
    expression-ending token, while rejecting plain-string escapes like `"{ \\" } --"`).
    """
    n = len(src)
    if start >= n or src[start] != '"' or _depth > 16:
        return -1, False, False
    _EXPR_END_CHARS = frozenset('"\'»)]}⟩›#!?·_')
    i = start + 1
    in_interp = True
    braces: List[int] = []
    saw_nested_quote = False
    saw_comment_marker = False
    saw_interp_brace = False
    prev_non_ws = ""

    while i < n:
        ch = src[i]
        nxt = src[i + 1] if i + 1 < n else ""
        if in_interp:
            if ch == "\\" and i + 1 < n:
                i += 2
                continue
            if (ch == "/" and nxt == "-") or (ch == "-" and nxt in ("/", "-")):
                saw_comment_marker = True
            if ch == "{":
                saw_interp_brace = True
                braces.append(1)
                in_interp = False
                prev_non_ws = ""
                i += 1
                continue
            if ch == '"':
                if not saw_interp_brace:
                    return -1, False, False
                return i + 1, saw_nested_quote, saw_comment_marker
            i += 1
            continue

        # Inside `{ ... }` interpolation expression
        if ch == "\\" and nxt == '"':
            # `\"` inside `{ ... }` is a plain-string escape (e.g. `"{ \" } --"`) unless `\` is
            # preceded by a Lean expression-ending token (e.g. `("a"\"b")` using `SDiff`).
            if not (prev_non_ws and (prev_non_ws.isalnum() or prev_non_ws in _EXPR_END_CHARS)):
                return -1, False, False
            prev_non_ws = "\\"
            i += 1
            continue
        if ch == "-" and nxt == "-":
            saw_comment_marker = True
            while i < n and src[i] != "\n":
                if src[i] == '"':
                    saw_nested_quote = True
                i += 1
            continue
        if ch == "/" and nxt == "-":
            saw_comment_marker = True
            cdepth = 1
            i += 2
            while i < n and cdepth > 0:
                if src[i] == "/" and i + 1 < n and src[i + 1] == "-":
                    cdepth += 1
                    i += 2
                elif src[i] == "-" and i + 1 < n and src[i + 1] == "/":
                    cdepth -= 1
                    i += 2
                else:
                    if src[i] == '"':
                        saw_nested_quote = True
                    i += 1
            if cdepth != 0:
                return -1, False, False
            continue
        if ch == "«":
            i += 1
            while i < n and src[i] != "»":
                if src[i] == '"':
                    saw_nested_quote = True
                if i + 1 < n and (
                    (src[i] == "/" and src[i + 1] == "-") or (src[i] == "-" and src[i + 1] in ("/", "-"))
                ):
                    saw_comment_marker = True
                i += 1
            if i >= n:
                return -1, False, False
            prev_non_ws = "»"
            i += 1
            continue
        if ch == "r" and nxt == "#" and (i == 0 or not _is_lean_ident_char(src[i - 1])):
            j = i + 1
            while j < n and src[j] == "#":
                j += 1
            if j < n and src[j] == '"':
                hashes = j - (i + 1)
                saw_nested_quote = True
                i = j + 1
                closed = False
                while i < n:
                    if i + 1 < n and (
                        (src[i] == "/" and src[i + 1] == "-") or (src[i] == "-" and src[i + 1] in ("/", "-"))
                    ):
                        saw_comment_marker = True
                    if src[i] == '"':
                        k = i + 1
                        eh = 0
                        while k < n and src[k] == "#" and eh < hashes:
                            eh += 1
                            k += 1
                        if eh == hashes:
                            i = k
                            closed = True
                            break
                    i += 1
                if not closed:
                    return -1, False, False
                prev_non_ws = "#"
                continue
        if ch == '"':
            saw_nested_quote = True
            # Only speculatively recurse into a nested interpolated string (`s!"{ "}" }"`,
            # `myMacro "{ "}" }"`) when preceded by a macro/operator token — NEVER on plain
            # `"{" ++ ... ++ "}"` right after `{`, `(`, `[`, `,`, `=`, or `+`.
            can_be_nested_interp = allow_any_nested_interp or (
                bool(prev_non_ws)
                and prev_non_ws not in ("{", "(", "[", ",", ";", "=", "+")
            )
            if can_be_nested_interp:
                sub_end, sub_nq, sub_cm = _scan_interp_str_end(
                    src,
                    i,
                    _depth=_depth + 1,
                    allow_any_nested_interp=allow_any_nested_interp,
                )
                if sub_end != -1 and sub_nq:
                    if sub_cm:
                        saw_comment_marker = True
                    prev_non_ws = '"'
                    i = sub_end
                    continue
            i += 1
            while i < n:
                if src[i] == "\\" and i + 1 < n:
                    i += 2
                    continue
                if i + 1 < n and (
                    (src[i] == "/" and src[i + 1] == "-") or (src[i] == "-" and src[i + 1] in ("/", "-"))
                ):
                    saw_comment_marker = True
                if src[i] == '"':
                    i += 1
                    break
                i += 1
            else:
                return -1, False, False
            prev_non_ws = '"'
            continue
        if ch == "'" and (i == 0 or not _is_lean_ident_char(src[i - 1])):
            i += 1
            while i < n:
                if src[i] == "\\" and i + 1 < n:
                    i += 2
                    continue
                if src[i] == "\n":
                    return -1, False, False
                if src[i] == '"':
                    saw_nested_quote = True
                if src[i] == "'":
                    i += 1
                    break
                i += 1
            else:
                return -1, False, False
            prev_non_ws = "'"
            continue
        if ch == "{":
            braces[-1] += 1
            prev_non_ws = "{"
            i += 1
            continue
        if ch == "}":
            braces[-1] -= 1
            if braces[-1] == 0:
                braces.pop()
                in_interp = True
                prev_non_ws = ""
            else:
                prev_non_ws = "}"
            i += 1
            continue
        if not ch.isspace():
            prev_non_ws = ch
        i += 1
    return -1, False, False


def _looks_like_comment_hiding_interp_str(
    src: str,
    start: int,
    stripped_prefix: str = "",
    *,
    has_external_import: bool = False,
    inside_interp: bool = False,
    allow_any_prefix: bool = False,
    allow_any_nested_interp: bool = False,
) -> bool:
    """Return True when `src[start] == '"'` balances as an interpolated string that:
    (a) contains a nested quote exposing a comment token or desyncing plain-string lexing
        at `end_idx` (e.g. odd-quote macros like `myMacro "{ r#\"\"\"# }"`),
    (b) when non-core external modules are imported, contains an interpolated `{ ... }`
        expression (either preceded by a custom macro/operator token, or unrestricted when
        `allow_any_prefix=True` to catch delimiter/keyword-prefixed imported macros like
        `myMacroParen ("{ ... }")`), or
    (c) when already inside an active interpolated-string expression, contains a nested quote
        and is preceded by a custom macro/operator token."""
    end_idx, saw_nq, saw_cm = _scan_interp_str_end(
        src,
        start,
        allow_any_nested_interp=allow_any_nested_interp,
    )
    if end_idx == -1:
        return False
    if allow_any_prefix and (allow_any_nested_interp or not inside_interp):
        return True
    if saw_nq and (saw_cm or _plain_lex_desyncs_at_end(src[start:end_idx])):
        return True
    if not (has_external_import or (inside_interp and saw_nq)):
        return False
    return _preceded_by_custom_macro_token(stripped_prefix, allow_prefix_ops=True)


def _strip_lean_comments_with_diagnostics(
    src: str,
    *,
    mask_literals: bool = False,
    speculative_interp: bool = False,
    has_external_import: bool = False,
    allow_any_prefix: bool = False,
    allow_any_nested_interp: bool = False,
) -> Tuple[str, List[str]]:
    """
    Stack-based nested Lean 4 comment stripper with lexical cheat diagnostics.
    Properly handles:
      - Nested block comments (`/- ... /- ... -/ ... -/`)
      - Line comments (`-- ...`)
      - Lean 4 guillemet identifiers (`«...»`) so `def «/-»` cannot open a comment
      - String literals (`"..."` with backslash escapes) and raw strings (`r#"..."#`)
      - Lean 4 interpolated strings (`s!"..."`, `m!"..."`, `f!"..."`, `<ident>!"..."`)
        with arbitrarily nested `{ ... }` expressions (ignoring `{{`/`}}` escapes) so
        nested `"..."` literals inside `{...}` cannot prematurely close the outer string
      - Char literals (`'...'` with backslash escapes, only when `'` is not preceded
        by an identifier character so primed identifiers like `x'` stay intact)
    When `mask_literals=True`, interior characters of string/raw-string/char literals
    and guillemet identifiers `«...»` (preserving newlines and outer delimiters) are
    replaced with spaces so brackets like `]` or reserved keywords inside literals or
    escaped identifiers cannot break static scanners or trigger false positives.
    Preserves newlines so line-anchored cheat checks stay accurate and tokens are
    never glued. Reports unclosed comments/delimiters so malformed tokens can never
    silently erase trailing proof code.
    """
    out: List[str] = []
    lex_errors: List[str] = []
    i = 0
    n = len(src)
    depth = 0
    in_guillemet = False
    in_string = False
    in_interp_string = False
    # Stack of brace depths for active `{ ... }` expressions inside interpolated strings.
    # Each entry tracks nested `{` depth inside an interpolation expression; closing the
    # matching `}` at depth 1 returns immediately to `in_interp_string = True`.
    interp_expr_braces: List[int] = []
    expect_interp_str = False
    interp_skip_args = 0
    interp_expect_bracket = False
    interp_arg_delim_stack: List[Tuple[str, str]] = []
    interp_in_guillemet_arg = False
    interp_in_guillemet_postfix = False
    interp_literal_arg = False
    interp_interp_arg_depths: List[int] = []
    interp_allow_postfix = False
    raw_string_hashes = 0
    in_char = False

    while i < n:
        ch = src[i]
        nxt = src[i + 1] if i + 1 < n else ""

        if depth > 0:
            if ch == "/" and nxt == "-":
                depth += 1
                out.append("  ")
                i += 2
            elif ch == "-" and nxt == "/":
                depth -= 1
                out.append("  ")
                i += 2
            elif ch == "\n":
                out.append("\n")
                i += 1
            else:
                out.append(" ")
                i += 1
            continue

        if in_guillemet:
            if ch == "»":
                out.append(ch)
                in_guillemet = False
                if interp_in_guillemet_arg:
                    interp_in_guillemet_arg = False
                    interp_skip_args = max(0, interp_skip_args - 1)
                    interp_allow_postfix = True
                    if interp_skip_args == 0:
                        expect_interp_str = True
                elif interp_in_guillemet_postfix:
                    interp_in_guillemet_postfix = False
                    interp_allow_postfix = True
                    expect_interp_str = (interp_skip_args == 0)
            elif mask_literals:
                out.append("\n" if ch == "\n" else " ")
            else:
                out.append(ch)
            i += 1
            continue

        if raw_string_hashes > 0:
            if ch == '"':
                j = i + 1
                end_hashes = 0
                while j < n and src[j] == "#" and end_hashes < raw_string_hashes:
                    end_hashes += 1
                    j += 1
                if end_hashes == raw_string_hashes:
                    out.append('"' + "#" * end_hashes)
                    raw_string_hashes = 0
                    if interp_literal_arg:
                        interp_literal_arg = False
                        interp_skip_args = max(0, interp_skip_args - 1)
                        interp_allow_postfix = True
                        if interp_skip_args == 0:
                            expect_interp_str = True
                    i = j
                    continue
            out.append(ch if (not mask_literals or ch == "\n") else " ")
            i += 1
            continue

        if in_interp_string:
            if ch == "\\" and i + 1 < n:
                if mask_literals:
                    out.append(" " + ("\n" if nxt == "\n" else " "))
                else:
                    out.append(ch)
                    out.append(nxt)
                i += 2
                continue
            if ch == "{":
                interp_expr_braces.append(1)
                in_interp_string = False
                out.append(ch)
                i += 1
                continue
            if ch == '"':
                out.append(ch)
                in_interp_string = False
                if interp_interp_arg_depths and len(interp_expr_braces) == interp_interp_arg_depths[-1]:
                    interp_interp_arg_depths.pop()
                    interp_skip_args = max(0, interp_skip_args - 1)
                    interp_allow_postfix = True
                    if interp_skip_args == 0:
                        expect_interp_str = True
                i += 1
                continue
            out.append(ch if (not mask_literals or ch == "\n") else " ")
            i += 1
            continue

        if in_string:
            if ch == "\\" and i + 1 < n:
                if mask_literals:
                    out.append(" " + ("\n" if nxt == "\n" else " "))
                else:
                    out.append(ch)
                    out.append(nxt)
                i += 2
            else:
                if ch == '"':
                    out.append(ch)
                    in_string = False
                    if interp_literal_arg:
                        interp_literal_arg = False
                        interp_skip_args = max(0, interp_skip_args - 1)
                        interp_allow_postfix = True
                        if interp_skip_args == 0:
                            expect_interp_str = True
                else:
                    out.append(ch if (not mask_literals or ch == "\n") else " ")
                i += 1
            continue

        if in_char:
            if ch == "\\" and i + 1 < n:
                if mask_literals:
                    out.append(" " + ("\n" if nxt == "\n" else " "))
                else:
                    out.append(ch)
                    out.append(nxt)
                i += 2
            elif ch == "'":
                out.append(ch)
                in_char = False
                if interp_literal_arg:
                    interp_literal_arg = False
                    interp_skip_args = max(0, interp_skip_args - 1)
                    interp_allow_postfix = True
                    if interp_skip_args == 0:
                        expect_interp_str = True
                i += 1
            elif ch == "\n":
                out.append(ch)
                if "UNCLOSED_CHAR_LITERAL" not in lex_errors:
                    lex_errors.append("UNCLOSED_CHAR_LITERAL")
                in_char = False
                i += 1
            else:
                out.append(ch if not mask_literals else " ")
                i += 1
            continue

        prev_ch = src[i - 1] if i > 0 else ""

        if interp_expr_braces:
            if ch == "{":
                interp_expr_braces[-1] += 1
                out.append(ch)
                i += 1
                continue
            if ch == "}":
                interp_expr_braces[-1] -= 1
                out.append(ch)
                if interp_expr_braces[-1] == 0:
                    interp_expr_braces.pop()
                    in_interp_string = True
                i += 1
                continue

        if ch == "«":
            at_skip_arg_level = (not interp_arg_delim_stack and not interp_interp_arg_depths and interp_skip_args > 0)
            if not interp_interp_arg_depths:
                expect_interp_str = False
                interp_expect_bracket = False
                interp_allow_postfix = False
            was_arg = at_skip_arg_level
            close_idx = src.find("»", i + 1)
            if close_idx == -1:
                if was_arg:
                    interp_in_guillemet_arg = True
                in_guillemet = True
                out.append(ch)
                i += 1
            else:
                guill_inner = src[i + 1 : close_idx]
                if mask_literals:
                    if _PURE_LEAN_IDENT_RE.fullmatch(guill_inner) and guill_inner != "import":
                        out.append(guill_inner)
                    else:
                        out.append("«" + "".join("\n" if c == "\n" else " " for c in guill_inner) + "»")
                else:
                    out.append(src[i : close_idx + 1])
                if was_arg:
                    interp_skip_args = max(0, interp_skip_args - 1)
                    interp_allow_postfix = True
                    if interp_skip_args == 0:
                        expect_interp_str = True
                i = close_idx + 1
        elif ch == "r" and nxt == "#" and not _is_lean_ident_char(prev_ch):
            if not interp_interp_arg_depths:
                expect_interp_str = False
                interp_expect_bracket = False
                interp_allow_postfix = False
            j = i + 1
            while j < n and src[j] == "#":
                j += 1
            if j < n and src[j] == '"':
                if not interp_arg_delim_stack and not interp_interp_arg_depths and interp_skip_args > 0:
                    interp_literal_arg = True
                raw_string_hashes = j - (i + 1)
                out.append(src[i : j + 1])
                i = j + 1
            else:
                if not interp_arg_delim_stack and not interp_interp_arg_depths:
                    interp_skip_args = 0
                out.append(ch)
                i += 1
        elif ch == '"':
            if expect_interp_str or (
                speculative_interp
                and _looks_like_comment_hiding_interp_str(
                    src,
                    i,
                    "".join(out),
                    has_external_import=has_external_import,
                    inside_interp=bool(interp_expr_braces),
                    allow_any_prefix=allow_any_prefix,
                    allow_any_nested_interp=allow_any_nested_interp,
                )
            ):
                in_interp_string = True
                expect_interp_str = False
            else:
                in_string = True
                if not interp_arg_delim_stack and not interp_interp_arg_depths and interp_skip_args > 0:
                    interp_literal_arg = True
            if not interp_interp_arg_depths:
                interp_expect_bracket = False
                interp_allow_postfix = False
            out.append(ch)
            i += 1
        elif ch == "'" and not _is_lean_ident_char(prev_ch):
            if not interp_interp_arg_depths:
                expect_interp_str = False
                interp_expect_bracket = False
                interp_allow_postfix = False
            if not interp_arg_delim_stack and not interp_interp_arg_depths and interp_skip_args > 0:
                interp_literal_arg = True
            in_char = True
            out.append(ch)
            i += 1
        elif ch == "-" and nxt == "-":
            while i < n and src[i] != "\n":
                i += 1
        elif ch == "/" and nxt == "-":
            depth = 1
            out.append("  ")
            i += 2
        elif ch.isspace():
            interp_allow_postfix = False
            out.append(ch)
            i += 1
        elif interp_allow_postfix and ch == "." and nxt == "«":
            close_idx = src.find("»", i + 2)
            if close_idx == -1:
                interp_allow_postfix = False
                expect_interp_str = False
                interp_in_guillemet_postfix = True
                in_guillemet = True
                out.append(".«")
                i += 2
            else:
                guill_inner = src[i + 2 : close_idx]
                if mask_literals:
                    if _PURE_LEAN_IDENT_RE.fullmatch(guill_inner) and guill_inner != "import":
                        out.append("." + guill_inner)
                    else:
                        out.append(".«" + "".join("\n" if c == "\n" else " " for c in guill_inner) + "»")
                else:
                    out.append(src[i : close_idx + 1])
                interp_allow_postfix = True
                expect_interp_str = (interp_skip_args == 0)
                i = close_idx + 1
        elif interp_allow_postfix and ch == "." and nxt == "{":
            interp_allow_postfix = False
            expect_interp_str = False
            interp_arg_delim_stack.append(("}", "postfix_bracket"))
            out.append(".{")
            i += 2
        elif interp_allow_postfix and ch == "." and nxt and (nxt.isalnum() or nxt == "_"):
            j = i + 1
            while j < n and (src[j].isalnum() or src[j] in "_'"):
                j += 1
            out.append(src[i:j])
            i = j
        elif interp_allow_postfix and ch == "[":
            interp_allow_postfix = False
            expect_interp_str = False
            interp_arg_delim_stack.append(("]", "postfix_bracket"))
            out.append(ch)
            i += 1
        elif interp_allow_postfix and ch == "#" and not interp_interp_arg_depths:
            # BitVec literal postfix `0#32` / `0#(32)` consumes one following `term:max` width.
            interp_skip_args += 1
            expect_interp_str = False
            interp_expect_bracket = False
            interp_allow_postfix = False
            out.append(ch)
            i += 1
        elif interp_allow_postfix and ch in ("!", "?") and not interp_interp_arg_depths:
            expect_interp_str = (interp_skip_args == 0)
            out.append(ch)
            i += 1
        elif interp_expect_bracket and ch == "[":
            interp_expect_bracket = False
            expect_interp_str = False
            interp_allow_postfix = False
            interp_arg_delim_stack.append(("]", "trace_bracket"))
            out.append(ch)
            i += 1
        elif not interp_arg_delim_stack and not interp_interp_arg_depths and interp_skip_args > 0 and ch in _LEAN_INTERP_ARG_DELIMS:
            interp_expect_bracket = False
            expect_interp_str = False
            interp_allow_postfix = False
            interp_arg_delim_stack.append((_LEAN_INTERP_ARG_DELIMS[ch], "skip_arg"))
            out.append(ch)
            i += 1
        elif interp_arg_delim_stack and ch == interp_arg_delim_stack[-1][0]:
            _, action = interp_arg_delim_stack.pop()
            out.append(ch)
            i += 1
            if action == "trace_bracket":
                expect_interp_str = True
                interp_allow_postfix = False
            elif action == "skip_arg":
                interp_skip_args = max(0, interp_skip_args - 1)
                interp_allow_postfix = True
                if interp_skip_args == 0:
                    expect_interp_str = True
            elif action == "postfix_bracket":
                interp_allow_postfix = True
                expect_interp_str = (interp_skip_args == 0)
        elif interp_arg_delim_stack and ch in _LEAN_INTERP_ARG_DELIMS:
            expect_interp_str = False
            interp_expect_bracket = False
            interp_allow_postfix = False
            interp_arg_delim_stack.append((_LEAN_INTERP_ARG_DELIMS[ch], "none"))
            out.append(ch)
            i += 1
        elif not interp_arg_delim_stack and not interp_interp_arg_depths and interp_skip_args > 0 and ch in ("`", ".", "@", "#", "↑", "↥", "⇑"):
            out.append(ch)
            i += 1
        elif not interp_arg_delim_stack and not interp_interp_arg_depths and interp_skip_args > 0 and ch in ("·", "∅"):
            out.append(ch)
            interp_skip_args -= 1
            interp_expect_bracket = False
            interp_allow_postfix = True
            expect_interp_str = (interp_skip_args == 0)
            i += 1
        elif ch.isdigit() and not _is_lean_ident_char(prev_ch):
            j = i + 1
            if ch == "0" and j < n and src[j] in ("x", "X", "b", "B", "o", "O"):
                j += 1
                while j < n and (src[j].isalnum() or src[j] == "_"):
                    j += 1
            else:
                while j < n and (src[j].isdigit() or src[j] == "_"):
                    j += 1
                if j + 1 < n and src[j] == "." and src[j + 1].isdigit():
                    j += 1
                    while j < n and (src[j].isdigit() or src[j] == "_"):
                        j += 1
                if j < n and src[j] in ("e", "E"):
                    k = j + 1
                    if k < n and src[k] in ("+", "-"):
                        k += 1
                    if k < n and src[k].isdigit():
                        j = k + 1
                        while j < n and (src[j].isdigit() or src[j] == "_"):
                            j += 1
            out.append(src[i:j])
            if not interp_arg_delim_stack and not interp_interp_arg_depths and interp_skip_args > 0:
                interp_skip_args -= 1
                interp_expect_bracket = False
                interp_allow_postfix = True
                expect_interp_str = (interp_skip_args == 0)
            elif not interp_interp_arg_depths:
                expect_interp_str = False
                interp_expect_bracket = False
                interp_allow_postfix = False
            i = j
        elif (ch.isalpha() or ch == "_") and not _is_lean_ident_char(prev_ch):
            j = i + 1
            while j < n and (src[j].isalnum() or src[j] in "_'"):
                j += 1
            if j < n and src[j] == "!":
                j += 1
            word = src[i:j]
            if not interp_arg_delim_stack and not interp_interp_arg_depths and interp_skip_args > 0 and word not in _LEAN_INTERP_STR_KEYWORDS:
                # Consume dotted identifier/projection as a single `term:max` / `ident` argument.
                while j < n and src[j] == "." and j + 1 < n and (src[j + 1].isalnum() or src[j + 1] == "_"):
                    j += 1
                    while j < n and (src[j].isalnum() or src[j] in "_'"):
                        j += 1
                out.append(src[i:j])
                interp_skip_args -= 1
                interp_expect_bracket = False
                interp_allow_postfix = True
                expect_interp_str = (interp_skip_args == 0)
                i = j
            else:
                out.append(word)
                if not interp_interp_arg_depths:
                    interp_allow_postfix = False
                    if word in _LEAN_INTERP_STR_KEYWORDS:
                        expect_interp_str = True
                        interp_expect_bracket = False
                        if not interp_arg_delim_stack and interp_skip_args > 0:
                            interp_interp_arg_depths.append(len(interp_expr_braces))
                        elif not interp_arg_delim_stack:
                            interp_skip_args = 0
                    elif word in _LEAN_INTERP_STR_BRACKET_KEYWORDS:
                        expect_interp_str = False
                        interp_expect_bracket = True
                        if not interp_arg_delim_stack:
                            interp_skip_args = 0
                    elif not interp_arg_delim_stack and word in _LEAN_INTERP_STR_1ARG_KEYWORDS:
                        expect_interp_str = False
                        interp_expect_bracket = False
                        interp_skip_args = 1
                    elif not interp_arg_delim_stack and word in _LEAN_INTERP_STR_2ARG_KEYWORDS:
                        expect_interp_str = False
                        interp_expect_bracket = False
                        interp_skip_args = 2
                    else:
                        expect_interp_str = False
                        interp_expect_bracket = False
                elif word in _LEAN_INTERP_STR_KEYWORDS:
                    expect_interp_str = True
                i = j
        else:
            if not interp_interp_arg_depths:
                expect_interp_str = False
                interp_expect_bracket = False
                interp_allow_postfix = False
                if not interp_arg_delim_stack:
                    interp_skip_args = 0
            out.append(ch)
            i += 1

    if depth != 0:
        lex_errors.append("UNCLOSED_BLOCK_COMMENT")
    if in_guillemet:
        lex_errors.append("UNCLOSED_GUILLEMET_IDENT")
    if in_string or in_interp_string or interp_expr_braces or raw_string_hashes > 0:
        lex_errors.append("UNCLOSED_STRING_LITERAL")
    if in_char and "UNCLOSED_CHAR_LITERAL" not in lex_errors:
        lex_errors.append("UNCLOSED_CHAR_LITERAL")

    return "".join(out), lex_errors


def _has_native_decide_trust_expansion(masked_src: str) -> bool:
    """Balanced-paren scanner detecting `native_decide` or any `decide` tactic with `+native`,
    `(native := ...)`, or `(config := ...)` overrides across nested parens and blank lines."""
    if re.search(r"\bnative_decide\b", masked_src):
        return True
    n = len(masked_src)
    for m in re.finditer(r"\bdecide\b", masked_src):
        pos = m.end()
        while pos < n:
            while pos < n and masked_src[pos].isspace():
                pos += 1
            if pos >= n:
                break
            ch = masked_src[pos]
            if ch in ("+", "-"):
                k = pos + 1
                while k < n and (masked_src[k].isalnum() or masked_src[k] == "_"):
                    k += 1
                if k == pos + 1:
                    break
                if ch == "+" and masked_src[pos + 1 : k] == "native":
                    return True
                pos = k
                continue
            if ch == "(":
                pdepth = 1
                k = pos + 1
                while k < n and pdepth > 0:
                    if masked_src[k] == "(":
                        pdepth += 1
                    elif masked_src[k] == ")":
                        pdepth -= 1
                    k += 1
                inner = masked_src[pos + 1 : (k - 1 if pdepth == 0 else k)].lstrip()
                if re.match(r"^(?:native|config)\s*:=", inner):
                    return True
                pos = k
                continue
            break
    return False


def _scan_balanced_lean_attributes(masked_src: str) -> Tuple[str, bool, bool]:
    """
    Balanced-bracket scanner over comment-stripped & literal/guillemet-masked Lean 4 source.
    Finds every `@[...]` and `attribute [...]` block with arbitrary nested `[...]` depth:
      - Returns `has_implemented_by = True` if `\bimplemented_by\b` appears inside any block.
      - Returns `has_extern = True` if `\bextern\b` appears inside any block.
      - Replaces every balanced `@[...]` block with spaces (preserving newlines) so
        line-anchored `UNAPPROVED_AXIOM` and `UNSAFE_DECL` checks cannot be defeated by
        nested brackets inside preceding attributes.
    """
    n = len(masked_src)
    out: List[str] = []
    has_implemented_by = False
    has_extern = False
    i = 0
    while i < n:
        # Match `@[` (decorator attribute block)
        if masked_src[i] == "@" and i + 1 < n and masked_src[i + 1] == "[":
            depth = 1
            j = i + 2
            while j < n and depth > 0:
                c = masked_src[j]
                if c == "[":
                    depth += 1
                elif c == "]":
                    depth -= 1
                j += 1
            block = masked_src[i + 2 : (j - 1 if depth == 0 else j)]
            if re.search(r"\bimplemented_by\b", block):
                has_implemented_by = True
            if re.search(r"\bextern\b", block):
                has_extern = True
            # Replace `@[...]` with spaces preserving newlines so following `axiom`/`unsafe` stays line-anchored
            out.append("".join("\n" if ch == "\n" else " " for ch in masked_src[i:j]))
            i = j
            continue

        # Match `attribute [...]` command (preserve original text, only inspect block contents)
        if masked_src.startswith("attribute", i) and (i == 0 or not _is_lean_ident_char(masked_src[i - 1])):
            after_kw = i + len("attribute")
            if after_kw < n and not _is_lean_ident_char(masked_src[after_kw]):
                k = after_kw
                while k < n and masked_src[k].isspace():
                    k += 1
                if k < n and masked_src[k] == "[":
                    depth = 1
                    j = k + 1
                    while j < n and depth > 0:
                        c = masked_src[j]
                        if c == "[":
                            depth += 1
                        elif c == "]":
                            depth -= 1
                        j += 1
                    block = masked_src[k + 1 : (j - 1 if depth == 0 else j)]
                    if re.search(r"\bimplemented_by\b", block):
                        has_implemented_by = True
                    if re.search(r"\bextern\b", block):
                        has_extern = True
                    out.append(masked_src[i:j])
                    i = j
                    continue

        out.append(masked_src[i])
        i += 1
    return "".join(out), has_implemented_by, has_extern


def strip_lean_comments(src: str) -> str:
    """
    Stack-based nested Lean 4 comment stripper.
    Properly handles nested block comments (`/- ... /- ... -/ ... -/`), line
    comments (`-- ...`), guillemet identifiers (`«...»`), string literals (`"..."`),
    raw strings (`r#"..."#`), and char literals (`'...'`), preserving newlines so
    line-anchored cheat checks stay accurate and tokens are never glued.
    """
    clean_src, _ = _strip_lean_comments_with_diagnostics(src)
    return clean_src


def _is_same_resolved_dir(a: Path, b: Optional[Path]) -> bool:
    if b is None:
        return False
    try:
        ra = str(a.resolve())
        rb = str(b.resolve())
    except OSError:
        return False
    if platform.system() in ("Darwin", "Windows"):
        return ra.lower() == rb.lower()
    return ra == rb


def _find_shadowing_arm64_semantics(
    root_dir: Path,
    trusted_dirs: Sequence[Optional[Path]] = (),
) -> List[Path]:
    """
    Recursively scan root_dir (including `.lake/` and symlinked subdirectories,
    guarded against cycles) for any `Arm64Semantics.lean` or `Arm64Semantics.olean`
    outside trusted_dirs.
    """
    hits: List[Path] = []
    if not root_dir or not root_dir.is_dir():
        return hits

    trusted = [d for d in trusted_dirs if d is not None]
    if any(_is_same_resolved_dir(root_dir, td) for td in trusted):
        return hits

    visited_dirs: set[Tuple[int, int]] = set()
    stack: List[Path] = [root_dir]
    while stack:
        cur = stack.pop()
        try:
            st = os.stat(cur)
        except OSError:
            continue
        key = (st.st_dev, st.st_ino)
        if key in visited_dirs:
            continue
        visited_dirs.add(key)

        if any(_is_same_resolved_dir(cur, td) for td in trusted):
            continue

        try:
            with os.scandir(cur) as it:
                entries = list(it)
        except OSError:
            continue

        for entry in entries:
            name_low = entry.name.lower()
            if name_low in _SHADOW_ARM64_FILENAMES:
                hits.append(Path(entry.path))
                continue
            if name_low == ".git":
                continue
            try:
                if entry.is_dir(follow_symlinks=True):
                    stack.append(Path(entry.path))
            except OSError:
                continue
    return sorted(hits)


def _segment_shadows_arm64_semantics(seg_dir: Path, sem_dir: Optional[Path]) -> bool:
    """Return True if a LEAN_PATH directory segment contains Arm64Semantics.olean/.lean outside sem_dir."""
    if not seg_dir or not seg_dir.is_dir():
        return False
    if _is_same_resolved_dir(seg_dir, sem_dir) or _is_same_resolved_dir(seg_dir, BUNDLED_LEAN_ARM64_DIR):
        return False
    try:
        with os.scandir(seg_dir) as it:
            for entry in it:
                if entry.name.lower() in _SHADOW_ARM64_FILENAMES:
                    return True
    except OSError:
        return False
    return False


def _parse_printed_axioms(output: str, theorem_name: str) -> Optional[List[str]]:
    # Lean prints either:
    #   '<thm>' depends on axioms: [propext, Classical.choice, Quot.sound]
    # or:
    #   '<thm>' does not depend on any axioms
    # Require an exact match bound to '<theorem_name>' so arbitrary lines from
    # injected helpers can never spoof the axiom audit.
    if not _validate_theorem_name(theorem_name):
        return None
    prefix = r"^\s*(?:info:\s+[^\n:]+:\d+:\d+:\s*)?"
    dep_ax_pat = re.compile(
        rf"(?m){prefix}'{re.escape(theorem_name)}'\s+depends on axioms:\s*\[([^\]]*)\]\s*$"
    )
    no_ax_pat = re.compile(
        rf"(?m){prefix}'{re.escape(theorem_name)}'\s+does not depend on any axioms\s*$"
    )
    dep_matches = list(dep_ax_pat.finditer(output))
    if dep_matches:
        inner = dep_matches[-1].group(1).strip()
        if not inner:
            return []
        return [tok.strip() for tok in inner.split(",") if tok.strip()]
    if no_ax_pat.search(output):
        return []
    return None


def _build_kernel_audit_harness_source(
    mod_name: str,
    theorem_name: str,
    nonce: str,
    orig_words_hex: Optional[Sequence[str]],
    rewrite_words_hex: Optional[Sequence[str]],
    allow_bv_decide: bool,
) -> str:
    """
    Build a standalone Lean 4 meta-program (`_AuditHarness.lean`) that audits a
    compiled untrusted `.olean` with ZERO surface syntax over the untrusted module:
      - Imports ONLY `Lean` (NEVER `import <mod_name>`).
      - Loads `<mod_name>.olean` via `Lean.importModules ... (trustLevel := 0) (loadExts := false)`,
        so zero untrusted macros, notations, syntax extensions, elaborators, or `[init]`
        attributes are ever loaded or executed.
      - Replays all untrusted transitive dependencies of `<theorem_name>` from scratch
        through the Lean 4 C++ kernel (`Lean.Kernel.Environment.replay`) into a clean
        trusted base environment (defeating `addDeclCore ... (doCheck := false)` forgery).
      - When object word arrays are supplied, runs `Kernel.Environment.addDecl` directly
        on a synthetic `TheoremVal` proving `<theorem_name> : Arm64.ProgramEquiv orig rewrite`.
      - Collects all transitive axioms from the raw kernel environment + `Lean.collectAxioms`,
        emits per-run nonced JSON/tagged markers, and exits non-zero on any check failure.
    """
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", mod_name) or mod_name in _RESERVED_LEAN_MODULE_NAMES:
        raise ValueError(f"Unsafe or reserved Lean module name: {mod_name!r}")
    if not _validate_theorem_name(theorem_name):
        raise ValueError(f"Invalid Lean theorem name: {theorem_name!r}")
    if not re.fullmatch(r"[0-9a-f]{16,64}", nonce):
        raise ValueError("Invalid audit harness nonce")

    check_prog_equiv = orig_words_hex is not None and rewrite_words_hex is not None
    orig_lits: List[str] = []
    rew_lits: List[str] = []
    if check_prog_equiv:
        assert orig_words_hex is not None and rewrite_words_hex is not None
        for w in orig_words_hex:
            if not re.fullmatch(r"0x[0-9a-fA-F]{8}", w):
                raise ValueError(f"Invalid Arm64 32-bit word hex literal: {w!r}")
            orig_lits.append(w.lower())
        for w in rewrite_words_hex:
            if not re.fullmatch(r"0x[0-9a-fA-F]{8}", w):
                raise ValueError(f"Invalid Arm64 32-bit word hex literal: {w!r}")
            rew_lits.append(w.lower())

    orig_arr_lean = "#[" + ", ".join(orig_lits) + "]"
    rew_arr_lean = "#[" + ", ".join(rew_lits) + "]"
    check_equiv_lean = "true" if check_prog_equiv else "false"
    allow_bv_lean = "true" if allow_bv_decide else "false"

    return f"""import Lean
open Lean

private def parseDottedName (s : String) : Name :=
  s.splitOn "." |>.foldl Name.mkStr Name.anonymous

private def mkBitVec32Expr (w : UInt32) : Expr :=
  mkApp2 (mkConst ``BitVec.ofNat) (mkNatLit 32) (mkNatLit w.toNat)

private def mkBitVec32ArrayExpr (ws : Array UInt32) : Expr :=
  let bv32 := mkApp (mkConst ``BitVec) (mkNatLit 32)
  let nilExpr := mkApp (mkConst ``List.nil [Level.zero]) bv32
  let listExpr := ws.foldr (fun w acc =>
    mkApp3 (mkConst ``List.cons [Level.zero]) bv32 (mkBitVec32Expr w) acc) nilExpr
  mkApp2 (mkConst ``List.toArray [Level.zero]) bv32 listExpr

private def formatKernelEx : Kernel.Exception → String
  | .unknownConstant _ n => s!"unknownConstant({{n}})"
  | .alreadyDeclared _ n => s!"alreadyDeclared({{n}})"
  | .declTypeMismatch .. => "declTypeMismatch"
  | .declHasMVars _ n _ => s!"declHasMVars({{n}})"
  | .declHasFVars _ n _ => s!"declHasFVars({{n}})"
  | .funExpected .. => "funExpected"
  | .typeExpected .. => "typeExpected"
  | .letTypeMismatch .. => "letTypeMismatch"
  | .exprTypeMismatch .. => "exprTypeMismatch"
  | .appTypeMismatch .. => "appTypeMismatch"
  | .invalidProj .. => "invalidProj"
  | .thmTypeIsNotProp _ n _ => s!"thmTypeIsNotProp({{n}})"
  | .other s => s!"other({{s}})"
  | .deterministicTimeout => "deterministicTimeout"
  | .excessiveMemory => "excessiveMemory"
  | .deepRecursion => "deepRecursion"
  | .interrupted => "interrupted"

private def collectReplayConstants (privEnv : Environment) (baseKenv : Kernel.Environment) (root : Name)
    : IO (Std.HashMap Name ConstantInfo) := do
  let mut visited : NameSet := ∅
  let mut stack : List Name := [root]
  let mut toReplay : Std.HashMap Name ConstantInfo := ∅
  while !stack.isEmpty do
    match stack with
    | [] => break
    | n :: rest =>
      stack := rest
      if visited.contains n then
        continue
      visited := visited.insert n
      if (baseKenv.find? n).isSome then
        continue
      let some ci := privEnv.find? n
        | throw (IO.userError s!"AUDIT_ERR: missing constant '{{n}}' in proof dependency closure")
      if ci.isUnsafe then
        throw (IO.userError s!"AUDIT_ERR: unsafe constant '{{n}}' referenced in proof dependency closure")
      match ci with
      | .axiomInfo _ =>
        throw (IO.userError s!"AUDIT_ERR: untrusted axiom '{{n}}' declared outside trusted base environment")
      | .defnInfo d =>
        if d.safety != .safe then
          throw (IO.userError s!"AUDIT_ERR: non-safe definition '{{n}}' referenced in proof dependency closure")
      | .opaqueInfo o =>
        if o.isUnsafe then
          throw (IO.userError s!"AUDIT_ERR: unsafe opaque constant '{{n}}' referenced in proof dependency closure")
      | _ => pure ()
      toReplay := toReplay.insert n ci
      for u in ci.getUsedConstantsAsSet do
        if !visited.contains u then
          stack := u :: stack
      match ci with
      | .inductInfo val =>
        for a in val.all do
          if !visited.contains a then stack := a :: stack
        for c in val.ctors do
          if !visited.contains c then stack := c :: stack
      | .ctorInfo val =>
        if !visited.contains val.induct then stack := val.induct :: stack
      | .recInfo val =>
        for a in val.all do
          if !visited.contains a then stack := a :: stack
      | .defnInfo val =>
        for a in val.all do
          if !visited.contains a then stack := a :: stack
      | .thmInfo val =>
        for a in val.all do
          if !visited.contains a then stack := a :: stack
      | .opaqueInfo val =>
        for a in val.all do
          if !visited.contains a then stack := a :: stack
      | _ => pure ()
  return toReplay

private def collectTransitiveAxioms (privEnv : Environment) (root : Name) : IO NameSet := do
  let mut visited : NameSet := ∅
  let mut stack : List Name := [root]
  let mut axioms : NameSet := ∅
  while !stack.isEmpty do
    match stack with
    | [] => break
    | n :: rest =>
      stack := rest
      if visited.contains n then
        continue
      visited := visited.insert n
      let some ci := privEnv.find? n
        | throw (IO.userError s!"AUDIT_ERR: missing constant '{{n}}' during axiom audit")
      if ci.isUnsafe then
        throw (IO.userError s!"AUDIT_ERR: unsafe constant '{{n}}' referenced during axiom audit")
      match ci with
      | .axiomInfo _ =>
        axioms := axioms.insert n
      | _ =>
        for u in ci.type.getUsedConstants do
          if !visited.contains u then
            stack := u :: stack
        match ci.value? true with
        | some v =>
          for u in v.getUsedConstants do
            if !visited.contains u then
              stack := u :: stack
        | none => pure ()
  return axioms

private def isAllowedBuiltinAxiom (baseEnv : Environment) (baseKenv : Kernel.Environment)
    (allowBvDecide : Bool) (axName : Name) : Bool :=
  let exactAllowed :=
    axName == `propext || axName == `Classical.choice || axName == `Quot.sound ||
    (allowBvDecide && (axName == `Lean.ofReduceBool || axName == `Lean.trustCompiler))
  if !exactAllowed then
    false
  else
    match baseKenv.find? axName, baseEnv.getModuleIdxFor? axName with
    | some (.axiomInfo _), some modIdx =>
      match baseEnv.header.moduleNames[modIdx.toNat]? with
      | some m => m != `Arm64Semantics
      | none => false
    | _, _ => false

def main (args : List String) : IO Unit := do
  match args with
  | leanBin :: semDirStr :: untrustedPathStrs =>
    let sysroot ← Lean.findSysroot leanBin
    let builtin ← Lean.getBuiltinSearchPath sysroot
    let semPaths : SearchPath :=
      if semDirStr.isEmpty then [] else [System.FilePath.mk semDirStr]
    let untrustedPaths : SearchPath := untrustedPathStrs.map System.FilePath.mk
    Lean.searchPathRef.set (builtin ++ semPaths ++ untrustedPaths)

    let nonce := "{nonce}"
    let modName := `{mod_name}
    let thmName := parseDottedName "{theorem_name}"
    let checkProgramEquiv : Bool := {check_equiv_lean}
    let allowBvDecide : Bool := {allow_bv_lean}
    let origWords : Array UInt32 := {orig_arr_lean}
    let rewriteWords : Array UInt32 := {rew_arr_lean}

    if modName == `Arm64Semantics then
      throw (IO.userError "AUDIT_ERR: untrusted proof module cannot be named Arm64Semantics")
    if (← builtin.findModuleWithExt "olean" modName).isSome then
      throw (IO.userError s!"AUDIT_ERR: untrusted proof module '{{modName}}' collides with builtin module")
    if checkProgramEquiv && semPaths.isEmpty then
      throw (IO.userError "AUDIT_ERR: missing verified Arm64Semantics directory for ProgramEquiv audit")

    let fullImports : Array Import :=
      if checkProgramEquiv then
        #[{{ module := `Arm64Semantics }}, {{ module := modName }}]
      else
        #[{{ module := modName }}]

    let fullEnv ← Lean.importModules fullImports {{}} (trustLevel := 0) (loadExts := false)
    -- Inspect raw .olean extension metadata (zero untrusted initializer execution!) for
    -- `@[implemented_by]` and `@[extern]` overrides in every non-builtin module.
    for mIdx in [:fullEnv.header.moduleNames.size] do
      let m := fullEnv.header.moduleNames[mIdx]!
      if m != `Arm64Semantics && (← builtin.findModuleWithExt "olean" m).isNone then
        let mdata := fullEnv.header.moduleData[mIdx]!
        for (extName, arr) in mdata.entries do
          if extName == `Lean.Compiler.implementedByAttr && !arr.isEmpty then
            throw (IO.userError s!"AUDIT_ERR: module '{{m}}' contains @[implemented_by] override(s) ({{arr.size}})")
          if extName == `Lean.externAttr && !arr.isEmpty then
            throw (IO.userError s!"AUDIT_ERR: module '{{m}}' contains @[extern] override(s) ({{arr.size}})")
    let privFull := fullEnv.setExporting false

    let some ci := privFull.find? thmName
      | throw (IO.userError s!"AUDIT_ERR: theorem '{{thmName}}' not found in module '{{modName}}'")
    if ci.isUnsafe then
      throw (IO.userError s!"AUDIT_ERR: declaration '{{thmName}}' is unsafe")
    match ci with
    | .thmInfo _ => pure ()
    | .defnInfo d =>
      if d.safety != .safe then
        throw (IO.userError s!"AUDIT_ERR: definition '{{thmName}}' is not safe")
    | .axiomInfo _ =>
      let axJson := Json.compress (Json.arr #[Json.str thmName.toString])
      IO.println s!"__AUDIT_{{nonce}}_AXIOMS__:{{axJson}}"
      throw (IO.userError s!"AUDIT_ERR: declaration '{{thmName}}' is an axiom, not a proved theorem")
    | _ =>
      throw (IO.userError s!"AUDIT_ERR: declaration '{{thmName}}' must be a theorem or safe definition")
    if checkProgramEquiv && !ci.levelParams.isEmpty then
      throw (IO.userError s!"AUDIT_ERR: theorem '{{thmName}}' must not have universe parameters")

    -- Populate baseImports strictly from Lean's builtin sysroot (`builtin`) ONLY — NEVER
    -- scanning `semPaths` or untrusted paths, and explicitly excluding `modName`.
    -- Only `Arm64Semantics` is loaded from the fresh post-Step-1 `step2_sem_dir` (`semPaths`),
    -- so EVERY untrusted or smuggled module MUST be replayed through Kernel.Environment.replay.
    let mut baseImports : Array Import := #[]
    let wantArm64Sem : Bool :=
      !semPaths.isEmpty && (checkProgramEquiv || fullEnv.header.moduleNames.any (fun m => m == `Arm64Semantics))
    for m in fullEnv.header.moduleNames do
      if m == modName || m == `Arm64Semantics then
        continue
      if (← builtin.findModuleWithExt "olean" m).isSome then
        if !baseImports.any (fun imp => imp.module == m) then
          baseImports := baseImports.push {{ module := m }}
    if wantArm64Sem then
      baseImports := baseImports.push {{ module := `Arm64Semantics }}

    Lean.searchPathRef.set (builtin ++ semPaths)
    let baseEnv ← Lean.importModules baseImports {{}} (trustLevel := 0) (loadExts := false)
    for bm in baseEnv.header.moduleNames do
      if bm == modName then
        throw (IO.userError s!"AUDIT_ERR: untrusted module '{{modName}}' unexpectedly present in trusted base environment")
      if bm != `Arm64Semantics && (← builtin.findModuleWithExt "olean" bm).isNone then
        throw (IO.userError s!"AUDIT_ERR: non-builtin module '{{bm}}' unexpectedly present in trusted base environment")
    let baseKenv := baseEnv.toKernelEnv

    let toReplay ←
      try
        collectReplayConstants privFull baseKenv thmName
      catch e =>
        try
          let closureAxioms ← collectTransitiveAxioms privFull thmName
          let axNames := closureAxioms.toList.mergeSort (fun a b => a.toString < b.toString)
          let axJson := Json.compress (Json.arr (axNames.toArray.map (fun a => Json.str a.toString)))
          IO.println s!"__AUDIT_{{nonce}}_AXIOMS__:{{axJson}}"
        catch _ =>
          pure ()
        throw e
    let checkedKenv ← Lean.Kernel.Environment.replay toReplay baseKenv

    if checkProgramEquiv then
      let expectedType :=
        mkApp2 (mkConst `Arm64.ProgramEquiv)
          (mkBitVec32ArrayExpr origWords)
          (mkBitVec32ArrayExpr rewriteWords)
      let auditDecl := Declaration.thmDecl {{
        name := `_audit_kernel_check_{nonce}
        levelParams := []
        type := expectedType
        value := mkConst thmName
      }}
      match checkedKenv.addDecl {{}} auditDecl with
      | .ok _ =>
        IO.println s!"__AUDIT_{{nonce}}_TYPE_VERIFIED__:true"
      | .error ex =>
        throw (IO.userError s!"AUDIT_ERR: kernel type check failed for '{{thmName}}': {{formatKernelEx ex}}")
    else
      if (checkedKenv.find? thmName).isNone then
        throw (IO.userError s!"AUDIT_ERR: '{{thmName}}' missing after kernel replay")
      IO.println s!"__AUDIT_{{nonce}}_TYPE_VERIFIED__:false"

    let closureAxioms ← collectTransitiveAxioms privFull thmName
    let (leanAxioms, _) ← Core.CoreM.toIO (Lean.collectAxioms thmName)
      {{ fileName := "", fileMap := default }}
      {{ env := fullEnv }}
    let mut axSet := closureAxioms
    for a in leanAxioms do
      axSet := axSet.insert a
    let axNames := axSet.toList.mergeSort (fun a b => a.toString < b.toString)
    let axList := axNames.map (·.toString)
    let axJson := Json.compress (Json.arr (axList.toArray.map Json.str))
    IO.println s!"__AUDIT_{{nonce}}_AXIOMS__:{{axJson}}"

    let disallowed := axNames.filter (fun a => !isAllowedBuiltinAxiom baseEnv baseKenv allowBvDecide a)
    if !disallowed.isEmpty then
      let disallowedStrs := disallowed.map (·.toString)
      throw (IO.userError s!"AUDIT_ERR: disallowed axioms in '{{thmName}}': {{",".intercalate disallowedStrs}}")
    IO.println s!"__AUDIT_{{nonce}}_OK__"
  | _ => throw (IO.userError "AUDIT_ERR: missing lean binary or semantics directory argument")
"""


def _parse_audit_harness_output(output: str, nonce: str) -> Dict[str, Any]:
    """Strictly parse per-run nonced markers emitted by `_AuditHarness.lean`."""
    if not re.fullmatch(r"[0-9a-f]{16,64}", nonce):
        return {"ok_marker": False, "type_verified": None, "axioms": None}

    ok_pat = re.compile(rf"(?m)^__AUDIT_{nonce}_OK__$")
    tv_pat = re.compile(rf"(?m)^__AUDIT_{nonce}_TYPE_VERIFIED__:(true|false)$")
    ax_pat = re.compile(rf"(?m)^__AUDIT_{nonce}_AXIOMS__:(\[.*\])$")

    ok_matches = list(ok_pat.finditer(output))
    tv_matches = list(tv_pat.finditer(output))
    ax_matches = list(ax_pat.finditer(output))

    ok_marker = (len(ok_matches) == 1)
    type_verified: Optional[bool] = None
    if len(tv_matches) == 1:
        type_verified = (tv_matches[0].group(1) == "true")

    axioms: Optional[List[str]] = None
    if len(ax_matches) == 1:
        try:
            decoded = json.loads(ax_matches[0].group(1))
            if isinstance(decoded, list) and all(isinstance(item, str) for item in decoded):
                axioms = decoded
        except json.JSONDecodeError:
            axioms = None

    return {
        "ok_marker": ok_marker,
        "type_verified": type_verified,
        "axioms": axioms,
    }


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
         - Compiles the proof file to `.olean` via real Lean 4 (`lean_bin` directly,
           never `lake env lean`), rejecting any `sorry`/`admit` warnings.
         - When `--theorem-name` is provided, executes a macro-immune Lean 4 kernel
           audit harness that imports ONLY `Lean` (never `import <proof_module>`),
           loads the compiled `.olean` with `trustLevel := 0` and `loadExts := false`,
           replays all untrusted transitive dependencies through
           `Lean.Kernel.Environment.replay` into a trusted base environment, and proves:
             (a) When object files are supplied, `<theorem_name>` literally kernel-checks
                 via `Kernel.Environment.addDecl` against `Arm64.ProgramEquiv _orig _rewrite`
                 over the exact 32-bit words independently extracted from both `.o` files
                 (immune to `example`/`#print`/notation macro hijacking and `doCheck := false`
                 forgeries!).
             (b) Transitive axioms collected directly from the kernel environment depend
                 ONLY on Lean's core axioms (`propext`, `Classical.choice`, `Quot.sound`) —
                 ZERO `sorryAx`, ZERO `Lean.ofReduceBool`/`Lean.trustCompiler`, ZERO custom
                 axioms!
    """
    raw_src = proof_path.read_text(encoding="utf-8")
    clean_src, lex_errors = _strip_lean_comments_with_diagnostics(raw_src)
    cheat_scan_src, _ = _strip_lean_comments_with_diagnostics(raw_src, mask_literals=True)
    has_ext_import = _has_non_core_lean_import(cheat_scan_src)
    has_builtin_interp_macro = bool(_LEAN_BUILTIN_INTERP_MACRO_RE.search(cheat_scan_src))
    cheat_scan_spec, _ = _strip_lean_comments_with_diagnostics(
        raw_src,
        mask_literals=True,
        speculative_interp=True,
        has_external_import=has_ext_import,
    )
    scan_passes: List[str] = [cheat_scan_src, cheat_scan_spec]
    if has_ext_import or has_builtin_interp_macro:
        cheat_scan_ext_any, _ = _strip_lean_comments_with_diagnostics(
            raw_src,
            mask_literals=True,
            speculative_interp=True,
            has_external_import=has_ext_import,
            allow_any_prefix=True,
            allow_any_nested_interp=False,
        )
        scan_passes.append(cheat_scan_ext_any)
    if has_ext_import:
        cheat_scan_ext_nested, _ = _strip_lean_comments_with_diagnostics(
            raw_src,
            mask_literals=True,
            speculative_interp=True,
            has_external_import=True,
            allow_any_prefix=True,
            allow_any_nested_interp=True,
        )
        scan_passes.append(cheat_scan_ext_nested)
    clean_lower = clean_src.lower()

    cheats: List[str] = list(lex_errors)
    # Fail closed on non-core external imports combined with `{ ... }` strings: arbitrary imported
    # `interpolatedStr` macros cannot be statically lexed without elaborating the imported module.
    if has_ext_import and '"' in clean_src and "{" in clean_src:
        cheats.append("EXTERNAL_IMPORT_INTERP_STR_UNVERIFIABLE")
    for scan_src in scan_passes:
        attr_stripped_src, balanced_impl_by, balanced_extern = _scan_balanced_lean_attributes(scan_src)
        if balanced_impl_by and "IMPLEMENTED_BY_OVERRIDE" not in cheats:
            cheats.append("IMPLEMENTED_BY_OVERRIDE")
        if balanced_extern and "EXTERN_OVERRIDE" not in cheats:
            cheats.append("EXTERN_OVERRIDE")
        if _has_native_decide_trust_expansion(scan_src) and "NATIVE_DECIDE_TRUST_EXPANSION" not in cheats:
            cheats.append("NATIVE_DECIDE_TRUST_EXPANSION")
        for code, pat in _LEAN_CHEAT_PATTERNS:
            target_src = attr_stripped_src if code in ("UNAPPROVED_AXIOM", "UNSAFE_DECL") else scan_src
            if pat.search(target_src) and code not in cheats:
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

    if theorem_name is not None and not _validate_theorem_name(theorem_name):
        cheats.append("INVALID_THEOREM_NAME")
        kernel_ok = False
        kernel_stderr = (
            f"Invalid theorem_name {theorem_name!r}: must strictly match ^[A-Za-z_][A-Za-z0-9_.]*$ "
            "without trailing or consecutive dots."
        )
    elif run_kernel and (orig_obj_path is not None or rewrite_obj_path is not None) and not theorem_name:
        cheats.append("MISSING_THEOREM_NAME")
        kernel_ok = False
        kernel_stderr = (
            "--theorem-name is required when --orig-obj or --rewrite-obj is supplied with --run-kernel."
        )
    elif run_kernel and ((orig_obj_path is None) != (rewrite_obj_path is None)):
        cheats.append("INCOMPLETE_OBJECT_PAIR")
        kernel_ok = False
        kernel_stderr = (
            "Both --orig-obj and --rewrite-obj must be supplied together for kernel object equivalence verification."
        )
    elif not run_kernel:
        # Even in static-only mode, reject Arm64Semantics shadowing in lake_dir or proof_path.parent
        shadowed: List[Path] = []
        if proof_path.name.lower() in _SHADOW_ARM64_FILENAMES and not _is_same_resolved_dir(
            proof_path.parent, BUNDLED_LEAN_ARM64_DIR
        ):
            shadowed.append(proof_path)
        if lake_dir is not None and lake_dir.is_dir():
            shadowed.extend(_find_shadowing_arm64_semantics(lake_dir, trusted_dirs=[BUNDLED_LEAN_ARM64_DIR]))
        if proof_path.parent.is_dir():
            shadowed.extend(
                _find_shadowing_arm64_semantics(proof_path.parent, trusted_dirs=[BUNDLED_LEAN_ARM64_DIR])
            )
        if shadowed:
            cheats.append("ARM64_SEMANTICS_SHADOWING")
            kernel_ok = False
            kernel_stderr = (
                "Refused verification: untrusted Arm64Semantics.lean/.olean shadowing detected at: "
                + ", ".join(str(p) for p in sorted(set(shadowed))[:5])
            )
    elif run_kernel:
        kernel_checked = True
        env = _tool_env()
        lean_bin = _which("lean")
        lake_bin = _which("lake")
        if lake_dir is not None and not lake_dir.is_dir():
            kernel_ok = False
            kernel_stderr = f"--lake-dir does not exist or is not a directory: {lake_dir}"
        elif lake_dir is not None and not lake_bin:
            kernel_ok = False
            kernel_stderr = "Lake (`lake`) not found on PATH for --lake-dir verification."
        elif not lean_bin:
            kernel_ok = False
            kernel_stderr = "Lean 4 (`lean`) not found on PATH."
        else:
            use_lake = bool(lake_dir and lake_bin)
            sem_dir: Optional[Path] = None
            if lean_bin and (BUNDLED_LEAN_ARM64_DIR / "Arm64Semantics.lean").exists():
                sem_dir = ensure_arm64_semantics_built(lean_bin)

            # Defense-in-depth (a): scan lake_dir (including .lake/) and proof_path.parent
            # and reject immediately if any untrusted Arm64Semantics.lean/.olean exists.
            trusted_sem_dirs: List[Optional[Path]] = [sem_dir, BUNDLED_LEAN_ARM64_DIR]
            shadowed: List[Path] = []
            if proof_path.name.lower() in _SHADOW_ARM64_FILENAMES and not _is_same_resolved_dir(
                proof_path.parent, BUNDLED_LEAN_ARM64_DIR
            ):
                shadowed.append(proof_path)
            if lake_dir is not None:
                shadowed.extend(_find_shadowing_arm64_semantics(lake_dir, trusted_dirs=trusted_sem_dirs))
            if proof_path.parent.is_dir() and not _is_same_resolved_dir(proof_path.parent, sem_dir):
                shadowed.extend(
                    _find_shadowing_arm64_semantics(proof_path.parent, trusted_dirs=trusted_sem_dirs)
                )

            if shadowed:
                cheats.append("ARM64_SEMANTICS_SHADOWING")
                kernel_ok = False
                kernel_stderr = (
                    "Refused kernel verification: untrusted Arm64Semantics.lean/.olean shadowing detected at: "
                    + ", ".join(str(p) for p in sorted(set(shadowed))[:5])
                )
            else:
                # Defense-in-depth (b): NEVER run `lake env lean` directly (Lake prepends
                # `<lake_dir>/.lake/build/lib/lean` ahead of LEAN_PATH). Query Lake's LEAN_PATH
                # via `lake env printenv LEAN_PATH`, filter out any segment containing
                # Arm64Semantics.olean/.lean other than sem_dir, prepend trusted [sem_dir, tmp_path]
                # strictly ahead, and invoke lean_bin directly.
                lake_lean_paths: List[str] = []
                lake_path_ok = True
                if use_lake:
                    lp_r = subprocess.run(
                        [lake_bin, "env", "printenv", "LEAN_PATH"],
                        cwd=str(lake_dir.resolve()),
                        capture_output=True, text=True, check=False, env=env,
                    )
                    if lp_r.returncode != 0:
                        lake_path_ok = False
                        kernel_ok = False
                        kernel_stderr = (
                            f"Failed to query Lake LEAN_PATH via `lake env printenv LEAN_PATH`: "
                            f"{(lp_r.stderr or lp_r.stdout).strip()[:800]}"
                        )
                    else:
                        shadow_segs: List[str] = []
                        for seg in lp_r.stdout.strip().split(os.pathsep):
                            seg = seg.strip()
                            if not seg:
                                continue
                            if _segment_shadows_arm64_semantics(Path(seg), sem_dir):
                                shadow_segs.append(seg)
                                continue
                            if _is_same_resolved_dir(Path(seg), sem_dir):
                                continue
                            lake_lean_paths.append(seg)
                        if shadow_segs:
                            lake_path_ok = False
                            kernel_ok = False
                            cheats.append("ARM64_SEMANTICS_SHADOWING")
                            kernel_stderr = (
                                "Refused kernel verification: Lake LEAN_PATH segment(s) shadow Arm64Semantics: "
                                + ", ".join(shadow_segs[:5])
                            )

                if lake_path_ok:
                    with tempfile.TemporaryDirectory(prefix="lean_asm_audit_step1_") as step1_tmpd:
                        step1_tmp = Path(step1_tmpd)
                        untrusted_dir = step1_tmp / "_untrusted_olean"
                        untrusted_dir.mkdir(parents=True, exist_ok=True)

                        raw_stem = proof_path.stem
                        if (
                            re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", raw_stem)
                            and raw_stem not in _RESERVED_LEAN_MODULE_NAMES
                        ):
                            mod_name = raw_stem
                            proof_src_path = proof_path.resolve()
                        else:
                            mod_name = "_ProofMod"
                            proof_src_dir = step1_tmp / "_proof_src"
                            proof_src_dir.mkdir(parents=True, exist_ok=True)
                            proof_src_path = proof_src_dir / f"{mod_name}.lean"
                            proof_src_path.write_text(raw_src, encoding="utf-8")
                        mod_olean = untrusted_dir / f"{mod_name}.olean"

                        # Snapshot trusted Arm64Semantics.olean into memory BEFORE running untrusted
                        # Step 1, and give Step 1 only a disposable copy in its own directory — NEVER
                        # expose persistent sem_dir or Step 2's directories to Step 1.
                        sem_olean_path: Optional[Path] = None
                        sem_bytes: Optional[bytes] = None
                        expected_sem_sha256: Optional[str] = None
                        step1_sem_dir: Optional[Path] = None
                        if sem_dir is not None and (sem_dir / "Arm64Semantics.olean").is_file():
                            sem_olean_path = sem_dir / "Arm64Semantics.olean"
                            sem_bytes = sem_olean_path.read_bytes()
                            expected_sem_sha256 = hashlib.sha256(sem_bytes).hexdigest()
                            step1_sem_dir = step1_tmp / "_step1_sem"
                            step1_sem_dir.mkdir(parents=True, exist_ok=True)
                            (step1_sem_dir / "Arm64Semantics.olean").write_bytes(sem_bytes)

                        env_lean_paths: List[str] = []
                        for seg in (env.get("LEAN_PATH") or "").split(os.pathsep):
                            seg = seg.strip()
                            if not seg:
                                continue
                            if _segment_shadows_arm64_semantics(Path(seg), sem_dir):
                                continue
                            if _is_same_resolved_dir(Path(seg), sem_dir):
                                continue
                            env_lean_paths.append(seg)

                        compile_lean_path_parts: List[str] = []
                        if step1_sem_dir is not None:
                            compile_lean_path_parts.append(str(step1_sem_dir))
                        compile_lean_path_parts.append(str(untrusted_dir))
                        for seg in [str(proof_src_path.parent), *lake_lean_paths, *env_lean_paths]:
                            if seg and seg not in compile_lean_path_parts and not _is_same_resolved_dir(Path(seg), sem_dir):
                                compile_lean_path_parts.append(seg)
                        compile_env = dict(env)
                        compile_env["LEAN_PATH"] = os.pathsep.join(compile_lean_path_parts)

                        # 1. Compile proof module to .olean invoking lean_bin directly (never `lake env lean`)
                        compile_cmd = [
                            lean_bin,
                            "-R", str(proof_src_path.parent),
                            "-o", str(mod_olean),
                            str(proof_src_path),
                        ]
                        compile_cwd = str(lake_dir.resolve()) if use_lake else str(proof_src_path.parent)

                        r = subprocess.run(
                            compile_cmd,
                            cwd=compile_cwd,
                            capture_output=True, text=True, check=False, env=compile_env,
                        )
                        compile_combined = "\n".join(
                            part for part in ((r.stdout or "").strip(), (r.stderr or "").strip()) if part
                        )
                        kernel_ok = (r.returncode == 0)
                        kernel_stderr = compile_combined[:1200]

                        if _KERNEL_SORRY_WARNING_RE.search(compile_combined):
                            kernel_ok = False
                            if "KERNEL_SORRY_WARNING" not in cheats:
                                cheats.append("KERNEL_SORRY_WARNING")
                            if not kernel_stderr:
                                kernel_stderr = "Lean kernel reported a declaration using 'sorry'/'admit'."

                        if sem_olean_path is not None and expected_sem_sha256 is not None and sem_bytes is not None:
                            try:
                                post_sha = hashlib.sha256(sem_olean_path.read_bytes()).hexdigest()
                            except OSError:
                                post_sha = ""
                            if post_sha != expected_sem_sha256:
                                kernel_ok = False
                                if "ARM64_SEMANTICS_SHADOWING" not in cheats:
                                    cheats.append("ARM64_SEMANTICS_SHADOWING")
                                kernel_stderr = (
                                    "Refused kernel verification: Arm64Semantics.olean changed during proof compilation."
                                )
                                try:
                                    restore_tmp = sem_olean_path.parent / f"Arm64Semantics.restore.{os.getpid()}.tmp.olean"
                                    restore_tmp.write_bytes(sem_bytes)
                                    restore_tmp.replace(sem_olean_path)
                                except OSError:
                                    pass

                        # 2. Macro-immune Kernel Audit Harness (imports ONLY `Lean`, loads untrusted
                        #    .olean with `loadExts := false` + `trustLevel := 0`, replays untrusted
                        #    dependencies through `Kernel.Environment.replay`, and type-checks via
                        #    `Kernel.Environment.addDecl` with zero surface syntax over untrusted code).
                        #    Brand-new Step 2 directories (`step2_sem_dir` + `harness_dir`) are created
                        #    AFTER Step 1 exits, populated solely from pre-Step-1 in-memory `sem_bytes`
                        #    with SHA-256 verification — persistent `sem_dir` is NEVER passed to Step 2.
                        if kernel_ok and theorem_name:
                            with tempfile.TemporaryDirectory(prefix="lean_asm_audit_step2_") as step2_tmpd:
                                step2_tmp = Path(step2_tmpd)
                                harness_dir = step2_tmp / "_harness"
                                harness_dir.mkdir(parents=True, exist_ok=True)

                                step2_sem_dir_arg = ""
                                step2_sem_ok = True
                                if sem_bytes is not None and expected_sem_sha256 is not None:
                                    step2_sem_dir = step2_tmp / "_step2_sem"
                                    step2_sem_dir.mkdir(parents=True, exist_ok=True)
                                    step2_sem_olean = step2_sem_dir / "Arm64Semantics.olean"
                                    step2_sem_olean.write_bytes(sem_bytes)
                                    written_sha = hashlib.sha256(step2_sem_olean.read_bytes()).hexdigest()
                                    if written_sha != expected_sem_sha256:
                                        step2_sem_ok = False
                                        kernel_ok = False
                                        if "ARM64_SEMANTICS_SHADOWING" not in cheats:
                                            cheats.append("ARM64_SEMANTICS_SHADOWING")
                                        kernel_stderr = (
                                            "Refused kernel verification: Step 2 Arm64Semantics.olean SHA-256 mismatch."
                                        )
                                    else:
                                        step2_sem_dir_arg = str(step2_sem_dir)

                                if step2_sem_ok:
                                    nonce = secrets.token_hex(12)
                                    audit_src = _build_kernel_audit_harness_source(
                                        mod_name=mod_name,
                                        theorem_name=theorem_name,
                                        nonce=nonce,
                                        orig_words_hex=orig_info["words_hex"] if orig_info is not None else None,
                                        rewrite_words_hex=rewrite_info["words_hex"] if rewrite_info is not None else None,
                                        allow_bv_decide=allow_bv_decide,
                                    )
                                    audit_file = harness_dir / "_AuditHarness.lean"
                                    audit_file.write_text(audit_src, encoding="utf-8")

                                    audit_untrusted_paths: List[str] = [str(untrusted_dir)]
                                    for seg in [str(proof_src_path.parent), *lake_lean_paths, *env_lean_paths]:
                                        if seg and seg not in audit_untrusted_paths and not _is_same_resolved_dir(Path(seg), sem_dir):
                                            audit_untrusted_paths.append(seg)

                                    # Strip LEAN_PATH while elaborating/running _AuditHarness.lean itself so
                                    # ONLY Lean's builtin sysroot can be loaded during harness compilation.
                                    audit_env = dict(env)
                                    audit_env.pop("LEAN_PATH", None)

                                    audit_cmd = [
                                        lean_bin, "--run", str(audit_file),
                                        lean_bin, step2_sem_dir_arg, *audit_untrusted_paths,
                                    ]
                                    ra = subprocess.run(
                                        audit_cmd,
                                        cwd=str(harness_dir),
                                        capture_output=True, text=True, check=False, env=audit_env,
                                    )
                                    audit_out = "\n".join(
                                        part for part in ((ra.stdout or "").strip(), (ra.stderr or "").strip()) if part
                                    )
                                    parsed_audit = _parse_audit_harness_output(audit_out, nonce)

                                    if _KERNEL_SORRY_WARNING_RE.search(audit_out):
                                        kernel_ok = False
                                        if "KERNEL_SORRY_WARNING" not in cheats:
                                            cheats.append("KERNEL_SORRY_WARNING")

                                    parsed_ax = parsed_audit["axioms"]
                                    if parsed_ax is not None:
                                        axioms_used = parsed_ax
                                        allowed_axioms = (
                                            _ALLOWED_CORE_AXIOMS | _ALLOWED_BV_DECIDE_AXIOMS
                                            if allow_bv_decide
                                            else _ALLOWED_CORE_AXIOMS
                                        )
                                        for ax in parsed_ax:
                                            if ax in allowed_axioms:
                                                continue
                                            disallowed_axioms.append(ax)
                                        if disallowed_axioms:
                                            kernel_ok = False
                                            if "DISALLOWED_KERNEL_AXIOMS" not in cheats:
                                                cheats.append("DISALLOWED_KERNEL_AXIOMS")

                                    if "AUDIT_ERR: untrusted axiom" in audit_out:
                                        kernel_ok = False
                                        if "DISALLOWED_KERNEL_AXIOMS" not in cheats:
                                            cheats.append("DISALLOWED_KERNEL_AXIOMS")

                                    if ra.returncode != 0:
                                        kernel_ok = False
                                        if disallowed_axioms:
                                            kernel_stderr = (
                                                f"Disallowed axioms in '{theorem_name}': {disallowed_axioms} "
                                                f"({audit_out[:900]})"
                                            )
                                        else:
                                            kernel_stderr = (
                                                f"Kernel audit harness rejected theorem '{theorem_name}': "
                                                f"{audit_out[:1200]}"
                                            )
                                    else:
                                        if not parsed_audit["ok_marker"] or parsed_ax is None:
                                            kernel_ok = False
                                            kernel_stderr = (
                                                f"Kernel audit harness missing verified audit markers for "
                                                f"'{theorem_name}': {audit_out[:800]}"
                                            )
                                        elif orig_info is not None and rewrite_info is not None:
                                            if parsed_audit["type_verified"] is not True:
                                                kernel_ok = False
                                                kernel_stderr = (
                                                    f"Kernel audit harness did not confirm ProgramEquiv type for "
                                                    f"'{theorem_name}': {audit_out[:800]}"
                                                )
                                            elif kernel_ok and not disallowed_axioms:
                                                theorem_type_verified = True
                                        if disallowed_axioms:
                                            kernel_ok = False
                                            theorem_type_verified = False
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

#!/usr/bin/env python3
"""Unit tests for lean_asm_gate.py."""

from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))

import lean_asm_gate as lg  # noqa: E402


class TestLeanAsmGate(unittest.TestCase):
    def _run_cli(self, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            [sys.executable, str(SCRIPT_DIR / "lean_asm_gate.py"), *args],
            capture_output=True, text=True, check=False,
        )

    def test_eligibility_accepts_clean_leaf_and_rejects_jumptable_svc_recursion(self) -> None:
        clean = """
        _crc_loop:
            paciasp
            ldr x11, [x19], #8
            crc32x w0, w0, x11
            cmp x19, x8
            b.ne _crc_loop
            retab
        """
        r_ok = lg.check_arm64_eligibility(clean, "_crc_loop")
        self.assertTrue(r_ok["eligible"])
        self.assertEqual(r_ok["recommended_proof_strategy"], "pre_postcondition_leaf_function")

        bad = """
        _bad_fn:
            br x9
            svc #0x80
            bl _bad_fn
        """
        r_bad = lg.check_arm64_eligibility(bad, "_bad_fn")
        self.assertFalse(r_bad["eligible"])
        codes = {b["code"] for b in r_bad["blockers"]}
        self.assertEqual(codes, {"INDIRECT_JUMP_OR_JUMPTABLE", "DIRECT_SYSCALL_SVC", "NON_TAIL_RECURSION"})

        tail_dispatch = """
        _dispatch_fn:
            cbz x0, .Ldone
            b _external_worker
        .Ldone:
            ret
        """
        r_tail = lg.check_arm64_eligibility(tail_dispatch, "_dispatch_fn")
        self.assertTrue(r_tail["eligible"])
        self.assertIn("external_worker", r_tail["external_calls"])
        self.assertNotEqual(r_tail["recommended_proof_strategy"], "pre_postcondition_leaf_function")

    def test_security_checks_pac_bti_below_sp_and_constant_time(self) -> None:
        orig = "bti c\npaciasp\nstp x29, x30, [sp, #-16]!\nldp x29, x30, [sp], #16\nretab\n"
        good_rew = "bti c\npaciasp\nstp x29, x30, [sp, #-16]!\nadd x0, x0, x1\nldp x29, x30, [sp], #16\nretab\n"
        self.assertTrue(lg.check_arm64_security(orig, good_rew, constant_time=True)["passed"])

        dropped_pac = "bti c\nadd x0, x0, x1\nret\n"
        r1 = lg.check_arm64_security(orig, dropped_pac)
        self.assertFalse(r1["passed"])
        self.assertIn("DROPPED_PAC_SIGN", {v["code"] for v in r1["violations"]})

        below_sp_and_div = "bti c\npaciasp\nstr x8, [sp, #-16]\nudiv x0, x0, x1\nretab\n"
        r2 = lg.check_arm64_security(orig, below_sp_and_div, constant_time=True)
        self.assertFalse(r2["passed"])
        codes = {v["code"] for v in r2["violations"]}
        self.assertIn("STORE_BELOW_STACK_POINTER", codes)
        self.assertIn("CONSTANT_TIME_VARIABLE_DIV", codes)

    def test_verify_proof_catches_sorry_and_byte_mismatch(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bin_f = root / "rewrite.bin"
            raw = b"\x7f\x23\x03\xd5\xc0\x03\x5f\xd6"
            bin_f.write_bytes(raw)
            sha = hashlib.sha256(raw).hexdigest()

            good_lean = root / "ProofOk.lean"
            good_lean.write_text(f"-- sha256: {sha}\ntheorem equiv : True := trivial\n", encoding="utf-8")
            v_ok = lg.verify_lean_proof_and_bytes(good_lean, assembled_bin_path=bin_f, run_kernel=False)
            self.assertTrue(v_ok["passed"])
            self.assertTrue(v_ok["bytes_matched"])

            cheat_lean = root / "ProofSorry.lean"
            cheat_lean.write_text(f"-- sha256: {sha}\ntheorem equiv : True := by sorry\n", encoding="utf-8")
            v_bad = lg.verify_lean_proof_and_bytes(cheat_lean, assembled_bin_path=bin_f, run_kernel=False)
            self.assertFalse(v_bad["passed"])
            self.assertIn("SORRY_ESCAPE_HATCH", v_bad["cheats_detected"])

            mismatch = lg.verify_lean_proof_and_bytes(good_lean, rewrite_bytes_hex="deadbeef", assembled_bin_path=bin_f)
            self.assertFalse(mismatch["passed"])
            self.assertFalse(mismatch["bytes_matched"])

    def test_tacit_11_run_ab_benchmark_and_ledger_cli(self) -> None:
        orig = [1.00, 1.01, 0.99, 1.00, 1.01, 1.00, 0.99, 1.00, 1.01, 1.00, 1.00]
        fast = [0.75, 0.76, 0.75, 0.74, 0.75, 0.76, 0.75, 0.75, 0.74, 0.75, 0.75]
        noisy_same = [0.99, 1.01, 1.00, 0.99, 1.00, 1.01, 0.99, 1.00, 1.01, 0.99, 1.00]
        ca = [1.00, 1.01, 0.99, 1.00, 1.00, 1.01, 0.99, 1.00, 1.00, 1.01, 0.99]
        cb = [1.00, 1.00, 1.00, 1.01, 0.99, 1.00, 1.00, 1.01, 0.99, 1.00, 1.00]

        r_fast = lg.evaluate_tacit_ab_stats(orig, fast, ca, cb)
        self.assertTrue(r_fast["accepted"])
        self.assertGreater(r_fast["median_speedup"], 1.30)

        r_noise = lg.evaluate_tacit_ab_stats(orig, noisy_same, ca, cb)
        self.assertFalse(r_noise["accepted"])

        with tempfile.TemporaryDirectory() as tmp:
            sdir = Path(tmp) / ".lean-asm-opt"
            rc = self._run_cli(
                "record-proof", "--state-dir", str(sdir), "--function-name", "_yuv_to_rgb",
                "--proof-file", "Proof.lean", "--assembled-sha256", "abc123",
                "--kernel-proved", "--security-passed", "--median-speedup", "1.33", "--ab-accepted",
            )
            self.assertEqual(rc.returncode, 0, rc.stderr)
            rec = json.loads(rc.stdout)
            self.assertTrue(rec["accepted_for_link"])

    def test_scan_asm_splits_skips_boilerplate_and_ranks_pure_leaf_first(self) -> None:
        multi_asm = """
        .text
__ZNSt3__120__throw_length_errorEPKc:
        .cfi_startproc
        stp x29, x30, [sp, #-16]!
        bl _abort
        .cfi_endproc

__ZN10novastudio14SampleDecoderD1Ev:
        .cfi_startproc
        add x0, x0, #1
        add x0, x0, #1
        add x0, x0, #1
        add x0, x0, #1
        add x0, x0, #1
        ret
        .cfi_endproc

_dispatch_wrapper:
        .cfi_startproc
        cbz x0, LBB1_1
        add x1, x1, #1
        add x1, x1, #2
        add x1, x1, #3
        add x1, x1, #4
        b _external_specialized_kernel
LBB1_1:
        ret
        .cfi_endproc

_pure_leaf_inner_loop:
        .cfi_startproc
        mov w2, #0
LBB2_1:
        ldr w3, [x0], #4
        eor w2, w2, w3
        add w2, w2, #1
        subs x1, x1, #1
        b.ne LBB2_1
        mov w0, w2
        ret
        .cfi_endproc
"""
        res = lg.scan_arm64_asm_file(multi_asm, top=5, min_insns=5)
        self.assertEqual(res["skipped_boilerplate"], 2)
        self.assertEqual(res["pure_leaf_count"], 1)
        self.assertEqual(res["eligible_count"], 2)
        # Pure leaf kernel must rank #1 ahead of tail-call dispatcher
        self.assertEqual(res["candidates"][0]["function_name"], "_pure_leaf_inner_loop")
        self.assertTrue(res["candidates"][0]["is_pure_leaf"])
        self.assertEqual(res["candidates"][1]["function_name"], "_dispatch_wrapper")
        self.assertFalse(res["candidates"][1]["is_pure_leaf"])
        self.assertIn("external_specialized_kernel", res["candidates"][1]["tail_calls"])

        with tempfile.TemporaryDirectory() as tmp:
            asm_path = Path(tmp) / "multi.s"
            asm_path.write_text(multi_asm, encoding="utf-8")
            rc = self._run_cli("scan-asm", "--asm-file", str(asm_path), "--leaf-only", "--min-insns", "5")
            self.assertEqual(rc.returncode, 0, rc.stderr)
            out = json.loads(rc.stdout)
            self.assertEqual(len(out["candidates"]), 1)
            self.assertEqual(out["candidates"][0]["function_name"], "_pure_leaf_inner_loop")


if __name__ == "__main__":
    unittest.main(verbosity=2)

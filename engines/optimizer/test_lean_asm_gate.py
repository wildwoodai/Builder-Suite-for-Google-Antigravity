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

    def test_verify_proof_catches_sorry_comment_bypass_and_byte_mismatch(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bin_f = root / "rewrite.bin"
            # Two little-endian Arm64 words: 0xd503237f (paciasp), 0xd65f03c0 (ret)
            raw = b"\x7f\x23\x03\xd5\xc0\x03\x5f\xd6"
            bin_f.write_bytes(raw)
            sha = hashlib.sha256(raw).hexdigest()

            # Comment-only SHA256 MUST BE REJECTED (closes trivial-comment bypass)
            comment_cheat = root / "ProofCommentOnly.lean"
            comment_cheat.write_text(f"-- sha256: {sha}\ntheorem equiv : True := trivial\n", encoding="utf-8")
            v_comment = lg.verify_lean_proof_and_bytes(comment_cheat, assembled_bin_path=bin_f, run_kernel=False)
            self.assertFalse(v_comment["passed"])
            self.assertFalse(v_comment["bytes_matched"])

            # Real non-comment code embedding exact 32-bit machine words passes static byte match
            good_lean = root / "ProofOk.lean"
            good_lean.write_text(
                "def rewriteWords : Array (BitVec 32) := #[0xd503237f#32, 0xd65f03c0#32]\n"
                "theorem equiv : rewriteWords.size = 2 := rfl\n",
                encoding="utf-8",
            )
            v_ok = lg.verify_lean_proof_and_bytes(good_lean, assembled_bin_path=bin_f, run_kernel=False)
            self.assertTrue(v_ok["passed"])
            self.assertTrue(v_ok["bytes_matched"])

            cheat_lean = root / "ProofSorry.lean"
            cheat_lean.write_text(
                "def rewriteWords : Array (BitVec 32) := #[0xd503237f#32, 0xd65f03c0#32]\n"
                "theorem equiv : True := by sorry\n",
                encoding="utf-8",
            )
            v_bad = lg.verify_lean_proof_and_bytes(cheat_lean, assembled_bin_path=bin_f, run_kernel=False)
            self.assertFalse(v_bad["passed"])
            self.assertIn("SORRY_ESCAPE_HATCH", v_bad["cheats_detected"])

            mismatch = lg.verify_lean_proof_and_bytes(good_lean, rewrite_bytes_hex="deadbeef", assembled_bin_path=bin_f)
            self.assertFalse(mismatch["passed"])
            self.assertFalse(mismatch["bytes_matched"])

    def test_scan_asm_ignores_macos_lloh_labels_and_rodata_sections(self) -> None:
        macos_asm = """
        .section __TEXT,__text,regular,pure_instructions
        .globl _real_hot_kernel
_real_hot_kernel:
        .cfi_startproc
        mov w8, #0
Lloh5:
        add w8, w8, w0
Lloh7:
        eor w8, w8, w1
        add w8, w8, #1
        add w8, w8, #2
        mov w0, w8
        ret
        .cfi_endproc
        .section __TEXT,__const
_crc_table_not_code:
        .long 0x12345678
        .long 0xdeadbeef
"""
        res = lg.scan_arm64_asm_file(macos_asm, top=10, min_insns=4)
        names = [c["function_name"] for c in res["candidates"]]
        self.assertEqual(names, ["_real_hot_kernel"])
        self.assertEqual(res["candidates"][0]["instruction_count"], 7)

    def test_extract_obj_and_real_lean_kernel_audit_harness(self) -> None:
        env = lg.probe_environment()
        if not (env["is_arm64"] and env["tools_found"]["clang"] and env["tools_found"]["objdump"]):
            self.skipTest("Arm64 clang/objdump not available on host")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            orig_s = root / "orig.s"
            opt_s = root / "opt.s"
            orig_o = root / "orig.o"
            opt_o = root / "opt.o"
            # Original: add x0, x0, x1; add x0, x0, #0; ret (3 words)
            orig_s.write_text(
                ".text\n.globl _add_demo\n.p2align 2\n_add_demo:\n"
                "  add x0, x0, x1\n  add x0, x0, #0\n  ret\n",
                encoding="utf-8",
            )
            # Rewrite: add x0, x0, x1; ret (2 words, eliminating redundant +0)
            opt_s.write_text(
                ".text\n.globl _add_demo\n.p2align 2\n_add_demo:\n"
                "  add x0, x0, x1\n  ret\n",
                encoding="utf-8",
            )
            subprocess.run(["clang", "-c", "-arch", "arm64", str(orig_s), "-o", str(orig_o)], check=True)
            subprocess.run(["clang", "-c", "-arch", "arm64", str(opt_s), "-o", str(opt_o)], check=True)

            ext_orig = lg.extract_arm64_function_words(orig_o, "_add_demo")
            ext_opt = lg.extract_arm64_function_words(opt_o, "_add_demo")
            self.assertEqual(ext_orig["instruction_count"], 3)
            self.assertEqual(ext_opt["instruction_count"], 2)
            self.assertEqual(ext_orig["relocations_in_range"], [])

            if not env["tools_found"]["lean"]:
                return

            # 1. Fake True := trivial proof MUST be rejected by Lean 4 kernel harness
            fake_lean = root / "FakeProof.lean"
            fake_lean.write_text(
                f"import Arm64Semantics\n"
                f"def origWords : Array (BitVec 32) := {ext_orig['lean_array']}\n"
                f"def rewriteWords : Array (BitVec 32) := {ext_opt['lean_array']}\n"
                f"theorem add_demo_equiv : True := trivial\n",
                encoding="utf-8",
            )
            r_fake = lg.verify_lean_proof_and_bytes(
                fake_lean, orig_obj_path=orig_o, rewrite_obj_path=opt_o,
                symbol="_add_demo", theorem_name="add_demo_equiv", run_kernel=True,
            )
            self.assertFalse(r_fake["passed"])
            self.assertFalse(r_fake["theorem_type_verified"])

            # 2. Custom axiom cheat MUST be rejected by #print axioms audit
            ax_lean = root / "AxiomProof.lean"
            ax_lean.write_text(
                f"import Arm64Semantics\n"
                f"def origWords : Array (BitVec 32) := {ext_orig['lean_array']}\n"
                f"def rewriteWords : Array (BitVec 32) := {ext_opt['lean_array']}\n"
                f"axiom sneaky : Arm64.ProgramEquiv origWords rewriteWords\n"
                f"theorem add_demo_equiv : Arm64.ProgramEquiv origWords rewriteWords := sneaky\n",
                encoding="utf-8",
            )
            r_ax = lg.verify_lean_proof_and_bytes(
                ax_lean, orig_obj_path=orig_o, rewrite_obj_path=opt_o,
                symbol="_add_demo", theorem_name="add_demo_equiv", run_kernel=True,
            )
            self.assertFalse(r_ax["passed"])
            self.assertIn("DISALLOWED_KERNEL_AXIOMS", r_ax["cheats_detected"])

            # 3. Genuine Lean 4 kernel-checked ProgramEquiv proof MUST PASS with core axioms only
            real_lean = root / "RealProof.lean"
            real_lean.write_text(
                f"""import Arm64Semantics
open Arm64
def origWords : Array (BitVec 32) := {ext_orig['lean_array']}
def rewriteWords : Array (BitVec 32) := {ext_opt['lean_array']}
theorem step_eq (p : Array (BitVec 32)) (s : State) (inst : Inst) (hnh : s.halted = false)
    (h : (p[s.pc]?.bind decode) = some inst) : step p s = execInst inst s := by
  unfold step; rw [hnh]; simp only [Bool.false_eq_true, ↓reduceIte]
  cases h1 : p[s.pc]? with
  | none => simp [h1] at h
  | some w => simp [h1] at h ⊢; rw [h]
theorem add_zero64 (v : BitVec 64) : (addWithCarry64 v 0#64 false).1 = v := by
  unfold addWithCarry64; apply BitVec.eq_of_toNat_eq; simp
theorem gx_eq (st : State) (v : BitVec 64) : (st.setX 0 v).getX 0 = v := by
  unfold State.setX State.getX; simp
theorem gx_ne (st : State) (i : Nat) (v : BitVec 64) (hne : i ≠ 0) : (st.setX 0 v).getX i = st.getX i := by
  unfold State.setX State.getX; by_cases hi : i < 31 <;> simp [hi, hne]
theorem add_demo_equiv : Arm64.ProgramEquiv origWords rewriteWords := by
  intro s n t1 hpc hnh hexec
  let s1 := (s.setX 0 (addWithCarry64 (s.getX 0) (s.getX 1) false).1).nextPc
  have do0 : step origWords s = some s1 := by
    rw [step_eq origWords s (.addSubReg true false false 0 0 1 .lsl 0) hnh (by rw [hpc]; decide)]
    simp [execInst, applyShift64, s1]
  have dr0 : step rewriteWords s = some s1 := by
    rw [step_eq rewriteWords s (.addSubReg true false false 0 0 1 .lsl 0) hnh (by rw [hpc]; decide)]
    simp [execInst, applyShift64, s1]
  have hs1nh : s1.halted = false := by simp [s1, State.nextPc, State.setX, hnh]
  have hs1pc : s1.pc = 1 := by simp [s1, State.nextPc, State.setX, hpc]
  have dr1 : step rewriteWords s1 = some {{ s1 with halted := true }} := by
    rw [step_eq rewriteWords s1 .ret hs1nh (by rw [hs1pc]; decide)]; rfl
  cases n with
  | zero => simp [execFuel, hnh] at hexec
  | succ n1 =>
      have hstep0 : execFuel origWords (n1 + 1) s = execFuel origWords n1 s1 := by simp [execFuel, hnh, do0]
      rw [hstep0] at hexec
      cases n1 with
      | zero => simp [execFuel, hs1nh] at hexec
      | succ n2 =>
          let s2 := (s1.setX 0 (s1.getX 0)).nextPc
          have hs2nh : s2.halted = false := by simp [s2, State.nextPc, State.setX, hs1nh]
          have hs2pc : s2.pc = 2 := by simp [s2, State.nextPc, State.setX, hs1pc]
          have do1 : step origWords s1 = some s2 := by
            rw [step_eq origWords s1 (.addSubImm true false false 0 0 0#64) hs1nh (by rw [hs1pc]; decide)]
            have hsp0 : s1.getXSp 0 = s1.getX 0 := rfl
            have hset0 : s1.setXSp 0 (s1.getX 0) = s1.setX 0 (s1.getX 0) := rfl
            simp only [execInst, hsp0, add_zero64, hset0, ↓reduceIte, Bool.false_eq_true, s2]
          have hstep1 : execFuel origWords (n2 + 1) s1 = execFuel origWords n2 s2 := by simp [execFuel, hs1nh, do1]
          rw [hstep1] at hexec
          cases n2 with
          | zero => simp [execFuel, hs2nh] at hexec
          | succ n3 =>
              have do2 : step origWords s2 = some {{ s2 with halted := true }} := by
                rw [step_eq origWords s2 .ret hs2nh (by rw [hs2pc]; decide)]; rfl
              have hstep2 : execFuel origWords (n3 + 1) s2 = some {{ s2 with halted := true }} := by
                simp only [execFuel, hs2nh, Bool.false_eq_true, ↓reduceIte, do2]
                cases n3 <;> simp [execFuel]
              rw [hstep2] at hexec
              have ht1 : t1 = {{ s2 with halted := true }} := (Option.some.inj hexec).symm
              subst ht1
              have hrew : execFuel rewriteWords 2 s = some {{ s1 with halted := true }} := by
                simp only [execFuel, hnh, Bool.false_eq_true, ↓reduceIte, dr0]
                change (if s1.halted = true then some s1 else match step rewriteWords s1 with | none => none | some s' => execFuel rewriteWords 0 s') = _
                simp [hs1nh, dr1, execFuel]
              refine ⟨2, {{ s1 with halted := true }}, hrew, rfl, rfl, ?_, ?_, ?_, rfl, rfl⟩
              · exact gx_eq s1 (s1.getX 0)
              · intro i hi1 hi2; exact gx_ne s1 i (s1.getX 0) (by omega)
              · intro i hi1 hi2; rfl
""",
                encoding="utf-8",
            )
            r_real = lg.verify_lean_proof_and_bytes(
                real_lean, orig_obj_path=orig_o, rewrite_obj_path=opt_o,
                symbol="_add_demo", theorem_name="add_demo_equiv", run_kernel=True,
            )
            self.assertTrue(r_real["passed"], f"Expected PROVED, got: {r_real}")
            self.assertEqual(r_real["verdict"], "PROVED")
            self.assertTrue(r_real["theorem_type_verified"])
            self.assertEqual(r_real["disallowed_axioms"], [])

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

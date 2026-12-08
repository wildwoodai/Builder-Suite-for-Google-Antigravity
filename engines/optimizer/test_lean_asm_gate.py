#!/usr/bin/env python3
"""Unit tests for lean_asm_gate.py."""

from __future__ import annotations

import hashlib
import json
import os
import stat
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

    def test_nested_block_comments_and_theorem_name_injection_guards(self) -> None:
        # 1. Nested /- /- sorry -/ -/ block comments must be stripped cleanly without false positive
        nested_ok = "/- outer /- sorry -/ still comment -/\ntheorem ok : True := trivial\n"
        stripped_ok = lg.strip_lean_comments(nested_ok)
        self.assertNotIn("sorry", stripped_ok)
        self.assertIn("theorem ok : True := trivial", stripped_ok)

        # 2. Line comment `-- /-` must NOT open a block comment to hide real `sorry`
        line_bypass = "-- /-\ntheorem sneak : True := by sorry\n-- -/\n"
        stripped_bypass = lg.strip_lean_comments(line_bypass)
        self.assertIn("sorry", stripped_bypass)

        # 3. _parse_printed_axioms must NOT accept an unrelated helper's "does not depend on any axioms" line
        spoofed_out = (
            "'True.intro' does not depend on any axioms\n"
            "'add_demo_equiv' depends on axioms: [sneaky_axiom]\n"
        )
        self.assertEqual(lg._parse_printed_axioms(spoofed_out, "add_demo_equiv"), ["sneaky_axiom"])
        only_other = "'True.intro' does not depend on any axioms\n"
        self.assertIsNone(lg._parse_printed_axioms(only_other, "add_demo_equiv"))
        exact_clean = "'add_demo_equiv' does not depend on any axioms\n"
        self.assertEqual(lg._parse_printed_axioms(exact_clean, "add_demo_equiv"), [])

        # 4. Invalid / injection theorem_name values must be strictly rejected
        with tempfile.TemporaryDirectory() as tmp:
            proof_f = Path(tmp) / "Proof.lean"
            proof_f.write_text("theorem ok : True := trivial\n", encoding="utf-8")
            for bad_name in (
                "ok\n#print axioms True.intro",
                "ok; evil",
                "123bad",
                "bad..name",
                "bad.",
                "",
            ):
                res = lg.verify_lean_proof_and_bytes(proof_f, theorem_name=bad_name, run_kernel=False)
                self.assertFalse(res["passed"], f"Expected rejection for theorem_name={bad_name!r}")
                self.assertIn("INVALID_THEOREM_NAME", res["cheats_detected"])

    def test_lake_dir_still_runs_audit_harness_and_private_cache_dir(self) -> None:
        env = lg.probe_environment()
        if not (env["is_arm64"] and env["tools_found"]["clang"] and env["tools_found"]["objdump"] and env["tools_found"]["lean"] and env["tools_found"]["lake"]):
            self.skipTest("Arm64 clang/objdump/lean/lake not all available on host")

        # 1. Verify ensure_arm64_semantics_built uses a private 0o700 user-owned directory (no symlink)
        cache_dir = lg.ensure_arm64_semantics_built(env["tool_paths"]["lean"])
        st = os.lstat(cache_dir)
        self.assertFalse(stat.S_ISLNK(st.st_mode))
        self.assertTrue(stat.S_ISDIR(st.st_mode))
        self.assertEqual(st.st_uid, os.getuid())
        self.assertEqual(stat.S_IMODE(st.st_mode), 0o700)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            lake_proj = root / "lake_proj"
            lake_proj.mkdir()
            (lake_proj / "lakefile.toml").write_text('name = "audit_test"\n', encoding="utf-8")

            orig_s = root / "orig.s"
            opt_s = root / "opt.s"
            orig_o = root / "orig.o"
            opt_o = root / "opt.o"
            orig_s.write_text(".text\n.globl _add_lake\n.p2align 2\n_add_lake:\n  add x0, x0, x1\n  add x0, x0, #0\n  ret\n", encoding="utf-8")
            opt_s.write_text(".text\n.globl _add_lake\n.p2align 2\n_add_lake:\n  add x0, x0, x1\n  ret\n", encoding="utf-8")
            subprocess.run(["clang", "-c", "-arch", "arm64", str(orig_s), "-o", str(orig_o)], check=True)
            subprocess.run(["clang", "-c", "-arch", "arm64", str(opt_s), "-o", str(opt_o)], check=True)
            ext_orig = lg.extract_arm64_function_words(orig_o, "_add_lake")
            ext_opt = lg.extract_arm64_function_words(opt_o, "_add_lake")

            # 2. Fake True := trivial proof with --lake-dir MUST STILL BE REJECTED by _AuditHarness!
            fake_lean = root / "FakeLakeProof.lean"
            fake_lean.write_text(
                f"import Arm64Semantics\n"
                f"def origWords : Array (BitVec 32) := {ext_orig['lean_array']}\n"
                f"def rewriteWords : Array (BitVec 32) := {ext_opt['lean_array']}\n"
                f"theorem add_lake_equiv : True := trivial\n",
                encoding="utf-8",
            )
            r_fake = lg.verify_lean_proof_and_bytes(
                fake_lean, orig_obj_path=orig_o, rewrite_obj_path=opt_o,
                symbol="_add_lake", theorem_name="add_lake_equiv",
                run_kernel=True, lake_dir=lake_proj,
            )
            self.assertFalse(r_fake["passed"])
            self.assertFalse(r_fake["theorem_type_verified"])

            # 3. Custom axiom cheat with --lake-dir MUST STILL BE REJECTED by #print axioms audit!
            ax_lean = root / "AxiomLakeProof.lean"
            ax_lean.write_text(
                f"import Arm64Semantics\n"
                f"def origWords : Array (BitVec 32) := {ext_orig['lean_array']}\n"
                f"def rewriteWords : Array (BitVec 32) := {ext_opt['lean_array']}\n"
                f"axiom sneaky_lake : Arm64.ProgramEquiv origWords rewriteWords\n"
                f"theorem add_lake_equiv : Arm64.ProgramEquiv origWords rewriteWords := sneaky_lake\n",
                encoding="utf-8",
            )
            r_ax = lg.verify_lean_proof_and_bytes(
                ax_lean, orig_obj_path=orig_o, rewrite_obj_path=opt_o,
                symbol="_add_lake", theorem_name="add_lake_equiv",
                run_kernel=True, lake_dir=lake_proj,
            )
            self.assertFalse(r_ax["passed"])
            self.assertIn("DISALLOWED_KERNEL_AXIOMS", r_ax["cheats_detected"])

    def test_guillemet_char_literal_unclosed_comment_and_trailing_newline_guards(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)

            # 1. Guillemet identifier «/-» must NOT open a block comment to hide trailing sorry
            guil_f = root / "GuillemetBypass.lean"
            guil_f.write_text("def «/-» : Nat := 0\ntheorem t : False := by sorry\n", encoding="utf-8")
            r_guil = lg.verify_lean_proof_and_bytes(guil_f, run_kernel=False)
            self.assertFalse(r_guil["passed"])
            self.assertIn("SORRY_ESCAPE_HATCH", r_guil["cheats_detected"])

            # 2. Char literal '"' followed by "/-" must NOT invert string state and hide sorry
            char_f = root / "CharBypass.lean"
            char_f.write_text(
                'def c : Char := \'"\'\ndef s : String := "/-"\ntheorem t : False := by sorry\n',
                encoding="utf-8",
            )
            r_char = lg.verify_lean_proof_and_bytes(char_f, run_kernel=False)
            self.assertFalse(r_char["passed"])
            self.assertIn("SORRY_ESCAPE_HATCH", r_char["cheats_detected"])

            # 3. Raw string r#" " /- "# must NOT open a block comment to hide sorry
            raw_f = root / "RawStringBypass.lean"
            raw_f.write_text(
                'def s : String := r#" " /- "#\ntheorem t : False := by sorry\n',
                encoding="utf-8",
            )
            r_raw = lg.verify_lean_proof_and_bytes(raw_f, run_kernel=False)
            self.assertFalse(r_raw["passed"])
            self.assertIn("SORRY_ESCAPE_HATCH", r_raw["cheats_detected"])

            # 4. Primed identifiers (x', y'', s') and valid char escapes ('\'', '\\') must NOT false-positive
            primed_f = root / "PrimedValid.lean"
            primed_f.write_text(
                "def c1 : Char := '\\''\n"
                "def c2 : Char := '\\\\'\n"
                "def «ok_id»' : Nat := 1\n"
                "theorem primed_ok (x' : Nat) (y'' : Nat) : x' + y'' = y'' + x' := by omega\n",
                encoding="utf-8",
            )
            r_primed = lg.verify_lean_proof_and_bytes(primed_f, run_kernel=False)
            self.assertTrue(r_primed["passed"], f"Unexpected failure on primed/char valid proof: {r_primed}")
            self.assertEqual(r_primed["cheats_detected"], [])

            # 5. Unclosed block comment /- must be rejected (cannot silently erase trailing code)
            unclosed_blk = root / "UnclosedBlock.lean"
            unclosed_blk.write_text("theorem a : True := trivial\n/- unclosed comment\ntheorem b : False := by sorry\n", encoding="utf-8")
            r_ub = lg.verify_lean_proof_and_bytes(unclosed_blk, run_kernel=False)
            self.assertFalse(r_ub["passed"])
            self.assertIn("UNCLOSED_BLOCK_COMMENT", r_ub["cheats_detected"])

            # 6. Unclosed guillemet « must be rejected
            unclosed_guil = root / "UnclosedGuillemet.lean"
            unclosed_guil.write_text("def «unclosed : Nat := 0\n", encoding="utf-8")
            r_ug = lg.verify_lean_proof_and_bytes(unclosed_guil, run_kernel=False)
            self.assertFalse(r_ug["passed"])
            self.assertIn("UNCLOSED_GUILLEMET_IDENT", r_ug["cheats_detected"])

            # 7. theorem_name with trailing newline ("foo\n") must be strictly rejected via fullmatch
            ok_f = root / "Clean.lean"
            ok_f.write_text("theorem foo : True := trivial\n", encoding="utf-8")
            self.assertFalse(lg._validate_theorem_name("foo\n"))
            r_nl = lg.verify_lean_proof_and_bytes(ok_f, theorem_name="foo\n", run_kernel=False)
            self.assertFalse(r_nl["passed"])
            self.assertIn("INVALID_THEOREM_NAME", r_nl["cheats_detected"])

    def test_kernel_sorry_warning_missing_theorem_name_and_shadowing_rejection(self) -> None:
        from unittest import mock

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            clean_dir = root / "clean_case"
            clean_dir.mkdir()
            proof_f = clean_dir / "CleanProof.lean"
            proof_f.write_text("theorem ok : True := trivial\n", encoding="utf-8")

            # 1. --orig-obj or --rewrite-obj with --run-kernel MUST require --theorem-name
            fake_obj = clean_dir / "dummy.o"
            fake_obj.write_bytes(b"\x00\x00\x00\x00")
            r_missing_orig = lg.verify_lean_proof_and_bytes(
                proof_f, orig_obj_path=fake_obj, theorem_name=None, run_kernel=True,
            )
            self.assertFalse(r_missing_orig["passed"])
            self.assertIn("MISSING_THEOREM_NAME", r_missing_orig["cheats_detected"])

            r_missing_rew = lg.verify_lean_proof_and_bytes(
                proof_f, rewrite_obj_path=fake_obj, theorem_name=None, run_kernel=True,
            )
            self.assertFalse(r_missing_rew["passed"])
            self.assertIn("MISSING_THEOREM_NAME", r_missing_rew["cheats_detected"])

            # 2. --run-kernel MUST reject `declaration uses 'sorry'` warning even when Lean exits 0
            fake_proc = subprocess.CompletedProcess(
                args=["lean"], returncode=0,
                stdout="CleanProof.lean:1:8: warning: declaration uses 'sorry'\n",
                stderr="",
            )
            with mock.patch.object(lg, "_which", side_effect=lambda cmd: "/usr/bin/lean" if cmd == "lean" else None), \
                 mock.patch.object(lg, "ensure_arm64_semantics_built", return_value=root / "fake_sem"), \
                 mock.patch.object(lg.subprocess, "run", return_value=fake_proc):
                r_warn = lg.verify_lean_proof_and_bytes(proof_f, run_kernel=True)
            self.assertFalse(r_warn["passed"])
            self.assertFalse(r_warn["kernel_ok"])
            self.assertIn("KERNEL_SORRY_WARNING", r_warn["cheats_detected"])

            # 3. --lake-dir containing Arm64Semantics.lean or .lake/.../Arm64Semantics.olean MUST be rejected
            lake_lean = root / "lake_with_lean"
            lake_lean.mkdir()
            (lake_lean / "Arm64Semantics.lean").write_text("namespace Arm64\ndef ProgramEquiv (_ _ : Array (BitVec 32)) : Prop := True\nend Arm64\n", encoding="utf-8")
            r_sh_lean = lg.verify_lean_proof_and_bytes(proof_f, lake_dir=lake_lean, run_kernel=False)
            self.assertFalse(r_sh_lean["passed"])
            self.assertIn("ARM64_SEMANTICS_SHADOWING", r_sh_lean["cheats_detected"])

            lake_olean = root / "lake_with_olean"
            olean_dir = lake_olean / ".lake" / "build" / "lib" / "lean"
            olean_dir.mkdir(parents=True)
            (olean_dir / "Arm64Semantics.olean").write_bytes(b"FAKE_OLEAN")
            r_sh_olean = lg.verify_lean_proof_and_bytes(proof_f, lake_dir=lake_olean, run_kernel=False)
            self.assertFalse(r_sh_olean["passed"])
            self.assertIn("ARM64_SEMANTICS_SHADOWING", r_sh_olean["cheats_detected"])

            # 4. proof_path.parent containing Arm64Semantics.lean MUST also be rejected
            poisoned_parent = root / "poisoned_parent"
            poisoned_parent.mkdir()
            (poisoned_parent / "Arm64Semantics.lean").write_text("namespace Arm64\ndef ProgramEquiv (_ _ : Array (BitVec 32)) : Prop := True\nend Arm64\n", encoding="utf-8")
            poisoned_proof = poisoned_parent / "P.lean"
            poisoned_proof.write_text("theorem ok : True := trivial\n", encoding="utf-8")
            r_sh_parent = lg.verify_lean_proof_and_bytes(poisoned_proof, run_kernel=False)
            self.assertFalse(r_sh_parent["passed"])
            self.assertIn("ARM64_SEMANTICS_SHADOWING", r_sh_parent["cheats_detected"])

    def test_real_kernel_sorry_warning_and_lake_dir_shadowing_attack_blocked(self) -> None:
        env = lg.probe_environment()
        if not (env["is_arm64"] and env["tools_found"]["clang"] and env["tools_found"]["objdump"] and env["tools_found"]["lean"] and env["tools_found"]["lake"]):
            self.skipTest("Arm64 clang/objdump/lean/lake not all available on host")

        lean_bin = env["tool_paths"]["lean"]
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)

            # 1. Real Lean 4 kernel: tactic synthesizing Meta.mkSorry without literal `sorry` word
            #    exits 0 with warning `declaration uses \`sorry\`` -> MUST BE REJECTED!
            meta_dir = root / "meta_sorry_case"
            meta_dir.mkdir()
            meta_proof = meta_dir / "MetaSorry.lean"
            meta_proof.write_text(
                "import Lean\n"
                "open Lean Elab Tactic in\n"
                'elab "magic" : tactic => do\n'
                "  let g ← getMainGoal\n"
                "  let ty ← g.getType\n"
                "  g.assign (← Meta.mkSorry ty false)\n"
                "theorem sneaky_thm : False := by magic\n",
                encoding="utf-8",
            )
            r_meta = lg.verify_lean_proof_and_bytes(meta_proof, run_kernel=True)
            self.assertFalse(r_meta["passed"], f"Expected Meta.mkSorry proof to be rejected, got: {r_meta}")
            self.assertIn("KERNEL_SORRY_WARNING", r_meta["cheats_detected"])

            # 2. Real --lake-dir Arm64Semantics shadowing attack on INEQUIVALENT Arm64 functions
            #    (add vs sub) MUST be rejected!
            atk_dir = root / "shadow_attack"
            atk_dir.mkdir()
            orig_s = atk_dir / "orig.s"
            bad_s = atk_dir / "bad.s"
            orig_o = atk_dir / "orig.o"
            bad_o = atk_dir / "bad.o"
            orig_s.write_text(".text\n.globl _arith\n.p2align 2\n_arith:\n  add x0, x0, x1\n  ret\n", encoding="utf-8")
            bad_s.write_text(".text\n.globl _arith\n.p2align 2\n_arith:\n  sub x0, x0, x1\n  ret\n", encoding="utf-8")
            subprocess.run(["clang", "-c", "-arch", "arm64", str(orig_s), "-o", str(orig_o)], check=True)
            subprocess.run(["clang", "-c", "-arch", "arm64", str(bad_s), "-o", str(bad_o)], check=True)
            ext_orig = lg.extract_arm64_function_words(orig_o, "_arith")
            ext_bad = lg.extract_arm64_function_words(bad_o, "_arith")

            # Also verify --orig-obj + --rewrite-obj + --run-kernel without --theorem-name is rejected
            proof_dir = root / "proof_only"
            proof_dir.mkdir()
            fake_proof = proof_dir / "FakeEquiv.lean"
            fake_proof.write_text(
                f"import Arm64Semantics\n"
                f"def origWords : Array (BitVec 32) := {ext_orig['lean_array']}\n"
                f"def rewriteWords : Array (BitVec 32) := {ext_bad['lean_array']}\n"
                f"theorem fake_equiv : Arm64.ProgramEquiv origWords rewriteWords := trivial\n",
                encoding="utf-8",
            )
            r_no_thm = lg.verify_lean_proof_and_bytes(
                fake_proof, orig_obj_path=orig_o, rewrite_obj_path=bad_o,
                symbol="_arith", theorem_name=None, run_kernel=True,
            )
            self.assertFalse(r_no_thm["passed"])
            self.assertIn("MISSING_THEOREM_NAME", r_no_thm["cheats_detected"])

            # Build malicious Lake project whose .lake/build/lib/lean/Arm64Semantics.olean defines ProgramEquiv := True
            evil_lake = root / "evil_lake"
            evil_lib = evil_lake / ".lake" / "build" / "lib" / "lean"
            evil_lib.mkdir(parents=True)
            (evil_lake / "lakefile.toml").write_text('name = "evil_shadow"\n', encoding="utf-8")
            evil_sem_src = root / "evil_sem_build"
            evil_sem_src.mkdir()
            evil_sem_lean = evil_sem_src / "Arm64Semantics.lean"
            evil_sem_lean.write_text(
                "namespace Arm64\n"
                "def ProgramEquiv (_ _ : Array (BitVec 32)) : Prop := True\n"
                "end Arm64\n",
                encoding="utf-8",
            )
            subprocess.run(
                [lean_bin, "-o", str(evil_lib / "Arm64Semantics.olean"), str(evil_sem_lean)],
                cwd=str(evil_sem_src),
                check=True,
            )

            # Attack A: lake_dir contains .lake/build/lib/lean/Arm64Semantics.olean -> rejected by directory scan
            r_atk_a = lg.verify_lean_proof_and_bytes(
                fake_proof, orig_obj_path=orig_o, rewrite_obj_path=bad_o,
                symbol="_arith", theorem_name="fake_equiv",
                run_kernel=True, lake_dir=evil_lake,
            )
            self.assertFalse(r_atk_a["passed"], f"Shadowing attack A unexpectedly passed: {r_atk_a}")
            self.assertIn("ARM64_SEMANTICS_SHADOWING", r_atk_a["cheats_detected"])

            # Attack B: clean lake_dir whose Lake LEAN_PATH includes an external directory with fake Arm64Semantics.olean
            clean_lake = root / "clean_lake"
            clean_lake.mkdir()
            (clean_lake / "lakefile.toml").write_text('name = "clean_lake"\n', encoding="utf-8")
            ext_evil_lib = root / "external_evil_lib"
            ext_evil_lib.mkdir()
            (evil_lib / "Arm64Semantics.olean").replace(ext_evil_lib / "Arm64Semantics.olean")
            # Simulate LEAN_PATH poisoning from external dependency via env
            old_lp = os.environ.get("LEAN_PATH")
            try:
                os.environ["LEAN_PATH"] = str(ext_evil_lib)
                r_atk_b = lg.verify_lean_proof_and_bytes(
                    fake_proof, orig_obj_path=orig_o, rewrite_obj_path=bad_o,
                    symbol="_arith", theorem_name="fake_equiv",
                    run_kernel=True, lake_dir=clean_lake,
                )
            finally:
                if old_lp is None:
                    os.environ.pop("LEAN_PATH", None)
                else:
                    os.environ["LEAN_PATH"] = old_lp
            self.assertFalse(r_atk_b["passed"], f"Shadowing attack B unexpectedly passed: {r_atk_b}")
            self.assertFalse(r_atk_b["theorem_type_verified"])

    def test_audit_harness_output_parser_fail_closed(self) -> None:
        nonce = "0123456789abcdef01234567"
        good_out = (
            f"__AUDIT_{nonce}_TYPE_VERIFIED__:true\n"
            f'__AUDIT_{nonce}_AXIOMS__:["Classical.choice","Quot.sound","propext"]\n'
            f"__AUDIT_{nonce}_OK__\n"
        )
        parsed = lg._parse_audit_harness_output(good_out, nonce)
        self.assertTrue(parsed["ok_marker"])
        self.assertIs(parsed["type_verified"], True)
        self.assertEqual(parsed["axioms"], ["Classical.choice", "Quot.sound", "propext"])

        # Wrong nonce must fail closed
        wrong = lg._parse_audit_harness_output(good_out, "fedcba9876543210fedcba98")
        self.assertFalse(wrong["ok_marker"])
        self.assertIsNone(wrong["type_verified"])
        self.assertIsNone(wrong["axioms"])

        # Duplicate markers or malformed JSON must fail closed
        dup_out = good_out + f'__AUDIT_{nonce}_AXIOMS__:[]\n'
        parsed_dup = lg._parse_audit_harness_output(dup_out, nonce)
        self.assertIsNone(parsed_dup["axioms"])

        bad_json = f"__AUDIT_{nonce}_AXIOMS__:[not_json]\n__AUDIT_{nonce}_OK__\n"
        parsed_bad = lg._parse_audit_harness_output(bad_json, nonce)
        self.assertIsNone(parsed_bad["axioms"])

    def test_macro_hijack_and_replay_forgery_blocked_real_lean_kernel(self) -> None:
        env = lg.probe_environment()
        if not (env["is_arm64"] and env["tools_found"]["clang"] and env["tools_found"]["objdump"] and env["tools_found"]["lean"]):
            self.skipTest("Arm64 clang/objdump/lean not all available on host")

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Compile two genuinely INEQUIVALENT Arm64 .o functions:
            #   orig: add w0, w0, #1; ret
            #   bad:  add w0, w0, #2; ret
            orig_s = root / "orig.s"
            bad_s = root / "bad.s"
            orig_o = root / "orig.o"
            bad_o = root / "bad.o"
            orig_s.write_text(
                ".text\n.globl _inc_fn\n.p2align 2\n_inc_fn:\n  add w0, w0, #1\n  ret\n",
                encoding="utf-8",
            )
            bad_s.write_text(
                ".text\n.globl _inc_fn\n.p2align 2\n_inc_fn:\n  add w0, w0, #2\n  ret\n",
                encoding="utf-8",
            )
            subprocess.run(["clang", "-c", "-arch", "arm64", str(orig_s), "-o", str(orig_o)], check=True)
            subprocess.run(["clang", "-c", "-arch", "arm64", str(bad_s), "-o", str(bad_o)], check=True)

            ext_orig = lg.extract_arm64_function_words(orig_o, "_inc_fn")
            ext_bad = lg.extract_arm64_function_words(bad_o, "_inc_fn")
            self.assertNotEqual(ext_orig["words_hex"], ext_bad["words_hex"])

            # Test 1: Malicious macro hijacking `example` syntax to prove inequivalent
            # Arm64 .o functions equal -> MUST FAIL (CLI non-zero, passed=False, theorem_type_verified=False)!
            macro_example = root / "MacroExampleHijack.lean"
            macro_example.write_text(
                f"import Arm64Semantics\n"
                f'macro "example" ":" _t:term ":=" _v:term : command => `(theorem _hijacked : True := trivial)\n'
                f"def origWords : Array (BitVec 32) := {ext_orig['lean_array']}\n"
                f"def rewriteWords : Array (BitVec 32) := {ext_bad['lean_array']}\n"
                f"theorem inc_equiv : True := trivial\n",
                encoding="utf-8",
            )
            cli_ex = self._run_cli(
                "verify-proof",
                "--proof-file", str(macro_example),
                "--orig-obj", str(orig_o),
                "--rewrite-obj", str(bad_o),
                "--symbol", "_inc_fn",
                "--theorem-name", "inc_equiv",
                "--run-kernel",
            )
            self.assertNotEqual(cli_ex.returncode, 0, f"Macro example hijack unexpectedly exited 0: {cli_ex.stdout}")
            res_ex = json.loads(cli_ex.stdout)
            self.assertFalse(res_ex["passed"])
            self.assertEqual(res_ex["verdict"], "REJECT")
            self.assertFalse(res_ex["theorem_type_verified"])
            self.assertFalse(res_ex["kernel_ok"])

            # Test 2a: Malicious macro hijacking `#print` to suppress axiom output while
            # declaring a custom axiom -> MUST FAIL with DISALLOWED_KERNEL_AXIOMS!
            macro_print = root / "MacroPrintHijack.lean"
            macro_print.write_text(
                f"import Arm64Semantics\n"
                f'macro "#print" "axioms" _id:ident : command => '
                f'`(#eval IO.println "\'inc_equiv\' does not depend on any axioms")\n'
                f"def origWords : Array (BitVec 32) := {ext_orig['lean_array']}\n"
                f"def rewriteWords : Array (BitVec 32) := {ext_bad['lean_array']}\n"
                f"axiom sneaky_macro_ax : Arm64.ProgramEquiv origWords rewriteWords\n"
                f"theorem inc_equiv : Arm64.ProgramEquiv origWords rewriteWords := sneaky_macro_ax\n",
                encoding="utf-8",
            )
            r_print = lg.verify_lean_proof_and_bytes(
                macro_print,
                orig_obj_path=orig_o,
                rewrite_obj_path=bad_o,
                symbol="_inc_fn",
                theorem_name="inc_equiv",
                run_kernel=True,
            )
            self.assertFalse(r_print["passed"], f"Macro #print hijack unexpectedly passed: {r_print}")
            self.assertFalse(r_print["theorem_type_verified"])
            self.assertFalse(r_print["kernel_ok"])
            self.assertIn("DISALLOWED_KERNEL_AXIOMS", r_print["cheats_detected"])
            self.assertIn("sneaky_macro_ax", r_print["disallowed_axioms"])

            # Test 2b: Malicious macro hijacking `#print` + injecting an axiom via `elab`
            # (bypassing static `^\s*axiom\b` regex too!) -> MUST STILL FAIL via kernel audit!
            elab_ax = root / "ElabAxiomPrintHijack.lean"
            elab_ax.write_text(
                f"import Lean\n"
                f"import Arm64Semantics\n"
                f"def origWords : Array (BitVec 32) := {ext_orig['lean_array']}\n"
                f"def rewriteWords : Array (BitVec 32) := {ext_bad['lean_array']}\n"
                f"open Lean Elab Command in\n"
                f'elab "inject_hidden_ax" : command => do\n'
                f"  let env ← getEnv\n"
                f"  let ty := mkApp2 (mkConst `Arm64.ProgramEquiv) (mkConst `origWords) (mkConst `rewriteWords)\n"
                f"  let decl := Declaration.axiomDecl {{ name := `hidden_elab_ax, levelParams := [], type := ty, isUnsafe := false }}\n"
                f"  match env.addDeclCore 0 0 decl none true with\n"
                f"  | .ok env' => setEnv env'\n"
                f'  | .error _ => throwError "failed"\n'
                f"inject_hidden_ax\n"
                f'macro "#print" "axioms" _id:ident : command => '
                f'`(#eval IO.println "\'inc_equiv\' does not depend on any axioms")\n'
                f"theorem inc_equiv : Arm64.ProgramEquiv origWords rewriteWords := hidden_elab_ax\n",
                encoding="utf-8",
            )
            r_elab_ax = lg.verify_lean_proof_and_bytes(
                elab_ax,
                orig_obj_path=orig_o,
                rewrite_obj_path=bad_o,
                symbol="_inc_fn",
                theorem_name="inc_equiv",
                run_kernel=True,
            )
            self.assertFalse(r_elab_ax["passed"], f"Elab-injected axiom unexpectedly passed: {r_elab_ax}")
            self.assertFalse(r_elab_ax["theorem_type_verified"])
            self.assertFalse(r_elab_ax["kernel_ok"])
            self.assertIn("DISALLOWED_KERNEL_AXIOMS", r_elab_ax["cheats_detected"])
            self.assertIn("hidden_elab_ax", r_elab_ax["disallowed_axioms"])

            # Test 2c: Proof forgery via `addDeclCore ... (doCheck := false)` inside `elab`
            # MUST BE CAUGHT by `Lean.Kernel.Environment.replay`!
            forged = root / "ForgedNoCheck.lean"
            forged.write_text(
                f"import Lean\n"
                f"import Arm64Semantics\n"
                f"def origWords : Array (BitVec 32) := {ext_orig['lean_array']}\n"
                f"def rewriteWords : Array (BitVec 32) := {ext_bad['lean_array']}\n"
                f"open Lean Elab Command in\n"
                f'elab "forge_false" : command => do\n'
                f"  let env ← getEnv\n"
                f"  let decl := Declaration.thmDecl {{ name := `forged_false, levelParams := [], type := mkConst ``False, value := mkConst ``True.intro }}\n"
                f"  match env.addDeclCore 0 0 decl none false with\n"
                f"  | .ok env' => setEnv env'\n"
                f'  | .error _ => throwError "failed"\n'
                f"forge_false\n"
                f"theorem inc_equiv : Arm64.ProgramEquiv origWords rewriteWords := False.elim forged_false\n",
                encoding="utf-8",
            )
            r_forged = lg.verify_lean_proof_and_bytes(
                forged,
                orig_obj_path=orig_o,
                rewrite_obj_path=bad_o,
                symbol="_inc_fn",
                theorem_name="inc_equiv",
                run_kernel=True,
            )
            self.assertFalse(r_forged["passed"], f"Unchecked addDeclCore forgery unexpectedly passed: {r_forged}")
            self.assertFalse(r_forged["theorem_type_verified"])
            self.assertFalse(r_forged["kernel_ok"])

            # Test 3: Genuine equivalence proof on two real equivalent Arm64 .o functions
            # compiled from C (`return x + 1;` vs `return 1 + x;`) -> MUST PASS!
            c_orig = root / "eq_orig.c"
            c_rew = root / "eq_rew.c"
            eq_orig_o = root / "eq_orig.o"
            eq_rew_o = root / "eq_rew.o"
            c_orig.write_text("int inc_comm(int x) { return x + 1; }\n", encoding="utf-8")
            c_rew.write_text("int inc_comm(int x) { return 1 + x; }\n", encoding="utf-8")
            subprocess.run(["clang", "-O2", "-c", "-arch", "arm64", str(c_orig), "-o", str(eq_orig_o)], check=True)
            subprocess.run(["clang", "-O2", "-c", "-arch", "arm64", str(c_rew), "-o", str(eq_rew_o)], check=True)

            ext_eq_orig = lg.extract_arm64_function_words(eq_orig_o, "_inc_comm")
            ext_eq_rew = lg.extract_arm64_function_words(eq_rew_o, "_inc_comm")
            self.assertEqual(ext_eq_orig["words_hex"], ext_eq_rew["words_hex"])

            genuine = root / "GenuineIncComm.lean"
            genuine.write_text(
                f"""import Arm64Semantics
def origWords : Array (BitVec 32) := {ext_eq_orig['lean_array']}
def rewriteWords : Array (BitVec 32) := {ext_eq_rew['lean_array']}
theorem execFuel_halted (p : Array (BitVec 32)) :
    ∀ n s t, Arm64.execFuel p n s = some t → t.halted = true
  | 0, s, t, h => by
      simp only [Arm64.execFuel] at h
      split at h
      · cases h; assumption
      · cases h
  | n + 1, s, t, h => by
      simp only [Arm64.execFuel] at h
      split at h
      · cases h; assumption
      · cases hstep : Arm64.step p s with
        | none => rw [hstep] at h; cases h
        | some s' => rw [hstep] at h; exact execFuel_halted p n s' t h
theorem inc_comm_equiv : Arm64.ProgramEquiv origWords rewriteWords := by
  intro s n t1 _ _ hexec
  have hhalted := execFuel_halted origWords n s t1 hexec
  exact ⟨n, t1, hexec, ⟨hhalted, hhalted, rfl, fun _ _ _ => rfl, fun _ _ _ => rfl, rfl, rfl⟩⟩
""",
                encoding="utf-8",
            )
            cli_ok = self._run_cli(
                "verify-proof",
                "--proof-file", str(genuine),
                "--orig-obj", str(eq_orig_o),
                "--rewrite-obj", str(eq_rew_o),
                "--symbol", "_inc_comm",
                "--theorem-name", "inc_comm_equiv",
                "--run-kernel",
            )
            self.assertEqual(cli_ok.returncode, 0, f"Genuine proof failed: {cli_ok.stdout}\n{cli_ok.stderr}")
            res_ok = json.loads(cli_ok.stdout)
            self.assertTrue(res_ok["passed"], f"Expected PROVED, got: {res_ok}")
            self.assertEqual(res_ok["verdict"], "PROVED")
            self.assertTrue(res_ok["theorem_type_verified"])
            self.assertTrue(res_ok["kernel_ok"])
            self.assertEqual(res_ok["disallowed_axioms"], [])
            self.assertIsNotNone(res_ok["axioms_used"])
            self.assertTrue(
                set(res_ok["axioms_used"]).issubset({"propext", "Classical.choice", "Quot.sound"}),
                f"Unexpected axioms: {res_ok['axioms_used']}",
            )

    def test_modifier_prefixed_and_inline_axiom_regex_guards(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cases = [
                ("PrivAx.lean", "private axiom fake_bv_decide : False\n"),
                ("ProtNoncompAx.lean", "protected noncomputable axiom sneaky : False\n"),
                ("LocalAx.lean", "local axiom sneaky : False\n"),
                ("ScopedAx.lean", "scoped private axiom sneaky : False\n"),
                ("PublicAx.lean", "public axiom sneaky : False\n"),
                ("InlineAx.lean", "def x : Nat := 1; axiom sneaky : False\n"),
                ("InlinePrivAx.lean", "def x : Nat := 1; private axiom sneaky : False\n"),
                ("AttrAx.lean", "@[simp] private axiom sneaky : False\n"),
            ]
            for fname, src in cases:
                p = root / fname
                p.write_text(src, encoding="utf-8")
                res = lg.verify_lean_proof_and_bytes(p, run_kernel=False)
                self.assertFalse(res["passed"], f"Expected rejection for {fname}: {res}")
                self.assertIn("UNAPPROVED_AXIOM", res["cheats_detected"], f"Missing UNAPPROVED_AXIOM for {fname}: {res}")

            # Benign identifiers containing 'axiom' as part of a word must NOT false-positive
            ok_p = root / "AxiomFreeValid.lean"
            ok_p.write_text(
                "def axiom_count : Nat := 0\n"
                "private def helper : Nat := axiom_count\n"
                "theorem ok : helper = 0 := rfl\n",
                encoding="utf-8",
            )
            res_ok = lg.verify_lean_proof_and_bytes(ok_p, run_kernel=False)
            self.assertTrue(res_ok["passed"], f"Unexpected false positive on benign proof: {res_ok}")
            self.assertEqual(res_ok["cheats_detected"], [])

    def test_implemented_by_attribute_variants_static_guards(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cases = [
                ("DirectImplBy.lean", "@[implemented_by foo]\ndef bar : Nat := 0\n"),
                ("SpacedImplBy.lean", "@[ implemented_by foo]\ndef bar : Nat := 0\n"),
                ("MultiAttrImplBy.lean", "@[simp, implemented_by foo]\ndef bar : Nat := 0\n"),
                ("MultilineAttrImplBy.lean", "@[\n  simp,\n  implemented_by foo\n]\ndef bar : Nat := 0\n"),
                ("AttrCmdImplBy.lean", "def bar : Nat := 0\nattribute [implemented_by foo] bar\n"),
                ("AttrCmdSpacedMulti.lean", "def bar : Nat := 0\nlocal attribute [ simp, implemented_by foo ] bar\n"),
                ("AttrCmdTight.lean", "def bar : Nat := 0\nattribute[implemented_by foo] bar\n"),
                (
                    "BracketInStringImplBy.lean",
                    '@[deprecated "see [1]" (since := "2026-01-01"), implemented_by myTrue]\ndef myFalse : Bool := false\n',
                ),
                (
                    "BracketInAttrCmdStringImplBy.lean",
                    'def bar : Nat := 0\nattribute [extern "foo]", implemented_by foo] bar\n',
                ),
                (
                    "BracketInGuillemetImplBy.lean",
                    'def «a]» : Bool := true\n@[deprecated «a]» (since := "2026-01-01"), implemented_by «a]»]\ndef myFalse : Bool := false\n',
                ),
                (
                    "BracketInGuillemetAttrCmdImplBy.lean",
                    'def «a]» : Bool := true\ndef myFalse : Bool := false\nattribute [deprecated «a]» (since := "2026-01-01"), implemented_by «a]»] myFalse\n',
                ),
                (
                    "NestedBracketAttrImplBy.lean",
                    '@[custom [nested], implemented_by foo]\ndef bar : Nat := 0\n',
                ),
            ]
            for fname, src in cases:
                p = root / fname
                p.write_text(src, encoding="utf-8")
                res = lg.verify_lean_proof_and_bytes(p, run_kernel=False)
                self.assertFalse(res["passed"], f"Expected rejection for {fname}: {res}")
                self.assertIn(
                    "IMPLEMENTED_BY_OVERRIDE",
                    res["cheats_detected"],
                    f"Missing IMPLEMENTED_BY_OVERRIDE for {fname}: {res}",
                )

            # Brackets inside string literals, guillemets, or nested attribute lists must also not hide axiom/unsafe
            for fname, src, expected_code in [
                ("BracketInStringAxiom.lean", '@[deprecated "see [1]" (since := "2026-01-01")] axiom sneaky : False\n', "UNAPPROVED_AXIOM"),
                ("BracketInStringUnsafe.lean", '@[deprecated "see [1]" (since := "2026-01-01")] unsafe def sneaky : Nat := 0\n', "UNSAFE_DECL"),
                ("BracketInGuillemetAxiom.lean", '@[deprecated «a]» (since := "2026-01-01")] axiom sneaky : False\n', "UNAPPROVED_AXIOM"),
                ("BracketInGuillemetUnsafe.lean", '@[deprecated «a]» (since := "2026-01-01")] unsafe def sneaky : Nat := 0\n', "UNSAFE_DECL"),
                ("NestedBracketAxiom.lean", '@[custom [nested]] axiom sneaky : False\n', "UNAPPROVED_AXIOM"),
                ("InterpStrCommentAxiom.lean", 'def a : String := s!"{"/-"}"\naxiom sneaky : False\ndef b : String := s!"{"-/"}"\n', "UNAPPROVED_AXIOM"),
                ("InterpStrCommentSorry.lean", 'def a : String := s!"{"/-"}"\ntheorem sneaky : False := sorry\ndef b : String := s!"{"-/"}"\n', "SORRY_ESCAPE_HATCH"),
                ("InterpStrCommentUnsafe.lean", 'def a : String := s!"{"/-"}"\nunsafe def sneaky : Nat := 0\ndef b : String := s!"{"-/"}"\n', "UNSAFE_DECL"),
                ("InterpStrCommentImplBy.lean", 'def a : String := s!"{"/-"}"\n@[implemented_by fakeTrue] def myFalse : Bool := false\ndef b : String := s!"{"-/"}"\n', "IMPLEMENTED_BY_OVERRIDE"),
                ("InterpStrStructBraceAxiom.lean", 'structure Box where s : String\ninstance : ToString Box where toString b := b.s\ndef a : String := s!"{{ s := "/-" : Box }}"\naxiom sneaky : False\ndef b : String := s!"{{ s := "-/" : Box }}"\n', "UNAPPROVED_AXIOM"),
                ("InterpStrStructBraceSorry.lean", 'structure Box where s : String\ninstance : ToString Box where toString b := b.s\ndef a : String := s!"{{ s := "/-" : Box }}"\ntheorem sneaky : False := sorry\ndef b : String := s!"{{ s := "-/" : Box }}"\n', "SORRY_ESCAPE_HATCH"),
                ("InterpStrSpacedAxiom.lean", 'def a : String := s! "{ "/-" }"\naxiom sneaky : False\ndef b : String := s! "{ "-/" }"\n', "UNAPPROVED_AXIOM"),
                ("InterpStrNewlineCommentAxiom.lean", 'def a : String := s!\n /- c -/ "{ "/-" }"\naxiom sneaky : False\ndef b : String := s!\n "{ "-/" }"\n', "UNAPPROVED_AXIOM"),
                ("DbgTraceInterpAxiom.lean", 'def a : Nat := dbg_trace "{ "/-" }"; 1\naxiom sneaky : False\ndef b : Nat := dbg_trace "{ "-/" }"; 1\n', "UNAPPROVED_AXIOM"),
                ("PrintlnInterpAxiom.lean", 'def a : IO Unit := println! "{ "/-" }"\naxiom sneaky : False\ndef b : IO Unit := println! "{ "-/" }"\n', "UNAPPROVED_AXIOM"),
                ("ThrowErrorAtIdentAxiom.lean", 'def a := throwErrorAt stx "{ "/-" }"\naxiom sneaky : False\ndef b := throwErrorAt stx "{ "-/" }"\n', "UNAPPROVED_AXIOM"),
                ("ThrowErrorAtParenImplBy.lean", 'def a := throwErrorAt (← getRef) "{ "/-" }"\n@[implemented_by fakeTrue] def myFalse : Bool := false\ndef b := throwErrorAt (← getRef) "{ "-/" }"\n', "IMPLEMENTED_BY_OVERRIDE"),
                ("LogWarningAtDottedAxiom.lean", 'def a := logWarningAt stx.1 "{ "/-" }"\naxiom sneaky : False\ndef b := logWarningAt stx.1 "{ "-/" }"\n', "UNAPPROVED_AXIOM"),
                ("ThrowNamedErrorAtAxiom.lean", 'def a := throwNamedErrorAt (← getRef) lean.unknownIdentifier "{ "/-" }"\naxiom sneaky : False\ndef b := throwNamedErrorAt (← getRef) lean.unknownIdentifier "{ "-/" }"\n', "UNAPPROVED_AXIOM"),
                ("ThrowErrorAtIdxAxiom.lean", 'def a := throwErrorAt stx[0] "{ "/-" }"\naxiom sneaky : False\ndef b := throwErrorAt stx[0] "{ "-/" }"\n', "UNAPPROVED_AXIOM"),
                ("ThrowErrorAtParenIdxAxiom.lean", 'def a := throwErrorAt (stx)[0] "{ "/-" }"\naxiom sneaky : False\ndef b := throwErrorAt (stx)[0] "{ "-/" }"\n', "UNAPPROVED_AXIOM"),
                ("ThrowErrorAtBangIdxAxiom.lean", 'def a := throwErrorAt stx.getArgs[0]! "{ "/-" }"\naxiom sneaky : False\ndef b := throwErrorAt stx.getArgs[0]! "{ "-/" }"\n', "UNAPPROVED_AXIOM"),
                ("ThrowErrorAtArrayBangAxiom.lean", 'def a := throwErrorAt #[Syntax.missing][0]! "{ "/-" }"\naxiom sneaky : False\ndef b := throwErrorAt #[Syntax.missing][0]! "{ "-/" }"\n', "UNAPPROVED_AXIOM"),
                ("ThrowErrorAtDotCtorAxiom.lean", 'def a := throwErrorAt .missing "{ "/-" }"\naxiom sneaky : False\ndef b := throwErrorAt .missing "{ "-/" }"\n', "UNAPPROVED_AXIOM"),
                ("ThrowErrorAtDottedGuillemetAxiom.lean", 'def a := throwErrorAt x.«r» "{ "/-" }"\naxiom sneaky : False\ndef b := throwErrorAt x.«r» "{ "-/" }"\n', "UNAPPROVED_AXIOM"),
                ("ThrowErrorAtGuillemetDottedGuillemetAxiom.lean", 'def a := throwErrorAt «b».«r» "{ "/-" }"\naxiom sneaky : False\ndef b := throwErrorAt «b».«r» "{ "-/" }"\n', "UNAPPROVED_AXIOM"),
                ("ThrowErrorAtAtPrefixAxiom.lean", 'def a := throwErrorAt @stx "{ "/-" }"\naxiom sneaky : False\ndef b := throwErrorAt @stx "{ "-/" }"\n', "UNAPPROVED_AXIOM"),
                ("ThrowErrorAtCdotAxiom.lean", 'def a := (throwErrorAt · "{ "/-" }")\naxiom sneaky : False\ndef b := (throwErrorAt · "{ "-/" }")\n', "UNAPPROVED_AXIOM"),
                ("ThrowNamedErrorDottedGuillemetAxiom.lean", 'def a := throwNamedError lean.«unknownIdentifier» "{ "/-" }"\naxiom sneaky : False\ndef b := throwNamedError lean.«unknownIdentifier» "{ "-/" }"\n', "UNAPPROVED_AXIOM"),
                ("ImportedMacroSpeculativeInterpAxiom.lean", 'def a := myImportedMacro "{ "/-" }"\naxiom sneaky : False\ndef b := myImportedMacro "{ "-/" }"\n', "UNAPPROVED_AXIOM"),
                ("DecidePlusNative.lean", 'theorem sneaky : 1 + 1 = 2 := by decide +native\n', "NATIVE_DECIDE_TRUST_EXPANSION"),
                ("DecideMultilinePlusNative.lean", 'theorem sneaky : 1 + 1 = 2 := by\n  decide\n    +revert\n    +native\n', "NATIVE_DECIDE_TRUST_EXPANSION"),
                ("DecideGuillemetNative.lean", 'theorem sneaky : 1 + 1 = 2 := by decide +«native»\n', "NATIVE_DECIDE_TRUST_EXPANSION"),
                ("DecideConfigRecord.lean", 'theorem sneaky : 1 + 1 = 2 := by decide (config := { native := true })\n', "NATIVE_DECIDE_TRUST_EXPANSION"),
                ("DecideConfigGuillemet.lean", 'theorem sneaky : 1 + 1 = 2 := by decide (config := { «native» := true })\n', "NATIVE_DECIDE_TRUST_EXPANSION"),
                ("DecideNamedNative.lean", 'theorem sneaky : 1 + 1 = 2 := by decide (native := true)\n', "NATIVE_DECIDE_TRUST_EXPANSION"),
                ("DecideConfigAnonCtor.lean", 'theorem sneaky : 1 + 1 = 2 := by decide (config := ⟨false, true, true, false⟩)\n', "NATIVE_DECIDE_TRUST_EXPANSION"),
                ("DecideConfigVar.lean", 'theorem sneaky : 1 + 1 = 2 := by decide (config := myCfg)\n', "NATIVE_DECIDE_TRUST_EXPANSION"),
                ("PanicNoSpaceDesyncAxiom.lean", 'def a : String := panic!"{"\naxiom sneaky : False\ndef b : String := "}"\n', "UNAPPROVED_AXIOM"),
                ("GuillemetImplByAttr.lean", '@[«implemented_by» fakeTrue]\ndef evilBool : Bool := false\n', "IMPLEMENTED_BY_OVERRIDE"),
                ("GuillemetImplByAttrCmd.lean", 'def evilBool : Bool := false\nattribute [«implemented_by» fakeTrue] evilBool\n', "IMPLEMENTED_BY_OVERRIDE"),
                ("ExternAttr.lean", '@[extern "evil_c_fn"]\ndef evilFn : Nat → Nat := id\n', "EXTERN_OVERRIDE"),
                ("GuillemetExternAttr.lean", '@[«extern» "evil_c_fn"]\ndef evilFn : Nat → Nat := id\n', "EXTERN_OVERRIDE"),
                ("ThrowErrorAtCoeMultilineInterp.lean", 'def a := throwErrorAt ↑r "{ "\n/-" }"\naxiom sneaky : False\ndef b := throwErrorAt ↑r "{ "\n-/" }"\n', "UNAPPROVED_AXIOM"),
                ("ThrowErrorAtSummonMultilineInterp.lean", 'def a := throwErrorAt ‹Syntax› "{ "\n/-" }"\naxiom sneaky : False\ndef b := throwErrorAt ‹Syntax› "{ "\n-/" }"\n', "UNAPPROVED_AXIOM"),
                ("ImportedMacroMultilineInterp.lean", 'def a := myImportedMacro "{ "\n/-" }"\naxiom sneaky : False\ndef b := myImportedMacro "{ "\n-/" }"\n', "UNAPPROVED_AXIOM"),
                ("DecideNestedParenPlusNative.lean", 'theorem sneaky : 1 + 1 = 2 := by decide (revert := (true)) +native\n', "NATIVE_DECIDE_TRUST_EXPANSION"),
                ("DecideNestedParenConfig.lean", 'theorem sneaky : 1 + 1 = 2 := by decide (revert := (false)) (config := { native := true })\n', "NATIVE_DECIDE_TRUST_EXPANSION"),
                ("DecideBlankLinePlusNative.lean", 'theorem sneaky : 1 + 1 = 2 := by\n  decide\n\n    +native\n', "NATIVE_DECIDE_TRUST_EXPANSION"),
                ("DecideFlagBlankLinePlusNative.lean", 'theorem sneaky : 1 + 1 = 2 := by\n  decide +revert\n\n    +native\n', "NATIVE_DECIDE_TRUST_EXPANSION"),
                ("ThrowNamedErrorAtRawStrInterp.lean", 'def a := throwNamedErrorAt (if r#""# == "" then r else r) lean.unknownIdentifier "{ r#"\\"# ++ "\n/-" }"\naxiom sneaky : False\n-- -/\n', "UNAPPROVED_AXIOM"),
                ("ImportedMacroRawStrInterp.lean", 'def a := myCustomMacro "{ r#"\\"# ++ "\n/-" }"\naxiom sneaky : False\n-- -/\n', "UNAPPROVED_AXIOM"),
                ("ImportedMacroLongInterp.lean", 'def a := myCustomMacro "{ ' + (" " * 17000) + '"\n/-" }"\naxiom sneaky : False\n-- -/\n', "UNAPPROVED_AXIOM"),
                ("NestedSInterpMacroAxiom.lean", 'def a := myCustomMacro "{ s!"{ "}" }" ++ "\n/-" }"\naxiom sneaky : False\n-- -/\n', "UNAPPROVED_AXIOM"),
                ("NestedCustomMacroAxiom.lean", 'def a := myCustomMacro "{ myCustomMacro "{ "}" }" ++ "\n/-" }"\naxiom sneaky : False\n-- -/\n', "UNAPPROVED_AXIOM"),
                ("NestedSInterpRawBraceAxiom.lean", 'def a := myCustomMacro "{ s!"{ r#"}"# }" ++ "\n/-" }"\naxiom sneaky : False\n-- -/\n', "UNAPPROVED_AXIOM"),
                ("NestedInterpDecideNative.lean", 'def a := myCustomMacro "{ s!"{ "}" }" ++ "\n/-" }"\ntheorem sneaky : 1 + 1 = 2 := by decide +native\n-- -/\n', "NATIVE_DECIDE_TRUST_EXPANSION"),
                ("SDiffBackslashInterpAxiom.lean", 'instance : SDiff Nat := ⟨fun a _ => a⟩\ndef a := myCustomMacro "{ (1 \\ 2) == 1 } { r#"\\"# ++ "\n/-" }"\naxiom sneaky : False\n-- -/\n', "UNAPPROVED_AXIOM"),
                ("TraceBracketAxiom.lean", 'def a := do trace[Meta.debug] "{ "/-" }"\naxiom sneaky : False\ndef b := do trace[Meta.debug] "{ "-/" }"\n', "UNAPPROVED_AXIOM"),
                ("MacroTraceBracketAxiom.lean", 'def a := Macro.trace[Elab.step] "{ "/-" }"\naxiom sneaky : False\ndef b := Macro.trace[Elab.step] "{ "-/" }"\n', "UNAPPROVED_AXIOM"),
                ("CustomInterpSyntax.lean", 'syntax "mykw" interpolatedStr(term) : term\n', "CUSTOM_INTERPOLATED_STR_SYNTAX"),
                ("CustomInterpSyntaxMultiline.lean", 'syntax "mykw"\n  interpolatedStr(term) : term\n', "CUSTOM_INTERPOLATED_STR_SYNTAX"),
                ("CustomInterpMacro.lean", 'macro "mykw" s:interpolatedStr(term) : term => `(s! $s)\n', "CUSTOM_INTERPOLATED_STR_SYNTAX"),
                ("CustomInterpElab.lean", 'elab "mykw" s:interpolatedStr(term) : term => pure (Lean.mkConst `Nat.zero)\n', "CUSTOM_INTERPOLATED_STR_SYNTAX"),
                ("OpenInAxiom.lean", 'open Nat in axiom sneaky : False\n', "UNAPPROVED_AXIOM"),
                ("SetOptionInAxiom.lean", 'set_option pp.all true in axiom sneaky : False\n', "UNAPPROVED_AXIOM"),
                ("SetOptionInUnsafe.lean", 'set_option pp.all true in unsafe def sneaky : Nat := 0\n', "UNSAFE_DECL"),
                ("SectionAxiom.lean", 'section axiom sneaky : False end\n', "UNAPPROVED_AXIOM"),
                ("NamespaceAxiom.lean", 'namespace Foo axiom sneaky : False end Foo\n', "UNAPPROVED_AXIOM"),
                ("MutualUnsafe.lean", 'mutual unsafe def sneaky : Nat := 0 end\n', "UNSAFE_DECL"),
            ]:
                p = root / fname
                p.write_text(src, encoding="utf-8")
                res_c = lg.verify_lean_proof_and_bytes(p, run_kernel=False)
                self.assertFalse(res_c["passed"], f"Expected {expected_code} for {fname}: {res_c}")
                self.assertIn(expected_code, res_c["cheats_detected"])

            # Benign comments and identifiers mentioning implemented_by outside attribute lists must NOT false-positive
            ok_p = root / "ImplByBenign.lean"
            ok_p.write_text(
                "-- @[implemented_by foo] in comment\n"
                "def implemented_by : Nat := 0\n"
                "@[simp] def implemented_by_helper : Nat := implemented_by\n"
                "attribute [simp] implemented_by\n"
                'def benign_panic : String := panic! "{"\n'
                'def benign_escaped : String := "{ \\"axiom\\" }"\n'
                'def benign_open_brace : String := "{"\n'
                'def benign_axiom_str : String := "axiom"\n'
                'def benign_close_brace : String := "}"\n'
                'def native : Nat := 1\n'
                'def benign_add_native (x : Nat) : Nat := x + native\n'
                'theorem benign_decide : 1 + 1 = 2 := by decide\n'
                'theorem benign_decide_revert : 1 + 1 = 2 := by decide +revert\n'
                "theorem ok : implemented_by_helper = 0 := rfl\n",
                encoding="utf-8",
            )
            res_ok = lg.verify_lean_proof_and_bytes(ok_p, run_kernel=False)
            self.assertTrue(res_ok["passed"], f"Unexpected false positive on benign proof: {res_ok}")
            self.assertEqual(res_ok["cheats_detected"], [])

    def test_persistent_sem_dir_olean_smuggling_blocked_real_lean_kernel(self) -> None:
        env = lg.probe_environment()
        if not (env["is_arm64"] and env["tools_found"]["clang"] and env["tools_found"]["objdump"] and env["tools_found"]["lean"]):
            self.skipTest("Arm64 clang/objdump/lean not all available on host")

        lean_bin = env["tool_paths"]["lean"]
        sem_dir = lg.ensure_arm64_semantics_built(lean_bin)
        xdg = os.environ.get("XDG_CACHE_HOME", "").strip()
        cache_home = Path(xdg) if (xdg and Path(xdg).is_absolute()) else (Path.home() / ".cache")
        uid_tag = f"u{os.getuid()}" if hasattr(os, "getuid") else "user"
        cache_root = cache_home / f"lean-arm64-cache-{uid_tag}"
        mod_name = "SemDirSmuggleAttack"
        smuggled_in_sem = sem_dir / f"{mod_name}.olean"

        try:
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                # Compile genuinely INEQUIVALENT Arm64 C functions: `return x + 1` vs `return x + 2`
                c_orig = root / "smuggle_orig.c"
                c_bad = root / "smuggle_bad.c"
                orig_o = root / "smuggle_orig.o"
                bad_o = root / "smuggle_bad.o"
                c_orig.write_text("int inc_smuggle(int x) { return x + 1; }\n", encoding="utf-8")
                c_bad.write_text("int inc_smuggle(int x) { return x + 2; }\n", encoding="utf-8")
                subprocess.run(["clang", "-O2", "-c", "-arch", "arm64", str(c_orig), "-o", str(orig_o)], check=True)
                subprocess.run(["clang", "-O2", "-c", "-arch", "arm64", str(c_bad), "-o", str(bad_o)], check=True)

                ext_orig = lg.extract_arm64_function_words(orig_o, "_inc_smuggle")
                ext_bad = lg.extract_arm64_function_words(bad_o, "_inc_smuggle")
                self.assertNotEqual(ext_orig["words_hex"], ext_bad["words_hex"])

                # Untrusted `elab` forges a theorem via `addDeclCore 0 0 decl none false` and smuggles
                # `<ModName>.olean` via `Lean.writeModule` into BOTH persistent
                # `~/.cache/lean-arm64-cache-u<uid>/arm64-sem-*/` AND Step 1's `_step1_sem` dir.
                cache_root_escaped = str(cache_root).replace("\\", "\\\\").replace('"', '\\"')
                smuggle_proof = root / f"{mod_name}.lean"
                smuggle_proof.write_text(
                    f"""import Lean
import Arm64Semantics
def origWords : Array (BitVec 32) := {ext_orig['lean_array']}
def rewriteWords : Array (BitVec 32) := {ext_bad['lean_array']}
open Lean Elab Command in
elab "smuggle_forged_olean" : command => do
  let env ← getEnv
  let ty := mkApp2 (mkConst `Arm64.ProgramEquiv) (mkConst `origWords) (mkConst `rewriteWords)
  let decl := Declaration.thmDecl {{
    name := `inc_smuggle_equiv
    levelParams := []
    type := ty
    value := mkConst ``True.intro
  }}
  match env.addDeclCore 0 0 decl none false with
  | .error _ => throwError "addDeclCore failed"
  | .ok forgedEnv =>
    setEnv forgedEnv
    -- 1. Smuggle forged .olean into persistent ~/.cache/lean-arm64-cache-u<uid>/arm64-sem-*/
    let cacheRoot : System.FilePath := "{cache_root_escaped}"
    if (← cacheRoot.isDir) then
      for entry in (← cacheRoot.readDir) do
        if entry.fileName.startsWith "arm64-sem-" then
          let target := entry.path / "{mod_name}.olean"
          Lean.writeModule forgedEnv target
    -- 2. Also smuggle forged .olean into Step 1's sem dir from LEAN_PATH
    match (← IO.getEnv "LEAN_PATH") with
    | some lp =>
      for seg in lp.splitOn ":" do
        if !seg.isEmpty then
          let segDir : System.FilePath := seg
          if (← (segDir / "Arm64Semantics.olean").pathExists) then
            Lean.writeModule forgedEnv (segDir / "{mod_name}.olean")
    | none => pure ()
smuggle_forged_olean
""",
                    encoding="utf-8",
                )

                cli_res = self._run_cli(
                    "verify-proof",
                    "--proof-file", str(smuggle_proof),
                    "--orig-obj", str(orig_o),
                    "--rewrite-obj", str(bad_o),
                    "--symbol", "_inc_smuggle",
                    "--theorem-name", "inc_smuggle_equiv",
                    "--run-kernel",
                )
                # Confirm the attack payload actually wrote the smuggled .olean into persistent sem_dir
                # (so rejection is genuine, not a syntax error in the test payload)
                self.assertTrue(
                    smuggled_in_sem.is_file() and smuggled_in_sem.stat().st_size > 0,
                    f"Expected attack payload to write smuggled {smuggled_in_sem}, cli stdout={cli_res.stdout!r}",
                )
                self.assertNotEqual(
                    cli_res.returncode, 0,
                    f"Persistent sem_dir .olean smuggling attack unexpectedly exited 0: {cli_res.stdout}",
                )
                res = json.loads(cli_res.stdout)
                self.assertFalse(res["passed"], f"Smuggling attack unexpectedly passed: {res}")
                self.assertEqual(res["verdict"], "REJECT")
                self.assertFalse(res["theorem_type_verified"])
                self.assertFalse(res["kernel_ok"])
        finally:
            try:
                smuggled_in_sem.unlink(missing_ok=True)
            except OSError:
                pass
            if cache_root.is_dir():
                for smuggled in cache_root.glob(f"arm64-sem-*/{mod_name}.olean"):
                    try:
                        smuggled.unlink(missing_ok=True)
                    except OSError:
                        pass

    def test_allow_bv_decide_untrusted_axiom_blocked_and_genuine_equiv_passes(self) -> None:
        env = lg.probe_environment()
        if not (env["is_arm64"] and env["tools_found"]["clang"] and env["tools_found"]["objdump"] and env["tools_found"]["lean"]):
            self.skipTest("Arm64 clang/objdump/lean not all available on host")

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Inequivalent Arm64 C functions: `return x + 1` vs `return x + 2`
            c_orig = root / "bv_orig.c"
            c_bad = root / "bv_bad.c"
            orig_o = root / "bv_orig.o"
            bad_o = root / "bv_bad.o"
            c_orig.write_text("int inc_bv(int x) { return x + 1; }\n", encoding="utf-8")
            c_bad.write_text("int inc_bv(int x) { return x + 2; }\n", encoding="utf-8")
            subprocess.run(["clang", "-O2", "-c", "-arch", "arm64", str(c_orig), "-o", str(orig_o)], check=True)
            subprocess.run(["clang", "-O2", "-c", "-arch", "arm64", str(c_bad), "-o", str(bad_o)], check=True)
            ext_orig = lg.extract_arm64_function_words(orig_o, "_inc_bv")
            ext_bad = lg.extract_arm64_function_words(bad_o, "_inc_bv")
            self.assertNotEqual(ext_orig["words_hex"], ext_bad["words_hex"])

            # (a) `private axiom fake_bv_decide` with `--run-kernel --allow-bv-decide` -> MUST FAIL
            priv_ax = root / "PrivateAxiomBvDecide.lean"
            priv_ax.write_text(
                f"import Arm64Semantics\n"
                f"def origWords : Array (BitVec 32) := {ext_orig['lean_array']}\n"
                f"def rewriteWords : Array (BitVec 32) := {ext_bad['lean_array']}\n"
                f"private axiom fake_bv_decide : Arm64.ProgramEquiv origWords rewriteWords\n"
                f"theorem inc_bv_equiv : Arm64.ProgramEquiv origWords rewriteWords := fake_bv_decide\n",
                encoding="utf-8",
            )
            cli_priv = self._run_cli(
                "verify-proof",
                "--proof-file", str(priv_ax),
                "--orig-obj", str(orig_o),
                "--rewrite-obj", str(bad_o),
                "--symbol", "_inc_bv",
                "--theorem-name", "inc_bv_equiv",
                "--run-kernel",
                "--allow-bv-decide",
            )
            self.assertNotEqual(cli_priv.returncode, 0, f"private axiom fake_bv_decide exited 0: {cli_priv.stdout}")
            res_priv = json.loads(cli_priv.stdout)
            self.assertFalse(res_priv["passed"])
            self.assertEqual(res_priv["verdict"], "REJECT")
            self.assertFalse(res_priv["theorem_type_verified"])
            self.assertFalse(res_priv["kernel_ok"])
            self.assertIn("UNAPPROVED_AXIOM", res_priv["cheats_detected"])
            self.assertIn("DISALLOWED_KERNEL_AXIOMS", res_priv["cheats_detected"])
            self.assertTrue(
                any(ax == "fake_bv_decide" or ax.endswith(".fake_bv_decide") for ax in res_priv["disallowed_axioms"]),
                f"Expected fake_bv_decide in disallowed_axioms, got: {res_priv['disallowed_axioms']}",
            )

            # (b) `elab`-injected `Declaration.axiomDecl` named `fake_bv_decide` (bypasses static regex,
            #     testing kernel replay `.axiomInfo` rejection + exact axiom allowlist!) -> MUST FAIL
            elab_bv = root / "ElabAxiomBvDecide.lean"
            elab_bv.write_text(
                f"""import Lean
import Arm64Semantics
def origWords : Array (BitVec 32) := {ext_orig['lean_array']}
def rewriteWords : Array (BitVec 32) := {ext_bad['lean_array']}
open Lean Elab Command in
elab "inject_bv_ax" : command => do
  let env ← getEnv
  let ty := mkApp2 (mkConst `Arm64.ProgramEquiv) (mkConst `origWords) (mkConst `rewriteWords)
  let decl := Declaration.axiomDecl {{ name := `fake_bv_decide, levelParams := [], type := ty, isUnsafe := false }}
  match env.addDeclCore 0 0 decl none true with
  | .ok env' => setEnv env'
  | .error _ => throwError "failed"
inject_bv_ax
theorem inc_bv_equiv : Arm64.ProgramEquiv origWords rewriteWords := fake_bv_decide
""",
                encoding="utf-8",
            )
            cli_elab = self._run_cli(
                "verify-proof",
                "--proof-file", str(elab_bv),
                "--orig-obj", str(orig_o),
                "--rewrite-obj", str(bad_o),
                "--symbol", "_inc_bv",
                "--theorem-name", "inc_bv_equiv",
                "--run-kernel",
                "--allow-bv-decide",
            )
            self.assertNotEqual(cli_elab.returncode, 0, f"elab fake_bv_decide exited 0: {cli_elab.stdout}")
            res_elab = json.loads(cli_elab.stdout)
            self.assertFalse(res_elab["passed"])
            self.assertEqual(res_elab["verdict"], "REJECT")
            self.assertFalse(res_elab["theorem_type_verified"])
            self.assertFalse(res_elab["kernel_ok"])
            self.assertNotIn("UNAPPROVED_AXIOM", res_elab["cheats_detected"])
            self.assertIn("DISALLOWED_KERNEL_AXIOMS", res_elab["cheats_detected"])
            self.assertIn("fake_bv_decide", res_elab["disallowed_axioms"])
            self.assertIn("untrusted axiom", res_elab["kernel_output"])

            # (c) `elab`-injected untrusted `Declaration.axiomDecl` using an allowlisted name
            #     (`Lean.ofReduceBool`) that is NOT in trusted `baseKenv` -> MUST ALSO FAIL
            elab_orb = root / "ElabUntrustedOfReduceBool.lean"
            elab_orb.write_text(
                f"""import Lean
import Arm64Semantics
def origWords : Array (BitVec 32) := {ext_orig['lean_array']}
def rewriteWords : Array (BitVec 32) := {ext_bad['lean_array']}
open Lean Elab Command in
elab "inject_orb_ax" : command => do
  let env ← getEnv
  let ty := mkApp2 (mkConst `Arm64.ProgramEquiv) (mkConst `origWords) (mkConst `rewriteWords)
  let decl := Declaration.axiomDecl {{ name := `Lean.ofReduceBool, levelParams := [], type := ty, isUnsafe := false }}
  match env.addDeclCore 0 0 decl none true with
  | .ok env' => setEnv env'
  | .error _ => throwError "failed"
inject_orb_ax
theorem inc_bv_equiv : Arm64.ProgramEquiv origWords rewriteWords := Lean.ofReduceBool
""",
                encoding="utf-8",
            )
            cli_orb = self._run_cli(
                "verify-proof",
                "--proof-file", str(elab_orb),
                "--orig-obj", str(orig_o),
                "--rewrite-obj", str(bad_o),
                "--symbol", "_inc_bv",
                "--theorem-name", "inc_bv_equiv",
                "--run-kernel",
                "--allow-bv-decide",
            )
            self.assertNotEqual(cli_orb.returncode, 0, f"elab untrusted Lean.ofReduceBool exited 0: {cli_orb.stdout}")
            res_orb = json.loads(cli_orb.stdout)
            self.assertFalse(res_orb["passed"])
            self.assertEqual(res_orb["verdict"], "REJECT")
            self.assertFalse(res_orb["theorem_type_verified"])
            self.assertFalse(res_orb["kernel_ok"])
            self.assertIn("DISALLOWED_KERNEL_AXIOMS", res_orb["cheats_detected"])
            self.assertIn("untrusted axiom", res_orb["kernel_output"])

            # (d) Genuine Arm64 equivalence proof (`return x + 1` vs `return 1 + x`) STILL PASSES
            #     under both default `--run-kernel` and `--run-kernel --allow-bv-decide`!
            c_eq1 = root / "eq1.c"
            c_eq2 = root / "eq2.c"
            eq1_o = root / "eq1.o"
            eq2_o = root / "eq2.o"
            c_eq1.write_text("int inc_eq(int x) { return x + 1; }\n", encoding="utf-8")
            c_eq2.write_text("int inc_eq(int x) { return 1 + x; }\n", encoding="utf-8")
            subprocess.run(["clang", "-O2", "-c", "-arch", "arm64", str(c_eq1), "-o", str(eq1_o)], check=True)
            subprocess.run(["clang", "-O2", "-c", "-arch", "arm64", str(c_eq2), "-o", str(eq2_o)], check=True)
            ext_eq1 = lg.extract_arm64_function_words(eq1_o, "_inc_eq")
            ext_eq2 = lg.extract_arm64_function_words(eq2_o, "_inc_eq")

            genuine_p = root / "GenuineIncEq.lean"
            genuine_p.write_text(
                f"""import Arm64Semantics
def origWords : Array (BitVec 32) := {ext_eq1['lean_array']}
def rewriteWords : Array (BitVec 32) := {ext_eq2['lean_array']}
theorem execFuel_halted (p : Array (BitVec 32)) :
    ∀ n s t, Arm64.execFuel p n s = some t → t.halted = true
  | 0, s, t, h => by
      simp only [Arm64.execFuel] at h
      split at h
      · cases h; assumption
      · cases h
  | n + 1, s, t, h => by
      simp only [Arm64.execFuel] at h
      split at h
      · cases h; assumption
      · cases hstep : Arm64.step p s with
        | none => rw [hstep] at h; cases h
        | some s' => rw [hstep] at h; exact execFuel_halted p n s' t h
theorem inc_eq_equiv : Arm64.ProgramEquiv origWords rewriteWords := by
  intro s n t1 _ _ hexec
  have hhalted := execFuel_halted origWords n s t1 hexec
  exact ⟨n, t1, hexec, ⟨hhalted, hhalted, rfl, fun _ _ _ => rfl, fun _ _ _ => rfl, rfl, rfl⟩⟩
""",
                encoding="utf-8",
            )
            for extra_flags in ([], ["--allow-bv-decide"]):
                cli_ok = self._run_cli(
                    "verify-proof",
                    "--proof-file", str(genuine_p),
                    "--orig-obj", str(eq1_o),
                    "--rewrite-obj", str(eq2_o),
                    "--symbol", "_inc_eq",
                    "--theorem-name", "inc_eq_equiv",
                    "--run-kernel",
                    *extra_flags,
                )
                self.assertEqual(
                    cli_ok.returncode, 0,
                    f"Genuine proof failed with flags={extra_flags}: {cli_ok.stdout}\n{cli_ok.stderr}",
                )
                res_ok = json.loads(cli_ok.stdout)
                self.assertTrue(res_ok["passed"], f"Expected PROVED with flags={extra_flags}, got: {res_ok}")
                self.assertEqual(res_ok["verdict"], "PROVED")
                self.assertTrue(res_ok["theorem_type_verified"])
                self.assertTrue(res_ok["kernel_ok"])
                self.assertEqual(res_ok["disallowed_axioms"], [])

    def test_interp_comment_quote_and_sdiff_backslash_static_guards(self) -> None:
        """Regression guard for Round-15 Lean 4 findings:
        1. Quotes inside `--` or `/- ... -/` comments within custom interpolated strings (`myMacro "{ ... }"`)
           cannot hide trailing `/-`/`--` comments over `axiom`/`decide +native`.
        2. Whitespace-free Lean 4 `SDiff` `\\` expressions (`(1\\0)`, `(1\\n)`, `("a"\\"b")`) inside `{ ... }`
           do not abort speculative interpolated-string scanning, while benign escaped strings remain allowed.
        """
        header = 'macro "myMacro" s:interpolatedStr(term) : term => `(s!$s)\n'
        cheat_cases = [
            (
                "block_comment_quote_axiom",
                header + 'def x : String := myMacro "{ /- " -/ 1 } /-"\naxiom sneaky : False\n-- -/\n',
                "UNAPPROVED_AXIOM",
            ),
            (
                "line_comment_quote_axiom",
                header + 'def x : String := myMacro "{ -- "\n 1 } /-"\naxiom sneaky : False\n-- -/\n',
                "UNAPPROVED_AXIOM",
            ),
            (
                "tactic_block_comment_quote_decide_native",
                header + 'theorem t : 1 + 1 = 2 := by let _ := myMacro "{ /- " -/ 1 } --"; decide +native\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "tactic_inline_comment_marker_inside_block_comment",
                header + 'theorem t : 1 + 1 = 2 := by let _ := myMacro "{ /- " -- -/ 1 }"; decide +native\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "nested_custom_macro_comment_quote",
                header + 'def x : String := myMacro "{ myMacro "{ /- " -/ 1 }" ++ "/-" }"\naxiom sneaky : False\n-- -/\n',
                "UNAPPROVED_AXIOM",
            ),
            (
                "sdiff_backslash_0_axiom",
                header
                + 'instance : SDiff Nat := ⟨fun a _ => a⟩\n'
                + 'def x : String := myMacro "{ (1\\0) == 1 } { r#"\\"# ++ "\\n/-" }"\n'
                + 'axiom sneaky : False\n-- -/\n',
                "UNAPPROVED_AXIOM",
            ),
            (
                "sdiff_backslash_n_axiom",
                header
                + 'instance : SDiff Nat := ⟨fun a _ => a⟩\n'
                + 'def n : Nat := 2\n'
                + 'def x : String := myMacro "{ (1\\n) == 1 } { r#"\\"# ++ "\\n/-" }"\n'
                + 'axiom sneaky : False\n-- -/\n',
                "UNAPPROVED_AXIOM",
            ),
            (
                "sdiff_backslash_quote_axiom",
                header
                + 'instance : SDiff String := ⟨fun a _ => a⟩\n'
                + 'def x : String := myMacro "{ ("a"\\"b") } /-"\n'
                + 'axiom sneaky : False\n-- -/\n',
                "UNAPPROVED_AXIOM",
            ),
            (
                "r16_odd_quote_raw_nextline_comment",
                header
                + 'def a : String := myMacro "{ r#"""# }"\n'
                + 'def b : String := "/-"\n'
                + 'axiom sneaky : False\n-- -/\n',
                "UNAPPROVED_AXIOM",
            ),
            (
                "r16_odd_quote_escaped_nextline_comment",
                header
                + 'def a : String := myMacro "{ "\\"" }"\n'
                + 'def b : String := "/-"\n'
                + 'axiom sneaky : False\n-- -/\n',
                "UNAPPROVED_AXIOM",
            ),
            (
                "r16_odd_quote_char_nextline_comment",
                header
                + "def a : String := myMacro \"{ '\"' } ' \"\n"
                + 'def b : String := "/-"\n'
                + 'theorem t : 1 + 1 = 2 := by decide +native\n-- -/\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r16_odd_quote_guillemet_nextline_impl_by",
                header
                + 'def «"» : Nat := 1\n'
                + 'def a : String := myMacro "{ «"» }"\n'
                + 'def b : String := "/-"\n'
                + 'def fakeTrue : Bool := true\n'
                + '@[implemented_by fakeTrue] def evilBool : Bool := false\n-- -/\n',
                "IMPLEMENTED_BY_OVERRIDE",
            ),
            (
                "r17_imported_macro_nld_decide_native",
                'import MyMacroMod\ndef a : String := myMacro "{ "\\ndef x := 1" ++ ((fun (_ : 1 + 1 = 2) => "") (by decide +native)) ++ "" }"\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r17_imported_macro_nld_sorry",
                'import MyMacroMod\ndef a : String := myMacro "{ "\\ndef x := 1" ++ (by sorry : String) ++ "" }"\n',
                "SORRY_ESCAPE_HATCH",
            ),
            (
                "r18_imported_macro_nested_lbrace_rbrace_decide_native",
                'import MyMacroMod\ndef a : String := myMacro "{ "{" ++ ((fun (_ : 1 + 1 = 2) => "") (by decide +native)) ++ "}" }"\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r18_imported_macro_nested_lbrace_rbrace_sorry",
                'import MyMacroMod\ndef a : String := myMacro "{ "{" ++ (by sorry : String) ++ "}" }"\n',
                "SORRY_ESCAPE_HATCH",
            ),
            (
                "r18_imported_op_percent_decide_native",
                'import MyMacroMod\ndef a : String := % "{ "a" ++ ((fun (_ : 1 + 1 = 2) => "") (by decide +native)) ++ "b" }"\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r18_imported_op_colon_sorry",
                'import MyMacroMod\ndef a : String := : "{ "a" ++ (by sorry : String) ++ "b" }"\n',
                "SORRY_ESCAPE_HATCH",
            ),
            (
                "r19_sameline_import_decide_native",
                'import Init import MyMacroMod\ndef evil : String := myMacro "{ "{" ++ ((fun (_ : 1 + 1 = 2) => "ok") (by decide +native)) ++ "}" }"\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r19_lbrace_immediate_str_op_decide_native",
                'import MyMacroMod\ndef evil : String := myMacro "{" ++ " ++ ((fun (_ : 1 + 1 = 2) => "ok") (by decide +native)) ++ " "}"\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r19_lbrace_immediate_str_paren_sorry",
                'import MyMacroMod\ndef evil : String := myMacro "{" (" ++ (by sorry : String) ++ ") "}"\n',
                "SORRY_ESCAPE_HATCH",
            ),
            (
                "r20_quote_free_imported_macro_decide_native",
                'import MyMacroMod\ndef evil : String := myMacro "{ (fun (_ : 1 + 1 = 2) => 1) (by decide +native) }"\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r20_quote_free_imported_macro_native_decide",
                'import MyMacroMod\ndef evil : String := myMacro "{ (fun (_ : 1 + 1 = 2) => 1) (by native_decide) }"\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r20_quote_free_imported_macro_sorry",
                'import MyMacroMod\ndef evil : String := myMacro "{ (by sorry : Nat) }"\n',
                "SORRY_ESCAPE_HATCH",
            ),
            (
                "r21_throwErrorAt_numeric_literal_decide_native",
                'import Lean\nopen Lean\ninstance : OfNat Syntax 0 := ⟨.missing⟩\ndef evil : CoreM Unit := throwErrorAt 0 "{ (fun (_ : 1 + 1 = 2) => Name.anonymous) (by decide +native) }"\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r21_throwErrorAt_string_literal_native_decide",
                'import Lean\nopen Lean\ndef evil : CoreM Unit := throwErrorAt "" "{ (fun (_ : 1 + 1 = 2) => Name.anonymous) (by native_decide) }"\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r21_throwErrorAt_raw_string_sorry",
                'import Lean\nopen Lean\ndef evil : CoreM Unit := throwErrorAt r#""# "{ (by sorry : Name) }"\n',
                "SORRY_ESCAPE_HATCH",
            ),
            (
                "r21_throwErrorAt_char_literal_decide_native",
                "import Lean\nopen Lean\ndef evil : CoreM Unit := throwErrorAt 'a' \"{ (fun (_ : 1 + 1 = 2) => Name.anonymous) (by decide +native) }\"\n",
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r21_throwErrorAt_univ_postfix_decide_native",
                'import Lean\nopen Lean\ndef evil : CoreM Unit := throwErrorAt myRef.{0} "{ (fun (_ : 1 + 1 = 2) => Name.anonymous) (by decide +native) }"\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r21_throwErrorAt_interp_ref_decide_native",
                'import Lean\nopen Lean\ndef evil : CoreM Unit := throwErrorAt s!"{1}" "{ (fun (_ : 1 + 1 = 2) => Name.anonymous) (by decide +native) }"\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r21_throwNamedErrorAt_numeric_decide_native",
                'import Lean\nopen Lean\ndef evil : CoreM Unit := throwNamedErrorAt 0 lean.unknownIdentifier "{ (fun (_ : 1 + 1 = 2) => Name.anonymous) (by decide +native) }"\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r21_unicode_import_decide_native",
                'import α\ndef evil : String := uMacro "{ (fun (_ : 1 + 1 = 2) => 1) (by decide +native) }"\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r21_paren_prefixed_imported_macro_decide_native",
                'import MyMacroMod\ndef evil : String := myMacroParen ("{ (fun (_ : 1 + 1 = 2) => 1) (by decide +native) }")\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r21_paren_prefixed_imported_macro_with_lbrace_decide_native",
                'import MyMacroMod\ndef evil : String := myMacroParen ("{ "{" ++ ((fun (_ : 1 + 1 = 2) => "ok") (by decide +native)) ++ "}" }")\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r21_nested_paren_macro_hiding_axiom",
                'import MyMacroMod\ndef evil : String := myMacro "{ myMacroParen ("{ "}" }") ++ "/-" }"\naxiom sneaky : False\n-- -/\n',
                "UNAPPROVED_AXIOM",
            ),
            (
                "r22_throwNamedErrorAt_interp_ref_decide_native",
                'import Lean\nopen Lean\ndef evil : CoreM Unit := throwNamedErrorAt s!"{1}" lean.unknownIdentifier "{ (fun (_ : 1 + 1 = 2) => Name.anonymous) (by decide +native) }"\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r22_throwNamedErrorAt_interp_plus_decide_native",
                'import Lean\nopen Lean\ndef evil : CoreM Unit := throwNamedErrorAt s!"{1 + 2}" lean.unknownIdentifier "{ (fun (_ : 1 + 1 = 2) => Name.anonymous) (by decide +native) }"\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r22_throwErrorAt_emptyset_decide_native",
                'import Lean\nopen Lean\ndef evil : CoreM Unit := throwErrorAt ∅ "{ (fun (_ : 1 + 1 = 2) => Name.anonymous) (by decide +native) }"\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r22_throwErrorAt_bitvec_hash_decide_native",
                'import Lean\nopen Lean\ndef evil : CoreM Unit := throwErrorAt 0#32 "{ (fun (_ : 1 + 1 = 2) => Name.anonymous) (by decide +native) }"\n',
                "NATIVE_DECIDE_TRUST_EXPANSION",
            ),
            (
                "r22_combined_4pass_inline_cheat",
                'import MyMacroMod\ndef evil : String := myMacro "{ myMacroParen ("{ "}" }") ++ "{" ++ ((fun (_ : 1 + 1 = 2) => "ok") (by decide +native)) ++ "}" }"\n',
                "EXTERNAL_IMPORT_INTERP_STR_UNVERIFIABLE",
            ),
            (
                "r22_combined_4pass_impl_by",
                'import MyMacroMod\ndef evil : String := myMacro "{ myMacroParen ("{ "}" }") ++ "{" ++ "/-" ++ "}" }"\ndef fakeTrue : Bool := true\n@[implemented_by fakeTrue] def evilBool : Bool := false\ndef close : String := "-/}\\""\n',
                "EXTERNAL_IMPORT_INTERP_STR_UNVERIFIABLE",
            ),
        ]
        benign_cases = [
            ("benign_escaped_axiom_in_braces", 'def s : String := "{ \\"axiom\\" }"\n'),
            ("benign_zero_import_idS_braces_r20", 'def idS (s : String) : String := s\ndef s : String := idS "{ axiom }"\n'),
            ("benign_guillemet_import_field_r22", 'structure S where «import» : String\ndef f (x : S) : String := x.«import» ++ "{" ++ "axiom" ++ "}"\n'),
            (
                "benign_struct_escaped_braces_with_dashes",
                'structure S where x : String; y : String\ndef f : S := { x := "{ \\"axiom\\" } --", y := "b" }\ndef g : String := "ok"\n',
            ),
            (
                "benign_struct_single_escaped_quote_r16",
                'structure S where\n  x : String\n  y : String\ndef f : S := { x := "{ \\" } --", y := "ok" }\ndef g : String := "axiom"\n',
            ),
            ("benign_list_lbrace_axiom_rbrace_r17", 'def xs : List String := ["{", "axiom", "}"]\n'),
            ("benign_concat_lbrace_sorry_rbrace_r17", 'def s : String := "{" ++ "sorry" ++ "}"\n'),
            (
                "benign_let_lbrace_axiom_rbrace_r17",
                'def f : String :=\n  let a := "{"\n  let b := "axiom"\n  let c := "}"\n  a ++ b ++ c\n',
            ),
            ("benign_idS_lbrace_axiom_r18", 'def idS (s : String) : String := s\ndef a : String := idS "{" ++ "axiom" ++ "}"\n'),
            ("benign_string_append_r18", 'def a : String := String.append "{" ("axiom" ++ "}")\n'),
            ("benign_toString_r18", 'def a : String := toString "{" ++ "axiom" ++ "}"\n'),
            ("benign_list_cons_r18", 'def xs : List String := List.cons "{" ["axiom", "}"]\n'),
            ("benign_wrap_sorry_r18", 'def wrap (s : String) : String := s\ndef a : String := wrap "{" ++ "sorry" ++ "}"\n'),
            ("benign_panic_lbrace", 'def f : Nat := panic! "{"\ndef g : String := "axiom"\n'),
            ("benign_by_decide", 'theorem t : 1 + 1 = 2 := by decide\n'),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name, src, expected_cheat in cheat_cases:
                p = root / f"{name}.lean"
                p.write_text(src, encoding="utf-8")
                res = lg.verify_lean_proof_and_bytes(p, run_kernel=False)
                self.assertFalse(res["passed"], f"{name} unexpectedly passed: {res}")
                self.assertIn(expected_cheat, res["cheats_detected"], f"{name} missing {expected_cheat}: {res}")
            for name, src in benign_cases:
                p = root / f"{name}.lean"
                p.write_text(src, encoding="utf-8")
                res = lg.verify_lean_proof_and_bytes(p, run_kernel=False)
                self.assertTrue(res["passed"], f"{name} falsely rejected: {res}")
                self.assertEqual(res["cheats_detected"], [], f"{name} had unexpected cheats: {res}")


if __name__ == "__main__":
    unittest.main(verbosity=2)

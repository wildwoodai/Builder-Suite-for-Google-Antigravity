# Lean 4 Arm64 Equivalence Proofs & Security Invariants

Grounded in Tacit Research's **Optimizing beyond the compiler with kernel-checked equivalence proofs** ([Dec 4, 2026](https://tacitresearch.com/blog/proved-faster-machine-code/)) and Google DeepMind's Lean 4 Arm64 formalization / LNSym model.

---

## 1. The Fixed Equivalence Theorem (Zero Human Specification Required!)

Let $O$ be the original compiler-emitted machine code for a hot function, $R$ be the agent's rewritten Arm64 machine code, and $s \Downarrow_P t$ denote "starting in machine state $s$, program $P$ returns in state $t$."

For every eligible function, the agent proves one fixed statement checked from scratch by Lean 4's kernel:

$$\forall s.\;\; s \Downarrow_O t_1 \;\Longrightarrow\; \exists t_2.\;\; s \Downarrow_R t_2 \;\wedge\; t_1 \approx t_2$$

- **$s$** ranges over *every* machine state, including any surrounding calling context and any behavior of black-box functions it calls.
- **$\approx$** compares everything a caller can observe: return registers (`x0`–`x7` / `v0`–`v7`), callee-saved registers (`x19`–`x28`, `v8`–`v15`), stack pointer (`sp`), memory outside the function's own scratch stack frame, and the exact sequence/arguments of external calls. Scratch registers may differ freely.
- **Why this guarantees ZERO visual or output degradation:** Because equivalence is proved across **all possible inputs**, $R$ cannot subtly drop bits, alter rounding, skip edge cases, or corrupt caller state — mathematically impossible once Lean's kernel accepts the proof!
- **Compositionality:** Proving this statement independently for multiple hot functions composes automatically across the whole desktop executable as long as callers obey the AAPCS64 calling convention.

---

## 2. Two Proof Strategies

### Strategy A — Step-by-Step Simulation & Loop Invariants *(Functions with External Calls)*
Used for routines like ICU's `_UTF16LEFromUnicodeWithOffsets` or demuxer/parser loops that call out to helper functions:
1. Treat every external call (`bl`) as an opaque black box adhering to the Arm64 ABI; $R$ must make the **same calls, with the same arguments, in the same order**.
2. Pick **matching points** in $O$ and $R$: entry, every external call site, return, and every loop head.
3. State a **loop invariant** relating machine states at each loop head (e.g., *"register `x8` holds the exact pointer that $O$ reloads from `[sp, #8]` unless aliased, in which case we branch to the original fallback block"*).
4. Prove step-by-step between matching points a few instructions at a time — where both sides execute unchanged original instructions, library lemmas close state equality automatically!
5. **Fast-Path + Fallback Pattern:** Keep speculative/aliasing assumptions safe by checking a lightweight guard off the critical path (e.g., verifying a table or pointer wasn't overwritten) and branching into the original code block on the rare fallback path!

### Strategy B — Precondition / Postcondition Specification *(Leaf Functions / No External Calls)*
Used for pure compute, pixel conversion, checksum/CRC, DSP, or cryptographic routines:
1. Write a clean mathematical pre/postcondition describing what the function computes over registers & memory slices.
2. Prove **both** $O$ and $R$ satisfy that specification; transitivity immediately yields observational equivalence!
3. Because the specification is an *intermediate proof step* (not part of the final equivalence theorem), an erroneous spec can NEVER produce a false proof — it simply leaves the Lean proof unfinished.

---

## 3. Mandatory Acceptance & Hardware-Security Checks

Before a rewrite may be linked into a desktop binary, **all 5 automated gates** must pass via `engines/optimizer/lean_asm_gate.py`:
1. **Exact Object-Byte Extraction (`extract-obj`)**: Extracts the exact little-endian 32-bit Arm64 machine words and SHA-256 directly from compiled Mach-O/ELF `.o` files (`objdump -d --disassemble-symbols=<sym>`), rejecting unresolved relocations in the function range (`objdump -r`).
2. **Independent Lean 4 Kernel Audit Harness (`verify-proof --orig-obj ... --rewrite-obj ... --symbol ... --theorem-name ... --run-kernel`)**:
   - Strips all Lean comments before checking that non-comment Lean code binds the exact machine-code words (closing comment-only SHA-256 bypasses).
   - Generates an isolated `_AuditHarness.lean` that imports the bundled zero-dependency `engines/optimizer/lean_arm64/Arm64Semantics.lean` model (or an external `--lake-dir` LNSym project), embeds the exact `.o` machine words independently extracted by Python, and checks **both** that `<theorem-name>` literally has type `Arm64.ProgramEquiv _auditOrig _auditRewrite` **and** that `#print axioms <theorem-name>` contains ONLY Lean's standard core axioms (`propext`, `Classical.choice`, `Quot.sound`) — rejecting `sorryAx`, custom axioms, `native_decide`, `unsafe`, `@[implemented_by]`, and (by default) `Lean.ofReduceBool`.
3. **Hardware Security Protections (`check-security`)**:
   - **PAC (Pointer Authentication):** Preserves `paciasp`/`pacibsp` and `autiasp`/`retab` if present in the original.
   - **BTI (Branch Target Identification):** Preserves `bti` landing pads if present in the original.
   - **Signal-Handler Stack Safety:** Never stores below `sp` (`[sp, #-N]` without pre-index `!`) because async POSIX/macOS signal handlers run on the thread's stack below `sp`.
4. **Constant-Time Proof (`--constant-time`, for crypto / secret-handling code):** Never branches on secret data, never uses secret data to index memory, and never uses variable-time instructions (`udiv`/`sdiv`/`fdiv`).
5. **Paired 11-Run Control-Spread Timing (`ab-benchmark`)**: Must beat original by $> 2 \times \text{control\_spread}$ across 11 alternating A/B vs A/A control runs.

---

## 4. Exact Eligibility & Bundled ISA Boundaries (Be Honest Upfront!)

Functions that fit the **bundled zero-dependency `Arm64Semantics.lean`** model out-of-the-box today:
- Single-threaded, single leaf Arm64 functions with **zero unresolved relocations** in range
- Instruction subset modeled at exact 32-bit machine-word level: `ADD/ADDS/SUB/SUBS` (imm & reg), `MOVZ/MOVN/MOVK`, `AND/ORR/EOR/ANDS` (imm & reg), `UBFM` (`LSL`/`LSR`/`UBFX`), `CSEL/CSINC/CSINV/CSNEG`, `MUL/MADD/MSUB`, `CRC32B/H/W/X`, `FMOV` (`d↔x`), `PMULL` (`1q` 64×64→128 carry-less multiply), `B`/`B.cond`/`CBZ`/`CBNZ`/`TBZ`/`TBNZ`, basic `LDR`/`STR` (64/32/16/8-bit), `RET`/`RETAB`/`PACIASP`/`AUTIASP`/`BTI`/`NOP`
- For richer instruction sets (general NEON/ASIMD multi-lane SIMD, floating-point arithmetic, atomics, or multi-function call graphs with opaque `bl` calls), point `verify-proof --lake-dir <path>` at a full external Lean 4 / LNSym Arm64 project.

Functions that **DO NOT** fit (route back to **Builder Suite → 2. Optimizer** DuoDiscover RL loop + **3. Error Checker**):
- Speculative read-ahead past original buffer bounds (common in naive auto-vectorization)
- Indirect jump tables (`br`), direct `svc` syscalls, non-tail recursion, C++/ObjC exception unwinding through the function
- GPU shaders / Metal / VideoToolbox / Vulkan / Direct3D kernels
- Multi-threaded queues, lock-free atomics across threads, async I/O, AppKit/SwiftUI/WinUI event loops
- Cross-function inlining / whole-pipeline architecture refactors

# Native Binary Integration: macOS, Windows & Linux Build-Time Linking & x86-64 Fallbacks

*(Applies ONLY to compiled native executables and libraries — C, C++, Rust, Swift. Skip for pure Web/JS/TS/Python apps.)*

---

## 1. Why Desktop Apps Use Build-Time `.s` Substitution (Not Runtime Binary Patching)

In Tacit Research's Linux server setup, a small startup loader patches the executable's bytes in memory at launch. On **macOS desktop apps (Apple Silicon M1/M2/M3/M4/M5)**:
- **Hardened Runtime**, **Apple Code Signing (`codesign`)**, **App Notarization**, and **`W^X` memory protections** block runtime patching of signed executable code pages!
- **Desktop Solution (Tacit Footnote 5):** Substitute the Lean-verified Arm64 assembly directly **at build/link time** before `codesign`, so the resulting `.app` bundle or universal binary signs, notarizes, and ships with zero runtime loader overhead!

### Build-Time Integration Recipes

| Desktop Stack | Clean Build-Time Substitution Pattern |
|---|---|
| **C / C++ (Clang / CMake / Xcode)** | Mark the original function `__attribute__((weak))` or split into its own `.c`/`.cpp` TU; compile the Lean-verified `<fn>_opt_arm64.s` only when `ARCHS=arm64` / `CMAKE_SYSTEM_PROCESSOR MATCHES "arm64|aarch64"` and link it in place of the C object file! |
| **Swift / SwiftPM / Xcode (macOS App)** | Place the pure C/assembly hot kernel inside a small C target (e.g., `Sources/HotKernels/yuv_opt_arm64.s` guarded by `#if defined(__aarch64__)`), exposing its exact C ABI signature via `include/HotKernels.h` to Swift! |
| **Rust (Cargo / Tauri / Native)** | Compile the Lean-verified `.s` file via `cc::Build` inside `build.rs` gated by `#[cfg(all(target_arch = "aarch64", target_os = "macos"))]`, binding via `extern "C"` with identical signature! |
| **Universal macOS Binaries (`arm64` + `x86_64`)** | Link the Lean-verified `.s` into the `arm64` slice and keep the original C/Rust/Swift implementation (or LLVM-verified path) in the `x86_64` slice, then combine normally via `lipo -create` + `codesign`! |

### Post-Link Verification Checklist (macOS)
1. Disassemble the linked function from the **final compiled binary** using `otool -tV` / `llvm-objdump --disassemble-symbols=<sym>` and extract its exact bytes to confirm the linker/assembler did NOT silently rewrite instructions!
2. Run `lean_asm_gate.py verify-proof --proof-file <Proof.lean> --assembled-bin <extracted.bin> --run-kernel` against those **exact linked bytes**!
3. Run `codesign --verify --deep --strict <App.app>` + the app's full test suite + UI/visual verification via **Builder Suite → 3. Error Checker**.

---

## 2. Paired 11-Run Interleaved A/B + Control Timing Protocol (Tacit Footnote 9)

Desktop CPUs (especially Apple Silicon laptops with P-cores/E-cores and thermal scaling) can have noisy timing. Never trust a single run! Use `lean_asm_gate.py ab-benchmark`:
- Warms up both binaries once.
- Runs **11 alternating pairs** comparing `Original` vs `Rewrite` (A/B) AND **11 alternating pairs** comparing `Original` vs `Original` (A/A control).
- Computes `median_speedup = median(orig_i / rewrite_i)` and `control_spread = max(stdev(ctrl_a_i / ctrl_b_i), |median(ctrl_a_i / ctrl_b_i) - 1.0|)`.
- **Acceptance Rule:** Speedup counts ONLY if `(median_speedup - 1.0) > 2.0 × control_spread` on **inputs unseen during optimization**!

```bash
python3 "$HOME/.gemini/config/plugins/builder-suite/engines/optimizer/lean_asm_gate.py" ab-benchmark \
  --orig-cmd "./bench_orig --input heldout.bin" \
  --rewrite-cmd "./bench_opt --input heldout.bin" \
  --runs 11
```

---

## 3. Honest Guidance for Windows, Linux & Intel/AMD x86-64 Native Apps

Tacit Research's Lean 4 ISA model currently targets **Arm64** (covering Apple Silicon macOS, Linux `aarch64`, and Windows ARM64) and explicitly notes bringing the method to x86-64 as future work. When optimizing a native executable on **Windows or Linux x86-64**:
1. **Do NOT fabricate an unsound toy x86-64 semantics in Lean.**
2. Use the two sound alternatives available today:
   - **LLVM-IR Translation Validation (`Alive2` / `alive-tv`):** Optimize at the C/C++/Rust/LLVM-IR/intrinsics level (e.g., AVX2/AVX-512 vectorization, branchless bit tricks, strength reduction) and formally verify IR equivalence with `alive-tv`!
   - **Lean 4 `bv_decide` (Bit-Vector Equivalence):** For pure straight-line bit-manipulation, hashing, checksum, or fixed-width packing expressions, prove bit-vector equivalence in Lean 4 via `bv_decide` before lowering through Clang/LLVM, then gate with `ab-benchmark` + full app parity tests!
3. For broader architectural, GPU, I/O, or UI speedups on any OS, run the standard **Builder Suite → 2. Optimizer** DuoDiscover RL loop.

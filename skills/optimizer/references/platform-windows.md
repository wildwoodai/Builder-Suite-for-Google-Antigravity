---
name: optimizer-windows
description: >-
  Windows desktop optimization playbook for Builder Suite 2. Optimizer (WinUI 3,
  WPF, WinForms, Win32/C++/Rust, .NET, Windows Electron/Tauri, plus Direct3D/DX12
  for graphics & media apps) on Gemini 4 Neon exclusively. Enforces Phase 00A
  full codebase study + Phase 00B mandatory deep external research before
  benchmarkable discovery inside Builder Suite (open_builder_suite), lossless
  visual/output parity, zero Windows UI/DPI/file-lock regressions, and an opt-in
  verified assembly/low-level tier (Lean 4 ARM64 / Alive2 x86-64) for native
  executables.
---

# Windows Desktop RL Optimization (`optimizer` · Windows Playbook)

Specialized Windows desktop optimization playbook for Builder Suite **2. Optimizer** ([SKILL.md](../SKILL.md)), running **exclusively on Gemini 4 Neon** with `Model: "inherit"`.

> **Hard Guarantees:**
> 1. **Gemini 4 Neon Only** (`Model: "inherit"` across all subagents/teamwork roles).
> 2. **Mandatory Phase 00A/00B Deep Codebase Survey + Deep External Research FIRST:** Study the entire scoped Windows codebase, then conduct deep external research (`search_web` + Microsoft/DX12/.NET/LLVM docs & benchmarks) and run `dd_campaign.py record-research` BEFORE `record-discovery`.
> 3. **Lossless Visual & Output Quality by Default:** Never degrade rendered visual quality, frame accuracy, color/HDR output, DPI sharpness, or exported files without explicit user opt-in.
> 4. **Zero Windows App/UI Regressions:** High-DPI scaling (`100%/125%/150%/200%`), DispatcherQueue/STA responsiveness, modal z-order, Win32 file locking (`ERROR_SHARING_VIOLATION`), and surrounding features must work identically.
> 5. **Assembly / Low-Level Verification Tier is Explicitly Opt-In:** Never spend additional weekly tokens on assembly-level formal verification unless the user explicitly enables the add-on in Builder Suite or chat.

---

## 1. Shared Engine & Native Builder Suite Side Pane

All scripts & playbooks live inside Builder Suite (`OPT_DIR="$HOME/.gemini/config/plugins/builder-suite/engines/optimizer"`):
- Native MCP App (Primary UI): `open_builder_suite({ screen: "optimizer", subview: ... })`, `bs_update_progress`, & `opt_post_steering` (`builder-suite_suite`)
- Campaign CLI: `"$OPT_DIR/dd_campaign.py"` (pass `--platform windows`; run `schema record-research` and `schema record-discovery` for exact JSON templates)
- Assembly / Timing Gate: `"$OPT_DIR/lean_asm_gate.py"` (`probe-env`, `scan-asm`, `check-eligibility`, `check-security`, `verify-proof`, `ab-benchmark`)
- Playbooks: `discovery-and-budgeting.md`, `regression-parity-and-repair.md`, `roles-and-prompts.md`, `lean-arm64-equivalence.md`, `macos-desktop-integration.md`

---

## 2. Stage 1 (Phase 00A → 00B → 00C) — Full Codebase Study, Deep Research & Scope Selection *(NO BUDGET COMMITTED YET)*

1. **Phase 00A — Exhaustive Windows Codebase Survey (`bs_update_progress`):**
   - Call `bs_update_progress({ tool: "optimizer", kind: "discovering", title: "Phase 00A · Studying Windows Codebase…", step: "Mapping Windows subsystems, UI/startup/memory hot paths, dependencies, and external calls…", percent: 20 })`.
   - **`codebase`:** Cold/warm app launch (MSIX / Win32 / .NET AOT), UI responsiveness & frame pacing (`ms`/frame), file-open/save/query latency, native C++/Rust/C# hot paths, IPC/serialization overhead (and DXGI/D3D12/MediaFoundation FPS for graphics/media apps).
   - **`internal-resource`:** Working-set RAM spikes, CPU utilization & DispatcherQueue UI-thread blocking (PerfView / ETW / `wpr`), NTFS file I/O & handle contention (and DXGI VRAM / PIX GPU timings for GPU-heavy apps).
   - **`external-provider`:** Paid external AI/cloud API spend, Azure/AWS/GCS egress & DB reads, uncached polling/retries.
2. **Phase 00B — Mandatory Very Deep Windows Optimization Research (`record-research`):**
   - Call `bs_update_progress({ tool: "optimizer", kind: "discovering", title: "Phase 00B · Running Deep Windows Research…", step: "Researching .NET Dynamic PGO/NativeAOT, WinUI/WPF virtualization, SIMD, ETW/GPU, and SOTA lossless patterns…", percent: 55 })`.
   - Use `search_web` (and parallel read-only `research` subagents with `Model: "inherit"`) to deeply research the **exact Windows stack & bottlenecks** from Phase 00A: .NET Dynamic PGO / `Span<T>` / `Vector256`/`Vector512` / NativeAOT, MSVC/Clang-CL LTO/PGO, WinUI 3 / WPF layout virtualization, NTFS async overlapped I/O, and (for graphics/media apps) DXGI flip-model & D3D12 descriptor/heap pooling.
   - Persist `research_dossier.json` via `"$OPT_DIR/dd_campaign.py" record-research --campaign-dir "$CAMPAIGN_DIR" --platform windows --scope <entire-app|task-area> --codebase-survey @survey.json --research-findings @findings.json --rejected-ideas @rejected.json`.
3. **Fast Low-Level / Assembly Tier Probe *(Defer Heavy Disassembly Until User Opts In!)*:**
   - Run ONLY `lean_asm_gate.py probe-env` to detect **Windows ARM64 (Snapdragon X / ARM64EC)** vs. **Windows x86-64 (Intel/AMD)** (and use 1-command `lean_asm_gate.py scan-asm` only if an ARM64 `.s` file already exists):
     - **Windows ARM64:** Full **Lean 4 Arm64 kernel-checked observational equivalence** + Clang-CL/MSVC build-time `.s` substitution.
     - **Windows x86-64:** Route to **LLVM-IR / Clang-CL + Alive2 (`alive-tv`) translation validation + Lean 4 `bv_decide`** on pure straight-line/AVX2/bit-manipulation kernels.
   - Run `"$OPT_DIR/dd_campaign.py" record-discovery --campaign-dir "$CAMPAIGN_DIR" --platform windows --items @items.json --options @options.json --assembly-addon '<JSON>'` (linking every item's `research_refs` & `researched_mechanisms`).
4. **Open Builder Suite (`subview: "targets"`):**
   - Call `open_builder_suite({ screen: "optimizer", subview: "targets", campaignDir: "$CAMPAIGN_DIR" })`.
   - **Do NOT ask for budget or RL launch confirmation yet!** Wait for the user to inspect the Research Dossier + Targets and click **`Run Baselines & Forecast ROI →`**.

---

## 3. Stage 2 & 3 (Phase 0, 0.5 & 0.75) — Baselines, Per-Project ROI Forecast & Budget Confirmation

1. **Run Untouched $x_0$ Baselines ONLY on User-Selected Options *(With Live `"Running"` Status in Side Pane!)*:**
   - Immediately call `dd_campaign.py baseline-progress --campaign-dir "$CAMPAIGN_DIR" --status running ...` and refresh `open_builder_suite({ screen: "optimizer", subview: "roi", campaignDir: "$CAMPAIGN_DIR" })` as targets complete so the Side Pane shows **`Running Untouched 4× Clean-Room Baselines…`** live.
   - **Unit & Integration Tests ($C_{\text{unit}}$):** `dotnet test` / `ctest` / `cargo test` / MSBuild test suite.
   - **Surrounding Windows Features ($I_{\text{func}}$):** File open/save/export without `ERROR_SHARING_VIOLATION` lock leaks, MSIX packaging/registry/AppData persistence, shortcuts, tray/menu actions.
   - **Windows UI & Visual Parity ($I_{\text{UI}}$):** FlaUI UIA3 automated UI flows + multi-DPI (`100%/150%`) layout checks + modal z-order & focus restoration (plus Error Checker's opt-in temporal glitch checks for graphics/media apps).
   - **Lossless Output Quality ($I_{\text{qual}}$):** Bit-exact rendered frame/output hashes or strict lossless visual/audio/data parity.
   - **Statistical Repeat Count:** Run **≥ 4 baseline repeats** for `< 30s` evals (or ≥ 2 for slow suites) so `df ≥ 3` avoids `15.95×` noise-floor blowup.
2. **Publish Per-Project Measured ROI Comparison Table & Modest vs. Ambitious Goals (Screen 2):**
   - Run `dd_campaign.py set-goals --project-forecasts '<JSON>' ...` and call `open_builder_suite({ screen: "optimizer", subview: "roi", campaignDir: "$CAMPAIGN_DIR" })` populating **ROI & Goals** with the side-by-side **Measured Baselines & Expected Lossless ROI Table** (explicitly flagging low-ROI targets to skip with a cumulative footer!), calibrated **Modest Goal** / **Ambitious Goal** cards (auto-setting recommended hours & Neon workers), and the **Plain-English 3-Card Assembly-Level Optimization Explainer** (OFF by default).
3. **Confirm Budget & Launch RL Optimization (Screen 2 + Optional Screen 3 — ONLY After Reviewing Baselines & ROI):**
   - On Screen 2, the user reviews the ROI table, picks Modest or Ambitious (auto-configuring budget/workers!), and clicks **`Confirm Budget & Launch RL Optimization`** — saving `user_selection.json` AND automatically messaging this thread via `app.sendMessage()`! Users can optionally open **Screen 3 (`3. Budget Tuning`)** to fine-tune individual `0.25h` budgets, `1–8` Neon workers, or Hard Caps. Only after confirmation freeze `contract.json` via `dd_campaign.py init` and launch RL search (falling back to Mode B Self-Hosted Fleet if `TypeName="teamwork"` is not registered).

---

## 4. Phase 1–4 — DuoDiscover RL Loop, Repair Loop & Opt-In Assembly Tier

1. **Standard DuoDiscover + Teamwork RL Search (Phases 1–3):**
   - Execute full [core protocol](../SKILL.md) (co-discovered yardsticks, Eq. 1 fidelity testing, L1–L4 escalation, Keep-Gains-Fix-Regressions repair loop, live benchmark updates + `document-win` cards in Builder Suite).
2. **Opt-In Assembly / Low-Level Verification Pass *(Native compiled executables ONLY, if user explicitly enabled `assembly_addon` and approved extra tokens!)*:**
   - Read [lean-arm64-equivalence.md](./lean-arm64-equivalence.md) and [macos-desktop-integration.md](./macos-desktop-integration.md) (§3 Windows/x86-64).
   - **On Windows ARM64:** Rewrite eligible pure-CPU Arm64 function → prove Lean 4 kernel equivalence → run `lean_asm_gate.py check-security` & `verify-proof --run-kernel` → build-time `.s` link (preserving Authenticode signing) → confirm speedup via `lean_asm_gate.py ab-benchmark --runs 11` (`gain > 2 × control_spread`).
   - **On Windows x86-64:** Optimize hot pure-CPU C/C++/Rust/AVX2 kernel → formally verify equivalence via **`alive-tv` (LLVM-IR Alive2)** and/or **Lean 4 `bv_decide`** → confirm speedup via `lean_asm_gate.py ab-benchmark --runs 11` (`gain > 2 × control_spread`).
3. **Phase 4 Victory Auditor Gate:**
   - Re-run tests, benchmarks ($\ge 2\text{–}3\times$ for Student-$t$ LCB), surrounding Windows features, FlaUI/DPI UI parity, lossless output-quality checks, and `dd_campaign.py victory-check` before publishing.

---
name: teamwork-rl-optimize-windows
description: >-
  RL-grounded autonomous optimization for Windows desktop apps (WinUI 3, WPF,
  WinForms, Win32/C++/Rust, Direct3D/DX12/MediaFoundation, Windows
  Electron/Tauri) on Gemini 4 Neon exclusively. Opens the native Antigravity
  MCP App (open_rl_manager) in Midnight Navy Frosted Glassmorphism UI directly
  in the Side Pane with two-way thread messaging for benchmarkable discovery,
  tiered Option A/B/C Ultra 5x/20x cost estimates, Phase 0.5 Modest vs.
  Ambitious goals, lossless visual/output parity, zero Windows UI/DPI/file-lock
  regressions, and an OPT-IN verified assembly/low-level tier (Lean 4 on
  Windows ARM64; Alive2 LLVM-IR + Lean bv_decide on x86-64 — always asking
  before spending extra tokens). Don't use for macOS, iOS, web, or backend-only
  apps (use the matching sibling skill).
---

# Windows Desktop RL Optimization (`teamwork-rl-optimize-windows`)

Specialized Windows desktop optimization workflow built on the core DuoDiscover + Teamwork RL engine in [teamwork-rl-optimize](../teamwork-rl-optimize/SKILL.md) (running **exclusively on Gemini 4 Neon** with `Model: "inherit"`).

> **Hard Guarantees:**
> 1. **Gemini 4 Neon Only** (`Model: "inherit"` across all subagents/teamwork roles).
> 2. **Lossless Visual & Output Quality by Default:** Never degrade rendered visual quality, frame accuracy, color/HDR output, DPI sharpness, or exported files without explicit user opt-in.
> 3. **Zero Windows App/UI Regressions:** High-DPI scaling (`100%/125%/150%/200%`), DispatcherQueue/STA responsiveness, modal z-order, Win32 file locking (`ERROR_SHARING_VIOLATION`), and surrounding features must work identically.
> 4. **Assembly / Low-Level Verification Tier is Explicitly Opt-In:** Never spend additional weekly tokens on assembly-level formal verification unless the user explicitly enables the add-on in the Project Manager or chat.

---

## 1. Shared Engine & Native Antigravity MCP App

All scripts & playbooks live in the sibling core directory (`CORE=~/.gemini/config/plugins/teamwork-rl-optimize/skills/teamwork-rl-optimize`):
- Native MCP App (Primary UI): `open_rl_manager`, `rlpm_update_progress` & `rlpm_post_steering` (`teamwork-rl-optimize_rlpm` — Wildwood Design System UI directly inside Antigravity's Side Pane with live progress streaming and two-way `app.sendMessage()` thread interaction)
- Campaign CLI: `"$CORE/scripts/dd_campaign.py"` (pass `--platform windows`; run `schema` for exact JSON templates)
- Browser Fallback (only outside MCP host): `"$CORE/scripts/pm_server.py"`
- Assembly / Timing Gate: `"$CORE/scripts/lean_asm_gate.py"` (`probe-env`, `scan-asm`, `check-eligibility`, `check-security`, `verify-proof`, `ab-benchmark`)
- Playbooks: `"$CORE/references/{discovery-and-budgeting,regression-parity-and-repair,roles-and-prompts,lean-arm64-equivalence,macos-desktop-integration}.md"`

---

## 2. Stage 1 (Phase 00) — Windows Discovery & Scope Selection *(NO BUDGET COMMITTED YET)*

1. **Stream Live Progress (`rlpm_update_progress`) & Profile/Audit the Windows App Across 3 Lenses (Benchmarkable Only!):**
   - Call `rlpm_update_progress({ "kind": "discovering", "step": "Scanning Windows hot paths, DX12/ETW bottlenecks, and local toolchain…", "percent": 35, "etaText": "About 30–60 seconds remaining" })` as you scan so the user sees immediate live progress inside the Side Pane!
   - **`codebase`:** Sustained DXGI/D3D12/MediaFoundation FPS & frame-pacing (`ms`/frame), file-open-to-ready latency, cold/warm app launch (MSIX / Win32 / .NET AOT), native C++/Rust/C# hot paths, IPC/serialization overhead.
   - **`internal-resource`:** Working-set RAM & DXGI VRAM spikes, GPU pass timings (PIX for Windows / ETW / `wpr`), CPU utilization & DispatcherQueue UI-thread blocking (PerfView), NTFS file I/O & handle contention.
   - **`external-provider`:** Paid external AI/cloud API spend, Azure/AWS/GCS egress & DB reads, uncached polling/retries.
2. **Fast Low-Level / Assembly Tier Probe *(Defer Heavy Disassembly Until User Opts In!)*:**
   - Run ONLY `lean_asm_gate.py probe-env` to detect **Windows ARM64 (Snapdragon X / ARM64EC)** vs. **Windows x86-64 (Intel/AMD)** (and use 1-command `lean_asm_gate.py scan-asm` only if an ARM64 `.s` file already exists — never burn multiple Stage 1 turns compiling `.s` files before opt-in!):
     - **Windows ARM64:** Full **Lean 4 Arm64 kernel-checked observational equivalence** + Clang-CL/MSVC build-time `.s` substitution (pass `"toolchain_ready": false` and `"prerequisites_missing"` in `--assembly-addon` if `ready_for_lean_arm64: false`).
     - **Windows x86-64:** Do **NOT** invent an unsound toy x86-64 ISA model in Lean! Route to **LLVM-IR / Clang-CL + Alive2 (`alive-tv`) translation validation + Lean 4 `bv_decide`** on pure straight-line/AVX2/bit-manipulation kernels (passing any missing `alive-tv`/`lean` in `"prerequisites_missing"`).
   - Pass candidate hot functions via `--assembly-addon '<JSON>'` to `dd_campaign.py record-discovery --platform windows` (auto-adds repo-local `--campaign-dir` to `.git/info/exclude`, or use a scratch dir).
3. **Open the Native Antigravity MCP App in Side Pane (Screen 1 — Pick Options to Benchmark):**
   - Call `open_rl_manager({ "campaignDir": "$CAMPAIGN_DIR", "screen": "projects" })` (fallback to `pm_server.py` only if MCP Apps are unavailable).
   - **Do NOT ask for budget or RL launch confirmation yet!** In Screen 1, budget sliders stay hidden; the user simply checks which options they want benchmarked (or selects Option A/B/C / **Select All**) and clicks **`Run Baselines & Forecast ROI →`**, saving `benchmark_scope.json` AND automatically messaging this thread via `app.sendMessage()`!

---

## 3. Stage 2 & 3 (Phase 0, 0.5 & 0.75) — Baselines, Per-Project ROI Forecast & Budget Confirmation

1. **Run Untouched $x_0$ Baselines ONLY on User-Selected Options *(With Live `"Running"` Status in Side Pane!)*:**
   - Immediately call `dd_campaign.py baseline-progress --campaign-dir "$CAMPAIGN_DIR" --status running ...` and refresh `open_rl_manager({ "campaignDir": "$CAMPAIGN_DIR", "screen": "roi" })` as targets complete so the Side Pane shows **`Running Untouched 4× Clean-Room Baselines…`** live.
   - **Unit & Integration Tests ($C_{\text{unit}}$):** `dotnet test` / `ctest` / `cargo test` / MSBuild test suite.
   - **Surrounding Windows Features ($I_{\text{func}}$):** File open/save/export without `ERROR_SHARING_VIOLATION` lock leaks, MSIX packaging/registry/AppData persistence, shortcuts, tray/menu actions.
   - **Windows UI & Visual Parity ($I_{\text{UI}}$):** FlaUI UIA3 automated UI flows + multi-DPI (`100%/150%`) layout checks + modal z-order & focus restoration + `real-world-qa` visual/temporal glitch checks where applicable.
   - **Lossless Output Quality ($I_{\text{qual}}$):** Bit-exact rendered frame/output hashes or strict lossless visual/audio/data parity.
   - **Statistical Repeat Count:** Run **≥ 4 baseline repeats** for `< 30s` evals (or ≥ 2 for slow suites) so `df ≥ 3` avoids `15.95×` noise-floor blowup.
2. **Publish Per-Project Measured ROI Comparison Table & Modest vs. Ambitious Goals (Screen 2):**
   - Run `dd_campaign.py set-goals --project-forecasts '<JSON>' ...` and call `open_rl_manager({ "campaignDir": "$CAMPAIGN_DIR", "screen": "roi", "note": "Measured baselines and lossless ROI forecasts are ready." })` populating **Screen 2 (`2. ROI & Goals`)** with the side-by-side **Measured Baselines & Expected Lossless ROI Table** (explicitly flagging low-ROI targets to skip with a cumulative footer!), calibrated **Modest Goal** / **Ambitious Goal** cards (auto-setting recommended hours & Neon workers), and the **Plain-English 3-Card Assembly-Level Optimization Explainer** (OFF by default).
3. **Confirm Budget & Launch RL Optimization (Screen 2 + Optional Screen 3 — ONLY After Reviewing Baselines & ROI):**
   - On Screen 2, the user reviews the ROI table, picks Modest or Ambitious (auto-configuring budget/workers!), and clicks **`Confirm Budget & Launch RL Optimization`** — saving `user_selection.json` AND automatically messaging this thread via `app.sendMessage()`! Users can optionally open **Screen 3 (`3. Budget Tuning`)** to fine-tune individual `0.25h` budgets, `1–8` Neon workers, or Hard Caps. Only after confirmation freeze `contract.json` via `dd_campaign.py init` and launch RL search (falling back to Mode B Self-Hosted Fleet if `TypeName="teamwork"` is not registered).

---

## 4. Phase 1–4 — DuoDiscover RL Loop, Repair Loop & Opt-In Assembly Tier

1. **Standard DuoDiscover + Teamwork RL Search (Phases 1–3):**
   - Execute full [core protocol](../teamwork-rl-optimize/SKILL.md) (co-discovered yardsticks, Eq. 1 fidelity testing, L1–L4 escalation, Keep-Gains-Fix-Regressions repair loop, live benchmark updates + `document-win` cards in the Visual Project Manager).
2. **Opt-In Assembly / Low-Level Verification Pass *(ONLY if user explicitly enabled `assembly_addon` and approved extra tokens!)*:**
   - Read [lean-arm64-equivalence.md](../teamwork-rl-optimize/references/lean-arm64-equivalence.md) and [macos-desktop-integration.md](../teamwork-rl-optimize/references/macos-desktop-integration.md) (§3 Windows/x86-64).
   - **On Windows ARM64:** Rewrite eligible pure-CPU Arm64 function → prove Lean 4 kernel equivalence → run `lean_asm_gate.py check-security` & `verify-proof --run-kernel` → build-time `.s` link (preserving Authenticode signing) → confirm speedup via `lean_asm_gate.py ab-benchmark --runs 11` (`gain > 2 × control_spread`).
   - **On Windows x86-64:** Optimize hot pure-CPU C/C++/Rust/AVX2 kernel → formally verify equivalence via **`alive-tv` (LLVM-IR Alive2)** and/or **Lean 4 `bv_decide`** → confirm speedup via `lean_asm_gate.py ab-benchmark --runs 11` (`gain > 2 × control_spread`).
3. **Phase 4 Victory Auditor Gate:**
   - Re-run tests, benchmarks ($\ge 2\text{–}3\times$ for Student-$t$ LCB), surrounding Windows features, FlaUI/DPI UI parity, lossless output-quality checks, and `dd_campaign.py victory-check` before publishing.

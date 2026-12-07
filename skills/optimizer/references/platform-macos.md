---
name: teamwork-rl-optimize-macos
description: >-
  RL-grounded autonomous optimization for macOS desktop apps (AppKit, SwiftUI
  macOS, Mac Catalyst, Metal, VideoToolbox, native C/C++/Rust/Swift, macOS
  Electron/Tauri) on Gemini 4 Neon exclusively. Opens the native Antigravity
  MCP App (open_rl_manager) in Midnight Navy Frosted Glassmorphism UI directly
  in the Side Pane with two-way thread messaging for benchmarkable discovery,
  tiered Option A/B/C Ultra 5x/20x cost estimates, Phase 0.5 Modest vs.
  Ambitious goals, lossless visual/output parity, zero macOS UI/menu/window
  regressions, and an OPT-IN Lean 4 kernel-checked Arm64 assembly tier (always
  asking before spending extra tokens). Don't use for Windows, iOS, web, or
  backend-only apps (use the matching sibling skill).
---

# macOS Desktop RL Optimization (`teamwork-rl-optimize-macos`)

Specialized macOS desktop optimization workflow built on the core DuoDiscover + Teamwork RL engine in [teamwork-rl-optimize](../teamwork-rl-optimize/SKILL.md) (running **exclusively on Gemini 4 Neon** with `Model: "inherit"`).

> **Hard Guarantees:**
> 1. **Gemini 4 Neon Only** (`Model: "inherit"` across all subagents/teamwork roles).
> 2. **Lossless Visual & Output Quality by Default:** Never drop frames, downscale resolution/Retina backing scale, disable HDR/EDR/color-space fidelity, or degrade exported media without explicit user opt-in.
> 3. **Zero macOS App/UI Regressions:** Menus, `Cmd` shortcuts, multi-window `NSDocument` lifecycles, sheets, resize/fullscreen transitions, and surrounding features must work identically.
> 4. **Assembly Tier is Explicitly Opt-In:** Never spend additional weekly tokens on Lean 4 Arm64 assembly proofs unless the user explicitly enables the add-on in the Project Manager or chat.

---

## 1. Shared Engine & Native Antigravity MCP App

All scripts & playbooks live in the sibling core directory (`CORE=~/.gemini/config/plugins/teamwork-rl-optimize/skills/teamwork-rl-optimize`):
- Native MCP App (Primary UI): `open_rl_manager`, `rlpm_update_progress` & `rlpm_post_steering` (`teamwork-rl-optimize_rlpm` — Wildwood Design System UI directly inside Antigravity's Side Pane with live progress streaming and two-way `app.sendMessage()` thread interaction)
- Campaign CLI: `"$CORE/scripts/dd_campaign.py"` (pass `--platform macos`; run `schema` for exact JSON templates)
- Browser Fallback (only outside MCP host): `"$CORE/scripts/pm_server.py"`
- Lean 4 Assembly Gate: `"$CORE/scripts/lean_asm_gate.py"` (`probe-env`, `scan-asm`, `check-eligibility`, `check-security`, `verify-proof`, `ab-benchmark`)
- Playbooks: `"$CORE/references/{discovery-and-budgeting,regression-parity-and-repair,roles-and-prompts,lean-arm64-equivalence,macos-desktop-integration}.md"`

---

## 2. Stage 1 (Phase 00) — macOS Discovery & Scope Selection *(NO BUDGET COMMITTED YET)*

1. **Stream Live Progress (`rlpm_update_progress`) & Profile/Audit the macOS App Across 3 Lenses (Benchmarkable Only!):**
   - Call `rlpm_update_progress({ "kind": "discovering", "step": "Scanning macOS hot paths, Metal/VideoToolbox pipelines, and local toolchain…", "percent": 35, "etaText": "About 30–60 seconds remaining" })` as you scan so the user sees immediate live progress inside the Side Pane!
   - **`codebase`:** Sustained video/canvas/Metal FPS & 1% low pacing (`CVDisplayLink` / `CAMetalDisplayLink`), file-open-to-playback-ready latency (`ms`), cold/warm launch time (`os_signpost`), codec/demuxer/parser throughput, Swift/C++/Rust hot paths.
   - **`internal-resource`:** Unified Memory / VRAM spikes (`vmmap` / `footprint`), Metal GPU pass time & shader stalls (Instruments `xctrace` / Metal System Trace), CPU/thermal/wattage draw (`powermetrics` / `sample`), disk read amplification, thread/MainActor lock contention.
   - **`external-provider`:** Paid external AI/transcription/cloud API spend, redundant iCloud/S3/GCS transfers, uncached network calls, polling loops.
2. **Fast Pure-CPU Arm64 Assembly Probe *(Defer Heavy `-O3 -S` Compilation Until User Opts In!)*:**
   - Run ONLY `lean_asm_gate.py probe-env` plus fast source/profile candidate listing (do **NOT** spend multiple turns manually compiling `-O3 -S` and slicing mangled symbols in Stage 1 while Assembly is OFF by default! If a `.s` file already exists, run 1-command `lean_asm_gate.py scan-asm --asm-file <FILE> --demangle`).
   - **Structured Toolchain Status:** Pass `"toolchain_ready": false`, `"prerequisites_missing": ["lean", "lake"]`, and `"install_hint"` in `--assembly-addon` whenever `probe-env` reports `ready_for_lean_arm64: false`, so the Project Manager renders a crisp amber prerequisite banner before the user ever opts in.
   - Pass candidates via `--assembly-addon '<JSON>'` into `dd_campaign.py record-discovery --platform macos` (auto-adds repo-local `--campaign-dir` to `.git/info/exclude`, or use a scratch dir).
3. **Open the Native Antigravity MCP App in Side Pane (Screen 1 — Pick Options to Benchmark):**
   - Call `open_rl_manager({ "campaignDir": "$CAMPAIGN_DIR", "screen": "projects" })` (fallback to `pm_server.py` only if MCP Apps are unavailable).
   - **Do NOT ask the user to confirm a time budget or launch RL optimization yet!** In Screen 1, budget sliders and quota commitments stay hidden; the user simply checks which options they want benchmarked (or selects Option A/B/C / **Select All**) and clicks **`Run Baselines & Forecast ROI →`**, which saves `benchmark_scope.json` AND automatically messages this thread via `app.sendMessage()`! (If 0 checkboxes are checked, clicking the button surfaces an amber Blocker Alert Bar with a one-click **`Jump to Targets →`** link!)

---

## 3. Stage 2 & 3 (Phase 0, 0.5 & 0.75) — Baselines, Per-Project ROI Forecast & Budget Confirmation

1. **Run Untouched $x_0$ Baselines ONLY on User-Selected Options *(With Live `"Running"` Status in Side Pane!)*:**
   - **Live Side-Pane Status:** Immediately call `dd_campaign.py baseline-progress --campaign-dir "$CAMPAIGN_DIR" --status running --completed 0 --total <N> --current-project <id> --message "..."` and call `open_rl_manager({ "campaignDir": "$CAMPAIGN_DIR", "screen": "roi" })` as targets complete so the Side Pane shows **`Running Untouched 4× Clean-Room Baselines…`** live!
   - **Unit & Integration Tests ($C_{\text{unit}}$):** `swift test` / `xcodebuild test` / `cargo test` / `ctest`.
   - **Surrounding macOS Features ($I_{\text{func}}$):** File open/save/export, `NSDocument` multi-window, undo/redo, preferences, sandbox bookmarks, CLI/IPC helpers.
   - **macOS UI & Visual Parity ($I_{\text{UI}}$):** macOS XCUITest + menu/Cmd-shortcut/sheet/resize checks + **`real-world-qa`** 30–60 fps continuous temporal glitch audit (zero black flashes, zero quadrant/scissor blackouts, zero HDR↔SDR tone snaps, zero broken hover/drag/scrub states!).
   - **Lossless Output Quality ($I_{\text{qual}}$):** Bit-exact rendered frame SHA-256 hashes (or lossless PSNR/SSIM + exact color-space/HDR metadata) & exported artifact checksums.
   - **Signing Integrity:** Verify `codesign --verify --deep --strict` on the baseline app bundle.
   - **Statistical Repeat Count:** Run **≥ 4 baseline repeats** when an eval finishes in `< 30s` (or ≥ 2 for slow multi-minute suites) so `df ≥ 3` avoids `15.95×` noise-floor inflation.
2. **Publish Per-Project Measured ROI Comparison Table & Modest vs. Ambitious Goals (Screen 2):**
   - Run `dd_campaign.py set-goals --project-forecasts '<JSON>' ...` and call `open_rl_manager({ "campaignDir": "$CAMPAIGN_DIR", "screen": "roi", "note": "Measured baselines and lossless ROI forecasts are ready." })` populating **Screen 2 (`2. ROI & Goals`)** with the side-by-side **Measured Baselines & Expected Lossless ROI Table** (explicitly marking already-saturated items as `Low ROI · Skip` with a cumulative footer!), calibrated **Modest Goal** / **Ambitious Goal** cards (clicking either auto-sets recommended hours & Neon workers), and the **Plain-English 3-Card Assembly-Level Optimization Explainer** (OFF by default).
3. **Confirm Budget & Launch RL Optimization (Screen 2 + Optional Screen 3 — ONLY After Reviewing Baselines & ROI):**
   - On Screen 2, the user reviews the ROI comparison table, unchecks low-ROI rows (or clicks **`Keep Recommended Only`**), chooses Modest or Ambitious (auto-configuring budget/workers!), and clicks **`Confirm Budget & Launch RL Optimization`** — saving `user_selection.json` AND automatically messaging this thread via `app.sendMessage()`! Users can optionally open **Screen 3 (`3. Budget Tuning`)** to fine-tune individual `0.25h` budgets, `1–8` Neon workers, or Hard Caps. Only after confirmation freeze `contract.json` via `dd_campaign.py init` and launch RL search (using Mode B Self-Hosted Fleet automatically if `TypeName="teamwork"` is not registered).

---

## 4. Phase 1–4 — DuoDiscover RL Loop, Repair Loop & Opt-In Lean 4 Arm64 Assembly Pass

1. **Standard DuoDiscover + Teamwork RL Search (Phases 1–3):**
   - Execute full [core protocol](../teamwork-rl-optimize/SKILL.md) (co-discovered yardsticks, Eq. 1 fidelity testing, L1–L4 escalation, Keep-Gains-Fix-Regressions repair loop, live benchmark updates + `document-win` cards in the Visual Project Manager).
2. **Opt-In Lean 4 Arm64 Assembly Pass *(ONLY if user explicitly enabled `assembly_addon` and approved the extra weekly tokens!)*:**
   - Read [lean-arm64-equivalence.md](../teamwork-rl-optimize/references/lean-arm64-equivalence.md) and [macos-desktop-integration.md](../teamwork-rl-optimize/references/macos-desktop-integration.md).
   - For each eligible pure-CPU Arm64 hot function:
     1. Rewrite the function in faster Arm64 assembly (e.g., hardware `crc32x`, register-resident pointers with original-code fallback, wide loads within original bounds).
     2. Prove **Lean 4 kernel-checked observational equivalence** ($\forall s.\; s \Downarrow_O t_1 \implies \exists t_2.\; s \Downarrow_R t_2 \land t_1 \approx t_2$) — 100% mathematically guaranteeing zero visual/output degradation!
     3. Run `lean_asm_gate.py check-security` (PAC `paciasp`/`autiasp`/`retab`, BTI, zero writes below `sp`, optional `--constant-time`) and `lean_asm_gate.py verify-proof --run-kernel` (zero `sorry`/`axiom`, exact byte match).
     4. Link via **macOS build-time `.s` substitution** (gated by `__aarch64__`, never runtime binary patching!) so Hardened Runtime, `lipo` universal binaries, `codesign --verify --deep --strict`, and Apple Notarization remain 100% intact.
     5. Re-extract linked bytes from the final binary, re-verify with `verify-proof`, and confirm real speedup via `lean_asm_gate.py ab-benchmark --runs 11` (`gain > 2 × control_spread`).
3. **Phase 4 Victory Auditor Gate:**
   - Re-run tests, benchmarks ($\ge 2\text{–}3\times$ for Student-$t$ LCB), surrounding macOS features, macOS UI/`real-world-qa` temporal checks, lossless output-quality hashes, `codesign --verify --deep --strict`, and `dd_campaign.py victory-check` before publishing.

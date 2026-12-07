---
name: optimizer-macos
description: >-
  macOS desktop optimization playbook for Builder Suite 2. Optimizer (AppKit,
  SwiftUI macOS, Mac Catalyst, Uno/Skia macOS, Metal, VideoToolbox, native
  C/C++/Rust/Swift, Electron/Tauri) on Gemini 4 Neon exclusively. Enforces
  Phase 00A full codebase study + Phase 00B mandatory deep external research
  before benchmarkable discovery inside Builder Suite (open_builder_suite),
  lossless visual/output parity, zero macOS UI/menu/window regressions, and an
  opt-in Lean 4 kernel-checked Arm64 assembly tier.
---

# macOS Desktop RL Optimization (`optimizer` · macOS Playbook)

Specialized macOS desktop optimization playbook for Builder Suite **2. Optimizer** ([SKILL.md](../SKILL.md)), running **exclusively on Gemini 4 Neon** with `Model: "inherit"`.

> **Hard Guarantees:**
> 1. **Gemini 4 Neon Only** (`Model: "inherit"` across all subagents/teamwork roles).
> 2. **Mandatory Phase 00A/00B Deep Codebase Survey + Deep External Research FIRST:** Study the entire scoped macOS codebase, then conduct deep external research (`search_web` + official Apple/framework/compiler docs & papers) and run `dd_campaign.py record-research` BEFORE `record-discovery`.
> 3. **Lossless Visual & Output Quality by Default:** Never drop frames, downscale resolution/Retina backing scale, disable HDR/EDR/color-space fidelity, or degrade exported media without explicit user opt-in.
> 4. **Zero macOS App/UI Regressions:** Menus, `Cmd` shortcuts, multi-window `NSDocument` lifecycles, sheets, resize/fullscreen transitions, and surrounding features must work identically.
> 5. **Assembly Tier is Explicitly Opt-In:** Never spend additional weekly tokens on Lean 4 Arm64 assembly proofs unless the user explicitly enables the add-on in Builder Suite or chat.

---

## 1. Shared Engine & Native Builder Suite Side Pane

All scripts & playbooks live inside Builder Suite (`OPT_DIR="$HOME/.gemini/config/plugins/builder-suite/engines/optimizer"`):
- Native MCP App (Primary UI): `open_builder_suite({ screen: "optimizer", subview: ... })`, `bs_update_progress`, & `opt_post_steering` (`builder-suite_suite`)
- Campaign CLI: `"$OPT_DIR/dd_campaign.py"` (pass `--platform macos`; run `schema record-research` and `schema record-discovery` for exact JSON templates)
- Lean 4 Assembly Gate: `"$OPT_DIR/lean_asm_gate.py"` (`probe-env`, `scan-asm`, `check-eligibility`, `check-security`, `verify-proof`, `ab-benchmark`)
- Playbooks: `discovery-and-budgeting.md`, `regression-parity-and-repair.md`, `roles-and-prompts.md`, `lean-arm64-equivalence.md`, `macos-desktop-integration.md`

---

## 2. Stage 1 (Phase 00A → 00B → 00C) — Full Codebase Study, Deep Research & Scope Selection *(NO BUDGET COMMITTED YET)*

1. **Phase 00A — Exhaustive macOS Codebase Survey (`bs_update_progress`):**
   - Call `bs_update_progress({ tool: "optimizer", kind: "discovering", title: "Phase 00A · Studying macOS Codebase…", step: "Mapping macOS subsystems, Metal/VideoToolbox/Skia hot paths, dependencies, and external calls…", percent: 20 })`.
   - **`codebase`:** Sustained video/canvas/Metal/Skia FPS & 1% low pacing (`CVDisplayLink` / `CAMetalDisplayLink`), file-open-to-playback-ready latency (`ms`), cold/warm launch time (`os_signpost`), codec/demuxer/parser throughput, Swift/C++/Rust/.NET-Uno hot paths.
   - **`internal-resource`:** Unified Memory / VRAM spikes (`vmmap` / `footprint`), Metal GPU pass time & shader stalls (Instruments `xctrace` / Metal System Trace), CPU/thermal/wattage draw (`powermetrics` / `sample`), disk read amplification, thread/MainActor lock contention.
   - **`external-provider`:** Paid external AI/transcription/cloud API spend, redundant iCloud/S3/GCS transfers, uncached network calls, polling loops.
2. **Phase 00B — Mandatory Very Deep macOS Optimization Research (`record-research`):**
   - Call `bs_update_progress({ tool: "optimizer", kind: "discovering", title: "Phase 00B · Running Deep macOS Research…", step: "Researching Apple Metal 3/VideoToolbox/Accelerate docs, compiler/runtime flags, SOTA papers, and lossless patterns…", percent: 55 })`.
   - Use `search_web` (and parallel read-only `research` subagents with `Model: "inherit"` on large codebases) to research the **exact stack & bottlenecks** mapped in Phase 00A:
     - Apple Developer / WWDC optimization docs (`MTLHeap` placement textures, `CVMetalTextureCache`, `VTDecompressionSession` reuse, `Accelerate`/`vDSP`/NEON, `os_signpost`, unified memory zero-copy).
     - Framework/runtime-specific lossless wins (e.g., Swift 6 ownership/noncopyable/LTO, Uno Platform/Skia Metal backend, .NET Dynamic PGO/NativeAOT, Rust SIMD/rayon, FFmpeg/AVFoundation hardware decode flags).
     - Hardware roofline ceilings on Apple Silicon (memory bandwidth, AMX/NEON, Media Engine concurrency) & pitfalls/lossy tricks to reject.
   - Persist `research_dossier.json` via `"$OPT_DIR/dd_campaign.py" record-research --campaign-dir "$CAMPAIGN_DIR" --platform macos --scope <entire-app|task-area> --codebase-survey @survey.json --research-findings @findings.json --rejected-ideas @rejected.json`.
3. **Fast Pure-CPU Arm64 Assembly Probe *(Defer Heavy `-O3 -S` Compilation Until User Opts In!)*:**
   - Run ONLY `lean_asm_gate.py probe-env` plus fast source/profile candidate listing (do **NOT** spend multiple turns manually compiling `-O3 -S` and slicing mangled symbols in Stage 1 while Assembly is OFF by default! If a `.s` file already exists, run 1-command `lean_asm_gate.py scan-asm --asm-file <FILE> --demangle`).
   - **Structured Toolchain Status:** Pass `"toolchain_ready": false`, `"prerequisites_missing": ["lean", "lake"]`, and `"install_hint"` in `--assembly-addon` whenever `probe-env` reports `ready_for_lean_arm64: false`.
   - Run `"$OPT_DIR/dd_campaign.py" record-discovery --campaign-dir "$CAMPAIGN_DIR" --platform macos --items @items.json --options @options.json --assembly-addon '<JSON>'` (linking every item's `research_refs` & `researched_mechanisms`).
4. **Open Builder Suite (`screen: "optimizer"`, `subview: "targets"`):**
   - Call `open_builder_suite({ screen: "optimizer", subview: "targets", campaignDir: "$CAMPAIGN_DIR" })`.
   - **Do NOT ask the user to confirm a time budget or launch RL optimization yet!** Wait for the user to inspect the Research Dossier + Targets and click **`Run Baselines & Forecast ROI →`**.

---

## 3. Stage 2 & 3 (Phase 0, 0.5 & 0.75) — Baselines, Per-Project ROI Forecast & Budget Confirmation

1. **Run Untouched $x_0$ Baselines ONLY on User-Selected Options *(With Live `"Running"` Status in Side Pane!)*:**
   - **Live Side-Pane Status:** Immediately call `dd_campaign.py baseline-progress --campaign-dir "$CAMPAIGN_DIR" --status running --completed 0 --total <N> --current-project <id> --message "..."` and call `open_builder_suite({ screen: "optimizer", subview: "roi", campaignDir: "$CAMPAIGN_DIR" })` as targets complete so the Side Pane shows **`Running Untouched 4× Clean-Room Baselines…`** live!
   - **Unit & Integration Tests ($C_{\text{unit}}$):** `swift test` / `xcodebuild test` / `cargo test` / `ctest`.
   - **Surrounding macOS Features ($I_{\text{func}}$):** File open/save/export, `NSDocument` multi-window, undo/redo, preferences, sandbox bookmarks, CLI/IPC helpers.
   - **macOS UI & Visual Parity ($I_{\text{UI}}$):** macOS XCUITest + menu/Cmd-shortcut/sheet/resize checks + **`real-world-qa`** 30–60 fps continuous temporal glitch audit (zero black flashes, zero quadrant/scissor blackouts, zero HDR↔SDR tone snaps, zero broken hover/drag/scrub states!).
   - **Lossless Output Quality ($I_{\text{qual}}$):** Bit-exact rendered frame SHA-256 hashes (or lossless PSNR/SSIM + exact color-space/HDR metadata) & exported artifact checksums.
   - **Signing Integrity:** Verify `codesign --verify --deep --strict` on the baseline app bundle.
   - **Statistical Repeat Count:** Run **≥ 4 baseline repeats** when an eval finishes in `< 30s` (or ≥ 2 for slow multi-minute suites) so `df ≥ 3` avoids `15.95×` noise-floor inflation.
2. **Publish Per-Project Measured ROI Comparison Table & Modest vs. Ambitious Goals (Screen 2):**
   - Run `dd_campaign.py set-goals --project-forecasts '<JSON>' ...` and call `open_builder_suite({ screen: "optimizer", subview: "roi", campaignDir: "$CAMPAIGN_DIR" })` populating **ROI & Goals** with the side-by-side **Measured Baselines & Expected Lossless ROI Table** (explicitly marking already-saturated items as `Low ROI · Skip` with a cumulative footer!), calibrated **Modest Goal** / **Ambitious Goal** cards (clicking either auto-sets recommended hours & Neon workers), and the **Plain-English 3-Card Assembly-Level Optimization Explainer** (OFF by default).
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

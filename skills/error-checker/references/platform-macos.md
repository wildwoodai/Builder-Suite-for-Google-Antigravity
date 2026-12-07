---
name: master-qa-loop-macos
description: >-
  macOS desktop QA and guarded fix loop for AppKit, SwiftUI, Catalyst, Uno,
  Electron, and Tauri apps. Unifies native Swift HID/ScreenCaptureKit 60fps
  video auditing, AX/P3 UI adherence, and everystate/Ephyra macOS state testing.
  Don't use for web, iOS Simulator, or Windows targets.
---

# Master QA Loop — macOS Desktop Apps (`/master-qa-loop-macos`)

Platform execution playbook for native macOS apps (AppKit, SwiftUI macOS, Catalyst, Uno/Skia) and macOS Electron/Tauri hosts, backed by the unified gate and fix loop in [master-qa-loop](../master-qa-loop/SKILL.md).

## Shared Core, Drivers & References (Load On Demand)

- **Core & Swarm:** [master-qa-loop](../master-qa-loop/SKILL.md), [SWARM-TOPOLOGY.md](../master-qa-loop/references/SWARM-TOPOLOGY.md), [FIX-LOOP-AND-OSCILLATION.md](../master-qa-loop/references/FIX-LOOP-AND-OSCILLATION.md)
- **Pillars & Dashboard:** [UI-ADHERENCE-PROTOCOL.md](../master-qa-loop/references/UI-ADHERENCE-PROTOCOL.md), [STATE-AND-PBT-PROTOCOL.md](../master-qa-loop/references/STATE-AND-PBT-PROTOCOL.md), [DASHBOARD-PROTOCOL.md](../master-qa-loop/references/DASHBOARD-PROTOCOL.md), [CHECKER-BRIEF.md](../master-qa-loop/references/CHECKER-BRIEF.md)
- **macOS Driver:** `$HOME/.gemini/config/plugins/master-qa-loop/scripts/drivers/macos/driver.mjs` (`mqa-macos-driver.swift`)
- **Video Detector:** `$HOME/.gemini/config/plugins/master-qa-loop/scripts/detectors/temporal-video-audit.py` (`macos-avf-decode.swift`)

---

## Step 0 · macOS Preflight, Ship Parity & Dashboard

1. **Driver Preflight:** Compile/cache `mqa-macos-driver.swift` under `~/.cache/master-qa-loop/bin/` (never inside `scripts/`):
   ```sh
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" manifest --verify --json
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" driver-preflight --platform macos --json
   ```
   Verify Accessibility and Screen Recording permissions. If missing, record `blocked` with exact System Settings guidance — never bypass permissions.
2. **Ship-Artifact Parity:** Verify signatures on the actual `.app` bundle and every binary in `Contents/MacOS/`:
   ```sh
   codesign --verify --deep --strict "<App.app>"
   syspolicy_check distribution "<App.app>"
   codesign -dr - "<App.app>/Contents/MacOS/<Binary>"
   ```
   Never overwrite `/Applications/<App>.app` during loops — run rebuilt builds from a scratch bundle path and isolate/restore user preferences via `profile.json` lifecycle hooks.
3. **Open Native MCP App Dashboard:** Call `mqa_open_dashboard` (`master-qa-loop_mqa`) with `{ "project": "<dir>", "session": "<sessionDir>" }` to live-track findings in the Midnight Frosted Side Pane (optional CLI fallback: `mqa dashboard --project "<dir>" --session "<sessionDir>" --port 0 --json`).

---

## 1. High-Risk macOS Failure Taxonomy

### Real-World, Video & Window Anomalies
- 1–4 frame black/white flashes, sustained black/white holds, and 16x9 scissor clips.
- Hover `ToolTip` occlusion (dwell >= 1000 ms), paused-scrub strobe, and HDR <-> Rec.709 tone snaps.
- Unrequested `CGDisplaySetDisplayMode` refresh/resolution modesets *below* capture, 1–4 frame window vanishes, and `SecurityAgent`/Keychain modals.
- **Catcher:** `macos/driver.mjs` (60 fps full-display capture + 40 Hz `CGWindowList`/modeset/modal sentinel + hit-verified `CGEvent` drags) + `temporal-video-audit.py` (AVFoundation H.264/HEVC or FFmpeg + Dual-Pass ROI).

### Feature Contracts (Expected -> Got)
- Cold LaunchServices `open -a` file open, second-file same-session switch, menu bar & `Cmd+S/W/Z/Q`, Maximize/Full-Screen hiding sidebars, and Clean Quit & Relaunch persistence.
- **Catcher:** `macos/driver.mjs` `CGEvent` HID + `AXUIElement` tree + `log show --style ndjson` + `.ips` crash/hang scan -> `mqa record-feature`.

### UI Adherence & Display-P3 Craft
- Off-token Display-P3 vs sRGB colors, square `0px` inset panels, mismatched button heights/radii, asymmetric padding, right-edge clipping on compact/maximized windows, and font family/weight drift.
- **Catcher:** 3-tier extraction (`AXUIElement` with `AXManualAccessibility` + `AXAttributedStringForRange` -> optional `#if DEBUG` loopback -> ICC-preserved P3->sRGB pixel fallback) -> `mqa record-ui` + `mqa ui-lint`.

### Formal State & Concurrency (`everystate` + Ephyra)
- `Cmd+S`/`Cmd+W` menu re-entrancy during sheets (`NSMenuItemValidation` missed), multi-window `NSDocument` & Dock reopen after `window-all-closed`.
- `NSFilePresenter`/iCloud blind overwrite, `NSUndoManager` async race, sheet-on-sheet drop, App Sandbox security-scoped bookmarks, and Electron/Tauri IPC races.
- **Catcher:** `everystate` TLA+/PlusCal + Tier 1 SwiftPM/Rust Ephyra (`llvm-cov`) + Tier 2 macOS `XCUITest` (`ConformObserver.swift`, MTC/ASan/TSan, real disk mutation) -> `mqa record-state`.

---

## 2. Single-Seat Desktop Mutex & Quiet-Capture Recording

Real macOS HID input (`CGEvent` at `.cghidEventTap`) and full-display capture own the physical cursor and display:
1. **Acquire `hid-lock` (`withHidLock`):** Strictly ONE desktop GUI session at a time (`~/.cache/master-qa-loop/locks/desktop-hid.lock`). Parallel swarm workers run CPU-only checks (`mqa ui-lint`, `everystate`, Tier 1 SwiftPM, `mqa-patch-reviewer`) outside quiet capture.
2. **Quiet-Capture Quiescence Barrier:** Pause heavy compilation and fuzzing during 60 fps recording. Verify:
   - `zero_window_ticks == 0` and `display_modeset_count == 0`
   - `unexpected_modal_ticks == 0` (`SecurityAgent`, `CoreServicesUIAgent`, `ProblemReporter`, `ReportCrash`, `Keychain Access`)
   - `drag_miss_count == 0` (start coordinate hits active window and control changes state)
3. **First-60-Seconds Human Torture Sequence:**
   - Cold `open -a` on real high-res and non-16:9 media -> uninterrupted 10s watch.
   - `hover_dwell >= 1000ms` over tooltip controls (seek bar, toolbar buttons) + toolbar hover sweep.
   - Hit-verified smooth 60–80 Hz `drag` while playing AND while paused across every view mode.
   - Direct UI button clicks + keyboard shortcuts (`Space`, arrows, `Cmd+S/W/Z`), window resize & maximize.
   - Non-cold-launch second-file open in same session -> clean `Cmd+Q` & cold relaunch.
4. **Native Zero-FFmpeg Video Audit:** When full `ffmpeg` is absent, `temporal-video-audit.py` compiles and caches `macos-avf-decode.swift` (hardware AVFoundation decode, VFR PTS timing, native PNG keyframes/3-up contact sheets, 48 kHz PCM audio-dropout scan). Record via:
   ```sh
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" record-realworld \
     --project "<dir>" --run "<runDir>" --case "<caseId>" --media "<mediaId>" \
     --run-dir "<captureDir>" --results "<results.json>" --context "<ctx>"
   ```

---

## 3. UI Extraction, Always-On Signals & State Testing

1. **UI Measurement & Source Lint:** Export Plan-1B Measurement JSON + `2x` crops via `macos/driver.mjs` (`inspectMeasurements`), preserving Display-P3 ICC profiles for CIE XYZ D65 conversion:
   ```sh
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" ui-lint --project "<dir>" --run "<runDir>" --json
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" record-ui --project "<dir>" --run "<runDir>" \
     --measurement "<meas.json>" --screenshot "<shot.png>" --context "<ctx>"
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" ui-infer --project "<dir>" --run "<runDir>" --json
   ```
2. **Always-On Signals (Fail Any Check):** `macos/driver.mjs` `collectSignals` scans `~/Library/Logs/DiagnosticReports/*.ips`, `log show --style ndjson` error/fault lines, AX responsiveness hang probes, `MTL_DEBUG_LAYER=1` / `MTL_SHADER_VALIDATION=1` (debug builds), and OS modal windows.
3. **State Testing (`everystate` + SwiftPM/XCUITest):** Use `CONFORM_TRACE_AUTO=1` for App Sandbox containers; test `Cmd` shortcuts AND Menu Bar clicks in Tier 2 `XCUITest`; record via:
   ```sh
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" record-state --project "<dir>" --run "<runDir>" \
     --spec "<id>" --kind <tla|conform|pbt> --result "<res.json>" --context "<ctx>"
   ```

---

## 4. Guarded Fixing, Blind Verification & Release Gate

- Fixers in `workspace: "share"` (strictly `model: inherit`) export `.patch` files only (**zero `git commit`**).
- Every patch passes Layer-A `mqa patch-audit` + Layer-B `mqa-patch-reviewer` before serial `@integrator` `git apply` (and immediate `git apply -R` on any `feature` or `ui-drift` regression).
- Finish each round with fresh non-forked `mqa-checker` (plus `mqa-state-auditor` in `Deep` mode) and `mqa verify-ledger`.
- If a fix touches shared cross-platform core code, label the patch `"not checked on sibling platforms"` in the final report.

### macOS Release Gate Verification
```sh
node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" verify-ledger --run "<runDir>" --json
node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" check --project "<dir>" --run "<runDir>" --json
node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" report --project "<dir>" --run "<runDir>"
```

### macOS Exit Checklist
- [ ] `codesign --verify --deep --strict` and `syspolicy_check distribution` pass on the exact tested `.app` bundle.
- [ ] Single-seat `hid-lock` released cleanly; quiet capture reports `zero_window_ticks == 0`, `display_modeset_count == 0`, `unexpected_modal_ticks == 0`, and `drag_miss_count == 0`.
- [ ] Zero new crash/hang `.ips` reports, zero OS fault log spikes, and Display-P3 -> sRGB UI measurements verified against `design-contract.json`.
- [ ] Two-sided `known_bad`/`known_good` temporal calibration fixtures pass before declaring video playback clean.
- [ ] All ready patches stored under `<runDir>/patches/` for owner YubiKey-signed commit; native MCP App dashboard (`mqa_open_dashboard`) updated to final state.

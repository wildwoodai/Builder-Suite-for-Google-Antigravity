---
name: master-qa-loop-windows
description: >-
  Windows desktop QA and guarded fix loop (WinUI 3, WPF, WinForms, Win32/C++,
  Electron, Tauri). Unifies winapp/UIA3/FlaUI driving, 60fps ddagrab DXGI
  video auditing, DPI-normalized UI adherence, and everystate/Ephyra Windows
  state testing. Don't use for macOS, iOS, or web-only targets.
---

# Master QA Loop — Windows Desktop Apps (`/master-qa-loop-windows`)

Platform execution playbook for Windows desktop apps (WinUI 3, WPF, WinForms, Win32/C++, Qt, Electron/Tauri), backed by the unified gate and fix loop in [master-qa-loop](../master-qa-loop/SKILL.md). *(Tier 1 TLA+/`.NET`/Rust state checks run cross-platform; live Tier 2 UIA3/`ddagrab`/`SendInput` runs require an unlocked interactive Windows desktop.)*

## Shared Core, Drivers & References (Load On Demand)

- **Core & Swarm:** [master-qa-loop](../master-qa-loop/SKILL.md), [SWARM-TOPOLOGY.md](../master-qa-loop/references/SWARM-TOPOLOGY.md), [FIX-LOOP-AND-OSCILLATION.md](../master-qa-loop/references/FIX-LOOP-AND-OSCILLATION.md)
- **Pillars & Dashboard:** [UI-ADHERENCE-PROTOCOL.md](../master-qa-loop/references/UI-ADHERENCE-PROTOCOL.md), [STATE-AND-PBT-PROTOCOL.md](../master-qa-loop/references/STATE-AND-PBT-PROTOCOL.md), [DASHBOARD-PROTOCOL.md](../master-qa-loop/references/DASHBOARD-PROTOCOL.md), [CHECKER-BRIEF.md](../master-qa-loop/references/CHECKER-BRIEF.md)
- **Windows Driver:** `$HOME/.gemini/config/plugins/master-qa-loop/scripts/drivers/windows/driver.mjs` (`mqa-windows-uia.ps1`)
- **Video Detector:** `$HOME/.gemini/config/plugins/master-qa-loop/scripts/detectors/temporal-video-audit.py`

---

## Step 0 · Windows Preflight, Ship Parity & Dashboard

1. **Driver Preflight:** Verify `winapp ui`, PowerShell/UIA3 COM `CUIAutomation8`, `ffmpeg` `ddagrab`/`gdigrab`, `dotnet`, and interactive desktop availability:
   ```sh
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" manifest --verify --json
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" driver-preflight --platform windows --json
   ```
   On a non-Windows host or locked/headless RDP session, record live GUI checks honestly as `blocked` — never weaken checks or fabricate UI runs.
2. **Ship-Artifact Parity:** Verify Authenticode signatures (`Get-AuthenticodeSignature`) on the packaged `.exe`/MSIX and bundled `.dll`s. Launch as a standard non-elevated user (respecting UIPI integrity boundaries) from a scratch install directory without test-bypass env vars.
3. **Open Native MCP App Dashboard:** Call `mqa_open_dashboard` (`master-qa-loop_mqa`) with `{ "project": "<dir>", "session": "<sessionDir>" }` to live-track findings in the Midnight Frosted Side Pane (optional CLI fallback: `mqa dashboard --project "<dir>" --session "<sessionDir>" --port 0 --json`).
4. **Session Start & Profile Pinning:** Set `"platform": "windows"` plus `exe_path`, `app_user_model_id`, and `dpi_scales` in `.qa/master-qa-loop/profile.json`, then open Round 0:
   ```sh
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" lint --project "<dir>" --json
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" start --project "<dir>" --run "<sessionDir>/round-0"
   ```
5. **Interactive Desktop Prerequisite:** Verify the session is unlocked on a physical or active virtual desktop (not headless Service/Session 0) so `ddagrab` DXGI capture and `SendInput` receive real window coordinates and hardware frames.
6. **Blind Feature Readings & F2P Proofs:** Pair machine checks with independent `mqa record-reading` evidence and record pre-fix failing proofs (`mqa record-f2p-proof`) before spawning fixers.

---

## 1. High-Risk Windows Failure Taxonomy

### Real-World, DXGI Video & Window Anomalies
- D3D11/D3D12/DXGI flip-model swapchain flashes, sustained black/white holds, hover `ToolTip` occlusion (dwell >= 1000 ms), and paused-scrub strobe.
- Unrequested `EnumDisplaySettingsW` refresh/resolution modesets *below* capture, 1–4 frame window vanishes, and unexpected `CredentialUIBroker`/`Consent`/`SmartScreen`/`WerFault` dialogs.
- **Catcher:** `windows/driver.mjs` (60 fps FFmpeg `ddagrab` DXGI + `gdigrab` fallback + 40 Hz `EnumWindows`/`DwmGetWindowAttribute`/`EnumDisplaySettingsW`/modal sentinel + `SendInput` hit-verified drags) + `temporal-video-audit.py` -> `mqa record-realworld`.

### Feature Contracts (Expected -> Got)
- Cold launch with real files, `Ctrl+S`/`Alt+F4`/`Space`/Arrows, Windowed <-> Maximized (`Win+Up`) <-> Fullscreen (`F11`), keyboard focus retention after toolbar clicks, and clean exit & relaunch.
- **Catcher:** `windows/driver.mjs` (`winapp ui` / UIA3 `CUIAutomation8` + Win32 `SendInput` — never legacy WinAppDriver) + `Get-WinEvent` (1000/1002/1026 + GPU TDR 4101) -> `mqa record-feature`.

### UI Adherence & Per-Monitor-V2 DPI (`epx`)
- Clipping or overlap across 100% <-> 150%/200% per-monitor DPI (`WM_DPICHANGED`), High Contrast hidden controls, off-token XAML colors (`#AARRGGBB` alpha-first!), square `0px` panels, uneven sibling controls, and touch targets `< 40 epx` Fluent (`< 24 epx` mouse click).
- **Catcher:** `windows/driver.mjs` (`DWMWA_EXTENDED_FRAME_BOUNDS` strips invisible 7–8 px border + `GetDpiForWindow` `epx` normalization + `COLORREF` -> hex) + optional `#if DEBUG` loopback -> `mqa record-ui` + `mqa ui-lint`.

### Windows State, File Locks & Concurrency (`everystate` + Ephyra)
- `DispatcherQueue`/`async void`/STA re-entrancy & `.Result`/`.Wait()` UI deadlocks, and Win32 `ERROR_SHARING_VIOLATION` (`0x80070020`) file locks (Defender/Indexer/OneDrive).
- WinUI `ContentDialog` double-show `COMException`, missing-`Owner` modal z-order trap, `MAX_PATH`/reserved names (`CON`/`NUL`/`COM1`)/UNC/NTFS ADS, MSIX/Registry mid-write kill recovery, GDI/USER handle leaks, and Electron/Tauri IPC.
- **Catcher:** `everystate` TLA+/PlusCal + Tier 1 deterministic `SynchronizationContext` `.NET` (`coverlet`) / MSVC ASan C++ child worker + Tier 2 `FlaUI.UIA3` (`ConformObserver.cs`, `[Conditional("DEBUG")]`, real `FileShare.None` lock injection, `fault_proxy.py`, AppVerifier) -> `mqa record-state`.

---

## 2. Single-Seat Desktop Mutex, Quiet Capture & DPI Matrix

1. **Acquire `hid-lock` (`withHidLock`):** Strictly ONE Windows GUI session at a time (`~/.cache/master-qa-loop/locks/desktop-hid.lock`). Pause heavy builds and fuzzing during 60 fps `ddagrab` capture (`Quiet-Capture Quiescence Barrier`).
2. **Per-Monitor-V2 DPI & Window Chrome Accuracy:** `mqa-windows-uia.ps1` runs Per-Monitor-V2 DPI aware, strips invisible Win10/11 frame borders via `DWMWA_EXTENDED_FRAME_BOUNDS`, and normalizes element bounds into effective pixels (`epx`).
3. **Mandatory Display Matrix:** Sweep top flows and UI adherence at both 100% and 150%/200% DPI scaling plus High Contrast mode.
4. **First-60-Seconds Feature, Video & UI Recording:**
   ```sh
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" record-feature --project "<dir>" \
     --run "<runDir>" --row "<rowId>" --observation "<obs.json>" --context "<ctx>"
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" record-realworld \
     --project "<dir>" --run "<runDir>" --case "<caseId>" --media "<mediaId>" \
     --run-dir "<captureDir>" --results "<results.json>" --context "<ctx>"
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" ui-lint --project "<dir>" --run "<runDir>" --json
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" record-ui --project "<dir>" --run "<runDir>" \
     --measurement "<meas.json>" --screenshot "<shot.png>" --context "<ctx>"
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" ui-infer --project "<dir>" --run "<runDir>" --json
   ```
5. **Zoomed Crop Inspection & Human Escapes:**
   - Inspect exported `2x` `1:1` crops via `read_file` before recording advisory `mqa ui-note` observations.
   - Verify `drag_miss_count == 0` across hit-verified `SendInput` drags on seek bars, splitters, and resize edges.
   - Capture any missed Windows-specific defect via `mqa escape --project "<dir>"` so future runs guard against recurrence.

---

## 3. Tier 1/2 State Testing & Always-On Signals

1. **Windows-Safe Spec Pairing:** Use `SPEC=PATH` (never colon `:`, which collides with `C:\...`) in state verification commands. Isolate MSVC `/fsanitize=address` C++ workers in a child process so access violations (`0xC0000005`) shrink cleanly.
2. **Real Win32 Lock & Kill Testing:** Inject real `FileShare.None` locks in Tier 2 `FlaUI.UIA3` tests to prove atomic `ReplaceFile` retry survives antivirus/indexer locks, plus `app.Kill()` mid-session recovery and AppVerifier GDI/USER handle leak checks. Record via:
   ```sh
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" record-state --project "<dir>" --run "<runDir>" \
     --spec "<id>" --kind <tla|conform|pbt> --result "<res.json>" --context "<ctx>"
   ```
3. **Always-On Signals (Fail Any Check):** `windows/driver.mjs` `collectSignals` monitors Windows Event Log (`1000` Application Error, `1002` Application Hang, `1026` .NET Runtime, `4101` GPU Display TDR), WER crash dumps / ProcDump, `WerFault.exe`, and unexpected UAC/SmartScreen/Credential dialogs.

---

## 4. Guarded Fixing, Blind Verification & Release Gate

- Fixers in `workspace: "share"` (strictly `model: inherit`) export `.patch` files only (**zero `git commit`**).
- Pass Layer-A `mqa patch-audit` + Layer-B `mqa-patch-reviewer`, land serially via `git apply` (revert via `git apply -R` on regression), and verify F2P + TDAD `impact-map` RTS + zero `feature`/`ui-drift` regressions.
- Finish every round with fresh non-forked `mqa-checker` (+ `mqa-state-auditor` in `Deep` mode) and `mqa verify-ledger`.
- If a Windows fix touches shared core code used by macOS, label the patch `"not checked on sibling platforms"` in the report.

### Windows Release Gate Verification
```sh
node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" verify-ledger --run "<runDir>" --json
node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" check --project "<dir>" --run "<runDir>" --json
node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" report --project "<dir>" --run "<runDir>"
```

### Windows Exit Checklist
- [ ] Authenticode signatures verified on packaged `.exe`/MSIX and bundled `.dll`s; launched non-elevated respecting UIPI boundaries.
- [ ] Single-seat `hid-lock` released; 60 fps `ddagrab` capture verified zero window vanishes, zero display modesets, and zero unexpected modals.
- [ ] Per-Monitor-V2 DPI (`100%` and `150%/200%`) + High Contrast verified with `DWMWA_EXTENDED_FRAME_BOUNDS` and `epx` normalization.
- [ ] Zero Windows Event Log errors (`1000`/`1002`/`1026`/`4101`), zero WER crash dumps, and zero `ERROR_SHARING_VIOLATION` unhandled failures.
- [ ] All ready patches stored under `<runDir>/patches/` for owner YubiKey-signed commit; native MCP App dashboard (`mqa_open_dashboard`) updated to final state.

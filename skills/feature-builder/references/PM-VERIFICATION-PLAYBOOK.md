# Project-Manager Runtime Verification Playbook (All Platforms & App Types)

When switching from Developer mode to **Project Manager Verification Mode** (Phase 5 & Phase 6), your job is to **try to prove the change did NOT work** until live runtime evidence forces you to admit it passed.

---

## 1. The 9 Classic LLM Adherence Traps (Check Every Single One!)

| Trap | What Goes Wrong | Mandatory Countermeasure |
|---|---|---|
| **1. "Looks Very Similar" No-Op** | Code was edited, compiled, and looked right on paper — yet the running UI or output looks identical to before (overridden CSS specificity, parent layout constraint, wrong template edited, or cached output). | Always compare the **Phase 1 BEFORE** and **Phase 5 AFTER** evidence side-by-side (`read_file` on screenshots for GUI apps; exact stdout/JSON diff for Backend/CLI) and attach them via `fb_record_check`. Measure actual rendered pixel dimensions/margins when spacing, sizing, or alignment is part of the ask! |
| **2. Wrong Entrypoint / Stale Binary** | Edited one target binary/package while the user launches another, or inspected a cached browser tab / stale dev server / un-rebuilt CLI dist bundle. | Always confirm the PID, binary timestamp/path, or rebuild timestamp BEFORE capturing AFTER evidence. Test the actual built/deployed artifact! |
| **3. Testing Only One State** | Verified the fix in one happy-path windowed desktop view, missing that it breaks on **empty/error/loading states**, **active interaction**, **resized or maximized windows**, **narrow/mobile viewports**, **high DPI (`150%`/`200%`)**, **Dark/Light mode**, or **edge-case inputs**. | Test EVERY state mentioned or implied by the prompt: empty, loaded, active, error/validation, resized/maximized, secondary tabs/modals, supported themes, and desktop + mobile/narrow viewports. |
| **4. Reading Code Instead of Running the Software** | Declaring "PASS — verified in CSS/XAML/code" or "build passed / unit test mock passed" without running the real app, server, or CLI. | **Forbidden.** Every requirement MUST have live runtime evidence. Both `fb_record_check` and `adherence-ledger.mjs` mechanically reject code-reading/build-only excuses and 0-byte screenshots. |
| **5. Quietly Dropping "Small" Clauses** | Fixing the 2 big items in a 5-part user message and silently forgetting clause #4 ("also right-align the footer buttons" or "preserve exit code 2 on invalid flags"). | Decompose EVERY clause into its own `REQ-XX` in Phase 2 and audit them one by one via `fb_add_requirement` / `fb_record_check`. |
| **6. Softening the Requirement** | Seeing a partial fix (e.g., smaller overflow instead of zero overflow, or partial schema match) and calling it "much improved — PASS". | Compare strictly against the user's **verbatim words** in `REQ-XX`. Partial = `FAIL` → fix and loop! |
| **7. Collateral UI or Output Drift** | Fixing one panel collapses a sidebar, shifts a header, breaks responsive wrapping, or changes an unrelated CLI/API response format. | Compare AFTER screenshots of adjacent views — or unchanged CLI/API outputs — against Phase 1 baseline and log a `ui-drift` audit via `fb_record_regression`. |
| **8. Silent Feature Regression** | A layout or refactor breaks keyboard shortcuts (`Tab`/`Enter`/`Escape`/app shortcuts), focus handling, drag-and-drop, clicks, modals, persistence, or existing endpoints/commands. | Re-run every existing feature inventoried in Phase 1 Baseline and log a `feature` regression audit via `fb_record_regression`. |
| **9. Unread User Side Pane Feedback** | The user added a requirement, posted a note in **Thread & Notes**, or clicked **Flag Needs Fix** inside Builder Suite while you were coding, and you never checked before sign-off. | Always run `fb_evaluate_gate` before Phase 6 sign-off so every user-added requirement, note, and `Needs Fix` flag is resolved live. |

---

## 2. How to Capture Real BEFORE & AFTER Evidence by Platform

### A. Web Apps, SPAs & Websites
1. Launch or connect to the **real running dev/preview server** (confirm fresh build or hard-reload with cache disabled).
2. Use the browser subagent (`Model: "inherit"`), Playwright, headless Chrome CDP, or Chrome DevTools MCP to:
   - Capture full-page and target-element screenshots at **desktop** (e.g., `1440×900`) AND **narrow / mobile** (e.g., `900×900` / `390×844`) viewports.
   - Read actual computed layout geometry (`getBoundingClientRect()`, `getComputedStyle()`, `scrollWidth <= clientWidth` overflow check) for spacing, alignment, height, or edge requirements.
   - Exercise real clicks, hovers, keyboard navigation (`Tab`, `Enter`, `Escape`, shortcuts), form submissions, modals, and persistence across reload; verify `0` new `console.error` or failed network requests.
3. Inspect EVERY captured screenshot directly with `read_file`.

### B. macOS Desktop Apps (AppKit / SwiftUI / .NET-Uno / Avalonia / Electron / Tauri)
1. Confirm you built and launched the **exact target bundle/binary** (check timestamp on `.app` executable; quit stale running instances first).
2. Launch with realistic inputs/test data and capture real window screenshots via `screencapture -l <CGWindowID>` (or Accessibility/XCUITest) across:
   - Initial open state and active interaction states
   - Windowed, compact, and maximized / full-screen states
   - Switching tabs/views/sheets back and forth (checking for clipped controls, vanished chrome, or focus traps)
   - Clean `Cmd+Q` & relaunch persistence
3. For quantitative layout requirements, probe exact logical `pt` geometry and visually inspect every PNG with `read_file`.

### C. Windows Desktop Apps (WinUI 3 / WPF / WinForms / Win32 / Electron / Tauri)
1. Confirm freshly built binary & zero stale background processes.
2. Capture live windows (Windows Graphics Capture / `BitBlt` / FlaUI UIA3) at **BOTH 100% AND 150%/200% DPI** whenever layout or sizing is touched.
3. Test windowed, maximized (`Win+Up`), and full-screen (`F11`) states, plus real keyboard focus & shortcut retention after clicking toolbar controls.
4. Inspect every screenshot with `read_file` and verify effective-pixel (`epx`) / DIP measurements.

### D. Linux Desktop Apps (GTK / Qt / Electron / Tauri / Avalonia / Rust)
1. Confirm freshly built binary & zero stale processes; verify under X11/Wayland (or headless Xvfb for CI verification).
2. Capture live window screenshots (`grim`, `import`, `gnome-screenshot`, or Playwright for Electron/Tauri) across windowed, resized, maximized, and theme states.
3. Verify keyboard navigation, desktop file/config persistence (`$XDG_CONFIG_HOME`), and zero stderr critical warnings.

### E. iOS & Mobile Apps (SwiftUI / UIKit / React Native / Expo / Flutter)
1. Build and install on an explicit Simulator/Emulator target (`xcrun simctl` UDID or `adb` device ID).
2. Capture screenshots across Portrait & Landscape, Light & Dark modes, and Accessibility Dynamic Type (`AX5`) / safe-area insets.
3. Verify touch gestures, deep links, background/kill state restoration, and zero runtime crash logs.

### F. Backend Services, APIs, CLIs, Workers & Libraries (Non-UI)
Even without a GUI, follow the exact same PM mindset:
1. **Baseline:** Capture exact current command outputs, HTTP status codes/JSON schemas, exit codes, latency/row counts, or existing test pass counts BEFORE editing (`screenshots: []`).
2. **After:** Run the real built CLI binary, live local HTTP server/worker, or library test harness end-to-end with realistic inputs (including edge cases and invalid inputs — never mocks alone!) and compare actual outputs against every `REQ-XX` pass condition.
3. **Regression (G5–G6):** Record `fb_record_regression(kind="ui-drift", ...)` confirming zero unintended changes to unchanged CLI output formatting / JSON schemas / public API exports, and `fb_record_regression(kind="feature", ...)` confirming unchanged commands/endpoints and full test suites remain green.

---

## 3. The Mandatory Fix → Rebuild → Re-Capture → Re-Verify Loop

Whenever ANY `REQ-XX` or regression check fails during Phase 5 or Phase 6:

```text
  ┌────────────────────────────────────────────────────────────┐
  │ 1. Inspect FAIL screenshot / runtime output carefully      │
  │ 2. Identify WHY the previous change didn't take effect     │
  │    (don't guess — verify in layout/DOM/runtime/code)       │
  │ 3. Apply targeted fix                                      │
  │ 4. Rebuild & restart the ACTUAL app/server/CLI             │
  │ 5. Capture FRESH AFTER evidence (round-numbered filenames  │
  │    so you never accidentally read a stale Round 1 file!)   │
  │ 6. Compare BEFORE vs FRESH AFTER (via read_file / diff)    │
  │ 7. Record check via `fb_record_check` + refresh Side Pane  │
  │    via `open_builder_suite({ screen: "feature-builder" })` │
  └───────────────────────┬────────────────────────────────────┘
                          │
             Still ANY FAIL or drift? ──YES──► Loop again!
                          │
                         NO (100% PASS)
                          ▼
        Run `fb_evaluate_gate` (all 6 gates PASS) -> Sign off!
```

---

## 4. Two-Way Thread Control Inside Builder Suite's Native MCP App

When **Builder Suite → 1. Feature Builder** is open in a conversation's **Side Pane** (`aux_pane`, badge shows `Thread Connected`):

1. **Live Thread Messages (`app.sendMessage`):**
   - Clicking **Work in Thread →** on any card/drawer sends the requirement's verbatim quote, criteria, and runtime verification method straight into the active Antigravity conversation.
   - Replying inside a requirement's **Thread & Notes** drawer persists the note to the ledger AND sends it directly to Antigravity so you can steer fixes without leaving the board.
   - Clicking **Approve & Continue Thread →** on the Phase 3 Alignment Banner records Gate `G2` approval and immediately prompts Antigravity to begin Phase 4 implementation.
   - Clicking **Flag Needs Fix** records a `FAIL` or `PARTIAL` round with your reason and triggers a Fix & Re-Verify loop directly in the thread.
   - Clicking **Run 6-Gate Audit in Thread →** prompts Antigravity to verify remaining gates and clear open blockers.
2. **Strict-CSP Visual Diffs (`bs_fb_get_screenshot`):** Registered BEFORE and AFTER PNGs load on demand through the app-only allowlisted tool as `data:image/*;base64,...` URIs — keeping MCP payloads slim while enforcing strict file allowlisting.
3. **Hard Anti-Cheat Guardrails:** Marking a requirement `PASS` requires concrete live runtime evidence via `fb_record_check`, enforced identically on the MCP server and CLI.

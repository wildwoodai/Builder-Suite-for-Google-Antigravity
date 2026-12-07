# Project-Manager Runtime Verification Playbook

When switching from Developer mode to **Project Manager Verification Mode** (Phase 5 & Phase 6), your job is to **try to prove the change did NOT work** until live runtime evidence forces you to admit it passed.

---

## 1. The 9 Classic LLM Adherence Traps (Check Every Single One!)

| Trap | What Goes Wrong | Mandatory Countermeasure |
|---|---|---|
| **1. "Looks Very Similar" No-Op** | Code was edited, compiled, and looked right on paper — yet the running UI looks almost identical to before (e.g., overridden CSS specificity, parent container inflating height, intrinsic image height overriding `Height`, or wrong template/view edited). | Always compare the **Phase 1 BEFORE screenshot** and **Phase 5 AFTER screenshot** side-by-side via `read_file` (and attach them via `ta_record_check` so they appear side-by-side in the Side Pane drawer's **Spec & Diff** tab). Measure actual rendered pixel dimensions/margins when spacing, sizing, borders, or bars are part of the ask! |
| **2. Wrong Entrypoint / Stale Binary** | Edited one app binary/bundle (e.g., Studio) while the user launches another (e.g., Launcher or installed `/Applications/App.app`), or inspected a cached browser tab / stale dev server. | Always confirm the PID, binary timestamp/path, or dev-server rebuild timestamp BEFORE capturing AFTER evidence. If an app installs to `/Applications` or a bundle dir, test the actual deployed artifact too! |
| **3. Testing Only One State** | Verified the fix in a windowed 16:9 idle state, missing that it breaks on **video open**, **during playback**, **when paused**, **when maximized/fullscreen**, **on non-16:9 content**, or **at mobile/narrow width / 150% DPI**. | Test EVERY state mentioned or implied by the prompt: open, active/playing, paused, resized, maximized/fullscreen, secondary tabs, dark/light, desktop + narrow/mobile/side-pane. |
| **4. Reading Code Instead of Running the App** | Declaring "PASS — verified `Height="32"` in XAML/CSS" or "updated component / unit test passed" without visually checking the live rendered frame. | **Forbidden.** Every visual/UI/interactive requirement MUST have live runtime evidence (screenshot + pixel/DOM check or real interactive test). Both `ta_record_check` and `adherence-ledger.mjs` reject static excuses and 0-byte screenshots automatically. |
| **5. Quietly Dropping "Small" Clauses** | Fixing the 2 big items in a 5-part user message and silently forgetting clause #4 ("also make sure buttons sit flush right"). | Decompose EVERY clause into its own `REQ-XX` in Phase 2 and audit them one by one in `ta_add_requirement` / `ta_record_check`. |
| **6. Softening the Requirement** | Seeing a partial fix (e.g., smaller black bars instead of ZERO black bars, or box slightly shorter instead of tightly hugging buttons) and calling it "much improved — PASS". | Compare strictly against the user's **verbatim words** in `REQ-XX`. Partial = `FAIL` → fix and loop! |
| **7. Collateral UI Drift** | Fixing one panel accidentally collapses a sidebar on maximize, shifts a header, breaks responsive wrapping, or changes colors/borders elsewhere. | Compare AFTER screenshots of adjacent & unchanged areas against Phase 1 BEFORE screenshots and log a `ui-drift` audit via `ta_record_regression`. |
| **8. Silent Feature Regression** | Fixing layout breaks keyboard shortcuts (Spacebar/Arrows), focus handling, drag-and-drop, clicks, tabs, modals, or saved settings. | Re-run every existing feature inventoried in Phase 1 Baseline and log a `feature` regression audit via `ta_record_regression`. |
| **9. Unread User Side Pane Feedback** | The user added a new task, posted a note in **Thread & Notes**, or clicked **Flag Needs Fix** inside the Task Adherence PM Side Pane while you were coding, and you never checked before sign-off. | Always check `ta_evaluate_gate` (or `adherence-ledger.mjs status`) before Phase 6 sign-off so every user-added task, note, and `Needs Fix` flag is addressed live. |

---

## 2. How to Capture Real BEFORE & AFTER Evidence by Platform

### A. Web Apps & Websites
1. Launch or connect to the **real running dev/preview server** (confirm fresh build/HMR or hard-reload with cache disabled).
2. Use the browser subagent, Playwright, headless Chrome CDP, or Chrome DevTools MCP to:
   - Capture full-page and target-element screenshots at **desktop** (e.g., `1440×900`) AND **side-pane / mobile** (e.g., `740×860` / `390×844`) viewports.
   - Read actual computed layout geometry (`getBoundingClientRect()`, `getComputedStyle()`, `scrollWidth <= clientWidth` overflow check) for spacing, alignment, height, or flush-edge requirements.
   - Exercise real clicks, hovers, keyboard navigation (`Tab`, `Space`, `Enter`, `Escape`, arrow keys), form submissions, and modals; check `console.error` and failed network requests (`0` new errors).
3. Inspect EVERY captured screenshot directly with `read_file`.

### B. macOS Desktop Apps (Swift / AppKit / SwiftUI / Avalonia / Electron)
1. Confirm you built and launched the **exact target bundle/binary** (check `ls -l` timestamp on the `.app` executable; kill any stale running instances first).
2. Launch the real app with realistic inputs (e.g., real files, non-16:9 media, folder open, double-click/CLI launch).
3. Capture real window screenshots via `screencapture -l <CGWindowID>` (or Accessibility/XCUITest) across:
   - Initial open state (wait 3–5 seconds to prove UI does NOT auto-hide or vanish!)
   - Active/playing & paused states
   - Windowed AND maximized / full-screen states
   - Switching modes/tabs back and forth (checking for flicker, missing sidebars, or lost controls)
4. For quantitative UI bugs (black bars, border alignment, button box padding, flush edges), run a quick Python/Pillow pixel probe on the captured PNG to measure exact border rows, box height in logical `pt`, and margins — **then visually inspect the PNG with `read_file` too!**

### C. Windows Desktop Apps (WinUI 3 / WPF / Electron / Native)
1. Confirm freshly built binary & zero stale background processes.
2. Capture live windows (Windows Graphics Capture / `BitBlt` / FlaUI UIA3) at **BOTH 100% AND 150%/200% DPI** if layout/sizing is touched.
3. Test windowed, maximized (`Win+Up`), and full-screen (`F11`) states, plus real keyboard focus tests (click controls, then press `Space` / arrows to prove controls don't steal transport keys).
4. Inspect every screenshot with `read_file` and verify pixel/DIP measurements.

### D. CLI / Backend / Non-UI Tasks
Even without a GUI, follow the exact same PM mindset:
1. **Baseline:** Capture exact current command outputs, API responses, schemas, or existing test pass counts BEFORE editing.
2. **After:** Run the real built CLI / endpoint / pipeline end-to-end with realistic inputs (not mocks alone!) and compare actual outputs against every `REQ-XX` pass condition.
3. **Regression:** Re-run existing test suites and smoke-test unchanged commands/endpoints.

---

## 3. The Mandatory Fix → Rebuild → Re-Capture → Re-Verify Loop

Whenever ANY `REQ-XX` or regression check fails during Phase 5 or Phase 6:

```text
  ┌───────────────────────────────────────────────────────────┐
  │ 1. Inspect FAIL screenshot / runtime log carefully        │
  │ 2. Identify WHY the previous change didn't take effect    │
  │    (don't guess — verify in layout/DOM/code)              │
  │ 3. Apply targeted fix                                     │
  │ 4. Rebuild & restart the ACTUAL app/server                │
  │ 5. Capture FRESH AFTER screenshot (new filename / round   │
  │    number so you never inspect an old image!)             │
  │ 6. Compare BEFORE vs FRESH AFTER via read_file            │
  │ 7. Record check via `ta_record_check` + refresh Side Pane │
  │    via `open_task_adherence`                              │
  └──────────────────────┬────────────────────────────────────┘
                         │
            Still ANY FAIL or drift? ──YES──► Loop again!
                         │
                        NO (100% PASS)
                         ▼
       Run `ta_evaluate_gate` (all 6 gates PASS) -> Sign off!
```

> **Pro Tip on Screenshot Naming:** Always include the verification round in filenames (e.g., `before_pro_toolstrip.png`, `after_r1_pro_toolstrip.png`, `after_r2_pro_toolstrip.png`) so you can never accidentally read a stale Round 1 screenshot after a Round 2 fix!

---

## 4. Two-Way Thread Control Inside Antigravity's Native MCP App

When **Task Adherence PM** is open in a conversation's **Side Pane** (`aux_pane`, badge shows `Thread Connected`):

1. **Live Thread Messages (`app.sendMessage`):**
   - Clicking **Work in Thread →** on any card/drawer logs a kickoff note and sends the requirement's verbatim quote, criteria, and runtime verification method straight into the active Antigravity conversation.
   - Replying inside a requirement's **Thread & Notes** drawer persists the note to the ledger AND sends it directly to Antigravity so you can steer fixes without leaving the board.
   - Clicking **Approve & Continue Thread →** on the Phase 3 Alignment Banner records Gate `G2` approval and immediately prompts Antigravity to begin Phase 4 implementation.
   - Clicking **Flag Needs Fix** records a `FAIL` or `PARTIAL` round with your reason and triggers a Fix & Re-Verify loop directly in the thread.
   - Clicking **Run Audit in Thread →** in **Live Gates** asks Antigravity to run the remaining verification & regression checks to clear open blockers.
2. **Context Pinning (`app.updateModelContext`):** Clicking **Pin Context** attaches the focused `REQ-XX` spec, status, and latest runtime evidence to your next manual chat turn without sending an immediate message.
3. **Strict-CSP Visual Diffs (`ta_get_screenshot`):** Antigravity MCP Apps run inside an isolated `default-src 'none'` sandbox. Registered BEFORE and AFTER PNGs are loaded on demand through the app-only allowlisted tool `ta_get_screenshot` as `data:image/*;base64,...` URIs — keeping `open_task_adherence` payloads slim while enforcing strict file allowlisting.
4. **Hard Anti-Cheat Guardrails:** Dragging a card into **Verified (Pass)** does NOT bypass Gate `G4` — it opens the **Record Check** form where static excuses are rejected by the exact same `validateEvidence()` rules enforced on the server and CLI.

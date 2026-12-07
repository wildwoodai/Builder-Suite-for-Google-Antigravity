---
name: master-qa-loop-web
description: >-
  Web app, SPA, and PWA QA and guarded fix loop (React, Next.js, Vue, Svelte).
  Unifies zero-dep Chrome CDP/Playwright driving, computed-DOM UI craft and
  frosted-optics auditing with 2x 1:1 crops, video/rAF telemetry, and
  everystate/Ephyra web state testing. Don't use for native desktop/iOS apps.
---

# Master QA Loop — Web Apps, SPAs & PWAs (`/master-qa-loop-web`)

Platform execution playbook for modern web apps (React, Next.js, Vue, Svelte, WebGL/Canvas, PWAs), backed by the unified gate and fix loop in [master-qa-loop](../master-qa-loop/SKILL.md).

## Shared Core, Drivers & References (Load On Demand)

- **Core & Swarm:** [master-qa-loop](../master-qa-loop/SKILL.md), [SWARM-TOPOLOGY.md](../master-qa-loop/references/SWARM-TOPOLOGY.md), [FIX-LOOP-AND-OSCILLATION.md](../master-qa-loop/references/FIX-LOOP-AND-OSCILLATION.md)
- **Pillars & Dashboard:** [UI-ADHERENCE-PROTOCOL.md](../master-qa-loop/references/UI-ADHERENCE-PROTOCOL.md), [STATE-AND-PBT-PROTOCOL.md](../master-qa-loop/references/STATE-AND-PBT-PROTOCOL.md), [DASHBOARD-PROTOCOL.md](../master-qa-loop/references/DASHBOARD-PROTOCOL.md), [CHECKER-BRIEF.md](../master-qa-loop/references/CHECKER-BRIEF.md)
- **Web Drivers:** `$HOME/.gemini/config/plugins/master-qa-loop/scripts/drivers/web/driver.mjs`, `cdp-client.mjs`, `dom-measure.mjs`
- **Video Detector:** `$HOME/.gemini/config/plugins/master-qa-loop/scripts/detectors/temporal-video-audit.py`

---

## Step 0 · Web Preflight, Target Parity & Parallel Sharding

1. **Driver Preflight:** Verify local Chrome CDP binary and optional Playwright runtime:
   ```sh
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" manifest --verify --json
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" driver-preflight --platform web --json
   ```
2. **Production / Preview Parity:** Test against the actual built preview/production server (`vite preview`, `next start`, or staging URL) and pin `--build-id <git-sha-or-release>` at `mqa start`. Never judge a stale dev server or cached build artifacts.
3. **Open Native MCP App Dashboard:** Call `mqa_open_dashboard` (`master-qa-loop_mqa`) with `{ "project": "<dir>", "session": "<sessionDir>" }` to live-track findings in the Midnight Frosted Side Pane (optional CLI fallback: `mqa dashboard --project "<dir>" --session "<sessionDir>" --port 0 --json`).
4. **Parallel Headless Sharding:** Unlike single-seat desktop apps, headless Chrome CDP and Playwright run safely in parallel. Fan out routes across 3–4 isolated shards via `run_workflow` (`parallel`, `model="inherit"`, ephemeral `--remote-debugging-port` + temp `--user-data-dir`), wrapping per-shard errors inside the JSON `schema` so one broken route never cancels sibling shards.
5. **Session Start & Profile Pinning:** Set `"platform": "web"` plus `base_url`, `routes`, and `viewports` in `.qa/master-qa-loop/profile.json`, then open Round 0 with pinned `--build-id`:
   ```sh
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" lint --project "<dir>" --json
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" start --project "<dir>" \
     --run "<sessionDir>/round-0" --build-id "<git-sha>"
   ```

---

## 1. High-Risk Web Failure Taxonomy

### Features & Always-On Signals
- Uncaught `pageerror`, `console.error`, failed HTTP `4xx`/`5xx`, and unhandled promise rejections.
- Broken form validation, unexpected `alert`/`confirm` dialogs, keyboard-only (`Tab`/`Enter`/`Escape`) dead ends, and Back/Forward/hard-reload state loss.
- **Catcher:** `web/driver.mjs` (`Input.dispatchMouseEvent`/`dispatchKeyEvent` real pointer & keyboard — never `{ force: true }`) + `attachSignalCollector` -> `mqa record-feature`.

### Real-World Motion, Video & Runtime Telemetry
- FOUC, hydration layout shift (`CLS >= 0.05`), Long Animation Frames (LoAF `> 50ms`), and rAF frame drops/stalls.
- `<video>` `getVideoPlaybackQuality()` drops/stalls, modal/tab flicker, and scroll jank.
- **Catcher:** `WEB_TELEMETRY_INIT_SCRIPT` + Playwright `recordVideo` / CDP `Page.startScreencast` -> `temporal-video-audit.py` -> `mqa record-realworld`.

### Computed-DOM UI Craft & Frosted Optics
- Square `0px` inset headers inside padded cards, off-scale radii, and rectangular buttons inside `9999px` capsule bars.
- Wrapped 2-line pills with right dead space, padding asymmetry (`|pL-pR| > 2.5px`), uneven card rows or sibling buttons, and hollow upper-right headers.
- Horizontal overflow (`scrollWidth > innerWidth`), wrong rendered font fallback, low WCAG 2.1 contrast, `< 44px` mobile targets, and broken `prefers-reduced-transparency` / `overflow: clip` frosted optics.
- **Catcher:** `web/dom-measure.mjs` + CDP `CSS.getPlatformFontsForNode` + `document.fonts.ready` + `2x` Retina `1:1` violation/spotlight crops -> `mqa record-ui` + `mqa ui-lint`.

### Web State & Multi-Tab Concurrency (`everystate` + Ephyra)
- Out-of-order `fetch`/`AbortController` overwrites, React StrictMode double-effects, and optimistic rollback bugs.
- Multi-tab `localStorage`/`IndexedDB`/`BroadcastChannel` races, `F5` reload RAM-vs-storage desync, 401 token refresh storms, offline/SW staleness, and cross-account logout/login leaks.
- **Catcher:** `everystate` TLA+/PlusCal + Tier 1 persistent Node/Bun worker + WASM `conform_worker.mjs` + V8 `NODE_V8_COVERAGE` + Tier 2 multi-tab Playwright + `fault_proxy.py` (`--upstream` Tier 2.5) + `ConformObserver.ts` -> `mqa record-state`.

---

## 2. Deterministic Computed-DOM Audit & `2x` `1:1` Crops

Web exposes **100% deterministic computed styles and layout geometry**:
1. **Mandatory Viewport & State Matrix:** Sweep every route in `design-contract.json` across:
   - Desktop (`1440x900`), Narrow/Tablet (`900x900` / `768x1024`), and Mobile (`390x844`).
   - Light and Dark themes plus interactive states (active tabs, open dropdowns, accordions, modals, scrolled sticky bars).
2. **Frosted-Glass Preset:** For frosted-glass design systems, set `"extends": "midnight-frosted-ui"` in `design-contract.json` to enforce `1px` specular rims, zero RGB chromatic aberration, `overflow: clip` sticky shells, and reduced-transparency fallbacks.
3. **Record Measurements, Lint & Drift:**
   ```sh
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" ui-lint --project "<dir>" --run "<runDir>" --json
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" record-ui --project "<dir>" --run "<runDir>" \
     --measurement "<meas.json>" --screenshot "<shot.png>" --context "<ctx>"
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" ui-infer --project "<dir>" --run "<runDir>" --json
   ```
4. **Zoomed `2x` `1:1` Visual Inspection:** Inspect every exported `2x` `1:1` violation and spotlight crop via `read_file`, comparing round-numbered `r0_baseline_*` vs `r<N>_after_*` before logging advisory `mqa ui-note` items.
5. **Feature & Real-World Video Recording:** Record feature checks (with Expected -> Got blind readings) and video/rAF telemetry directly into the ledger:
   ```sh
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" record-feature --project "<dir>" \
     --run "<runDir>" --row "<rowId>" --observation "<obs.json>" --context "<ctx>"
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" record-realworld --project "<dir>" \
     --run "<runDir>" --case "<caseId>" --media "<mediaId>" --run-dir "<captureDir>" \
     --results "<results.json>" --context "<ctx>"
   ```

---

## 3. Web State Testing, DevTools Handoff & Browser Parity

1. **Two-Tier Web State Checking:** Run Tier 1 Node/Bun store worker + WASM `conform_worker.mjs` (~2–10 ms/call), then replay shrunk counterexamples in multi-tab Playwright with `fault_proxy.py` holding racy API endpoints deterministically (zero `sleep()`). Record via:
   ```sh
   node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" record-state --project "<dir>" --run "<runDir>" \
     --spec "<id>" --kind <tla|conform|pbt> --result "<res.json>" --context "<ctx>"
   ```
2. **Chrome DevTools MCP Deep Audits:** After conformance passes, pair with `a11y-debugging` (ARIA focus traps), `cookie-debugging` (`SameSite`/401 refresh loops), and `memory-leak-debugging` (20x modal/route heap snapshot diff).
3. **Browser Engine Honesty:** State plainly in reports that Playwright WebKit is not branded Apple Safari (`safaridriver` covers branded Safari); use `chrome` / `msedge` channels when verifying branded media codecs.

---

## 4. Guarded Fixing, Blind Verification & Release Gate

- Run `mqa ui-lint` immediately after every CSS/TSX/HTML edit inside `workspace: "share"` fixers (strictly `model: inherit`, **zero `git commit`**; export `.patch` only).
- Pass Layer-A `mqa patch-audit` + Layer-B `mqa-patch-reviewer`, land serially via `git apply` (revert via `git apply -R` on regression), verify F2P + TDAD `impact-map` RTS + zero `console_errors`/`http_errors`/`CLS` regressions.
- Finish every round with fresh non-forked `mqa-checker` (+ `mqa-state-auditor` in `Deep` mode) and `mqa verify-ledger`.

### Web Release Gate Verification
```sh
node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" verify-ledger --run "<runDir>" --json
node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" check --project "<dir>" --run "<runDir>" --json
node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" report --project "<dir>" --run "<runDir>"
```

### Web Exit Checklist
- [ ] Tested against built preview/production output with pinned `--build-id` (zero stale dev-server judgments).
- [ ] Zero uncaught `pageerror`, `console.error`, failed HTTP `4xx`/`5xx`, or unexpected modal dialogs across all shards.
- [ ] `CLS < 0.05`, zero Long Animation Frame (`> 50ms`) stalls, and zero `<video>` dropped-frame bursts.
- [ ] Desktop (`1440x900`), Narrow (`900x900`/`768x1024`), and Mobile (`390x844`) x Light/Dark computed-DOM checks + `2x` `1:1` crops inspected.
- [ ] All ready patches stored under `<runDir>/patches/` for owner YubiKey-signed commit; native MCP App dashboard (`mqa_open_dashboard`) updated to final state.

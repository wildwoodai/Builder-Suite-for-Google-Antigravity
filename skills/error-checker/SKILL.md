---
name: error-checker
description: >-
  Stage 3 of Builder Suite: app-type-adaptive, anti-self-grading 4-pillar QA
  (Features/Contracts, Real-World End-to-End Verification, UI Adherence, Formal
  State/PBT) and guarded patch fix loop across macOS, Web, iOS, Windows, and
  Backend/API/CLI projects with blind independent verifiers and SHA-256
  hash-chained evidence inside Builder Suite's Side Pane.
---

# 3. Error Checker (`error-checker`)

Run an **app-type-adaptive**, anti-self-grading 4-pillar QA and guarded repair loop where **the agent building or fixing the app never decides whether it passed**. A deterministic gate (`$HOME/.gemini/config/plugins/builder-suite/engines/error-checker/scripts/mqa.mjs`) writes all evidence to a SHA-256 hash-chained ledger, **Builder Suite → 3. Error Checker** renders plain-English status, decisions, and evidence in Antigravity's Side Pane, and fresh-context read-only blind verifiers (`ec-checker`, `ec-patch-reviewer`, `ec-state-auditor`) audit every result.

---

## App-Type-Adaptive 4-Pillar Matrix (Works on ALL App Types)

Error Checker automatically adapts its 4 pillars to what your project actually is — **never forcing video-player checks onto web apps, productivity apps, or backend services**:

| App Type | Pillar 1 · Features / Contracts | Pillar 2 · Real-World Verification | Pillar 3 · UI Adherence | Pillar 4 · Formal State & PBT |
|---|---|---|---|---|
| **Web Apps / SPAs / PWAs** (`platform-web.md`) | Live Chrome/Playwright interactive flows (`feature-map.json`), zero `console.error` / `pageerror` / HTTP `4xx–5xx` | Browser rAF smoothness, `CLS < 0.05`, LoAF stalls (`real-world.json` keeps `cases: []` unless testing `<video>`/Canvas/WebGL) | Computed-DOM audit across Desktop/Narrow/Mobile + Light/Dark + `2x` `1:1` crops (`design-contract.json`) | Multi-tab, `fetch`/`AbortController`, storage/reload & auth invariants (`everystate` + Node/Playwright PBT) |
| **Desktop UI Apps (macOS / Windows)** (`platform-macos.md` / `platform-windows.md`) | Real AX / UIA3 clicks, shortcuts, menus, dialogs, resize & clean relaunch persistence (`feature-map.json`) | Interactive sessions & OS crash/hang/modal signals (`real-world.json` keeps `cases: []` unless testing video/canvas/3D) | Display-P3 / Per-Monitor-V2 DPI, `ui-lint`, `2x` `1:1` crops (`design-contract.json`) | Multi-window, undo, file-lock/sandbox, sheet re-entrancy & crash recovery (`everystate` + SwiftPM/`.NET`/Rust PBT) |
| **Mobile Apps (iOS / iPadOS)** (`platform-ios.md`) | XCUITest tap/swipe/deep-link/cold-kill restoration (`feature-map.json`) | Simulator interactive sessions (plus `recordVideo` VFR audit if testing video or heavy animations) | `>= 44pt` touch floor, `AX5` Dynamic Type, Safe Area / Dynamic Island, Display-P3 (`design-contract.json`) | Multi-touch races, `@MainActor` re-entrancy, Jetsam kill & offline sync (`everystate` + SwiftPM/XCUITest) |
| **Video / Media / Canvas / 3D / Game Apps** *(Opt-in on any GUI platform)* | All platform feature & shortcut checks | **Opt-in 60fps continuous temporal video audit** (`templates/presets/media-video-real-world.json` + `temporal-video-audit.py` + `known_bad`/`known_good` fixtures) | Full platform UI & viewport/ROI adherence | Seek/playback/render-surface epoch & frame-lifecycle invariants |
| **Backend Services / APIs / CLIs / Workers / Libraries** (`platform-backend.md`) | Live HTTP API & CLI invocations with `data`/`log` assertions (`feature-map.json`) | Realistic end-to-end workloads, latency/error/leak checks (`real-world.json` keeps `cases: []`; zero GUI/video) | Optional / skipped (`design-contract.json` keeps `rules: []`) — or verify JSON/CLI output schemas | Exhaustive TLA+/PBT concurrency, idempotency, DB/file crash safety & security invariants (`everystate` + Ephyra/Hypothesis/`fast-check`) |

---

## Platform Playbooks (Load Matching Confirmed Platform)

Read the matching platform reference for the confirmed project platform:
- **macOS Desktop:** [references/platform-macos.md](./references/platform-macos.md)
- **Web App / SPA / PWA:** [references/platform-web.md](./references/platform-web.md)
- **iOS / iPadOS Simulator:** [references/platform-ios.md](./references/platform-ios.md)
- **Windows Desktop:** [references/platform-windows.md](./references/platform-windows.md)
- **Backend / API / CLI / Library:** [references/platform-backend.md](./references/platform-backend.md)

---

## Respecting Builder Suite Scope (`task-area` vs `entire-app`) & Mode

Check the confirmed `workflow.errorCheckerScope` and `workflow.errorCheckerMode`:
- **`task-area` (Feature / Changed Area Only):**
  - Collect all `touchedFiles` from **1. Feature Builder** and/or `files_changed` from **2. Optimizer** (or `customFocusArea`).
  - Run `mqa impact-map --project "<dir>" --files "<csv>" --json` to compute the exact impacted feature rows, UI design rules, real-world workflows (if enabled), and state specs — plus impacted protected neighbors.
  - Execute the applicable checks, guarded fix loop, and blind `ec-checker` verification scoped cleanly to that impacted set.
- **`entire-app` (Entire App):**
  - Execute full-app verification across all pillars applicable to this project type.
- **Modes:** `loop` (Full QA + Guarded Fix Loop), `check` (Check-only sweep, zero edits), `baseline` (Map & lock Round 0 baseline for owner approval).
- **Explicit Max Fix Rounds Cap (`workflow.errorCheckerMaxRounds`):** In `loop` mode, strictly honor `workflow.errorCheckerMaxRounds` (default `3`, range `1–10`) across **all** fix-and-re-audit cycles combined (including `ec-checker` and `ec-state-auditor`). Never loop endlessly chasing static-parser or exotic-syntax edge cases: if the same bug class re-opens across `>= 2` consecutive audit rounds, pivot once to a fail-closed architectural boundary or stop cleanly (`NEEDS_YOU` / `OUT_OF_BUDGET`), report exact remaining root causes and ledger evidence, and ask the user before continuing.

---

## Non-Negotiable Guardrails

1. **Strict Model Lock (`model: inherit`):** Every subagent (`ec-checker`, `ec-patch-reviewer`, `ec-state-auditor`), workflow agent, and swarm worker MUST inherit the user's selected model.
2. **Zero Autonomous `git commit`:** Export unified `.patch` files + SHA-256 digests under `<runDir>/patches/`; apply via `git apply` (revert via `git apply -R` on regression); hand clean patches to the owner for one hardware-signed commit.
3. **Locked Judging Surface:** `.qa/master-qa-loop/{profile,feature-map,design-contract,real-world,owner-decisions,diff-rules}.json`, `VERIFICATION.md`, existing tests/specs, and `engines/error-checker/scripts/*` are read-only during runs. Verify with `mqa manifest --verify` and `mqa verify-ledger`.
4. **Honest Verdicts Only:** Verdicts are `working`, `not-working`, `blocked`, `inconclusive`, or `untested`. Clean completion states: *"Nothing open that these checks can find."*
5. **Default Multi-Agent Execution (`/swarm` + `/teamwork`):** Unless `workflow.orchestrationMode === "single"`, **explicitly invoke native `/swarm` (`swarm` tool, omitting `model`) by default** per [references/SWARM-TOPOLOGY.md](./references/SWARM-TOPOLOGY.md): shard discovery/web/backend/state checks across parallel read-only workers, run disjoint-cause fixers in isolated `workspace: "share"` workers (channel `#fixes`, exporting `.patch` files only — never `git commit`), and run fresh non-forked blind verifiers (`ec-checker`, `ec-patch-reviewer`, `ec-state-auditor` in `#verify`). When `workflow.orchestrationMode` is `teamwork` (or for deep multi-pillar sweeps under `swarm-teamwork`), you may delegate read-only multi-pillar discovery or isolated fix planning via `invoke_subagent(TypeName="teamwork", Model="inherit", Prompt="[skip-interview] ...")` while preserving the strict blind-verifier firewall and single-seat desktop HID lock.

---

## End-to-End Procedure (`engines/error-checker/scripts/mqa.mjs`)

```bash
MQA="$HOME/.gemini/config/plugins/builder-suite/engines/error-checker/scripts/mqa.mjs"
MANIFEST="$HOME/.gemini/config/plugins/builder-suite/engines/error-checker/MANIFEST.sha256"
WEB_SUITE="$HOME/.gemini/config/plugins/builder-suite/engines/error-checker/scripts/run-web-suite.mjs"
```

1. **Preflight, Layer 2 Security Pre-Scan & Open Side Pane:**
   - Run `node "$MQA" manifest --verify --file "$MANIFEST" --json` and `node "$MQA" driver-preflight --platform <macos|web|ios|windows|backend> --json`.
   - **Layer 2 Deterministic SAST/SCA Pre-Review (Before Spawning LLM Reviewers):** Run:
     ```bash
     node "$MQA" security-scan --project "<dir>" [--files "<csv>"] [--sca] --json
     ```
     Catch secret leaks, shell/command injection, unsafe `eval`/`javascript:`, and path-containment bugs deterministically at zero LLM cost before invoking `ec-checker` or `ec-patch-reviewer`.
   - Initialize Round 0 (`mqa init --project "<dir>" --run "<sessionDir>/round-0"` — add `--build-id "<git-sha>"` for URL artifacts).
   - Call `open_builder_suite({ screen: "error-checker", subview: "overview" })` and stream live progress via `bs_update_progress(tool="error-checker", ...)`.
2. **Round 0 Baseline & Applicable-Pillar Evidence Capture:**
   - **Deterministic Web Runner (`run-web-suite.mjs`):** For Web apps (`platform: web`), run `node "$WEB_SUITE" --project "<dir>" --run "<roundDir>" --url "<baseUrl>" [--routes-file "<json>"] [--variants "desktop,narrow,mobile"] --json` to execute `mqa ui-lint`, headless Chrome CDP `measureDom` + `record-ui`, declarative feature steps (`record-feature` + `record-reading`), and `ui-infer` deterministically — do NOT rewrite bespoke CDP harness glue from scratch.
   - Execute Features/Contracts (`record-feature` + blind `record-reading`), applicable UI Adherence (`record-ui`, `ui-lint`, `ui-infer`, `ui-note` — skipped for headless backend/CLI), applicable State/PBT (`record-state`), and opt-in Real-World 60fps Video (`record-realworld` — ONLY when `real-world.json` defines media/video cases).
   - Run fresh non-forked `ec-checker` → lock Round 0 working items via `mqa baseline` → run `mqa triage`.
3. **Guarded Fix Loop (if mode is `loop`, capped at `workflow.errorCheckerMaxRounds`, default `3`):**
   - Load [references/FIX-LOOP-AND-OSCILLATION.md](./references/FIX-LOOP-AND-OSCILLATION.md) and [references/SWARM-TOPOLOGY.md](./references/SWARM-TOPOLOGY.md).
   - **Round 1 (Single Targeted Fix per Disjoint Root Cause):** Record `fix-plan` & `record-f2p-proof`, produce isolated `.patch` files audited by Layer-2 `mqa security-scan` + Layer-A `mqa patch-audit` + fresh Layer-B `ec-patch-reviewer`, apply serially via `git apply` (reversing on any protected regression), verify via fresh blind `ec-checker`, and query `mqa loop-status` after each attempt.
   - **Round 2+ Stubborn Bug Parallel Worktree Tournament:** If a root cause survives Round 1 (fails blind `ec-checker` re-run or causes a regression), escalate in Round 2+ to **2–3 parallel `workspace: "share"` fixer workers** via `swarm(action="add", ...)` — always **omitting `model`** (`model: inherit`) and sharing `bs_get_context_map` — each exploring a distinct competing root-cause hypothesis and exporting a clean `.patch` before `swarm(action="kill")`. Invoke fresh non-forked **`ec-patch-reviewer`** in **Multi-Candidate Tournament Judging Mode** (locked issue record + candidate `.patch` files ONLY, ZERO fixer rationales) to disqualify hacks and pick ONE winning patch (or `REJECT_ALL`), then apply the winner serially via `git apply` and verify live with fresh blind `ec-checker`.
   - **Cap & Convergence Enforcement:** Count every `ec-checker` and `ec-state-auditor` fix-and-re-audit cycle against `workflow.errorCheckerMaxRounds` (default `3`). If the same bug class re-opens in `>= 2` consecutive audit rounds (especially static regex/shell/lexer heuristics), stop patching individual permutations — pivot to a single fail-closed architectural boundary or stop cleanly (`NEEDS_YOU` / `OUT_OF_BUDGET`) and ask the user before running any additional rounds.
   - **Mandatory "Lock & Learn" Closure (After Every Verified Fix):** Once a fix passes blind `ec-checker`, run:
     ```bash
     node "$MQA" lock-and-learn --project "<dir>" --run "<roundDir>" --json
     ```
     Ensure every fixed root-cause bug class is locked with a regression test (closing any `regressionTestAudit` gaps), a `.qa/master-qa-loop/diff-rules.json` guardrail, and a concise `AGENTS.md` / `/learn` rule.
4. **Final Verification & Honest Report:**
   - Run `mqa verify-ledger`, `mqa check`, `mqa report`, clear live activity with `bs_update_progress(tool="error-checker", done=true, ...)`, and refresh `open_builder_suite({ screen: "error-checker", note: "- <short bullet 1>\n- <short bullet 2>\n- <short bullet 3>" })` using **2–4 crisp bullets (<= 100 chars each)** — never a prose paragraph.

---

## Optional Proactive Recipe · Recurring QA Smoke Watch (`/schedule`)

Pair Error Checker with Antigravity's native **`/schedule`** command (e.g., nightly or pre-release) in strictly read-only **`check` mode** (zero file edits, zero commits):
1. Run `node "$MQA" security-scan --project "<dir>" --json`.
2. Run `node "$WEB_SUITE" --project "<dir>" --run "<roundDir>" --url "<baseUrl>" --json` (for web apps) or the project's platform smoke checks + `node "$MQA" check`.
3. Report a concise pass/regression alert with exact evidence paths whenever a flow, UI rule, or security check regresses.

### References & Blind Verifier Agents (Load On Demand)
- [references/CHECKER-BRIEF.md](./references/CHECKER-BRIEF.md)
- [references/UI-ADHERENCE-PROTOCOL.md](./references/UI-ADHERENCE-PROTOCOL.md)
- [references/STATE-AND-PBT-PROTOCOL.md](./references/STATE-AND-PBT-PROTOCOL.md)
- [references/FIX-LOOP-AND-OSCILLATION.md](./references/FIX-LOOP-AND-OSCILLATION.md)
- [references/SWARM-TOPOLOGY.md](./references/SWARM-TOPOLOGY.md)
- [references/ESCAPE-AND-MEMORY-LOOP.md](./references/ESCAPE-AND-MEMORY-LOOP.md)
- [references/DASHBOARD-PROTOCOL.md](./references/DASHBOARD-PROTOCOL.md)
- Blind Read-Only Subagents: [ec-checker](../../agents/ec-checker.md), [ec-patch-reviewer](../../agents/ec-patch-reviewer.md), [ec-state-auditor](../../agents/ec-state-auditor.md)

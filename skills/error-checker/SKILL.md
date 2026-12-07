---
name: error-checker
description: >-
  Stage 3 of Builder Suite: anti-self-grading 4-pillar QA (Features, 60fps
  Real-World Video, UI Adherence, Formal State/PBT) and guarded patch fix loop
  across macOS, Web, iOS, and Windows apps with blind independent verifiers and
  SHA-256 hash-chained evidence inside Builder Suite's Side Pane.
---

# 3. Error Checker (`error-checker`)

Run an anti-self-grading, swarm-optimized 4-pillar QA and guarded repair loop where **the agent building or fixing the app never decides whether it passed**. A deterministic gate (`$HOME/.gemini/config/plugins/builder-suite/engines/error-checker/scripts/mqa.mjs`) writes all evidence to a SHA-256 hash-chained ledger, **Builder Suite → 3. Error Checker** renders live issue check-offs and evidence in Antigravity's Side Pane, and fresh-context read-only blind verifiers (`ec-checker`, `ec-patch-reviewer`, `ec-state-auditor`) audit every result.

---

## Platform Playbooks (Load Matching Confirmed Platform)

Read the matching platform reference for the confirmed project platform:
- **macOS Desktop:** [references/platform-macos.md](./references/platform-macos.md)
- **Web App / SPA / PWA:** [references/platform-web.md](./references/platform-web.md)
- **iOS / iPadOS Simulator:** [references/platform-ios.md](./references/platform-ios.md)
- **Windows Desktop:** [references/platform-windows.md](./references/platform-windows.md)

---

## Respecting Builder Suite Scope (`task-area` vs `entire-app`) & Mode

Check the confirmed `workflow.errorCheckerScope` and `workflow.errorCheckerMode`:
- **`task-area` (Feature / Changed Area Only):**
  - Collect all `touchedFiles` from **1. Feature Builder** and/or `files_changed` from **2. Optimizer** (or `customFocusArea`).
  - Run `mqa impact-map --project "<dir>" --files "<csv>" --json` to compute the exact impacted feature rows, UI design rules, real-world video workflows, and state specs — plus impacted protected neighbors.
  - Execute the 4-pillar checks, guarded fix loop, and blind `ec-checker` verification scoped cleanly to that impacted set (zero wasted cycles on unrelated subsystems!).
- **`entire-app` (Entire App):**
  - Execute full-app 4-pillar QA across every feature row, real-world workflow, UI design rule, and state/PBT invariant.
- **Modes:** `loop` (Full QA + Guarded Fix Loop), `check` (Check-only sweep, zero edits), `baseline` (Map & lock Round 0 baseline for owner approval).

---

## Non-Negotiable Guardrails

1. **Strict Model Lock (`model: inherit`):** Every subagent (`ec-checker`, `ec-patch-reviewer`, `ec-state-auditor`), workflow agent, and swarm worker MUST inherit the user's selected model.
2. **Zero Autonomous `git commit`:** Export unified `.patch` files + SHA-256 digests under `<runDir>/patches/`; apply via `git apply` (revert via `git apply -R` on regression); hand clean patches to the owner for one hardware-signed commit.
3. **Locked Judging Surface:** `.qa/master-qa-loop/{profile,feature-map,design-contract,real-world,owner-decisions,diff-rules}.json`, `VERIFICATION.md`, existing tests/specs, and `engines/error-checker/scripts/*` are read-only during runs. Verify with `mqa manifest --verify` and `mqa verify-ledger`.
4. **Honest Verdicts Only:** Verdicts are `working`, `not-working`, `blocked`, `inconclusive`, or `untested`. Clean completion states: *"Nothing open that these checks can find."*

---

## End-to-End Procedure (`engines/error-checker/scripts/mqa.mjs`)

```bash
MQA="$HOME/.gemini/config/plugins/builder-suite/engines/error-checker/scripts/mqa.mjs"
MANIFEST="$HOME/.gemini/config/plugins/builder-suite/engines/error-checker/MANIFEST.sha256"
```

1. **Preflight & Open Side Pane:**
   - Run `node "$MQA" manifest --verify --file "$MANIFEST" --json` and `node "$MQA" driver-preflight --platform <macos|web|ios|windows> --json`.
   - Initialize Round 0 (`mqa init --project "<dir>" --run "<sessionDir>/round-0"`).
   - Call `open_builder_suite({ screen: "error-checker", subview: "checklist" })`.
2. **Round 0 Baseline & 4-Pillar Evidence Capture:**
   - Execute Features (`record-feature` + blind `record-reading`), Real-World 60fps Video (`record-realworld`), UI Adherence (`record-ui`, `ui-lint`, `ui-infer`, `ui-note`), and State/PBT (`record-state`).
   - Run fresh non-forked `ec-checker` → lock Round 0 working items via `mqa baseline` → run `mqa triage`.
3. **Guarded Fix Loop (if mode is `loop`):**
   - Load [references/FIX-LOOP-AND-OSCILLATION.md](./references/FIX-LOOP-AND-OSCILLATION.md) and [references/SWARM-TOPOLOGY.md](./references/SWARM-TOPOLOGY.md).
   - Record `fix-plan` & `record-f2p-proof`, produce isolated `.patch` files audited by Layer-A `mqa patch-audit` + Layer-B `ec-patch-reviewer`, apply serially via `git apply` (reversing on any protected regression), and query `mqa loop-status` after each attempt.
4. **Final Verification & Honest Report:**
   - Run `mqa verify-ledger`, `mqa check`, `mqa report`, and refresh `open_builder_suite({ screen: "error-checker" })`.

### References & Blind Verifier Agents (Load On Demand)
- [references/CHECKER-BRIEF.md](./references/CHECKER-BRIEF.md)
- [references/UI-ADHERENCE-PROTOCOL.md](./references/UI-ADHERENCE-PROTOCOL.md)
- [references/STATE-AND-PBT-PROTOCOL.md](./references/STATE-AND-PBT-PROTOCOL.md)
- [references/FIX-LOOP-AND-OSCILLATION.md](./references/FIX-LOOP-AND-OSCILLATION.md)
- [references/SWARM-TOPOLOGY.md](./references/SWARM-TOPOLOGY.md)
- [references/ESCAPE-AND-MEMORY-LOOP.md](./references/ESCAPE-AND-MEMORY-LOOP.md)
- [references/DASHBOARD-PROTOCOL.md](./references/DASHBOARD-PROTOCOL.md)
- Blind Read-Only Subagents: [ec-checker](../../agents/ec-checker.md), [ec-patch-reviewer](../../agents/ec-patch-reviewer.md), [ec-state-auditor](../../agents/ec-state-auditor.md)

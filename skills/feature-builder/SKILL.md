---
name: feature-builder
description: >-
  Stage 1 of Builder Suite: enforces strict 6-gate Project-Manager task
  adherence so every single detail of a user's request is built, visually and
  behaviorally verified live in the running app or website, and proven free of
  unintended UI drift or broken features inside the Builder Suite Side Pane.
---

# 1. Feature Builder (`feature-builder`)

Treat every user request as a **scored acceptance benchmark** where **100% of requested items** must be proven complete on the real running app or website, with **zero unintended UI drift** and **zero broken existing features**, tracked live inside **Builder Suite → 1. Feature Builder** (`builder-suite_suite`).

> **Core Anti-Failure Rule:** Never mark a requirement done by reading code, trusting a clean build, or skimming a diff. Every requirement must pass live runtime/visual verification via `fb_record_check`.

---

## Native MCP Tools (`builder-suite_suite`)

- **Open / refresh Side Pane:** `open_builder_suite({ screen: "feature-builder", subview?: "board"|"table"|"gates"|"verified", focusId?: "REQ-01" })`
- **Phase 1 (Init & Baseline G1):** `fb_init_contract`, `fb_record_baseline`
- **Phase 2 (Atomic Contract G3):** `fb_add_requirement` *(include `touchedFiles` so downstream Optimizer & Error Checker know exact scope!)*
- **Phase 3 (Alignment Gate G2):** `fb_set_alignment`
- **Phase 4 (Live Transitions & Thread Notes):** `fb_update_requirement`, `fb_add_note`
- **Phase 5 (Runtime Verification Loop G4):** `fb_record_check`
- **Phase 6 (Regression Audits G5–G6 & Hard Gate):** `fb_record_regression`, `fb_evaluate_gate`

**CLI Fallback:** `$HOME/.gemini/config/plugins/builder-suite/engines/feature-builder/adherence-ledger.mjs`.

---

## Mandatory 6-Phase Workflow

1. **Phase 1 · Pre-Change Baseline (G1 — BEFORE Any Edits):**
   - Call `fb_init_contract({ title, target })`.
   - Run and inspect the current live app/website; capture real **BEFORE screenshots** of every affected view/state.
   - Document current UI geometry, working functionality, and `protectedAreas` via `fb_record_baseline`.
2. **Phase 2 · Atomic Benchmark Contract (G3):**
   - Break every clause of the user's request into atomic `REQ-01..REQ-N` items using `fb_add_requirement` (quote, measurable criteria, live verify method, priority, category, `beforeScreenshots`, `touchedFiles`).
   - Call `open_builder_suite({ screen: "feature-builder", subview: "board" })`.
   - See [references/CONTRACT-TEMPLATE.md](./references/CONTRACT-TEMPLATE.md).
3. **Phase 3 · Clarification, UI Options & Feature-Impact Alignment Gate (G2):**
   - Check ambiguity, unrequested UI visual decisions (present 2–3 concrete options if needed), and impacts on existing features.
   - Record with `fb_set_alignment({ status: "pending-user" | "approved" | "clear", ... })` and refresh `open_builder_suite`.
   - Fast-path to `clear` if 100% unambiguous with zero unrequested visual/feature changes.
4. **Phase 4 · Implementation With Live Side Pane Updates:**
   - Advance each requirement through `IN_PROGRESS` / `IN_REVIEW` with `fb_update_requirement`, keeping `touchedFiles` up to date for downstream Builder Suite handoff.
5. **Phase 5 · Looping PM Runtime Verification (G4):**
   - Read [references/PM-VERIFICATION-PLAYBOOK.md](./references/PM-VERIFICATION-PLAYBOOK.md).
   - Rebuild/restart the real app, exercise every `REQ-XX` interactively, capture fresh **AFTER screenshots**, visually diff BEFORE vs AFTER with `read_file`, and log via `fb_record_check`.
   - If ANY item is `FAIL` or `PARTIAL`, diagnose root cause, fix, rebuild, re-capture, and re-verify until 100% of `REQ-XX` pass.
6. **Phase 6 · UI-Drift (G5), Feature Regression (G6) & Hard Gate Sign-Off:**
   - Record `fb_record_regression` checks for both `ui-drift` and `feature` across all baseline protected areas.
   - Call `fb_evaluate_gate` and verify **6/6 Gates PASS** (`0` blockers).
   - Refresh `open_builder_suite({ screen: "feature-builder", subview: "verified" })`.
   - If **2. Optimizer** or **3. Error Checker** is queued next in the confirmed Builder Suite workflow, hand off the exact `touchedFiles` and `protectedAreas` cleanly!

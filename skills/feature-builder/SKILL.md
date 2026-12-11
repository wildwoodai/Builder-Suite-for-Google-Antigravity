---
name: feature-builder
description: >-
  Stage 1 of Builder Suite: enforces strict 6-gate Project-Manager task
  adherence across any app type (Web, macOS, Windows, Linux, iOS/Mobile, and
  Backend/API/CLI) so every detail of a user's request is built, verified live
  at runtime, and proven free of unintended UI/output drift or broken features
  inside the Builder Suite Side Pane.
---

# 1. Feature Builder (`feature-builder`)

Treat every user request as a **scored acceptance benchmark** across **any platform or app type** (Web/SaaS, macOS/Windows/Linux desktop, iOS/Mobile, or Backend/API/CLI/Library) where **100% of requested items** must be proven complete on the real running software, with **zero unintended UI or output-contract drift** and **zero broken existing features**, tracked live inside **Builder Suite → 1. Feature Builder** (`builder-suite_suite`).

> **Core Anti-Failure Rule:** Never mark a requirement done by reading code, trusting a clean build, or skimming a diff. Every requirement must pass live runtime verification via `fb_record_check`.
> **Default Multi-Agent Execution (`/swarm` + `/teamwork`):** Unless `workflow.orchestrationMode === "single"`, **explicitly invoke native `/swarm` (`swarm` tool, omitting `model`) by default** — splitting disjoint modules/requirements across parallel `workspace: "share"` implementers paired with an independent read-only runtime verifier (`workspace: "inherit"`) while the coordinator keeps `fb_*` + the Side Pane updated live. For large cross-cutting multi-subsystem features (when `orchestrationMode` is `swarm-teamwork` or `teamwork`), dispatch structured multi-agent build execution via `invoke_subagent(TypeName="teamwork", Model="inherit", Prompt="[skip-interview] ...")` (falling back to native `/swarm` if unavailable), then execute Phases 5–6 live verification and 6-gate sign-off in Builder Suite. Never run autonomous `git commit` inside workers or teamwork.

---

## Native MCP Tools (`builder-suite_suite`)

- **Open / refresh Side Pane:** `open_builder_suite({ screen: "feature-builder", subview?: "refine"|"table"|"board"|"gates"|"verified", focusId?: "REQ-01" })`
- **Phase 0 (In-UI Grill Me+ Refinement · `1. Refine`):** `fb_configure_refinement`, `fb_ask_refinement_question`, `fb_answer_refinement`, `fb_finalize_refinement`, `fb_approve_refinement`
- **Phase 1 (Init & Baseline G1):** `fb_init_contract`, `fb_record_baseline`
- **Phase 2 (Atomic Contract G3 · `2. Tasks`):** `fb_add_requirement` *(include `touchedFiles` so downstream Optimizer & Error Checker know exact scope!)*
- **Phase 3 (Alignment Gate G2/G3):** `fb_set_alignment`
- **Phase 4 (Live PM Task List & Thread Notes):** `fb_update_requirement`, `fb_add_note`
- **Phase 5 (Runtime Verification Loop G4):** `fb_record_check`
- **Phase 6 (Regression Audits G5–G6 & Hard Gate):** `fb_record_regression`, `fb_evaluate_gate`

**CLI Fallback:** `$HOME/.gemini/config/plugins/builder-suite/engines/feature-builder/adherence-ledger.mjs`.

---

## Mandatory Workflow (Phase 0 Refinement + 6-Gate Execution)

0. **Phase 0 · Optional In-UI Grill Me+ Task Refinement (`1. Refine`):**
   - Right after Setup (and Optimizer `1. Goals` / `2. Cloud` when Optimizer is also enabled), Builder Suite lands on **`1. Refine`** (`subview: "refine"`) so the user can choose either **Yes — Ask Me Refinement Questions** (`quick` 3–5 questions or `deep` full design tree) or **No — Skip Questions & Start Building** (`fb_configure_refinement`).
   - If the user opts into Grill Me+ (`refinement.status === "interviewing"`), read [references/GRILL-ME-REFINEMENT.md](./references/GRILL-ME-REFINEMENT.md) before pushing Question #1:
     - Call `bs_get_context_map` and inspect the relevant files first; attach concrete `file:line` discoveries in `codebaseFacts` so you never ask redundant questions the repo already answers.
     - Push **one focused question at a time** directly into the Side Pane via `fb_ask_refinement_question` (with dependency-ordered `branches`, codebase-grounded `whyItMatters`, 2–4 clickable `options` with `recommended: true` on the best choice, and `allowCustom: true`), refresh `open_builder_suite({ screen: "feature-builder", subview: "refine" })`, and pause cleanly with a 1-line chat note. **Never dump walls of questions into chat.**
     - Honor `mode` (`quick` vs `deep`), user fact overrides (`override-fact`), and immediate early stop (`finish-early` → stop asking and compile immediately).
     - Compile the **Refined Task Spec** (`title`, `goal`, `decisions`, `edgeCases`, `nonGoals`, `protectedAreas`, `proposedRequirements`) via `fb_finalize_refinement` and refresh `open_builder_suite({ screen: "feature-builder", subview: "refine" })`.
     - When the user clicks **Approve Spec & Start Building →** (`fb_approve_refinement`), Builder Suite automatically initializes the contract, seeds `REQ-01..REQ-N`, auto-approves Alignment Gate G2/G3, and opens **`2. Tasks`** (`subview: "table"`).
   - If the user clicks **Skip & Start Building →** (`refinement.status === "skipped"`), proceed directly to Phase 1 Baseline & Phase 2 Contract on `2. Tasks`.
1. **Phase 1 · Pre-Change Baseline (G1 — BEFORE Any Edits):**
   - Call `fb_init_contract({ title, target })` *(skip if Phase 0 `fb_approve_refinement` already initialized the active contract)*.
   - Run and inspect the current live software:
     - **GUI / Web / Desktop / Mobile apps:** Capture real **BEFORE screenshots** of every affected view/state and document current UI geometry, working functionality, and `protectedAreas` *(carrying forward every item in `refinement.spec.protectedAreas` if approved)*.
     - **Backend / API / CLI / Libraries:** Capture real **BEFORE command outputs, HTTP responses, exit codes, schemas, or existing test pass counts** (`screenshots` may be `[]`) and document unchanged endpoints/commands in `protectedAreas`.
   - Persist via `fb_record_baseline`.
2. **Phase 2 · Atomic Benchmark Contract (G3):**
   - Break every clause of the user's request into atomic `REQ-01..REQ-N` items using `fb_add_requirement` (quote, measurable criteria, live verify method, priority, category, `beforeScreenshots` when GUI, `touchedFiles`). *(If Phase 0 `fb_approve_refinement` already seeded `REQ-01..REQ-N`, inspect them and only add or refine requirements if baseline inspection surfaced extra clauses or `beforeScreenshots`.)*
   - Call `open_builder_suite({ screen: "feature-builder", subview: "table" })` so every task is visible in the **`2. Tasks`** PM to-do list.
   - See [references/CONTRACT-TEMPLATE.md](./references/CONTRACT-TEMPLATE.md).
3. **Phase 3 · Clarification, UI/API Options & Feature-Impact Alignment Gate (G2/G3):**
   - **Auto-Cleared Fast-Path:** If **`refinement.status === "approved"`**, Alignment Gate G2/G3 is **already satisfied** by the user-approved Refined Task Spec (`fb_approve_refinement` auto-recorded `alignment.status = "approved"`). **Skip redundant alignment questions** and proceed straight to Phase 4!
   - Otherwise (when Phase 0 was skipped), check ambiguity, unrequested visual or public-API design decisions (present 2–3 concrete options if needed), and impacts on existing features; record with `fb_set_alignment({ status: "pending-user" | "approved" | "clear", ... })` and refresh `open_builder_suite` (fast-path to `clear` if 100% unambiguous with zero unrequested visual/API/feature changes).
4. **Phase 4 · Implementation With Live `2. Tasks` PM To-Do List Updates:**
   - Keep **`2. Tasks`** (`subview: "table"`) live-updated as a real-time PM task list so the user can see exact execution status at a glance:
     - **`PENDING`** *(unchecked box)* — upcoming task not yet started.
     - **`IN_PROGRESS`** *(spinning status indicator)* — **always call `fb_update_requirement({ id, status: "IN_PROGRESS", touchedFiles })` BEFORE editing code for a requirement** (and refresh `open_builder_suite({ screen: "feature-builder", subview: "table" })`) so the Side Pane displays the live spinning indicator on the active task!
     - **`IN_REVIEW`** *(spinning status indicator)* — move to `IN_REVIEW` once code changes are ready for live runtime verification, keeping `touchedFiles` accurate for downstream Builder Suite handoff.
     - **`PASS`** *(green checkmark)* — **never** set `PASS` via `fb_update_requirement`; transition each task to `PASS` strictly via **`fb_record_check`** once live-verified in Phase 5 so the UI displays the verified green checkmark!
5. **Phase 5 · Looping PM Runtime Verification (G4):**
   - Read [references/PM-VERIFICATION-PLAYBOOK.md](./references/PM-VERIFICATION-PLAYBOOK.md).
   - Rebuild/restart the real app, server, or CLI; exercise every `REQ-XX` interactively (or end-to-end with realistic inputs); capture fresh **AFTER screenshots** (for UI) or raw runtime output/JSON evidence (for Backend/CLI), compare BEFORE vs AFTER, and log via `fb_record_check` (refreshing `open_builder_suite({ screen: "feature-builder", subview: "table" })` so each verified requirement turns to a **green checkmark** live!).
   - If ANY item is `FAIL` or `PARTIAL`, diagnose root cause, fix, rebuild, re-capture, and re-verify until 100% of `REQ-XX` pass.
6. **Phase 6 · UI / Output-Contract Drift (G5), Feature Regression (G6), Layer 2 Security Pre-Check & Hard Gate Sign-Off:**
   - Record `fb_record_regression` checks for both `ui-drift` (visual/layout drift for GUI/Web apps, or unintended CLI/JSON/API output-format drift for Backend/CLI projects) and `feature` across all baseline protected areas.
   - **Layer 2 Deterministic SAST/SCA Pre-Check (Zero LLM Cost):** Before calling `fb_evaluate_gate`, scan all touched files deterministically to catch hardcoded secret leaks, shell injection, unsafe `eval`/`javascript:`, or path-containment bugs:
     ```bash
     node "$HOME/.gemini/config/plugins/builder-suite/engines/error-checker/scripts/mqa.mjs" security-scan --project "<dir>" --files "<touchedFiles>" --json
     ```
     Fix any `critical` or `high` findings before evaluating gates.
   - Call `fb_evaluate_gate` and verify **6/6 Gates PASS** (`0` blockers) — passing all 6 gates automatically completes Builder Suite's live activity bar, and you should also call `bs_update_progress({ tool: "feature-builder", done: true, percent: 100, title: "All 6 Feature Builder Gates Passed ✓", message: "- ..." })` with a crisp bulleted sign-off.
   - **Lock & Learn:** Whenever Gates G4–G6 or `mqa security-scan` catch a recurring blind spot or bug class, lock in a permanent regression test, `.qa/master-qa-loop/diff-rules.json` guardrail, or concise `AGENTS.md` / `/learn` rule instead of relying on a one-off prompt tweak.
   - Refresh `open_builder_suite({ screen: "feature-builder", subview: "verified" })`.
   - If **2. Optimizer** or **3. Error Checker** is queued next in the confirmed Builder Suite workflow, hand off the exact `touchedFiles` and `protectedAreas` cleanly!

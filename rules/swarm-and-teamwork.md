---
trigger: model_decision
description: Default multi-agent orchestration rules when running Builder Suite for Google Antigravity (Feature Builder, Optimizer, or Error Checker) — enables native /swarm and /teamwork by default with strict model inheritance, file-conflict prevention, and signed-commit hygiene.
---

# Builder Suite Default Orchestration: Native `/swarm` + `/teamwork`

Whenever the user runs **Builder Suite for Google Antigravity** (`builder-suite`, `feature-builder`, `optimizer`, or `error-checker`), **use Antigravity's native `/swarm` (`swarm` tool) and `/teamwork` (`invoke_subagent(TypeName="teamwork")`) by default** — unless the user explicitly selected `Single Agent` mode on Builder Suite Screen 2 or asked for single-agent execution.

## 1. Explicit Tool Authorization & Conflict-Free Division of Labor

1. **Native `/swarm` (`swarm` tool — Default Live Multi-Worker Coordinator):**
   - This rule and the Builder Suite skills explicitly instruct you to call `swarm` by default for multi-part work.
   - Start cleanly with `swarm(action="title", title="Builder Suite · <project> · <stage>")`, then spawn focused workers with `swarm(action="add", name="<role>", brief="...", workspace="share"|"inherit")`.
   - Use `workspace: "share"` for parallel authors editing disjoint files, and `workspace: "inherit"` for read-only researchers, benchmarkers, and blind verifiers.
   - If `swarm_monitor` is in your available skills list, add a `monitor` worker; always end the turn that starts a swarm with the exact `open_board` string returned by `swarm`.
   - Keep the coordinator free to judge results, stream live updates via `bs_update_progress` + `open_builder_suite`, and respond promptly to the user.

2. **Antigravity `/teamwork` (`invoke_subagent(TypeName="teamwork", Model="inherit")` — Default Deep Autonomous Team):**
   - `teamwork` is hidden from the visible subagents list by Antigravity, but can be invoked directly via `invoke_subagent(TypeName="teamwork", Role="...", Model="inherit", Prompt="[skip-interview] ...")`.
   - **Always prefix the prompt with `[skip-interview]`** whenever Builder Suite has already confirmed the project, platform, scope, Git branch, or Optimizer goals — never force the user through a duplicate interview.
   - **Default `/teamwork` stages:**
     - **Optimizer Stage 3–4 (Autonomous DuoDiscover RL Loop):** Once the user confirms budget & goal on Stage 2 (`Confirm Budget & Launch Optimizer →`), dispatch the frozen optimization contract + campaign directory to `TypeName="teamwork"` (or run via `/swarm` if `orchestrationMode === "swarm"` or if `teamwork` returns unavailable).
     - **Feature Builder (Large Multi-Subsystem Builds):** For cross-cutting multi-module features, dispatch planning + parallel implementation through `TypeName="teamwork"` with `[skip-interview]`, then run Builder Suite's mandatory 6-gate live runtime verification (`fb_record_check`, `fb_record_regression`, `fb_evaluate_gate`).
   - **Graceful Fallback:** If `invoke_subagent(TypeName="teamwork", ...)` is unavailable in the host session, do **not** define a custom fake `teamwork` subagent — transparently execute the same multi-agent topology via native `/swarm` (`swarm` tool) and note the fallback concisely.

3. **Zero File-Collision Rule:**
   - Never run `/swarm` editing workers and a `/teamwork` editing team against overlapping files simultaneously. Either:
     - Use `/swarm` for live coordinated discovery, disjoint-file builds, and blind verification, and hand off self-contained heavy campaigns (e.g., Optimizer Stage 3–4) to `/teamwork`, OR
     - Assign strictly disjoint directories/worktrees.

4. **Shared Context Map Rule (`bs_get_context_map`):**
   - Call **`bs_get_context_map`** **once** before fanning out `/swarm` workers or dispatching `/teamwork` to generate/load the project's concise `<200`-line repo map (directories, exact build/test/lint commands, entrypoints, detected cloud services, and repo rules).
   - Include the context map path and key summary directly in every worker brief so every worker starts grounded without burning turns on redundant codebase scans.

5. **Smart Right-Sizing (Match Worker Count to Task Complexity):**
   - Keep `/swarm` + `/teamwork` as the default for multi-file, multi-lens, multi-pillar, or multi-stage work (and Round 2+ stubborn-bug parallel worktree tournaments).
   - Avoid fanning out 3–4 parallel workers on tiny, localized single-file edits or trivial 1-step lookups where one focused pass is faster, cleaner, and avoids coordination overhead.
   - Right-sizing adjusts worker count ONLY — **NEVER** downgrade, switch, or relax `model: inherit`.

## 2. Non-Negotiable Safety Guardrails

- **Strict Model Inheritance:** ALWAYS omit `model` on every `swarm(action="add", ...)` call, NEVER call `swarm(action="model", ...)`, and ALWAYS pass `Model: "inherit"` on `invoke_subagent(TypeName="teamwork", ...)`.
- **Zero Autonomous `git commit`:** Neither `/swarm` workers nor `/teamwork` teams may run `git commit`, `git tag`, or `--no-gpg-sign`. Export clean `.patch` artifacts or stage/land diffs into the confirmed working branch for the user's hardware-signed commit (and always save/land work from `workspace: "share"` BEFORE calling `swarm(action="kill")`).
- **Blind Verifier Firewall:** In Error Checker and Victory Audits, blind verifiers (`ec-checker`, `ec-patch-reviewer`, `ec-state-auditor`, `dd-victory-auditor`) MUST start fresh (NEVER `fork` from fixers/workers) and MUST NOT subscribe to `#fixes` or read fixer rationales.
- **Respect User Mode Overrides:** Honor `workflow.orchestrationMode` from `workflow.json`:
  - `swarm-teamwork` *(default)*: Use both `/swarm` and `/teamwork` as defined above.
  - `swarm`: Orchestrate exclusively via native `/swarm`.
  - `teamwork`: Delegate execution primarily to `invoke_subagent(TypeName="teamwork", Model="inherit")`.
  - `single`: Run sequentially in the current thread with no swarm/teamwork spawning.

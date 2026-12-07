---
name: builder-suite
description: >-
  Unified Antigravity MCP App workflow orchestrating 1. Feature Builder (6-gate
  prompt adherence & live verification), 2. Optimizer (Gemini 4 Neon lossless RL
  optimization with ROI forecasting), and 3. Error Checker (anti-self-grading
  4-pillar QA & guarded fix loop). Auto-detects the attached folder or GitHub
  repository and target platform, confirms them on Screen 1, lets the user pick
  any combination of the three tools with Task-Area vs. Entire-App scoping on
  Screen 2, and runs the confirmed pipeline live in the Side Pane.
---

# Builder Suite for Google Antigravity (`/builder-suite`)

Use this skill as the unified entrypoint for building, optimizing, and QA-verifying any project across **macOS, Windows, Linux, Web, iOS/Mobile, and Backend/API/CLI** using one cohesive native Antigravity MCP App (`builder-suite_suite`, styled in **Wildwood Design System v2027.4**). Everything works uniformly across both desktop and web apps (with native-binary-only add-ons such as the opt-in assembly optimizer automatically restricted to compiled executables).

> **Canonical Tool Order (Always Preserved):**
> 1. **Feature Builder** *(6-gate requirement building & live visual/runtime verification)*
> 2. **Optimizer** *(Gemini 4 Neon DuoDiscover RL optimization with Modest/Ambitious ROI & lossless parity)*
> 3. **Error Checker** *(App-type-adaptive, anti-self-grading 4-pillar QA: Features/Contracts, Real-World Verification, UI Adherence, Formal State/PBT + guarded patch fix loop)*

---

## Mandatory 2-Screen Confirmation Outset (Before Executing Any Tool)

### Screen 1 · Detect & Confirm Project + Platform
1. Immediately check whether this conversation has an attached workspace folder or a GitHub repository URL mentioned by the user.
2. Call **only** `open_builder_suite` (do **not** call `bs_detect_project` separately first—`open_builder_suite` already detects the project & platform automatically while preserving any existing confirmed workflow/campaign for this workspace):
   ```json
   open_builder_suite({
     "projectPath": "<attached workspace path if known>",
     "githubUrl": "<GitHub URL if provided by user>"
   })
   ```
   - **Omit `screen`** when opening/reopening Builder Suite so a new project automatically lands on **Screen 1 · Detect & Confirm Project + Platform**, while an already-confirmed project with an active pipeline or Optimizer targets resumes directly on its active workspace screen! (Only pass `"screen": "setup-project"` if the user explicitly asked to switch projects or re-run setup.)
   - The MCP server automatically queries attached workspace roots (`roots/list`) and inspects project manifests (`package.json`, `Package.swift`, `*.xcodeproj`, `Cargo.toml`, `*.csproj`, `.qa/master-qa-loop/profile.json`, git remote) — or queries GitHub repository metadata read-only — to identify the **Project Name** and **Platform** (`macos`, `web`, `ios`, `windows`, `backend`).
   - State the detected project name, platform, and active screen clearly to the user in chat. **Honest Side-Pane Note:** Antigravity auto-opens `open_builder_suite` in the Side Pane on first launch in a thread, but its host auto-open policy will not force-reopen a Side Pane tab the user previously closed in the same thread. Always add a brief one-line fallback note: *"If the Side Pane didn't pop open automatically, click the **`↗`** button on `open_builder_suite` above or open **Plugins → Builder Suite** in the Side Pane."*
3. If the project & platform are not yet confirmed on Screen 1, pause and let the user confirm them (which advances them automatically to Screen 2).

### Screen 2 · Choose Tools & Scope (1 → 2 → 3)
On Screen 2, the user chooses any combination of the three tools (all three, any pair, or any single tool independently):
- **1. Feature Builder** — enabled/disabled + optional task brief.
- **2. Optimizer** — enabled/disabled + **Scope**:
  - **`Task-Related Area Only`**: restrict Phase 00 discovery, hot-path profiling, and `--allowlist` to the modules/components/files affected by Feature Builder (or the user's focus area), while still guaranteeing zero regressions across the rest of the app.
  - **`Entire App`**: run full-app 3-lens discovery (`codebase`, `internal-resource`, `external-provider`).
- **3. Error Checker** — enabled/disabled + **Scope** & **Mode**:
  - **`Feature / Changed Area Only`**: focus QA checks, `mqa impact-map` RTS, UI adherence rules, and regression sweeps specifically on the aspects affected by Feature Builder (and Optimizer if enabled) plus impacted neighbors.
  - **`Entire App`**: run full-app 4-pillar QA adapted to the confirmed app type (Web, Desktop UI, Mobile, Video/Canvas/3D, or Backend/API/CLI).
  - Mode: `loop` (Full QA + Guarded Fix Loop), `check` (Check Only, zero edits), or `baseline` (Baseline Setup).
- **Working Git Branch** *(shown automatically for Git repositories right before Confirm)*:
  - **`Create a new branch`** *(default whenever any code-editing tool is enabled)* — keeps `main`/current branch clean, makes diff review & rollback effortless.
  - **`Work on current branch`** *(default when only read-only Error Checker `check` mode is selected)* — stays on the current branch without creating a new branch.
  - **`Switch to an existing branch`** — checks out the chosen local branch before making any edits.
- **Multi-Agent Execution Mode** *(default: **`Swarm + Teamwork`**)*:
  - **`Swarm + Teamwork` *(Default)*** — Explicitly invokes Antigravity's native `/swarm` (`swarm` tool) for parallel discovery, disjoint-module implementation, and blind verification, AND dispatches `/teamwork` (`invoke_subagent(TypeName="teamwork", Model="inherit")` with `[skip-interview]`) for heavy autonomous multi-role campaigns (such as Optimizer Stage 3–4 RL optimization and large cross-cutting builds).
  - **`/swarm Only`**, **`/teamwork Only`**, or **`Single Agent`** — optional overrides if the user prefers one orchestration engine or lower single-agent quota.

When the user clicks **`Confirm Tools & Begin Workflow →`**, the Side Pane persists `workflow.json` (`bs_confirm_workflow`, including `branchStrategy`, `targetBranch`, and `orchestrationMode`) and sends the exact confirmed pipeline + branch + multi-agent orchestration instruction straight into this thread via `app.sendMessage()`.

---

## Default Multi-Agent Execution (`/swarm` + `/teamwork`)

**EXPLICIT ORCHESTRATION INSTRUCTION:** Unless `workflow.orchestrationMode === "single"` (or the user asks for single-agent execution), Builder Suite **MUST use Antigravity's native `swarm` tool AND `invoke_subagent(TypeName="teamwork", Model="inherit")` by default** (see also [`rules/swarm-and-teamwork.md`](../../rules/swarm-and-teamwork.md)):
1. **Call `swarm` by default for multi-part live stages:**
   - Name the swarm (`swarm(action="title", title="Builder Suite · <Project>")`), spawn focused workers (`swarm(action="add", name="<role>", brief="...", workspace="share"|"inherit")` — **always omitting `model`** so every worker inherits the exact selected model), keep the coordinator free to update `bs_update_progress` + `open_builder_suite`, and share the exact `open_board` output with the user.
   - Use `workspace: "share"` for parallel authors editing disjoint files (exporting `.patch` diffs before `kill` — **never** `git commit`), and `workspace: "inherit"` for read-only auditors, benchmarkers, and blind verifiers.
2. **Call `invoke_subagent(TypeName="teamwork", Model="inherit")` by default for heavy autonomous campaigns:**
   - Always start the `Prompt` with `[skip-interview]` when Builder Suite already confirmed project/scope/branch/goals so the user is never double-interviewed.
   - Use `/teamwork` by default for **Optimizer Stage 3–4 autonomous RL optimization** (after budget approval) and **large multi-subsystem Feature Builder builds**.
   - If `TypeName="teamwork"` is temporarily unavailable in the host session, seamlessly execute via native `swarm` without defining a fake `teamwork` subagent.
3. **Never collide edits:** Never let `/swarm` authors and `/teamwork` authors modify overlapping files at the same time.

---

## Executing the Confirmed Pipeline

Once the user confirms their tool selection:
0. **Respect Confirmed Git Branch Choice First (Before Any File Edits):**
   - If the user chose **`Create a new branch`** (`branchStrategy === "new"`): create and switch to `targetBranch` (e.g., `git switch -c <targetBranch>`) before modifying any tracked files. (If there are uncommitted changes in the working tree, tell the user clearly and ensure changes are carried safely or ask before stashing/switching.)
   - If the user chose **`Switch to an existing branch`** (`branchStrategy === "existing"`): switch cleanly to `targetBranch` (checking working tree cleanliness first so uncommitted edits are never lost).
   - If the user chose **`Work on current branch`** (`branchStrategy === "current"`): remain on the active branch without switching.

Then execute ONLY the enabled stages in strict order **1 → 2 → 3**, streaming live progress with `bs_update_progress` and keeping the Side Pane refreshed via `open_builder_suite`:

### Stage 1 · Feature Builder *(if enabled)*
- Load the [`feature-builder`](../feature-builder/SKILL.md) skill and execute Phases 1–6 using `fb_*` MCP tools (`fb_init_contract`, `fb_record_baseline`, `fb_add_requirement`, `fb_set_alignment`, `fb_update_requirement`, `fb_record_check`, `fb_record_regression`, `fb_evaluate_gate`).
- **Scope Handoff Contract:** Record all modified files via `touchedFiles` on `fb_add_requirement` / `fb_update_requirement`. When all 6 gates (`G1–G6`) pass, automatically pass those `touchedFiles`, `protectedAreas`, and baseline screenshots forward to Stage 2 and/or Stage 3!

### Stage 2 · Optimizer *(if enabled)*
- Load the [`optimizer`](../optimizer/SKILL.md) skill and the matching platform playbook (`platform-macos.md`, `platform-windows.md`, `platform-ios.md`, `platform-web.md`, or `platform-backend.md`). *(Skip executable-only assembly add-ons on pure web JS/TS targets.)*
- **Mandatory Phase 00A → Phase 00B Research Gate (BEFORE proposing targets):**
  - **Phase 00A (Full Scoped Codebase Study):**
    - If `optimizerScope === "task-area"`: thoroughly map Feature Builder's `touchedFiles` / affected component area (or `customFocusArea`) plus direct callers as the discovery focus and `--allowlist` scope. Still verify surrounding features ($I_{\text{func}}$), UI ($I_{\text{UI}}$), and lossless quality ($I_{\text{qual}}$) across the app so nothing outside the task regresses.
    - If `optimizerScope === "entire-app"`: exhaustively audit the full codebase, runtime/build configs, dependencies, and SDK/API clients across all 3 lenses (`codebase`, `internal-resource`, `external-provider`).
  - **Phase 00B (Mandatory Very Deep External Research):** After finishing the codebase study, run multi-source external research (`search_web` + parallel read-only `research` subagents with `Model: "inherit"`) on SOTA lossless optimizations, official platform/runtime/compiler docs, papers, and external provider caching/cost docs tailored to the exact bottlenecks found — and persist `research_dossier.json` via `dd_campaign.py record-research` BEFORE calling `record-discovery` (machine-enforced).
- Keep the Side Pane updated via `bs_update_progress(tool="optimizer", ...)` and `open_builder_suite(screen="optimizer", subview=...)`.

### Stage 3 · Error Checker *(if enabled)*
- Load the [`error-checker`](../error-checker/SKILL.md) skill and the matching platform playbook (`platform-macos.md`, `platform-windows.md`, `platform-ios.md`, `platform-web.md`, or `platform-backend.md`).
- **Apply Confirmed Scope:**
  - If `errorCheckerScope === "task-area"`: pass all files modified by Feature Builder and/or Optimizer into `mqa impact-map --project "<dir>" --files "<csv>"`, map feature rows and UI rules targeting those screens/components + impacted neighbors, and run the confirmed mode (`loop`, `check`, or `baseline`) with blind `ec-checker` / `ec-patch-reviewer` verification.
  - If `errorCheckerScope === "entire-app"`: execute full-app QA across all pillars applicable to this project type (60fps continuous video auditing is opt-in only for media/video/canvas/3D apps; UI adherence is skipped for headless backend/CLI projects).
- Refresh the Side Pane via `open_builder_suite(screen="error-checker")` as issues are triaged, patched, and checked off live.

---

## Global Non-Negotiable Guardrails
1. **Strict Model Lock (`model: inherit`):** Never downgrade or switch models across any subagent, swarm worker, or workflow agent. Optimizer runs exclusively on Gemini 4 Neon (`model: inherit`).
2. **Zero Autonomous `git commit` / Zero Signing Bypass:** Never run `git commit`, `git tag`, or `--no-gpg-sign` inside automated loops. Export clean `.patch` artifacts for human-approved, hardware-signed commits.
3. **Zero Fake Evidence:** Feature Builder (`fb_record_check`), Optimizer (`dd_campaign.py record-eval`), and Error Checker (`mqa.mjs`) mechanically reject code-reading excuses and require live runtime evidence.
4. **Remote GitHub Repos:** If the user confirmed a GitHub repo URL that is not yet cloned locally, ask where they want it cloned (or clone into the active workspace) before modifying files.

---
name: builder-suite
description: >-
  Unified Antigravity MCP App workflow orchestrating 1. Feature Builder (6-gate
  prompt adherence & live verification), 2. Optimizer (Gemini 4 Neon lossless RL
  optimization with ROI forecasting), 3. Error Checker (anti-self-grading
  4-pillar QA & guarded fix loop), and 4. Security Audit (Web Apps Only —
  strictly defensive 360-degree OWASP Top 10:2025 / ASVS 5.0 wrap-around with
  access-point mapping, passive TLS/headers/DNS checks, and phased P0-P3
  hardening). Auto-detects the attached folder or GitHub repository and target
  platform, confirms them on Screen 1, lets the user pick any combination of
  the platform-applicable tools and scopes on Screen 2, and runs the confirmed
  pipeline live in the Side Pane.
---

# Builder Suite for Google Antigravity (`/builder-suite`)

Use this skill as the unified entrypoint for building, optimizing, QA-verifying, and security-auditing any project across **macOS, Windows, Linux, Web, iOS/Mobile, and Backend/API/CLI** using one cohesive native Antigravity MCP App (`builder-suite_suite`, styled in **Wildwood Design System v2027.4**). Everything works uniformly across both desktop and web apps (with native-binary-only add-ons such as the opt-in assembly optimizer automatically restricted to compiled executables, and **4. Security Audit** automatically shown exclusively for **Web Apps**).

> **Canonical Tool Order (Always Preserved):**
> 1. **Feature Builder** *(6-gate requirement building & live visual/runtime verification)*
> 2. **Optimizer** *(Gemini 4 Neon DuoDiscover RL optimization with Modest/Ambitious ROI & lossless parity)*
> 3. **Error Checker** *(App-type-adaptive, anti-self-grading 4-pillar QA: Features/Contracts, Real-World Verification, UI Adherence, Formal State/PBT + guarded patch fix loop)*
> 4. **Security Audit** *(Web Apps Only — strictly defensive 360° OWASP 2025 / ASVS 5.0 wrap-around via `security-audit`)*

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

### Screen 2 · Choose Tools & Scope (1 → 2 → 3 → 4)
On Screen 2, the user chooses any combination of the tools available for their confirmed platform (all enabled, any subset, or any single tool independently):
- **1. Feature Builder** — enabled/disabled + optional task brief.
- **2. Optimizer** — enabled/disabled + **Scope**:
  - **`Task-Related Area Only`**: restrict Phase 00 discovery, hot-path profiling, and `--allowlist` to the modules/components/files affected by Feature Builder (or the user's focus area), while still guaranteeing zero regressions across the rest of the app.
  - **`Entire App`**: run full-app 3-lens discovery (`codebase`, `internal-resource`, `external-provider`).
- **3. Error Checker** — enabled/disabled + **Scope** & **Mode**:
  - **`Feature / Changed Area Only`**: focus QA checks, `mqa impact-map` RTS, UI adherence rules, and regression sweeps specifically on the aspects affected by Feature Builder (and Optimizer if enabled) plus impacted neighbors.
  - **`Entire App`**: run full-app 4-pillar QA adapted to the confirmed app type (Web, Desktop UI, Mobile, Video/Canvas/3D, or Backend/API/CLI).
  - Mode: `loop` (Full QA + Guarded Fix Loop, bounded by **`errorCheckerMaxRounds`**, default `3`, range `1–10`), `check` (Check Only, zero edits), or `baseline` (Baseline Setup).
- **4. Security Audit** *(Web Apps Only — visible exclusively when `platform === "web"`; completely hidden on macOS, Windows, iOS, and Backend/CLI)* — enabled/disabled + **Scope**:
  - **`Codebase Only`** (`repo-only`): strictly defensive static source, access-point, secret, CI/CD, and config audit.
  - **`Codebase + Live URL`** (`repo-and-url`): full 360° wrap-around pairing static codebase analysis with strictly passive read-only HTTP/TLS/headers/cookies/CORS/HTML/DNS checks on a user-owned `https://` URL (or `http://localhost` local dev server).
  - **`Live URL Only`** (`url-only`): strictly passive live perimeter posture inspection only.
- **Working Git Branch** *(shown automatically for Git repositories right before Confirm)*:
  - **`Create a new branch`** *(default whenever any code-editing tool is enabled)* — keeps `main`/current branch clean, makes diff review & rollback effortless.
  - **`Work on current branch`** *(default when only read-only Error Checker `check` mode and/or read-only Security Audit is selected)* — stays on the current branch without creating a new branch.
  - **`Switch to an existing branch`** — checks out the chosen local branch before making any edits.
- **Multi-Agent Execution Mode** *(default: **`Swarm + Teamwork`**)*:
  - **`Swarm + Teamwork` *(Default)*** — Explicitly invokes Antigravity's native `/swarm` (`swarm` tool) for parallel discovery, disjoint-module implementation, and blind verification, AND dispatches `/teamwork` (`invoke_subagent(TypeName="teamwork", Model="inherit")` with `[skip-interview]`) for heavy autonomous multi-role campaigns (such as Optimizer Stage 3–4 RL optimization and large cross-cutting builds).
  - **`/swarm Only`**, **`/teamwork Only`**, or **`Single Agent`** — optional overrides if the user prefers one orchestration engine or lower single-agent quota.

### Exact Post-Setup & Post-Goals Outset Flow
Builder Suite collects upfront decisions cleanly — **one decision per screen** — before launching any build, discovery, or audit work:

> **`Screen 1 (Project & Platform)`** → **`Screen 2 (Tools & Branch)`** → *(if Optimizer is enabled & setup pending: **`2. Optimizer → 1. Goals`** → **`2. Cloud`** if Lower Costs → **`Benchmark`** setup (`subview: "benchmark-setup"`))* → **`1. Feature Builder → 1. Refine`** *(if Feature Builder is also enabled — asks whether to run an in-UI **Grill Me+** refinement interview or skip straight to building)* → **`2. Tasks`** *(live PM to-do list with green checks, active spinning status indicators, and upcoming unchecked boxes)* → downstream enabled stages (`2. Optimizer` `Targets` / `ROI` / `Benchmarks` / `Wins` → `3. Error Checker` → `4. Security Audit`).

- **Confirming Screen 2 (`bs_confirm_workflow`):** Persists `workflow.json` (including `securityAudit`, `securityAuditScope`, `securityAuditUrl`, `branchStrategy`, `targetBranch`, `orchestrationMode`, and `errorCheckerMaxRounds`):
  - If **2. Optimizer** is enabled and outset setup is pending (even when **1. Feature Builder** is also enabled), Screen 2 shows **`Confirm Tools & Pick Goals →`** and navigates straight through **`2. Optimizer → 1. Goals`** (`subview: "criteria"`) → **`2. Cloud`** (`subview: "cloud"`, when `Lower Costs` is checked) → **`Benchmark`** (`subview: "benchmark-setup"`, calling `opt_detect_benchmarks` so the user can pick existing benchmarks or build, calibrate, and 1-click SHA-256 hash-lock a custom benchmark harness via `opt_save_benchmark_plan` / `opt_approve_custom_benchmark`) without sending a premature build or discovery prompt. Once Optimizer goals, cloud baselines, and benchmark setup are confirmed (and any custom harness is `locked`) — if **1. Feature Builder** is enabled with no active contract and `refinement.status === "idle"` — Builder Suite routes directly to **`1. Feature Builder → 1. Refine`** since Feature Builder runs Stage 1 before Optimizer Stage 2 (`Targets` / `ROI` / `Benchmarks`).
  - Otherwise, if **1. Feature Builder** is enabled with no active contract and `refinement.status === "idle"`, Screen 2 shows **`Confirm Tools & Refine Task →`** and navigates straight to **`1. Feature Builder → 1. Refine`** (`subview: "refine"`).
  - Otherwise (no pending Goals or Refine step), the Side Pane immediately sends the exact confirmed pipeline + branch + multi-agent orchestration instruction into this thread via `app.sendMessage()`.

### Top-Bar Controls (`Refresh` & `Reset`) & Universal Live Progress
- **`Reset` Beside `Refresh` (`bs_reset_session`):** The top bar provides a **`Reset`** button right beside **`Refresh`**. Clicking **`Reset`** opens an in-app confirmation modal wired to `bs_reset_session` that cleanly resets the active Builder Suite session (including workflow setup and Feature Builder refinement state) back to **Screen 1**, while leaving repository files and saved project history untouched.
- **Universal Live Animated Progress Bars:** Every waiting screen across Builder Suite — project detection, Grill Me+ codebase study & spec compilation, Feature Builder launch, Optimizer discovery/benchmarks/RL loops, Error Checker QA rounds, and Security Audit scans — renders a live animated progress bar with elapsed time. Always keep progress streaming smoothly with `bs_update_progress` during long-running steps.

---

## Default Multi-Agent Execution (`/swarm` + `/teamwork`)

**EXPLICIT ORCHESTRATION INSTRUCTION:** Unless `workflow.orchestrationMode === "single"` (or the user asks for single-agent execution), Builder Suite **MUST use Antigravity's native `swarm` tool AND `invoke_subagent(TypeName="teamwork", Model="inherit")` by default** (see also [`rules/swarm-and-teamwork.md`](../../rules/swarm-and-teamwork.md)):
1. **Share One Repo Context Map First (`bs_get_context_map`):**
   - Before fanning out `/swarm` or `/teamwork` workers, call `bs_get_context_map` once to obtain the project's concise `<200`-line repo map (directories, build/test/lint commands, entrypoints, cloud services, and repo rules) and pass its path/summary in every worker brief so workers don't redundantly re-scan the codebase.
2. **Call `swarm` by default for multi-part live stages:**
   - Name the swarm (`swarm(action="title", title="Builder Suite · <Project>")`), spawn focused workers (`swarm(action="add", name="<role>", brief="...", workspace="share"|"inherit")` — **always omitting `model`** so every worker inherits the exact selected model), keep the coordinator free to update `bs_update_progress` + `open_builder_suite`, and share the exact `open_board` output with the user.
   - Use `workspace: "share"` for parallel authors editing disjoint files (exporting `.patch` diffs before `kill` — **never** `git commit`), and `workspace: "inherit"` for read-only auditors, benchmarkers, and blind verifiers.
3. **Call `invoke_subagent(TypeName="teamwork", Model="inherit")` by default for heavy autonomous campaigns:**
   - Always start the `Prompt` with `[skip-interview]` when Builder Suite already confirmed project/scope/branch/goals so the user is never double-interviewed.
   - Use `/teamwork` by default for **Optimizer Stage 3–4 autonomous RL optimization** (after budget approval) and **large multi-subsystem Feature Builder builds**.
   - If `TypeName="teamwork"` is temporarily unavailable in the host session, seamlessly execute via native `swarm` without defining a fake `teamwork` subagent.
4. **Bounded Unattended Runs (`/goal`):**
   - For long or overnight unattended runs, recommend Antigravity's native **`/goal`** paired with deterministic stop criteria (`6/6` Feature Builder gates, `dd_campaign.py victory-check` `CONFIRM`, or `errorCheckerMaxRounds` cap) and explicit turn/round caps — always keeping `model: inherit` and zero autonomous `git commit`.
5. **Never collide edits:** Never let `/swarm` authors and `/teamwork` authors modify overlapping files at the same time.

---

## Executing the Confirmed Pipeline

Once the user confirms their tool selection:
0. **Respect Confirmed Git Branch Choice First (Before Any File Edits):**
   - If the user chose **`Create a new branch`** (`branchStrategy === "new"`): create and switch to `targetBranch` (e.g., `git switch -c <targetBranch>`) before modifying any tracked files. (If there are uncommitted changes in the working tree, tell the user clearly and ensure changes are carried safely or ask before stashing/switching.)
   - If the user chose **`Switch to an existing branch`** (`branchStrategy === "existing"`): switch cleanly to `targetBranch` (checking working tree cleanliness first so uncommitted edits are never lost).
   - If the user chose **`Work on current branch`** (`branchStrategy === "current"`): remain on the active branch without switching.

Then execute ONLY the enabled stages in strict order **1 → 2 → 3 → 4**, streaming live progress with `bs_update_progress` and keeping the Side Pane refreshed via `open_builder_suite`:

### Stage 1 · Feature Builder *(if enabled)*
- Load the [`feature-builder`](../feature-builder/SKILL.md) skill (and [`references/GRILL-ME-REFINEMENT.md`](../feature-builder/references/GRILL-ME-REFINEMENT.md) when the user opts into **Grill Me+** on **`1. Refine`**):
  - **Phase 0 · In-UI Grill Me+ Refinement (`1. Refine`, `subview: "refine"`):** Driven via `fb_configure_refinement`, `fb_ask_refinement_question`, `fb_answer_refinement`, `fb_finalize_refinement`, and `fb_approve_refinement`. Reads the codebase first, asks one codebase-grounded question at a time in the Side Pane (never dumping question walls into chat), compiles a structured **Refined Task Spec**, and on 1-click approval seeds `REQ-01..REQ-N`, auto-clears Alignment Gate G2/G3, and lands on **`2. Tasks`**. *(If skipped, starts straight at Phase 1 Baseline + `2. Tasks`.)*
  - **Live PM To-Do List (`2. Tasks`, `subview: "table"`):** Keep every task updated live across Phases 1–6 via `fb_init_contract`, `fb_record_baseline`, `fb_add_requirement`, `fb_set_alignment`, `fb_update_requirement`, `fb_record_check`, `fb_record_regression`, and `fb_evaluate_gate` — showing **unchecked boxes** (`PENDING`) for upcoming tasks, **active spinning status indicators** (`IN_PROGRESS` / `IN_REVIEW`) while working, and **green checks** (`PASS`) once live-verified via `fb_record_check`.
- **Scope Handoff Contract:** Record all modified files via `touchedFiles` on `fb_add_requirement` / `fb_update_requirement`. When all 6 gates (`G1–G6`) pass, automatically pass those `touchedFiles`, `protectedAreas`, and baseline screenshots forward to Stage 2 and/or Stage 3!

### Stage 2 · Optimizer *(if enabled)*
- Load the [`optimizer`](../optimizer/SKILL.md) skill and the matching platform playbook (`platform-macos.md`, `platform-windows.md`, `platform-ios.md`, `platform-web.md`, or `platform-backend.md`). *(Skip executable-only assembly add-ons on pure web JS/TS targets.)*
- **Clean Multi-Screen Outset & Flow (One Decision Per Screen):**
  `Screen 1: Project & Platform` → `Screen 2: Tools & Branch` → **`1. Goals`** (`subview: "criteria"`) → *(if Lower Costs)* **`2. Cloud`** (`subview: "cloud"`) → **`Benchmark`** (`subview: "benchmark-setup"`) → *(if Feature Builder is also enabled: runs Stage 1 `1. Refine` → `2. Tasks` first!)* → **`Targets`** (`subview: "targets"`) → **`ROI`** (`subview: "roi"`) → **`Benchmarks`** (`subview: "benchmarks"`) → **`Wins`** (`subview: "wins"`).
- **Mandatory Phase 00-Pre & Phase 00-Bench · Goals, Cloud Baselines & Benchmark Setup (BEFORE Discovery):**
  - **Optimizer Step 1 (`1. Goals`, `opt_save_criteria`):** Never design benchmarks or start Phase 00A/00B discovery before the user confirms their criteria (**Improve Performance**, **Improve Efficiency**, and/or **Lower Costs** with the same or better service & quality) and tie-breaker (`tradeoffPriority`: `pareto-choose`, `performance`, `efficiency`, `cost`). When 2 or all 3 criteria are checked — especially Speed + Lower Costs — present oppositional trade-offs honestly via `criteria_impacts` and side-by-side `tradeoff_options` during discovery & ROI.
  - **Optimizer Step 2 (`2. Cloud`, `opt_detect_cloud_providers` / `opt_save_cloud_baselines` — when `Lower Costs` is selected):** Check connected plugin accounts (`list_plugin_accounts`) and read-only official cloud CLIs for signed-in providers to capture a real usage & spend baseline (`live-cloud`), guide official sign-in if requested without ever bypassing auth or logging secrets, or proceed explicitly with modeled code + pricing estimates (`estimates-only`).
  - **Optimizer Benchmark Setup (`Benchmark` tab / `subview: "benchmark-setup"`, `opt_detect_benchmarks` / `opt_save_benchmark_plan` / `opt_approve_custom_benchmark`):** Scan read-only for existing benchmark suites and let the user choose **`Use Existing Benchmark(s)`**, **`Build a Custom Benchmark Harness`**, or **`Both`** (`repo-benchmarks` vs. `campaign-only`). When building a custom harness (`status === "designing"`), design & calibrate it across `>= 4` untouched runs (`CV% <= 15%`), publish stats (`status: "ready-for-approval"`), wait for 1-click **`Approve & SHA-256 Hash-Lock Benchmark →`**, and mirror the lock via `dd_campaign.py lock-benchmark` so `init` (`ANTI_GAMING_ALLOWLIST_OVERLAP`) and `cleanroom-audit` (`CUSTOM_BENCHMARK_TAMPERING` / `CUSTOM_BENCHMARK_HASH_MISMATCH`) mechanically prevent worker tampering.
- **Mandatory Phase 00A → Phase 00B Research Gate (BEFORE proposing targets):**
  - **Phase 00A (Full Scoped Codebase Study):**
    - If `optimizerScope === "task-area"`: thoroughly map Feature Builder's `touchedFiles` / affected component area (or `customFocusArea`) plus direct callers as the discovery focus and `--allowlist` scope. Still verify surrounding features ($I_{\text{func}}$), UI ($I_{\text{UI}}$), and lossless quality ($I_{\text{qual}}$) across the app so nothing outside the task regresses.
    - If `optimizerScope === "entire-app"`: exhaustively audit the full codebase, runtime/build configs, dependencies, and SDK/API clients across all 3 lenses (`codebase`, `internal-resource`, `external-provider`), tailored to the confirmed criteria and cloud baselines.
  - **Phase 00B (Mandatory Very Deep External Research):** After finishing the codebase study, run multi-source external research (`search_web` + parallel read-only `research` subagents with `Model: "inherit"`) on SOTA lossless optimizations, official platform/runtime/compiler docs, papers, and external provider caching/cost docs tailored to the exact bottlenecks found — and persist `research_dossier.json` via `dd_campaign.py record-research` BEFORE calling `record-discovery` (machine-enforced).
- Keep the Side Pane updated via `bs_update_progress(tool="optimizer", ...)` and `open_builder_suite(screen="optimizer", subview=...)` through `Discovery & Targets` → `ROI & Goals` → `Verified Wins`.

### Stage 3 · Error Checker *(if enabled)*
- Load the [`error-checker`](../error-checker/SKILL.md) skill and the matching platform playbook (`platform-macos.md`, `platform-windows.md`, `platform-ios.md`, `platform-web.md`, or `platform-backend.md`).
- **Apply Confirmed Scope:**
  - If `errorCheckerScope === "task-area"`: pass all files modified by Feature Builder and/or Optimizer into `mqa impact-map --project "<dir>" --files "<csv>"`, map feature rows and UI rules targeting those screens/components + impacted neighbors, and run the confirmed mode (`loop`, `check`, or `baseline`) with blind `ec-checker` / `ec-patch-reviewer` verification.
  - If `errorCheckerScope === "entire-app"`: execute full-app QA across all pillars applicable to this project type (60fps continuous video auditing is opt-in only for media/video/canvas/3D apps; UI adherence is skipped for headless backend/CLI projects).
- Refresh the Side Pane via `open_builder_suite(screen="error-checker")` as issues are triaged, patched, and checked off live.

### Stage 4 · Security Audit *(if enabled — Web Apps Only)*
- **Web-Only Enforcement:** Only runs when the confirmed project platform is **`web`**. On non-web platforms (`macos`, `windows`, `ios`, `backend`), Stage 4 is automatically hidden and skipped cleanly.
- Load the [`security-audit`](../security-audit/SKILL.md) skill and execute its strictly defensive, non-exploitative 6-phase 360° wrap-around workflow (zero exploitation, zero fuzzing, zero brute-forcing, zero state-changing live HTTP requests, strict secret redaction):
  1. **Deterministic Static + Passive Scan:** Confirm scope (`repo-only`, `repo-and-url`, or `url-only`) and run `sec_run_audit` (invoking bundled `engines/security-audit/audit_website.py`) to map access points, scan code/configs/CI/CD/secrets, inspect passive TLS/headers/cookies/CORS/HTML/DNS posture, and compute baseline diffs.
  2. **Deep Agentic OWASP 2025 / ASVS 5.0 / API / LLM Review:** Using the 3 bundled references (and parallel read-only `/swarm` workers on `model: inherit` unless `orchestrationMode === "single"`), audit BOLA/IDOR, BFLA, DAL vs. middleware auth, OAuth/JWT/session handling, business logic/TOCTOU races, fail-closed `A10:2025` exception handling, cloud/BaaS RLS & origin lockdown, and OWASP LLM Top 10:2025 — promoting newly discovered logic flaws via `sec_record_finding` and verifying/dismissing automated findings via `sec_update_finding`.
  3. **Phased P0–P3 Hardening & Baseline Lock:** Deliver concrete defense-in-depth remediation across `P0`–`P3`; when the user approves fixing findings, verify closures with `sec_run_audit({ useBaseline: true })`, mark verified fixes via `sec_update_finding(..., status: "fixed")`, and lock the clean snapshot with `sec_save_baseline`.
- Stream live progress with `bs_update_progress(tool="security-audit", ...)` and refresh the 5-tab workspace via `open_builder_suite(screen="security-audit", subview="setup" | "findings" | "surface" | "posture" | "plan")`.

---

## Optional Proactive Loops (`/schedule`)

Users can pair Builder Suite with Antigravity's native **`/schedule`** command for recurring **read-only** background watches (zero file edits, zero autonomous commits):
- **Recurring QA Smoke Watch:** Schedule Error Checker in `check` mode (e.g., nightly or pre-release) to run `mqa security-scan` + `run-web-suite.mjs` (or the platform's smoke checks) + `mqa check`, alerting immediately if any regression, broken flow, or security defect appears.
- **Weekly Cloud Spend Drift Alert:** Schedule a weekly check running `opt_collect_cloud_baselines` against signed-in providers (`gcp`, `aws`, `cloudflare`, etc.), comparing active billable APIs, warm instance counts, and 30-day spend against the saved `cloud-accounts.json` baseline, and flagging cost drift early.
- **Scheduled Web Security Posture Watch *(Web Apps Only)*:** Schedule a recurring read-only `sec_run_audit({ useBaseline: true })` against your confirmed web repo and/or live `https://` URL to alert immediately on any new security finding, TLS/header/DNS regression, or grade drop.

---

## Global Non-Negotiable Guardrails
1. **Strict Model Lock (`model: inherit`):** Never downgrade or switch models across any subagent, swarm worker, or workflow agent. Optimizer runs exclusively on Gemini 4 Neon (`model: inherit`).
2. **Zero Autonomous `git commit` / Zero Signing Bypass:** Never run `git commit`, `git tag`, or `--no-gpg-sign` inside automated loops. Export clean `.patch` artifacts for human-approved, hardware-signed commits.
3. **Zero Fake Evidence:** Feature Builder (`fb_record_check`), Optimizer (`dd_campaign.py record-eval`), and Error Checker (`mqa.mjs`) mechanically reject code-reading excuses and require live runtime evidence.
4. **Remote GitHub Repos:** If the user confirmed a GitHub repo URL that is not yet cloned locally, ask where they want it cloned (or clone into the active workspace) before modifying files.
5. **Layer 4 Behavioral Trace Evals (Builder Suite Maintenance):** When maintaining or updating Builder Suite itself, run `node scripts/eval-harness-traces.mjs --self-test` (and `--trace <transcript.jsonl> --json` on real session traces) to verify deterministic stage ordering, `model: inherit` compliance, fresh blind verifiers, live progress streaming, and zero autonomous commits.

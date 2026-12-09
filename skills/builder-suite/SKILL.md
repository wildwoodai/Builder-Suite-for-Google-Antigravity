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

Unified entrypoint for building, optimizing, QA-verifying, and security-auditing projects across **macOS, Windows, Linux, Web, iOS/Mobile, and Backend/API/CLI** in one native Antigravity MCP App (`builder-suite_suite`, **Wildwood Design System v2027.4**). Native-binary add-ons (opt-in assembly proofs) auto-restrict to compiled executables; **4. Security Audit** is shown exclusively for **Web Apps**.

> **Canonical Tool Order (Always Preserved):**
> 1. **Feature Builder** — 6-gate requirement building & live visual/runtime verification.
> 2. **Optimizer** — Gemini 4 Neon DuoDiscover RL optimization with Modest/Ambitious ROI & lossless parity.
> 3. **Error Checker** — App-type-adaptive, anti-self-grading 4-pillar QA (Features/Contracts, Real-World Verification, UI Adherence, Formal State/PBT) + guarded patch fix loop.
> 4. **Security Audit** *(Web Apps Only)* — Strictly defensive 360° OWASP 2025 / ASVS 5.0 wrap-around via `security-audit`.

---

## Mandatory 2-Screen Confirmation Outset (Before Executing Any Tool)

### Screen 1 · Detect & Confirm Project + Platform
1. Check whether this conversation has an attached workspace folder or a user-supplied GitHub repository URL.
2. Call **only** `open_builder_suite` (do **not** call `bs_detect_project` separately first—`open_builder_suite` auto-detects project & platform while preserving any confirmed workflow/campaign):
   ```json
   open_builder_suite({
     "projectPath": "<attached workspace path if known>",
     "githubUrl": "<GitHub URL if provided by user>"
   })
   ```
   - **Omit `screen`** on fresh `/builder-suite` launches so a new project lands on **Screen 1 · Detect & Confirm Project + Platform**, while an already-confirmed prior session opens on a **"Continue in `<stage>` or Start Over?"** choice screen instead of jumping straight into old work. (Pass `"freshStart": true` if the user explicitly says they want to start over from the beginning.)
   - The MCP server reads attached workspace roots (`roots/list`) and manifests (`package.json`, `Package.swift`, `*.xcodeproj`, `Cargo.toml`, `*.csproj`, `.qa/master-qa-loop/profile.json`, git remote) — or GitHub metadata read-only — to detect **Project Name** and **Platform** (`macos`, `web`, `ios`, `windows`, `backend`).
   - **If `open_builder_suite` reports a previous session (`Previous session found`):** do **not** auto-resume or start running old stages. Briefly ask the user in chat: *"I found an earlier Builder Suite session for `<Project>` (paused in `<stage>`). Would you like to **continue in `<stage>`** or **start over from Screen 1**? You can click either option in the Side Pane or reply here."* If they reply in chat to start over, immediately call `open_builder_suite({ projectPath: "<dir>", freshStart: true })` to reset to Screen 1 cleanly.
   - Otherwise, state the detected project, platform, and active screen in chat, plus this honest fallback note (Antigravity's host auto-open policy may not steal focus when another side-panel tab such as Browser is active or if the user previously collapsed the Side Panel): *"If the Side Panel didn't pop open automatically, click **Open in side pane** on `open_builder_suite` above, or open **Overview → Plugins → Builder Suite** / **`+` → Builder Suite** / **`⋯` → Plugins → Builder Suite** (`Cmd+Shift+B` toggles the Side Panel)."*
3. If project & platform are unconfirmed on Screen 1 (or the **Continue vs. Start Over** prompt is showing), pause for the user to choose/confirm.

### Screen 2 · Choose Tools & Scope (1 → 2 → 3 → 4)
The user picks any combination of platform-applicable tools (all, subset, or single tool):
- **1. Feature Builder** — enabled/disabled + optional task brief.
- **2. Optimizer** — enabled/disabled + **Scope**:
  - **`Task-Related Area Only`** (`task-area`): restrict Phase 00 discovery, profiling, and `--allowlist` to modules/files affected by Feature Builder (or user focus area), while guaranteeing zero app-wide regressions.
  - **`Entire App`** (`entire-app`): full-app 3-lens discovery (`codebase`, `internal-resource`, `external-provider`).
- **3. Error Checker** — enabled/disabled + **Scope** (`task-area` via `mqa impact-map` RTS + impacted neighbors, or `entire-app` adapted to app type) + **Mode**:
  - `loop` (Full QA + Guarded Fix Loop, capped by **`errorCheckerMaxRounds`**, default `3`, range `1–10`), `check` (read-only, zero edits), or `baseline` (Baseline Setup).
- **4. Security Audit** *(Web Apps Only — visible exclusively when `platform === "web"`, hidden on macOS/Windows/iOS/Backend)* — enabled/disabled + **Scope**:
  - **`Codebase Only`** (`repo-only`): static source, access-point, secret, CI/CD, and config audit.
  - **`Codebase + Live URL`** (`repo-and-url`): static audit + strictly passive read-only HTTP/TLS/headers/cookies/CORS/HTML/DNS checks on a user-owned `https://` URL (or `http://localhost` local dev server).
  - **`Live URL Only`** (`url-only`): strictly passive live perimeter posture inspection.
- **Working Git Branch** *(shown automatically for Git repos)*:
  - **`Create a new branch`** *(default when any code-editing tool is enabled)* — keeps `main`/current branch clean for easy diff review & rollback.
  - **`Work on current branch`** *(default for read-only Error Checker `check` and/or Security Audit)*.
  - **`Switch to an existing branch`** — checks out the chosen local branch before edits.
- **Multi-Agent Execution Mode** *(default: **`Swarm + Teamwork`**)*:
  - **`Swarm + Teamwork` *(Default)*** — Invokes native `/swarm` (`swarm` tool) for parallel discovery, disjoint-module edits, and blind verification, AND `/teamwork` (`invoke_subagent(TypeName="teamwork", Model="inherit")` with `[skip-interview]`) for heavy autonomous campaigns (Optimizer Stage 3–4 RL and large multi-subsystem builds).
  - **`/swarm Only`**, **`/teamwork Only`**, or **`Single Agent`** — optional overrides.

### Exact Post-Setup Outset Routing (One Decision Per Screen)
> **`Screen 1 (Project & Platform)`** → **`Screen 2 (Tools & Branch)`** → *(if Optimizer enabled & setup pending: **`2. Optimizer → 1. Goals`** → **`2. Cloud`** if Lower Costs → **`Benchmark`** setup (`subview: "benchmark-setup"`))* → **`1. Feature Builder → 1. Refine`** *(if Feature Builder enabled with no contract & `refinement.status === "idle"` — in-UI **Grill Me+** or Skip)* → **`2. Tasks`** *(live PM to-do list)* → downstream stages (`2. Optimizer` `Targets` / `ROI` / `Live Runs` / `Wins` → `3. Error Checker` → `4. Security Audit`).

- **`bs_confirm_workflow`:** Persists `workflow.json` (`securityAudit`, `securityAuditScope`, `securityAuditUrl`, `branchStrategy`, `targetBranch`, `orchestrationMode`, `errorCheckerMaxRounds`).
  - If **2. Optimizer** setup is pending, Screen 2 navigates straight to `1. Goals` (`criteria`) → `2. Cloud` (`cloud`, if `Lower Costs`) → `Benchmark` (`benchmark-setup`, using `opt_detect_benchmarks` / `opt_save_benchmark_plan` / `opt_approve_custom_benchmark`) before sending any discovery/build prompt; once complete (and custom harness `locked`), routes to `1. Feature Builder → 1. Refine` if Feature Builder is also enabled and idle.
  - Otherwise, if Feature Builder refinement is pending, routes straight to `feature-builder` (`subview: "refine"`).
  - Otherwise, sends the confirmed pipeline + branch + orchestration prompt into the thread via `app.sendMessage()`.

### Top-Bar Controls (`Refresh` & `Reset`) & Live Progress
- **`Reset` (`bs_reset_session`):** Beside **`Refresh`** in the top bar; opens a confirmation modal that resets session setup, workflow, criteria/cloud/benchmark/security config, and refinement state back to **Screen 1** without deleting repository files, git branches, or saved campaign/audit history.
- **Live Animated Progress Bars & Concise Bullet Summaries:** Always stream progress with `bs_update_progress` across detection, Grill Me+ study/spec compilation, builds, discovery/benchmarks/RL loops, QA rounds, and security scans. Whenever passing completion summaries (`bs_update_progress(done=true)` `message`/`detail` or `open_builder_suite` `note`), write **2–4 short newline-separated bullets (`- ...`, <= 100 chars each)** directly to the point — never walls of prose.

---

## Default Multi-Agent Execution (`/swarm` + `/teamwork`)

**EXPLICIT ORCHESTRATION INSTRUCTION:** Unless `workflow.orchestrationMode === "single"` (or user requests single-agent), Builder Suite **MUST use Antigravity's native `swarm` tool AND `invoke_subagent(TypeName="teamwork", Model="inherit")` by default** (see [`rules/swarm-and-teamwork.md`](../../rules/swarm-and-teamwork.md)):
1. **Share One Repo Context Map First (`bs_get_context_map`):** Call once before fanning out `/swarm` or `/teamwork` workers to get the `<200`-line repo map (directories, build/test/lint commands, entrypoints, cloud services, rules) and pass it in every worker brief.
2. **Use `swarm` by default for parallel stages:** Title via `swarm(action="title", title="Builder Suite · <Project>")`, spawn workers via `swarm(action="add", name="<role>", brief="...", workspace="share"|"inherit")` (**always omitting `model`** so workers inherit the selected model), keep the coordinator streaming `bs_update_progress` + `open_builder_suite`, and share `open_board` output. Use `workspace: "share"` for disjoint-file authors (exporting `.patch` before `kill` — never `git commit`) and `workspace: "inherit"` for read-only auditors, benchmarkers, and blind verifiers.
3. **Use `invoke_subagent(TypeName="teamwork", Model="inherit")` for heavy autonomous campaigns:** Start `Prompt` with `[skip-interview]` when Builder Suite already confirmed project/scope/branch/goals. Use for Optimizer Stage 3–4 RL campaigns (after budget approval) and large multi-subsystem builds. If `TypeName="teamwork"` is unavailable, execute seamlessly via native `swarm` without defining a fake `teamwork` subagent.
4. **Bounded Unattended Runs (`/goal`):** Recommend Antigravity's `/goal` paired with deterministic stop criteria (`6/6` Feature Builder gates, `dd_campaign.py victory-check` `CONFIRM`, or `errorCheckerMaxRounds` cap) and explicit turn/round caps — keeping `model: inherit` and zero autonomous `git commit`.
5. **Never collide edits:** Never let `/swarm` and `/teamwork` authors edit overlapping files concurrently.

---

## Executing the Confirmed Pipeline

0. **Respect Confirmed Git Branch First (Before Any File Edits):**
   - `branchStrategy === "new"`: create/switch via `git switch -c <targetBranch>` (warn/ask before stashing if dirty).
   - `branchStrategy === "existing"`: switch cleanly to `targetBranch` after verifying clean tree.
   - `branchStrategy === "current"`: stay on the active branch.

Execute ONLY enabled stages in strict order **1 → 2 → 3 → 4**, updating `bs_update_progress` and `open_builder_suite`:

### Stage 1 · Feature Builder *(if enabled)*
- Load [`feature-builder`](../feature-builder/SKILL.md) (and [`references/GRILL-ME-REFINEMENT.md`](../feature-builder/references/GRILL-ME-REFINEMENT.md) when opting into **Grill Me+** on `1. Refine`):
  - **Phase 0 · In-UI Grill Me+ (`1. Refine`, `subview: "refine"`):** Driven via `fb_configure_refinement`, `fb_ask_refinement_question`, `fb_answer_refinement`, `fb_finalize_refinement`, and UI-only `fb_approve_refinement`. Reads codebase first, asks one grounded question at a time in the Side Pane (no chat question walls), compiles a **Refined Task Spec**, and on 1-click user approval seeds `REQ-01..REQ-N`, auto-clears **Gate G2 Alignment**, and lands on **`2. Tasks`**. *(If skipped, starts at Phase 1 Baseline + `2. Tasks`.)*
  - **Live PM To-Do List (`2. Tasks`, `subview: "table"`):** Maintain live task states across Phases 1–6 via `fb_init_contract`, `fb_record_baseline`, `fb_add_requirement`, `fb_set_alignment`, `fb_update_requirement`, `fb_record_check`, `fb_record_regression`, and `fb_evaluate_gate` (`PENDING` unchecked → `IN_PROGRESS`/`IN_REVIEW` live spinner → `PASS` green check after live `fb_record_check`).
- **Scope Handoff:** Track modified files in `touchedFiles`. Once all 6 gates (`G1–G6`) pass, forward `touchedFiles`, `protectedAreas`, and baseline screenshots to Stage 2 / Stage 3.

### Stage 2 · Optimizer *(if enabled)*
- Load [`optimizer`](../optimizer/SKILL.md) and the matching platform playbook (`platform-macos.md`, `platform-windows.md`, `platform-ios.md`, `platform-web.md`, or `platform-backend.md`; skip binary-only assembly on pure JS/TS web apps).
- **Mandatory Phase 00-Pre & Phase 00-Bench (BEFORE Discovery):**
  - **`1. Goals` (`subview: "criteria"`, `opt_save_criteria`):** Confirm criteria (**Improve Performance**, **Improve Efficiency**, **Lower Costs**) and tie-breaker (`tradeoffPriority`: `pareto-choose`, `performance`, `efficiency`, `cost`). Surface oppositional trade-offs honestly via `criteria_impacts` and `tradeoff_options`.
  - **`2. Cloud` (`subview: "cloud"`, `opt_detect_cloud_providers` / `opt_collect_cloud_baselines` / `opt_save_cloud_baselines` — when `Lower Costs` checked):** Check `list_plugin_accounts` and read-only official CLIs for real spend baselines (`live-cloud`), guide official sign-in without bypassing auth or logging secrets, or run transparently in `estimates-only` mode.
  - **`Benchmark` (`subview: "benchmark-setup"`, `opt_detect_benchmarks` / `opt_save_benchmark_plan` / UI-only `opt_ui_save_benchmark_plan` & `opt_approve_custom_benchmark`):** Scan read-only for existing suites (summarized in <= 4 plain-English bullets); delegate to **`opt-benchmark-architect`** (`Model: "inherit"`) to perform an **End-to-End User-Wait & Loading-Screen Audit** across every non-trivial wait (`> 150 ms`) and design one cohesive, black-box, anti-cheat unified benchmark package. Supports mixing and matching the unified package, existing repo suites, **external GitHub benchmark repo URLs** (live-executed in read-only scratch clones), and **plain-English custom descriptions**, plus optional **Publish to GitHub** at completion. Calibrate `>= 4` untouched runs (`CV% <= 15%`), publish `status: "ready-for-approval"`, wait for 1-click user approval + SHA-256 hash-lock, and mirror via `dd_campaign.py lock-benchmark` so `init` (`ANTI_GAMING_ALLOWLIST_OVERLAP`) and `cleanroom-audit` (`CUSTOM_BENCHMARK_TAMPERING` / `CUSTOM_BENCHMARK_HASH_MISMATCH`) mechanically prevent tampering.
- **Mandatory Phase 00A → Phase 00B Research Gate (BEFORE Targets):**
  - **Phase 00A (Scoped Codebase Study):** Map `touchedFiles`/focus area + callers (`task-area`) or full 3-lens codebase/resources/external-provider audit (`entire-app`), always preserving app-wide $I_{\text{func}}$, $I_{\text{UI}}$, and lossless $I_{\text{qual}}$.
  - **Phase 00B (Deep External Research):** Run `search_web` + parallel read-only `research` subagents (`Model: "inherit"`) on SOTA lossless optimizations, official runtime/compiler/provider docs, and papers; persist `research_dossier.json` via `dd_campaign.py record-research` BEFORE `record-discovery` (machine-enforced).
- **Per-Iteration Zero-Regression Receipts & PDF Export:** On every candidate iteration, run `dd_campaign.py verify-iteration` (which executes build/correctness, surrounding-feature, live UI, and lossless quality checks with `shell=False` and writes a tamper-evident SHA-256 receipt checked by `record-eval` and `victory-check`, with auto-`has_ui` on GUI platforms and mandatory yardstick smoke/quality guards). Export executive reports on demand via `opt_export_pdf`.
- Stream `bs_update_progress(tool="optimizer", ...)` and refresh `open_builder_suite(screen="optimizer", subview=...)` through `targets` → `roi` → `benchmarks` (`Live Runs`) → `wins`.

### Stage 3 · Error Checker *(if enabled)*
- Load [`error-checker`](../error-checker/SKILL.md) and the matching platform playbook (`platform-macos.md`, `platform-windows.md`, `platform-ios.md`, `platform-web.md`, or `platform-backend.md`).
- **Apply Scope:** For `task-area`, run `mqa impact-map --project "<dir>" --files "<csv>"` on Feature Builder / Optimizer modified files + impacted neighbors; for `entire-app`, run full-app QA adapted to app type (60fps video opt-in for media/canvas/3D only; skip UI adherence on headless backend/CLI). Run `loop`, `check`, or `baseline` with blind `ec-checker` / `ec-patch-reviewer` verification and refresh `open_builder_suite(screen="error-checker")`.

### Stage 4 · Security Audit *(if enabled — Web Apps Only)*
- **Web-Only Enforcement:** Runs exclusively when `platform === "web"`; hidden and skipped on all non-web platforms.
- Load [`security-audit`](../security-audit/SKILL.md) for strictly defensive, non-exploitative 360° auditing (zero exploitation, fuzzing, brute-forcing, or state-changing live HTTP requests; strict secret redaction):
  1. **Deterministic Static + Passive Scan:** Confirm scope (`repo-only`, `repo-and-url`, `url-only`) and run `sec_run_audit` (`engines/security-audit/audit_website.py`) for access points, static/CI/secret checks, passive TLS/headers/cookies/CORS/HTML/DNS posture, and baseline diffs.
  2. **Deep Agentic OWASP 2025 / ASVS 5.0 / API / LLM Review:** Audit BOLA/IDOR, BFLA, DAL vs. middleware auth, OAuth/JWT/sessions, TOCTOU/business logic, fail-closed `A10:2025`, cloud/BaaS RLS & origin lockdown, and OWASP LLM Top 10:2025 (using parallel read-only `/swarm` workers on `model: inherit` unless `single`); promote logic flaws via `sec_record_finding` and triage via `sec_update_finding`.
  3. **Phased P0–P3 Hardening, Zero-Breakage Gate & Baseline Lock:** Deliver `P0`–`P3` defense-in-depth fixes (supporting both **Fix Critical/High** and **Fix All Flaws** across Critical, High, Medium & Low). Before marking ANY finding `status: "fixed"` via `sec_update_finding` (UI triage uses `sec_ui_update_finding`), you **MUST** run **`sec_verify_remediation`** (`verify_remediation.py` + zero-orphan live browser `browser_smoke.mjs`) to mechanically verify builds, tests, smoke checks, `0` CSP violations, `0` console/page errors, `0` broken images, `0` unexpected `4xx`/`5xx`, non-blank UI, and `0` new security regressions against the exact repo snapshot. Then re-scan via `sec_run_audit({ useBaseline: true })`, lock with `sec_save_baseline`, and optionally hand off to **3. Error Checker** for full 4-pillar QA sign-off.
- Stream `bs_update_progress(tool="security-audit", ...)` and refresh `open_builder_suite(screen="security-audit", subview="setup"|"findings"|"surface"|"posture"|"plan")`.

---

## Optional Proactive Loops (`/schedule`)

Pair Builder Suite with `/schedule` for recurring **read-only** watches (zero edits, zero autonomous commits):
- **Recurring QA Smoke Watch:** Error Checker in `check` mode (`mqa security-scan` + platform smoke checks + `mqa check`).
- **Weekly Cloud Spend Drift Alert:** `opt_collect_cloud_baselines` diffed against `cloud-accounts.json` to catch billable API/instance/spend drift early.
- **Scheduled Web Security Posture Watch *(Web Apps Only)*:** `sec_run_audit({ useBaseline: true })` alerting on new findings, TLS/header/DNS regressions, or grade drops.

---

## Global Non-Negotiable Guardrails
1. **Strict Model Lock (`model: inherit`):** Never downgrade or switch models across any subagent, swarm worker, or workflow agent. Optimizer runs exclusively on Gemini 4 Neon (`model: inherit`).
2. **Zero Autonomous `git commit` / Zero Signing Bypass:** Never run `git commit`, `git tag`, or `--no-gpg-sign` inside automated loops. Export clean `.patch` artifacts for human-approved, hardware-signed commits.
3. **Zero Fake Evidence & Zero-Breakage Receipts:** Feature Builder (`fb_record_check`), Optimizer (`dd_campaign.py verify-iteration` + `record-eval`), Error Checker (`mqa.mjs`), and Security Audit (`sec_verify_remediation` + fail-closed `sec_update_finding(status="fixed")`) mechanically reject code-reading excuses and require live runtime, visual, or SHA-256 receipt-backed verification.
4. **Remote GitHub Repos:** If the user confirmed an uncloned GitHub repo URL, ask where to clone it (or clone into the active workspace) before modifying files.
5. **Layer 4 Behavioral Trace Evals (Builder Suite Maintenance):** When maintaining Builder Suite itself, run `node scripts/eval-harness-traces.mjs --self-test` (and `--trace <transcript.jsonl> --json` on real session traces) to verify deterministic stage ordering, `model: inherit` compliance, fresh blind verifiers, live progress streaming, and zero autonomous commits.

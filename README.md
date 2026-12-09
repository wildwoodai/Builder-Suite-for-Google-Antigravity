# Builder Suite for Google Antigravity

> **One unified native Antigravity MCP App plugin combining `1. Feature Builder`, `2. Optimizer`, `3. Error Checker`, and `4. Security Audit` (Web Apps Only) — running native `/swarm` + `/teamwork` multi-agent execution by default, protected by Triple-Lock per-project isolation, and styled in Wildwood Design System v2027.4 (Midnight Navy · Frosted Glassmorphism + Edge-to-Edge Mobile Architecture).**

[![License: MIT](https://img.shields.io/badge/License-MIT-1f5698.svg)](./LICENSE)
[![MCP Apps: SEP-1865](https://img.shields.io/badge/MCP%20Apps-SEP--1865-047857.svg)](https://github.com/modelcontextprotocol/ext-apps)
[![Design System: Wildwood v2027.4](https://img.shields.io/badge/Wildwood%20Design%20System-v2027.4-091d38.svg)](https://github.com/wildwoodai/wildwood-design-system)

Builder Suite merges four full-scale engineering workflows into one guided Antigravity Side Pane (`aux_pane`) and Global Sidebar (`global`) experience with two-way conversation thread control, collapsible auto-detection of your project & platform, a pre-flight Git branch selector, universal live progress bars on every waiting screen, a confirmation-guarded `Reset` control, native **`/swarm` + `/teamwork`** multi-agent execution by default, strict per-project state isolation, and seamless cross-tool handoff.

> **Prefer headless `/skills` without the UI?** Every tool in Builder Suite is also published as its own standalone, zero-UI Google Antigravity `/skill` repository — see [Standalone Headless `/skills` (No UI)](#standalone-headless-skills-no-ui) below.

---

## Screenshots

| Step 1 · Collapsible Auto-Detected Project & Platform | Step 2 · All 4 Tools, Git Branch & `/swarm` + `/teamwork` |
| :---: | :---: |
| ![Screen 1 Project & Platform](docs/screenshots/01-setup-project.png) | ![Screen 2 Tools, Branch & Swarm/Teamwork](docs/screenshots/02-setup-tools.png) |

| 1. Feature Builder (PM Tasks & 6-Gate Live Verify) | 2. Optimizer · Benchmark Architect (User-Wait & Mix-and-Match) |
| :---: | :---: |
| ![Feature Builder Workspace](docs/screenshots/03-feature-builder.png) | ![Optimizer Benchmark Architect](docs/screenshots/08-optimizer-benchmarks.png) |

| 2. Optimizer · Performance Gains & Modest vs. Ambitious | 3. Error Checker (4-Pillar QA & Plain-English Decisions) |
| :---: | :---: |
| ![Optimizer Workspace](docs/screenshots/04-optimizer.png) | ![Error Checker Workspace](docs/screenshots/05-error-checker.png) |

| 4. Security Audit (Zero-Breakage Gate & Fix All Flaws) | Narrow Side-Pane & Edge-to-Edge Mobile Collapse |
| :---: | :---: |
| ![Security Audit Workspace](docs/screenshots/07-security-audit.png) | ![Mobile & Narrow Layout](docs/screenshots/06-mobile-setup.png) |

---

## Key Capabilities & Guided Workflow

### Screen 1 · Collapsible Project & Platform Auto-Detection
At startup, Builder Suite inspects attached Antigravity workspace roots (`roots/list`), local manifests, git remotes/branches, or a pasted GitHub URL:
- **Identifies project name, local folder, git remote/branch, framework stack, and target platform** (`macOS Desktop`, `Web App`, `iOS / iPadOS`, `Windows Desktop`, or `Backend / CLI / Linux`) across **macOS, Windows, and Linux** hosts.
- **Zero-clutter collapsible cards:** When both source and platform are confidently detected, **Project Source** and **Target Platform** start neatly collapsed (`Auto-detected ✓ · Change ▾`) so you can confirm in one click — or expand either card to pick another folder, paste any GitHub URL, or override the platform.
- **Continue vs. Start Over Resume Prompt:** Re-opening `/builder-suite` on a workspace with an earlier confirmed session explicitly asks whether you want to **Continue in `<stage>`** or **Start Over from Screen 1** — never jumping straight into stale work or showing false-green checkmarks on fresh runs.
- **Triple-Lock Per-Project Isolation & Persisted Session Scope:** Every workspace keeps its own scoped `project.json`, `workflow.json`, Feature Builder contract, Optimizer campaign (verified by repo root, workspace path, and platform), Error Checker session, and Security Audit reports — persisted cleanly across stdio restarts with sub-1 MiB payload compaction.

### Screen 2 · Tools, Working Git Branch & `/swarm` + `/teamwork`
Choose **all four tools**, **any combination**, or **any single tool independently** (always ordered **1 → 2 → 3 → 4**), with pre-flight safety & execution controls right before **`Confirm Tools & Begin Workflow →`**:
- **Working Git Branch Selector:** Live-inspects your local branches and working tree (`Clean tree ✓` or uncommitted-change counter) and lets you pick **Create a new branch** *(default when any code-editing tool is enabled)*, **Work on current branch** *(auto-default for read-only Error Checker `Check Only` or Security Audit)*, or **Switch to another branch**.
- **Bounded Error Checker Round Cap:** Pick **Max Fix Rounds** right on Screen 2 (default **`3`**, configurable `1–10`) so fix loops always stop cleanly and check in with you rather than looping endlessly.
- **Default Multi-Agent Execution (`/swarm` + `/teamwork`):** Enabled by default via [`rules/swarm-and-teamwork.md`](./rules/swarm-and-teamwork.md) and all Builder Suite skills (with one-click overrides for `/swarm Only`, `/teamwork Only`, or `Single Agent`):
  - **Native `/swarm`** handles live parallel discovery, disjoint-file implementation (`workspace: "share"`), and fresh blind verification (`workspace: "inherit"`).
  - **Antigravity `/teamwork`** (`[skip-interview]`, `Model: "inherit"`) runs heavy autonomous multi-role campaigns (such as Optimizer Stage 3–4 RL loops and complex cross-cutting builds), falling back cleanly to native `/swarm` if unavailable.
- **Guided Multi-Step UX:** Unified single frosted-capsule navigation & workflow stepper, automatic scroll-to-top on step advance, live auto-refresh when Gemini finishes a phase, concise 2–4 bullet completion summaries, universal animated progress bars on waiting screens, a confirmation-guarded **Reset** button beside Refresh, and global anti-double-click & duplicate-prompt cooldown guards.

### The 4 Unified Engineering Tools (1 → 2 → 3 → 4)

1. **Feature Builder** *(In-UI Grill Me+ Refinement, PM-Grade Tasks Table & 6-Gate Live Verification)*
   - Starts right after tool & goal setup with **`1. Refine`** (optional codebase-first **Grill Me+** design-tree interview in **Quick 3–5 Questions** or **Deep** mode, one clickable question card at a time, and 1-click **Refined Task Spec** approval that auto-seeds `REQ-01..REQ-N` and clears Gate G2/G3 Alignment).
   - Tracks work live on a project-manager **`2. Tasks`** table & mobile card list with unmistakable status icons (**green checkmark** completed, **spinning indicator** currently working, **unchecked box** upcoming), Kanban (`3. Kanban`), pre-change baselines (`G1`), live runtime verification + Before/After screenshot diffs (`G4`), zero UI/output drift & zero regressions (`G5–G6`), and a deterministic Layer 2 SAST/SCA pre-check.
   - Hands off `touchedFiles` and `protectedAreas` automatically to downstream tools.
2. **Optimizer** *(Benchmark Architect, Goals-First Cloud & Speed Trade-Offs + DuoDiscover RL + Per-Iteration Receipts)*
   - Confirms optimization criteria first (**Improve Performance**, **Improve Efficiency**, **Lower Costs**) on `1. Goals` and gathers read-only cloud usage baselines (or transparent estimates) on `2. Cloud`, surfacing Speed vs. Cloud Cost trade-offs honestly.
   - **Benchmark Architect (`opt-benchmark-architect` · `3. Benchmark`):** Studies your app's real purpose and runs an **End-to-End User-Wait & Loading-Screen Audit** across all app types (every non-trivial user wait `> 150 ms` — app launch, file open → live playback/render, loading screens, search, save/export, checkout/API round-trips — timed from the shipping app's outside boundary). Explains auto-detected benchmarks in <= 4 plain-English bullets, recommends one cohesive SHA-256 hash-locked unified benchmark package, lets you **mix and match** with **external GitHub benchmark repo URLs** (live-executed in read-only scratch clones) and **plain-English custom benchmark descriptions**, and optionally offers to **publish the benchmark package to GitHub** when finished.
   - Runs **Task-Related Area Only** (strictly files/components touched by Feature Builder) **or Entire App** (3-lens survey across codebase, local compute/RAM/energy, and paid external API spend) behind the **Mandatory Phase 00A → 00B Research Gate** (`dd_campaign.py record-research`).
   - **Plain-English Benchmark-First ROI & PDF Export:** Measures untouched `>= 4x` baselines first with zero budget spent, presents a **Performance Gains** table (`High Gain` / `Moderate Gain` / `Small Gain` / `Skip`), supports **Pilot 1 Top Target First**, provides clear **Option 1 · Modest** vs. **Option 2 · Ambitious** decision cards with Ultra 5x/20x weekly quota estimates, and exports a formatted **PDF executive report** (`opt_export_pdf`).
   - **4 Mechanical Per-Iteration Zero-Regression Gates (`dd_campaign.py verify-iteration`):** Every candidate iteration must pass build/correctness, surrounding-feature regression, live UI/visual parity (auto-enabled on GUI platforms), and lossless output-quality checks executed directly (`shell=False`) into a tamper-evident SHA-256 verification receipt before `record-eval` or `victory-check` will accept it, alongside mandatory yardstick smoke/quality guards.
   - **Opt-In Formally Verified Lean 4 Arm64 Assembly Pass:** Available exclusively on compiled native binaries (automatically excluded on web targets) with zero-axiom Lean 4 kernel-checked equivalence proofs and runtime ABI verification.
3. **Error Checker** *(Anti-Self-Grading 4-Pillar QA & Bounded Guarded Fix Loop)*
   - Runs **Feature / Changed Area Only** (scoped via `mqa impact-map`) **or Entire App** across **Web/SaaS**, **macOS & Windows Desktop**, **iOS**, **Backend/API/CLI**, and opt-in **60fps Video/Canvas/3D** apps, capped cleanly by **`Max Fix Rounds`** (default `3`, configurable `1–10`).
   - Records Features/Contracts, Real-World Verification, UI Design Adherence, and Formal TLA+/PBT State checks into a SHA-256 hash-chained ledger with fresh-context blind verifier subagents (`ec-checker`, `ec-patch-reviewer`, `ec-state-auditor`), Round 2+ Parallel Worktree Tournament patch selection, plain-English locked-test decision cards (with atomic `Use Recommended for All` + single-step apply), rollback-safe `.patch` fixes, and a **zero-orphan macOS headless browser driver** (`cdp-client.mjs` preferring `chrome-headless-shell`/Chromium with POSIX process-group isolation and safe `PPID === 1` reaping).
4. **Security Audit** *(Web Apps Only · Strictly Defensive 360° OWASP 2025 / ASVS 5.0 Audit + Zero-Breakage Gate)*
   - Audits local web repositories and/or user-owned live `https://` URLs with a zero-dependency Python 3 static + passive HTTP/TLS/CORS/cookies/HTML/DNS engine (99 rules, SSRF/DNS-rebinding IP pinning, multi-framework access-point mapper, and baseline diffing — zero active attacks or fuzzing).
   - Pairs deterministic scanning with deep parallel `/swarm` agentic review across OWASP Top 10:2025, ASVS 5.0, OWASP API Top 10, and OWASP LLM Top 10:2025 (BOLA/IDOR, BFLA, DAL vs. middleware-only auth, TOCTOU races, fail-closed `A10:2025`), outputting exact `file:line`-verified findings and a phased **P0–P3** defense-in-depth hardening plan.
   - **Mechanical Zero-Breakage Remediation Verification (`sec_verify_remediation`):** Before any finding can be marked `fixed`, `verify_remediation.py` + `browser_smoke.mjs` mechanically verify builds, tests, smoke checks, live zero-orphan headless browser behavior (`0` CSP violations, `0` console/page errors, `0` broken images, `0` unexpected `4xx`/`5xx`, non-blank UI), and a security re-scan — writing a SHA-256 receipt bound to the exact repo snapshot and surfacing a live **`Zero-Breakage Verified ✓`** badge in the Side Pane.
   - **One-Click Hardening Actions & QA Handoff:** Launch **Fix Critical/High (`<K>`)** or **Fix All `<N>` Flaws →** (Critical, High, Medium & Low) straight from the sticky dock or `5. Hardening Plan`, then jump into **Verify in Error Checker →** for full 4-pillar UI/functional sign-off.

---

## Standalone Headless `/skills` (No UI)

Prefer using any tool directly in Google Antigravity chat and terminal as a standalone `/skill` **without installing the MCP App Side Pane UI**? All four tools are published individually as zero-UI, MIT-licensed public repositories — each with complete architecture walkthroughs, CLI references, the research behind every mechanism, and full upstream credits:

| Antigravity Slash Command | Standalone Public Repository | What It Covers (Headless CLI + Chat) |
|---|---|---|
| **`/feature-builder`** | [wildwoodai/antigravity-feature-builder](https://github.com/wildwoodai/antigravity-feature-builder) | Phase 0 Grill Me+ design-tree refinement, 6-gate mechanical ledger (`adherence-ledger.mjs`), live PM checklist, anti-fake-evidence runtime verification, and Layer 2 SAST/SCA pre-check. |
| **`/optimizer`** | [wildwoodai/antigravity-optimizer](https://github.com/wildwoodai/antigravity-optimizer) | `opt-benchmark-architect` User-Wait & Loading-Screen Audit, mix-and-match benchmarks, mandatory SOTA research gate, DuoDiscover RL (`arXiv:2610.17184`), mechanical per-iteration SHA-256 receipts (`verify-iteration`), and opt-in Lean 4 Arm64 proofs. |
| **`/error-checker`** | [wildwoodai/antigravity-error-checker](https://github.com/wildwoodai/antigravity-error-checker) | App-type-adaptive 4-pillar anti-self-grading QA (`mqa.mjs`), SHA-256 hash-chained evidence ledger, blind independent verifier agents (`ec-checker`, `ec-patch-reviewer`, `ec-state-auditor`), zero-orphan macOS headless browser lifecycle, TLA+/PBT, and bounded guarded patch fix loop. |
| **`/security-audit`** | [wildwoodai/antigravity-security-audit](https://github.com/wildwoodai/antigravity-security-audit) | Strictly defensive, non-exploitative 360° web security audit (99-rule static + passive HTTP/TLS/DNS scanner, OWASP Top 10:2025, ASVS 5.0, API & LLM Top 10, P0–P3 hardening, and mechanical zero-breakage remediation verification with live browser CSP smoke checks). |

Install any standalone skill globally in two lines (or into `<project>/.agents/skills/<name>` for your team):
```bash
git clone https://github.com/wildwoodai/antigravity-<tool>.git ~/.gemini/config/skills/<tool>
# For error-checker and optimizer (which also bundle specialist subagents), run their zero-dependency installer:
# node scripts/install.mjs
```
Then run `/skills reload` in Google Antigravity and invoke `/feature-builder`, `/optimizer`, `/error-checker`, or `/security-audit`.

---

## Quick Installation

Builder Suite ships pre-bundled (`mcp-app/dist/app.html` + `mcp-app/dist/server.mjs`) so **no runtime `npm install` is needed** after installing the plugin.

### Install into Google Antigravity
```bash
git clone https://github.com/wildwoodai/Builder-Suite-for-Google-Antigravity.git
cd Builder-Suite-for-Google-Antigravity
node scripts/install-plugin.mjs
```

Antigravity discovers `~/.gemini/config/plugins/builder-suite/` automatically:
- Open **Builder Suite** from the Side Pane **`+`** menu or the **Left Sidebar**.
- Or invoke `/builder-suite` directly in any conversation thread!

### Rebuild from Source (Optional for Contributors)
```bash
cd mcp-app
npm install
npm run build
```

---

## Architecture & Repository Layout

```text
Builder-Suite-for-Google-Antigravity/
├── plugin.json                     # Antigravity plugin manifest ("builder-suite")
├── mcp_config.json                 # Single unified MCP App server ("builder-suite_suite")
├── bin/run-server                  # Portable Node launcher (resolves PLUGIN_ROOT dynamically)
├── assets/logo.svg                 # Wildwood Midnight Navy Frosted unified SVG emblem
├── scripts/install-plugin.mjs      # Zero-dependency installer to ~/.gemini/config/plugins/builder-suite
├── rules/
│   └── swarm-and-teamwork.md       # Conditional rule enabling native /swarm + /teamwork by default
├── mcp-app/
│   ├── src/
│   │   ├── project-detector.mjs    # Folder, MCP roots, GitHub repo, live Git branch & platform detection
│   │   ├── suite-state.mjs         # Triple-Lock per-project store, engine bridges & Kestrel Studio demo seeder
│   │   ├── security-audit-runner.mjs # Web security scanner + zero-breakage remediation verification bridge
│   │   ├── pdf-exporter.mjs        # Formatted Optimizer PDF report exporter (zero-orphan headless rendering)
│   │   ├── server.mjs              # SEP-1865 MCP server (Setup + fb_* + opt_* + ec_* + sec_* tools)
│   │   ├── client.ts               # Unified Wildwood v2027.4 MCP App frontend + anti-double-click guards
│   │   ├── views/                  # Modular views: setup, feature-builder, optimizer, error-checker, security-audit
│   │   ├── app.css                 # Strict Wildwood Design System v2027.4 CSS (dark-host safe)
│   │   └── convex-squircle-refract.ts
│   └── dist/
│       ├── app.html                # Single-file CSP-safe UI bundle
│       └── server.mjs              # Standalone Node ESM server bundle
├── engines/
│   ├── feature-builder/            # 6-gate mechanical adherence ledger CLI (adherence-ledger.mjs)
│   ├── optimizer/                  # DuoDiscover RL engine, verify-iteration receipts, budget math, Lean 4 arm64 gate & tests
│   ├── error-checker/              # Deterministic QA gate (mqa.mjs), zero-orphan cdp-client, drivers, SAST/SCA & MANIFEST.sha256
│   └── security-audit/             # Zero-dep Python 3 OWASP 2025/ASVS 5.0 scanner + verify_remediation.py + browser_smoke.mjs
├── skills/
│   ├── builder-suite/SKILL.md      # Unified orchestrator (Screen 1 -> Screen 2 -> 1 -> 2 -> 3 -> 4)
│   ├── feature-builder/SKILL.md    # Stage 1 skill + Grill Me+ refinement & verification playbooks
│   ├── optimizer/SKILL.md          # Stage 2 skill + macOS/Windows/iOS/Web/Backend playbooks
│   ├── error-checker/SKILL.md      # Stage 3 skill + macOS/Windows/iOS/Web/Backend playbooks
│   └── security-audit/SKILL.md     # Stage 4 Web-only defensive 360-degree security audit & hardening playbooks
├── agents/
│   ├── ec-checker.md               # Fresh-context blind QA verifier (model: inherit)
│   ├── ec-patch-reviewer.md        # Fresh-context blind Layer-B patch auditor (model: inherit)
│   ├── ec-state-auditor.md         # Fresh-context blind TLA+/PBT/security auditor (model: inherit)
│   └── opt-benchmark-architect.md  # Specialist Optimizer benchmark architect (model: inherit)
├── hooks/error-checker-guard.py    # Opt-in PreToolUse & Stop integrity guard hook
└── LICENSE                         # MIT License
```

---

## Non-Negotiable Safety & Verification Guarantees

- **Strict Model Lock (`model: inherit`):** Every subagent, `/swarm` worker, `/teamwork` team, verifier, and optimizer worker inherits the user's exact selected model — zero silent downgrades.
- **Zero Autonomous `git commit`:** Automated loops never bypass commit signing or create unauthorized commits; verified changes are staged cleanly or exported as `.patch` files for owner approval.
- **Anti-Fake-Evidence & Zero-Breakage Gates:** All four tools mechanically reject hand-waving or code-reading excuses — enforcing live runtime, visual, exact `file:line`, and tamper-evident SHA-256 receipts (`adherence-ledger.mjs`, `dd_campaign.py verify-iteration`, `mqa.mjs`, and `sec_verify_remediation` / `verify_remediation.py` + `browser_smoke.mjs`).
- **Zero-Orphan macOS Headless Browser Lifecycle:** Every browser QA, CSP smoke check, and PDF export run prefers dedicated headless binaries (`chrome-headless-shell`/Chromium), isolates POSIX process groups with synchronous teardown, and never leaves orphaned Chrome instances that hijack terminal auth (`gcloud`/`gh`).
- **Zero External Runtime CDNs:** The MCP App UI compiles into one self-contained `app.html` running cleanly under strict `default-src 'none'` CSP.

---

## License

MIT License — Copyright (c) 2026 Wildwood AI. See [LICENSE](./LICENSE).

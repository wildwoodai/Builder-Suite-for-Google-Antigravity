# Builder Suite for Google Antigravity

> **One unified native Antigravity MCP App plugin combining `1. Feature Builder`, `2. Optimizer`, `3. Error Checker`, and `4. Security Audit` (Web Apps Only) — running native `/swarm` + `/teamwork` multi-agent execution by default, protected by Triple-Lock per-project isolation, and styled in Wildwood Design System v2027.4 (Midnight Navy · Frosted Glassmorphism + Edge-to-Edge Mobile Architecture).**

[![License: MIT](https://img.shields.io/badge/License-MIT-1f5698.svg)](./LICENSE)
[![MCP Apps: SEP-1865](https://img.shields.io/badge/MCP%20Apps-SEP--1865-047857.svg)](https://github.com/modelcontextprotocol/ext-apps)
[![Design System: Wildwood v2027.4](https://img.shields.io/badge/Wildwood%20Design%20System-v2027.4-091d38.svg)](https://github.com/wildwoodai/wildwood-design-system)

Builder Suite merges four full-scale engineering workflows into one guided Antigravity Side Pane (`aux_pane`) and Global Sidebar (`global`) experience with two-way conversation thread control, collapsible auto-detection of your project & platform, a pre-flight Git branch selector, universal live progress bars on every waiting screen, a confirmation-guarded `Reset` control, native **`/swarm` + `/teamwork`** multi-agent execution by default, strict per-project state isolation, and seamless cross-tool handoff.

> **Prefer headless `/skills` without the UI?** Every tool in Builder Suite is also published as its own standalone, zero-UI Google Antigravity `/skill` repository — see [Standalone Headless `/skills` (No UI)](#standalone-headless-skills-no-ui) below.

---

## Screenshots

| Step 1 · Collapsible Auto-Detected Project & Platform | Step 2 · Tools, Git Branch & `/swarm` + `/teamwork` |
| :---: | :---: |
| ![Screen 1 Project & Platform](docs/screenshots/01-setup-project.png) | ![Screen 2 Tools, Branch & Swarm/Teamwork](docs/screenshots/02-setup-tools.png) |

| 1. Feature Builder (Kanban & 6-Gate Live Verify) | 2. Optimizer (Performance Gains & Modest vs. Ambitious) |
| :---: | :---: |
| ![Feature Builder Workspace](docs/screenshots/03-feature-builder.png) | ![Optimizer Workspace](docs/screenshots/04-optimizer.png) |

| 3. Error Checker (Actionable 4-Pillar QA & Decisions) | Narrow Side-Pane & Edge-to-Edge Mobile Collapse |
| :---: | :---: |
| ![Error Checker Workspace](docs/screenshots/05-error-checker.png) | ![Mobile & Narrow Layout](docs/screenshots/06-mobile-setup.png) |

---

## Key Capabilities & Guided Workflow

### Screen 1 · Collapsible Project & Platform Auto-Detection
At startup, Builder Suite inspects attached Antigravity workspace roots (`roots/list`), local manifests, git remotes/branches, or a pasted GitHub URL:
- **Identifies project name, local folder, git remote/branch, framework stack, and target platform** (`macOS Desktop`, `Web App`, `iOS / iPadOS`, `Windows Desktop`, or `Backend / CLI / Linux`) across **macOS, Windows, and Linux** hosts.
- **Zero-clutter collapsible cards:** When both source and platform are confidently detected, **Project Source** and **Target Platform** start neatly collapsed (`Auto-detected ✓ · Change ▾`) so you can confirm in one click — or expand either card to pick another folder, paste any GitHub URL, or override the platform.
- **Triple-Lock Per-Project Isolation:** Every workspace keeps its own scoped `project.json`, `workflow.json`, Feature Builder contract, Optimizer campaign (verified by repo root, workspace path, and platform), and Error Checker session — eliminating cross-project state or recommendation leakage across parallel threads.

### Screen 2 · Tools, Working Git Branch & `/swarm` + `/teamwork`
Choose **all four tools**, **any combination**, or **any single tool independently** (always ordered **1 → 2 → 3 → 4**), with two pre-flight safety & execution controls right before **`Confirm Tools & Begin Workflow →`**:
- **Working Git Branch Selector:** Live-inspects your local branches and working tree (`Clean tree ✓` or uncommitted-change counter) and lets you pick **Create a new branch** *(default when any code-editing tool is enabled)*, **Work on current branch** *(auto-default for read-only Error Checker `Check Only` or Security Audit)*, or **Switch to another branch**.
- **Default Multi-Agent Execution (`/swarm` + `/teamwork`):** Enabled by default via [`rules/swarm-and-teamwork.md`](./rules/swarm-and-teamwork.md) and all Builder Suite skills (with one-click overrides for `/swarm Only`, `/teamwork Only`, or `Single Agent`):
  - **Native `/swarm`** handles live parallel discovery, disjoint-file implementation (`workspace: "share"`), and fresh blind verification (`workspace: "inherit"`).
  - **Antigravity `/teamwork`** (`[skip-interview]`, `Model: "inherit"`) runs heavy autonomous multi-role campaigns (such as Optimizer Stage 3–4 RL loops and complex cross-cutting builds), falling back cleanly to native `/swarm` if unavailable.
- **Guided Multi-Step UX:** Live Journey Stepper, universal animated progress bars on every waiting screen, plain-English *"What You Should Do Right Now"* banners, a confirmation-guarded **Reset** button beside Refresh, instant choice confirmation toasts/banners, and global anti-double-click & duplicate-prompt cooldown guards.

### The 4 Unified Engineering Tools (1 → 2 → 3 → 4)

1. **Feature Builder** *(In-UI Grill Me+ Refinement, PM-Grade Tasks Table & 6-Gate Live Verification)*
   - Starts right after tool & goal setup with **`1. Refine`** (optional codebase-first **Grill Me+** design-tree interview in **Quick 3–5 Questions** or **Deep** mode, one clickable question card at a time, and 1-click **Refined Task Spec** approval that auto-seeds `REQ-01..REQ-N` and clears Gate G2/G3 Alignment).
   - Tracks work live on a project-manager **`2. Tasks`** table & mobile card list with unmistakable status icons (**green checkmark** completed, **spinning indicator** currently working, **unchecked box** upcoming), Kanban (`3. Kanban`), pre-change baselines (`G1`), live runtime verification + Before/After screenshot diffs (`G4`), zero UI/output drift & zero regressions (`G5–G6`), and a deterministic Layer 2 SAST/SCA pre-check.
   - Hands off `touchedFiles` and `protectedAreas` automatically to downstream tools.
2. **Optimizer** *(Goals-First Cloud & Performance Trade-Offs + DuoDiscover RL + Lean 4 Arm64 Proofs)*
   - Confirms optimization criteria first (**Improve Performance**, **Improve Efficiency**, **Lower Costs**) on `1. Goals` and gathers read-only cloud usage baselines (or transparent estimates) on `2. Cloud`, surfacing Speed vs. Cloud Cost trade-offs honestly.
   - Runs **Task-Related Area Only** (strictly files/components touched by Feature Builder) **or Entire App** (3-lens survey across codebase, local compute/RAM/energy, and paid external API spend).
   - **Mandatory Phase 00A → 00B Research Gate:** Exhaustively studies the scoped codebase and conducts deep external SOTA research (`dd_campaign.py record-research`) BEFORE proposing targets.
   - **Plain-English Benchmark-First ROI:** Measures untouched `>= 4x` baselines first with zero budget spent, presents a **Performance Gains** table (`High Gain` / `Moderate Gain` / `Small Gain` / `Skip`), supports **Pilot 1 Top Target First**, and provides clear **Option 1 · Modest** vs. **Option 2 · Ambitious** decision cards with Ultra 5x/20x weekly quota estimates.
   - **Opt-In Formally Verified Lean 4 Arm64 Assembly Pass:** Available exclusively on compiled native binaries (automatically excluded on web targets) with zero-axiom Lean 4 kernel-checked equivalence proofs and runtime ABI verification.
3. **Error Checker** *(Anti-Self-Grading 4-Pillar QA & Guarded Fix Loop)*
   - Runs **Feature / Changed Area Only** (scoped via `mqa impact-map`) **or Entire App** across **Web/SaaS**, **macOS & Windows Desktop**, **iOS**, **Backend/API/CLI**, and opt-in **60fps Video/Canvas/3D** apps.
   - Records Features/Contracts, Real-World Verification, UI Design Adherence, and Formal TLA+/PBT State checks into a SHA-256 hash-chained ledger with fresh-context blind verifier subagents (`ec-checker`, `ec-patch-reviewer`, `ec-state-auditor`), Round 2+ Parallel Worktree Tournament patch selection, plain-English decision cards, and rollback-safe `.patch` fixes.
4. **Security Audit** *(Web Apps Only · Strictly Defensive 360° OWASP 2025 / ASVS 5.0 Audit)*
   - Audits local web repositories and/or user-owned live `https://` URLs with a zero-dependency Python 3 static + passive HTTP/TLS/CORS/cookies/HTML/DNS engine (99 rules, SSRF/DNS-rebinding IP pinning, multi-framework access-point mapper, and baseline diffing — zero active attacks or fuzzing).
   - Pairs deterministic scanning with deep parallel `/swarm` agentic review across OWASP Top 10:2025, ASVS 5.0, OWASP API Top 10, and OWASP LLM Top 10:2025 (BOLA/IDOR, BFLA, DAL vs. middleware-only auth, TOCTOU races, fail-closed `A10:2025`), outputting exact `file:line`-verified findings and a phased **P0–P3** defense-in-depth hardening plan.

---

## Standalone Headless `/skills` (No UI)

Prefer using any tool directly in Google Antigravity chat and terminal as a standalone `/skill` **without installing the MCP App Side Pane UI**? All four tools are published individually as zero-UI, MIT-licensed public repositories — each with complete architecture walkthroughs, CLI references, the research behind every mechanism, and full upstream credits:

| Antigravity Slash Command | Standalone Public Repository | What It Covers (Headless CLI + Chat) |
|---|---|---|
| **`/feature-builder`** | [wildwoodai/antigravity-feature-builder](https://github.com/wildwoodai/antigravity-feature-builder) | Phase 0 Grill Me+ design-tree refinement, 6-gate mechanical ledger (`adherence-ledger.mjs`), live PM checklist, anti-fake-evidence runtime verification, and Layer 2 SAST/SCA pre-check. |
| **`/optimizer`** | [wildwoodai/antigravity-optimizer](https://github.com/wildwoodai/antigravity-optimizer) | Goals-first performance/efficiency/cloud-cost trade-offs, mandatory SOTA research gate, DuoDiscover RL (`arXiv:2610.17184`), lossless zero-regression parity, and opt-in Lean 4 Arm64 proofs. |
| **`/error-checker`** | [wildwoodai/antigravity-error-checker](https://github.com/wildwoodai/antigravity-error-checker) | App-type-adaptive 4-pillar anti-self-grading QA (`mqa.mjs`), SHA-256 hash-chained evidence ledger, blind independent verifier agents (`ec-checker`, `ec-patch-reviewer`, `ec-state-auditor`), TLA+/PBT, and guarded patch fix loop. |
| **`/security-audit`** | [wildwoodai/antigravity-security-audit](https://github.com/wildwoodai/antigravity-security-audit) | Strictly defensive, non-exploitative 360° web security audit (99-rule static + passive HTTP/TLS/DNS scanner, OWASP Top 10:2025, ASVS 5.0, API & LLM Top 10, baseline diffs, and P0–P3 hardening). |

Install any standalone skill globally in two lines (or into `<project>/.agents/skills/<name>` for your team):
```bash
git clone https://github.com/wildwoodai/antigravity-<tool>.git ~/.gemini/config/skills/<tool>
# For error-checker (which also bundles the 3 blind verifier agents), run its zero-dependency installer:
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
│   ├── optimizer/                  # DuoDiscover RL engine, budget math, hardened Lean 4 arm64 proof gate & tests
│   ├── error-checker/              # Deterministic QA gate (mqa.mjs), drivers, detectors, SAST/SCA & MANIFEST.sha256
│   └── security-audit/             # Zero-dep Python 3 static + passive HTTP/TLS/DNS OWASP 2025 / ASVS 5.0 engine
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
- **Anti-Fake-Evidence Gates:** All four tools mechanically reject hand-waving or code-reading excuses and require live runtime, visual, exact `file:line`, or cryptographic hash-chained evidence.
- **Zero External Runtime CDNs:** The MCP App UI compiles into one self-contained `app.html` running cleanly under strict `default-src 'none'` CSP.

---

## License

MIT License — Copyright (c) 2026 Wildwood AI. See [LICENSE](./LICENSE).

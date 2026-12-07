# Builder Suite for Google Antigravity

> **One unified native Antigravity MCP App plugin combining `1. Feature Builder`, `2. Optimizer`, and `3. Error Checker` — styled in Wildwood Design System v2027.4 (Midnight Navy · Frosted Glassmorphism + Edge-to-Edge Mobile Architecture).**

[![License: MIT](https://img.shields.io/badge/License-MIT-1f5698.svg)](./LICENSE)
[![MCP Apps: SEP-1865](https://img.shields.io/badge/MCP%20Apps-SEP--1865-047857.svg)](https://github.com/modelcontextprotocol/ext-apps)
[![Design System: Wildwood v2027.4](https://img.shields.io/badge/Wildwood%20Design%20System-v2027.4-091d38.svg)](https://github.com/wildwoodai/wildwood-design-system)

Builder Suite merges three full-scale engineering workflows into one seamless Antigravity Side Pane (`aux_pane`) and Global Sidebar (`global`) experience with two-way conversation thread control, automatic project & platform detection, flexible tool combinations, and scoped cross-tool handoff.

---

## Screenshots

| Step 1 · Project & Platform Detection | Step 2 · Choose Tools & Scope (1 → 2 → 3) |
| :---: | :---: |
| ![Screen 1 Project & Platform](docs/screenshots/01-setup-project.png) | ![Screen 2 Tools & Scope](docs/screenshots/02-setup-tools.png) |

| 1. Feature Builder (Kanban & 6-Gate Verify) | 2. Optimizer (ROI, Benchmarks & Wins) |
| :---: | :---: |
| ![Feature Builder Workspace](docs/screenshots/03-feature-builder.png) | ![Optimizer Workspace](docs/screenshots/04-optimizer.png) |

| 3. Error Checker (4-Pillar QA & Ledger) | Narrow Side-Pane & Mobile Collapse |
| :---: | :---: |
| ![Error Checker Workspace](docs/screenshots/05-error-checker.png) | ![Mobile & Narrow Layout](docs/screenshots/06-mobile-setup.png) |

---

## How the Unified Workflow Works

### Screen 1 · Automatic Project & Platform Identification
At the outset, Builder Suite automatically checks whether your Antigravity thread has an attached workspace folder (via MCP `roots/list`) or a GitHub repository URL:
- **Identifies the project name, local folder, git remote/branch, framework stack, and target platform** (`macOS Desktop`, `Web App`, `iOS / iPadOS`, `Windows Desktop`, or `Backend / CLI / Linux`) — runs natively on **macOS, Windows, and Linux** hosts via cross-platform Node/Python tooling.
- **States what it detected clearly on Screen 1** so you can confirm in one click — or switch immediately by clicking **Pick Folder…** (native OS folder dialog) or pasting any **GitHub repository URL** (`https://github.com/owner/repo` or `owner/repo`).

### Screen 2 · Choose Any Combination of the 3 Tools + Scope
After confirming your project and platform, choose **all three**, **any two**, or **any single tool independently** — always displayed and executed in canonical order:

1. **Feature Builder** *(6-Gate Prompt Adherence & Live Verification)*
   - Captures pre-change visual/functional baselines (`G1`), breaks every prompt detail into atomic requirements (`G3`), confirms UI/scope alignment (`G2`), builds live on the Kanban board, proves completion via live runtime checks + Before/After screenshot diffs (`G4`), and verifies zero UI drift & zero feature regressions (`G5–G6`).
   - Tracks `touchedFiles` and `protectedAreas` for automatic handoff to downstream tools.
2. **Optimizer** *(Gemini 4 Neon DuoDiscover RL Optimization)*
   - Runs **Task-Related Area Only** (optimizing strictly the files/components touched by Feature Builder) **or Entire App** (3-lens survey across codebase, local RAM/energy, and paid external API spend).
   - **Mandatory Deep Codebase Study + Very Deep External Research First (Phase 00A → 00B):** Studies the entire scoped codebase and then conducts multi-source external research (`search_web`, official platform/runtime docs, papers, benchmarks, provider caching docs) persisted via `dd_campaign.py record-research` BEFORE proposing any targets.
   - Benchmark-first workflow: measures untouched baselines first with zero budget committed, publishes honest Modest vs. Ambitious ROI tables with Ultra 5x/20x weekly quota guards, and guarantees 100% lossless quality & zero regressions.
   - Works identically across **Web Apps, Desktop Apps (macOS/Windows/Linux), Mobile Apps, and Backend/API/CLI projects**; executable-only add-ons (such as the opt-in formally verified native assembly pass) apply strictly to compiled native binaries and are automatically excluded on web targets.
3. **Error Checker** *(Anti-Self-Grading 4-Pillar QA & Guarded Fix Loop)*
   - Runs **Feature / Changed Area Only** (scoped via `mqa impact-map` to affected components + impacted neighbors) **or Entire App**.
   - App-type-adaptive 4-pillar QA across **Web/SaaS**, **macOS & Windows Desktop**, **iOS**, **Backend/API/CLI**, and opt-in **60fps Video/Canvas/3D** apps (Features/Contracts, Real-World Verification, UI Design Adherence, and Formal TLA+/PBT State invariants) into a SHA-256 hash-chained ledger with blind read-only verifier subagents (`ec-checker`, `ec-patch-reviewer`, `ec-state-auditor`) and rollback-safe `.patch` fixes.

---

## Quick Installation

Builder Suite ships pre-bundled (`mcp-app/dist/app.html` + `mcp-app/dist/server.mjs`) so **no runtime `npm install` is needed** after installing the plugin.

### Install into Google Antigravity
```bash
git clone https://github.com/wildwoodai/Builder-Suite-for-Google-Antigravity.git
cd Builder-Suite-for-Google-Antigravity
node scripts/install-plugin.mjs
```

Antigravity discovers `~/.gemini/config/plugins/builder-suite/` automatically with no restart required:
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
├── mcp-app/
│   ├── src/
│   │   ├── project-detector.mjs    # Folder, MCP roots, GitHub repo & platform detection + native folder picker
│   │   ├── suite-state.mjs         # Unified session/handoff store, engine bridges & Kestrel Studio demo seeder
│   │   ├── server.mjs              # SEP-1865 MCP server (Setup + fb_* + opt_* + ec_* tools)
│   │   ├── client.ts               # Unified Wildwood v2027.4 MCP App frontend
│   │   ├── views/                  # Modular views: setup-view, feature-builder-view, optimizer-view, error-checker-view
│   │   ├── app.css                 # Strict Wildwood Design System v2027.4 CSS (0 lint errors)
│   │   └── convex-squircle-refract.ts
│   └── dist/
│       ├── app.html                # Single-file CSP-safe UI bundle
│       └── server.mjs              # Standalone Node ESM server bundle
├── engines/
│   ├── feature-builder/            # 6-gate mechanical adherence ledger CLI (adherence-ledger.mjs)
│   ├── optimizer/                  # DuoDiscover RL engine, budget math, Lean 4 arm64 gate & unit tests
│   └── error-checker/              # 28-command deterministic QA gate (mqa.mjs), drivers, detectors & MANIFEST.sha256
├── skills/
│   ├── builder-suite/SKILL.md      # Unified orchestrator (Screen 1 -> Screen 2 -> 1 -> 2 -> 3)
│   ├── feature-builder/SKILL.md    # Stage 1 skill + verification playbooks
│   ├── optimizer/SKILL.md          # Stage 2 skill + macOS/Windows/iOS/Web platform playbooks
│   └── error-checker/SKILL.md      # Stage 3 skill + macOS/Windows/iOS/Web platform playbooks
├── agents/
│   ├── ec-checker.md               # Fresh-context blind QA verifier (model: inherit)
│   ├── ec-patch-reviewer.md        # Fresh-context blind Layer-B patch auditor (model: inherit)
│   └── ec-state-auditor.md         # Fresh-context blind TLA+/PBT/security auditor (model: inherit)
├── hooks/error-checker-guard.py    # Opt-in PreToolUse & Stop integrity guard hook
└── LICENSE                         # MIT License
```

---

## Non-Negotiable Safety & Verification Guarantees

- **Strict Model Lock (`model: inherit`):** Every subagent, verifier, and optimizer worker inherits the user's selected model — zero silent downgrades.
- **Zero Autonomous `git commit`:** Automated loops never bypass commit signing or create unauthorized commits; verified changes are staged cleanly or exported as `.patch` files for owner approval.
- **Anti-Fake-Evidence Gates:** All three tools mechanically reject code-reading excuses and require live runtime, visual, or cryptographic hash-chained evidence.
- **Zero External Runtime CDNs:** The MCP App UI compiles into one self-contained `app.html` running cleanly under strict `default-src 'none'` CSP.

---

## License

MIT License — Copyright (c) 2026 Wildwood AI. See [LICENSE](./LICENSE).

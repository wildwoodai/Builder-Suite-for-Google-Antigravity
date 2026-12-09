# Builder Suite Native MCP App Protocol (Error Checker View)

Every Error Checker run opens and updates the unified **Builder Suite native Antigravity MCP App** (`builder-suite_suite`, resource `ui://builder-suite/app.html`, MIME `text/html;profile=mcp-app`), styled strictly in **Wildwood Design System v2027.4**, directly inside Antigravity's **Side Pane (`aux_pane`)** and **Left Sidebar (`global`)**.

---

## 1. Primary Launch & Live Progress Sequence (`open_builder_suite` + `bs_update_progress`)

1. **Open / Refresh Side Pane:**
   ```json
   open_builder_suite({
     "screen": "error-checker",
     "subview": "overview",
     "projectPath": "<projectDir>",
     "note": "- <short bullet 1 (<=100 chars)>\n- <short bullet 2>\n- <short bullet 3>"
   })
   ```
2. **Stream Project-Scoped Live Activity:**
   - Call `bs_update_progress` with `projectPath`, `tool: "error-checker"`, `phase`, `message`, `detail`, and `percent` (`0–100`) during active work. Activity is stored strictly per project (`activities/<sha16>.json`) so concurrent threads on other apps never bleed across.
   - **Always close cleanly when done or waiting on the user:** call `bs_update_progress({ projectPath: "<dir>", tool: "error-checker", done: true, phase: "Complete — Waiting on Review", message: "- <bullet 1: fixes verified>\n- <bullet 2: checks passed>\n- <bullet 3: what's waiting on user>" })` AND refresh `open_builder_suite({ screen: "error-checker", note: "- <2–4 short direct bullets, <=100 chars each — never a dense paragraph>" })`.
3. **Human-First Default View (`Summary & Next Steps`):**
   - Renders a plain-English **Status Hero** (never misleading raw percentages), front-and-center **Decisions Waiting On You** with guarded 1-click buttons, **What To Do Next**, **What Gemini Already Fixed & Verified**, collapsible rule-grouped style/lint notices, and 1-click `Open Visual Report ↗` / `View Patch Diff ↗` aux-pane openers.
   - Detailed views (**Issues & Fixes**, **Pillars & Tests**, **Evidence & Ledger**) remain 1 click away for deep technical inspection.

---

## 2. Durable Ledger Milestones (`mqa loop-record`)

Record every transition into `<runDir>/ledger.jsonl` via `node "$HOME/.gemini/config/plugins/builder-suite/engines/error-checker/scripts/mqa.mjs" loop-record`:
- `phase`: `preflight | discover | baseline | triage | plan | fixing | retesting | rebuild | sweep | checker | widening | done`
- `fix-plan`: cause ID, title, pillar, suspected root cause, ordered `steps` (`S1..Sk`), target files, `around_checks`
- `fix-attempt`: `attempt`, `status` (`started | patched | retesting | passed_local | failed_check | regressed | audit_rejected | rolled_back | queued_for_sweep`), `completed_step_ids`, `patch_file`, `patch_sha256`, `nearby_results`, `rollback_reason`
- `fix-parked`: `cause`, `reason_code`, `summary`, `decision_needed`, `recommended_command`
- `loop-exit`: `round`, `exit` (`CLEAN | NEEDS_YOU | OUT_OF_BUDGET | STALLED | OSCILLATION`), `summary`

---

## 3. Authoritative Check-Off & Security Invariants

- **Strictly Read-Only on Target Projects:** None of the MCP tools can mutate `ledger.jsonl`, `owner-decisions.json`, locked `.qa/master-qa-loop/*` specs, or verdicts. Every user decision routes through guarded 1-click chat prompts (`app.sendMessage`) and owner-approved actions.
- **Anti-Self-Grading Check-Off:** An issue turns emerald **Checked Off (`verified_fixed`)** ONLY when `engines/error-checker/scripts/dashboard/state.mjs` confirms:
  1. Non-draft run with every finding for that cause clean on the latest round, AND
  2. Zero `newly_broken` regressions against the Round 0 baseline, AND
  3. Zero SHA-256 ledger, lock, or `MANIFEST.sha256` integrity errors, AND
  4. An independent `ec-checker` recorded `verdict: "agree"` **after** the final result entry.
- **Blind Verifier Isolation:** `ec-checker`, `ec-patch-reviewer`, and `ec-state-auditor` set `inheritMcp: false` so blind verifiers never inherit MCP tools or fixer rationales.

---

## 4. Optional Standalone CLI HTML Fallback (`mqa dashboard`)

For non-Antigravity terminals, CI review, external browsers, or recordings larger than 24 MiB requiring raw HTTP 206 byte-range seeking, the loopback CLI server remains available:

```sh
node "$HOME/.gemini/config/plugins/builder-suite/engines/error-checker/scripts/mqa.mjs" dashboard \
  --project "<projectDir>" \
  --session "<projectDir>/.qa/master-qa-loop/runs/<sessionId>" \
  --port 0 --json
```

Binds strictly to `127.0.0.1` (`GET`/`HEAD` only). If opened via Antigravity's `browser` subagent, always pass `Model: "inherit"` per `lock-selected-model.md`.

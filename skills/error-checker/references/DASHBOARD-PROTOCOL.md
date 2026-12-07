# Native Antigravity MCP App QA Project Manager Protocol

Every `/master-qa-loop` run opens and drives the **native Antigravity MCP App** (`master-qa-loop_mqa`, resource `ui://master-qa-loop/dashboard.html`, MIME `text/html;profile=mcp-app`), styled strictly in `wildwoodai/wildwood-design-system` (`v2027.4` Midnight Frosted desktop, concentric tablet, and edge-to-edge mobile/Side-Pane layouts), directly inside Antigravity's **Side Pane (`aux_pane`)** and **Left Sidebar (`global`)** — zero localhost HTTP daemon, zero external CDN fetches, and zero browser subagent overhead.

---

## 1. Primary Launch Sequence (`mqa_open_dashboard`)

The plugin registers a single namespaced MCP server (`master-qa-loop_mqa` via `mcp_config.json` -> `$HOME/.gemini/config/plugins/master-qa-loop/bin/mqa-mcp-server`) exposing **1 model-visible tool** (`mqa_open_dashboard`) and **4 app-only tools** (`visibility: ["app"]`, zero model context token cost).

1. **Auto-Open / Live-Update from the Active Thread (Step 0 & Round Transitions):**
   - For multi-round sessions (default `/master-qa-loop`):
     Call `mqa_open_dashboard` with `{ "project": "<projectDir>", "session": "<projectDir>/.qa/master-qa-loop/runs/<sessionId>" }`.
   - For single-run checks (`/master-qa-loop check` or `baseline`):
     Call `mqa_open_dashboard` with `{ "project": "<projectDir>", "run": "<runDir>" }` (plus optional `"against"`, `"tab"`, or `"issue_id"`).
   - Calling `mqa_open_dashboard` again on major phase or round updates refreshes the open Side Pane live. Initial `structuredContent` is compacted strictly `< 450 KiB` (staying well inside Antigravity's 1 MiB trajectory cap).
2. **Direct User Launch (`{}` Empty Args):**
   - Users can open **Master QA Loop** anytime from the Side Pane `+` menu (`aux_pane`) or the Left Sidebar (`global`).
   - With `{}` empty args, the server checks `${PLUGIN_DATA}/registry.json` and MCP workspace roots (`listRoots()`) for active or recent `.qa/master-qa-loop/` runs, or loads an isolated synthetic `SampleVideoStudio` demo under `${PLUGIN_DATA}/demo/` so the UI is immediately interactive.
3. **Live Server Reload After Plugin Updates:**
   - After reinstalling the plugin, refresh `master-qa-loop_mqa` without restarting Antigravity via `RefreshMcpServers`. Note: newly registered MCP servers become model-callable on the **next user turn**, while users can open them immediately from the Side Pane `+` menu or Left Sidebar.

---

## 2. Live Updates & Two-Way Interactive Thread Controls

The bundled single-file MCP App (`mcp-app/dist/dashboard.html`, `@modelcontextprotocol/ext-apps`, strict CSP `default-src 'none'`) polls app-only `mqa_app_get_state` every 2 s with `lastStateHash` short-circuiting and keyed DOM patching — preserving scroll position, open Evidence Drawers, video playback, and inline prompt drafts.

1. **Durable Gate Milestones (`mqa loop-record`):** Record every transition into `ledger.jsonl`:
   - `phase`: `preflight | discover | baseline | triage | plan | fixing | retesting | rebuild | sweep | checker | widening | done`
   - `fix-plan`: cause ID, title, pillar, suspected root cause, ordered `steps` (`S1..Sk`), target files, `around_checks`
   - `fix-attempt`: `attempt`, `status` (`started | patched | retesting | passed_local | failed_check | regressed | audit_rejected | rolled_back | queued_for_sweep`), `completed_step_ids`, `patch_file`, `patch_sha256`, `nearby_results`, `rollback_reason`
   - `fix-parked`: `cause`, `reason_code`, `summary`, `decision_needed`, `recommended_command`
   - `loop-exit`: `round`, `exit` (`CLEAN | NEEDS_YOU | OUT_OF_BUDGET | STALLED | OSCILLATION`), `summary`
2. **Ephemeral Sub-Minute Progress (`<runDir>/live-activity.json`):** For long recordings, builds, or video audits, atomically overwrite `<runDir>/live-activity.json` with `{ "ts": "<ISO>", "agent": "<role>", "message": "<status>", "progress_pct": <0-100> }`. Expires automatically after 60 s and never pollutes `ledger.jsonl`.
3. **Capability-Gated Thread Controls (`app.getHostCapabilities()`):**
   - **Side Pane (`aux_pane`, `caps.message` & `caps.updateModelContext` present):**
     - `app.sendMessage(...)`: 1-click **Run QA Check**, **Resume Loop**, **Fix in Thread**, **Ask Agent**, Owner Inbox decisions (**Confirm Rule**, **Spot-Check Only**, **Remove**, **Waive Anomaly**), and **Report Escaped Bug** modal.
     - `app.updateModelContext(...)`: explicit user-click **Attach to Chat** context pill (never called passively).
     - `com.google.antigravity/toggle-aux-pane`: clicking workspace file chips in Fix Plans, diffs, or `ui-lint` leads opens the exact project-confined `file://` tab in Antigravity's Side Pane (gracefully degrades on `-32601`).
   - **Left Sidebar (`global`, no owning conversation):** `message` and `updateModelContext` are absent; thread actions degrade cleanly to copying the exact `/master-qa-loop` or `mqa decide` command to clipboard.
4. **App-Only Evidence & Session Tools (`visibility: ["app"]`):**
   - `mqa_app_get_state`: full `DashboardState` JSON + project-confined `file://` URIs + `lastStateHash` unchanged short-circuit.
   - `mqa_app_get_media`: 16-hex capability token lookup only (rejects raw paths), PNG `data:` URIs, 512 KiB bounded text previews, 2 MiB chunked base64 Blob `<video>` streaming up to 24 MiB, and `.svg`/`.html` neutralization to `text/plain`.
   - `mqa_app_list_sessions` & `mqa_app_demo_action` (`start | reset | advance` strictly inside `${PLUGIN_DATA}/demo/`).

---

## 3. Authoritative Check-Off & Security Invariants

- **Strictly Read-Only on Target Projects:** None of the 5 MCP tools can mutate `ledger.jsonl`, `owner-decisions.json`, locked `.qa/master-qa-loop/*` specs, or verdicts. Every user ruling routes through visible chat prompts (`app.sendMessage`) and `mqa decide` / owner YubiKey-signed commits.
- **Anti-Self-Grading Check-Off:** An issue turns emerald **Checked Off (`verified_fixed`)** ONLY when `scripts/dashboard/state.mjs` confirms:
  1. Non-draft run with every finding for that cause clean on the latest round, AND
  2. Zero `newly_broken` regressions against the Round 0 baseline, AND
  3. Zero SHA-256 ledger, lock, or `MANIFEST.sha256` integrity errors, AND
  4. An independent `mqa-checker` recorded `verdict: "agree"` **after** the final result entry.
  - Until (4) lands, locally fixed items show **"Fixed locally — awaiting Independent Checker"** and remain unchecked.
- **Zero-Dep Core & Blind Verifier Isolation:** `mcp-app/dist/{server.mjs,dashboard.html}` ships prebuilt outside `scripts/` (zero `node_modules/` in the installed plugin; dynamically imports `$HOME/.gemini/config/plugins/master-qa-loop/scripts/dashboard/state.mjs` so `MANIFEST.sha256` stays immutable). All 3 read-only subagents set `inheritMcp: false` so blind verifiers never inherit MCP tools.

---

## 4. Optional Headless / CI Browser Fallback (`mqa dashboard`)

For non-Antigravity terminals, CI review, external browsers, or recordings larger than 24 MiB requiring raw HTTP 206 byte-range seeking, the loopback CLI server (`scripts/dashboard/server.mjs`) remains available:

```sh
node "$HOME/.gemini/config/plugins/master-qa-loop/scripts/mqa.mjs" dashboard \
  --project "<projectDir>" \
  --session "<projectDir>/.qa/master-qa-loop/runs/<sessionId>" \
  --port 0 --json
```

Binds strictly to `127.0.0.1` (`GET`/`HEAD` only). If opened via Antigravity's `browser` subagent, always pass `Model: "inherit"` per `lock-selected-model.md`.

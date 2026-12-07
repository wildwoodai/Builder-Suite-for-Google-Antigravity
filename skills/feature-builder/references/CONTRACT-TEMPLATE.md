# Feature Builder Contract & Alignment Brief Templates

Use these structures when documenting the baseline, opening **Builder Suite → 1. Feature Builder** (`open_builder_suite`), asking alignment questions, or presenting the final PM Benchmark Sign-Off across any app type (Web, Desktop, Mobile, or Backend/API/CLI).

---

## 1. Phase 1–2 · Initialize Contract & Open Builder Suite Side Pane

In **Google Antigravity**, call the `builder-suite_suite` MCP tools directly:

```text
1. fb_init_contract({ title: "Billing Export & Filter Bar Polish", target: "Web App · Reports Page & CSV Export API" })
2. fb_record_baseline({
     contractId,
     ui: "Filter bar wraps onto 2 rows at 900px width; Export button sits misaligned 14px below the search input (or for CLI/API: current JSON schema and exit codes)",
     functionality: "Date picker, pagination, CSV download, and Cmd/Ctrl+K search work cleanly",
     screenshots: ["/abs/path/before_reports_bar.png"], // omit or [] for headless Backend/CLI projects
     protectedAreas: ["Left navigation sidebar", "Pagination controls", "GET /api/reports JSON schema"]
   })
3. fb_add_requirement({ ... })   # Repeat for every atomic REQ-01..REQ-N (include touchedFiles!)
4. open_builder_suite({ screen: "feature-builder", subview: "board" })
```

**CLI Fallback:**
```bash
LEDGER="$HOME/.gemini/config/plugins/builder-suite/engines/feature-builder/adherence-ledger.mjs"
node "$LEDGER" init --file "<scratch_dir>/adherence-contract.json" \
  --title "Billing Export & Filter Bar Polish" --target "Web App · Reports Page & CSV Export API"
```

---

## 2. Phase 3 · Pre-Implementation Alignment Brief (Use ONLY When Needed)

Trigger this brief BEFORE editing code whenever ANY of the three conditions holds:
1. Something in the user's prompt is ambiguous or underspecified.
2. Implementing the ask requires UI or public API/CLI decisions whose exact design wasn't specified.
3. The change will alter, relocate, hide, or impact any existing feature.

Register the questions first with `fb_set_alignment({ contractId, status: "pending-user", questions, uiOptions, featureImpacts })` and call `open_builder_suite({ screen: "feature-builder" })` so the interactive alignment banner renders in the Side Pane.

### Template

```markdown
Before I make changes, I inspected the current `<target area>` and want to align on a few specifics so the result matches exactly what you want:

### 1. Clarifying Questions
- **Q1:** `<Specific ambiguity>` — should it behave as **A** (`<behavior>`) or **B** (`<behavior>`)?

### 2. Proposed Options *(when UI or API design choices are needed)*
- **Option A (Recommended):** `<Exact layout or contract description>` — *Pros:* `...` | *Trade-off:* `...`
- **Option B:** `<Alternative description>` — *Pros:* `...` | *Trade-off:* `...`

### 3. Impact on Existing Features *(whenever existing functionality is affected)*
- **`<Existing feature name>`:** Currently `<how it works now>`. This change will `<exact effect>`.
  - *Keep as-is / alternative:* `<how we can preserve or adjust it if you prefer>`.

Let me know your preferences here (or type your choice and click **Approve & Continue Thread →** inside Builder Suite's Side Pane) and I'll implement and verify every item live!
```

*(Tip: When there are crisp discrete choices, prefer the `ask_question` tool so the user can pick in one click!)*

---

## 3. Example Atomic Requirement Decomposition (Phase 2)

A multi-part user request breaks into **atomic, measurable PM benchmark items** across UI, interaction, and backend/CLI clauses:

| ID | Title / Priority / Category | Verbatim User Intent | Objective Pass Criteria (Benchmark) | Live Runtime Verification Method |
|---|---|---|---|---|
| `REQ-01` | Single-row aligned filter toolbar · `high` · `Layout` | *"Keep the search input, status dropdown, and Export CSV button on one centered horizontal row with matching heights."* | All 3 controls share identical `36px` height (`<= 2px` delta) and aligned horizontal baseline at `1440×900` and `900×900` with zero overflow. | Open live preview at `1440×900` & `900×900` → capture BEFORE & AFTER PNGs → verify `getBoundingClientRect()` heights & inspect crops via `read_file`. |
| `REQ-02` | Preserve sidebar when window maximizes · `high` · `Layout` | *"Don't collapse the left navigation sidebar when maximizing the desktop window."* | Maximizing or entering full-screen keeps the left sidebar visible (`width >= 200px`) and all navigation links clickable. | Launch fresh desktop build → maximize window → capture AFTER PNG and click 2 sidebar routes live. |
| `REQ-03` | CSV export includes UTC ISO timestamps · `critical` · `API / CLI` | *"Make sure exported CSV rows include an `updated_at` UTC ISO-8601 column and preserve existing columns in order."* | `GET /api/reports.csv` (or `mycli export --csv`) returns HTTP 200 / exit 0 with original headers intact plus valid UTC ISO-8601 `updated_at` on every row. | Call live endpoint / run compiled CLI against realistic test data → inspect actual output headers, row values, and exit code. |

### MCP Tool Registration Example

```text
fb_add_requirement({
  contractId: "<contractId>",
  title: "Single-row aligned filter toolbar",
  priority: "high",
  category: "Layout",
  quote: "Keep the search input, status dropdown, and Export CSV button on one centered horizontal row with matching heights",
  criteria: "All 3 controls measure 36px height (<=2px delta) on one row at 1440px and 900px with 0px horizontal overflow",
  verify: "Capture live preview PNGs at 1440x900 & 900x900, verify computed bounding rects, and inspect BEFORE vs AFTER PNGs",
  beforeScreenshots: ["/abs/path/before_reports_bar.png"],
  touchedFiles: ["src/components/ReportsToolbar.tsx", "src/styles/reports.css"]
})
```

---

## 4. Final PM Benchmark Sign-Off Table (Include in Final User Reply)

```markdown
### Feature Builder Adherence Sign-Off

| Req | Task / User Ask | Benchmark Result | Live Runtime Evidence (Before → After) |
|---|---|---|---|
| `REQ-01` | Single-row aligned filter toolbar | **PASS** (Round 1) | Verified live at `1440×900` & `900×900`; all 3 controls aligned at `36px` vs wrapped `58px` baseline (`after_r1_toolbar.png`). |
| `REQ-02` | Sidebar stays visible on maximize | **PASS** (Round 1) | Maximized fresh desktop build; left sidebar remained `240px` wide and interactive (`after_r1_max.png`). |
| `REQ-03` | CSV export includes `updated_at` | **PASS** (Round 1) | Hit live endpoint on sample dataset; HTTP 200, original columns preserved, valid UTC ISO-8601 values on all 12 rows. |

- **UI / Output Drift Audit (G5):** **PASS** — Compared adjacent views / unchanged API & CLI outputs against Phase 1 baseline; zero unrequested drift.
- **Existing Feature Integrity Audit (G6):** **PASS** — Re-tested `<list of baseline features verified live>`; zero regressions.
- **Adherence Benchmark Gate:** `PASS (N/N requirements, 6/6 gates)`.
- **Builder Suite Side Pane:** Updated to `6/6 Gates PASS` (open **Verified** tab for Before/After diffs and Markdown export).
```

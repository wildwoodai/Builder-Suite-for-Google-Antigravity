# Phase 0 · In-UI Grill Me+ Task Refinement Playbook (`1. Refine`)

**Grill Me+** adapts Antigravity's `/grill-me` design-tree interview methodology directly into the **Builder Suite Side Pane (`1. Refine`)** so you and the user reach shared, codebase-grounded clarity *before* a single line of code is edited — without dumping walls of questions into chat.

---

## The 6 Non-Negotiable Grill Me+ Rules

### 1. Codebase-First Pre-Scan (Zero Redundant Questions)
Before pushing Question #1:
1. Call `bs_get_context_map` to orient on project layout, build/test/lint commands, entrypoints, and repo rules.
2. Read the exact files, screens, components, types, routes, schemas, or CLI commands touched by the user's `taskBrief`.
3. Never ask the user something the repository already answers (framework, existing color tokens, route paths, data models, auth middleware, current error-handling pattern).
4. Record every concrete codebase discovery in **`codebaseFacts`** with exact **`file:line`** citations when calling `fb_ask_refinement_question`:
   ```json
   {
     "id": "fact-auth-mw",
     "fact": "Session cookies are validated in requireSession() and return 401 JSON on expiry",
     "source": "src/server/auth.ts:42-68"
   }
   ```
   The Side Pane displays these under **Auto-Discovered From Your Codebase** with an inline **Correct** action (`fb_configure_refinement({ action: "override-fact", factId, overrideText })`). Always honor any `overriddenByUser` correction in subsequent questions and in the final spec.

### 2. Design-Tree Branch Mapping (Dependency-Ordered)
Organize genuine open decisions into **3–5 concrete, dependency-ordered branches** so upstream architectural choices settle before downstream UI or edge-case details:
- Example branches:
  1. `Scope & User Flow`
  2. `UI / UX & Edge Cases`
  3. `Data / State / APIs`
  4. `Non-Goals & Protected Areas`
- Pass the updated **`branches`** array (`status`: `"pending"` → `"active"` → `"resolved"` | `"skipped"`, plus a concise `summary` once resolved) on **every** `fb_ask_refinement_question` call so the Side Pane renders live branch progress (`✓ Scope → ● UI & Edge Cases → ○ State/API → ○ Protected Areas`).

### 3. One Question at a Time — Directly in the Plugin UI
- **NEVER dump a wall of 5–8 questions into chat prose.**
- Always push exactly **one focused question at a time** via **`fb_ask_refinement_question`**:
  - `branchId` & `branchTitle` matching the active branch
  - `question`: clear, single-decision prompt
  - `whyItMatters`: concise plain-English explanation citing real files and concrete trade-offs
  - `options`: **2–4 concrete choices** (`{ id, label, description, recommended }`) with **`recommended: true`** on the best codebase-grounded default (set `multiSelect: true` only when choices are genuinely independent)
  - `allowCustom: true` so the user can always add nuance or a custom constraint
  - Updated `branches` and any new `codebaseFacts` discovered while researching this branch
- Immediately refresh the Side Pane:
  ```text
  open_builder_suite({ screen: "feature-builder", subview: "refine" })
  ```
- Then **pause cleanly in chat** with a single concise line:
  > *"Question #N is ready in the Builder Suite Side Pane — pick an option there to continue."*
- When the user clicks **Submit Answer →** in the Side Pane, Builder Suite records the answer via **`fb_answer_refinement`** and notifies the thread. *(Only call `fb_answer_refinement` yourself if the user answered directly in chat instead of clicking in the Side Pane, so the refinement history stays in sync.)*

### 4. Honor Mode (`quick` vs `deep`) & Early Stop (`finish-early`)
Check `refinement.mode` and adapt question depth strictly:
- **`quick` (Default — 3–5 Questions):** Resolve only the 3–5 highest-leverage scope, architectural, and UX ambiguities. As soon as no high-impact ambiguity remains, stop asking and call `fb_finalize_refinement`.
- **`deep` (Full Design Tree):** Walk every dependent branch of the design tree — edge cases, error/empty/loading states, permissions/auth, data migration/compatibility, responsive/accessibility details, and protected areas — one question at a time until shared understanding is complete.
- **Immediate Early Stop (`finish-early`):** If the user clicks **"Enough Questions — Lock Spec Now →"** (`fb_configure_refinement({ action: "finish-early" })`), **stop asking immediately**. Do NOT push another question — call **`fb_finalize_refinement`** right away using all locked decisions from `history` plus explicit, codebase-grounded sensible defaults for any remaining minor branches.
- **Follow-Up Reopen (`reopen`):** If the user clicks **"Ask Follow-Up Question"** (`fb_configure_refinement({ action: "reopen" })`) while reviewing the spec, push one targeted clarifying question via `fb_ask_refinement_question` and re-finalize once answered.

### 5. Explicit Non-Goals, Protected Areas & Plain-English Readability
When compiling the Refined Task Spec via **`fb_finalize_refinement`**, write the user-facing review card in **crisp, scannable plain English** (never dense paragraphs packed with filenames, HTTP codes, or internal variable names):
- `title`: crisp plain-English task title (`<= 75` chars)
- `goal`: 1–2 short plain-English sentences (`<= 180` chars) describing what the user gets — no raw code paths or HTTP status codes
- `decisions`: 3–5 short plain-English bullets (`<= 110` chars each, e.g., `"Voice dictation: Record right inside Event Story and append transcribed notes."`)
- `edgeCases`: 3–5 short plain-English safety/error bullets (`<= 110` chars each)
- **`nonGoals` ("Out of Scope"):** 2–4 short plain-English exclusions (`<= 90` chars each) preventing scope creep
- **`protectedAreas` ("Must Not Break"):** 2–5 short plain-English existing screens, flows, or contracts that directly feed **Gate G5 (UI / Output-Contract Drift)** and **Gate G6 (Existing Feature Regression)**
- **`technicalNotes` *(optional)*:** Put exact filenames (`.tsx`, `.ts`), API routes (`POST /api/...`), HTTP status codes (`400`/`401`/`429`), headers, and quota guards here — rendered collapsed by default so the user sees a clean high-level plan while Gemini keeps 100% engineering precision!
- **`proposedRequirements`:** atomic, testable `REQ-01..REQ-N` specs (`{ title, summary, criteria, verify, priority, category, touchedFiles }`) — always include a 1-line plain-English `summary` (`<= 110` chars) alongside objective `criteria` and live `verify` checks.

After calling `fb_finalize_refinement`, refresh `open_builder_suite({ screen: "feature-builder", subview: "refine" })` and post a concise 1-line chat note pointing the user to the **Refined Task Spec** card in the Side Pane to review and click **Approve Spec & Start Building →**.

### 6. 1-Click Spec Approval → Atomic Tasks + Auto-Cleared Gate G3 (Alignment Gate G2/G3)
When the user clicks **"Approve Spec & Start Building →"** (calling **`fb_approve_refinement`**):
1. Builder Suite **automatically initializes the contract** (if none exists yet for this project scope).
2. Builder Suite **seeds `REQ-01..REQ-N`** from `spec.proposedRequirements` (clearing Requirements Gate **G3**).
3. Builder Suite **auto-approves the Alignment Gate** (`fb_set_alignment({ status: "approved", ... })` — clearing Gate **G2/G3 Alignment**). **NEVER re-interview or ask redundant alignment questions in Phase 3!**
4. The Side Pane switches straight to **`2. Tasks`** (`subview: "table"`), showing every seeded requirement as an upcoming PM to-do item with an unchecked box.

**Right after approval:**
1. Still execute **Phase 1 · Pre-Change Baseline (G1)** (`fb_record_baseline`) **BEFORE editing any code**, carrying forward the approved `spec.protectedAreas`.
2. Skip Phase 3 alignment questioning (already satisfied by `refinement.status === "approved"`).
3. Keep **`2. Tasks`** (`subview: "table"`) live-updated like a real-time PM board as you work through Phases 4–5:
   - **`PENDING`** *(unchecked box)* → upcoming task not yet started.
   - **`IN_PROGRESS`** *(spinning status indicator)* → call `fb_update_requirement({ id, status: "IN_PROGRESS", touchedFiles })` **right before** editing code for that requirement so the user immediately sees which task is actively being worked on.
   - **`PASS`** *(green checkmark)* → call `fb_record_check({ id, status: "PASS", ... })` **only after** live runtime verification passes (never by reading code or trusting a build!).
   - **`FAIL` / `PARTIAL`** *(needs-attention badge)* → triggers the mandatory Fix → Rebuild → Re-Capture → Re-Verify loop until 100% pass.

---

## Refinement MCP Tools Quick Reference (`builder-suite_suite`)

| Tool | Who Calls It | Purpose & Key Arguments |
|---|---|---|
| `fb_configure_refinement` | UI App & Model | Transitions refinement lifecycle: `action: "start" \| "skip" \| "finish-early" \| "reopen" \| "override-fact" \| "update-notes"`, optional `mode: "quick" \| "deep"`, `taskBrief`, `factId`, `overrideText`, `userNotes`. |
| `fb_ask_refinement_question` | Model | Pushes one structured question card into `1. Refine`: `question`, `whyItMatters`, `options` (`[{ id, label, description, recommended }]`), `branchId`, `branchTitle`, `multiSelect?`, `allowCustom?`, `branches?`, `codebaseFacts?`. |
| `fb_answer_refinement` | UI App & Model | Records the user's selected option ID(s) (`selectedOptionIds`) and/or `customAnswer` for `questionId`, appends to `history`, and switches the Side Pane into its live animated waiting progress bar while you analyze the answer. |
| `fb_finalize_refinement` | Model | Compiles the **Refined Task Spec** card (`status: "spec-ready"`): `title`, `goal`, `decisions`, `edgeCases`, `nonGoals`, `protectedAreas`, `proposedRequirements`, optional `branches`. |
| `fb_approve_refinement` | UI App & Model | Locks `status: "approved"`, initializes the contract if needed, seeds `REQ-01..REQ-N`, auto-clears Gate G2/G3 Alignment (`status: "approved"`), and opens **`2. Tasks`** (`subview: "table"`). |

---

## Minimal Example Lifecycle

```text
# 0. Pre-scan codebase BEFORE Question #1
bs_get_context_map({})
read_file(...)  # inspect relevant files, routes, types, styles

# 1. Push Question #1 into 1. Refine (NOT chat!)
fb_ask_refinement_question({
  branchId: "scope",
  branchTitle: "Scope & User Flow",
  question: "When a user exports filtered reports to CSV, should it export only the active page or all rows matching the current filters?",
  whyItMatters: "src/api/reports.ts:88 paginates at 50 rows by default; full-filter export streams a cursor query while current-page export reuses cached client state.",
  options: [
    { id: "all-filtered", label: "All matching filtered rows", description: "Matches user expectations for reports; streams server-side via cursor.", recommended: true },
    { id: "current-page", label: "Current page only (50 rows)", description: "Instant client-side download with zero extra backend query." }
  ],
  allowCustom: true,
  branches: [
    { id: "scope", title: "Scope & User Flow", status: "active" },
    { id: "ux-edge", title: "UI / UX & Edge Cases", status: "pending" },
    { id: "state-api", title: "Data / State / APIs", status: "pending" },
    { id: "guardrails", title: "Non-Goals & Protected Areas", status: "pending" }
  ],
  codebaseFacts: [
    { id: "fact-pagination", fact: "GET /api/reports paginates at 50 rows/page with cursor support", source: "src/api/reports.ts:88-112" }
  ]
})
open_builder_suite({ screen: "feature-builder", subview: "refine" })
# -> Pause cleanly with 1-line chat note!

# 2. After remaining branches resolve (or user clicks "Enough Questions — Lock Spec Now"):
fb_finalize_refinement({
  title: "Reports Filter Bar & Full-Filter CSV Export",
  goal: "Align the reports filter toolbar on a single row and stream full-filter CSV exports with UTC ISO updated_at timestamps.",
  decisions: ["Export streams all rows matching active filters", "Toolbar keeps 36px uniform control height"],
  edgeCases: ["Empty filter result exports headers-only CSV with clear toast", "Narrow 900px viewport stays single-row with 0px overflow"],
  nonGoals: ["No XLSX export format", "No redesign of left navigation sidebar"],
  protectedAreas: ["Left navigation sidebar", "Pagination controls", "GET /api/reports JSON schema"],
  proposedRequirements: [
    {
      title: "Single-row aligned filter toolbar",
      criteria: "Search, status dropdown, and Export CSV button align on one row (36px height, <=2px delta) at 1440px and 900px with 0px overflow",
      verify: "Inspect live preview screenshots & computed rects at 1440x900 and 900x900",
      priority: "high",
      category: "Layout",
      touchedFiles: ["src/components/ReportsToolbar.tsx", "src/styles/reports.css"]
    }
  ]
})
open_builder_suite({ screen: "feature-builder", subview: "refine" })

# 3. User clicks "Approve Spec & Start Building ->" (fb_approve_refinement)
#    -> Contract created, REQ-01..REQ-N seeded, Gate G2/G3 Alignment auto-approved, Side Pane opens 2. Tasks!
#    -> Capture Phase 1 Baseline (fb_record_baseline), skip redundant Phase 3 interview, and update 2. Tasks live!
```

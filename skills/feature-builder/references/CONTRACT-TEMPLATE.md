# Adherence Contract & Alignment Brief Templates

Use these structures when documenting the baseline, opening the native Task Adherence PM MCP App Side Pane, asking alignment questions, or presenting the final PM Benchmark Sign-Off.

---

## 1. Phase 1–2 · Initialize Contract & Open Native Antigravity Side Pane

In **Google Antigravity**, call the `task-adherence_pm` MCP tools directly:

```text
1. ta_init_contract({ title: "Toolbar & Checkout Polish", target: "Web App · Header Toolbar & Cart Drawer" })
2. ta_record_baseline({
     contractId,
     ui: "Top toolbar measures 84px tall with dead vertical padding; mobile drawer overflows by 24px",
     functionality: "Search bar, cart counter, Cmd+K shortcut, and sidebar navigation work",
     screenshots: ["/abs/path/before_toolbar.png"],
     protectedAreas: ["Left navigation sidebar", "Footer links", "Cmd+K quick search"]
   })
3. ta_add_requirement({ ... })   # Repeat for every atomic REQ-01..REQ-N
4. open_task_adherence({ contractId, view: "board" })
```

*(Users can also open the Side Pane anytime via `+` → **Task Adherence PM** in any conversation for live `Thread Connected` control, or from the Left Sidebar for `Board Only Mode` across all contracts.)*

**CLI Fallback (Non-Antigravity Agents):**
```bash
LEDGER="<skill_dir>/scripts/adherence-ledger.mjs"
node "$LEDGER" init --file "<scratch_dir>/adherence-contract.json" \
  --title "Toolbar & Checkout Polish" --target "Web App · Header Toolbar & Cart Drawer"
```

---

## 2. Phase 3 · Pre-Implementation Alignment Brief (Use ONLY When Needed)

Trigger this brief BEFORE editing code whenever ANY of the three conditions holds:
1. Something in the user's prompt is ambiguous or underspecified.
2. Implementing the ask requires UI changes whose exact layout/design wasn't specified.
3. The change will alter, relocate, hide, or impact any existing feature.

Register the questions first with `ta_set_alignment({ contractId, status: "pending-user", questions, uiOptions, featureImpacts })` and call `open_task_adherence({ contractId })` so the interactive alignment banner renders in the Side Pane.

### Template

```markdown
Before I make changes, I inspected the current `<target area>` and want to align on a few specifics so the result matches exactly what you want:

### 1. Clarifying Questions
- **Q1:** `<Specific ambiguity>` — should it behave as **A** (`<behavior>`) or **B** (`<behavior>`)?

### 2. Proposed UI Options *(when UI design choices are needed)*
- **Option A (Recommended):** `<Exact layout/visual description>` — *Pros:* `...` | *Trade-off:* `...`
- **Option B:** `<Alternative layout/visual description>` — *Pros:* `...` | *Trade-off:* `...`

### 3. Impact on Existing Features *(whenever existing functionality is affected)*
- **`<Existing feature name>`:** Currently `<how it works now>`. This change will `<exact effect>`.
  - *Keep as-is / alternative:* `<how we can preserve or adjust it if you prefer>`.

Let me know your preferences here (or type your choice and click **Approve & Continue Thread →** right inside the Task Adherence PM Side Pane) and I'll implement and verify every item on the running app!
```

*(Tip: When there are crisp discrete choices, prefer the `ask_question` tool so the user can pick in one click!)*

---

## 3. Example Atomic Requirement Decomposition (Phase 2)

Notice how a single paragraph from a user breaks into **atomic, measurable PM benchmark items** with `title`, `priority`, and `category`:

| ID | Title / Priority / Category | Verbatim User Intent | Objective Pass Criteria (Benchmark) | Live Runtime Verification Method |
|---|---|---|---|---|
| `REQ-01` | Keep UI visible on video open · `critical` · `UI` | *"When you open up a video, the user interface should be there. It should not eliminate the user interface."* | Opening any video keeps the full control dock & window chrome visible immediately and still visible after 4+ seconds of playback and pause. | Launch fresh app with test video → capture at `t=0.5s` and `t=4.5s` (playing + paused) → confirm dock visible in both PNGs. |
| `REQ-02` | Zero black bars on non-16:9 clips · `high` · `Layout` | *"No black bars on non-16:9 footage; the border around the footage should match the video's aspect ratio."* | `0px` pure-black letterbox/pillarbox rows inside the viewport bezel on `2.39:1`, `4:3`, and `9:16` clips in both windowed and maximized states; outer matte uses chassis color. | Open edge-colored `2.39:1` & `9:16` clips → capture windowed & maximized PNGs → run pixel border probe (`T/B/L/R == 0/0/0/0`) + inspect PNGs. |
| `REQ-03` | Preserve Pro sidebars when maximized · `high` · `Layout` | *"When you maximize Pro mode, left menu and right menu must not disappear."* | Clicking Maximize / Full Screen in Pro Mode keeps Top Header, Left Sidebar, Right Panel, and Mode Toggle 100% visible. | Enter Pro Mode → Maximize → capture PNG across Player, Capture & Edit tabs → visually verify all 4 chrome regions present. |
| `REQ-04` | Tight top toolstrip flush right · `medium` · `UI` | *"Make the box the top menu buttons sit inside tightly hug the buttons (no tall dead space above/below) and sit flush right."* | Outer strip `<= 42pt`, nested recessed button box `<= 34pt` around `24pt` buttons (`3–5pt` vertical padding), right cluster flush against right edge. | Capture Pro Mode top bar PNG → measure exact box height & right margin in logical `pt` + compare BEFORE vs AFTER PNGs side-by-side. |

### MCP Tool Registration Example

```text
ta_add_requirement({
  contractId: "<contractId>",
  title: "Tight top toolstrip flush right",
  priority: "medium",
  category: "UI",
  quote: "Make the box the top menu buttons sit inside tightly hug the buttons and sit flush right",
  criteria: "Outer strip <= 42pt, recessed box <= 34pt around 24pt buttons, flush right",
  verify: "Capture live Pro Mode top bar PNG and measure box height in logical pt",
  beforeScreenshots: ["/abs/path/before_toolstrip.png"]
})
```

---

## 4. Final PM Benchmark Sign-Off Table (Include in Final User Reply)

```markdown
### Project-Manager Adherence Sign-Off

| Req | Task / User Ask | Benchmark Result | Live Runtime Evidence (Before → After) |
|---|---|---|---|
| `REQ-01` | UI stays visible on video open | **PASS** (Round 1) | Verified on running app at `t=0.5s` & `t=4.5s`; dock visible vs hidden in baseline (`after_r1_open.png`). |
| `REQ-02` | Zero black bars on non-16:9 | **PASS** (Round 2) | Pixel audit `0/0/0/0` black border rows on `2.39:1` & `9:16`, windowed & maximized (`after_r2_aspect.png`). |
| ... | ... | ... | ... |

- **Unintended UI Drift Audit:** **PASS** — Compared adjacent headers, sidebars, tabs, and docks against BEFORE baseline screenshots; zero unrequested visual changes.
- **Existing Feature Integrity Audit:** **PASS** — Re-tested `<list of baseline features verified live>`; zero regressions.
- **Adherence Benchmark Gate:** `PASS (N/N requirements, 6/6 gates)`.
- **Task Adherence PM Side Pane:** Updated to `6/6 Gates PASS` (open **Verified & Baseline** tab for Before/After diffs and one-click Markdown sign-off export).
```

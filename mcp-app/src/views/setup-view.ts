import type {
  ErrorCheckerMode,
  PlatformId,
  ScopeChoice,
  SuitePayload,
} from "../types";
import { type ActionGuardState, EMPTY_GUARD, esc, getPlatformToolCopy, guardedBtn, ICONS } from "../ui-helpers";

export interface SetupDraft {
  sourceTab: "folder" | "github";
  folderInput: string;
  githubInput: string;
  projectName: string;
  platform: PlatformId;
  featureBuilder: boolean;
  optimizer: boolean;
  errorChecker: boolean;
  optimizerScope: ScopeChoice;
  errorCheckerScope: ScopeChoice;
  errorCheckerMode: ErrorCheckerMode;
  taskBrief: string;
  customFocusArea: string;
  blockerMessage: string;
  pickingFolder: boolean;
  detecting: boolean;
}

function renderOnboardingStepper(activeStep: 1 | 2, payload: SuitePayload): string {
  const step1Done = payload.project.confirmed;
  const step2Done = payload.workflow.confirmed;
  return `
    <div class="mf-stepper">
      <button type="button" class="mf-step-card" data-nav-screen="setup-project" data-active="${activeStep === 1}" data-done="${step1Done && activeStep !== 1}">
        <span class="mf-step-num">${step1Done ? "✓" : "1"}</span>
        <div style="min-width:0;">
          <div style="font-size:13px;font-weight:700;color:var(--mf-ink-strong);">1. Project &amp; Platform</div>
          <div style="font-size:11.5px;color:var(--mf-ink-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
            ${
              payload.project.confirmed
                ? `${esc(payload.project.projectName)} · ${esc(payload.project.platformLabel)}`
                : payload.project.detected
                  ? `Detected: ${esc(payload.project.projectName)} (${esc(payload.project.platformLabel)})`
                  : "Pick a folder or paste a GitHub repo"
            }
          </div>
        </div>
      </button>
      <button type="button" class="mf-step-card" data-nav-screen="setup-tools" data-active="${activeStep === 2}" data-done="${step2Done && activeStep !== 2}">
        <span class="mf-step-num">${step2Done ? "✓" : "2"}</span>
        <div style="min-width:0;">
          <div style="font-size:13px;font-weight:700;color:var(--mf-ink-strong);">2. Choose Tools &amp; Scope</div>
          <div style="font-size:11.5px;color:var(--mf-ink-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
            ${
              payload.workflow.confirmed
                ? payload.workflow.order
                    .map((id) =>
                      id === "feature-builder"
                        ? "Feature Builder"
                        : id === "optimizer"
                          ? "Optimizer"
                          : "Error Checker"
                    )
                    .join(" → ")
                : "Feature Builder · Optimizer · Error Checker"
            }
          </div>
        </div>
      </button>
    </div>
  `;
}

export function renderSetupProjectScreen(
  payload: SuitePayload,
  draft: SetupDraft,
  canMessage: boolean,
  guard: ActionGuardState = EMPTY_GUARD
): string {
  const confirmProjBtn = guardedBtn("confirm-project", guard, "Confirm Project &amp; Platform →", {
    busyText: "Confirming…",
    sentText: "Confirmed",
  });
  const demoBtn = guardedBtn("load-demo", guard, "Explore Full-Suite Demo", {
    busyText: "Loading Demo…",
  });
  const p = payload.project;
  const attachedCount = payload.attachedRoots.length;
  const hasThreadAttachment = attachedCount > 0 || Boolean(p.githubUrl);

  const detectionBanner = p.detected
    ? `
      <div class="mf-card mf-card-selected" style="gap:10px;">
        <div class="mf-section-head">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <span class="mf-status-pill mf-pill-success">Project Identified</span>
            <span class="mf-status-pill mf-pill-royal">${esc(p.platformLabel)}</span>
            <span class="mf-status-pill">${p.sourceType === "github" ? "GitHub Repo" : p.sourceType === "demo" ? "Interactive Demo" : "Local Folder"}</span>
            ${p.branch ? `<span class="mf-status-pill mf-mono">${esc(p.branch)}</span>` : ""}
          </div>
          <span class="mf-status-pill ${canMessage ? "mf-pill-success" : ""}">
            ${canMessage ? "Thread Connected" : "Sidebar Mode"}
          </span>
        </div>
        <div>
          <h3 class="mf-section-title" style="font-size:17px;">
            Working on <span style="color:var(--mf-royal-600);">${esc(p.projectName)}</span> for <span>${esc(p.platformLabel)}</span>
          </h3>
          <p class="mf-section-sub">
            ${
              p.localPath
                ? `Folder: <span class="mf-mono">${esc(p.localPath)}</span>`
                : ""
            }
            ${p.localPath && p.githubUrl ? " · " : ""}
            ${
              p.githubUrl
                ? `GitHub: <span class="mf-mono">${esc(p.githubSlug || p.githubUrl)}</span>`
                : ""
            }
          </p>
        </div>
        ${
          p.frameworks.length > 0 || p.reasons.length > 0
            ? `
            <div class="mf-chip-list">
              ${p.frameworks.map((fw) => `<span class="mf-chip">${esc(fw)}</span>`).join("")}
              ${p.reasons.map((r) => `<span class="mf-chip" style="background:var(--mf-solid-white);">${esc(r)}</span>`).join("")}
            </div>
          `
            : ""
        }
        <div style="font-size:12px;color:var(--mf-ink-secondary);">
          Confirm this project and platform below, or switch to a different folder or GitHub repository.
        </div>
      </div>
    `
    : `
      <div class="mf-align-banner">
        <div class="mf-section-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="mf-status-pill mf-pill-warning">No Attached Project Detected</span>
            <span class="mf-status-pill">${canMessage ? "Thread Connected · No Workspace Attached" : "Standalone Sidebar Mode"}</span>
          </div>
        </div>
        <div style="font-size:13px;color:var(--mf-ink-strong);line-height:1.5;">
          ${
            hasThreadAttachment
              ? "Inspecting your attached workspace… or choose a folder / GitHub repository below."
              : "This thread does not have a local folder or GitHub repository attached yet. Pick a local folder or paste a GitHub repository URL below so Builder Suite can identify your project and platform."
          }
        </div>
      </div>
    `;

  const quickSources = [
    ...payload.attachedRoots.map((r) => ({
      label: r.split(/[\\/]/).filter(Boolean).pop() || r,
      path: r,
      kind: "attached" as const,
    })),
    ...(p.recentProjects || [])
      .filter((rp) => rp.localPath && !payload.attachedRoots.includes(rp.localPath))
      .slice(0, 4)
      .map((rp) => ({
        label: rp.projectName,
        path: rp.localPath,
        kind: "recent" as const,
      })),
  ];

  const sourceControls =
    draft.sourceTab === "folder"
      ? `
        <div style="display:flex;flex-direction:column;gap:10px;">
          <label class="mf-label" for="bs-folder-input">Local Project Folder</label>
          <div class="mf-input-row">
            <button type="button" class="mf-btn mf-btn-frosted" id="btn-pick-folder" ${draft.pickingFolder ? "disabled" : ""}>
              ${ICONS.folder} ${draft.pickingFolder ? "Opening Folder Picker…" : "Pick Folder…"}
            </button>
            <input type="text" class="mf-input" id="bs-folder-input" placeholder="/path/to/your/project" value="${esc(draft.folderInput)}" />
            <button type="button" class="mf-btn mf-btn-primary" id="btn-scan-folder" ${draft.detecting ? "disabled" : ""}>
              ${draft.detecting ? "Scanning…" : "Detect Folder"}
            </button>
          </div>
          ${
            quickSources.length > 0
              ? `
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <span style="font-size:11.5px;font-weight:600;color:var(--mf-ink-muted);">Quick switch:</span>
                ${quickSources
                  .map(
                    (qs) => `
                    <button type="button" class="mf-btn mf-btn-frosted" style="height:28px;padding:0 10px;font-size:11.5px;" data-quick-folder="${esc(qs.path)}">
                      ${qs.kind === "attached" ? "Attached: " : ""}${esc(qs.label)}
                    </button>
                  `
                  )
                  .join("")}
              </div>
            `
              : ""
          }
        </div>
      `
      : `
        <div style="display:flex;flex-direction:column;gap:10px;">
          <label class="mf-label" for="bs-github-input">GitHub Repository URL or owner/repo</label>
          <div class="mf-input-row">
            <input type="text" class="mf-input" id="bs-github-input" placeholder="https://github.com/owner/repository or owner/repo" value="${esc(draft.githubInput)}" />
            <button type="button" class="mf-btn mf-btn-primary" id="btn-scan-github" ${draft.detecting ? "disabled" : ""}>
              ${ICONS.github} ${draft.detecting ? "Inspecting…" : "Detect Repo"}
            </button>
          </div>
          <div style="font-size:11.5px;color:var(--mf-ink-secondary);">
            Reads repository metadata and root files (read-only) to auto-identify the project name and target platform. If the repo is already cloned in your workspace, it links automatically.
          </div>
        </div>
      `;

  return `
    ${renderOnboardingStepper(1, payload)}
    ${detectionBanner}

    <div class="mf-card">
      <div class="mf-section-head">
        <div>
          <h3 class="mf-section-title">Project Source</h3>
          <p class="mf-section-sub">Keep the auto-detected project or switch by picking a folder or pasting a GitHub repository.</p>
        </div>
        <div class="mf-pill-track" data-soft-refract="true" data-radius="9999" data-blur="16" data-disp="6">
          <button type="button" class="mf-pill-item" data-source-tab="folder" data-active="${draft.sourceTab === "folder"}">
            ${ICONS.folder} Local Folder
          </button>
          <button type="button" class="mf-pill-item" data-source-tab="github" data-active="${draft.sourceTab === "github"}">
            ${ICONS.github} GitHub Repo
          </button>
        </div>
      </div>

      ${sourceControls}

      <div style="padding-top:6px;">
        <label class="mf-label" for="bs-project-name">Project Name</label>
        <input type="text" class="mf-input" id="bs-project-name" placeholder="My App" value="${esc(draft.projectName)}" />
      </div>
    </div>

    <div class="mf-card">
      <div class="mf-section-head">
        <div>
          <h3 class="mf-section-title">Target Platform</h3>
          <p class="mf-section-sub">Determines the specialized build, optimization, and QA drivers used by Builder Suite.</p>
        </div>
        ${
          p.detected
            ? `<span class="mf-status-pill mf-pill-royal">Detected: ${esc(p.platformLabel)} (${esc(p.confidence)} confidence)</span>`
            : ""
        }
      </div>

      <div class="mf-card-grid-5">
        ${payload.platforms
          .map((plat) => {
            const selected = draft.platform === plat.id;
            const isAuto = p.detected && p.platform === plat.id;
            return `
              <button type="button" class="mf-platform-card" data-select-platform="${plat.id}" data-selected="${selected}">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                  <span style="font-size:13px;font-weight:700;color:var(--mf-ink-strong);">${esc(plat.shortLabel)}</span>
                  ${isAuto ? `<span class="mf-status-pill mf-pill-royal" style="height:20px;padding:0 7px;font-size:10px;">Auto</span>` : ""}
                </div>
                <div style="font-size:11.5px;color:var(--mf-ink-secondary);line-height:1.38;">${esc(plat.desc)}</div>
              </button>
            `;
          })
          .join("")}
      </div>

      <div class="mf-card-footer">
        <button type="button" class="mf-btn mf-btn-frosted ${demoBtn.extraCls}" id="btn-load-suite-demo" ${demoBtn.attrs}>
          ${demoBtn.html}
        </button>
        <button type="button" class="mf-btn mf-btn-primary ${confirmProjBtn.extraCls}" id="btn-confirm-project" ${draft.detecting ? "disabled" : confirmProjBtn.attrs}>
          ${draft.detecting ? `<span class="mf-spinner"></span> Detecting…` : confirmProjBtn.html}
        </button>
      </div>
    </div>
  `;
}

export function renderSetupToolsScreen(
  payload: SuitePayload,
  draft: SetupDraft,
  guard: ActionGuardState = EMPTY_GUARD
): string {
  const p = payload.project;
  const copy = getPlatformToolCopy(p.platform || draft.platform);
  const confirmWfBtn = guardedBtn("confirm-workflow", guard, "Confirm Tools &amp; Begin Workflow →", {
    busyText: "Launching Workflow…",
    sentText: "Workflow Sent",
    sendsPrompt: true,
  });
  const order: Array<{ num: number; id: "feature-builder" | "optimizer" | "error-checker"; label: string; scope?: string }> = [];
  if (draft.featureBuilder) {
    order.push({ num: 1, id: "feature-builder", label: "Feature Builder" });
  }
  if (draft.optimizer) {
    order.push({
      num: 2,
      id: "optimizer",
      label: "Optimizer",
      scope: draft.optimizerScope === "entire-app" ? "Entire App" : draft.featureBuilder ? "Task Area Only" : "Focused Module",
    });
  }
  if (draft.errorChecker) {
    order.push({
      num: 3,
      id: "error-checker",
      label: "Error Checker",
      scope:
        draft.errorCheckerScope === "entire-app"
          ? "Entire App"
          : draft.featureBuilder || draft.optimizer
            ? "Affected Area Only"
            : "Focused Area",
    });
  }

  return `
    ${renderOnboardingStepper(2, payload)}

    <div class="mf-card-subtle">
      <div class="mf-section-head">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="mf-status-pill mf-pill-success">✓ Confirmed Project</span>
          <strong style="font-size:14px;color:var(--mf-ink-strong);">${esc(p.projectName || draft.projectName || "Project")}</strong>
          <span class="mf-status-pill mf-pill-royal">${esc(p.platformLabel || draft.platform)}</span>
          ${p.localPath ? `<span class="mf-mono" style="color:var(--mf-ink-muted);">${esc(p.localPath)}</span>` : ""}
          ${!p.localPath && p.githubSlug ? `<span class="mf-mono" style="color:var(--mf-ink-muted);">${esc(p.githubSlug)}</span>` : ""}
        </div>
        <button type="button" class="mf-btn mf-btn-frosted" data-nav-screen="setup-project">
          Change Project
        </button>
      </div>
    </div>

    <div class="mf-card">
      <div class="mf-section-head">
        <div>
          <h3 class="mf-section-title">Choose Which Tools to Run</h3>
          <p class="mf-section-sub">
            Select any combination — run all three together as a unified pipeline, pair any two, or run a single tool independently. Tools always execute in canonical order: <strong>1. Feature Builder → 2. Optimizer → 3. Error Checker</strong>.
          </p>
        </div>
      </div>

      <div class="mf-action-grid">
        <button type="button" class="mf-btn mf-btn-frosted" data-preset="all">Full Suite (1→2→3)</button>
        <button type="button" class="mf-btn mf-btn-frosted" data-preset="build-qa">Build &amp; Check (1→3)</button>
        <button type="button" class="mf-btn mf-btn-frosted" data-preset="opt-qa">Optimize &amp; Check (2→3)</button>
        <button type="button" class="mf-btn mf-btn-frosted" data-preset="only-fb">Feature Builder Only</button>
        <button type="button" class="mf-btn mf-btn-frosted" data-preset="only-opt">Optimizer Only</button>
        <button type="button" class="mf-btn mf-btn-frosted" data-preset="only-ec">Error Checker Only</button>
      </div>
    </div>

    <!-- 1. FEATURE BUILDER (Always First) -->
    <div class="mf-tool-select-card" id="tool-card-fb" data-enabled="${draft.featureBuilder}">
      <div class="mf-tool-head">
        <div style="display:flex;align-items:flex-start;gap:12px;">
          <span class="mf-tool-order-badge" data-muted="${!draft.featureBuilder}">1</span>
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <h3 class="mf-section-title">Feature Builder</h3>
              <span class="mf-status-pill">${esc(copy.fbSetupBadge)}</span>
            </div>
            <p class="mf-section-sub">
              ${esc(copy.fbSetupDesc)}
            </p>
          </div>
        </div>
        <label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-size:12.5px;font-weight:700;color:var(--mf-ink-strong);">
          <input type="checkbox" class="mf-checkbox" id="chk-tool-fb" ${draft.featureBuilder ? "checked" : ""} />
          <span>${draft.featureBuilder ? "Enabled" : "Off"}</span>
        </label>
      </div>

      ${
        draft.featureBuilder
          ? `
          <div class="mf-scope-box">
            <label class="mf-label" for="bs-task-brief" style="margin-bottom:0;">
              What are we building or changing? <span style="font-weight:400;color:var(--mf-ink-muted);">(Optional — leave blank to use your chat prompt)</span>
            </label>
            <textarea class="mf-textarea" id="bs-task-brief" rows="2" placeholder="e.g., Tighten the top toolbar spacing, keep sidebar pinned on maximize, and fix narrow export sheet labels…">${esc(draft.taskBrief)}</textarea>
          </div>
        `
          : ""
      }
    </div>

    <!-- 2. OPTIMIZER (Always Second) -->
    <div class="mf-tool-select-card" id="tool-card-opt" data-enabled="${draft.optimizer}">
      <div class="mf-tool-head">
        <div style="display:flex;align-items:flex-start;gap:12px;">
          <span class="mf-tool-order-badge" data-muted="${!draft.optimizer}">2</span>
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <h3 class="mf-section-title">Optimizer</h3>
              <span class="mf-status-pill">${esc(copy.optSetupBadge)}</span>
            </div>
            <p class="mf-section-sub">
              ${esc(copy.optSetupDesc)}
            </p>
          </div>
        </div>
        <label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-size:12.5px;font-weight:700;color:var(--mf-ink-strong);">
          <input type="checkbox" class="mf-checkbox" id="chk-tool-opt" ${draft.optimizer ? "checked" : ""} />
          <span>${draft.optimizer ? "Enabled" : "Off"}</span>
        </label>
      </div>

      ${
        draft.optimizer
          ? `
          <div class="mf-scope-box">
            <div class="mf-section-head">
              <div>
                <div style="font-size:12.5px;font-weight:700;color:var(--mf-ink-strong);">Optimization Scope</div>
                <div style="font-size:11.5px;color:var(--mf-ink-secondary);">
                  ${
                    draft.featureBuilder
                      ? "Choose whether Optimizer targets only the area Feature Builder is changing or scans the entire app."
                      : "Choose whether Optimizer scans the entire app or focuses on a specific module / area."
                  }
                </div>
              </div>
              <div class="mf-pill-track" data-soft-refract="true" data-radius="9999" data-blur="14" data-disp="6">
                <button type="button" class="mf-pill-item" data-opt-scope="task-area" data-active="${draft.optimizerScope === "task-area"}">
                  ${draft.featureBuilder ? "Task-Related Area Only" : "Specific Area Only"}
                </button>
                <button type="button" class="mf-pill-item" data-opt-scope="entire-app" data-active="${draft.optimizerScope === "entire-app"}">
                  Entire App
                </button>
              </div>
            </div>
            ${
              !draft.featureBuilder && draft.optimizerScope === "task-area"
                ? `
                <div>
                  <label class="mf-label" for="bs-custom-focus-opt" style="margin-bottom:4px;">Target Module / Folder / Feature Area</label>
                  <input type="text" class="mf-input mf-input-compact" id="bs-custom-focus-opt" placeholder="e.g., src/engine/ or Checkout & Cart Drawer" value="${esc(draft.customFocusArea)}" />
                </div>
              `
                : ""
            }
          </div>
        `
          : ""
      }
    </div>

    <!-- 3. ERROR CHECKER (Always Third) -->
    <div class="mf-tool-select-card" id="tool-card-ec" data-enabled="${draft.errorChecker}">
      <div class="mf-tool-head">
        <div style="display:flex;align-items:flex-start;gap:12px;">
          <span class="mf-tool-order-badge" data-muted="${!draft.errorChecker}">3</span>
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <h3 class="mf-section-title">Error Checker</h3>
              <span class="mf-status-pill">${esc(copy.ecSetupBadge)}</span>
            </div>
            <p class="mf-section-sub">
              ${esc(copy.ecSetupDesc)}
            </p>
          </div>
        </div>
        <label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-size:12.5px;font-weight:700;color:var(--mf-ink-strong);">
          <input type="checkbox" class="mf-checkbox" id="chk-tool-ec" ${draft.errorChecker ? "checked" : ""} />
          <span>${draft.errorChecker ? "Enabled" : "Off"}</span>
        </label>
      </div>

      ${
        draft.errorChecker
          ? `
          <div class="mf-scope-box">
            <div class="mf-section-head">
              <div>
                <div style="font-size:12.5px;font-weight:700;color:var(--mf-ink-strong);">QA Coverage Scope</div>
                <div style="font-size:11.5px;color:var(--mf-ink-secondary);">
                  ${
                    draft.featureBuilder
                      ? "Check only the specific aspects Feature Builder affects (+ impacted neighbors), or run QA across the entire app."
                      : draft.optimizer
                        ? "Check only the modules Optimizer touches (+ impacted neighbors), or run QA across the entire app."
                        : "Run QA across the entire app or focus on a specific feature area."
                  }
                </div>
              </div>
              <div class="mf-pill-track" data-soft-refract="true" data-radius="9999" data-blur="14" data-disp="6">
                <button type="button" class="mf-pill-item" data-ec-scope="task-area" data-active="${draft.errorCheckerScope === "task-area"}">
                  ${draft.featureBuilder ? "Feature Builder Area Only" : draft.optimizer ? "Optimized Area Only" : "Specific Area Only"}
                </button>
                <button type="button" class="mf-pill-item" data-ec-scope="entire-app" data-active="${draft.errorCheckerScope === "entire-app"}">
                  Entire App
                </button>
              </div>
            </div>

            <div class="mf-section-head" style="padding-top:4px;border-top:1px solid var(--mf-border-hairline);">
              <div style="font-size:12px;font-weight:600;color:var(--mf-ink-secondary);">Execution Mode</div>
              <div class="mf-pill-track">
                <button type="button" class="mf-pill-item" data-ec-mode="loop" data-active="${draft.errorCheckerMode === "loop"}">QA + Guarded Fix Loop</button>
                <button type="button" class="mf-pill-item" data-ec-mode="check" data-active="${draft.errorCheckerMode === "check"}">Check Only</button>
                <button type="button" class="mf-pill-item" data-ec-mode="baseline" data-active="${draft.errorCheckerMode === "baseline"}">Baseline Setup</button>
              </div>
            </div>

            ${
              !draft.featureBuilder && !draft.optimizer && draft.errorCheckerScope === "task-area"
                ? `
                <div>
                  <label class="mf-label" for="bs-custom-focus-ec" style="margin-bottom:4px;">Area / Screens / Files to Check</label>
                  <input type="text" class="mf-input mf-input-compact" id="bs-custom-focus-ec" placeholder="e.g., Export Sheet & Timeline Toolbar" value="${esc(draft.customFocusArea)}" />
                </div>
              `
                : ""
            }
          </div>
        `
          : ""
      }
    </div>

    <!-- Live Pipeline Preview -->
    <div class="mf-card">
      <div class="mf-section-head">
        <div>
          <h3 class="mf-section-title">Execution Pipeline Preview</h3>
          <p class="mf-section-sub">
            ${
              order.length > 0
                ? "Artifacts, modified file lists, and protected baselines automatically flow from each stage to the next."
                : "Enable at least one tool above to build your workflow."
            }
          </p>
        </div>
      </div>

      <div class="mf-pipeline-strip">
        ${
          order.length === 0
            ? `<span class="mf-status-pill mf-pill-warning">Select at least 1 tool above</span>`
            : order
                .map(
                  (node, idx) => `
                  ${idx > 0 ? `<span class="mf-pipeline-arrow">→</span>` : ""}
                  <span class="mf-pipeline-node">
                    <span>${node.num}. ${esc(node.label)}</span>
                    ${node.scope ? `<span class="mf-status-pill mf-pill-royal" style="height:20px;font-size:10.5px;">${esc(node.scope)}</span>` : ""}
                  </span>
                `
                )
                .join("")
        }
      </div>

      <div class="mf-card-footer">
        <button type="button" class="mf-btn mf-btn-frosted" data-nav-screen="setup-project">
          ← Back to Project
        </button>
        <button type="button" class="mf-btn mf-btn-primary ${confirmWfBtn.extraCls}" id="btn-confirm-workflow" ${confirmWfBtn.attrs}>
          ${confirmWfBtn.html}
        </button>
      </div>
    </div>
  `;
}

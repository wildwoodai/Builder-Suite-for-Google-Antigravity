import type {
  BranchStrategy,
  ErrorCheckerMode,
  OrchestrationMode,
  PlatformId,
  ResumePromptState,
  ScopeChoice,
  SecScopeMode,
  SuitePayload,
} from "../types";
import {
  type ActionGuardState,
  EMPTY_GUARD,
  esc,
  getPlatformToolCopy,
  guardedBtn,
  ICONS,
  renderDictateButton,
  renderLiveProgressBar,
} from "../ui-helpers";

export interface SetupDraft {
  sourceTab: "folder" | "github";
  folderInput: string;
  githubInput: string;
  projectName: string;
  platform: PlatformId;
  sourceExpanded: boolean | null;
  platformExpanded: boolean | null;
  featureBuilder: boolean;
  optimizer: boolean;
  errorChecker: boolean;
  securityAudit: boolean;
  optimizerScope: ScopeChoice;
  errorCheckerScope: ScopeChoice;
  errorCheckerMode: ErrorCheckerMode;
  errorCheckerMaxRounds: number;
  securityAuditScope: SecScopeMode;
  securityAuditUrl: string;
  branchStrategy: BranchStrategy;
  newBranchName: string;
  existingBranch: string;
  branchTouched: boolean;
  orchestrationMode: OrchestrationMode;
  assessmentDecision: "fresh" | "reuse";
  taskBrief: string;
  customFocusArea: string;
  blockerMessage: string;
  pickingFolder: boolean;
  detecting: boolean;
}

export function suggestDefaultBranchName(
  draft: Pick<SetupDraft, "featureBuilder" | "optimizer" | "errorChecker" | "errorCheckerMode"> & {
    securityAudit?: boolean;
  }
): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const stamp = `${y}${m}${d}`;
  if (draft.featureBuilder && draft.optimizer && draft.errorChecker) return `builder-suite/full-suite-${stamp}`;
  if (draft.featureBuilder && draft.errorChecker) return `builder-suite/feature-qa-${stamp}`;
  if (draft.optimizer && draft.errorChecker) return `builder-suite/optimize-qa-${stamp}`;
  if (draft.featureBuilder) return `builder-suite/feature-${stamp}`;
  if (draft.optimizer) return `builder-suite/optimize-${stamp}`;
  if (draft.errorChecker) {
    return draft.errorCheckerMode === "baseline"
      ? `builder-suite/qa-baseline-${stamp}`
      : `builder-suite/qa-fix-${stamp}`;
  }
  if (draft.securityAudit) return `builder-suite/security-audit-${stamp}`;
  return `builder-suite/work-${stamp}`;
}

export function isReadOnlyWorkflowDraft(
  draft: Pick<SetupDraft, "featureBuilder" | "optimizer" | "errorChecker" | "errorCheckerMode"> & {
    securityAudit?: boolean;
  }
): boolean {
  if (draft.featureBuilder || draft.optimizer) return false;
  if (draft.errorChecker) return draft.errorCheckerMode === "check";
  return Boolean(draft.securityAudit);
}

export function renderSetupProjectScreen(
  payload: SuitePayload,
  draft: SetupDraft,
  canMessage: boolean,
  guard: ActionGuardState = EMPTY_GUARD
): string {
  const demoBtn = guardedBtn("load-demo", guard, "Explore Full-Suite Demo", {
    busyText: "Loading Demo…",
  });
  const isDetectingGithub =
    guard.busyKey === "scan-github" ||
    guard.busyKey === "detect-github" ||
    (draft.detecting && draft.sourceTab === "github");
  const isDetectingFolder =
    guard.busyKey === "scan-folder" ||
    guard.busyKey === "detect-folder" ||
    (draft.detecting && draft.sourceTab === "folder");
  const isDetecting = Boolean(draft.detecting || isDetectingGithub || isDetectingFolder);
  const detectProgressHtml = isDetecting
    ? renderLiveProgressBar({
        label: isDetectingGithub
          ? "Inspecting GitHub repository & detecting platform…"
          : "Scanning local folder & detecting project stack…",
        detail:
          "Reading manifests and repository metadata (read-only) to auto-configure Builder Suite tools.",
        indeterminate: true,
        compact: true,
      })
    : draft.pickingFolder
      ? renderLiveProgressBar({
          label: "Waiting for folder selection…",
          detail: "Choose your local project directory in the system folder picker.",
          indeterminate: true,
          compact: true,
        })
      : "";
  const p = payload.project;
  const attachedCount = payload.attachedRoots.length;
  const hasThreadAttachment = attachedCount > 0 || Boolean(p.githubUrl);
  const selectedPlatInfo = payload.platforms.find((x) => x.id === draft.platform);
  const selectedPlatLabel = selectedPlatInfo?.label || draft.platform;
  const sourceIdentified = Boolean(p.detected && (p.localPath || p.githubUrl || p.sourceType === "demo"));
  const platformIdentified = Boolean(sourceIdentified && p.platform && p.confidence !== "low");
  const isSourceOpen = draft.sourceExpanded !== null ? draft.sourceExpanded : !sourceIdentified;
  const isPlatformOpen = draft.platformExpanded !== null ? draft.platformExpanded : !platformIdentified;
  const sourceSummaryPath =
    draft.sourceTab === "github"
      ? draft.githubInput || p.githubSlug || p.githubUrl || "No repository selected"
      : draft.folderInput || p.localPath || (p.sourceType === "demo" ? "Built-in Kestrel Studio Demo" : "No folder selected");

  const detectionBanner = p.detected
    ? `
      <div class="mf-card mf-card-selected" style="gap:10px;">
        <div class="mf-section-head">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <span class="mf-status-pill mf-pill-success">Project Identified ✓</span>
            <span class="mf-status-pill mf-pill-royal">${esc(selectedPlatLabel)}</span>
            <span class="mf-status-pill">${p.sourceType === "github" ? "GitHub Repo" : p.sourceType === "demo" ? "Interactive Demo" : "Local Folder"}</span>
            ${p.branch ? `<span class="mf-status-pill mf-mono">${esc(p.branch)}</span>` : ""}
          </div>
          <span class="mf-status-pill ${canMessage ? "mf-pill-success" : ""}">
            ${canMessage ? "Thread Connected" : "Sidebar Mode"}
          </span>
        </div>
        <div>
          <h3 class="mf-section-title" style="font-size:17px;">
            Working on <span style="color:var(--mf-royal-600);">${esc(draft.projectName || p.projectName)}</span> for <span>${esc(selectedPlatLabel)}</span>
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
        <div class="mf-action-now-box mf-action-now-box--royal">
          <div class="mf-action-now-label">What You Should Do Right Now · Setup Step 1 of 2</div>
          <div class="mf-action-now-title">If this project &amp; platform look right, click "Confirm Project &amp; Platform →"</div>
          <div class="mf-action-now-text">Both Project Source and Target Platform were auto-identified and collapsed to keep this screen clean. Expand either box below only if you want to switch folders, paste a GitHub repo, or override the platform.</div>
        </div>
      </div>
    `
    : `
      <div class="mf-align-banner">
        <div class="mf-section-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="mf-status-pill mf-pill-warning">Step 1 of 2 · Project Needed</span>
            <span class="mf-status-pill">${canMessage ? "Thread Connected · No Workspace Attached" : "Standalone Sidebar Mode"}</span>
          </div>
        </div>
        <div class="mf-action-now-box mf-action-now-box--warning">
          <div class="mf-action-now-label">What You Should Do Right Now</div>
          <div class="mf-action-now-title">Pick a local project folder or paste a GitHub repository URL below</div>
          <div class="mf-action-now-text">
            ${
              hasThreadAttachment
                ? "Builder Suite is inspecting your attached workspace — or pick a different folder / GitHub repository below, then click Confirm."
                : "Choose a local folder or paste a GitHub repo URL below. Builder Suite reads it safely (read-only) to auto-detect your stack and configure the right tools."
            }
          </div>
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
          ${detectProgressHtml}
          ${
            quickSources.length > 0
              ? `
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <span style="font-size:11.5px;font-weight:600;color:var(--mf-ink-muted);">Quick switch:</span>
                ${quickSources
                  .map(
                    (qs) => `
                    <button type="button" class="mf-btn mf-btn-frosted mf-btn-compact" data-quick-folder="${esc(qs.path)}">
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
          ${detectProgressHtml}
          <div style="font-size:11.5px;color:var(--mf-ink-secondary);">
            Reads repository metadata and root files (read-only) to auto-identify the project name and target platform. If the repo is already cloned in your workspace, it links automatically.
          </div>
        </div>
      `;

  return `
    ${detectionBanner}
    ${!isSourceOpen && detectProgressHtml ? detectProgressHtml : ""}

    <details class="mf-setup-collapsible" id="details-project-source" ${isSourceOpen ? "open" : ""}>
      <summary class="mf-setup-collapsible-summary">
        <div class="mf-setup-collapsible-left">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <h3 class="mf-section-title" style="margin:0;">Project Source</h3>
            ${
              sourceIdentified
                ? `<span class="mf-status-pill mf-pill-success">Auto-detected ✓</span>`
                : `<span class="mf-status-pill mf-pill-warning">Needs Selection</span>`
            }
            <span class="mf-status-pill">${draft.sourceTab === "github" ? "GitHub Repo" : p.sourceType === "demo" ? "Demo" : "Local Folder"}</span>
          </div>
          <div class="mf-setup-collapsible-preview">
            <strong>${esc(draft.projectName || p.projectName || "No project selected")}</strong>
            ${sourceSummaryPath ? `<span class="mf-mono">${esc(sourceSummaryPath)}</span>` : ""}
          </div>
        </div>
        <span class="mf-collapsible-cue">
          <span class="mf-collapsible-cue-closed">Change ▾</span>
          <span class="mf-collapsible-cue-open">Hide ▴</span>
        </span>
      </summary>

      <div class="mf-setup-collapsible-body">
        <div class="mf-section-head">
          <p class="mf-section-sub" style="margin:0;">Keep the auto-detected project or switch by picking a folder or pasting a GitHub repository.</p>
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

        <div style="padding-top:4px;">
          <label class="mf-label" for="bs-project-name">Project Name</label>
          <input type="text" class="mf-input" id="bs-project-name" placeholder="My App" value="${esc(draft.projectName)}" />
        </div>
      </div>
    </details>

    <details class="mf-setup-collapsible" id="details-target-platform" ${isPlatformOpen ? "open" : ""}>
      <summary class="mf-setup-collapsible-summary">
        <div class="mf-setup-collapsible-left">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <h3 class="mf-section-title" style="margin:0;">Target Platform</h3>
            <span class="mf-status-pill mf-pill-royal">${esc(selectedPlatLabel)}</span>
            ${
              platformIdentified
                ? `<span class="mf-status-pill mf-pill-success">Auto-detected (${esc(p.confidence)}) ✓</span>`
                : p.detected
                  ? `<span class="mf-status-pill mf-pill-warning">Low Confidence · Verify</span>`
                  : ""
            }
          </div>
          <div class="mf-setup-collapsible-preview">
            <span>${esc(selectedPlatInfo?.desc || "Determines build, optimization, and QA drivers.")}</span>
          </div>
        </div>
        <span class="mf-collapsible-cue">
          <span class="mf-collapsible-cue-closed">Change ▾</span>
          <span class="mf-collapsible-cue-open">Hide ▴</span>
        </span>
      </summary>

      <div class="mf-setup-collapsible-body">
        <p class="mf-section-sub" style="margin:0;">Determines the specialized build, optimization, and QA drivers used by Builder Suite.</p>

        <div class="mf-card-grid-5">
          ${payload.platforms
            .map((plat) => {
              const selected = draft.platform === plat.id;
              const isAuto = p.detected && p.platform === plat.id;
              return `
                <button type="button" class="mf-platform-card" data-select-platform="${plat.id}" data-selected="${selected}">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                    <span style="font-size:13px;font-weight:700;color:var(--mf-ink-strong);">${esc(plat.shortLabel)}</span>
                    ${
                      selected
                        ? `<span class="mf-status-pill mf-pill-success" style="height:20px;padding:0 7px;font-size:10px;">✓ Selected</span>`
                        : isAuto
                          ? `<span class="mf-status-pill mf-pill-royal" style="height:20px;padding:0 7px;font-size:10px;">Auto</span>`
                          : ""
                    }
                  </div>
                  <div style="font-size:11.5px;color:var(--mf-ink-secondary);line-height:1.38;">${esc(plat.desc)}</div>
                </button>
              `;
            })
            .join("")}
        </div>
      </div>
    </details>

    <div class="mf-card mf-setup-confirm-bar">
      <div class="mf-card-footer" style="border-top:none;padding-top:0;margin-top:0;">
        <span style="font-size:12px;color:var(--mf-ink-secondary);">
          Want to preview all tools with sample data first? Or click <strong>Confirm Project &amp; Platform →</strong> in the bottom bar to proceed.
        </span>
        <button type="button" class="mf-btn mf-btn-frosted ${demoBtn.extraCls}" id="btn-load-suite-demo" ${demoBtn.attrs}>
          ${demoBtn.html}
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
  const effectivePlatform = p.platform || draft.platform;
  const isWebApp = effectivePlatform === "web";
  const secEnabled = isWebApp && draft.securityAudit;
  const copy = getPlatformToolCopy(effectivePlatform);
  const optCriteriaConfirmed = Boolean(
    payload.optimizer?.criteria?.confirmed || payload.workflow?.optimizationCriteria?.confirmed
  );
  const optGoalsNext = draft.optimizer && !optCriteriaConfirmed;
  const fbRefineStatus = payload.featureBuilder?.refinement?.status || "idle";
  const fbRefineNext =
    !optGoalsNext &&
    draft.featureBuilder &&
    !payload.featureBuilder?.hasContract &&
    fbRefineStatus === "idle";
  const wizardStepNext = optGoalsNext || fbRefineNext;
  const confirmWfLabel = optGoalsNext
    ? "Confirm Tools &amp; Pick Goals →"
    : fbRefineNext
      ? "Confirm Tools &amp; Refine Task →"
      : "Confirm Tools &amp; Begin Workflow →";
  const confirmWfBtn = guardedBtn("confirm-workflow", guard, confirmWfLabel, {
    busyText: wizardStepNext ? "Saving Tools…" : "Launching Workflow…",
    sentText: wizardStepNext ? "Saved" : "Workflow Sent",
    sendsPrompt: !wizardStepNext,
  });
  const order: Array<{
    num: number;
    id: "feature-builder" | "optimizer" | "error-checker" | "security-audit";
    label: string;
    scope?: string;
  }> = [];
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
  if (secEnabled) {
    order.push({
      num: 4,
      id: "security-audit",
      label: "Security Audit",
      scope:
        draft.securityAuditScope === "repo-and-url"
          ? "Codebase + Live URL"
          : draft.securityAuditScope === "url-only"
            ? "Live URL Only"
            : "Codebase Only",
    });
  }

  const activePreset =
    isWebApp && draft.featureBuilder && draft.optimizer && draft.errorChecker && secEnabled
      ? "all-web"
      : isWebApp && !draft.featureBuilder && !draft.optimizer && !draft.errorChecker && secEnabled
        ? "only-sec"
        : draft.featureBuilder && draft.optimizer && draft.errorChecker && !secEnabled
          ? "all"
          : draft.featureBuilder && !draft.optimizer && draft.errorChecker && !secEnabled
            ? "build-qa"
            : !draft.featureBuilder && draft.optimizer && draft.errorChecker && !secEnabled
              ? "opt-qa"
              : draft.featureBuilder && !draft.optimizer && !draft.errorChecker && !secEnabled
                ? "only-fb"
                : !draft.featureBuilder && draft.optimizer && !draft.errorChecker && !secEnabled
                  ? "only-opt"
                  : !draft.featureBuilder && !draft.optimizer && draft.errorChecker && !secEnabled
                    ? "only-ec"
                    : null;

  const presets: Array<{ id: string; label: string }> = [
    ...(isWebApp ? [{ id: "all-web", label: "All 4 (Web Suite)" }] : []),
    { id: "all", label: "Full Suite (1→2→3)" },
    { id: "build-qa", label: "Build & Check (1→3)" },
    { id: "opt-qa", label: "Optimize & Check (2→3)" },
    { id: "only-fb", label: "Feature Builder Only" },
    { id: "only-opt", label: "Optimizer Only" },
    { id: "only-ec", label: "Error Checker Only" },
    ...(isWebApp ? [{ id: "only-sec", label: "Security Audit Only" }] : []),
  ];

  const ecModeHint =
    draft.errorCheckerMode === "loop"
      ? "Finds real bugs, shows you what's broken and Gemini's exact repair plan, applies safe patches, and independently blind-verifies every fix."
      : draft.errorCheckerMode === "check"
        ? "Audits your app read-only and produces an actionable bug report without modifying any source code."
        : "Locks your starting feature checks and visual/runtime baselines so future runs detect regressions accurately.";

  const hasGitRepo = Boolean(p.isGitRepo || p.branch || p.sourceType === "github");
  const currentBranch = p.branch || "main";
  const allBranches = Array.from(
    new Set([
      ...(Array.isArray(p.gitBranches) ? p.gitBranches : []),
      ...(p.branch ? [p.branch] : []),
    ].filter(Boolean))
  );
  const otherBranches = allBranches.filter((b) => b !== currentBranch);
  const dirtyCount = Number(p.gitDirtyCount || 0);
  const readOnlyOnly = isReadOnlyWorkflowDraft(draft);
  const suggestedNewBranch = draft.newBranchName.trim() || suggestDefaultBranchName(draft);
  const chosenExistingBranch = draft.existingBranch.trim() || otherBranches[0] || currentBranch;

  const branchSummaryPhrase = !hasGitRepo
    ? ""
    : draft.branchStrategy === "new"
      ? `First, Gemini will create and switch to new branch <code>${esc(suggestedNewBranch)}</code> from <code>${esc(currentBranch)}</code>, then `
      : draft.branchStrategy === "existing"
        ? `First, Gemini will switch to branch <code>${esc(chosenExistingBranch)}</code>, then `
        : `Working directly on current branch <code>${esc(currentBranch)}</code>, Gemini will `;

  const gitBranchCard = hasGitRepo
    ? `
    <!-- Working Git Branch Selection (Before Confirm) -->
    <div class="mf-card" id="card-git-branch">
      <div class="mf-section-head">
        <div>
          <h3 class="mf-section-title">Working Git Branch</h3>
          <p class="mf-section-sub">
            Choose where Gemini should work before making any changes.
            ${
              readOnlyOnly
                ? secEnabled && !draft.errorChecker
                  ? "Because Security Audit starts read-only, staying on your current branch is recommended (or create a hardening branch if you plan to apply fixes)."
                  : "Because you selected Check Only (read-only), staying on your current branch is recommended."
                : "Creating a dedicated branch is recommended so your main branch stays clean and easy to review or revert."
            }
          </p>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span class="mf-status-pill mf-pill-royal mf-mono">Current: ${esc(currentBranch)}</span>
          ${
            dirtyCount > 0
              ? `<span class="mf-status-pill mf-pill-warning">${dirtyCount} uncommitted change${dirtyCount === 1 ? "" : "s"}</span>`
              : `<span class="mf-status-pill mf-pill-success">Clean tree ✓</span>`
          }
        </div>
      </div>

      <div class="mf-branch-grid">
        <button type="button" class="mf-platform-card mf-branch-option" data-branch-strategy="new" data-selected="${draft.branchStrategy === "new"}">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
            <span style="font-size:13px;font-weight:700;color:var(--mf-ink-strong);">Create a new branch</span>
            ${
              draft.branchStrategy === "new"
                ? `<span class="mf-status-pill mf-pill-success" style="height:20px;padding:0 7px;font-size:10px;">✓ Selected</span>`
                : !readOnlyOnly
                  ? `<span class="mf-status-pill mf-pill-royal" style="height:20px;padding:0 7px;font-size:10px;">Recommended</span>`
                  : ""
            }
          </div>
          <div style="font-size:11.5px;color:var(--mf-ink-secondary);line-height:1.38;">
            Branch off <span class="mf-mono">${esc(currentBranch)}</span> so edits stay isolated for clean diff review &amp; instant rollback.
          </div>
        </button>

        <button type="button" class="mf-platform-card mf-branch-option" data-branch-strategy="current" data-selected="${draft.branchStrategy === "current"}">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
            <span style="font-size:13px;font-weight:700;color:var(--mf-ink-strong);">Work on current branch</span>
            ${
              draft.branchStrategy === "current"
                ? `<span class="mf-status-pill mf-pill-success" style="height:20px;padding:0 7px;font-size:10px;">✓ Selected</span>`
                : readOnlyOnly
                  ? `<span class="mf-status-pill mf-pill-royal" style="height:20px;padding:0 7px;font-size:10px;">Recommended</span>`
                  : `<span class="mf-status-pill mf-mono" style="height:20px;padding:0 7px;font-size:10px;">${esc(currentBranch)}</span>`
            }
          </div>
          <div style="font-size:11.5px;color:var(--mf-ink-secondary);line-height:1.38;">
            Stay on <span class="mf-mono">${esc(currentBranch)}</span> without creating or switching branches.
          </div>
        </button>

        <button type="button" class="mf-platform-card mf-branch-option" data-branch-strategy="existing" data-selected="${draft.branchStrategy === "existing"}">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
            <span style="font-size:13px;font-weight:700;color:var(--mf-ink-strong);">Switch to another branch</span>
            ${
              draft.branchStrategy === "existing"
                ? `<span class="mf-status-pill mf-pill-success" style="height:20px;padding:0 7px;font-size:10px;">✓ Selected</span>`
                : `<span class="mf-status-pill" style="height:20px;padding:0 7px;font-size:10px;">${allBranches.length} local</span>`
            }
          </div>
          <div style="font-size:11.5px;color:var(--mf-ink-secondary);line-height:1.38;">
            Check out an existing branch in this repository before starting.
          </div>
        </button>
      </div>

      ${
        draft.branchStrategy === "new"
          ? `
          <div class="mf-scope-box">
            <label class="mf-label" for="bs-new-branch-name" style="margin-bottom:0;">
              New Branch Name <span style="font-weight:400;color:var(--mf-ink-muted);">(branched from ${esc(currentBranch)})</span>
            </label>
            <input type="text" class="mf-input mf-input-compact mf-mono" id="bs-new-branch-name" placeholder="${esc(suggestDefaultBranchName(draft))}" value="${esc(draft.newBranchName || suggestDefaultBranchName(draft))}" />
            ${
              dirtyCount > 0
                ? `<div style="font-size:11.5px;color:var(--mf-ink-secondary);">Creating a new branch from <span class="mf-mono">${esc(currentBranch)}</span> carries your ${dirtyCount} uncommitted change${dirtyCount === 1 ? "" : "s"} forward without overwriting them.</div>`
                : ""
            }
          </div>
        `
          : draft.branchStrategy === "existing"
            ? `
            <div class="mf-scope-box">
              <label class="mf-label" for="bs-existing-branch" style="margin-bottom:0;">
                Select Existing Branch
              </label>
              ${
                allBranches.length > 1
                  ? `
                  <select class="mf-select" id="bs-existing-branch">
                    ${[...otherBranches, currentBranch]
                      .filter((v, i, arr) => v && arr.indexOf(v) === i)
                      .map(
                        (b) =>
                          `<option value="${esc(b)}" ${chosenExistingBranch === b ? "selected" : ""}>${esc(b)}${b === currentBranch ? " (current)" : ""}</option>`
                      )
                      .join("")}
                  </select>
                `
                  : `
                  <input type="text" class="mf-input mf-input-compact mf-mono" id="bs-existing-branch" placeholder="e.g., develop or origin/feature-branch" value="${esc(draft.existingBranch)}" />
                  <div style="font-size:11.5px;color:var(--mf-ink-secondary);">Only <span class="mf-mono">${esc(currentBranch)}</span> exists locally right now — enter another branch name or pick <strong>Create a new branch</strong>.</div>
                `
              }
              ${
                dirtyCount > 0
                  ? `<div style="font-size:11.5px;color:var(--mf-warning);">Heads up: you have ${dirtyCount} uncommitted change${dirtyCount === 1 ? "" : "s"} on <span class="mf-mono">${esc(currentBranch)}</span> — Gemini will protect your working tree before switching.</div>`
                  : ""
              }
            </div>
          `
            : ""
      }
    </div>
  `
    : "";

  return `
    <div class="mf-card-subtle" style="gap:10px;">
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
      <div class="mf-action-now-box mf-action-now-box--royal">
        <div class="mf-action-now-label">What You Should Do Right Now · Setup Step 2 of 2</div>
        <div class="mf-action-now-title">${
          optGoalsNext
            ? 'Pick a preset or toggle tools below, then click "Confirm Tools &amp; Pick Goals →"'
            : fbRefineNext
              ? 'Pick a preset or toggle tools below, then click "Confirm Tools &amp; Refine Task →"'
              : 'Pick a preset or toggle tools below, then click "Confirm Tools &amp; Begin Workflow →"'
        }</div>
        <div class="mf-action-now-text">${
          optGoalsNext
            ? draft.featureBuilder
              ? "Next screen: you'll choose your Optimization Goals (Speed, Hardware Efficiency, and/or Lower Costs), then refine your Feature Builder task before any code edits or benchmarks start."
              : "Next screen: you'll choose your Optimization Goals (Speed, Hardware Efficiency, and/or Lower Costs) and connect cloud usage baselines if lowering costs — before any code study or benchmarks start."
            : fbRefineNext
              ? "Next screen: Feature Builder will ask if you want a quick codebase-grounded refinement interview (one question at a time) or to skip straight to building."
              : "Clicking Confirm sends your workflow directly to Gemini in your chat thread and immediately opens your first selected tool — no second confirmation needed."
        }</div>
      </div>
    </div>

    <div class="mf-card">
      <div class="mf-section-head">
        <div>
          <h3 class="mf-section-title">Choose Which Tools to Run</h3>
          <p class="mf-section-sub">
            Pick a quick preset or toggle individual tools below. Selected tools always run in canonical order: <strong>${
              isWebApp
                ? "1. Feature Builder → 2. Optimizer → 3. Error Checker → 4. Security Audit"
                : "1. Feature Builder → 2. Optimizer → 3. Error Checker"
            }</strong>.
          </p>
        </div>
      </div>

      <div class="mf-action-grid">
        ${presets
          .map((pr) => {
            const isAct = activePreset === pr.id;
            return `<button type="button" class="mf-btn mf-btn-frosted ${isAct ? "mf-btn-preset-active" : ""}" data-preset="${pr.id}" data-active="${isAct}">${isAct ? "✓ " : ""}${esc(pr.label)}</button>`;
          })
          .join("")}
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
          <span class="mf-status-pill ${draft.featureBuilder ? "mf-pill-success" : ""}">${draft.featureBuilder ? "✓ Enabled" : "Off"}</span>
        </label>
      </div>

      ${
        draft.featureBuilder
          ? `
          <div class="mf-scope-box">
            <div class="mf-field-label-row">
              <label class="mf-label" for="bs-task-brief" style="margin-bottom:0;">
                What are we building or changing? <span style="font-weight:400;color:var(--mf-ink-muted);">(Optional — type or dictate)</span>
              </label>
              ${renderDictateButton("bs-task-brief", "Dictate")}
            </div>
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
          <span class="mf-status-pill ${draft.optimizer ? "mf-pill-success" : ""}">${draft.optimizer ? "✓ Enabled" : "Off"}</span>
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
            ${
              payload.optimizer?.has_campaign && p.sourceType !== "demo"
                ? `
                <div class="mf-section-head" style="padding-top:8px;border-top:1px solid var(--mf-border-hairline);">
                  <div>
                    <div style="font-size:12px;font-weight:700;color:var(--mf-danger);">Previous Assessment Found (${(payload.optimizer.discovery?.items || []).length} targets)</div>
                    <div style="font-size:11.5px;color:var(--mf-ink-secondary);">Choose whether to run a brand-new assessment or reuse the older optimizations.</div>
                  </div>
                  <div class="mf-pill-track">
                    <button type="button" class="mf-pill-item" data-opt-assessment="fresh" data-active="${draft.assessmentDecision === "fresh"}">Start Fresh Assessment</button>
                    <button type="button" class="mf-pill-item" data-opt-assessment="reuse" data-active="${draft.assessmentDecision === "reuse"}">Use Older Optimizations</button>
                  </div>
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
          <span class="mf-status-pill ${draft.errorChecker ? "mf-pill-success" : ""}">${draft.errorChecker ? "✓ Enabled" : "Off"}</span>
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
            <div class="mf-mode-hint"><strong>Selected mode:</strong> ${esc(ecModeHint)}</div>

            ${
              draft.errorChecker && draft.errorCheckerMode === "loop"
                ? (() => {
                    const maxRounds =
                      typeof draft.errorCheckerMaxRounds === "number" &&
                      Number.isFinite(draft.errorCheckerMaxRounds) &&
                      draft.errorCheckerMaxRounds >= 1
                        ? Math.round(draft.errorCheckerMaxRounds)
                        : 3;
                    return `
                    <div class="mf-max-rounds-row" id="ec-max-rounds-selector">
                      <div class="mf-max-rounds-head">
                        <div class="mf-max-rounds-copy">
                          <div class="mf-max-rounds-label">Max Fix Rounds</div>
                          <div class="mf-max-rounds-hint">Stops automatically after ${maxRounds} fix round${maxRounds === 1 ? "" : "s"} and checks in with you so loops stay bounded.</div>
                        </div>
                        <div class="mf-pill-track mf-max-rounds-track" role="group" aria-label="Max Fix Rounds">
                          ${[1, 2, 3, 5]
                            .map(
                              (n) => `<button type="button" class="mf-pill-item" data-ec-max-rounds="${n}" data-active="${maxRounds === n}" aria-pressed="${maxRounds === n}" aria-label="${n} fix round${n === 1 ? "" : "s"}${n === 3 ? " (default)" : ""}">${n}</button>`
                            )
                            .join("")}
                        </div>
                      </div>
                    </div>
                  `;
                  })()
                : ""
            }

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

    ${
      isWebApp
        ? `
    <!-- 4. SECURITY AUDIT (Web Apps Only — Strictly Hidden on Non-Web Platforms) -->
    <div class="mf-tool-select-card" id="tool-card-sec" data-enabled="${secEnabled}">
      <div class="mf-tool-head">
        <div style="display:flex;align-items:flex-start;gap:12px;">
          <span class="mf-tool-order-badge" data-muted="${!secEnabled}">4</span>
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <h3 class="mf-section-title">Security Audit</h3>
              <span class="mf-status-pill mf-pill-royal">Web Apps Only</span>
              <span class="mf-status-pill">${esc(copy.secSetupBadge || "OWASP 2025 + ASVS 5.0 · Defensive")}</span>
            </div>
            <p class="mf-section-sub">
              ${esc(copy.secSetupDesc || "Strictly non-exploitative 360° web security wrap-around across OWASP Top 10:2025, ASVS 5.0, access points, passive TLS/headers/DNS, and a phased P0–P3 hardening plan.")}
            </p>
          </div>
        </div>
        <label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-size:12.5px;font-weight:700;color:var(--mf-ink-strong);">
          <input type="checkbox" class="mf-checkbox" id="chk-tool-sec" ${secEnabled ? "checked" : ""} />
          <span class="mf-status-pill ${secEnabled ? "mf-pill-success" : ""}">${secEnabled ? "✓ Enabled" : "Off"}</span>
        </label>
      </div>

      ${
        secEnabled
          ? `
          <div class="mf-scope-box">
            <div class="mf-section-head">
              <div>
                <div style="font-size:12.5px;font-weight:700;color:var(--mf-ink-strong);">Defensive Audit Scope</div>
                <div style="font-size:11.5px;color:var(--mf-ink-secondary);">
                  Choose static codebase inspection, full codebase + passive live HTTPS URL, or passive URL perimeter only.
                </div>
              </div>
              <div class="mf-pill-track" data-soft-refract="true" data-radius="9999" data-blur="14" data-disp="6">
                <button type="button" class="mf-pill-item" data-setup-sec-scope="repo-only" data-active="${draft.securityAuditScope === "repo-only"}">Codebase Only</button>
                <button type="button" class="mf-pill-item" data-setup-sec-scope="repo-and-url" data-active="${draft.securityAuditScope === "repo-and-url"}">Codebase + Live URL</button>
                <button type="button" class="mf-pill-item" data-setup-sec-scope="url-only" data-active="${draft.securityAuditScope === "url-only"}">Live URL Only</button>
              </div>
            </div>
            ${
              draft.securityAuditScope !== "repo-only"
                ? `
                <div>
                  <label class="mf-label" for="bs-setup-sec-url" style="margin-bottom:4px;">Live HTTPS URL <span style="font-weight:400;color:var(--mf-ink-muted);">(Optional now — can also be set on 4. Security Audit → 1. Scope)</span></label>
                  <input type="url" class="mf-input mf-input-compact" id="bs-setup-sec-url" placeholder="https://your-site.com" value="${esc(draft.securityAuditUrl)}" />
                </div>
              `
                : ""
            }
          </div>
        `
          : ""
      }
    </div>
        `
        : ""
    }

    ${gitBranchCard}

    <!-- Multi-Agent Execution Engine (Swarm + Teamwork Default) -->
    <div class="mf-card" id="card-orchestration-mode">
      <div class="mf-section-head">
        <div>
          <h3 class="mf-section-title">Multi-Agent Execution</h3>
          <p class="mf-section-sub">
            Builder Suite uses Antigravity's native <strong>/swarm</strong> and <strong>/teamwork</strong> by default (all workers inherit your exact selected model).
          </p>
        </div>
        <span class="mf-status-pill mf-pill-success">
          ${
            draft.orchestrationMode === "swarm-teamwork"
              ? "Swarm + Teamwork (Default)"
              : draft.orchestrationMode === "swarm"
                ? "/swarm Only"
                : draft.orchestrationMode === "teamwork"
                  ? "/teamwork Only"
                  : "Single Agent"
          }
        </span>
      </div>

      <div class="mf-orch-grid">
        <button type="button" class="mf-platform-card mf-branch-option" data-orch-mode="swarm-teamwork" data-selected="${draft.orchestrationMode === "swarm-teamwork"}">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
            <span style="font-size:13px;font-weight:700;color:var(--mf-ink-strong);">/swarm + /teamwork</span>
            ${
              draft.orchestrationMode === "swarm-teamwork"
                ? `<span class="mf-status-pill mf-pill-success" style="height:20px;padding:0 7px;font-size:10px;">✓ Default</span>`
                : `<span class="mf-status-pill mf-pill-royal" style="height:20px;padding:0 7px;font-size:10px;">Recommended</span>`
            }
          </div>
          <div style="font-size:11.5px;color:var(--mf-ink-secondary);line-height:1.38;">
            Parallel <strong>/swarm</strong> workers for live research, building &amp; blind QA, plus <strong>/teamwork</strong> for heavy autonomous campaigns.
          </div>
        </button>

        <button type="button" class="mf-platform-card mf-branch-option" data-orch-mode="swarm" data-selected="${draft.orchestrationMode === "swarm"}">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
            <span style="font-size:13px;font-weight:700;color:var(--mf-ink-strong);">/swarm Only</span>
            ${draft.orchestrationMode === "swarm" ? `<span class="mf-status-pill mf-pill-success" style="height:20px;padding:0 7px;font-size:10px;">✓ Selected</span>` : ""}
          </div>
          <div style="font-size:11.5px;color:var(--mf-ink-secondary);line-height:1.38;">
            Coordinate every stage directly through Antigravity's shared-board parallel swarm workers.
          </div>
        </button>

        <button type="button" class="mf-platform-card mf-branch-option" data-orch-mode="teamwork" data-selected="${draft.orchestrationMode === "teamwork"}">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
            <span style="font-size:13px;font-weight:700;color:var(--mf-ink-strong);">/teamwork Only</span>
            ${draft.orchestrationMode === "teamwork" ? `<span class="mf-status-pill mf-pill-success" style="height:20px;padding:0 7px;font-size:10px;">✓ Selected</span>` : ""}
          </div>
          <div style="font-size:11.5px;color:var(--mf-ink-secondary);line-height:1.38;">
            Delegate execution primarily to Antigravity's managed multi-agent <strong>/teamwork</strong> team (skipping duplicate interviews).
          </div>
        </button>

        <button type="button" class="mf-platform-card mf-branch-option" data-orch-mode="single" data-selected="${draft.orchestrationMode === "single"}">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
            <span style="font-size:13px;font-weight:700;color:var(--mf-ink-strong);">Single Agent</span>
            ${draft.orchestrationMode === "single" ? `<span class="mf-status-pill mf-pill-success" style="height:20px;padding:0 7px;font-size:10px;">✓ Selected</span>` : ""}
          </div>
          <div style="font-size:11.5px;color:var(--mf-ink-secondary);line-height:1.38;">
            Run sequentially in this chat thread without spawning parallel swarm or teamwork agents.
          </div>
        </button>
      </div>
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
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span class="mf-status-pill mf-pill-royal">${
            draft.orchestrationMode === "swarm-teamwork"
              ? "/swarm + /teamwork"
              : draft.orchestrationMode === "swarm"
                ? "/swarm"
                : draft.orchestrationMode === "teamwork"
                  ? "/teamwork"
                  : "Single Agent"
          }</span>
          ${
            hasGitRepo
              ? `<span class="mf-status-pill mf-mono">${
                  draft.branchStrategy === "new"
                    ? `New branch: ${esc(suggestedNewBranch)}`
                    : draft.branchStrategy === "existing"
                      ? `Branch: ${esc(chosenExistingBranch)}`
                      : `Branch: ${esc(currentBranch)}`
                }</span>`
              : ""
          }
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
      ${
        order.length > 0
          ? `<div class="mf-mode-hint"><strong>What happens next when you click Confirm:</strong> ${
              optGoalsNext
                ? draft.featureBuilder
                  ? `Builder Suite saves your tool selection and opens Optimizer's <strong>1. Goals</strong> screen so you set Speed, Hardware Efficiency, and/or Lower Costs first — then moves straight to Feature Builder's <strong>1. Refine</strong> screen so you can refine your task before Stage 1 building starts.`
                  : `Builder Suite saves your tool selection and opens Optimizer's <strong>1. Goals</strong> screen so you choose Speed, Hardware Efficiency, and/or Lower Costs before discovery starts${order.length > 1 ? ` (then continues to ${order.slice(1).map((n) => `${n.num}. ${esc(n.label)}`).join(" → ")})` : ""}.`
                : fbRefineNext
                  ? `Builder Suite saves your tool selection and opens Feature Builder's <strong>1. Refine</strong> screen so you can decide whether to answer codebase-grounded refinement questions first or skip straight to building${order.length > 1 ? ` (followed automatically by ${order.slice(1).map((n) => `${n.num}. ${esc(n.label)}`).join(" → ")})` : ""}.`
                  : `${branchSummaryPhrase || "Gemini will "}immediately begin <strong>${order[0].num}. ${esc(order[0].label)}</strong> in your thread${order.length > 1 ? ` and hand off automatically through ${order.slice(1).map((n) => `${n.num}. ${esc(n.label)}`).join(" → ")}` : ""}.`
            }</div>`
          : ""
      }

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

function fmtRelativeSessionAge(iso: string | null | undefined): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (diffMin < 2) return "Active just now";
  if (diffMin < 60) return `Last active ${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `Last active ${diffHr}h ago`;
  const diffDays = Math.round(diffHr / 24);
  return `Last active ${diffDays}d ago`;
}

export function renderResumeSessionPrompt(
  payload: SuitePayload,
  rp: ResumePromptState,
  _canMessage: boolean,
  guard: ActionGuardState = EMPTY_GUARD
): string {
  const startOverBtn = guardedBtn("resume-start-over", guard, `${ICONS.reset} Start Over from Beginning`, {
    busyText: "Resetting to Screen 1…",
  });
  const ageLabel = fmtRelativeSessionAge(rp.lastActiveAt);
  const pipeline = Array.isArray(rp.pipelineLabels) && rp.pipelineLabels.length > 0 ? rp.pipelineLabels : [rp.resumeStageLabel];
  const highlights = Array.isArray(rp.highlights) ? rp.highlights.filter(Boolean) : [];
  const p = payload.project;

  return `
    <div class="mf-resume-wrap">
      <div class="mf-card mf-resume-card" id="bs-resume-prompt-card">
        <div class="mf-section-head" style="flex-wrap:wrap;gap:8px;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="mf-status-pill mf-pill-warning">Previous Session Found</span>
            <span class="mf-status-pill mf-pill-royal">${esc(rp.projectName)} · ${esc(rp.platformLabel)}</span>
            ${ageLabel ? `<span class="mf-status-pill">${esc(ageLabel)}</span>` : ""}
          </div>
        </div>

        <div class="mf-resume-heading-block">
          <h2 class="mf-hero-headline" style="font-size:19px;">
            Continue in ${esc(rp.resumeStageLabel)}, or start over?
          </h2>
          <p class="mf-hero-subtext" style="margin-top:6px;">
            Builder Suite picked up an earlier session for <strong>${esc(rp.projectName)}</strong>. Choose how you'd like to proceed before any tool runs.
          </p>
        </div>

        <div class="mf-resume-summary-box">
          <div class="mf-resume-summary-row">
            <span class="mf-resume-summary-label">Saved Pipeline</span>
            <div class="mf-resume-pipeline-chips">
              ${pipeline
                .map(
                  (lbl, i) => `
                  ${i > 0 ? `<span class="mf-journey-arrow" aria-hidden="true">→</span>` : ""}
                  <span class="mf-status-pill ${i === 0 || lbl.startsWith(rp.resumeStageLabel) ? "mf-pill-royal" : ""}">${esc(lbl)}</span>
                `
                )
                .join("")}
            </div>
          </div>
          ${
            p.localPath
              ? `<div class="mf-resume-summary-row">
                  <span class="mf-resume-summary-label">Workspace</span>
                  <span class="mf-mono mf-resume-path">${esc(p.localPath)}</span>
                </div>`
              : ""
          }
          ${
            highlights.length > 0
              ? `<div class="mf-resume-highlights">
                  <span class="mf-resume-summary-label">Saved Progress</span>
                  <ul class="mf-agent-note-list">
                    ${highlights.map((h) => `<li>${esc(h)}</li>`).join("")}
                  </ul>
                </div>`
              : ""
          }
        </div>

        <div class="mf-resume-actions">
          <button type="button" class="mf-btn mf-btn-primary mf-resume-choice-btn" id="btn-resume-continue">
            Continue in ${esc(rp.resumeStageLabel)} →
          </button>
          <button type="button" class="mf-btn mf-btn-frosted mf-resume-choice-btn ${startOverBtn.extraCls}" id="btn-resume-start-over" ${startOverBtn.attrs}>
            ${startOverBtn.html}
          </button>
        </div>

        <p class="mf-resume-safe-note">
          Starting over resets setup back to <strong>Screen 1 (Project &amp; Platform)</strong> so you can pick tools and scope fresh — it never deletes your repository files, git branches, or past campaign/QA logs.
        </p>
      </div>
    </div>
  `;
}

export type TopScreen =
  | "setup-project"
  | "setup-tools"
  | "feature-builder"
  | "optimizer"
  | "error-checker";

export type PlatformId = "macos" | "web" | "ios" | "windows" | "backend";
export type ScopeChoice = "task-area" | "entire-app";
export type ErrorCheckerMode = "loop" | "check" | "baseline";
export type ChromeMode = "frost" | "navy";
export type RefractMode = "low" | "off";

export type FbView = "board" | "table" | "gates" | "verified";
export type OptView = "targets" | "roi" | "tuning" | "benchmarks" | "wins";
export type EcView = "checklist" | "matrix" | "ledger" | "inbox";

export interface PlatformInfo {
  id: PlatformId;
  label: string;
  shortLabel: string;
  desc: string;
}

export interface ProjectState {
  detected: boolean;
  confirmed: boolean;
  sourceType: "none" | "folder" | "github" | "demo";
  projectName: string;
  localPath: string;
  githubUrl: string;
  githubSlug: string;
  branch: string;
  platform: PlatformId;
  platformLabel: string;
  confidence: "high" | "medium" | "low";
  frameworks: string[];
  reasons: string[];
  existingArtifacts: {
    hasErrorCheckerConfig: boolean;
    hasOptimizerDir: boolean;
  };
  recentProjects: Array<{
    projectName: string;
    sourceType: string;
    localPath: string;
    githubUrl: string;
    githubSlug: string;
    platform: PlatformId;
    updatedAt: string;
  }>;
  confirmedAt: string | null;
}

export interface WorkflowState {
  confirmed: boolean;
  confirmedAt: string | null;
  tools: {
    featureBuilder: boolean;
    optimizer: boolean;
    errorChecker: boolean;
  };
  order: Array<"feature-builder" | "optimizer" | "error-checker">;
  optimizerScope: ScopeChoice;
  errorCheckerScope: ScopeChoice;
  errorCheckerMode: ErrorCheckerMode;
  taskBrief: string;
  customFocusArea: string;
  activeStage: "feature-builder" | "optimizer" | "error-checker";
  stageStatus: Record<string, string>;
}

export interface HandoffSummary {
  touchedFiles: string[];
  protectedAreas: string[];
  featureContractTitle: string;
  featureGatesPassed: boolean;
  optimizerWinsCount: number;
  errorCheckerVerdict: string | null;
}

export interface ActivityState {
  active: boolean;
  tool: string;
  kind: string;
  title?: string;
  step?: string;
  detail?: string;
  etaText?: string;
  percent?: number;
  steps?: Array<{ label: string; status: "pending" | "active" | "done" }>;
  startedAt?: string;
  updatedAt?: string;
}

export interface SuitePayload {
  version: string;
  serverTime: string;
  platforms: PlatformInfo[];
  attachedRoots: string[];
  project: ProjectState;
  workflow: WorkflowState;
  handoff: HandoffSummary;
  activity: ActivityState | null;
  focusScreen: TopScreen;
  focusSubview: string | null;
  focusId: string | null;
  featureBuilder: any;
  optimizer: any;
  errorChecker: any;
}

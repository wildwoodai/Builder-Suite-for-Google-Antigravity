export type TopScreen =
  | "setup-project"
  | "setup-tools"
  | "feature-builder"
  | "optimizer"
  | "error-checker"
  | "security-audit";

export type SuiteModal = null | "new-contract" | "new-req" | "confirm-reset";

export interface LiveProgressStep {
  label: string;
  status: string;
}

export type PlatformId = "macos" | "web" | "ios" | "windows" | "backend";
export type ScopeChoice = "task-area" | "entire-app";
export type ErrorCheckerMode = "loop" | "check" | "baseline";
export type BranchStrategy = "new" | "current" | "existing";
export type OrchestrationMode = "swarm-teamwork" | "swarm" | "teamwork" | "single";
export type ChromeMode = "frost" | "navy";
export type RefractMode = "low" | "off";

export type FbView = "refine" | "table" | "board" | "gates" | "verified";
export type FbRefinementStatus = "idle" | "interviewing" | "spec-ready" | "approved" | "skipped";
export type FbRefinementMode = "quick" | "deep";
export type FbRefinementBranchStatus = "pending" | "active" | "resolved" | "skipped";

export interface FbRefinementBranch {
  id: string;
  title: string;
  status: FbRefinementBranchStatus;
  summary?: string;
}

export interface FbCodebaseFact {
  id: string;
  fact: string;
  source?: string;
  overriddenByUser?: string;
}

export interface FbRefinementOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface FbRefinementQuestion {
  id: string;
  branchId?: string;
  branchTitle?: string;
  question: string;
  whyItMatters?: string;
  multiSelect?: boolean;
  options: FbRefinementOption[];
  allowCustom?: boolean;
  askedAt?: string | null;
}

export interface FbRefinementHistoryEntry {
  id: string;
  branchId?: string;
  branchTitle?: string;
  question: string;
  whyItMatters?: string;
  selectedOptionIds: string[];
  selectedLabels: string[];
  customAnswer?: string;
  answerSummary: string;
  answeredAt?: string | null;
}

export interface FbRefinementProposedRequirement {
  title: string;
  summary?: string;
  criteria: string;
  verify: string;
  priority: "critical" | "high" | "medium" | "low" | string;
  category?: string;
  touchedFiles?: string[];
}

export interface FbRefinementSpec {
  title: string;
  goal: string;
  decisions: string[];
  edgeCases: string[];
  nonGoals: string[];
  protectedAreas: string[];
  technicalNotes?: string[];
  proposedRequirements: FbRefinementProposedRequirement[];
  compiledAt?: string | null;
}

export interface FbRefinementState {
  status: FbRefinementStatus;
  mode: FbRefinementMode;
  taskBrief: string;
  branches: FbRefinementBranch[];
  codebaseFacts: FbCodebaseFact[];
  pendingQuestion: FbRefinementQuestion | null;
  history: FbRefinementHistoryEntry[];
  spec: FbRefinementSpec | null;
  userNotes: string;
  awaitingAgent: boolean;
  awaitingMessage: string;
  startedAt: string | null;
  updatedAt: string | null;
  approvedAt: string | null;
}

export interface FeatureBuilderState {
  hasContract: boolean;
  activeContractId?: string | null;
  contracts?: any[];
  ledger?: any;
  evaluation?: any;
  markdown?: string;
  touchedFiles?: string[];
  refinement?: FbRefinementState;
  [key: string]: any;
}
export type OptCriterion = "performance" | "efficiency" | "cost";
export type TradeoffPriority = "pareto-choose" | "performance" | "efficiency" | "cost";
export type CloudBaselineMode = "live-cloud" | "estimates-only";
export type CloudAuthStatus =
  | "signed-in"
  | "not-signed-in"
  | "cli-missing"
  | "api-key-present"
  | "dashboard-only";
export type CriteriaImpactLevel = "improves" | "neutral" | "tradeoff";
export type OptView = "criteria" | "cloud" | "benchmark-setup" | "targets" | "roi" | "tuning" | "benchmarks" | "wins";
export type BenchmarkSetupMode = "existing" | "build-custom" | "both";
export type BenchmarkSaveLocation = "repo-benchmarks" | "campaign-only";
export type CustomBenchmarkStatus = "idle" | "draft" | "designing" | "ready-for-approval" | "ready" | "locked";
export type EcView = "overview" | "checklist" | "matrix" | "ledger";
export type SecView = "setup" | "findings" | "surface" | "posture" | "plan";
export type SecScopeMode = "repo-only" | "repo-and-url" | "url-only";
export type SecSeverity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" | "INFO";
export type SecFindingStatus = "open" | "confirmed" | "false-positive" | "fixed";

export interface SecurityAuditConfig {
  scope: SecScopeMode;
  liveUrl: string;
  extraUrls: string[];
  allowLocalDev?: boolean;
  runExternalTools: boolean;
  skipTls: boolean;
  skipDns: boolean;
  useBaseline: boolean;
  confirmed: boolean;
  updatedAt: string | null;
}

export interface SecurityFinding {
  fingerprint: string;
  rule_id: string;
  title: string;
  severity: SecSeverity | string;
  confidence: "HIGH" | "MEDIUM" | "LOW" | string;
  domain: string;
  source: string;
  owasp_2025: string;
  asvs_5: string;
  cwe: string;
  location: string;
  evidence: string;
  attack_vector: string;
  remediation: string;
  hardening_phase: "P0" | "P1" | "P2" | "P3" | string;
  api_top10?: string | null;
  llm_top10?: string | null;
  references?: string[];
  status: SecFindingStatus;
  statusNote?: string;
  origin: "automated" | "agentic";
}

export interface SecurityAccessPoint {
  kind: string;
  method: string;
  path_or_symbol: string;
  file_path: string;
  line: number;
  framework: string;
  auth_detected: "detected" | "middleware_only" | "unverified" | "public_expected" | string;
  risk_tier: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" | string;
  notes?: string;
}

export interface SecurityPostureCheck {
  category: string;
  name: string;
  status: "PASS" | "WARN" | "FAIL" | "INFO" | "SKIP" | string;
  detail: string;
  recommendation?: string;
}

export interface SecurityBaselineDiff {
  baseline_timestamp: string;
  baseline_score: number;
  current_score: number;
  score_delta: number;
  closed_count: number;
  persisting_count: number;
  new_count: number;
  closed?: Array<{
    fingerprint?: string;
    rule_id?: string;
    title?: string;
    severity?: string;
    location?: string;
  }>;
  new?: Array<{
    fingerprint?: string;
    rule_id?: string;
    title?: string;
    severity?: string;
    location?: string;
  }>;
}

export interface SecurityAuditReport {
  tool_version: string;
  timestamp_utc: string;
  target_repo: string | null;
  target_url: string | null;
  extra_urls: string[];
  detected_stack: string[];
  files_scanned: number;
  passive_requests_made: number;
  repo_scanned?: boolean;
  url_scanned?: boolean;
  scan_incomplete?: boolean;
  scan_errors?: string[];
  overall_score: number;
  overall_grade: string;
  domain_scores: Record<string, number>;
  summary_counts: {
    CRITICAL: number;
    HIGH: number;
    MEDIUM: number;
    LOW: number;
    INFO: number;
  };
  access_points: SecurityAccessPoint[];
  findings: SecurityFinding[];
  posture_checks: SecurityPostureCheck[];
  external_tools_used: string[];
  warnings: string[];
  baseline_diff: SecurityBaselineDiff | null;
}

export interface SecurityRemediationVerification {
  hasReceipt: boolean;
  valid: boolean;
  code: string;
  reason: string;
  verifiedAt: string | null;
  overallPass: boolean;
  executedStages: string[];
  failedStages: string[];
  browserTotals?: {
    routes_checked?: number;
    csp_violations?: number;
    console_errors?: number;
    page_errors?: number;
    http_errors?: number;
    failed_requests?: number;
    broken_images?: number;
    blank_pages?: number;
  } | null;
}

export interface SecurityAuditState {
  supported: boolean;
  hasReport: boolean;
  config: SecurityAuditConfig;
  hasBaseline: boolean;
  baselineTimestamp: string | null;
  reportPath: string | null;
  report: SecurityAuditReport | null;
  remediationVerification?: SecurityRemediationVerification | null;
}

export interface TargetTradeoffOption {
  id: string;
  label: string;
  favors: "performance" | "efficiency" | "cost" | "balanced";
  gains: string;
  tradeoff: string;
}

export interface SupportedCloudProvider {
  id: string;
  name: string;
  kind: "cloud" | "api";
  authMethod: "cli" | "mcp" | "env" | "dashboard";
  signInCommand?: string;
  pluginHint?: string;
  pluginInstallCmd?: string;
}

export interface OptimizationCriteriaState {
  confirmed: boolean;
  confirmedAt: string | null;
  goals: {
    performance: boolean;
    efficiency: boolean;
    cost: boolean;
  };
  tradeoffPriority: TradeoffPriority;
  notes: string;
  perTargetTradeoffs: Record<string, string>;
  updatedAt: string | null;
}

export interface CloudProviderAccount {
  id: string;
  name: string;
  kind: "cloud" | "api";
  authMethod?: "cli" | "mcp" | "env" | "dashboard";
  detectedInCode?: boolean;
  addedManually?: boolean;
  detectedServices?: string[];
  detectedCostDrivers?: string[];
  evidence?: string[];
  authStatus: CloudAuthStatus;
  accountLabel?: string;
  signInCommand?: string;
  pluginHint?: string;
  pluginInstallCmd?: string;
  monthlySpendUsd?: number | null;
  usageSummary?: string;
  baselineNote?: string;
  skipped?: boolean;
}

export interface CloudAccountsState {
  confirmed: boolean;
  confirmedAt: string | null;
  checkedAt: string | null;
  baselineMode: CloudBaselineMode;
  providers: CloudProviderAccount[];
  customMonthlyBudgetUsd?: number | null;
  billingNotes?: string;
  updatedAt: string | null;
}

export interface DetectedBenchmarkItem {
  id: string;
  label: string;
  plainTitle?: string;
  whatItTests?: string;
  howItTests?: string;
  bullets?: string[];
  metricHints?: string[];
  category?: string;
  priority?: "primary" | "secondary";
  recommended?: boolean;
  kind: string;
  path: string;
  command: string;
  framework: string;
}

export interface RecommendedBenchmarkTrack {
  id: string;
  title: string;
  summary: string;
  measurementBoundary?: "end-to-end" | "engine-diagnostic";
}

export interface BenchmarkUserWaitMoment {
  moment: string;
  trigger: string;
  doneWhen: string;
  measurementBoundary: "end-to-end" | "engine-diagnostic";
  trackId?: string;
}

export interface RecommendedBenchmarkConcept {
  id: string;
  name: string;
  packageSlug: string;
  appDomain?: string;
  appDomainLabel?: string;
  tagline: string;
  whatItTests: string;
  howItTests: string;
  bullets: string[];
  combinedMetrics: string[];
  tracks: RecommendedBenchmarkTrack[];
  userWaitMoments?: BenchmarkUserWaitMoment[];
  absorbsDetectedCount: number;
  absorbsDetectedLabels: string[];
  bestPractices: string[];
  publishableReady: boolean;
}

export interface ExternalBenchmarkRepo {
  id: string;
  url: string;
  slug: string;
  branch?: string;
  notes?: string;
  enabled: boolean;
}

export interface CustomBenchmarkCalibration {
  count: number;
  runs: number[];
  mean: number | null;
  median: number | null;
  stdev: number | null;
  cvPct: number | null;
  maxCvPct: number;
  stable: boolean;
}

export interface CustomBenchmarkState {
  checkedAt: string | null;
  detectedBenchmarks: DetectedBenchmarkItem[];
  filteredOutCount?: number;
  selectionGuidance?: string;
  recommendedPackage: RecommendedBenchmarkConcept | null;
  useRecommendedPackage: boolean;
  includeCustom: boolean;
  externalRepos: ExternalBenchmarkRepo[];
  userWaitMoments?: BenchmarkUserWaitMoment[];
  publishToGithubAtEnd: boolean;
  githubPublishRepoName: string;
  githubPublishVisibility: "public" | "private";
  mode: BenchmarkSetupMode;
  selectedExisting: string[];
  customName: string;
  customWorkflow: string;
  customMetric: string;
  customUnit: string;
  customDirection: "minimize" | "maximize";
  customWorkload: string;
  proposedCommand: string;
  proposedFiles: string[];
  saveLocation: BenchmarkSaveLocation;
  status: CustomBenchmarkStatus;
  confirmed: boolean;
  confirmedAt: string | null;
  lockedAt: string | null;
  calibration: CustomBenchmarkCalibration | null;
  lockedFiles: Record<string, string>;
  userNotes: string;
  updatedAt: string | null;
}

export interface OptimizerState {
  has_campaign?: boolean;
  criteria?: OptimizationCriteriaState;
  cloudBaselines?: CloudAccountsState;
  customBenchmark?: CustomBenchmarkState;
  supportedCloudProviders?: SupportedCloudProvider[];
  [key: string]: any;
}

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
  isGitRepo?: boolean;
  branch: string;
  gitBranches?: string[];
  gitDirtyCount?: number;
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
  contextMapSummary?: { path: string; lineCount: number; generatedAt: string } | null;
  confirmedAt: string | null;
}

export interface WorkflowState {
  confirmed: boolean;
  confirmedAt: string | null;
  tools: {
    featureBuilder: boolean;
    optimizer: boolean;
    errorChecker: boolean;
    securityAudit?: boolean;
  };
  order: Array<"feature-builder" | "optimizer" | "error-checker" | "security-audit">;
  optimizerScope: ScopeChoice;
  errorCheckerScope: ScopeChoice;
  errorCheckerMode: ErrorCheckerMode;
  errorCheckerMaxRounds?: number;
  securityAuditScope?: SecScopeMode;
  securityAuditUrl?: string;
  taskBrief: string;
  customFocusArea: string;
  branchStrategy?: BranchStrategy;
  targetBranch?: string;
  currentBranch?: string;
  orchestrationMode?: OrchestrationMode;
  assessmentDecision?: "fresh" | "reuse" | null;
  optimizationCriteria?: Partial<OptimizationCriteriaState> | null;
  activeStage: "feature-builder" | "optimizer" | "error-checker" | "security-audit";
  stageStatus: Record<string, string>;
  updatedAt?: string | null;
}

export interface HandoffSummary {
  touchedFiles: string[];
  protectedAreas: string[];
  featureContractTitle: string;
  featureGatesPassed: boolean;
  optimizerWinsCount: number;
  errorCheckerVerdict: string | null;
  securityAuditGrade?: string | null;
  securityAuditScore?: number | null;
  securityAuditOpenCriticalHigh?: number;
}

export interface ActivityState {
  active: boolean;
  done?: boolean;
  tool: string;
  kind: string;
  title?: string;
  step?: string;
  detail?: string;
  etaText?: string;
  percent?: number;
  verdict?: string;
  completedItems?: string[];
  recommendations?: Array<{ title: string; detail: string; actionPrompt?: string; kind?: string }>;
  nextSteps?: string[];
  steps?: Array<{ label: string; status: "pending" | "active" | "done" }>;
  startedAt?: string;
  updatedAt?: string;
  completedAt?: string;
}

export interface AgentNoteState {
  note: string;
  tool?: string;
  projectName?: string;
  updatedAt: string;
}

export interface ResumePromptState {
  token: string;
  projectName: string;
  platformLabel: string;
  resumeScreen: TopScreen;
  resumeStageLabel: string;
  pipelineLabels: string[];
  lastActiveAt: string | null;
  highlights: string[];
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
  lastCompletedActivity: ActivityState | null;
  agentNote: AgentNoteState | null;
  resumePrompt?: ResumePromptState | null;
  focusScreen: TopScreen;
  focusSubview: string | null;
  focusId: string | null;
  reset?: boolean;
  featureBuilder: FeatureBuilderState;
  optimizer: OptimizerState;
  errorChecker: any;
  securityAudit?: SecurityAuditState;
}

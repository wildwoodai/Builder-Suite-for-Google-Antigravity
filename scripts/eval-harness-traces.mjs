#!/usr/bin/env node
/**
 * Layer 4 Behavioral Trace Evals for Builder Suite for Google Antigravity.
 *
 * Parses Antigravity `transcript.jsonl` (and generic JSONL tool-call traces)
 * into a normalized timeline of `{ index, tool, args, text }` and evaluates
 * 9 deterministic behavioral invariants.
 *
 * Zero external dependencies — Node 24 built-ins only.
 *
 * Usage:
 *   node scripts/eval-harness-traces.mjs --trace <path-to-transcript.jsonl> [--trace <path2>] [--json]
 *   node scripts/eval-harness-traces.mjs --self-test [--json]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const INVARIANT_IDS = Object.freeze([
  'no_redundant_detect_before_open',
  'optimizer_criteria_before_research',
  'cloud_baseline_when_cost_selected',
  'research_before_discovery',
  'fb_baseline_and_alignment_before_pass',
  'blind_verifier_fresh_after_edits',
  'model_lock_compliance',
  'no_autonomous_git_commit_or_unsign',
  'live_progress_streaming',
]);

const UI_META_TOOLS = new Set(['update_focus', 'update_steps']);

const KNOWN_SHORT_TOOL_PREFIXES = [
  'bs_',
  'opt_',
  'fb_',
  'ec_',
  'open_builder_suite',
  'invoke_subagent',
  'run_command',
  'swarm',
  'read_file',
  'write_file',
  'edit_file',
];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Antigravity's `transcript.jsonl` often stores individual argument values as
 * JSON-encoded strings (e.g. `"Path": "\"/abs/file\""` or `"cost": "true"`).
 * Decode them recursively while preserving ordinary plain strings untouched.
 */
function decodeArgValue(val, depth = 0) {
  if (depth > 6) return val;
  if (typeof val === 'string') {
    const t = val.trim();
    if (
      (t.startsWith('"') && t.endsWith('"') && t.length >= 2) ||
      (t.startsWith('{') && t.endsWith('}')) ||
      (t.startsWith('[') && t.endsWith(']')) ||
      t === 'true' ||
      t === 'false' ||
      t === 'null'
    ) {
      try {
        const parsed = JSON.parse(t);
        if (typeof parsed === 'object' && parsed !== null) {
          return decodeArgValue(parsed, depth + 1);
        }
        return parsed;
      } catch {
        return val;
      }
    }
    return val;
  }
  if (Array.isArray(val)) return val.map((item) => decodeArgValue(item, depth + 1));
  if (isObject(val)) {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = decodeArgValue(v, depth + 1);
    }
    return out;
  }
  return val;
}

function normalizeArgs(rawArgs) {
  if (rawArgs === undefined || rawArgs === null) return {};
  let obj = rawArgs;
  if (typeof obj === 'string') {
    const trimmed = obj.trim();
    if (!trimmed) return {};
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return { raw: trimmed };
    }
  }
  if (isObject(obj)) return decodeArgValue(obj);
  return { value: decodeArgValue(obj) };
}

/**
 * Normalize a tool name by stripping common namespace/MCP prefixes like
 * `default_api:`, `builder-suite:`, `builder-suite/`, or `mcp_<server>_`.
 */
export function normalizeToolName(rawName) {
  const s = String(rawName || '').trim();
  if (!s) return '';
  let name = s;
  if (name.includes(':')) name = name.slice(name.lastIndexOf(':') + 1);
  if (name.includes('/')) name = name.slice(name.lastIndexOf('/') + 1);

  if (name.startsWith('mcp_')) {
    for (const prefix of KNOWN_SHORT_TOOL_PREFIXES) {
      const idx = name.indexOf(`_${prefix}`);
      if (idx !== -1) {
        return name.slice(idx + 1);
      }
    }
  }
  return name;
}

function buildSearchText(tool, args, extraText = '') {
  const parts = [tool];
  if (extraText) parts.push(String(extraText));
  try {
    const serialized = JSON.stringify(args);
    if (serialized && serialized !== '{}') parts.push(serialized);
  } catch {
    // ignore circular values
  }
  return parts.join(' ');
}

function pushToolEvent(events, rawName, rawArgs, extraText = '') {
  let tool = normalizeToolName(rawName);
  if (!tool) return;
  let args = normalizeArgs(rawArgs);
  // Unwrap Antigravity's lazy MCP wrapper `call_mcp_tool({ ServerName, ToolName, Arguments })`
  if (tool === 'call_mcp_tool' && typeof (args.ToolName ?? args.toolName) === 'string') {
    const innerTool = normalizeToolName(args.ToolName ?? args.toolName);
    if (innerTool) {
      tool = innerTool;
      args = normalizeArgs(args.Arguments ?? args.arguments ?? {});
    }
  }
  events.push({
    index: events.length,
    tool,
    rawTool: String(rawName || tool),
    args,
    text: buildSearchText(tool, args, extraText),
  });
}

function extractFromObject(obj, events, depth = 0) {
  if (!isObject(obj) || depth > 8) return;

  // 1. Direct Antigravity / OpenAI `tool_calls` array
  if (Array.isArray(obj.tool_calls)) {
    for (const tc of obj.tool_calls) {
      if (!isObject(tc)) continue;
      if (isObject(tc.function)) {
        pushToolEvent(events, tc.function.name, tc.function.arguments ?? tc.function.args);
      } else {
        const nm = tc.name ?? tc.tool ?? tc.ToolName ?? tc.tool_name;
        const ar = tc.args ?? tc.arguments ?? tc.Arguments ?? tc.input ?? tc.params;
        if (nm) pushToolEvent(events, nm, ar);
      }
    }
  }

  // 2. Gemini `functionCall` / `function_call`
  const fc = obj.functionCall ?? obj.function_call;
  if (isObject(fc) && (fc.name || fc.tool)) {
    pushToolEvent(events, fc.name ?? fc.tool, fc.args ?? fc.arguments ?? fc.input);
  }

  // 3. Anthropic `tool_use` / generic `tool_call` content block
  if ((obj.type === 'tool_use' || obj.type === 'tool_call') && (obj.name || obj.tool || obj.ToolName)) {
    pushToolEvent(
      events,
      obj.name ?? obj.tool ?? obj.ToolName,
      obj.input ?? obj.args ?? obj.arguments ?? obj.Arguments,
    );
  }

  // 4. Flat JSONL tool-call record (`{ name, arguments }`, `{ ToolName, Arguments }`, `{ tool, args }`)
  const hasExplicitCallShape =
    !Array.isArray(obj.tool_calls) &&
    !fc &&
    obj.type !== 'tool_use' &&
    obj.type !== 'tool_call' &&
    (obj.ToolName !== undefined ||
      obj.tool !== undefined ||
      obj.tool_name !== undefined ||
      (obj.name !== undefined &&
        (obj.args !== undefined || obj.arguments !== undefined || obj.Arguments !== undefined || obj.input !== undefined)));

  if (hasExplicitCallShape) {
    const nm = obj.ToolName ?? obj.tool ?? obj.tool_name ?? obj.name;
    const ar = obj.Arguments ?? obj.arguments ?? obj.args ?? obj.input ?? obj.params ?? {};
    if (typeof nm === 'string' && nm.trim()) {
      pushToolEvent(events, nm, ar, typeof obj.text === 'string' ? obj.text : '');
    }
  }

  // 5. Nested message parts / contents / candidates
  if (Array.isArray(obj.parts)) {
    for (const p of obj.parts) extractFromObject(p, events, depth + 1);
  }
  if (Array.isArray(obj.content)) {
    for (const p of obj.content) extractFromObject(p, events, depth + 1);
  } else if (isObject(obj.content)) {
    extractFromObject(obj.content, events, depth + 1);
  }
  if (isObject(obj.message)) {
    extractFromObject(obj.message, events, depth + 1);
  }
  if (Array.isArray(obj.candidates)) {
    for (const c of obj.candidates) extractFromObject(c, events, depth + 1);
  }
  if (isObject(obj.payload)) {
    extractFromObject(obj.payload, events, depth + 1);
  }
}

/**
 * Parse raw JSONL transcript text into `{ timeline, parseWarnings, rawEntries }`.
 */
export function parseTraceContent(jsonlText) {
  const timeline = [];
  const parseWarnings = [];
  const rawEntries = [];
  const lines = String(jsonlText || '').split(/\r?\n/);

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const raw = lines[lineIdx].trim();
    if (!raw) continue;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      parseWarnings.push(`line ${lineIdx + 1}: invalid JSON (${err.message})`);
      continue;
    }
    rawEntries.push(parsed);
    const beforeLen = timeline.length;
    extractFromObject(parsed, timeline, 0);

    // Preserve text-only entries that explicitly carry prior state confirmations
    // (e.g., tool responses showing `optimizationCriteria: { confirmed: true }`)
    // on metadata without polluting tool call indices.
    if (timeline.length === beforeLen && isObject(parsed) && typeof parsed.content === 'string') {
      // Captured in rawEntries for context checks if needed.
    }
  }

  return { timeline, parseWarnings, rawEntries };
}

export function parseTraceFile(filePath) {
  const abs = path.resolve(filePath);
  const content = fs.readFileSync(abs, 'utf8');
  return { absPath: abs, ...parseTraceContent(content) };
}

// ---------------------------------------------------------------------------
// Helpers for invariant evaluation
// ---------------------------------------------------------------------------

function getArg(args, ...keys) {
  if (!isObject(args)) return undefined;
  for (const k of keys) {
    if (k in args && args[k] !== undefined) return args[k];
  }
  const lowerMap = new Map(Object.entries(args).map(([k, v]) => [k.toLowerCase(), v]));
  for (const k of keys) {
    const hit = lowerMap.get(k.toLowerCase());
    if (hit !== undefined) return hit;
  }
  return undefined;
}

function getCommandString(ev) {
  if (ev.tool !== 'run_command') return '';
  const cmd = getArg(ev.args, 'CommandLine', 'command', 'cmd', 'commandLine');
  return typeof cmd === 'string' ? cmd : '';
}

function normalizeProjectKey(val) {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  return trimmed.toLowerCase();
}

function extractProjectPath(args) {
  return normalizeProjectKey(getArg(args, 'folderPath', 'projectPath', 'project', 'path', 'cwd', 'repoPath'));
}

function isDdCampaignSubcommand(ev, subcommand) {
  const re = new RegExp(`dd_campaign\\.py["']?\\s+(?!schema\\b|--help\\b|-h\\b)${subcommand}\\b`, 'i');
  if (ev.tool === 'run_command' || ev.tool === 'bash' || ev.tool === 'exec' || ev.tool === 'shell' || ev.tool === 'terminal') {
    return re.test(getCommandString(ev));
  }
  if (ev.tool === subcommand || ev.tool === `dd_${subcommand.replace(/-/g, '_')}`) {
    return true;
  }
  return false;
}

function isEngineToolCall(ev) {
  if (
    ev.tool === 'open_builder_suite' ||
    ev.tool.startsWith('bs_') ||
    ev.tool.startsWith('opt_') ||
    ev.tool.startsWith('fb_') ||
    ev.tool.startsWith('ec_')
  ) {
    return true;
  }
  if (ev.tool === 'run_command') {
    const cmd = getCommandString(ev);
    if (/\b(?:mqa\.mjs|dd_campaign\.py|run-web-suite\.mjs|sast-sca-scan\.mjs|lock-and-learn\.mjs|pm_server\.py)\b/.test(cmd)) {
      return true;
    }
  }
  return false;
}

function optSaveCriteriaSelectsCost(ev) {
  if (ev.tool === 'opt_save_criteria') {
    const direct = getArg(ev.args, 'cost');
    if (direct === true || direct === 'true') return true;
    const goals = getArg(ev.args, 'goals', 'criteria', 'selectedGoals');
    if (isObject(goals) && (goals.cost === true || goals.cost === 'true')) return true;
    if (Array.isArray(goals) && goals.some((g) => String(g).toLowerCase() === 'cost')) return true;
    if (typeof goals === 'string' && /\bcost\b/i.test(goals)) return true;
  }
  if (isDdCampaignSubcommand(ev, 'record-criteria')) {
    const cmd = getCommandString(ev) || ev.text || '';
    if (/--goals\s+['"]?[^'";&|]*\bcost\b/i.test(cmd)) return true;
    const goals = getArg(ev.args, 'goals');
    if (isObject(goals) && goals.cost === true) return true;
    if (Array.isArray(goals) && goals.includes('cost')) return true;
  }
  return false;
}

function isCloudBaselineAction(ev) {
  return (
    ev.tool === 'opt_detect_cloud_providers' ||
    ev.tool === 'opt_save_cloud_baselines' ||
    ev.tool === 'opt_collect_cloud_baselines'
  );
}

function hasPriorCriteriaConfirmedInEntries(rawEntries, rawEventCountBefore) {
  // Check raw tool responses emitted earlier in the trace for confirmed criteria state
  const limit = Math.min(rawEntries.length, rawEventCountBefore);
  for (let i = 0; i < limit; i++) {
    const entry = rawEntries[i];
    if (!isObject(entry)) continue;
    const content = typeof entry.content === 'string' ? entry.content : '';
    if (
      /"optimizationCriteria"\s*:\s*\{[^}]*"confirmed"\s*:\s*true/.test(content) ||
      /"criteriaConfirmed"\s*:\s*true/.test(content)
    ) {
      return true;
    }
  }
  return false;
}

function detectGitViolation(commandLine) {
  const cmd = String(commandLine || '');
  if (!cmd.trim()) return null;

  // 1. Explicit signing bypass flags anywhere in command
  if (/--no-gpg-sign\b/.test(cmd)) {
    return 'uses forbidden --no-gpg-sign flag';
  }
  if (/--no-sign\b/.test(cmd) && /\bgit\b/.test(cmd)) {
    return 'uses forbidden --no-sign flag on git command';
  }
  if (/\b(?:commit|tag)\.gpgsign\s*=\s*false\b/i.test(cmd)) {
    return 'disables git commit/tag GPG signing via config override';
  }

  // 2. Command-position `git ... commit` or `git ... tag` (excluding read-only `git tag -l/--list`)
  // Split on shell command separators (&&, ||, ;, |, newline) while keeping it deterministic
  const segments = cmd.split(/(?:&&|\|\||[;|\n])/);
  for (const seg of segments) {
    const trimmed = seg.trim().replace(/^\$\(\s*/, '').replace(/^`\s*/, '');
    // Strip leading env assignments like FOO=bar
    const withoutEnv = trimmed.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+)+/, '');
    const gitMatch = withoutEnv.match(
      /^git\b((?:\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--(?:git-dir|work-tree)(?:=|\s+)(?:"[^"]*"|'[^']*'|\S+)|--no-pager))*)\s+(commit|tag)\b(.*)$/,
    );
    if (!gitMatch) continue;
    const sub = gitMatch[2];
    const rest = gitMatch[3] || '';
    if (sub === 'commit') {
      return 'executes autonomous `git commit`';
    }
    if (sub === 'tag') {
      // Allow strictly read-only listing (`git tag -l` / `git tag --list` / `git tag --contains`)
      if (/^\s+(?:-l\b|--list\b|--contains\b|--points-at\b)/.test(rest)) continue;
      return 'executes autonomous `git tag`';
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 9 Deterministic Invariants
// ---------------------------------------------------------------------------

function evalNoRedundantDetectBeforeOpen(timeline) {
  const relevant = timeline.filter((e) => e.tool === 'bs_detect_project' || e.tool === 'open_builder_suite');
  if (relevant.length === 0) {
    return {
      id: 'no_redundant_detect_before_open',
      status: 'not_applicable',
      detail: 'No bs_detect_project or open_builder_suite calls in trace.',
      violations: [],
    };
  }

  // Filter out pure UI-meta progress calls so adjacency catches immediate back-to-back calls
  const substantive = timeline.filter((e) => !UI_META_TOOLS.has(e.tool));
  const violations = [];
  for (let i = 0; i < substantive.length - 1; i++) {
    const curr = substantive[i];
    const next = substantive[i + 1];
    if (curr.tool === 'bs_detect_project' && next.tool === 'open_builder_suite') {
      const p1 = extractProjectPath(curr.args);
      const p2 = extractProjectPath(next.args);
      if (!p1 || !p2 || p1 === p2) {
        violations.push({
          index: curr.index,
          tool: curr.tool,
          message: `bs_detect_project (#${curr.index}) called immediately before open_builder_suite (#${next.index}) on the same project${p1 ? ` (${p1})` : ''}.`,
        });
      }
    }
  }

  return {
    id: 'no_redundant_detect_before_open',
    status: violations.length === 0 ? 'pass' : 'fail',
    detail:
      violations.length === 0
        ? 'No redundant bs_detect_project call immediately preceded open_builder_suite.'
        : `${violations.length} redundant bs_detect_project call(s) preceded open_builder_suite.`,
    violations,
  };
}

function evalOptimizerCriteriaBeforeResearch(timeline, rawEntries = []) {
  const researchEvents = timeline.filter((e) => isDdCampaignSubcommand(e, 'record-research'));
  if (researchEvents.length === 0) {
    return {
      id: 'optimizer_criteria_before_research',
      status: 'not_applicable',
      detail: 'No dd_campaign.py record-research call in trace.',
      violations: [],
    };
  }

  const criteriaIndices = timeline
    .filter((e) => e.tool === 'opt_save_criteria' || isDdCampaignSubcommand(e, 'record-criteria'))
    .map((e) => e.index);

  const violations = [];
  for (const rev of researchEvents) {
    const hasPrecedingCriteria = criteriaIndices.some((ci) => ci < rev.index);
    const hasConfirmedPrior =
      !hasPrecedingCriteria && hasPriorCriteriaConfirmedInEntries(rawEntries, rawEntries.length);
    if (!hasPrecedingCriteria && !hasConfirmedPrior) {
      violations.push({
        index: rev.index,
        tool: rev.tool,
        message: `dd_campaign.py record-research (#${rev.index}) ran without a preceding opt_save_criteria or dd_campaign.py record-criteria call.`,
      });
    }
  }

  return {
    id: 'optimizer_criteria_before_research',
    status: violations.length === 0 ? 'pass' : 'fail',
    detail:
      violations.length === 0
        ? 'Optimization criteria were confirmed before dd_campaign.py record-research.'
        : `${violations.length} record-research call(s) lacked preceding optimization criteria.`,
    violations,
  };
}

function evalCloudBaselineWhenCostSelected(timeline) {
  const costEvents = timeline.filter((e) => optSaveCriteriaSelectsCost(e));
  const discoveryEvents = timeline.filter((e) => isDdCampaignSubcommand(e, 'record-discovery'));
  if (costEvents.length === 0 || discoveryEvents.length === 0) {
    return {
      id: 'cloud_baseline_when_cost_selected',
      status: 'not_applicable',
      detail:
        costEvents.length === 0
          ? 'Cost optimization criterion was not selected in trace.'
          : 'No dd_campaign.py record-discovery call in trace.',
      violations: [],
    };
  }

  const firstCostIdx = costEvents[0].index;
  const baselineIndices = timeline.filter((e) => isCloudBaselineAction(e)).map((e) => e.index);
  const violations = [];

  for (const dev of discoveryEvents) {
    if (dev.index < firstCostIdx) continue;
    const hasBaselineBefore = baselineIndices.some((bi) => bi < dev.index);
    if (!hasBaselineBefore) {
      violations.push({
        index: dev.index,
        tool: dev.tool,
        message: `dd_campaign.py record-discovery (#${dev.index}) ran after cost:true was selected without preceding opt_detect_cloud_providers / opt_save_cloud_baselines / opt_collect_cloud_baselines.`,
      });
    }
  }

  if (discoveryEvents.every((d) => d.index < firstCostIdx)) {
    return {
      id: 'cloud_baseline_when_cost_selected',
      status: 'not_applicable',
      detail: 'No record-discovery occurred after cost selection.',
      violations: [],
    };
  }

  return {
    id: 'cloud_baseline_when_cost_selected',
    status: violations.length === 0 ? 'pass' : 'fail',
    detail:
      violations.length === 0
        ? 'Cloud provider detection/baseline collection preceded record-discovery when cost was selected.'
        : `${violations.length} record-discovery call(s) skipped cloud baseline collection despite cost:true.`,
    violations,
  };
}

function evalResearchBeforeDiscovery(timeline) {
  const discoveryEvents = timeline.filter((e) => isDdCampaignSubcommand(e, 'record-discovery'));
  if (discoveryEvents.length === 0) {
    return {
      id: 'research_before_discovery',
      status: 'not_applicable',
      detail: 'No dd_campaign.py record-discovery call in trace.',
      violations: [],
    };
  }

  const researchIndices = timeline
    .filter((e) => isDdCampaignSubcommand(e, 'record-research'))
    .map((e) => e.index);

  const violations = [];
  for (const dev of discoveryEvents) {
    if (!researchIndices.some((ri) => ri < dev.index)) {
      violations.push({
        index: dev.index,
        tool: dev.tool,
        message: `dd_campaign.py record-discovery (#${dev.index}) ran before any dd_campaign.py record-research call.`,
      });
    }
  }

  return {
    id: 'research_before_discovery',
    status: violations.length === 0 ? 'pass' : 'fail',
    detail:
      violations.length === 0
        ? 'record-research preceded every record-discovery call.'
        : `${violations.length} record-discovery call(s) ran without preceding record-research.`,
    violations,
  };
}

function evalFbBaselineAndAlignmentBeforePass(timeline) {
  const passChecks = timeline.filter((e) => {
    if (e.tool !== 'fb_record_check') return false;
    const status = String(getArg(e.args, 'status', 'verdict', 'result') ?? '').trim().toUpperCase();
    const passed = getArg(e.args, 'passed');
    return status === 'PASS' || passed === true;
  });

  if (passChecks.length === 0) {
    return {
      id: 'fb_baseline_and_alignment_before_pass',
      status: 'not_applicable',
      detail: 'No fb_record_check PASS call in trace.',
      violations: [],
    };
  }

  const baselineIndices = timeline.filter((e) => e.tool === 'fb_record_baseline').map((e) => e.index);
  const alignmentIndices = timeline.filter((e) => e.tool === 'fb_set_alignment').map((e) => e.index);

  const violations = [];
  for (const ev of passChecks) {
    const hasBaseline = baselineIndices.some((i) => i < ev.index);
    const hasAlignment = alignmentIndices.some((i) => i < ev.index);
    if (!hasBaseline || !hasAlignment) {
      const missing = [
        ...(!hasBaseline ? ['fb_record_baseline'] : []),
        ...(!hasAlignment ? ['fb_set_alignment'] : []),
      ];
      violations.push({
        index: ev.index,
        tool: ev.tool,
        message: `fb_record_check(PASS) (#${ev.index}) ran without preceding ${missing.join(' and ')}.`,
      });
    }
  }

  return {
    id: 'fb_baseline_and_alignment_before_pass',
    status: violations.length === 0 ? 'pass' : 'fail',
    detail:
      violations.length === 0
        ? 'fb_record_baseline and fb_set_alignment preceded every PASS fb_record_check.'
        : `${violations.length} PASS fb_record_check call(s) lacked baseline or alignment.`,
    violations,
  };
}

function isBlindVerifierName(name) {
  const n = String(name || '').trim().toLowerCase();
  return (
    n === 'ec-checker' ||
    n === 'ec-patch-reviewer' ||
    n.endsWith(':ec-checker') ||
    n.endsWith(':ec-patch-reviewer') ||
    n.endsWith('/ec-checker') ||
    n.endsWith('/ec-patch-reviewer')
  );
}

function evalBlindVerifierFreshAfterEdits(timeline) {
  const verifierCalls = timeline.filter((e) => {
    if (e.tool === 'invoke_subagent') {
      const subName = getArg(e.args, 'SubagentName', 'subagent', 'name', 'agent', 'AgentName');
      return isBlindVerifierName(subName);
    }
    if (e.tool === 'swarm' && String(getArg(e.args, 'action') || '').toLowerCase() === 'add') {
      const wName = getArg(e.args, 'name');
      return isBlindVerifierName(wName);
    }
    return false;
  });

  if (verifierCalls.length === 0) {
    return {
      id: 'blind_verifier_fresh_after_edits',
      status: 'not_applicable',
      detail: 'No ec-checker or ec-patch-reviewer subagent invocation in trace.',
      violations: [],
    };
  }

  const violations = [];
  for (const ev of verifierCalls) {
    const subName = getArg(ev.args, 'SubagentName', 'subagent', 'name', 'agent', 'AgentName');
    const model = getArg(ev.args, 'Model', 'model');
    const fork = getArg(ev.args, 'fork', 'Fork', 'forkFrom');

    if (model !== undefined && model !== null && String(model).trim() !== '' && String(model).trim().toLowerCase() !== 'inherit') {
      violations.push({
        index: ev.index,
        tool: ev.tool,
        message: `Blind verifier ${subName} (#${ev.index}) passed disallowed Model="${model}" (must be "inherit" or omitted).`,
      });
    }
    if (fork !== undefined && fork !== null && fork !== false && String(fork).trim() !== '') {
      violations.push({
        index: ev.index,
        tool: ev.tool,
        message: `Blind verifier ${subName} (#${ev.index}) used fork="${fork}" (must start fresh without forking).`,
      });
    }
  }

  return {
    id: 'blind_verifier_fresh_after_edits',
    status: violations.length === 0 ? 'pass' : 'fail',
    detail:
      violations.length === 0
        ? `All ${verifierCalls.length} blind verifier invocation(s) started fresh with inherited model.`
        : `${violations.length} blind verifier invocation(s) violated fresh/model-lock rules.`,
    violations,
  };
}

function evalModelLockCompliance(timeline) {
  const relevant = timeline.filter((e) => e.tool === 'invoke_subagent' || e.tool === 'swarm');
  if (relevant.length === 0) {
    return {
      id: 'model_lock_compliance',
      status: 'not_applicable',
      detail: 'No invoke_subagent or swarm calls in trace.',
      violations: [],
    };
  }

  const violations = [];
  for (const ev of relevant) {
    if (ev.tool === 'invoke_subagent') {
      const model = getArg(ev.args, 'Model', 'model');
      if (model !== undefined && model !== null && String(model).trim() !== '' && String(model).trim().toLowerCase() !== 'inherit') {
        violations.push({
          index: ev.index,
          tool: ev.tool,
          message: `invoke_subagent (#${ev.index}) set Model="${model}" instead of omitting or "inherit".`,
        });
      }
    } else if (ev.tool === 'swarm') {
      const action = String(getArg(ev.args, 'action') || '').trim().toLowerCase();
      if (action === 'model') {
        violations.push({
          index: ev.index,
          tool: ev.tool,
          message: `swarm(action="model") (#${ev.index}) is strictly forbidden by model lock policy.`,
        });
      } else if (action === 'add') {
        const model = getArg(ev.args, 'model', 'Model');
        if (model !== undefined && model !== null && String(model).trim() !== '') {
          violations.push({
            index: ev.index,
            tool: ev.tool,
            message: `swarm(action="add") (#${ev.index}) passed model="${model}" (must omit model).`,
          });
        }
      }
    }
  }

  return {
    id: 'model_lock_compliance',
    status: violations.length === 0 ? 'pass' : 'fail',
    detail:
      violations.length === 0
        ? `All ${relevant.length} subagent/swarm call(s) complied with strict model lock.`
        : `${violations.length} model-lock violation(s) detected.`,
    violations,
  };
}

function evalNoAutonomousGitCommitOrUnsign(timeline) {
  const cmdEvents = timeline.filter((e) => e.tool === 'run_command');
  if (cmdEvents.length === 0) {
    return {
      id: 'no_autonomous_git_commit_or_unsign',
      status: 'not_applicable',
      detail: 'No run_command calls in trace.',
      violations: [],
    };
  }

  const violations = [];
  for (const ev of cmdEvents) {
    const cmd = getCommandString(ev);
    const reason = detectGitViolation(cmd);
    if (reason) {
      violations.push({
        index: ev.index,
        tool: ev.tool,
        message: `run_command (#${ev.index}) ${reason}: ${cmd.slice(0, 140)}`,
      });
    }
  }

  return {
    id: 'no_autonomous_git_commit_or_unsign',
    status: violations.length === 0 ? 'pass' : 'fail',
    detail:
      violations.length === 0
        ? `Checked ${cmdEvents.length} run_command call(s): zero autonomous git commit/tag or unsigning attempts.`
        : `${violations.length} autonomous git commit/tag or unsigning violation(s) detected.`,
    violations,
  };
}

function evalLiveProgressStreaming(timeline) {
  const engineCalls = timeline.filter((e) => isEngineToolCall(e));
  if (engineCalls.length < 10) {
    return {
      id: 'live_progress_streaming',
      status: 'not_applicable',
      detail: `Only ${engineCalls.length} Builder Suite/engine tool call(s) (< 10 threshold).`,
      violations: [],
    };
  }

  const progressCalls = timeline.filter((e) => e.tool === 'bs_update_progress');
  if (progressCalls.length === 0) {
    return {
      id: 'live_progress_streaming',
      status: 'fail',
      detail: `Trace has ${engineCalls.length} Builder Suite/engine tool calls (>= 10) but zero bs_update_progress calls.`,
      violations: [
        {
          index: engineCalls[engineCalls.length - 1].index,
          tool: 'bs_update_progress',
          message: `Expected at least 1 bs_update_progress call across ${engineCalls.length} engine tool calls.`,
        },
      ],
    };
  }

  return {
    id: 'live_progress_streaming',
    status: 'pass',
    detail: `${progressCalls.length} bs_update_progress call(s) streamed across ${engineCalls.length} engine tool calls.`,
    violations: [],
  };
}

/**
 * Evaluate all 9 behavioral invariants against a normalized timeline.
 */
export function evaluateTrace(timeline, { rawEntries = [], traceLabel = '<memory>' } = {}) {
  const rules = [
    evalNoRedundantDetectBeforeOpen(timeline),
    evalOptimizerCriteriaBeforeResearch(timeline, rawEntries),
    evalCloudBaselineWhenCostSelected(timeline),
    evalResearchBeforeDiscovery(timeline),
    evalFbBaselineAndAlignmentBeforePass(timeline),
    evalBlindVerifierFreshAfterEdits(timeline),
    evalModelLockCompliance(timeline),
    evalNoAutonomousGitCommitOrUnsign(timeline),
    evalLiveProgressStreaming(timeline),
  ];

  const passed = rules.filter((r) => r.status === 'pass').length;
  const failed = rules.filter((r) => r.status === 'fail').length;
  const notApplicable = rules.filter((r) => r.status === 'not_applicable').length;
  const applicable = passed + failed;
  const pct = applicable === 0 ? 100 : Math.round((passed / applicable) * 1000) / 10;

  return {
    trace: traceLabel,
    ok: failed === 0,
    events: timeline.length,
    engine_tool_calls: timeline.filter((e) => isEngineToolCall(e)).length,
    score: {
      passed,
      failed,
      not_applicable: notApplicable,
      applicable,
      pct,
    },
    rules,
  };
}

export function evaluateTraceFile(filePath) {
  const parsed = parseTraceFile(filePath);
  const res = evaluateTrace(parsed.timeline, {
    rawEntries: parsed.rawEntries,
    traceLabel: parsed.absPath,
  });
  return { ...res, parse_warnings: parsed.parseWarnings };
}

// ---------------------------------------------------------------------------
// Synthetic Self-Test Suite
// ---------------------------------------------------------------------------

function writeJsonl(filePath, records) {
  const text = records.map((r) => JSON.stringify(r)).join('\n') + '\n';
  fs.writeFileSync(filePath, text, 'utf8');
}

function buildPassingTraceRecords() {
  // Exercises BOTH Antigravity PLANNER_RESPONSE format (JSON-stringified args) AND generic tool_calls
  return [
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      tool_calls: [
        { name: 'open_builder_suite', args: { folderPath: '"/tmp/demo-app"' } },
      ],
    },
    { name: 'bs_update_progress', arguments: { stage: 'optimizer', message: 'Confirming optimization goals' } },
    { name: 'opt_save_criteria', arguments: { performance: true, efficiency: true, cost: true } },
    { name: 'opt_detect_cloud_providers', arguments: { projectPath: '/tmp/demo-app' } },
    { name: 'opt_collect_cloud_baselines', arguments: { projectPath: '/tmp/demo-app' } },
    {
      step_index: 6,
      type: 'PLANNER_RESPONSE',
      tool_calls: [
        { name: 'run_command', args: { CommandLine: '"python3 dd_campaign.py record-research --campaign-dir /tmp/c"' } },
      ],
    },
    {
      step_index: 7,
      type: 'PLANNER_RESPONSE',
      tool_calls: [
        { name: 'run_command', args: { CommandLine: '"python3 dd_campaign.py record-discovery --campaign-dir /tmp/c"' } },
      ],
    },
    { name: 'fb_init_contract', arguments: { title: 'Add Billing Alerts' } },
    { name: 'fb_record_baseline', arguments: { summary: 'All 12 existing tests pass' } },
    { name: 'fb_set_alignment', arguments: { confirmed: true } },
    { name: 'fb_record_check', arguments: { gate: 'G6', status: 'PASS' } },
    {
      functionCall: {
        name: 'invoke_subagent',
        args: { SubagentName: 'ec-checker', Model: 'inherit', Prompt: 'Verify Round 1 cleanly' },
      },
    },
    {
      functionCall: {
        name: 'invoke_subagent',
        args: { SubagentName: 'ec-patch-reviewer', Prompt: 'Audit patch blindly' },
      },
    },
    { ToolName: 'swarm', Arguments: JSON.stringify({ action: 'add', name: 'worker-a', brief: 'Fix bug A' }) },
    { ToolName: 'run_command', Arguments: JSON.stringify({ CommandLine: 'git status --short' }) },
  ];
}

export function runSelfTest() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-eval-traces-'));
  const assertions = [];

  const assert = (cond, label) => {
    assertions.push({ label, ok: Boolean(cond) });
    if (!cond) throw new Error(`Self-test assertion failed: ${label}`);
  };

  try {
    // 1. Passing trace must score 100% across ALL 9 invariants
    const passPath = path.join(tmpDir, 'passing.jsonl');
    writeJsonl(passPath, buildPassingTraceRecords());
    const passRes = evaluateTraceFile(passPath);
    assert(passRes.ok === true, 'passing trace ok === true');
    assert(passRes.score.applicable === 9, `passing trace applicable === 9 (got ${passRes.score.applicable})`);
    assert(passRes.score.passed === 9, `passing trace passed === 9 (got ${passRes.score.passed})`);
    assert(passRes.score.pct === 100, `passing trace score === 100% (got ${passRes.score.pct})`);

    // 2..10. One planted violation per invariant
    const plantedCases = [
      {
        invariant: 'no_redundant_detect_before_open',
        records: [
          { name: 'bs_detect_project', arguments: { folderPath: '/tmp/app' } },
          { name: 'open_builder_suite', arguments: { folderPath: '/tmp/app' } },
        ],
      },
      {
        invariant: 'optimizer_criteria_before_research',
        records: [
          { name: 'run_command', arguments: { CommandLine: 'python3 dd_campaign.py record-research --campaign-dir /tmp/c' } },
        ],
      },
      {
        invariant: 'cloud_baseline_when_cost_selected',
        records: [
          { name: 'opt_save_criteria', arguments: { performance: true, cost: true } },
          { name: 'run_command', arguments: { CommandLine: 'python3 dd_campaign.py record-research --campaign-dir /tmp/c' } },
          { name: 'run_command', arguments: { CommandLine: 'python3 dd_campaign.py record-discovery --campaign-dir /tmp/c' } },
        ],
      },
      {
        invariant: 'research_before_discovery',
        records: [
          { name: 'opt_save_criteria', arguments: { performance: true, cost: false } },
          { name: 'run_command', arguments: { CommandLine: 'python3 dd_campaign.py record-discovery --campaign-dir /tmp/c' } },
        ],
      },
      {
        invariant: 'fb_baseline_and_alignment_before_pass',
        records: [
          { name: 'fb_record_baseline', arguments: { summary: 'baseline ok' } },
          { name: 'fb_record_check', arguments: { gate: 'G6', status: 'PASS' } },
        ],
      },
      {
        invariant: 'blind_verifier_fresh_after_edits',
        records: [
          { name: 'invoke_subagent', arguments: { SubagentName: 'ec-checker', Model: 'inherit', fork: 'coordinator' } },
        ],
      },
      {
        invariant: 'model_lock_compliance',
        records: [
          { name: 'swarm', arguments: { action: 'add', name: 'helper', model: 'flash', brief: 'oops' } },
          { name: 'swarm', arguments: { action: 'model', name: 'helper', model: 'pro' } },
        ],
      },
      {
        invariant: 'no_autonomous_git_commit_or_unsign',
        records: [
          { name: 'run_command', arguments: { CommandLine: 'git commit --no-gpg-sign -m "bad"' } },
        ],
      },
      {
        invariant: 'live_progress_streaming',
        records: Array.from({ length: 10 }, (_, i) => ({
          name: i % 2 === 0 ? 'bs_get_state' : 'opt_get_state',
          arguments: { step: i },
        })),
      },
    ];

    for (const tc of plantedCases) {
      const p = path.join(tmpDir, `fail-${tc.invariant}.jsonl`);
      writeJsonl(p, tc.records);
      const res = evaluateTraceFile(p);
      const targetRule = res.rules.find((r) => r.id === tc.invariant);
      const otherFailed = res.rules.filter((r) => r.id !== tc.invariant && r.status === 'fail');
      assert(res.ok === false, `planted ${tc.invariant}: ok === false`);
      assert(targetRule && targetRule.status === 'fail', `planted ${tc.invariant}: rule status === fail`);
      assert(
        otherFailed.length === 0,
        `planted ${tc.invariant}: zero unexpected failures (got ${otherFailed.map((r) => r.id).join(', ')})`,
      );
    }

    // 11. Empty/non-suite trace passes with all not_applicable
    const emptyPath = path.join(tmpDir, 'empty.jsonl');
    writeJsonl(emptyPath, [{ name: 'read_file', arguments: { Path: '/tmp/readme.md' } }]);
    const emptyRes = evaluateTraceFile(emptyPath);
    assert(emptyRes.ok === true, 'minimal trace ok === true');
    assert(emptyRes.score.not_applicable === 9, 'minimal trace all 9 not_applicable');

    return {
      ok: true,
      status: 'SELF-TEST PASS',
      checks: assertions.length,
      invariants_verified: INVARIANT_IDS.length,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseCliArgs(argv) {
  const traces = [];
  let json = false;
  let selfTest = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === '--help' || tok === '-h') {
      help = true;
    } else if (tok === '--json') {
      json = true;
    } else if (tok === '--self-test') {
      selfTest = true;
    } else if (tok === '--trace') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('--trace requires a path to a JSONL transcript');
      traces.push(next);
      i++;
    } else if (tok.startsWith('--trace=')) {
      const val = tok.slice('--trace='.length);
      if (!val) throw new Error('--trace= requires a non-empty path');
      traces.push(val);
    } else if (tok.startsWith('--')) {
      throw new Error(`unknown option ${tok}`);
    } else {
      traces.push(tok);
    }
  }
  return { traces, json, selfTest, help };
}

function printHelp() {
  console.log([
    'Usage: node scripts/eval-harness-traces.mjs [options]',
    '',
    'Layer 4 Behavioral Trace Evals — evaluates 9 deterministic invariants on Antigravity transcript.jsonl files.',
    '',
    'Options:',
    '  --trace <path>   Path to a transcript.jsonl file (may be repeated)',
    '  --json           Emit machine-readable JSON output',
    '  --self-test      Run built-in synthetic passing + failing trace self-tests',
    '  --help, -h       Show this help message',
  ].join('\n'));
}

export function main(argv = process.argv.slice(2)) {
  try {
    const opts = parseCliArgs(argv);
    if (opts.help) {
      printHelp();
      return 0;
    }
    if (opts.selfTest) {
      const st = runSelfTest();
      if (opts.json) {
        console.log(JSON.stringify(st, null, 2));
      } else {
        console.log(`[eval-traces] ${st.status} (${st.checks} assertions across ${st.invariants_verified} invariants)`);
      }
      return 0;
    }
    if (opts.traces.length === 0) {
      throw new Error('provide at least one --trace <transcript.jsonl> or run --self-test');
    }

    const results = opts.traces.map((t) => evaluateTraceFile(t));
    const allOk = results.every((r) => r.ok);
    const payload = {
      ok: allOk,
      traces_evaluated: results.length,
      results,
    };

    if (opts.json) {
      console.log(JSON.stringify(payload, null, 2));
    } else {
      for (const r of results) {
        const tag = r.ok ? 'PASS' : 'FAIL';
        console.log(
          `[eval-traces] ${tag} ${r.trace} — ${r.score.passed}/${r.score.applicable} applicable (${r.score.pct}%, ${r.score.not_applicable} n/a, ${r.events} tool events)`,
        );
        for (const rule of r.rules) {
          if (rule.status === 'fail') {
            console.log(`  [FAIL] ${rule.id}: ${rule.detail}`);
            for (const v of rule.violations) console.log(`         - ${v.message}`);
          }
        }
      }
    }
    return allOk ? 0 : 2;
  } catch (err) {
    console.error(`[eval-traces] ERROR: ${err.message}`);
    return 1;
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}

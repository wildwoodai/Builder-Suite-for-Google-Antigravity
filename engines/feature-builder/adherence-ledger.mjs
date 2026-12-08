#!/usr/bin/env node
/**
 * adherence-ledger.mjs
 * Zero-dependency Project-Manager benchmark ledger and 6-gate evaluator
 * for Builder Suite → 1. Feature Builder (Web, Desktop, Mobile, Backend/CLI).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const VALID_REQ_STATUS = new Set(['PASS', 'FAIL', 'PARTIAL']);
export const VALID_WORKFLOW_STATUS = new Set([
  'PENDING',
  'IN_PROGRESS',
  'IN_REVIEW',
  'PASS',
  'FAIL',
  'PARTIAL',
]);
export const VALID_UPDATE_STATUS = new Set(['PENDING', 'IN_PROGRESS', 'IN_REVIEW']);
export const VALID_PRIORITY = new Set(['critical', 'high', 'medium', 'low']);
export const VALID_ALIGN_STATUS = new Set(['clear', 'pending-user', 'approved']);
export const VALID_REG_KIND = new Set(['ui-drift', 'feature']);
export const VALID_REG_STATUS = new Set(['PASS', 'FAIL']);
export const VALID_NOTE_AUTHOR = new Set(['agent', 'user', 'pm']);

const ALLOWED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

const SOURCE_FILE_EXT_PATTERN =
  '[a-z0-9_./-]+\\.(?:[cm]?[jt]sx?|css|scss|less|sass|xaml|swift|py|rb|go|rs|java|kt|c|h|cpp|hpp|cs|php|vue|svelte|sql|ya?ml|toml|md)';

// Layer 1a: Hard disqualifiers — explicit non-runtime admissions, static-proof claims,
// or speculative hand-waving. Always rejected for PASS even if screenshots are attached.
const HARD_STATIC_DISQUALIFIERS = [
  /\bwithout\s+(?:actually\s+)?(?:running|launching|starting|opening|executing|testing|rendering|capturing|checking\s+live|live\s+(?:testing|verification|inspection|run|execution))\b/i,
  /\b(?:did\s+not|didn'?t|have\s+not|haven'?t|never|unable\s+to|could\s+not|couldn'?t|cannot|can'?t)\s+(?:actually\s+)?(?:run|launch|start|open|execute|render|capture|test\s+live|verify\s+live|inspect\s+live)\b/i,
  /\b(?:not\s+(?:actually\s+)?(?:run|tested|verified|executed|launched|opened)\s+(?:live|at\s+runtime|in\s+(?:a\s+)?browser|on\s+(?:a\s+)?device)|untested\s+(?:live|at\s+runtime)|no\s+(?:live|runtime)\s+(?:run|test|testing|check|verification|execution))\b/i,
  /\b(?:skipped|bypassed|omitted)\s+(?:the\s+)?(?:live|runtime|manual|visual|browser|e2e|end[- ]to[- ]end)\s+(?:test|tests|testing|check|checks|verification|run|inspection)\b/i,
  /\b(?:by\s+(?:code\s+)?inspection\s+only|code[- ]only|static(?:ally)?\s+(?:only|verified|checked|confirmed)|dry[- ]run\s+only)\b/i,
  /\b(?:code|source(?:\s+code)?|static|diff|git\s+diff|pr|pull\s+request|file|implementation|css|xaml|html)\s+(?:inspection|review|reading|analysis|walkthrough)\s+(?:confirms?|proves?|shows?|verifies?|indicates?|demonstrates?)\b/i,
  /\b(?:the\s+code|source\s+code|the\s+source|codebase|git\s+diff|the\s+diff)\s+(?:confirms?|proves?|shows?|indicates?|demonstrates?)\b/i,
  /\b(?:verified|confirmed|checked|validated|proved|proven)\s+(?:manually\s+|thoroughly\s+|carefully\s+|directly\s+)?(?:by|via|through|from)\s+(?:reading|inspecting|reviewing|checking|looking\s+(?:at|through|over)|tracing|walking\s+through|grepping|grep|searching|static\s+analysis|code\s+inspection|code\s+review|source\s+review|diff\s+review|git\s+diff)\b/i,
  /\b(?:verified|confirmed|checked)\s+in\s+(?:the\s+)?(?:code|source(?:\s+code)?|css|scss|html|xaml|diff|git\s+diff|file|implementation|stylesheet)\b/i,
  /\b(?:should\s+(?:work|fix|pass|be\s+fixed|resolve|run\s+cleanly)|probably\s+(?:works?|fixed|fine)|presumably\s+(?:works?|fixed|fine)|in\s+theory|theoretically|assume[ds]?\s+(?:it\s+)?works?)\b/i,
];

// Layer 1b: Purely vague/filler claims with no concrete technical runtime observation.
const VAGUE_FILLER_PATTERNS = [
  /^(?:(?:i\s+)?(?:think|believe|confirmed|verified|checked|tested)\s+(?:that\s+)?)?(?:everything|it|this|the\s+(?:fix|change|changes|feature|app|ui|code|implementation|patch|update)|all\s+(?:requirements?|checks?|items?|changes?))?\s*(?:is|are|seems?|appears?|looks?)?\s*(?:good|fine|great|correct|accurate|right|solid|clean|complete|completed|done|fixed|implemented|resolved|working|works|passed|passing|verified|confirmed|ready|lgtm)(?:\s+(?:to\s+me|now|overall|as\s+expected|properly|cleanly|correctly|great|fine|to\s+ship|with\s+(?:no|zero)\s+(?:issues?|problems?|errors?|regressions?)|and\s+(?:verified|confirmed|tested|working|works|looks?\s+(?:good|fine|correct|great)|ready|done|fixed|complete|no\s+issues?|no\s+regressions?)))*$/i,
  /^(?:tested|checked|verified|confirmed|done|fixed|implemented|completed)(?:\s+(?:locally|it|this|everything|all\s+checks))?(?:\s+and\s+(?:works?|working|looks?\s+(?:good|fine|great|correct)|verified|confirmed|passed|ready|done|fixed|no\s+issues?|no\s+regressions?))*(?:\s+(?:now|fine|great|cleanly|properly|as\s+expected|with\s+(?:no|zero)\s+(?:issues?|problems?|errors?|regressions?)))*$/i,
  /^(?:(?:confirmed|verified)\s+)?(?:no|zero)\s+(?:issues?|problems?|bugs?|regressions?)(?:\s+(?:found|detected|observed|seen|remaining))?$/i,
  /^(?:all\s+)?(?:the\s+)?tests?\s+(?:pass|passed|passing|are\s+passing|green|ok|succeeded)(?:\s+(?:cleanly|100%|with\s+(?:0|zero|no)\s+(?:errors?|failures?)))?$/i,
];

// Layer 1c: Clause-level static/code/diff/lint/typecheck/build/edit/unit-test/mock detectors.
const STATIC_CODE_READING_RX = new RegExp(
  [
    `\\b(?:read|reading|re-?read|checked|checking|inspected|inspecting|reviewed|reviewing|examined|examining|looked\\s+(?:at|through|over)|traced|tracing|walked\\s+through|audited|auditing|scanned|scanning|grepped|grep|ripgrep|rg|searched|opened|viewed|verified)\\s+(?:the\\s+|through\\s+(?:the\\s+)?|into\\s+(?:the\\s+)?)?(?:source\\s+code|codebase|code\\s+path|code|source|file|files|diff|git\\s+diff|git\\s+status|pr|pull\\s+request|patch|commit|implementation|component|handler|function|method|class|module|logic|markup|template|stylesheet|styles?|xaml|css|scss|html|jsx|tsx|readme|config|lines?\\s+\\d+|${SOURCE_FILE_EXT_PATTERN})\\b`,
    '\\b(?:code|source(?:\\s+code)?|diff|git\\s+diff|pr|pull\\s+request|file)\\s+(?:inspection|review|reading|audit|walkthrough)\\b',
    '\\b(?:git\\s+diff|git\\s+show|git\\s+log|git\\s+status)\\b',
    `\\b(?:in|from|per|according\\s+to)\\s+(?:the\\s+)?(?:code|source(?:\\s+code)?|css|scss|xaml|diff|git\\s+diff|stylesheet|${SOURCE_FILE_EXT_PATTERN})\\b`,
    `\\b(?:the\\s+)?(?:css|scss|xaml|source(?:\\s+code)?|code|implementation|stylesheet|git\\s+diff|diff|${SOURCE_FILE_EXT_PATTERN})(?:\\s+in\\s+\\S+)?\\s+(?:now\\s+)?(?:sets?|has|contains?|returns?|calls?|clears?|resets?|handles?|validates?|enforces?|defines?|specifies?|implements?|uses?|matches?|looks?)\\b`,
  ].join('|'),
  'i'
);

const CLI_SCRIPT_EXEC_RX =
  /\b(?:ran|run|running|executed|executing|invoked|invoking|started|starting|launched|launching)\s+(?:(?:node|python3?|bash|sh|zsh|deno|bun|ruby|php)\s+(?!-(?:c|-check|-test|n|l|m\s+(?:py_compile|unittest|pytest))\b))?(?:\.\/|\S+\/)?(?!test_)[a-z0-9_.-]+(?<!\.(?:test|spec)|_(?:test|spec))\.(?:[cm]?js|ts|py|sh|rb|php)\b/i;

const STATIC_LINT_TYPECHECK_RX =
  /\b(?:tsc(?:\s+--noemit)?|typescript(?:\s+compiler|\s+types?)?|type[- ]?check(?:er|ing|ed)?|eslint|prettier|biome|stylelint|oxlint|tslint|mypy|pyright|ruff|flake8|pylint|black|isort|clippy|rustfmt|swiftlint|go\s+vet|static\s+analysis|static\s+checks?|syntax\s+check|syntax\s+errors?|node\s+(?:-c|--check)|python3?\s+-m\s+py_compile|py_compile|ruby\s+-c|php\s+-l|(?:ba|z)?sh\s+-n|lint(?:er|ing|ed)?)\b/i;

const STATIC_BUILD_RX =
  /\b(?:(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?(?:build|compile|bundle)|(?:swift|cargo|go|dotnet|gradle(?:w)?|mvn)\s+(?:build|compile|assemble|package|check)|xcodebuild|rustc|swiftc|webpack|vite\s+build|esbuild|rollup|parcel|turbopack|swc|babel|make|cmake|(?:build|rebuild|compile|compilation|bundl(?:e|er|ing)|transpil(?:e|ation))\s+(?:passed|succeeded|clean(?:ly)?|green|ok|okay|completed|finished|built|exited|returned|output|with\s+(?:0|zero|no))|(?:clean|green|successful|zero[- ](?:error|warning)|production)\s+(?:build|compile|compilation|bundle)|(?:compiled|built|rebuilt|bundled|transpiled)\s+(?:cleanly|successfully|with\s+(?:0|zero|no)|without\s+(?:any\s+)?(?:errors?|warnings?)|in\s+xcode|the\s+(?:app|bundle|package|project))|^\s*(?:re)?(?:built|compiled|bundled)\b)/i;

const STATIC_UNIT_MOCK_RX =
  /(?:\b(?:unit\s+tests?|unit[- ]test(?:ed|ing)?|mock\s+tests?|snapshot\s+tests?|shallow\s+render(?:ing)?|(?:npm|yarn|pnpm|bun|deno)\s+(?:run\s+)?test(?![:\w-])|(?:go|cargo|dotnet|swift|mvn(?:w)?|gradle(?:w)?)\s+test(?![:\w-])|cargo\s+nextest(?![:\w-])|node\s+(?:--[a-z0-9=-]+\s+)?--test(?![:\w-])|jest|vitest|mocha|jasmine|ava|pytest|unittest|rspec|phpunit|junit|xctest)\b|(?<!\bno\s)(?<!\bwithout\s)(?<!\bzero\s)\b(?:mocked|stubbed|faked|with\s+(?:a\s+)?mocks?|using\s+(?:a\s+)?mocks?|jsdom\s+mocks?|mock\s+(?:server|api|dom|response|responses|fetch|client|data|db|database))\b)/i;

const E2E_BROWSER_RUNNER_RX =
  /\b(?:e2e|end[- ]to[- ]end|playwright|puppeteer|cypress|selenium|headless\s+(?:chrome|chromium)|live\s+browser)\b/i;

const STATIC_EDIT_ONLY_RX = new RegExp(
  `\\b(?:updated|edited|changed|modified|added|removed|deleted|refactored|rewrote|patched|fixed|implemented|wired(?:\\s+up)?|switched|adjusted|applied|saved|committed)\\s+(?:the\\s+)?(?:code|source|file|files|xaml|css|scss|html|jsx|tsx|style|styles|stylesheet|rule|rules|token|tokens|component|layout|handler|function|method|logic|prop|props|state|class|hook|variable|import|patch|fix|bug|check|guard|validator|feature|change|changes|update|refactor|${SOURCE_FILE_EXT_PATTERN})\\b`,
  'i'
);

// Layer 2: Positive live runtime execution, interactive actions, and live visual comparison signals.
// Bare words like "screenshot" or "*.png" filenames in prose are NEVER sufficient on their own;
// screenshot proof only counts when verified on-disk image files are attached via options.screenshots
// (and even then, never clears static code-reading/unit-test/lint taint without live execution).
const STRONG_LIVE_SIGNAL_RX = new RegExp(
  [
    '\\b(?:launched|booted|spun\\s+up|started|restarted|reloaded|refreshed)\\s+(?:the\\s+|a\\s+)?(?:fresh\\s+|live\\s+|local\\s+|dev\\s+|preview\\s+|built\\s+|actual\\s+|real\\s+)?(?:app|application|site|website|web\\s+app|page|tab|browser|window|server|backend|api|service|daemon|cli|binary|mcp|process|simulator|emulator|desktop\\s+app|macos\\s+app|ios\\s+app|android\\s+app|electron|https?:\\/\\/|localhost)\\b',
    '\\b(?:ran|executed|invoked|exercised)\\s+(?:the\\s+|a\\s+)?(?:fresh\\s+|live\\s+|actual\\s+|real\\s+|built\\s+)?(?:app|application|site|website|binary|cli|server|endpoint|api|mcp|workflow|flow|feature|button|buttons|toolbar|search|scrub|drawer|modal|sheet|dialog|menu|shortcut|shortcuts|tab|tabs|ui|e2e|playwright|puppeteer|cypress|browser)\\b',
    '\\b(?:opened|navigated\\s+to|visited|loaded|browsed\\s+to)\\s+(?:https?:\\/\\/|localhost[:/]|127\\.0\\.0\\.1|(?:the\\s+)?(?:live\\s+|running\\s+)?(?:app|application|site|website|page|tab|browser|window|dashboard|drawer|modal|sheet|dialog|popover|menu|panel|view|screen|route|url|chrome|chromium|safari|firefox|edge))\\b',
    '\\b(?:headless\\s+)?(?:chrome|chromium|firefox|safari|webkit|playwright|puppeteer|cypress|selenium|ios\\s+simulator|xcode\\s+simulator|android\\s+emulator|real\\s+device|live\\s+browser|live\\s+app|running\\s+app|live\\s+window|live\\s+server|live\\s+endpoint|live\\s+dom|live\\s+ui|live\\s+session|live\\s+mcp|mcp\\s+stdio|json-rpc)\\b',
    '\\binspected\\s+(?:the\\s+)?live\\b',
    '\\btested\\s+(?:live|interactively|(?:on|in)\\s+(?:the\\s+)?(?:running|live|chrome|chromium|firefox|safari|edge|browser|app|device|simulator|emulator))\\b',
    '\\bverified\\s+(?:on|in)\\s+(?:the\\s+)?(?:running|live|chrome|chromium|firefox|safari|edge|browser|app|device|simulator|emulator)\\b',
    '\\b(?:on|in)\\s+(?:the\\s+)?(?:running|live)\\s+(?:app|application|site|website|browser|window|server|instance|build|page|ui|device|simulator)\\b',
    '\\bexercised\\b[\\s\\S]{0,60}\\b(?:live|interactively|in\\s+browser|on\\s+(?:running|live)|buttons?|toolbar|keyboard|shortcut|scrub|search|drawer|modal|tab|tabs|menu|form|input|flow)\\b',
    '(?<!\\bwhen\\s)(?<!\\bif\\s)(?<!\\bonce\\s)(?<!\\bbeing\\s)(?<!\\bis\\s)(?<!\\bare\\s)\\b(?:clicked|double[- ]clicked|right[- ]clicked|tapped|pressed|typed|hovered|dragged|scrubbed|scrolled|swiped|resized|maximized|minimized|toggled|submitted|dismissed)\\b',
    '\\b(?:curl(?:ed)?|httpie|wget|sent\\s+(?:a\\s+)?(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\\b|made\\s+(?:a\\s+)?(?:live\\s+)?(?:HTTP|API|RPC|MCP|GET|POST|PUT|PATCH|DELETE)\\s+request|queried\\s+(?:the\\s+)?(?:live\\s+)?(?:api|endpoint|server|database|db|graphql|mcp)|hit\\s+(?:the\\s+)?(?:live\\s+)?(?:endpoint|api|route|url))\\b',
    '\\b(?:server|api|endpoint|backend|service|daemon|cli|process)\\s+(?:returned|responded(?:\\s+with)?|served|rendered|printed|emitted|logged|outputted)\\b',
  ].join('|'),
  'i'
);

const LIVE_VISUAL_COMPARISON_RX =
  /\b(?:captured|took|recorded|diffed|compared)\b[\s\S]{0,60}\b(?:before\s+vs\.?\s+after|side[- ]by[- ]side|live\s+(?:before|after|screenshot|screenshots|png|header|page|app|window|view|frame|frames|capture|video|recording)|frame|frames|video|recording)\b/i;

const SUPPORTING_LIVE_SIGNAL_RX = new RegExp(
  [
    '\\b(?:rendered|painted|displayed|measured|observed|monitored)\\b',
    '\\b(?:exited\\s+(?:with\\s+(?:code\\s+)?)?\\d+|exit\\s+code\\s+\\d+|stdout|stderr)\\b',
    '\\b(?:http\\s+[1-5]\\d{2}|status\\s+(?:code\\s+)?[1-5]\\d{2}|returned\\s+[1-5]\\d{2})\\b',
    '\\b(?:computed\\s+(?:style|styles|height|width|padding|margin|color|contrast|layout|box|font)|bounding\\s+(?:box|rect)|getBoundingClientRect|scrollWidth|rendered\\s+dom|dom\\s+(?:node|element|tree|rect|height|width))\\b',
    '\\b(?:console\\s+errors?|page\\s+errors?|runtime\\s+errors?|layout\\s+drift|viewport|\\d+(?:\\.\\d+)?\\s*fps)\\b',
  ].join('|'),
  'i'
);

function hasValidImageMagic(header, bytesRead) {
  // PNG: 89 50 4E 47
  if (
    bytesRead >= 4 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47
  ) {
    return true;
  }
  // JPEG: FF D8 FF
  if (bytesRead >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return true;
  }
  // WebP: 52 49 46 46 ("RIFF") + 57 45 42 50 ("WEBP") at offset 8
  if (
    bytesRead >= 12 &&
    header[0] === 0x52 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x46 &&
    header[8] === 0x57 &&
    header[9] === 0x45 &&
    header[10] === 0x42 &&
    header[11] === 0x50
  ) {
    return true;
  }
  // GIF: 47 49 46 38 ("GIF8")
  if (
    bytesRead >= 4 &&
    header[0] === 0x47 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x38
  ) {
    return true;
  }
  return false;
}

function isVagueFillerOnly(text) {
  const cleaned = text.replace(/[.!?,;:—–-]+$/g, '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return true;
  return VAGUE_FILLER_PATTERNS.some((rx) => rx.test(cleaned));
}

function splitEvidenceClauses(text) {
  return text
    .split(
      /(?:\r?\n|;+|(?<!\b(?:vs|e\.g|i\.e|etc|no|approx|fig))\.(?=\s+)|[!?]+(?=\s+)|,\s+(?:and\s+)?then\s+|\s+and\s+then\s+)/i
    )
    .map((s) => s.trim())
    .filter(Boolean);
}

export function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        const key = token.slice(2, eqIdx);
        args[key] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          args[key] = next;
          i++;
        } else {
          args[key] = true;
        }
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

export function splitCsv(val) {
  if (!val) return [];
  if (Array.isArray(val)) {
    return val.map((s) => String(s).trim()).filter(Boolean);
  }
  if (typeof val !== 'string') return [];
  return val
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function nowIso() {
  return new Date().toISOString();
}

function die(msg, code = 1) {
  console.error(`ERROR: ${msg}`);
  process.exit(code);
}

function fail(msg) {
  const err = new Error(msg);
  err.isLedgerError = true;
  throw err;
}

function deriveTitleFromQuote(quote) {
  const clean = String(quote || '')
    .replace(/\s+/g, ' ')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .trim();
  if (clean.length <= 68) return clean || 'Untitled requirement';
  const cut = clean.slice(0, 65);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > 24 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

export function verifyExistingPaths(pathsList, label, options = {}) {
  const requireImage =
    options?.requireImage !== undefined
      ? Boolean(options.requireImage)
      : /\b(screenshot|screenshots|image|images)\b/i.test(String(label || ''));
  const missing = [];
  const invalid = [];
  for (const p of pathsList) {
    if (!fs.existsSync(p)) {
      missing.push(p);
      continue;
    }
    try {
      const stat = fs.statSync(p);
      if (!stat.isFile()) {
        invalid.push(`${p} (not a regular file)`);
      } else if (stat.size === 0) {
        invalid.push(`${p} (0-byte empty file)`);
      } else if (requireImage) {
        const ext = path.extname(p).toLowerCase();
        if (!ALLOWED_IMAGE_EXTS.has(ext)) {
          invalid.push(
            `${p} (unsupported image extension "${ext || '(none)'}"; allowed: .png, .jpg, .jpeg, .webp, .gif)`
          );
          continue;
        }
        const header = Buffer.alloc(12);
        let bytesRead = 0;
        const fd = fs.openSync(p, 'r');
        try {
          bytesRead = fs.readSync(fd, header, 0, header.length, 0);
        } finally {
          fs.closeSync(fd);
        }
        if (!hasValidImageMagic(header, bytesRead)) {
          invalid.push(`${p} (file header does not match valid PNG/JPEG/WebP/GIF magic bytes)`);
        }
      }
    } catch (err) {
      invalid.push(`${p} (${err.message})`);
    }
  }
  if (missing.length > 0) {
    return `${label} path(s) do not exist on disk: ${missing.join(', ')}`;
  }
  if (invalid.length > 0) {
    return `${label} path(s) are invalid: ${invalid.join(', ')}`;
  }
  return null;
}

export function validateEvidence(evidence, status, options = {}) {
  if (!evidence || typeof evidence !== 'string' || evidence.trim().length < 12) {
    return 'Evidence must be a concrete observation (>= 12 characters), not empty or terse.';
  }
  if (status !== 'PASS') {
    return null;
  }

  const trimmed = evidence.trim();
  // Strip inline backticks/quotes when classifying so markdown-formatted paths/commands
  // like "Read `suite-state.mjs`" or "Ran `npm run build`" cannot evade detection.
  const normalized = trimmed
    .replace(/[`"]/g, '')
    .replace(/(^|[^a-zA-Z])'|'([^a-zA-Z]|$)/g, '$1$2');

  // Layer 1a: Hard disqualifiers (explicit non-runtime admission, static proof, or speculation)
  for (const rx of HARD_STATIC_DISQUALIFIERS) {
    if (rx.test(normalized)) {
      return `Rejected static/non-runtime PASS evidence: "${trimmed}". You MUST run the actual app, server, or CLI and record concrete live runtime/visual evidence!`;
    }
  }

  // Layer 1b: Purely vague / hand-wavy filler
  if (isVagueFillerOnly(normalized)) {
    return `Rejected vague PASS evidence: "${trimmed}". Record concrete live runtime actions, measurements, outputs, or visual observations!`;
  }

  // Layer 1c: Clause-level static vs. live runtime classification
  const clauses = splitEvidenceClauses(normalized);
  let hasStaticCodeOrTest = false;
  let hasBuildOrEditSetup = false;
  let hasStrongLive = false;
  let hasVisualComparison = false;
  let hasCliExec = false;
  let hasCliExecWithOutput = false;
  let hasSupportingLive = false;

  for (const clause of clauses) {
    const isCliExec = CLI_SCRIPT_EXEC_RX.test(clause);
    const isLintTypecheck = STATIC_LINT_TYPECHECK_RX.test(clause);
    const isCodeRead = !isCliExec && STATIC_CODE_READING_RX.test(clause);
    const isUnitMock = STATIC_UNIT_MOCK_RX.test(clause) && !E2E_BROWSER_RUNNER_RX.test(clause);

    // Code-reading, diff-review, lint/typecheck/syntax-check, and unit-test/mock clauses taint the clause
    // so incidental keywords ("click", "36px", "HTTP 200", "exited 0") inside them never count as live proof.
    if (isCodeRead || isLintTypecheck || isUnitMock) {
      hasStaticCodeOrTest = true;
      continue;
    }

    const isBuild = STATIC_BUILD_RX.test(clause);
    const isEdit = STATIC_EDIT_ONLY_RX.test(clause);
    const strongLive = STRONG_LIVE_SIGNAL_RX.test(clause);
    const visualCompare = LIVE_VISUAL_COMPARISON_RX.test(clause);
    const supportingLive = SUPPORTING_LIVE_SIGNAL_RX.test(clause);

    if (isBuild || isEdit) {
      hasBuildOrEditSetup = true;
      // Allow legitimate "Rebuilt & ran app" / "Rebuilt app and inspected live 1440x900 window",
      // while rejecting "npm run build exited 0" or "Updated CSS to 36px".
      if (strongLive) {
        hasStrongLive = true;
      }
      if (visualCompare) {
        hasVisualComparison = true;
      }
      continue;
    }

    if (isCliExec) {
      hasCliExec = true;
      if (supportingLive) {
        hasCliExecWithOutput = true;
      }
    }
    if (strongLive) {
      hasStrongLive = true;
    }
    if (visualCompare) {
      hasVisualComparison = true;
    }
    if (supportingLive) {
      hasSupportingLive = true;
    }
  }

  const hasVerifiedScreenshots =
    Array.isArray(options?.screenshots) &&
    options.screenshots.length > 0 &&
    verifyExistingPaths(options.screenshots, 'Attached screenshot', { requireImage: true }) === null;

  if (hasStaticCodeOrTest) {
    if (!hasStrongLive && !hasCliExecWithOutput) {
      return `Rejected static/code/unit-test PASS evidence: "${trimmed}". Code reading, diffs, syntax checks, typechecks, linters, or unit tests are not live runtime proof!`;
    }
    return null;
  }

  if (hasBuildOrEditSetup) {
    if (!hasStrongLive && !hasVisualComparison && !(hasCliExec && hasSupportingLive)) {
      return `Rejected static/build/edit-only PASS evidence: "${trimmed}". Rebuilding or editing code is not live runtime proof!`;
    }
    return null;
  }

  // Layer 2: Require genuine live execution/interaction/visual-comparison signal,
  // non-test CLI script execution with observed output, OR verified on-disk screenshot artifact(s).
  // Standalone supporting buzzwords ("No console errors", "Measured 36px height") are NEVER admitted alone.
  if (
    !hasStrongLive &&
    !hasVisualComparison &&
    !(hasCliExec && hasSupportingLive) &&
    !hasVerifiedScreenshots
  ) {
    return `Rejected unsubstantiated PASS evidence: "${trimmed}". PASS evidence must cite concrete live execution, interaction, request, or live visual comparison (e.g., launched/ran/clicked/sent HTTP request/compared live before vs after) or attach verified on-disk screenshots!`;
  }

  return null;
}

export function normalizeLedger(raw) {
  const created = raw?.createdAt || nowIso();
  const baseline = raw?.baseline || {};
  const alignment = raw?.alignment || {};
  const requirements = Array.isArray(raw?.requirements) ? raw.requirements : [];
  const regressions = Array.isArray(raw?.regressions) ? raw.regressions : [];
  const activityLog = Array.isArray(raw?.activityLog) ? raw.activityLog : [];

  return {
    schemaVersion: 2,
    title: String(raw?.title || 'Untitled Task'),
    target: String(raw?.target || 'Target Area'),
    createdAt: created,
    updatedAt: raw?.updatedAt || created,
    baseline: {
      documented: Boolean(baseline.documented),
      uiState: String(baseline.uiState || ''),
      functionality: String(baseline.functionality || ''),
      screenshots: Array.isArray(baseline.screenshots) ? baseline.screenshots.filter(Boolean) : [],
      protectedAreas: Array.isArray(baseline.protectedAreas)
        ? baseline.protectedAreas.filter(Boolean)
        : [],
      updatedAt: baseline.updatedAt || null,
    },
    alignment: {
      status: VALID_ALIGN_STATUS.has(alignment.status) ? alignment.status : 'unset',
      questions: String(alignment.questions || ''),
      uiOptions: String(alignment.uiOptions || ''),
      featureImpacts: String(alignment.featureImpacts || ''),
      userFeedback: String(alignment.userFeedback || ''),
      updatedAt: alignment.updatedAt || null,
    },
    requirements: requirements.map((r, idx) => {
      const quote = String(r.quote || '');
      const status = VALID_WORKFLOW_STATUS.has(String(r.status || '').toUpperCase())
        ? String(r.status).toUpperCase()
        : 'PENDING';
      const priority = VALID_PRIORITY.has(String(r.priority || '').toLowerCase())
        ? String(r.priority).toLowerCase()
        : 'medium';
      return {
        id: String(r.id || `REQ-${String(idx + 1).padStart(2, '0')}`).toUpperCase(),
        title: String(r.title || '').trim() || deriveTitleFromQuote(quote),
        quote,
        criteria: String(r.criteria || ''),
        verify: String(r.verify || ''),
        priority,
        category: String(r.category || 'General').trim() || 'General',
        status,
        latestRound: Number.isInteger(r.latestRound) ? r.latestRound : 0,
        latestEvidence: String(r.latestEvidence || ''),
        latestBeforeVsAfter: String(r.latestBeforeVsAfter || ''),
        beforeScreenshots: Array.isArray(r.beforeScreenshots)
          ? r.beforeScreenshots.filter(Boolean)
          : [],
        afterScreenshots: Array.isArray(r.afterScreenshots)
          ? r.afterScreenshots.filter(Boolean)
          : [],
        touchedFiles: Array.isArray(r.touchedFiles)
          ? r.touchedFiles.map((f) => String(f).trim()).filter(Boolean)
          : [],
        notes: Array.isArray(r.notes)
          ? r.notes.map((n) => ({
              author: VALID_NOTE_AUTHOR.has(n.author) ? n.author : 'pm',
              text: String(n.text || ''),
              createdAt: n.createdAt || created,
            }))
          : [],
        history: Array.isArray(r.history) ? r.history : [],
        createdAt: r.createdAt || created,
        updatedAt: r.updatedAt || r.createdAt || created,
      };
    }),
    regressions: regressions.map((reg) => ({
      kind: reg.kind === 'feature' ? 'feature' : 'ui-drift',
      area: String(reg.area || ''),
      status: String(reg.status || 'FAIL').toUpperCase() === 'PASS' ? 'PASS' : 'FAIL',
      evidence: String(reg.evidence || ''),
      screenshots: Array.isArray(reg.screenshots) ? reg.screenshots.filter(Boolean) : [],
      checkedAt: reg.checkedAt || created,
      history: Array.isArray(reg.history) ? reg.history : [],
    })),
    activityLog: activityLog.slice(-100),
  };
}

function appendActivity(ledger, type, summary, actor = 'agent') {
  if (!Array.isArray(ledger.activityLog)) ledger.activityLog = [];
  ledger.activityLog.push({
    timestamp: nowIso(),
    type,
    summary,
    actor,
  });
  if (ledger.activityLog.length > 100) {
    ledger.activityLog = ledger.activityLog.slice(-100);
  }
}

export function loadLedger(filePath) {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    fail(`Ledger file not found: ${resolved} (run 'init' first)`);
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
    return normalizeLedger(parsed);
  } catch (err) {
    fail(`Failed to parse ledger JSON at ${resolved}: ${err.message}`);
  }
}

function writeFileAtomic(filePath, content) {
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const tmpPath = `${resolved}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
    fs.renameSync(tmpPath, resolved);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
  return resolved;
}

export function saveLedger(filePath, data) {
  const normalized = normalizeLedger(data);
  normalized.updatedAt = nowIso();
  writeFileAtomic(filePath, JSON.stringify(normalized, null, 2) + '\n');
  return normalized;
}

export function initLedger(filePath, { title, target }) {
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  const cleanTarget = typeof target === 'string' ? target.trim() : '';
  if (!cleanTitle) fail('Missing required --title "<short task title>"');
  if (!cleanTarget) fail('Missing required --target "<app/website + target area>"');

  const now = nowIso();
  const ledger = normalizeLedger({
    schemaVersion: 2,
    title: cleanTitle,
    target: cleanTarget,
    createdAt: now,
    updatedAt: now,
    activityLog: [
      {
        timestamp: now,
        type: 'init',
        summary: `Initialized benchmark contract "${cleanTitle}" for ${cleanTarget}`,
        actor: 'agent',
      },
    ],
  });

  return saveLedger(filePath, ledger);
}

export function recordBaseline(
  filePath,
  { ui, functionality, screenshots = [], protectedAreas = [], actor = 'agent' }
) {
  const ledger = loadLedger(filePath);
  const uiState = typeof ui === 'string' && ui.trim() ? ui.trim() : ledger.baseline.uiState;
  const funcState =
    typeof functionality === 'string' && functionality.trim()
      ? functionality.trim()
      : ledger.baseline.functionality;

  if (!uiState) fail('Baseline requires --ui "<current UI state before changes>"');
  if (!funcState) {
    fail('Baseline requires --functionality "<current working features before changes>"');
  }

  const newShots = splitCsv(screenshots).map((p) => path.resolve(p));
  const shotErr = verifyExistingPaths(newShots, 'Baseline screenshot', { requireImage: true });
  if (shotErr) fail(shotErr);

  const newProtected = splitCsv(protectedAreas);

  ledger.baseline.documented = true;
  ledger.baseline.uiState = uiState;
  ledger.baseline.functionality = funcState;
  ledger.baseline.screenshots = Array.from(new Set([...ledger.baseline.screenshots, ...newShots]));
  ledger.baseline.protectedAreas = Array.from(
    new Set([...ledger.baseline.protectedAreas, ...newProtected])
  );
  ledger.baseline.updatedAt = nowIso();

  appendActivity(
    ledger,
    'baseline',
    `Documented baseline (${ledger.baseline.screenshots.length} screenshot(s), ${ledger.baseline.protectedAreas.length} protected area(s))`,
    actor
  );
  return saveLedger(filePath, ledger);
}

function nextReqId(ledger) {
  let maxNum = ledger.requirements.length;
  for (const r of ledger.requirements) {
    const m = /^REQ-(\d+)$/i.exec(r.id);
    if (m) {
      maxNum = Math.max(maxNum, Number(m[1]));
    }
  }
  return `REQ-${String(maxNum + 1).padStart(2, '0')}`;
}

export function addRequirement(
  filePath,
  {
    id,
    title,
    quote,
    criteria,
    verify,
    priority = 'medium',
    category = 'General',
    beforeScreenshots = [],
    touchedFiles = [],
    actor = 'agent',
  }
) {
  const ledger = loadLedger(filePath);
  const cleanQuote = typeof quote === 'string' ? quote.trim() : '';
  const cleanCriteria = typeof criteria === 'string' ? criteria.trim() : '';
  const cleanVerify = typeof verify === 'string' ? verify.trim() : '';
  const cleanTitle =
    typeof title === 'string' && title.trim() ? title.trim() : deriveTitleFromQuote(cleanQuote);
  const cleanPriority =
    typeof priority === 'string' && priority.trim() ? priority.trim().toLowerCase() : 'medium';
  const cleanCategory =
    typeof category === 'string' && category.trim() ? category.trim() : 'General';

  if (!cleanQuote) fail('Missing required --quote "<verbatim user ask>"');
  if (!cleanCriteria) fail('Missing required --criteria "<objective pass benchmark>"');
  if (!cleanVerify) fail('Missing required --verify "<live runtime verification method>"');
  if (!VALID_PRIORITY.has(cleanPriority)) {
    fail(`Invalid --priority "${cleanPriority}". Must be one of: critical, high, medium, low.`);
  }

  const reqId =
    typeof id === 'string' && id.trim() ? id.trim().toUpperCase() : nextReqId(ledger);

  if (ledger.requirements.some((r) => r.id === reqId)) {
    fail(`Requirement ${reqId} already exists.`);
  }

  const beforeShots = splitCsv(beforeScreenshots).map((p) => path.resolve(p));
  const shotErr = verifyExistingPaths(beforeShots, 'Before screenshot', { requireImage: true });
  if (shotErr) fail(shotErr);

  const now = nowIso();
  const req = {
    id: reqId,
    title: cleanTitle,
    quote: cleanQuote,
    criteria: cleanCriteria,
    verify: cleanVerify,
    priority: cleanPriority,
    category: cleanCategory,
    status: 'PENDING',
    latestRound: 0,
    latestEvidence: '',
    latestBeforeVsAfter: '',
    beforeScreenshots: beforeShots,
    afterScreenshots: [],
    touchedFiles: Array.from(new Set(splitCsv(touchedFiles))),
    notes: [],
    history: [],
    createdAt: now,
    updatedAt: now,
  };

  ledger.requirements.push(req);
  appendActivity(ledger, 'add-req', `Added ${reqId} (${cleanPriority}): ${cleanTitle}`, actor);
  const saved = saveLedger(filePath, ledger);
  return { ledger: saved, requirement: saved.requirements.find((r) => r.id === reqId) };
}

export function updateRequirement(
  filePath,
  {
    id,
    status,
    title,
    priority,
    category,
    beforeScreenshots,
    touchedFiles,
    note,
    author = 'agent',
    actor = 'agent',
  }
) {
  const ledger = loadLedger(filePath);
  const reqId = typeof id === 'string' ? id.trim().toUpperCase() : '';
  if (!reqId) fail('Missing required --id <REQ-XX>');

  const req = ledger.requirements.find((r) => r.id === reqId);
  if (!req) fail(`Requirement ${reqId} not found in ledger.`);

  const changes = [];

  if (typeof status === 'string' && status.trim()) {
    const nextStatus = status.trim().toUpperCase();
    if (nextStatus === 'PASS') {
      fail(
        'Cannot mark a requirement PASS via update-req. Use record-check with concrete live runtime evidence!'
      );
    }
    if (!VALID_UPDATE_STATUS.has(nextStatus)) {
      fail(
        `Invalid --status "${nextStatus}" for update-req. Allowed: PENDING, IN_PROGRESS, IN_REVIEW (use record-check for PASS/FAIL/PARTIAL).`
      );
    }
    if (req.status !== nextStatus) {
      changes.push(`status ${req.status} -> ${nextStatus}`);
      req.status = nextStatus;
    }
  }

  if (typeof title === 'string' && title.trim() && title.trim() !== req.title) {
    req.title = title.trim();
    changes.push('title updated');
  }

  if (typeof priority === 'string' && priority.trim()) {
    const nextPriority = priority.trim().toLowerCase();
    if (!VALID_PRIORITY.has(nextPriority)) {
      fail(`Invalid --priority "${nextPriority}". Must be one of: critical, high, medium, low.`);
    }
    if (req.priority !== nextPriority) {
      changes.push(`priority ${req.priority} -> ${nextPriority}`);
      req.priority = nextPriority;
    }
  }

  if (typeof category === 'string' && category.trim() && category.trim() !== req.category) {
    changes.push(`category ${req.category} -> ${category.trim()}`);
    req.category = category.trim();
  }

  const newBeforeShots = splitCsv(beforeScreenshots).map((p) => path.resolve(p));
  if (newBeforeShots.length > 0) {
    const shotErr = verifyExistingPaths(newBeforeShots, 'Before screenshot', { requireImage: true });
    if (shotErr) fail(shotErr);
    req.beforeScreenshots = Array.from(new Set([...req.beforeScreenshots, ...newBeforeShots]));
    changes.push(`+${newBeforeShots.length} before screenshot(s)`);
  }

  const newTouched = splitCsv(touchedFiles);
  if (newTouched.length > 0) {
    req.touchedFiles = Array.from(new Set([...(req.touchedFiles || []), ...newTouched]));
    changes.push(`+${newTouched.length} touched file(s)`);
  }

  if (typeof note === 'string' && note.trim()) {
    const noteAuthor = VALID_NOTE_AUTHOR.has(String(author).toLowerCase())
      ? String(author).toLowerCase()
      : 'agent';
    req.notes.push({
      author: noteAuthor,
      text: note.trim(),
      createdAt: nowIso(),
    });
    changes.push(`note added (${noteAuthor})`);
  }

  if (changes.length === 0) {
    fail(`No updates supplied for ${reqId}.`);
  }

  req.updatedAt = nowIso();
  appendActivity(ledger, 'update-req', `Updated ${reqId}: ${changes.join(', ')}`, actor);
  const saved = saveLedger(filePath, ledger);
  return { ledger: saved, requirement: saved.requirements.find((r) => r.id === reqId), changes };
}

export function addNote(filePath, { id, note, author = 'pm' }) {
  if (!note || typeof note !== 'string' || !note.trim()) {
    fail('Missing required --note "<PM note text>"');
  }
  const cleanAuthor = VALID_NOTE_AUTHOR.has(String(author).toLowerCase())
    ? String(author).toLowerCase()
    : 'pm';
  return updateRequirement(filePath, {
    id,
    note: note.trim(),
    author: cleanAuthor,
    actor: cleanAuthor,
  });
}

export function setAlignment(
  filePath,
  { status, questions, uiOptions, featureImpacts, userFeedback, actor = 'agent' }
) {
  const ledger = loadLedger(filePath);
  const cleanStatus = typeof status === 'string' ? status.trim().toLowerCase() : '';
  if (!VALID_ALIGN_STATUS.has(cleanStatus)) {
    fail(`Invalid --status "${cleanStatus}". Must be one of: clear, pending-user, approved`);
  }

  ledger.alignment = {
    status: cleanStatus,
    questions: typeof questions === 'string' ? questions.trim() : ledger.alignment.questions,
    uiOptions: typeof uiOptions === 'string' ? uiOptions.trim() : ledger.alignment.uiOptions,
    featureImpacts:
      typeof featureImpacts === 'string' ? featureImpacts.trim() : ledger.alignment.featureImpacts,
    userFeedback:
      typeof userFeedback === 'string' ? userFeedback.trim() : ledger.alignment.userFeedback,
    updatedAt: nowIso(),
  };

  appendActivity(
    ledger,
    'alignment',
    `Alignment gate set to "${cleanStatus}"${
      ledger.alignment.userFeedback ? ` (${ledger.alignment.userFeedback.slice(0, 80)})` : ''
    }`,
    actor
  );
  return saveLedger(filePath, ledger);
}

export function recordCheck(
  filePath,
  { id, status, evidence, beforeVsAfter = '', round, afterScreenshots = [], actor = 'agent' }
) {
  const ledger = loadLedger(filePath);
  const reqId = typeof id === 'string' ? id.trim().toUpperCase() : '';
  const cleanStatus = typeof status === 'string' ? status.trim().toUpperCase() : '';
  const cleanEvidence = typeof evidence === 'string' ? evidence.trim() : '';
  const cleanDelta = typeof beforeVsAfter === 'string' ? beforeVsAfter.trim() : '';

  if (!reqId) fail('Missing required --id <REQ-XX>');
  if (!VALID_REQ_STATUS.has(cleanStatus)) {
    fail(`Invalid --status "${cleanStatus}". Must be PASS, FAIL, or PARTIAL.`);
  }

  const req = ledger.requirements.find((r) => r.id === reqId);
  if (!req) fail(`Requirement ${reqId} not found in ledger.`);

  if (cleanStatus === 'PASS') {
    const alignStatus = ledger.alignment?.status || 'unset';
    if (alignStatus !== 'clear' && alignStatus !== 'approved') {
      fail(
        `Cannot mark requirement PASS before alignment is clear (Gate G3; current status: "${alignStatus}"). Call fb_set_alignment({ status: 'clear' }) first.`
      );
    }
  }

  const afterShots = splitCsv(afterScreenshots).map((p) => path.resolve(p));
  const shotErr = verifyExistingPaths(afterShots, 'After screenshot', { requireImage: true });
  if (shotErr) fail(shotErr);

  const evErr = validateEvidence(cleanEvidence, cleanStatus, { screenshots: afterShots });
  if (evErr) fail(evErr);

  const roundNum =
    round !== undefined && Number.isInteger(Number(round)) && Number(round) > 0
      ? Number(round)
      : req.latestRound + 1;

  const entry = {
    round: roundNum,
    status: cleanStatus,
    evidence: cleanEvidence,
    beforeVsAfter: cleanDelta,
    afterScreenshots: afterShots,
    actor,
    checkedAt: nowIso(),
  };

  req.history.push(entry);
  req.status = cleanStatus;
  req.latestRound = roundNum;
  req.latestEvidence = cleanEvidence;
  req.latestBeforeVsAfter = cleanDelta;
  if (afterShots.length > 0) {
    req.afterScreenshots = afterShots;
  }
  req.updatedAt = nowIso();

  appendActivity(
    ledger,
    'check',
    `${reqId} Round ${roundNum}: ${cleanStatus}${cleanDelta ? ` (${cleanDelta})` : ''}`,
    actor
  );
  const saved = saveLedger(filePath, ledger);
  return { ledger: saved, requirement: saved.requirements.find((r) => r.id === reqId), entry };
}

export function recordRegression(
  filePath,
  { kind, area, status, evidence, screenshots = [], actor = 'agent' }
) {
  const ledger = loadLedger(filePath);
  const cleanKind = typeof kind === 'string' ? kind.trim().toLowerCase() : '';
  const cleanArea = typeof area === 'string' ? area.trim() : '';
  const cleanStatus = typeof status === 'string' ? status.trim().toUpperCase() : '';
  const cleanEvidence = typeof evidence === 'string' ? evidence.trim() : '';

  if (!VALID_REG_KIND.has(cleanKind)) {
    fail(`Invalid --kind "${cleanKind}". Must be ui-drift or feature.`);
  }
  if (!cleanArea) fail('Missing required --area "<UI region or existing feature name>"');
  if (!VALID_REG_STATUS.has(cleanStatus)) {
    fail(`Invalid --status "${cleanStatus}". Must be PASS or FAIL.`);
  }

  const shots = splitCsv(screenshots).map((p) => path.resolve(p));
  const shotErr = verifyExistingPaths(shots, 'Regression screenshot', { requireImage: true });
  if (shotErr) fail(shotErr);

  const evErr = validateEvidence(cleanEvidence, cleanStatus, { screenshots: shots });
  if (evErr) fail(evErr);

  const now = nowIso();
  const existing = ledger.regressions.find(
    (r) => r.kind === cleanKind && r.area.toLowerCase() === cleanArea.toLowerCase()
  );
  if (existing) {
    existing.history.push({ status: cleanStatus, evidence: cleanEvidence, screenshots: shots, checkedAt: now });
    existing.status = cleanStatus;
    existing.evidence = cleanEvidence;
    existing.screenshots = shots.length > 0 ? shots : existing.screenshots;
    existing.checkedAt = now;
  } else {
    ledger.regressions.push({
      kind: cleanKind,
      area: cleanArea,
      status: cleanStatus,
      evidence: cleanEvidence,
      screenshots: shots,
      checkedAt: now,
      history: [{ status: cleanStatus, evidence: cleanEvidence, screenshots: shots, checkedAt: now }],
    });
  }

  appendActivity(
    ledger,
    'regression',
    `Regression [${cleanKind}] "${cleanArea}": ${cleanStatus}`,
    actor
  );
  return saveLedger(filePath, ledger);
}

export function computePhase(ledger, evalResult) {
  if (!ledger.baseline?.documented) return 1;
  if ((ledger.requirements || []).length === 0) return 2;
  const alignStatus = ledger.alignment?.status || 'unset';
  if (alignStatus !== 'clear' && alignStatus !== 'approved') return 3;

  const reqs = ledger.requirements || [];
  const allPassed = reqs.length > 0 && reqs.every((r) => r.status === 'PASS');
  if (allPassed && evalResult?.passed === true) return 6;
  if (allPassed) return 5;

  const anyCheckedOrReview = reqs.some(
    (r) => r.latestRound > 0 || r.status === 'IN_REVIEW' || r.status === 'FAIL' || r.status === 'PARTIAL' || r.status === 'PASS'
  );
  if (anyCheckedOrReview) return 5;
  return 4;
}

export function evaluateGates(rawLedger) {
  const ledger = normalizeLedger(rawLedger);
  const blockers = [];
  const gates = [];

  // G1: Baseline documented
  const g1Blockers = [];
  const baselineOk =
    ledger.baseline?.documented === true &&
    Boolean(ledger.baseline.uiState?.trim()) &&
    Boolean(ledger.baseline.functionality?.trim());
  if (!baselineOk) {
    g1Blockers.push('G1 [Baseline]: Pre-change UI & functionality baseline has not been documented.');
  } else {
    const shotErr = verifyExistingPaths(ledger.baseline.screenshots || [], 'G1 [Baseline] screenshot', {
      requireImage: true,
    });
    if (shotErr) g1Blockers.push(shotErr);
  }
  gates.push({
    id: 'G1',
    name: 'Baseline Documented',
    passed: g1Blockers.length === 0,
    detail:
      g1Blockers[0] ||
      `${ledger.baseline.screenshots.length} screenshot(s), ${ledger.baseline.protectedAreas.length} protected area(s)`,
  });
  blockers.push(...g1Blockers);

  // G2: Alignment gate resolved
  const g2Blockers = [];
  const alignStatus = ledger.alignment?.status || 'unset';
  if (alignStatus !== 'clear' && alignStatus !== 'approved') {
    g2Blockers.push(
      `G2 [Alignment]: Pre-implementation alignment gate is "${alignStatus}" (must be "clear" or "approved").`
    );
  }
  gates.push({
    id: 'G2',
    name: 'Alignment Resolved',
    passed: g2Blockers.length === 0,
    detail: g2Blockers[0] || `Status: ${alignStatus}`,
  });
  blockers.push(...g2Blockers);

  // G3: At least one requirement defined
  const g3Blockers = [];
  const reqs = ledger.requirements || [];
  if (reqs.length === 0) {
    g3Blockers.push('G3 [Requirements]: Zero requirements registered in the contract.');
  }
  gates.push({
    id: 'G3',
    name: 'Requirements Defined',
    passed: g3Blockers.length === 0,
    detail: g3Blockers[0] || `${reqs.length} atomic requirement(s) defined`,
  });
  blockers.push(...g3Blockers);

  // G4: 100% requirements PASS with live runtime evidence
  const g4Blockers = [];
  let passedReqs = 0;
  const statusCounts = {
    PENDING: 0,
    IN_PROGRESS: 0,
    IN_REVIEW: 0,
    FAIL: 0,
    PARTIAL: 0,
    PASS: 0,
  };
  for (const r of reqs) {
    statusCounts[r.status] = (statusCounts[r.status] || 0) + 1;
    if (r.status !== 'PASS') {
      g4Blockers.push(`G4 [${r.id}]: Status is ${r.status} (must be PASS). Ask: "${r.quote}"`);
      continue;
    }
    const beforeShotErr = verifyExistingPaths(
      r.beforeScreenshots || [],
      `G4 [${r.id}] BEFORE screenshot`,
      { requireImage: true }
    );
    if (beforeShotErr) {
      g4Blockers.push(beforeShotErr);
      continue;
    }
    const shotErr = verifyExistingPaths(r.afterScreenshots || [], `G4 [${r.id}] AFTER screenshot`, {
      requireImage: true,
    });
    if (shotErr) {
      g4Blockers.push(shotErr);
      continue;
    }
    const evErr = validateEvidence(r.latestEvidence, 'PASS', {
      screenshots: r.afterScreenshots || [],
    });
    if (evErr) {
      g4Blockers.push(`G4 [${r.id}]: Invalid PASS evidence — ${evErr}`);
      continue;
    }
    passedReqs++;
  }
  gates.push({
    id: 'G4',
    name: '100% Runtime PASS',
    passed: reqs.length > 0 && g4Blockers.length === 0,
    detail:
      reqs.length === 0
        ? 'No requirements defined yet'
        : g4Blockers[0] || `${passedReqs}/${reqs.length} requirements verified live`,
  });
  blockers.push(...g4Blockers);

  // G5: Unintended UI or Output-Contract drift audit
  const g5Blockers = [];
  const uiDrifts = (ledger.regressions || []).filter((r) => r.kind === 'ui-drift');
  if (uiDrifts.length === 0) {
    g5Blockers.push(
      'G5 [UI / Output Drift]: No unintended UI or output-contract drift check recorded (run fb_record_regression / record-regression with kind="ui-drift").'
    );
  } else {
    for (const d of uiDrifts) {
      if (d.status !== 'PASS') {
        g5Blockers.push(`G5 [UI / Output Drift]: "${d.area}" is ${d.status} — ${d.evidence}`);
        continue;
      }
      const shotErr = verifyExistingPaths(
        d.screenshots || [],
        `G5 [UI / Output Drift] "${d.area}" screenshot`,
        { requireImage: true }
      );
      if (shotErr) {
        g5Blockers.push(shotErr);
        continue;
      }
      const evErr = validateEvidence(d.evidence, d.status, {
        screenshots: d.screenshots || [],
      });
      if (evErr) {
        g5Blockers.push(`G5 [UI / Output Drift]: "${d.area}" invalid PASS evidence — ${evErr}`);
      }
    }
  }
  gates.push({
    id: 'G5',
    name: 'Zero UI / Output Drift',
    passed: g5Blockers.length === 0,
    detail: g5Blockers[0] || `${uiDrifts.length} drift audit(s) PASS`,
  });
  blockers.push(...g5Blockers);

  // G6: Existing feature integrity audit
  const g6Blockers = [];
  const featChecks = (ledger.regressions || []).filter((r) => r.kind === 'feature');
  if (featChecks.length === 0) {
    g6Blockers.push(
      'G6 [Feature Regression]: No existing-feature regression check recorded (run record-regression --kind feature).'
    );
  } else {
    for (const f of featChecks) {
      if (f.status !== 'PASS') {
        g6Blockers.push(`G6 [Feature Regression]: "${f.area}" is ${f.status} — ${f.evidence}`);
        continue;
      }
      const shotErr = verifyExistingPaths(
        f.screenshots || [],
        `G6 [Feature Regression] "${f.area}" screenshot`,
        { requireImage: true }
      );
      if (shotErr) {
        g6Blockers.push(shotErr);
        continue;
      }
      const evErr = validateEvidence(f.evidence, f.status, {
        screenshots: f.screenshots || [],
      });
      if (evErr) {
        g6Blockers.push(`G6 [Feature Regression]: "${f.area}" invalid PASS evidence — ${evErr}`);
      }
    }
  }
  gates.push({
    id: 'G6',
    name: 'Zero Feature Regressions',
    passed: g6Blockers.length === 0,
    detail: g6Blockers[0] || `${featChecks.length} feature integrity check(s) PASS`,
  });
  blockers.push(...g6Blockers);

  const gatesPassed = gates.filter((g) => g.passed).length;
  const userNotes = [];
  for (const r of reqs) {
    for (const n of r.notes || []) {
      if (n.author === 'user') {
        userNotes.push({ reqId: r.id, text: n.text, createdAt: n.createdAt });
      }
    }
  }

  return {
    passed: blockers.length === 0,
    gatesPassed,
    totalGates: gates.length,
    gates,
    passedReqs,
    totalReqs: reqs.length,
    completionPct: reqs.length > 0 ? Math.round((passedReqs / reqs.length) * 100) : 0,
    statusCounts,
    uiDriftCount: uiDrifts.length,
    featureCheckCount: featChecks.length,
    userNotes,
    blockers,
  };
}

export function renderMarkdown(rawLedger, evalResult) {
  const ledger = normalizeLedger(rawLedger);
  const res = evalResult || evaluateGates(ledger);
  const lines = [];
  lines.push(`# Task Adherence Benchmark Report — ${ledger.title}`);
  lines.push('');
  lines.push(`- **Target Area:** ${ledger.target}`);
  lines.push(
    `- **Overall Gate:** **${res.passed ? 'PASS (100%)' : 'FAIL'}** (${res.passedReqs}/${res.totalReqs} requirements verified, ${res.gatesPassed}/${res.totalGates} mechanical gates)`
  );
  lines.push(`- **Alignment Gate:** \`${ledger.alignment?.status || 'unset'}\``);
  lines.push(`- **Updated:** ${ledger.updatedAt}`);
  lines.push('');

  lines.push('## 1. Pre-Change Baseline');
  lines.push(`- **UI State Before:** ${ledger.baseline?.uiState || '_Not documented_'}`);
  lines.push(`- **Working Functionality Before:** ${ledger.baseline?.functionality || '_Not documented_'}`);
  if (ledger.baseline?.protectedAreas?.length) {
    lines.push(`- **Protected Non-Goals:** ${ledger.baseline.protectedAreas.join('; ')}`);
  }
  if (ledger.baseline?.screenshots?.length) {
    lines.push(`- **BEFORE Screenshots:** ${ledger.baseline.screenshots.map((s) => `\`${s}\``).join(', ')}`);
  }
  lines.push('');

  lines.push('## 2. Project-Manager Requirement Benchmark');
  lines.push('');
  lines.push('| Req | Task / Verbatim Intent | Priority | Result | Rounds | Live Runtime Evidence |');
  lines.push('|---|---|---|---|---|---|');
  for (const r of ledger.requirements || []) {
    const clean = (s) => String(s || '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
    const ev = r.latestBeforeVsAfter
      ? `${r.latestEvidence} (Delta: ${r.latestBeforeVsAfter})`
      : r.latestEvidence || '_Not checked_';
    const label = r.title && r.title !== r.quote ? `**${clean(r.title)}** — ${clean(r.quote)}` : clean(r.quote);
    lines.push(
      `| \`${r.id}\` | ${label} | \`${r.priority}\` | **${r.status}** | ${r.latestRound} | ${clean(ev)} |`
    );
  }
  lines.push('');

  lines.push('## 3. Unintended UI Drift & Feature Regression Audit');
  lines.push('');
  lines.push('| Kind | Area / Feature | Result | Verification Evidence |');
  lines.push('|---|---|---|---|');
  for (const reg of ledger.regressions || []) {
    const clean = (s) => String(s || '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
    lines.push(`| \`${reg.kind}\` | ${clean(reg.area)} | **${reg.status}** | ${clean(reg.evidence)} |`);
  }
  lines.push('');

  if (res.blockers.length > 0) {
    lines.push('## 4. Open Blockers (Fix & Re-Loop Required)');
    for (const b of res.blockers) {
      lines.push(`- ${b}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function ensureFileArg(args) {
  if (!args.file || typeof args.file !== 'string') {
    fail('Missing required --file <path/to/adherence-contract.json>');
  }
  return path.resolve(args.file);
}

function cmdStatus(args) {
  const filePath = ensureFileArg(args);
  const ledger = loadLedger(filePath);
  const res = evaluateGates(ledger);
  const phase = computePhase(ledger, res);

  if (args.json) {
    console.log(JSON.stringify({ ledger, evaluation: res, phase }, null, 2));
    return;
  }

  console.log(`Task: ${ledger.title}`);
  console.log(`Target: ${ledger.target}`);
  console.log(`Phase: ${phase}/6`);
  console.log(`Baseline: ${ledger.baseline.documented ? 'DOCUMENTED' : 'MISSING'}`);
  console.log(`Alignment: ${ledger.alignment.status}`);
  console.log(`Requirements: ${res.passedReqs}/${res.totalReqs} PASS (${res.completionPct}%)`);
  for (const r of ledger.requirements) {
    const noteSuffix = r.notes.length ? ` [${r.notes.length} note(s)]` : '';
    console.log(
      `  - ${r.id} [${r.status}, ${r.priority}, ${r.category}, round ${r.latestRound}]${noteSuffix}: ${r.title}`
    );
  }
  if (res.userNotes.length > 0) {
    console.log(`User PM Notes from Dashboard (${res.userNotes.length}):`);
    for (const n of res.userNotes) {
      console.log(`  > [${n.reqId}] ${n.text}`);
    }
  }
  console.log(`Regressions: ${res.uiDriftCount} ui-drift, ${res.featureCheckCount} feature`);
  if (res.blockers.length > 0) {
    console.log(`Open Blockers (${res.blockers.length}):`);
    for (const b of res.blockers) console.log(`  * ${b}`);
  } else {
    console.log('GATE READY: ALL CHECKS PASS');
  }
}

function cmdGate(args) {
  const filePath = ensureFileArg(args);
  const ledger = loadLedger(filePath);
  const res = evaluateGates(ledger);

  if (typeof args.markdown === 'string' && args.markdown.trim()) {
    const mdPath = path.resolve(args.markdown.trim());
    writeFileAtomic(mdPath, renderMarkdown(ledger, res));
    console.log(`Wrote PM benchmark report: ${mdPath}`);
  }

  if (res.passed) {
    console.log(
      `ADHERENCE GATE PASS: ${res.passedReqs}/${res.totalReqs} requirements verified, ${res.uiDriftCount} UI-drift check(s) PASS, ${res.featureCheckCount} feature check(s) PASS.`
    );
    process.exit(0);
  } else {
    console.error(`ADHERENCE GATE FAIL (${res.blockers.length} blocker(s)):`);
    for (const b of res.blockers) {
      console.error(`  - ${b}`);
    }
    process.exit(1);
  }
}

async function runSelfTest() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-adherence-selftest-'));
  const ledgerPath = path.join(tmpDir, 'contract.json');
  const mdPath = path.join(tmpDir, 'report.md');
  const beforeShot = path.join(tmpDir, 'before.png');
  const afterShot = path.join(tmpDir, 'after_r2.png');
  const emptyShot = path.join(tmpDir, 'empty.png');
  const txtFile = path.join(tmpDir, 'notes.txt');
  const fakePng = path.join(tmpDir, 'fake.png');
  // Valid 1x1 PNG bytes so even image serving checks real PNG payload
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  fs.writeFileSync(beforeShot, tinyPng);
  fs.writeFileSync(afterShot, tinyPng);
  fs.writeFileSync(emptyShot, Buffer.alloc(0));
  fs.writeFileSync(txtFile, 'not an image', 'utf8');
  fs.writeFileSync(fakePng, 'this is plain text disguised as png', 'utf8');

  const assert = (cond, msg) => {
    if (!cond) throw new Error(`Self-test assertion failed: ${msg}`);
  };

  try {
    // 1. Rejects lazy code-only / build-only / edit-only / multi-clause static PASS evidence
    for (const bad of [
      'Read code and verified Height=32',
      'Build succeeded cleanly',
      'Updated the CSS layout handler',
      'Looks good',
      'Unit tests passed',
      'I read the source code and everything looks correct',
      'Verified by reading mcp-app/src/view.ts lines 100-150',
      'npm run build succeeded with 0 errors and clean bundle',
      'TypeScript compiler tsc --noEmit passed without warnings',
      'Code inspection confirms button click calls closeDrawer()',
      'Read suite-state.mjs and looks fine',
      'Compiled cleanly without running the app',
      'Read suite-state.mjs; see screenshot.png',
      'Checked app.css and inspected button; looks fine in screenshot',
      'Verified code in app.ts; check mock.png',
      'No console errors',
      'Measured 36px height',
      'Ran go test ./... and exited with code 0',
      'Ran cargo test; stdout ok',
      'Ran node -c server.mjs; exited with code 0',
      'Ran dotnet test and passed',
      'Ran swift test; 14 tests passed',
      'Ran node --test and exited with code 0',
      'Ran bun test; 8 tests passed',
      'Ran deno test; stdout ok',
      'Ran rspec; 12 examples, 0 failures',
      'Ran phpunit; OK (5 tests)',
      'Ran mvn test; BUILD SUCCESS',
      'Ran gradle test; exited with code 0',
      'Ran python -m py_compile app.py; exited with code 0',
      'Ran ruby -c app.rb; stdout Syntax OK',
      'Ran php -l index.php; exited with code 0',
      'Ran bash -n deploy.sh; exited with code 0',
    ]) {
      assert(validateEvidence(bad, 'PASS') !== null, `must reject static PASS excuse: ${bad}`);
    }
    // Even with a verified on-disk PNG attached, static code-reading taint cannot be cleared by bare screenshot mentions
    assert(
      validateEvidence('Read suite-state.mjs; see screenshot.png', 'PASS', {
        screenshots: [afterShot],
      }) !== null,
      'must reject static code-reading taint even when screenshots are attached'
    );
    for (const good of [
      'Launched fresh app, captured after_r2.png, measured 32pt toolstrip box (was 74pt in before.png).',
      'Launched live app in headless Chrome, clicked toolbar buttons, and measured 36px computed heights.',
      'Compared live BEFORE vs AFTER screenshots at 1440x900 with 0px layout drift.',
      'Exercised all toolbar buttons live in Chrome with 0 console errors.',
      'Sent POST /api/login via curl; server returned HTTP 200 and rendered dashboard.',
    ]) {
      assert(validateEvidence(good, 'PASS') === null, `must accept concrete live evidence: ${good}`);
    }

    // 2. Rejects 0-byte, non-image extension, and bad magic-byte screenshot files
    assert(
      verifyExistingPaths([emptyShot], 'Test screenshot') !== null,
      'must reject 0-byte screenshot file'
    );
    assert(
      verifyExistingPaths([txtFile], 'Test screenshot') !== null,
      'must reject non-image extension screenshot file'
    );
    assert(
      verifyExistingPaths([fakePng], 'Test screenshot') !== null,
      'must reject fake .png with non-PNG magic bytes'
    );
    assert(
      verifyExistingPaths([beforeShot], 'Test screenshot') === null,
      'must accept valid PNG screenshot file'
    );

    // 3. Build ledger step by step and confirm gate fails until ALL 6 gates pass
    initLedger(ledgerPath, { title: 'UI Fix Test', target: 'Top toolstrip' });
    let g = evaluateGates(loadLedger(ledgerPath));
    assert(!g.passed && g.blockers.length >= 5, 'fresh ledger must fail gate');

    recordBaseline(ledgerPath, {
      ui: 'Header toolbar is 74px tall with dead vertical padding',
      functionality: 'Search, filters, navigation, and tabs work',
      screenshots: [beforeShot],
      protectedAreas: ['Left sidebar', 'bottom dock'],
    });
    addRequirement(ledgerPath, {
      title: 'Tighten top toolbar channel',
      priority: 'high',
      category: 'Layout',
      quote: 'Make top menu box tightly hug the buttons',
      criteria: 'Box <= 36px tall around 24px buttons',
      verify: 'Capture live header screenshot and measure box height',
      beforeScreenshots: [beforeShot],
    });

    // Ensure update-req transitions work AND cannot bypass PASS guardrail
    updateRequirement(ledgerPath, { id: 'REQ-01', status: 'IN_PROGRESS' });
    assert(loadLedger(ledgerPath).requirements[0].status === 'IN_PROGRESS', 'must move to IN_PROGRESS');
    let passBypassBlocked = false;
    try {
      updateRequirement(ledgerPath, { id: 'REQ-01', status: 'PASS' });
    } catch {
      passBypassBlocked = true;
    }
    assert(passBypassBlocked, 'update-req must block direct PASS bypass');

    addNote(ledgerPath, { id: 'REQ-01', note: 'Check flush-right alignment too', author: 'user' });
    assert(loadLedger(ledgerPath).requirements[0].notes.length === 1, 'must persist PM note');

    // recordCheck(PASS) MUST fail while alignment is still unset or pending-user (Gate G3)
    let passBeforeAlignBlocked = false;
    try {
      recordCheck(ledgerPath, {
        id: 'REQ-01',
        status: 'PASS',
        evidence: 'Rebuilt & ran app; captured after_r2.png; recessed channel measured 32pt hugging 24pt buttons.',
        afterScreenshots: [afterShot],
      });
    } catch (err) {
      passBeforeAlignBlocked = String(err?.message || '').includes('alignment is clear');
    }
    assert(passBeforeAlignBlocked, 'recordCheck(PASS) must fail before alignment is clear/approved');

    setAlignment(ledgerPath, { status: 'pending-user', questions: 'Confirm 32pt height?' });
    g = evaluateGates(loadLedger(ledgerPath));
    assert(!g.passed && g.blockers.some((b) => b.includes('G2 [Alignment]')), 'pending-user must fail gate');

    let passWhilePendingBlocked = false;
    try {
      recordCheck(ledgerPath, {
        id: 'REQ-01',
        status: 'PASS',
        evidence: 'Rebuilt & ran app; captured after_r2.png; recessed channel measured 32pt hugging 24pt buttons.',
        afterScreenshots: [afterShot],
      });
    } catch (err) {
      passWhilePendingBlocked = String(err?.message || '').includes('alignment is clear');
    }
    assert(passWhilePendingBlocked, 'recordCheck(PASS) must fail while alignment is pending-user');

    setAlignment(ledgerPath, { status: 'approved', userFeedback: 'Yes, 32pt approved' });

    // Round 1 FAIL -> must fail gate
    recordCheck(ledgerPath, {
      id: 'REQ-01',
      status: 'FAIL',
      evidence: 'Captured live header PNG; box still rendered 74px tall due to wrapper padding.',
    });
    g = evaluateGates(loadLedger(ledgerPath));
    assert(!g.passed && g.blockers.some((b) => b.includes('REQ-01')), 'FAIL req must fail gate');

    // Round 2 PASS -> still fails until regression audits recorded
    recordCheck(ledgerPath, {
      id: 'REQ-01',
      status: 'PASS',
      evidence: 'Rebuilt & ran app; captured after_r2.png; recessed channel measured 32pt hugging 24pt buttons.',
      beforeVsAfter: '74pt dead space -> 32pt tight channel',
      afterScreenshots: [afterShot],
    });
    g = evaluateGates(loadLedger(ledgerPath));
    assert(
      !g.passed &&
        g.blockers.some((b) => b.includes('G5 [UI / Output Drift]')) &&
        g.blockers.some((b) => b.includes('G6 [Feature Regression]')),
      'missing regression checks must fail gate'
    );
    assert(
      computePhase(loadLedger(ledgerPath), g) === 5,
      'computePhase must stay at Phase 5 until evalResult.passed === true'
    );

    // Add both regression checks -> gate MUST now pass!
    recordRegression(ledgerPath, {
      kind: 'ui-drift',
      area: 'Left sidebar & bottom dock',
      status: 'PASS',
      evidence: 'Compared before.png vs after_r2.png side-by-side; zero unintended shifts or clipping.',
      screenshots: [afterShot],
    });
    recordRegression(ledgerPath, {
      kind: 'feature',
      area: 'Spacebar play/pause & scopes toggle',
      status: 'PASS',
      evidence: 'Pressed Spacebar and toggled Scopes on running app; both behaved identically to baseline.',
    });

    const finalLedger = loadLedger(ledgerPath);
    g = evaluateGates(finalLedger);
    assert(g.passed && g.passedReqs === 1 && g.totalReqs === 1, 'complete ledger must pass gate');
    assert(
      computePhase(finalLedger, g) === 6,
      'computePhase must advance to Phase 6 when evalResult.passed === true'
    );

    // Verify evaluateGates re-validates G5/G6 static evidence & screenshots
    const tamperedG5 = structuredClone(finalLedger);
    tamperedG5.regressions[0].evidence = 'Read app.css and looks fine';
    const gTampered5 = evaluateGates(tamperedG5);
    assert(
      !gTampered5.passed && gTampered5.blockers.some((b) => b.includes('G5 [UI / Output Drift]')),
      'evaluateGates must reject static G5 regression evidence'
    );
    assert(
      computePhase(tamperedG5, gTampered5) === 5,
      'computePhase must stay at Phase 5 when G5 fails'
    );

    const tamperedG6 = structuredClone(finalLedger);
    tamperedG6.regressions[1].evidence = 'npm run build succeeded cleanly';
    const gTampered6 = evaluateGates(tamperedG6);
    assert(
      !gTampered6.passed && gTampered6.blockers.some((b) => b.includes('G6 [Feature Regression]')),
      'evaluateGates must reject static G6 regression evidence'
    );

    const md = renderMarkdown(finalLedger, g);
    writeFileAtomic(mdPath, md);
    assert(md.includes('PASS (100%)') && md.includes('REQ-01'), 'markdown report must include PASS & REQ-01');
    assert(
      fs.readdirSync(tmpDir).every((f) => !f.endsWith('.tmp')),
      'atomic write must not leave stray .tmp files behind'
    );

    // 4. Test v1 schema backwards compatibility
    const v1Path = path.join(tmpDir, 'v1.json');
    fs.writeFileSync(
      v1Path,
      JSON.stringify({
        schemaVersion: 1,
        title: 'Legacy Task',
        target: 'Legacy App',
        baseline: { documented: true, uiState: 'old ui', functionality: 'old func', screenshots: [], protectedAreas: [] },
        alignment: { status: 'clear' },
        requirements: [{ id: 'REQ-01', quote: 'Fix button', criteria: 'Fixed', verify: 'Run app', status: 'PENDING', latestRound: 0, history: [] }],
        regressions: [],
      }),
      'utf8'
    );
    const loadedV1 = loadLedger(v1Path);
    assert(loadedV1.requirements[0].title === 'Fix button' && loadedV1.requirements[0].priority === 'medium', 'must normalize v1 ledgers cleanly');

    console.log(
      'SELF-TEST PASS: all 6 adherence gates, anti-fake-evidence guardrails, schema v1/v2, and 0-byte screenshot checks verified.'
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function printHelp() {
  console.log(`adherence-ledger.mjs — Project-Manager Benchmark Gate for Builder Suite Feature Builder

Commands:
  init               --file <json> --title <str> --target <str>
  baseline           --file <json> --ui <str> --functionality <str> [--screenshots <csv>] [--protected <csv>]
  add-req            --file <json> [--id REQ-01] [--title <str>] [--priority critical|high|medium|low] [--category <str>] --quote <str> --criteria <str> --verify <str> [--before-screenshots <csv>]
  update-req         --file <json> --id <REQ-XX> [--status PENDING|IN_PROGRESS|IN_REVIEW] [--title <str>] [--priority <str>] [--category <str>] [--before-screenshots <csv>] [--note <str>] [--author agent|user|pm]
  add-note           --file <json> --id <REQ-XX> --note <str> [--author agent|user|pm]
  set-alignment      --file <json> --status <clear|pending-user|approved> [--questions <str>] [--ui-options <str>] [--feature-impacts <str>] [--user-feedback <str>]
  record-check       --file <json> --id <REQ-XX> --status <PASS|FAIL|PARTIAL> --evidence <str> [--before-vs-after <str>] [--round <N>] [--after-screenshots <csv>]
  record-regression  --file <json> --kind <ui-drift|feature> --area <str> --status <PASS|FAIL> --evidence <str> [--screenshots <csv>]
  status             --file <json> [--json]
  gate               --file <json> [--markdown <report.md>]
  --self-test        Run automated guardrail self-test
`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args['self-test']) {
    await runSelfTest();
    process.exit(0);
  }

  const cmd = args._[0];
  try {
    switch (cmd) {
      case 'init': {
        const filePath = ensureFileArg(args);
        initLedger(filePath, { title: args.title, target: args.target });
        console.log(`Initialized adherence ledger: ${filePath}`);
        break;
      }
      case 'baseline': {
        const filePath = ensureFileArg(args);
        const saved = recordBaseline(filePath, {
          ui: args.ui,
          functionality: args.functionality,
          screenshots: args.screenshots,
          protectedAreas: args.protected,
        });
        console.log(
          `Recorded baseline (${saved.baseline.screenshots.length} screenshot(s), ${saved.baseline.protectedAreas.length} protected area(s)).`
        );
        break;
      }
      case 'add-req': {
        const filePath = ensureFileArg(args);
        const { requirement } = addRequirement(filePath, {
          id: args.id,
          title: args.title,
          quote: args.quote,
          criteria: args.criteria,
          verify: args.verify,
          priority: args.priority,
          category: args.category,
          beforeScreenshots: args['before-screenshots'],
        });
        console.log(`Added ${requirement.id}: ${requirement.title}`);
        break;
      }
      case 'update-req': {
        const filePath = ensureFileArg(args);
        const { requirement, changes } = updateRequirement(filePath, {
          id: args.id,
          status: args.status,
          title: args.title,
          priority: args.priority,
          category: args.category,
          beforeScreenshots: args['before-screenshots'],
          note: args.note,
          author: args.author || 'agent',
          actor: args.author || 'agent',
        });
        console.log(`Updated ${requirement.id}: ${changes.join(', ')}`);
        break;
      }
      case 'add-note': {
        const filePath = ensureFileArg(args);
        const { requirement } = addNote(filePath, {
          id: args.id,
          note: args.note,
          author: args.author || 'pm',
        });
        console.log(`Added note to ${requirement.id} (total notes: ${requirement.notes.length})`);
        break;
      }
      case 'set-alignment': {
        const filePath = ensureFileArg(args);
        const saved = setAlignment(filePath, {
          status: args.status,
          questions: args.questions,
          uiOptions: args['ui-options'],
          featureImpacts: args['feature-impacts'],
          userFeedback: args['user-feedback'],
        });
        console.log(`Alignment gate updated: ${saved.alignment.status}`);
        break;
      }
      case 'record-check': {
        const filePath = ensureFileArg(args);
        const { requirement, entry } = recordCheck(filePath, {
          id: args.id,
          status: args.status,
          evidence: args.evidence,
          beforeVsAfter: args['before-vs-after'],
          round: args.round,
          afterScreenshots: args['after-screenshots'],
        });
        console.log(`Recorded ${requirement.id} Round ${entry.round}: ${entry.status}`);
        break;
      }
      case 'record-regression': {
        const filePath = ensureFileArg(args);
        recordRegression(filePath, {
          kind: args.kind,
          area: args.area,
          status: args.status,
          evidence: args.evidence,
          screenshots: args.screenshots,
        });
        console.log(`Recorded regression [${args.kind}] "${args.area}": ${String(args.status).toUpperCase()}`);
        break;
      }
      case 'status':
        cmdStatus(args);
        break;
      case 'gate':
        cmdGate(args);
        break;
      default:
        printHelp();
        process.exit(cmd ? 1 : 0);
    }
  } catch (err) {
    die(err.message || String(err));
  }
}

const isDirectRun = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  }
})();

if (isDirectRun) {
  main();
}

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { sha256, sha256File } from '../gate/hashing.mjs';
import { readLedger, chainProblems } from '../gate/ledger.mjs';
import { openRun } from '../gate/run-context.mjs';
import { computeCheck } from '../gate/commands-report.mjs';
import { findingsFrom, issuesFrom } from '../gate/issues.mjs';
import { readBaseline } from '../gate/baseline.mjs';
import { realGit } from '../gate/lock.mjs';
import { isUrlArtifact, computeBuildId } from '../gate/build.mjs';

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.diff': 'text/plain; charset=utf-8',
  '.patch': 'text/plain; charset=utf-8',
  '.tla': 'text/plain; charset=utf-8',
  '.cfg': 'text/plain; charset=utf-8',
};

// Never render untrusted SVG or HTML inline from evidence directories (prevents stored XSS).
const ATTACHMENT_ONLY_EXTS = new Set(['.svg', '.html', '.htm', '.xhtml', '.xml']);

const VIDEO_EXTS = new Set(['.mp4', '.m4v', '.mov', '.webm']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const PROCESS_MEDIA_SECRET = crypto.randomBytes(32);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isFile = (p) => {
  try { return fs.existsSync(p) && fs.statSync(p).isFile(); }
  catch { return false; }
};
const isDir = (p) => {
  try { return fs.existsSync(p) && fs.statSync(p).isDirectory(); }
  catch { return false; }
};
const CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin';
const MAX_SYMLINK_HOPS = 16;
const normCmpPath = (p) => (CASE_INSENSITIVE_FS ? p.toLowerCase() : p);

const safeRealpath = (p) => {
  if (!p || typeof p !== 'string') return '';
  const trimmed = p.trim();
  if (!trimmed || trimmed.includes('\0')) return '';
  let current = path.resolve(trimmed);
  let symlinkCount = 0;
  while (true) {
    const parsed = path.parse(current);
    const root = parsed.root;
    const rest = current.slice(root.length);
    const segments = rest.split(/[\\/]+/).filter(Boolean);
    let built = root;
    let restarted = false;
    for (let i = 0; i < segments.length; i++) {
      const next = path.join(built, segments[i]);
      let lst = null;
      try {
        lst = fs.lstatSync(next);
      } catch (err) {
        if (err && err.code === 'ELOOP') return '';
        return path.normalize(path.join(next, ...segments.slice(i + 1)));
      }
      if (lst.isSymbolicLink()) {
        symlinkCount += 1;
        if (symlinkCount > MAX_SYMLINK_HOPS) return '';
        let linkTarget;
        try {
          linkTarget = fs.readlinkSync(next);
        } catch {
          return '';
        }
        const resolvedTarget = path.resolve(path.dirname(next), linkTarget);
        const remaining = segments.slice(i + 1);
        current = remaining.length > 0 ? path.join(resolvedTarget, ...remaining) : resolvedTarget;
        restarted = true;
        break;
      }
      built = next;
    }
    if (!restarted) {
      try { return fs.realpathSync(built); }
      catch { return path.normalize(built); }
    }
  }
};

const withinRoot = (target, root) => {
  if (!target || !root) return false;
  const realTarget = safeRealpath(target);
  const realRoot = safeRealpath(root);
  if (!realTarget || !realRoot) return false;
  const rel = path.relative(normCmpPath(realRoot), normCmpPath(realTarget));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** Pretty key formatter matching Plan 1B shownKey semantics. */
export function formatCheckKey(key) {
  const s = String(key ?? '');
  const ui = s.match(/^([^@]+)@([^:]+)::(.+)$/);
  if (ui) return `${ui[1]} on ${ui[2]} / ${ui[3]}`;
  if (s.includes('::')) return s.split('::').join(' / ');
  return s;
}

/** Determine MIME & safe disposition for an evidence file. */
function mediaMetaForExt(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ATTACHMENT_ONLY_EXTS.has(ext)) {
    return { mime: 'text/plain; charset=utf-8', attachment: true, ext };
  }
  const mime = MIME_BY_EXT[ext];
  if (!mime) return { mime: 'application/octet-stream', attachment: true, ext };
  return { mime, attachment: false, ext };
}

/**
 * Capability-token media registry:
 * Serves ONLY pre-registered regular files referenced by the run's ledger/artifacts.
 * Zero raw paths are accepted over HTTP, eliminating path-traversal attacks.
 */
export function createMediaRegistry(allowedRoots = [], projectRoot = '') {
  const roots = allowedRoots.filter(Boolean).map(safeRealpath).filter(Boolean);
  const scopeRoot = projectRoot ? safeRealpath(projectRoot) : (roots[0] || '');
  const byToken = new Map();

  function register(absPath, { kind = null, label = null, expectedSha256 = null, anomalies = null, pairToken = null, meta = null } = {}) {
    if (!absPath || typeof absPath !== 'string') return null;
    if (!isFile(absPath)) return null;
    const real = safeRealpath(absPath);
    if (!real) return null;
    const insideAllowed = roots.some((r) => withinRoot(real, r));
    if (!insideAllowed) return null;

    const { mime, attachment, ext } = mediaMetaForExt(real);
    let size = 0;
    try { size = fs.statSync(real).size; } catch { return null; }

    const token = crypto
      .createHmac('sha256', PROCESS_MEDIA_SECRET)
      .update(`mqa-media|${scopeRoot}|${real}`)
      .digest('hex')
      .slice(0, 16);
    if (!byToken.has(token)) {
      byToken.set(token, { token, absPath: real, mime, attachment, size, ext });
    }
    const inferredKind = kind || (
      VIDEO_EXTS.has(ext) ? 'video'
        : IMAGE_EXTS.has(ext) ? 'image'
          : ext === '.jsonl' ? 'trace-jsonl'
            : (ext === '.diff' || ext === '.patch') ? 'patch-diff'
              : ext === '.json' ? 'json'
                : 'log'
    );
    return {
      token,
      kind: inferredKind,
      label: label || path.basename(real),
      mime,
      attachment,
      size,
      ...(anomalies ? { anomalies } : {}),
      ...(pairToken ? { pair_token: pairToken } : {}),
      ...(meta ? { meta } : {}),
    };
  }

  function resolve(token) {
    if (typeof token !== 'string' || !/^[0-9a-f]{16}$/.test(token)) return null;
    const entry = byToken.get(token);
    if (!entry || !isFile(entry.absPath)) return null;
    const currentReal = safeRealpath(entry.absPath);
    if (!currentReal || !roots.some((r) => withinRoot(currentReal, r))) return null;
    try {
      const st = fs.lstatSync(currentReal);
      if (!st.isFile()) return null;
      return { ...entry, absPath: currentReal, size: st.size };
    } catch {
      return null;
    }
  }

  return { register, resolve, size: () => byToken.size };
}

/** Stat-cached build ID helper to avoid repeatedly hashing huge .app directories on SSE ticks. */
export function createBuildIdCache() {
  const cache = new Map();
  return function cachedBuildId(artifactPath) {
    if (!artifactPath || isUrlArtifact(artifactPath)) return null;
    if (!fs.existsSync(artifactPath)) return null;
    const now = Date.now();
    const prev = cache.get(artifactPath);
    try {
      const st = fs.statSync(artifactPath);
      const stamp = `${st.mtimeMs}:${st.size}`;
      if (prev && prev.stamp === stamp && now - prev.at < 3000) return prev.id;
      const id = computeBuildId(artifactPath);
      cache.set(artifactPath, { stamp, at: now, id });
      return id;
    } catch {
      return null;
    }
  };
}

/** Read optional non-gate live-activity.json if present and valid. */
function readLiveActivity(runDir, nowMs) {
  const p = path.join(runDir, 'live-activity.json');
  if (!isFile(p)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!isObject(raw) || typeof raw.message !== 'string') return null;
    const ts = typeof raw.ts === 'string' ? raw.ts : new Date(fs.statSync(p).mtimeMs).toISOString();
    const ageMs = Math.max(0, nowMs - Date.parse(ts));
    return {
      ts,
      agent: typeof raw.agent === 'string' ? raw.agent : 'agent',
      message: raw.message,
      progress_pct: Number.isFinite(raw.progress_pct) ? Math.max(0, Math.min(100, Math.round(raw.progress_pct))) : null,
      stale: ageMs > 60_000,
    };
  } catch {
    return null;
  }
}

/** Discover single run or multi-round session directories cleanly. */
export function discoverRounds({ runDir = null, sessionDir = null, againstDir = null, projectRoot = null }) {
  let effectiveSession = sessionDir ? path.resolve(sessionDir) : null;
  const resolvedRun = runDir ? path.resolve(runDir) : null;
  const realProjectRoot = projectRoot ? safeRealpath(projectRoot) : null;

  // Auto-detect session if runDir sits directly inside a folder containing session.json
  if (!effectiveSession && resolvedRun) {
    const parent = path.dirname(resolvedRun);
    if (isFile(path.join(parent, 'session.json'))) effectiveSession = parent;
  }

  if (!effectiveSession) {
    return {
      mode: 'single',
      sessionId: null,
      sessionDir: null,
      baselineDir: againstDir ? path.resolve(againstDir) : null,
      rounds: resolvedRun ? [{ round: 0, label: path.basename(resolvedRun), dir: resolvedRun, role: 'run' }] : [],
    };
  }

  const realSession = safeRealpath(effectiveSession);
  const isContainedRoundDir = (candidatePath) => {
    const rp = safeRealpath(candidatePath);
    if (!rp || !realSession) return false;
    if (!withinRoot(rp, realSession)) return false;
    if (realProjectRoot && !withinRoot(rp, realProjectRoot)) return false;
    return true;
  };

  let manifest = null;
  const manifestPath = path.join(effectiveSession, 'session.json');
  if (isFile(manifestPath) && isContainedRoundDir(manifestPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (isObject(parsed)) manifest = parsed;
    } catch {
      manifest = null;
    }
  }

  const seen = new Map();
  if (manifest && Array.isArray(manifest.rounds)) {
    for (const r of manifest.rounds) {
      if (!isObject(r) || typeof r.dir !== 'string') continue;
      const abs = path.resolve(effectiveSession, r.dir);
      if (!isContainedRoundDir(abs)) continue;
      const rp = safeRealpath(abs);
      if (isFile(path.join(rp, 'ledger.jsonl'))) {
        seen.set(rp, {
          round: Number.isInteger(r.round) ? r.round : seen.size,
          label: r.label || (r.role === 'baseline' ? `R${r.round ?? 0} (Base)` : `R${r.round ?? seen.size}`),
          dir: rp,
          role: r.role || (r.round === 0 ? 'baseline' : 'fix-round'),
          startedAt: r.started_at || null,
        });
      }
    }
  }

  // Also auto-discover any child round folders containing ledger.jsonl not yet listed in session.json
  if (isDir(effectiveSession)) {
    const children = fs.readdirSync(effectiveSession, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => path.join(effectiveSession, d.name))
      .filter((d) => isContainedRoundDir(d) && isFile(path.join(d, 'ledger.jsonl')));

    const discovered = [];
    for (const abs of children) {
      const rp = safeRealpath(abs);
      if (seen.has(rp)) continue;
      let initTs = '';
      try {
        const firstLine = fs.readFileSync(path.join(rp, 'ledger.jsonl'), 'utf8').split('\n')[0];
        if (firstLine) initTs = JSON.parse(firstLine).ts || '';
      } catch { /* ignore */ }
      const m = path.basename(rp).match(/round[-_]?(\d+)/i);
      discovered.push({
        abs: rp,
        rp,
        num: m ? Number(m[1]) : null,
        initTs,
        name: path.basename(rp),
      });
    }
    discovered.sort((a, b) => {
      if (a.num !== null && b.num !== null && a.num !== b.num) return a.num - b.num;
      return a.initTs < b.initTs ? -1 : a.initTs > b.initTs ? 1 : a.name.localeCompare(b.name);
    });
    for (const d of discovered) {
      const roundNum = d.num !== null ? d.num : seen.size;
      seen.set(d.rp, {
        round: roundNum,
        label: roundNum === 0 ? 'R0 (Base)' : `R${roundNum}`,
        dir: d.abs,
        role: roundNum === 0 ? 'baseline' : 'fix-round',
        startedAt: d.initTs || null,
      });
    }
  }

  // Ensure explicit runDir is always included if provided and contained inside the session
  if (resolvedRun && isContainedRoundDir(resolvedRun) && isFile(path.join(resolvedRun, 'ledger.jsonl'))) {
    const rp = safeRealpath(resolvedRun);
    if (!seen.has(rp)) {
      const roundNum = seen.size;
      seen.set(rp, { round: roundNum, label: `R${roundNum}`, dir: rp, role: 'fix-round', startedAt: null });
    }
  }

  const rounds = [...seen.values()].sort((a, b) => a.round - b.round);
  let baselineDir = againstDir ? path.resolve(againstDir) : null;
  if (!baselineDir && manifest && typeof manifest.baseline_round === 'string') {
    const candidate = path.resolve(effectiveSession, manifest.baseline_round);
    if (isContainedRoundDir(candidate)) {
      const realCand = safeRealpath(candidate);
      if (isFile(path.join(realCand, 'ledger.jsonl'))) baselineDir = realCand;
    }
  }
  if (!baselineDir) {
    for (const r of rounds) {
      try {
        const ents = readLedger(path.join(r.dir, 'ledger.jsonl'));
        if (ents.some((e) => e.type === 'baseline')) {
          baselineDir = r.dir;
          break;
        }
      } catch { /* ignore */ }
    }
  }

  return {
    mode: rounds.length > 1 || manifest ? 'session' : 'single',
    sessionId: manifest?.session_id || path.basename(effectiveSession),
    sessionDir: effectiveSession,
    baselineDir,
    rounds,
  };
}

/**
 * Fallback UI adherence projector when Plan 1B isn't yet wired into evaluateCheck (res.ui absent).
 * Reads `ui` and `ui-measurement` entries, `ui-lint`, `ui-note`, and `design-contract.json`.
 */
function projectUiFallback(project, entries) {
  const uiEntries = entries.filter((e) => e.type === 'ui' || e.type === 'ui-measurement');
  const lintEntry = entries.filter((e) => e.type === 'ui-lint').at(-1) || null;
  const noteEntries = entries.filter((e) => e.type === 'ui-note');
  const design = project?.design;
  const rules = Array.isArray(design?.rules) ? design.rules : [];
  const screens = Array.isArray(design?.screens) ? design.screens : [];
  const rulings = Array.isArray(project?.decisions?.rulings) ? project.decisions.rulings : [];

  if (!design && uiEntries.length === 0 && !lintEntry && noteEntries.length === 0) {
    return null;
  }

  const ruleClassOf = (rule) => {
    const latest = rulings.filter((g) => g && g.rule === rule.id).at(-1);
    if (latest && latest.ruling === 'spot-check-only') return 'spot-check';
    if (rule.source !== 'rest-of-app' || (latest && latest.ruling === 'confirmed')) return 'judged';
    return 'inferred';
  };

  // Cells from contract screens × variants, plus any recorded screens
  const cellMap = new Map();
  for (const s of screens) {
    const variants = Array.isArray(s.variants) && s.variants.length
      ? s.variants
      : (Array.isArray(design?.variants) && design.variants.length ? design.variants.map((v) => v.id) : ['default']);
    for (const v of variants) {
      cellMap.set(`${s.id}::${v}`, { screen: s.id, variant: v, status: 'not-measured', reason: null });
    }
  }
  for (const e of uiEntries) {
    const d = e.data || {};
    const key = `${d.screen || 'main'}::${d.variant || 'default'}`;
    if (!cellMap.has(key)) cellMap.set(key, { screen: d.screen || 'main', variant: d.variant || 'default', status: 'not-measured', reason: null });
    const cell = cellMap.get(key);
    if (d.blocked) {
      if (cell.status !== 'measured') { cell.status = 'blocked'; cell.reason = String(d.blocked); }
    } else {
      cell.status = 'measured';
      cell.reason = null;
    }
  }
  const cells = [...cellMap.values()];

  // Pairs from recorded results or contract rules × cells
  const pairMap = new Map();
  const ensurePair = (ruleId, screen, variant) => {
    const key = `${ruleId}@${screen}::${variant}`;
    if (!pairMap.has(key)) {
      pairMap.set(key, {
        key, rule: ruleId, screen, variant, status: 'not-shown',
        matched: 0, measured: 0, deviations: [], contexts: [], evidence: [],
      });
    }
    return pairMap.get(key);
  };

  for (const rule of rules) {
    const allowedScreens = rule.select?.screen ? [].concat(rule.select.screen) : null;
    for (const c of cells) {
      if (allowedScreens && !allowedScreens.includes(c.screen)) continue;
      ensurePair(rule.id, c.screen, c.variant);
    }
  }

  for (const e of uiEntries) {
    const d = e.data || {};
    if (d.blocked) continue;
    const screen = d.screen || 'main';
    const variant = d.variant || 'default';
    const evPaths = (Array.isArray(d.evidence) ? d.evidence : []).map((ev) => (typeof ev === 'string' ? ev : ev?.path)).filter(Boolean);
    const ruleResults = Array.isArray(d.result?.rules) ? d.result.rules : (Array.isArray(d.deviations) ? null : []);

    if (ruleResults) {
      for (const rr of ruleResults) {
        const pair = ensurePair(rr.rule, screen, variant);
        const devs = Array.isArray(rr.deviations) ? rr.deviations : [];
        const entryStatus = devs.length > 0 ? 'deviates'
          : (rr.matched > 0 && rr.measured < rr.matched) ? 'unmeasured'
            : rr.matched > 0 ? 'conforms' : 'no-match';
        const rankOrder = { deviates: 4, unmeasured: 3, conforms: 2, 'no-match': 1, 'not-shown': 0 };
        if (rankOrder[entryStatus] > rankOrder[pair.status]) {
          pair.status = entryStatus;
          pair.matched = rr.matched ?? pair.matched;
          pair.measured = rr.measured ?? pair.measured;
        }
        for (const dev of devs) pair.deviations.push(dev);
        if (d.context && !pair.contexts.includes(d.context)) pair.contexts.push(d.context);
        for (const ep of evPaths) if (!pair.evidence.includes(ep)) pair.evidence.push(ep);
      }
    } else if (Array.isArray(d.deviations)) {
      // Support flat deviation array emitted by custom measurement drivers
      const grouped = new Map();
      for (const dev of d.deviations) {
        const rid = dev.rule || dev.ruleId || dev.category || `R-ui-${dev.property || 'style'}`;
        if (!grouped.has(rid)) grouped.set(rid, []);
        grouped.get(rid).push({
          element: dev.element || dev.elementId || 'element',
          role: dev.role || 'element',
          component: dev.component ?? null,
          property: dev.property || 'style',
          expected: dev.expected,
          expected_token: dev.expected_token ?? null,
          tolerance: dev.tolerance ?? null,
          actual: dev.actual ?? dev.measured,
          difference: dev.difference ?? dev.delta ?? null,
          how: dev.how || 'style',
          sure: dev.sure || 'exact',
        });
      }
      for (const [rid, devs] of grouped) {
        const pair = ensurePair(rid, screen, variant);
        pair.status = 'deviates';
        pair.deviations.push(...devs);
        if (d.context && !pair.contexts.includes(d.context)) pair.contexts.push(d.context);
        for (const ep of evPaths) if (!pair.evidence.includes(ep)) pair.evidence.push(ep);
      }
    }
  }

  const pairs = [...pairMap.values()];
  const ruleIds = [...new Set([...rules.map((r) => r.id), ...pairs.map((p) => p.rule)])];
  const uiRules = ruleIds.map((id) => {
    const def = rules.find((r) => r.id === id) || { id, source: 'written-rule' };
    const mine = pairs.filter((p) => p.rule === id);
    const status = mine.some((p) => p.status === 'deviates') ? 'deviates'
      : mine.some((p) => p.status === 'unmeasured') ? 'unmeasured'
        : mine.some((p) => p.status === 'conforms') ? 'conforms'
          : mine.some((p) => p.status === 'no-match') ? 'no-match'
            : 'not-shown';
    return {
      id,
      class: ruleClassOf(def),
      status,
      pairs: mine.length,
      conforming: mine.filter((p) => p.status === 'conforms').length,
      property: def.property || mine[0]?.deviations[0]?.property || 'style',
      question: def.question || null,
      source: def.source || 'written-rule',
    };
  });

  const notes = noteEntries.map((e) => {
    const d = e.data || {};
    const match = d.element
      ? pairs.find((p) => p.screen === d.screen && p.variant === d.variant && p.deviations.some((dv) => dv.element === d.element))
      : null;
    return {
      seq: e.seq,
      screen: d.screen || 'main',
      variant: d.variant || 'default',
      element: d.element ?? null,
      note: d.note || '',
      evidence: d.evidence || null,
      evidence_sha256: d.evidence_sha256 || null,
      context: d.context || 'reader',
      confirmed_by: match ? match.key : null,
    };
  });

  return {
    rules: uiRules,
    pairs,
    cells,
    spot_checks: uiRules.filter((r) => r.class === 'spot-check' && r.status === 'unmeasured'),
    lint: lintEntry ? lintEntry.data : null,
    notes,
  };
}

/** Compute UI counts structure matching Plan 1B res.counts.design. */
function uiCountsOf(ui) {
  if (!ui) return null;
  const r = { total: 0, conforming: 0, deviating: 0, unmeasured: 0, not_shown: 0, look_yourself: 0, inferred: 0 };
  for (const rule of ui.rules || []) {
    r.total++;
    if (rule.class === 'inferred') r.inferred++;
    if (rule.status === 'conforms') r.conforming++;
    else if (rule.status === 'deviates') r.deviating++;
    else if (rule.status === 'unmeasured') {
      if (rule.class === 'spot-check') r.look_yourself++;
      else r.unmeasured++;
    } else r.not_shown++;
  }
  const c = { total: 0, measured: 0, blocked: 0, not_measured: 0 };
  for (const cell of ui.cells || []) {
    c.total++;
    if (cell.status === 'measured') c.measured++;
    else if (cell.status === 'blocked') c.blocked++;
    else c.not_measured++;
  }
  return {
    rules: r,
    cells: c,
    source_lint_leads: ui.lint?.counts
      ? (ui.lint.counts.token_exists || 0) + (ui.lint.counts.near_token || 0) + (ui.lint.counts.no_token || 0)
      : null,
  };
}

/** Extract State/PBT pillar evaluation from `state-check` ledger entries. */
function evaluateStateEntries(entries) {
  const stateEntries = entries.filter((e) => e.type === 'state-check');
  const bySpec = new Map();
  for (const e of stateEntries) {
    const d = e.data || {};
    const id = d.spec_id || `state-${e.seq}`;
    const prev = bySpec.get(id);
    // Non-erasure: any fail on the same build stays fail
    const verdict = prev?.verdict === 'fail' ? 'fail' : (d.verdict || 'inconclusive');
    const contexts = prev ? [...prev.contexts] : [];
    if (d.context && !contexts.includes(d.context)) contexts.push(d.context);
    bySpec.set(id, {
      id,
      tool: d.tool || 'everystate',
      tier: d.tier ?? 1,
      verdict,
      invariant_violated: d.invariant_violated || prev?.invariant_violated || null,
      states_explored: d.states_explored ?? prev?.states_explored ?? null,
      counterexample_trace: d.counterexample_trace || prev?.counterexample_trace || null,
      trace_steps: d.trace_steps ?? prev?.trace_steps ?? null,
      seed: d.seed || prev?.seed || null,
      replay_row: d.replay_row || prev?.replay_row || null,
      contexts,
      evidence: [...(prev?.evidence || []), ...(Array.isArray(d.evidence) ? d.evidence : [])],
      seq: e.seq,
    });
  }
  const specs = [...bySpec.values()];
  const counts = {
    total: specs.length,
    passed: specs.filter((s) => s.verdict === 'pass').length,
    failed: specs.filter((s) => s.verdict === 'fail').length,
    inconclusive: specs.filter((s) => s.verdict !== 'pass' && s.verdict !== 'fail').length,
  };
  return { specs, counts };
}

/** Map finding kind to one of the 4 QA pillars. */
function pillarOfKind(kind) {
  if (kind === 'glitch' || kind === 'case') return 'real-world';
  if (kind === 'ui') return 'ui-adherence';
  if (kind === 'state') return 'state-pbt';
  return 'features';
}

/** Honest human summary line matching report.mjs rules (never uses forbidden words). */
function honestSummaryFor(status, res, exitStatus) {
  if (exitStatus === 'CLEAN') return 'Nothing open that these checks can find across listed checks, detectors, and independent verification.';
  if (exitStatus === 'NEEDS_YOU') return 'Every remaining open item is parked and needs your ruling or decision.';
  if (exitStatus === 'OUT_OF_BUDGET') return 'Round or time limit reached with open items remaining; this run is not complete.';
  if (exitStatus === 'STALLED') return 'Two rounds closed no issues; review missing instruments or parked diagnostics.';
  if (exitStatus === 'OSCILLATION') return 'An oscillation cycle was detected between competing fixes; review the conflict graph.';
  if (status === 'FAIL') return 'Do not ship this build or describe it as tested.';
  if (status === 'INCOMPLETE') return 'Nothing that counts failed, but listed checks or independent verification are not yet complete.';
  return 'Every listed check was shown working on this build and an independent checker agreed. This is not a statement that the app is free of defects.';
}

/** Concise human-readable description of a single ledger entry for the Live Ledger timeline. */
function summarizeLedgerEntry(e) {
  const d = e.data || {};
  switch (e.type) {
    case 'init': return `Run started for ${d.app || 'app'} (${d.platform || '?'}) · build ${String(d.build_id || '').slice(0, 12)}${d.lock?.draft ? ' [DRAFT]' : ''}`;
    case 'feature': return `Row ${d.row}: ${d.result?.verdict || '?'}${d.result?.strength ? ` (${d.result.strength})` : ''}${d.result?.notes?.[0] ? ` — ${d.result.notes[0]}` : ''}`;
    case 'reading': return `Row ${d.row}: ${d.role} reading → ${d.verdict}${d.observed ? ` (${d.observed})` : ''}`;
    case 'run': return `Real-world ${d.case} / ${d.media}: audit ${d.audit?.verdict || '?'} (${(d.audit?.anomalies || []).length} anomaly(s))`;
    case 'run-reading': return `Checker reading for run #${d.run}`;
    case 'dispute': return `Disputed run #${d.run} ${d.anomaly}: ${d.reason}`;
    case 'verifier': return `Independent checker ${d.verdict.toUpperCase()} (${d.model} via ${d.tool})`;
    case 'baseline': return `Baseline recorded: ${d.protected?.rows?.length || 0} rows, ${d.protected?.cells?.length || 0} cells${d.protected?.ui ? `, ${d.protected.ui.length} UI` : ''} protected`;
    case 'triage': return d.dismiss ? `Dismissed ${d.cause} (${d.fault}): ${d.reason}` : `Grouped finding ${d.finding} under ${d.cause} (${d.title})`;
    case 'ui':
    case 'ui-measurement': {
      if (d.blocked) return `UI ${d.screen} / ${d.variant}: blocked (${d.blocked})`;
      const devs = (d.result?.rules || []).reduce((acc, r) => acc + (r.deviations?.length || 0), 0) || (d.deviations?.length || 0);
      return `UI measured ${d.screen} / ${d.variant}: ${devs} deviation(s)`;
    }
    case 'ui-lint': return `Source lint scanned ${d.files ?? 0} file(s): ${d.counts?.token_exists || 0} token-exists, ${d.counts?.near_token || 0} near, ${d.counts?.no_token || 0} unmatched`;
    case 'ui-note': return `Reader UI note on ${d.screen} / ${d.variant}${d.element ? ` (${d.element})` : ''}: ${d.note}`;
    case 'state-check': return `State/PBT ${d.spec_id} (${d.tool || 'everystate'}): ${d.verdict}${d.invariant_violated ? ` — violated ${d.invariant_violated}` : ''}`;
    case 'phase': return `Round ${d.round ?? 0} → ${d.phase}${d.active_cause ? ` (${d.active_cause})` : ''}${d.detail ? `: ${d.detail}` : ''}`;
    case 'fix-plan': return `Planned fix for ${d.cause}: ${(d.steps || []).length} step(s), ${(d.around_checks || []).length} around-check(s)`;
    case 'fix-attempt': return `Fix attempt #${d.attempt ?? 1} for ${d.cause}: ${d.status}${d.rollback_reason ? ` — rolled back: ${d.rollback_reason}` : ''}`;
    case 'fix-parked': return `Parked ${d.cause} (${d.reason_code}): ${d.summary || d.decision_needed || d.reason || 'Needs decision'}`;
    case 'f2p-proof': return `Pre-fix failure proof recorded for ${d.cause || d.row || d.ref}`;
    case 'fixture-check': return `Detector calibration checked ${(d.fixtures || []).length} fixture(s)`;
    case 'loop-exit': return `Loop exit: ${d.exit}${d.summary ? ` — ${d.summary}` : ''}`;
    default: return `${e.type} entry #${e.seq}`;
  }
}

/** Collect media tokens for a cause across all rounds. */
function collectEvidenceForIssue(cause, findings, attempts, roundsData, registry) {
  const items = [];
  const seen = new Set();
  const push = (item) => {
    if (!item || seen.has(item.token + '|' + item.kind)) return;
    seen.add(item.token + '|' + item.kind);
    items.push(item);
  };

  const refs = new Set(findings.map((f) => f.ref));
  const latestRound = roundsData.at(-1);

  // Collect feature before/after screenshots, video recordings, contact sheets, UI screenshots, and state traces
  for (const rd of roundsData) {
    for (const e of rd.entries) {
      const d = e.data || {};
      if (e.type === 'feature' && refs.has(d.row)) {
        const evs = Array.isArray(d.evidence) ? d.evidence : [];
        const imgs = evs
          .map((ev) => registry.register(ev.path, { expectedSha256: ev.sha256, label: `R${rd.round} ${d.row} · ${path.basename(ev.path || '')}` }))
          .filter(Boolean);
        // If two screenshots look like before/after, emit a split comparator item too
        const imgOnly = imgs.filter((x) => x.kind === 'image');
        if (imgOnly.length >= 2) {
          push({
            ...imgOnly[1],
            kind: 'before-after',
            label: `R${rd.round} ${d.row} Before / After`,
            pair_token: imgOnly[0].token,
          });
        }
        for (const item of imgs) push(item);
        if (d.observation_file) {
          push(registry.register(d.observation_file, { kind: 'json', expectedSha256: d.observation_sha256, label: `R${rd.round} ${d.row} observation.json` }));
        }
      }

      if (e.type === 'run' && refs.has(`${d.case}::${d.media}`)) {
        const anomalies = Array.isArray(d.audit?.anomalies) ? d.audit.anomalies : [];
        if (d.video) {
          push(registry.register(d.video, {
            kind: 'video',
            expectedSha256: d.video_sha256,
            label: `R${rd.round} Run #${e.seq} ${d.case} / ${d.media}`,
            anomalies,
            meta: { telemetry: d.telemetry, audit: { verdict: d.audit?.verdict, analysis_fps: d.audit?.analysis_fps, duration_sec: d.audit?.duration_sec } },
          }));
        }
        if (d.audit?.anomalies_contact_sheet) {
          push(registry.register(d.audit.anomalies_contact_sheet, {
            kind: 'contact-sheet',
            label: `R${rd.round} Run #${e.seq} Glitch Contact Sheet`,
            anomalies,
          }));
        }
        if (d.audit?.audit_json) {
          const kf = path.join(path.dirname(d.audit.audit_json), 'keyframes_contact_sheet.png');
          if (isFile(kf)) {
            push(registry.register(kf, { kind: 'image', label: `R${rd.round} Run #${e.seq} Keyframes` }));
          }
        }
      }

      if ((e.type === 'ui' || e.type === 'ui-measurement') && !d.blocked) {
        const cellKey = `${d.screen}::${d.variant}`;
        if ([...refs].some((r) => r.endsWith(`@${cellKey}`) || r === cellKey)) {
          for (const ev of Array.isArray(d.evidence) ? d.evidence : []) {
            const p = typeof ev === 'string' ? path.resolve(rd.dir, ev) : ev?.path;
            push(registry.register(p, {
              kind: 'image',
              expectedSha256: ev?.sha256 || null,
              label: `R${rd.round} UI ${d.screen} / ${d.variant}`,
            }));
          }
        }
      }

      if (e.type === 'state-check' && refs.has(d.spec_id)) {
        if (d.counterexample_trace) {
          const tracePath = path.isAbsolute(d.counterexample_trace) ? d.counterexample_trace : path.resolve(rd.dir, d.counterexample_trace);
          push(registry.register(tracePath, {
            kind: 'trace-jsonl',
            label: `R${rd.round} ${d.spec_id} Counterexample (${d.trace_steps ?? '?'} steps)`,
            meta: { invariant: d.invariant_violated, tool: d.tool, seed: d.seed },
          }));
        }
        for (const ev of Array.isArray(d.evidence) ? d.evidence : []) {
          const p = typeof ev === 'string' ? path.resolve(rd.dir, ev) : ev?.path;
          push(registry.register(p, { expectedSha256: ev?.sha256 || null, label: `R${rd.round} ${d.spec_id} ${path.basename(p || '')}` }));
        }
      }
    }
  }

  // Cross-round before/after comparison when an issue has a screenshot in an earlier round and the latest round
  if (roundsData.length >= 2) {
    const roundImgs = items.filter((x) => x.kind === 'image');
    const firstImg = roundImgs.find((x) => x.label.startsWith(`R${roundsData[0].round} `));
    const lastImg = roundImgs.findLast((x) => x.label.startsWith(`R${latestRound.round} `));
    if (firstImg && lastImg && firstImg.token !== lastImg.token) {
      push({
        ...lastImg,
        kind: 'before-after',
        label: `R${roundsData[0].round} vs R${latestRound.round} Before / After`,
        pair_token: firstImg.token,
      });
    }
  }

  // Attach patch diffs and reviewer notes from fix attempts
  for (const att of attempts) {
    if (att.patch_token) {
      push({
        token: att.patch_token,
        kind: 'patch-diff',
        label: `R${att.round} Attempt #${att.attempt} Patch (${att.status})`,
        mime: 'text/plain; charset=utf-8',
        meta: {
          files_changed: att.files_changed,
          diff_summary: att.diff_summary,
          audit_script_ok: att.audit_script_ok,
          audit_reviewer_verdict: att.audit_reviewer_verdict,
          rollback_reason: att.rollback_reason,
        },
      });
    }
  }

  return items;
}

/** Check if every finding reference of an issue is explicitly clean in the given round evaluation. */
function isCauseCleanInRound(findings, rd) {
  if (!findings.length) return false;
  for (const f of findings) {
    if (f.kind === 'feature' || f.kind === 'signal' || f.kind === 'reading' || f.kind === 'flaky') {
      const row = rd.res.rows.find((r) => r.id === f.ref);
      if (!row || row.verdict !== 'working') return false;
    } else if (f.kind === 'glitch' || f.kind === 'case') {
      const cell = rd.res.cells.find((c) => `${c.case}::${c.media}` === f.ref);
      if (!cell || cell.status !== 'PASSED') return false;
    } else if (f.kind === 'ui') {
      const pair = rd.ui?.pairs?.find((p) => p.key === f.ref);
      if (!pair || pair.status !== 'conforms') return false;
    } else if (f.kind === 'state') {
      const spec = rd.stateEval.specs.find((s) => s.id === f.ref);
      if (!spec || spec.verdict !== 'pass') return false;
    }
  }
  return true;
}

/** Map a round's row/cell/ui/state status into a compact matrix cell symbol. */
function matrixCellState(kind, status, isSpotCheck = false) {
  if (isSpotCheck && ['blocked', 'inconclusive', 'untested', 'unmeasured'].includes(status)) return 'spot-check';
  if (['working', 'PASSED', 'conforms', 'pass'].includes(status)) return 'ok';
  if (['not-working', 'FAILED', 'deviates', 'fail'].includes(status)) return 'fail';
  if (status === 'missing') return 'missing';
  return 'incomplete';
}

/**
 * Build the complete read-only DashboardState JSON snapshot and populated media registry.
 */
export function buildDashboardState({
  projectRoot,
  runDir = null,
  sessionDir = null,
  againstDir = null,
  deps = {},
  buildIdCache = null,
} = {}) {
  const root = path.resolve(projectRoot);
  const now = deps.now ? deps.now() : new Date();
  const git = deps.git || realGit;
  const cachedBuildId = buildIdCache || createBuildIdCache();
  const discovered = discoverRounds({ runDir, sessionDir, againstDir, projectRoot: root });

  const allowedRoots = [root, discovered.sessionDir, discovered.baselineDir, ...discovered.rounds.map((r) => r.dir)];
  const registry = createMediaRegistry(allowedRoots, root);

  const gateDeps = {
    git,
    runFrameAudit: () => { throw new Error('fixture audit skipped in live dashboard'); },
    signatureCheck: () => ({ checked: false, ok: null, detail: '' }),
    now: () => now,
    log: () => {},
  };

  let baselineObj = null;
  let baselineReadError = null;
  if (discovered.baselineDir) {
    try {
      baselineObj = readBaseline(discovered.baselineDir);
    } catch (err) {
      baselineReadError = err.message;
    }
  }

  // Evaluate every round in chronological order, carrying cumulative triage groupings across rounds
  const roundsData = [];
  const cumulativeTriageEntries = [];
  for (const rMeta of discovered.rounds) {
    const ledgerPath = path.join(rMeta.dir, 'ledger.jsonl');
    let run;
    let openError = null;
    try {
      run = openRun({ project: root, run: rMeta.dir }, gateDeps);
    } catch (err) {
      openError = err.message;
      let rawEntries = [];
      try { rawEntries = readLedger(ledgerPath); } catch { rawEntries = []; }
      run = { root, runDir: rMeta.dir, ledgerPath, entries: rawEntries, init: null, lock: null, project: null, paths: null, artifactPath: null };
    }

    let res;
    if (!run.init) {
      res = {
        status: 'FAIL',
        fail: [openError || 'ledger does not start with an init entry'],
        incomplete: [],
        integrity: [openError || 'ledger does not start with an init entry'],
        rows: [], cells: [], spot_checks: [],
        counts: { rows: { total: 0, working: 0, not_working: 0, blocked: 0, inconclusive: 0, untested: 0, spot_check: 0, current_behaviour: 0 }, cells: { total: 0, passed: 0, failed: 0, untested: 0 } },
        lock: null, verifier: null, tool: 'unknown', build_id: null, disputes: [], waivers_used: [],
        baseline: null, cell_faults: [], earlier_disagreements: [],
        ledger: { entries: run.entries.length, last_hash: run.entries.at(-1)?.hash ?? null },
      };
    } else {
      // Compare rounds strictly after the baseline round (or any single run with explicit --against)
      const isBaselineSelf = discovered.baselineDir && normCmpPath(safeRealpath(rMeta.dir)) === normCmpPath(safeRealpath(discovered.baselineDir));
      const activeBaseline = baselineObj && !isBaselineSelf ? baselineObj : null;
      // Prime stat-cached build id so computeCheck stays snappy
      if (!isUrlArtifact(run.init.artifact)) cachedBuildId(run.artifactPath);
      res = computeCheck(run, gateDeps, { skipFixtures: true, baseline: activeBaseline }).res;
    }

    const ui = res.ui || projectUiFallback(run.project, run.entries);
    const stateEval = evaluateStateEntries(run.entries);

    // Combine Plan 1A findings + UI fallback findings + State/PBT fallback findings (never duplicate when Wave 3A findingsFrom emits them)
    const baseFindings = run.project ? findingsFrom(run.project, run.entries, res) : [];
    const haveUiFindings = baseFindings.some((f) => f.kind === 'ui');
    const haveStateFindings = baseFindings.some((f) => f.kind === 'state');
    const extraFindings = [];

    if (ui && !haveUiFindings) {
      const brokenSet = new Set(res.comparison?.newly_broken || []);
      for (const pair of ui.pairs || []) {
        if (pair.status !== 'deviates') continue;
        const ruleObj = (ui.rules || []).find((x) => x.id === pair.rule);
        const first = pair.deviations[0] || {};
        const expText = first.expected_token ? `${first.expected} (${first.expected_token})` : String(first.expected ?? '');
        const actText = String(first.actual ?? '');
        const rawRank = ruleObj?.class === 'inferred' ? 4 : 3;
        const rank = brokenSet.has(pair.key) ? Math.min(rawRank, 2) : rawRank;
        extraFindings.push({
          fingerprint: sha256(['ui', pair.rule, pair.screen, pair.variant].join('|')).slice(0, 12),
          kind: 'ui',
          ref: pair.key,
          summary: `${pair.rule} on ${pair.screen} / ${pair.variant}: ${first.element || 'element'} ${first.property || 'style'} expected ${expText}, got ${actText}`,
          expected: expText,
          actual: actText,
          rank,
          contexts: pair.contexts || [],
          deviations: pair.deviations,
        });
      }
    }

    if (!haveStateFindings) {
      for (const sp of stateEval.specs) {
        if (sp.verdict !== 'fail') continue;
        extraFindings.push({
          fingerprint: sha256(['state', sp.id, sp.invariant_violated || 'invariant'].join('|')).slice(0, 12),
          kind: 'state',
          ref: sp.id,
          summary: `${sp.id} (${sp.tool}): violated ${sp.invariant_violated || 'state invariant'}${sp.trace_steps ? ` in ${sp.trace_steps} step(s)` : ''}`,
          expected: sp.invariant_violated ? `${sp.invariant_violated} holds` : 'invariant holds',
          actual: `violated${sp.trace_steps ? ` (step ${sp.trace_steps})` : ''}`,
          rank: sp.tier === 1 ? 1 : 2,
          contexts: sp.contexts,
        });
      }
    }

    const allFindings = [...baseFindings, ...extraFindings];
    for (const te of run.entries.filter((e) => e.type === 'triage')) {
      cumulativeTriageEntries.push(te);
    }
    const issues = issuesFrom(allFindings, cumulativeTriageEntries);

    roundsData.push({
      round: rMeta.round,
      label: rMeta.label,
      dir: rMeta.dir,
      role: rMeta.role,
      run,
      entries: run.entries,
      res,
      ui,
      stateEval,
      findings: allFindings,
      issues,
      openError,
    });
  }

  // If no round exists at all, return safe empty state
  if (roundsData.length === 0) {
    const empty = {
      schema_version: 1,
      generated_at: now.toISOString(),
      state_hash: sha256('empty').slice(0, 16),
      mode: discovered.mode,
      meta: { app: path.basename(root), platform: 'macos', run_id: 'none', session_id: discovered.sessionId, artifact: '', build_id: null, build_short: 'none', lock_mode: 'none', lock_head: null, signing_required: false, draft: false, draft_reason: null, limits: { rounds: 6, hours: 12 }, tool: 'unknown' },
      integrity: { ok: false, chain_ok: false, chain_problems: ['No ledger.jsonl found yet. Run mqa init to start a QA run.'], lock_problems: [], gate_script_problems: [], signature: null, integrity_lines: ['No ledger.jsonl found yet.'] },
      status: { round: 0, max_rounds: 6, phase: 'idle', active_agent: null, active_cause: null, gate_status: 'INCOMPLETE', exit_status: 'RUNNING', honest_summary: 'Waiting for mqa init to start the first round.', verifier: null, earlier_disagreements: [] },
      kpis: { issues_total: 0, issues_open_by_rank: { r1: 0, r2: 0, r3: 0, r4: 0 }, issues_checked_off: 0, issues_in_progress: 0, issues_parked: 0, issues_dismissed: 0, rollbacks_total: 0, completion_pct: 0, protected_total: 0, protected_intact: 0, protected_broken: 0, protected_not_reshown: 0, protected_missing: 0, owner_inbox_count: 0 },
      pillars: { features: { total: 0, working: 0, not_working: 0, blocked: 0, inconclusive: 0, untested: 0, spot_check: 0, current_behaviour: 0 }, real_world: { total: 0, passed: 0, failed: 0, untested: 0, fixtures_ok: null }, state_pbt: { total: 0, passed: 0, failed: 0, inconclusive: 0 }, ui_adherence: null },
      issues: [],
      baseline_matrix: { has_baseline: false, baseline_build_short: null, baseline_entry_hash: null, round_labels: [], rows: [] },
      owner_inbox: { parked_issues: [], unconfirmed_rows: [], inferred_ui_rules: [], token_questions: [], disputes: [], spot_checks: [], reader_notes: [] },
      detector_health: { checked_at: null, fixtures: [], source_lint: null },
      ledger_feed: [],
      live_activity: null,
    };
    return { state: empty, registry };
  }

  const latest = roundsData.at(-1);
  const { run: latestRun, res: latestRes } = latest;
  const project = latestRun.project;
  const init = latestRun.init;

  // Integrity analysis on the latest round (and flag any broken chain in earlier rounds too)
  const allChainProblems = [];
  for (const rd of roundsData) {
    const probs = chainProblems(rd.entries);
    for (const p of probs) allChainProblems.push(roundsData.length > 1 ? `R${rd.round}: ${p}` : p);
  }
  const integrityLines = [...(latestRes.integrity || [])];
  if (baselineReadError) integrityLines.push(`Baseline error: ${baselineReadError}`);
  for (const p of allChainProblems) {
    if (!integrityLines.some((l) => l.includes(p))) integrityLines.push(`Ledger integrity: ${p}`);
  }
  const integrityOk = integrityLines.length === 0 && allChainProblems.length === 0;

  // Additive Stage 2 entries across ALL rounds in chronological order
  const allEntriesWithRound = roundsData.flatMap((rd) => rd.entries.map((e) => ({ ...e, _round: rd.round, _dir: rd.dir })));
  const latestPhaseEntry = allEntriesWithRound.filter((e) => e.type === 'phase').at(-1) || null;
  const latestExitEntry = allEntriesWithRound.filter((e) => e.type === 'loop-exit').at(-1) || null;
  const latestFixtureEntry = allEntriesWithRound.filter((e) => e.type === 'fixture-check').at(-1) || null;

  const plansByCause = new Map();
  const attemptsByCause = new Map();
  const parkedByCause = new Map();
  const f2pByCause = new Set();

  for (const e of allEntriesWithRound) {
    const d = e.data || {};
    if (e.type === 'fix-plan' && d.cause) {
      plansByCause.set(d.cause, {
        round: d.round ?? e._round,
        suspected_root_cause: d.suspected_root_cause || '',
        steps: Array.isArray(d.steps) ? d.steps.map((s, idx) => ({
          id: s.id || `S${idx + 1}`,
          text: typeof s === 'string' ? s : (s.text || ''),
          done: Boolean(s.done),
        })) : [],
        files: Array.isArray(d.files) ? d.files : [],
        around_checks: Array.isArray(d.around_checks) ? d.around_checks : [],
        reversibility: d.reversibility || 'easy',
        title: d.title || null,
        pillar: d.pillar || null,
      });
    } else if (e.type === 'fix-attempt' && d.cause) {
      if (!attemptsByCause.has(d.cause)) attemptsByCause.set(d.cause, []);
      let patchToken = null;
      if (d.patch_file) {
        const patchAbs = path.isAbsolute(d.patch_file) ? d.patch_file : path.resolve(e._dir, d.patch_file);
        const reg = registry.register(patchAbs, { kind: 'patch-diff', expectedSha256: d.patch_sha256 || null });
        patchToken = reg?.token || null;
      }
      attemptsByCause.get(d.cause).push({
        round: d.round ?? e._round,
        attempt: d.attempt ?? (attemptsByCause.get(d.cause).length + 1),
        max_attempts: d.max_attempts ?? 6,
        fresh_start: Boolean(d.fresh_start),
        status: d.status || 'started',
        completed_step_ids: Array.isArray(d.completed_step_ids) ? d.completed_step_ids : [],
        files_changed: Array.isArray(d.files_changed) ? d.files_changed : [],
        diff_summary: d.diff_summary || null,
        patch_token: patchToken,
        nearby_results: Array.isArray(d.nearby_results) ? d.nearby_results : [],
        audit_script_ok: d.audit_script ? Boolean(d.audit_script.ok) : null,
        audit_script_violations: Array.isArray(d.audit_script?.violations) ? d.audit_script.violations : [],
        audit_reviewer_verdict: d.audit_reviewer?.verdict ?? null,
        rollback_reason: d.rollback_reason || null,
        cross_platform_note: d.cross_platform_note || null,
        ts: e.ts,
      });
    } else if (e.type === 'fix-parked' && d.cause) {
      parkedByCause.set(d.cause, {
        round: d.round ?? e._round,
        reason_code: d.reason_code || 'EXHAUSTED_ATTEMPTS',
        summary: d.summary || d.decision_needed || d.reason || '',
        locked_path: d.locked_path || '',
        options: Array.isArray(d.options) ? d.options : [],
        attempts_tried: d.attempts_tried ?? 0,
        decision_needed: d.decision_needed || d.summary || 'Review evidence and record a ruling.',
        recommended_command: d.recommended_command || `/master-qa-loop decide`,
      });
    } else if (e.type === 'f2p-proof' && (d.cause || d.row || d.ref)) {
      f2pByCause.add(d.cause || d.row || d.ref);
    }
  }

  // Merge all issues across all rounds so fixed items remain visibly checked off!
  const causeIndex = new Map();
  const latestIssueMap = new Map(latest.issues.map((i) => [i.cause, i]));
  const brokenLatestSet = new Set(latestRes.comparison?.newly_broken || []);

  for (const rd of roundsData) {
    for (const iss of rd.issues) {
      const existing = causeIndex.get(iss.cause);
      if (!existing) {
        causeIndex.set(iss.cause, {
          cause: iss.cause,
          title: iss.title,
          rank: iss.rank,
          findings: [...iss.findings],
          reproduced: iss.reproduced,
          first_seen_round: rd.round,
          last_seen_round: rd.round,
          latest_status: iss.status,
          dismissed: iss.dismissed,
        });
      } else {
        existing.title = iss.title || existing.title;
        existing.rank = Math.min(existing.rank, iss.rank);
        existing.reproduced = existing.reproduced || iss.reproduced;
        existing.last_seen_round = rd.round;
        existing.latest_status = iss.status;
        existing.dismissed = iss.dismissed;
        for (const f of iss.findings) {
          if (!existing.findings.some((x) => x.fingerprint === f.fingerprint)) existing.findings.push(f);
        }
      }
    }
  }

  // Single-run mode against a baseline: surface items fixed since baseline if not in causeIndex
  if (roundsData.length === 1 && latestRes.comparison?.fixed?.length) {
    for (const fixedId of latestRes.comparison.fixed) {
      const syntheticCause = sha256(['fixed-since-baseline', fixedId].join('|')).slice(0, 12);
      if (!causeIndex.has(syntheticCause)) {
        const isCell = fixedId.includes('::') && !fixedId.includes('@');
        const isUi = fixedId.includes('@');
        const kind = isUi ? 'ui' : isCell ? 'case' : 'feature';
        causeIndex.set(syntheticCause, {
          cause: syntheticCause,
          title: `${formatCheckKey(fixedId)} (fixed since baseline)`,
          rank: isUi ? 3 : 2,
          findings: [{ fingerprint: syntheticCause, kind, ref: fixedId, summary: formatCheckKey(fixedId), expected: null, actual: null, contexts: [] }],
          reproduced: true,
          first_seen_round: 0,
          last_seen_round: 0,
          latest_status: 'open',
          dismissed: null,
        });
      }
    }
  }

  // Independent checker readiness on latest round (anti-self-grading gate!)
  const hasUnclearedDisagreement = (latestRes.earlier_disagreements || []).some((d) => d.cleared_by === null);
  const latestCheckerAgreed = latestRes.verifier?.verdict === 'agree' && !hasUnclearedDisagreement;
  const latestCheckerDisagreed = latestRes.verifier?.verdict === 'disagree' || hasUnclearedDisagreement;
  const latestHasRegressions = (latestRes.comparison?.newly_broken || []).length > 0;

  const builtIssues = [];
  let totalRollbacks = 0;

  for (const item of causeIndex.values()) {
    const activeInLatest = latestIssueMap.get(item.cause) || null;
    const plan = plansByCause.get(item.cause) || null;
    const attempts = attemptsByCause.get(item.cause) || [];
    const parked = parkedByCause.get(item.cause) || null;
    const latestAttempt = attempts.at(-1) || null;
    const rollbackCount = attempts.filter((a) => a.status === 'rolled_back' || Boolean(a.rollback_reason)).length;
    totalRollbacks += rollbackCount;

    const isRegression = item.findings.some((f) => brokenLatestSet.has(f.ref));
    const pillar = plan?.pillar || pillarOfKind(item.findings[0]?.kind || 'feature');

    // Derive authoritative PM lifecycle state
    let pmStatus;
    let verifiedRound = null;

    if (activeInLatest?.status === 'dismissed' || item.dismissed) {
      pmStatus = 'dismissed';
    } else if (parked && (!latestAttempt || parked.round >= latestAttempt.round)) {
      pmStatus = 'parked';
    } else if (!activeInLatest && isCauseCleanInRound(item.findings, latest)) {
      // Gate shows every finding of this cause is clean on latest build.
      // Check-off ONLY if NOT a draft run, integrity is clean, zero regressions, and independent verifier agreed!
      if (!init?.lock?.draft && integrityOk && !latestHasRegressions && latestCheckerAgreed) {
        pmStatus = 'verified_fixed';
        // Find the earliest non-draft round where it became cleanly verified
        for (const rd of roundsData) {
          if (rd.round <= item.first_seen_round && roundsData.length > 1) continue;
          if (rd.run.init?.lock?.draft) continue;
          const rdClean = isCauseCleanInRound(item.findings, rd);
          const rdChecker = rd.res.verifier?.verdict === 'agree' && !(rd.res.earlier_disagreements || []).some((d) => d.cleared_by === null);
          const rdNoReg = (rd.res.comparison?.newly_broken || []).length === 0;
          if (rdClean && rdChecker && rdNoReg && (rd.res.integrity || []).length === 0) {
            verifiedRound = rd.round;
            break;
          }
        }
        if (verifiedRound === null) verifiedRound = latest.round;
      } else {
        pmStatus = 'retesting';
      }
    } else if (latestAttempt && ['retesting', 'passed_local', 'queued_for_sweep'].includes(latestAttempt.status)) {
      pmStatus = 'retesting';
    } else if (latestAttempt) {
      pmStatus = 'fixing';
    } else if (plan) {
      pmStatus = 'planned';
    } else {
      pmStatus = (activeInLatest?.reproduced || item.reproduced || isRegression) ? 'open' : 'unconfirmed';
    }

    // Per-issue checker status: only verified_fixed earns green 'agreed'; failing/active issues never show misleading Checker ✓
    const checkerState = pmStatus === 'verified_fixed'
      ? 'agreed'
      : latestCheckerDisagreed
        ? 'disagreed'
        : 'pending';

    // Mark fix-plan steps completed based on attempt records (and all done once verified_fixed)
    const completedStepIds = new Set(attempts.flatMap((a) => a.completed_step_ids || []));
    const enrichedPlan = plan ? {
      suspected_root_cause: plan.suspected_root_cause,
      steps: plan.steps.map((s) => ({
        ...s,
        done: pmStatus === 'verified_fixed' || s.done || completedStepIds.has(s.id),
      })),
      files: plan.files,
      around_checks: plan.around_checks,
      reversibility: plan.reversibility,
    } : null;

    const evidenceItems = collectEvidenceForIssue(item.cause, item.findings, attempts, roundsData, registry);

    builtIssues.push({
      cause: item.cause,
      title: plan?.title || item.title,
      rank: isRegression ? Math.min(item.rank, 2) : item.rank,
      pillar,
      pm_status: pmStatus,
      is_regression: isRegression,
      reproduced: Boolean(activeInLatest?.reproduced || item.reproduced),
      has_f2p_proof: f2pByCause.has(item.cause) || item.findings.some((f) => f2pByCause.has(f.ref)),
      first_seen_round: item.first_seen_round,
      verified_round: verifiedRound,
      checker_state: checkerState,
      findings: item.findings.map((f) => ({
        fingerprint: f.fingerprint,
        kind: f.kind,
        ref: f.ref,
        summary: f.summary,
        expected: f.expected ?? null,
        actual: f.actual ?? null,
        contexts: f.contexts || [],
        ...(Array.isArray(f.deviations) ? { ui_deviations: f.deviations } : {}),
      })),
      fix_plan: enrichedPlan,
      attempts,
      rollback_count: rollbackCount,
      parked: pmStatus === 'parked' ? parked : null,
      dismissed: pmStatus === 'dismissed' ? (activeInLatest?.dismissed || item.dismissed) : null,
      evidence_items: evidenceItems,
    });
  }

  const STATUS_SORT = { fixing: 0, retesting: 1, planned: 2, open: 3, unconfirmed: 4, parked: 5, verified_fixed: 6, dismissed: 7 };
  builtIssues.sort((a, b) =>
    (Number(b.is_regression) - Number(a.is_regression))
    || (STATUS_SORT[a.pm_status] - STATUS_SORT[b.pm_status])
    || (a.rank - b.rank)
    || a.cause.localeCompare(b.cause));

  // Build Baseline & Regression Guard Matrix across all rounds
  const matrixRows = [];
  const protectedIds = new Set([
    ...(baselineObj?.protected?.rows || []),
    ...(baselineObj?.protected?.cells || []),
    ...(baselineObj?.protected?.ui || []),
    ...(baselineObj?.protected?.state || []),
  ]);
  const cmp = latestRes.comparison || null;
  const newlyBrokenSet = new Set(cmp?.newly_broken || []);
  const fixedSet = new Set(cmp?.fixed || []);
  const newlyVisibleSet = new Set(cmp?.newly_visible || []);
  const notReshownSet = new Set(cmp?.not_reshown || []);
  const missingSet = new Set(cmp?.missing || []);

  const deltaOf = (id, isProt, latestCell) => {
    if (newlyBrokenSet.has(id)) return 'newly_broken';
    if (missingSet.has(id)) return 'missing';
    if (notReshownSet.has(id)) return 'not_reshown';
    if (fixedSet.has(id)) return 'fixed';
    if (newlyVisibleSet.has(id)) return 'newly_visible';
    if (isProt && latestCell === 'ok') return 'intact';
    if (latestCell === 'fail') return 'unchanged_broken';
    return 'intact';
  };

  // Feature rows
  const allRowIds = new Set([
    ...(baselineObj?.rows || []).map((r) => r.id),
    ...roundsData.flatMap((rd) => rd.res.rows.map((r) => r.id)),
  ]);
  for (const id of allRowIds) {
    const def = project?.rows?.find((r) => r.id === id);
    const history = roundsData.map((rd) => {
      const s = rd.res.rows.find((r) => r.id === id);
      if (!s) return 'missing';
      return matrixCellState('feature', s.verdict, s.class === 'spot-check');
    });
    const isProt = protectedIds.has(id);
    matrixRows.push({
      id,
      label: def ? `${id} — ${def.trigger}` : id,
      area: def?.area || 'Features',
      pillar: 'features',
      protected: isProt,
      history,
      delta: deltaOf(id, isProt, history.at(-1)),
      evidence_items: collectEvidenceForIssue(id, [{ ref: id, kind: 'feature' }], [], roundsData, registry),
    });
  }

  // Real-world cells
  const allCellKeys = new Set([
    ...(baselineObj?.cells || []).map((c) => c.key),
    ...roundsData.flatMap((rd) => rd.res.cells.map((c) => `${c.case}::${c.media}`)),
  ]);
  for (const key of allCellKeys) {
    const history = roundsData.map((rd) => {
      const c = rd.res.cells.find((x) => `${x.case}::${x.media}` === key);
      if (!c) return 'missing';
      return matrixCellState('cell', c.status, false);
    });
    const isProt = protectedIds.has(key);
    matrixRows.push({
      id: key,
      label: formatCheckKey(key),
      area: 'Real-World / Video',
      pillar: 'real-world',
      protected: isProt,
      history,
      delta: deltaOf(key, isProt, history.at(-1)),
      evidence_items: collectEvidenceForIssue(key, [{ ref: key, kind: 'case' }], [], roundsData, registry),
    });
  }

  // UI adherence pairs
  const allUiKeys = new Set([
    ...(baselineObj?.ui || []).map((u) => u.key),
    ...roundsData.flatMap((rd) => (rd.ui?.pairs || []).map((p) => p.key)),
  ]);
  for (const key of allUiKeys) {
    const history = roundsData.map((rd) => {
      const p = rd.ui?.pairs?.find((x) => x.key === key);
      if (!p) return 'missing';
      const ruleObj = rd.ui?.rules?.find((r) => r.id === p.rule);
      return matrixCellState('ui', p.status, ruleObj?.class === 'spot-check');
    });
    const isProt = protectedIds.has(key);
    matrixRows.push({
      id: key,
      label: formatCheckKey(key),
      area: 'UI Adherence',
      pillar: 'ui-adherence',
      protected: isProt,
      history,
      delta: deltaOf(key, isProt, history.at(-1)),
      evidence_items: collectEvidenceForIssue(key, [{ ref: key, kind: 'ui' }], [], roundsData, registry),
    });
  }

  // State/PBT specs
  const allStateIds = new Set([
    ...(baselineObj?.state || []).map((s) => s.id || s.spec_id).filter(Boolean),
    ...(baselineObj?.protected?.state || []),
    ...roundsData.flatMap((rd) => rd.stateEval.specs.map((s) => s.id)),
  ]);
  for (const id of allStateIds) {
    const history = roundsData.map((rd) => {
      const s = rd.stateEval.specs.find((x) => x.id === id);
      if (!s) return 'missing';
      return matrixCellState('state', s.verdict, false);
    });
    const isProt = protectedIds.has(id) || (!baselineObj?.protected?.state && history[0] === 'ok' && roundsData.length > 1);
    const latestState = history.at(-1);
    matrixRows.push({
      id,
      label: id,
      area: 'State / PBT',
      pillar: 'state-pbt',
      protected: isProt,
      history,
      delta: deltaOf(id, isProt, latestState) !== 'intact'
        ? deltaOf(id, isProt, latestState)
        : (isProt && latestState === 'fail') ? 'newly_broken' : (history[0] === 'fail' && latestState === 'ok') ? 'fixed' : 'intact',
      evidence_items: collectEvidenceForIssue(id, [{ ref: id, kind: 'state' }], [], roundsData, registry),
    });
  }

  // Owner Decisions & Spot-Check Inbox (strictly read-only, copyable commands)
  const rulings = project?.decisions?.rulings || [];
  const ruledRows = new Set(rulings.filter((g) => g.row).map((g) => g.row));
  const ruledRules = new Set(rulings.filter((g) => g.rule).map((g) => g.rule));

  const parkedInbox = builtIssues
    .filter((i) => i.pm_status === 'parked' && i.parked)
    .map((i) => ({
      cause: i.cause,
      title: i.title,
      reason_code: i.parked.reason_code,
      summary: i.parked.summary,
      decision_needed: i.parked.decision_needed,
      copy_cmd: i.parked.recommended_command,
    }));

  const unconfirmedRows = (project?.rows || [])
    .filter((row) => !ruledRows.has(row.id) && (row.question || row.source === 'code'))
    .map((row) => ({
      id: row.id,
      area: row.area || 'Other',
      trigger: row.trigger,
      expected: row.expected,
      question: row.question || 'This is what the app does today. Is it what it should do?',
      copy_confirm: `/master-qa-loop decide --project . --row ${row.id} --ruling confirmed --reason "Confirmed expected behaviour"`,
      copy_spot: `/master-qa-loop decide --project . --row ${row.id} --ruling spot-check-only --reason "Spot-check manually"`,
    }));

  const inferredUiRules = (latest.ui?.rules || [])
    .filter((r) => r.class === 'inferred' && !ruledRules.has(r.id))
    .map((r) => ({
      id: r.id,
      subject: r.id,
      property: r.property || 'style',
      question: r.question || 'Most of the app follows this design rule. Should all of it?',
      deviating: r.status === 'deviates',
      copy_confirm: `/master-qa-loop decide --project . --rule ${r.id} --ruling confirmed --reason "Confirmed design rule"`,
      copy_spot: `/master-qa-loop decide --project . --rule ${r.id} --ruling spot-check-only --reason "Verify visually"`,
    }));

  const unwaivedDisputes = (latestRes.disputes || [])
    .filter((d) => !(latestRes.waivers_used || []).some((w) => w.run === d.run && w.anomaly === d.anomaly))
    .map((d) => {
      const targetRun = latestRun.entries.find((e) => e.type === 'run' && e.seq === d.run);
      const anom = targetRun?.data?.audit?.anomalies?.find((a) => a.id === d.anomaly);
      const csPath = targetRun?.data?.audit?.anomalies_contact_sheet || null;
      const csReg = csPath ? registry.register(csPath, { kind: 'contact-sheet', label: `Run #${d.run} Contact Sheet` }) : null;
      return {
        run_seq: d.run,
        anomaly: d.anomaly,
        type: anom?.type || (d.anomaly === 'DISPLAY_MODESET' ? 'DISPLAY_MODESET' : 'ANOMALY'),
        reason: d.reason,
        contact_sheet_token: csReg?.token || null,
        copy_waive: `/master-qa-loop decide --project . --waive --run ${path.relative(root, latest.dir) || '.'} --number ${d.run} --anomaly ${d.anomaly} --reason "Approved after inspecting contact sheet"`,
      };
    });

  const spotChecks = [
    ...(latestRes.spot_checks || []).map((s) => {
      const row = project?.rows?.find((r) => r.id === s.id);
      const ruling = rulings.findLast((g) => g.row === s.id && g.ruling === 'spot-check-only');
      return { kind: 'row', id: s.id, label: row ? row.trigger : s.id, reason: ruling?.reason || '' };
    }),
    ...(latest.ui?.spot_checks || []).map((r) => {
      const ruling = rulings.findLast((g) => g.rule === r.id && g.ruling === 'spot-check-only');
      return { kind: 'rule', id: r.id, label: `${r.id} (${r.property || 'UI'})`, reason: ruling?.reason || '' };
    }),
  ];

  const allNotes = [];
  const seenNoteKeys = new Set();
  for (const rd of [...roundsData].reverse()) {
    for (const n of rd.ui?.notes || []) {
      if (n.confirmed_by) continue;
      const k = `${n.screen}|${n.variant}|${n.element || ''}|${n.note}`;
      if (seenNoteKeys.has(k)) continue;
      seenNoteKeys.add(k);
      const evReg = n.evidence ? registry.register(n.evidence, { kind: 'image', expectedSha256: n.evidence_sha256 || null }) : null;
      allNotes.push({
        screen: n.screen,
        variant: n.variant,
        element: n.element,
        note: n.note,
        context: n.context,
        evidence_token: evReg?.token || null,
      });
    }
  }
  const readerNotes = allNotes;

  const ownerInbox = {
    parked_issues: parkedInbox,
    unconfirmed_rows: unconfirmedRows,
    inferred_ui_rules: inferredUiRules,
    token_questions: [],
    disputes: unwaivedDisputes,
    spot_checks: spotChecks,
    reader_notes: readerNotes,
  };

  // Detector health & source lint
  const configuredFixtures = [
    ...(project?.realWorld?.known_bad || []).map((f) => ({ id: f.id, kind: 'bad', expect_types: f.expect_types || [] })),
    ...(project?.realWorld?.known_good || []).map((f) => ({ id: f.id, kind: 'good', expect_types: [] })),
  ];
  const cachedFixtures = Array.isArray(latestFixtureEntry?.data?.fixtures) ? latestFixtureEntry.data.fixtures : [];
  const fixturesList = configuredFixtures.map((cf) => {
    const hit = cachedFixtures.find((x) => x.id === cf.id);
    if (!hit) return { ...cf, verdict: null, types: [], ok: null, error: null };
    const ok = hit.error ? false : (cf.kind === 'bad'
      ? (hit.verdict === 'FAIL' && cf.expect_types.every((t) => (hit.types || []).includes(t)))
      : hit.verdict === 'PASS');
    return {
      id: cf.id,
      kind: cf.kind,
      verdict: hit.verdict ?? null,
      types: hit.types || [],
      expect_types: cf.expect_types,
      ok,
      error: hit.error ?? null,
    };
  });
  const fixturesAllOk = fixturesList.length === 0 ? null
    : fixturesList.every((f) => f.ok === true) ? true
      : fixturesList.some((f) => f.ok === false) ? false : null;

  const lintData = latest.ui?.lint || [...roundsData].reverse().find((rd) => rd.ui?.lint)?.ui?.lint || null;
  const lintListingReg = lintData?.listing
    ? registry.register(lintData.listing, { kind: 'log', expectedSha256: lintData.listing_sha256 || null, label: path.basename(lintData.listing) })
    : null;

  // KPI calculations
  const activeStatuses = new Set(['unconfirmed', 'open', 'planned', 'fixing', 'retesting']);
  const openIssues = builtIssues.filter((i) => activeStatuses.has(i.pm_status));
  const openByRank = {
    r1: openIssues.filter((i) => i.rank === 1).length,
    r2: openIssues.filter((i) => i.rank === 2).length,
    r3: openIssues.filter((i) => i.rank === 3).length,
    r4: openIssues.filter((i) => i.rank === 4).length,
  };
  const checkedOffCount = builtIssues.filter((i) => i.pm_status === 'verified_fixed').length;
  const inProgressCount = builtIssues.filter((i) => i.pm_status === 'fixing' || i.pm_status === 'retesting' || i.pm_status === 'planned').length;
  const parkedCount = builtIssues.filter((i) => i.pm_status === 'parked').length;
  const dismissedCount = builtIssues.filter((i) => i.pm_status === 'dismissed').length;
  const actionableDenom = builtIssues.filter((i) => i.pm_status !== 'dismissed').length;
  const completionPct = actionableDenom === 0
    ? (latestRes.status === 'PASS' ? 100 : 0)
    : Math.round((checkedOffCount / actionableDenom) * 100);

  const protectedTotal = protectedIds.size;
  const protectedBroken = cmp?.newly_broken?.length || 0;
  const protectedNotReshown = cmp?.not_reshown?.length || 0;
  const protectedMissing = cmp?.missing?.length || 0;
  const protectedIntact = Math.max(0, protectedTotal - protectedBroken - protectedNotReshown - protectedMissing);

  const exitStatus = latestExitEntry?.data?.exit || 'RUNNING';
  const currentPhase = latestPhaseEntry?.data?.phase || (exitStatus !== 'RUNNING' ? 'done' : latestRes.verifier ? 'checker' : 'testing');

  const ledgerFeed = allEntriesWithRound
    .slice(-150)
    .reverse()
    .map((e) => ({
      round: e._round,
      seq: e.seq,
      ts: e.ts,
      type: e.type,
      context: e.data?.context || null,
      summary: summarizeLedgerEntry(e),
      hash_short: e.hash ? String(e.hash).slice(0, 10) : 'none',
      prev_short: e.prev ? String(e.prev).slice(0, 10) : null,
      raw: e.data || {},
    }));

  const verifierObj = latestRes.verifier ? {
    ...latestRes.verifier,
    second_tool: latestRes.verifier.tool !== latestRes.tool && latestRes.verifier.tool !== 'unknown' && latestRes.tool !== 'unknown',
  } : null;

  const uiAdherencePillar = latestRes.counts?.design
    ? { ...latestRes.counts.design, source_lint_leads: lintData?.counts ? (lintData.counts.token_exists + lintData.counts.near_token + lintData.counts.no_token) : null }
    : uiCountsOf(latest.ui);

  const stateCore = {
    schema_version: 1,
    mode: discovered.mode,
    meta: {
      app: project?.profile?.app || init?.app || path.basename(root),
      platform: project?.profile?.platform || init?.platform || 'macos',
      run_id: path.basename(latest.dir),
      session_id: discovered.sessionId,
      artifact: init?.artifact || project?.profile?.artifact || '',
      build_id: latestRes.build_id || null,
      build_short: latestRes.build_id ? String(latestRes.build_id).slice(0, 12) : 'unknown',
      lock_mode: init?.lock?.mode || 'none',
      lock_head: init?.lock?.head ? String(init.lock.head).slice(0, 7) : null,
      signing_required: Boolean(init?.lock?.signing_required),
      draft: Boolean(init?.lock?.draft),
      draft_reason: init?.lock?.draft_reason || null,
      limits: {
        rounds: project?.profile?.limits?.rounds ?? 6,
        hours: project?.profile?.limits?.hours ?? 12,
      },
      tool: init?.tool || 'unknown',
    },
    integrity: {
      ok: integrityOk,
      chain_ok: allChainProblems.length === 0,
      chain_problems: allChainProblems,
      lock_problems: integrityLines.filter((l) => /locked|commit|changed after this run|signature/i.test(l)),
      gate_script_problems: integrityLines.filter((l) => /^Gate script /i.test(l)),
      signature: init?.signature || null,
      integrity_lines: integrityLines,
    },
    status: {
      round: latest.round,
      max_rounds: project?.profile?.limits?.rounds ?? 6,
      phase: currentPhase,
      active_agent: latestPhaseEntry?.data?.agent_role || null,
      active_cause: latestPhaseEntry?.data?.active_cause || null,
      gate_status: latestRes.status,
      exit_status: exitStatus,
      honest_summary: honestSummaryFor(latestRes.status, latestRes, exitStatus),
      verifier: verifierObj,
      earlier_disagreements: latestRes.earlier_disagreements || [],
    },
    kpis: {
      issues_total: builtIssues.length,
      issues_open_by_rank: openByRank,
      issues_checked_off: checkedOffCount,
      issues_in_progress: inProgressCount,
      issues_parked: parkedCount,
      issues_dismissed: dismissedCount,
      rollbacks_total: totalRollbacks,
      completion_pct: completionPct,
      protected_total: protectedTotal,
      protected_intact: protectedIntact,
      protected_broken: protectedBroken,
      protected_not_reshown: protectedNotReshown,
      protected_missing: protectedMissing,
      owner_inbox_count: parkedInbox.length + unconfirmedRows.length + inferredUiRules.length + unwaivedDisputes.length + spotChecks.length + readerNotes.length,
    },
    pillars: {
      features: latestRes.counts.rows,
      real_world: { ...latestRes.counts.cells, fixtures_ok: fixturesAllOk },
      state_pbt: latest.stateEval.counts,
      ui_adherence: uiAdherencePillar,
    },
    issues: builtIssues,
    baseline_matrix: {
      has_baseline: Boolean(baselineObj),
      baseline_build_short: baselineObj?.build_id ? String(baselineObj.build_id).slice(0, 12) : null,
      baseline_entry_hash: baselineObj?.entry_hash ? String(baselineObj.entry_hash).slice(0, 12) : null,
      round_labels: roundsData.map((rd) => rd.label),
      rows: matrixRows,
    },
    owner_inbox: ownerInbox,
    detector_health: {
      checked_at: latestFixtureEntry?.ts || null,
      fixtures: fixturesList,
      source_lint: lintData ? {
        files: lintData.files ?? 0,
        skipped: lintData.skipped || [],
        counts: lintData.counts || { token_exists: 0, near_token: 0, no_token: 0 },
        unused_tokens: lintData.unused_tokens || [],
        leads: lintData.leads || [],
        listing_token: lintListingReg?.token || null,
      } : null,
    },
    ledger_feed: ledgerFeed,
    live_activity: readLiveActivity(latest.dir, now.getTime()),
  };

  const stateHash = sha256(JSON.stringify(stateCore)).slice(0, 16);
  return {
    state: {
      ...stateCore,
      generated_at: now.toISOString(),
      state_hash: stateHash,
    },
    registry,
  };
}

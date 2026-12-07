#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../gate/args.mjs';
import { sha256, sha256File } from '../gate/hashing.mjs';
import { appendEntry } from '../gate/ledger.mjs';
import { QA_DIR, LOCKED_FILES } from '../gate/project.mjs';
import { computeBuildId, skillHashes } from '../gate/build.mjs';
import { startDashboardServer } from './server.mjs';

/** Pure Node zero-dependency valid PNG generator (RGB 8-bit) for synthetic screenshots & glitch sheets. */
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

export function makeSyntheticPng(width, height, pixelFn) {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter none
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixelFn(x, y, width, height);
      const off = y * stride + 1 + x * 3;
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function writeJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(obj, null, 2) + '\n');
}

function freezeSnapshot(projectRoot, runDir) {
  const lockedDir = path.join(runDir, 'locked');
  fs.mkdirSync(lockedDir, { recursive: true });
  const fileHashes = {};
  const snapshot = {};
  for (const name of LOCKED_FILES) {
    const src = path.join(projectRoot, QA_DIR, name);
    if (!fs.existsSync(src)) continue;
    const txt = fs.readFileSync(src, 'utf8');
    fs.writeFileSync(path.join(lockedDir, name), txt);
    fileHashes[name] = sha256(txt);
    snapshot[`${QA_DIR}/${name}`] = sha256File(src);
  }
  return { fileHashes, snapshot };
}

function makeInitData(projectRoot, runDir, artifactRel, buildId, decisionsText, tool = 'antigravity') {
  const { fileHashes, snapshot } = freezeSnapshot(projectRoot, runDir);
  return {
    app: 'SampleVideoStudio',
    platform: 'macos',
    artifact: artifactRel,
    build_id: buildId,
    signature: { checked: true, ok: true, detail: 'signed synthetic bundle' },
    lock: { mode: 'snapshot', head: null, signing_required: false, draft: false, draft_reason: null },
    file_hashes: fileHashes,
    snapshot,
    skill_hashes: skillHashes(),
    decisions_text: decisionsText,
    tool,
  };
}

/**
 * Create a realistic, cryptographically valid multi-round synthetic QA session for SampleVideoStudio.
 * Zero user app names, zero personal paths.
 */
export function createDemoSession(baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mqa-demo-')), { includeRound1 = true } = {}) {
  const root = path.resolve(baseDir);
  const qaDir = path.join(root, QA_DIR);
  const appRel = 'build/SampleVideoStudio.app';
  const appAbs = path.join(root, appRel);
  const appBin = path.join(appAbs, 'Contents', 'MacOS', 'SampleVideoStudio');
  fs.mkdirSync(path.dirname(appBin), { recursive: true });
  fs.writeFileSync(appBin, 'SampleVideoStudio-build-v1.0.0\n');

  const mediaDir = path.join(root, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  const clipPath = path.join(mediaDir, 'clip-motion.mp4');
  fs.writeFileSync(clipPath, Buffer.concat([Buffer.from('00000018667479706d703432', 'hex'), Buffer.alloc(4096, 0x42)]));
  const clipSha = sha256File(clipPath);

  const badFixPath = path.join(mediaDir, 'ESC-001.mp4');
  fs.writeFileSync(badFixPath, Buffer.from('synthetic-known-bad-fixture\n'));
  const badFixSha = sha256File(badFixPath);

  const goodFixPath = path.join(mediaDir, 'GOOD-001.mp4');
  fs.writeFileSync(goodFixPath, Buffer.from('synthetic-known-good-fixture\n'));
  const goodFixSha = sha256File(goodFixPath);

  // Project locked specs
  writeJson(path.join(qaDir, 'profile.json'), {
    schema_version: 1,
    app: 'SampleVideoStudio',
    platform: 'macos',
    artifact: appRel,
    limits: { rounds: 6, hours: 12 },
    test_data: 'qa-scratch/',
  });

  writeJson(path.join(qaDir, 'feature-map.json'), {
    schema_version: 1,
    rows: [
      {
        id: 'F-1', area: 'Playback', start: 'Clip is open and paused', trigger: 'Click Play',
        expected: 'Play button changes to Pause', source: 'spec', source_ref: 'Spec 1.1',
        assert: [{ channel: 'tree', target: 'play-btn', property: 'label', op: 'equals', value: 'Pause' }],
      },
      {
        id: 'F-2', area: 'Export', start: 'Timeline has active clip', trigger: 'Click Export Still Frame',
        expected: 'Status label reads Exported', source: 'spec', source_ref: 'Spec 2.3',
        assert: [{ channel: 'tree', target: 'export-status', property: 'label', op: 'equals', value: 'Exported' }],
      },
      {
        id: 'F-3', area: 'Timeline', start: 'Clip is loaded', trigger: 'Press Cmd+Plus',
        expected: 'Timeline zooms in by 25%', source: 'code',
        assert: [{ channel: 'tree', target: 'zoom-label', property: 'label', op: 'equals', value: '125%' }],
      },
      {
        id: 'F-4', area: 'Display', start: 'HDR clip is open', trigger: 'Toggle EDR peak highlight preview',
        expected: 'Highlights reach XDR peak luminance', source: 'owner',
      },
    ],
  });

  writeJson(path.join(qaDir, 'real-world.json'), {
    schema_version: 1,
    audit: { min_fps: 50, min_duration_sec: 10, min_sentinel_hz: 20, trials: 1, roi: null },
    media: [{ id: 'clip-motion', sha256: clipSha }],
    cases: [
      {
        id: 'open-and-watch', media: ['clip-motion'], motion: true, min_duration_sec: 15,
        required_gesture_types: ['click'],
        expectations: [{ id: 'E1', text: 'Picture appears cleanly with zero flashes or blackouts' }],
      },
    ],
    known_bad: [{ id: 'ESC-001', sha256: badFixSha, expect_types: ['WHITE_FLASH', 'BLACK_HOLD'] }],
    known_good: [{ id: 'GOOD-001', sha256: goodFixSha }],
  });

  writeJson(path.join(qaDir, 'design-contract.json'), {
    schema_version: 1,
    variants: [{ id: 'dark', theme: 'dark' }],
    screens: [{ id: 'main', open: 'Launch app', variants: ['dark'] }],
    tokens: [
      { id: 'color.text', kind: 'colour', value: '#FFFFFF', group: 'text-colour' },
      { id: 'space.4', kind: 'length', value: 16, group: 'spacing' },
      { id: 'radius.control', kind: 'length', value: 6 },
    ],
    rules: [
      { id: 'R-text-colour', select: { role: ['text'] }, property: 'text_colour', expect: { token: 'color.text' }, source: 'token-file' },
      { id: 'R-panel-inset', select: { component: ['panel'] }, property: 'inset_left', expect: { token: 'space.4' }, source: 'written-rule' },
      { id: 'R-button-radius', select: { role: ['button'] }, property: 'corner_radius', expect: { token: 'radius.control' }, source: 'rest-of-app', question: '17 of 18 buttons have corner radius 6. Should all of them?' },
    ],
  });

  const decisionsObj = {
    schema_version: 1,
    rulings: [
      { row: 'F-4', ruling: 'spot-check-only', reason: 'Verify HDR peak luminance visually on XDR display', date: '2026-12-05' },
    ],
    waivers: [],
  };
  writeJson(path.join(qaDir, 'owner-decisions.json'), decisionsObj);
  const decisionsText = fs.readFileSync(path.join(qaDir, 'owner-decisions.json'), 'utf8');

  writeJson(path.join(qaDir, 'local.json'), {
    media: { 'clip-motion': clipPath },
    fixtures: { 'ESC-001': badFixPath, 'GOOD-001': goodFixPath },
  });

  // Session & Round 0 directory
  const sessionDir = path.join(qaDir, 'runs', 'demo-session');
  const r0Dir = path.join(sessionDir, 'round-0');
  const r0Ledger = path.join(r0Dir, 'ledger.jsonl');
  fs.mkdirSync(path.join(r0Dir, 'evidence'), { recursive: true });

  // Generate synthetic evidence assets for Round 0
  const beforePng = path.join(r0Dir, 'evidence', 'f2-before.png');
  const afterFailPng = path.join(r0Dir, 'evidence', 'f2-after-fail.png');
  const contactSheetPng = path.join(r0Dir, 'evidence', 'anomalies_contact_sheet.png');
  const uiPng = path.join(r0Dir, 'evidence', 'ui-main-dark.png');
  const r0Video = path.join(r0Dir, 'evidence', 'session.mp4');
  const traceJsonl = path.join(r0Dir, 'evidence', 'PlaybackQueue-ce.jsonl');
  const notesR0 = path.join(r0Dir, 'evidence', 'checker-r0.md');
  const obsF1 = path.join(r0Dir, 'evidence', 'obs-f1.json');
  const obsF2 = path.join(r0Dir, 'evidence', 'obs-f2.json');

  fs.writeFileSync(beforePng, makeSyntheticPng(180, 90, (x, y) => [24, 32, 48]));
  fs.writeFileSync(afterFailPng, makeSyntheticPng(180, 90, (x, y) => (x > 60 && x < 120 && y > 30 && y < 60 ? [220, 38, 38] : [24, 32, 48])));
  // 3-up glitch sheet: [Normal Slate | White Flash | Black Hold]
  fs.writeFileSync(contactSheetPng, makeSyntheticPng(270, 90, (x) => (x < 90 ? [40, 90, 160] : x < 180 ? [252, 252, 252] : [6, 6, 8])));
  fs.writeFileSync(uiPng, makeSyntheticPng(180, 90, (x, y) => (y < 24 ? [58, 155, 255] : [28, 28, 30])));
  fs.writeFileSync(r0Video, Buffer.concat([Buffer.from('00000018667479706d703432', 'hex'), Buffer.alloc(8192, 0x55)]));
  fs.writeFileSync(traceJsonl, [
    JSON.stringify({ state: { queueLen: 0, seeking: false, droppedFrames: 0 } }),
    JSON.stringify({ action: 'EnqueueFrame', state: { queueLen: 1, seeking: false, droppedFrames: 0 } }),
    JSON.stringify({ action: 'BeginSeek', state: { queueLen: 1, seeking: true, droppedFrames: 0 } }),
    JSON.stringify({ action: 'FlushWithoutGuard', state: { queueLen: 0, seeking: true, droppedFrames: 1 } }),
    JSON.stringify({ action: 'ResumePlay', state: { queueLen: 0, seeking: false, droppedFrames: 1 } }),
  ].join('\n') + '\n');
  fs.writeFileSync(notesR0, 'Independent checker verified Round 0 baseline faults across all 4 pillars.\n');
  writeJson(obsF1, { row: 'F-1', input: 'real', after: { tree: { 'play-btn': { label: 'Pause' } } }, signals: { crashes: [], hangs: [], errors: [], console_errors: [], http_errors: [], dialogs: [] }, evidence: ['f2-before.png'] });
  writeJson(obsF2, { row: 'F-2', input: 'real', after: { tree: { 'export-status': { label: 'Idle' } } }, signals: { crashes: [], hangs: [], errors: [], console_errors: [], http_errors: [], dialogs: [] }, evidence: ['f2-before.png', 'f2-after-fail.png'] });

  const buildV1 = computeBuildId(appAbs);
  let t = Date.parse('2026-12-05T16:40:00.000Z');
  const tick = () => new Date((t += 15_000));

  // Round 0 entries
  appendEntry(r0Ledger, 'init', makeInitData(root, r0Dir, appRel, buildV1, decisionsText), tick());
  appendEntry(r0Ledger, 'phase', { round: 0, phase: 'baseline', agent_role: 'tester', detail: 'Running Round 0 baseline sweep across 4 pillars' }, tick());

  // F-1 working (protected!)
  appendEntry(r0Ledger, 'feature', {
    row: 'F-1', context: 'tester-a', input: 'real', build_id_at_record: buildV1,
    result: { verdict: 'working', strength: 'machine', machine_ok: true, checks: [{ assertion: { channel: 'tree', target: 'play-btn', property: 'label', op: 'equals', value: 'Pause' }, ok: true, expected: 'label equals "Pause"', actual: '"Pause"' }], notes: [], signal_problems: [] },
    observation_file: obsF1, observation_sha256: sha256File(obsF1),
    evidence: [{ path: beforePng, exists: true, sha256: sha256File(beforePng) }],
  }, tick());

  // F-2 failing (reproduced in 2 contexts)
  const f2Check = { assertion: { channel: 'tree', target: 'export-status', property: 'label', op: 'equals', value: 'Exported' }, ok: false, expected: 'label equals "Exported"', actual: '"Idle"' };
  for (const ctx of ['tester-a', 'tester-b']) {
    appendEntry(r0Ledger, 'feature', {
      row: 'F-2', context: ctx, input: 'real', build_id_at_record: buildV1,
      result: { verdict: 'not-working', strength: null, machine_ok: false, checks: [f2Check], notes: ['expected label equals "Exported", got "Idle"'], signal_problems: [] },
      observation_file: obsF2, observation_sha256: sha256File(obsF2),
      evidence: [
        { path: beforePng, exists: true, sha256: sha256File(beforePng) },
        { path: afterFailPng, exists: true, sha256: sha256File(afterFailPng) },
      ],
    }, tick());
  }

  // F-3 working (code-only, unconfirmed -> Owner Inbox)
  appendEntry(r0Ledger, 'feature', {
    row: 'F-3', context: 'tester-a', input: 'real', build_id_at_record: buildV1,
    result: { verdict: 'working', strength: 'machine', machine_ok: true, checks: [{ assertion: { channel: 'tree', target: 'zoom-label', property: 'label', op: 'equals', value: '125%' }, ok: true, expected: 'label equals "125%"', actual: '"125%"' }], notes: [], signal_problems: [] },
    observation_file: obsF1, observation_sha256: sha256File(obsF1),
    evidence: [{ path: beforePng, exists: true, sha256: sha256File(beforePng) }],
  }, tick());

  // Real-world run failing with WHITE_FLASH + BLACK_HOLD (reproduced in 2 contexts)
  const r0RunEntry = appendEntry(r0Ledger, 'run', {
    case: 'open-and-watch', media: 'clip-motion', context: 'tester-video-a', run_dir: path.join(r0Dir, 'evidence'),
    video: r0Video, video_sha256: sha256File(r0Video), media_path: clipPath, media_sha256: clipSha, build_id_at_record: buildV1,
    telemetry: { app_path: appAbs, open_file: clipPath, capture_mode: 'display', duration_sec: 16.0, total_ticks: 640, zero_window_ticks: 0, unexpected_modal_ticks: 0, display_modeset_count: 0, drag_miss_count: 0, gesture_types: ['click'], gesture_count: 1 },
    audit: {
      audit_json: path.join(r0Dir, 'evidence', 'audit.json'), verdict: 'FAIL', analysis_fps: 60, duration_sec: 16.0, expect_motion: true, roi: null,
      anomalies: [
        { id: 'ANOM-001', type: 'WHITE_FLASH', peak_sec: 1.4 },
        { id: 'ANOM-002', type: 'BLACK_HOLD', peak_sec: 3.2 },
      ],
      anomalies_contact_sheet: contactSheetPng,
    },
    results: [{ id: 'E1', text: 'Picture appears cleanly with zero flashes or blackouts', result: 'fail', observed: 'White flash at 1.4s then black screen at 3.2s', evidence: contactSheetPng, evidence_exists: true }],
  }, tick());
  appendEntry(r0Ledger, 'run-reading', {
    run: r0RunEntry.seq, context: 'checker-video-1',
    results: [{ id: 'E1', text: 'Picture appears cleanly with zero flashes or blackouts', result: 'fail', observed: 'Confirmed white flash + sustained black viewport', evidence: contactSheetPng, evidence_exists: true }],
  }, tick());

  // UI measurement with 1 judged deviation (R-text-colour), 1 conforming (R-panel-inset), 1 inferred deviation (R-button-radius)
  appendEntry(r0Ledger, 'ui-measurement', {
    screen: 'main', variant: 'dark', context: 'tester-ui-a', build_id_at_record: buildV1, blocked: null,
    evidence: [{ path: uiPng, exists: true, sha256: sha256File(uiPng) }],
    result: {
      rules: [
        { rule: 'R-text-colour', matched: 2, measured: 2, deviations: [{ element: 'header-title', role: 'text', component: 'heading', property: 'text_colour', expected: '#FFFFFF', expected_token: 'color.text', tolerance: 2, actual: '#3A9BFF', difference: 25.7, how: 'ax', sure: 'exact' }] },
        { rule: 'R-panel-inset', matched: 1, measured: 1, deviations: [] },
        { rule: 'R-button-radius', matched: 18, measured: 18, deviations: [{ element: 'export-btn', role: 'button', component: null, property: 'corner_radius', expected: 6, expected_token: 'radius.control', tolerance: 1, actual: 4, difference: 2, how: 'debug', sure: 'exact' }] },
      ],
    },
  }, tick());

  appendEntry(r0Ledger, 'ui-lint', {
    sets: ['swift'], files: 12, skipped: [],
    counts: { token_exists: 2, near_token: 1, no_token: 1 },
    unused_tokens: [],
    leads: [
      { file: 'Sources/Player/HeaderView.swift', line: 28, what: 'colour', value: '#3A9BFF', class: 'no-token', token: null },
      { file: 'Sources/Player/ToolbarView.swift', line: 64, what: 'corner_radius', value: 4, class: 'near-token', token: 'radius.control' },
    ],
  }, tick());

  appendEntry(r0Ledger, 'ui-note', {
    screen: 'main', variant: 'dark', element: 'timeline-scrubber',
    note: 'Scrubber thumb shadow looks faint on dark surface', evidence: uiPng, evidence_sha256: sha256File(uiPng), context: 'reader-ui-1',
  }, tick());

  // State/PBT failure with 5-step counterexample trace (relative path inside round folder for clean display)
  appendEntry(r0Ledger, 'state-check', {
    spec_id: 'PlaybackQueue', tool: 'everystate', tier: 1, verdict: 'fail',
    build_id_at_record: buildV1,
    invariant_violated: 'NoDroppedFrameOnSeek', states_explored: 18420,
    counterexample_trace: 'evidence/PlaybackQueue-ce.jsonl', trace_steps: 5, seed: '0x7c41e20a',
    context: 'tester-state-1',
    evidence: [{ path: traceJsonl, exists: true, sha256: sha256File(traceJsonl) }],
  }, tick());

  // Group findings under clean cause IDs
  const fpF2 = sha256(['feature', 'F-2', 'tree', 'export-status', 'label', 'equals'].join('|')).slice(0, 12);
  const fpWhite = sha256(['glitch', 'open-and-watch::clip-motion', 'WHITE_FLASH'].join('|')).slice(0, 12);
  const fpBlack = sha256(['glitch', 'open-and-watch::clip-motion', 'BLACK_HOLD'].join('|')).slice(0, 12);
  const fpCase = sha256(['case', 'open-and-watch::clip-motion', 'E1'].join('|')).slice(0, 12);
  const fpUiColor = sha256(['ui', 'R-text-colour', 'main', 'dark'].join('|')).slice(0, 12);
  const fpState = sha256(['state', 'PlaybackQueue', 'NoDroppedFrameOnSeek'].join('|')).slice(0, 12);

  appendEntry(r0Ledger, 'triage', { finding: fpWhite, cause: 'C-video-blackout', title: 'Playback flashes white then cuts to black hold' }, tick());
  appendEntry(r0Ledger, 'triage', { finding: fpBlack, cause: 'C-video-blackout', title: 'Playback flashes white then cuts to black hold' }, tick());
  appendEntry(r0Ledger, 'triage', { finding: fpCase, cause: 'C-video-blackout', title: 'Playback flashes white then cuts to black hold' }, tick());
  appendEntry(r0Ledger, 'triage', { finding: fpF2, cause: 'C-export-status', title: 'Export Still Frame leaves status label at Idle' }, tick());
  appendEntry(r0Ledger, 'triage', { finding: fpUiColor, cause: 'C-header-color', title: 'Header title uses off-token blue instead of color.text' }, tick());
  appendEntry(r0Ledger, 'triage', { finding: fpState, cause: 'C-seek-drop-race', title: 'Seek flush drops queued frame (NoDroppedFrameOnSeek)' }, tick());

  appendEntry(r0Ledger, 'fixture-check', {
    checked_at: tick().toISOString(),
    fixtures: [
      { id: 'ESC-001', kind: 'bad', verdict: 'FAIL', types: ['WHITE_FLASH', 'BLACK_HOLD'], expect_types: ['WHITE_FLASH', 'BLACK_HOLD'] },
      { id: 'GOOD-001', kind: 'good', verdict: 'PASS', types: [], expect_types: [] },
    ],
  }, tick());

  // Independent checker agrees on Round 0 baseline
  appendEntry(r0Ledger, 'verifier', {
    verdict: 'agree', model: 'selected-model', tool: 'antigravity', context: 'checker-r0',
    notes_file: notesR0, notes_sha256: sha256File(notesR0),
  }, tick());

  // Record Round 0 baseline protecting F-1, F-3, R-panel-inset
  const baselinePayload = {
    build_id: buildV1,
    rows: [
      { id: 'F-1', verdict: 'working', class: 'judged' },
      { id: 'F-2', verdict: 'not-working', class: 'judged' },
      { id: 'F-3', verdict: 'working', class: 'current-behaviour' },
      { id: 'F-4', verdict: 'untested', class: 'spot-check' },
    ],
    cells: [{ key: 'open-and-watch::clip-motion', status: 'FAILED' }],
    ui: [
      { key: 'R-text-colour@main::dark', status: 'deviates', class: 'judged' },
      { key: 'R-panel-inset@main::dark', status: 'conforms', class: 'judged' },
      { key: 'R-button-radius@main::dark', status: 'deviates', class: 'inferred' },
    ],
    protected: {
      rows: ['F-1', 'F-3'],
      cells: [],
      ui: ['R-panel-inset@main::dark'],
    },
  };
  writeJson(path.join(r0Dir, 'baseline.json'), baselinePayload);
  appendEntry(r0Ledger, 'baseline', baselinePayload, tick());

  const roundsManifest = [{ round: 0, label: 'R0 (Base)', dir: 'round-0', role: 'baseline', started_at: '2026-12-05T16:40:00.000Z' }];

  let r1Dir = null;
  if (includeRound1) {
    // Rebuild app to v1.0.1 for Round 1
    fs.writeFileSync(appBin, 'SampleVideoStudio-build-v1.0.1-fixed\n');
    const buildV2 = computeBuildId(appAbs);

    r1Dir = path.join(sessionDir, 'round-1');
    const r1Ledger = path.join(r1Dir, 'ledger.jsonl');
    fs.mkdirSync(path.join(r1Dir, 'evidence'), { recursive: true });
    fs.mkdirSync(path.join(r1Dir, 'patches'), { recursive: true });

    const fixedPlayPng = path.join(r1Dir, 'evidence', 'f2-after-fixed.png');
    const r1Video = path.join(r1Dir, 'evidence', 'session.mp4');
    const uiFixedPng = path.join(r1Dir, 'evidence', 'ui-main-dark-fixed.png');
    const notesR1 = path.join(r1Dir, 'evidence', 'checker-r1.md');
    const obsF2Fixed = path.join(r1Dir, 'evidence', 'obs-f2-fixed.json');
    const patchRb = path.join(r1Dir, 'patches', 'r1-C-video-blackout-a1.diff');
    const patchOk = path.join(r1Dir, 'patches', 'r1-C-video-blackout-a2.diff');

    fs.writeFileSync(fixedPlayPng, makeSyntheticPng(180, 90, (x, y) => (x > 60 && x < 120 && y > 30 && y < 60 ? [16, 185, 129] : [24, 32, 48])));
    fs.writeFileSync(r1Video, Buffer.concat([Buffer.from('00000018667479706d703432', 'hex'), Buffer.alloc(8192, 0x77)]));
    fs.writeFileSync(uiFixedPng, makeSyntheticPng(180, 90, (x, y) => (y < 24 ? [255, 255, 255] : [28, 28, 30])));
    fs.writeFileSync(notesR1, 'Independent checker verified fixes on build v1.0.1: F-2, video playback, and header text colour all pass with zero regressions.\n');
    writeJson(obsF2Fixed, { row: 'F-2', input: 'real', after: { tree: { 'export-status': { label: 'Exported' } } }, signals: { crashes: [], hangs: [], errors: [], console_errors: [], http_errors: [], dialogs: [] }, evidence: ['f2-after-fixed.png'] });

    fs.writeFileSync(patchRb, [
      '--- a/Sources/Player/RenderLoop.swift',
      '+++ b/Sources/Player/RenderLoop.swift',
      '@@ -41,6 +41,8 @@ func presentFrame() {',
      '-    layer.drawableSize = viewport.bounds.size',
      '+    // Attempt 1: skipped drawable wait (caused F-1 Play stall)',
      '+    if currentDrawable == nil { stopPlayback(); return }',
    ].join('\n') + '\n');

    fs.writeFileSync(patchOk, [
      '--- a/Sources/Player/RenderLoop.swift',
      '+++ b/Sources/Player/RenderLoop.swift',
      '@@ -41,6 +41,10 @@ func presentFrame() {',
      '-    layer.drawableSize = viewport.bounds.size',
      '+    guard let drawable = layer.nextDrawable() else {',
      '+        retainLastPresentedTexture()',
      '+        return',
      '+    }',
      '+    present(drawable, preservingColorSpace: true)',
    ].join('\n') + '\n');

    appendEntry(r1Ledger, 'init', makeInitData(root, r1Dir, appRel, buildV2, decisionsText), tick());
    appendEntry(r1Ledger, 'phase', { round: 1, phase: 'plan', agent_role: 'coordinator', active_cause: 'C-video-blackout', detail: 'Planning Rank 1 video blackout and Rank 2/3 fixes' }, tick());

    // Fix plans + F2P proof
    appendEntry(r1Ledger, 'f2p-proof', { cause: 'C-video-blackout', ref: 'open-and-watch::clip-motion' }, tick());
    appendEntry(r1Ledger, 'fix-plan', {
      round: 1, cause: 'C-video-blackout', title: 'Playback flashes white then cuts to black hold', pillar: 'real-world',
      suspected_root_cause: 'Nil CAMetalDrawable during initial viewport layout cleared swapchain to uninitialized white then black.',
      steps: [
        { id: 'S1', text: 'Guard nil drawable in RenderLoop.presentFrame()' },
        { id: 'S2', text: 'Retain last valid presented texture across layout resize' },
        { id: 'S3', text: 'Re-run open-and-watch on clip-motion and protected row F-1' },
      ],
      files: ['Sources/Player/RenderLoop.swift'],
      around_checks: ['F-1', 'open-and-watch::clip-motion'],
      reversibility: 'easy',
    }, tick());

    appendEntry(r1Ledger, 'fix-plan', {
      round: 1, cause: 'C-export-status', title: 'Export Still Frame leaves status label at Idle', pillar: 'features',
      suspected_root_cause: 'ExportController forgot to dispatch status label update to MainActor.',
      steps: [
        { id: 'S1', text: 'Dispatch exportStatus = "Exported" on MainActor after file flush' },
        { id: 'S2', text: 'Verify F-2 machine assertion and before/after capture' },
      ],
      files: ['Sources/Export/ExportController.swift'],
      around_checks: ['F-1', 'F-2'],
      reversibility: 'easy',
    }, tick());

    appendEntry(r1Ledger, 'fix-plan', {
      round: 1, cause: 'C-header-color', title: 'Header title uses off-token blue instead of color.text', pillar: 'ui-adherence',
      suspected_root_cause: 'Hard-coded #3A9BFF literal in HeaderView.swift:28 instead of color.text token.',
      steps: [{ id: 'S1', text: 'Replace literal #3A9BFF with DesignTokens.colorText' }],
      files: ['Sources/Player/HeaderView.swift'],
      around_checks: ['R-text-colour@main::dark', 'R-panel-inset@main::dark'],
      reversibility: 'easy',
    }, tick());

    appendEntry(r1Ledger, 'fix-plan', {
      round: 1, cause: 'C-seek-drop-race', title: 'Seek flush drops queued frame (NoDroppedFrameOnSeek)', pillar: 'state-pbt',
      suspected_root_cause: 'FlushWithoutGuard clears decode queue before seek barrier completes.',
      steps: [
        { id: 'S1', text: 'Hold seek epoch lock before flushing decode queue' },
        { id: 'S2', text: 'Re-run everystate model check on PlaybackQueue.tla' },
      ],
      files: ['Sources/Player/DecodeQueue.swift'],
      around_checks: ['F-1', 'PlaybackQueue'],
      reversibility: 'moderate',
    }, tick());

    // Attempt 1 on C-video-blackout: regressed F-1 -> ROLLED BACK!
    appendEntry(r1Ledger, 'fix-attempt', {
      round: 1, cause: 'C-video-blackout', attempt: 1, max_attempts: 6, fresh_start: false,
      context: 'fixer-r1-a1', status: 'rolled_back', completed_step_ids: ['S1'],
      patch_file: patchRb, patch_sha256: sha256File(patchRb),
      files_changed: ['Sources/Player/RenderLoop.swift'], diff_summary: '+2 -1 across 1 file',
      nearby_results: [{ id: 'F-1', verdict: 'not-working', note: 'Play button reverted to Play' }],
      audit_script: { ok: true, violations: [] }, audit_reviewer: { verdict: 'reject' },
      rollback_reason: 'Regressed protected feature F-1 (Click Play stopped playback on nil drawable)',
    }, tick());

    // Attempt 2 on C-video-blackout: clean!
    appendEntry(r1Ledger, 'fix-attempt', {
      round: 1, cause: 'C-video-blackout', attempt: 2, max_attempts: 6, fresh_start: false,
      context: 'fixer-r1-a2', status: 'passed_local', completed_step_ids: ['S1', 'S2', 'S3'],
      patch_file: patchOk, patch_sha256: sha256File(patchOk),
      files_changed: ['Sources/Player/RenderLoop.swift'], diff_summary: '+5 -1 across 1 file',
      nearby_results: [{ id: 'F-1', verdict: 'working' }],
      audit_script: { ok: true, violations: [] }, audit_reviewer: { verdict: 'accept' },
    }, tick());

    // Active in-progress attempt on C-seek-drop-race (stays in Fixing!)
    appendEntry(r1Ledger, 'fix-attempt', {
      round: 1, cause: 'C-seek-drop-race', attempt: 1, max_attempts: 6, fresh_start: false,
      context: 'fixer-r1-state', status: 'started', completed_step_ids: ['S1'],
      files_changed: ['Sources/Player/DecodeQueue.swift'], diff_summary: 'Editing seek barrier…',
    }, tick());

    // Round 1 sweep results: F-1, F-2, F-3 working; open-and-watch PASSED; R-text-colour & R-panel-inset conform; PlaybackQueue still failing while fix is in progress!
    appendEntry(r1Ledger, 'feature', {
      row: 'F-1', context: 'tester-r1', input: 'real', build_id_at_record: buildV2,
      result: { verdict: 'working', strength: 'machine', machine_ok: true, checks: [{ assertion: { channel: 'tree', target: 'play-btn', property: 'label', op: 'equals', value: 'Pause' }, ok: true, expected: 'label equals "Pause"', actual: '"Pause"' }], notes: [], signal_problems: [] },
      observation_file: obsF1, observation_sha256: sha256File(obsF1),
      evidence: [{ path: beforePng, exists: true, sha256: sha256File(beforePng) }],
    }, tick());
    appendEntry(r1Ledger, 'feature', {
      row: 'F-2', context: 'tester-r1', input: 'real', build_id_at_record: buildV2,
      result: { verdict: 'working', strength: 'machine', machine_ok: true, checks: [{ assertion: { channel: 'tree', target: 'export-status', property: 'label', op: 'equals', value: 'Exported' }, ok: true, expected: 'label equals "Exported"', actual: '"Exported"' }], notes: [], signal_problems: [] },
      observation_file: obsF2Fixed, observation_sha256: sha256File(obsF2Fixed),
      evidence: [{ path: fixedPlayPng, exists: true, sha256: sha256File(fixedPlayPng) }],
    }, tick());
    appendEntry(r1Ledger, 'feature', {
      row: 'F-3', context: 'tester-r1', input: 'real', build_id_at_record: buildV2,
      result: { verdict: 'working', strength: 'machine', machine_ok: true, checks: [{ assertion: { channel: 'tree', target: 'zoom-label', property: 'label', op: 'equals', value: '125%' }, ok: true, expected: 'label equals "125%"', actual: '"125%"' }], notes: [], signal_problems: [] },
      observation_file: obsF1, observation_sha256: sha256File(obsF1),
      evidence: [{ path: beforePng, exists: true, sha256: sha256File(beforePng) }],
    }, tick());

    const r1Run = appendEntry(r1Ledger, 'run', {
      case: 'open-and-watch', media: 'clip-motion', context: 'tester-video-r1', run_dir: path.join(r1Dir, 'evidence'),
      video: r1Video, video_sha256: sha256File(r1Video), media_path: clipPath, media_sha256: clipSha, build_id_at_record: buildV2,
      telemetry: { app_path: appAbs, open_file: clipPath, capture_mode: 'display', duration_sec: 16.0, total_ticks: 640, zero_window_ticks: 0, unexpected_modal_ticks: 0, display_modeset_count: 0, drag_miss_count: 0, gesture_types: ['click'], gesture_count: 1 },
      audit: { audit_json: path.join(r1Dir, 'evidence', 'audit.json'), verdict: 'PASS', analysis_fps: 60, duration_sec: 16.0, expect_motion: true, roi: null, anomalies: [], anomalies_contact_sheet: null },
      results: [{ id: 'E1', text: 'Picture appears cleanly with zero flashes or blackouts', result: 'pass', observed: 'Smooth playback for full 16s with zero flashes', evidence: fixedPlayPng, evidence_exists: true }],
    }, tick());
    appendEntry(r1Ledger, 'run-reading', {
      run: r1Run.seq, context: 'checker-video-r1',
      results: [{ id: 'E1', text: 'Picture appears cleanly with zero flashes or blackouts', result: 'pass', observed: 'Verified clean 60fps playback', evidence: fixedPlayPng, evidence_exists: true }],
    }, tick());

    appendEntry(r1Ledger, 'ui-measurement', {
      screen: 'main', variant: 'dark', context: 'tester-ui-r1', build_id_at_record: buildV2, blocked: null,
      evidence: [{ path: uiFixedPng, exists: true, sha256: sha256File(uiFixedPng) }],
      result: {
        rules: [
          { rule: 'R-text-colour', matched: 2, measured: 2, deviations: [] },
          { rule: 'R-panel-inset', matched: 1, measured: 1, deviations: [] },
          { rule: 'R-button-radius', matched: 18, measured: 18, deviations: [{ element: 'export-btn', role: 'button', component: null, property: 'corner_radius', expected: 6, expected_token: 'radius.control', tolerance: 1, actual: 4, difference: 2, how: 'debug', sure: 'exact' }] },
        ],
      },
    }, tick());

    const r1Trace = path.join(r1Dir, 'evidence', 'PlaybackQueue-ce.jsonl');
    fs.copyFileSync(traceJsonl, r1Trace);
    appendEntry(r1Ledger, 'state-check', {
      spec_id: 'PlaybackQueue', tool: 'everystate', tier: 1, verdict: 'fail',
      build_id_at_record: buildV2,
      invariant_violated: 'NoDroppedFrameOnSeek', states_explored: 18420,
      counterexample_trace: 'evidence/PlaybackQueue-ce.jsonl', trace_steps: 5, seed: '0x7c41e20a',
      context: 'tester-state-r1',
      evidence: [{ path: r1Trace, exists: true, sha256: sha256File(r1Trace) }],
    }, tick());

    // Independent checker agrees on Round 1 -> C-video-blackout, C-export-status, C-header-color become CHECKED OFF!
    appendEntry(r1Ledger, 'verifier', {
      verdict: 'agree', model: 'selected-model', tool: 'antigravity', context: 'checker-r1',
      notes_file: notesR1, notes_sha256: sha256File(notesR1),
    }, tick());

    appendEntry(r1Ledger, 'phase', { round: 1, phase: 'fixing', agent_role: 'fixer', active_cause: 'C-seek-drop-race', detail: 'Applying seek epoch lock in DecodeQueue.swift' }, tick());

    roundsManifest.push({ round: 1, label: 'R1', dir: 'round-1', role: 'fix-round', started_at: '2026-12-05T16:45:00.000Z' });
  }

  writeJson(path.join(sessionDir, 'session.json'), {
    schema_version: 1,
    session_id: 'demo-session',
    project: '.',
    baseline_round: 'round-0',
    rounds: roundsManifest,
  });

  return {
    root,
    sessionDir,
    r0Dir,
    r1Dir,
    appAbs,
    appBin,
  };
}

/** Stream live Round 2 resolution + check-off animation events for interactive browser testing. */
function runLiveSimulation(demo) {
  const r2Dir = path.join(demo.sessionDir, 'round-2');
  const r2Ledger = path.join(r2Dir, 'ledger.jsonl');
  fs.mkdirSync(path.join(r2Dir, 'evidence'), { recursive: true });
  const liveFile = path.join(demo.r1Dir || demo.r0Dir, 'live-activity.json');

  const steps = [
    () => writeJson(liveFile, { ts: new Date().toISOString(), agent: 'fixer-state', message: 'Compiling SampleVideoStudio with seek epoch barrier…', progress_pct: 45 }),
    () => writeJson(liveFile, { ts: new Date().toISOString(), agent: 'tester-state', message: 'Running everystate model check on PlaybackQueue.tla (18,420 states)…', progress_pct: 85 }),
    () => {
      // Transition into Round 2 with PlaybackQueue PASS + checker AGREE -> live animated check-off!
      fs.writeFileSync(demo.appBin, 'SampleVideoStudio-build-v1.0.2-verified\n');
      const buildV3 = computeBuildId(demo.appAbs);
      const decisionsText = fs.readFileSync(path.join(demo.root, QA_DIR, 'owner-decisions.json'), 'utf8');
      const notesR2 = path.join(r2Dir, 'evidence', 'checker-r2.md');
      fs.writeFileSync(notesR2, 'Independent checker confirmed PlaybackQueue pass and zero regressions on build v1.0.2.\n');
      appendEntry(r2Ledger, 'init', makeInitData(demo.root, r2Dir, 'build/SampleVideoStudio.app', buildV3, decisionsText));
      appendEntry(r2Ledger, 'phase', { round: 2, phase: 'sweep', agent_role: 'tester', active_cause: 'C-seek-drop-race', detail: 'Running full Round 2 verification sweep' });
      // Copy clean results for R2, remapping run-reading.data.run to the new R2 run seq!
      const r1Entries = fs.readFileSync(path.join(demo.r1Dir, 'ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      const runSeqMap = new Map();
      for (const e of r1Entries) {
        if (e.type === 'feature' || e.type === 'run' || e.type === 'run-reading' || e.type === 'ui-measurement') {
          const data = { ...e.data, ...(e.data.build_id_at_record ? { build_id_at_record: buildV3 } : {}) };
          if (e.type === 'run') {
            const vCopy = path.join(r2Dir, 'evidence', 'session-r2.mp4');
            fs.writeFileSync(vCopy, Buffer.concat([Buffer.from('00000018667479706d703432', 'hex'), Buffer.alloc(8192, 0x88)]));
            data.video = vCopy;
            data.video_sha256 = sha256File(vCopy);
            const inserted = appendEntry(r2Ledger, 'run', data);
            runSeqMap.set(e.seq, inserted.seq);
            continue;
          }
          if (e.type === 'run-reading') {
            data.run = runSeqMap.get(e.data.run) ?? e.data.run;
          }
          appendEntry(r2Ledger, e.type, data);
        }
      }
      appendEntry(r2Ledger, 'state-check', { spec_id: 'PlaybackQueue', tool: 'everystate', tier: 1, verdict: 'pass', build_id_at_record: buildV3, states_explored: 21500, context: 'tester-state-r2', evidence: [] });
      appendEntry(r2Ledger, 'verifier', { verdict: 'agree', model: 'selected-model', tool: 'antigravity', context: 'checker-r2', notes_file: notesR2, notes_sha256: sha256File(notesR2) });
      appendEntry(r2Ledger, 'loop-exit', { round: 2, exit: 'NEEDS_YOU', summary: 'All Rank 1-3 issues verified & checked off; 1 inferred UI rule & 1 code-only row await owner decision.' });
    },
  ];

  steps.forEach((fn, idx) => {
    setTimeout(() => { try { fn(); } catch { /* ignore */ } }, (idx + 1) * 1500);
  });
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const { flags } = parseArgs(process.argv.slice(2));
  const out = typeof flags.out === 'string' ? flags.out : undefined;
  const demo = createDemoSession(out);
  if (flags.serve === true) {
    startDashboardServer({
      project: demo.root,
      session: demo.sessionDir,
      port: 'port' in flags ? Number(flags.port) : 0,
      pollIntervalMs: 500,
    }).then((handle) => {
      if (flags.json === true) {
        console.log(JSON.stringify({ ok: true, url: handle.url, port: handle.port, pid: handle.pid, project: demo.root, session: demo.sessionDir }));
      } else {
        console.log(`[mqa-demo] SampleVideoStudio dashboard running at ${handle.url}`);
      }
      if (flags['simulate-live'] === true) runLiveSimulation(demo);
    });
  } else {
    console.log(JSON.stringify({ ok: true, project: demo.root, session: demo.sessionDir, r0: demo.r0Dir, r1: demo.r1Dir }));
  }
}

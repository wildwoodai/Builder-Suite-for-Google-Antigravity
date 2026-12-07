#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, need, only } from '../gate/args.mjs';
import { QA_DIR } from '../gate/project.mjs';
import { buildDashboardState, createBuildIdCache, discoverRounds } from './state.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(HERE, 'public');

const FLOWBITE_VERSION = '4.0.2';
const CDN_ASSETS = {
  tailwind: 'https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4',
  flowbiteJs: `https://cdn.jsdelivr.net/npm/flowbite@${FLOWBITE_VERSION}/dist/flowbite.min.js`,
};

const LOOPBACK_HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
const MAX_SSE_CLIENTS = 32;
const MAX_TEXT_PREVIEW_BYTES = 512 * 1024;

const STATIC_PUBLIC = new Map([
  ['app.js', { file: 'app.js', mime: 'application/javascript; charset=utf-8' }],
  ['styles.css', { file: 'styles.css', mime: 'text/css; charset=utf-8' }],
  ['fallback.css', { file: 'fallback.css', mime: 'text/css; charset=utf-8' }],
]);

const VENDOR_FILES = new Map([
  ['vendor/tailwind-browser.js', { file: 'tailwind-browser.js', mime: 'application/javascript; charset=utf-8' }],
  ['vendor/flowbite.min.js', { file: 'flowbite.min.js', mime: 'application/javascript; charset=utf-8' }],
]);

/** Local vendor cache directory OUTSIDE scripts/ so skillHashes() stays 100% immutable. */
export function vendorCacheDir() {
  const base = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  return path.join(base, 'master-qa-loop', 'vendor', `flowbite-${FLOWBITE_VERSION}`);
}

function hasCachedVendor(name) {
  const entry = VENDOR_FILES.get(name);
  if (!entry) return false;
  const p = path.join(vendorCacheDir(), entry.file);
  try { return fs.existsSync(p) && fs.statSync(p).isFile() && fs.statSync(p).size > 0; }
  catch { return false; }
}

const BASE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

const HTML_CSP = [
  "default-src 'self'",
  "script-src 'self' https://cdn.jsdelivr.net 'unsafe-inline'",
  "style-src 'self' https://cdn.jsdelivr.net 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "font-src 'self' https://cdn.jsdelivr.net data:",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

function sendJson(res, status, obj, extraHeaders = {}, isHead = false) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    ...BASE_SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(isHead ? undefined : body);
}

function sendError(res, status, message, extraHeaders = {}, isHead = false) {
  sendJson(res, status, { ok: false, error: message }, extraHeaders, isHead);
}

/** Parse RFC 9110 single byte-range header: bytes=start-end | bytes=start- | bytes=-suffix */
function parseByteRange(rangeHeader, totalSize) {
  if (!rangeHeader || typeof rangeHeader !== 'string') return null;
  const m = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!m) return { invalid: true };
  const [, startStr, endStr] = m;
  if (startStr === '' && endStr === '') return { invalid: true };
  if (totalSize === 0) return { invalid: true };

  let start;
  let end;
  if (startStr === '') {
    const suffix = Number(endStr);
    if (!Number.isInteger(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    end = endStr === '' ? totalSize - 1 : Math.min(Number(endStr), totalSize - 1);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || start >= totalSize) {
      return { invalid: true };
    }
  }
  return { start, end, invalid: false };
}

/** Stream registered evidence media with HTTP 206 Partial Content support and XSS defenses. */
function serveMedia(req, res, entry, urlObj, isHead) {
  const headers = {
    ...BASE_SECURITY_HEADERS,
    'Content-Type': entry.mime,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=30',
  };
  if (entry.attachment) {
    headers['Content-Disposition'] = `attachment; filename="${path.basename(entry.absPath).replace(/["\\\r\n]/g, '_')}"`;
  }

  // Optional bounded text preview mode for logs, patches, and JSONL traces
  if (urlObj.searchParams.get('preview') === '1' && entry.mime.startsWith('text/') || (urlObj.searchParams.get('preview') === '1' && entry.mime.startsWith('application/json'))) {
    const readLen = Math.min(entry.size, MAX_TEXT_PREVIEW_BYTES);
    const truncated = entry.size > MAX_TEXT_PREVIEW_BYTES;
    const buf = Buffer.alloc(readLen);
    const fd = fs.openSync(entry.absPath, 'r');
    try { fs.readSync(fd, buf, 0, readLen, 0); }
    finally { fs.closeSync(fd); }
    const suffix = truncated ? '\n\n... [preview truncated at 512 KiB] ...\n' : '';
    const out = Buffer.concat([buf, Buffer.from(suffix, 'utf8')]);
    headers['Content-Length'] = out.length;
    headers['X-MQA-Truncated'] = truncated ? '1' : '0';
    res.writeHead(200, headers);
    res.end(isHead ? undefined : out);
    return;
  }

  const rangeHeader = req.headers.range;
  if (rangeHeader) {
    const parsed = parseByteRange(rangeHeader, entry.size);
    if (!parsed || parsed.invalid) {
      res.writeHead(416, { ...BASE_SECURITY_HEADERS, 'Content-Range': `bytes */${entry.size}` });
      res.end();
      return;
    }
    const chunkLen = parsed.end - parsed.start + 1;
    res.writeHead(206, {
      ...headers,
      'Content-Range': `bytes ${parsed.start}-${parsed.end}/${entry.size}`,
      'Content-Length': chunkLen,
    });
    if (isHead) { res.end(); return; }
    const stream = fs.createReadStream(entry.absPath, { start: parsed.start, end: parsed.end });
    stream.on('error', () => { if (!res.writableEnded) res.end(); });
    stream.pipe(res);
    return;
  }

  res.writeHead(200, { ...headers, 'Content-Length': entry.size });
  if (isHead) { res.end(); return; }
  const stream = fs.createReadStream(entry.absPath);
  stream.on('error', () => { if (!res.writableEnded) res.end(); });
  stream.pipe(res);
}

/** Render index.html with Tier 1 (cached vendor) or Tier 2 (CDN) script/style URLs. */
function renderIndexHtml() {
  const raw = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  const twSrc = hasCachedVendor('vendor/tailwind-browser.js') ? '/assets/vendor/tailwind-browser.js' : CDN_ASSETS.tailwind;
  const fbJs = hasCachedVendor('vendor/flowbite.min.js') ? '/assets/vendor/flowbite.min.js' : CDN_ASSETS.flowbiteJs;
  return raw
    .replace('{{TAILWIND_SRC}}', twSrc)
    .replace('{{FLOWBITE_JS_SRC}}', fbJs);
}

/**
 * Start the zero-dependency local HTTP + SSE dashboard server on 127.0.0.1.
 */
export async function startDashboardServer({
  project,
  run = null,
  session = null,
  against = null,
  port = 0,
  pollIntervalMs = 1500,
  idleTimeoutSec = 0,
  noWatch = false,
  deps = {},
} = {}) {
  if (!project) throw new Error('missing required option: project');
  if (!run && !session) throw new Error('either run or session must be provided');
  const parsedPort = Number(port);
  if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
    throw new Error(`invalid --port "${port}": must be 0 or 1..65535`);
  }

  const projectRoot = path.resolve(project);
  const runDir = run ? path.resolve(run) : null;
  const sessionDir = session ? path.resolve(session) : null;
  const againstDir = against ? path.resolve(against) : null;
  const startedAt = Date.now();
  const buildIdCache = createBuildIdCache();

  let current = buildDashboardState({ projectRoot, runDir, sessionDir, againstDir, deps, buildIdCache });
  let lastChangeAt = Date.now();
  const sseClients = new Set();
  const dirWatchers = new Map();
  let debounceTimer = null;
  let retryTimer = null;
  let pollTimer = null;
  let heartbeatTimer = null;
  let idleTimer = null;
  let closed = false;

  function broadcastState(state) {
    const payload = `id: ${state.state_hash}\nevent: state\ndata: ${JSON.stringify(state)}\n\n`;
    for (const res of sseClients) {
      try {
        if (!res.writableEnded && !res.destroyed) res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  function syncDirectoryWatchers() {
    if (noWatch || closed) return;
    const discovered = discoverRounds({ runDir, sessionDir, againstDir });
    const want = new Set([
      path.join(projectRoot, QA_DIR),
      discovered.sessionDir,
      discovered.baselineDir,
      runDir,
      ...discovered.rounds.map((r) => r.dir),
    ].filter((d) => {
      if (!d) return false;
      try { return fs.existsSync(d) && fs.statSync(d).isDirectory(); }
      catch { return false; }
    }));

    for (const [dir, w] of dirWatchers) {
      if (!want.has(dir)) {
        try { w.close(); } catch { /* ignore */ }
        dirWatchers.delete(dir);
      }
    }
    for (const dir of want) {
      if (dirWatchers.has(dir)) continue;
      try {
        const watcher = fs.watch(dir, { persistent: false }, () => scheduleRefresh());
        watcher.on('error', () => {
          try { watcher.close(); } catch { /* ignore */ }
          dirWatchers.delete(dir);
        });
        dirWatchers.set(dir, watcher);
      } catch {
        // Polling fallback keeps updates alive even if fs.watch fails
      }
    }
  }

  function refreshNow(attempt = 0) {
    if (closed) return current.state;
    try {
      const next = buildDashboardState({ projectRoot, runDir, sessionDir, againstDir, deps, buildIdCache });
      // Tolerant mid-append JSONL handling: if a fresh JSON parse failure just appeared, retry briefly before surfacing
      const hasJsonParseErr = (next.state.integrity?.integrity_lines || []).some((l) => l.includes('is not valid JSON'));
      if (hasJsonParseErr && attempt < 3) {
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => refreshNow(attempt + 1), 50);
        return current.state;
      }
      const changed = next.state.state_hash !== current.state.state_hash;
      current = next;
      syncDirectoryWatchers();
      if (changed) {
        lastChangeAt = Date.now();
        broadcastState(current.state);
      }
      return current.state;
    } catch {
      if (attempt < 3) {
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => refreshNow(attempt + 1), 50);
      }
      return current.state;
    }
  }

  function scheduleRefresh() {
    if (closed) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => refreshNow(0), 80);
  }

  const server = http.createServer((req, res) => {
    // 1. Host Header Guard (prevent DNS rebinding)
    const host = req.headers.host || '';
    if (host && !LOOPBACK_HOST_RE.test(host)) {
      sendError(res, 403, 'Forbidden host header');
      return;
    }

    // 2. Strictly read-only HTTP methods
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendError(res, 405, 'Dashboard is strictly read-only; only GET and HEAD are allowed', { Allow: 'GET, HEAD' });
      return;
    }
    const isHead = req.method === 'HEAD';

    let urlObj;
    try {
      urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      sendError(res, 400, 'Malformed request URL', {}, isHead);
      return;
    }
    const pathname = urlObj.pathname;

    // Route: GET /favicon.ico (avoid spurious browser 404 console noise)
    if (pathname === '/favicon.ico') {
      res.writeHead(204, BASE_SECURITY_HEADERS);
      res.end();
      return;
    }

    // Route: GET /
    if (pathname === '/' || pathname === '/index.html') {
      const html = renderIndexHtml();
      res.writeHead(200, {
        ...BASE_SECURITY_HEADERS,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': HTML_CSP,
        'Cache-Control': 'no-cache',
        'Content-Length': Buffer.byteLength(html),
      });
      res.end(isHead ? undefined : html);
      return;
    }

    // Route: GET /assets/<allowlisted>
    if (pathname.startsWith('/assets/')) {
      const rel = pathname.slice('/assets/'.length);
      if (STATIC_PUBLIC.has(rel)) {
        const meta = STATIC_PUBLIC.get(rel);
        const abs = path.join(PUBLIC_DIR, meta.file);
        const buf = fs.readFileSync(abs);
        res.writeHead(200, {
          ...BASE_SECURITY_HEADERS,
          'Content-Type': meta.mime,
          'Cache-Control': 'no-cache',
          'Content-Length': buf.length,
        });
        res.end(isHead ? undefined : buf);
        return;
      }
      if (VENDOR_FILES.has(rel) && hasCachedVendor(rel)) {
        const meta = VENDOR_FILES.get(rel);
        const abs = path.join(vendorCacheDir(), meta.file);
        const buf = fs.readFileSync(abs);
        res.writeHead(200, {
          ...BASE_SECURITY_HEADERS,
          'Content-Type': meta.mime,
          'Cache-Control': 'public, max-age=86400',
          'Content-Length': buf.length,
        });
        res.end(isHead ? undefined : buf);
        return;
      }
      sendError(res, 404, 'Asset not found', {}, isHead);
      return;
    }

    // Route: GET /api/state
    if (pathname === '/api/state') {
      if (urlObj.searchParams.get('refresh') === '1') refreshNow(0);
      const etag = `"${current.state.state_hash}"`;
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ...BASE_SECURITY_HEADERS, ETag: etag });
        res.end();
        return;
      }
      sendJson(res, 200, current.state, { ETag: etag }, isHead);
      return;
    }

    // Route: GET /api/events (SSE stream)
    if (pathname === '/api/events') {
      if (isHead) {
        res.writeHead(200, { ...BASE_SECURITY_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.end();
        return;
      }
      req.socket.setTimeout(0);
      req.socket.setNoDelay(true);
      res.writeHead(200, {
        ...BASE_SECURITY_HEADERS,
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders?.();

      if (sseClients.size >= MAX_SSE_CLIENTS) {
        const oldest = sseClients.values().next().value;
        if (oldest) {
          sseClients.delete(oldest);
          try { oldest.end(); } catch { /* ignore */ }
        }
      }
      sseClients.add(res);
      res.write(`id: ${current.state.state_hash}\nevent: state\ndata: ${JSON.stringify(current.state)}\n\n`);

      const cleanup = () => { sseClients.delete(res); };
      req.on('close', cleanup);
      res.on('error', cleanup);
      return;
    }

    // Route: GET /api/media/<16-hex-token> (zero path parameters!)
    if (pathname.startsWith('/api/media/')) {
      const token = pathname.slice('/api/media/'.length);
      if (token.includes('/') || token.includes('..') || !/^[0-9a-f]{16}$/.test(token)) {
        sendError(res, 404, 'Media token not found', {}, isHead);
        return;
      }
      const entry = current.registry.resolve(token);
      if (!entry) {
        sendError(res, 404, 'Media token not found', {}, isHead);
        return;
      }
      serveMedia(req, res, entry, urlObj, isHead);
      return;
    }

    // Route: GET /api/health
    if (pathname === '/api/health') {
      sendJson(res, 200, {
        ok: true,
        pid: process.pid,
        port: server.address()?.port ?? parsedPort,
        mode: current.state.mode,
        run_dir: runDir,
        session_dir: sessionDir,
        ledger_entries: current.state.ledger_feed.length,
        media_tokens: current.registry.size(),
        clients: sseClients.size,
        uptime_sec: Math.round((Date.now() - startedAt) / 1000),
      }, {}, isHead);
      return;
    }

    sendError(res, 404, 'Not found', {}, isHead);
  });

  // Critical Node 24 SSE fix: default requestTimeout (300s) would kill SSE sockets!
  server.requestTimeout = 0;
  server.keepAliveTimeout = 65_000;

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(parsedPort, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const boundPort = server.address().port;
  const url = `http://127.0.0.1:${boundPort}`;

  syncDirectoryWatchers();
  if (!noWatch && pollIntervalMs > 0) {
    pollTimer = setInterval(() => refreshNow(0), pollIntervalMs);
    pollTimer.unref?.();
  }
  heartbeatTimer = setInterval(() => {
    for (const res of sseClients) {
      try {
        if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n');
      } catch {
        sseClients.delete(res);
      }
    }
  }, 15_000);
  heartbeatTimer.unref?.();

  if (Number(idleTimeoutSec) > 0) {
    const limitMs = Number(idleTimeoutSec) * 1000;
    idleTimer = setInterval(() => {
      if (sseClients.size === 0 && Date.now() - lastChangeAt > limitMs) {
        close();
      }
    }, Math.min(5000, Math.max(500, limitMs / 2)));
    idleTimer.unref?.();
  }

  async function close() {
    if (closed) return;
    closed = true;
    clearTimeout(debounceTimer);
    clearTimeout(retryTimer);
    clearInterval(pollTimer);
    clearInterval(heartbeatTimer);
    clearInterval(idleTimer);
    for (const w of dirWatchers.values()) {
      try { w.close(); } catch { /* ignore */ }
    }
    dirWatchers.clear();
    for (const res of sseClients) {
      try { res.end(); } catch { /* ignore */ }
    }
    sseClients.clear();
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return {
    url,
    port: boundPort,
    pid: process.pid,
    mode: current.state.mode,
    run: runDir,
    session: sessionDir,
    server,
    getState: () => current.state,
    refreshNow: () => refreshNow(0),
    close,
  };
}

/** Optional one-time offline asset caching into ~/.cache/master-qa-loop/vendor/ (outside scripts/). */
async function cacheVendorAssets(log) {
  const dir = vendorCacheDir();
  fs.mkdirSync(dir, { recursive: true });
  const pairs = [
    ['tailwind-browser.js', CDN_ASSETS.tailwind],
    ['flowbite.min.js', CDN_ASSETS.flowbiteJs],
  ];
  for (const [filename, srcUrl] of pairs) {
    const resp = await fetch(srcUrl);
    if (!resp.ok) throw new Error(`failed to fetch ${srcUrl}: HTTP ${resp.status}`);
    const buf = Buffer.from(await resp.arrayBuffer());
    const tmp = path.join(dir, `${filename}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, path.join(dir, filename));
  }
  log(`[mqa] cached Flowbite ${FLOWBITE_VERSION} + Tailwind v4 assets to ${dir}`);
}

/**
 * CLI command handler compatible with scripts/mqa.mjs COMMANDS registry.
 */
export async function cmdDashboard(flags, deps = { log: (l) => console.log(l) }) {
  only(flags, 'project', 'run', 'session', 'against', 'port', 'json', 'no-watch', 'idle-timeout', 'cache-assets');
  if (flags['cache-assets'] === true) {
    await cacheVendorAssets(deps.log);
    return 0;
  }
  need(flags, 'project');
  if (!flags.run && !flags.session) {
    throw new Error('missing required option(s): --run or --session');
  }
  if ('run' in flags) need(flags, 'run');
  if ('session' in flags) need(flags, 'session');
  if ('against' in flags) need(flags, 'against');
  if ('port' in flags) need(flags, 'port');
  if ('idle-timeout' in flags) need(flags, 'idle-timeout');
  if ('json' in flags && flags.json !== true) throw new Error('--json takes no value');
  if ('no-watch' in flags && flags['no-watch'] !== true) throw new Error('--no-watch takes no value');

  const handle = await startDashboardServer({
    project: flags.project,
    run: flags.run || null,
    session: flags.session || null,
    against: flags.against || null,
    port: 'port' in flags ? Number(flags.port) : 0,
    noWatch: flags['no-watch'] === true,
    idleTimeoutSec: 'idle-timeout' in flags ? Number(flags['idle-timeout']) : 0,
    deps,
  });

  const shutdownPromise = new Promise((resolve) => {
    const stop = async () => {
      await handle.close();
      resolve();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });

  if (flags.json === true) {
    deps.log(JSON.stringify({
      ok: true,
      url: handle.url,
      port: handle.port,
      pid: handle.pid,
      mode: handle.mode,
      run: handle.run,
      session: handle.session,
    }));
  } else {
    deps.log(`[mqa] live QA dashboard running at ${handle.url} (pid ${handle.pid}, mode ${handle.mode})`);
    deps.log('[mqa] press Ctrl+C to stop');
  }

  await shutdownPromise;
  return 0;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  if (positional.length > 0) {
    console.error(`[mqa] ERROR: unexpected argument "${positional[0]}"`);
    process.exit(1);
  }
  cmdDashboard(flags).catch((err) => {
    console.error(`[mqa] ERROR: ${err.message}`);
    process.exit(1);
  });
}

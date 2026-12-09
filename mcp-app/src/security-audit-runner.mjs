/**
 * security-audit-runner.mjs — Strictly Defensive, SSRF-Safe Website Security Audit Runner
 *
 * Bridges Builder Suite's `4. Security Audit (Web Apps Only)` module to the bundled
 * Python `audit_website.py` engine with:
 *  - Strict URL validation (`https:` only for remote targets; loopback `localhost` /
 *    `127.0.0.1` rejected by default unless `{ allowLocalDev: true }` is explicitly
 *    passed; obfuscated IPv4, non-RFC1123 hostnames, cloud metadata, link-local,
 *    RFC1918, CGNAT, ULA/NAT64/IPv4-mapped IPv6, credentials, and control chars blocked)
 *  - Exact same-origin (scheme + host + port) enforcement for up to 5 `extraUrls`
 *  - Zero shell interpolation (`execFileSync` with `shell: false`)
 *  - Atomic file staging strictly inside `outDir` (`projects/<scopeKey>/security-audit/`)
 *  - Exact `models.py` parity scoring, grading, and secret redaction helpers
 */

import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";

export const SEVERITY_ORDER = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"];

export const SEVERITY_PENALTIES = {
  CRITICAL: 22,
  HIGH: 12,
  MEDIUM: 5,
  LOW: 2,
  INFO: 0,
};

export const DOMAIN_LABELS = {
  access_control: "Access Control & SSRF (A01)",
  misconfiguration: "Security Misconfiguration & Headers (A02)",
  supply_chain: "Supply Chain & CI/CD (A03)",
  crypto_secrets: "Cryptography & Secrets (A04)",
  injection_xss: "Injection & Client-Side Security (A05)",
  design_logic: "Secure Design, API & Webhooks (A06)",
  auth_sessions: "Authentication & Session Security (A07)",
  integrity: "Software & Data Integrity (A08)",
  logging_monitoring: "Logging, Alerting & Privacy (A09)",
  resilience_errors: "Exception Handling & Fail-Safe Design (A10)",
  transport_dns: "Transport (TLS) & Domain/DNS Security",
  ai_endpoints: "AI / LLM Endpoint Security",
};

const SEVERITY_RANK = Object.fromEntries(SEVERITY_ORDER.map((s, i) => [s, i]));
const CONFIDENCE_RANK = { HIGH: 0, MEDIUM: 1, LOW: 2 };

const BLOCKED_EXACT_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog",
  "metadata.azure.internal",
  "metadata.azure.com",
  "metadata",
  "instance-data",
  "169.254.169.254",
  "169.254.170.2",
  "100.100.100.200",
  "0.0.0.0",
  "::",
  "::1",
  "localhost.localdomain",
]);

const RFC1123_HOSTNAME_RE =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

const IPV4_NUMBER_PART_RE = /^(?:0x[0-9a-f]*|\d+)$/i;
const CANONICAL_IPV4_OCTET_RE = /^(?:0|[1-9]\d{0,2})$/;

const BLOCKED_HOST_SUFFIXES = [
  ".metadata.google.internal",
  ".metadata.azure.internal",
  ".internal",
  ".local",
  ".localhost",
];

const MAX_URL_LEN = 2048;
const MAX_EXTRA_URLS = 5;
const RUNNER_TIMEOUT_MS = 120_000;
const RUNNER_MAX_BUFFER = 16 * 1024 * 1024;
const MAX_SYMLINK_HOPS = 16;

let cachedPythonCmd = null;

function resolvePythonCommand() {
  if (cachedPythonCmd) return cachedPythonCmd;
  const candidates =
    process.platform === "win32"
      ? [
          { bin: "python", prefix: [] },
          { bin: "py", prefix: ["-3"] },
          { bin: "python3", prefix: [] },
        ]
      : [
          { bin: "python3", prefix: [] },
          { bin: "python", prefix: [] },
        ];
  for (const cand of candidates) {
    try {
      execFileSync(cand.bin, [...cand.prefix, "--version"], {
        encoding: "utf8",
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 3000,
      });
      cachedPythonCmd = cand;
      return cand;
    } catch {
      // try next candidate
    }
  }
  return candidates[0];
}

function canonicalPathLocal(p) {
  if (!p || typeof p !== "string") return "";
  const trimmed = p.trim();
  if (!trimmed || trimmed.includes("\0")) return "";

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
        if (err && err.code === "ELOOP") return "";
        return path.normalize(path.join(next, ...segments.slice(i + 1)));
      }

      if (lst.isSymbolicLink()) {
        symlinkCount += 1;
        if (symlinkCount > MAX_SYMLINK_HOPS) return "";
        let linkTarget;
        try {
          linkTarget = fs.readlinkSync(next);
        } catch {
          return "";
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
      try {
        return fs.realpathSync(built);
      } catch {
        return path.normalize(built);
      }
    }
  }
}

function isInsideDir(targetPath, rootDir) {
  const root = canonicalPathLocal(rootDir);
  const target = canonicalPathLocal(targetPath);
  if (!root || !target) return false;
  const cmpRoot = process.platform === "win32" || process.platform === "darwin" ? root.toLowerCase() : root;
  const cmpTarget = process.platform === "win32" || process.platform === "darwin" ? target.toLowerCase() : target;
  const rel = path.relative(cmpRoot, cmpTarget);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function isBlockedIpv4(ip) {
  const parts = ip.split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 127) return true; // 127.0.0.0/8 loopback (127.0.0.1 handled explicitly before this)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT & Alibaba metadata 100.100.100.200
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1 (RFC 5737)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2 (RFC 5737)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3 (RFC 5737)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function expandIpv6Groups(rawIp) {
  const zoneIdx = rawIp.indexOf("%");
  const ip = zoneIdx >= 0 ? rawIp.slice(0, zoneIdx) : rawIp;

  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:169.254.169.254) into two hex groups
  let normalized = ip.toLowerCase();
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon >= 0 && normalized.slice(lastColon + 1).includes(".")) {
    const v4Part = normalized.slice(lastColon + 1);
    if (!net.isIPv4(v4Part)) return null;
    const octets = v4Part.split(".").map((n) => Number(n));
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 0) return null;

  const full = [...left, ...Array(missing).fill("0"), ...right];
  if (full.length !== 8) return null;

  const groups = [];
  for (const hex of full) {
    if (!/^[0-9a-f]{1,4}$/.test(hex)) return null;
    groups.push(parseInt(hex, 16));
  }
  return groups;
}

function isBlockedIpv6(ip) {
  const g = expandIpv6Groups(ip);
  if (!g) return true;

  // :: (unspecified) and ::1 (loopback — blocked unless explicit `localhost` hostname)
  const firstSevenZero = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0;
  if (firstSevenZero && (g[7] === 0 || g[7] === 1)) return true;

  // IPv4-mapped IPv6 ::ffff:0:0/96 & SIIT IPv4-translated ::ffff:0:0:0/96
  const isV4Mapped = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff;
  const isV4Translated = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0;
  if (isV4Mapped || isV4Translated) {
    return true;
  }

  // 6to4 (2002::/16) and Teredo (2001:0000::/32) tunneling prefixes
  if (g[0] === 0x2002 || (g[0] === 0x2001 && g[1] === 0)) return true;

  // IPv4-compatible IPv6 ::/96
  const isV4Compat = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  if (isV4Compat) return true;

  // NAT64 well-known prefix 64:ff9b::/96 or 64:ff9b:1::/48
  if (g[0] === 0x0064 && g[1] === 0xff9b) return true;

  // Discard prefix 100::/64
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;

  // Documentation prefix 2001:db8::/32
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true;

  // Unique local addresses fc00::/7 (includes AWS IPv6 IMDS fd00:ec2::254)
  if ((g[0] & 0xfe00) === 0xfc00) return true;

  // Link-local fe80::/10 and deprecated site-local fec0::/10
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true;

  // Multicast ff00::/8
  if ((g[0] & 0xff00) === 0xff00) return true;

  return false;
}

function isCanonicalIpv4Literal(host) {
  if (!host || host.endsWith(".")) return false;
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => {
    if (!CANONICAL_IPV4_OCTET_RE.test(p)) return false;
    const n = Number(p);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

function isObfuscatedOrNonCanonicalIpv4(rawHost) {
  if (!rawHost) return false;
  const hadTrailingDot = rawHost.endsWith(".");
  const stripped = hadTrailingDot ? rawHost.slice(0, -1) : rawHost;
  if (!stripped || stripped.endsWith(".")) return false;

  const parts = stripped.split(".");
  if (parts.length < 1 || parts.length > 4) return false;
  // Every label is decimal, octal (leading zero), or hex (0x...) — WHATWG/inet_aton IPv4 syntax
  if (!parts.every((p) => IPV4_NUMBER_PART_RE.test(p))) {
    return false;
  }
  // Only canonical dotted-quad without trailing dot or leading zeros is non-obfuscated
  if (hadTrailingDot) return true;
  return !isCanonicalIpv4Literal(stripped);
}

/**
 * Extract the raw authority host substring directly from `trimmed` BEFORE `new URL()`
 * normalizes decimal/hex/octal/short IPv4, percent-encoding, or Unicode NFKC forms.
 */
function parseRawAuthorityHost(trimmed) {
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.*)$/.exec(trimmed);
  if (!schemeMatch) {
    throw new Error(`Invalid audit URL format: "${trimmed.slice(0, 120)}".`);
  }
  const rawScheme = schemeMatch[1].toLowerCase();
  if (rawScheme !== "http" && rawScheme !== "https") {
    throw new Error(
      `Disallowed URL scheme "${rawScheme}:". Only https:// (or http://localhost / http://127.0.0.1 when allowLocalDev is enabled) is permitted.`
    );
  }

  const rest = schemeMatch[2];
  const authEnd = /[/?#\\]/.exec(rest);
  if (authEnd && rest[authEnd.index] === "\\") {
    throw new Error("Audit URL must not contain backslashes in the authority section.");
  }
  const rawAuthority = authEnd ? rest.slice(0, authEnd.index) : rest;
  if (!rawAuthority) {
    throw new Error("Audit URL is missing a valid hostname.");
  }
  if (rawAuthority.includes("@")) {
    throw new Error("Audit URL must not contain embedded username or password credentials.");
  }
  if (rawAuthority.includes("%")) {
    throw new Error("Audit URL hostname must not contain percent-encoded characters.");
  }

  if (rawAuthority.startsWith("[")) {
    const closeIdx = rawAuthority.indexOf("]");
    if (closeIdx < 0) {
      throw new Error(`Invalid IPv6 host literal in audit URL: "${trimmed.slice(0, 120)}".`);
    }
    const ipv6Host = rawAuthority.slice(1, closeIdx).toLowerCase();
    const afterBracket = rawAuthority.slice(closeIdx + 1);
    if (afterBracket !== "") {
      if (!/^:[0-9]{1,5}$/.test(afterBracket)) {
        throw new Error(`Invalid port syntax in audit URL: "${trimmed.slice(0, 120)}".`);
      }
      const portStr = afterBracket.slice(1);
      const portNum = Number(portStr);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
        throw new Error(`Port out of range in audit URL: "${portStr}".`);
      }
    }
    return { rawScheme, rawHost: ipv6Host, isBracketedIpv6: true };
  }

  const colonIdx = rawAuthority.indexOf(":");
  let rawHost = rawAuthority;
  if (colonIdx >= 0) {
    if (rawAuthority.indexOf(":", colonIdx + 1) >= 0) {
      throw new Error(`Invalid unbracketed colon in audit URL host: "${trimmed.slice(0, 120)}".`);
    }
    const portStr = rawAuthority.slice(colonIdx + 1);
    if (portStr !== "" && !/^[0-9]{1,5}$/.test(portStr)) {
      throw new Error(`Invalid port in audit URL: "${trimmed.slice(0, 120)}".`);
    }
    if (portStr !== "") {
      const portNum = Number(portStr);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
        throw new Error(`Port out of range in audit URL: "${portStr}".`);
      }
    }
    rawHost = rawAuthority.slice(0, colonIdx);
  }

  if (!rawHost) {
    throw new Error("Audit URL is missing a valid hostname.");
  }
  return { rawScheme, rawHost: rawHost.toLowerCase(), isBracketedIpv6: false };
}

/**
 * Strictly validate a target audit URL against SSRF, unsafe schemes, obfuscated IPv4,
 * non-RFC1123 hostnames (preventing `dig` argument injection), credentials, control
 * characters, cloud metadata endpoints, and private/link-local/loopback addresses.
 *
 * By default (`opts.allowLocalDev` defaults to `false`), ALL loopback/private/link-local/
 * CGNAT/ULA/NAT64/IPv4-mapped targets and `http://` URLs are rejected.
 * Only when `opts.allowLocalDev === true` are strictly canonical literal `localhost` or
 * `127.0.0.1` targets permitted over `http://` or `https://` (obfuscated IPv4 and
 * trailing-dot aliases like `127.0.0.1.` / `localhost.` remain strictly rejected).
 *
 * Returns a clean normalized URL string or throws a descriptive Error.
 */
export function validateAuditUrl(rawUrl, opts = {}) {
  if (typeof rawUrl !== "string") {
    throw new Error("Audit URL must be a string.");
  }
  const allowLocalDev = Boolean(opts && opts.allowLocalDev === true);
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error("Audit URL cannot be empty.");
  }
  if (trimmed.length > MAX_URL_LEN) {
    throw new Error(`Audit URL exceeds maximum length (${MAX_URL_LEN} characters).`);
  }
  if (/[\x00-\x1f\x7f\s]/.test(trimmed)) {
    throw new Error("Audit URL must not contain whitespace, NUL bytes, or control characters.");
  }

  // Parse and validate raw authority BEFORE `new URL()` normalizes obfuscated hosts
  const { rawScheme, rawHost, isBracketedIpv6 } = parseRawAuthorityHost(trimmed);

  if (rawHost.startsWith("-") || rawHost.startsWith("+") || rawHost.startsWith("@")) {
    throw new Error(`Invalid audit hostname starting with disallowed character: "${rawHost}".`);
  }

  if (isBracketedIpv6) {
    if (!net.isIPv6(rawHost)) {
      throw new Error(`Invalid IPv6 address in audit URL: "${rawHost}".`);
    }
    if (isBlockedIpv6(rawHost)) {
      throw new Error(`Blocked private, link-local, loopback, IPv4-mapped, NAT64, or reserved IPv6 target: "${rawHost}".`);
    }
  } else {
    // Reject trailing-dot localhost or IPv4 aliases (e.g. `127.0.0.1.`, `localhost.`)
    const hadTrailingDot = rawHost.endsWith(".");
    const hostNoDot = hadTrailingDot ? rawHost.slice(0, -1) : rawHost;
    if (!hostNoDot || hostNoDot.endsWith(".")) {
      throw new Error(`Invalid hostname syntax: "${rawHost}".`);
    }
    if (hadTrailingDot && (hostNoDot === "localhost" || isCanonicalIpv4Literal(hostNoDot) || net.isIPv4(hostNoDot))) {
      throw new Error(`Blocked trailing-dot loopback or IPv4 alias: "${rawHost}".`);
    }
    if (isObfuscatedOrNonCanonicalIpv4(rawHost)) {
      throw new Error(`Blocked obfuscated or non-canonical IPv4 host: "${rawHost}".`);
    }
    if (!isCanonicalIpv4Literal(rawHost)) {
      if (hostNoDot.length > 253 || !RFC1123_HOSTNAME_RE.test(hostNoDot)) {
        throw new Error(`Invalid non-RFC1123 hostname in audit URL: "${rawHost}".`);
      }
    }
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid audit URL format: "${trimmed.slice(0, 120)}".`);
  }

  if (parsed.username || parsed.password) {
    throw new Error("Audit URL must not contain embedded username or password credentials.");
  }

  const parsedHost = (parsed.hostname || "").toLowerCase();
  const parsedHostClean = parsedHost.replace(/^\[|\]$/g, "");
  const hostNoDot = parsedHostClean.replace(/\.+$/, "");
  if (!hostNoDot) {
    throw new Error("Audit URL is missing a valid hostname.");
  }

  // Catch any residual WHATWG IPv4 normalization discrepancy
  if (!isBracketedIpv6 && net.isIPv4(parsedHostClean) && rawHost !== parsedHostClean) {
    throw new Error(`Blocked obfuscated or non-canonical IPv4 host: "${rawHost}".`);
  }

  const isExactCanonicalLocalDev =
    !isBracketedIpv6 && (rawHost === "localhost" || rawHost === "127.0.0.1");
  const isAllowedLocalDev = allowLocalDev && isExactCanonicalLocalDev;

  if (rawScheme === "http" || parsed.protocol === "http:") {
    if (!isAllowedLocalDev) {
      throw new Error(
        `Insecure scheme "http:" is blocked for "${rawHost}". Use https:// for remote websites (http:// requires allowLocalDev: true with strictly canonical localhost or 127.0.0.1).`
      );
    }
  } else if (parsed.protocol !== "https:") {
    throw new Error(
      `Disallowed URL scheme "${parsed.protocol}". Only https:// (or http://localhost / http://127.0.0.1 when allowLocalDev is enabled) is permitted.`
    );
  }

  if (!isAllowedLocalDev) {
    if (BLOCKED_EXACT_HOSTS.has(hostNoDot) || BLOCKED_EXACT_HOSTS.has(rawHost)) {
      throw new Error(`Blocked SSRF / loopback / metadata / reserved host: "${rawHost}".`);
    }
    if (BLOCKED_HOST_SUFFIXES.some((sfx) => hostNoDot.endsWith(sfx))) {
      throw new Error(`Blocked internal/local hostname suffix: "${rawHost}".`);
    }

    if (net.isIPv4(parsedHostClean)) {
      if (isBlockedIpv4(parsedHostClean)) {
        throw new Error(`Blocked private, link-local, loopback, or reserved IPv4 target: "${parsedHostClean}".`);
      }
    } else if (net.isIPv6(parsedHostClean)) {
      if (isBlockedIpv6(parsedHostClean)) {
        throw new Error(`Blocked private, link-local, loopback, or reserved IPv6 target: "${parsedHostClean}".`);
      }
    } else if (!hostNoDot.includes(".")) {
      throw new Error(`Blocked single-label internal hostname: "${rawHost}". Provide a full domain name.`);
    }
  }

  parsed.hash = "";
  return parsed.toString();
}

/**
 * Validate up to 5 additional same-origin URLs against `baseUrl`.
 * Every extra URL must pass `validateAuditUrl` and match `baseUrl`'s exact scheme + host + port.
 */
export function validateExtraUrls(baseUrl, extraUrls, opts = {}) {
  if (extraUrls === undefined || extraUrls === null) return [];
  if (!Array.isArray(extraUrls)) {
    throw new Error("extraUrls must be an array of URL strings.");
  }
  const nonEmpty = extraUrls
    .map((u) => (typeof u === "string" ? u.trim() : ""))
    .filter(Boolean);

  if (nonEmpty.length === 0) return [];
  if (nonEmpty.length > MAX_EXTRA_URLS) {
    throw new Error(`At most ${MAX_EXTRA_URLS} extraUrls are permitted per audit (received ${nonEmpty.length}).`);
  }
  if (!baseUrl || !String(baseUrl).trim()) {
    throw new Error("A primary liveUrl is required when extraUrls are supplied.");
  }

  const urlOpts = { allowLocalDev: Boolean(opts && opts.allowLocalDev === true) };
  const validBase = validateAuditUrl(baseUrl, urlOpts);
  const baseParsed = new URL(validBase);
  const baseHost = baseParsed.host.toLowerCase();
  const baseProtocol = baseParsed.protocol.toLowerCase();

  const seen = new Set([validBase]);
  const out = [];
  for (const raw of nonEmpty) {
    const clean = validateAuditUrl(raw, urlOpts);
    const parsed = new URL(clean);
    if (parsed.protocol.toLowerCase() !== baseProtocol || parsed.host.toLowerCase() !== baseHost) {
      throw new Error(
        `Extra URL origin "${parsed.protocol}//${parsed.host}" does not match primary liveUrl origin "${baseParsed.protocol}//${baseParsed.host}". All extraUrls must stay on the exact same scheme, host, and port.`
      );
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

/**
 * Locate the bundled `audit_website.py` script in `pluginRoot/engines/security-audit/`,
 * falling back to `~/.gemini/config/skills/security-audit/scripts/audit_website.py`.
 */
export function resolveAuditEngineScript(pluginRoot) {
  const candidates = [];
  if (pluginRoot && typeof pluginRoot === "string") {
    candidates.push(path.join(pluginRoot, "engines", "security-audit", "audit_website.py"));
  }
  candidates.push(
    path.join(os.homedir(), ".gemini", "config", "skills", "security-audit", "scripts", "audit_website.py")
  );
  for (const cand of candidates) {
    try {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
        return canonicalPathLocal(cand) || path.resolve(cand);
      }
    } catch {
      // try next candidate
    }
  }
  return "";
}

const SENSITIVE_URL_PARAM_KEYS = new Set([
  "api_key",
  "apikey",
  "token",
  "access_token",
  "refresh_token",
  "id_token",
  "auth_token",
  "secret",
  "password",
  "passwd",
  "pwd",
  "key",
  "auth",
  "authorization",
  "sig",
  "signature",
  "client_secret",
  "private_key",
  "session",
  "session_id",
  "sessionid",
  "jwt",
  "x-api-key",
  "x_api_key",
]);

const SENSITIVE_URL_PARAM_SUFFIX_RE =
  /(?:^|[_-])(?:api_?key|token|secret|password|passwd|pwd|private_?key|sig|signature|auth|session|jwt)$/i;

function isSensitiveUrlParam(keyName) {
  let decoded = String(keyName ?? "").replace(/\+/g, " ");
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // preserve raw key if malformed percent-encoding
  }
  const norm = decoded.trim().toLowerCase();
  if (!norm) return false;
  return SENSITIVE_URL_PARAM_KEYS.has(norm) || SENSITIVE_URL_PARAM_SUFFIX_RE.test(norm);
}

function redactQueryParams(qs) {
  if (!qs) return qs;
  return String(qs)
    .split("&")
    .map((part) => {
      const eqIdx = part.indexOf("=");
      if (eqIdx === -1) return part;
      const k = part.slice(0, eqIdx);
      const v = part.slice(eqIdx + 1);
      if (isSensitiveUrlParam(k) && v) {
        return `${k}=[REDACTED]`;
      }
      return part;
    })
    .join("&");
}

function redactSingleUrl(raw) {
  let working = String(raw ?? "");
  // 1. Strip userinfo@ inside the URL authority (handles passwords containing '@', short passwords, and user-only authorities)
  const m = working.match(/^((?:[A-Za-z][A-Za-z0-9+.-]*:)?\/\/)([^/?#\\]*)(.*)$/);
  if (m) {
    const prefix = m[1];
    let authority = m[2];
    const rest = m[3];
    const lastAt = authority.lastIndexOf("@");
    if (lastAt !== -1) {
      const hostport = authority.slice(lastAt + 1);
      authority = `[REDACTED]@${hostport}`;
    }
    working = `${prefix}${authority}${rest}`;
  }

  // 2. Split off fragment (#...) and query (?...) without altering host/path encoding
  let frag = "";
  const hashIdx = working.indexOf("#");
  if (hashIdx !== -1) {
    let rawFrag = working.slice(hashIdx + 1);
    working = working.slice(0, hashIdx);
    if (rawFrag.includes("=")) {
      rawFrag = redactQueryParams(rawFrag);
    }
    frag = `#${rawFrag}`;
  }

  const qIdx = working.indexOf("?");
  if (qIdx !== -1) {
    const base = working.slice(0, qIdx);
    const qs = working.slice(qIdx + 1);
    working = `${base}?${redactQueryParams(qs)}`;
  }

  return `${working}${frag}`;
}

/**
 * Strip embedded credentials (`user:pass@`, passwords containing `@`, or `user@`) from URL authorities
 * and redact sensitive query/fragment parameter values, matching `models.py:redact_url` 1:1.
 */
export function redactUrl(url) {
  if (typeof url !== "string" || !url) return url;
  if (!/\s/.test(url)) {
    return redactSingleUrl(url);
  }
  return url.replace(/(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s'"`<>]+)/gi, (match) => redactSingleUrl(match));
}

/**
 * Redact potential secrets/tokens from evidence or finding notes so reports never leak live credentials.
 */
export function redactSecurityEvidence(raw, maxLen = 400) {
  let text = redactUrl(String(raw ?? ""))
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi, "[REDACTED_PRIVATE_KEY]")
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/gi, "[REDACTED_PRIVATE_KEY]")
    .replace(/\b(Bearer\s+)(?!(?:token|auth|header|string|value|prefix)\b)[A-Za-z0-9._~+/-]{4,}=*/gi, "$1***REDACTED***")
    .replace(/((?:AKIA|ASIA)[0-9A-Z]{4})[0-9A-Z]{12}/g, "$1***REDACTED***")
    .replace(/(sk_(?:live|test)_[0-9a-zA-Z]{4})[0-9a-zA-Z]{8,}/g, "$1***REDACTED***")
    .replace(/(rk_(?:live|test)_[0-9a-zA-Z]{4})[0-9a-zA-Z]{8,}/g, "$1***REDACTED***")
    .replace(/(gh[pousr]_[0-9a-zA-Z]{4})[0-9a-zA-Z]{10,}/g, "$1***REDACTED***")
    .replace(/(github_pat_[0-9a-zA-Z_]{4})[0-9a-zA-Z_]{16,}/g, "$1***REDACTED***")
    .replace(/(SG\.[0-9a-zA-Z_.-]{4})[0-9a-zA-Z_.-]{12,}/g, "$1***REDACTED***")
    .replace(/(AIza[0-9A-Za-z_-]{4})[0-9A-Za-z_-]{20,}/g, "$1***REDACTED***")
    .replace(/(xox[baprs]-[0-9a-zA-Z]{4})[0-9a-zA-Z-]{8,}/g, "$1***REDACTED***")
    .replace(/(sk-[a-zA-Z0-9_-]{6})[a-zA-Z0-9_-]{14,}/g, "$1***REDACTED***")
    .replace(/(eyJ[a-zA-Z0-9_-]{6})[a-zA-Z0-9._-]{15,}/g, "$1***REDACTED***")
    .replace(
      /([A-Za-z0-9_]*(?:signing_?key|encryption_?key|webhook_?secret|client_?secret|auth_?token|private_?key|access_?token|api_?key|jwt_?secret|admin_?key|service_?role|password|passwd|secret|token)[A-Za-z0-9_]*['"]?\s*[:=]\s*['"])([^'"]{6,})(['"])/gi,
      "$1***REDACTED***$3"
    )
    .replace(
      /((?:^|[\n\r])\s*(?:ENV|ARG)\s+[A-Za-z_][A-Za-z0-9_]*\s*(?:=\s*|\s+))(?!['"])(?!\*{3}REDACTED\*{3})([^\s'"#]+)/gim,
      "$1***REDACTED***"
    )
    .replace(
      /((?:^|[\n\r])\s*(?:ENV|ARG)\s+[A-Za-z_][A-Za-z0-9_]*\s*(?:=\s*|\s+)['"])(?!\*{3}REDACTED\*{3})([^'"]{4,})(['"])/gim,
      "$1***REDACTED***$3"
    )
    .replace(
      /((?:^|[\s;,{(?&])(?:export\s+)?[A-Za-z0-9_]*(?:signing_?key|encryption_?key|webhook_?secret|client_?secret|auth_?token|private_?key|access_?token|api_?key|jwt_?secret|admin_?key|service_?role|password|passwd|secret|token|_key)\s*[:=]\s*)(?!['"])(?!\*{3}REDACTED\*{3}|\[REDACTED\])(?!(?:true|false|null|none|undefined|process\.env|os\.environ)\b)([^\s'"`,;}\])#&]{6,})/gim,
      "$1***REDACTED***"
    )
    .replace(
      /([?&#](?:api_?key|token|access_?token|refresh_?token|id_?token|auth_?token|secret|password|passwd|pwd|key|auth|authorization|sig|signature|client_?secret|private_?key|session|session_?id|sessionid|jwt|x[-_]api[-_]key)\s*=\s*)(?!\*{3}REDACTED\*{3}|\[REDACTED\])([^&#\s'"`<>]+)/gi,
      "$1[REDACTED]"
    )
    .replace(/(:\/\/)([^/\s?#]*)(@)/g, "$1[REDACTED]$3")
    .trim();

  if (text.length > maxLen) {
    text = `${text.slice(0, Math.max(0, maxLen - 3))}...`;
  }
  return text;
}

/**
 * Deterministic 16-char finding fingerprint matching `models.py` (`sha256("rule_id|location|title")[:16]`).
 */
export function computeFindingFingerprint(ruleId, location, title) {
  const raw = `${String(ruleId || "")}|${String(location || "")}|${String(title || "")}`;
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 16);
}

/**
 * Apply severity-based numeric score caps so `overall_score` always aligns with `overall_grade`
 * (`<= 54` on CRITICAL, `<= 69` on `>= 3` HIGH, `<= 79` on HIGH).
 */
export function applySeverityScoreCap(score, criticalCount = 0, highCount = 0) {
  let capped = Number.isFinite(score) ? Math.max(0, Math.min(100, Math.round(score))) : 0;
  if (criticalCount > 0) {
    capped = Math.min(capped, 54);
  } else if (highCount >= 3) {
    capped = Math.min(capped, 69);
  } else if (highCount > 0) {
    capped = Math.min(capped, 79);
  }
  return capped;
}

/**
 * Exact `models.py` severity-capped grade calculation, returning `"INCOMPLETE"` when `scanIncomplete` is true.
 */
export function scoreToGrade(score, criticalCount = 0, highCount = 0, { scanIncomplete = false } = {}) {
  if (scanIncomplete || score === null || !Number.isFinite(score)) {
    return "INCOMPLETE";
  }
  const capped = applySeverityScoreCap(score, criticalCount, highCount);

  if (capped >= 95 && criticalCount === 0 && highCount === 0) return "A+";
  if (capped >= 90) return "A";
  if (capped >= 85) return "A-";
  if (capped >= 80) return "B+";
  if (capped >= 75) return "B";
  if (capped >= 70) return "B-";
  if (capped >= 60) return "C";
  if (capped >= 50) return "D";
  return "F";
}

/**
 * Sort findings identically to `report_builder.py` (severity, confidence, rule_id, location).
 */
export function sortSecurityFindings(findings) {
  return [...(findings || [])].sort((a, b) => {
    const sa = SEVERITY_RANK[String(a?.severity || "INFO").toUpperCase()] ?? 99;
    const sb = SEVERITY_RANK[String(b?.severity || "INFO").toUpperCase()] ?? 99;
    if (sa !== sb) return sa - sb;
    const ca = CONFIDENCE_RANK[String(a?.confidence || "MEDIUM").toUpperCase()] ?? 99;
    const cb = CONFIDENCE_RANK[String(b?.confidence || "MEDIUM").toUpperCase()] ?? 99;
    if (ca !== cb) return ca - cb;
    const ra = String(a?.rule_id || "");
    const rb = String(b?.rule_id || "");
    if (ra !== rb) return ra.localeCompare(rb);
    return String(a?.location || "").localeCompare(String(b?.location || ""));
  });
}

/**
 * Recompute `summary_counts`, `domain_scores`, `overall_score`, and `overall_grade`
 * across active findings (`status !== "false-positive" && status !== "fixed"`),
 * matching `models.py:compute_scores` verbatim.
 */
export function recomputeSecurityAuditScores(
  findings,
  { scanIncomplete = false, repoScanned = null, urlScanned = null } = {}
) {
  const active = (findings || []).filter(
    (f) => f && f.status !== "false-positive" && f.status !== "fixed"
  );

  const summary_counts = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 };
  const byDomain = {};
  for (const key of Object.keys(DOMAIN_LABELS)) {
    byDomain[key] = [];
  }

  for (const f of active) {
    const sev = String(f.severity || "INFO").toUpperCase();
    if (sev in summary_counts) summary_counts[sev] += 1;
    const dom = String(f.domain || "misconfiguration");
    if (!byDomain[dom]) byDomain[dom] = [];
    byDomain[dom].push(f);
  }

  const domain_scores = {};
  for (const [domain, items] of Object.entries(byDomain)) {
    let domPen = 0;
    const domRuleCounts = {};
    for (const f of items) {
      const sev = String(f.severity || "INFO").toUpperCase();
      const conf = String(f.confidence || "MEDIUM").toUpperCase();
      const ruleId = String(f.rule_id || "CUSTOM");
      const base = SEVERITY_PENALTIES[sev] ?? 0;
      const confMult = conf === "HIGH" ? 1.0 : conf === "MEDIUM" ? 0.75 : 0.45;
      domRuleCounts[ruleId] = (domRuleCounts[ruleId] || 0) + 1;
      const occ = domRuleCounts[ruleId];
      const repeatMult = occ === 1 ? 1.0 : occ === 2 ? 0.45 : 0.2;
      domPen += base * confMult * repeatMult;
    }
    domain_scores[domain] = Math.max(0, Math.round(100 - Math.min(100, domPen)));
  }

  if (scanIncomplete) {
    // 1:1 parity with Python models.py:239-251:
    // incomplete scans NEVER receive a passing score; zero all domain_scores when neither target scanned.
    const neitherTargetScanned = !repoScanned && !urlScanned;
    if (neitherTargetScanned) {
      for (const domain of Object.keys(domain_scores)) {
        domain_scores[domain] = 0;
      }
    }
    return {
      summary_counts,
      domain_scores,
      overall_score: 0,
      overall_grade: "INCOMPLETE",
      scan_incomplete: true,
    };
  }

  let totalPenalty = 0;
  const ruleOccurrences = {};
  for (const f of active) {
    const sev = String(f.severity || "INFO").toUpperCase();
    const conf = String(f.confidence || "MEDIUM").toUpperCase();
    const ruleId = String(f.rule_id || "CUSTOM");
    const base = SEVERITY_PENALTIES[sev] ?? 0;
    const confMult = conf === "HIGH" ? 1.0 : conf === "MEDIUM" ? 0.75 : 0.45;
    ruleOccurrences[ruleId] = (ruleOccurrences[ruleId] || 0) + 1;
    const occ = ruleOccurrences[ruleId];
    const repeatMult = occ === 1 ? 1.0 : occ === 2 ? 0.4 : 0.15;
    totalPenalty += base * confMult * repeatMult * 0.65;
  }

  const rawScore = Math.max(0, Math.min(100, Math.round(100 - totalPenalty)));
  const overall_score = applySeverityScoreCap(rawScore, summary_counts.CRITICAL, summary_counts.HIGH);
  const overall_grade = scoreToGrade(overall_score, summary_counts.CRITICAL, summary_counts.HIGH, {
    scanIncomplete: false,
  });

  return {
    summary_counts,
    domain_scores,
    overall_score,
    overall_grade,
    scan_incomplete: false,
  };
}

/**
 * Execute the strictly defensive Python website security auditor with `shell: false`,
 * writing `latest-report.json`, `latest-report.md`, and optionally `baseline.json`
 * atomically inside `outDir`.
 */
export function runWebsiteSecurityAudit({
  pluginRoot,
  repoPath = "",
  liveUrl = "",
  extraUrls = [],
  outDir,
  baselinePath = "",
  saveBaseline = false,
  runExternalTools = false,
  skipTls = false,
  skipDns = false,
  timeoutSec = 10,
  allowLocalDev = false,
} = {}) {
  const scriptPath = resolveAuditEngineScript(pluginRoot);
  if (!scriptPath) {
    throw new Error(
      "Website Security Auditor engine (audit_website.py) was not found in pluginRoot/engines/security-audit or ~/.gemini/config/skills/security-audit/scripts."
    );
  }

  if (!outDir || typeof outDir !== "string" || outDir.includes("\0")) {
    throw new Error("A valid outDir is required for Security Audit output.");
  }
  fs.mkdirSync(path.resolve(outDir), { recursive: true });
  const resolvedOutDir = canonicalPathLocal(outDir);
  if (!resolvedOutDir) {
    throw new Error("Could not resolve canonical outDir for Security Audit.");
  }

  let resolvedRepo = "";
  if (repoPath && String(repoPath).trim()) {
    const rawRepo = String(repoPath).trim();
    if (rawRepo.includes("\0")) {
      throw new Error("Invalid repoPath: NUL byte rejected.");
    }
    resolvedRepo = canonicalPathLocal(rawRepo);
    if (!resolvedRepo || !fs.existsSync(resolvedRepo) || !fs.statSync(resolvedRepo).isDirectory()) {
      throw new Error(`Repository folder does not exist or is not a directory: ${rawRepo}`);
    }
  }

  const urlOpts = { allowLocalDev: Boolean(allowLocalDev) };
  let validatedLiveUrl = "";
  let validatedExtraUrls = [];
  if (liveUrl && String(liveUrl).trim()) {
    validatedLiveUrl = validateAuditUrl(liveUrl, urlOpts);
    validatedExtraUrls = validateExtraUrls(validatedLiveUrl, extraUrls, urlOpts);
  } else if (Array.isArray(extraUrls) && extraUrls.some((u) => typeof u === "string" && u.trim())) {
    throw new Error("A primary liveUrl is required when extraUrls are provided.");
  }

  if (!resolvedRepo && !validatedLiveUrl) {
    throw new Error("Provide at least one target: a local Web App repository folder or a validated liveUrl.");
  }

  let resolvedBaselineIn = "";
  if (baselinePath && String(baselinePath).trim()) {
    const rawBase = String(baselinePath).trim();
    if (rawBase.includes("\0")) {
      throw new Error("Invalid baselinePath: NUL byte rejected.");
    }
    const canonBase = canonicalPathLocal(rawBase);
    if (canonBase && !isInsideDir(canonBase, resolvedOutDir)) {
      throw new Error("Forbidden: baselinePath must reside inside the project's security-audit directory.");
    }
    if (canonBase && fs.existsSync(canonBase) && fs.statSync(canonBase).isFile()) {
      resolvedBaselineIn = canonBase;
    }
  }

  const reportJsonPath = path.join(resolvedOutDir, "latest-report.json");
  const reportMdPath = path.join(resolvedOutDir, "latest-report.md");
  const outBaselinePath = path.join(resolvedOutDir, "baseline.json");

  const nonce = `${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
  const tmpJsonPath = path.join(resolvedOutDir, `.latest-report.${nonce}.tmp.json`);
  const tmpMdPath = path.join(resolvedOutDir, `.latest-report.${nonce}.tmp.md`);
  const tmpBasePath = path.join(resolvedOutDir, `.baseline.${nonce}.tmp.json`);

  const clampedTimeout = Number.isFinite(Number(timeoutSec))
    ? Math.max(3, Math.min(30, Math.round(Number(timeoutSec))))
    : 10;

  const py = resolvePythonCommand();
  const argv = [...py.prefix, scriptPath];
  if (resolvedRepo) {
    argv.push("--repo", resolvedRepo);
  }
  if (validatedLiveUrl) {
    argv.push("--url", validatedLiveUrl);
    if (validatedExtraUrls.length > 0) {
      argv.push("--extra-urls", ...validatedExtraUrls);
    }
    if (urlOpts.allowLocalDev) {
      argv.push("--allow-local-dev");
    }
  }
  argv.push("--out-json", tmpJsonPath);
  argv.push("--out-md", tmpMdPath);
  if (resolvedBaselineIn) {
    argv.push("--baseline", resolvedBaselineIn);
  }
  if (saveBaseline) {
    argv.push("--save-baseline", tmpBasePath);
  }
  if (runExternalTools) {
    argv.push("--run-external-tools");
  }
  if (skipTls) {
    argv.push("--skip-tls");
  }
  if (skipDns) {
    argv.push("--skip-dns");
  }
  argv.push("--timeout", String(clampedTimeout));

  const cleanupTmp = () => {
    for (const f of [tmpJsonPath, tmpMdPath, tmpBasePath]) {
      try {
        if (fs.existsSync(f)) fs.rmSync(f, { force: true });
      } catch {
        // ignore cleanup failure
      }
    }
  };

  try {
    const stdout = execFileSync(py.bin, argv, {
      encoding: "utf8",
      shell: false,
      timeout: RUNNER_TIMEOUT_MS,
      maxBuffer: RUNNER_MAX_BUFFER,
      stdio: ["ignore", "pipe", "pipe"],
    });

    if (!fs.existsSync(tmpJsonPath)) {
      throw new Error("Security audit completed without producing a JSON report.");
    }
    const rawJson = fs.readFileSync(tmpJsonPath, "utf8");
    const report = JSON.parse(rawJson);
    if (!report || typeof report !== "object") {
      throw new Error("Security audit produced an invalid JSON payload.");
    }

    // Defense-in-depth: re-run secret redaction over every finding's evidence & warnings
    if (Array.isArray(report.findings)) {
      for (const finding of report.findings) {
        if (finding && typeof finding === "object" && typeof finding.evidence === "string") {
          finding.evidence = redactSecurityEvidence(finding.evidence, 400);
        }
      }
    }
    if (Array.isArray(report.warnings)) {
      report.warnings = report.warnings.map((w) =>
        typeof w === "string" ? redactSecurityEvidence(w, 400) : w
      );
    }
    if (Array.isArray(report.scan_errors)) {
      report.scan_errors = report.scan_errors.map((e) =>
        typeof e === "string" ? redactSecurityEvidence(e, 400) : e
      );
    }
    if (typeof report.target_url === "string" && report.target_url) {
      report.target_url = redactUrl(report.target_url);
    }
    if (Array.isArray(report.extra_urls)) {
      report.extra_urls = report.extra_urls.map((u) => (typeof u === "string" ? redactUrl(u) : u));
    }
    // Keep numeric overall_score aligned with severity caps and 1:1 models.py scan_incomplete semantics
    const primaryTargetFailed = Boolean(
      (report.target_repo && report.repo_scanned === false) ||
      (report.target_url && report.url_scanned === false) ||
      (Array.isArray(report.scan_errors) && report.scan_errors.length > 0)
    );
    const scanIncomplete = Boolean(
      report.scan_incomplete || report.overall_grade === "INCOMPLETE" || primaryTargetFailed
    );
    const repoScanned = Boolean(report.repo_scanned);
    const urlScanned = Boolean(report.url_scanned);
    if (Array.isArray(report.findings)) {
      const aligned = recomputeSecurityAuditScores(report.findings, {
        scanIncomplete,
        repoScanned,
        urlScanned,
      });
      report.overall_score = aligned.overall_score;
      report.overall_grade = aligned.overall_grade;
      report.summary_counts = aligned.summary_counts;
      report.domain_scores = aligned.domain_scores;
      report.scan_incomplete = aligned.scan_incomplete;
    } else if (scanIncomplete) {
      report.overall_score = 0;
      report.overall_grade = "INCOMPLETE";
      report.scan_incomplete = true;
      if (!repoScanned && !urlScanned) {
        const zeroDomains = {};
        for (const key of Object.keys(DOMAIN_LABELS)) {
          zeroDomains[key] = 0;
        }
        report.domain_scores = zeroDomains;
      }
    }
    const sanitizedJson = JSON.stringify(report, null, 2);
    fs.writeFileSync(tmpJsonPath, sanitizedJson, "utf8");
    if (saveBaseline && fs.existsSync(tmpBasePath)) {
      fs.writeFileSync(tmpBasePath, sanitizedJson, "utf8");
    }

    try {
      fs.chmodSync(tmpJsonPath, 0o600);
      if (fs.existsSync(tmpMdPath)) fs.chmodSync(tmpMdPath, 0o600);
      if (saveBaseline && fs.existsSync(tmpBasePath)) fs.chmodSync(tmpBasePath, 0o600);
    } catch {
      // non-fatal on filesystems without POSIX chmod
    }

    fs.renameSync(tmpJsonPath, reportJsonPath);
    if (fs.existsSync(tmpMdPath)) {
      fs.renameSync(tmpMdPath, reportMdPath);
    }
    if (saveBaseline && fs.existsSync(tmpBasePath)) {
      fs.renameSync(tmpBasePath, outBaselinePath);
    }

    return {
      ok: true,
      report,
      reportJsonPath,
      reportMdPath: fs.existsSync(reportMdPath) ? reportMdPath : null,
      baselinePath:
        saveBaseline && fs.existsSync(outBaselinePath)
          ? outBaselinePath
          : resolvedBaselineIn || null,
      stdout: redactSecurityEvidence(stdout || "", 600),
    };
  } catch (err) {
    cleanupTmp();
    const stderrText = err && typeof err === "object" && err.stderr ? String(err.stderr) : "";
    const detail = redactSecurityEvidence(stderrText || (err instanceof Error ? err.message : String(err)), 500);
    throw new Error(`Security audit execution failed: ${detail}`);
  }
}

export function resolveVerifyRemediationScript(pluginRoot = "") {
  const candidates = [];
  if (pluginRoot) {
    candidates.push(path.join(pluginRoot, "engines", "security-audit", "verify_remediation.py"));
  }
  candidates.push(
    path.join(os.homedir(), ".gemini", "config", "skills", "security-audit", "scripts", "verify_remediation.py")
  );
  for (const cand of candidates) {
    try {
      if (cand && fs.existsSync(cand) && fs.statSync(cand).isFile()) {
        return fs.realpathSync(cand);
      }
    } catch {
      // keep searching
    }
  }
  return "";
}

/**
 * Execute mechanical zero-breakage remediation verification (build/test/smoke commands with shell=False,
 * optional live zero-orphan headless browser CSP/console/network/asset smoke check, and security rescan),
 * writing a tamper-evident SHA-256 receipt strictly inside `outDir`.
 */
export function runSecurityRemediationVerification({
  pluginRoot,
  repoPath,
  outDir,
  buildCmd = "",
  testCmd = "",
  smokeCmd = "",
  url = "",
  routes = [],
  allowLocalDev = false,
  allowStatuses = [],
  baselinePath = "",
  skipSecurityRescan = false,
  timeoutSec = 180,
} = {}) {
  const scriptPath = resolveVerifyRemediationScript(pluginRoot);
  if (!scriptPath) {
    throw new Error(
      "Security Audit remediation verifier (verify_remediation.py) was not found in pluginRoot/engines/security-audit."
    );
  }
  if (!repoPath || !String(repoPath).trim()) {
    throw new Error("A local Web App repository folder is required for remediation verification.");
  }
  const resolvedRepo = canonicalPathLocal(String(repoPath).trim());
  if (!resolvedRepo || !fs.existsSync(resolvedRepo) || !fs.statSync(resolvedRepo).isDirectory()) {
    throw new Error(`Repository folder does not exist or is not a directory: ${repoPath}`);
  }
  if (!outDir || typeof outDir !== "string" || outDir.includes("\0")) {
    throw new Error("A valid outDir is required for remediation verification receipts.");
  }
  fs.mkdirSync(path.resolve(outDir), { recursive: true });
  const resolvedOutDir = canonicalPathLocal(outDir);
  const receiptPath = path.join(resolvedOutDir, "remediation-receipt.json");
  if (!isInsideDir(receiptPath, resolvedOutDir)) {
    throw new Error("Forbidden: receiptPath escapes project security-audit directory.");
  }

  let validatedUrl = "";
  if (url && String(url).trim()) {
    validatedUrl = validateAuditUrl(String(url).trim(), { allowLocalDev: Boolean(allowLocalDev) });
  }

  let resolvedBaseline = "";
  if (baselinePath && String(baselinePath).trim()) {
    const canonBase = canonicalPathLocal(String(baselinePath).trim());
    if (canonBase && isInsideDir(canonBase, resolvedOutDir) && fs.existsSync(canonBase) && fs.statSync(canonBase).isFile()) {
      resolvedBaseline = canonBase;
    }
  }

  const py = resolvePythonCommand();
  const argv = [...py.prefix, scriptPath, "--repo", resolvedRepo, "--receipt", receiptPath];
  if (buildCmd && String(buildCmd).trim()) argv.push("--build-cmd", String(buildCmd).trim());
  if (testCmd && String(testCmd).trim()) argv.push("--test-cmd", String(testCmd).trim());
  if (smokeCmd && String(smokeCmd).trim()) argv.push("--smoke-cmd", String(smokeCmd).trim());
  if (validatedUrl) {
    argv.push("--url", validatedUrl);
    const cleanRoutes = Array.isArray(routes)
      ? routes.map((r) => String(r || "").trim()).filter(Boolean).slice(0, 8)
      : [];
    if (cleanRoutes.length > 0) argv.push("--routes", cleanRoutes.join(","));
    if (allowLocalDev) argv.push("--allow-local-dev");
    const cleanStatuses = Array.isArray(allowStatuses)
      ? allowStatuses.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 16)
      : [];
    if (cleanStatuses.length > 0) argv.push("--allow-statuses", cleanStatuses.join(","));
  }
  if (resolvedBaseline) argv.push("--baseline", resolvedBaseline);
  if (skipSecurityRescan) argv.push("--skip-security-rescan");
  const clampedTimeout = Number.isFinite(Number(timeoutSec))
    ? Math.max(15, Math.min(600, Math.round(Number(timeoutSec))))
    : 180;
  argv.push("--timeout", String(clampedTimeout));

  const res = spawnSync(py.bin, argv, {
    encoding: "utf8",
    shell: false,
    timeout: (clampedTimeout + 60) * 1000,
    maxBuffer: RUNNER_MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  });

  if (res.error) {
    throw new Error(`Remediation verifier failed to spawn: ${res.error.message}`);
  }
  const rawOut = String(res.stdout || "").trim();
  const rawErr = String(res.stderr || "").trim();
  let parsed = null;
  try {
    parsed = rawOut ? JSON.parse(rawOut) : rawErr ? JSON.parse(rawErr) : null;
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error(
      `Remediation verification failed (exit ${res.status}): ${redactSecurityEvidence(rawErr || rawOut || "unknown error", 500)}`
    );
  }
  if (parsed.code === "NO_VERIFICATION_STAGE_SPECIFIED") {
    throw new Error(parsed.error || "At least one verification stage (buildCmd, testCmd, smokeCmd, or url) is required.");
  }
  return {
    passed: res.status === 0 && Boolean(parsed.overall_pass),
    receiptPath,
    receipt: parsed,
  };
}

/**
 * Validate an existing SHA-256 remediation verification receipt against the current repo state.
 */
export function checkSecurityRemediationReceipt({
  pluginRoot,
  repoPath,
  receiptPath,
  requireBrowser = false,
} = {}) {
  const scriptPath = resolveVerifyRemediationScript(pluginRoot);
  if (!scriptPath) {
    return {
      valid: false,
      code: "VERIFIER_UNAVAILABLE",
      reason: "verify_remediation.py was not found.",
    };
  }
  if (!receiptPath || !fs.existsSync(receiptPath)) {
    return {
      valid: false,
      code: "REMEDIATION_VERIFICATION_REQUIRED",
      reason:
        "No zero-breakage verification receipt exists yet. Run sec_verify_remediation (with buildCmd/testCmd and/or live url browser check) before marking findings fixed.",
    };
  }
  const py = resolvePythonCommand();
  const argv = [...py.prefix, scriptPath, "--repo", repoPath, "--receipt", receiptPath, "--check-receipt"];
  if (requireBrowser) argv.push("--require-browser");
  const res = spawnSync(py.bin, argv, {
    encoding: "utf8",
    shell: false,
    timeout: 30_000,
    maxBuffer: RUNNER_MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const parsed = JSON.parse(String(res.stdout || "{}"));
    return {
      valid: res.status === 0 && Boolean(parsed.valid),
      code: String(parsed.code || (res.status === 0 ? "OK" : "REMEDIATION_VERIFICATION_FAILED")),
      reason: String(parsed.reason || ""),
      executedStages: Array.isArray(parsed.executed_stages) ? parsed.executed_stages : [],
      failedStages: Array.isArray(parsed.failed_stages) ? parsed.failed_stages : [],
      receipt: parsed.receipt || null,
    };
  } catch {
    return {
      valid: false,
      code: "REMEDIATION_RECEIPT_CHECK_ERROR",
      reason: redactSecurityEvidence(String(res.stderr || res.stdout || "Receipt check error"), 400),
    };
  }
}

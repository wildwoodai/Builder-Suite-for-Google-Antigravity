/**
 * cloud-baseline-runner.mjs — Deterministic Read-Only Cloud Usage Baseline Collector (Upgrade #3B)
 *
 * Collects live cloud infrastructure usage baselines and cost drivers for
 * signed-in cloud providers using strictly hardcoded read-only CLI commands
 * (`execFileSync`, `shell: false`, 5s timeout, zero shell interpolation,
 * zero credentials/tokens logged or returned) and symlink-safe local config
 * parsing (`wrangler.toml` / `wrangler.jsonc`).
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const CLI_TIMEOUT_MS = 5000;
const MAX_CLI_BUFFER = 512 * 1024;
const MAX_SYMLINK_HOPS = 16;
const MAX_CONFIG_BYTES = 65536;
const GCP_PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,30}$/;

const BILLABLE_GCP_APIS = new Map([
  ["firestore.googleapis.com", "Firestore"],
  ["bigquery.googleapis.com", "BigQuery"],
  ["run.googleapis.com", "Cloud Run"],
  ["storage.googleapis.com", "Cloud Storage"],
  ["storage-component.googleapis.com", "Cloud Storage"],
  ["sqladmin.googleapis.com", "Cloud SQL"],
  ["aiplatform.googleapis.com", "Vertex AI"],
  ["places.googleapis.com", "Google Places API"],
  ["places-backend.googleapis.com", "Google Places API"],
  ["maps-backend.googleapis.com", "Google Maps API"],
  ["cloudkms.googleapis.com", "Cloud KMS"],
  ["pubsub.googleapis.com", "Pub/Sub"],
  ["cloudfunctions.googleapis.com", "Cloud Functions"],
  ["spanner.googleapis.com", "Cloud Spanner"],
  ["redis.googleapis.com", "Memorystore Redis"],
  ["transcoder.googleapis.com", "Transcoder API"],
  ["vision.googleapis.com", "Vision API"],
  ["secretmanager.googleapis.com", "Secret Manager"],
  ["artifactregistry.googleapis.com", "Artifact Registry"],
  ["compute.googleapis.com", "Compute Engine"],
  ["container.googleapis.com", "GKE"],
  ["cloudbuild.googleapis.com", "Cloud Build"],
  ["apphosting.googleapis.com", "Firebase App Hosting"],
  ["firebasehosting.googleapis.com", "Firebase Hosting"],
  ["dataflow.googleapis.com", "Dataflow"],
  ["dataproc.googleapis.com", "Dataproc"],
  ["logging.googleapis.com", "Cloud Logging"],
  ["monitoring.googleapis.com", "Cloud Monitoring"],
]);

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".nuxt",
  "out",
  "target",
  ".venv",
  "venv",
  "__pycache__",
  ".qa",
  ".dd-opt",
  ".duodiscover",
]);

function utcNow() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function redactSecrets(raw, maxLen = 300) {
  const noAnsi = String(raw ?? "").replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "");
  return noAnsi
    .replace(/-----BEGIN [A-Z0-9 ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]+PRIVATE KEY-----/gi, "[redacted]")
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{12,}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}(?:\.[A-Za-z0-9_-]+)?)\b/g,
      "[redacted]"
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]{12,}\b/gi, "Bearer [redacted]")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[id]")
    .replace(/\b[0-9a-f]{32,}\b/gi, "[id]")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function canonicalPath(p) {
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

function isInsideRoot(targetPath, rootDir) {
  if (!targetPath || !rootDir) return false;
  const root = canonicalPath(rootDir);
  const target = canonicalPath(targetPath);
  if (!root || !target) return false;
  const cmpRoot = process.platform === "win32" || process.platform === "darwin" ? root.toLowerCase() : root;
  const cmpTarget = process.platform === "win32" || process.platform === "darwin" ? target.toLowerCase() : target;
  const rel = path.relative(cmpRoot, cmpTarget);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function safeIsDir(p, rootDir) {
  try {
    const real = canonicalPath(p);
    if (!real) return false;
    if (rootDir && !isInsideRoot(real, rootDir)) return false;
    return fs.statSync(real).isDirectory();
  } catch {
    return false;
  }
}

function safeReadContainedText(filePath, rootDir, maxBytes = MAX_CONFIG_BYTES) {
  try {
    const realFile = canonicalPath(filePath);
    if (!realFile || !rootDir || !isInsideRoot(realFile, rootDir)) return "";
    const st = fs.lstatSync(realFile);
    if (!st.isFile()) return "";
    const len = Math.min(st.size, maxBytes);
    if (len <= 0) return "";
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(realFile, "r");
    try {
      const fst = fs.fstatSync(fd);
      if (!fst.isFile()) return "";
      fs.readSync(fd, buf, 0, Math.min(len, fst.size), 0);
    } finally {
      fs.closeSync(fd);
    }
    return buf.toString("utf8");
  } catch {
    return "";
  }
}

function runReadOnlyCli(bin, args, { cwd = undefined, timeout = CLI_TIMEOUT_MS } = {}) {
  try {
    const opts = {
      encoding: "utf8",
      shell: false,
      timeout,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: MAX_CLI_BUFFER,
    };
    if (cwd && safeIsDir(cwd, cwd)) {
      opts.cwd = cwd;
    }
    const stdout = execFileSync(bin, args, opts);
    return { ok: true, missing: false, timedOut: false, stdout: String(stdout || ""), stderr: "" };
  } catch (err) {
    const missing = Boolean(err && (err.code === "ENOENT" || err.errno === -2));
    const timedOut = Boolean(err && (err.code === "ETIMEDOUT" || err.killed));
    return {
      ok: false,
      missing,
      timedOut,
      stdout: typeof err?.stdout === "string" ? err.stdout : "",
      stderr: typeof err?.stderr === "string" ? err.stderr : "",
    };
  }
}

function sanitizeDriverList(items, maxItems = 10) {
  const seen = new Set();
  const out = [];
  for (const raw of items || []) {
    const clean = redactSecrets(raw, 88);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function preserveSpend(prov) {
  if (typeof prov?.monthlySpendUsd === "number" && Number.isFinite(prov.monthlySpendUsd) && prov.monthlySpendUsd >= 0) {
    return { monthlySpendUsd: prov.monthlySpendUsd };
  }
  return {};
}

// ============================================================================
// 1. CLOUDFLARE WRANGLER CONFIG PARSER (Strictly Canonical-Contained, No Secrets)
// ============================================================================

function findWranglerConfigs(rootDir) {
  if (!rootDir || !safeIsDir(rootDir, rootDir)) return [];
  const candidateDirs = [];
  const seenDirs = new Set();
  const addDir = (p) => {
    if (candidateDirs.length >= 20) return;
    const real = canonicalPath(p);
    if (!real || !isInsideRoot(real, rootDir) || !safeIsDir(real, rootDir)) return;
    const key = process.platform === "win32" || process.platform === "darwin" ? real.toLowerCase() : real;
    if (seenDirs.has(key)) return;
    seenDirs.add(key);
    candidateDirs.push(real);
  };

  addDir(rootDir);
  for (const sub of ["worker", "workers", "web", "api", "server", "backend", "frontend", "functions", "mcp-app"]) {
    addDir(path.join(rootDir, sub));
  }
  for (const parentName of ["apps", "packages", "services"]) {
    const parent = path.join(rootDir, parentName);
    if (!safeIsDir(parent, rootDir)) continue;
    try {
      for (const ent of fs.readdirSync(parent, { withFileTypes: true })) {
        if (candidateDirs.length >= 20) break;
        if (!ent.isDirectory() || ent.isSymbolicLink() || ent.name.startsWith(".") || SKIP_DIRS.has(ent.name)) continue;
        addDir(path.join(parent, ent.name));
      }
    } catch {
      // ignore
    }
  }

  const found = [];
  for (const dir of candidateDirs) {
    for (const fname of ["wrangler.toml", "wrangler.jsonc", "wrangler.json"]) {
      const full = path.join(dir, fname);
      const real = canonicalPath(full);
      if (!real || !isInsideRoot(real, rootDir)) continue;
      try {
        if (fs.lstatSync(real).isFile()) {
          found.push({ absPath: real, relPath: path.relative(rootDir, real).replace(/\\/g, "/") || fname });
        }
      } catch {
        // ignore
      }
    }
  }
  return found.slice(0, 8);
}

function stripJsoncComments(raw) {
  let out = "";
  let inStr = false;
  let escaped = false;
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inStr) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function sanitizeResourceName(val) {
  const clean = String(val || "").trim();
  if (!clean || !/^[A-Za-z0-9._-]{1,64}$/.test(clean)) return "";
  // Avoid leaking UUID/hex IDs as resource names
  if (/^[0-9a-f]{24,}$/i.test(clean) || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(clean)) return "";
  return clean;
}

function parseWranglerBindings(folderPath) {
  const rootDir = folderPath && typeof folderPath === "string" ? canonicalPath(folderPath) : "";
  if (!rootDir) return null;
  const configs = findWranglerConfigs(rootDir);
  if (configs.length === 0) return null;

  const r2Names = new Set();
  let r2Count = 0;
  const d1Names = new Set();
  let d1Count = 0;
  let kvCount = 0;
  let doCount = 0;
  let queueCount = 0;
  let hasAi = false;
  let hasVectorize = false;
  let hasHyperdrive = false;
  let hasCrons = false;

  for (const cfg of configs) {
    const text = safeReadContainedText(cfg.absPath, rootDir);
    if (!text) continue;

    if (cfg.absPath.endsWith(".json") || cfg.absPath.endsWith(".jsonc")) {
      try {
        const parsed = JSON.parse(stripJsoncComments(text));
        if (Array.isArray(parsed?.r2_buckets)) {
          r2Count += parsed.r2_buckets.length;
          for (const b of parsed.r2_buckets) {
            const nm = sanitizeResourceName(b?.bucket_name || b?.binding);
            if (nm) r2Names.add(nm);
          }
        }
        if (Array.isArray(parsed?.d1_databases)) {
          d1Count += parsed.d1_databases.length;
          for (const db of parsed.d1_databases) {
            const nm = sanitizeResourceName(db?.database_name || db?.binding);
            if (nm) d1Names.add(nm);
          }
        }
        if (Array.isArray(parsed?.kv_namespaces)) {
          kvCount += parsed.kv_namespaces.length;
        }
        if (Array.isArray(parsed?.durable_objects?.bindings)) {
          doCount += parsed.durable_objects.bindings.length;
        } else if (parsed?.durable_objects) {
          doCount += 1;
        }
        if (parsed?.queues) {
          const pLen = Array.isArray(parsed.queues.producers) ? parsed.queues.producers.length : 0;
          const cLen = Array.isArray(parsed.queues.consumers) ? parsed.queues.consumers.length : 0;
          queueCount += Math.max(1, pLen + cLen);
        }
        if (parsed?.ai) hasAi = true;
        if (Array.isArray(parsed?.vectorize) && parsed.vectorize.length > 0) hasVectorize = true;
        if (Array.isArray(parsed?.hyperdrive) && parsed.hyperdrive.length > 0) hasHyperdrive = true;
        if (Array.isArray(parsed?.triggers?.crons) && parsed.triggers.crons.length > 0) hasCrons = true;
      } catch {
        // Fallback lightweight regex detection on malformed JSONC (never reading vars)
        if (/"r2_buckets"\s*:/i.test(text)) r2Count += 1;
        if (/"d1_databases"\s*:/i.test(text)) d1Count += 1;
        if (/"kv_namespaces"\s*:/i.test(text)) kvCount += 1;
        if (/"durable_objects"\s*:/i.test(text)) doCount += 1;
        if (/"queues"\s*:/i.test(text)) queueCount += 1;
        if (/"ai"\s*:/i.test(text)) hasAi = true;
      }
      continue;
    }

    // Strict line-by-line TOML section parser (ignores [vars] completely to guarantee zero secret reads!)
    let section = "";
    let curBlock = null;
    const flushBlock = () => {
      if (!curBlock) return;
      const chosen = curBlock.name || curBlock.binding || "";
      if (chosen) {
        if (curBlock.kind === "r2") r2Names.add(chosen);
        else if (curBlock.kind === "d1") d1Names.add(chosen);
      }
      curBlock = null;
    };
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.replace(/#.*$/, "").trim();
      if (!line) continue;
      const headerMatch = line.match(/^\[(\[)?\s*([A-Za-z0-9._-]+)\s*\](\])?$/);
      if (headerMatch) {
        flushBlock();
        section = headerMatch[2].toLowerCase();
        if (section === "r2_buckets" || section.endsWith(".r2_buckets")) {
          r2Count += 1;
          curBlock = { kind: "r2", name: "", binding: "" };
        } else if (section === "d1_databases" || section.endsWith(".d1_databases")) {
          d1Count += 1;
          curBlock = { kind: "d1", name: "", binding: "" };
        } else if (section === "kv_namespaces" || section.endsWith(".kv_namespaces")) kvCount += 1;
        else if (section === "durable_objects.bindings" || section.endsWith(".durable_objects.bindings")) doCount += 1;
        else if (section === "queues.producers" || section === "queues.consumers" || section.includes(".queues.")) queueCount += 1;
        else if (section === "ai" || section.endsWith(".ai")) hasAi = true;
        else if (section === "vectorize" || section.endsWith(".vectorize")) hasVectorize = true;
        else if (section === "hyperdrive" || section.endsWith(".hyperdrive")) hasHyperdrive = true;
        continue;
      }

      if (section === "vars" || section.endsWith(".vars")) continue;

      if (curBlock && curBlock.kind === "r2") {
        const nm = line.match(/^bucket_name\s*=\s*["']([^"']+)["']/);
        if (nm) {
          const clean = sanitizeResourceName(nm[1]);
          if (clean) curBlock.name = clean;
        } else {
          const bm = line.match(/^binding\s*=\s*["']([^"']+)["']/);
          if (bm) {
            const clean = sanitizeResourceName(bm[1]);
            if (clean) curBlock.binding = clean;
          }
        }
      } else if (curBlock && curBlock.kind === "d1") {
        const nm = line.match(/^database_name\s*=\s*["']([^"']+)["']/);
        if (nm) {
          const clean = sanitizeResourceName(nm[1]);
          if (clean) curBlock.name = clean;
        } else {
          const bm = line.match(/^binding\s*=\s*["']([^"']+)["']/);
          if (bm) {
            const clean = sanitizeResourceName(bm[1]);
            if (clean) curBlock.binding = clean;
          }
        }
      } else if (section === "triggers" || section.endsWith(".triggers")) {
        if (/^crons\s*=\s*\[.+\]/.test(line)) hasCrons = true;
      }
    }
    flushBlock();
  }

  const drivers = [];
  const summaryParts = [];

  if (r2Count > 0) {
    const label =
      r2Names.size === 1
        ? `R2 bucket (${[...r2Names][0]})`
        : r2Names.size > 1 && r2Names.size <= 3
          ? `R2 buckets (${[...r2Names].join(", ")})`
          : `R2 buckets (${r2Count})`;
    drivers.push(label);
    summaryParts.push(`${r2Count} R2 bucket${r2Count === 1 ? "" : "s"}`);
  }
  if (d1Count > 0) {
    const label =
      d1Names.size === 1
        ? `D1 database (${[...d1Names][0]})`
        : d1Names.size > 1 && d1Names.size <= 3
          ? `D1 databases (${[...d1Names].join(", ")})`
          : `D1 databases (${d1Count})`;
    drivers.push(label);
    summaryParts.push(`${d1Count} D1 database${d1Count === 1 ? "" : "s"}`);
  }
  if (kvCount > 0) {
    drivers.push(`KV namespaces (${kvCount})`);
    summaryParts.push(`${kvCount} KV namespace${kvCount === 1 ? "" : "s"}`);
  }
  if (doCount > 0) {
    drivers.push(`Durable Objects (${doCount})`);
    summaryParts.push(`${doCount} Durable Object${doCount === 1 ? "" : "s"}`);
  }
  if (queueCount > 0) {
    drivers.push(`Cloudflare Queues (${queueCount})`);
    summaryParts.push(`${queueCount} Queue binding${queueCount === 1 ? "" : "s"}`);
  }
  if (hasAi) {
    drivers.push("Workers AI binding");
    summaryParts.push("Workers AI");
  }
  if (hasVectorize) {
    drivers.push("Vectorize index");
    summaryParts.push("Vectorize");
  }
  if (hasHyperdrive) {
    drivers.push("Hyperdrive");
    summaryParts.push("Hyperdrive");
  }
  if (hasCrons) {
    drivers.push("Cron Triggers");
    summaryParts.push("Cron Triggers");
  }

  return {
    configFiles: configs.map((c) => c.relPath),
    drivers: sanitizeDriverList(drivers),
    summaryParts,
  };
}

// ============================================================================
// 2. PER-PROVIDER READ-ONLY TELEMETRY COLLECTORS
// ============================================================================

function collectGcpBaseline(prov) {
  const projRes = runReadOnlyCli("gcloud", ["config", "get-value", "project"]);
  if (projRes.missing) {
    return {
      id: "gcp",
      collected: false,
      usageSummary: redactSecrets(prov.usageSummary || ""),
      detectedCostDrivers: sanitizeDriverList(prov.detectedCostDrivers),
      ...preserveSpend(prov),
      note: "gcloud CLI not found on PATH; install Google Cloud SDK or enter monthly spend estimate.",
    };
  }

  const rawProject = projRes.ok
    ? projRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l && l !== "(unset)") || ""
    : "";
  const validProject = GCP_PROJECT_ID_RE.test(rawProject) ? rawProject : "";
  const projectArgs = validProject ? ["--project", validProject] : [];

  const enabledApis = [];
  const svcRes = runReadOnlyCli("gcloud", [
    "services",
    "list",
    "--enabled",
    "--format=value(config.name)",
    ...projectArgs,
  ]);
  if (svcRes.ok) {
    const seenApi = new Set();
    for (const line of svcRes.stdout.split(/\r?\n/)) {
      const apiName = line.trim().toLowerCase();
      const friendly = BILLABLE_GCP_APIS.get(apiName);
      if (friendly && !seenApi.has(friendly)) {
        seenApi.add(friendly);
        enabledApis.push(friendly);
      }
    }
  }

  let totalCloudRun = 0;
  let warmCloudRun = 0;
  const runRes = runReadOnlyCli("gcloud", ["run", "services", "list", "--format=json", ...projectArgs]);
  if (runRes.ok && runRes.stdout.trim()) {
    try {
      const services = JSON.parse(runRes.stdout);
      if (Array.isArray(services)) {
        totalCloudRun = services.length;
        for (const svc of services) {
          const minScaleAnno = Number(
            svc?.spec?.template?.metadata?.annotations?.["autoscaling.knative.dev/minScale"] ??
              svc?.metadata?.annotations?.["run.googleapis.com/minScale"] ??
              svc?.template?.scaling?.minInstanceCount ??
              svc?.spec?.template?.scaling?.minInstanceCount ??
              0
          );
          if (Number.isFinite(minScaleAnno) && minScaleAnno > 0) {
            warmCloudRun += 1;
          }
        }
      }
    } catch {
      // ignore malformed JSON
    }
  }

  let billingEnabled = null;
  if (validProject) {
    const billRes = runReadOnlyCli("gcloud", ["billing", "projects", "describe", validProject, "--format=json"]);
    if (billRes.ok && billRes.stdout.trim()) {
      try {
        const parsed = JSON.parse(billRes.stdout);
        if (typeof parsed?.billingEnabled === "boolean") {
          billingEnabled = parsed.billingEnabled;
        }
      } catch {
        // ignore
      }
    }
  }

  const collected = Boolean(svcRes.ok || runRes.ok || billingEnabled !== null);
  if (!collected) {
    return {
      id: "gcp",
      collected: false,
      usageSummary: redactSecrets(prov.usageSummary || ""),
      detectedCostDrivers: sanitizeDriverList(prov.detectedCostDrivers),
      ...preserveSpend(prov),
      note: validProject
        ? `Signed in to GCP project ${validProject}, but read-only API/Cloud Run inspection lacked IAM permissions; enter monthly spend estimate.`
        : "Signed in to gcloud, but no active project is configured (`gcloud config set project <id>`).",
    };
  }

  const drivers = [];
  if (warmCloudRun > 0) {
    drivers.push(`Warm Cloud Run instances (${warmCloudRun} service${warmCloudRun === 1 ? "" : "s"} with minScale > 0)`);
  } else if (totalCloudRun > 0) {
    drivers.push(`Cloud Run (${totalCloudRun} service${totalCloudRun === 1 ? "" : "s"})`);
  }
  for (const api of enabledApis) {
    drivers.push(`${api} enabled`);
  }

  const parts = [];
  const header = validProject ? `Project ${validProject}` : "Active GCP project";
  if (enabledApis.length > 0) {
    const preview = enabledApis.slice(0, 5).join(", ");
    const suffix = enabledApis.length > 5 ? `, +${enabledApis.length - 5}` : "";
    parts.push(`${enabledApis.length} billable API${enabledApis.length === 1 ? "" : "s"} enabled (${preview}${suffix})`);
  }
  if (warmCloudRun > 0) {
    parts.push(`${warmCloudRun} warm Cloud Run service${warmCloudRun === 1 ? "" : "s"}`);
  } else if (totalCloudRun > 0) {
    parts.push(`${totalCloudRun} Cloud Run service${totalCloudRun === 1 ? "" : "s"} (scale-to-zero)`);
  }
  if (billingEnabled === true) {
    parts.push("billing enabled");
  } else if (billingEnabled === false) {
    parts.push("billing disabled");
  }

  const summary = redactSecrets(`${header}: ${parts.join("; ") || "CLI verified"}`, 300);
  return {
    id: "gcp",
    collected: true,
    usageSummary: summary,
    detectedCostDrivers: sanitizeDriverList(drivers, 8),
    ...preserveSpend(prov),
    note:
      prov.monthlySpendUsd == null
        ? "Collected live GCP API & Cloud Run inventory; enter monthly billing estimate from Cloud Billing Console if known."
        : "Collected live GCP API & Cloud Run inventory.",
  };
}

function collectCloudflareBaseline(prov, folderPath) {
  const localBindings = parseWranglerBindings(folderPath);
  let whoamiRes = runReadOnlyCli("wrangler", ["whoami"]);
  if (whoamiRes.missing) {
    whoamiRes = runReadOnlyCli("cf", ["whoami"]);
  }
  const combined = `${whoamiRes.stdout}\n${whoamiRes.stderr}`;
  const cliVerified = Boolean(
    whoamiRes.ok && !/not authenticated|not logged in|please run.*login/i.test(combined)
  );

  let acctName = "";
  if (cliVerified) {
    const acctRowMatch = whoamiRes.stdout.match(/│\s*([^│\n]+?)\s*│\s*[0-9a-f]{16,}\s*│/i);
    if (acctRowMatch && !/^account name$/i.test(acctRowMatch[1].trim())) {
      acctName = redactSecrets(acctRowMatch[1], 48);
    }
  }

  if (!localBindings && !cliVerified) {
    return {
      id: "cloudflare",
      collected: false,
      usageSummary: redactSecrets(prov.usageSummary || ""),
      detectedCostDrivers: sanitizeDriverList(prov.detectedCostDrivers),
      ...preserveSpend(prov),
      note: whoamiRes.missing
        ? "wrangler CLI not found and no local wrangler.toml/wrangler.jsonc detected; enter monthly spend estimate."
        : "Could not verify Cloudflare auth or local wrangler config bindings; run `wrangler login` or enter monthly spend estimate.",
    };
  }

  const drivers = localBindings ? localBindings.drivers : [];
  if (drivers.length === 0 && cliVerified) {
    drivers.push("Cloudflare Workers");
  }

  const parts = [];
  if (localBindings && localBindings.summaryParts.length > 0) {
    parts.push(`Bindings (${localBindings.configFiles[0]}): ${localBindings.summaryParts.join(", ")}`);
  } else if (localBindings) {
    parts.push(`Workers config (${localBindings.configFiles[0]})`);
  }
  if (cliVerified) {
    parts.push(acctName ? `Wrangler verified (${acctName})` : "Wrangler CLI verified");
  } else {
    parts.push("local wrangler config parsed");
  }

  return {
    id: "cloudflare",
    collected: true,
    usageSummary: redactSecrets(parts.join(" · "), 300),
    detectedCostDrivers: sanitizeDriverList(drivers, 8),
    ...preserveSpend(prov),
    note: cliVerified
      ? "Verified wrangler auth and parsed local bindings; enter monthly spend from Cloudflare Billing if known."
      : "Parsed local wrangler bindings (wrangler CLI not signed in on this shell); run `wrangler login` for live account check.",
  };
}

function collectAwsBaseline(prov) {
  const now = new Date();
  const startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const fmtDate = (d) => d.toISOString().slice(0, 10);
  const startStr = fmtDate(startDate);
  const endStr = fmtDate(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startStr) || !/^\d{4}-\d{2}-\d{2}$/.test(endStr)) {
    return {
      id: "aws",
      collected: false,
      usageSummary: redactSecrets(prov.usageSummary || ""),
      detectedCostDrivers: sanitizeDriverList(prov.detectedCostDrivers),
      ...preserveSpend(prov),
      note: "Signed in to AWS; enable ce:GetCostAndUsage or enter monthly spend estimate",
    };
  }

  const ceRes = runReadOnlyCli("aws", [
    "ce",
    "get-cost-and-usage",
    "--time-period",
    `Start=${startStr},End=${endStr}`,
    "--granularity",
    "MONTHLY",
    "--metrics",
    "UnblendedCost",
    "--group-by",
    "Type=DIMENSION,Key=SERVICE",
    "--output",
    "json",
  ]);

  if (!ceRes.ok || !ceRes.stdout.trim()) {
    return {
      id: "aws",
      collected: false,
      usageSummary: redactSecrets(prov.usageSummary || ""),
      detectedCostDrivers: sanitizeDriverList(prov.detectedCostDrivers),
      ...preserveSpend(prov),
      note: "Signed in to AWS; enable ce:GetCostAndUsage or enter monthly spend estimate",
    };
  }

  try {
    const parsed = JSON.parse(ceRes.stdout);
    const serviceTotals = new Map();
    let grandTotal = 0;

    for (const period of Array.isArray(parsed?.ResultsByTime) ? parsed.ResultsByTime : []) {
      const groups = Array.isArray(period?.Groups) ? period.Groups : [];
      if (groups.length > 0) {
        for (const g of groups) {
          const svcName = redactSecrets(g?.Keys?.[0] || "Other AWS", 64);
          const amt = Number(g?.Metrics?.UnblendedCost?.Amount ?? 0);
          if (!Number.isFinite(amt) || amt <= 0) continue;
          grandTotal += amt;
          serviceTotals.set(svcName, (serviceTotals.get(svcName) || 0) + amt);
        }
      } else {
        const totalAmt = Number(period?.Total?.UnblendedCost?.Amount ?? 0);
        if (Number.isFinite(totalAmt) && totalAmt > 0) {
          grandTotal += totalAmt;
        }
      }
    }

    const monthlySpendUsd = Math.max(0, Math.round(grandTotal));
    const topServices = [...serviceTotals.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4);

    const topFormatted = topServices.map(([svc, amt]) => `${svc} ($${Math.round(amt)})`);
    const usageSummary =
      topFormatted.length > 0
        ? redactSecrets(`30-day AWS Cost Explorer total ~$${monthlySpendUsd}: ${topFormatted.join(", ")}`, 300)
        : `30-day AWS Cost Explorer total: ~$${monthlySpendUsd}`;

    return {
      id: "aws",
      collected: true,
      usageSummary,
      detectedCostDrivers: sanitizeDriverList(topFormatted, 6),
      monthlySpendUsd,
      authoritativeSpend: true,
      note: `Measured 30-day UnblendedCost via AWS Cost Explorer (${startStr} to ${endStr}).`,
    };
  } catch {
    return {
      id: "aws",
      collected: false,
      usageSummary: redactSecrets(prov.usageSummary || ""),
      detectedCostDrivers: sanitizeDriverList(prov.detectedCostDrivers),
      ...preserveSpend(prov),
      note: "Signed in to AWS; enable ce:GetCostAndUsage or enter monthly spend estimate",
    };
  }
}

function collectVercelBaseline(prov, folderPath) {
  const res = runReadOnlyCli("vercel", ["ls"], { cwd: folderPath });
  if (!res.ok) {
    return {
      id: "vercel",
      collected: false,
      usageSummary: redactSecrets(prov.usageSummary || ""),
      detectedCostDrivers: sanitizeDriverList(prov.detectedCostDrivers),
      ...preserveSpend(prov),
      note: res.missing
        ? "vercel CLI not found; enter monthly spend estimate from Vercel Usage."
        : "Signed in to Vercel; could not list deployments for this workspace.",
    };
  }
  const urlLines = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /https?:\/\/[^\s]+/i.test(l));
  const count = urlLines.length;
  return {
    id: "vercel",
    collected: true,
    usageSummary: count > 0 ? `Vercel CLI inventory: ${count} recent deployment${count === 1 ? "" : "s"} listed` : "Vercel CLI verified (0 recent deployments in current scope)",
    detectedCostDrivers: sanitizeDriverList(count > 0 ? [`Vercel deployments (${count} listed)`] : ["Vercel Hosting"]),
    ...preserveSpend(prov),
    note: "Collected read-only Vercel deployment inventory; enter monthly spend from Vercel Billing if known.",
  };
}

function collectFlyBaseline(prov) {
  let res = runReadOnlyCli("flyctl", ["apps", "list", "--json"]);
  if (res.missing) {
    res = runReadOnlyCli("fly", ["apps", "list", "--json"]);
  }
  if (!res.ok || !res.stdout.trim()) {
    return {
      id: "fly",
      collected: false,
      usageSummary: redactSecrets(prov.usageSummary || ""),
      detectedCostDrivers: sanitizeDriverList(prov.detectedCostDrivers),
      ...preserveSpend(prov),
      note: "Signed in to Fly.io; could not read app inventory. Enter monthly spend estimate.",
    };
  }
  try {
    const apps = JSON.parse(res.stdout);
    const list = Array.isArray(apps) ? apps : [];
    const deployed = list.filter((a) => /^(deployed|running|started)$/i.test(String(a?.Status || a?.status || ""))).length;
    return {
      id: "fly",
      collected: true,
      usageSummary: `Fly.io inventory: ${list.length} app${list.length === 1 ? "" : "s"} (${deployed} deployed)`,
      detectedCostDrivers: sanitizeDriverList(
        deployed > 0 ? [`Fly Machines (${deployed} deployed app${deployed === 1 ? "" : "s"})`] : ["Fly.io apps"]
      ),
      ...preserveSpend(prov),
      note: "Collected read-only Fly.io app inventory; enter monthly spend from Fly Billing if known.",
    };
  } catch {
    return {
      id: "fly",
      collected: false,
      usageSummary: redactSecrets(prov.usageSummary || ""),
      detectedCostDrivers: sanitizeDriverList(prov.detectedCostDrivers),
      ...preserveSpend(prov),
      note: "Signed in to Fly.io; enter monthly spend estimate from Fly Billing.",
    };
  }
}

function collectRailwayBaseline(prov, folderPath) {
  let res = runReadOnlyCli("railway", ["status"], { cwd: folderPath });
  if (!res.ok && !res.missing) {
    res = runReadOnlyCli("railway", ["list"]);
  }
  if (!res.ok) {
    return {
      id: "railway",
      collected: false,
      usageSummary: redactSecrets(prov.usageSummary || ""),
      detectedCostDrivers: sanitizeDriverList(prov.detectedCostDrivers),
      ...preserveSpend(prov),
      note: "Signed in to Railway; link a project or enter monthly spend estimate from Railway Usage.",
    };
  }
  const lines = res.stdout
    .split(/\r?\n/)
    .map((l) => redactSecrets(l, 80))
    .filter(Boolean)
    .slice(0, 3);
  return {
    id: "railway",
    collected: true,
    usageSummary: redactSecrets(`Railway inventory: ${lines.join(" · ") || "CLI verified"}`, 300),
    detectedCostDrivers: sanitizeDriverList(["Railway Services"]),
    ...preserveSpend(prov),
    note: "Collected read-only Railway status; enter monthly spend from Railway Usage if known.",
  };
}

function collectSupabaseBaseline(prov) {
  let res = runReadOnlyCli("supabase", ["projects", "list", "--output", "json"]);
  if (res.ok && res.stdout.trim()) {
    try {
      const projects = JSON.parse(res.stdout);
      const list = Array.isArray(projects) ? projects : [];
      return {
        id: "supabase",
        collected: true,
        usageSummary: `Supabase inventory: ${list.length} project${list.length === 1 ? "" : "s"} accessible`,
        detectedCostDrivers: sanitizeDriverList(
          list.length > 0 ? [`Supabase Postgres (${list.length} project${list.length === 1 ? "" : "s"})`] : ["Supabase Postgres"]
        ),
        ...preserveSpend(prov),
        note: "Collected read-only Supabase project inventory; enter monthly spend from Supabase Billing if known.",
      };
    } catch {
      // fall through to text table check
    }
  }
  res = runReadOnlyCli("supabase", ["projects", "list"]);
  if (!res.ok) {
    return {
      id: "supabase",
      collected: false,
      usageSummary: redactSecrets(prov.usageSummary || ""),
      detectedCostDrivers: sanitizeDriverList(prov.detectedCostDrivers),
      ...preserveSpend(prov),
      note: "Signed in to Supabase; could not list projects. Enter monthly spend estimate.",
    };
  }
  const dataLines = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.includes("│") && !/LINKED|ORG ID|REFERENCE ID/i.test(l) && !/^[─┼┴┬┌┐└┘]+$/.test(l));
  return {
    id: "supabase",
    collected: true,
    usageSummary: `Supabase inventory: ${dataLines.length} project${dataLines.length === 1 ? "" : "s"} listed`,
    detectedCostDrivers: sanitizeDriverList([`Supabase Postgres (${dataLines.length} listed)`]),
    ...preserveSpend(prov),
    note: "Collected read-only Supabase project inventory; enter monthly spend from Supabase Billing if known.",
  };
}

function collectAzureBaseline(prov) {
  const res = runReadOnlyCli("az", ["account", "show", "--output", "json"]);
  if (!res.ok || !res.stdout.trim()) {
    return {
      id: "azure",
      collected: false,
      usageSummary: redactSecrets(prov.usageSummary || ""),
      detectedCostDrivers: sanitizeDriverList(prov.detectedCostDrivers),
      ...preserveSpend(prov),
      note: "Signed in to Azure; could not inspect active subscription. Enter monthly spend estimate.",
    };
  }
  try {
    const parsed = JSON.parse(res.stdout);
    const subName = redactSecrets(parsed?.name || "Active subscription", 64);
    const state = redactSecrets(parsed?.state || "Enabled", 24);
    return {
      id: "azure",
      collected: true,
      usageSummary: `Azure subscription "${subName}" (${state})`,
      detectedCostDrivers: sanitizeDriverList([`Azure subscription: ${subName}`]),
      ...preserveSpend(prov),
      note: "Verified active Azure subscription; enter monthly spend from Azure Cost Management if known.",
    };
  } catch {
    return {
      id: "azure",
      collected: false,
      usageSummary: redactSecrets(prov.usageSummary || ""),
      detectedCostDrivers: sanitizeDriverList(prov.detectedCostDrivers),
      ...preserveSpend(prov),
      note: "Signed in to Azure; enter monthly spend estimate from Azure Cost Management.",
    };
  }
}

function collectNetlifyBaseline(prov, folderPath) {
  const res = runReadOnlyCli("netlify", ["status"], { cwd: folderPath });
  if (!res.ok) {
    return {
      id: "netlify",
      collected: false,
      usageSummary: redactSecrets(prov.usageSummary || ""),
      detectedCostDrivers: sanitizeDriverList(prov.detectedCostDrivers),
      ...preserveSpend(prov),
      note: "Signed in to Netlify; could not read linked site status. Enter monthly spend estimate.",
    };
  }
  const siteMatch = res.stdout.match(/Current project:\s*([^\n]+)/i) || res.stdout.match(/Site name:\s*([^\n]+)/i);
  const siteName = siteMatch ? redactSecrets(siteMatch[1], 64) : "";
  return {
    id: "netlify",
    collected: true,
    usageSummary: siteName ? `Netlify site "${siteName}" linked` : "Netlify CLI verified",
    detectedCostDrivers: sanitizeDriverList(siteName ? [`Netlify site: ${siteName}`] : ["Netlify Hosting"]),
    ...preserveSpend(prov),
    note: "Collected read-only Netlify status; enter monthly spend from Netlify Billing if known.",
  };
}

function collectDigitalOceanBaseline(prov) {
  const res = runReadOnlyCli("doctl", ["account", "get", "--output", "json"]);
  if (!res.ok) {
    return {
      id: "digitalocean",
      collected: false,
      usageSummary: redactSecrets(prov.usageSummary || ""),
      detectedCostDrivers: sanitizeDriverList(prov.detectedCostDrivers),
      ...preserveSpend(prov),
      note: "Signed in to DigitalOcean; enter monthly spend estimate from DigitalOcean Billing.",
    };
  }
  return {
    id: "digitalocean",
    collected: true,
    usageSummary: "DigitalOcean CLI account verified",
    detectedCostDrivers: sanitizeDriverList(["DigitalOcean resources"]),
    ...preserveSpend(prov),
    note: "Verified DigitalOcean CLI; enter monthly spend from DigitalOcean Billing if known.",
  };
}

// ============================================================================
// 3. DEMO MODE & PUBLIC ENTRYPOINT
// ============================================================================

function collectDemoBaselines(providers) {
  const list = Array.isArray(providers) && providers.length > 0
    ? providers
    : [
        { id: "gcp", kind: "cloud", authStatus: "signed-in", skipped: false },
        { id: "cloudflare", kind: "cloud", authStatus: "signed-in", skipped: false },
      ];

  return list.map((prov) => {
    const id = String(prov?.id || "").trim().toLowerCase();
    if (prov?.skipped) {
      return {
        id,
        collected: false,
        usageSummary: redactSecrets(prov.usageSummary || ""),
        detectedCostDrivers: sanitizeDriverList(prov.detectedCostDrivers),
        ...preserveSpend(prov),
        note: "Provider skipped.",
      };
    }
    if (id === "gcp") {
      return {
        id: "gcp",
        collected: true,
        usageSummary:
          "Project kestrel-media-demo: 3 billable APIs enabled (Cloud Storage, Transcoder API, Firestore); 180 GB/mo egress · 12k transcoder jobs/mo",
        detectedCostDrivers: [
          "Cloud Storage egress (180 GB/mo)",
          "Transcoder API (12k jobs/mo)",
          "Firestore enabled",
        ],
        monthlySpendUsd: typeof prov?.monthlySpendUsd === "number" ? prov.monthlySpendUsd : 420,
        authoritativeSpend: true,
        note: "Anonymized demo cloud baseline (no host CLI queried).",
      };
    }
    if (id === "cloudflare") {
      return {
        id: "cloudflare",
        collected: true,
        usageSummary:
          "Bindings (wrangler.toml): 1 R2 bucket, Workers preview cache · 4.2M Workers requests/mo",
        detectedCostDrivers: ["Workers requests (4.2M/mo)", "R2 buckets (preview-cache)"],
        monthlySpendUsd: typeof prov?.monthlySpendUsd === "number" ? prov.monthlySpendUsd : 85,
        authoritativeSpend: true,
        note: "Anonymized demo cloud baseline (no host CLI queried).",
      };
    }
    return {
      id,
      collected: false,
      usageSummary: redactSecrets(prov.usageSummary || ""),
      detectedCostDrivers: sanitizeDriverList(prov.detectedCostDrivers),
      ...preserveSpend(prov),
      note: "Anonymized demo provider — enter estimate or check dashboard.",
    };
  });
}

function buildUnsignedNote(prov) {
  if (prov?.kind === "api") {
    const cmd = prov?.signInCommand ? ` (${prov.signInCommand})` : "";
    return redactSecrets(
      `Metered API — check billing dashboard${cmd} and enter monthly spend estimate.`,
      200
    );
  }
  if (prov?.authStatus === "cli-missing") {
    return redactSecrets(
      `CLI not installed — install the provider CLI or enter a monthly spend estimate manually.`,
      200
    );
  }
  if (prov?.signInCommand) {
    return redactSecrets(
      `Not signed in — run \`${prov.signInCommand}\` and re-check to pull live telemetry, or enter a monthly spend estimate.`,
      200
    );
  }
  return "Not signed in — check your provider billing dashboard and enter a monthly spend estimate.";
}

/**
 * Deterministically collects read-only usage baselines and cost drivers for
 * the given project workspace and cloud providers.
 */
export function collectCloudUsageBaselines({ folderPath = "", providers = [], isDemo = false } = {}) {
  const collectedAt = utcNow();

  if (isDemo) {
    return {
      collectedAt,
      results: collectDemoBaselines(providers),
    };
  }

  const results = [];
  for (const prov of Array.isArray(providers) ? providers : []) {
    const id = String(prov?.id || "").trim().toLowerCase();
    if (!id) continue;

    if (prov.skipped) {
      results.push({
        id,
        collected: false,
        usageSummary: redactSecrets(prov.usageSummary || ""),
        detectedCostDrivers: sanitizeDriverList(prov.detectedCostDrivers),
        ...preserveSpend(prov),
        note: "Provider skipped.",
      });
      continue;
    }

    // Unsigned or metered API providers: NEVER call host CLI; preserve user spend & summary untouched!
    if (prov.kind === "api" || prov.authStatus !== "signed-in") {
      let localDrivers = sanitizeDriverList(prov.detectedCostDrivers);
      if (id === "cloudflare" && localDrivers.length === 0 && folderPath) {
        const parsed = parseWranglerBindings(folderPath);
        if (parsed && parsed.drivers.length > 0) {
          localDrivers = parsed.drivers;
        }
      }
      results.push({
        id,
        collected: false,
        usageSummary: redactSecrets(prov.usageSummary || ""),
        detectedCostDrivers: localDrivers,
        ...preserveSpend(prov),
        note: buildUnsignedNote(prov),
      });
      continue;
    }

    switch (id) {
      case "gcp":
        results.push(collectGcpBaseline(prov));
        break;
      case "cloudflare":
        results.push(collectCloudflareBaseline(prov, folderPath));
        break;
      case "aws":
        results.push(collectAwsBaseline(prov));
        break;
      case "vercel":
        results.push(collectVercelBaseline(prov, folderPath));
        break;
      case "fly":
        results.push(collectFlyBaseline(prov));
        break;
      case "railway":
        results.push(collectRailwayBaseline(prov, folderPath));
        break;
      case "supabase":
        results.push(collectSupabaseBaseline(prov));
        break;
      case "azure":
        results.push(collectAzureBaseline(prov));
        break;
      case "netlify":
        results.push(collectNetlifyBaseline(prov, folderPath));
        break;
      case "digitalocean":
        results.push(collectDigitalOceanBaseline(prov));
        break;
      default:
        results.push({
          id,
          collected: false,
          usageSummary: redactSecrets(prov.usageSummary || ""),
          detectedCostDrivers: sanitizeDriverList(prov.detectedCostDrivers),
          ...preserveSpend(prov),
          note: "Check provider billing dashboard and enter monthly spend estimate.",
        });
        break;
    }
  }

  return { collectedAt, results };
}

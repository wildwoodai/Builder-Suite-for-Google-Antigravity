/**
 * cloud-detector.mjs — Read-Only Cloud Provider & Metered API Detector for Builder Suite Optimizer
 *
 * Inspects a local project workspace (strictly canonical-path-contained, read-only,
 * zero secret reads) for cloud infrastructure and metered API usage, and optionally
 * runs hardcoded read-only CLI status checks (`shell: false`, short timeout) to report
 * whether the user is already signed in for live usage baselines.
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const MAX_SYMLINK_HOPS = 16;
const MAX_SCAN_DIRS = 24;
const MAX_MANIFEST_READS = 30;
const MAX_TEXT_BYTES = 131072;
const CLI_PROBE_TIMEOUT_MS = 2500;

export const SUPPORTED_CLOUD_PROVIDERS = Object.freeze([
  // Cloud infrastructure (kind: "cloud")
  {
    id: "gcp",
    name: "Google Cloud & Firebase",
    kind: "cloud",
    authMethod: "cli",
    signInCommand: "gcloud auth login",
    pluginHint: "Install Google Cloud Developer plugin (Developer Knowledge MCP) or connect Data Agent Kit in Plugins Manager",
    pluginInstallCmd: "agy plugin install google-cloud-developer",
    liveDocsMcp: "Developer Knowledge MCP (google-cloud-developer)",
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    kind: "cloud",
    authMethod: "cli",
    signInCommand: "wrangler login",
    pluginHint: "Connect Cloudflare MCP plugin (live Workers/R2/D1 docs) in Antigravity Plugins Manager",
    liveDocsMcp: "Cloudflare MCP (antigravity-plugins-partners/plugin/cloudflare)",
  },
  {
    id: "aws",
    name: "Amazon Web Services",
    kind: "cloud",
    authMethod: "cli",
    signInCommand: "aws sso login",
    pluginHint: "Or run aws configure for static IAM profiles",
  },
  {
    id: "azure",
    name: "Microsoft Azure",
    kind: "cloud",
    authMethod: "cli",
    signInCommand: "az login",
  },
  {
    id: "vercel",
    name: "Vercel",
    kind: "cloud",
    authMethod: "cli",
    signInCommand: "vercel login",
  },
  {
    id: "supabase",
    name: "Supabase",
    kind: "cloud",
    authMethod: "cli",
    signInCommand: "supabase login",
  },
  {
    id: "netlify",
    name: "Netlify",
    kind: "cloud",
    authMethod: "cli",
    signInCommand: "netlify login",
    pluginHint: "Or connect Netlify in Antigravity Plugins Manager",
    liveDocsMcp: "Netlify MCP (antigravity-plugins-partners/plugin/netlify)",
  },
  {
    id: "fly",
    name: "Fly.io",
    kind: "cloud",
    authMethod: "cli",
    signInCommand: "fly auth login",
  },
  {
    id: "railway",
    name: "Railway",
    kind: "cloud",
    authMethod: "cli",
    signInCommand: "railway login",
  },
  {
    id: "neon",
    name: "Neon Postgres",
    kind: "cloud",
    authMethod: "dashboard",
    signInCommand: "neonctl auth",
  },
  {
    id: "mongodb",
    name: "MongoDB Atlas",
    kind: "cloud",
    authMethod: "dashboard",
    signInCommand: "atlas auth login",
  },
  {
    id: "digitalocean",
    name: "DigitalOcean",
    kind: "cloud",
    authMethod: "cli",
    signInCommand: "doctl auth init",
  },

  // Metered APIs (kind: "api")
  {
    id: "openai",
    name: "OpenAI API",
    kind: "api",
    authMethod: "env",
    signInCommand: "Check usage at platform.openai.com/usage",
  },
  {
    id: "anthropic",
    name: "Anthropic API",
    kind: "api",
    authMethod: "env",
    signInCommand: "Check usage at console.anthropic.com/settings/billing",
  },
  {
    id: "gemini-api",
    name: "Google Gemini API",
    kind: "api",
    authMethod: "env",
    signInCommand: "Check usage at aistudio.google.com",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    kind: "api",
    authMethod: "env",
    signInCommand: "Check usage at openrouter.ai/activity",
  },
  {
    id: "stripe",
    name: "Stripe",
    kind: "api",
    authMethod: "mcp",
    signInCommand: "stripe login",
    pluginHint: "Connect Stripe MCP plugin (live API docs & analytics) in Antigravity Plugins Manager",
    liveDocsMcp: "Stripe MCP (antigravity-plugins-partners/plugin/stripe)",
  },
  {
    id: "datadog",
    name: "Datadog",
    kind: "api",
    authMethod: "env",
    signInCommand: "Check usage in Datadog Plan & Usage",
  },
  {
    id: "sentry",
    name: "Sentry",
    kind: "api",
    authMethod: "env",
    signInCommand: "Check usage in Sentry Subscription & Usage",
  },
  {
    id: "twilio",
    name: "Twilio / SendGrid / Resend",
    kind: "api",
    authMethod: "env",
    signInCommand: "Check monthly usage in provider billing dashboard",
  },
  {
    id: "dataforseo",
    name: "DataForSEO",
    kind: "api",
    authMethod: "env",
    signInCommand: "Check API spend at app.dataforseo.com",
  },
]);

export const SUPPORTED_CLOUD_PROVIDER_MAP = new Map(
  SUPPORTED_CLOUD_PROVIDERS.map((p) => [p.id, p])
);

export const VALID_CLOUD_PROVIDER_IDS = new Set(SUPPORTED_CLOUD_PROVIDERS.map((p) => p.id));

function utcNow() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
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

function safeIsFile(p, rootDir) {
  try {
    const real = canonicalPath(p);
    if (!real) return false;
    if (rootDir && !isInsideRoot(real, rootDir)) return false;
    return fs.lstatSync(real).isFile();
  } catch {
    return false;
  }
}

function safeReadText(filePath, rootDir, maxBytes = MAX_TEXT_BYTES) {
  try {
    const realFile = canonicalPath(filePath);
    if (!realFile) return "";
    if (!rootDir || !isInsideRoot(realFile, rootDir)) return "";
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

function sanitizeLabel(raw, maxLen = 88) {
  const noAnsi = String(raw || "").replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "");
  const clean = noAnsi
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{12,}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}(?:\.[A-Za-z0-9_-]+)?)\b/g, "[redacted]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]{12,}\b/gi, "Bearer [redacted]")
    .replace(/\b[0-9a-f]{32,}\b/gi, "[id]")
    .replace(/\s+/g, " ")
    .trim();
  return clean.slice(0, maxLen);
}

// ============================================================================
// 1. CODEBASE SIGNAL RULES (Configs, SDK Packages, .env.example Var Names)
// ============================================================================

const CONFIG_FILE_SIGNALS = [
  { file: "firebase.json", provider: "gcp", service: "Firebase" },
  { file: ".firebaserc", provider: "gcp", service: "Firebase" },
  { file: "apphosting.yaml", provider: "gcp", service: "Firebase App Hosting" },
  { file: "app.yaml", provider: "gcp", service: "App Engine" },
  { file: "cloudbuild.yaml", provider: "gcp", service: "Cloud Build" },
  { file: "firestore.rules", provider: "gcp", service: "Firestore" },
  { file: "wrangler.toml", provider: "cloudflare", service: "Workers", parseWrangler: true },
  { file: "wrangler.json", provider: "cloudflare", service: "Workers", parseWrangler: true },
  { file: "wrangler.jsonc", provider: "cloudflare", service: "Workers", parseWrangler: true },
  { file: "vercel.json", provider: "vercel", service: "Vercel Hosting" },
  { file: "netlify.toml", provider: "netlify", service: "Netlify Hosting" },
  { file: "fly.toml", provider: "fly", service: "Fly Machines" },
  { file: "railway.json", provider: "railway", service: "Railway Services" },
  { file: "railway.toml", provider: "railway", service: "Railway Services" },
  { file: path.join("supabase", "config.toml"), provider: "supabase", service: "Supabase Postgres" },
  { file: "serverless.yml", provider: "aws", service: "Serverless / Lambda" },
  { file: "serverless.yaml", provider: "aws", service: "Serverless / Lambda" },
  { file: "serverless.ts", provider: "aws", service: "Serverless / Lambda" },
  { file: "sst.config.ts", provider: "aws", service: "SST / AWS" },
  { file: "sst.config.js", provider: "aws", service: "SST / AWS" },
  { file: "cdk.json", provider: "aws", service: "AWS CDK" },
  { file: "samconfig.toml", provider: "aws", service: "AWS SAM" },
  { file: "azure.yaml", provider: "azure", service: "Azure Developer CLI" },
  { file: "staticwebapp.config.json", provider: "azure", service: "Static Web Apps" },
  { file: path.join(".do", "app.yaml"), provider: "digitalocean", service: "App Platform" },
];

const JS_DEP_RULES = [
  // GCP / Firebase
  { match: /^@google-cloud\/firestore$/i, provider: "gcp", service: "Firestore" },
  { match: /^@google-cloud\/storage$/i, provider: "gcp", service: "Cloud Storage" },
  { match: /^@google-cloud\/bigquery$/i, provider: "gcp", service: "BigQuery" },
  { match: /^@google-cloud\/run$/i, provider: "gcp", service: "Cloud Run" },
  { match: /^@google-cloud\/pubsub$/i, provider: "gcp", service: "Pub/Sub" },
  { match: /^@google-cloud\/tasks$/i, provider: "gcp", service: "Cloud Tasks" },
  { match: /^@google-cloud\/(vertexai|aiplatform)$/i, provider: "gcp", service: "Vertex AI" },
  { match: /^@google-cloud\/spanner$/i, provider: "gcp", service: "Cloud Spanner" },
  { match: /^@google-cloud\/sql-connector$/i, provider: "gcp", service: "Cloud SQL" },
  { match: /^@google-cloud\/secret-manager$/i, provider: "gcp", service: "Secret Manager" },
  { match: /^@google-cloud\/logging$/i, provider: "gcp", service: "Cloud Logging" },
  { match: /^@google-cloud\/video-transcoder$/i, provider: "gcp", service: "Transcoder API" },
  { match: /^@google-cloud\/vision$/i, provider: "gcp", service: "Vision API" },
  { match: /^@google-cloud\//i, provider: "gcp", service: "Google Cloud SDK" },
  { match: /^firebase-admin$/i, provider: "gcp", service: "Firebase Admin" },
  { match: /^firebase-functions$/i, provider: "gcp", service: "Cloud Functions" },
  { match: /^(firebase|@firebase\/.+)$/i, provider: "gcp", service: "Firebase" },

  // Cloudflare
  { match: /^(wrangler|@cloudflare\/workers-types|@cloudflare\/vite-plugin|@cloudflare\/next-on-pages|miniflare|cloudflare)$/i, provider: "cloudflare", service: "Workers" },

  // AWS
  { match: /^@aws-sdk\/client-s3$/i, provider: "aws", service: "S3" },
  { match: /^@aws-sdk\/(client-dynamodb|lib-dynamodb)$/i, provider: "aws", service: "DynamoDB" },
  { match: /^@aws-sdk\/client-lambda$/i, provider: "aws", service: "Lambda" },
  { match: /^@aws-sdk\/client-sqs$/i, provider: "aws", service: "SQS" },
  { match: /^@aws-sdk\/client-sns$/i, provider: "aws", service: "SNS" },
  { match: /^@aws-sdk\/client-rekognition$/i, provider: "aws", service: "Rekognition" },
  { match: /^@aws-sdk\/client-bedrock(-runtime)?$/i, provider: "aws", service: "Bedrock" },
  { match: /^@aws-sdk\/client-ses(v2)?$/i, provider: "aws", service: "SES" },
  { match: /^@aws-sdk\/client-cloudfront$/i, provider: "aws", service: "CloudFront" },
  { match: /^@aws-sdk\/client-rds$/i, provider: "aws", service: "RDS" },
  { match: /^@aws-sdk\/client-ec2$/i, provider: "aws", service: "EC2" },
  { match: /^(@aws-sdk\/|aws-sdk$|aws-cdk(-lib)?$|@aws-amplify\/|sst$)/i, provider: "aws", service: "AWS SDK" },

  // Azure
  { match: /^@azure\/storage-blob$/i, provider: "azure", service: "Blob Storage" },
  { match: /^@azure\/cosmos$/i, provider: "azure", service: "Cosmos DB" },
  { match: /^@azure\/openai$/i, provider: "azure", service: "Azure OpenAI" },
  { match: /^@azure\/functions$/i, provider: "azure", service: "Azure Functions" },
  { match: /^@azure\/service-bus$/i, provider: "azure", service: "Service Bus" },
  { match: /^@azure\//i, provider: "azure", service: "Azure SDK" },

  // Vercel
  { match: /^@vercel\/blob$/i, provider: "vercel", service: "Vercel Blob" },
  { match: /^@vercel\/kv$/i, provider: "vercel", service: "Vercel KV" },
  { match: /^@vercel\/postgres$/i, provider: "vercel", service: "Vercel Postgres" },
  { match: /^(@vercel\/(edge-config|analytics|og|speed-insights)|vercel)$/i, provider: "vercel", service: "Vercel" },

  // Supabase
  { match: /^(@supabase\/.+|supabase)$/i, provider: "supabase", service: "Supabase" },

  // Netlify
  { match: /^@netlify\/blobs$/i, provider: "netlify", service: "Netlify Blobs" },
  { match: /^(@netlify\/functions|@netlify\/.+|netlify-cli)$/i, provider: "netlify", service: "Netlify Functions" },

  // Neon
  { match: /^@neondatabase\/serverless$/i, provider: "neon", service: "Neon Serverless Postgres" },

  // MongoDB
  { match: /^(mongodb|mongoose|@mongodb-js\/.+)$/i, provider: "mongodb", service: "MongoDB" },

  // DigitalOcean
  { match: /^(@digitalocean\/.+|dots)$/i, provider: "digitalocean", service: "DigitalOcean" },

  // Metered APIs
  { match: /^(openai|@ai-sdk\/openai)$/i, provider: "openai", service: "OpenAI API" },
  { match: /^(@anthropic-ai\/.+|@ai-sdk\/anthropic)$/i, provider: "anthropic", service: "Claude API" },
  { match: /^(@google\/genai|@google\/generative-ai|@ai-sdk\/google)$/i, provider: "gemini-api", service: "Gemini API" },
  { match: /^(@openrouter\/.+)$/i, provider: "openrouter", service: "OpenRouter" },
  { match: /^(stripe|@stripe\/.+)$/i, provider: "stripe", service: "Stripe" },
  { match: /^(dd-trace|@datadog\/.+)$/i, provider: "datadog", service: "Datadog" },
  { match: /^@sentry\/.+$/i, provider: "sentry", service: "Sentry" },
  { match: /^twilio$/i, provider: "twilio", service: "Twilio" },
  { match: /^@sendgrid\/.+$/i, provider: "twilio", service: "SendGrid" },
  { match: /^resend$/i, provider: "twilio", service: "Resend" },
  { match: /^(dataforseo|dataforseo-client)$/i, provider: "dataforseo", service: "DataForSEO" },
];

const TEXT_SDK_RULES = [
  // Python / Rust / Go / .NET patterns matched against manifest contents
  { re: /\b(?:google-cloud-firestore|cloud\.google\.com\/go\/firestore|Google\.Cloud\.Firestore)\b/i, provider: "gcp", service: "Firestore" },
  { re: /\b(?:google-cloud-storage|cloud\.google\.com\/go\/storage|Google\.Cloud\.Storage)\b/i, provider: "gcp", service: "Cloud Storage" },
  { re: /\b(?:google-cloud-bigquery|cloud\.google\.com\/go\/bigquery|Google\.Cloud\.BigQuery)\b/i, provider: "gcp", service: "BigQuery" },
  { re: /\b(?:google-cloud-aiplatform|vertexai|firebase-admin|firebase\.google\.com\/go)\b/i, provider: "gcp", service: "Google Cloud / Firebase" },
  { re: /\b(?:boto3|botocore|aws-sdk-go(?:-v2)?|aws-sdk-s3|aws-sdk-dynamodb|AWSSDK\.S3|AWSSDK\.DynamoDB|AWSSDK\.)\b/i, provider: "aws", service: "AWS SDK" },
  { re: /\b(?:azure-storage-blob|Azure\.Storage\.Blobs|azure-cosmos|azure-sdk-for-go|Azure\.AI\.OpenAI)\b/i, provider: "azure", service: "Azure SDK" },
  { re: /\b(?:cloudflare-go|workers-rs)\b/i, provider: "cloudflare", service: "Cloudflare" },
  { re: /\b(?:supabase-py|postgrest|Supabase)\b/, provider: "supabase", service: "Supabase" },
  { re: /\b(?:pymongo|motor|go\.mongodb\.org\/mongo-driver|MongoDB\.Driver)\b/i, provider: "mongodb", service: "MongoDB" },
  { re: /\b(?:pydo|github\.com\/digitalocean\/godo)\b/i, provider: "digitalocean", service: "DigitalOcean" },
  { re: /\b(?:openai|async-openai|github\.com\/openai\/openai-go)\b/i, provider: "openai", service: "OpenAI API" },
  { re: /\b(?:anthropic|anthropic-sdk-go)\b/i, provider: "anthropic", service: "Claude API" },
  { re: /\b(?:google-genai|google-generativeai|google\.golang\.org\/genai)\b/i, provider: "gemini-api", service: "Gemini API" },
  { re: /\b(?:stripe-go|Stripe\.net)\b|(?:^|\s|["'])stripe(?:["']|\s|[=><!~,\[]|$)/im, provider: "stripe", service: "Stripe" },
  { re: /\b(?:ddtrace|datadog)\b/i, provider: "datadog", service: "Datadog" },
  { re: /\b(?:sentry-sdk|sentry-go|Sentry)\b/, provider: "sentry", service: "Sentry" },
  { re: /\b(?:twilio|sendgrid|resend)\b/i, provider: "twilio", service: "Messaging / Email API" },
  { re: /\bdataforseo\b/i, provider: "dataforseo", service: "DataForSEO" },
];

const ENV_NAME_RULES = [
  { re: /^(?:GOOGLE_CLOUD_PROJECT|GCP_PROJECT|GCLOUD_PROJECT|FIREBASE_PROJECT_ID|NEXT_PUBLIC_FIREBASE_|FIRESTORE_|GCS_BUCKET|GOOGLE_APPLICATION_CREDENTIALS)/, provider: "gcp", service: "Google Cloud / Firebase" },
  { re: /^(?:CLOUDFLARE_|CF_ACCOUNT_ID|CF_API_TOKEN|WRANGLER_|R2_BUCKET|R2_ACCOUNT_ID)/, provider: "cloudflare", service: "Cloudflare" },
  { re: /^(?:AWS_REGION|AWS_DEFAULT_REGION|AWS_ACCESS_KEY_ID|AWS_S3_BUCKET|S3_BUCKET|DYNAMODB_TABLE|AWS_LAMBDA_)/, provider: "aws", service: "AWS" },
  { re: /^(?:AZURE_SUBSCRIPTION_ID|AZURE_TENANT_ID|AZURE_CLIENT_ID|AZURE_STORAGE_|AZURE_OPENAI_|AZURE_COSMOS_)/, provider: "azure", service: "Azure" },
  { re: /^(?:VERCEL_PROJECT_ID|VERCEL_ORG_ID|VERCEL_TOKEN|BLOB_READ_WRITE_TOKEN|KV_REST_API_URL)/, provider: "vercel", service: "Vercel" },
  { re: /^(?:SUPABASE_URL|NEXT_PUBLIC_SUPABASE_URL|SUPABASE_ANON_KEY|SUPABASE_SERVICE_ROLE_KEY|SUPABASE_ACCESS_TOKEN)/, provider: "supabase", service: "Supabase" },
  { re: /^(?:NETLIFY_SITE_ID|NETLIFY_AUTH_TOKEN)/, provider: "netlify", service: "Netlify" },
  { re: /^(?:FLY_API_TOKEN|FLY_APP_NAME)/, provider: "fly", service: "Fly.io" },
  { re: /^(?:RAILWAY_TOKEN|RAILWAY_PROJECT_ID|RAILWAY_ENVIRONMENT)/, provider: "railway", service: "Railway" },
  { re: /^(?:NEON_DATABASE_URL|NEON_API_KEY|NEON_PROJECT_ID)/, provider: "neon", service: "Neon Postgres" },
  { re: /^(?:MONGODB_URI|MONGO_URI|MONGODB_ATLAS_|ATLAS_PUBLIC_KEY)/, provider: "mongodb", service: "MongoDB Atlas" },
  { re: /^(?:DIGITALOCEAN_ACCESS_TOKEN|DO_SPACES_|DIGITALOCEAN_TOKEN)/, provider: "digitalocean", service: "DigitalOcean" },
  { re: /^OPENAI_API_KEY$/, provider: "openai", service: "OpenAI API" },
  { re: /^ANTHROPIC_API_KEY$/, provider: "anthropic", service: "Claude API" },
  { re: /^(?:GEMINI_API_KEY|GOOGLE_GENERATIVE_AI_API_KEY)$/, provider: "gemini-api", service: "Gemini API" },
  { re: /^OPENROUTER_API_KEY$/, provider: "openrouter", service: "OpenRouter" },
  { re: /^(?:STRIPE_SECRET_KEY|STRIPE_PUBLISHABLE_KEY|NEXT_PUBLIC_STRIPE_|STRIPE_WEBHOOK_SECRET)/, provider: "stripe", service: "Stripe" },
  { re: /^(?:DD_API_KEY|DATADOG_API_KEY|DD_APP_KEY)/, provider: "datadog", service: "Datadog" },
  { re: /^(?:SENTRY_DSN|NEXT_PUBLIC_SENTRY_DSN|SENTRY_AUTH_TOKEN)/, provider: "sentry", service: "Sentry" },
  { re: /^(?:TWILIO_ACCOUNT_SID|TWILIO_AUTH_TOKEN|SENDGRID_API_KEY|RESEND_API_KEY)/, provider: "twilio", service: "Messaging / Email API" },
  { re: /^(?:DATAFORSEO_LOGIN|DATAFORSEO_PASSWORD|DATAFORSEO_API_KEY)/, provider: "dataforseo", service: "DataForSEO" },
];

const API_ENV_PRESENCE_MAP = {
  openai: ["OPENAI_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
  "gemini-api": ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  stripe: ["STRIPE_SECRET_KEY", "STRIPE_API_KEY"],
  datadog: ["DD_API_KEY", "DATADOG_API_KEY"],
  sentry: ["SENTRY_AUTH_TOKEN", "SENTRY_DSN"],
  twilio: ["TWILIO_ACCOUNT_SID", "SENDGRID_API_KEY", "RESEND_API_KEY"],
  dataforseo: ["DATAFORSEO_LOGIN", "DATAFORSEO_API_KEY"],
  neon: ["NEON_API_KEY"],
  mongodb: ["MONGODB_ATLAS_PUBLIC_KEY", "MCLI_PUBLIC_API_KEY"],
};

// ============================================================================
// 2. SAFE SHALLOW WORKSPACE SCANNING (ZERO SECRET FILES!)
// ============================================================================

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
  "bin",
  "obj",
  ".qa",
  ".dd-opt",
  ".duodiscover",
]);

function collectCandidateDirs(rootDir) {
  const seen = new Set();
  const dirs = [];
  const add = (p) => {
    if (dirs.length >= MAX_SCAN_DIRS) return;
    const real = canonicalPath(p);
    if (!real || !isInsideRoot(real, rootDir) || !safeIsDir(real, rootDir)) return;
    const key = process.platform === "win32" || process.platform === "darwin" ? real.toLowerCase() : real;
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(real);
  };

  add(rootDir);

  for (const fixed of ["web", "server", "api", "mcp-app", "backend", "frontend", "worker", "workers", "functions", "infra", "terraform"]) {
    add(path.join(rootDir, fixed));
  }

  for (const container of ["apps", "packages", "services"]) {
    const parent = path.join(rootDir, container);
    if (!safeIsDir(parent, rootDir)) continue;
    let ents = [];
    try {
      ents = fs.readdirSync(parent, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of ents) {
      if (dirs.length >= MAX_SCAN_DIRS) break;
      if (ent.name.startsWith(".") || SKIP_DIRS.has(ent.name)) continue;
      if (ent.isDirectory()) {
        add(path.join(parent, ent.name));
      }
    }
  }

  return dirs;
}

function scanWorkspaceForCloudSignals(rootDir) {
  const hits = new Map(); // providerId -> { services: Set<string>, evidence: Set<string> }

  const record = (providerId, service, evidence) => {
    if (!VALID_CLOUD_PROVIDER_IDS.has(providerId)) return;
    let rec = hits.get(providerId);
    if (!rec) {
      rec = { services: new Set(), evidence: new Set() };
      hits.set(providerId, rec);
    }
    if (service) rec.services.add(service);
    if (evidence && rec.evidence.size < 8) rec.evidence.add(evidence);
  };

  const dirs = collectCandidateDirs(rootDir);
  let manifestReads = 0;
  const relLabel = (absPath) => {
    const rel = path.relative(rootDir, absPath).replace(/\\/g, "/");
    return rel || path.basename(absPath);
  };

  for (const dir of dirs) {
    // 1. Config files
    for (const sig of CONFIG_FILE_SIGNALS) {
      const full = path.join(dir, sig.file);
      if (!safeIsFile(full, rootDir)) continue;
      record(sig.provider, sig.service, relLabel(full));
      if (sig.parseWrangler && manifestReads < MAX_MANIFEST_READS) {
        manifestReads += 1;
        const txt = safeReadText(full, rootDir, 32768);
        if (/\[\[?\s*r2_buckets\s*\]\]?|"r2_buckets"/i.test(txt)) record("cloudflare", "R2", relLabel(full));
        if (/\[\[?\s*d1_databases\s*\]\]?|"d1_databases"/i.test(txt)) record("cloudflare", "D1", relLabel(full));
        if (/\[\[?\s*kv_namespaces\s*\]\]?|"kv_namespaces"/i.test(txt)) record("cloudflare", "KV", relLabel(full));
        if (/\[\[?\s*queues\b|"queues"/i.test(txt)) record("cloudflare", "Queues", relLabel(full));
        if (/\[ai\]|"ai"\s*:/i.test(txt)) record("cloudflare", "Workers AI", relLabel(full));
        if (/durable_objects/i.test(txt)) record("cloudflare", "Durable Objects", relLabel(full));
      }
    }

    // 2. Terraform .tf files (shallow inside dir or dir/terraform)
    let ents = [];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      ents = [];
    }

    for (const ent of ents) {
      if (manifestReads >= MAX_MANIFEST_READS) break;
      if (!ent.isFile()) continue;
      const name = ent.name;
      const lower = name.toLowerCase();
      const full = path.join(dir, name);

      // STRICT ZERO-SECRET GUARD: NEVER read .env, .env.local, .env.production, etc.
      if (/^\.env$/i.test(name) || (/^\.env\./i.test(name) && !/^\.env\.(example|sample|template)$/i.test(name))) {
        continue;
      }

      if (lower === "package.json") {
        manifestReads += 1;
        const txt = safeReadText(full, rootDir);
        if (!txt) continue;
        try {
          const pkg = JSON.parse(txt);
          const allDeps = new Set([
            ...Object.keys(pkg?.dependencies || {}),
            ...Object.keys(pkg?.devDependencies || {}),
            ...Object.keys(pkg?.peerDependencies || {}),
            ...Object.keys(pkg?.optionalDependencies || {}),
          ]);
          for (const dep of allDeps) {
            for (const rule of JS_DEP_RULES) {
              if (rule.match.test(dep)) {
                record(rule.provider, rule.service, `${dep} in ${relLabel(full)}`);
                break;
              }
            }
          }
        } catch {
          // ignore malformed package.json
        }
      } else if (
        lower === "pyproject.toml" ||
        lower === "requirements.txt" ||
        lower === "cargo.toml" ||
        lower === "go.mod" ||
        lower.endsWith(".csproj")
      ) {
        manifestReads += 1;
        const txt = safeReadText(full, rootDir);
        if (!txt) continue;
        for (const rule of TEXT_SDK_RULES) {
          if (rule.re.test(txt)) {
            record(rule.provider, rule.service, relLabel(full));
          }
        }
      } else if (lower.endsWith(".tf")) {
        manifestReads += 1;
        const txt = safeReadText(full, rootDir, 32768);
        if (!txt) continue;
        if (/provider\s+"google(?:-beta)?"|resource\s+"google_/i.test(txt)) record("gcp", "Terraform GCP", relLabel(full));
        if (/provider\s+"aws"|resource\s+"aws_/i.test(txt)) record("aws", "Terraform AWS", relLabel(full));
        if (/provider\s+"azurerm"|resource\s+"azurerm_/i.test(txt)) record("azure", "Terraform Azure", relLabel(full));
        if (/provider\s+"cloudflare"|resource\s+"cloudflare_/i.test(txt)) record("cloudflare", "Terraform Cloudflare", relLabel(full));
        if (/provider\s+"digitalocean"|resource\s+"digitalocean_/i.test(txt)) record("digitalocean", "Terraform DigitalOcean", relLabel(full));
        if (/provider\s+"mongodbatlas"/i.test(txt)) record("mongodb", "Terraform Atlas", relLabel(full));
        if (/provider\s+"neon"/i.test(txt)) record("neon", "Terraform Neon", relLabel(full));
        if (/provider\s+"datadog"/i.test(txt)) record("datadog", "Terraform Datadog", relLabel(full));
      } else if (/^\.env\.(example|sample|template)$/i.test(name)) {
        manifestReads += 1;
        const txt = safeReadText(full, rootDir, 32768);
        if (!txt) continue;
        // Parse VARIABLE NAMES ONLY — strictly discard everything on or after '='!
        for (const rawLine of txt.split(/\r?\n/)) {
          const m = rawLine.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]{2,64})\s*=/);
          if (!m) continue;
          const varName = m[1];
          for (const rule of ENV_NAME_RULES) {
            if (rule.re.test(varName)) {
              record(rule.provider, rule.service, `${varName} in ${relLabel(full)}`);
              break;
            }
          }
        }
      }
    }
  }

  return hits;
}

// ============================================================================
// 3. SAFE READ-ONLY CLI & ENV-PRESENCE AUTH PROBING (ZERO USER INPUT!)
// ============================================================================

function runReadOnlyCli(bin, args) {
  try {
    const stdout = execFileSync(bin, args, {
      encoding: "utf8",
      shell: false,
      timeout: CLI_PROBE_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 256 * 1024,
    });
    return { ok: true, missing: false, stdout: String(stdout || ""), stderr: "" };
  } catch (err) {
    const missing = Boolean(err && (err.code === "ENOENT" || err.errno === -2));
    return {
      ok: false,
      missing,
      stdout: typeof err?.stdout === "string" ? err.stdout : "",
      stderr: typeof err?.stderr === "string" ? err.stderr : "",
    };
  }
}

function checkEnvPresence(varNames) {
  for (const name of varNames || []) {
    // Check presence ONLY — NEVER read or expose the value!
    if (Boolean(process.env[name] && String(process.env[name]).trim().length > 0)) {
      return name;
    }
  }
  return "";
}

function probeProviderAuth(providerId) {
  const meta = SUPPORTED_CLOUD_PROVIDER_MAP.get(providerId);
  if (!meta) return { authStatus: "dashboard-only", accountLabel: "" };

  // Metered APIs & dashboard-only providers: check env variable PRESENCE ONLY (never log/return values!)
  if (meta.kind === "api" || providerId === "neon" || providerId === "mongodb") {
    const presentVar = checkEnvPresence(API_ENV_PRESENCE_MAP[providerId]);
    if (presentVar) {
      return { authStatus: "api-key-present", accountLabel: `${presentVar} set in environment` };
    }
    return { authStatus: "dashboard-only", accountLabel: "" };
  }

  switch (providerId) {
    case "gcp": {
      const acctRes = runReadOnlyCli("gcloud", [
        "auth",
        "list",
        "--filter=status:ACTIVE",
        "--format=value(account)",
      ]);
      if (acctRes.missing) return { authStatus: "cli-missing", accountLabel: "" };
      const account = acctRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find(Boolean);
      if (!acctRes.ok || !account) return { authStatus: "not-signed-in", accountLabel: "" };
      const projRes = runReadOnlyCli("gcloud", ["config", "get-value", "project"]);
      const project = projRes.ok
        ? projRes.stdout
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find((l) => l && l !== "(unset)")
        : "";
      const label = project ? `${project} · ${account}` : account;
      return { authStatus: "signed-in", accountLabel: sanitizeLabel(label) };
    }

    case "cloudflare": {
      let res = runReadOnlyCli("wrangler", ["whoami"]);
      if (res.missing) {
        res = runReadOnlyCli("cf", ["whoami"]);
      }
      if (res.missing) return { authStatus: "cli-missing", accountLabel: "" };
      const combined = `${res.stdout}\n${res.stderr}`;
      if (!res.ok || /not authenticated|not logged in|please run.*login/i.test(combined)) {
        return { authStatus: "not-signed-in", accountLabel: "" };
      }
      const emailMatch = combined.match(/([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/);
      const acctRowMatch = res.stdout.match(/│\s*([^│\n]+?)\s*│\s*[0-9a-f]{16,}\s*│/i);
      const acctName =
        acctRowMatch && !/^account name$/i.test(acctRowMatch[1].trim()) ? acctRowMatch[1].trim() : "";
      const parts = [acctName, emailMatch ? emailMatch[1] : ""].filter(Boolean);
      return {
        authStatus: "signed-in",
        accountLabel: sanitizeLabel(parts.join(" · ") || "Cloudflare CLI signed in"),
      };
    }

    case "aws": {
      const res = runReadOnlyCli("aws", ["sts", "get-caller-identity", "--output", "json"]);
      if (res.missing) return { authStatus: "cli-missing", accountLabel: "" };
      if (!res.ok) return { authStatus: "not-signed-in", accountLabel: "" };
      try {
        const parsed = JSON.parse(res.stdout);
        const acctStr = String(parsed?.Account || "").replace(/\D/g, "");
        const maskedAcct = acctStr.length >= 4 ? `****${acctStr.slice(-4)}` : "AWS account";
        const arnStr = String(parsed?.Arn || "");
        const principal = arnStr ? arnStr.split(/[:/]/).filter(Boolean).pop() || "" : "";
        return {
          authStatus: "signed-in",
          accountLabel: sanitizeLabel(principal ? `${maskedAcct} · ${principal}` : maskedAcct),
        };
      } catch {
        return { authStatus: "signed-in", accountLabel: "AWS CLI signed in" };
      }
    }

    case "azure": {
      const res = runReadOnlyCli("az", ["account", "show", "--output", "json"]);
      if (res.missing) return { authStatus: "cli-missing", accountLabel: "" };
      if (!res.ok) return { authStatus: "not-signed-in", accountLabel: "" };
      try {
        const parsed = JSON.parse(res.stdout);
        const subName = String(parsed?.name || "").trim();
        const userName = String(parsed?.user?.name || "").trim();
        const parts = [subName, userName].filter(Boolean);
        return {
          authStatus: "signed-in",
          accountLabel: sanitizeLabel(parts.join(" · ") || "Azure CLI signed in"),
        };
      } catch {
        return { authStatus: "signed-in", accountLabel: "Azure CLI signed in" };
      }
    }

    case "vercel": {
      const res = runReadOnlyCli("vercel", ["whoami"]);
      if (res.missing) return { authStatus: "cli-missing", accountLabel: "" };
      if (!res.ok) return { authStatus: "not-signed-in", accountLabel: "" };
      const lines = res.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !/^vercel cli\b/i.test(l));
      const user = lines[lines.length - 1] || "";
      if (!user || /not logged in|no existing credentials/i.test(user)) {
        return { authStatus: "not-signed-in", accountLabel: "" };
      }
      return { authStatus: "signed-in", accountLabel: sanitizeLabel(user) };
    }

    case "fly": {
      let res = runReadOnlyCli("flyctl", ["auth", "whoami"]);
      if (res.missing) {
        res = runReadOnlyCli("fly", ["auth", "whoami"]);
      }
      if (res.missing) return { authStatus: "cli-missing", accountLabel: "" };
      if (!res.ok) return { authStatus: "not-signed-in", accountLabel: "" };
      const firstLine = res.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find(Boolean);
      return firstLine
        ? { authStatus: "signed-in", accountLabel: sanitizeLabel(firstLine) }
        : { authStatus: "not-signed-in", accountLabel: "" };
    }

    case "railway": {
      const res = runReadOnlyCli("railway", ["whoami"]);
      if (res.missing) return { authStatus: "cli-missing", accountLabel: "" };
      if (!res.ok) return { authStatus: "not-signed-in", accountLabel: "" };
      const cleaned = res.stdout.replace(/^logged in as\s+/i, "").trim().split(/\r?\n/)[0] || "";
      return cleaned
        ? { authStatus: "signed-in", accountLabel: sanitizeLabel(cleaned) }
        : { authStatus: "not-signed-in", accountLabel: "" };
    }

    case "netlify": {
      const res = runReadOnlyCli("netlify", ["status"]);
      if (res.missing) return { authStatus: "cli-missing", accountLabel: "" };
      const combined = `${res.stdout}\n${res.stderr}`;
      if (!res.ok || /not logged in|you don't appear to be logged in/i.test(combined)) {
        return { authStatus: "not-signed-in", accountLabel: "" };
      }
      const emailMatch = combined.match(/Email:\s*([^\s\n]+)/i);
      const nameMatch = combined.match(/Name:\s*([^\n]+)/i);
      const label = emailMatch?.[1] || nameMatch?.[1] || "Netlify CLI signed in";
      return { authStatus: "signed-in", accountLabel: sanitizeLabel(label) };
    }

    case "supabase": {
      const res = runReadOnlyCli("supabase", ["projects", "list"]);
      if (res.ok) {
        return { authStatus: "signed-in", accountLabel: "Supabase CLI signed in" };
      }
      const hasTok = checkEnvPresence(["SUPABASE_ACCESS_TOKEN"]);
      if (hasTok) {
        return { authStatus: "api-key-present", accountLabel: "SUPABASE_ACCESS_TOKEN set in environment" };
      }
      return { authStatus: res.missing ? "cli-missing" : "not-signed-in", accountLabel: "" };
    }

    case "digitalocean": {
      const res = runReadOnlyCli("doctl", ["account", "get"]);
      if (res.missing) return { authStatus: "cli-missing", accountLabel: "" };
      if (!res.ok) return { authStatus: "not-signed-in", accountLabel: "" };
      const emailMatch = res.stdout.match(/([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/);
      return {
        authStatus: "signed-in",
        accountLabel: sanitizeLabel(emailMatch?.[1] || "DigitalOcean CLI signed in"),
      };
    }

    default:
      return { authStatus: "dashboard-only", accountLabel: "" };
  }
}

// ============================================================================
// 4. PUBLIC ENTRYPOINT
// ============================================================================

/**
 * Inspect `folderPath` for cloud infrastructure & metered APIs and optionally
 * probe read-only CLI sign-in status for detected providers + `extraProviderIds`.
 */
export function detectCloudProviders(
  folderPath,
  { probeAuth = true, extraProviderIds = [] } = {}
) {
  const checkedAt = utcNow();
  const rootDir = folderPath && typeof folderPath === "string" ? canonicalPath(folderPath) : "";
  const codeHits =
    rootDir && safeIsDir(rootDir, rootDir) ? scanWorkspaceForCloudSignals(rootDir) : new Map();

  const extraSet = new Set(
    (Array.isArray(extraProviderIds) ? extraProviderIds : [])
      .map((id) => String(id || "").trim().toLowerCase())
      .filter((id) => VALID_CLOUD_PROVIDER_IDS.has(id))
  );

  const targetIds = [];
  for (const spec of SUPPORTED_CLOUD_PROVIDERS) {
    if (codeHits.has(spec.id) || extraSet.has(spec.id)) {
      targetIds.push(spec.id);
    }
  }

  const providers = targetIds.map((id) => {
    const spec = SUPPORTED_CLOUD_PROVIDER_MAP.get(id);
    const hit = codeHits.get(id);
    const detectedInCode = Boolean(hit);
    const auth = probeAuth
      ? probeProviderAuth(id)
      : {
          authStatus: spec.kind === "api" || spec.authMethod === "dashboard" ? "dashboard-only" : "not-signed-in",
          accountLabel: "",
        };
    return {
      id: spec.id,
      name: spec.name,
      kind: spec.kind,
      authMethod: spec.authMethod,
      signInCommand: spec.signInCommand,
      ...(spec.pluginHint ? { pluginHint: spec.pluginHint } : {}),
      ...(spec.pluginInstallCmd ? { pluginInstallCmd: spec.pluginInstallCmd } : {}),
      ...(spec.liveDocsMcp ? { liveDocsMcp: spec.liveDocsMcp } : {}),
      detectedInCode,
      addedManually: !detectedInCode && extraSet.has(id),
      detectedServices: hit ? [...hit.services].slice(0, 10) : [],
      detectedCostDrivers: [],
      evidence: hit ? [...hit.evidence].slice(0, 8) : [],
      authStatus: auth.authStatus,
      accountLabel: auth.accountLabel,
      monthlySpendUsd: null,
      usageSummary: "",
      baselineNote: "",
      skipped: false,
      checkedAt,
    };
  });

  // Sort: auto-detected first, then cloud before API, preserving catalog order within each group
  const orderMap = new Map(SUPPORTED_CLOUD_PROVIDERS.map((p, idx) => [p.id, idx]));
  providers.sort((a, b) => {
    if (a.detectedInCode !== b.detectedInCode) return a.detectedInCode ? -1 : 1;
    if (a.kind !== b.kind) return a.kind === "cloud" ? -1 : 1;
    return (orderMap.get(a.id) ?? 99) - (orderMap.get(b.id) ?? 99);
  });

  return {
    checkedAt,
    providers,
    supportedProviders: SUPPORTED_CLOUD_PROVIDERS,
  };
}

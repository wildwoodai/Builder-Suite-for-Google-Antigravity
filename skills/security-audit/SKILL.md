---
name: security-audit
description: >-
  Stage 4 of Builder Suite (Web Apps Only): performs a comprehensive, strictly
  defensive, non-exploitative 360-degree security audit and hardening workflow
  for web applications (local source repository and/or live HTTPS URL). Combines
  the bundled zero-dependency deterministic static + passive scanning engine
  with deep agentic access-point and business-logic review covering OWASP Top
  10:2025, OWASP ASVS 5.0, OWASP API Security Top 10, OWASP LLM Top 10:2025,
  TLS, HTTP security headers, cookies, CORS, HTML hygiene, DNS
  (CAA/SPF/DMARC/DNSSEC), secrets, and CI/CD supply chain — streaming live
  findings, access-point inventories, posture checks, baseline diffs, and a
  phased P0–P3 hardening plan inside Builder Suite's Side Pane.
---

# 4. Security Audit (`security-audit`) — Web Apps Only

Run a **strictly defensive, non-exploitative 360° security wrap-around** tailored exclusively to **Web Applications** (`platform === "web"`), combining Builder Suite's bundled deterministic static + passive engine (`$HOME/.gemini/config/plugins/builder-suite/engines/security-audit/audit_website.py`) with deep agentic architectural, access-point, and business-logic review — tracked live inside **Builder Suite → 4. Security Audit** (`builder-suite_suite`).

---

## Non-Negotiable Safety, Scope & Non-Exploitation Rules

1. **Web Apps Only (`platform === "web"`):** This stage applies **exclusively** to Web Applications (websites, SPAs, SSR/full-stack web apps, PWAs, and web-facing APIs). If the confirmed project platform is `macos`, `windows`, `ios`, or a non-web CLI/library (`platform !== "web"`), **refuse gracefully**, explain plainly that **4. Security Audit** audits web application surfaces (OWASP 2025 / ASVS 5.0 / HTTP/TLS/CORS/DNS), and direct the user back to Stages 1–3 (`Feature Builder`, `Optimizer`, and `Error Checker`, which includes `mqa security-scan` for non-web codebases).
2. **Never attack, exploit, fuzz, or probe destructively:** Do **NOT** send SQLi/XSS/SSRF/command payloads, brute-force credentials, enumerate hidden directories/files, attempt authentication bypasses, or issue state-changing HTTP requests (`POST`/`PUT`/`PATCH`/`DELETE`) to any live URL. Live perimeter inspection is strictly passive and read-only (`GET`/`HEAD` + TLS handshake + DNS lookup).
3. **User-owned scope confirmation first:** Only audit repositories in the user's attached local workspace and live URLs the user explicitly owns and confirms (`https://`, or `http://localhost` / `http://127.0.0.1` strictly for local dev previews; SSRF/link-local/cloud metadata hosts are mechanically rejected).
4. **Never leak raw secrets:** Always redact discovered API keys, tokens, passwords, private keys, or connection strings before calling `sec_record_finding`, writing reports, or replying in chat.
5. **Defensive remediation focus only:** For every confirmed weakness, explain the theoretical attack vector conceptually (never provide weaponized exploit payloads) and deliver exact defensive patches and defense-in-depth hardening steps.
6. **Strict Model Lock (`model: inherit`) & Zero Autonomous `git commit`:** Never downgrade or switch models across any subagent or swarm worker (always omit `model` on `swarm` calls and pass `Model: "inherit"` on subagents). Never run `git commit`, `git tag`, or `--no-gpg-sign` autonomously; leave clean verified edits or `.patch` files for human-approved, hardware-signed commits.

---

## Native Builder Suite MCP Tools (`builder-suite_suite`)

All `sec_*` tools are strictly project-scoped (Triple-Lock isolated under `projects/<scopeKey>/security-audit/`):

- **Open / refresh Side Pane:**
  `open_builder_suite({ screen: "security-audit", subview?: "setup" | "findings" | "surface" | "posture" | "plan", note?: "..." })`
  *(Maps to the 5 live tabs: `1. Scope` / `2. Findings` / `3. Access Points` / `4. Posture` / `5. Hardening Plan`.)*
- **Stream live activity:**
  `bs_update_progress({ tool: "security-audit", phase?: "...", step?: "...", detail?: "...", done?: false | true })`
- **Run deterministic static + passive engine:**
  `sec_run_audit({ projectPath?, scope?: "repo-only" | "repo-and-url" | "url-only", scanRepo?: boolean, liveUrl?: string, extraUrls?: string[], runExternalTools?: boolean, skipTls?: boolean, skipDns?: boolean, useBaseline?: boolean, saveBaseline?: boolean })`
  Runs bundled `$HOME/.gemini/config/plugins/builder-suite/engines/security-audit/audit_website.py` (`shell: false`, SSRF-safe URL validation), writes `latest-report.json` / `latest-report.md` (and optional `baseline.json`), computes baseline diff, and refreshes the Side Pane automatically.
- **Promote deep Phase 3 agentic findings:**
  `sec_record_finding({ projectPath?, rule_id?, title, severity, domain, owasp_2025?, asvs_5?, cwe?, location, evidence, attack_vector, remediation, hardening_phase?, api_top10?, llm_top10? })`
  Adds verified business-logic, BOLA/IDOR, BFLA, auth/session, concurrency, cloud/RLS, or LLM findings into the Side Pane (`origin: "agentic"`, `status: "confirmed"`), automatically redacting accidental secrets.
- **Triage / verify / close findings live:**
  `sec_update_finding({ projectPath?, fingerprint, status: "open" | "confirmed" | "false-positive" | "fixed", note? })`
  Updates finding status in the Side Pane and automatically recalculates active counts, overall score, and grade.
- **Lock verified baseline snapshot:**
  `sec_save_baseline({ projectPath? })`
  Saves the current merged report as the project's regression baseline (`baseline.json`).

**CLI Fallback (read-only / CI inspection):**
```bash
python3 "$HOME/.gemini/config/plugins/builder-suite/engines/security-audit/audit_website.py" \
  --repo "<REPO_PATH>" \
  --url "<HTTPS_URL>" \
  --out-md "<REPORT_DIR>/latest-report.md" \
  --out-json "<REPORT_DIR>/latest-report.json" \
  --save-baseline "<REPORT_DIR>/baseline.json"
```

---

## 6-Phase Defensive 360° Wrap-Around Workflow

### Phase 1 · Confirm Web Platform, Scope & Targets
1. Verify the confirmed Builder Suite project platform is **`web`** (if not `web`, stop and refuse gracefully per Rule #1 above).
2. Confirm what the user wants audited:
   - **Scope mode:** `repo-only` (local codebase static audit), `repo-and-url` (codebase + live perimeter — full 360° wrap-around), or `url-only` (passive perimeter posture only).
   - **Live URL (`liveUrl`, optional `extraUrls`):** Only user-owned `https://` URLs (or `http://localhost` / `http://127.0.0.1` for local dev), plus up to 5 additional same-host paths (e.g., `/login`, `/api/health`) to check headers/cookies passively across key routes.
   - **Optional flags:** `runExternalTools: true` (runs read-only `npm audit --omit=dev` when `package-lock.json` is present), `skipTls`, `skipDns`, and `useBaseline: true` (compare against prior saved baseline if present).
3. Call `open_builder_suite({ screen: "security-audit", subview: "setup" })` if scope is not yet confirmed, and call `bs_get_context_map` once so any Phase 3 `/swarm` workers share one concise repo context map.

### Phase 2 · Run Deterministic Engine (`sec_run_audit`)
1. Stream status with `bs_update_progress({ tool: "security-audit", phase: "Phase 2 · Deterministic Scan", step: "Running static + passive security engine" })`.
2. Execute `sec_run_audit({ projectPath, scope, scanRepo, liveUrl, extraUrls, runExternalTools, skipTls, skipDns, useBaseline, saveBaseline })`.
3. Inspect the returned summary (`overall_score`, `overall_grade`, `summary_counts`, `access_points`, `findings`, `posture_checks`, `baseline_diff`) and refresh the Side Pane to `open_builder_suite({ screen: "security-audit", subview: "findings" })`.

### Phase 3 · Deep Agentic Access-Point & OWASP 2025 / ASVS 5.0 / API / LLM Logic Review
Deterministic static + passive rules catch known patterns and perimeter misconfigurations, **not** subtle authorization, multi-tenant isolation, or business-logic vulnerabilities. Read the Phase 2 report and audit the codebase deeply using the 3 bundled references:

1. **Access-Point & Trust-Boundary Audit** — Read [references/attack-surface-and-access-points.md](./references/attack-surface-and-access-points.md) and inspect EVERY mapped high/critical-risk and `unverified` or `middleware_only` access point from the Phase 2 inventory (REST/JSON APIs, Next.js Server Actions / RPC, admin routes, webhooks, file uploads, GraphQL resolvers, WebSockets, cron endpoints, and AI/LLM routes).
2. **OWASP Top 10:2025 + ASVS 5.0 + API + LLM Deep Checklist** — Read [references/owasp-2025-asvs5-audit-matrix.md](./references/owasp-2025-asvs5-audit-matrix.md) and verify:
   - **BOLA / IDOR & Multi-Tenant Isolation** (`A01:2025` / `API1` / `ASVS V8`): every object lookup scoped by verified `userId`/`tenantId` or DB RLS, including nested resource ownership.
   - **BFLA & Middleware-Only Auth Pitfalls** (`A01:2025` / `API5`): server-side auth and role checks enforced inside the Data Access Layer / handler, never only in frontend UI or `middleware.ts`.
   - **Auth, Session, JWT & OAuth/OIDC Flows** (`A07:2025` / `ASVS V6–V10`): cookie flags (`__Host-`, `HttpOnly`, `Secure`, `SameSite`), session rotation/revocation, single-use expiring reset tokens, OAuth `state` + PKCE (`S256`) + exact `redirect_uri`, JWT signature + explicit `alg`/`iss`/`aud`/`exp`.
   - **Business Logic, Payments & Concurrency** (`A06:2025` / `ASVS V2 & V5`): server-side price/role/entitlement authority, strict Zod/Pydantic schemas (anti-mass-assignment), atomic transactions / locks preventing TOCTOU races on credits/coupons/invites, `Sec-Fetch-Site` + cookie CSRF protection, file upload sandboxing.
   - **Fail-Closed Exception Handling** (`A10:2025` / `ASVS V16.5`): auth, RBAC, webhook, rate-limiter, and payment `catch` paths always deny safely and never leak stack traces or secrets.
   - **Cloud, BaaS & Origin Bypass** (`A02:2025` / `ASVS V13`): CDN/WAF direct-to-origin lockdown, storage bucket ACLs, Firestore/Supabase RLS rules, client env-var secret boundaries (`NEXT_PUBLIC_*`, `VITE_*`).
   - **AI / LLM Endpoints** *(if present)* (`OWASP LLM Top 10:2025`): prompt boundary isolation (`LLM01`), tenant-scoped RAG & PII scrubbing (`LLM02`), safe output escaping (`LLM05`), least-privilege tool authz (`LLM06`), per-user rate/token/spend caps (`LLM10`).
3. **Default Parallel `/swarm` Phase 3 Execution:** Unless `workflow.orchestrationMode === "single"`, fan out Phase 3 across **read-only (`workspace: "inherit"`)** `/swarm` workers (always **omitting `model`** so every worker stays on `model: inherit`), passing the shared `bs_get_context_map` summary + Phase 2 report JSON path:
   - `sec-auth-access` — audits mapped access points, BOLA/IDOR, BFLA, DAL vs. middleware auth, and session/JWT/OAuth flows.
   - `sec-logic-data` — audits business logic, payments/TOCTOU races, fail-closed `A10:2025` handling, injection/SSRF/webhooks/uploads, and automated finding `file:line` triage.
   - `sec-infra-ai` — audits cloud/BaaS RLS, origin lockdown, CI/CD supply chain, and OWASP LLM Top 10:2025 (when AI endpoints exist).
   Workers report exact `file:line` evidence (strictly redacted) back to the coordinator; the coordinator verifies and calls `sec_record_finding` for every genuine new logic finding and `sec_update_finding` for triaged automated findings. Kill finished read-only helpers before moving to Phase 4.

### Phase 4 · Threat Synthesis & Deduplication
1. Verify the exact `file:line` for every automated finding before reporting it:
   - Confirm real findings with `sec_update_finding({ projectPath, fingerprint, status: "confirmed", note: "..." })`.
   - Dismiss genuine false positives cleanly with `sec_update_finding({ projectPath, fingerprint, status: "false-positive", note: "<why safe>" })`.
2. Promote every verified Phase 3 architectural/logic finding via `sec_record_finding(...)` with exact `file:line`, redacted evidence, conceptual attack vector, OWASP/ASVS/CWE tags, concrete remediation, and `hardening_phase` (`P0`–`P3`).
3. Synthesize all confirmed findings into clear **Entry Point → Weakness → Conceptual Attack Vector → Blast Radius** chains ranked strictly by real-world exploitability and impact (`CRITICAL` → `HIGH` → `MEDIUM` → `LOW` → `INFO`).
4. Refresh the Side Pane (`open_builder_suite({ screen: "security-audit", subview: "findings" })` and `subview: "surface"`).

### Phase 5 · Phased P0–P3 Remediation & Defense-in-Depth Hardening Plan
Use [references/hardening-playbooks.md](./references/hardening-playbooks.md) to deliver a concrete, stack-tailored closure plan mirrored in the Side Pane (`open_builder_suite({ screen: "security-audit", subview: "plan" })`):
- **P0 · Immediate (24–48h):** Stop active exposure (rotate leaked secrets, close Critical/High auth, BOLA/IDOR, BFLA, injection, SSRF, CORS, TLS, and webhook signature gaps) with exact code/config patches.
- **P1 · Short-Term (Week 1):** Perimeter & input hardening (CSP Report-Only → Enforced, HSTS, secure `__Host-` cookie flags, tiered rate limiting, strict Zod/Pydantic schemas, DNS `CAA`/`SPF`/`DMARC`).
- **P2 · Medium-Term (Month 1):** Architectural defense-in-depth (centralized server-only DAL authorization, `Sec-Fetch-Site` CSRF defense, Trusted Types, GitHub Actions 40-char SHA pinning + SAST/SCA gates, origin lockdown, structured security audit logging & alerting).
- **P3 · Ongoing Governance:** WAF/bot protection, dependency update automation, `/.well-known/security.txt`, incident & key-rotation runbook, and recurring read-only baseline re-audits (e.g., via Antigravity `/schedule`).

### Phase 6 · Mechanical Zero-Breakage Remediation Verification, Baseline Diff & Lock & Learn
When the user asks to implement the recommended fixes (e.g., **Implement Phase 0 Fixes** or **Fix Single Finding** from the Side Pane):
1. Respect the confirmed Git branch strategy (never run autonomous `git commit` or `--no-gpg-sign`). Apply defensive fixes incrementally (P0 first, then P1/P2) — using parallel `workspace: "share"` `/swarm` workers for disjoint modules when fixing multiple subsystems, exporting clean `.patch` diffs before `kill`.
2. **Mandatory Mechanical Zero-Breakage Gate (`sec_verify_remediation` — ZERO Honor-System Bypass):**
   Before marking ANY finding `"fixed"`, run `sec_verify_remediation` to mechanically prove the security hardening did not break the application:
   - Pass the project's real `buildCmd` and `testCmd` (executed with `shell=False` — no shell metacharacters).
   - Whenever a local dev/preview server or live staging URL is available, ALSO pass `url` + key `routes` (with `allowLocalDev: true` for localhost preview servers, and explicit `allowStatuses` such as `["/api/admin:401"]` for intentionally auth-guarded endpoints). This launches a zero-orphan headless browser sweep (`browser_smoke.mjs`) verifying **0 CSP violations** (catching blocked scripts, styles, fonts, images, OAuth/payment embeds), **0 uncaught page errors**, **0 console errors**, **0 broken images/assets**, **0 unexpected `4xx`/`5xx` requests**, and **non-blank rendered content**.
   - Explicitly test legitimate user flows affected by the hardening (e.g., login/sign-out/cookies after `__Host-`/`SameSite`/CSRF changes, valid form/API submissions after Zod/auth/RLS tightening, CORS preflights from allowed origins).
   - `sec_verify_remediation` automatically re-runs the security scan against `baseline.json` (proving `0` **New** security findings) and writes a tamper-evident SHA-256 receipt (`remediation-receipt.json`) bound to the current repo state.
   - **Hard Enforcement:** `sec_update_finding({ status: "fixed" })` mechanically **fails closed** (`REMEDIATION_VERIFICATION_REQUIRED`, `REMEDIATION_VERIFICATION_FAILED`, `REMEDIATION_RECEIPT_TAMPERED`, or `REMEDIATION_RECEIPT_STALE`) if `sec_verify_remediation` did not pass on the exact current repository code!
   - Also run `node "$HOME/.gemini/config/plugins/builder-suite/engines/error-checker/scripts/mqa.mjs" security-scan --project "<dir>" --files "<touchedFiles>" --json` on modified files.
3. Re-run `sec_run_audit({ projectPath, ..., useBaseline: true })` to prove every targeted automated finding is **Closed**, zero **New** findings were introduced, and the overall security score/grade improved.
4. Mark verified closures (both automated and agentic) with `sec_update_finding({ projectPath, fingerprint, status: "fixed", note: "<verification summary>" })` (now unlocked by the fresh passing SHA-256 receipt).
5. Lock the updated clean snapshot via `sec_save_baseline({ projectPath })` so future releases automatically catch security regressions.
6. **Lock & Learn:** Add regression tests locking BOTH the security invariant (unauthenticated `401`, cross-tenant `403/404`, invalid HMAC rejection, CSP/security-header assertions) AND the legitimate happy-path user flow (so future hardening never breaks real users), and record concise repo security guardrails (`AGENTS.md` / `/learn` or `.qa/master-qa-loop/diff-rules.json`).
7. Complete live progress via `bs_update_progress({ tool: "security-audit", done: true, phase: "Complete", step: "Security audit & zero-breakage verification complete" })` and refresh `open_builder_suite({ screen: "security-audit", subview: "findings", note: "- Grade & score\n- Closed vs. remaining issues + zero-breakage receipt status\n- Recommended next step" })` (2–4 short bullets, <= 100 chars each — never prose paragraphs). Users can also click **Verify in Error Checker →** in the Side Pane for a full 4-pillar visual & state QA pass on touched files.

---

### Bundled Reference Playbooks (Load On Demand)
- [references/attack-surface-and-access-points.md](./references/attack-surface-and-access-points.md)
- [references/owasp-2025-asvs5-audit-matrix.md](./references/owasp-2025-asvs5-audit-matrix.md)
- [references/hardening-playbooks.md](./references/hardening-playbooks.md)

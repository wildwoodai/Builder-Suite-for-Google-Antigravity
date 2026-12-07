---
name: optimizer-backend
description: >-
  Backend, API, CLI, Database, Library, and Linux server/desktop optimization
  playbook for Builder Suite 2. Optimizer (Node/Bun/TS, Python, Go, Rust,
  Java/Kotlin, C/C++, .NET, SQL/Postgres/SQLite, Workers) on Gemini 4 Neon
  exclusively. Enforces Phase 00A full codebase study + Phase 00B mandatory deep
  external research before benchmarkable discovery, lossless output/numerical
  parity, and zero API/CLI regressions.
---

# Backend, API, CLI, Library & Linux RL Optimization (`optimizer` · Backend Playbook)

Specialized optimization playbook for server-side, API, database, CLI, worker, library, and Linux applications inside Builder Suite **2. Optimizer** ([SKILL.md](../SKILL.md)), running **exclusively on Gemini 4 Neon** with `Model: "inherit"`.

> **Hard Guarantees:**
> 1. **Gemini 4 Neon Only** (`Model: "inherit"` across all subagents/teamwork roles).
> 2. **Mandatory Phase 00A/00B Deep Codebase Survey + Deep External Research FIRST:** Study the entire scoped codebase, then conduct deep external research (`search_web` + official runtime/compiler/DB/cloud docs & SOTA papers) and run `dd_campaign.py record-research` BEFORE `record-discovery`.
> 3. **Lossless Output & Numerical Parity by Default:** Byte-identical serialization/compression/parser outputs, exact SQL result sets, intact HTTP schemas/status codes, and exact/within-spec numerical accuracy (zero silent approximations or skipped validation).
> 4. **Zero Contract or Reliability Regressions:** Auth/RBAC boundaries, error handling, CLI exit codes/flags, concurrency safety, idempotency, and surrounding endpoints/commands must work identically.

---

## 1. Shared Engine & Native Builder Suite Side Pane

All scripts & playbooks live inside Builder Suite (`OPT_DIR="$HOME/.gemini/config/plugins/builder-suite/engines/optimizer"`):
- Native MCP App (Primary UI): `open_builder_suite({ screen: "optimizer", subview: ... })`, `bs_update_progress`, & `opt_post_steering` (`builder-suite_suite`)
- Campaign CLI: `"$OPT_DIR/dd_campaign.py"` (pass `--platform backend` — or `--platform linux` for Linux native/desktop apps; run `schema record-research` and `schema record-discovery` for exact JSON templates)
- Optional Assembly / Low-Level Gate (Linux Arm64 / x86-64 native C/C++/Rust hot loops only, OFF by default): `"$OPT_DIR/lean_asm_gate.py"`
- Playbooks: [discovery-and-budgeting.md](./discovery-and-budgeting.md), [regression-parity-and-repair.md](./regression-parity-and-repair.md), [roles-and-prompts.md](./roles-and-prompts.md), [rl-workloads-playbook.md](./rl-workloads-playbook.md)

---

## 2. Stage 1 (Phase 00A → 00B → 00C) — Full Codebase Study, Deep Research & Scope Selection *(NO BUDGET COMMITTED YET)*

1. **Phase 00A — Exhaustive Backend / CLI Codebase Survey (`bs_update_progress`):**
   - Call `bs_update_progress({ tool: "optimizer", kind: "discovering", title: "Phase 00A · Studying Backend / CLI Codebase…", step: "Mapping hot paths, SQL/DB queries, serialization, memory/GC, concurrency, and external API calls…", percent: 20 })`.
   - **`codebase`:** Endpoint p50/p95/p99 latency (`ms`), request/job throughput (`req/s`, `rows/s`, `MB/s`), CLI cold-start & execution time (`ms`), SQL/ORM query plans & N+1 patterns, JSON/protobuf/parser/compression throughput, lock/mutex/async queue contention, build/binary size.
   - **`internal-resource`:** Peak RSS / heap memory & GC pause time (`pprof`, `perf`, `valgrind`/`heaptrack`, `py-spy`, `node --cpu-prof`), CPU utilization per request, DB/Redis connection pool saturation, disk I/O & fsync amplification, container startup & cold-boot cost.
   - **`external-provider`:** Paid LLM/AI API token spend, cloud DB read/write units (BigQuery/Firestore/DynamoDB/RDS), object-storage & CDN egress `MB`, redundant third-party HTTP calls, uncached retries & polling loops.
2. **Phase 00B — Mandatory Very Deep Optimization Research (`record-research`):**
   - Call `bs_update_progress({ tool: "optimizer", kind: "discovering", title: "Phase 00B · Running Deep Backend Research…", step: "Researching runtime/compiler/DB docs, SOTA lossless algorithms, SIMD/zero-copy patterns, and provider caching docs…", percent: 55 })`.
   - Use `search_web` (and parallel read-only `research` subagents with `Model: "inherit"`) to research the **exact stack & versions** found in Phase 00A:
     - Runtime & compiler flags (Rust `LTO`/`codegen-units`/`target-cpu`/SIMD/arena allocators; Go `pprof`/escape analysis/`sync.Pool`/PGO; Python `uvloop`/Cython/Numba/Polars/vectorization; Node/V8/Bun fast-path monomorphism & streaming; JVM/GC tuning; .NET `Span<T>`/Dynamic PGO/NativeAOT).
     - Database & storage engines (Postgres/SQLite covering indexes, `EXPLAIN ANALYZE`, batch `COPY`/prepared statements, WAL/mmap tuning, connection pooling, lock-free reads).
     - Metered cloud/AI provider docs (prompt/context caching, batch endpoints, response deduplication, compression, egress-free tiers) with identical output quality.
   - Persist `research_dossier.json` via:
     ```sh
     python3 "$OPT_DIR/dd_campaign.py" record-research --campaign-dir "$CAMPAIGN_DIR" \
       --platform backend --scope <entire-app|task-area> \
       --codebase-survey @survey.json --research-findings @findings.json --rejected-ideas @rejected.json
     ```
3. **Phase 00C — Register Evidence-Backed Catalog & Open Builder Suite (`subview: "targets"`):**
   - Run `python3 "$OPT_DIR/dd_campaign.py" record-discovery --campaign-dir "$CAMPAIGN_DIR" --platform backend --items @items.json --options @options.json`.
   - Call `open_builder_suite({ screen: "optimizer", subview: "targets", campaignDir: "$CAMPAIGN_DIR" })`.
   - Wait for the user to inspect the Research Dossier + Targets and click **`Run Baselines & Forecast ROI →`**.

---

## 3. Stage 2 & 3 (Phase 0, 0.5 & 0.75) — Baselines, ROI Forecast & Budget Confirmation

1. **Run Untouched $x_0$ Baselines ONLY on User-Selected Options:**
   - Stream `dd_campaign.py baseline-progress` + `open_builder_suite({ screen: "optimizer", subview: "roi", campaignDir: "$CAMPAIGN_DIR" })`.
   - **Unit & Integration Tests ($C_{\text{unit}}$):** `pytest`, `cargo test`, `go test ./...`, `npm test`, `dotnet test`, `mvn test`.
   - **Surrounding API / CLI Contracts ($I_{\text{func}}$):** Unchanged routes, CLI flags, exit codes, auth/RBAC checks, migrations, error payloads, and concurrency tests (`has_ui=false` unless the project also ships a web/desktop UI).
   - **Lossless Output Quality ($I_{\text{qual}}$):** Byte-identical serialized/exported files, exact SQL query result hashes, strict numerical tolerances, and unchanged LLM/AI eval scores.
   - **Statistical Repeat Count:** Run **≥ 4 baseline repeats** for `< 30s` benchmarks so `df ≥ 3` avoids noise-floor blowup.
2. **Publish Measured Baselines & Modest vs. Ambitious ROI (`set-goals`),** then wait for the user to click **`Confirm Budget & Launch Optimizer →`** before running `dd_campaign.py init` and launching RL search.

---

## 4. Phase 1–4 — DuoDiscover RL Loop, Repair Loop & Victory Gate

1. **Fast Inner-Loop Yardsticks:** Build fast local proxies (microbenchmark harness, `reduced-inputs` dataset, SQL `EXPLAIN` / synthetic workload, or analytical cost model) paired with a fast contract/correctness smoke check.
2. **Optional Native Assembly / Formal Tier *(C/C++/Rust CPU kernels only — OFF by default)*:** On Linux Arm64 (`aarch64`), Lean 4 observational equivalence is supported via [lean-arm64-equivalence.md](./lean-arm64-equivalence.md); on Linux x86-64, use LLVM-IR Alive2 (`alive-tv`) + `lean_asm_gate.py ab-benchmark` (see [macos-desktop-integration.md](./macos-desktop-integration.md) §3).
3. **Phase 4 Victory Auditor Gate:** Re-run full tests, repeated canonical benchmarks ($\ge 2\text{–}3\times$ for Student-$t$ LCB), surrounding contract checks, lossless output-quality hashes, and `dd_campaign.py victory-check` before publishing clean `.patch` / workspace diffs.

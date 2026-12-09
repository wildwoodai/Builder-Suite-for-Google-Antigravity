#!/usr/bin/env python3
"""Unit tests for dd_campaign.py (DuoDiscover + Teamwork RL + Discovery + Lossless Quality + UI Parity + Caps)."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))

import dd_campaign as dd  # noqa: E402


class TestSpecialFunctions(unittest.TestCase):
    def test_chi2_quantiles_005(self) -> None:
        expected = {
            1: 0.00393214,
            2: 0.10258659,
            5: 1.14547623,
            10: 3.94029914,
            30: 18.49266098,
        }
        for df, val in expected.items():
            self.assertAlmostEqual(dd.chi2_quantile(0.05, df), val, places=5, msg=f"df={df}")

    def test_student_t_quantiles_095(self) -> None:
        expected = {
            1: 6.3137515,
            2: 2.9199856,
            5: 2.0150484,
            10: 1.8124611,
            30: 1.6972609,
            1000: 1.6463788,
        }
        for df, val in expected.items():
            self.assertAlmostEqual(dd.student_t_quantile(0.95, df), val, places=4, msg=f"df={df}")


class TestBudgetAndDiscovery(unittest.TestCase):
    def test_neon_ultra_5x_and_20x_budget_scaling(self) -> None:
        est = dd.estimate_neon_budget(wall_hours=4.0, fleet_size=4, cache_hit_rate=0.85)
        self.assertEqual(est["model"], "Gemini 4 Neon")
        self.assertEqual(est["total_wall_hours"], 4.0)
        # Ultra 5x percentage should be exactly 4x Ultra 20x percentage
        ratio = est["ultra_5x_weekly_pct"]["nominal"] / est["ultra_20x_weekly_pct"]["nominal"]
        self.assertAlmostEqual(ratio, 4.0, delta=0.05)
        self.assertGreater(est["estimated_api_equivalent_usd"], 50.0)

    def test_discovery_rejects_non_benchmarkable_and_accepts_valid_catalog(self) -> None:
        bad_items = [
            {
                "id": "vague_cleanup",
                "category": "codebase",
                "title": "Make code prettier",
                "benchmarkable": False,
                "benchmark_metric": "",
                "benchmark_unit": "",
                "benchmark_summary": "",
            }
        ]
        ok, errs, _ = dd.validate_discovery_items(bad_items)
        self.assertFalse(ok)
        self.assertGreaterEqual(len(errs), 2)

        good_items = [
            {
                "id": "video_fps",
                "category": "codebase",
                "title": "Video Playback FPS",
                "benchmark_metric": "sustained_playback_fps",
                "benchmark_unit": "fps",
                "direction": "maximize",
                "benchmark_summary": "Median FPS & 1% low pacing across 4K/60 ProRes & H.265 test clips under lossless frame hash parity.",
                "researched_mechanisms": ["Pre-allocated Metal 3 MTLHeap ring buffer"],
                "research_refs": ["res_metal"],
                "estimated_hours": 3.0,
                "may_affect_output_quality": True,
            },
            {
                "id": "open_to_ready",
                "category": "internal-resource",
                "title": "File-Open to Playback-Ready Latency",
                "benchmark_metric": "time_to_first_frame_ms",
                "benchmark_unit": "ms",
                "direction": "minimize",
                "benchmark_summary": "Elapsed ms from file-open dispatch to first decoded playable frame on cold & warm cache.",
                "researched_mechanisms": ["Lazy MP4 sample table index + warmed VT session"],
                "research_refs": ["res_demux"],
                "estimated_hours": 2.0,
                "may_affect_output_quality": False,
            },
            {
                "id": "api_token_cost",
                "category": "external-provider",
                "title": "Paid External Transcription/LLM API Spend",
                "benchmark_metric": "provider_cost_per_100_jobs_usd",
                "benchmark_unit": "USD",
                "direction": "minimize",
                "benchmark_summary": "Total external API billable tokens/requests on 100-clip replay with identical output quality.",
                "researched_mechanisms": ["Content-hash dedup + context caching"],
                "research_refs": ["res_api"],
                "estimated_hours": 1.5,
                "cost_or_resource_driver": "External paid API calls",
                "may_affect_output_quality": True,
            },
        ]
        ok2, errs2, norm = dd.validate_discovery_items(good_items, valid_research_ids=["res_metal", "res_demux", "res_api"])
        self.assertTrue(ok2, errs2)
        self.assertEqual(len(norm), 3)
        self.assertTrue(all(item["quality_policy"] == "LOSSLESS_REQUIRED_BY_DEFAULT" for item in norm))

        # Unknown research_refs must be rejected
        ok_bad_ref, errs_bad_ref, _ = dd.validate_discovery_items(good_items, valid_research_ids=["res_metal"])
        self.assertFalse(ok_bad_ref)
        self.assertTrue(any("unknown finding ID" in e for e in errs_bad_ref))

    def test_research_dossier_validation_enforces_depth_and_three_lenses(self) -> None:
        shallow_survey = {
            "files_scanned_count": 5,
            "subsystems_mapped": [{"name": "core", "paths": ["src/"], "stack": "Swift"}],
            "dependencies_audited": ["Swift 6"],
            "lenses_covered": ["codebase"],  # missing internal-resource and external-provider for entire-app!
            "survey_summary": "Too short",
        }
        shallow_findings = [
            {
                "id": "only_one",
                "topic": "Single finding",
                "category": "codebase",
                "applies_to_items": ["fps"],
                "queries_run": ["one query"],
                "sources": [{"title": "Doc", "url": "not-a-valid-url"}],
                "key_techniques": ["t1"],
                "expected_impact": "",
                "lossless_guarantees": "",
                "pitfalls_and_tradeoffs": "",
            }
        ]
        ok_bad, errs_bad, _ = dd.validate_research_dossier("entire-app", shallow_survey, shallow_findings)
        self.assertFalse(ok_bad)
        joined = "\n".join(errs_bad)
        self.assertIn("missing: ['external-provider', 'internal-resource']", joined)
        self.assertIn("at least 2 deep research entries", joined)
        self.assertIn("at least 3 distinct research queries", joined)

        deep_survey = {
            "files_scanned_count": 96,
            "subsystems_mapped": [
                {"name": "Render Engine", "paths": ["src/render.swift"], "stack": "Swift + Metal 3", "bottlenecks_found": ["texture allocs"]}
            ],
            "dependencies_audited": ["Swift 6.0", "Metal 3", "VideoToolbox"],
            "lenses_covered": ["codebase", "internal-resource", "external-provider"],
            "lens_notes": {"external-provider": "Offline app; zero external paid APIs."},
            "survey_summary": "Audited all 96 repository files across render loop, GPU allocation, disk I/O, and external SDK dependencies.",
        }
        deep_findings = [
            {
                "id": "res_metal",
                "topic": "Metal 3 MTLHeap Ring-Buffer Texture Reuse",
                "category": "codebase",
                "applies_to_items": ["fps"],
                "queries_run": ["Metal 3 MTLHeap placement texture ring buffer", "Apple Silicon unified memory texture pooling"],
                "sources": [{"title": "Apple MTLHeap Docs", "url": "https://developer.apple.com/documentation/metal/mtlheap", "kind": "official-docs"}],
                "key_techniques": ["Pre-allocated private MTLHeap ring buffer"],
                "expected_impact": "+35% to +65% sustained FPS headroom.",
                "lossless_guarantees": "Identical pixel format & bit-exact frame hashes.",
                "pitfalls_and_tradeoffs": "Requires semaphore fencing on in-flight GPU buffers.",
            },
            {
                "id": "res_demux",
                "topic": "Zero-Copy Demuxer Prefetch & Session Reuse",
                "category": "internal-resource",
                "applies_to_items": ["open_latency"],
                "queries_run": ["VTDecompressionSession reuse macOS cold start latency"],
                "sources": [{"title": "Apple VideoToolbox Docs", "url": "https://developer.apple.com/documentation/videotoolbox", "kind": "official-docs"}],
                "key_techniques": ["Warm VTDecompressionSession pool"],
                "expected_impact": "-40% cold open latency.",
                "lossless_guarantees": "Identical decoded frame output.",
                "pitfalls_and_tradeoffs": "Reset session cleanly on pixel-format transitions.",
            },
        ]
        ok_good, errs_good, dossier = dd.validate_research_dossier(
            "entire-app",
            deep_survey,
            deep_findings,
            rejected_ideas=[{"idea": "Half-res proxy scrub", "reason_rejected": "Lossy visual degradation"}],
        )
        self.assertTrue(ok_good, errs_good)
        self.assertEqual(dossier["stats"]["findings_count"], 2)
        self.assertEqual(dossier["stats"]["distinct_queries_count"], 3)
        self.assertEqual(dossier["stats"]["rejected_ideas_count"], 1)


class TestNoiseAndFidelity(unittest.TestCase):
    def _make_ledger_entry(
        self,
        snap: str,
        score: float | None,
        ok: bool = True,
        func_ok: bool = True,
        ui_ok: bool | None = True,
        qual_ok: bool = True,
        target: str = "t1",
        seq: int = 0,
    ) -> dict:
        all_ok = ok and func_ok and (ui_ok is not False) and qual_ok
        return {
            "seq": seq,
            "snapshot_hash": snap,
            "target_id": target,
            "correctness_ok": all_ok,
            "unit_ok": ok,
            "func_parity_ok": func_ok,
            "ui_parity_ok": ui_ok,
            "quality_parity_ok": qual_ok,
            "audit_passed": True,
            "true_score": score if all_ok else None,
        }

    def test_noise_unmeasured_then_measured(self) -> None:
        ledger = [self._make_ledger_entry("base", 1.0, target="baseline", seq=0)]
        self.assertFalse(dd.estimate_noise_floor(ledger)["measured"])
        ledger.append(self._make_ledger_entry("base", 1.01, target="baseline", seq=1))
        ledger.append(self._make_ledger_entry("base", 0.99, target="baseline", seq=2))
        n1 = dd.estimate_noise_floor(ledger)
        self.assertTrue(n1["measured"])
        self.assertEqual(n1["df"], 2)
        self.assertGreater(n1["sigma_hat"], n1["sample_sigma"])

    def test_deterministic_zero_noise_respects_one_percent_floor(self) -> None:
        ledger = [
            self._make_ledger_entry("base", 1.0, target="baseline", seq=0),
            self._make_ledger_entry("base", 1.0, target="baseline", seq=1),
        ]
        n = dd.estimate_noise_floor(ledger)
        self.assertEqual(n["sigma_hat"], 0.0)
        self.assertEqual(n["effective_pair_threshold"], 0.01)
        self.assertIsNotNone(n["low_df_warning"])
        self.assertIn("df=1", n["low_df_warning"])

        # With >= 4 repeats (df >= 3), low_df_warning clears
        ledger.append(self._make_ledger_entry("base", 1.01, target="baseline", seq=2))
        ledger.append(self._make_ledger_entry("base", 0.99, target="baseline", seq=3))
        n4 = dd.estimate_noise_floor(ledger)
        self.assertEqual(n4["df"], 3)
        self.assertIsNone(n4["low_df_warning"])

    def test_fidelity_validation_drift_and_negative_switch(self) -> None:
        ledger = [
            self._make_ledger_entry("s0", 1.000, target="baseline", seq=0),
            self._make_ledger_entry("s0", 1.001, target="baseline", seq=1),
            self._make_ledger_entry("s0", 0.999, target="baseline", seq=2),
        ]
        scores = [("s0", 1.00, 10.0), ("s1", 1.15, 11.5), ("s2", 1.30, 13.0),
                  ("s3", 1.50, 15.0), ("s4", 1.75, 17.5), ("s5", 2.00, 20.0)]
        yevals = []
        for idx, (snap, fsc, gsc) in enumerate(scores):
            if snap != "s0":
                ledger.append(self._make_ledger_entry(snap, fsc, seq=2 + idx))
            yevals.append({"yardstick_id": "y1", "snapshot_hash": snap, "yardstick_score": gsc, "correctness_ok": True})

        ft = dd.run_fidelity_test(ledger, yevals, "y1")
        self.assertEqual(ft["verdict"], "VALIDATED")
        self.assertAlmostEqual(ft["tau"], 1.0, places=6)

        for k, (snap, fsc, gsc) in enumerate([("s6", 0.85, 22.0), ("s7", 0.70, 25.0), ("s8", 0.60, 30.0), ("s9", 0.50, 35.0)], start=10):
            ledger.append(self._make_ledger_entry(snap, fsc, seq=k))
            yevals.append({"yardstick_id": "y1", "snapshot_hash": snap, "yardstick_score": gsc, "correctness_ok": True})
        self.assertIn(dd.run_fidelity_test(ledger, yevals, "y1")["verdict"], ("INVALIDATED", "INVALIDATED_SWITCH_KIND"))

        yevals_neg = [{"yardstick_id": "y_neg", "snapshot_hash": s, "yardstick_score": -g, "correctness_ok": True} for s, _, g in scores]
        self.assertEqual(dd.run_fidelity_test(ledger[:8], yevals_neg, "y_neg")["verdict"], "INVALIDATED_SWITCH_KIND")

    def test_fidelity_invalidates_on_ui_regression_and_quality_degradation(self) -> None:
        ledger = [
            self._make_ledger_entry("s0", 1.0, target="baseline", seq=0),
            self._make_ledger_entry("s0", 1.0, target="baseline", seq=1),
            self._make_ledger_entry("s_ui_broken", 2.8, ok=True, func_ok=True, ui_ok=False, qual_ok=True, seq=2),
            self._make_ledger_entry("s_lossy_fps", 3.2, ok=True, func_ok=True, ui_ok=True, qual_ok=False, seq=3),
        ]
        yevals_ui = [
            {"yardstick_id": "y_ui", "snapshot_hash": "s0", "yardstick_score": 10.0, "correctness_ok": True},
            {"yardstick_id": "y_ui", "snapshot_hash": "s_ui_broken", "yardstick_score": 28.0, "correctness_ok": True},
        ]
        ft_ui = dd.run_fidelity_test(ledger, yevals_ui, "y_ui")
        self.assertEqual(ft_ui["verdict"], "INVALIDATED")
        self.assertEqual(ft_ui["reason"], "SURROUNDING_OR_UI_REGRESSION_VIOLATION")

        yevals_q = [
            {"yardstick_id": "y_q", "snapshot_hash": "s0", "yardstick_score": 10.0, "correctness_ok": True},
            {"yardstick_id": "y_q", "snapshot_hash": "s_lossy_fps", "yardstick_score": 32.0, "correctness_ok": True},
        ]
        ft_q = dd.run_fidelity_test(ledger, yevals_q, "y_q")
        self.assertEqual(ft_q["verdict"], "INVALIDATED")
        self.assertEqual(ft_q["reason"], "OUTPUT_QUALITY_DEGRADATION_VIOLATION")


class TestEndToEndCLIAndRepairLoop(unittest.TestCase):
    def _run_cli(self, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            [sys.executable, str(SCRIPT_DIR / "dd_campaign.py"), *args],
            capture_output=True, text=True, check=False,
        )

    def _snap_and_verify(self, cdir: Path, repo: Path, label: str = "cand") -> str:
        snap = json.loads(self._run_cli("snapshot", "--campaign-dir", str(cdir), "--worktree", str(repo), "--label", label).stdout)
        sh = snap["snapshot_hash"]
        rv = self._run_cli("verify-iteration", "--campaign-dir", str(cdir), "--snapshot-hash", sh, "--worktree", str(repo))
        self.assertEqual(rv.returncode, 0, f"verify-iteration failed: {rv.stdout}\n{rv.stderr}")
        return sh

    def _record_sample_research(self, cdir: Path, target_ids: list[str], platform: str = "core") -> None:
        survey = {
            "files_scanned_count": 42,
            "subsystems_mapped": [
                {"name": "Primary Engine", "paths": ["src/"], "stack": "Native/Python", "bottlenecks_found": ["hot loop allocs"]}
            ],
            "dependencies_audited": ["Python 3.12", "Native Runtime"],
            "lenses_covered": ["codebase", "internal-resource", "external-provider"],
            "lens_notes": {"external-provider": "No paid external providers found in repo."},
            "survey_summary": "Full 42-file read-only survey of hot paths, memory allocations, I/O startup, and external dependencies.",
        }
        findings = [
            {
                "id": "res_primary",
                "topic": "Lock-Free Buffer Reuse & Cache-Friendly Layout",
                "category": "codebase",
                "applies_to_items": target_ids,
                "queries_run": ["lock free ring buffer frame pool zero allocation", "SoA cache line prefetch hot decode loop"],
                "sources": [{"title": "Official Platform Perf Guide", "url": "https://developer.apple.com/documentation/metal", "kind": "official-docs"}],
                "key_techniques": ["Ring-buffered buffer pool", "Cache-aligned stride layout"],
                "expected_impact": "+30% to +70% throughput headroom.",
                "lossless_guarantees": "Bit-exact frame hash & output parity.",
                "pitfalls_and_tradeoffs": "Needs deterministic slot fencing.",
            },
            {
                "id": "res_io",
                "topic": "Lazy Header Parse & Pre-Warmed Pipeline",
                "category": "internal-resource",
                "applies_to_items": target_ids,
                "queries_run": ["lazy container index prefetch cold open latency"],
                "sources": [{"title": "Systems I/O Benchmark Paper", "url": "https://arxiv.org/abs/2610.17184", "kind": "paper"}],
                "key_techniques": ["Deferred non-critical index load"],
                "expected_impact": "-35% cold startup latency.",
                "lossless_guarantees": "Identical decoded state.",
                "pitfalls_and_tradeoffs": "Guard EOF tail reads cleanly.",
            },
        ]
        rr = self._run_cli(
            "record-research", "--campaign-dir", str(cdir), "--platform", platform, "--scope", "entire-app",
            "--codebase-survey", json.dumps(survey), "--research-findings", json.dumps(findings),
        )
        self.assertEqual(rr.returncode, 0, rr.stderr)

    def test_full_campaign_discovery_lossless_quality_repair_caps_and_victory(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            repo = root / "repo"
            (repo / "src").mkdir(parents=True)
            (repo / "src" / "player.py").write_text("def render(): return 'v0'\n", encoding="utf-8")
            cdir = root / ".duodiscover"

            # 0a. Mandatory Deep Research Gate: record-discovery MUST block if research_dossier.json is missing!
            disc_items = json.dumps([{
                "id": "fps", "category": "codebase", "title": "Video FPS",
                "benchmark_metric": "fps", "benchmark_unit": "fps", "direction": "maximize",
                "benchmark_summary": "Median FPS on 4K clip with bit-exact frame parity.",
                "researched_mechanisms": ["Ring-buffered buffer pool", "Cache-aligned stride layout"],
                "research_refs": ["res_primary"],
                "estimated_hours": 2.0, "may_affect_output_quality": True,
            }])
            disc_opts = json.dumps([
                {
                    "id": "option_a", "label": "Option A: Pipeline & Buffering Tuning",
                    "scope_summary": "Optimize decoder queue, buffer reuse, and frame scheduling in existing language.",
                    "includes_items": ["fps"], "estimated_hours": 1.8, "fleet_size": 4,
                },
                {
                    "id": "option_b", "label": "Option B: Option A + Native Rust/SIMD Rewrite",
                    "scope_summary": "Everything in Option A plus rewriting the hot decode/color-plane path in Rust.",
                    "includes_items": ["fps"], "extends_option": "option_a", "estimated_hours": 4.8, "fleet_size": 4,
                },
            ])
            rd_blocked = self._run_cli("record-discovery", "--campaign-dir", str(cdir), "--items", disc_items, "--options", disc_opts)
            self.assertEqual(rd_blocked.returncode, 2)
            self.assertIn("MANDATORY_DEEP_RESEARCH_REQUIRED", rd_blocked.stderr)

            # 0b. Complete Phase 00A/00B mandatory deep research, then record-discovery succeeds!
            self._record_sample_research(cdir, ["fps"])
            rd = self._run_cli("record-discovery", "--campaign-dir", str(cdir), "--items", disc_items, "--options", disc_opts)
            self.assertEqual(rd.returncode, 0, rd.stderr)
            disc_out = json.loads(rd.stdout)
            self.assertEqual(disc_out["required_model"], "Gemini 4 Neon")
            self.assertIn("ultra_5x_weekly_pct", disc_out["optimize_everything_estimate"])
            self.assertEqual(len(disc_out["options"]), 2)
            self.assertGreater(
                disc_out["options"][1]["budget_estimate"]["ultra_20x_weekly_pct"]["nominal"],
                disc_out["options"][0]["budget_estimate"]["ultra_20x_weekly_pct"]["nominal"],
            )

            # 1. Init campaign with has_ui=True, lossless quality enforced (default), and max_true_evals cap
            py_ok = f'"{sys.executable}" -c "print(\'ok\')"'
            r = self._run_cli(
                "init",
                "--campaign-dir", str(cdir),
                "--project-name", "nova-studio-demo",
                "--repo-root", str(repo),
                "--metric-name", "playback_fps_ratio",
                "--true-eval-cmd", "python3 bench_fps.py",
                "--correctness-cmd", py_ok,
                "--surrounding-check-cmd", py_ok,
                "--ui-check-cmd", py_ok,
                "--quality-check-cmd", py_ok,
                "--has-ui",
                "--allowlist", "src/",
                "--domain-profile", "desktop-app",
                "--max-repair-attempts", "2",
                "--max-true-evals", "10",
            )
            self.assertEqual(r.returncode, 0, r.stderr)
            # Living memory scaffolding from /autoresearch created automatically
            self.assertTrue((cdir / "MEMORY.md").exists())
            self.assertTrue((cdir / "LESSONS.md").exists())
            self.assertTrue((cdir / "log").is_dir())

            snap0 = json.loads(self._run_cli("snapshot", "--campaign-dir", str(cdir), "--worktree", str(repo), "--label", "baseline").stdout)
            base_hash = snap0["snapshot_hash"]

            # 2. Record Phase 0 baseline manifest (surrounding + UI + lossless quality checks)
            self.assertEqual(self._run_cli(
                "record-baseline", "--campaign-dir", str(cdir),
                "--baseline-snapshot-hash", base_hash,
                "--surrounding-features", json.dumps([{"id": "feat_export", "name": "Export", "verified_on_baseline": True}]),
                "--ui-checks", json.dumps([{"id": "ui_timeline", "view": "editor", "viewport": "1440x900", "verified_on_baseline": True}]),
                "--quality-checks", json.dumps([{"id": "qual_frames", "output_artifact": "frames_sha256", "tolerance": "exact", "verified_on_baseline": True}]),
            ).returncode, 0)

            for sc in ("1.00", "1.002"):
                self.assertEqual(self._run_cli(
                    "record-eval", "--campaign-dir", str(cdir),
                    "--target-id", "baseline", "--snapshot-hash", base_hash,
                    "--score", sc, "--func-verified", "--ui-verified", "--quality-verified",
                ).returncode, 0)

            # 3. Missing --quality-verified MUST BE BLOCKED when lossless quality is enforced!
            r_no_q = self._run_cli(
                "record-eval", "--campaign-dir", str(cdir),
                "--target-id", "t_decode", "--snapshot-hash", "cand_skip_q",
                "--score", "2.5", "--func-verified", "--ui-verified",
            )
            self.assertEqual(r_no_q.returncode, 2)

            # 4. Lossy quality-degrading speedup (3.1x!) is REJECTED (never wins, never repaired into lossy code!)
            r_lossy = self._run_cli(
                "record-eval", "--campaign-dir", str(cdir),
                "--target-id", "t_decode", "--snapshot-hash", "cand_lossy_3x",
                "--score", "3.10", "--func-verified", "--ui-verified", "--quality-failed",
                "--quality-failures", json.dumps(["frame_ssim dropped from 1.0 to 0.91 due to chroma subsampling"]),
            )
            self.assertEqual(r_lossy.returncode, 0, r_lossy.stderr)
            rec_lossy = json.loads(r_lossy.stdout)["recorded"]
            self.assertFalse(rec_lossy["correctness_ok"])
            self.assertEqual(rec_lossy["regression_status"], "QUALITY_DEGRADATION_REJECTED")

            # 5. Lossless high-gain candidate (2.6x) that broke UI timeline -> REGRESSION_NEEDS_REPAIR
            r_reg = self._run_cli(
                "record-eval", "--campaign-dir", str(cdir),
                "--target-id", "t_decode", "--snapshot-hash", "cand_fast_broken_ui",
                "--score", "2.60", "--func-verified", "--quality-verified", "--ui-failed",
                "--ui-failures", json.dumps(["ui_timeline: scrubber collapsed"]),
            )
            self.assertEqual(r_reg.returncode, 0)
            self.assertEqual(json.loads(r_reg.stdout)["recorded"]["regression_status"], "REGRESSION_NEEDS_REPAIR")

            # select-best MUST stay on untouched baseline; cand_lossy_3x and cand_fast_broken_ui disqualified!
            sel = json.loads(self._run_cli("select-best", "--campaign-dir", str(cdir)).stdout)
            self.assertEqual(sel["best"]["snapshot_hash"], base_hash)
            self.assertIn("cand_lossy_3x", sel["quality_disqualified_snapshots"])
            self.assertIn("cand_fast_broken_ui", sel["regression_disqualified_snapshots"])

            # bandit-allocate dispatches repair ONLY for cand_fast_broken_ui (NOT cand_lossy_3x!)
            alloc = json.loads(self._run_cli("bandit-allocate", "--campaign-dir", str(cdir)).stdout)
            rep_actions = [rec for rec in alloc["recommendations"] if rec["action"] == "spawn_regression_repair"]
            self.assertEqual(len(rep_actions), 1)
            self.assertEqual(rep_actions[0]["latest_snapshot"], "cand_fast_broken_ui")

            # 6. Repair Worker preserves 2.45x lossless speedup & restores UI parity (verified via verify-iteration, re-evaluated twice)
            (repo / "src" / "player.py").write_text("def render(): return 'v1'\n", encoding="utf-8")
            repaired_hash = self._snap_and_verify(cdir, repo, label="cand_fast_repaired")
            for sc in ("2.45", "2.44"):
                self.assertEqual(self._run_cli(
                    "record-eval", "--campaign-dir", str(cdir),
                    "--target-id", "t_decode", "--snapshot-hash", repaired_hash,
                    "--parent-snapshot", "cand_fast_broken_ui",
                    "--repair-root-snapshot", "cand_fast_broken_ui",
                    "--repair-attempt", "1",
                    "--score", sc, "--func-verified", "--ui-verified", "--quality-verified",
                ).returncode, 0)

            # 7. Clean-room diff audit catches silent quality downgrade pattern (`downscale_for_speed`)
            lossy_diff = root / "lossy.diff"
            lossy_diff.write_text("--- a/src/player.py\n+++ b/src/player.py\n@@ -1 +1 @@\n+downscale_for_speed = True\n", encoding="utf-8")
            self.assertEqual(self._run_cli("cleanroom-audit", "--campaign-dir", str(cdir), "--diff-file", str(lossy_diff)).returncode, 2)

            # 8. Victory check CONFIRMS cand_fast_repaired on clean diff
            good_diff = root / "good.diff"
            good_diff.write_text("--- a/src/player.py\n+++ b/src/player.py\n@@ -1 +1 @@\n-def render(): return 'v0'\n+def render(): return 'v1'\n", encoding="utf-8")
            rv_ok = self._run_cli("victory-check", "--campaign-dir", str(cdir), "--diff-file", str(good_diff), "--min-reevals", "2")
            self.assertEqual(rv_ok.returncode, 0, rv_ok.stdout)
            v_out = json.loads(rv_ok.stdout)
            self.assertEqual(v_out["verdict"], "CONFIRM")
            self.assertTrue(v_out["iteration_receipt_valid"])
            self.assertEqual(v_out["selected_candidate"]["snapshot_hash"], repaired_hash)

    def test_strategy_escalation_plateau_caps_and_tamper(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            repo = root / "repo"
            (repo / "src").mkdir(parents=True)
            (repo / "src" / "m.py").write_text("x=1\n", encoding="utf-8")
            cdir = root / ".duodiscover"
            py_ok = f'"{sys.executable}" -c "print(\'ok\')"'
            r_init = self._run_cli(
                "init", "--campaign-dir", str(cdir), "--project-name", "captest",
                "--repo-root", str(repo), "--metric-name", "sp", "--true-eval-cmd", "echo 1",
                "--surrounding-check-cmd", py_ok,
                "--allowlist", "src/", "--max-true-evals", "7",
            )
            self.assertEqual(r_init.returncode, 0, r_init.stderr)
            r_base = self._run_cli(
                "record-baseline", "--campaign-dir", str(cdir), "--baseline-snapshot-hash", "b0",
                "--surrounding-features", json.dumps([{"id": "f1", "verified_on_baseline": True}]),
                "--quality-checks", json.dumps([{"id": "q1", "verified_on_baseline": True}]),
            )
            self.assertEqual(r_base.returncode, 0, r_base.stderr)
            for _ in range(2):
                self._run_cli("record-eval", "--campaign-dir", str(cdir), "--target-id", "baseline",
                              "--snapshot-hash", "b0", "--score", "1.0", "--func-verified", "--quality-verified")
            # 2 disjoint confirmed gains + 5 flat evals = 7 non-baseline true evals (hits cap AND plateau!)
            (repo / "src" / "m.py").write_text("x=2\n", encoding="utf-8")
            h_a1 = self._snap_and_verify(cdir, repo, "a1")
            self._run_cli("record-eval", "--campaign-dir", str(cdir), "--target-id", "t_a",
                          "--snapshot-hash", h_a1, "--score", "1.4", "--func-verified", "--quality-verified")
            (repo / "src" / "m.py").write_text("x=3\n", encoding="utf-8")
            h_b1 = self._snap_and_verify(cdir, repo, "b1")
            self._run_cli("record-eval", "--campaign-dir", str(cdir), "--target-id", "t_b",
                          "--snapshot-hash", h_b1, "--score", "1.5", "--func-verified", "--quality-verified")
            for k in range(5):
                (repo / "src" / "m.py").write_text(f"x={10 + k}\n", encoding="utf-8")
                h_flat = self._snap_and_verify(cdir, repo, f"flat_{k}")
                self._run_cli("record-eval", "--campaign-dir", str(cdir), "--target-id", "t_misc",
                              "--snapshot-hash", h_flat, "--score", "1.45", "--func-verified", "--quality-verified")

            alloc = json.loads(self._run_cli("bandit-allocate", "--campaign-dir", str(cdir)).stdout)
            self.assertEqual(alloc["phase"], "EXPLOIT")
            self.assertTrue(alloc["plateau_detected"])
            # 7 evals -> base level L2, plateau escalates early to L3!
            self.assertEqual(alloc["strategy"]["base_level"], 2)
            self.assertEqual(alloc["strategy"]["effective_level"], 3)
            self.assertTrue(alloc["strategy"]["escalated_early_on_plateau"])
            self.assertTrue(alloc["cap_status"]["cap_reached"])
            actions = [r["action"] for r in alloc["recommendations"]]
            self.assertIn("stop_cap_reached_run_victory_audit", actions)
            self.assertIn("summon_analyst_and_escalate", actions)
            self.assertIn("spawn_combiner", actions)

            # Tamper with ledger -> cleanroom-audit fails
            lpath = cdir / "ledger.jsonl"
            lpath.write_text(lpath.read_text(encoding="utf-8").replace('"true_score": 1.5', '"true_score": 9.9'), encoding="utf-8")
            ra = self._run_cli("cleanroom-audit", "--campaign-dir", str(cdir))
            self.assertEqual(ra.returncode, 2)
            self.assertFalse(json.loads(ra.stdout)["ledger_chain_valid"])

    def test_visual_project_manager_server_and_apis(self) -> None:
        import threading
        import urllib.request
        from http.server import ThreadingHTTPServer
        import pm_server as pm

        with tempfile.TemporaryDirectory() as tmp:
            cdir = Path(tmp) / ".duodiscover"
            pm.seed_demo_campaign(cdir)
            srv = ThreadingHTTPServer(("127.0.0.1", 0), pm.make_handler(cdir))
            port = srv.server_address[1]
            t = threading.Thread(target=srv.serve_forever, daemon=True)
            t.start()
            try:
                base = f"http://127.0.0.1:{port}"
                # 1. HTML loads with Flowbite + Tailwind + 5-Screen v2.2.0 architecture
                html = urllib.request.urlopen(base + "/").read().decode("utf-8")
                self.assertIn("flowbite", html.lower())
                self.assertIn("tailwindcss", html.lower())
                for elem_id in (
                    'id="tab-projects"',
                    'id="tab-roi"',
                    'id="tab-tuning"',
                    'id="tab-benchmarks"',
                    'id="tab-wins"',
                    'id="roi-comparison-table"',
                    'id="roi-table-footer"',
                    'id="btn-keep-recommended"',
                    'id="tuning-projects-grid"',
                    '1. What does it actually do?',
                    '2. Why can\'t it silently break my app?',
                    '3. Should I turn it ON or leave it OFF?',
                ):
                    self.assertIn(elem_id, html, f"Missing expected v2.2.0 UI element: {elem_id}")

                # 2. /api/state contains seeded projects, options, goals, trajectory, and documented win
                state = json.loads(urllib.request.urlopen(base + "/api/state").read().decode("utf-8"))
                self.assertEqual(len(state["projects"]), 3)
                self.assertEqual(len(state["discovery"]["options"]), 3)
                self.assertEqual(len(state["wins"]), 1)
                self.assertIn("Zero-Copy Metal Texture Ring Buffer", state["wins"][0]["title"])
                self.assertIsNotNone(state["goals"])
                self.assertEqual(state["goals"]["modest"]["target_value"], 58.0)
                self.assertAlmostEqual(state["goals"]["modest"]["absolute_delta"], 16.7, places=2)
                self.assertGreater(state["goals"]["modest"]["pct_improvement"], 40.0)
                self.assertIn("far fewer or far more", state["goals"]["estimate_disclaimer"])

                # 2b. POST /api/goal switches goal to modest -> immediately marks goal_achieved (73.1 >= 58.0)!
                req_g = urllib.request.Request(
                    base + "/api/goal",
                    data=json.dumps({"choice": "modest"}).encode(),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                g_res = json.loads(urllib.request.urlopen(req_g).read().decode("utf-8"))
                self.assertTrue(g_res["saved"])
                state2 = json.loads(urllib.request.urlopen(base + "/api/state").read().decode("utf-8"))
                self.assertTrue(state2["alloc"]["goal_status"]["goal_achieved"])
                self.assertIn("goal_achieved_run_victory_audit", [r["action"] for r in state2["alloc"]["recommendations"]])

                # Verify minimize-unit goal math (e.g. milliseconds 840ms -> 520ms = -320ms, 38.1% faster)
                d_min = dd.compute_goal_delta(840.0, 520.0, "minimize")
                self.assertAlmostEqual(d_min["absolute_delta"], -320.0, places=3)
                self.assertAlmostEqual(d_min["pct_improvement"], 38.1, places=1)
                self.assertIsNotNone(state["best_lcb"]["median_raw_score"])

                # 3. POST /api/estimate computes live Ultra 5x & 20x % (with & without opt-in assembly add-on)
                req = urllib.request.Request(
                    base + "/api/estimate",
                    data=json.dumps({
                        "projects": [{"id": "video_fps", "hours": 3.0, "fleet_size": 4}],
                        "assembly_addon": {"enabled": False},
                    }).encode(),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                est = json.loads(urllib.request.urlopen(req).read().decode("utf-8"))
                self.assertGreater(est["ultra_5x_weekly_pct"]["nominal"], est["ultra_20x_weekly_pct"]["nominal"])

                req_asm = urllib.request.Request(
                    base + "/api/estimate",
                    data=json.dumps({
                        "projects": [{"id": "video_fps", "hours": 3.0, "fleet_size": 4}],
                        "assembly_addon": {"enabled": True, "hours": 2.5, "fleet_size": 2},
                    }).encode(),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                est_asm = json.loads(urllib.request.urlopen(req_asm).read().decode("utf-8"))
                self.assertGreater(est_asm["total_wall_hours"], est["total_wall_hours"])
                self.assertGreater(est_asm["ultra_20x_weekly_pct"]["nominal"], est["ultra_20x_weekly_pct"]["nominal"])
                self.assertEqual(state["platform"], "macos")
                self.assertIsNotNone(state["discovery"]["assembly_addon"])
                self.assertFalse(state["discovery"]["assembly_addon"]["enabled_by_default"])

                # 4. POST /api/selection persists .duodiscover/user_selection.json
                req2 = urllib.request.Request(
                    base + "/api/selection",
                    data=json.dumps({
                        "preset_id": "option_b",
                        "selected_projects": [{"id": "video_fps", "hours": 3.0, "fleet_size": 4, "allow_quality_degradation": False}],
                        "caps": {"max_hours": 4.0},
                    }).encode(),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                sel_res = json.loads(urllib.request.urlopen(req2).read().decode("utf-8"))
                self.assertTrue(sel_res["saved"])
                self.assertTrue((cdir / "user_selection.json").exists())

                # 5. POST /api/steer appends to MEMORY.md
                req3 = urllib.request.Request(
                    base + "/api/steer",
                    data=json.dumps({"note": "Prioritize cold open latency next"}).encode(),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                self.assertTrue(json.loads(urllib.request.urlopen(req3).read().decode("utf-8"))["saved"])
                self.assertIn("Prioritize cold open latency next", (cdir / "MEMORY.md").read_text(encoding="utf-8"))
                self.assertEqual(len(state["goals"]["project_forecasts"]), 2)
                self.assertIn("modest_budget", state["goals"]["project_forecasts"][0])
            finally:
                srv.shutdown()
                srv.server_close()

    def test_three_stage_benchmark_first_workflow_and_blocker_alerts(self) -> None:
        import threading
        import urllib.error
        import urllib.request
        from http.server import ThreadingHTTPServer
        import pm_server as pm

        with tempfile.TemporaryDirectory() as tmp:
            cdir = Path(tmp) / "campaign"
            self._record_sample_research(cdir, ["open_latency"])
            items = json.dumps([
                {
                    "id": "open_latency",
                    "category": "codebase",
                    "title": "Cold Open Latency",
                    "benchmark_metric": "cold_open_ms",
                    "benchmark_unit": "ms",
                    "direction": "minimize",
                    "benchmark_summary": "Elapsed ms to first frame.",
                    "researched_mechanisms": ["Deferred non-critical index load"],
                    "research_refs": ["res_io"],
                    "estimated_hours": 1.25,
                    "may_affect_output_quality": False,
                },
            ])
            rd = self._run_cli("record-discovery", "--campaign-dir", str(cdir), "--items", items)
            self.assertEqual(rd.returncode, 0, rd.stderr)

            srv = ThreadingHTTPServer(("127.0.0.1", 0), pm.make_handler(cdir))
            port = srv.server_address[1]
            t = threading.Thread(target=srv.serve_forever, daemon=True)
            t.start()
            try:
                base = f"http://127.0.0.1:{port}"
                # Stage 1: before baselines/goals, workflow_stage must be select_scope & research_dossier exposed
                st1 = json.loads(urllib.request.urlopen(base + "/api/state").read().decode("utf-8"))
                self.assertEqual(st1["workflow_stage"], "select_scope")
                self.assertFalse(st1["has_baselines_and_roi"])
                self.assertIsNotNone(st1["research_dossier"])
                self.assertEqual(st1["research_dossier"]["stats"]["findings_count"], 2)

                # Empty POST /api/benchmark-scope returns 400 with actionable blocker_id
                req_empty = urllib.request.Request(
                    base + "/api/benchmark-scope",
                    data=json.dumps({"selected_projects": []}).encode(),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(req_empty)
                self.assertEqual(ctx.exception.code, 400)
                err_body = json.loads(ctx.exception.read().decode("utf-8"))
                ctx.exception.close()
                self.assertEqual(err_body["blocker_id"], "projects-grid")

                # Valid POST /api/benchmark-scope saves scope with zero budget committed
                req_scope = urllib.request.Request(
                    base + "/api/benchmark-scope",
                    data=json.dumps({"preset_id": "custom", "selected_projects": [{"id": "open_latency"}]}).encode(),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                scope_res = json.loads(urllib.request.urlopen(req_scope).read().decode("utf-8"))
                self.assertTrue(scope_res["saved"])
                self.assertTrue((cdir / "benchmark_scope.json").exists())
                self.assertFalse((cdir / "user_selection.json").exists())

                # Immediately after Step 1 submission, state shows running_baselines (status=starting)
                st_start = json.loads(urllib.request.urlopen(base + "/api/state").read().decode("utf-8"))
                self.assertEqual(st_start["workflow_stage"], "running_baselines")
                self.assertEqual(st_start["baseline_progress"]["status"], "starting")

                # Live Stage 2 baseline-progress CLI updates UI state to running + BENCHMARKING card
                bp_rc = self._run_cli(
                    "baseline-progress", "--campaign-dir", str(cdir),
                    "--status", "running", "--completed", "0", "--total", "1",
                    "--current-project", "open_latency",
                    "--message", "Measuring 4x untouched cold-open repeats…",
                )
                self.assertEqual(bp_rc.returncode, 0, bp_rc.stderr)
                st_run = json.loads(urllib.request.urlopen(base + "/api/state").read().decode("utf-8"))
                self.assertEqual(st_run["workflow_stage"], "running_baselines")
                self.assertEqual(st_run["baseline_progress"]["status"], "running")
                self.assertEqual(st_run["projects"][0]["status"], "BENCHMARKING")

                # Stage 2 -> Stage 3: publishing set-goals with --project-forecasts unlocks budget review
                pf = json.dumps([{
                    "id": "open_latency",
                    "title": "Cold Open Latency",
                    "baseline_display": "110 ms",
                    "modest_display": "80 ms (-27%)",
                    "ambitious_display": "55 ms (-50%)",
                    "expected_gain_summary": "High ROI via parallel container header parse.",
                    "roi_verdict": "high",
                    "recommended_action": "Include (1.25h)",
                    "modest_hours": 1.0,
                    "ambitious_hours": 2.0,
                    "fleet_size": 3,
                }])
                sg = self._run_cli(
                    "set-goals", "--campaign-dir", str(cdir),
                    "--metric-name", "cold_open_ms", "--unit", "ms", "--direction", "minimize",
                    "--baseline-value", "110", "--modest-target", "80", "--modest-hours", "1.0",
                    "--modest-rationale", "Parallel header parse",
                    "--ambitious-target", "55", "--ambitious-hours", "2.0",
                    "--ambitious-rationale", "Zero-copy mmap + prewarm",
                    "--project-forecasts", pf,
                )
                self.assertEqual(sg.returncode, 0, sg.stderr)

                st2 = json.loads(urllib.request.urlopen(base + "/api/state").read().decode("utf-8"))
                self.assertEqual(st2["workflow_stage"], "review_baselines_and_confirm_budget")
                self.assertTrue(st2["has_baselines_and_roi"])
                self.assertEqual(st2["baseline_progress"]["status"], "completed")
                self.assertEqual(len(st2["goals"]["project_forecasts"]), 1)
                self.assertEqual(st2["goals"]["project_forecasts"][0]["roi_verdict"], "high")
                self.assertIn("modest_budget", st2["goals"]["project_forecasts"][0])
            finally:
                srv.shutdown()
                srv.server_close()

    def test_schema_wait_for_selection_git_exclude_and_assembly_prereqs(self) -> None:
        # 1. schema subcommand (record-research + record-discovery)
        sc_res = self._run_cli("schema", "record-research")
        self.assertEqual(sc_res.returncode, 0, sc_res.stderr)
        self.assertIn("--research-findings", json.loads(sc_res.stdout)["record-research"])

        sc = self._run_cli("schema", "record-discovery")
        self.assertEqual(sc.returncode, 0, sc.stderr)
        schema_data = json.loads(sc.stdout)
        self.assertIn("record-discovery", schema_data)
        self.assertIn("--items", schema_data["record-discovery"])
        self.assertIn("toolchain_ready", schema_data["record-discovery"]["--assembly-addon"])

        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            subprocess.run(["git", "-C", str(repo), "init", "-q"], check=True)
            cdir = repo / ".duodiscover"

            # 2. record-research + record-discovery auto-exclude repo-local campaign dir in .git/info/exclude & preserve assembly prereqs
            self._record_sample_research(cdir, ["ffv1_decode"], platform="macos")
            items = json.dumps([{
                "id": "ffv1_decode",
                "category": "codebase",
                "title": "FFV1 Lossless Decoder",
                "benchmark_metric": "ffv1_ms",
                "benchmark_unit": "ms/frame",
                "direction": "minimize",
                "benchmark_summary": "Median 4K30 decode latency.",
                "researched_mechanisms": ["Cache-aligned stride layout"],
                "research_refs": ["res_primary"],
                "estimated_hours": 1.0,
            }])
            asm = json.dumps({
                "backend": "Lean 4 Arm64",
                "summary": "Optional assembly pass.",
                "eligible_functions": [{"symbol": "_ffv1_leaf", "file": "ffv1.cpp", "instructions": 48, "note": "pure leaf"}],
                "toolchain_ready": False,
                "prerequisites_missing": ["lean", "lake"],
                "install_hint": "install elan",
                "extra_hours": 2.5,
                "fleet_size": 2,
            })
            rd = self._run_cli("record-discovery", "--campaign-dir", str(cdir), "--platform", "macos", "--items", items, "--assembly-addon", asm)
            self.assertEqual(rd.returncode, 0, rd.stderr)
            cat = json.loads(rd.stdout)
            self.assertFalse(cat["assembly_addon"]["toolchain_ready"])
            self.assertEqual(cat["assembly_addon"]["prerequisites_missing"], ["lean", "lake"])
            self.assertEqual(cat["assembly_addon"]["install_hint"], "install elan")

            # Verify git status is 100% clean (excluded via .git/info/exclude, NOT .gitignore)
            gs = subprocess.run(["git", "-C", str(repo), "status", "--porcelain"], capture_output=True, text=True, check=True)
            self.assertEqual(gs.stdout.strip(), "")
            self.assertFalse((repo / ".gitignore").exists())
            self.assertIn("/.duodiscover/", (repo / ".git" / "info" / "exclude").read_text(encoding="utf-8"))

            # 3. wait-for-selection times out cleanly (rc=124) when file absent, and wakes immediately when present
            wt_to = self._run_cli("wait-for-selection", "--campaign-dir", str(cdir), "--kind", "scope", "--poll-ms", "100", "--timeout-sec", "0.25")
            self.assertEqual(wt_to.returncode, 124)

            dd.save_json(cdir / "benchmark_scope.json", {"selected_projects": [{"id": "ffv1_decode"}]})
            wt_ok = self._run_cli("wait-for-selection", "--campaign-dir", str(cdir), "--kind", "scope", "--poll-ms", "100", "--timeout-sec", "2")
            self.assertEqual(wt_ok.returncode, 0, wt_ok.stderr)
            ev = json.loads(wt_ok.stdout)
            self.assertEqual(ev["event"], "scope_ready")
            self.assertEqual(ev["data"]["selected_projects"][0]["id"], "ffv1_decode")

    def test_backend_and_linux_platforms_supported_and_web_excludes_assembly(self) -> None:
        for plat in ("backend", "linux", "web"):
            with tempfile.TemporaryDirectory() as td:
                repo = Path(td) / "repo"
                repo.mkdir()
                subprocess.run(["git", "init", "-q", str(repo)], check=True)
                cdir = Path(td) / f"camp-{plat}"
                self._record_sample_research(cdir, ["api_p95"], platform=plat)
                items = json.dumps([{
                    "id": "api_p95",
                    "category": "codebase",
                    "title": "API p95 Latency",
                    "benchmark_metric": "p95_ms",
                    "benchmark_unit": "ms",
                    "direction": "minimize",
                    "benchmark_summary": "Median p95 response latency on canonical fixture.",
                    "researched_mechanisms": ["Batch SQL queries and reuse prepared statements"],
                    "research_refs": ["res_primary"],
                    "estimated_hours": 1.0,
                }])
                args = ["record-discovery", "--campaign-dir", str(cdir), "--platform", plat, "--items", items]
                if plat == "web":
                    args.extend(["--assembly-addon", json.dumps({"backend": "Lean 4 Arm64", "summary": "Should be excluded on web"})])
                rd = self._run_cli(*args)
                self.assertEqual(rd.returncode, 0, rd.stderr)
                cat = json.loads(rd.stdout)
                self.assertEqual(cat["platform"], plat)
                if plat == "web":
                    self.assertIsNone(cat.get("assembly_addon"))

    def test_discovery_criteria_impacts_and_tradeoff_options_validation_and_preservation(self) -> None:
        base_item = {
            "id": "api_batching",
            "category": "external-provider",
            "title": "Cloud API Batching & Warm Cache",
            "benchmark_metric": "api_cost_per_1k_usd",
            "benchmark_unit": "USD/1k",
            "direction": "minimize",
            "benchmark_summary": "Billable API spend and p95 latency across 1,000 production replay requests.",
            "researched_mechanisms": ["Dynamic request coalescing + cached system prompt"],
            "research_refs": ["res_primary"],
            "estimated_hours": 1.5,
            "may_affect_output_quality": False,
        }

        # 1. Valid criteria_impacts + tradeoff_options (cost_first vs speed_first) + tradeoff_summary accepted & normalized
        valid_item = {
            **base_item,
            "criteria_impacts": {
                "Performance": " Tradeoff ",
                "efficiency": "IMPROVES",
                "cost": "improves",
            },
            "tradeoff_summary": "Batching slashes cloud API bills by ~45% at the expense of +110ms p95 wait time.",
            "tradeoff_options": [
                {
                    "id": "cost_first",
                    "label": "Option A · Lower Cloud Bill",
                    "favors": "Cost",
                    "gains": "-45% monthly cloud API bill",
                    "tradeoff": "+110ms p95 latency during batch window",
                },
                {
                    "id": "speed_first",
                    "label": "Option B · Faster Speed",
                    "favors": "performance",
                    "gains": "-50% p95 latency via warm concurrent fan-out",
                    "tradeoff": "+20% cloud API bill compared to Option A",
                },
            ],
        }
        ok, errs, norm = dd.validate_discovery_items([valid_item], valid_research_ids=["res_primary"])
        self.assertTrue(ok, errs)
        self.assertEqual(len(norm), 1)
        self.assertEqual(
            norm[0]["criteria_impacts"],
            {"performance": "tradeoff", "efficiency": "improves", "cost": "improves"},
        )
        self.assertEqual(
            norm[0]["tradeoff_summary"],
            "Batching slashes cloud API bills by ~45% at the expense of +110ms p95 wait time.",
        )
        self.assertEqual([o["id"] for o in norm[0]["tradeoff_options"]], ["cost_first", "speed_first"])
        self.assertEqual(norm[0]["tradeoff_options"][0]["favors"], "cost")
        self.assertEqual(norm[0]["tradeoff_options"][1]["favors"], "performance")

        # 2. Backwards compatibility: items omitting criteria_impacts / tradeoff_options / tradeoff_summary pass unchanged
        ok_legacy, errs_legacy, norm_legacy = dd.validate_discovery_items([base_item], valid_research_ids=["res_primary"])
        self.assertTrue(ok_legacy, errs_legacy)
        self.assertNotIn("criteria_impacts", norm_legacy[0])
        self.assertNotIn("tradeoff_options", norm_legacy[0])
        self.assertNotIn("tradeoff_summary", norm_legacy[0])

        # 3. Invalid criteria_impacts key, invalid value, and non-dict rejected
        for bad_impacts, expected_substr in [
            ({"speed": "improves"}, "invalid key"),
            ({"performance": "much_faster"}, "invalid value"),
            ({"cost": True}, "invalid value"),
            (["performance"], "must be a JSON object"),
        ]:
            ok_bad, errs_bad, _ = dd.validate_discovery_items([{**base_item, "criteria_impacts": bad_impacts}])
            self.assertFalse(ok_bad, f"Expected failure for criteria_impacts={bad_impacts!r}")
            self.assertTrue(any(expected_substr in e for e in errs_bad), errs_bad)

        # 4. Malformed tradeoff_options & duplicate option IDs rejected
        bad_tradeoff_cases = [
            ("not-a-list", "must be a list"),
            (["not-an-object"], "must be an object"),
            (
                [{"id": "", "label": "Opt A", "favors": "cost", "gains": "cheaper", "tradeoff": "slower"}],
                "missing non-empty string 'id'",
            ),
            (
                [{"id": "opt_a", "label": "Opt A", "favors": "magic", "gains": "cheaper", "tradeoff": "slower"}],
                "invalid favors",
            ),
            (
                [{"id": "opt_a", "label": "Opt A", "favors": "balanced", "gains": "", "tradeoff": "slower"}],
                "missing non-empty string 'gains'",
            ),
            (
                [{"id": "opt_a", "label": "Opt A", "favors": "efficiency", "gains": "less RAM", "tradeoff": ""}],
                "missing non-empty string 'tradeoff'",
            ),
            (
                [
                    {"id": "dup_opt", "label": "A", "favors": "cost", "gains": "g1", "tradeoff": "t1"},
                    {"id": "dup_opt", "label": "B", "favors": "performance", "gains": "g2", "tradeoff": "t2"},
                ],
                "duplicate option id 'dup_opt'",
            ),
        ]
        for bad_opts, expected_substr in bad_tradeoff_cases:
            ok_bad, errs_bad, _ = dd.validate_discovery_items([{**base_item, "tradeoff_options": bad_opts}])
            self.assertFalse(ok_bad, f"Expected failure for tradeoff_options={bad_opts!r}")
            self.assertTrue(any(expected_substr in e for e in errs_bad), errs_bad)

        ok_bad_sum, errs_bad_sum, _ = dd.validate_discovery_items([{**base_item, "tradeoff_summary": 123}])
        self.assertFalse(ok_bad_sum)
        self.assertTrue(any("tradeoff_summary must be a string" in e for e in errs_bad_sum), errs_bad_sum)

        # 5. End-to-end preservation through cmd_record_discovery & cmd_set_goals & cmd_schema
        with tempfile.TemporaryDirectory() as tmp:
            cdir = Path(tmp) / ".duodiscover"
            self._record_sample_research(cdir, ["api_batching"])
            rd = self._run_cli("record-discovery", "--campaign-dir", str(cdir), "--items", json.dumps([valid_item]))
            self.assertEqual(rd.returncode, 0, rd.stderr)
            catalog = json.loads(rd.stdout)
            saved_item = catalog["items"][0]
            self.assertEqual(
                saved_item["criteria_impacts"],
                {"performance": "tradeoff", "efficiency": "improves", "cost": "improves"},
            )
            self.assertEqual([o["id"] for o in saved_item["tradeoff_options"]], ["cost_first", "speed_first"])
            self.assertEqual(saved_item["tradeoff_summary"], valid_item["tradeoff_summary"])

            # set-goals preserves project_forecasts criteria_impacts + tradeoff_note and --tradeoff-summary
            pf = [{
                "id": "api_batching",
                "title": "Cloud API Batching & Warm Cache",
                "baseline_display": "$1.40 / 1k req",
                "modest_display": "$0.95 / 1k req (-32%)",
                "ambitious_display": "$0.72 / 1k req (-49%)",
                "expected_gain_summary": "High ROI cost savings with bounded batch window.",
                "roi_verdict": "high",
                "recommended_action": "Include (1.5h)",
                "modest_hours": 1.0,
                "ambitious_hours": 1.5,
                "fleet_size": 2,
                "criteria_impacts": {"performance": "tradeoff", "efficiency": "improves", "cost": "improves"},
                "tradeoff_note": "Batching saves ~$180/mo while adding ~110ms cold-path latency.",
            }]
            sg = self._run_cli(
                "set-goals", "--campaign-dir", str(cdir),
                "--metric-name", "api_cost_per_1k_usd", "--unit", "USD/1k", "--direction", "minimize",
                "--baseline-value", "1.40", "--modest-target", "0.95", "--modest-hours", "1.0",
                "--modest-rationale", "Prompt caching + dedup",
                "--ambitious-target", "0.72", "--ambitious-hours", "1.5",
                "--ambitious-rationale", "Request coalescing + batch endpoints",
                "--project-forecasts", json.dumps(pf),
                "--tradeoff-summary", "Prioritizing lower cloud bills with <150ms latency guardrail.",
            )
            self.assertEqual(sg.returncode, 0, sg.stderr)
            goals_out = json.loads(sg.stdout)
            self.assertEqual(
                goals_out["tradeoff_summary"],
                "Prioritizing lower cloud bills with <150ms latency guardrail.",
            )
            self.assertEqual(
                goals_out["project_forecasts"][0]["criteria_impacts"],
                {"performance": "tradeoff", "efficiency": "improves", "cost": "improves"},
            )
            self.assertEqual(
                goals_out["project_forecasts"][0]["tradeoff_note"],
                "Batching saves ~$180/mo while adding ~110ms cold-path latency.",
            )

            # Invalid criteria_impacts in set-goals --project-forecasts is rejected cleanly
            bad_pf = [{**pf[0], "criteria_impacts": {"cost": "invalid_val"}}]
            sg_bad = self._run_cli(
                "set-goals", "--campaign-dir", str(cdir),
                "--metric-name", "api_cost_per_1k_usd", "--unit", "USD/1k", "--direction", "minimize",
                "--baseline-value", "1.40", "--modest-target", "0.95", "--modest-hours", "1.0",
                "--modest-rationale", "r1",
                "--ambitious-target", "0.72", "--ambitious-hours", "1.5",
                "--ambitious-rationale", "r2",
                "--project-forecasts", json.dumps(bad_pf),
            )
            self.assertEqual(sg_bad.returncode, 2)

            # schema documents criteria_impacts, tradeoff_options, and tradeoff_note
            sc_disc = json.loads(self._run_cli("schema", "record-discovery").stdout)
            item_schema = sc_disc["record-discovery"]["--items"][0]
            self.assertIn("criteria_impacts", item_schema)
            self.assertIn("tradeoff_options", item_schema)
            self.assertIn("tradeoff_summary", item_schema)

            sc_goals = json.loads(self._run_cli("schema", "set-goals").stdout)
            pf_schema = sc_goals["set-goals"]["--project-forecasts"][0]
            self.assertIn("criteria_impacts", pf_schema)
            self.assertIn("tradeoff_note", pf_schema)
            self.assertIn("--tradeoff-summary", sc_goals["set-goals"])

    def test_record_criteria_cli_and_pm_server_build_state_exposure(self) -> None:
        import pm_server as pm

        with tempfile.TemporaryDirectory() as tmp:
            cdir = Path(tmp) / ".duodiscover"

            # Before saving criteria or cloud baselines, build_state returns None for both
            empty_state = pm.build_state(cdir)
            self.assertIsNone(empty_state["optimization_criteria"])
            self.assertIsNone(empty_state["cloud_baselines"])

            # Reject invalid / empty criteria
            rc_bad = self._run_cli("record-criteria", "--campaign-dir", str(cdir), "--goals", "performance,bogus")
            self.assertEqual(rc_bad.returncode, 2)
            rc_all_false = self._run_cli(
                "record-criteria", "--campaign-dir", str(cdir),
                "--goals", json.dumps({"performance": False, "efficiency": False, "cost": False}),
            )
            self.assertEqual(rc_all_false.returncode, 2)

            # Valid CSV --goals persists optimization_criteria.json
            rc_csv = self._run_cli(
                "record-criteria", "--campaign-dir", str(cdir),
                "--goals", "performance,cost",
                "--tradeoff-priority", "pareto-choose",
                "--notes", "Keep p95 latency under 200ms while lowering monthly cloud bill.",
                "--per-target-tradeoffs", json.dumps({"api_batching": "cost_first"}),
            )
            self.assertEqual(rc_csv.returncode, 0, rc_csv.stderr)
            crit_out = json.loads(rc_csv.stdout)
            self.assertTrue((cdir / "optimization_criteria.json").exists())
            self.assertTrue(crit_out["confirmed"])
            self.assertEqual(crit_out["goals"], {"performance": True, "efficiency": False, "cost": True})
            self.assertEqual(crit_out["selected_goals"], ["performance", "cost"])
            self.assertEqual(crit_out["tradeoffPriority"], "pareto-choose")
            self.assertEqual(crit_out["tradeoff_priority"], "pareto-choose")
            self.assertEqual(crit_out["perTargetTradeoffs"], {"api_batching": "cost_first"})

            # Also verify JSON object --goals works
            rc_json = self._run_cli(
                "record-criteria", "--campaign-dir", str(cdir),
                "--goals", json.dumps({"performance": True, "efficiency": True, "cost": True}),
                "--tradeoff-priority", "cost",
                "--notes", "Prefer cost savings on tie.",
            )
            self.assertEqual(rc_json.returncode, 0, rc_json.stderr)
            crit_json = json.loads(rc_json.stdout)
            self.assertEqual(crit_json["goals"], {"performance": True, "efficiency": True, "cost": True})
            self.assertEqual(crit_json["tradeoff_priority"], "cost")

            # Persist cloud_baselines.json and verify pm_server.build_state surfaces both cleanly
            cloud_doc = {
                "confirmed": True,
                "baselineMode": "signed-in",
                "providers": [
                    {"id": "gcp", "name": "Google Cloud", "status": "signed-in", "monthlySpendUsd": 420}
                ],
            }
            dd.save_json(dd.campaign_paths(cdir)["cloud_baselines"], cloud_doc)

            state = pm.build_state(cdir)
            self.assertEqual(state["optimization_criteria"]["goals"], {"performance": True, "efficiency": True, "cost": True})
            self.assertEqual(state["optimization_criteria"]["tradeoffPriority"], "cost")
            self.assertEqual(state["optimization_criteria"]["notes"], "Prefer cost savings on tie.")
            self.assertEqual(state["cloud_baselines"], cloud_doc)

    def test_custom_benchmark_plan_calibration_lock_and_anti_gaming(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            (repo / "src").mkdir()
            (repo / "benchmarks").mkdir()
            (repo / "src" / "search.js").write_text("export function search(xs) { return xs.slice().sort(); }\n", encoding="utf-8")
            bench_file = repo / "benchmarks" / "search.bench.mjs"
            bench_file.write_text("console.log('142.1');\n", encoding="utf-8")
            cdir = Path(tmp) / "campaign"

            # 1. record-benchmark-plan saves mode, custom workflow, and save location
            plan_res = self._run_cli(
                "record-benchmark-plan", "--campaign-dir", str(cdir),
                "--mode", "build-custom",
                "--custom-name", "Order Search p95 Harness",
                "--custom-workflow", "Filter and sort 100k order rows",
                "--custom-metric", "p95 latency",
                "--custom-unit", "ms",
                "--custom-direction", "minimize",
                "--save-location", "repo-benchmarks",
                "--status", "designing",
                "--confirmed",
            )
            self.assertEqual(plan_res.returncode, 0, plan_res.stderr)
            plan = json.loads(plan_res.stdout)
            self.assertEqual(plan["mode"], "build-custom")
            self.assertEqual(plan["status"], "designing")
            self.assertTrue(plan["confirmed"])

            # 2. lock-benchmark rejects < 4 calibration runs
            too_few = self._run_cli(
                "lock-benchmark", "--campaign-dir", str(cdir),
                "--repo-root", str(repo),
                "--command", "node benchmarks/search.bench.mjs",
                "--files", "benchmarks/search.bench.mjs",
                "--calibration-runs", "[142.1, 141.9, 142.3]",
            )
            self.assertEqual(too_few.returncode, 2)
            self.assertIn(">= 4", too_few.stderr)

            # 3. lock-benchmark rejects excessively noisy runs (CV > 15%)
            noisy = self._run_cli(
                "lock-benchmark", "--campaign-dir", str(cdir),
                "--repo-root", str(repo),
                "--command", "node benchmarks/search.bench.mjs",
                "--files", "benchmarks/search.bench.mjs",
                "--calibration-runs", "[100.0, 210.0, 95.0, 230.0]",
            )
            self.assertEqual(noisy.returncode, 2)
            self.assertIn("variance too high", noisy.stderr)

            # 4. lock-benchmark rejects path traversal outside repo-root
            escape = self._run_cli(
                "lock-benchmark", "--campaign-dir", str(cdir),
                "--repo-root", str(repo),
                "--command", "node benchmarks/search.bench.mjs",
                "--files", "../outside.js",
                "--calibration-runs", "[142.1, 141.8, 142.4, 142.0]",
            )
            self.assertEqual(escape.returncode, 2)

            # 5. Valid lock-benchmark computes SHA-256 digest & stable CV%
            locked_res = self._run_cli(
                "lock-benchmark", "--campaign-dir", str(cdir),
                "--repo-root", str(repo),
                "--command", "node benchmarks/search.bench.mjs",
                "--files", "benchmarks/search.bench.mjs",
                "--calibration-runs", "[142.1, 141.8, 142.4, 142.0]",
                "--metric", "p95 latency",
                "--unit", "ms",
                "--direction", "minimize",
            )
            self.assertEqual(locked_res.returncode, 0, locked_res.stderr)
            locked = json.loads(locked_res.stdout)
            self.assertEqual(locked["status"], "locked")
            self.assertTrue(locked["calibration"]["stable"])
            self.assertEqual(locked["calibration"]["count"], 4)
            self.assertIn("benchmarks/search.bench.mjs", locked["locked_files"])

            # 6. init mechanically rejects allowlist overlap with hash-locked benchmark files
            bad_init = self._run_cli(
                "init", "--campaign-dir", str(cdir),
                "--project-name", "Demo", "--platform", "web", "--repo-root", str(repo),
                "--metric-name", "p95_ms", "--direction", "minimize",
                "--true-eval-cmd", "node benchmarks/search.bench.mjs",
                "--allowlist", "src/", "benchmarks/",
            )
            self.assertEqual(bad_init.returncode, 2)
            self.assertIn("ANTI_GAMING_ALLOWLIST_OVERLAP", bad_init.stderr)

            # 7. init succeeds when allowlist covers ONLY src/ (web auto-enforces UI parity!)
            py_ok = f'"{sys.executable}" -c "print(\'ok\')"'
            ok_init = self._run_cli(
                "init", "--campaign-dir", str(cdir),
                "--project-name", "Demo", "--platform", "web", "--repo-root", str(repo),
                "--metric-name", "p95_ms", "--direction", "minimize",
                "--true-eval-cmd", "node benchmarks/search.bench.mjs",
                "--surrounding-check-cmd", py_ok,
                "--ui-check-cmd", py_ok,
                "--allowlist", "src/",
            )
            self.assertEqual(ok_init.returncode, 0, ok_init.stderr)

            # 8. cleanroom-audit PASSES on clean allowlisted diff + intact locked benchmark on disk
            clean_diff = Path(tmp) / "clean.patch"
            clean_diff.write_text("--- a/src/search.js\n+++ b/src/search.js\n@@ -1 +1 @@\n+export function search(xs) { return xs; }\n", encoding="utf-8")
            ca_ok = self._run_cli("cleanroom-audit", "--campaign-dir", str(cdir), "--diff-file", str(clean_diff), "--worktree", str(repo))
            self.assertEqual(ca_ok.returncode, 0, ca_ok.stderr)
            self.assertTrue(json.loads(ca_ok.stdout)["custom_benchmark_integrity_valid"])

            # 9. cleanroom-audit REJECTS diff modifying locked benchmark file
            tamper_diff = Path(tmp) / "tamper.patch"
            tamper_diff.write_text("--- a/benchmarks/search.bench.mjs\n+++ b/benchmarks/search.bench.mjs\n@@ -1 +1 @@\n+console.log('1.0');\n", encoding="utf-8")
            ca_diff_bad = self._run_cli("cleanroom-audit", "--campaign-dir", str(cdir), "--diff-file", str(tamper_diff))
            self.assertEqual(ca_diff_bad.returncode, 2)
            rep_diff = json.loads(ca_diff_bad.stdout)
            self.assertFalse(rep_diff["custom_benchmark_integrity_valid"])
            self.assertTrue(any("CUSTOM_BENCHMARK_TAMPERING" in e for e in rep_diff["custom_benchmark_errors"]))

            # 10. cleanroom-audit REJECTS silent on-disk tampering of locked benchmark in worktree
            bench_file.write_text("console.log('0.1');\n", encoding="utf-8")
            ca_disk_bad = self._run_cli("cleanroom-audit", "--campaign-dir", str(cdir), "--diff-file", str(clean_diff), "--worktree", str(repo))
            self.assertEqual(ca_disk_bad.returncode, 2)
            rep_disk = json.loads(ca_disk_bad.stdout)
            self.assertFalse(rep_disk["custom_benchmark_integrity_valid"])
            self.assertTrue(any("CUSTOM_BENCHMARK_HASH_MISMATCH" in e for e in rep_disk["custom_benchmark_errors"]))

    def test_custom_benchmark_security_hardening_and_victory_tamper_gate(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            repo = root / "repo"
            (repo / "src").mkdir(parents=True)
            (repo / "benchmarks").mkdir(parents=True)
            (repo / "links").mkdir(parents=True)
            (repo / "src" / "search.js").write_text("export const v = 0;\n", encoding="utf-8")
            bench_file = repo / "benchmarks" / "search.bench.mjs"
            bench_orig = "console.log('142.1');\n"
            bench_file.write_text(bench_orig, encoding="utf-8")
            outside_file = root / "outside_bench.mjs"
            outside_file.write_text("console.log('999');\n", encoding="utf-8")
            escape_link = repo / "links" / "escape.mjs"
            escape_link.symlink_to(outside_file)
            inrepo_link = repo / "links" / "alias.mjs"
            inrepo_link.symlink_to(bench_file)
            cdir = root / "campaign"

            # 1. Canonical allowlist matching closes ., ./, .., trailing slash, and macOS case evasions
            for evasive_pat in (".", "./", "src/../benchmarks/", "benchmarks/search.bench.mjs/", "./benchmarks/./search.bench.mjs"):
                self.assertTrue(
                    dd.match_allowlist("benchmarks/search.bench.mjs", [evasive_pat]),
                    f"Expected allowlist pattern {evasive_pat!r} to match locked benchmark",
                )
            if sys.platform == "darwin":
                self.assertTrue(dd.match_allowlist("benchmarks/search.bench.mjs", ["Benchmarks/"]))
                self.assertTrue(dd.match_allowlist("benchmarks/search.bench.mjs", ["BENCHMARKS/SEARCH.BENCH.MJS"]))
            self.assertFalse(dd.match_allowlist("benchmarks/search.bench.mjs", ["src/"]))

            # 2. record-benchmark-plan rejects direct --status locked
            direct_lock = self._run_cli(
                "record-benchmark-plan", "--campaign-dir", str(cdir),
                "--mode", "build-custom", "--status", "locked",
            )
            self.assertEqual(direct_lock.returncode, 2)
            self.assertIn("LOCK_VIA_LOCK_BENCHMARK_REQUIRED", direct_lock.stderr)

            # 3. lock-benchmark rejects oscillating zero-mean calibration runs [-10, 10, -10, 10]
            osc = self._run_cli(
                "lock-benchmark", "--campaign-dir", str(cdir),
                "--repo-root", str(repo),
                "--command", "node benchmarks/search.bench.mjs",
                "--files", "benchmarks/search.bench.mjs",
                "--calibration-runs", "[-10, 10, -10, 10]",
            )
            self.assertEqual(osc.returncode, 2)
            osc_err = json.loads(osc.stderr)
            self.assertEqual(osc_err["calibration"]["cv_pct"], 999.99)
            self.assertFalse(osc_err["calibration"]["stable"])

            # 4. lock-benchmark rejects symlink escaping repo-root
            sym_esc = self._run_cli(
                "lock-benchmark", "--campaign-dir", str(cdir),
                "--repo-root", str(repo),
                "--command", "node links/escape.mjs",
                "--files", "links/escape.mjs",
                "--calibration-runs", "[142.1, 141.9, 142.2, 142.0]",
            )
            self.assertEqual(sym_esc.returncode, 2)
            self.assertIn("escapes --repo-root", sym_esc.stderr)

            # 5. lock-benchmark canonicalizes in-repo symlink keys to resolved.relative_to(repo_root)
            sym_ok = self._run_cli(
                "lock-benchmark", "--campaign-dir", str(cdir),
                "--repo-root", str(repo),
                "--command", "node benchmarks/search.bench.mjs",
                "--files", "links/alias.mjs",
                "--calibration-runs", "[142.1, 141.9, 142.2, 142.0]",
            )
            self.assertEqual(sym_ok.returncode, 0, sym_ok.stderr)
            locked = json.loads(sym_ok.stdout)
            self.assertIn("benchmarks/search.bench.mjs", locked["locked_files"])
            self.assertNotIn("links/alias.mjs", locked["locked_files"])

            # 6. record-benchmark-plan refuses to overwrite/unlock a locked benchmark without --force-unlock
            unlock_blocked = self._run_cli(
                "record-benchmark-plan", "--campaign-dir", str(cdir),
                "--mode", "build-custom", "--status", "draft",
            )
            self.assertEqual(unlock_blocked.returncode, 2)
            self.assertIn("BENCHMARK_ALREADY_LOCKED", unlock_blocked.stderr)

            # 7. init rejects evasive allowlists (., ./, src/../benchmarks/)
            for bad_allow in (".", "./", "src/../benchmarks/"):
                r_bad = self._run_cli(
                    "init", "--campaign-dir", str(cdir),
                    "--project-name", "Demo", "--platform", "web", "--repo-root", str(repo),
                    "--metric-name", "p95_ms", "--direction", "minimize",
                    "--true-eval-cmd", "node benchmarks/search.bench.mjs",
                    "--allowlist", bad_allow,
                )
                self.assertEqual(r_bad.returncode, 2, f"Expected init rejection for --allowlist {bad_allow!r}")
                self.assertIn("ANTI_GAMING_ALLOWLIST_OVERLAP", r_bad.stderr)

            # 8. Post-init lock-benchmark also rejects allowlist overlap against existing contract.json
            py_ok = f'"{sys.executable}" -c "print(\'ok\')"'
            cdir2 = root / "campaign_post_init"
            r_init2 = self._run_cli(
                "init", "--campaign-dir", str(cdir2),
                "--project-name", "PostInit", "--platform", "web", "--repo-root", str(repo),
                "--metric-name", "p95_ms", "--direction", "minimize",
                "--true-eval-cmd", "node benchmarks/search.bench.mjs",
                "--surrounding-check-cmd", py_ok,
                "--ui-check-cmd", py_ok,
                "--allowlist", "src/", "benchmarks/",
            )
            self.assertEqual(r_init2.returncode, 0, r_init2.stderr)
            r_post_lock = self._run_cli(
                "lock-benchmark", "--campaign-dir", str(cdir2),
                "--repo-root", str(repo),
                "--command", "node benchmarks/search.bench.mjs",
                "--files", "benchmarks/search.bench.mjs",
                "--calibration-runs", "[142.1, 141.9, 142.2, 142.0]",
            )
            self.assertEqual(r_post_lock.returncode, 2)
            self.assertIn("ANTI_GAMING_ALLOWLIST_OVERLAP", r_post_lock.stderr)

            # 9. Full init -> baseline -> verify-iteration -> evals -> victory-check passes when intact, rejects on tampering (even without --worktree!)
            r_init = self._run_cli(
                "init", "--campaign-dir", str(cdir),
                "--project-name", "Demo", "--platform", "web", "--repo-root", str(repo),
                "--metric-name", "p95_ms", "--direction", "maximize",
                "--true-eval-cmd", "node benchmarks/search.bench.mjs",
                "--surrounding-check-cmd", py_ok,
                "--ui-check-cmd", py_ok,
                "--allowlist", "src/",
            )
            self.assertEqual(r_init.returncode, 0, r_init.stderr)
            snap0 = json.loads(self._run_cli("snapshot", "--campaign-dir", str(cdir), "--worktree", str(repo), "--label", "base").stdout)
            base_hash = snap0["snapshot_hash"]
            self.assertEqual(self._run_cli(
                "record-baseline", "--campaign-dir", str(cdir),
                "--baseline-snapshot-hash", base_hash,
                "--surrounding-features", json.dumps([{"id": "f1", "verified_on_baseline": True}]),
                "--ui-checks", json.dumps([{"id": "u1", "view": "/", "verified_on_baseline": True}]),
                "--quality-checks", json.dumps([{"id": "q1", "verified_on_baseline": True}]),
            ).returncode, 0)
            for sc in ("1.0", "1.01"):
                self.assertEqual(self._run_cli(
                    "record-eval", "--campaign-dir", str(cdir),
                    "--target-id", "baseline", "--snapshot-hash", base_hash,
                    "--score", sc, "--func-verified", "--ui-verified", "--quality-verified",
                ).returncode, 0)
            (repo / "src" / "search.js").write_text("export const v = 1;\n", encoding="utf-8")
            cand_fast_hash = self._snap_and_verify(cdir, repo, "cand_fast")
            for sc in ("1.8", "1.81"):
                self.assertEqual(self._run_cli(
                    "record-eval", "--campaign-dir", str(cdir),
                    "--target-id", "t1", "--snapshot-hash", cand_fast_hash,
                    "--score", sc, "--func-verified", "--ui-verified", "--quality-verified",
                ).returncode, 0)

            clean_diff = root / "clean.patch"
            clean_diff.write_text("--- a/src/search.js\n+++ b/src/search.js\n@@ -1 +1 @@\n+export const v = 1;\n", encoding="utf-8")
            vc_ok = self._run_cli("victory-check", "--campaign-dir", str(cdir), "--diff-file", str(clean_diff), "--min-reevals", "2")
            self.assertEqual(vc_ok.returncode, 0, vc_ok.stdout)
            vc_ok_out = json.loads(vc_ok.stdout)
            self.assertEqual(vc_ok_out["verdict"], "CONFIRM")
            self.assertTrue(vc_ok_out["custom_benchmark_integrity_valid"])

            # Tamper benchmark on disk -> BOTH record-eval AND victory-check (even WITHOUT --worktree!) MUST REJECT!
            bench_file.write_text("console.log('0.001');\n", encoding="utf-8")
            re_tamper = self._run_cli(
                "record-eval", "--campaign-dir", str(cdir),
                "--target-id", "t1", "--snapshot-hash", "cand_after_tamper",
                "--score", "9.9", "--func-verified", "--quality-verified",
            )
            self.assertEqual(re_tamper.returncode, 2)
            self.assertIn("CUSTOM_BENCHMARK_HASH_MISMATCH", re_tamper.stderr)

            vc_tamper = self._run_cli("victory-check", "--campaign-dir", str(cdir), "--diff-file", str(clean_diff), "--min-reevals", "2")
            self.assertEqual(vc_tamper.returncode, 2)
            vc_t_out = json.loads(vc_tamper.stdout)
            self.assertEqual(vc_t_out["verdict"], "REJECT")
            self.assertFalse(vc_t_out["safe_to_publish"])
            self.assertFalse(vc_t_out["custom_benchmark_integrity_valid"])
            self.assertTrue(any("CUSTOM_BENCHMARK_HASH_MISMATCH" in e for e in vc_t_out["custom_benchmark_errors"]))

            # Restore file, then explicit --force-unlock succeeds -> unlocked build-custom benchmark fails closed in record-eval & victory-check
            bench_file.write_text(bench_orig, encoding="utf-8")
            force_un = self._run_cli(
                "record-benchmark-plan", "--campaign-dir", str(cdir),
                "--mode", "build-custom", "--status", "designing", "--force-unlock",
            )
            self.assertEqual(force_un.returncode, 0, force_un.stderr)
            vc_unlocked = self._run_cli("victory-check", "--campaign-dir", str(cdir), "--diff-file", str(clean_diff), "--min-reevals", "2")
            self.assertEqual(vc_unlocked.returncode, 2)
            vc_u_out = json.loads(vc_unlocked.stdout)
            self.assertEqual(vc_u_out["verdict"], "REJECT")
            self.assertFalse(vc_u_out["custom_benchmark_integrity_valid"])
            self.assertTrue(any("CUSTOM_BENCHMARK_UNLOCKED" in e for e in vc_u_out["custom_benchmark_errors"]))

    def test_existing_mode_benchmark_and_lock_benchmark_force_unlock(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            repo = root / "repo"
            (repo / "src").mkdir(parents=True)
            (repo / "benchmarks").mkdir(parents=True)
            (repo / "src" / "app.py").write_text("def work(): return 1\n", encoding="utf-8")
            bench1 = repo / "benchmarks" / "bench1.py"
            bench2 = repo / "benchmarks" / "bench2.py"
            bench1.write_text("print(10.0)\n", encoding="utf-8")
            bench2.write_text("print(12.0)\n", encoding="utf-8")

            # 1. mode="existing" with status="ready" and empty locked_files works end-to-end
            cdir_exist = root / "campaign_existing"
            plan_exist = self._run_cli(
                "record-benchmark-plan", "--campaign-dir", str(cdir_exist),
                "--mode", "existing",
                "--selected-existing", "pytest benchmarks/",
                "--status", "ready",
                "--confirmed",
            )
            self.assertEqual(plan_exist.returncode, 0, plan_exist.stderr)
            plan_doc = json.loads(plan_exist.stdout)
            self.assertEqual(plan_doc["mode"], "existing")
            self.assertEqual(plan_doc["status"], "ready")
            self.assertTrue(plan_doc["confirmed"])
            self.assertEqual(plan_doc["locked_files"], {})

            # Also check omitting --status with --mode existing --confirmed defaults cleanly to status="ready"
            cdir_exist_def = root / "campaign_existing_default"
            plan_def = self._run_cli(
                "record-benchmark-plan", "--campaign-dir", str(cdir_exist_def),
                "--mode", "existing", "--confirmed",
            )
            self.assertEqual(plan_def.returncode, 0, plan_def.stderr)
            self.assertEqual(json.loads(plan_def.stdout)["status"], "ready")

            # Also check status="confirmed" and status="draft" with mode="existing"
            for st in ("confirmed", "draft"):
                ok_st, errs_st = dd._verify_locked_benchmark_integrity(
                    {"mode": "existing", "status": st, "confirmed": True, "locked_files": {}},
                    [],
                    worktree=repo,
                )
                self.assertTrue(ok_st, f"Expected mode=existing status={st} to pass, got {errs_st}")

            # End-to-end init -> baseline -> verify-iteration -> record-eval -> cleanroom-audit -> victory-check passes for mode="existing"
            py_ok = f'"{sys.executable}" -c "print(\'ok\')"'
            r_init = self._run_cli(
                "init", "--campaign-dir", str(cdir_exist),
                "--project-name", "ExistingDemo", "--platform", "backend", "--repo-root", str(repo),
                "--metric-name", "throughput", "--direction", "maximize",
                "--true-eval-cmd", "python3 benchmarks/bench1.py",
                "--surrounding-check-cmd", py_ok,
                "--allowlist", "src/",
            )
            self.assertEqual(r_init.returncode, 0, r_init.stderr)
            snap0 = json.loads(self._run_cli("snapshot", "--campaign-dir", str(cdir_exist), "--worktree", str(repo), "--label", "base").stdout)
            base_hash = snap0["snapshot_hash"]
            self.assertEqual(self._run_cli(
                "record-baseline", "--campaign-dir", str(cdir_exist),
                "--baseline-snapshot-hash", base_hash,
                "--surrounding-features", json.dumps([{"id": "f1", "verified_on_baseline": True}]),
                "--quality-checks", json.dumps([{"id": "q1", "verified_on_baseline": True}]),
            ).returncode, 0)
            for sc in ("10.0", "10.1"):
                r_be = self._run_cli(
                    "record-eval", "--campaign-dir", str(cdir_exist),
                    "--target-id", "baseline", "--snapshot-hash", base_hash,
                    "--score", sc, "--func-verified", "--quality-verified",
                )
                self.assertEqual(r_be.returncode, 0, r_be.stderr)
            (repo / "src" / "app.py").write_text("def work(): return 2\n", encoding="utf-8")
            cand_exist_hash = self._snap_and_verify(cdir_exist, repo, "cand_exist_fast")
            for sc in ("18.0", "18.2"):
                r_ce = self._run_cli(
                    "record-eval", "--campaign-dir", str(cdir_exist),
                    "--target-id", "t1", "--snapshot-hash", cand_exist_hash,
                    "--score", sc, "--func-verified", "--quality-verified",
                )
                self.assertEqual(r_ce.returncode, 0, r_ce.stderr)

            clean_diff = root / "clean_exist.patch"
            clean_diff.write_text("--- a/src/app.py\n+++ b/src/app.py\n@@ -1 +1 @@\n+def work(): return 2\n", encoding="utf-8")
            ca_exist = self._run_cli("cleanroom-audit", "--campaign-dir", str(cdir_exist), "--diff-file", str(clean_diff), "--worktree", str(repo))
            self.assertEqual(ca_exist.returncode, 0, ca_exist.stdout)
            self.assertTrue(json.loads(ca_exist.stdout)["custom_benchmark_integrity_valid"])

            vc_exist = self._run_cli("victory-check", "--campaign-dir", str(cdir_exist), "--diff-file", str(clean_diff), "--min-reevals", "2")
            self.assertEqual(vc_exist.returncode, 0, vc_exist.stdout)
            vc_exist_out = json.loads(vc_exist.stdout)
            self.assertEqual(vc_exist_out["verdict"], "CONFIRM")
            self.assertTrue(vc_exist_out["custom_benchmark_integrity_valid"])

            # 2. Spoofed status="locked" with empty locked_files STILL fails closed with CUSTOM_BENCHMARK_EMPTY_LOCK
            for spoof_mode in ("build-custom", "both", "existing"):
                dd.save_json(cdir_exist / "custom_benchmark.json", {
                    "mode": spoof_mode,
                    "status": "locked",
                    "confirmed": True,
                    "locked_files": {},
                    "repo_root": str(repo),
                })
                ca_empty = self._run_cli("cleanroom-audit", "--campaign-dir", str(cdir_exist), "--diff-file", str(clean_diff), "--worktree", str(repo))
                self.assertEqual(ca_empty.returncode, 2, f"Expected exit 2 for empty lock mode={spoof_mode}")
                ca_empty_out = json.loads(ca_empty.stdout)
                self.assertFalse(ca_empty_out["custom_benchmark_integrity_valid"])
                self.assertTrue(any("CUSTOM_BENCHMARK_EMPTY_LOCK" in e for e in ca_empty_out["custom_benchmark_errors"]))

                vc_empty = self._run_cli("victory-check", "--campaign-dir", str(cdir_exist), "--diff-file", str(clean_diff), "--min-reevals", "2")
                self.assertEqual(vc_empty.returncode, 2, f"Expected victory-check exit 2 for empty lock mode={spoof_mode}")
                vc_empty_out = json.loads(vc_empty.stdout)
                self.assertEqual(vc_empty_out["verdict"], "REJECT")
                self.assertTrue(any("CUSTOM_BENCHMARK_EMPTY_LOCK" in e for e in vc_empty_out["custom_benchmark_errors"]))

            # 3. lock-benchmark MUST refuse overwriting an already-locked benchmark without --force-unlock,
            #    and succeed when --force-unlock is explicitly supplied.
            cdir_lock = root / "campaign_relock"
            r_lock1 = self._run_cli(
                "lock-benchmark", "--campaign-dir", str(cdir_lock),
                "--repo-root", str(repo),
                "--command", "python3 benchmarks/bench1.py",
                "--files", "benchmarks/bench1.py",
                "--calibration-runs", "[10.0, 10.1, 9.9, 10.0]",
            )
            self.assertEqual(r_lock1.returncode, 0, r_lock1.stderr)
            orig_locked = dd.load_json(cdir_lock / "custom_benchmark.json")
            self.assertEqual(orig_locked["status"], "locked")
            self.assertIn("benchmarks/bench1.py", orig_locked["locked_files"])

            # Attempt to overwrite via lock-benchmark WITHOUT --force-unlock -> MUST FAIL (exit 2)
            r_relock_blocked = self._run_cli(
                "lock-benchmark", "--campaign-dir", str(cdir_lock),
                "--repo-root", str(repo),
                "--command", "python3 benchmarks/bench2.py",
                "--files", "benchmarks/bench2.py",
                "--calibration-runs", "[12.0, 12.1, 11.9, 12.0]",
            )
            self.assertEqual(r_relock_blocked.returncode, 2)
            self.assertIn("CUSTOM_BENCHMARK_ALREADY_LOCKED", r_relock_blocked.stderr)
            # Confirm original custom_benchmark.json was NOT mutated
            still_orig = dd.load_json(cdir_lock / "custom_benchmark.json")
            self.assertEqual(still_orig["locked_files"], orig_locked["locked_files"])
            self.assertEqual(still_orig["custom_command"], "python3 benchmarks/bench1.py")

            # Attempt to overwrite via record-benchmark-plan WITHOUT --force-unlock -> MUST FAIL (exit 2)
            r_plan_blocked = self._run_cli(
                "record-benchmark-plan", "--campaign-dir", str(cdir_lock),
                "--mode", "existing", "--status", "ready", "--confirmed",
            )
            self.assertEqual(r_plan_blocked.returncode, 2)
            self.assertIn("CUSTOM_BENCHMARK_ALREADY_LOCKED", r_plan_blocked.stderr)

            # Re-lock WITH --force-unlock -> MUST SUCCEED and update locked_files
            r_relock_ok = self._run_cli(
                "lock-benchmark", "--campaign-dir", str(cdir_lock),
                "--repo-root", str(repo),
                "--command", "python3 benchmarks/bench2.py",
                "--files", "benchmarks/bench2.py",
                "--calibration-runs", "[12.0, 12.1, 11.9, 12.0]",
                "--force-unlock",
            )
            self.assertEqual(r_relock_ok.returncode, 0, r_relock_ok.stderr)
            relocked = json.loads(r_relock_ok.stdout)
            self.assertEqual(relocked["status"], "locked")
            self.assertEqual(relocked["custom_command"], "python3 benchmarks/bench2.py")
            self.assertIn("benchmarks/bench2.py", relocked["locked_files"])
            self.assertNotIn("benchmarks/bench1.py", relocked["locked_files"])

    def test_mechanical_per_iteration_feature_ui_and_yardstick_gates(self) -> None:
        """All 4 per-iteration safeguards fail closed mechanically (no honor-system bypass)."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            repo = root / "gui_app"
            (repo / "src").mkdir(parents=True)
            (repo / "src" / "app.py").write_text("UI_OK = True\nFEATURE_OK = True\n", encoding="utf-8")
            (repo / "check_features.py").write_text(
                "import sys; sys.path.insert(0, 'src'); import app; sys.exit(0 if app.FEATURE_OK else 1)\n",
                encoding="utf-8",
            )
            (repo / "check_ui.py").write_text(
                "import sys; sys.path.insert(0, 'src'); import app; sys.exit(0 if app.UI_OK else 1)\n",
                encoding="utf-8",
            )
            cdir = root / "camp"
            py = sys.executable

            # Safeguard 1 & 2: GUI platform (macos) auto-enables has_ui=True and rejects missing check cmds!
            r_missing = self._run_cli(
                "init", "--campaign-dir", str(cdir),
                "--project-name", "GuiApp", "--platform", "macos", "--repo-root", str(repo),
                "--metric-name", "open_ms", "--direction", "minimize",
                "--true-eval-cmd", "echo 100", "--allowlist", "src/",
            )
            self.assertEqual(r_missing.returncode, 2)
            self.assertIn("MISSING_SURROUNDING_CHECK_CMD", r_missing.stderr)
            self.assertIn("MISSING_UI_CHECK_CMD", r_missing.stderr)

            # Explicit --no-ui opt-out works ONLY for headless/CLI apps on GUI platforms
            cdir_cli = root / "camp_cli"
            r_cli = self._run_cli(
                "init", "--campaign-dir", str(cdir_cli),
                "--project-name", "HeadlessCli", "--platform", "macos", "--no-ui", "--repo-root", str(repo),
                "--metric-name", "ms", "--direction", "minimize",
                "--true-eval-cmd", "echo 10",
                "--surrounding-check-cmd", f'"{py}" check_features.py',
                "--allowlist", "src/",
            )
            self.assertEqual(r_cli.returncode, 0, r_cli.stderr)
            self.assertFalse(json.loads(r_cli.stdout)["contract"]["has_ui"])

            # Init real macOS GUI app WITHOUT passing --has-ui -> has_ui auto-enabled!
            r_init = self._run_cli(
                "init", "--campaign-dir", str(cdir),
                "--project-name", "GuiApp", "--platform", "macos", "--repo-root", str(repo),
                "--metric-name", "fps", "--direction", "maximize",
                "--true-eval-cmd", "echo 60",
                "--surrounding-check-cmd", f'"{py}" check_features.py',
                "--ui-check-cmd", f'"{py}" check_ui.py',
                "--allowlist", "src/",
            )
            self.assertEqual(r_init.returncode, 0, r_init.stderr)
            self.assertTrue(json.loads(r_init.stdout)["contract"]["has_ui"])

            snap0 = json.loads(self._run_cli("snapshot", "--campaign-dir", str(cdir), "--worktree", str(repo), "--label", "base").stdout)
            base_hash = snap0["snapshot_hash"]

            # Safeguard 2: record-baseline rejects empty surrounding/ui/quality checks
            r_base_bad = self._run_cli("record-baseline", "--campaign-dir", str(cdir), "--baseline-snapshot-hash", base_hash)
            self.assertEqual(r_base_bad.returncode, 2)
            self.assertIn("MISSING_SURROUNDING_FEATURES_BASELINE", r_base_bad.stderr)
            self.assertIn("MISSING_UI_CHECKS_BASELINE", r_base_bad.stderr)
            self.assertIn("MISSING_QUALITY_CHECKS_BASELINE", r_base_bad.stderr)

            r_base_ok = self._run_cli(
                "record-baseline", "--campaign-dir", str(cdir), "--baseline-snapshot-hash", base_hash,
                "--surrounding-features", json.dumps([{"id": "f1", "verified_on_baseline": True}]),
                "--ui-checks", json.dumps([{"id": "u1", "view": "Main", "verified_on_baseline": True}]),
                "--quality-checks", json.dumps([{"id": "q1", "tolerance": "exact", "verified_on_baseline": True}]),
            )
            self.assertEqual(r_base_ok.returncode, 0, r_base_ok.stderr)
            for sc in ("60.0", "60.2"):
                self.assertEqual(self._run_cli(
                    "record-eval", "--campaign-dir", str(cdir), "--target-id", "baseline",
                    "--snapshot-hash", base_hash, "--score", sc,
                    "--func-verified", "--ui-verified", "--quality-verified",
                ).returncode, 0)

            # Safeguard 4: register-yardstick rejects missing regression smoke or quality guard
            r_y_bad = self._run_cli(
                "register-yardstick", "--campaign-dir", str(cdir),
                "--yardstick-id", "y1", "--target-id", "t1", "--worker-id", "w1",
                "--kind", "profiling-harness", "--w-t", "0.5", "--yardstick-sec", "5", "--true-eval-sec", "100",
            )
            self.assertEqual(r_y_bad.returncode, 2)
            self.assertIn("YARDSTICK_REGRESSION_SMOKE_REQUIRED", r_y_bad.stderr)
            self.assertIn("YARDSTICK_QUALITY_GUARD_REQUIRED", r_y_bad.stderr)

            r_y_ok = self._run_cli(
                "register-yardstick", "--campaign-dir", str(cdir),
                "--yardstick-id", "y1", "--target-id", "t1", "--worker-id", "w1",
                "--kind", "profiling-harness", "--w-t", "0.5", "--yardstick-sec", "5", "--true-eval-sec", "100",
                "--includes-regression-smoke", "--includes-quality-guard",
            )
            self.assertEqual(r_y_ok.returncode, 0, r_y_ok.stderr)

            # Safeguard 3a: Candidate breaks UI -> verify-iteration FAILS mechanically & blocks self-attested record-eval!
            (repo / "src" / "app.py").write_text("UI_OK = False\nFEATURE_OK = True\n", encoding="utf-8")
            broken_hash = json.loads(self._run_cli("snapshot", "--campaign-dir", str(cdir), "--worktree", str(repo)).stdout)["snapshot_hash"]

            # Self-attested record-eval WITHOUT verify-iteration MUST FAIL!
            r_no_rcpt = self._run_cli(
                "record-eval", "--campaign-dir", str(cdir), "--target-id", "t1", "--snapshot-hash", broken_hash,
                "--score", "120.0", "--func-verified", "--ui-verified", "--quality-verified",
            )
            self.assertEqual(r_no_rcpt.returncode, 2)
            self.assertIn("ITERATION_VERIFICATION_RECEIPT_MISSING", r_no_rcpt.stderr)

            # Run verify-iteration -> catches UI breakage (exit 2) and writes failing receipt
            r_ver_fail = self._run_cli(
                "verify-iteration", "--campaign-dir", str(cdir),
                "--snapshot-hash", broken_hash, "--worktree", str(repo),
            )
            self.assertEqual(r_ver_fail.returncode, 2)
            ver_fail_json = json.loads(r_ver_fail.stdout)
            self.assertTrue(ver_fail_json["stages"]["surrounding_features"]["passed"])
            self.assertFalse(ver_fail_json["stages"]["ui_parity"]["passed"])
            self.assertFalse(ver_fail_json["overall_pass"])

            # Trying to falsely log broken_hash as --ui-verified STILL BLOCKED!
            r_fake_pass = self._run_cli(
                "record-eval", "--campaign-dir", str(cdir), "--target-id", "t1", "--snapshot-hash", broken_hash,
                "--score", "120.0", "--func-verified", "--ui-verified", "--quality-verified",
            )
            self.assertEqual(r_fake_pass.returncode, 2)
            self.assertIn("ITERATION_VERIFICATION_STAGE_FAILED", r_fake_pass.stderr)

            # Logging it honestly as --ui-failed SUCCEEDS so repair loop triggers!
            r_honest_fail = self._run_cli(
                "record-eval", "--campaign-dir", str(cdir), "--target-id", "t1", "--snapshot-hash", broken_hash,
                "--score", "120.0", "--func-verified", "--ui-failed", "--quality-verified",
                "--ui-failures", json.dumps(["check_ui.py exited 1"]),
            )
            self.assertEqual(r_honest_fail.returncode, 0, r_honest_fail.stderr)

            # Safeguard 3b: Repair fixes UI -> verify-iteration PASSES -> record-eval & victory-check CONFIRM!
            (repo / "src" / "app.py").write_text("UI_OK = True\nFEATURE_OK = True  # fast path\n", encoding="utf-8")
            # Passing stale broken_hash against edited worktree fails with SNAPSHOT_HASH_MISMATCH
            r_mismatch = self._run_cli(
                "verify-iteration", "--campaign-dir", str(cdir),
                "--snapshot-hash", broken_hash, "--worktree", str(repo),
            )
            self.assertEqual(r_mismatch.returncode, 2)
            self.assertIn("SNAPSHOT_HASH_MISMATCH", r_mismatch.stderr)

            good_hash = self._snap_and_verify(cdir, repo, "repaired")
            for sc in ("112.0", "112.5"):
                r_ok = self._run_cli(
                    "record-eval", "--campaign-dir", str(cdir), "--target-id", "t1",
                    "--snapshot-hash", good_hash, "--score", sc,
                    "--func-verified", "--ui-verified", "--quality-verified",
                )
                self.assertEqual(r_ok.returncode, 0, r_ok.stderr)
                self.assertTrue(json.loads(r_ok.stdout)["recorded"]["verification_receipt_hash"])

            good_diff = root / "good.diff"
            good_diff.write_text("--- a/src/app.py\n+++ b/src/app.py\n@@ -1 +1 @@\n+FEATURE_OK = True\n", encoding="utf-8")
            vc_ok = self._run_cli("victory-check", "--campaign-dir", str(cdir), "--diff-file", str(good_diff), "--min-reevals", "2")
            self.assertEqual(vc_ok.returncode, 0, vc_ok.stdout)
            self.assertEqual(json.loads(vc_ok.stdout)["verdict"], "CONFIRM")

            # Tamper with verification receipt on disk -> victory-check MUST REJECT!
            rcpt_path = cdir / "verification_receipts" / f"{good_hash}.json"
            rcpt_data = json.loads(rcpt_path.read_text(encoding="utf-8"))
            rcpt_data["stages"]["ui_parity"]["stdout_tail"] = "tampered"
            rcpt_path.write_text(json.dumps(rcpt_data, indent=2), encoding="utf-8")
            vc_tamper = self._run_cli("victory-check", "--campaign-dir", str(cdir), "--diff-file", str(good_diff), "--min-reevals", "2")
            self.assertEqual(vc_tamper.returncode, 2)
            self.assertFalse(json.loads(vc_tamper.stdout)["iteration_receipt_valid"])


if __name__ == "__main__":
    unittest.main(verbosity=2)

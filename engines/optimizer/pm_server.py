#!/usr/bin/env python3
"""
Flowbite + Tailwind Visual Project Manager Server for Builder Suite Optimizer.

Zero-dependency Python 3 local HTTP server designed to run directly inside
Google Antigravity's built-in browser at the outset of an optimization campaign.

Provides:
  - Interactive Phase 00 Project Selector & Per-Project Resource Allocator
    (hours, parallel Gemini 4 Neon workers, tiered Option A/B/C presets,
    "Optimize Everything", lossless output-quality toggles, hard caps, and
    live Gemini Ultra 5x & 20x weekly quota meters)
  - Auto-refreshing Live Benchmark & Swarm Dashboard (SVG trajectory chart,
    before/after project benchmark bars, yardstick Kendall's tau fidelity,
    bandit arm priorities, L1-L4 strategy escalation, parity shields, and
    Keep-Gains-Fix-Regressions repair tracker)
  - Visual Confirmed Optimization Documentation Feed ("What Worked & Why")
  - Mid-run Steering Box appending notes directly to `.duodiscover/MEMORY.md`

Usage:
  python3 pm_server.py --campaign-dir .duodiscover [--port 0] [--host 127.0.0.1]
  python3 pm_server.py --demo --port 0
"""

from __future__ import annotations

import argparse
import json
import os
import statistics
import sys
import tempfile
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))

import dd_campaign as dd  # noqa: E402

UI_HTML_PATH = SCRIPT_DIR / "pm_ui.html"


def build_dashboard_state(campaign_dir: Path) -> Dict[str, Any]:
    paths = dd.campaign_paths(campaign_dir)
    optimization_criteria = dd.load_json(paths["optimization_criteria"], default=None)
    cloud_baselines = dd.load_json(paths["cloud_baselines"], default=None)
    research_dossier = dd.load_json(paths["research_dossier"], default=None)
    discovery = dd.load_json(paths["discovery"], default={"items": [], "options": []})
    benchmark_scope = dd.load_json(paths["benchmark_scope"], default=None)
    baseline_progress = dd.load_json(paths["baseline_progress"], default=None)
    selection = dd.load_json(paths["user_selection"], default=None)
    contract = dd.load_json(paths["contract"], default=None)
    baseline_manifest = dd.load_json(paths["baseline_manifest"], default=None)
    goals = dd.load_json(paths["goals"], default=None)
    ledger = dd.read_jsonl(paths["ledger"])
    yardsticks = dd.load_json(paths["yardsticks"], default={})
    yevals = dd.read_jsonl(paths["yardstick_evals"])
    workers = dd.load_json(paths["workers"], default={})
    win_docs = dd.load_json(paths["win_docs"], default=[])

    win_docs_by_snap = {d.get("snapshot_hash"): d for d in win_docs if d.get("snapshot_hash")}
    chain_ok, chain_errors = dd.verify_ledger_chain(ledger)

    scale_mode = (contract or {}).get("scale_mode", "ratio")
    has_ui = bool((contract or {}).get("has_ui", False))
    require_lossless = not bool((contract or {}).get("allow_quality_degradation", False))

    best_info = dd.select_best_lcb(
        ledger,
        scale_mode=scale_mode,
        require_ui=has_ui,
        require_lossless_quality=require_lossless,
    ) if ledger else {
        "best": None,
        "ranking": [],
        "noise": dd.estimate_noise_floor(ledger, scale_mode=scale_mode),
        "disqualified_snapshots": [],
        "regression_disqualified_snapshots": [],
        "quality_disqualified_snapshots": [],
    }

    alloc = dd.compute_bandit_allocation(
        contract or {"scale_mode": "ratio", "fleet_size": 4},
        ledger,
        yardsticks,
        yevals,
        workers,
        baseline_manifest=baseline_manifest,
        goals=goals,
    ) if (contract or ledger or yardsticks) else {
        "phase": "DISCOVERY",
        "required_model": dd.REQUIRED_MODEL,
        "strategy": dd.compute_strategy_level(0, False),
        "cap_status": {"cap_reached": False, "breaches": [], "non_baseline_true_evals": 0, "elapsed_hours": 0.0,
                       "estimated_ultra_5x_pct": 0.0, "estimated_ultra_20x_pct": 0.0, "caps": {}},
        "baseline_manifest_verified": False,
        "baseline_median": None,
        "best_verified_score": None,
        "total_non_baseline_true_evals": 0,
        "confirmed_targets": [],
        "pending_regression_repairs": [],
        "quarantined_regressions": [],
        "plateau_detected": False,
        "arms": [],
        "recommendations": [],
    }

    # Build per-yardstick fidelity summary
    y_cards: List[Dict[str, Any]] = []
    for yid, ymeta in sorted(yardsticks.items()):
        ft = dd.run_fidelity_test(
            ledger, yevals, yid,
            scale_mode=scale_mode,
            tau_min=float((contract or {}).get("fidelity_tau_min", 0.5)),
            alpha=float((contract or {}).get("fidelity_alpha", 0.05)),
            min_states=int((contract or {}).get("fidelity_min_states", 6)),
        )
        y_cards.append({**ymeta, "fidelity": ft})

    # Build trajectory points & confirmed win documentation cards
    baseline_scores = [
        float(e["true_score"])
        for e in ledger
        if dd._entry_is_fully_valid(e, require_ui=has_ui, require_lossless_quality=require_lossless)
        and e.get("target_id") == "baseline"
    ]
    baseline_med = statistics.median(baseline_scores) if baseline_scores else None
    baseline_raw_scores = [
        float(e["raw_score"])
        for e in ledger
        if e.get("target_id") == "baseline" and e.get("raw_score") is not None and e.get("correctness_ok")
    ]
    baseline_raw_med = statistics.median(baseline_raw_scores) if baseline_raw_scores else baseline_med

    trajectory: List[Dict[str, Any]] = []
    wins: List[Dict[str, Any]] = []
    repairs_history: List[Dict[str, Any]] = []
    running_best = baseline_med if baseline_med is not None else float("-inf")
    per_target_best: Dict[str, Dict[str, Any]] = {}

    for e in ledger:
        is_valid = dd._entry_is_fully_valid(e, require_ui=has_ui, require_lossless_quality=require_lossless)
        snap = e.get("snapshot_hash", "")
        sc = e.get("true_score") if is_valid else e.get("perf_candidate_score")
        status_tag = "BASELINE" if e.get("target_id") == "baseline" else (
            "REPAIRED_WIN" if (is_valid and int(e.get("repair_attempt", 0)) > 0) else
            ("VERIFIED" if is_valid else e.get("regression_status", "FAILED"))
        )
        trajectory.append({
            "seq": e.get("seq"),
            "timestamp": e.get("timestamp"),
            "target_id": e.get("target_id"),
            "snapshot_hash": snap[:12],
            "score": sc,
            "raw_score": e.get("raw_score"),
            "valid": is_valid,
            "status": status_tag,
            "repair_attempt": e.get("repair_attempt", 0),
        })

        if e.get("regression_status") in ("REGRESSION_NEEDS_REPAIR", "QUALITY_DEGRADATION_REJECTED"):
            repairs_history.append({
                "seq": e.get("seq"),
                "snapshot_hash": snap,
                "target_id": e.get("target_id"),
                "status": e.get("regression_status"),
                "perf_candidate_score": e.get("perf_candidate_score"),
                "raw_score": e.get("raw_score"),
                "repair_attempt": e.get("repair_attempt", 0),
                "func_failures": e.get("func_failures", []),
                "ui_failures": e.get("ui_failures", []),
                "quality_failures": e.get("quality_failures", []),
                "timestamp": e.get("timestamp"),
            })

        if is_valid and e.get("target_id") != "baseline" and e.get("true_score") is not None:
            tscore = float(e["true_score"])
            tid = e.get("target_id", "unknown")
            prev_t = per_target_best.get(tid)
            if prev_t is None or tscore > float(prev_t["true_score"]):
                per_target_best[tid] = {
                    "true_score": tscore,
                    "raw_score": e.get("raw_score"),
                    "snapshot_hash": snap,
                    "timestamp": e.get("timestamp"),
                }

            # Check if this snapshot improved over running_best (avoid duplicate win cards for re-evals)
            if tscore > running_best and not any(w["snapshot_hash"] == snap for w in wins):
                lift_pct = (
                    ((tscore - baseline_med) / baseline_med * 100.0)
                    if (baseline_med and baseline_med > 0 and scale_mode == "ratio")
                    else ((tscore - (baseline_med or 0.0)) * 100.0)
                )
                running_best = tscore
                snap_manifest = dd.load_json(paths["snapshots"] / snap / "manifest.json", default={}) or {}
                doc = win_docs_by_snap.get(snap, {})
                wins.append({
                    "seq": e.get("seq"),
                    "timestamp": e.get("timestamp"),
                    "snapshot_hash": snap,
                    "target_id": tid,
                    "title": doc.get("title") or f"Verified optimization on {tid}",
                    "what_changed": doc.get("what_changed") or e.get("notes") or "Verified lossless allowlisted optimization.",
                    "why_it_worked": doc.get("why_it_worked") or "Confirmed above noise floor by Clean-Room Evaluator.",
                    "before_value": doc.get("before_value") or (f"{baseline_raw_med:.4g}" if baseline_raw_med is not None else "baseline"),
                    "after_value": doc.get("after_value") or (f"{e.get('raw_score'):.4g}" if e.get("raw_score") is not None else f"{tscore:.4g}"),
                    "unit": doc.get("unit") or (contract or {}).get("metric_name", ""),
                    "true_score": round(tscore, 4),
                    "lift_pct": round(lift_pct, 2),
                    "repaired_regression": bool(doc.get("repaired_regression") or int(e.get("repair_attempt", 0)) > 0),
                    "repair_attempt": int(e.get("repair_attempt", 0)),
                    "diff_stat": snap_manifest.get("diff_stat", ""),
                    "files_changed": doc.get("files_changed") or snap_manifest.get("files", []),
                    "parity": {
                        "unit": bool(e.get("unit_ok")),
                        "func": bool(e.get("func_parity_ok")),
                        "ui": e.get("ui_parity_ok"),
                        "quality": bool(e.get("quality_parity_ok")),
                        "audit": bool(e.get("audit_passed")),
                    },
                })

    # Attach live benchmark status onto each discovered project item
    projects: List[Dict[str, Any]] = []
    seen_proj_ids: set[str] = set()
    bp_proj_statuses = (baseline_progress or {}).get("project_statuses") or {}
    bp_active = bool(baseline_progress and baseline_progress.get("status") in ("starting", "running"))
    for item in discovery.get("items", []):
        iid = item["id"]
        seen_proj_ids.add(iid)
        tbest = per_target_best.get(iid)
        arm = next((a for a in alloc.get("arms", []) if a["target_id"] == iid), None)
        bp_st = bp_proj_statuses.get(iid)
        if tbest and baseline_med and tbest["true_score"] > baseline_med * 1.01:
            p_status = "OPTIMIZED"
        elif arm and (arm["active_workers"] or arm["true_evals"] > 0):
            p_status = "RUNNING"
        elif bp_active and bp_st == "running":
            p_status = "BENCHMARKING"
        elif bp_st == "done":
            p_status = "BASELINED"
        else:
            p_status = "READY"
        projects.append({
            **item,
            "live_baseline": baseline_raw_med,
            "live_best_raw": tbest["raw_score"] if tbest else None,
            "live_best_score": tbest["true_score"] if tbest else None,
            "live_lift_pct": round((arm["empirical_lift"] * 100.0), 2) if arm else None,
            "true_evals": arm["true_evals"] if arm else 0,
            "validated_yardsticks": arm["validated_yardsticks"] if arm else 0,
            "active_workers": arm["active_workers"] if arm else [],
            "status": p_status,
        })

    # Also surface any live targets in ledger not yet in discovery catalog
    for arm in alloc.get("arms", []):
        tid = arm["target_id"]
        if tid not in seen_proj_ids:
            tbest = per_target_best.get(tid)
            projects.append({
                "id": tid,
                "category": "codebase",
                "title": tid.replace("_", " ").title(),
                "benchmark_metric": (contract or {}).get("metric_name", "score"),
                "benchmark_unit": "",
                "direction": (contract or {}).get("direction", "maximize"),
                "benchmark_summary": "Live discovered target from active DuoDiscover workers.",
                "estimated_hours": float((contract or {}).get("budget_hours", 2.0)),
                "may_affect_output_quality": False,
                "quality_policy": "LOSSLESS_REQUIRED_BY_DEFAULT",
                "budget_estimate": dd.estimate_neon_budget(float((contract or {}).get("budget_hours", 2.0)), fleet_size=int((contract or {}).get("fleet_size", 4))),
                "live_baseline": baseline_raw_med,
                "live_best_raw": tbest["raw_score"] if tbest else None,
                "live_best_score": tbest["true_score"] if tbest else None,
                "live_lift_pct": round(arm["empirical_lift"] * 100.0, 2),
                "true_evals": arm["true_evals"],
                "validated_yardsticks": arm["validated_yardsticks"],
                "active_workers": arm["active_workers"],
                "status": "OPTIMIZED" if arm["empirical_lift"] > 0.01 else "RUNNING",
            })

    memory_md = paths["memory_md"].read_text(encoding="utf-8") if paths["memory_md"].exists() else ""
    lessons_md = paths["lessons_md"].read_text(encoding="utf-8") if paths["lessons_md"].exists() else ""

    has_baselines_and_roi = bool(goals and (goals.get("modest") or goals.get("project_forecasts")))
    non_base_evals = int(alloc.get("total_non_baseline_true_evals", 0))
    baselines_running = bool(
        not has_baselines_and_roi
        and baseline_progress
        and baseline_progress.get("status") in ("starting", "running")
    )
    workflow_stage = (
        "optimizing" if non_base_evals > 0
        else (
            "review_baselines_and_confirm_budget" if has_baselines_and_roi
            else ("running_baselines" if baselines_running else "select_scope")
        )
    )

    return {
        "updated_at": dd.utc_now(),
        "campaign_dir": str(campaign_dir),
        "platform": (contract or {}).get("platform") or discovery.get("platform", "core"),
        "required_model": dd.REQUIRED_MODEL,
        "workflow_stage": workflow_stage,
        "has_baselines_and_roi": has_baselines_and_roi,
        "optimization_criteria": optimization_criteria,
        "cloud_baselines": cloud_baselines,
        "research_dossier": research_dossier,
        "discovery": discovery,
        "benchmark_scope": benchmark_scope,
        "baseline_progress": baseline_progress,
        "selection": selection,
        "contract": contract,
        "baseline_manifest": baseline_manifest,
        "goals": goals,
        "ledger_chain_valid": chain_ok,
        "ledger_errors": chain_errors,
        "ledger_count": len(ledger),
        "baseline_median": baseline_med,
        "baseline_raw_median": baseline_raw_med,
        "best_lcb": best_info["best"],
        "noise": best_info["noise"],
        "disqualified_counts": {
            "total": len(best_info["disqualified_snapshots"]),
            "regressions": len(best_info["regression_disqualified_snapshots"]),
            "quality": len(best_info["quality_disqualified_snapshots"]),
        },
        "alloc": alloc,
        "projects": projects,
        "yardsticks": y_cards,
        "trajectory": trajectory,
        "wins": list(reversed(wins)),
        "repairs_history": list(reversed(repairs_history)),
        "memory_md": memory_md,
        "lessons_md": lessons_md,
    }


build_state = build_dashboard_state


def make_handler(campaign_dir: Path):
    class ProjectManagerHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return  # Keep stdout clean for machine JSON startup output

        def _send_json(self, payload: Any, status: int = 200) -> None:
            raw = json.dumps(payload, indent=2).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

        def _read_body_json(self) -> Dict[str, Any]:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length > 0 else b"{}"
            return json.loads(raw.decode("utf-8"))

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            if parsed.path in ("/", "/index.html"):
                html = UI_HTML_PATH.read_text(encoding="utf-8").encode("utf-8")
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(html)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(html)
                return
            if parsed.path == "/api/state":
                try:
                    self._send_json(build_dashboard_state(campaign_dir))
                except Exception as exc:
                    self._send_json({"error": str(exc)}, status=500)
                return
            if parsed.path == "/api/health":
                self._send_json({"ok": True, "campaign_dir": str(campaign_dir), "model": dd.REQUIRED_MODEL})
                return
            self._send_json({"error": "Not found"}, status=404)

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            try:
                body = self._read_body_json()
            except Exception as exc:
                self._send_json({"error": f"Invalid JSON: {exc}"}, status=400)
                return

            paths = dd.campaign_paths(campaign_dir)

            if parsed.path == "/api/estimate":
                projects = body.get("projects", [])
                cache_hit = float(body.get("cache_hit_rate", 0.85))
                total_api_usd = 0.0
                total_hours = 0.0
                per_project: Dict[str, Any] = {}
                for p in projects:
                    hrs = max(0.25, float(p.get("hours", 1.0)))
                    fleet = max(1, int(p.get("fleet_size", 4)))
                    est = dd.estimate_neon_budget(hrs, fleet_size=fleet, cache_hit_rate=cache_hit)
                    per_project[p["id"]] = est
                    total_api_usd += est["estimated_api_equivalent_usd"]
                    total_hours += hrs
                asm_est = None
                asm = body.get("assembly_addon") or {}
                if asm.get("enabled"):
                    ahrs = max(0.5, float(asm.get("hours", 2.5)))
                    afleet = max(1, int(asm.get("fleet_size", 2)))
                    asm_est = dd.estimate_neon_budget(ahrs, fleet_size=afleet, cache_hit_rate=cache_hit)
                    total_api_usd += asm_est["estimated_api_equivalent_usd"]
                    total_hours += ahrs
                u5_nom = round(100.0 * total_api_usd / dd.ULTRA_5X_WEEKLY_API_EQ_NOMINAL, 1)
                u5_lo = round(100.0 * total_api_usd / dd.ULTRA_5X_WEEKLY_API_EQ_HIGH, 1)
                u5_hi = round(100.0 * total_api_usd / dd.ULTRA_5X_WEEKLY_API_EQ_LOW, 1)
                u20_nom = round(100.0 * total_api_usd / dd.ULTRA_20X_WEEKLY_API_EQ_NOMINAL, 1)
                u20_lo = round(100.0 * total_api_usd / dd.ULTRA_20X_WEEKLY_API_EQ_HIGH, 1)
                u20_hi = round(100.0 * total_api_usd / dd.ULTRA_20X_WEEKLY_API_EQ_LOW, 1)
                self._send_json({
                    "model": dd.REQUIRED_MODEL,
                    "total_wall_hours": round(total_hours, 2),
                    "estimated_api_equivalent_usd": round(total_api_usd, 2),
                    "ultra_5x_weekly_pct": {"nominal": u5_nom, "range_low": u5_lo, "range_high": u5_hi},
                    "ultra_20x_weekly_pct": {"nominal": u20_nom, "range_low": u20_lo, "range_high": u20_hi},
                    "per_project": per_project,
                    "assembly_addon_estimate": asm_est,
                })
                return

            if parsed.path == "/api/benchmark-scope":
                selected_projects = body.get("selected_projects", [])
                if not selected_projects:
                    self._send_json(
                        {
                            "saved": False,
                            "error": "Select at least one optimization project checkbox before running baselines.",
                            "blocker_id": "projects-grid",
                        },
                        status=400,
                    )
                    return
                scope_record = {
                    "submitted_at": dd.utc_now(),
                    "required_model": dd.REQUIRED_MODEL,
                    "stage": "benchmark_only_no_budget_committed",
                    "preset_id": body.get("preset_id", "custom"),
                    "optimize_everything": bool(body.get("optimize_everything", False)),
                    "selected_projects": selected_projects,
                    "notes": body.get("notes", ""),
                }
                dd.save_json(paths["benchmark_scope"], scope_record)
                init_statuses = {str(p.get("id")): "pending" for p in selected_projects if p.get("id")}
                dd.save_json(paths["baseline_progress"], {
                    "status": "starting",
                    "started_at": dd.utc_now(),
                    "updated_at": dd.utc_now(),
                    "completed": 0,
                    "total": len(selected_projects),
                    "current_project": selected_projects[0].get("id", "") if selected_projects else "",
                    "message": f"Starting untouched baseline benchmarks on {len(selected_projects)} selected project(s)…",
                    "project_statuses": init_statuses,
                })
                (campaign_dir / "benchmark_scope_ready.flag").write_text(dd.utc_now() + "\n", encoding="utf-8")
                self._send_json({"saved": True, "benchmark_scope": scope_record})
                return

            if parsed.path == "/api/selection":
                selected_projects = body.get("selected_projects", [])
                if not selected_projects:
                    self._send_json(
                        {
                            "saved": False,
                            "error": "Select at least one optimization project checkbox before confirming.",
                            "blocker_id": "projects-grid",
                        },
                        status=400,
                    )
                    return
                sel_record = {
                    "submitted_at": dd.utc_now(),
                    "required_model": dd.REQUIRED_MODEL,
                    "preset_id": body.get("preset_id", "custom"),
                    "optimize_everything": bool(body.get("optimize_everything", False)),
                    "selected_projects": selected_projects,
                    "assembly_addon": body.get("assembly_addon", {"enabled": False}),
                    "caps": body.get("caps", {}),
                    "totals": body.get("totals", {}),
                    "selected_goal": body.get("selected_goal"),
                    "notes": body.get("notes", ""),
                }
                dd.save_json(paths["user_selection"], sel_record)
                (campaign_dir / "selection_ready.flag").write_text(dd.utc_now() + "\n", encoding="utf-8")
                self._send_json({"saved": True, "selection": sel_record})
                return

            if parsed.path == "/api/goal":
                goals = dd.load_json(paths["goals"], default=None)
                if not goals:
                    self._send_json({"error": "No baseline goals registered yet (run set-goals after baseline measurement)."}, status=400)
                    return
                choice = str(body.get("choice", "")).strip()
                if choice not in ("modest", "ambitious", "custom"):
                    self._send_json({"error": "choice must be modest, ambitious, or custom"}, status=400)
                    return
                if choice == "custom":
                    if body.get("custom_target") is None:
                        self._send_json({"error": "custom_target required"}, status=400)
                        return
                    delta = dd.compute_goal_delta(float(goals["baseline_value"]), float(body["custom_target"]), goals["direction"])
                    goals["custom"] = {
                        "label": "Custom Goal",
                        **delta,
                        "rationale": str(body.get("notes", "User-specified custom goal.")),
                    }
                goals["selected_goal"] = choice
                goals["selected_at"] = dd.utc_now()
                dd.save_json(paths["goals"], goals)
                (campaign_dir / "goal_selected.flag").write_text(f"{choice}\n", encoding="utf-8")
                self._send_json({"saved": True, "goals": goals})
                return

            if parsed.path == "/api/steer":
                note = str(body.get("note", "")).strip()
                if not note:
                    self._send_json({"error": "Empty steering note"}, status=400)
                    return
                mem_path = paths["memory_md"]
                mem_path.parent.mkdir(parents=True, exist_ok=True)
                existing = mem_path.read_text(encoding="utf-8") if mem_path.exists() else "# MEMORY\n\n## User Steering Notes\n"
                line = f"- [{dd.utc_now()}] {note}\n"
                if "## User Steering Notes" in existing:
                    existing = existing.rstrip() + "\n" + line
                else:
                    existing = existing.rstrip() + "\n\n## User Steering Notes\n" + line
                mem_path.write_text(existing, encoding="utf-8")
                self._send_json({"saved": True, "note": note})
                return

            self._send_json({"error": "Not found"}, status=404)

    return ProjectManagerHandler


def seed_demo_campaign(cdir: Path) -> None:
    """Populate a realistic anonymized demo campaign (Nova Studio) for UI verification."""
    import contextlib, io
    with contextlib.redirect_stdout(io.StringIO()):
        _seed_demo_campaign_inner(cdir)


def _seed_demo_campaign_inner(cdir: Path) -> None:
    repo = cdir.parent / "demo_repo"
    (repo / "src").mkdir(parents=True, exist_ok=True)
    (repo / "src" / "decoder.swift").write_text("// baseline\n", encoding="utf-8")

    items = [
        {
            "id": "video_fps",
            "category": "codebase",
            "title": "4K Video Playback FPS & Pacing",
            "benchmark_metric": "sustained_playback_fps",
            "benchmark_unit": "fps",
            "direction": "maximize",
            "benchmark_summary": "Median FPS & 1% low frame pacing across canonical 4K/60 HDR ProRes & H.265 clips with bit-exact frame hash parity.",
            "researched_mechanisms": [
                "Pre-allocated Metal 3 MTLHeap ring-buffered texture pool",
                "Zero-copy IOSurface CVMetalTextureCache pipeline",
            ],
            "research_refs": ["res_metal_ring_pool"],
            "files_involved": ["src/decoder.swift"],
            "estimated_hours": 2.5,
            "cost_or_resource_driver": "CPU/GPU frame decode & upload loop",
            "may_affect_output_quality": True,
        },
        {
            "id": "open_to_ready",
            "category": "internal-resource",
            "title": "File-Open to Playback-Ready Latency",
            "benchmark_metric": "time_to_first_frame_ms",
            "benchmark_unit": "ms",
            "direction": "minimize",
            "benchmark_summary": "Elapsed ms from file-open trigger to first playable decoded frame on cold and warm cache.",
            "researched_mechanisms": [
                "Range-mapped moov atom prefetch + lazy sample-table indexing",
                "Pre-warmed VideoToolbox VTDecompressionSession pool",
            ],
            "research_refs": ["res_demux_preroll"],
            "files_involved": ["src/decoder.swift"],
            "estimated_hours": 1.5,
            "cost_or_resource_driver": "Demuxer scan & disk I/O + VRAM warmup",
            "may_affect_output_quality": False,
        },
        {
            "id": "cloud_transcription_cost",
            "category": "external-provider",
            "title": "Paid External Transcription & AI Metadata API Spend",
            "benchmark_metric": "api_cost_per_100_clips_usd",
            "benchmark_unit": "USD",
            "direction": "minimize",
            "benchmark_summary": "Total external API billable tokens/audio minutes across 100-clip suite with identical transcript WER parity.",
            "researched_mechanisms": [
                "Content-hash deduplication & VAD silence-trim pre-pass",
                "Batch prompt-cached metadata extraction requests",
            ],
            "research_refs": ["res_api_dedup_cache"],
            "files_involved": ["src/decoder.swift"],
            "estimated_hours": 1.5,
            "cost_or_resource_driver": "External paid API calls & uncached retries",
            "may_affect_output_quality": True,
        },
    ]
    demo_survey = {
        "files_scanned_count": 84,
        "subsystems_mapped": [
            {
                "name": "Decode & Metal Render Loop",
                "paths": ["src/decoder.swift"],
                "stack": "Swift + Metal 3 + VideoToolbox",
                "bottlenecks_found": ["Per-frame texture allocation", "Synchronous moov atom scan"],
            },
            {
                "name": "External AI Transcription Client",
                "paths": ["src/decoder.swift"],
                "stack": "URLSession + Cloud Transcription API",
                "bottlenecks_found": ["Uncached repeated clip uploads"],
            },
        ],
        "dependencies_audited": ["Swift 6", "Metal 3", "VideoToolbox", "AVFoundation"],
        "lenses_covered": ["codebase", "internal-resource", "external-provider"],
        "survey_summary": "Complete 84-file read-only codebase audit covering decode, GPU upload, demuxer startup I/O, and external transcription API calls.",
    }
    demo_findings = [
        {
            "id": "res_metal_ring_pool",
            "topic": "Zero-Copy Metal 3 MTLHeap Ring-Buffered Texture Pooling",
            "category": "codebase",
            "applies_to_items": ["video_fps"],
            "queries_run": [
                "Apple Metal 3 MTLHeap placement textures ring buffer zero copy",
                "CVMetalTextureCache flush cadence 4K60 ProRes playback",
            ],
            "sources": [
                {
                    "title": "Apple Developer Documentation — MTLHeap & Resource Heaps",
                    "url": "https://developer.apple.com/documentation/metal/mtlheap",
                    "kind": "official-docs",
                }
            ],
            "key_techniques": [
                "Pre-allocate private MTLHeap ring buffer for in-flight frames",
                "Bind IOSurface-backed CVPixelBuffer directly via CVMetalTextureCache",
            ],
            "expected_impact": "+35% to +60% sustained playback FPS headroom by eliminating per-frame GPU allocation stalls.",
            "lossless_guarantees": "Exact pixel format preserved; bit-exact SHA-256 frame hashes verified.",
            "pitfalls_and_tradeoffs": "Requires triple-buffered semaphore fencing to prevent GPU read hazards.",
        },
        {
            "id": "res_demux_preroll",
            "topic": "Lazy MP4/MOV Sample-Table Indexing & VideoToolbox Session Warmup",
            "category": "internal-resource",
            "applies_to_items": ["open_to_ready"],
            "queries_run": [
                "MP4 moov atom lazy stbl indexing first keyframe fast open",
                "VTDecompressionSession reuse across clips macOS VideoToolbox",
            ],
            "sources": [
                {
                    "title": "Apple Developer Documentation — VideoToolbox VTDecompressionSession",
                    "url": "https://developer.apple.com/documentation/videotoolbox/vtdecompressionsession",
                    "kind": "official-docs",
                }
            ],
            "key_techniques": [
                "Parse only first GOP keyframe index before opening playback, streaming remaining stbl asynchronously",
                "Reuse warmed VTDecompressionSession across same-codec clips",
            ],
            "expected_impact": "-40% to -60% cold file-open latency.",
            "lossless_guarantees": "Identical decoded first frame and complete frame table once background parse finishes.",
            "pitfalls_and_tradeoffs": "Must handle non-faststart moov atoms at EOF via tail range read.",
        },
        {
            "id": "res_api_dedup_cache",
            "topic": "Content-Hashed Audio Deduplication & Prompt-Cached Metadata Batching",
            "category": "external-provider",
            "applies_to_items": ["cloud_transcription_cost"],
            "queries_run": [
                "audio fingerprint deduplication prompt caching LLM metadata API cost reduction",
            ],
            "sources": [
                {
                    "title": "Google AI Gemini API — Context Caching & Batch Pricing",
                    "url": "https://ai.google.dev/gemini-api/docs/caching",
                    "kind": "official-docs",
                }
            ],
            "key_techniques": [
                "Content-hash local SQLite transcript cache keyed on normalized audio SHA-256",
                "Batch metadata prompts with shared cached system instructions",
            ],
            "expected_impact": "-30% to -55% external API spend on repeated/incremental project imports.",
            "lossless_guarantees": "Identical transcript WER and schema output for unique audio segments.",
            "pitfalls_and_tradeoffs": "Cache invalidation must key on model version and prompt template hash.",
        },
    ]
    dd.main([
        "record-research", "--campaign-dir", str(cdir), "--platform", "macos", "--scope", "entire-app",
        "--codebase-survey", json.dumps(demo_survey),
        "--research-findings", json.dumps(demo_findings),
    ])
    options = [
        {
            "id": "option_a",
            "label": "Option A · Pipeline & Buffering Tuning",
            "scope_summary": "Optimize decode queue, zero-copy texture ring buffer, and demuxer index pre-roll in existing codebase.",
            "includes_items": ["video_fps", "open_to_ready"],
            "estimated_hours": 2.0,
            "fleet_size": 4,
        },
        {
            "id": "option_b",
            "label": "Option B · Option A + Native Rust/SIMD Kernel Rewrite",
            "scope_summary": "Everything in Option A plus rewriting hot frame-pacing & planar conversion paths natively.",
            "includes_items": ["video_fps", "open_to_ready"],
            "extends_option": "option_a",
            "estimated_hours": 4.5,
            "fleet_size": 4,
        },
        {
            "id": "option_all",
            "label": "Option C · Optimize Everything",
            "scope_summary": "Full-app optimization across playback FPS, open-to-ready latency, and external paid API spend.",
            "includes_items": ["video_fps", "open_to_ready", "cloud_transcription_cost"],
            "extends_option": "option_b",
            "estimated_hours": 6.0,
            "fleet_size": 4,
        },
    ]

    asm_addon = {
        "eligible_functions": ["_yuv420p10_to_bgra10_arm64", "_mp4_crc32_checksum_loop"],
        "extra_hours": 2.5,
        "fleet_size": 2,
        "backend": "Lean 4 Arm64 Kernel-Checked Observational Equivalence + macOS Build-Time .s Linking",
        "summary": "Rewrite 2 profiled pure-CPU Arm64 loops beyond clang -O3 with kernel-proved bit-exact equivalence (100% lossless, preserves codesign/PAC/BTI).",
    }
    dd.main(["record-discovery", "--campaign-dir", str(cdir), "--platform", "macos",
             "--items", json.dumps(items), "--options", json.dumps(options),
             "--assembly-addon", json.dumps(asm_addon)])
    py_bin = sys.executable
    dd.main([
        "init", "--campaign-dir", str(cdir), "--project-name", "Nova Studio (Demo)",
        "--platform", "macos",
        "--repo-root", str(repo), "--metric-name", "sustained_playback_fps",
        "--true-eval-cmd", "bench/fps.sh", "--correctness-cmd", f'"{py_bin}" -c "print(\'unit ok\')"',
        "--surrounding-check-cmd", f'"{py_bin}" -c "print(\'features ok\')"', "--ui-check-cmd", f'"{py_bin}" -c "print(\'ui parity ok\')"',
        "--quality-check-cmd", f'"{py_bin}" -c "print(\'lossless frame hash ok\')"', "--has-ui", "--allowlist", "src/",
        "--domain-profile", "desktop-app", "--budget-hours", "4.0", "--max-hours", "6.0", "--force",
    ])
    dd.main([
        "record-baseline", "--campaign-dir", str(cdir), "--baseline-snapshot-hash", "base0001",
        "--surrounding-features", json.dumps([{"id": "feat_export", "name": "ProRes Export", "verified_on_baseline": True}]),
        "--ui-checks", json.dumps([{"id": "ui_timeline", "view": "Timeline Editor", "viewport": "1440x900", "verified_on_baseline": True}]),
        "--quality-checks", json.dumps([{"id": "qual_frames", "output_artifact": "4k_frames_sha256", "tolerance": "exact", "verified_on_baseline": True}]),
    ])
    for sc in ("41.2", "41.4"):
        dd.main(["record-eval", "--campaign-dir", str(cdir), "--target-id", "baseline", "--snapshot-hash", "base0001",
                 "--score", sc, "--func-verified", "--ui-verified", "--quality-verified", "--seconds", "45"])
    demo_forecasts = [
        {
            "id": "video_fps",
            "title": "4K Video Playback FPS & Pacing",
            "baseline_display": "41.3 fps median",
            "modest_display": "58.0 fps (+40.4%)",
            "ambitious_display": "76.0 fps (+84.0%)",
            "expected_gain_summary": "High ROI: eliminating CPU pixel-buffer copies and adding a 4-slot IOSurface Metal texture ring removes 11 ms/frame blit stalls losslessly.",
            "roi_verdict": "high",
            "recommended_action": "Include (1.5h–4.5h)",
            "modest_hours": 1.5,
            "ambitious_hours": 4.5,
            "fleet_size": 4,
        },
        {
            "id": "open_to_ready",
            "title": "File-Open to Playback-Ready Latency",
            "baseline_display": "182 ms cold / 42 ms warm",
            "modest_display": "120 ms cold (-34%)",
            "ambitious_display": "75 ms cold (-59%)",
            "expected_gain_summary": "Medium ROI: parallelizing moov/stbl parse with early VideoToolbox warm-up cuts cold start cleanly.",
            "roi_verdict": "medium",
            "recommended_action": "Include (1.5h)",
            "modest_hours": 1.0,
            "ambitious_hours": 2.0,
            "fleet_size": 3,
        },
    ]
    dd.main([
        "set-goals", "--campaign-dir", str(cdir), "--metric-name", "sustained_playback_fps",
        "--unit", "fps", "--direction", "maximize", "--baseline-value", "41.3",
        "--modest-target", "58.0", "--modest-hours", "1.5",
        "--modest-rationale", "Eliminate per-frame CPU blit copies and tune decode lookahead queue without changing render pipeline architecture.",
        "--ambitious-target", "76.0", "--ambitious-hours", "4.5",
        "--ambitious-rationale", "Zero-copy IOSurface Metal texture ring buffer, lock-free multi-frame decode prefetch, and SIMD planar swizzle kernel under bit-exact 10-bit HDR parity.",
        "--project-forecasts", json.dumps(demo_forecasts),
    ])
    dd.main(["select-goal", "--campaign-dir", str(cdir), "--choice", "ambitious"])
    dd.main(["register-yardstick", "--campaign-dir", str(cdir), "--yardstick-id", "y_decode", "--target-id", "video_fps",
             "--worker-id", "w1", "--kind", "profiling-harness", "--w-t", "0.68", "--yardstick-sec", "14", "--true-eval-sec", "480",
             "--includes-regression-smoke", "--includes-quality-guard"])
    dd.main(["record-eval", "--campaign-dir", str(cdir), "--target-id", "video_fps", "--yardstick-id", "y_decode",
             "--snapshot-hash", "snap_ui_reg", "--score", "74.5", "--func-verified", "--quality-verified", "--ui-failed",
             "--ui-failures", json.dumps(["ui_timeline: playhead scrubber jitter on resize"]), "--seconds", "480"])
    (repo / "src" / "decoder.swift").write_text("// zero-copy IOSurface Metal ring buffer\n", encoding="utf-8")
    snap_win_1, _ = dd.hash_allowlisted_files(repo, ["src/"])
    dd.main(["verify-iteration", "--campaign-dir", str(cdir), "--snapshot-hash", snap_win_1, "--worktree", str(repo)])
    for sc in ("72.8", "73.1"):
        dd.main(["record-eval", "--campaign-dir", str(cdir), "--target-id", "video_fps", "--yardstick-id", "y_decode",
                 "--snapshot-hash", snap_win_1, "--parent-snapshot", "snap_ui_reg", "--repair-root-snapshot", "snap_ui_reg",
                 "--repair-attempt", "1", "--score", sc, "--func-verified", "--ui-verified", "--quality-verified", "--seconds", "480"])
    dd.main([
        "document-win", "--campaign-dir", str(cdir), "--snapshot-hash", snap_win_1, "--target-id", "video_fps",
        "--title", "Zero-Copy Metal Texture Ring Buffer + Async Prefetch Queue",
        "--what-changed", "Replaced per-frame CPU pixel buffer copies with a 4-slot IOSurface-backed Metal texture ring and lock-free decode lookahead.",
        "--why-it-worked", "Eliminated 11.4 ms/frame main-thread blit stalls while preserving bit-identical 10-bit HDR pixel output; fixed timeline scrubber sync in repair attempt 1.",
        "--before-value", "41.3", "--after-value", "73.0", "--unit", "fps",
        "--files-changed", "src/decoder.swift", "src/metal_ring.swift", "--repaired-regression",
    ])


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Visual Project Manager for Builder Suite Optimizer")
    parser.add_argument("--campaign-dir", default=".duodiscover", help="Path to .duodiscover campaign directory")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=0, help="Port to bind (0 = auto-select ephemeral port)")
    parser.add_argument("--demo", action="store_true", help="Launch with a temporary seeded Nova Studio demo campaign")
    parser.add_argument("--dump-state", action="store_true", help="Print build_dashboard_state JSON to stdout and exit (used by MCP App server)")
    parser.add_argument("--seed-demo-to", default="", help="Seed an anonymized demo campaign into this directory and exit")
    args = parser.parse_args(argv)

    if args.seed_demo_to:
        target = Path(args.seed_demo_to).resolve()
        target.mkdir(parents=True, exist_ok=True)
        seed_demo_campaign(target)
        print(json.dumps(build_dashboard_state(target)))
        return 0

    if args.dump_state:
        cdir = Path(args.campaign_dir).resolve()
        cdir.mkdir(parents=True, exist_ok=True)
        print(json.dumps(build_dashboard_state(cdir)))
        return 0

    tmp_ctx = None
    if args.demo:
        tmp_ctx = tempfile.TemporaryDirectory(prefix="dd_pm_demo_")
        cdir = Path(tmp_ctx.name) / ".duodiscover"
        seed_demo_campaign(cdir)
    else:
        cdir = Path(args.campaign_dir).resolve()
        cdir.mkdir(parents=True, exist_ok=True)

    server = ThreadingHTTPServer((args.host, args.port), make_handler(cdir))
    bound_port = server.server_address[1]
    url = f"http://{args.host}:{bound_port}"
    (cdir / "pm_url.txt").write_text(url + "\n", encoding="utf-8")

    print(json.dumps({
        "status": "listening",
        "url": url,
        "port": bound_port,
        "pid": os.getpid(),
        "campaign_dir": str(cdir),
        "model": dd.REQUIRED_MODEL,
    }), flush=True)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        if tmp_ctx is not None:
            tmp_ctx.cleanup()
    return 0


if __name__ == "__main__":
    sys.exit(main())

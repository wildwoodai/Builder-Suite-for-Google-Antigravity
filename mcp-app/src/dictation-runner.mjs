/**
 * dictation-runner.mjs — Local Native Voice Dictation Controller for Builder Suite
 *
 * Powers one-click voice dictation inside the sandboxed Antigravity MCP App webview
 * without requiring browser iframe microphone permissions or external API keys:
 *  - macOS: Compiles & caches `engines/dictation/macos-dictate.swift` (Apple Speech + AVAudioEngine)
 *           once into `${dataDir}/bin/` and streams live partial/final transcripts + mic level.
 *  - Non-macOS: Reports clean `fallback: "web-speech"` so the client seamlessly uses browser
 *               SpeechRecognition / webkitSpeechRecognition where supported.
 *
 * Lifecycle guarantees:
 *  - Strictly 1 active dictation process at a time (starting a new one stops any previous session).
 *  - Hard 3-minute safety timeout + synchronous exit/SIGINT/SIGTERM/SIGHUP cleanup so microphone
 *    capture processes are never orphaned.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync, spawn } from "node:child_process";

const MAX_SESSION_MS = 3 * 60 * 1000;
const activeChildren = new Set();
let cleanupRegistered = false;

function killChildSync(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  try {
    child.kill("SIGTERM");
  } catch {
    // ignore
  }
  try {
    if (child.pid) process.kill(child.pid, "SIGKILL");
  } catch {
    // ignore
  }
}

function ensureProcessCleanup() {
  if (cleanupRegistered) return;
  cleanupRegistered = true;
  const cleanup = () => {
    for (const child of Array.from(activeChildren)) {
      killChildSync(child);
      activeChildren.delete(child);
    }
  };
  process.on("exit", cleanup);
  process.on("SIGINT", () => {
    cleanup();
    process.exit(130);
  });
  process.on("SIGTERM", () => {
    cleanup();
    process.exit(143);
  });
  process.on("SIGHUP", () => {
    cleanup();
    process.exit(129);
  });
}

export class DictationManager {
  constructor({ pluginRoot, dataDir }) {
    this.pluginRoot = pluginRoot;
    this.dataDir = dataDir;
    this.swiftSource = path.join(pluginRoot, "engines", "dictation", "macos-dictate.swift");
    this.binDir = path.join(dataDir, "bin");
    this.compiledBin = null;
    this.session = null;
    ensureProcessCleanup();
  }

  _ensureMacBinary() {
    if (process.platform !== "darwin") {
      return { ok: false, fallback: "web-speech", reason: "Native Apple Speech dictation is macOS-only." };
    }
    if (!fs.existsSync(this.swiftSource)) {
      return { ok: false, fallback: "web-speech", reason: "macOS dictation helper source not found." };
    }
    const srcText = fs.readFileSync(this.swiftSource, "utf8");
    const hash = crypto.createHash("sha256").update(srcText).digest("hex").slice(0, 12);
    const outBin = path.join(this.binDir, `bs-dictate-${hash}`);
    if (fs.existsSync(outBin)) {
      this.compiledBin = outBin;
      return { ok: true, bin: outBin };
    }
    fs.mkdirSync(this.binDir, { recursive: true, mode: 0o700 });
    // Prune older cached versions
    try {
      for (const f of fs.readdirSync(this.binDir)) {
        if (f.startsWith("bs-dictate-") && path.join(this.binDir, f) !== outBin) {
          fs.rmSync(path.join(this.binDir, f), { force: true });
        }
      }
    } catch {
      // ignore cleanup errors
    }
    const tmpBin = `${outBin}.${process.pid}.tmp`;
    try {
      execFileSync(
        "/usr/bin/swiftc",
        ["-O", "-framework", "AVFoundation", "-framework", "Speech", this.swiftSource, "-o", tmpBin],
        { encoding: "utf8", timeout: 45_000, stdio: ["ignore", "pipe", "pipe"] }
      );
      fs.chmodSync(tmpBin, 0o700);
      fs.renameSync(tmpBin, outBin);
      this.compiledBin = outBin;
      return { ok: true, bin: outBin };
    } catch (err) {
      try {
        fs.rmSync(tmpBin, { force: true });
      } catch {
        // ignore
      }
      return {
        ok: false,
        fallback: "web-speech",
        reason: `Could not compile macOS dictation helper (${err?.stderr?.trim() || err?.message || "swiftc unavailable"}).`,
      };
    }
  }

  probe() {
    if (process.platform !== "darwin") {
      return {
        nativeSupported: false,
        platform: process.platform,
        fallback: "web-speech",
      };
    }
    const built = this._ensureMacBinary();
    if (!built.ok) {
      return {
        nativeSupported: false,
        platform: "darwin",
        fallback: "web-speech",
        reason: built.reason,
      };
    }
    try {
      const raw = execFileSync(built.bin, ["--check"], { encoding: "utf8", timeout: 5000 }).trim();
      const info = raw ? JSON.parse(raw.split("\n").pop()) : {};
      return {
        nativeSupported: Boolean(info.ok),
        available: Boolean(info.available),
        supportsOnDevice: Boolean(info.supportsOnDevice),
        locale: info.locale || "en-US",
        platform: "darwin",
      };
    } catch (err) {
      return {
        nativeSupported: false,
        platform: "darwin",
        fallback: "web-speech",
        reason: err?.message || "Dictation probe failed.",
      };
    }
  }

  async start({ fieldId = "", locale = "" } = {}) {
    if (this.session) {
      await this.stop(this.session.id);
    }
    const built = this._ensureMacBinary();
    if (!built.ok) {
      return {
        ok: false,
        fallback: "web-speech",
        code: "FALLBACK_WEB_SPEECH",
        message: built.reason || "Use browser voice dictation or macOS Dictation (press Fn twice).",
      };
    }

    const sessionId = `dict-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
    const args = [];
    if (locale && /^[A-Za-z0-9_-]{2,20}$/.test(locale)) {
      args.push("--locale", locale);
    }

    const child = spawn(built.bin, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env },
    });
    activeChildren.add(child);

    const state = {
      id: sessionId,
      fieldId: String(fieldId || ""),
      child,
      active: true,
      ready: false,
      onDevice: false,
      text: "",
      finalText: "",
      rms: 0,
      errorCode: "",
      errorMessage: "",
      startedAt: Date.now(),
      endedAt: null,
      stdoutBuf: "",
      stderrText: "",
      timeoutHandle: null,
    };
    this.session = state;

    const finalizeClose = () => {
      activeChildren.delete(child);
      if (state.timeoutHandle) {
        clearTimeout(state.timeoutHandle);
        state.timeoutHandle = null;
      }
      state.active = false;
      state.endedAt = state.endedAt || Date.now();
      if (!state.finalText && state.text) state.finalText = state.text;
    };

    state.timeoutHandle = setTimeout(() => {
      if (state.active) {
        try {
          child.stdin?.write("stop\n");
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
      }
    }, MAX_SESSION_MS);

    child.on("error", (err) => {
      state.errorCode = "SPAWN_ERROR";
      state.errorMessage = err?.message || "Failed to launch macOS dictation helper.";
      finalizeClose();
    });

    child.stdout.on("data", (chunk) => {
      state.stdoutBuf += chunk.toString("utf8");
      const lines = state.stdoutBuf.split("\n");
      state.stdoutBuf = lines.pop() || "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const ev = JSON.parse(trimmed);
          if (ev.type === "ready") {
            state.ready = true;
            state.onDevice = Boolean(ev.onDevice);
          } else if (ev.type === "partial") {
            state.text = String(ev.text || "");
          } else if (ev.type === "final") {
            state.text = String(ev.text || state.text || "");
            state.finalText = state.text;
          } else if (ev.type === "level") {
            const n = Number(ev.rms);
            if (Number.isFinite(n)) state.rms = Math.max(0, Math.min(1, n));
          } else if (ev.type === "error") {
            state.errorCode = String(ev.code || "DICTATION_ERROR");
            state.errorMessage = String(ev.message || "Voice dictation error.");
          }
        } catch {
          // ignore malformed partial line
        }
      }
    });

    child.stderr.on("data", (chunk) => {
      state.stderrText = (state.stderrText + chunk.toString("utf8")).slice(-1200);
    });

    child.on("close", () => {
      if (!state.ready && !state.errorMessage && state.stderrText.trim()) {
        state.errorCode = "HELPER_EXITED";
        state.errorMessage = state.stderrText.trim().slice(0, 260);
      }
      finalizeClose();
    });

    // Wait briefly (up to 1.8s) for ready or immediate permission error so UI gives instant honest feedback
    const waitStart = Date.now();
    while (state.active && !state.ready && !state.errorMessage && Date.now() - waitStart < 1800) {
      await new Promise((r) => setTimeout(r, 75));
    }

    if (state.errorMessage) {
      return {
        ok: false,
        sessionId,
        code: state.errorCode || "DICTATION_ERROR",
        message: state.errorMessage,
        fallback: "web-speech",
      };
    }

    return {
      ok: true,
      sessionId,
      mode: "native-macos",
      ready: state.ready,
      onDevice: state.onDevice,
      active: state.active,
      text: state.text,
      rms: state.rms,
    };
  }

  poll(sessionId) {
    const s = this.session;
    if (!s || (sessionId && s.id !== sessionId)) {
      return {
        ok: true,
        active: false,
        text: "",
        finalText: "",
        rms: 0,
      };
    }
    return {
      ok: !s.errorMessage,
      sessionId: s.id,
      active: s.active,
      ready: s.ready,
      onDevice: s.onDevice,
      text: s.text,
      finalText: s.finalText || s.text,
      rms: s.active ? s.rms : 0,
      elapsedSec: Math.max(0, Math.floor((Date.now() - s.startedAt) / 1000)),
      errorCode: s.errorCode || undefined,
      errorMessage: s.errorMessage || undefined,
    };
  }

  async stop(sessionId) {
    const s = this.session;
    if (!s || (sessionId && s.id !== sessionId)) {
      return { ok: true, active: false, text: "", finalText: "" };
    }
    if (s.active && s.child) {
      try {
        s.child.stdin?.write("stop\n");
        s.child.stdin?.end();
      } catch {
        // ignore
      }
      try {
        s.child.kill("SIGTERM");
      } catch {
        // ignore
      }
      const waitEnd = Date.now() + 950;
      while (s.active && Date.now() < waitEnd) {
        await new Promise((r) => setTimeout(r, 50));
      }
      if (s.active) {
        killChildSync(s.child);
        s.active = false;
      }
    }
    const finalText = (s.finalText || s.text || "").trim();
    const result = {
      ok: !s.errorMessage || Boolean(finalText),
      sessionId: s.id,
      active: false,
      text: finalText,
      finalText,
      errorCode: s.errorCode || undefined,
      errorMessage: s.errorMessage || undefined,
    };
    if (this.session === s) this.session = null;
    return result;
  }
}

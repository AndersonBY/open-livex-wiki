#!/usr/bin/env node
/**
 * Reproducible zero-dependency media generator (`node scripts/generate-media.mjs`).
 *
 * Deterministically builds:
 * 1. `docs/media/graph-organic@2x.webp` & `docs/media/graph-hierarchy@2x.webp` (2400x1350 Retina)
 * 2. `docs/media/olw-demo-en.mp4` & `docs/media/olw-demo-zh.mp4` (1920x1080 @ 60fps, 960 frames)
 * 3. `docs/media/olw-demo-en.webp` & `docs/media/olw-demo-zh.webp` (960x540 @ 20fps looping WebP)
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const mediaDir = path.join(repoRoot, "docs", "media");
const stageHtmlPath = path.join(__dirname, "motion-stage.html");

function resolveBinary(envKey, candidates, fallbackCmd) {
  const fromEnv = process.env[envKey];
  if (fromEnv && fs.existsSync(fromEnv)) {
    return fromEnv;
  }
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return fallbackCmd;
}

const FFMPEG_BIN = resolveBinary(
  "FFMPEG_PATH",
  ["E:/programs/ffmpeg-2025-06-23-git-e6298e0759-full_build/bin/ffmpeg.exe"],
  "ffmpeg",
);

const CHROME_BIN = resolveBinary(
  "CHROME_PATH",
  [
    path.join(
      os.homedir(),
      "AppData",
      "Local",
      "ms-playwright",
      "chromium-1255",
      "chrome-win64",
      "chrome.exe",
    ),
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
  ],
  "google-chrome",
);

class CdpSession {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", (err) => reject(err));
    });
    this.ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(JSON.stringify(msg.error)));
        } else {
          entry.resolve(msg.result);
        }
      }
    });
  }

  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.ws.close();
  }
}

async function launchChrome() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "olw-media-cdp-"));
  const proc = spawn(
    CHROME_BIN,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--hide-scrollbars",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );

  const wsBrowserUrl = await new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(() => reject(new Error(`Chrome launch timed out: ${stderr}`)), 15_000);
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\r\n]+)/);
      if (match?.[1]) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}): ${stderr}`));
    });
  });

  const httpBase = wsBrowserUrl
    .replace(/^ws:\/\//, "http://")
    .replace(/\/devtools\/browser\/.*$/, "");
  const listRes = await fetch(`${httpBase}/json/list`);
  const targets = await listRes.json();
  const pageTarget = targets.find((t) => t.type === "page");
  assert.ok(pageTarget, "Expected an active page target in headless Chrome");

  const session = new CdpSession(pageTarget.webSocketDebuggerUrl);
  await session.send("Page.enable");
  await session.send("Runtime.enable");

  return {
    session,
    cleanup: async () => {
      try {
        await session.send("Browser.close");
      } catch {
        // Fallback to process kill below
      }
      try {
        session.close();
      } catch {
        // Ignore close errors during teardown
      }
      if (proc.exitCode === null) {
        proc.kill();
        await new Promise((resolve) => {
          const t = setTimeout(resolve, 1500);
          proc.once("exit", () => {
            clearTimeout(t);
            resolve();
          });
        });
      }
      await delay(300);
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
      } catch {
        // Windows Crashpad handle may linger briefly in OS temp
      }
    },
  };
}

async function captureViewportPng(session, outPath) {
  const shot = await session.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  fs.writeFileSync(outPath, Buffer.from(shot.data, "base64"));
}

function encodeStaticWebp(inPng, outWebp, quality = 88) {
  execFileSync(
    FFMPEG_BIN,
    [
      "-y",
      "-i",
      inPng,
      "-c:v",
      "libwebp",
      "-lossless",
      "0",
      "-quality",
      String(quality),
      "-compression_level",
      "6",
      outWebp,
    ],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );
}

function startFrameReceiver(framesBaseDir) {
  const stageHtmlRaw = fs.readFileSync(stageHtmlPath, "utf8");
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/stage") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(stageHtmlRaw);
      return;
    }
    if (req.method === "POST" && url.pathname === "/frame") {
      const lang = url.searchParams.get("lang") || "en";
      const name = url.searchParams.get("name") || "0000.png";
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const outFile = path.join(framesBaseDir, lang, name);
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(outFile, Buffer.concat(chunks));
        res.writeHead(200);
        res.end("ok");
      });
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

async function renderFrameBatch(session, frames, lang) {
  const res = await session.send("Runtime.evaluate", {
    expression: `(async () => {
      const canvas = document.getElementById('stage');
      const frameList = ${JSON.stringify(frames)};
      for (const item of frameList) {
        window.renderFrame({ frame: item.frame, fps: 60, lang: ${JSON.stringify(lang)} });
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
        const resp = await fetch('/frame?lang=' + encodeURIComponent(${JSON.stringify(lang)}) + '&name=' + encodeURIComponent(item.name), {
          method: 'POST',
          body: blob
        });
        if (!resp.ok) throw new Error('Failed frame upload: ' + item.name);
      }
      return frameList.length;
    })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (res.exceptionDetails) {
    throw new Error(`Browser frame render failed: ${JSON.stringify(res.exceptionDetails)}`);
  }
}

async function captureProductScreenshots(session, tmpWorkDir) {
  const cliModuleUrl = pathToFileURL(path.join(repoRoot, "packages", "cli", "dist", "index.js"));
  const { startGraphServer } = await import(cliModuleUrl.href);

  const graphServer = await startGraphServer({
    wikiDir: path.join(repoRoot, "examples", "demo-wiki"),
    port: 0,
    host: "127.0.0.1",
  });

  try {
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: 1200,
      height: 675,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await session.send("Page.navigate", { url: graphServer.url });

    for (let i = 0; i < 40; i++) {
      const check = await session.send("Runtime.evaluate", {
        expression:
          'Boolean(document.querySelector(\'[data-testid="layout-organic"]\') && document.querySelector("canvas"))',
        returnByValue: true,
      });
      if (check.result?.value === true) break;
      await delay(150);
    }
    await delay(900);

    const organicPng = path.join(tmpWorkDir, "graph-organic@2x.png");
    await captureViewportPng(session, organicPng);
    encodeStaticWebp(organicPng, path.join(mediaDir, "graph-organic@2x.webp"), 88);

    await session.send("Runtime.evaluate", {
      expression: "document.querySelector('[data-testid=\"layout-hierarchy\"]')?.click()",
    });
    await delay(500);

    await session.send("Runtime.evaluate", {
      expression: `(() => {
        const input = document.querySelector('[data-testid="graph-search-input"]');
        if (!input) return;
        input.focus();
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'daily-check-in');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('focus', { bubbles: true }));
      })()`,
    });
    await delay(250);

    await session.send("Runtime.evaluate", {
      expression:
        'document.querySelector(\'[data-testid="graph-search-input"]\')?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))',
    });
    await delay(350);

    await session.send("Runtime.evaluate", {
      expression: "document.querySelector('button[aria-label=\"清空搜索\"]')?.click()",
    });
    await delay(250);

    await session.send("Runtime.evaluate", {
      expression: `(() => {
        document.querySelector('button[aria-label="适配画布"]')?.click();
        if (document.activeElement && typeof document.activeElement.blur === 'function') {
          document.activeElement.blur();
        }
      })()`,
    });
    await delay(550);

    const hierarchyPng = path.join(tmpWorkDir, "graph-hierarchy@2x.png");
    await captureViewportPng(session, hierarchyPng);
    encodeStaticWebp(hierarchyPng, path.join(mediaDir, "graph-hierarchy@2x.webp"), 88);
  } finally {
    await graphServer.close();
  }
}

async function renderAndEncodeMotionGraphics(session, tmpWorkDir) {
  const receiver = await startFrameReceiver(tmpWorkDir);
  try {
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: 1920,
      height: 1080,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await session.send("Page.navigate", { url: `${receiver.url}/stage` });

    for (let i = 0; i < 40; i++) {
      const ready = await session.send("Runtime.evaluate", {
        expression: "Boolean(window.__OLW_READY__)",
        returnByValue: true,
      });
      if (ready.result?.value === true) break;
      await delay(100);
    }

    const allFrames = Array.from({ length: 960 }, (_, f) => ({
      frame: f,
      name: `${String(f).padStart(4, "0")}.png`,
    }));

    for (const lang of ["en", "zh"]) {
      for (let offset = 0; offset < 960; offset += 120) {
        await renderFrameBatch(session, allFrames.slice(offset, offset + 120), lang);
      }

      const f0 = fs.readFileSync(path.join(tmpWorkDir, lang, "0000.png"));
      const f959 = fs.readFileSync(path.join(tmpWorkDir, lang, "0959.png"));
      assert.equal(Buffer.compare(f0, f959), 0, `Seamless loop check failed for ${lang}`);

      const inPattern = path.join(tmpWorkDir, lang, "%04d.png");
      const outMp4 = path.join(mediaDir, `olw-demo-${lang}.mp4`);
      const outWebp = path.join(mediaDir, `olw-demo-${lang}.webp`);

      execFileSync(
        FFMPEG_BIN,
        [
          "-y",
          "-framerate",
          "60",
          "-start_number",
          "0",
          "-i",
          inPattern,
          "-frames:v",
          "960",
          "-vf",
          "scale=in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p",
          "-c:v",
          "libx264",
          "-preset",
          "slow",
          "-crf",
          "17",
          "-profile:v",
          "high",
          "-g",
          "120",
          "-color_range",
          "tv",
          "-colorspace",
          "bt709",
          "-color_trc",
          "bt709",
          "-color_primaries",
          "bt709",
          "-movflags",
          "+faststart",
          "-an",
          outMp4,
        ],
        { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
      );

      execFileSync(
        FFMPEG_BIN,
        [
          "-y",
          "-framerate",
          "60",
          "-start_number",
          "0",
          "-i",
          inPattern,
          "-vf",
          "fps=20:start_time=0,scale=960:540:flags=lanczos,format=yuv420p",
          "-frames:v",
          "320",
          "-c:v",
          "libwebp_anim",
          "-lossless",
          "0",
          "-quality",
          "78",
          "-compression_level",
          "6",
          "-loop",
          "0",
          "-an",
          outWebp,
        ],
        { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
      );
    }
  } finally {
    await receiver.close();
  }
}

async function main() {
  fs.mkdirSync(mediaDir, { recursive: true });
  const tmpWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), "olw-generate-media-"));
  const { session, cleanup } = await launchChrome();

  try {
    console.log("[media] Capturing 2x Retina Graph UI screenshots...");
    await captureProductScreenshots(session, tmpWorkDir);
    console.log("[media] Rendering & encoding 16s 60fps EN/ZH motion graphics...");
    await renderAndEncodeMotionGraphics(session, tmpWorkDir);
    console.log("[media] All visual & motion assets generated in docs/media/.");
  } finally {
    try {
      await cleanup();
    } finally {
      fs.rmSync(tmpWorkDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    }
  }
}

main().catch((err) => {
  console.error("[media] FAILED:", err);
  process.exit(1);
});

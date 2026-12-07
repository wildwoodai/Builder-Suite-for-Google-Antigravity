import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const DIST_DIR = path.join(ROOT, "dist");

fs.mkdirSync(DIST_DIR, { recursive: true });

// 1. Build single-file self-contained MCP App HTML (CSP-safe: zero external scripts/styles)
const css = fs.readFileSync(path.join(__dirname, "app.css"), "utf8");

const uiResult = await esbuild.build({
  entryPoints: [path.join(__dirname, "client.ts")],
  bundle: true,
  minify: true,
  format: "iife",
  target: ["es2022"],
  write: false,
});

const uiJs = uiResult.outputFiles[0].text;
const safeCss = css.replaceAll("</style", "<\\/style");
const safeJs = uiJs.replaceAll("</script", "<\\/script");

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Builder Suite for Google Antigravity</title>
  <style>${safeCss}</style>
</head>
<body>
  <div id="app"></div>
  <script>${safeJs}</script>
</body>
</html>
`;

const htmlOut = path.join(DIST_DIR, "app.html");
fs.writeFileSync(htmlOut, html, "utf8");
const htmlKb = (Buffer.byteLength(html, "utf8") / 1024).toFixed(1);
console.log(`Built single-file MCP App UI:     ${htmlOut} (${htmlKb} KB)`);

// 2. Build self-contained Node MCP Server bundle (zero runtime npm install required after plugin install!)
const serverOut = path.join(DIST_DIR, "server.mjs");
await esbuild.build({
  entryPoints: [path.join(__dirname, "server.mjs")],
  bundle: true,
  minify: false,
  platform: "node",
  format: "esm",
  target: ["node18"],
  outfile: serverOut,
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
});

const srvKb = (fs.statSync(serverOut).size / 1024).toFixed(1);
console.log(`Built standalone MCP App Server:  ${serverOut} (${srvKb} KB)`);

#!/usr/bin/env node
/**
 * 本地静态服务
 *   node src/serve.mjs                     开发模式：web/ + data/
 *   node src/serve.mjs --root dist         预览生产构建产物（与 Cloudflare/Pages 上的目录结构一致）
 *   node src/serve.mjs --port 8787
 *   node src/serve.mjs --host 0.0.0.0      显式暴露到局域网（默认**只绑本机**，见下）
 *
 * 🛑 2026-10-03（转本地运行）：**默认只监听 127.0.0.1**。
 *   原来 `server.listen(PORT)` 不带 host → Node 会绑到所有网卡（0.0.0.0）→
 *   同一个 WiFi 下的任何设备（室友/访客/被蹭的网）都能直接看这份看板。
 *   既然整个项目现在就是"不公开"，这里必须跟着收口；要给手机看再显式加 `--host 0.0.0.0`。
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { loadConfig, parseArgs, ROOT, dataPath, log } from "./lib/util.mjs";

const args = parseArgs();
const cfg = loadConfig();
const PORT = Number(args.port) || 8787;
const HOST = String(args.host || "127.0.0.1");
// --root 时整个目录按原样静态托管（模拟线上）
const PREVIEW_ROOT = args.root ? path.resolve(ROOT, String(args.root)) : null;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

/** 解析出「文件路径 + 该路径所属的根目录」用于越权校验 */
function resolve(url) {
  if (PREVIEW_ROOT) {
    return { file: path.join(PREVIEW_ROOT, url.replace(/^\/+/, "")), root: PREVIEW_ROOT };
  }
  if (url.startsWith("/data/")) {
    const root = dataPath(cfg);
    return { file: path.join(root, url.slice("/data/".length)), root };
  }
  return { file: path.join(ROOT, "web", url.replace(/^\/+/, "")), root: path.join(ROOT, "web") };
}

const server = http.createServer((req, res) => {
  let url = decodeURIComponent((req.url || "/").split("?")[0]);
  if (url.endsWith("/")) url += "index.html";
  if (url === "/index.html" || url === "/") url = "/index.html";

  const { file, root } = resolve(url);

  if (!path.resolve(file).startsWith(path.resolve(root))) {
    res.writeHead(403).end("forbidden");
    return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("404 " + url);
      return;
    }
    res.writeHead(200, {
      "content-type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(buf);
  });
});

let lastSpawnAt = 0;
function checkAndSpawnCollectIfStale(reason = "timer") {
  if (PREVIEW_ROOT) return;
  if (Date.now() - lastSpawnAt < 10 * 60 * 1000) return;
  try {
    const lockFile = path.join( dataPath(cfg), ".collect.lock");
    if (fs.existsSync(lockFile)) {
      const lk = JSON.parse(fs.readFileSync(lockFile, "utf8"));
      if (lk && lk.startedAt && Date.now() - lk.startedAt < 25 * 60 * 1000) return;
    }
    const trendsFile = path.join(dataPath(cfg), "trends.json");
    const st = fs.existsSync(trendsFile) ? fs.statSync(trendsFile) : null;
    const ageMins = st ? (Date.now() - st.mtimeMs) / 60000 : 999;
    if (ageMins >= 65) {
      lastSpawnAt = Date.now();
      log("info", `检测到数据距今已 ${Math.round(ageMins)} 分钟（${reason}）→ 自动在后台触发增量补采 (logs/collect.log)`);
      const child = spawn(process.execPath, [path.join(ROOT, "src", "run-logged.mjs"), "collect", path.join(ROOT, "src", "collect.mjs")], {
        cwd: ROOT,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.unref();
    }
  } catch {}
}

server.listen(PORT, HOST, () => {
  setTimeout(() => checkAndSpawnCollectIfStale("开机/启动看板自检"), 3000);
  setInterval(() => checkAndSpawnCollectIfStale("看板守护巡检"), 5 * 60 * 1000);
  log("ok", `看板已启动 → http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}/`);
  log("dim", `监听 ${HOST}${HOST === "0.0.0.0" ? "（⚠️ 已暴露到局域网）" : "（仅本机）"}` +
    (PREVIEW_ROOT ? ` · 托管目录（生产预览） ${PREVIEW_ROOT}` : ` · 开发模式 · 数据目录 ${dataPath(cfg)}`));
});

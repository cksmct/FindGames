#!/usr/bin/env node
/**
 * 本机直传发布 —— 把**本机 data/**（本地运行的唯一事实源）组装成 dist/ 并推到 Cloudflare Pages。
 *
 * 什么时候用它：本项目 2026-10-03 起默认**纯本地运行**（看板只在 http://127.0.0.1:8787）。
 *   偶尔想在外部（手机/另一台机器）看一眼，就有两条路：
 *     · 应急、简单：这台机器开着时，在局域网里用 `node src/serve.mjs --host 0.0.0.0`；
 *     · 要公网：用这个脚本发布 + **务必在 Cloudflare 域名前面挂 Access**（见 README「把站点藏起来」），
 *       否则等于把这份看板公开出去（`/data/*.json` 谁都能直接下）。
 *
 * 🛑 它**不碰 radar-data 分支**（那是 CI 的老状态通道，现在已停止自动运行）——
 *    发布用的就是本机 data/，所以线上看到的一定是你本机的数据，不会分叉。
 *
 * 前置（二选一）：
 *   · 环境里已有 `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`（Pages: Edit 权限）
 *   · 或用 wrangler 的 `npx wrangler login`（本机登录态）
 * 用法：
 *   node src/publish-local.mjs --project <Pages 项目名>          # 组装 + 直传
 *   node src/publish-local.mjs --project <名字> --dry            # 只组装 dist/，不上传
 *   （项目名也可以用环境变量 CF_PAGES_PROJECT）
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { loadConfig, parseArgs, ROOT, dataPath, log } from "./lib/util.mjs";

const args = parseArgs();
const cfg = loadConfig();
const dist = path.join(ROOT, "dist");
const project = String(args.project || process.env.CF_PAGES_PROJECT || "").trim();
const branch = String(args.branch || process.env.CF_PAGES_BRANCH || "main");
const dry = args.dry === true || args.dry === "true";

if (!dry && !project) {
  console.error("缺少 Pages 项目名：加 `--project <名字>`，或设环境变量 CF_PAGES_PROJECT");
  process.exit(2);
}

// ── 1. 组装 dist/（与工作流里的「组装静态站点」同口径）──
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, "data"), { recursive: true });
fs.cpSync(path.join(ROOT, "web"), dist, { recursive: true });
const dataDir = dataPath(cfg);
let n = 0;
for (const f of fs.readdirSync(dataDir)) {
  // 只发非点文件（缓存/状态都不上站，config.json 是 collect 产出的脱敏子集）
  if (f.startsWith(".") || !f.endsWith(".json")) continue;
  fs.copyFileSync(path.join(dataDir, f), path.join(dist, "data", f));
  n++;
}
fs.writeFileSync(path.join(dist, ".nojekyll"), "");
log("ok", `dist/ 已组装：web/ + ${n} 个 data/*.json → ${dist}`);
const wl = JSON.parse(fs.readFileSync(path.join(dist, "data", "watchlist.json"), "utf8"));
log("dim", `看板数据：watchlist ${wl.items.length} 条（生成于 ${wl.updated}）`);

if (dry) {
  console.log("OK dry-run：只组装了 dist/，未上传（去掉 --dry 才会发布）");
  process.exit(0);
}

// ── 2. wrangler 直传 ──
log("info", `wrangler pages deploy → 项目 ${project} · 分支 ${branch}`);
execFileSync("npx", ["--yes", "wrangler@latest", "pages", "deploy", dist,
  `--project-name=${project}`, `--branch=${branch}`], { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32" });

#!/usr/bin/env node
/**
 * 在本机抓一份 BloxInformer「即将发售」页面，喂给流水线。
 *
 * ── 为什么需要它（2026-10-02 实测，证据在 docs/CHANGELOG.md §24）────────────────
 * 机房 IP（GitHub runner / Azure）**被 Cloudflare 直接 403**：实测四档全灭
 *   fetch 403（人机验证页 · 5.8KB）· curl:plain 403 · curl:chrome-h2 403 · curl:http1 403
 * 而本机（家宽）curl:plain **200 + 200KB 完整页面**。
 *   → 差别在 **IP**，不在指纹（换指纹的三档都试过了）→ 机房那条路走不通，正路是"本机当取页器"。
 *
 * 好消息：流水线本来就有一条**最高优先级**的通道 —— `data/roblox-upcoming.html`
 * （`loadRobloxUpcoming` 的第 ① 档，`--roblox-html` 用的也是它），只是从来没人自动喂过。
 * 这个脚本就是那个"喂"的动作：本机 curl → 写进 `data/` → 随 `radar-data` 分支上传 → CI 直接读。
 *
 * ── 用法 ──────────────────────────────────────────────────────────────────────
 *   node src/save-roblox-snapshot.mjs                # 只写 data/roblox-upcoming.html
 *   node src/save-roblox-snapshot.mjs --push         # 再提交到 radar-data 分支（CI 会读到）
 *   node src/save-roblox-snapshot.mjs --push --quiet # 定时任务用（stdout 只留一行结论）
 *   node src/save-roblox-snapshot.mjs --status       # 只读体检：本机快照 / 运行日志 / 线上 radar-data 三处对时
 *
 * 定时任务：Windows 任务计划 `RadarBloxSnapshot`（每小时 :05，2026-10-02 建好并试跑成功）——
 *   完整的注册 / 查询 / 删除命令见 README「机房取不到 CF 时：本机当取页器」。
 *   要点：① 用 node.exe 的**绝对路径**（任务环境不一定有你的 PATH）；
 *        ② 本脚本是 **cwd 无关**的（路径由 `ROOT`/import.meta.url 推出），任务"起始位置"
 *           是 %windir%\system32 也没问题 —— 🛑 别改回依赖 `process.cwd()`（第一版踩过）。
 *
 * ── 三条硬约定 ────────────────────────────────────────────────────────────────
 *   ① **抓不到就不覆盖**：HTTP 非 2xx / 解析不出 ≥10 条 → 直接失败退出，绝不写空文件
 *      （空文件会让 CI 以为"没有即将发售的游戏"，比旧数据更坏）。
 *   ② **文件自带真实抓取时间戳**（`<!-- radar-snapshot: <ISO> via=local-curl games=N -->`）：
 *      git 检出不保留 mtime（`git archive` 会把 mtime 设成检出时刻），
 *      没有这个戳，"7 周前的快照"在 CI 里会显示成"刚刚抓的" —— 那是造假。
 *   ③ **push 只碰 radar-data 分支的一个文件**：在临时目录里做 depth=1 克隆，
 *      不碰你的工作区/索引，也**不 force push**。CI 每轮都 force push 这个分支 →
 *      我们必然偶尔撞车（实测第一次定时运行就撞上了）→ 撞了就**重新克隆最新 tip、重试 3 次**，
 *      绝不 force 回去（那会丢掉 CI 刚写的数据）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { loadConfig, dataPath, iso, log, sleep, ROOT } from "./lib/util.mjs";
import { fetchPage } from "./lib/web-fetch.mjs";
import { parseBloxInformer, readSnapshotStamp } from "./lib/roblox-upcoming.mjs";

const PAGE = "https://bloxinformer.com/upcoming-roblox-games/";
const MIN_GAMES = 10;          // 少于这个数说明页面结构变了或抓到半截，别覆盖旧快照
const args = process.argv.slice(2);
const doPush = args.includes("--push");
const quiet = args.includes("--quiet");
const doStatus = args.includes("--status");

const say = (...a) => { if (!quiet) console.log(...a); };

/**
 * 跑一条 git 命令并**把输出抓回来**（不要 inherit：git 的进度写在 stderr 上，
 *   PowerShell 会把它当成 NativeCommandError 报红；而且 inherit 时返回值是 null，
 *   上一版就因此在 `git clone` 成功后误判成失败 —— 见 §24.2 的实测）。
 * 失败时把 git 自己的 stderr 带进异常，便于定位。
 */
function git(cwd, argv) {
  try {
    const out = execFileSync("git", argv, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return String(out == null ? "" : out).trim();
  } catch (e) {
    const msg = String((e && (e.stderr || e.stdout || e.message)) || "").trim();
    throw new Error("git " + argv.join(" ") + " → " + msg.slice(0, 300));
  }
}

/** 拼快照文件：第一行是自带时间戳的注释（解析器不依赖它，只是给"新鲜度"用） */
function stampHtml(html, at, gameCount, via) {
  return "<!-- radar-snapshot: " + at + " via=" + via + " games=" + gameCount + " -->\n" + html;
}

/**
 * 每次运行追加一行到 `logs/roblox-snapshot.log`（`.gitignore` 里有 `*.log`，不会进仓库）。
 * 🛑 为什么必须有：**任务计划不保存 stdout** —— 半夜失败时，除了 LastTaskResult=1 什么都看不到；
 *   而且它的 Operational 事件日志在本机是**关闭**的（实测）。所以心跳得自己写。
 * 一行 = `<ISO> <OK|FAIL> …`，`--status` 会读它报"最后一轮是什么时候、成没成"。
 */
function appendLog(line) {
  try {
    const dir = path.join(ROOT, "logs");
    fs.mkdirSync(dir, { recursive: true });
    // 🛑 必须压成**一行**：git 的报错是多行的（`error: … / hint: …`），
    //    原样写进去会让"日志最后一行"变成 git 的提示，而不是这一轮的结论（实测踩到）。
    const flat = String(line).replace(/\s+/g, " ").trim();
    fs.appendFileSync(path.join(dir, "roblox-snapshot.log"), iso() + " " + flat + "\n", "utf8");
  } catch { /* 写日志失败不影响主流程 */ }
}

/** 日志文件路径（--status 也要读它） */
const LOG_FILE = path.join(ROOT, "logs", "roblox-snapshot.log");

/**
 * 读本地/线上快照的时间戳与新鲜度，给"任务到底还在不在跑"一个直接答案。
 * 只读，不抓页、不写文件。
 */
async function status() {
  const cfg = loadConfig();
  const w = (cfg.watchlist && cfg.watchlist.robloxUpcoming) || {};
  const maxDays = w.overrideMaxDays == null ? 3 : w.overrideMaxDays;
  const outFile = dataPath(cfg, "roblox-upcoming.html");
  const now = Date.now();
  const age = (isoStr) => Math.round((now - new Date(isoStr).getTime()) / 60000);

  console.log("── 本地快照文件 ──");
  console.log("  路径 : " + outFile);
  if (!fs.existsSync(outFile)) {
    console.log("  状态 : ❌ 不存在（任务从未成功，或文件被删）");
  } else {
    const first = fs.readFileSync(outFile, "utf8").slice(0, 200).split("\n")[0];
    const stamp = readSnapshotStamp(first);
    const st = fs.statSync(outFile);
    console.log("  首行 : " + first.slice(0, 120));
    console.log("  时间戳: " + (stamp || "（无，按 mtime）"));
    console.log("  年龄 : " + (stamp ? age(stamp) + " 分钟前" : Math.round((now - st.mtimeMs) / 60000) + " 分钟前（mtime）") +
      " · 判定阈值 " + maxDays + " 天 → " + (stamp && age(stamp) > maxDays * 1440 ? "❌ 已过期" : "✅ 新鲜"));
  }

  console.log("── 运行日志（logs/roblox-snapshot.log）──");
  if (!fs.existsSync(LOG_FILE)) {
    console.log("  ❌ 还没有日志 —— 定时任务一次都没跑过（或跑的是旧版脚本）");
  } else {
    const lines = fs.readFileSync(LOG_FILE, "utf8").trim().split("\n");
    console.log("  共 " + lines.length + " 行，最后 3 行：");
    for (const l of lines.slice(-3)) console.log("  " + l);
  }

  console.log("── 线上 radar-data（CI 真正读到的那份）──");
  try {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "radar-status-"));
    try {
      git(tmp, ["init", "-q"]);
      git(tmp, ["remote", "add", "origin", git(ROOT, ["remote", "get-url", "origin"])]);
      git(tmp, ["fetch", "-q", "--depth=1", "origin", "radar-data"]);
      const firstLine = git(tmp, ["show", "FETCH_HEAD:data/roblox-upcoming.html"]).split("\n")[0];
      const stamp = readSnapshotStamp(firstLine);
      console.log("  首行 : " + firstLine.slice(0, 120));
      console.log("  年龄 : " + (stamp ? age(stamp) + " 分钟前" : "（文件里没有时间戳 —— 说明它是旧版脚本或手工放的）") +
        " → " + (stamp && age(stamp) <= 90 ? "✅ 本机这条链路是通的" : "⚠️ 超过 90 分钟没更新，任务可能没在跑"));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  } catch (e) {
    console.log("  ⚠️ 读不到 radar-data（网络/凭据问题）：" + String(e.message).slice(0, 200));
  }

  console.log("── 任务计划自己的记录（PowerShell）──");
  console.log("  Get-ScheduledTaskInfo -TaskName 'RadarBloxSnapshot'   # LastTaskResult：0=成功 · 267009=正在跑 · 1=失败");
}

async function main() {
  if (doStatus) return status();
  const cfg = loadConfig();
  const outFile = dataPath(cfg, "roblox-upcoming.html");
  const at = iso();

  say("取页：" + PAGE);
  const res = await fetchPage(PAGE, { timeoutMs: 30000, label: "bloxinformer/upcoming" });
  const games = parseBloxInformer(res.html).games;
  say("通道 " + res.via + " · 页面 " + res.html.length + "B · 解析出 " + games.length + " 条");
  if (games.length < MIN_GAMES) {
    throw new Error("只解析出 " + games.length + " 条（< " + MIN_GAMES + "）—— 不覆盖旧快照，请人工看一眼页面结构是否变了");
  }

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, stampHtml(res.html, at, games.length, res.via), "utf8");
  const ageNote = "抓取时间 " + at.slice(0, 16).replace("T", " ") + "Z";
  say("已写入 " + outFile + "（" + ageNote + "）");

  if (!doPush) {
    say("未加 --push：只写了本地文件。让 CI 读到它需要提交到 radar-data 分支（见 --push）。");
    appendLog("OK " + games.length + " 条 via=" + res.via + " 抓取=" + at + " push=no");
    console.log("OK " + games.length + " 条 · " + ageNote + " · 仅本地");
    return;
  }

  // ── 把文件提交到 radar-data 分支（临时克隆，不碰工作区、不 force）──
  // 🛑 用**脚本自己所在的仓库根目录**（`ROOT` 由 import.meta.url 推出来），不用 process.cwd()：
  //    定时任务的"起始位置"是 %windir%\system32，用 cwd 会 git rev-parse 失败（实测过的坑）。
  const repoRoot = ROOT;
  const remote = git(repoRoot, ["remote", "get-url", "origin"]);
  const userName = (() => { try { return git(repoRoot, ["config", "user.name"]) || "radar-snapshot"; } catch { return "radar-snapshot"; } })();
  const userMail = (() => { try { return git(repoRoot, ["config", "user.email"]) || "radar-snapshot@local"; } catch { return "radar-snapshot@local"; } })();

  /**
   * 🛑 **推送必然会被撞车，所以要重试**（实测第一次定时运行就撞上了）：
   *   CI 每轮都往 radar-data 做单提交 **force push**，而我们是 fast-forward 补齐 ——
   *   只要它在我们「克隆 → 推送」的那几秒里推过一次，我们就会被 `! [rejected] (fetch first)` 拒掉。
   *   撞车不是错误、也不该 force 回去（那会丢 CI 刚写的数据）→ 重新克隆最新 tip、把同一个文件再补上去，重试 3 次。
   */
  let sha = "";
  let lastErr = null;
  for (let attempt = 1; attempt <= 3 && !sha; attempt++) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "radar-blox-"));
    try {
      say("第 " + attempt + " 次尝试：克隆 radar-data（depth=1）→ " + tmp);
      let cloned = false;
      try {
        // -q：git 的进度写 stderr，会被调用方的 shell（PowerShell）当成 NativeCommandError 报红；
        //     报错信息本身照旧保留（-q 只压进度）
        git(tmp, ["clone", "-q", "--depth=1", "--branch", "radar-data", "--single-branch", remote, "."]);
        cloned = true;
        say("克隆成功（radar-data 最新状态）");
      } catch (e) {
        say("radar-data 克隆失败（可能分支还不存在）：" + String(e.message).slice(0, 160));
      }
      if (!cloned && !fs.existsSync(path.join(tmp, ".git"))) {
        git(tmp, ["init", "-q"]);
        git(tmp, ["remote", "add", "origin", remote]);
        git(tmp, ["checkout", "-q", "--orphan", "radar-data"]);
        say("已改用 init --orphan radar-data");
      }
      fs.mkdirSync(path.join(tmp, "data"), { recursive: true });
      fs.copyFileSync(outFile, path.join(tmp, "data", "roblox-upcoming.html"));
      git(tmp, ["add", "data/roblox-upcoming.html"]);
      // 🛑 "没有可提交的东西"**不是失败**：撞车重试时，最新 tip 上可能已经有**同一份内容**
      //    （实测：两个实例并发时，落败的一方重试时远端已含内容相同的快照 —— 因为本地那个
      //      `data/roblox-upcoming.html` 是共享的，赢家刚写过）→ 这算成功（幂等），照旧记 OK。
      let noChange = false;
      try { git(tmp, ["diff", "--cached", "--quiet"]); noChange = true; } catch { noChange = false; }
      if (noChange) {
        sha = git(tmp, ["rev-parse", "--short", "HEAD"]);
        say("远端已有相同内容（无需推送）—— 幂等成功，记 OK");
      } else {
        git(tmp, ["-c", "user.name=" + userName, "-c", "user.email=" + userMail, "commit", "-q", "-m", "blox-snapshot: " + at + " (" + games.length + " games, local curl)"]);
        git(tmp, ["push", "-q", "origin", "HEAD:radar-data"]);
        sha = git(tmp, ["rev-parse", "--short", "HEAD"]);
      }
    } catch (e) {
      lastErr = e;
      const collide = /rejected|fetch first|non-fast-forward/i.test(String(e.message));
      say("第 " + attempt + " 次失败" + (collide ? "（撞车：radar-data 在这几秒里被 CI 推过）" : "") + "：" + String(e.message).slice(0, 180));
      // 撞车也算一条痕迹：万一撞得很频繁，日志里能看出来（成功那轮会另写一行 OK）
      if (collide) appendLog("RETRY 第 " + attempt + " 次撞车（radar-data 被 CI force push 过），重新克隆最新 tip 再试");
      if (attempt < 3) await sleep(collide ? 8000 : 3000);
    } finally {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 临时目录清不掉不影响结果 */ }
    }
  }
  if (!sha) throw lastErr || new Error("推送 radar-data 失败（重试 3 次都没成）");

  say("已推送 " + sha + " → radar-data（fast-forward，不 force）");
  appendLog("OK " + games.length + " 条 via=" + res.via + " 抓取=" + at + " push=" + sha);
  console.log("OK " + games.length + " 条 · " + ageNote + " · 已推送 " + sha);
}

main().catch((e) => {
  log("warn", "BloxInformer 快照抓取失败：" + e.message + "（未覆盖旧快照）");
  // 失败也要留痕：任务计划不保存 stdout，不写日志的话半夜失败只能靠 LastTaskResult=1 猜
  appendLog("FAIL " + String(e.message).slice(0, 200));
  console.log("FAIL " + String(e.message).slice(0, 300));
  process.exitCode = 1;
});

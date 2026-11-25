#!/usr/bin/env node
/**
 * 带日志的启动器 —— 专给**计划任务**用。
 *
 * 为什么需要它：**Windows 任务计划不保存 stdout/stderr**。
 *   出了事只看得到一个 `LastTaskResult`（0=成功 / 267009=正在跑 / 1=失败），
 *   没有任何线索 —— 这是 2026-10-02 那次"BloxInformer 快照静默失败"和
 *   2026-10-03"撞车写 FAIL"两次事故共同暴露的同一个坑。
 *   所以凡是要挂到任务计划里的命令，都套这一层：输出同时进控制台和 `logs/<名字>.log`，
 *   并写一行头（开始时间/命令）和一行尾（耗时/退出码）。
 *
 * 用法：
 *   node src/run-logged.mjs collect src/collect.mjs            # 全量采集 → logs/collect.log
 *   node src/run-logged.mjs collect src/collect.mjs --no-games # 参数原样透传
 *   node src/run-logged.mjs serve src/serve.mjs                # 看板 → logs/serve.log
 *
 * 退出码 = 被启动进程的退出码（任务计划据此判成败）；看日志：
 *   Get-Content .\logs\collect.log -Tail 30 -Encoding UTF8
 *
 * 日志轮转：单个文件超过 `MAX_BYTES` 就把它改名为 `<名字>.log.1`（只留一份上一版），
 *   否则长期跑会涨成几百 MB。
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { ROOT, iso, log } from "./lib/util.mjs";

const MAX_BYTES = 2 * 1024 * 1024;   // 超过 2 MB 就轮转

const [logName, script, ...rest] = process.argv.slice(2);
if (!logName || !script) {
  console.error("用法: node src/run-logged.mjs <日志名> <node 脚本> [脚本参数...]");
  console.error("例子: node src/run-logged.mjs collect src/collect.mjs --no-games");
  process.exit(2);
}

const lockFile = path.join(ROOT, "data", ".collect.lock");
if (logName === "collect") {
  try {
    if (fs.existsSync(lockFile)) {
      const lock = JSON.parse(fs.readFileSync(lockFile, "utf8"));
      if (lock && lock.startedAt && Date.now() - lock.startedAt < 25 * 60 * 1000) {
        log("dim", "已有采集进程在运行中（跳过本次重复触发）");
        process.exit(0);
      }
    }
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, startedAt: Date.now(), iso: iso() }));
  } catch {}
}
const logDir = path.join(ROOT, "logs");
fs.mkdirSync(logDir, { recursive: true });
const logFile = path.join(logDir, logName + ".log");

// 轮转：**不删除**文件（只覆盖式备份 + 清空），免得踩到环境里的 safe-delete 拦截
try {
  const st = fs.statSync(logFile);
  if (st.size > MAX_BYTES) {
    fs.writeFileSync(logFile + ".1", fs.readFileSync(logFile));
    fs.truncateSync(logFile, 0);
  }
} catch { /* 首次运行没有日志文件，正常 */ }

const out = fs.createWriteStream(logFile, { flags: "a" });
const started = Date.now();
out.write(`\n===== ${iso()} 启动 node ${script} ${rest.join(" ")} =====\n`);

/** 同时写文件与控制台（手动跑时行为和以前一致） */
function tee(chunk, toConsole) {
  const s = chunk.toString();
  out.write(s);
  if (toConsole) toConsole.write(s);
}

const child = spawn(process.execPath, [script, ...rest], {
  cwd: ROOT,
  env: process.env,
  windowsHide: true,
});

child.stdout.on("data", (c) => tee(c, process.stdout));
child.stderr.on("data", (c) => tee(c, process.stderr));

child.on("error", (e) => {
  const line = `${iso()} 启动失败：${e.message}\n`;
  out.write(line);
  log("warn", line.trim());
});

child.on("close", (code, signal) => {
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  const tail = `===== ${iso()} 结束 exit=${code == null ? "signal:" + signal : code} 耗时 ${secs}s =====\n`;
  if (logName === "collect") {
    try { if (fs.existsSync(lockFile)) fs.unlinkSync(lockFile); } catch {}
  }
  out.end(tail, () => {
    process.exit(code == null ? 1 : code);
  });
});

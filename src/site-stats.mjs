#!/usr/bin/env node
/**
 * 📈 站点数据采集 / 配置自检
 *   node src/site-stats.mjs            立即拉一次（忽略 6 小时节流）
 *   node src/site-stats.mjs --check    只检查密钥配置，告诉你还差哪一步（不发请求以外的任何改动）
 */
import fs from "node:fs";
import path from "node:path";
import { loadConfig, parseArgs, ROOT, log } from "./lib/util.mjs";
import { runSiteStats, siteStatsCfg } from "./lib/site-stats.mjs";

const args = parseArgs();
const cfg = loadConfig();
const c = siteStatsCfg(cfg);

if (args.check) {
  const g = path.resolve(ROOT, c.googleKeyFile);
  const b = path.resolve(ROOT, c.bingKeyFile);
  console.log("\n站点数据配置自检");
  if (fs.existsSync(g)) {
    try {
      const j = JSON.parse(fs.readFileSync(g, "utf8"));
      console.log("  ✓ Google 服务账号密钥：" + c.googleKeyFile);
      console.log("    服务账号邮箱（把它加到 GSC「用户和权限」与 GA4「媒体资源访问权限管理」）：");
      console.log("    " + j.client_email);
    } catch (e) { console.log("  ✗ Google 密钥文件无法解析：" + e.message); }
  } else {
    console.log("  ✗ 缺 Google 服务账号密钥 → 放到 " + c.googleKeyFile);
  }
  if (process.env.BING_WEBMASTER_API_KEY) console.log("  ✓ Bing API Key（环境变量 BING_WEBMASTER_API_KEY）");
  else if (fs.existsSync(b)) console.log("  ✓ Bing API Key：" + c.bingKeyFile);
  else console.log("  ✗ 缺 Bing API Key → 新建 " + c.bingKeyFile + "，内容：{ \"apiKey\": \"你的key\" }");
  console.log("");
  process.exit(0);
}

const doc = await runSiteStats(cfg, { force: true });
if (doc && doc.status) {
  const s = doc.status;
  if (!s.google.configured && !s.bing.configured) log("warn", "三家都还没配置密钥 —— 运行 node src/site-stats.mjs --check 查看步骤");
}

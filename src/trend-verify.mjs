#!/usr/bin/env node
/**
 * 新词工具站自动校验流水线（Phase 1 + Phase 2 + 13 工具站词源 + 网页看板数据构建）
 *
 * 数据源：
 *   1. trend.delivery（第一梯队 + Media.io 新增页 + 可选第二梯队）
 *   2. 13 个头部工具大站 Sitemap（ilovepdf / iloveimg / veed / photoroom / fotor / krea 等，补齐纯工具站词源）
 *
 * 校验层：
 *   - 复用 interest.mjs：Google Trends vs GPTs 7 天美区对比
 *   - 复用 serp.mjs：免费三引擎 SERP（DDG → Bing → Yahoo）+ 四赛道竞争体检 + RDAP 精确域名
 *   - 接入 trend-ai.mjs：DeepSeek 错位建站决策卡（带 30 天缓存，无 Key 自动降级）
 *
 * 产物：
 *   - data/trend-verify/seen.json          去重历史库（45 天滚动）
 *   - data/trend-verify/latest.json        本次运行结果
 *   - data/trend-verify/history.json       近 14 天全量校验标的（供网页看板展示与回溯筛选）
 *   - data/trend-verify/reports/YYYY-MM-DD.md  本地 Markdown 作战日报
 *   - dist-trend-verify/                   (--build-site) 可直接发布到 GitHub Pages 的静态站点
 *
 * 用法：
 *   node src/trend-verify.mjs --days 3                   # 回溯近 3 天
 *   node src/trend-verify.mjs --days 2 --build-site      # 日常定时模式（今天+昨天 + 打包静态页）
 *   node src/trend-verify.mjs --days 10 --max 60         # 深度回溯近 10 天
 *   node src/trend-verify.mjs --no-tool-sitemaps         # 不拉取 13 工具大站 Sitemap
 *   node src/trend-verify.mjs --force                    # 忽略去重缓存强制重跑
 */
import fs from "node:fs";
import path from "node:path";
import { loadConfig, parseArgs, log, ensureDir, readJson, writeJson, dataPath, ROOT, iso, sleep } from "./lib/util.mjs";
import { fetchTrendDeliveryCandidates, recentBeijingDays, normalizeKeyword } from "./lib/trend-delivery.mjs";
import { fetchToolSitemaps } from "./lib/tool-sitemaps.mjs";
import { analyzeToolSerp, evaluateOpportunity, serpPause } from "./lib/tool-serp.mjs";
import { enrichWithAiDecisions } from "./lib/trend-ai.mjs";
import { createSession, isTrendsRateLimited } from "./lib/trends.mjs";
import { fetchCompareGroup } from "./lib/interest.mjs";

const SEEN_TTL_DAYS = 7;
const HISTORY_KEEP_DAYS = 14;

/** 将 13 个工具大站 Sitemap 线索转换为标准候选词（优先纯工具真上新与多厂共振词） */
async function fetchToolSitemapCandidates(cfg, { outDir, ciState = false, maxLeads = 12 } = {}) {
  try {
    const localDefaultDir = dataPath(cfg, ".tool-sitemaps");
    const ciDir = path.join(outDir, "tool-sitemaps");
    // CI 模式使用独立目录方便单分支持久化；本地模式优先复用已有 .tool-sitemaps 避免冷启动重复抓
    const stateDir = ciState ? ciDir : fs.existsSync(localDefaultDir) ? localDefaultDir : ciDir;

    const res = await fetchToolSitemaps(cfg, { force: false, stateDir });
    const leads = Array.isArray(res?.leads) ? res.leads : [];
    if (!leads.length) return { items: [], count: 0 };

    // 优先真上新 + 多厂共振，按新鲜度与共振数排序
    const ranked = leads
      .slice()
      .sort((a, b) => {
        const gA = a.toolSitemap?.isBaselineOnly ? 0 : 1;
        const gB = b.toolSitemap?.isBaselineOnly ? 0 : 1;
        if (gA !== gB) return gB - gA;
        const rA = a.toolSitemap?.resonanceCount || 1;
        const rB = b.toolSitemap?.resonanceCount || 1;
        if (rA !== rB) return rB - rA;
        return String(b.publishedAt || "").localeCompare(String(a.publishedAt || ""));
      })
      .slice(0, maxLeads);

    const items = [];
    for (const lead of ranked) {
      const kw = String(lead.term || "").trim().toLowerCase();
      const normKey = normalizeKeyword(kw);
      if (!kw || !normKey || kw.length < 3) continue;

      const ts = lead.toolSitemap || {};
      const sites = ts.sites || [];
      const resCount = ts.resonanceCount || 1;
      const isBaseline = !!ts.isBaselineOnly;
      const day = String(lead.publishedAt || lead.firstSeenAt || recentBeijingDays(1)[0]).slice(0, 10);

      items.push({
        id: `ts:${ts.resKey || normKey}`,
        normKey,
        day,
        source: "tool_sitemap",
        sources: ["tool_sitemap"],
        dualSignal: resCount >= 2,
        tier: resCount >= 2 ? `🔥 ${resCount}大工具站共振` : `工具站上新 (${sites[0] || "sitemap"})`,
        keyword: kw,
        summary: lead.summary || `${sites.join(" + ")} 上线新工具功能页`,
        growthText: resCount >= 2 ? `${resCount}厂共振` : isBaseline ? "基线工具" : "大站上新",
        growthPct: null,
        collectedAt: day,
        direction: isBaseline ? "稳态参考" : "上升中",
        category: ts.demandType === "evergreen" ? "常青实用工具" : ts.demandType === "model" ? "新模型工具" : "工具大站新功能",
        confidence: resCount >= 2 ? 85 : isBaseline ? 60 : 75,
        whyTier: resCount >= 2
          ? `${resCount} 家头部工具站（${sites.join(" / ")}）同时上线同类工具页，说明用户需求已获验证`
          : `${sites[0] || "头部工具站"} 近期上线的功能页，适合做更轻量的免费单页工具或细分长尾`,
        verifyChecklist: `参考竞品页 ${lead.primaryUrl}，核对前排是否有纯前端零登录替代机会`,
        riskAndTiming: isBaseline ? "首轮基线样本，需重点看 SERP 大厂占位是否过满" : "大厂刚上新窗口期，优先做免费零登录轻工具切入",
        upstreamDedicatedPages: null,
        toolIdea: `参考 ${sites.join("/")} 的页面功能，做免登录纯前端在线版或细分格式转换页`,
        detailUrl: lead.primaryUrl || null,
        webcafeUrl: null,
        sitemapSites: sites,
      });
    }

    log("ok", `13 大工具站 Sitemap 补齐：选取 ${items.length} 个高优工具词（总线索 ${leads.length}，模式 ${res.mode || "ok"}）`);
    return { items, count: items.length };
  } catch (e) {
    log("warn", `13 大工具站 Sitemap 抓取跳过：${e.message}`);
    return { items: [], count: 0 };
  }
}

/** 复用 interest.mjs 的 fetchCompareGroup，批量查 4 词 vs GPTs */
async function batchCheckTrendsVsGpts(items, cfg) {
  const out = new Map();
  if (!items.length) return out;

  const ref = cfg.trendsCompare || "GPTs";
  const geo = cfg.trendsDefaultGeo || "US";
  const session = await createSession(geo);

  for (let i = 0; i < items.length; i += 4) {
    if (isTrendsRateLimited()) {
      log("warn", "  Google Trends 触发熔断，剩余词跳过 Trends 校验（不影响 SERP、域名与 AI 决策）");
      break;
    }
    const chunk = items.slice(i, i + 4);
    const terms = [...chunk.map((x) => x.keyword), ref];
    try {
      const res = await fetchCompareGroup(session, terms, geo, {
        timeframe: "now 7-d",
        sampleEveryHours: 4,
      });
      const refSeries = res.seriesByTerm[ref] || [];
      const refPeak = Math.max(1, ...refSeries);
      const refAvg = refSeries.length
        ? Math.max(0.5, refSeries.reduce((a, b) => a + b, 0) / refSeries.length)
        : 1;

      for (const it of chunk) {
        const s = res.seriesByTerm[it.keyword] || [];
        const hasData = res.hasDataByTerm[it.keyword];
        const peak = s.length ? Math.max(...s) : 0;
        const avg = s.length ? s.reduce((a, b) => a + b, 0) / s.length : 0;
        const half = Math.max(1, Math.floor(s.length / 2));
        const firstHalf = s.slice(0, half).reduce((a, b) => a + b, 0) / half;
        const secondHalf = s.slice(half).reduce((a, b) => a + b, 0) / Math.max(1, s.length - half);
        const slope = firstHalf > 0 ? (secondHalf - firstHalf) / firstHalf : secondHalf > 0 ? 1 : 0;

        out.set(it.normKey, {
          ok: true,
          geo,
          ref,
          hasData,
          peak,
          avg: Number(avg.toFixed(2)),
          ratioPeak: Number((peak / refPeak).toFixed(3)),
          ratioAvg: Number((avg / refAvg).toFixed(3)),
          slope: Number(slope.toFixed(2)),
        });
      }
      log(
        "dim",
        `  vs ${ref}(${geo}): ` +
          chunk.map((it) => `${out.get(it.normKey)?.ratioPeak ?? 0}x ${it.keyword}`).join(" · ")
      );
    } catch (e) {
      log("warn", `  Trends 对比组失败(${chunk.map((x) => x.keyword).join(" / ")}): ${e.message}`);
    }
    if (i + 4 < items.length) await sleep(2200);
  }
  return out;
}

function fmtDomainSummary(d) {
  if (!d) return "未测";
  const parts = [];
  if (d.joinedCom) {
    const st = d.dotComFree === true ? "✅可注" : d.dotComFree === false ? "❌已注" : "?未知";
    parts.push(`\`${d.joinedCom}\` ${st}`);
  }
  if (d.hyphenCom && d.dotComFree === false) {
    const st = d.hyphenComFree === true ? "✅可注" : d.hyphenComFree === false ? "❌已注" : "?";
    parts.push(`\`${d.hyphenCom}\` ${st}`);
  }
  if (d.dotAi && d.dotAiFree === true) {
    parts.push(`\`${d.dotAi}\` ✅可注`);
  }
  if (d.newCerts7d?.length) {
    parts.push(`⚠️近7天抢注证书 ${d.newCerts7d.length} 个`);
  }
  return parts.join(" · ") || "无";
}

function googleCheckUrl(keyword) {
  return `https://www.google.com/search?hl=en&gl=us&q=${encodeURIComponent(keyword)}`;
}

function renderMarkdownReport({ runDate, days, stats, aiStats, records, skippedCached }) {
  const greens = records.filter((r) => r.eval.light === "green").sort((a, b) => b.eval.score - a.eval.score);
  const yellows = records.filter((r) => r.eval.light === "yellow").sort((a, b) => b.eval.score - a.eval.score);
  const reds = records.filter((r) => r.eval.light === "red").sort((a, b) => b.eval.score - a.eval.score);

  const lines = [];
  lines.push(`# 新词工具站作战日报（${runDate}）`);
  lines.push("");
  lines.push(`> 数据范围：\`${days.join(", ")}\`（来源：trend.delivery 第一梯队 + Media.io 新增 + 13 大工具站 Sitemap）`);
  lines.push(
    `> 本次结果：**🟢 绿灯立刻做 ${greens.length} 个** · **🟡 黄灯母站测 ${yellows.length} 个** · **🔴 红灯放弃 ${reds.length} 个**` +
      (skippedCached ? ` · 跳过已检缓存 ${skippedCached} 个` : "") +
      (aiStats?.mode === "active" ? ` · AI 决策卡（${aiStats.model}）` : "")
  );
  lines.push("");

  const actionable = [...greens, ...yellows];
  lines.push("## 一、今日可执行标的速览");
  lines.push("");
  if (actionable.length) {
    lines.push("| 评级 | 分数 | 关键词 | 赛道 | 来源 | 站型建议 | SERP（专站/大厂/UGC） | Trends | 域名 |");
    lines.push("| :--- | :---: | :--- | :--- | :--- | :--- | :---: | :---: | :--- |");
    for (const r of actionable) {
      const s = r.serp;
      const serpCell = s?.ok ? `${s.dedicatedCount} / ${s.giantCount} / ${s.weakUgcCount}` : "未测";
      const trCell = r.trends?.ok ? `${r.trends.ratioPeak}x` : "—";
      const domCell =
        s?.domain?.dotComFree === true
          ? `✅ \`${s.domain.joinedCom}\``
          : s?.domain?.dotAiFree === true
            ? `✅ \`${s.domain.dotAi}\``
            : "❌ .com已注";
      lines.push(
        `| ${r.eval.light === "green" ? "🟢 绿灯" : "🟡 黄灯"} | **${r.eval.score}** | **${r.item.keyword}** | ${r.eval.track.label} | ${r.item.tier} | ${r.eval.siteStrategy.split("（")[0]} | ${serpCell} | ${trCell} | ${domCell} |`
      );
    }
    lines.push("");
  } else {
    lines.push("本次新增候选中暂无达到 🟢 绿灯或 🟡 黄灯标准的标的。");
    lines.push("");
  }

  const renderCard = (r, idx) => {
    const it = r.item;
    const ev = r.eval;
    const s = r.serp;
    const ai = r.ai;
    lines.push(`### ${idx + 1}. ${ev.badge} \`${it.keyword}\`（综合 ${ev.score} 分 · ${ev.track.label}）`);
    lines.push("");
    if (ai?.verdict) lines.push(`- **AI 核心判断**：${ai.verdict}`);
    if (it.summary) lines.push(`- **一句话背景**：${it.summary}`);
    lines.push(
      `- **来源与热度**：${it.dualSignal ? "🔥 双信号共振" : it.tier}（${it.day}）` +
        ` · 原站涨幅 \`${it.growthText || "—"}\` · 走势 \`${it.direction || "未知"}\`` +
        (r.trends?.ok ? ` · Google Trends 7d 峰值 \`${r.trends.ratioPeak}x GPTs\`` : "")
    );
    lines.push(`- **建议站型**：**${ev.siteStrategy}** · 推荐 Slug：\`${ev.suggestedSlug}\``);
    if (ai?.seoTitle) lines.push(`- **建议 SEO Title**：\`${ai.seoTitle}\``);
    lines.push(`- **错位切入角度**：${ev.differentiationAngle}`);
    if (ai?.mvp) lines.push(`- **24h 最小可行工具（MVP）**：${ai.mvp}`);
    if (ai?.monetization) lines.push(`- **建议变现**：${ai.monetization}`);
    if (s?.ok) {
      const top5Text = s.top5
        .map((x) => `${x.site}${x.isHomepage ? "(首页)" : ""}[${x.bucket === "weak_ugc" ? "UGC" : x.bucket === "giant" ? "大厂" : x.bucket === "dedicated" ? "专站" : "一般"}]`)
        .join(" · ");
      lines.push(`- **真实 SERP 前 10 体检**：专站 **${s.dedicatedCount}** · 大厂 **${s.giantCount}** · UGC **${s.weakUgcCount}**`);
      lines.push(`  - 前 5 占位：${top5Text}`);
    }
    lines.push(`- **域名信号**：${fmtDomainSummary(s?.domain)}`);
    if (ev.reasons.length) lines.push(`- **加分证据**：${ev.reasons.join("；")}`);
    if (ev.warnings.length) lines.push(`- **风险提示**：${ev.warnings.join("；")}`);
    const links = [
      `[Google 实时 SERP 核验](${googleCheckUrl(it.keyword)})`,
      it.detailUrl ? `[来源详情页](${it.detailUrl})` : null,
      it.webcafeUrl ? `[哥飞新词页](${it.webcafeUrl})` : null,
    ].filter(Boolean);
    lines.push(`- **直达链接**：${links.join(" | ")}`);
    lines.push("");
  };

  if (greens.length) {
    lines.push("## 二、🟢 绿灯：优先验证与落地");
    lines.push("");
    greens.forEach(renderCard);
  }
  if (yellows.length) {
    lines.push("## 三、🟡 黄灯：适合发母站子页低成本测试");
    lines.push("");
    yellows.forEach(renderCard);
  }
  if (reds.length) {
    lines.push("## 四、🔴 红灯：已自动过滤");
    lines.push("");
    lines.push("| 关键词 | 来源 | 得分 | 过滤原因 |");
    lines.push("| :--- | :--- | :---: | :--- |");
    for (const r of reds) {
      lines.push(`| ${r.item.keyword} | ${r.item.tier} (${r.item.day}) | ${r.eval.score} | ${r.eval.warnings.join("；") || "综合竞争力不足"} |`);
    }
    lines.push("");
  }

  lines.push("---");
  lines.push(
    `_自动生成于 ${iso()} · 第一梯队 ${stats.tier1Found} 词 · Media.io ${stats.mediaIoFound} 页 · 13大工具站 ${stats.toolSitemapFound} 词_`
  );
  return lines.join("\n");
}

/** 组装可直接发布到 GitHub Pages 的静态目录 dist-trend-verify/ */
function buildStaticSite(outDir) {
  const distDir = path.join(ROOT, "dist-trend-verify");
  const distDataDir = path.join(distDir, "data");
  ensureDir(distDataDir);

  const htmlSrc = path.join(ROOT, "web", "trend-verify.html");
  if (!fs.existsSync(htmlSrc)) {
    log("warn", `未找到 ${htmlSrc}，跳过静态站点组装`);
    return null;
  }

  // 同时输出 index.html 和 trend-verify.html，方便 GitHub Pages 根路径直达
  fs.copyFileSync(htmlSrc, path.join(distDir, "index.html"));
  fs.copyFileSync(htmlSrc, path.join(distDir, "trend-verify.html"));
  for (const name of ["latest.json", "history.json"]) {
    const src = path.join(outDir, name);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(distDataDir, name));
  }
  fs.writeFileSync(path.join(distDir, ".nojekyll"), "");
  log("ok", `静态网页看板已组装 → ${distDir}`);
  return distDir;
}

async function main() {
  const t0 = Date.now();
  const cfg = loadConfig();
  const args = parseArgs();

  const days = args.day
    ? [String(args.day)]
    : recentBeijingDays(args.days != null ? Number(args.days) : 3);
  const includeMedia = !args["no-media"];
  const includeTier2 = !!args["include-tier2"];
  const includeToolSitemaps = !args["no-tool-sitemaps"];
  const skipTrends = !!args["no-trends"];
  const withCerts = !!args["with-certs"];
  const force = !!args.force;
  const ciState = !!args["ci-state"];
  const shouldBuildSite = !!args["build-site"];
  const maxCheck = Math.max(1, Number(args.max) || 30);

  const outDir = dataPath(cfg, "trend-verify");
  const reportsDir = path.join(outDir, "reports");
  const seenFile = path.join(outDir, "seen.json");
  ensureDir(reportsDir);

  log("info", `===== 新词工具站自动校验启动（日期：${days.join(", ")}）=====`);

  // 1) 抓取 trend.delivery 候选词
  const { items: tdItems, stats } = await fetchTrendDeliveryCandidates({
    days,
    includeMedia,
    includeTier2,
  });
  stats.toolSitemapFound = 0;

  // 2) 并入 13 个工具大站 toolSitemaps 新增/多厂共振线索（补足纯前端/实用工具站词源）
  const mergedByKey = new Map(tdItems.map((x) => [x.normKey, x]));
  if (includeToolSitemaps) {
    const tsRes = await fetchToolSitemapCandidates(cfg, {
      outDir,
      ciState,
      maxLeads: Number(args["max-tool-leads"]) || 12,
    });
    stats.toolSitemapFound = tsRes.count;
    for (const it of tsRes.items) {
      const prev = mergedByKey.get(it.normKey);
      if (!prev) {
        mergedByKey.set(it.normKey, it);
      } else {
        // 如果同一词既在 trend.delivery 又在 13 大工具站出现，升级为超级双信号！
        prev.dualSignal = true;
        prev.sources = Array.from(new Set([...(prev.sources || [prev.source]), "tool_sitemap"]));
        prev.sitemapSites = it.sitemapSites;
      }
    }
  }

  const rawItems = Array.from(mergedByKey.values()).sort((a, b) => {
    if (a.dualSignal !== b.dualSignal) return a.dualSignal ? -1 : 1;
    const rank = (s) => (s === "trend_delivery_tier1" ? 0 : s === "tool_sitemap" ? 1 : s === "media_io_new" ? 2 : 3);
    if (rank(a.source) !== rank(b.source)) return rank(a.source) - rank(b.source);
    return String(b.day).localeCompare(String(a.day));
  });

  log(
    "ok",
    `候选池去重后共 ${rawItems.length} 词（第一梯队 ${stats.tier1Found} · 13大工具站 ${stats.toolSitemapFound} · Media.io ${stats.mediaIoFound}）`
  );

  // 3) 历史去重（7 天内已检自动跳过，除非 --force 或升级为双信号）
  const seen = readJson(seenFile, { updatedAt: null, entries: {} });
  const entries = seen.entries || {};
  const nowMs = Date.now();
  const ttlMs = SEEN_TTL_DAYS * 86400_000;

  const toVerify = [];
  const cachedRecords = [];
  let skippedCached = 0;

  for (const it of rawItems) {
    const prev = entries[it.normKey];
    const fresh = prev && prev.verifiedAt && nowMs - Date.parse(prev.verifiedAt) < ttlMs;
    const upgraded = prev && it.dualSignal && !prev.item?.dualSignal;
    if (fresh && !force && !upgraded) {
      skippedCached++;
      cachedRecords.push(prev);
      continue;
    }
    toVerify.push(it);
  }

  const batch = toVerify.slice(0, maxCheck);
  if (toVerify.length > maxCheck) {
    log("warn", `新增待检词 ${toVerify.length} 个，本次按 --max ${maxCheck} 先检前 ${maxCheck} 个`);
  }

  // 4) 批量 Google Trends vs GPTs 校验
  let trendsMap = new Map();
  if (!skipTrends && batch.length) {
    log("info", `开始 Google Trends vs ${cfg.trendsCompare || "GPTs"} 热度校验（${batch.length} 词）...`);
    trendsMap = await batchCheckTrendsVsGpts(batch, cfg);
  }

  // 5) 逐词四赛道 SERP + 域名 RDAP 体检
  const newRecords = [];
  for (let i = 0; i < batch.length; i++) {
    const it = batch[i];
    log("info", `[${i + 1}/${batch.length}] SERP & 域名体检：${it.keyword}`);
    const serp = await analyzeToolSerp(it.keyword, { topN: 10, checkCerts: withCerts });
    const trends = trendsMap.get(it.normKey) || { ok: false };
    const evalRes = evaluateOpportunity(it, serp, trends);

    const rec = {
      verifiedAt: iso(),
      item: it,
      serp,
      trends,
      eval: evalRes,
      ai: null,
    };
    entries[it.normKey] = rec;
    newRecords.push(rec);

    log(
      evalRes.light === "green" ? "ok" : evalRes.light === "yellow" ? "info" : "dim",
      `  → ${evalRes.badge} ${evalRes.score}分 [${evalRes.track.label}] | 专站:${serp.dedicatedCount} 大厂:${serp.giantCount} UGC:${serp.weakUgcCount} | .com:${serp.domain.dotComFree === true ? "可注" : serp.domain.dotComFree === false ? "已注" : "?"}`
    );

    if (i < batch.length - 1) await serpPause(1200);
  }

  // 6) DeepSeek AI 错位建站决策卡（对当前近 14 天内的绿/黄灯标的补充 AI 决策，有缓存不重复调用）
  const historyCutoff = nowMs - HISTORY_KEEP_DAYS * 86400_000;
  const allRecentRecords = Object.values(entries)
    .filter((v) => v && v.verifiedAt && nowMs - Date.parse(v.verifiedAt) <= HISTORY_KEEP_DAYS * 86400_000)
    .sort((a, b) => {
      const dayCmp = String(b.item?.day || "").localeCompare(String(a.item?.day || ""));
      if (dayCmp !== 0) return dayCmp;
      return (b.eval?.score || 0) - (a.eval?.score || 0);
    });

  const aiStats = await enrichWithAiDecisions(allRecentRecords, { outDir, force: !!args["force-ai"] });

  // 7) 持久化 seen.json（保留近 45 天）
  const keepMs = 45 * 86400_000;
  for (const [k, v] of Object.entries(entries)) {
    if (v?.verifiedAt && nowMs - Date.parse(v.verifiedAt) > keepMs) delete entries[k];
  }
  writeJson(seenFile, { updatedAt: iso(), entries }, true);

  // 8) 输出日报、latest.json 与 history.json（近 14 天供网页看板筛选与回溯）
  const runDate = recentBeijingDays(1)[0];
  const reportRecords = newRecords.length ? newRecords : cachedRecords;
  const md = renderMarkdownReport({
    runDate,
    days,
    stats,
    aiStats,
    records: reportRecords,
    skippedCached,
  });

  const reportPath = path.join(reportsDir, `${runDate}.md`);
  fs.writeFileSync(reportPath, md, "utf8");

  const countByLight = (list) => ({
    green: list.filter((r) => r.eval?.light === "green").length,
    yellow: list.filter((r) => r.eval?.light === "yellow").length,
    red: list.filter((r) => r.eval?.light === "red").length,
  });

  const latestJson = {
    generatedAt: iso(),
    runDate,
    days,
    stats,
    aiStats,
    newCount: newRecords.length,
    skippedCached,
    counts: countByLight(reportRecords),
    records: reportRecords,
  };
  writeJson(path.join(outDir, "latest.json"), latestJson, true);

  const historyJson = {
    generatedAt: iso(),
    runDate,
    keepDays: HISTORY_KEEP_DAYS,
    aiStats,
    total: allRecentRecords.length,
    counts: countByLight(allRecentRecords),
    records: allRecentRecords,
  };
  writeJson(path.join(outDir, "history.json"), historyJson, true);

  if (shouldBuildSite) {
    buildStaticSite(outDir);
  }

  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  log(
    "ok",
    `全部完成（耗时 ${sec}s）！本次 🟢${latestJson.counts.green} 🟡${latestJson.counts.yellow} 🔴${latestJson.counts.red} | 近14天库共 ${historyJson.total} 词`
  );
  log("ok", `作战日报：${reportPath}`);
}

main().catch((e) => {
  log("err", `执行失败：${e.stack || e.message}`);
  process.exit(1);
});

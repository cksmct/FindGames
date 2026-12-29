#!/usr/bin/env node
/**
 * 新词工具站自动校验流水线 v2（全量捞宝 + 近 30 天 Trends vs GPTs 双线图 + 抗跑偏 SERP + Google 长尾词 + 同梗折叠）
 *
 * 数据源（按保底配额公平分配，绝不相互挤占）：
 *   1. trend.delivery 全量一/二/三梯队（去掉原作者 filter=high 偏见，自主捞出纯前端工具/教育生成器/新模型/游戏词）
 *   2. 13 个头部工具大站 Sitemap（ilovepdf / iloveimg / veed / photoroom / fotor / krea 等，固定保底名额）
 *   3. Media.io Explore Zone 每日新增页面
 *
 * 用法：
 *   node src/trend-verify.mjs --days 3 --build-site        # 近 3 天 + 组装网页
 *   node src/trend-verify.mjs --days 2 --ci-state --build-site # GitHub Actions 日常定时模式
 *   node src/trend-verify.mjs --days 10 --max 50 --build-site  # 深度回溯 10 天
 *   node src/trend-verify.mjs --force                      # 强制重跑（刷新 30 天双线与 SERP）
 */
import fs from "node:fs";
import path from "node:path";
import { loadConfig, parseArgs, log, ensureDir, readJson, writeJson, dataPath, ROOT, iso, sleep } from "./lib/util.mjs";
import { fetchTrendDeliveryCandidates, recentBeijingDays, normalizeKeyword } from "./lib/trend-delivery.mjs";
import { fetchToolSitemaps } from "./lib/tool-sitemaps.mjs";
import {
  analyzeToolSerp,
  evaluateOpportunity,
  fetchGoogleAutocomplete,
  buildClusterKey,
  serpPause,
} from "./lib/tool-serp.mjs";
import { enrichWithAiDecisions, applyAiCard } from "./lib/trend-ai.mjs";
import { createSession, isTrendsRateLimited } from "./lib/trends.mjs";
import { fetchCompareGroup } from "./lib/interest.mjs";

const SEEN_TTL_DAYS = 7;
const HISTORY_KEEP_DAYS = 14;
const TRENDS_TIMEFRAME = "today 1-m"; // 近 30 天对比 GPTs

/** 将 13 个工具大站 Sitemap 线索转换为标准候选词 */
async function fetchToolSitemapCandidates(cfg, { outDir, ciState = false, maxLeads = 14 } = {}) {
  try {
    const localDefaultDir = dataPath(cfg, ".tool-sitemaps");
    const ciDir = path.join(outDir, "tool-sitemaps");
    const stateDir = ciState ? ciDir : fs.existsSync(localDefaultDir) ? localDefaultDir : ciDir;

    const res = await fetchToolSitemaps(cfg, { force: false, stateDir });
    const leads = Array.isArray(res?.leads) ? res.leads : [];
    if (!leads.length) return { items: [], count: 0 };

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
      const discoveredAt = lead.firstSeenAt || lead.publishedAt || iso();

      items.push({
        id: `ts:${ts.resKey || normKey}`,
        normKey,
        day,
        discoveredAt,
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
          ? `${resCount} 家头部工具站（${sites.join(" / ")}）同时上线同类工具页，需求已获验证`
          : `${sites[0] || "头部工具站"} 近期上线的功能页，适合做更轻量的免费单页工具`,
        verifyChecklist: `参考竞品页 ${lead.primaryUrl}，核对前排是否有纯前端零登录替代机会`,
        riskAndTiming: isBaseline ? "首轮基线样本，重点核查大厂占位" : "大厂刚上新窗口期，优先做免费零登录轻工具切入",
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

/** 复用 interest.mjs 的 fetchCompareGroup，批量拉取近 30 天（today 1-m）对比 GPTs 双曲线数据 */
async function batchCheckTrends30dVsGpts(items, cfg) {
  const out = new Map();
  if (!items.length) return out;

  const ref = cfg.trendsCompare || "GPTs";
  const geo = cfg.trendsDefaultGeo || "US";
  const session = await createSession(geo);

  for (let i = 0; i < items.length; i += 4) {
    if (isTrendsRateLimited()) {
      log("warn", "  Google Trends 触发熔断，剩余词跳过 30 天 Trends 校验（不影响 SERP、域名与 AI 决策）");
      break;
    }
    const chunk = items.slice(i, i + 4);
    const terms = [...chunk.map((x) => x.keyword), ref];
    try {
      // today 1-m 返回约 30 个日采样点，sampleEveryHours: 1 保留完整每日走势
      const res = await fetchCompareGroup(session, terms, geo, {
        timeframe: TRENDS_TIMEFRAME,
        sampleEveryHours: 1,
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
        const nz = s.filter((v) => v > 0).length;
        const nzRatio = s.length ? nz / s.length : 0;

        // 比较近 7 天均值 vs 前 23 天均值，精准捕捉“最近 1 周刚起飞”的斜率
        const tailLen = Math.min(7, Math.max(1, Math.floor(s.length / 3)));
        const head = s.slice(0, Math.max(1, s.length - tailLen));
        const tail = s.slice(-tailLen);
        const headAvg = head.reduce((a, b) => a + b, 0) / head.length;
        const tailAvg = tail.reduce((a, b) => a + b, 0) / tail.length;
        const slope = headAvg > 0 ? (tailAvg - headAvg) / headAvg : tailAvg > 0 ? 1 : 0;

        // 统一除以 refAvg（GPTs 30 天日均），保证数学上 100% 满足 ratioPeak >= ratioAvg，消除反直觉的“均值 > 峰值”
        out.set(it.normKey, {
          ok: true,
          timeframe: TRENDS_TIMEFRAME,
          geo,
          ref,
          hasData,
          peak,
          avg: Number(avg.toFixed(2)),
          nz,
          len: s.length,
          nzRatio: Number(nzRatio.toFixed(2)),
          ratioPeak: Number((peak / refAvg).toFixed(3)),
          ratioAvg: Number((avg / refAvg).toFixed(3)),
          slope: Number(slope.toFixed(2)),
          series: s,
          baseSeries: refSeries,
          refScale: 0.1,
        });
      }
      log(
        "dim",
        `  30d vs ${ref}(${geo}): ` +
          chunk
            .map((it) => {
              const t = out.get(it.normKey);
              return `${t?.ratioAvg ?? 0}x(峰${t?.ratioPeak ?? 0}x) ${it.keyword}`;
            })
            .join(" · ")
      );
    } catch (e) {
      log("warn", `  Trends 30d 对比组失败(${chunk.map((x) => x.keyword).join(" / ")}): ${e.message}`);
    }
    if (i + 4 < items.length) await sleep(2200);
  }
  return out;
}

/** 公平保底配额选择：确保 13 大工具站 + 二/三梯队纯工具/游戏词不被第一梯队挤占成 0 */
function selectFairBatch(toVerify, maxCheck) {
  if (toVerify.length <= maxCheck) return toVerify;

  const buckets = {
    dual: toVerify.filter((x) => x.dualSignal),
    toolSitemap: toVerify.filter((x) => !x.dualSignal && x.source === "tool_sitemap"),
    unfiltered: toVerify.filter((x) => !x.dualSignal && x.source === "trend_delivery_unfiltered"),
    tier1: toVerify.filter((x) => !x.dualSignal && x.source === "trend_delivery_tier1"),
    media: toVerify.filter((x) => !x.dualSignal && x.source === "media_io_new"),
  };

  const picked = [];
  const pickedKeys = new Set();
  const take = (arr, limit) => {
    let n = 0;
    for (const it of arr) {
      if (picked.length >= maxCheck || n >= limit) break;
      if (pickedKeys.has(it.normKey)) continue;
      picked.push(it);
      pickedKeys.add(it.normKey);
      n++;
    }
  };

  // 保底配额：双信号全拿 → 13大工具站保底 10 席 → 二/三梯队工具捞宝保底 10 席 → 第一梯队 10 席 → Media.io 5 席
  take(buckets.dual, maxCheck);
  take(buckets.toolSitemap, Math.min(10, Math.ceil(maxCheck * 0.3)));
  take(buckets.unfiltered, Math.min(10, Math.ceil(maxCheck * 0.3)));
  take(buckets.tier1, Math.min(12, Math.ceil(maxCheck * 0.35)));
  take(buckets.media, 5);
  // 剩余空位按原优先级补齐
  take(toVerify, maxCheck);

  return picked;
}

/** 提取某条记录的首次冒出时间戳与北京时间日期（永久锁定，不随重复校验漂移） */
function firstSeenOf(rec) {
  const isoTs = rec?.firstSeenAt || rec?.item?.discoveredAt || rec?.verifiedAt || "";
  let bjDay = rec?.item?.day || "";
  if (!bjDay && isoTs) {
    const ms = Date.parse(isoTs);
    if (!Number.isNaN(ms)) bjDay = new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
  }
  return { isoTs, bjDay };
}

/** 对近 14 天标的执行近义同梗折叠，并按「最新冒出优先（同日内按客观四档 + 30d Trends）」排序 */
function collapseSimilarRecords(records) {
  const groups = new Map();
  for (const r of records) {
    if (!r || !r.item) continue;
    const ck = buildClusterKey(r.item);
    if (!groups.has(ck)) groups.set(ck, []);
    groups.get(ck).push(r);
  }

  const out = [];
  for (const list of groups.values()) {
    // 簇内选主卡：客观档位更高 > 有 AI 卡 > 30d Trends 更高 > 最新冒出
    list.sort((a, b) => {
      const tr = (b.eval?.tierRank ?? 0) - (a.eval?.tierRank ?? 0);
      if (tr !== 0) return tr;
      const aiCmp = (b.ai ? 1 : 0) - (a.ai ? 1 : 0);
      if (aiCmp !== 0) return aiCmp;
      const tp = (b.trends?.ratioPeak || 0) - (a.trends?.ratioPeak || 0);
      if (tp !== 0) return tp;
      return String(firstSeenOf(b).isoTs).localeCompare(String(firstSeenOf(a).isoTs));
    });

    const primary = { ...list[0] };
    const primaryNorm = normalizeKeyword(primary.item.keyword);
    const earliestIso = list.map((x) => firstSeenOf(x).isoTs).filter(Boolean).sort()[0] || firstSeenOf(primary).isoTs;
    primary.firstSeenAt = firstSeenOf(primary).isoTs || earliestIso;
    primary.firstSeenDay = firstSeenOf(primary).bjDay;

    // 严格去重并排除自身（永不出现“已自动折叠自己”或重复变体词）
    const seenVar = new Set([primaryNorm]);
    const cleanVariants = [];
    for (const x of list.slice(1)) {
      const kw = String(x.item?.keyword || "").replace(/\s*(?:哥飞新词|第一梯队|第二梯队|第三梯队)\s*$/g, "").trim();
      const nk = normalizeKeyword(kw);
      if (!nk || seenVar.has(nk)) continue;
      seenVar.add(nk);
      cleanVariants.push({
        keyword: kw,
        day: x.item.day,
        tier: x.eval?.shortLabel || "",
        detailUrl: x.item.detailUrl || null,
      });
    }
    primary.variants = cleanVariants;
    out.push(primary);
  }

  // 全局默认排序：最新冒出日期倒序 → 同日内按客观四档（🟢>🔵>🟡>🔴）→ 30d Trends 峰值倒序 → 精确冒出时间倒序
  out.sort((a, b) => {
    const dc = String(b.firstSeenDay || "").localeCompare(String(a.firstSeenDay || ""));
    if (dc !== 0) return dc;
    const tr = (b.eval?.tierRank ?? 0) - (a.eval?.tierRank ?? 0);
    if (tr !== 0) return tr;
    const tp = (b.trends?.ratioPeak || 0) - (a.trends?.ratioPeak || 0);
    if (tp !== 0) return tp;
    return String(b.firstSeenAt || "").localeCompare(String(a.firstSeenAt || ""));
  });
  return out;
}

function fmtDomainSummary(d) {
  if (!d) return "未测";
  const parts = [];
  if (d.joinedCom) {
    const st = d.dotComFree === true ? "✅可注" : d.dotComFree === false ? "❌已注" : "?未知";
    parts.push(`\`${d.joinedCom}\` ${st}`);
  }
  if (d.dotAi && d.dotAiFree === true) {
    parts.push(`\`${d.dotAi}\` ✅可注`);
  }
  return parts.join(" · ") || "无";
}

function googleCheckUrl(keyword) {
  return `https://www.google.com/search?hl=en&gl=us&q=${encodeURIComponent(keyword)}`;
}

function googleTrends30dUrl(keyword) {
  return `https://trends.google.com/explore?date=today%201-m&geo=US&q=${encodeURIComponent(`${keyword},GPTs`)}`;
}

function renderMarkdownReport({ runDate, days, stats, aiStats, records, skippedCached }) {
  const verified = records.filter((r) => r.eval.light === "verified");
  const early = records.filter((r) => r.eval.light === "early");
  const contested = records.filter((r) => r.eval.light === "contested");
  const skips = records.filter((r) => r.eval.light === "skip");

  const lines = [];
  lines.push(`# 新词工具站作战日报（${runDate}）`);
  lines.push("");
  lines.push(
    `> 数据范围：\`${days.join(", ")}\`（原站全量一/二/三梯队捞宝 + 13 大工具站 Sitemap + Media.io 新增 · 默认按最新冒出排序）`
  );
  lines.push(
    `> 客观四档（无黑盒凑分）：**🟢 强验证 ${verified.length}** · **🔵 早期信号 ${early.length}** · **🟡 竞争/复核 ${contested.length}** · **🔴 跳过 ${skips.length}**` +
      (skippedCached ? ` · 复用缓存 ${skippedCached}` : "") +
      (aiStats?.mode === "active" ? ` · AI（${aiStats.model}）` : "")
  );
  lines.push("");

  const actionable = [...verified, ...early, ...contested];
  lines.push("## 一、最新可执行标的速览（按冒出时间倒序）");
  lines.push("");
  if (actionable.length) {
    lines.push("| 冒出日期 | 客观档位 | 关键词 | 赛道 | 来源 | 站型 | SERP（专站/大厂/UGC） | 30d Trends | 域名 |");
    lines.push("| :--- | :--- | :--- | :--- | :--- | :--- | :---: | :---: | :--- |");
    for (const r of records.filter((x) => x.eval.light !== "skip")) {
      const s = r.serp;
      const serpCell = s?.ok ? `${s.dedicatedCount} / ${s.giantCount} / ${s.weakUgcCount}` : "⚠️需复核";
      const trCell = r.trends?.ok && r.trends.ratioPeak > 0 ? `${r.trends.ratioAvg}x(峰${r.trends.ratioPeak}x)` : "未出曲线";
      const domCell =
        s?.domain?.dotComFree === true
          ? `✅ \`${s.domain.joinedCom}\``
          : s?.domain?.dotAiFree === true
            ? `✅ \`${s.domain.dotAi}\``
            : "❌ .com已注";
      lines.push(
        `| ${r.firstSeenDay || r.item.day} | ${r.eval.objectiveTag} | **${r.item.keyword}** | ${r.eval.track.label} | ${r.item.tier} | ${r.eval.siteStrategy.split("（")[0]} | ${serpCell} | ${trCell} | ${domCell} |`
      );
    }
    lines.push("");
  }

  const renderCard = (r, idx) => {
    const it = r.item;
    const ev = r.eval;
    const s = r.serp;
    const ai = r.ai;
    lines.push(`### ${idx + 1}. ${ev.objectiveTag} \`${it.keyword}\`（冒出于 ${r.firstSeenDay || it.day} · ${ev.track.label}）`);
    lines.push("");
    if (ai?.verdict) lines.push(`- **AI 核心判断**：${ai.verdict}`);
    if (it.summary) lines.push(`- **一句话背景**：${it.summary}`);
    lines.push(`- **建议站型**：**${ev.siteStrategy}** · Slug：\`${ev.suggestedSlug}\``);
    if (ai?.seoTitle) lines.push(`- **SEO Title**：\`${ai.seoTitle}\``);
    lines.push(`- **错位切入**：${ev.differentiationAngle}`);
    if (ai?.mvp) lines.push(`- **24h MVP**：${ai.mvp}`);
    if (r.longtails?.length) lines.push(`- **Google 下拉长尾词（H2/FAQ）**：\`${r.longtails.join("` · `")}\``);
    if (r.variants?.length) lines.push(`- **已折叠同梗变体**：${r.variants.map((v) => `\`${v.keyword}\``).join(" / ")}`);
    lines.push(`- **域名信号**：${fmtDomainSummary(s?.domain)}`);
    const links = [
      `[Google SERP](${googleCheckUrl(it.keyword)})`,
      `[Trends 30d vs GPTs](${googleTrends30dUrl(it.keyword)})`,
      it.detailUrl ? `[原站详情](${it.detailUrl})` : null,
      it.webcafeUrl ? `[哥飞新词](${it.webcafeUrl})` : null,
    ].filter(Boolean);
    lines.push(`- **直达**：${links.join(" | ")}`);
    lines.push("");
  };

  if (verified.length) {
    lines.push("## 二、🟢 强验证机会（30d Trends 有量 + 竞争空位）");
    lines.push("");
    verified.forEach(renderCard);
  }
  if (early.length) {
    lines.push("## 三、🔵 早期社媒信号（竞争空 · 美区 30d 暂未出曲线，适合母站子页快测）");
    lines.push("");
    early.forEach(renderCard);
  }
  if (contested.length) {
    lines.push("## 四、🟡 竞争已起 / SERP 需复核（仅建议长尾错位）");
    lines.push("");
    contested.forEach(renderCard);
  }
  if (skips.length) {
    lines.push("## 五、🔴 已跳过（红海 / 已回落）");
    lines.push("");
    lines.push("| 冒出日期 | 关键词 | 来源 | 客观跳过原因 |");
    lines.push("| :--- | :--- | :--- | :--- |");
    for (const r of skips) {
      lines.push(`| ${r.firstSeenDay || r.item.day} | ${r.item.keyword} | ${r.item.tier} | ${r.eval.warnings.join("；") || "红海/已回落"} |`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

function buildStaticSite(outDir) {
  const distDir = path.join(ROOT, "dist-trend-verify");
  const distDataDir = path.join(distDir, "data");
  ensureDir(distDataDir);

  const htmlSrc = path.join(ROOT, "web", "trend-verify.html");
  if (!fs.existsSync(htmlSrc)) return null;

  fs.copyFileSync(htmlSrc, path.join(distDir, "index.html"));
  fs.copyFileSync(htmlSrc, path.join(distDir, "trend-verify.html"));
  for (const name of ["latest.json", "history.json"]) {
    const src = path.join(outDir, name);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(distDataDir, name));
  }
  const channelsDir = path.join(outDir, "channels");
  for (const name of ["evergreen-tools.json", "games-radar.json", "challengers.json"]) {
    const src = path.join(channelsDir, name);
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
  const includeUnfiltered = !args["only-tier1"];
  const includeToolSitemaps = !args["no-tool-sitemaps"];
  const skipTrends = !!args["no-trends"];
  const withCerts = !!args["with-certs"];
  const force = !!args.force;
  const ciState = !!args["ci-state"];
  const shouldBuildSite = !!args["build-site"];
  const maxCheck = Math.max(1, Number(args.max) || 35);

  const outDir = dataPath(cfg, "trend-verify");
  const reportsDir = path.join(outDir, "reports");
  const seenFile = path.join(outDir, "seen.json");
  ensureDir(reportsDir);

  log("info", `===== 新词工具站自动校验 v2 启动（日期：${days.join(", ")} · 全量捞宝=${includeUnfiltered}）=====`);

  // 1) 抓取 trend.delivery 全量一/二/三梯队 + Media.io 新增
  const { items: tdItems, stats } = await fetchTrendDeliveryCandidates({
    days,
    includeMedia,
    includeUnfiltered,
    maxUnfilteredPerDay: 10,
  });
  stats.toolSitemapFound = 0;

  // 2) 并入 13 大工具站 Sitemap 线索
  const mergedByKey = new Map(tdItems.map((x) => [x.normKey, x]));
  if (includeToolSitemaps) {
    const tsRes = await fetchToolSitemapCandidates(cfg, {
      outDir,
      ciState,
      maxLeads: Number(args["max-tool-leads"]) || 14,
    });
    stats.toolSitemapFound = tsRes.count;
    for (const it of tsRes.items) {
      const prev = mergedByKey.get(it.normKey);
      if (!prev) {
        mergedByKey.set(it.normKey, it);
      } else {
        prev.dualSignal = true;
        prev.sources = Array.from(new Set([...(prev.sources || [prev.source]), "tool_sitemap"]));
        prev.sitemapSites = it.sitemapSites;
      }
    }
  }

  const rawItems = Array.from(mergedByKey.values());
  log(
    "ok",
    `候选池去重后共 ${rawItems.length} 词（第一梯队 ${stats.tier1Found} · 二/三梯队捞宝 ${stats.unfilteredGemsFound} · 13大工具站 ${stats.toolSitemapFound} · Media.io ${stats.mediaIoFound}）`
  );

  // 3) 加载并清洗历史去重库（按归一化 keyword 全量合并旧 Key，彻底消灭双 vevo trend 及粘连脏字）
  const seen = readJson(seenFile, { updatedAt: null, entries: {} });
  const rawEntries = seen.entries || {};
  const entries = {};
  for (const v of Object.values(rawEntries)) {
    if (!v || !v.item?.keyword) continue;
    v.item.keyword = String(v.item.keyword).replace(/\s*(?:哥飞新词|第一梯队|第二梯队|第三梯队)\s*$/g, "").trim();
    const nk = normalizeKeyword(v.item.keyword);
    if (!nk) continue;
    v.item.normKey = nk;
    const prev = entries[nk];
    if (!prev) {
      entries[nk] = v;
    } else {
      // 保留更新且具备 30 天曲线的记录，但锁定两者中更早的 firstSeenAt
      const prevHas30 = prev?.trends?.timeframe === TRENDS_TIMEFRAME && Array.isArray(prev?.trends?.series);
      const curHas30 = v?.trends?.timeframe === TRENDS_TIMEFRAME && Array.isArray(v?.trends?.series);
      const keepCur = (curHas30 && !prevHas30) || (curHas30 === prevHas30 && String(v.verifiedAt || "") > String(prev.verifiedAt || ""));
      const winner = keepCur ? v : prev;
      const loser = keepCur ? prev : v;
      const tA = winner.firstSeenAt || winner.item?.discoveredAt || winner.verifiedAt || "";
      const tB = loser.firstSeenAt || loser.item?.discoveredAt || loser.verifiedAt || "";
      winner.firstSeenAt = [tA, tB].filter(Boolean).sort()[0] || tA;
      entries[nk] = winner;
    }
  }
  const nowMs = Date.now();
  const ttlMs = SEEN_TTL_DAYS * 86400_000;

  const toVerify = [];
  let skippedCached = 0;

  for (const it of rawItems) {
    const prev = entries[it.normKey];
    const has30dSeries = prev?.trends?.timeframe === TRENDS_TIMEFRAME && Array.isArray(prev?.trends?.series);
    // 需要具备新版首词毒丸检测字段 firstWordPoison，旧缓存自动重检以清掉 Bing 首词截断垃圾
    const hasPoisonGuard = prev?.serp && typeof prev.serp.firstWordPoison === "boolean";
    const fresh = prev && prev.verifiedAt && nowMs - Date.parse(prev.verifiedAt) < ttlMs && has30dSeries && hasPoisonGuard;
    const upgraded = prev && it.dualSignal && !prev.item?.dualSignal;
    if (fresh && !force && !upgraded) {
      skippedCached++;
      continue;
    }
    toVerify.push(it);
  }

  const batch = selectFairBatch(toVerify, maxCheck);
  log("info", `本轮待检 ${toVerify.length} 词，公平保底选取 ${batch.length} 词（命中 30d 缓存跳过 ${skippedCached} 词）`);

  // 4) 批量查近 30 天 Google Trends vs GPTs（含双曲线数组）
  let trendsMap = new Map();
  if (!skipTrends && batch.length) {
    log("info", `开始近 30 天（today 1-m）Google Trends vs ${cfg.trendsCompare || "GPTs"} 双线校验（${batch.length} 词）...`);
    trendsMap = await batchCheckTrends30dVsGpts(batch, cfg);
  }

  // 5) 逐词抗跑偏 SERP + 域名 RDAP + 绿灯 Google Autocomplete 长尾词
  for (let i = 0; i < batch.length; i++) {
    const it = batch[i];
    log("info", `[${i + 1}/${batch.length}] 体检：${it.keyword} (${it.tier})`);
    const serp = await analyzeToolSerp(it.keyword, { topN: 10, checkCerts: withCerts });
    const trends = trendsMap.get(it.normKey) || { ok: false, timeframe: TRENDS_TIMEFRAME };
    const evalRes = evaluateOpportunity(it, serp, trends);

    let longtails = [];
    if (evalRes.light === "verified" || evalRes.light === "early") {
      longtails = await fetchGoogleAutocomplete(it.keyword, 7);
    }

    const prevEntry = entries[it.normKey];
    const lockedFirstSeen =
      prevEntry?.firstSeenAt || it.discoveredAt || iso();

    entries[it.normKey] = {
      firstSeenAt: lockedFirstSeen,
      verifiedAt: iso(),
      item: it,
      serp,
      trends,
      eval: evalRes,
      longtails,
      ai: prevEntry?.ai || null,
    };

    log(
      evalRes.light === "verified" ? "ok" : evalRes.light === "early" ? "info" : "dim",
      `  → ${evalRes.objectiveTag} [${evalRes.track.label}] | 专站:${serp.dedicatedCount} 大厂:${serp.giantCount} UGC:${serp.weakUgcCount}${serp.offTopic ? " ⚠️搜偏" : ""} | 长尾:${longtails.length}`
    );

    if (i < batch.length - 1) await serpPause(1100);
  }

  // 6) 对近 14 天所有记录统一用客观四档口径重算 + 修复历史 Trends 同分母比值 + 施加 AI 站型硬约束
  const rawRecent = Object.values(entries)
    .filter((v) => v && v.verifiedAt && nowMs - Date.parse(v.verifiedAt) <= HISTORY_KEEP_DAYS * 86400_000)
    .map((v) => {
      // 重算历史 Trends 的 ratioPeak（统一用 refAvg 同分母，彻底消灭 均值 > 峰值）
      if (v.trends?.ok && Array.isArray(v.trends.series) && Array.isArray(v.trends.baseSeries) && v.trends.baseSeries.length) {
        const refAvg = Math.max(0.5, v.trends.baseSeries.reduce((a, b) => a + (Number(b) || 0), 0) / v.trends.baseSeries.length);
        const sPeak = Math.max(0, ...v.trends.series.map((x) => Number(x) || 0));
        const sAvg = v.trends.series.reduce((a, b) => a + (Number(b) || 0), 0) / Math.max(1, v.trends.series.length);
        v.trends.ratioPeak = Number((sPeak / refAvg).toFixed(3));
        v.trends.ratioAvg = Number((sAvg / refAvg).toFixed(3));
      } else if (v.trends?.ok && v.trends.ratioAvg > v.trends.ratioPeak) {
        v.trends.ratioPeak = v.trends.ratioAvg;
      }
      // 清洗旧缓存里残留的 msockid= 与 %C2%A0；若 SERP 判定搜偏则彻底清空 top5 防止误导
      if (v.serp && !v.serp.ok) {
        v.serp.top5 = [];
      } else if (Array.isArray(v.serp?.top5)) {
        v.serp.top5 = v.serp.top5.map((x) => {
          let u = String(x.url || "").replace(/(?:%c2%a0|%20|\u00a0|\s)+$/gi, "").trim();
          try {
            const parsed = new URL(u);
            parsed.searchParams.delete("msockid");
            u = parsed.href;
          } catch {}
          return { ...x, url: u };
        });
      }
      v.eval = evaluateOpportunity(v.item, v.serp, v.trends);
      if (v.ai) applyAiCard(v, v.ai);
      if (!v.firstSeenAt) v.firstSeenAt = v.item?.discoveredAt || v.verifiedAt;
      return v;
    });

  const collapsedRecent = collapseSimilarRecords(rawRecent);

  // 为强验证和早期信号主卡顺手补拉 Google 下拉长尾词
  for (const r of collapsedRecent) {
    if ((r.eval?.light === "verified" || r.eval?.light === "early") && (!Array.isArray(r.longtails) || !r.longtails.length)) {
      r.longtails = await fetchGoogleAutocomplete(r.item.keyword, 7);
      if (entries[r.item.normKey]) entries[r.item.normKey].longtails = r.longtails;
    }
  }

  const aiStats = await enrichWithAiDecisions(collapsedRecent, { outDir, force: !!args["force-ai"] });
  for (const r of collapsedRecent) {
    if (r.ai && entries[r.item.normKey]) entries[r.item.normKey].ai = r.ai;
  }

  // 7) 清理超过 45 天缓存并保存
  const keepMs = 45 * 86400_000;
  for (const [k, v] of Object.entries(entries)) {
    if (v?.verifiedAt && nowMs - Date.parse(v.verifiedAt) > keepMs) delete entries[k];
  }
  writeJson(seenFile, { updatedAt: iso(), entries }, true);

  // 8) 输出日报、latest.json 与 history.json
  const runDate = recentBeijingDays(1)[0];
  const countByLight = (list) => ({
    verified: list.filter((r) => r.eval?.light === "verified").length,
    early: list.filter((r) => r.eval?.light === "early").length,
    contested: list.filter((r) => r.eval?.light === "contested").length,
    skip: list.filter((r) => r.eval?.light === "skip").length,
  });

  const md = renderMarkdownReport({
    runDate,
    days,
    stats,
    aiStats,
    records: collapsedRecent,
    skippedCached,
  });
  const reportPath = path.join(reportsDir, `${runDate}.md`);
  fs.writeFileSync(reportPath, md, "utf8");

  const payload = {
    generatedAt: iso(),
    runDate,
    days,
    timeframe: TRENDS_TIMEFRAME,
    keepDays: HISTORY_KEEP_DAYS,
    stats,
    aiStats,
    total: collapsedRecent.length,
    rawTotal: rawRecent.length,
    counts: countByLight(collapsedRecent),
    records: collapsedRecent,
  };
  writeJson(path.join(outDir, "latest.json"), payload, true);
  writeJson(path.join(outDir, "history.json"), payload, true);

  if (shouldBuildSite) {
    buildStaticSite(outDir);
  }

  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  log(
    "ok",
    `全部完成（耗时 ${sec}s）！近14天折叠后共 ${payload.total} 组标的：🟢强验证 ${payload.counts.verified} · 🔵早期信号 ${payload.counts.early} · 🟡竞争/复核 ${payload.counts.contested} · 🔴跳过 ${payload.counts.skip}`
  );
  log("ok", `作战日报：${reportPath}`);
}

main().catch((e) => {
  log("err", `执行失败：${e.stack || e.message}`);
  process.exit(1);
});

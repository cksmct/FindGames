#!/usr/bin/env node
/**
 * 三大隔离扩展频道（全面对齐主站黄金标准 v2）
 *
 * 与主频道（🔥热词校验台）享受完全一致的硬核标准，但数据文件与前端 Tab 彻底隔离：
 *   1. 100% 脱离本地旧缓存文件依赖，在 GitHub Actions 纯净环境也能独立采集并持续滚动累计；
 *   2. 每个频道独立维护 `*-seen.json` 滚动去重库，永久锁定 `firstSeenAt`（北京时间），默认按最新冒出倒序；
 *   3. 统一接入主站同款校验引擎：
 *      - 近 30 天（today 1-m）Google Trends vs GPTs 同分母双曲线（最高 ≥ 日均）
 *      - 抗 Bing 首词截断毒丸 SERP 前 10 体检（专站 / 大厂 / UGC）
 *      - 官方 RDAP 精确域名 .com / .ai 可注册检测（拦截 >26 字符超长域名）
 *      - 客观透明四档硬评级（🟢强验证 / 🔵早期信号 / 🟡竞争复核 / 🔴跳过）
 *      - 🟢 强验证标的自动拉取 Google 下拉长尾词 + 调用 Gemini 错位建站决策卡（30 天缓存）
 *   4. 频道源头深度提纯：
 *      - 🛠️ 常青工具矿场：踢掉 KD 95+ 超级红海大词（bmi/mortgage/gpa/grade等）和过期 2024-2026 年份词，专留细分长尾工具
 *      - 🎮 H5 & 潜伏新游：独立直采 Steam/Roblox 即将发售 + GameDistribution/GameMonetize 合法 iframe，防日常泛词撞名，查 wiki/codes 竞争度
 *      - ⚔️ 反超挑战者：彻底剥离游戏词，纯聚焦 Toolify / Futurepedia / OpenRouter / Show HN 新兴独立工具与 AI 模型
 *
 * 用法：
 *   node src/trend-channels.mjs --build-site           # 日常增量（各频道 8h 冷却 + 7 天词去重）
 *   node src/trend-channels.mjs --force --build-site   # 强制刷新（跳过频道冷却）
 *   node src/trend-channels.mjs --only evergreen       # 仅跑指定频道（evergreen | games | challengers）
 */
import fs from "node:fs";
import path from "node:path";
import { loadConfig, parseArgs, log, ensureDir, readJson, writeJson, dataPath, ROOT, iso, sleep } from "./lib/util.mjs";
import { discoverAutocompleteLeads, fetchNonAiToolSitemaps } from "./lib/demand-discovery.mjs";
import { buildWatchlist } from "./lib/watchlist.mjs";
import { recentBeijingDays, normalizeKeyword } from "./lib/trend-delivery.mjs";
import {
  analyzeToolSerp,
  evaluateOpportunity,
  fetchGoogleAutocomplete,
  serpPause,
} from "./lib/tool-serp.mjs";
import { enrichWithAiDecisions, applyAiCard } from "./lib/trend-ai.mjs";
import { createSession, isTrendsRateLimited } from "./lib/trends.mjs";
import { fetchCompareGroup } from "./lib/interest.mjs";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const TRENDS_TIMEFRAME = "today 1-m";
const SEEN_TTL_DAYS = 7;
const KEEP_DAYS = 21;
const CHANNEL_COOLDOWN_H = 8;

/** 超级红海巨头老词黑名单（KD 95+，独立新站毫无胜算，常青频道必须过滤） */
const ULTRA_RED_OCEAN_RE =
  /^(bmi|bmr|gpa|grade|age|date|time|tip|loan|mortgage|compound interest|simple interest|percentage|discount|salary|paycheck|tax|calorie|scientific|fraction|standard deviation|auto loan|car loan|sales tax|vat|margin|profit|roi|inflation|retirement|investment|currency|unit|length|weight|temperature|area|volume|speed|binary|hex|rgb to hex|color|password|qr code|barcode|word|character|random number|stopwatch|timer|countdown|pdf to word|word to pdf|merge pdf|split pdf|compress pdf|jpg to pdf|pdf to jpg)\s*(calculator|converter|generator|counter|tool)?$/i;

/** 常见英语日常泛词/短语撞名拦截（避免 Rogue / Family Time / Penthouse 等词拿日常搜索量冒充游戏/工具热度） */
const GENERIC_COLLISION_RE =
  /^(rogue|echo|pulse|spark|drift|shift|bloom|shade|grace|faith|truth|peace|chaos|order|power|glory|honor|pride|trust|focus|logic|habit|orbit|prism|realm|vault|haven|oasis|abyss|nexus|apex|zenith|mirage|cipher|enigma|paradox|zen|family time|penthouse|the room|the house|day one|new world|last light|high life|good life|real life|first love|true love|bad luck|good luck|dark side|wild west|gold rush|ice age|stone age|time out|game over|level up|check in|sign in|log in|home run|free fire|open source)$/i;

/** 过时年份词拦截（当前已 2026 年底，过滤 2023/2024/2025/2026 旧年份词） */
const STALE_YEAR_RE = /\b(2022|2023|2024|2025|2026)\b/;

function isFreshIso(isoStr, hours) {
  if (!isoStr) return false;
  const ms = Date.parse(isoStr);
  return !Number.isNaN(ms) && (Date.now() - ms) / 3600_000 < hours;
}

function bjDayOf(isoStr) {
  const ms = isoStr ? Date.parse(isoStr) : Date.now();
  const safe = Number.isNaN(ms) ? Date.now() : ms;
  return new Date(safe + 8 * 3600_000).toISOString().slice(0, 10);
}

function isGenericCollision(term) {
  const s = normalizeKeyword(term);
  if (!s || s.length < 3) return true;
  if (GENERIC_COLLISION_RE.test(s)) return true;
  const words = s.split(" ").filter(Boolean);
  // 单个 5 字母以下的普通纯字母单词（无数字）极易与日常词汇撞名
  if (words.length === 1 && words[0].length <= 5 && !/\d/.test(words[0])) return true;
  return false;
}

/** 复用主站同款：批量拉取近 30 天 Google Trends vs GPTs（统一同分母 refAvg，确保最高 ≥ 日均） */
async function batchTrends30d(items, cfg, queryBuilder = (it) => it.keyword) {
  const out = new Map();
  if (!items.length) return out;

  const ref = cfg.trendsCompare || "GPTs";
  const geo = cfg.trendsDefaultGeo || "US";
  const session = await createSession(geo);

  for (let i = 0; i < items.length; i += 4) {
    if (isTrendsRateLimited()) {
      log("warn", "  Google Trends 触发熔断，本频道剩余词跳过 Trends（不影响 SERP 与域名）");
      break;
    }
    const chunk = items.slice(i, i + 4);
    const qMap = chunk.map((it) => ({ it, q: queryBuilder(it) }));
    const terms = [...qMap.map((x) => x.q), ref];
    try {
      const res = await fetchCompareGroup(session, terms, geo, {
        timeframe: TRENDS_TIMEFRAME,
        sampleEveryHours: 1,
      });
      const refSeries = res.seriesByTerm[ref] || [];
      const refAvg = refSeries.length
        ? Math.max(0.5, refSeries.reduce((a, b) => a + b, 0) / refSeries.length)
        : 1;

      for (const { it, q } of qMap) {
        const s = res.seriesByTerm[q] || [];
        const hasData = res.hasDataByTerm[q];
        const peak = s.length ? Math.max(...s) : 0;
        const avg = s.length ? s.reduce((a, b) => a + b, 0) / s.length : 0;
        const nz = s.filter((v) => v > 0).length;
        const nzRatio = s.length ? nz / s.length : 0;

        const tailLen = Math.min(7, Math.max(1, Math.floor(s.length / 3)));
        const head = s.slice(0, Math.max(1, s.length - tailLen));
        const tail = s.slice(-tailLen);
        const headAvg = head.reduce((a, b) => a + b, 0) / head.length;
        const tailAvg = tail.reduce((a, b) => a + b, 0) / tail.length;
        const slope = headAvg > 0 ? (tailAvg - headAvg) / headAvg : tailAvg > 0 ? 1 : 0;

        out.set(it.normKey, {
          ok: true,
          timeframe: TRENDS_TIMEFRAME,
          geo,
          ref,
          queryUsed: q,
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
    } catch (e) {
      log("warn", `  Trends 30d 组失败：${e.message}`);
    }
    if (i + 4 < items.length) await sleep(2200);
  }
  return out;
}

/**
 * 通用主站级校验管线：为任意隔离频道执行 去重锁定首次冒出时间 → 30d Trends → 抗毒丸 SERP → RDAP → 客观四档 → 🟢强验证 AI 卡
 */
async function runChannelVerifyPipeline({
  channelId,
  channelName,
  candidates,
  seenFile,
  outFile,
  aiOutDir,
  cfg,
  maxNewPerRun = 10,
  force = false,
  trendsQueryBuilder = (it) => it.keyword,
  serpQueryBuilder = (it) => it.keyword,
  extraRecordFields = (it) => ({}),
  maxKeepRecords = 60,
}) {
  const seen = readJson(seenFile, { updatedAt: null, entries: {} });
  const entries = seen.entries || {};
  const nowMs = Date.now();
  const ttlMs = SEEN_TTL_DAYS * 86400_000;

  const toVerify = [];
  let skippedCached = 0;

  for (const it of candidates) {
    if (!it || !it.normKey) continue;
    const prev = entries[it.normKey];
    const has30d = prev?.trends?.timeframe === TRENDS_TIMEFRAME && Array.isArray(prev?.trends?.series);
    const hasPoisonGuard = prev?.serp && typeof prev.serp.firstWordPoison === "boolean";
    const fresh = prev && prev.verifiedAt && nowMs - Date.parse(prev.verifiedAt) < ttlMs && has30d && hasPoisonGuard;
    if (fresh && !force) {
      // 同步刷新动态元信息（如距发售剩余天数 releaseInDays），但绝不改动 firstSeenAt
      entries[it.normKey].extra = { ...(prev.extra || {}), ...extraRecordFields(it) };
      skippedCached++;
      continue;
    }
    toVerify.push(it);
  }

  const batch = toVerify.slice(0, maxNewPerRun);
  log("info", `  [${channelName}] 候选 ${candidates.length} · 待检 ${toVerify.length} · 本轮实测 ${batch.length}（命中缓存 ${skippedCached}）`);

  const trendsMap = batch.length ? await batchTrends30d(batch, cfg, trendsQueryBuilder) : new Map();

  for (let i = 0; i < batch.length; i++) {
    const it = batch[i];
    const serpQuery = serpQueryBuilder(it);
    const serp = await analyzeToolSerp(serpQuery, { topN: 10, checkCerts: false });
    const trends = trendsMap.get(it.normKey) || { ok: false, timeframe: TRENDS_TIMEFRAME };
    const evalRes = evaluateOpportunity(it, serp, trends);

    let longtails = [];
    if (evalRes.light === "verified" || evalRes.light === "early") {
      longtails = await fetchGoogleAutocomplete(it.keyword, 6);
    }

    const prev = entries[it.normKey];
    const lockedFirstSeen = prev?.firstSeenAt || it.discoveredAt || iso();
    entries[it.normKey] = {
      firstSeenAt: lockedFirstSeen,
      firstSeenDay: bjDayOf(lockedFirstSeen),
      verifiedAt: iso(),
      item: it,
      serp,
      trends,
      eval: evalRes,
      longtails,
      extra: extraRecordFields(it),
      ai: prev?.ai || null,
    };

    log(
      evalRes.light === "verified" ? "ok" : evalRes.light === "early" ? "info" : "dim",
      `    [${i + 1}/${batch.length}] ${evalRes.objectiveTag} · ${it.keyword} | 30d峰:${trends.ratioPeak ?? 0}× | 专站:${serp.dedicatedCount} 大厂:${serp.giantCount} UGC:${serp.weakUgcCount}${serp.offTopic ? " ⚠️搜偏" : ""}`
    );

    if (i < batch.length - 1) await serpPause(1000);
  }

  // 重算近 KEEP_DAYS 天内全部记录 + 统一清洗 + 施加 AI 站型约束
  const recent = Object.values(entries)
    .filter((v) => v && v.verifiedAt && nowMs - Date.parse(v.verifiedAt) <= KEEP_DAYS * 86400_000)
    .map((v) => {
      if (v.serp && !v.serp.ok) v.serp.top5 = [];
      v.eval = evaluateOpportunity(v.item, v.serp, v.trends);
      if (v.ai) applyAiCard(v, v.ai);
      if (!v.firstSeenAt) v.firstSeenAt = v.item?.discoveredAt || v.verifiedAt;
      v.firstSeenDay = bjDayOf(v.firstSeenAt);
      return v;
    });

  // 仅对 🟢 强验证 标的生成 Gemini 建站决策卡（30 天缓存、极省额度）
  const verifiedOnly = recent.filter((r) => r.eval?.light === "verified");
  const aiStats = verifiedOnly.length
    ? await enrichWithAiDecisions(verifiedOnly, { outDir: aiOutDir, force: false })
    : { mode: "idle", cached: 0, generated: 0 };
  for (const r of verifiedOnly) {
    if (r.ai && entries[r.item.normKey]) entries[r.item.normKey].ai = r.ai;
  }

  // 默认排序：最新冒出日期倒序 → 同日内按客观四档（🟢>🔵>🟡>🔴）→ 30d Trends 峰值倒序 → 精确冒出时间倒序
  recent.sort((a, b) => {
    const dc = String(b.firstSeenDay || "").localeCompare(String(a.firstSeenDay || ""));
    if (dc !== 0) return dc;
    const tr = (b.eval?.tierRank ?? 0) - (a.eval?.tierRank ?? 0);
    if (tr !== 0) return tr;
    const tp = (b.trends?.ratioPeak || 0) - (a.trends?.ratioPeak || 0);
    if (tp !== 0) return tp;
    return String(b.firstSeenAt || "").localeCompare(String(a.firstSeenAt || ""));
  });

  const records = recent.slice(0, maxKeepRecords);

  // 清理 45 天前旧缓存
  for (const [k, v] of Object.entries(entries)) {
    if (v?.verifiedAt && nowMs - Date.parse(v.verifiedAt) > 45 * 86400_000) delete entries[k];
  }
  writeJson(seenFile, { updatedAt: iso(), entries }, true);

  const counts = {
    verified: records.filter((r) => r.eval?.light === "verified").length,
    early: records.filter((r) => r.eval?.light === "early").length,
    contested: records.filter((r) => r.eval?.light === "contested").length,
    skip: records.filter((r) => r.eval?.light === "skip").length,
  };

  const payload = {
    channel: channelId,
    generatedAt: iso(),
    runDate: recentBeijingDays(1)[0],
    timeframe: TRENDS_TIMEFRAME,
    aiStats,
    total: records.length,
    counts,
    records,
  };
  writeJson(outFile, payload, true);
  log(
    "ok",
    `  [${channelName}] 输出 ${records.length} 组：🟢强验证 ${counts.verified} · 🔵早期信号 ${counts.early} · 🟡竞争/复核 ${counts.contested} · 🔴跳过 ${counts.skip}`
  );
  return payload;
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 频道 A：🛠️ 欧美常青工具矿场（剔除 KD 95+ 红海巨头词 & 过期年份，专留 3~5 词细分工具）
 * ═══════════════════════════════════════════════════════════════════════════ */
async function gatherEvergreenCandidates(cfg) {
  const [sitemapItems, autoItems] = await Promise.all([
    fetchNonAiToolSitemaps(cfg, { force: false }).catch((e) => {
      log("warn", `  非AI标杆站 Sitemap 跳过：${e.message}`);
      return [];
    }),
    discoverAutocompleteLeads(cfg, { maxRoots: 40 }).catch((e) => {
      log("warn", `  词根 Autocomplete 跳过：${e.message}`);
      return [];
    }),
  ]);

  const byKey = new Map();
  const push = (raw, kind) => {
    const kw = String(raw?.term || "").trim().toLowerCase();
    const normKey = normalizeKeyword(kw);
    if (!kw || !normKey || kw.length < 8 || kw.length > 52) return;
    if (STALE_YEAR_RE.test(kw)) return;            // 剔除过期 2022~2026 年份词
    if (ULTRA_RED_OCEAN_RE.test(kw)) return;       // 剔除 bmi/mortgage/gpa/grade 等 KD 95+ 超级红海大词
    if (isGenericCollision(kw)) return;

    const words = normKey.split(" ").filter(Boolean);
    // 专留 3~6 词细分长尾工具（2 词泛工具大概率红海，除非含具体细分品牌/场景如 etsy/shopify/tiktok/2027）
    if (words.length < 3 && !/\b(etsy|shopify|tiktok|ebay|stripe|paypal|amazon|airbnb|uber|2027|svg|webp|heic|json|yaml|cron|regex)\b/i.test(kw)) {
      return;
    }

    if (byKey.has(normKey)) return;
    const nowIso = iso();
    byKey.set(normKey, {
      id: `eg:${normKey}`,
      normKey,
      day: bjDayOf(raw.lastmod || nowIso),
      discoveredAt: raw.lastmod ? `${raw.lastmod}T12:00:00+08:00` : nowIso,
      source: kind === "sitemap" ? "evergreen_sitemap" : "evergreen_autocomplete",
      sources: [kind === "sitemap" ? "evergreen_sitemap" : "evergreen_autocomplete"],
      dualSignal: (raw.sitemapResonance || 1) >= 2,
      tier: kind === "sitemap" ? `🏛️ ${raw.source || "5大标杆站"}` : `💡 ${raw.category || "高单价词根"}`,
      keyword: kw,
      summary: raw.summary || `${raw.source || "常青工具词根"} 挖掘的高商业单价细分实用工具`,
      growthText: (raw.sitemapResonance || 1) >= 2 ? `${raw.sitemapResonance}站共振` : "细分常青",
      growthPct: null,
      direction: "常青稳态",
      category: "常青实用工具",
      confidence: 75,
      detailUrl: raw.url || null,
      webcafeUrl: null,
      subKind: kind,
    });
  };

  for (const s of sitemapItems || []) push(s, "sitemap");
  for (const a of autoItems || []) push(a, "autocomplete");

  const list = Array.from(byKey.values());
  // 交替混排标杆站细分工具与词根裂变，确保两端都有新鲜供给
  const sArr = list.filter((x) => x.subKind === "sitemap");
  const aArr = list.filter((x) => x.subKind === "autocomplete");
  const mixed = [];
  const maxLen = Math.max(sArr.length, aArr.length);
  for (let i = 0; i < maxLen; i++) {
    if (sArr[i]) mixed.push(sArr[i]);
    if (aArr[i]) mixed.push(aArr[i]);
  }
  return mixed.slice(0, 40);
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 频道 B：🎮 H5 小游戏 + 未发售潜伏新游（100% 独立云端直采，不依赖本地旧文件）
 * ═══════════════════════════════════════════════════════════════════════════ */
async function fetchJsonSafe(url, timeoutMs = 12000) {
  const r = await fetch(url, {
    headers: { "user-agent": UA, accept: "application/json,text/plain,*/*" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return await r.json();
}

async function gatherGamesCandidates(cfg) {
  const out = [];
  const seenKey = new Set();

  // 1) 未发售潜伏新游（独立直调 buildWatchlist，关闭旧 compare/serp 防止阻塞，统一交由主站校验内核跑！）
  try {
    const lightCfg = {
      ...cfg,
      watchlist: {
        ...(cfg.watchlist || {}),
        serpCheck: { ...(cfg.watchlist?.serpCheck || {}), enabled: false },
        compare: { ...(cfg.watchlist?.compare || {}), enabled: false },
      },
    };
    const wl = await buildWatchlist(lightCfg, null);
    const items = (wl?.items || [])
      .filter((x) => x && x.name && !isGenericCollision(x.name))
      .filter((x) => x.releaseInDays == null || (x.releaseInDays >= 0 && x.releaseInDays <= 60))
      .sort((a, b) => {
        // 距发售 1~30 天最黄金窗口优先，再按榜单排位
        const dA = a.releaseInDays != null && a.releaseInDays <= 30 ? a.releaseInDays : 999;
        const dB = b.releaseInDays != null && b.releaseInDays <= 30 ? b.releaseInDays : 999;
        if (dA !== dB) return dA - dB;
        return (a.rank || 999) - (b.rank || 999);
      })
      .slice(0, 20);

    for (const x of items) {
      const nk = normalizeKeyword(x.name);
      if (!nk || seenKey.has(nk)) continue;
      seenKey.add(nk);
      const disc = x.firstSeen || iso();
      out.push({
        id: `gm-up:${nk}`,
        normKey: nk,
        day: bjDayOf(disc),
        discoveredAt: disc,
        source: "game_upcoming",
        sources: ["game_upcoming"],
        dualSignal: Boolean(x.demo),
        tier: `🚀 ${String(x.source || "steam").toUpperCase()} 潜伏${x.rank ? " #" + x.rank : ""}`,
        keyword: x.name,
        summary: `${x.list || "即将发售榜单"} · 预计发售 ${x.released || "TBD"}${x.releaseInDays != null ? `（距发售 ${x.releaseInDays} 天）` : ""}${x.genres?.length ? ` · ${x.genres.slice(0, 3).join("/")}` : ""}`,
        growthText: x.releaseInDays != null ? `距发售 ${x.releaseInDays} 天` : "未发售",
        growthPct: null,
        direction: "发售前窗口",
        category: "游戏攻略/工具站",
        confidence: 75,
        detailUrl: x.url || x.links?.page || null,
        webcafeUrl: null,
        gameMeta: {
          subKind: "upcoming",
          platform: x.source || "steam",
          rank: x.rank ?? null,
          released: x.released || "TBD",
          releaseInDays: x.releaseInDays ?? null,
          genres: (x.genres || []).slice(0, 3),
          demo: Boolean(x.demo),
        },
      });
    }
  } catch (e) {
    log("warn", `  潜伏新游直采跳过：${e.message}`);
  }

  // 2) H5 合法分发小游戏（直接调 GameDistribution + GameMonetize 官方公开 JSON API，毫秒级拿最新合法 iframe）
  const h5Sources = [
    {
      name: "GameMonetize",
      url: "https://gamemonetize.com/feed.php?format=0&num=25&page=1",
      parse: (arr) =>
        (Array.isArray(arr) ? arr : []).map((g) => ({
          name: g.title,
          iframeUrl: g.url,
          pageUrl: g.url,
          category: g.category || "H5",
          desc: g.description || "",
        })),
    },
    {
      name: "GameDistribution",
      url: "https://catalog.api.gamedistribution.com/api/v2.0/rss/All/?collection=all&categories=All&tags=All&subType=all&type=all&mobile=all&rewarded=all&amount=25&page=1&format=json",
      parse: (arr) =>
        (Array.isArray(arr) ? arr : []).map((g) => ({
          name: g.Title,
          iframeUrl: g.Url,
          pageUrl: g.Url,
          category: Array.isArray(g.Category) ? g.Category[0] : "H5",
          desc: g.Description || "",
        })),
    },
  ];

  for (const src of h5Sources) {
    try {
      const raw = await fetchJsonSafe(src.url, 12000);
      const parsed = src.parse(raw).filter((g) => g.name && !isGenericCollision(g.name));
      for (const g of parsed.slice(0, 12)) {
        const nk = normalizeKeyword(g.name);
        if (!nk || seenKey.has(nk)) continue;
        seenKey.add(nk);
        const nowIso = iso();
        out.push({
          id: `gm-h5:${nk}`,
          normKey: nk,
          day: bjDayOf(nowIso),
          discoveredAt: nowIso,
          source: "game_h5",
          sources: ["game_h5"],
          dualSignal: false,
          tier: `🕹️ ${src.name} 合法 iframe`,
          keyword: String(g.name).trim(),
          summary: String(g.desc || `${src.name} 新上架可合法嵌入 H5 小游戏`).slice(0, 130),
          growthText: "H5 新游",
          growthPct: null,
          direction: "新上架",
          category: "游戏攻略/工具站",
          confidence: 70,
          detailUrl: g.pageUrl || null,
          webcafeUrl: null,
          gameMeta: {
            subKind: "h5",
            platform: src.name,
            iframeUrl: g.iframeUrl || "",
            iframeProvider: src.name,
            canIframe: Boolean(g.iframeUrl),
            genres: g.category ? [g.category] : [],
          },
        });
      }
    } catch (e) {
      log("warn", `  H5 源 ${src.name} 跳过：${e.message}`);
    }
  }

  // 交替混排潜伏新游与 H5 新游，保证每轮两者均衡实测
  const ups = out.filter((x) => x.gameMeta?.subKind === "upcoming");
  const h5s = out.filter((x) => x.gameMeta?.subKind === "h5");
  const mixed = [];
  for (let i = 0; i < Math.max(ups.length, h5s.length); i++) {
    if (ups[i]) mixed.push(ups[i]);
    if (h5s[i]) mixed.push(h5s[i]);
  }
  return mixed.slice(0, 36);
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 频道 C：⚔️ 反超挑战者（彻底剥离游戏词，纯聚焦新兴独立工具与 AI 新模型）
 * ═══════════════════════════════════════════════════════════════════════════ */
async function fetchTextSafe(url, timeoutMs = 15000) {
  const r = await fetch(url, {
    headers: { "user-agent": UA, accept: "text/html,application/xml,application/json,*/*" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return await r.text();
}

async function gatherChallengerCandidates() {
  const out = [];
  const seenKey = new Set();

  const add = (kw, sourceLabel, url, summary, discoveredAt = iso(), category = "新兴工具/AI模型") => {
    const clean = String(kw || "").replace(/\s+/g, " ").trim();
    const nk = normalizeKeyword(clean);
    if (!nk || seenKey.has(nk) || clean.length < 4 || clean.length > 48) return;
    if (isGenericCollision(clean)) return;
    // 彻底过滤游戏词，保证与 Tab 3 零重叠
    if (/\b(game|games|roblox|steam|minecraft|simulator|obby|tycoon|rpg|clicker|shooter)\b/i.test(clean)) return;
    seenKey.add(nk);
    out.push({
      id: `ch:${nk}`,
      normKey: nk,
      day: bjDayOf(discoveredAt),
      discoveredAt,
      source: "challenger_new",
      sources: ["challenger_new"],
      dualSignal: false,
      tier: `⚔️ ${sourceLabel}`,
      keyword: clean.toLowerCase(),
      summary: String(summary || `${sourceLabel} 新发现的独立工具/模型`).slice(0, 150),
      growthText: "新站/新模型",
      growthPct: null,
      direction: "新起量",
      category,
      confidence: 72,
      detailUrl: url || null,
      webcafeUrl: null,
      challengerSource: sourceLabel,
    });
  };

  // 1) OpenRouter 最新上架 AI 模型（公开免 Key JSON，按发布时间倒序）
  try {
    const j = await fetchJsonSafe("https://openrouter.ai/api/v1/models", 12000);
    const models = (j?.data || [])
      .filter((m) => m && m.id && m.created)
      .sort((a, b) => Number(b.created || 0) - Number(a.created || 0))
      .slice(0, 14);
    for (const m of models) {
      const rawName = String(m.name || m.id.split("/").pop() || "")
        .replace(/^[^:]+:\s*/, "")
        .replace(/\s*\((?:free|beta|preview|batch|tee|exacto|extended|nitro|floor|thinking|online)\)\s*$/gi, "")
        .trim();
      const ts = m.created ? new Date(Number(m.created) * 1000).toISOString() : iso();
      add(rawName, "OpenRouter 新模型", `https://openrouter.ai/${m.id}`, `OpenRouter 新上架模型（${m.id}），可做定价计算/提示词/对比衍生页`, ts, "新模型落地页");
    }
  } catch (e) {
    log("warn", `  OpenRouter 跳过：${e.message}`);
  }

  // 2) Toolify 最新工具 Sitemap 分片（直接从末尾抓最新收录工具）
  try {
    const idxXml = await fetchTextSafe("https://www.toolify.ai/sitemap.xml", 14000);
    const shards = [...idxXml.matchAll(/<loc>\s*(https:\/\/www\.toolify\.ai\/sitemap_tools_\d+\.xml)\s*<\/loc>/gi)].map((m) => m[1]);
    if (shards.length) {
      const shardXml = await fetchTextSafe(shards[shards.length - 1], 16000);
      const locs = [...shardXml.matchAll(/<loc>\s*(https:\/\/www\.toolify\.ai\/tool\/([a-z0-9-]+))\s*<\/loc>/gi)];
      for (const m of locs.slice(-14).reverse()) {
        const term = m[2].replace(/-/g, " ").trim();
        add(term, "Toolify 新收录", m[1], "Toolify 最新工具分片收录产品，反查独立小站可反超机会");
      }
    }
  } catch (e) {
    log("warn", `  Toolify 跳过：${e.message}`);
  }

  // 3) Futurepedia 最新收录工具 Sitemap
  try {
    const fpXml = await fetchTextSafe("https://www.futurepedia.io/sitemap_tools.xml", 14000);
    const locs = [...fpXml.matchAll(/<loc>\s*(https:\/\/www\.futurepedia\.io\/tool\/([a-z0-9-]+))\s*<\/loc>/gi)];
    for (const m of locs.slice(-12).reverse()) {
      const term = m[2].replace(/-/g, " ").trim();
      add(term, "Futurepedia 新收录", m[1], "Futurepedia 新收录 AI 工具，适合做轻量免费替代品或教程对比页");
    }
  } catch (e) {
    log("warn", `  Futurepedia 跳过：${e.message}`);
  }

  // 4) Show HN 最新工具产品（Algolia 公开免费 API）
  try {
    const hn = await fetchJsonSafe("https://hn.algolia.com/api/v1/search_by_date?tags=show_hn&hitsPerPage=20", 10000);
    for (const hit of hn?.hits || []) {
      const title = String(hit.title || "").replace(/^Show HN:\s*/i, "").trim();
      // 提取 "ProductName – short description" 里的产品名
      const name = title.split(/\s*[–—\-:|]\s*/)[0].trim();
      if (!name || name.split(/\s+/).length > 4) continue;
      if ((hit.points || 0) < 5) continue;
      add(
        name,
        "Show HN 新产品",
        hit.url || `https://news.ycombinator.com/item?id=${hit.objectID}`,
        title,
        hit.created_at || iso(),
        "新兴独立工具"
      );
    }
  } catch (e) {
    log("warn", `  Show HN 跳过：${e.message}`);
  }

  // 4 源轮转交替混排，确保每轮增量名额均匀覆盖 OpenRouter / Toolify / Futurepedia / Show HN
  const groups = [
    out.filter((x) => x.challengerSource === "OpenRouter 新模型"),
    out.filter((x) => x.challengerSource === "Toolify 新收录"),
    out.filter((x) => x.challengerSource === "Futurepedia 新收录"),
    out.filter((x) => x.challengerSource === "Show HN 新产品"),
  ];
  const mixed = [];
  const maxLen = Math.max(0, ...groups.map((g) => g.length));
  for (let i = 0; i < maxLen; i++) {
    for (const g of groups) {
      if (g[i]) mixed.push(g[i]);
    }
  }
  return mixed.slice(0, 36);
}

function copyChannelsToDist(channelsDir) {
  const distDataDir = path.join(ROOT, "dist-trend-verify", "data");
  ensureDir(distDataDir);
  let copied = 0;
  for (const name of ["evergreen-tools.json", "games-radar.json", "challengers.json"]) {
    const src = path.join(channelsDir, name);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(distDataDir, name));
      copied++;
    }
  }
  log("ok", `已同步 ${copied} 个主站级隔离频道数据至 ${distDataDir}`);
}

async function main() {
  const t0 = Date.now();
  const cfg = loadConfig();
  const args = parseArgs();
  const force = !!args.force;
  const only = args.only ? String(args.only).toLowerCase() : "";
  const shouldBuildSite = !!args["build-site"];
  const maxPerChannel = Math.max(1, Number(args.max) || 10);

  const rootOutDir = dataPath(cfg, "trend-verify");
  const channelsDir = path.join(rootOutDir, "channels");
  ensureDir(channelsDir);

  log("info", `===== 三大隔离扩展频道（主站级全校验引擎）启动 · 每频道增量上限 ${maxPerChannel} =====`);

  // ── 频道 A：🛠️ 欧美常青工具矿场 ──
  if (!only || only === "evergreen") {
    const outFile = path.join(channelsDir, "evergreen-tools.json");
    const prev = readJson(outFile, null);
    if (!force && prev && prev.timeframe === TRENDS_TIMEFRAME && isFreshIso(prev.generatedAt, CHANNEL_COOLDOWN_H) && (prev.records || []).length > 0) {
      log("dim", `  [欧美常青工具矿场] 命中 ${CHANNEL_COOLDOWN_H}h 冷却缓存（${prev.records.length} 组）`);
    } else {
      try {
        const cands = await gatherEvergreenCandidates(cfg);
        await runChannelVerifyPipeline({
          channelId: "evergreen_tools",
          channelName: "欧美常青工具矿场",
          candidates: cands,
          seenFile: path.join(channelsDir, "evergreen-seen.json"),
          outFile,
          aiOutDir: rootOutDir,
          cfg,
          maxNewPerRun: maxPerChannel,
          force,
          extraRecordFields: (it) => ({ subKind: it.subKind }),
        });
      } catch (e) {
        log("warn", `[欧美常青工具矿场] 异常隔离跳过：${e.message}`);
      }
    }
  }

  // ── 频道 B：🎮 H5 & 潜伏新游 ──
  if (!only || only === "games") {
    const outFile = path.join(channelsDir, "games-radar.json");
    const prev = readJson(outFile, null);
    if (!force && prev && prev.timeframe === TRENDS_TIMEFRAME && isFreshIso(prev.generatedAt, CHANNEL_COOLDOWN_H) && (prev.records || []).length > 0) {
      log("dim", `  [H5 & 潜伏新游] 命中 ${CHANNEL_COOLDOWN_H}h 冷却缓存（${prev.records.length} 组）`);
    } else {
      try {
        const cands = await gatherGamesCandidates(cfg);
        await runChannelVerifyPipeline({
          channelId: "games_radar",
          channelName: "H5 & 潜伏新游",
          candidates: cands,
          seenFile: path.join(channelsDir, "games-seen.json"),
          outFile,
          aiOutDir: rootOutDir,
          cfg,
          maxNewPerRun: maxPerChannel,
          force,
          // 游戏名查 Trends 自动带消歧后缀，SERP 查 wiki/codes 攻略竞争度
          trendsQueryBuilder: (it) => (/\bgame\b/i.test(it.keyword) ? it.keyword : `${it.keyword} game`),
          serpQueryBuilder: (it) =>
            it.gameMeta?.subKind === "upcoming" ? `${it.keyword} wiki` : `${it.keyword} game`,
          extraRecordFields: (it) => it.gameMeta || {},
        });
      } catch (e) {
        log("warn", `[H5 & 潜伏新游] 异常隔离跳过：${e.message}`);
      }
    }
  }

  // ── 频道 C：⚔️ 反超挑战者 ──
  if (!only || only === "challengers") {
    const outFile = path.join(channelsDir, "challengers.json");
    const prev = readJson(outFile, null);
    if (!force && prev && prev.timeframe === TRENDS_TIMEFRAME && isFreshIso(prev.generatedAt, CHANNEL_COOLDOWN_H) && (prev.records || []).length > 0) {
      log("dim", `  [反超挑战者] 命中 ${CHANNEL_COOLDOWN_H}h 冷却缓存（${prev.records.length} 组）`);
    } else {
      try {
        const cands = await gatherChallengerCandidates();
        await runChannelVerifyPipeline({
          channelId: "challengers",
          channelName: "反超挑战者",
          candidates: cands,
          seenFile: path.join(channelsDir, "challengers-seen.json"),
          outFile,
          aiOutDir: rootOutDir,
          cfg,
          maxNewPerRun: maxPerChannel,
          force,
          extraRecordFields: (it) => ({ challengerSource: it.challengerSource }),
        });
      } catch (e) {
        log("warn", `[反超挑战者] 异常隔离跳过：${e.message}`);
      }
    }
  }

  if (shouldBuildSite) {
    copyChannelsToDist(channelsDir);
  }

  log("ok", `三大隔离频道全部完成（总耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s）`);
}

main().catch((e) => {
  log("err", `隔离频道执行失败：${e.stack || e.message}`);
  process.exit(1);
});

/**
 * trend.delivery 全量数据源抓取与解析模块（去掉原作者 filter=high 偏见，按四大赛道自主捞宝）
 *
 * 抓取范围：
 *   1. 全量首页卡片（?day=YYYY-MM-DD&mediaDay=YYYY-MM-DD，不带 filter=high），一次提取当天全部一/二/三梯队（每日 50~130 词）
 *   2. 保留全部「第一梯队」词 + 从「第二/三梯队」中主动捞出被原作者过滤掉的「纯前端工具 / 教育生成器 / 新模型 / 游戏工具与小游戏」
 *   3. Media.io 每日新增页面 URL slug 还原词
 *   4. 仅对入围的高优词并发补拉详情页以获取 webcafeUrl 与 dedicatedPages（兼顾全量与极速）
 */
import { log, retry, sleep, pMap } from "./util.mjs";

const BASE = "https://trend.delivery";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

function decodeHtml(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .trim();
}

function stripTags(html) {
  return decodeHtml(String(html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " "));
}

export function recentBeijingDays(days = 3, baseDate = new Date()) {
  const n = Math.max(1, Math.min(30, Number(days) || 3));
  const out = [];
  const bjNowMs = baseDate.getTime() + 8 * 3600_000;
  for (let i = 0; i < n; i++) {
    const d = new Date(bjNowMs - i * 86400_000);
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

async function fetchHtml(url) {
  return retry(
    async () => {
      const r = await fetch(url, {
        headers: {
          "user-agent": UA,
          "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
        },
        signal: AbortSignal.timeout(18000),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.text();
    },
    { retries: 2, base: 1000, label: `GET ${url}` }
  );
}

function htmlToLines(html) {
  const cleaned = String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/section|\/article|\/header|\/span|\/a)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return cleaned
    .split(/\n+/)
    .map((s) => decodeHtml(s).replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function parsePct(str) {
  const m = String(str || "").match(/([+-]?\d+(?:\.\d+)?)\s*%/);
  return m ? Number(m[1]) : null;
}

function parseBeijingTime(day, timeText) {
  // 尝试解析 "12月28日 14:15" 或 "2026-12-28 14:15" 为 ISO UTC 字符串
  const m = String(timeText || "").match(/(?:(\d{4})[-/年])?(\d{1,2})[-/月](\d{1,2})日?\s*(\d{1,2}):(\d{2})/);
  if (m) {
    const year = m[1] ? Number(m[1]) : Number(String(day || "2026").slice(0, 4)) || 2026;
    const mon = String(Number(m[2])).padStart(2, "0");
    const d = String(Number(m[3])).padStart(2, "0");
    const hh = String(Number(m[4])).padStart(2, "0");
    const mm = String(Number(m[5])).padStart(2, "0");
    const parsed = new Date(`${year}-${mon}-${d}T${hh}:${mm}:00+08:00`);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(day || ""))) {
    const parsed = new Date(`${day}T12:00:00+08:00`);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return new Date().toISOString();
}

/** 归一化关键词，用于跨天/跨源去重 */
export function normalizeKeyword(kw) {
  return String(kw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/['"`]+/g, "")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 从未过滤首页 HTML 中一次性提取全部卡片（含一/二/三梯队），无需逐页点击详情 */
function extractAllHomeCards(html, day) {
  const body = String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "");

  const cards = [];
  const seen = new Set();
  for (const m of body.matchAll(/<a[^>]+href="(\/trends\/[a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = m[1];
    if (seen.has(href)) continue;
    seen.add(href);

    const lines = htmlToLines(m[2]);
    if (!lines.length) continue;

    // 典型行序: ["02", "crop pdf online free pdf cropper", "哥飞新词", "第三梯队", "在线免费PDF裁剪...", "在线工具", "做PDF裁剪...", "最后出现于 12月28日...", "+11%", "上升中", "→"]
    const tierIdx = lines.findIndex((l) => /^(第一梯队|第二梯队|第三梯队)$/.test(l));
    if (tierIdx < 0) continue;
    const tier = lines[tierIdx];

    // 找关键词：跳过纯数字序号和 "哥飞新词"，并剥离可能粘连在同一行尾部的 UI 标签
    const beforeTier = lines
      .slice(0, tierIdx)
      .filter((l) => !/^\d+$/.test(l) && l !== "哥飞新词");
    const keyword = String(beforeTier[0] || "")
      .replace(/\s*(?:哥飞新词|第一梯队|第二梯队|第三梯队)\s*$/g, "")
      .trim();
    if (!keyword || keyword.length < 2) continue;

    const afterTier = lines.slice(tierIdx + 1).filter((l) => l !== "→" && l !== "↗");
    const summary = afterTier[0] || "";
    const category = afterTier[1] && !afterTier[1].startsWith("最后出现于") ? afterTier[1] : "未分类";
    const toolIdea =
      afterTier[2] && !afterTier[2].startsWith("最后出现于") && !/^[+-]?\d+%|^—$/.test(afterTier[2])
        ? afterTier[2]
        : "";

    const rawText = afterTier.join(" ");
    const growthMatch = rawText.match(/([+-]\d+(?:\.\d+)?%)/);
    const growthText = growthMatch ? growthMatch[1] : "—";
    const growthPct = parsePct(growthText);
    const dirMatch = rawText.match(/(上升中|高位|回落中|已明显回落|新起量|未知)/);
    const direction = dirMatch ? dirMatch[1] : "未知";
    const timeMatch = rawText.match(/(\d{1,2}月\d{1,2}日\s*\d{1,2}:\d{2})/);
    const collectedAt = timeMatch ? timeMatch[1] : day;
    const discoveredAt = parseBeijingTime(day, collectedAt);

    const uuid = href.split("/trends/")[1] || keyword;
    const isTier1 = tier === "第一梯队";
    cards.push({
      id: `td:${uuid}`,
      day,
      discoveredAt,
      source: isTier1 ? "trend_delivery_tier1" : "trend_delivery_unfiltered",
      sources: [isTier1 ? "trend_delivery_tier1" : "trend_delivery_unfiltered"],
      tier,
      keyword,
      summary,
      growthText,
      growthPct,
      collectedAt,
      direction,
      category,
      confidence: isTier1 ? 75 : tier === "第二梯队" ? 68 : 60,
      whyTier: isTier1 ? "入选 trend.delivery 第一梯队" : `原站标为${tier}（[${category}]），按你的四大赛道重新捞回校验`,
      verifyChecklist: "",
      riskAndTiming: "",
      upstreamDedicatedPages: null,
      toolIdea,
      detailPath: href,
      detailUrl: `${BASE}${href}`,
      webcafeUrl: null,
    });
  }
  return cards;
}

/** 判断原站第二/三梯队词是否属于“被原作者过滤掉的纯工具/教育生成器/新模型/游戏宝藏词” */
function isUnfilteredGem(card) {
  if (card.tier === "第一梯队") return true;
  if (/已明显回落|回落中/.test(card.direction || "")) return false;

  const text = `${card.keyword} ${card.category} ${card.summary} ${card.toolIdea}`.toLowerCase();
  // 排除纯百科/纯定义/纯新闻词（无交互工具形态）
  if (/教育信息词|百科|新闻|定义|意思|歌词/.test(card.category) && !/工具|生成器|计算器|转换|游戏|worksheet|generator|calculator|converter/.test(text)) {
    return false;
  }

  // 第二梯队（新模型落地页）优先保留
  if (card.tier === "第二梯队") return true;

  // 第三梯队：精准打捞四大赛道可做工具站/游戏站的词
  const toolOrGameSignal =
    /在线工具|教育工具|生成器|转换|计算|裁剪|条码|宾果|小游戏|在线游戏|游戏|攻略|模板工具|纯前端|canvas|pdf-lib|jsbarcode|新模型/.test(
      `${card.category} ${card.summary} ${card.toolIdea}`
    ) ||
    /\b(generator|converter|calculator|cropper|compressor|resizer|editor|maker|builder|remover|checker|tester|counter|timer|picker|worksheet|bingo|quiz|trivia|simulator|game|codes|tier list|wiki|mod|pdf|barcode|qr|svg|webp|mp3|mp4|json|csv|regex|font|color|palette|wrapped|downloader)\b/i.test(
      card.keyword
    );

  return toolOrGameSignal;
}

/** 提取某天的 Media.io Explore Zone 新增链接并还原为英文词 */
function extractMediaIoItems(html, day) {
  const urls = new Set();
  for (const m of html.matchAll(/href="(https:\/\/www\.media\.io\/ai\/explore\/zone\/[^"?#]+)"/gi)) {
    urls.add(m[1]);
  }
  const items = [];
  for (const url of urls) {
    const slug = url.replace(/\/+$/, "").split("/").pop() || "";
    if (!slug) continue;
    const keyword = slug
      .replace(/\.html?$/i, "")
      .replace(/[-_]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    if (!keyword || keyword.length < 3) continue;
    items.push({
      id: `mediaio:${slug.toLowerCase()}`,
      day,
      discoveredAt: parseBeijingTime(day, ""),
      source: "media_io_new",
      sources: ["media_io_new"],
      tier: "Media.io 新增",
      keyword,
      summary: `Media.io Explore Zone 新增热点专题页（/${slug}）`,
      growthText: "大厂上新",
      growthPct: null,
      collectedAt: day,
      direction: "上升中",
      category: "AI 病毒玩法/模板",
      confidence: 70,
      whyTier: "头部工具大站 Media.io 刚刚上线的 Explore Zone 新页面，表明该玩法已在社媒起量",
      verifyChecklist: "检查前排是否只有 Media.io 与社媒视频，评估用轻量工具/提示词页错位切入",
      riskAndTiming: "部分节日/社媒玩法周期较短，优先发母站子页快速收录",
      upstreamDedicatedPages: null,
      toolIdea: `参考 ${url} 的玩法意图，提供更轻量的免费模板/提示词或纯前端交互页`,
      detailUrl: url,
      webcafeUrl: null,
    });
  }
  return items;
}

/** 解析单个 /trends/<uuid> 详情页，补全 webcafeUrl、dedicatedPages、verifyChecklist 等字段 */
export function parseTrendDetailHtml(html, baseCard) {
  const body = String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "");

  const h1Match = body.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const keyword = ((h1Match ? stripTags(h1Match[1]) : "") || baseCard?.keyword || "")
    .replace(/\s*(?:哥飞新词|第一梯队|第二梯队|第三梯队)\s*$/g, "")
    .trim();
  if (!keyword) return baseCard || null;

  const webcafeUrl = body.match(/href="(https:\/\/new\.web\.cafe\/keywords\/[^"]+)"/i)?.[1] || null;
  const lines = htmlToLines(body);

  const findAfter = (label, maxLook = 3) => {
    const idx = lines.findIndex((l) => l === label || l.startsWith(label));
    if (idx < 0) return "";
    if (lines[idx].length > label.length && lines[idx].startsWith(label)) {
      const rest = lines[idx].slice(label.length).replace(/^[:：\s]+/, "").trim();
      if (rest) return rest;
    }
    for (let k = 1; k <= maxLook && idx + k < lines.length; k++) {
      const v = lines[idx + k];
      if (v && v !== "→" && v !== "↗") return v;
    }
    return "";
  };

  const tier = lines.find((l) => /^(第一梯队|第二梯队|第三梯队)$/.test(l)) || baseCard?.tier || "第一梯队";
  const kwIdx = lines.findIndex((l) => l === keyword);
  const summary =
    (kwIdx >= 0 && kwIdx + 1 < lines.length && !/^(近期涨幅|采集于|热度走势|—|[+-]?\d+%)/.test(lines[kwIdx + 1])
      ? lines[kwIdx + 1]
      : "") || baseCard?.summary || "";

  const growthLabelIdx = lines.findIndex((l) => l === "近期涨幅");
  const growthText = (growthLabelIdx > 0 ? lines[growthLabelIdx - 1] : "") || baseCard?.growthText || "—";
  const growthPct = parsePct(growthText);
  const collectedAt = findAfter("采集于", 2) || baseCard?.collectedAt || "";
  const discoveredAt = parseBeijingTime(baseCard?.day, collectedAt) || baseCard?.discoveredAt;
  const directionRaw = lines.find((l) => l.startsWith("走势：") || l.startsWith("走势:")) || "";
  const direction = directionRaw.replace(/^走势[:：]\s*/, "").trim() || baseCard?.direction || "未知";
  const category = findAfter("分类：", 2) || findAfter("分类:", 2) || baseCard?.category || "未分类";
  const confText = findAfter("置信度：", 2) || findAfter("置信度:", 2) || "";
  const confidence = parsePct(confText) ?? baseCard?.confidence ?? 70;

  const whyTier = findAfter("为什么是这一档", 2) || baseCard?.whyTier || "";
  const verifyChecklist = findAfter("动手前先验证", 2) || "";
  const riskAndTiming = findAfter("风险与时效", 2) || "";
  const dedMatch = `${whyTier} ${verifyChecklist} ${riskAndTiming}`.match(/dedicatedPages\s*[=:：]?\s*(\d+)/i);
  const upstreamDedicatedPages = dedMatch ? Number(dedMatch[1]) : null;

  const ideaIdx = lines.findIndex((l) => l === "怎么做");
  let toolIdea = baseCard?.toolIdea || "";
  if (ideaIdx >= 0) {
    const parts = [];
    for (let k = ideaIdx + 1; k < Math.min(lines.length, ideaIdx + 12); k++) {
      const line = lines[k];
      if (/^(→|WEB\.CAFE|查看原始数据|↗)/.test(line)) break;
      if (/^\d+$/.test(line)) continue;
      parts.push(line);
    }
    if (parts.length) toolIdea = parts.join("；");
  }

  return {
    ...baseCard,
    tier,
    keyword,
    summary,
    growthText,
    growthPct,
    collectedAt,
    discoveredAt,
    direction,
    category,
    confidence,
    whyTier,
    verifyChecklist,
    riskAndTiming,
    upstreamDedicatedPages,
    toolIdea,
    webcafeUrl,
  };
}

/**
 * 抓取指定日期列表的 trend.delivery 全量候选词（默认去掉 filter=high，自主按四大赛道捞宝）
 */
export async function fetchTrendDeliveryCandidates({
  days = recentBeijingDays(3),
  includeMedia = true,
  includeUnfiltered = true,
  maxUnfilteredPerDay = 12,
  maxDetailsToFetch = 35,
} = {}) {
  const byKey = new Map();
  const stats = {
    daysQueried: days.length,
    rawTotalSeen: 0,
    tier1Found: 0,
    unfilteredGemsFound: 0,
    mediaIoFound: 0,
    dualSignalCount: 0,
    detailErrors: 0,
  };

  const mergeItem = (item) => {
    const key = normalizeKeyword(item.keyword);
    if (!key) return;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { ...item, normKey: key, dualSignal: false });
      return;
    }
    const mergedSources = Array.from(new Set([...(prev.sources || [prev.source]), ...(item.sources || [item.source])]));
    const dual =
      mergedSources.some((s) => s.startsWith("trend_delivery")) && mergedSources.includes("media_io_new");
    const primary =
      prev.source === "trend_delivery_tier1"
        ? prev
        : item.source === "trend_delivery_tier1"
          ? item
          : prev;
    byKey.set(key, {
      ...primary,
      normKey: key,
      sources: mergedSources,
      dualSignal: dual,
      mediaIoUrl:
        primary.source === "media_io_new"
          ? primary.detailUrl
          : item.source === "media_io_new"
            ? item.detailUrl
            : prev.mediaIoUrl || null,
    });
  };

  for (const day of days) {
    // 关键变化：去掉 filter=high，一次性拿到当天全部一/二/三梯队！
    const url = `${BASE}/?day=${encodeURIComponent(day)}&mediaDay=${encodeURIComponent(day)}`;
    log("info", `抓取 trend.delivery ${day}（全量一/二/三梯队${includeMedia ? " + Media.io" : ""}）...`);
    let html = "";
    try {
      html = await fetchHtml(url);
    } catch (e) {
      log("warn", `  ${day} 列表抓取失败：${e.message}`);
      continue;
    }

    const allCards = extractAllHomeCards(html, day);
    stats.rawTotalSeen += allCards.length;

    const tier1Cards = allCards.filter((c) => c.tier === "第一梯队");
    const unfilteredGems = includeUnfiltered
      ? allCards
          .filter((c) => c.tier !== "第一梯队" && isUnfilteredGem(c))
          // 第二梯队优先，其次带明确“在线工具/教育工具/小游戏”标签的词
          .sort((a, b) => {
            const w = (c) =>
              (c.tier === "第二梯队" ? 3 : 0) +
              (/在线工具|教育工具|生成器|小游戏|在线游戏/.test(c.category) ? 2 : 0) +
              (c.growthPct > 0 ? 1 : 0);
            return w(b) - w(a);
          })
          .slice(0, maxUnfilteredPerDay)
      : [];

    const mediaItems = includeMedia ? extractMediaIoItems(html, day) : [];

    stats.tier1Found += tier1Cards.length;
    stats.unfilteredGemsFound += unfilteredGems.length;
    stats.mediaIoFound += mediaItems.length;

    log(
      "dim",
      `  ${day}: 原站全量 ${allCards.length} 词 → 第一梯队 ${tier1Cards.length} + 二/三梯队捞宝 ${unfilteredGems.length}` +
        (includeMedia ? ` + Media.io ${mediaItems.length}` : "")
    );

    for (const c of tier1Cards) mergeItem(c);
    for (const c of unfilteredGems) mergeItem(c);
    for (const m of mediaItems) mergeItem(m);

    await sleep(300);
  }

  // 对入围的 trend.delivery 词并发补拉详情页（获取 webcafeUrl 与 dedicatedPages）
  const needDetail = Array.from(byKey.values())
    .filter((x) => x.detailPath && !x.webcafeUrl)
    .slice(0, maxDetailsToFetch);

  if (needDetail.length) {
    await pMap(
      needDetail,
      async (card) => {
        try {
          await sleep(140);
          const h = await fetchHtml(card.detailUrl);
          const enriched = parseTrendDetailHtml(h, card);
          if (enriched) byKey.set(card.normKey, enriched);
        } catch {
          stats.detailErrors++;
        }
      },
      4
    );
  }

  const items = Array.from(byKey.values());
  stats.dualSignalCount = items.filter((x) => x.dualSignal).length;
  items.sort((a, b) => {
    if (a.dualSignal !== b.dualSignal) return a.dualSignal ? -1 : 1;
    const rank = (s) =>
      s === "trend_delivery_tier1" ? 0 : s === "trend_delivery_unfiltered" ? 1 : s === "media_io_new" ? 2 : 3;
    if (rank(a.source) !== rank(b.source)) return rank(a.source) - rank(b.source);
    return String(b.day).localeCompare(String(a.day));
  });

  return { items, stats };
}

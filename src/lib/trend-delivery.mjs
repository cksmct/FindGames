/**
 * trend.delivery 数据源抓取与解析模块
 *
 * 仅读取公开 SSR HTML 页面：
 *   1. 第一梯队（?day=YYYY-MM-DD&filter=high）及对应 /trends/<uuid> 详情页
 *   2. Media.io 每日新增页面（?mediaDay=YYYY-MM-DD）URL slug 还原词
 *   3. （可选）第二梯队（新模型落地页）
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

/** 获取北京时间 YYYY-MM-DD 日期字符串列表（从今天往前推 days 天） */
export function recentBeijingDays(days = 3, baseDate = new Date()) {
  const n = Math.max(1, Math.min(30, Number(days) || 3));
  const out = [];
  // 使用 UTC+8 计算北京时间，对齐 trend.delivery 页面的北京时间分日口径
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

/** 将 html 清洗为按视觉块拆分的纯文本行，便于稳健抽取结构化字段 */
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

/** 从首页列表 HTML 中提取 /trends/<uuid> 路径与分页信息 */
function extractTrendPaths(html) {
  const paths = new Set();
  for (const m of html.matchAll(/href="(\/trends\/[a-z0-9-]+)"/gi)) {
    paths.add(m[1]);
  }
  return Array.from(paths);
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
      toolIdea: `参考 ${url} 的玩法意图，提供更轻量的免费模板/提示词或纯前端交互页`,
      detailUrl: url,
      webcafeUrl: null,
    });
  }
  return items;
}

/** 提取某页首页列表里的分页链接（防止某天第一梯队超过一页被截断） */
function extractExtraPages(html, day, filterHigh) {
  const pages = new Set();
  const re = /href="(\/\?[^"]*page=(\d+)[^"]*)"/gi;
  for (const m of html.matchAll(re)) {
    const href = decodeHtml(m[1]);
    const pageNum = Number(m[2]);
    if (pageNum <= 1 || pageNum > 5) continue;
    if (!href.includes(`day=${day}`)) continue;
    if (filterHigh && !href.includes("filter=high")) continue;
    pages.add(`${BASE}${href}`);
  }
  return Array.from(pages);
}

function parsePct(str) {
  const m = String(str || "").match(/([+-]?\d+(?:\.\d+)?)\s*%/);
  return m ? Number(m[1]) : null;
}

/** 解析单个 /trends/<uuid> 详情页 */
export function parseTrendDetailHtml(html, pathOrUrl, day) {
  const body = String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "");

  const h1Match = body.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const keyword = h1Match ? stripTags(h1Match[1]) : "";
  if (!keyword) return null;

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

  const tier = lines.find((l) => /^(第一梯队|第二梯队|第三梯队)$/.test(l)) || "第一梯队";
  const kwIdx = lines.findIndex((l) => l === keyword);
  const summary =
    kwIdx >= 0 && kwIdx + 1 < lines.length && !/^(近期涨幅|采集于|热度走势|—|[+-]?\d+%)/.test(lines[kwIdx + 1])
      ? lines[kwIdx + 1]
      : "";

  // 近期涨幅通常位于 "近期涨幅" 标签前一行
  const growthLabelIdx = lines.findIndex((l) => l === "近期涨幅");
  const growthText = growthLabelIdx > 0 ? lines[growthLabelIdx - 1] : "—";
  const growthPct = parsePct(growthText);

  const collectedAt = findAfter("采集于", 2);
  const directionRaw = lines.find((l) => l.startsWith("走势：") || l.startsWith("走势:")) || "";
  const direction = directionRaw.replace(/^走势[:：]\s*/, "").trim() || "未知";
  const category = findAfter("分类：", 2) || findAfter("分类:", 2) || "未分类";
  const confText = findAfter("置信度：", 2) || findAfter("置信度:", 2) || "";
  const confidence = parsePct(confText);

  const whyTier = findAfter("为什么是这一档", 2);
  const verifyChecklist = findAfter("动手前先验证", 2);
  const riskAndTiming = findAfter("风险与时效", 2);
  const dedMatch = `${whyTier} ${verifyChecklist} ${riskAndTiming}`.match(/dedicatedPages\s*[=:：]?\s*(\d+)/i);
  const upstreamDedicatedPages = dedMatch ? Number(dedMatch[1]) : null;

  // TOOL IDEA -> 怎么做 -> [0, 1] -> 具体建议文本
  const ideaIdx = lines.findIndex((l) => l === "怎么做");
  let toolIdea = "";
  if (ideaIdx >= 0) {
    const parts = [];
    for (let k = ideaIdx + 1; k < Math.min(lines.length, ideaIdx + 12); k++) {
      const line = lines[k];
      if (/^(→|WEB\.CAFE|查看原始数据|↗)/.test(line)) break;
      if (/^\d+$/.test(line)) continue;
      parts.push(line);
    }
    toolIdea = parts.join("；");
  }

  const detailUrl = pathOrUrl.startsWith("http") ? pathOrUrl : `${BASE}${pathOrUrl}`;
  const uuid = detailUrl.split("/trends/")[1]?.split(/[?#]/)[0] || keyword.toLowerCase();

  return {
    id: `td:${uuid}`,
    day,
    source: tier === "第一梯队" ? "trend_delivery_tier1" : "trend_delivery_tier2",
    sources: [tier === "第一梯队" ? "trend_delivery_tier1" : "trend_delivery_tier2"],
    tier,
    keyword,
    summary,
    growthText,
    growthPct,
    collectedAt,
    direction,
    category,
    confidence,
    whyTier,
    verifyChecklist,
    riskAndTiming,
    upstreamDedicatedPages,
    toolIdea,
    detailUrl,
    webcafeUrl,
  };
}

/** 归一化关键词，用于跨天/跨源去重 */
export function normalizeKeyword(kw) {
  return String(kw || "")
    .toLowerCase()
    .replace(/['"`]+/g, "")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 抓取指定日期列表的 trend.delivery 候选词
 * @param {object} opts
 * @param {string[]} opts.days YYYY-MM-DD 列表（新日期在前）
 * @param {boolean} [opts.includeMedia=true]
 * @param {boolean} [opts.includeTier2=false]
 * @returns {Promise<{items: Array, stats: object}>}
 */
export async function fetchTrendDeliveryCandidates({
  days = recentBeijingDays(3),
  includeMedia = true,
  includeTier2 = false,
} = {}) {
  const byKey = new Map();
  const stats = {
    daysQueried: days.length,
    tier1Found: 0,
    tier2Found: 0,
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
    // 优先保留第一梯队详情页丰富的元数据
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
    const url = `${BASE}/?day=${encodeURIComponent(day)}&filter=high&mediaDay=${encodeURIComponent(day)}`;
    log("info", `抓取 trend.delivery ${day}（第一梯队${includeMedia ? " + Media.io" : ""}）...`);
    let html = "";
    try {
      html = await fetchHtml(url);
    } catch (e) {
      log("warn", `  ${day} 列表抓取失败：${e.message}`);
      continue;
    }

    // 1) Media.io 每日新增页面
    if (includeMedia) {
      const mediaItems = extractMediaIoItems(html, day);
      stats.mediaIoFound += mediaItems.length;
      for (const it of mediaItems) mergeItem(it);
    }

    // 2) 第一梯队链接（含可能的分页）
    const trendPathSet = new Set(extractTrendPaths(html));
    for (const extraUrl of extractExtraPages(html, day, true)) {
      try {
        await sleep(300);
        const hExtra = await fetchHtml(extraUrl);
        for (const p of extractTrendPaths(hExtra)) trendPathSet.add(p);
      } catch { /* ignore */ }
    }

    const tier1Paths = Array.from(trendPathSet);
    log("dim", `  ${day}: 第一梯队 ${tier1Paths.length} 个词${includeMedia ? `，Media.io 新增 ${extractMediaIoItems(html, day).length} 页` : ""}`);

    // 并发拉取第一梯队详情页
    const details = await pMap(
      tier1Paths,
      async (p) => {
        try {
          await sleep(180);
          const h = await fetchHtml(`${BASE}${p}`);
          return parseTrendDetailHtml(h, p, day);
        } catch (e) {
          stats.detailErrors++;
          log("warn", `  详情页失败 ${p}: ${e.message}`);
          return null;
        }
      },
      3
    );

    for (const d of details) {
      if (!d) continue;
      if (d.tier === "第一梯队") stats.tier1Found++;
      else stats.tier2Found++;
      mergeItem(d);
    }

    // 3) 可选：抓取第二梯队（仅当显式开启 includeTier2）
    if (includeTier2) {
      try {
        await sleep(300);
        const allHtml = await fetchHtml(`${BASE}/?day=${encodeURIComponent(day)}`);
        const extraPaths = extractTrendPaths(allHtml).filter((p) => !trendPathSet.has(p)).slice(0, 15);
        const extraDetails = await pMap(
          extraPaths,
          async (p) => {
            try {
              await sleep(200);
              const h = await fetchHtml(`${BASE}${p}`);
              const parsed = parseTrendDetailHtml(h, p, day);
              return parsed && parsed.tier === "第二梯队" ? parsed : null;
            } catch {
              return null;
            }
          },
          3
        );
        for (const d of extraDetails) {
          if (!d) continue;
          stats.tier2Found++;
          mergeItem(d);
        }
      } catch (e) {
        log("warn", `  ${day} 第二梯队抓取跳过：${e.message}`);
      }
    }

    await sleep(350);
  }

  const items = Array.from(byKey.values());
  stats.dualSignalCount = items.filter((x) => x.dualSignal).length;
  // 排序：双信号优先 → 第一梯队优先 → 日期新优先
  items.sort((a, b) => {
    if (a.dualSignal !== b.dualSignal) return a.dualSignal ? -1 : 1;
    const rank = (s) => (s === "trend_delivery_tier1" ? 0 : s === "media_io_new" ? 1 : 2);
    if (rank(a.source) !== rank(b.source)) return rank(a.source) - rank(b.source);
    return String(b.day).localeCompare(String(a.day));
  });

  return { items, stats };
}


/**
 * Web 工具工厂 Sitemap 增量与多厂共振雷达（media.io + 同类 AI/音视频/PDF 大厂矩阵）
 *
 * 设计核心：
 *   1. 只以「本地全量 URL 快照 diff（now - old）」认定真上新，不被 <lastmod> 模板批量刷新误导；
 *   2. 按站配 include/exclude + 多语言前缀折叠（stripLocale），彻底屏蔽色卡、prompt 库、对比页、博客与小语种排列组合垃圾页；
 *   3. 冷启动（方案 2A）：首轮全量写入快照基线，同时从近 7 天 <lastmod> 中挑选少量非基础老功能作为「基线参考」，第 2 轮起严格仅以 diff 新增标为「真上新」；
 *   4. 30 天滚动发现库按语义词干聚类（resonanceKey）：2+ 家大厂同上新同一需求 → 🔥「多厂共振」高优提权。
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { dataPath, readJson, writeJson, iso, sleep, log } from "./util.mjs";

const UA = "Mozilla/5.0 (compatible; FindNewsToolRadar/1.0; +https://127.0.0.1)";

export const DEFAULT_TOOL_SITEMAPS = {
  "media.io": {
    index: "https://www.media.io/sitemap.xml",
    stripLocale: true,
    include: "^/(?:ai/|image-effects/|video-effects/|audio-effects/|ai-tools/|ai-face-editor/|ai-video-generator/|[^/]+\\.html$)",
    exclude: "/(?:color-palette|colors|ai-prompts|comparison|top-list|guide|blog|news|about|pricing|contact|legal|privacy|terms|support|faq|help|download|online-tools|fast-converter|automation-tips|video-tips|audio-tips|image-tips|ai-image-tips|headshot-tips|best-|review|vs-|how-to-)",
    tier: "fast",
    pauseSec: 1.5,
  },
  fotor: {
    index: "https://www.fotor.com/sitemaps/v2/features_0.xml",
    stripLocale: true,
    include: "/features/",
    exclude: "/(?:blog|template|pricing|about|app|download|best-)",
    tier: "fast",
    pauseSec: 1.5,
  },
  aiease: {
    index: "https://www.aiease.ai/sitemap-en.xml",
    stripLocale: true,
    include: "^/(?:ai-|model/|photo-|video-|image-|background-|watermark-|object-|face-|voice-|audio-)",
    exclude: "/(?:blog|whats-new|pricing|about|contact|privacy|terms|homepage|ai-ease-homepage|login|signup)",
    tier: "fast",
    pauseSec: 1.5,
  },
  insmind: {
    index: "https://www.insmind.com/sitemap/en-us.xml",
    stripLocale: true,
    include: "^/(?:ai-video-generator/|ai-image-generator/|image-tools/|photo-effects/|video-effects/|photo-editor/|ai-)",
    exclude: "/(?:blog|pricing|about|contact|privacy|terms|design/)|/(?:urdu|filipino|swahili|persian|punjabi|bengali|gujarati|marathi|tamil|telugu|malayalam|kannada|amharic|nepali|sinhala|burmese|khmer|lao|uzbek|kazakh|azerbaijani|georgian|armenian|albanian|bosnian|macedonian|serbian|croatian|slovak|slovenian|estonian|latvian|lithuanian|icelandic|irish|welsh|scottish|basque|catalan|galician|maltese|esperanto|latin|afrikaans|zulu|xhosa|yoruba|igbo|hausa|somali|arabic|hindi|russian|turkish|vietnamese|thai|indonesian|malay|polish|dutch|swedish|norwegian|danish|finnish|czech|hungarian|romanian|ukrainian|greek|hebrew|japanese|korean|chinese|spanish|french|german|italian|portuguese)/?$",
    tier: "fast",
    pauseSec: 1.5,
  },
  clipfly: {
    index: "https://www.clipfly.ai/sitemaps/en.xml",
    stripLocale: true,
    include: "^/(?:video-ai/|ai-image-generator/|video-editor/|ai-music-generator/|ai-photo-enhancer/|ai-)",
    exclude: "/(?:campaign|blog|pricing|about|contact|privacy|terms)",
    tier: "fast",
    pauseSec: 1.5,
  },
  pixelcut: {
    index: "https://www.pixelcut.ai/sitemaps/index.xml",
    stripLocale: true,
    include: "^/(?:ai-|t/|tools/|background|upscale|magic-eraser|recolor|retouch|unblur|enhance|remove|models)",
    exclude: "/(?:blog|pricing|about|careers|legal|privacy|terms|api|enterprise|download)",
    tier: "fast",
    pauseSec: 1.5,
  },
  myedit: {
    index: "https://myedit.online/sitemap-myedit.xml",
    stripLocale: true,
    include: "^/(?:photo-editor|audio-editor|video-editor|ai-|tools/)",
    exclude: "/(?:pricing|about|blog|faq|legal|privacy|terms|account|login|tools/?$)",
    tier: "fast",
    pauseSec: 1.5,
  },
  lovart: {
    index: "https://www.lovart.ai/sitemap-tools.xml",
    stripLocale: true,
    include: "/tools/",
    exclude: "/(?:blog|pricing|about|tutorial|-free/?$)",
    tier: "fast",
    pauseSec: 1.5,
  },
  veed: {
    index: "https://www.veed.io/sitemap.xml",
    stripLocale: true,
    include: "^/tools/",
    exclude: "/(?:learn|newsroom|blog|pricing|login|signup|enterprise|templates|help|support|legal|privacy|terms)",
    tier: "major",
    pauseSec: 2,
  },
  photoroom: {
    index: "https://www.photoroom.com/sitemap/en/tools.xml",
    stripLocale: true,
    include: "^/tools/",
    exclude: "(?:-(?:pink|peach|yellow|red|orange|blue|green|purple|white|black|grey|gray|brown|gold|silver|beige|teal|navy|pastel)-background|/(?:pink|peach|yellow|red|orange|blue|green|purple|white|black|grey|gray|brown|gold|silver|beige)-background)/?$",
    tier: "major",
    pauseSec: 1.5,
  },
  krea: {
    index: "https://www.krea.ai/sitemap.xml",
    stripLocale: true,
    include: "^/(?:models/|apps/|features/|tools/)",
    exclude: "/(?:education|blog|docs|pricing|about|legal|privacy|terms|features/api/?$|login|signup)",
    tier: "major",
    pauseSec: 1.5,
  },
  iloveimg: {
    index: "https://www.iloveimg.com/sitemap.xml",
    stripLocale: true,
    include: "^/[a-z0-9_-]+$",
    exclude: "^/(?:features|pricing|help|contact|about|legal|privacy|terms|blog|login|register|download|desktop|mobile|api|business|education|press|developers|user|security|cookies|sitemap|zh-cn|zh-tw|pt-br)/?$",
    tier: "evergreen",
    pauseSec: 1.5,
  },
  ilovepdf: {
    index: "https://www.ilovepdf.com/sitemap.xml",
    stripLocale: true,
    include: "^/[a-z0-9_-]+$",
    exclude: "^/(?:features|pricing|help|contact|about|legal|privacy|terms|blog|login|register|download|desktop|mobile|api|business|education|press|developers|user|security|cookies|sitemap|pdf_to_pdfa_info|zh-cn|zh-tw|pt-br)/?$",
    tier: "evergreen",
    pauseSec: 1.5,
  },
};

const LOCALE_SEG_RE =
  /^\/(?:en|zh|tw|cn|hk|ja|jp|ko|kr|fr|de|es|pt|br|mx|it|ru|ar|tr|vi|th|id|nl|pl|sv|da|fi|no|nb|cs|hu|ro|uk|el|he|hi|ms|fa|bn|ca|tl|fil|sw)(?:[-_][a-z]{2,4})?(?=\/|$)/i;

const GENERIC_PARENTS = new Set([
  "tools", "tool", "features", "feature", "apps", "app", "models", "model",
  "zone", "explore", "ai-tools", "ai", "t", "image-tools", "effects",
  "photo-effects", "video-effects", "audio-effects", "image-effects",
]);

const STANDALONE_NOUNS = new Set([
  "remover", "converter", "generator", "upscaler", "translator", "enhancer",
  "editor", "compressor", "swap", "morph", "filter", "maker", "builder",
  "isolator", "eraser", "cropper", "resizer", "transcriber", "watermark",
]);

const GENERIC_STOP_TERMS = new Set([
  "tools", "tool", "features", "feature", "home", "models", "model", "apps",
  "app", "create", "editor", "generator", "remover", "converter", "video",
  "image", "audio", "photo", "ai tools", "ai video", "ai image", "ai photo",
  "ai audio", "ai", "pricing", "blog", "learn", "about", "contact", "api",
]);

const NON_WEB_TOOL_RE =
  /\b(0day|zero[- ]day|jailbreak|firmware|router|modem|kernel|driver|emulator|recomp|desktop app|windows \d+|mac ?os|ios \d+\.x|apk download)\b/i;

const CORE_OLD_TOOL_RE =
  /\b(passport photo|age filter|background remover|compress image|merge pdf|split pdf|meme generator|slideshow maker|gender swap|smiling filter|crying filter|add beard|image compressor|pdf to word|jpg to png|resize image|crop image|rotate pdf|unlock pdf)\b/i;

const RESONANCE_SYNONYMS = {
  photo: "image",
  photos: "image",
  pic: "image",
  picture: "image",
  pictures: "image",
  img: "image",
  images: "image",
  videos: "video",
  maker: "generator",
  creator: "generator",
  builder: "generator",
  eraser: "remover",
  cleaner: "remover",
  unblur: "enhancer",
  upscaler: "enhancer",
  changer: "editor",
  editing: "editor",
};

const RESONANCE_STOP_WORDS = new Set([
  "the", "a", "an", "to", "from", "for", "with", "of", "in", "on", "your", "my",
]);

const TIER_WEIGHT = { evergreen: 3, major: 2, fast: 1 };

export function canonicalizeUrl(rawUrl, stripLocale = true) {
  let u;
  try {
    u = new URL(String(rawUrl || "").trim());
  } catch {
    return null;
  }
  if (!/^https?:$/i.test(u.protocol)) return null;
  let p = u.pathname || "/";
  let hadLocale = false;
  if (stripLocale) {
    const m = p.match(LOCALE_SEG_RE);
    if (m) {
      hadLocale = true;
      p = p.slice(m[0].length) || "/";
    }
  }
  p = p.replace(/\/+$/, "") || "/";
  return {
    canonicalUrl: `${u.origin}${p}`,
    pathname: p,
    rawUrl: `${u.origin}${u.pathname}`,
    hadLocale,
  };
}

export function extractToolTerm(canonicalUrl) {
  let pathname;
  try {
    pathname = new URL(canonicalUrl).pathname;
  } catch {
    return "";
  }
  const cleanPath = pathname.replace(/\.(?:html?|php|aspx?)$/i, "").replace(/\/+$/, "");
  const segs = cleanPath.split("/").filter(Boolean);
  if (!segs.length) return "";

  let leaf = segs[segs.length - 1]
    .replace(/^(?:free|online|best)[-_ ]+/i, "")
    .replace(/[-_ ]+(?:free|online|app|tool|202[4-7])$/i, "");

  const leafWords = leaf.split(/[-_\s]+/).filter(Boolean);
  const parent = segs.length >= 2 ? segs[segs.length - 2] : "";
  let combined = leaf;

  if (
    leafWords.length === 1 &&
    !/\d/.test(leaf) &&
    !STANDALONE_NOUNS.has(leaf.toLowerCase()) &&
    parent &&
    !GENERIC_PARENTS.has(parent.toLowerCase())
  ) {
    const pWords = parent.split(/[-_\s]+/).filter(Boolean);
    if (leafWords.length + pWords.length <= 5) {
      combined = `${leaf} ${parent}`;
    }
  }

  const term = combined
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/^(?:free|online|best)\s+/, "")
    .replace(/\s+(?:free|online|app|tool|202[4-7])$/, "")
    .trim();

  if (!term || term.length < 4) return "";
  if (/%[0-9a-f]{2}/i.test(term) || /[^\x20-\x7e]/.test(term)) return "";
  const words = term.split(/\s+/).filter(Boolean);
  if (words.length > 5 || /^\d+$/.test(term)) return "";
  if (GENERIC_STOP_TERMS.has(term)) return "";
  if (NON_WEB_TOOL_RE.test(term)) return "";
  return term;
}

export function resonanceKey(term) {
  const rawTokens = String(term || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !RESONANCE_STOP_WORDS.has(w));

  const norm = rawTokens.map((w) => {
    let t = RESONANCE_SYNONYMS[w] || w;
    if (t.length > 4 && t.endsWith("s") && !t.endsWith("ss")) {
      const singular = t.slice(0, -1);
      t = RESONANCE_SYNONYMS[singular] || singular;
    }
    return t;
  });

  const uniq = Array.from(new Set(norm));
  if (uniq.length >= 3 && uniq.includes("ai")) {
    const noAi = uniq.filter((x) => x !== "ai");
    if (noAi.length >= 2) return noAi.sort().join(" ");
  }
  return uniq.sort().join(" ");
}

export function classifyDemandType(term, url = "") {
  const txt = `${term || ""} ${url || ""}`;
  if (
    /\b(flux|veo|kling|sora|seedance|hailuo|wan|ltx|minimax|gemini|chatgpt|gpt|claude|qwen|midjourney|nano banana|grok|runway|pika|vidu|dreamina)\b/i.test(txt) ||
    /\/models?\//i.test(url || "")
  ) {
    return "model";
  }
  if (
    /\b(remover|remove|converter|convert|translator|translate|enhancer|enhance|upscaler|upscale|compress|compressor|isolator|extract|extractor|watermark|subtitle|caption|transcribe|pdf|ocr|resize|crop|merge|split|denoise|unblur|background|eraser|passport|headshot|voice clon|stem|vocal)\b/i.test(
      txt
    )
  ) {
    return "evergreen";
  }
  return "viral";
}

function demandLabel(demandType) {
  if (demandType === "evergreen") return "🌲 常青刚需工具";
  if (demandType === "model") return "🤖 新模型衍生";
  return "⚡ 热点/特效爆发";
}

function parseXmlBlocks(xml) {
  const out = [];
  const text = String(xml || "");
  const isIndex = /<sitemapindex\b/i.test(text);
  const tag = isIndex ? "sitemap" : "url";
  const blocks = text.match(new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}>`, "gi")) || [];
  for (const b of blocks) {
    const loc = (b.match(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\s\]]+)/i) || [])[1];
    if (!loc) continue;
    const lastmod = (b.match(/<lastmod>\s*(?:<!\[CDATA\[)?\s*([^<\s\]]+)/i) || [])[1] || "";
    out.push({ loc: loc.replace(/&amp;/g, "&").trim(), lastmod: lastmod.trim() });
  }
  return { isIndex, entries: out };
}

async function fetchXml(url, timeoutMs = 20000) {
  const res = await fetch(url.replace("&amp;", "&"), {
    headers: { "user-agent": UA, "accept-encoding": "gzip, deflate" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    return zlib.gunzipSync(buf).toString("utf8");
  }
  return buf.toString("utf8");
}

function loadGzipJson(file, fallback = null) {
  try {
    const buf = fs.readFileSync(file);
    const jsonStr = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b
      ? zlib.gunzipSync(buf).toString("utf8")
      : buf.toString("utf8");
    return JSON.parse(jsonStr);
  } catch {
    return fallback;
  }
}

function saveGzipJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(data), "utf8"));
  fs.writeFileSync(file, gz);
}

/**
 * 过滤并按 canonicalUrl 去重：同一页面的多语言 URL 折叠为 1 条，优先保留无语言前缀原文 URL 和最新 lastmod
 */
export function filterSiteEntries(rawEntries, siteCfg) {
  const includeRe = siteCfg.include ? new RegExp(siteCfg.include, "i") : null;
  const excludeRe = siteCfg.exclude ? new RegExp(siteCfg.exclude, "i") : null;
  const stripLocale = siteCfg.stripLocale !== false;
  const byCanon = new Map();

  for (const e of rawEntries || []) {
    const c = canonicalizeUrl(e.loc, stripLocale);
    if (!c || c.pathname === "/") continue;
    if (includeRe && !includeRe.test(c.pathname)) continue;
    if (excludeRe && excludeRe.test(c.pathname)) continue;
    const term = extractToolTerm(c.canonicalUrl);
    if (!term) continue;
    const resKey = resonanceKey(term);
    if (!resKey) continue;

    const prev = byCanon.get(c.canonicalUrl);
    if (!prev) {
      byCanon.set(c.canonicalUrl, {
        canonicalUrl: c.canonicalUrl,
        url: c.rawUrl,
        hadLocale: c.hadLocale,
        lastmod: e.lastmod || "",
        term,
        resKey,
      });
    } else {
      if (prev.hadLocale && !c.hadLocale) {
        prev.url = c.rawUrl;
        prev.hadLocale = false;
      }
      if ((e.lastmod || "") > prev.lastmod) {
        prev.lastmod = e.lastmod || "";
      }
    }
  }
  return Array.from(byCanon.values());
}

/**
 * 处理单站快照并返回本轮进入 discoveries 的记录（支持测试直接传入模拟 entries & oldSet）
 */
export function processSiteSnapshot({
  site,
  tier = "fast",
  entries = [],
  oldSet = null,
  nowMs = Date.now(),
  nowIso = iso(),
  opts = {},
}) {
  const baselineDays = Number(opts.baselineDays ?? 7);
  const baselineMaxPerSite = Number(opts.baselineMaxPerSite ?? 4);
  const perSiteGenuineCap = Number(opts.perSiteGenuineCap ?? 30);
  const spikeThreshold = Number(opts.spikeThreshold ?? 300);

  const selected = [];
  let mode = "steady";

  if (oldSet === null) {
    // 方案 2A 冷启动：建全量基线快照，并从近 baselineDays 天 <lastmod> 中选出少量非核心老功能作参考
    mode = "cold-start";
    const cutoffMs = nowMs - baselineDays * 86400_000;
    const candidates = entries
      .filter((e) => {
        if (!e.lastmod) return false;
        const ts = Date.parse(e.lastmod);
        return Number.isFinite(ts) && ts >= cutoffMs && ts <= nowMs + 86400_000;
      })
      .sort((a, b) => {
        const coreA = CORE_OLD_TOOL_RE.test(a.term) ? 1 : 0;
        const coreB = CORE_OLD_TOOL_RE.test(b.term) ? 1 : 0;
        if (coreA !== coreB) return coreA - coreB;
        const lmDiff = String(b.lastmod).localeCompare(String(a.lastmod));
        if (lmDiff !== 0) return lmDiff;
        return b.term.split(/\s+/).length - a.term.split(/\s+/).length;
      });
    const usedKeys = new Set();
    for (const c of candidates) {
      if (usedKeys.has(c.resKey)) continue;
      usedKeys.add(c.resKey);
      selected.push({
        canonicalUrl: c.canonicalUrl,
        url: c.url,
        site,
        tier,
        term: c.term,
        resKey: c.resKey,
        demandType: classifyDemandType(c.term, c.canonicalUrl),
        firstSeenAt: nowIso,
        lastmod: c.lastmod || null,
        baselineSample: true,
      });
      if (selected.length >= baselineMaxPerSite) break;
    }
  } else {
    const added = entries.filter((e) => !oldSet.has(e.canonicalUrl));
    if (added.length > spikeThreshold) {
      mode = "migration-spike";
      const sorted = added
        .slice()
        .sort((a, b) => String(b.lastmod || "").localeCompare(String(a.lastmod || "")))
        .slice(0, baselineMaxPerSite);
      for (const a of sorted) {
        selected.push({
          canonicalUrl: a.canonicalUrl,
          url: a.url,
          site,
          tier,
          term: a.term,
          resKey: a.resKey,
          demandType: classifyDemandType(a.term, a.canonicalUrl),
          firstSeenAt: nowIso,
          lastmod: a.lastmod || null,
          baselineSample: true,
        });
      }
    } else if (added.length > 0) {
      const sorted = added
        .slice()
        .sort((a, b) => String(b.lastmod || "").localeCompare(String(a.lastmod || "")))
        .slice(0, perSiteGenuineCap);
      for (const a of sorted) {
        selected.push({
          canonicalUrl: a.canonicalUrl,
          url: a.url,
          site,
          tier,
          term: a.term,
          resKey: a.resKey,
          demandType: classifyDemandType(a.term, a.canonicalUrl),
          firstSeenAt: nowIso,
          lastmod: a.lastmod || null,
          baselineSample: false,
        });
      }
    }
  }

  return {
    mode,
    totalFiltered: entries.length,
    snapshotUrls: entries.map((e) => e.canonicalUrl).sort(),
    records: selected,
  };
}

/**
 * 将 30 天内的 discoveries 聚类成跨站共振线索，直接可并入 data/ai-radar.json
 */
export function clusterDiscoveriesToLeads(discoveryItems, { maxLeads = 40 } = {}) {
  const byKey = new Map();
  for (const rec of Object.values(discoveryItems || {})) {
    if (!rec || !rec.resKey || !rec.term) continue;
    if (/%[0-9a-f]{2}/i.test(rec.term) || /[^\x20-\x7e]/.test(rec.term)) continue;
    let list = byKey.get(rec.resKey);
    if (!list) {
      list = [];
      byKey.set(rec.resKey, list);
    }
    list.push(rec);
  }

  const clusters = [];
  for (const [resKey, members] of byKey.entries()) {
    const genuineMembers = members.filter((m) => !m.baselineSample);
    const isBaselineOnly = genuineMembers.length === 0;
    const pool = isBaselineOnly ? members : genuineMembers;

    const sitesSet = new Set(pool.map((m) => m.site));
    const allSitesSet = new Set(members.map((m) => m.site));
    const sites = Array.from(isBaselineOnly ? allSitesSet : sitesSet);
    const resonanceCount = sites.length;

    const sortedTerms = pool
      .slice()
      .sort(
        (a, b) =>
          (TIER_WEIGHT[b.tier] || 0) - (TIER_WEIGHT[a.tier] || 0) ||
          a.term.length - b.term.length
      );
    const rep = sortedTerms[0];
    const term = rep.term;
    const demandType =
      pool.find((m) => m.demandType === "evergreen")?.demandType ||
      pool.find((m) => m.demandType === "model")?.demandType ||
      rep.demandType ||
      classifyDemandType(term, rep.url);

    let bestTier = "fast";
    for (const m of members) {
      if ((TIER_WEIGHT[m.tier] || 0) > (TIER_WEIGHT[bestTier] || 0)) {
        bestTier = m.tier;
      }
    }

    const peerUrls = [];
    const seenSites = new Set();
    for (const m of members.slice().sort((a, b) => Number(Boolean(a.baselineSample)) - Number(Boolean(b.baselineSample)))) {
      if (seenSites.has(m.site)) continue;
      seenSites.add(m.site);
      peerUrls.push({ site: m.site, url: m.url, baseline: Boolean(m.baselineSample) });
    }

    const firstSeenAt = members
      .map((m) => m.firstSeenAt)
      .filter(Boolean)
      .sort()[0] || iso();
    const publishedAt = isBaselineOnly
      ? (members.map((m) => m.lastmod).filter(Boolean).sort().slice(-1)[0] || firstSeenAt)
      : (genuineMembers.map((m) => m.firstSeenAt).filter(Boolean).sort()[0] || firstSeenAt);

    const sources =
      resonanceCount >= 2
        ? [`竞品共振 · ${sites.slice(0, 3).join("+")}`]
        : [`竞品上新 · ${sites[0]}`];

    const summary = isBaselineOnly
      ? `${sites.join(" + ")} 近期更新工具页（首轮基线参考，可能为改版旧页）· ${demandLabel(demandType)}`
      : resonanceCount >= 2
        ? `${resonanceCount} 家竞品工具站共振上新（${sites.join(" + ")}）· ${demandLabel(demandType)}`
        : `${sites[0]} Sitemap 新上线功能页 · ${demandLabel(demandType)}`;

    clusters.push({
      term,
      kinds: ["tool-sitemap"],
      signals: sources,
      sources,
      primaryUrl: peerUrls[0]?.url || rep.url,
      summary,
      variants: [term, `${term} online`, `free ${term}`],
      publishedAt,
      firstSeenAt,
      stars: null,
      velocity: null,
      hnPoints: null,
      toolSitemap: {
        resKey,
        sites,
        resonanceCount,
        isBaselineOnly,
        demandType,
        tier: bestTier,
        peerUrls,
      },
    });
  }

  clusters.sort((a, b) => {
    const ga = a.toolSitemap.isBaselineOnly ? 1 : 0;
    const gb = b.toolSitemap.isBaselineOnly ? 1 : 0;
    if (ga !== gb) return ga - gb;
    if (b.toolSitemap.resonanceCount !== a.toolSitemap.resonanceCount) {
      return b.toolSitemap.resonanceCount - a.toolSitemap.resonanceCount;
    }
    const ta = TIER_WEIGHT[a.toolSitemap.tier] || 0;
    const tb = TIER_WEIGHT[b.toolSitemap.tier] || 0;
    if (tb !== ta) return tb - ta;
    return String(b.firstSeenAt || "").localeCompare(String(a.firstSeenAt || ""));
  });

  return clusters.slice(0, maxLeads);
}

async function fetchSiteRawEntries(site, sCfg) {
  const { isIndex, entries } = parseXmlBlocks(await fetchXml(sCfg.index));
  if (!isIndex) return entries;
  const shardsRe = sCfg.shards ? new RegExp(sCfg.shards, "i") : null;
  let subUrls = entries.map((e) => e.loc).filter((u) => !shardsRe || shardsRe.test(u));
  subUrls = subUrls.slice(0, Number(sCfg.maxShards || 4));
  const out = [];
  for (let i = 0; i < subUrls.length; i++) {
    if (i > 0) await sleep((sCfg.pauseSec ?? 1.5) * 1000);
    const parsed = parseXmlBlocks(await fetchXml(subUrls[i]));
    out.push(...parsed.entries);
  }
  return out;
}

/**
 * 抓取并比对工具工厂站 Sitemap 增量（带 12h 冷却与快照保护）
 */
export async function fetchToolSitemaps(cfg, { force = false, stateDir = null } = {}) {
  const tCfg = cfg?.toolSitemaps || {};
  if (tCfg.enabled === false && !force) {
    return { skipped: true, leads: [], meta: null };
  }

  const dir = stateDir || dataPath(cfg, ".tool-sitemaps");
  fs.mkdirSync(dir, { recursive: true });
  const metaFile = path.join(dir, "_meta.json");
  const discFile = path.join(dir, "discoveries.json");
  const refreshHours = Number(tCfg.refreshHours ?? 12);

  const prevMeta = readJson(metaFile, null);
  if (!force && prevMeta && prevMeta.lastRunAt) {
    const ageH = (Date.now() - Date.parse(prevMeta.lastRunAt)) / 3600_000;
    if (Number.isFinite(ageH) && ageH < refreshHours) {
      const discDoc = readJson(discFile, { items: {} }) || { items: {} };
      const leads = clusterDiscoveriesToLeads(discDoc.items, {
        maxLeads: Number(tCfg.maxLeadsInRadar ?? 40),
      });
      return {
        mode: "cached",
        ageHours: Number(ageH.toFixed(1)),
        leads,
        meta: prevMeta.summary || null,
      };
    }
  }

  const sitesCfg = tCfg.sites || DEFAULT_TOOL_SITEMAPS;
  const discDoc = readJson(discFile, { updated: null, items: {} }) || { updated: null, items: {} };
  const items = discDoc.items || {};
  const nowMs = Date.now();
  const nowIso = iso(new Date(nowMs));
  const baselineMaxTotal = Number(tCfg.baselineMaxTotal ?? 24);

  let baselineAddedTotal = 0;
  let sitesOk = 0;
  let genuineNewThisRun = 0;
  const stats = {};

  for (const [site, sCfg] of Object.entries(sitesCfg)) {
    if (sCfg.enabled === false) continue;
    const safeName = site.replace(/[^a-z0-9._-]+/gi, "_");
    const snapFile = path.join(dir, `${safeName}.json.gz`);
    const stored = loadGzipJson(snapFile, null);
    const oldSet = Array.isArray(stored) ? new Set(stored) : null;

    try {
      const rawEntries = await fetchSiteRawEntries(site, sCfg);
      const filtered = filterSiteEntries(rawEntries, sCfg);
      if (!filtered.length) {
        stats[site] = { error: "empty_after_filter", raw: rawEntries.length };
        log("warn", `  tool-sitemap ${site}：抓到 ${rawEntries.length} 条但过滤后为空，保留旧快照`);
        continue;
      }

      const remainingBaselineBudget = Math.max(0, baselineMaxTotal - baselineAddedTotal);
      const perSiteBudget = oldSet === null
        ? Math.min(Number(tCfg.baselineMaxPerSite ?? 4), remainingBaselineBudget)
        : Number(tCfg.baselineMaxPerSite ?? 4);

      const res = processSiteSnapshot({
        site,
        tier: sCfg.tier || "fast",
        entries: filtered,
        oldSet,
        nowMs,
        nowIso,
        opts: {
          baselineDays: tCfg.baselineDays ?? 7,
          baselineMaxPerSite: perSiteBudget,
          perSiteGenuineCap: tCfg.perSiteGenuineCap ?? 30,
          spikeThreshold: tCfg.spikeThreshold ?? 300,
        },
      });

      saveGzipJson(snapFile, res.snapshotUrls);
      sitesOk++;

      let addedRecs = 0;
      for (const rec of res.records) {
        if (rec.baselineSample) baselineAddedTotal++;
        else genuineNewThisRun++;
        const prev = items[rec.canonicalUrl];
        if (!prev || (prev.baselineSample && !rec.baselineSample)) {
          items[rec.canonicalUrl] = rec;
          addedRecs++;
        }
      }

      stats[site] = {
        mode: res.mode,
        tier: sCfg.tier || "fast",
        raw: rawEntries.length,
        filtered: res.totalFiltered,
        picked: res.records.length,
        addedToDiscoveries: addedRecs,
      };
      log(
        "dim",
        `    tool-sitemap ${site} [${res.mode}]：原始 ${rawEntries.length} → 过滤后 ${res.totalFiltered} · 入池 ${res.records.length}`
      );
    } catch (e) {
      stats[site] = { error: String(e.message || e).slice(0, 120) };
      log("warn", `  tool-sitemap ${site} 失败（保留旧快照）：${e.message}`);
    }

    await sleep((sCfg.pauseSec ?? 1.5) * 1000);
  }

  // 清理超过 30 天的历史发现
  const maxAgeMs = 30 * 86400_000;
  for (const [k, rec] of Object.entries(items)) {
    const ts = rec && rec.firstSeenAt ? Date.parse(rec.firstSeenAt) : NaN;
    if (!Number.isFinite(ts) || nowMs - ts > maxAgeMs) {
      delete items[k];
    }
  }

  writeJson(discFile, { updated: nowIso, items }, true);

  const leads = clusterDiscoveriesToLeads(items, {
    maxLeads: Number(tCfg.maxLeadsInRadar ?? 40),
  });
  const genuineCount = leads.filter((l) => !l.toolSitemap.isBaselineOnly).length;
  const baselineCount = leads.filter((l) => l.toolSitemap.isBaselineOnly).length;
  const resonanceClusters = leads.filter((l) => l.toolSitemap.resonanceCount >= 2).length;

  const summary = {
    lastRunAt: nowIso,
    sitesTotal: Object.keys(sitesCfg).length,
    sitesOk,
    genuineNewThisRun,
    genuineCount,
    baselineCount,
    resonanceClusters,
    stats,
  };
  writeJson(metaFile, { lastRunAt: nowIso, summary }, true);

  log(
    "ok",
    `工具大厂 Sitemap 监控：成功 ${sitesOk}/${summary.sitesTotal} 站 · 输出线索 ${leads.length}（真上新 ${genuineCount} · 基线参考 ${baselineCount} · 多厂共振 ${resonanceClusters}）`
  );

  return { mode: "fresh", leads, meta: summary };
}

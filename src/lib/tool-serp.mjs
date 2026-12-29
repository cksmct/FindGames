/**
 * 四赛道通用 SERP 竞争度校验（抗跑偏版） + 免费域名 RDAP + Google 下拉长尾词 + 同梗归并引擎
 *
 * 升级点：
 *   1. SERP 相关性校验与噪音清洗（过滤词典/政府/个人门户等跑偏结果，清理尾部不可见空白符，偏题时自动引号精确重查）；
 *   2. 免费拉取 Google Autocomplete 下拉长尾词（建站直接当 H2 / FAQ）；
 *   3. 自动生成近义同梗归并键（避免越南灵兽等 4 个同梗刷屏，折叠为主卡 + 关联变体词）；
 *   4. 补齐 .com / 连字符 .com / .ai 精确域名 RDAP 检测（含拉丁重音折叠）。
 */
import { fetchSerpTopUrls, checkDomainSignals } from "./serp.mjs";
import { sleep, iso } from "./util.mjs";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const MULTI_TLD = /\.(co|com|net|org|gov|edu|ac|or|ne|go)\.[a-z]{2}$/;

const asciiFold = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d");

const slugOf = (s) => asciiFold(s).toLowerCase().replace(/[^a-z0-9]+/g, "");

function siteOf(host) {
  const h = String(host || "").toLowerCase().replace(/^www\./, "");
  if (!h) return "";
  const parts = h.split(".");
  if (MULTI_TLD.test(h)) return parts.slice(-3).join(".");
  return parts.slice(-2).join(".");
}

function cleanUrl(raw) {
  return String(raw || "")
    .replace(/(?:%c2%a0|%20|\u00a0|\s)+$/gi, "")
    .trim();
}

/** 明显与工具/玩法需求无关的词典、政府、医疗门户噪音（Yahoo/Bing 搜偏时常见） */
const IRRELEVANT_NOISE_SITES = new Set([
  "cambridge.org", "merriam-webster.com", "dictionary.com", "oxfordlearnersdictionaries.com",
  "collinsdictionary.com", "spanishdict.com", "wordreference.com", "linguee.com",
  "thesaurus.com", "britannica.com", "history.com", "ssa.gov", "justice.gov",
  "irs.gov", "dfas.mil", "mychart.org", "myactivity.google.com", "trendmicro.com",
]);

/** 弱竞争 UGC / 社媒 / 论坛平台 */
const WEAK_UGC_SITES = new Set([
  "reddit.com", "tiktok.com", "youtube.com", "youtu.be", "quora.com",
  "pinterest.com", "pinterest.co.uk", "instagram.com", "facebook.com",
  "x.com", "twitter.com", "threads.net", "medium.com", "substack.com",
  "discord.com", "discord.gg", "twitch.tv", "tumblr.com", "linkedin.com",
  "steamcommunity.com", "fandom.com", "knowyourmeme.com", "urbandictionary.com",
  "answers.com", "stackexchange.com", "stackoverflow.com", "deviantart.com",
  "artstation.com", "behance.net", "dribbble.com", "xiaohongshu.com", "zhihu.com",
]);

/** 高权重大厂 / 头部工具站 / 大型图库与游戏媒体 */
const GIANT_SITES = new Set([
  "canva.com", "adobe.com", "capcut.com", "media.io", "fotor.com", "veed.io",
  "photoroom.com", "picsart.com", "kapwing.com", "invideo.io", "clipchamp.com",
  "runwayml.com", "krea.ai", "pika.art", "luma.ai", "lumalabs.ai", "klingai.com",
  "pixverse.ai", "pollo.ai", "aiease.ai", "insmind.com", "pixelcut.ai", "clipfly.ai",
  "myedit.online", "wondershare.com", "remove.bg", "ilovepdf.com", "iloveimg.com",
  "smallpdf.com", "pdf24.org", "cloudconvert.com", "convertio.co", "ezgif.com",
  "photopea.com", "figma.com", "notion.so", "shutterstock.com", "dreamstime.com",
  "gettyimages.com", "istockphoto.com", "freepik.com", "vecteezy.com",
  "paperlesspost.com", "tenorshare.ai", "hitpaw.com", "makeviral.ai", "godofprompt.ai",
  "vevo.com", "sejda.com", "pdfcandy.com", "sodapdf.com", "barcodesinc.com",
  "tec-it.com", "k5learning.com", "math-drills.com", "education.com", "liveworksheets.com",
  "google.com", "openai.com", "chatgpt.com", "anthropic.com", "claude.ai",
  "microsoft.com", "apple.com", "amazon.com", "github.com", "huggingface.co",
  "wikipedia.org", "wikihow.com", "forbes.com", "techradar.com", "theverge.com",
  "wired.com", "cnet.com", "pcmag.com", "zapier.com", "hubspot.com",
  "shopify.com", "play.google.com", "apps.apple.com", "steampowered.com",
  "roblox.com", "itch.io", "poki.com", "crazygames.com",
  "ign.com", "gamespot.com", "pcgamer.com", "gamerant.com", "polygon.com",
  "kotaku.com", "dexerto.com", "sportskeeda.com", "beebom.com", "progameguides.com",
  "pocketgamer.com", "destructoid.com", "eurogamer.net", "vg247.com", "thegamer.com",
  "screenrant.com", "dualshockers.com", "game8.co",
]);

const STOP_WORDS = new Set([
  "the", "of", "a", "an", "in", "on", "to", "for", "and", "or", "at", "by", "from", "with",
  "is", "my", "your", "how", "make", "create", "free", "online", "best", "new", "app", "tool",
  "ai", "video", "photo", "image", "trend", "viral", "generator", "maker", "prompt", "prompts",
]);

function extractContentTokens(keyword) {
  return asciiFold(keyword)
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
}

function isDedicatedToolSite(site, keyword, isHomepage) {
  if (!site || WEAK_UGC_SITES.has(site) || GIANT_SITES.has(site)) return false;
  const hostCore = slugOf(site.split(".")[0]);
  const fullSlug = slugOf(keyword);
  if (fullSlug.length >= 4 && hostCore.includes(fullSlug)) return true;

  const tokens = extractContentTokens(keyword);
  if (tokens.length >= 2) {
    const joined = tokens.join("");
    if (joined.length >= 6 && hostCore.includes(joined)) return true;
    const first2 = tokens.slice(0, 2).join("");
    if (first2.length >= 6 && hostCore.includes(first2)) return true;
    const last2 = tokens.slice(-2).join("");
    if (last2.length >= 6 && hostCore.includes(last2)) return true;
  }
  for (const t of tokens) {
    if (t.length >= 7 && hostCore.includes(t)) return true;
  }
  if (isHomepage && tokens.length >= 2) {
    const hits = tokens.filter((t) => hostCore.includes(t)).length;
    if (hits >= 2) return true;
  }
  return false;
}

/** 计算 SERP 列表与关键词的相关度，防止 Yahoo/Bing 回退时搜偏成词典/单词结果 */
function measureSerpRelevance(urls, keyword) {
  const tokens = asciiFold(keyword)
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !new Set(["the", "for", "and", "with", "free", "online"]).has(t));

  if (!urls.length) return { relevantRatio: 0, dictNoiseCount: 0, offTopic: true };

  let dictNoiseCount = 0;
  let matchedUrls = 0;
  const checkSlice = urls.slice(0, 10);

  for (const raw of checkSlice) {
    let u;
    try { u = new URL(cleanUrl(raw)); } catch { continue; }
    const site = siteOf(u.hostname);
    if (IRRELEVANT_NOISE_SITES.has(site) || /\.gov$|\.mil$/.test(site)) {
      dictNoiseCount++;
      continue;
    }
    const hay = asciiFold(`${u.hostname} ${decodeURIComponent(u.pathname || "")}`).toLowerCase();
    const hitCount = tokens.filter((t) => hay.includes(t)).length;
    const need = tokens.length >= 3 ? 2 : 1;
    if (hitCount >= need || WEAK_UGC_SITES.has(site)) matchedUrls++;
  }

  const relevantRatio = checkSlice.length ? matchedUrls / checkSlice.length : 0;
  const offTopic = dictNoiseCount >= 2 || (tokens.length >= 2 && matchedUrls === 0);
  return { relevantRatio: Number(relevantRatio.toFixed(2)), dictNoiseCount, offTopic };
}

/** 自动归类到四大工具站赛道 */
export function classifyTrack(item) {
  const kw = asciiFold(item.keyword || "").toLowerCase();
  const text = `${kw} ${item.category || ""} ${item.summary || ""}`.toLowerCase();

  if (
    /\b(roblox|steam|minecraft|fortnite|genshin|valorant|pokemon|game|games|gaming|codes|tier list|wiki|walkthrough|mod|mods|skin|skins|seed|seeds|obby|rpg|fps|dps|hitbox|patch|dlc|boss|kabloom|trivia|simulator)\b/.test(
      text
    ) ||
    /游戏|攻略|兑换码|小游戏|问答游戏/.test(text)
  ) {
    return { id: "game_tool", label: "游戏工具/攻略站" };
  }

  if (
    /\b(kling|veo|sora|seedance|midjourney|flux|claude|gemini|o3|o4|grok|deepseek|qwen|llama|wan\s*\d|hunyuan|runway|hailuo|minimax|pika|suno|udio|cursor|windsurf|higgsfield|nano banana|pricing|alternative|benchmark)\b/.test(
      kw
    ) ||
    /新模型|模型落地页/.test(String(item.category || ""))
  ) {
    return { id: "model_ecosystem", label: "新模型/软件衍生站" };
  }

  if (
    /\b(pdf|cropper|barcode|qr|worksheet|bingo|calculator|converter|compressor|resizer|counter|timer|picker|synthid|remover|json|csv|svg|webp|color|palette|wrapped|font|matcher)\b/.test(
      kw
    ) ||
    /在线工具|教育工具|常青实用工具|图像工具|宾果卡工具/.test(String(item.category || ""))
  ) {
    return { id: "frontend_tool", label: "纯前端免费小工具" };
  }

  if (
    /\b(prompt|prompts|ai dance|ai trend|ai meme|ai video|ai photo|ai image|ai filter|face swap|image to video|text to video|style|portrait|avatar|anime|ghibli|action figure|plush|cartoon|figurine|doll|yearbook|kiss|hug|dance|viral|template|obsession|split screen|hairstyle|vevo|trend)\b/.test(
      text
    ) ||
    /提示词|病毒模板|图生视频|文生视频|特效|变装|照片|动画|贺卡|灵兽|合影|发型|剪辑玩法/.test(text) ||
    item.source === "media_io_new"
  ) {
    return { id: "ai_play_prompt", label: "AI 玩法/Prompt 模板站" };
  }

  return { id: "frontend_tool", label: "纯前端免费小工具" };
}

export function isShortLivedTrend(item) {
  const text = `${item.keyword || ""} ${item.summary || ""} ${item.riskAndTiming || ""} ${item.category || ""}`.toLowerCase();
  return (
    /\b(christmas|xmas|halloween|valentine|new year|2026|2027|wrapped|meme|tiktok|viral|trend|dance|challenge|santa|grinch|elf)\b/.test(
      text
    ) || /圣诞|新年|跨年|节日|一波流|时效|短期|爆梗|病毒/.test(text)
  );
}

/** 生成近义同梗归并键（例如把 trend linh thú / trend ai linh vật / trend ai con vật 归为同一簇） */
export function buildClusterKey(item) {
  const kw = asciiFold(item.keyword || "").toLowerCase();
  const sum = String(item.summary || "").toLowerCase();

  // 特殊高频跨语同梗识别（如越南/韩国灵兽合影、2027新年祝福、1980s复古照片、动漫对战等）
  if (/(linh\s*(thu|vat)|con\s*vat)/.test(kw) || /灵兽|代表动物/.test(sum)) return "cluster:vn-spirit-animal";
  if (/(1980s|80s).*(photo|prompt)/.test(kw)) return "cluster:80s-ai-photo-prompt";
  if (/ai\s*anime\s*fight/.test(kw)) return "cluster:ai-anime-fight";
  if (/obsession\s*trend/.test(kw)) return "cluster:viral-obsession-trend";
  if (/charlie\s*brown.*dance/.test(kw)) return "cluster:charlie-brown-dance";
  if (/((2027.*new\s*year|new\s*year.*2027).*wish|wish.*2027)/.test(kw)) return "cluster:2027-new-year-wishes";
  if (/(happy\s*2027\s*new\s*year|2027\s*happy\s*new\s*year|new\s*year\s*2027)/.test(kw)) return "cluster:happy-2027-new-year";

  // 通用词干归并：去除常见修饰词后排序拼键（至少 2 个核心词才归并）
  const genericMods = new Set(["ai", "free", "online", "generator", "maker", "video", "photo", "image", "prompt", "prompts", "trend", "make", "chatgpt", "tool", "app", "for", "with", "the", "a"]);
  const core = kw
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !genericMods.has(w))
    .sort();
  if (core.length >= 2) return `stem:${core.join("-")}`;
  return `exact:${item.normKey || slugOf(kw)}`;
}

/** 免费拉取 Google Autocomplete 下拉长尾词（建站直接当 H2 / FAQ） */
export async function fetchGoogleAutocomplete(keyword, maxCount = 7) {
  const q = String(keyword || "").trim();
  if (!q) return [];
  try {
    const url = `https://suggestqueries.google.com/complete/search?client=firefox&hl=en&gl=us&q=${encodeURIComponent(q)}`;
    const r = await fetch(url, {
      headers: { "user-agent": UA, accept: "application/json" },
      signal: AbortSignal.timeout(4500),
    });
    if (!r.ok) return [];
    const data = await r.json();
    const list = Array.isArray(data?.[1]) ? data[1] : [];
    const normSelf = q.toLowerCase();
    return list
      .map((s) => String(s || "").trim())
      .filter((s) => s && s.toLowerCase() !== normSelf)
      .slice(0, maxCount);
  } catch {
    return [];
  }
}

async function checkExtraDomains(keyword) {
  const words = asciiFold(keyword)
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return { joinedCom: null, hyphenCom: null, dotAi: null, joinedComFree: null, hyphenComFree: null, dotAiFree: null };

  // 如果词超过 4 个单词，额外用前 3 个核心词作为简洁 .ai 候选
  const joined = words.join("");
  const shortJoined = words.length > 4 ? words.slice(0, 3).join("") : joined;
  const hyphen = words.length > 1 ? words.join("-") : "";

  const out = {
    joinedCom: joined.length >= 3 && joined.length <= 42 ? `${joined}.com` : null,
    hyphenCom: hyphen && hyphen.length <= 45 ? `${hyphen}.com` : null,
    dotAi: shortJoined.length >= 3 && shortJoined.length <= 36 ? `${shortJoined}.ai` : null,
    joinedComFree: null,
    hyphenComFree: null,
    dotAiFree: null,
  };

  const probe = async (rdapBase, domain) => {
    try {
      const r = await fetch(`${rdapBase}${domain}`, {
        headers: { "user-agent": UA, accept: "application/rdap+json" },
        signal: AbortSignal.timeout(4500),
      });
      if (r.status === 404) return true;
      if (r.status === 200) return false;
    } catch { /* ignore */ }
    return null;
  };

  const [jRes, hRes, aiRes] = await Promise.all([
    out.joinedCom ? probe("https://rdap.verisign.com/com/v1/domain/", out.joinedCom) : null,
    out.hyphenCom ? probe("https://rdap.verisign.com/com/v1/domain/", out.hyphenCom) : null,
    out.dotAi ? probe("https://rdap.identitydigital.services/rdap/domain/", out.dotAi) : null,
  ]);
  out.joinedComFree = jRes;
  out.hyphenComFree = hRes;
  out.dotAiFree = aiRes;
  return out;
}

/**
 * 四赛道通用 SERP + 相关性抗跑偏校验 + 域名 RDAP 体检
 */
export async function analyzeToolSerp(keyword, opts = {}) {
  const topN = opts.topN || 10;
  let urls = [];
  let serpError = null;
  let queryUsed = keyword;

  try {
    urls = await fetchSerpTopUrls(keyword, { timeoutMs: 16000 });
  } catch (e) {
    serpError = e.message;
  }

  let rel = measureSerpRelevance(urls, keyword);
  // 若多词查询结果严重跑偏（如搜出一堆词典/政府门户），自动改用精确引号重查一次
  if (!serpError && rel.offTopic && /\s/.test(keyword.trim())) {
    try {
      await sleep(700);
      const exactQuery = `"${keyword.trim()}"`;
      const retryUrls = await fetchSerpTopUrls(exactQuery, { timeoutMs: 16000 });
      const retryRel = measureSerpRelevance(retryUrls, keyword);
      if (retryUrls.length >= 2 && (!retryRel.offTopic || retryRel.relevantRatio > rel.relevantRatio)) {
        urls = retryUrls;
        rel = retryRel;
        queryUsed = exactQuery;
      }
    } catch { /* 保留原结果并打 offTopic 标记 */ }
  }

  const seenSites = new Set();
  const topResults = [];
  const weakUgcHosts = [];
  const giantHosts = [];
  const dedicatedHosts = [];
  const otherHosts = [];
  let homepageCount = 0;

  for (const rawUrl of urls) {
    const cleaned = cleanUrl(rawUrl);
    let u;
    try { u = new URL(cleaned); } catch { continue; }
    const site = siteOf(u.hostname);
    if (!site || seenSites.has(site)) continue;
    // 剔除明显的词典/政府跑偏噪音（不误记为有效竞争或空位）
    if (IRRELEVANT_NOISE_SITES.has(site) || /\.gov$|\.mil$/.test(site)) continue;
    seenSites.add(site);

    const isHomepage = !u.pathname || u.pathname === "/" || /^\/[a-z]{2}(?:-[a-z]{2})?\/?$/i.test(u.pathname);
    if (isHomepage) homepageCount++;

    let bucket = "other";
    if (WEAK_UGC_SITES.has(site)) {
      bucket = "weak_ugc";
      weakUgcHosts.push(site);
    } else if (GIANT_SITES.has(site)) {
      bucket = "giant";
      giantHosts.push(site);
    } else if (isDedicatedToolSite(site, keyword, isHomepage)) {
      bucket = "dedicated";
      dedicatedHosts.push(site);
    } else {
      otherHosts.push(site);
    }

    topResults.push({ site, url: cleaned, isHomepage, bucket });
    if (topResults.length >= topN) break;
  }

  const extraDomain = await checkExtraDomains(keyword);
  const baseDomain = opts.checkCerts
    ? await checkDomainSignals(asciiFold(keyword), { checkCerts: true })
    : { slug: slugOf(keyword), dotComFree: extraDomain.joinedComFree, newCerts: [] };

  const serpOk = !serpError && topResults.length > 0 && !rel.offTopic;

  return {
    at: iso(),
    query: queryUsed,
    ok: serpOk,
    offTopic: rel.offTopic,
    relevantRatio: rel.relevantRatio,
    error: serpError || (rel.offTopic ? "SERP 疑似搜偏（已防误判，请点 Google 链接人工复核）" : null),
    totalSites: topResults.length,
    weakUgcCount: weakUgcHosts.length,
    weakUgcHosts,
    giantCount: giantHosts.length,
    giantHosts,
    dedicatedCount: dedicatedHosts.length,
    dedicatedHosts,
    otherHosts,
    homepageCount,
    top5: topResults.slice(0, 5),
    domain: {
      slug: baseDomain.slug,
      joinedCom: extraDomain.joinedCom,
      dotComFree: extraDomain.joinedComFree ?? baseDomain.dotComFree,
      hyphenCom: extraDomain.hyphenCom,
      hyphenComFree: extraDomain.hyphenComFree,
      dotAi: extraDomain.dotAi,
      dotAiFree: extraDomain.dotAiFree,
      newCerts7d: baseDomain.newCerts || [],
    },
  };
}

export function evaluateOpportunity(item, serp, trends) {
  const track = classifyTrack(item);
  const shortLived = isShortLivedTrend(item);
  const reasons = [];
  const warnings = [];

  const direction = String(item.direction || "");
  const isFalling = /明显回落|已回落/.test(direction);
  const isCooling = /回落中/.test(direction);

  const ratioPeak = trends?.ratioPeak ?? null;
  const ratioAvg = trends?.ratioAvg ?? null;
  const trendsGrowing = trends?.slope > 0.05;
  const trendsFalling = trends?.slope != null && trends.slope < -0.35;

  if (isFalling && !(ratioPeak != null && ratioPeak >= 0.08 && !trendsFalling)) {
    warnings.push(`原站显示「${direction}」，热度已过巅峰`);
    return buildResult("red", 20, track, shortLived, reasons, warnings, item, serp);
  }
  if (serp?.ok && serp.dedicatedCount >= 4) {
    warnings.push(`前 10 已出现 ${serp.dedicatedCount} 个精准专站（${serp.dedicatedHosts.slice(0, 3).join(", ")}），红海竞争`);
    return buildResult("red", 25, track, shortLived, reasons, warnings, item, serp);
  }
  if (serp?.ok && serp.giantCount >= 6 && serp.weakUgcCount === 0) {
    warnings.push(`前 10 被 ${serp.giantCount} 个高权重大厂占满且无 UGC 空位`);
    return buildResult("red", 28, track, shortLived, reasons, warnings, item, serp);
  }
  if ((serp?.domain?.newCerts7d?.length || 0) >= 4) {
    warnings.push(`近 7 天已有 ${serp.domain.newCerts7d.length} 个同行抢注同词 SSL 证书，站群已涌入`);
    return buildResult("red", 30, track, shortLived, reasons, warnings, item, serp);
  }

  let score = 50;

  if (item.dualSignal) {
    score += 18;
    reasons.push("多源双信号共振");
  } else if (item.source === "trend_delivery_tier1") {
    score += 10;
    reasons.push("入选 trend.delivery 第一梯队");
  } else if (item.source === "tool_sitemap") {
    score += 9;
    reasons.push("13 大头部工具站 Sitemap 近期上新验证");
  } else if (item.source === "trend_delivery_unfiltered") {
    score += 8;
    reasons.push("原站二/三梯队捞回的实用工具/游戏词");
  } else if (item.source === "media_io_new") {
    score += 6;
    reasons.push("Media.io Explore Zone 刚上新");
  }

  if (item.growthPct != null) {
    if (item.growthPct >= 200) {
      score += 12;
      reasons.push(`近期涨幅 +${item.growthPct}% 飙升`);
    } else if (item.growthPct >= 80) {
      score += 6;
      reasons.push(`近期涨幅 +${item.growthPct}%`);
    } else if (item.growthPct < -25) {
      score -= 12;
      warnings.push(`近期涨幅 ${item.growthPct}% 回落`);
    }
  }

  if (isCooling) {
    score -= 10;
    warnings.push("原站标注「回落中」，需快进快出");
  }

  const upDed = item.upstreamDedicatedPages;
  if (upDed != null) {
    if (upDed >= 10) {
      score -= 18;
      warnings.push(`上游标注 dedicatedPages=${upDed}（前两页同类专题页偏多，必须强差异化）`);
    } else if (upDed >= 6) {
      score -= 8;
      warnings.push(`上游标注 dedicatedPages=${upDed}（已有一定同类竞争）`);
    } else if (upDed <= 2) {
      score += 8;
      reasons.push(`上游实测 dedicatedPages=${upDed}（专门页极少）`);
    }
  }

  if (serp?.ok) {
    if (serp.dedicatedCount === 0) {
      score += 18;
      reasons.push("SERP 前 10 为 0 精准专站（蓝海空位）");
    } else if (serp.dedicatedCount === 1) {
      score += 8;
      reasons.push(`SERP 前 10 仅 1 个专站（${serp.dedicatedHosts[0]}）`);
    } else if (serp.dedicatedCount >= 2) {
      score -= 10;
      warnings.push(`已有 ${serp.dedicatedCount} 个专站进场（${serp.dedicatedHosts.join(", ")}）`);
    }

    if (serp.weakUgcCount >= 3) {
      score += 12;
      reasons.push(`前 10 有 ${serp.weakUgcCount} 个社媒/论坛弱竞争位（${serp.weakUgcHosts.slice(0, 3).join(", ")}）`);
    } else if (serp.weakUgcCount >= 1) {
      score += 4;
    }

    if (serp.giantCount >= 4) {
      score -= 12;
      warnings.push(`大厂占 ${serp.giantCount} 席（${serp.giantHosts.slice(0, 3).join(", ")}），正面对撞难`);
    } else if (serp.giantCount <= 1) {
      score += 6;
      reasons.push("大厂几乎未占位");
    }
  } else {
    warnings.push(serp?.error || "SERP 暂未测通，建议点 Google 链接人工复核");
  }

  if (trends?.ok) {
    const metric = ratioAvg != null && ratioAvg > 0 ? ratioAvg : ratioPeak;
    if (metric >= 0.2) {
      score += 12;
      reasons.push(`近 30 天 Google Trends 均值 ${ratioAvg ?? ratioPeak}× / 峰值 ${ratioPeak}× GPTs`);
    } else if (metric >= 0.04) {
      score += 6;
      reasons.push(`近 30 天 Google Trends 已起量（峰值 ${ratioPeak}× GPTs）`);
    } else if (trends.hasData === false || ratioPeak === 0) {
      score -= 4;
      warnings.push("美区近 30 天 Trends 暂未出曲线（极早期、小语种或偏社媒内热）");
    }
    if (trendsGrowing) {
      score += 5;
      reasons.push("近 30 天搜索曲线仍在爬坡");
    } else if (trendsFalling) {
      score -= 8;
      warnings.push("近 30 天 Google Trends 曲线走低");
    }
  }

  if (serp?.domain?.dotComFree === true) {
    score += 5;
    reasons.push(`精确域名 ${serp.domain.joinedCom} 未注册`);
  } else if (serp?.domain?.dotAiFree === true) {
    score += 2;
    reasons.push(`简洁域名 ${serp.domain.dotAi} 未注册`);
  }

  score = Math.max(0, Math.min(100, Math.round(score)));

  let light = "yellow";
  const highUpstreamComp = item.upstreamDedicatedPages != null && item.upstreamDedicatedPages >= 10;
  // 若 SERP 疑似跑偏（serp.ok === false），绝不盲给绿灯，最多给黄灯人工确认！
  if (score >= 74 && serp?.ok && serp.dedicatedCount <= 1 && serp.giantCount <= 3 && !isCooling && !highUpstreamComp) {
    light = "green";
  } else if (score < 48) {
    light = "red";
  }

  return buildResult(light, score, track, shortLived, reasons, warnings, item, serp);
}

function buildResult(light, score, track, shortLived, reasons, warnings, item, serp) {
  const dotComFree = serp?.domain?.dotComFree === true;
  const dotAiFree = serp?.domain?.dotAiFree === true;
  const slug = asciiFold(item.keyword || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  let siteStrategy = "母站子页快测";
  if (light === "red") {
    siteStrategy = "放弃 / 仅作观察";
  } else if (!shortLived && light === "green" && (dotComFree || dotAiFree) && (serp?.dedicatedCount || 0) <= 1) {
    siteStrategy = "可开独立新站（EMD）或母站重度专题";
  } else if (shortLived) {
    siteStrategy = "发母站子页（短周期爆梗，靠老域名当天秒收录）";
  } else {
    siteStrategy = "发母站子页测试，GSC 起量后再拆独立站";
  }

  const angles = [];
  if (track.id === "ai_play_prompt") {
    angles.push("避开纯文字 Prompt 撞车：优先做纯前端可交互小工具/示例对比页，或叠加西/葡/日/德多语言页");
  } else if (track.id === "model_ecosystem") {
    angles.push("避开品牌主词硬刚：主攻 pricing calculator / prompt templates / free alternative / vs 对比长尾");
  } else if (track.id === "game_tool") {
    angles.push("避开泛攻略站：优先做交互式计算器 / Codes 实时追踪 / Build 生成器等强停留工具页");
  } else {
    angles.push("纯浏览器本地计算（零 API 成本、免登录秒用）+ 配套 FAQ 承接长尾词吃 AdSense");
  }
  if ((serp?.weakUgcCount || 0) >= 2) {
    angles.push("前排大量社媒/论坛讨论，页面首屏直接放「一键在线体验/模板复制」可快速压过纯讨论帖");
  }

  return {
    light,
    badge: light === "green" ? "🟢 绿灯（立刻做）" : light === "yellow" ? "🟡 黄灯（母站测）" : "🔴 红灯（放弃）",
    score,
    track,
    shortLived,
    siteStrategy,
    suggestedSlug: `/${track.id === "ai_play_prompt" ? "templates" : track.id === "game_tool" ? "games" : "tools"}/${slug}`,
    differentiationAngle: angles.join("；"),
    reasons,
    warnings,
  };
}

export const serpPause = (ms = 1200) => sleep(ms);

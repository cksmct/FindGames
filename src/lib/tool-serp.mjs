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
  const s = String(raw || "")
    .replace(/(?:%c2%a0|%20|\u00a0|\s)+$/gi, "")
    .trim();
  try {
    const u = new URL(s);
    for (const p of ["msockid", "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid", "gclid"]) {
      u.searchParams.delete(p);
    }
    return u.href;
  } catch {
    return s;
  }
}

/** 明显与工具/玩法需求无关的词典、政府、医疗门户噪音（Bing 首词截断时常见） */
const IRRELEVANT_NOISE_SITES = new Set([
  "cambridge.org", "merriam-webster.com", "dictionary.com", "oxfordlearnersdictionaries.com",
  "collinsdictionary.com", "spanishdict.com", "wordreference.com", "linguee.com",
  "thesaurus.com", "britannica.com", "history.com", "ssa.gov", "justice.gov",
  "irs.gov", "dfas.mil", "mychart.org", "myactivity.google.com", "trendmicro.com",
  "verywellmind.com", "webmd.com", "additudemag.com", "add.org", "psychologytoday.com",
  "mayoclinic.org", "healthline.com", "clevelandclinic.org", "nih.gov",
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
  "pantone.com", "usatoday.com", "barbie.com", "mattel.com", "target.com", "walmart.com",
  "goodhousekeeping.com", "harrypotter.com", "wizardingworld.com", "nike.com", "yelp.com",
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

/**
 * 计算 SERP 列表与关键词的相关度，专门识破 Bing 无 Cookie 反爬「只搜第一个词」毒丸
 * 实测：搜 "add birthday hat to photo" / "convert 2d image to 3d" / "my year with chatgpt prompt" 时，
 * Bing 会静默返回仅匹配第 1 个单词（add/convert/my）的结果，后续 2..N 词命中数为 0。
 */
function measureSerpRelevance(urls, keyword) {
  const allTokens = asciiFold(keyword)
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !new Set(["the", "for", "and", "with", "to", "in", "of", "on", "at", "a", "an", "is", "your", "my"]).has(t));

  if (!urls.length) return { relevantRatio: 0, dictNoiseCount: 0, firstWordPoison: false, offTopic: true };

  let dictNoiseCount = 0;
  let matchedUrls = 0;
  let nonFirstHits = 0;
  const checkSlice = urls.slice(0, 10);
  const tailTokens = allTokens.slice(1).filter((t) => t.length >= 2 && !new Set(["free", "online"]).has(t));

  for (const raw of checkSlice) {
    let u;
    try { u = new URL(cleanUrl(raw)); } catch { continue; }
    const site = siteOf(u.hostname);
    if (IRRELEVANT_NOISE_SITES.has(site) || /\.gov$|\.mil$/.test(site)) {
      dictNoiseCount++;
      continue;
    }
    const hay = asciiFold(`${u.hostname} ${decodeURIComponent(u.pathname || "")}`).toLowerCase();
    const hitCount = allTokens.filter((t) => hay.includes(t)).length;
    const hitTail = tailTokens.some((t) => hay.includes(t));
    if (hitTail) nonFirstHits++;
    const need = allTokens.length >= 3 ? 2 : 1;
    if (hitCount >= need) matchedUrls++;
  }

  const relevantRatio = checkSlice.length ? matchedUrls / checkSlice.length : 0;
  // 多词查询（至少 2 个有效词）若前 10 条结果里对第 2..N 个词的命中为 0，极大概率是 Bing 首词截断毒丸！
  const firstWordPoison = tailTokens.length >= 1 && nonFirstHits === 0;
  const tooSparse = checkSlice.length <= 2 && matchedUrls === 0;
  const offTopic = dictNoiseCount >= 2 || firstWordPoison || tooSparse || (allTokens.length >= 2 && matchedUrls === 0);
  return { relevantRatio: Number(relevantRatio.toFixed(2)), dictNoiseCount, firstWordPoison, offTopic };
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

  // 特殊高频跨语同梗识别（如越南/韩国灵兽合影、哈利波特分院帽测试、2027新年祝福、1980s复古照片、动漫对战等）
  if (/(linh\s*(thu|vat)|con\s*vat)/.test(kw) || /灵兽|代表动物/.test(sum)) return "cluster:vn-spirit-animal";
  if (/(harry\s*potter|pottermore).*(house|sorting|quiz)/.test(kw)) return "cluster:harry-potter-house-quiz";
  if (/(1980s|80s).*(photo|prompt)/.test(kw)) return "cluster:80s-ai-photo-prompt";
  if (/ai\s*anime\s*fight/.test(kw)) return "cluster:ai-anime-fight";
  if (/obsession\s*trend/.test(kw)) return "cluster:viral-obsession-trend";
  if (/charlie\s*brown.*dance/.test(kw)) return "cluster:charlie-brown-dance";
  if (/((2027.*new\s*year|new\s*year.*2027).*wish|wish.*2027)/.test(kw)) return "cluster:2027-new-year-wishes";
  if (/(happy\s*2027\s*new\s*year|2027\s*happy\s*new\s*year|new\s*year\s*2027$|new\s*year\s*2027\s*countdown)/.test(kw)) return "cluster:happy-2027-new-year";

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

/** 免费拉取 Google Autocomplete 下拉长尾词（带相关性过滤，剔除无关词义跑偏） */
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
    const normSelf = asciiFold(q).toLowerCase();
    const coreTokens = extractContentTokens(q);
    return list
      .map((s) => String(s || "").trim())
      .filter((s) => {
        if (!s) return false;
        const low = asciiFold(s).toLowerCase();
        if (low === normSelf) return false;
        // 至少包含原词核心词根（多词查询需包含至少 2 个核心词，防止 pet -> pet cause meaning / board -> college board）
        if (coreTokens.length >= 2) {
          const hits = coreTokens.filter((t) => low.includes(t)).length;
          return hits >= 2;
        }
        if (coreTokens.length === 1) return low.includes(coreTokens[0]);
        return true;
      })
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
  if (!words.length) return { joinedCom: null, hyphenCom: null, dotAi: null, joinedComFree: null, hyphenComFree: null, dotAiFree: null, tooLongForEmd: false };

  const joined = words.join("");
  // 超过 26 个字符的超长长尾词（如 chatgptchristmasphotopromptsforcouples.com）根本不适合注册精确域名
  const tooLongForEmd = joined.length > 26 || words.length > 4;
  const hyphen = !tooLongForEmd && words.length > 1 ? words.join("-") : "";

  const out = {
    tooLongForEmd,
    joinedCom: !tooLongForEmd && joined.length >= 3 ? `${joined}.com` : null,
    hyphenCom: hyphen && hyphen.length <= 30 ? `${hyphen}.com` : null,
    dotAi: !tooLongForEmd && joined.length >= 3 ? `${joined}.ai` : null,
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

/** 可选正宗 Google SERP 通道（配置 SERPER_API_KEY 即启用，零搜偏） */
async function fetchSerperUrls(keyword) {
  const key = (process.env.SERPER_API_KEY || "").trim();
  if (!key) return null;
  const r = await fetch("https://google.serper.dev/search", {
    method: "POST",
    headers: { "X-API-KEY": key, "Content-Type": "application/json" },
    body: JSON.stringify({ q: keyword, gl: "us", hl: "en", num: 12 }),
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error(`Serper HTTP ${r.status}`);
  const j = await r.json();
  return (j.organic || []).map((x) => x.link).filter(Boolean);
}

/**
 * 四赛道通用 SERP + 首词毒丸防御 + 域名 RDAP 体检
 */
export async function analyzeToolSerp(keyword, opts = {}) {
  const topN = opts.topN || 10;
  let urls = [];
  let serpError = null;
  let serpProvider = "free";
  let queryUsed = keyword;

  try {
    const serperUrls = await fetchSerperUrls(keyword);
    if (serperUrls && serperUrls.length) {
      urls = serperUrls;
      serpProvider = "serper_google";
    } else {
      urls = await fetchSerpTopUrls(keyword, { timeoutMs: 16000 });
    }
  } catch (e) {
    serpError = e.message;
  }

  let rel = serpProvider === "serper_google"
    ? { relevantRatio: 1, dictNoiseCount: 0, firstWordPoison: false, offTopic: false }
    : measureSerpRelevance(urls, keyword);

  const kwLower = asciiFold(keyword).toLowerCase();
  const seenSites = new Set();
  const topResults = [];
  const weakUgcHosts = [];
  const giantHosts = [];
  const dedicatedHosts = [];
  const otherHosts = [];
  let homepageCount = 0;

  // 🛑 如果触发 Bing 首词截断毒丸或搜偏，彻底清空垃圾 URL，不展示也不喂给 AI！
  if (!serpError && !rel.offTopic) {
    for (const rawUrl of urls) {
      const cleaned = cleanUrl(rawUrl);
      let u;
      try { u = new URL(cleaned); } catch { continue; }
      const site = siteOf(u.hostname);
      if (!site || seenSites.has(site)) continue;
      if (IRRELEVANT_NOISE_SITES.has(site) || /\.gov$|\.mil$/.test(site)) continue;
      seenSites.add(site);

      const isHomepage = !u.pathname || u.pathname === "/" || /^\/[a-z]{2}(?:-[a-z]{2})?\/?$/i.test(u.pathname);
      if (isHomepage) homepageCount++;

      // 如果关键词本身包含该社媒名（例如 instagram wrapped prompt 的 instagram.com），不算“弱竞争 UGC”，按平台官方大厂计
      const siteBrand = site.split(".")[0];
      const isSelfPlatform = WEAK_UGC_SITES.has(site) && siteBrand.length >= 4 && kwLower.includes(siteBrand);

      let bucket = "other";
      if (WEAK_UGC_SITES.has(site) && !isSelfPlatform) {
        bucket = "weak_ugc";
        weakUgcHosts.push(site);
      } else if (GIANT_SITES.has(site) || isSelfPlatform) {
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
  }

  const extraDomain = await checkExtraDomains(keyword);
  const baseDomain = opts.checkCerts && !extraDomain.tooLongForEmd
    ? await checkDomainSignals(asciiFold(keyword), { checkCerts: true })
    : { slug: slugOf(keyword), dotComFree: extraDomain.joinedComFree, newCerts: [] };

  const serpOk = !serpError && !rel.offTopic && topResults.length >= 2;
  const errMsg = serpError
    ? serpError
    : rel.firstWordPoison
      ? "免费搜索引擎截断多词查询（已自动拦截防误判），请点下方 Google SERP 链接人工核验"
      : rel.offTopic || topResults.length < 2
        ? "免费 SERP 有效结果不足或疑似搜偏，请点下方 Google SERP 链接人工核验"
        : null;

  return {
    at: iso(),
    provider: serpProvider,
    query: queryUsed,
    ok: serpOk,
    offTopic: !serpOk,
    firstWordPoison: Boolean(rel.firstWordPoison),
    relevantRatio: rel.relevantRatio,
    error: errMsg,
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
      tooLongForEmd: extraDomain.tooLongForEmd,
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

/**
 * 客观透明四档评级（零黑盒凑分，完全由硬数据条件决定）：
 *   - verified  🟢 强验证机会：30d Google Trends 实测有量(峰≥0.05× GPTs) + SERP 正常 + 专站≤1 + 大厂≤3 + 未回落 + 上游未满
 *   - early     🔵 早期社媒信号：SERP 正常 + 专站≤1 + 大厂≤3 + 未回落 + 上游未满，但美区 30d Trends 暂未出曲线（极早期/小语种/社媒梗）
 *   - contested 🟡 竞争已起/待复核：已有 2~3 个专站、或大厂 4~5 家、或上游 dedicatedPages≥10、或回落中、或 SERP 搜偏需人工确认
 *   - skip      🔴 跳过：已明显回落、或专站≥4（红海）、或大厂≥6且无UGC、或近7天同行抢注证书≥4
 */
export function evaluateOpportunity(item, serp, trends) {
  const track = classifyTrack(item);
  const shortLived = isShortLivedTrend(item);
  const reasons = [];
  const warnings = [];

  const direction = String(item.direction || "");
  const isFalling = /明显回落|已回落/.test(direction);
  const isCooling = /回落中/.test(direction);

  const ratioPeak = trends?.ok && trends.ratioPeak != null ? Number(trends.ratioPeak) : null;
  const ratioAvg = trends?.ok && trends.ratioAvg != null ? Number(trends.ratioAvg) : null;
  const hasRealTrends = ratioPeak != null && ratioPeak >= 0.05;
  const trendsGrowing = trends?.ok && trends.slope > 0.1;
  const trendsFalling = trends?.ok && trends.slope != null && trends.slope < -0.35;
  const upDed = item.upstreamDedicatedPages;

  // 汇总客观事实证据（不做拍脑袋加减分）
  if (item.dualSignal) reasons.push("多源双信号共振");
  if (item.growthPct != null && item.growthPct >= 80) reasons.push(`原站近期涨幅 +${item.growthPct}%`);

  if (hasRealTrends) {
    reasons.push(`近 30 天 Trends 实测均值 ${ratioAvg ?? ratioPeak}× / 峰值 ${ratioPeak}× GPTs`);
    if (trendsGrowing) reasons.push("近 7 天较前 3 周仍在加速爬坡");
    else if (trendsFalling) warnings.push("近 7 天较前 3 周搜索热度走低");
  } else if (trends?.ok) {
    warnings.push("美区近 30 天 Trends 暂未出曲线（极早期、小语种或偏社媒内热，需求待验证）");
  } else {
    warnings.push("Google Trends 暂未测通，建议点右侧 30d 链接人工看曲线");
  }

  if (serp?.ok) {
    if (serp.dedicatedCount === 0) reasons.push("SERP 前 10 为 0 个精准专站");
    else if (serp.dedicatedCount === 1) reasons.push(`SERP 前 10 仅 1 个专站（${serp.dedicatedHosts[0]}）`);
    else if (serp.dedicatedCount >= 2) warnings.push(`SERP 前 10 已有 ${serp.dedicatedCount} 个精准专站（${serp.dedicatedHosts.slice(0, 3).join(", ")}）`);

    if (serp.weakUgcCount >= 2) reasons.push(`前 10 有 ${serp.weakUgcCount} 个社媒/论坛弱竞争位（${serp.weakUgcHosts.slice(0, 3).join(", ")}）`);
    if (serp.giantCount >= 4) warnings.push(`高权重大厂占 ${serp.giantCount} 席（${serp.giantHosts.slice(0, 3).join(", ")}）`);
    else if (serp.giantCount <= 1) reasons.push("大厂几乎未占位");
  } else {
    warnings.push(serp?.error || "SERP 暂未测通或疑似搜偏，需点 Google 链接人工复核");
  }

  if (upDed != null) {
    if (upDed >= 10) warnings.push(`上游披露 dedicatedPages=${upDed}（同类专题页已偏多）`);
    else if (upDed <= 2) reasons.push(`上游实测 dedicatedPages=${upDed}（专门页极少）`);
  }
  if (isCooling) warnings.push("原站标注「回落中」，窗口期紧");
  if (serp?.domain?.dotComFree === true) reasons.push(`${serp.domain.joinedCom} 未注册`);
  else if (serp?.domain?.dotAiFree === true) reasons.push(`${serp.domain.dotAi} 未注册`);

  // 硬条件四档判定（完全透明、可反推）
  let tier = "contested";
  if (
    (isFalling && !(hasRealTrends && !trendsFalling)) ||
    (serp?.ok && serp.dedicatedCount >= 4) ||
    (serp?.ok && serp.giantCount >= 6 && serp.weakUgcCount === 0) ||
    (serp?.domain?.newCerts7d?.length || 0) >= 4
  ) {
    tier = "skip";
    if (isFalling) warnings.unshift(`原站显示「${direction}」，热度已过巅峰`);
  } else {
    const roomOpen =
      Boolean(serp?.ok) &&
      serp.dedicatedCount <= 1 &&
      serp.giantCount <= 3 &&
      !isCooling &&
      !(upDed != null && upDed >= 10);

    if (roomOpen && hasRealTrends) {
      tier = "verified";
    } else if (roomOpen && !hasRealTrends) {
      tier = "early";
    } else {
      tier = "contested";
    }
  }

  return buildResult(tier, track, shortLived, reasons, warnings, item, serp, trends);
}

const TIER_META = {
  verified: { rank: 3, badge: "🟢 强验证机会", shortLabel: "🟢 强验证" },
  early: { rank: 2, badge: "🔵 早期社媒信号", shortLabel: "🔵 早期信号" },
  contested: { rank: 1, badge: "🟡 竞争已起/待复核", shortLabel: "🟡 竞争/复核" },
  skip: { rank: 0, badge: "🔴 跳过", shortLabel: "🔴 跳过" },
};

function buildResult(tier, track, shortLived, reasons, warnings, item, serp, trends) {
  const meta = TIER_META[tier] || TIER_META.contested;
  const dotComFree = serp?.domain?.dotComFree === true;
  const dotAiFree = serp?.domain?.dotAiFree === true;
  const slug = asciiFold(item.keyword || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  // 客观硬标签摘要（替代拍脑袋分数框）
  let objectiveTag = meta.shortLabel;
  if (tier === "verified" && trends?.ok && trends.ratioPeak > 0) {
    objectiveTag = `🟢 强验证 · ${trends.ratioPeak}×`;
  } else if (tier === "early") {
    objectiveTag = `🔵 早期信号 · ${serp?.dedicatedCount ?? 0}专站`;
  } else if (tier === "contested") {
    objectiveTag = serp?.offTopic
      ? "🟡 需人工复核 SERP"
      : `🟡 竞争已起 · ${serp?.dedicatedCount ?? "?"}专/${serp?.giantCount ?? "?"}大厂`;
  } else {
    objectiveTag = `🔴 跳过 · ${serp?.dedicatedCount >= 4 ? `${serp.dedicatedCount}专站` : "已回落/饱和"}`;
  }

  let siteStrategy = "母站子页快测";
  if (tier === "skip") {
    siteStrategy = "放弃 / 仅作观察";
  } else if (tier === "verified" && !shortLived && (dotComFree || dotAiFree) && (serp?.dedicatedCount || 0) <= 1) {
    siteStrategy = "可开独立新站（EMD）或母站重度专题";
  } else if (tier === "early") {
    siteStrategy = "发母站子页赌早期红利（未出 Trends 曲线前别急着买域名）";
  } else if (shortLived) {
    siteStrategy = "发母站子页（短周期爆梗，靠老域名当天秒收录）";
  } else {
    siteStrategy = "发母站子页切长尾测试，GSC 起量后再拆独立站";
  }

  const angles = [];
  if (track.id === "ai_play_prompt") {
    angles.push("避开纯文字 Prompt 撞车：优先做可交互示例页/模板生成器，或叠加西/葡/日/德多语言页");
  } else if (track.id === "model_ecosystem") {
    angles.push("避开品牌主词硬刚：主攻 pricing calculator / prompt templates / free alternative / vs 对比长尾");
  } else if (track.id === "game_tool") {
    angles.push("避开泛攻略站：优先做交互式计算器 / Codes 实时追踪 / Build 生成器等强停留工具页");
  } else if (/\b(3d|synthid|watermark|face|video|voice|enhance|upscale)\b/i.test(String(item.keyword || ""))) {
    angles.push("AI 能力型工具：先上教程/效果对比+外部工具联盟测流量，GSC 起量后再接按量 API + Credits 付费");
  } else {
    angles.push("轻量化免登录在线工具（优先浏览器本地处理、零 API 成本）+ 配套 FAQ 承接长尾词吃 AdSense");
  }
  if ((serp?.weakUgcCount || 0) >= 2) {
    angles.push("前排大量社媒/论坛讨论，页面首屏直接放「一键在线体验/模板复制」可快速压过纯讨论帖");
  }

  return {
    light: tier,          // verified | early | contested | skip
    tierRank: meta.rank,  // 3 | 2 | 1 | 0（仅用于同日内排序，不伪装成百分制）
    badge: meta.badge,
    shortLabel: meta.shortLabel,
    objectiveTag,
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

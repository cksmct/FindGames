/**
 * ⚔️ 反超机会雷达（Challenger Radar）：全品类寻找「真需求 + 首页对手弱/新 + 可改进反超」的 Web 建站新词
 *
 * 三道硬漏斗：
 *   1. 全品类多源汇聚：Toolify 最新工具分片 + AIxploria + Futurepedia + ai-radar（含13家工具厂）
 *      + minigames（H5小游戏）+ games（新游攻略）+ trends/keywords（全网跨品类泛Web工具/实用词）
 *   2. Google Trends 硬验证：vs GPTs >= 0.1× 或 二级小基准 >= 0.15×（无撞名），绝不推伪需求
 *   3. 免费 SERP 首页对手体检 + Wayback CDX 域名建站年龄 + .com 抢注检查：
 *      量化「巨头数 / 独立小站数 / 帖子占坑数 / 最年轻首页站月龄」，自动输出可执行的反超打法。
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { dataPath, readJson, writeJson, iso, sleep, log, pMap } from "./util.mjs";
import { createSession, isTrendsRateLimited } from "./trends.mjs";
import { fetchCompareGroup, buildCompareQuery, analyzeCompareCurve, evaluateSustainedDemand, isGenericCollisionName } from "./interest.mjs";
import { checkDomainSignals, fetchSerpTopUrls } from "./serp.mjs";
import { discoverAutocompleteLeads, fetchNonAiToolSitemaps } from "./demand-discovery.mjs";
import { AAA_SUBSTR, AAA_FRANCHISES } from "./detect.mjs";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const DDG = "https://html.duckduckgo.com/html/?q=";

const GIANT_DOMAINS = new Set([
  "adobe.com", "canva.com", "google.com", "microsoft.com", "apple.com", "amazon.com",
  "wikipedia.org", "wondershare.com", "media.io", "fotor.com", "veed.io", "kapwing.com",
  "figma.com", "openai.com", "anthropic.com", "huggingface.co", "steampowered.com",
  "roblox.com", "poki.com", "crazygames.com", "itch.io", "nytimes.com", "forbes.com",
  "techradar.com", "pcmag.com", "fandom.com", "ign.com", "pcgamer.com", "gamesradar.com",
  "progameguides.com", "pocketgamer.com", "destructoid.com", "dexerto.com", "beebom.com",
  "canva.cn", "picsart.com", "photoroom.com", "remove.bg", "ilovepdf.com", "iloveimg.com",
  "smallpdf.com", "dropbox.com", "notion.so", "atlassian.com", "cloudflare.com",
  "ibm.com", "oracle.com", "salesforce.com", "hubspot.com", "shopify.com", "wix.com",
  "squarespace.com", "godaddy.com", "bbc.com", "cnn.com", "reuters.com", "bloomberg.com",
  "cnet.com", "theverge.com", "techcrunch.com", "wired.com", "zdnet.com", "tomsguide.com",
  "play.google.com", "apps.apple.com", "meta.com", "nvidia.com", "amd.com", "intel.com",
  "nintendo.com", "playstation.com", "xbox.com", "ea.com", "ubisoft.com", "rockstargames.com",
  "bandainamcoent.com", "blizzard.com", "riotgames.com", "epicgames.com", "plarium.com", "xlgames.com",
  "bestbuy.com", "target.com", "walmart.com", "gamestop.com", "ebay.com", "etsy.com", "blackfriday.com",
  "netflix.com", "imdb.com", "time.com", "cbr.com", "kotaku.com", "polygon.com", "eurogamer.net",
  "gamespot.com", "gamerant.com", "screenrant.com", "guinnessworldrecords.com", "chess.com",
  "britannica.com", "investopedia.com", "healthline.com", "webmd.com", "zillow.com",
  "the-decoder.com", "the-decoder.de", "bn-ent.net",
]);

const UGC_DOMAINS = new Set([
  "reddit.com", "youtube.com", "youtu.be", "github.com", "medium.com", "quora.com",
  "dev.to", "news.ycombinator.com", "stackoverflow.com", "stackexchange.com",
  "tiktok.com", "x.com", "twitter.com", "facebook.com", "linkedin.com", "pinterest.com",
  "substack.com", "wordpress.com", "blogspot.com", "twitch.tv", "discord.com",
  "producthunt.com", "alternativeto.net", "g2.com", "capterra.com", "trustpilot.com",
]);

const NON_WEB_BLOCK_RE =
  /\b(0day|zero[- ]day|lockscreen|bypass|jailbreak|firmware|router|modem|decompilation|recompilation|recomp\b|pc port|emulator|bios|kernel|driver|rootkit|wise care|crack|keygen|cheat|pro win|pc release|gta 6|gta vi|weather|forecast|gold rate|silver rate|stock price|share price|lottery|vs\.?|match|score|highlights|election|earthquake|hurricane|black friday|switch 2|zelda edition|world chess champion|hypothesis|the decoder)\b|光猫|凭据提取/i;

const GENERAL_WEB_INTENT_RE =
  /\b(calculator|converter|generator|remover|tracker|checker|estimator|planner|formatter|compressor|translator|countdown|timer|quiz|test|template|calendar|builder|maker|finder|lookup|viewer|analyzer|decoder|encoder|splitter|merger|upscaler|enhancer|summarizer|transcriber|extractor)\b/i;

const MULTI_TLD = /\.(co|com|net|org|gov|edu|ac|or|ne|go)\.[a-z]{2}$/;
function siteOf(host) {
  const h = String(host || "").toLowerCase().replace(/^www\./, "");
  if (!h) return "";
  const parts = h.split(".");
  if (MULTI_TLD.test(h)) return parts.slice(-3).join(".");
  return parts.slice(-2).join(".");
}

function isCleanTerm(term) {
  const s = String(term || "").trim();
  if (!s || s.length < 4 || s.length > 48) return false;
  if (/%[0-9a-f]{2}/i.test(s) || /[^\x20-\x7e]/.test(s)) return false;
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length > 6 || /^\d+$/.test(s)) return false;
  if (NON_WEB_BLOCK_RE.test(s) || AAA_FRANCHISES.test(s) || AAA_SUBSTR.test(s)) return false;
  if (isGenericCollisionName(s)) return false;
  if (/^(google|apple|amazon|microsoft|meta|chatgpt|openai|claude|youtube|reddit|github|twitter|facebook|instagram|tiktok|netflix|spotify|hey|eggs|delivery|pause|ping|remember|drift|dodge|other|others|victory|mandy|reloc|xcl)$/i.test(s)) return false;
  return true;
}

async function fetchText(url, timeoutMs = 15000) {
  const r = await fetch(url, {
    headers: { "user-agent": UA, "accept-encoding": "gzip, deflate" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    return zlib.gunzipSync(buf).toString("utf8");
  }
  return buf.toString("utf8");
}

function loadGz(file, fallback = null) {
  try {
    const buf = fs.readFileSync(file);
    const str = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf).toString("utf8") : buf.toString("utf8");
    return JSON.parse(str);
  } catch { return fallback; }
}

function saveGz(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, zlib.gzipSync(Buffer.from(JSON.stringify(data), "utf8")));
}

/** 1. 拉取 AI 工具目录新收录（Toolify 最新工具分片 + AIxploria 最新页 + Futurepedia 增量） */
async function fetchDirectoryLeads(cfg) {
  const dir = dataPath(cfg, ".challenger-sitemaps");
  fs.mkdirSync(dir, { recursive: true });
  const out = [];

  // (a) AIxploria 最新 AI 工具页（200 OK，天然按最新排序）
  try {
    const html = await fetchText("https://www.aixploria.com/en/last-ai/", 14000);
    const seen = new Set();
    for (const m of html.matchAll(/href="(https:\/\/www\.aixploria\.com\/en\/([a-z0-9-]+)\/)"/gi)) {
      const slug = m[2];
      if (!slug || /^(last-ai|category|categories|blog|news|about|contact|submit|top-100|free-ai|ai-tools|best-ai)/i.test(slug)) continue;
      if (seen.has(slug)) continue;
      seen.add(slug);
      const term = slug.replace(/-ai$/i, "").replace(/-/g, " ").trim().toLowerCase();
      if (!isCleanTerm(term)) continue;
      out.push({
        term,
        track: "ai",
        source: "AIxploria 最新收录",
        url: m[1],
        summary: "AIxploria 2026 最新收录 AI 工具",
      });
      if (out.length >= 16) break;
    }
  } catch (e) {
    log("dim", `  challenger AIxploria 跳过: ${e.message}`);
  }

  // (b) Toolify Sitemap 最新工具分片增量
  try {
    const idxXml = await fetchText("https://www.toolify.ai/sitemap.xml", 14000);
    const toolShards = [...idxXml.matchAll(/<loc>\s*(https:\/\/www\.toolify\.ai\/sitemap_tools_\d+\.xml)\s*<\/loc>/gi)].map((m) => m[1]);
    if (toolShards.length) {
      const latestShard = toolShards[toolShards.length - 1];
      const shardXml = await fetchText(latestShard, 18000);
      const locs = [...shardXml.matchAll(/<loc>\s*(https:\/\/www\.toolify\.ai\/tool\/([a-z0-9-]+))\s*<\/loc>/gi)];
      const snapFile = path.join(dir, "toolify-latest.json.gz");
      const oldSet = new Set(loadGz(snapFile, []) || []);
      const curUrls = locs.map((m) => m[1]);
      const picked = oldSet.size
        ? locs.filter((m) => !oldSet.has(m[1])).slice(0, 16)
        : locs.slice(-12).reverse();
      if (curUrls.length) saveGz(snapFile, curUrls);
      for (const m of picked) {
        const term = m[2].replace(/-/g, " ").trim().toLowerCase();
        if (!isCleanTerm(term)) continue;
        out.push({
          term,
          track: "tool",
          source: "Toolify 新收录",
          url: m[1],
          summary: "Toolify 最新工具分片收录产品",
        });
      }
    }
  } catch (e) {
    log("dim", `  challenger Toolify sitemap 跳过: ${e.message}`);
  }

  // (c) Futurepedia Sitemap 增量
  try {
    const fpXml = await fetchText("https://www.futurepedia.io/sitemap_tools.xml", 15000);
    const locs = [...fpXml.matchAll(/<loc>\s*(https:\/\/www\.futurepedia\.io\/tool\/([a-z0-9-]+))\s*<\/loc>/gi)];
    const snapFile = path.join(dir, "futurepedia.json.gz");
    const oldSet = new Set(loadGz(snapFile, []) || []);
    const curUrls = locs.map((m) => m[1]);
    const picked = oldSet.size
      ? locs.filter((m) => !oldSet.has(m[1])).slice(0, 12)
      : locs.slice(-10).reverse();
    if (curUrls.length) saveGz(snapFile, curUrls);
    for (const m of picked) {
      const term = m[2].replace(/-/g, " ").trim().toLowerCase();
      if (!isCleanTerm(term)) continue;
      out.push({
        term,
        track: "tool",
        source: "Futurepedia 新收录",
        url: m[1],
        summary: "Futurepedia 最新收录工具",
      });
    }
  } catch (e) {
    log("dim", `  challenger Futurepedia 跳过: ${e.message}`);
  }

  return out;
}

/** 2. 汇聚本地全库多赛道候选（AI/工具 + H5小游戏 + 新游攻略 + 跨品类泛Web热词） */
function collectLocalCandidates(cfg) {
  const out = [];

  // (a) ai-radar.json（优先已有正搜索量或小基准有量词）
  const aiDoc = readJson(dataPath(cfg, "ai-radar.json"), null);
  for (const l of (aiDoc && aiDoc.leads) || []) {
    if (!l || !isCleanTerm(l.term)) continue;
    if ((l.sources || []).length === 1 && l.sources[0] === "App Store") continue;
    if (l.oldBackfill) continue;
    const track = l.category === "tool" || l.toolSitemap ? "tool" : (l.category === "ai" || l.category === "media" ? "ai" : "tool");
    out.push({
      term: String(l.term).trim().toLowerCase(),
      track,
      source: (l.sources || []).join(" · ") || "AI/工具雷达",
      url: l.primaryUrl || "",
      summary: l.summary || "",
      cmp: l.cmp || null,
      smallCmp: l.smallCmp || null,
      domain: l.domain || null,
      toolSitemap: l.toolSitemap || null,
    });
  }

  // (b) minigames.json（已过 Trends 验证且可独立自研/可 iframe 的 H5 游戏）
  const mgDoc = readJson(dataPath(cfg, "minigames.json"), null);
  for (const m of (mgDoc && mgDoc.items) || []) {
    if (!m || !m.trendsVerified || !isCleanTerm(m.name)) continue;
    if (!m.canIndependent && !m.canIframe) continue;
    out.push({
      term: String(m.name).trim(),
      track: "minigame",
      source: (m.sourceLabels || []).join(" · ") || "H5小游戏雷达",
      url: m.pageUrl || m.iframeUrl || "",
      summary: m.buildMode === "both" ? "🛠️ 可独立做 + 🖼️ 合法 iframe" : m.canIframe ? "🖼️ 官方合法 iframe 可嵌" : "🛠️ 轻量玩法可 AI 独立复刻",
      cmp: m.cmp || null,
      smallCmp: m.smallCmp || null,
      domain: m.domain || null,
      iframeUrl: m.iframeUrl || null,
    });
  }

  // (c) games.json（必须有明确 45 天内发售日且已有实测搜索量的近期新游攻略站机会）
  const gamesDoc = readJson(dataPath(cfg, "games.json"), null);
  const nowMs = Date.now();
  for (const g of (gamesDoc && gamesDoc.items) || []) {
    if (!g || !isCleanTerm(g.name)) continue;
    const created = (g.stats && g.stats.created) || g.srcCreated;
    const ageD = created ? (nowMs - Date.parse(created)) / 86400_000 : null;
    if (ageD == null || !Number.isFinite(ageD) || ageD > 45 || ageD < -30) continue;
    const hasPosCmp = evaluateSustainedDemand(g.cmp).ok;
    if (!hasPosCmp) continue;
    out.push({
      term: String(g.name).trim(),
      track: "guide",
      source: "新游攻略 (" + (g.src || "radar") + ")",
      url: g.srcUrl || "",
      summary: "近期新游（" + (ageD != null ? Math.round(ageD) + "天" : "近期") + "）· 攻略/Wiki/计算器切入",
      cmp: g.cmp,
      smallCmp: null,
      domain: g.serp && g.serp.dotComFree != null ? { slug: g.serp.slug || "", dotComFree: g.serp.dotComFree } : null,
    });
  }

  // (d) 跨品类泛 Web 机会（从 keywords.json & trends.json 抓任意品类的实用工具/查询/计算器/模板词）
  const poolDoc = readJson(dataPath(cfg, "keywords.json"), null);
  let genAdded = 0;
  for (const x of (poolDoc && poolDoc.items) || []) {
    if (genAdded >= 16) break;
    if (!x || x.noise || !x.q) continue;
    const q = String(x.q).trim();
    if (!isCleanTerm(q) || !GENERAL_WEB_INTENT_RE.test(q)) continue;
    if ((x.vol || 0) < 500 && (x.count || 0) < 2) continue;
    out.push({
      term: q.toLowerCase(),
      track: "general",
      source: "全网热搜泛Web词 (" + ((x.geo || []).slice(0, 2).join("/") || "Global") + ")",
      url: "https://www.google.com/search?q=" + encodeURIComponent(q),
      summary: `跨品类 Web 实用需求（热搜量 ${x.vol || "—"} · 涨幅 +${x.growth || 0}%）`,
      trendsVol: x.vol || 0,
      trendsGrowth: x.growth || 0,
      cmp: null,
      smallCmp: null,
      domain: null,
    });
    genAdded++;
  }

  return out;
}

/** 3. 免费多引擎高可用 SERP 首页对手拆解（DDG -> Bing -> Yahoo 无缝回退，彻底杜绝 fetch failed 漏测） */
async function auditSerpTop10(query) {
  const rawUrls = await fetchSerpTopUrls(query, { timeoutMs: 15000 });
  const links = [];
  const seenSite = new Set();
  for (const decoded of rawUrls) {
    if (!/^https?:\/\//i.test(decoded)) continue;
    let u;
    try { u = new URL(decoded); } catch { continue; }
    const site = siteOf(u.hostname);
    if (!site || site === "duckduckgo.com" || site === "bing.com" || site === "yahoo.com" || seenSite.has(site)) continue;
    seenSite.add(site);
    const depth = u.pathname.split("/").filter(Boolean).length;
    links.push({ site, url: decoded, depth });
    if (links.length >= 10) break;
  }
  if (!links.length) throw new Error("SERP 解析为空");

  const giants = [];
  const ugc = [];
  const indie = [];
  const deepSubpages = [];
  for (const l of links) {
    if (UGC_DOMAINS.has(l.site)) {
      ugc.push(l.site);
    } else if (GIANT_DOMAINS.has(l.site)) {
      giants.push(l.site);
      if (l.depth >= 2) deepSubpages.push(l.site);
    } else {
      indie.push(l.site);
    }
  }
  return {
    query,
    total: links.length,
    giants,
    ugc,
    indie,
    deepSubpages,
    topDomains: links.slice(0, 6).map((l) => l.site),
    at: iso(),
  };
}

/** 4. Wayback CDX 查首页独立小站的最早建站日期（判断首页有没有 <1 年的新站存活） */
async function lookupDomainAgeMonths(domain, cdxCache, nowMs) {
  const hit = cdxCache[domain];
  if (hit && hit.at && nowMs - Date.parse(hit.at) < 30 * 86400_000) {
    return hit;
  }
  try {
    const u = `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(domain)}&output=json&limit=1&fl=timestamp&filter=statuscode:200`;
    const txt = await fetchText(u, 10000);
    const rows = JSON.parse(txt || "[]");
    const ts = rows[1] && rows[1][0];
    if (!ts || ts.length < 8) {
      const rec = { domain, firstSeen: null, ageMonths: 3, unarchived: true, at: iso() };
      cdxCache[domain] = rec;
      return rec;
    }
    const isoDate = `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}T00:00:00Z`;
    const months = Math.max(1, Math.round((nowMs - Date.parse(isoDate)) / (30.4 * 86400_000)));
    const rec = { domain, firstSeen: isoDate.slice(0, 10), ageMonths: months, unarchived: false, at: iso() };
    cdxCache[domain] = rec;
    return rec;
  } catch {
    return null;
  }
}

/** 5. 极简统一二维评分：需求分（0~50）+ 反超分（0~50） */
function scoreChallenger(item) {
  const angles = [];
  const mainEv = evaluateSustainedDemand(item.cmp, { minRatioAvg: 0.08, minNonZeroRatio: 0.20, minNonZeroPoints: 6 });
  const smallEv = evaluateSustainedDemand(item.smallCmp, { minRatioAvg: 0.03, minNonZeroRatio: 0.30, minNonZeroPoints: 8 });
  const activeEv = mainEv.ok ? mainEv : smallEv;

  // 1) 需求分（0~50）
  let demandScore = 0;
  if (mainEv.ok) {
    const r = Number(mainEv.ratioAvg || 0);
    demandScore = r >= 1.0 ? 48 : r >= 0.5 ? 43 : r >= 0.2 ? 37 : 31;
  } else if (smallEv.ok) {
    const r = Number(smallEv.ratioAvg || 0);
    demandScore = r >= 0.5 ? 44 : r >= 0.2 ? 38 : r >= 0.08 ? 33 : 28;
  } else if ((item.trendsVol || 0) >= 500) {
    demandScore = 25;
  } else if (item.pendingTrends) {
    demandScore = 24;
  }
  if (activeEv && activeEv.ok && Number(activeEv.nonZeroRatio || 0) >= 0.70) demandScore += 2;
  if (item.is2026) demandScore += 2;
  demandScore = Math.max(0, Math.min(50, Math.round(demandScore)));

  const s = item.serpAudit;
  const giantsN = s ? s.giants.length : 0;
  const ugcN = s ? s.ugc.length : 0;
  const indieN = s ? s.indie.length : 0;
  const deepN = s ? s.deepSubpages.length : 0;
  const young = s && s.youngestIndie ? s.youngestIndie : null;
  const hasYoung = Boolean(young && young.ageMonths != null && young.ageMonths <= 12);
  const dotComFree = Boolean(item.domain && item.domain.dotComFree === true);

  // 2) 首页可反超分（0~50）
  let outrankScore = 0;
  if (s) {
    outrankScore = 12;
    if (hasYoung) outrankScore += 18;
    else if (young && young.ageMonths != null && young.ageMonths <= 24) outrankScore += 9;
    else if (young && young.ageMonths != null && young.ageMonths >= 96 && ugcN === 0) outrankScore -= 10;

    if (ugcN >= 2) outrankScore += 14;
    else if (ugcN === 1) outrankScore += 9;

    if (giantsN <= 2) outrankScore += 12;
    else if (giantsN <= 4) outrankScore += 5;

    if (dotComFree) outrankScore += 6;
    if (deepN >= 1) outrankScore += 4;
    if (giantsN >= 7 && indieN === 0) outrankScore = 5;
    outrankScore = Math.max(0, Math.min(50, Math.round(outrankScore)));
  }

  const score = Math.max(0, Math.min(100, Math.round(demandScore + outrankScore)));

  if (ugcN >= 1) angles.push("⚡ 帖子换工具（首页靠 Reddit/GitHub/YouTube 凑数，做免登录 Web 工具降维打击）");
  if (hasYoung) {
    const ageDesc = young.unarchived ? "Wayback 尚未收录的极新站" : `建站仅约 ${young.ageMonths} 个月（${young.firstSeen}）`;
    angles.push(`🌱 跟随新站反超（首页已有 ${young.domain} · ${ageDesc}，做更快体验+多语言可反超）`);
  }
  if (item.track === "calc") {
    angles.push("🧮 极速单点 + 多语言 SSG 反超（老牌计算器站广告多且英文独占，做纯前端秒开 + 图表可视化）");
  }
  if (deepN >= 1) angles.push("🆓 免费单点反超大厂子页（大厂需登录/限次且页面臃肿，做纯前端免登录单页）");
  if (dotComFree) angles.push("🎯 精确 .com 抢注（精确匹配域名空闲，天然 SEO 加成）");
  if (item.track === "minigame" && item.iframeUrl) angles.push("🖼️ 合法 iframe 快速起站 + 攻略/玩法说明抢长尾");
  if (angles.length < 2) angles.push("🌍 多语言 SSG 错位（上 8~12 国语言绕开英文红海，吃非英自然搜索）");

  let verdict;
  if (!s) {
    verdict = { k: "warn", t: "🟡 已过 Trends（待 SERP 体检）" };
  } else if (giantsN >= 7 && indieN === 0 && ugcN === 0) {
    verdict = { k: "no", t: "🔴 巨头焊死首页（不建议硬碰）" };
  } else if (score >= 70) {
    verdict = { k: "yes", t: "🟢 强烈建议反超（高持续需求 + 首页有空位/弱对手）" };
  } else if (score >= 55) {
    verdict = { k: "warn", t: "🟡 可差异化切入（建议用极速单页/多语言切口）" };
  } else {
    verdict = { k: "warn", t: "⚪ 竞争偏硬（建议找更细长尾词）" };
  }

  return {
    demandScore,
    outrankScore,
    beatScore: score,
    verdict,
    angles: angles.slice(0, 3),
    hasUgcGap: ugcN >= 1,
    hasYoungSite: hasYoung,
    serpAudited: Boolean(s),
  };
}

export async function runChallengerRadar(cfg, { force = false, drainAllRoots = false, maxSerpOverride = null } = {}) {
  const outPath = dataPath(cfg, "challenger.json");
  const existing = readJson(outPath, null);
  const b = existing?.stats?.backlog || {};
  const needDrain = Number(b.smallCmpDone || 0) < 300 || Number(b.rootsDone || 0) < Number(b.rootsTotal || 250);
  const refreshHours = Number(cfg?.challenger?.refreshHours ?? (needDrain ? 1 : 6));
  if (!force && existing && existing.updated) {
    const ageH = (Date.now() - Date.parse(existing.updated)) / 3600_000;
    if (Number.isFinite(ageH) && ageH < refreshHours) {
      return { mode: "cached", ageHours: Number(ageH.toFixed(1)), total: (existing.items || []).length };
    }
  }

  const nowMs = Date.now();
  const nowIso = iso(new Date(nowMs));
  log("info", `⚔️ 反超机会雷达 V2 启动（${drainAllRoots ? "全词根清库模式 250/250" : "250 词根下拉裂变"} + 5家非AI标杆站 + 四层漏斗）…`);

  const [suggestLeads, nonAiLeads, dirLeads, localLeads] = await Promise.all([
    discoverAutocompleteLeads(cfg, { maxRoots: drainAllRoots ? 260 : 75 }).catch((e) => { log("dim", `  Autocomplete 跳过: ${e.message}`); return []; }),
    fetchNonAiToolSitemaps(cfg).catch((e) => { log("dim", `  非AI标杆站跳过: ${e.message}`); return []; }),
    fetchDirectoryLeads(cfg),
    Promise.resolve(collectLocalCandidates(cfg)),
  ]);

  // 按词去重合并（保留优先级：已验证 local > Autocomplete > 非AI标杆站 > 目录）
  const byKey = new Map();
  const trackPri = { calc: 5, minigame: 4, ai: 3, tool: 2, guide: 1, general: 1 };
  for (const c of [...localLeads, ...suggestLeads, ...nonAiLeads, ...dirLeads]) {
    const k = String(c.term || "").toLowerCase().trim();
    if (!k || !isCleanTerm(k)) continue;
    if (!byKey.has(k)) {
      byKey.set(k, c);
    } else {
      const prev = byKey.get(k);
      if ((trackPri[c.track] || 0) > (trackPri[prev.track] || 0)) prev.track = c.track;
      if (!prev.cmp && c.cmp) prev.cmp = c.cmp;
      if (!prev.smallCmp && c.smallCmp) prev.smallCmp = c.smallCmp;
      if (!prev.domain && c.domain) prev.domain = c.domain;
      if (c.is2026) prev.is2026 = true;
      if (c.suggestResonance) prev.suggestResonance = Math.max(prev.suggestResonance || 0, c.suggestResonance);
      if (c.sitemapResonance) prev.sitemapResonance = Math.max(prev.sitemapResonance || 0, c.sitemapResonance);
    }
  }
  const pool = Array.from(byKey.values());

  // 漏斗 2：为非 calc 词（ai / general / minigame / guide）补测 Google Trends vs GPTs（14天缓存，每轮上限 16 条 = 4 组）
  const cmpCachePath = dataPath(cfg, ".challenger-cmp.json");
  const cmpCache = readJson(cmpCachePath, {}) || {};
  const cmpTtlMs = 14 * 86400_000;
  const geo = (cfg.games && cfg.games.geos && cfg.games.geos[0]) || "US";
  const baseline = String(cfg.trendsCompare || "GPTs").trim();
  const todoCmp = [];
  let cmpDirty = false;

  for (const it of pool) {
    if (it.cmp && it.cmp.ratioPeak != null) continue;
    const k = it.term.toLowerCase();
    const hit = cmpCache[k];
    if (hit && hit.at && nowMs - Date.parse(hit.at) < cmpTtlMs) {
      it.cmp = hit;
    } else if (it.track !== "calc" && todoCmp.length < 16) {
      todoCmp.push(it);
    }
  }

  let sharedSession = null;
  let trends429 = false;
  const getSess = async () => {
    if (!sharedSession) sharedSession = await createSession(geo);
    return sharedSession;
  };

  if (todoCmp.length > 0 && baseline && !isTrendsRateLimited()) {
    try {
      const session = await getSess();
      if (session) {
        for (let i = 0; i < todoCmp.length; i += 4) {
          const group = todoCmp.slice(i, i + 4);
          const queries = group.map((x) => buildCompareQuery(x.term, x.track === "minigame" || x.track === "guide" ? "game" : "ai"));
          try {
            const d = await fetchCompareGroup(session, queries.concat(baseline), geo, { timeframe: "today 1-m", sampleEveryHours: 1 });
            const baseSeries = d.seriesByTerm[baseline] || [];
            const basePeak = baseSeries.length ? Math.max(...baseSeries) : 0;
            const baseAvg = baseSeries.length ? baseSeries.reduce((a, b) => a + b, 0) / baseSeries.length : 0;
            for (let idx = 0; idx < group.length; idx++) {
              const it = group[idx];
              const qUsed = queries[idx];
              const s = d.seriesByTerm[qUsed] || [];
              const termPeak = s.length ? Math.max(...s) : 0;
              const termAvg = s.length ? s.reduce((a, b) => a + b, 0) / s.length : 0;
              const ratioPeak = basePeak > 0 ? Number((termPeak / basePeak).toFixed(3)) : null;
              const ratioAvg = baseAvg > 0 ? Number((termAvg / baseAvg).toFixed(3)) : null;
              const rec = {
                name: it.term,
                queryUsed: qUsed,
                at: iso(),
                with: baseline,
                geo,
                timeframe: "today 1-m",
                refScale: 0.1,
                termPeak,
                basePeak,
                points: s.length,
                ratioPeak,
                ratioAvg,
                termHasData: d.hasDataByTerm[qUsed] ?? null,
                series: s,
                baseSeries,
              };
              const col = analyzeCompareCurve(rec, { name: it.term });
              rec.collision = col.collision;
              rec.collisionReason = col.reason || "";
              cmpCache[it.term.toLowerCase()] = rec;
              it.cmp = rec;
              cmpDirty = true;
            }
          } catch (e) {
            if (/429/.test(String(e.message))) { trends429 = true; break; }
          }
          await sleep(1800);
        }
      }
    } catch (e) {
      log("dim", `  challenger Trends 补测跳过: ${e.message}`);
    }
  }
  if (cmpDirty) writeJson(cmpCachePath, cmpCache, true);

  // 漏斗 3：常规工具 / AI / 泛Web 分级小基准验真（vs "heic to jpg"，today 1-m 按天均值 ≥ 0.03× 且非零 ≥ 30%）
  // 优先抽高共振、2026新词、标杆站共振词（14天缓存，每轮上限 24 条 = 6 组）
  const smallBase = "heic to jpg";
  const smallCachePath = dataPath(cfg, ".challenger-small-cmp.json");
  const smallCache = readJson(smallCachePath, {}) || {};
  let smallDirty = false;
  const smallQueue = pool
    .filter((it) => (it.track === "calc" || it.track === "tool" || it.track === "ai" || it.track === "general") && !evaluateSustainedDemand(it.cmp).ok)
    .sort((a, b) => {
      const sa = (a.track === "calc" ? 20 : 0) + (a.is2026 ? 15 : 0) + (a.sitemapResonance || 0) * 10 + (a.suggestResonance || 0) * 6 + (10 - Math.min(9, a.suggestRank || 9));
      const sb = (b.track === "calc" ? 20 : 0) + (b.is2026 ? 15 : 0) + (b.sitemapResonance || 0) * 10 + (b.suggestResonance || 0) * 6 + (10 - Math.min(9, b.suggestRank || 9));
      return sb - sa;
    });

  const todoSmall = [];
  for (const it of smallQueue) {
    const k = it.term.toLowerCase();
    const hit = smallCache[k];
    if (hit && hit.at && hit.with === smallBase && hit.timeframe === "today 1-m" && nowMs - Date.parse(hit.at) < cmpTtlMs) {
      it.smallCmp = hit;
    } else if (todoSmall.length < 24) {
      todoSmall.push(it);
    }
  }
  if (todoSmall.length > 0 && !trends429 && !isTrendsRateLimited()) {
    try {
      const sess = await getSess();
      if (sess) {
        for (let i = 0; i < todoSmall.length; i += 4) {
          const group = todoSmall.slice(i, i + 4);
          const queries = group.map((x) => buildCompareQuery(x.term, x.track === "ai" ? "ai" : "tool"));
          try {
            const d = await fetchCompareGroup(sess, queries.concat(smallBase), geo, { timeframe: "today 1-m", sampleEveryHours: 1 });
            const baseSeries = d.seriesByTerm[smallBase] || [];
            const basePeak = baseSeries.length ? Math.max(...baseSeries) : 0;
            const baseAvg = baseSeries.length ? baseSeries.reduce((a, b) => a + b, 0) / baseSeries.length : 0;
            for (let idx = 0; idx < group.length; idx++) {
              const it = group[idx];
              const qUsed = queries[idx];
              const s = d.seriesByTerm[qUsed] || [];
              const termPeak = s.length ? Math.max(...s) : 0;
              const termAvg = s.length ? s.reduce((a, b) => a + b, 0) / s.length : 0;
              const ratioPeak = basePeak > 0 ? Number((termPeak / basePeak).toFixed(3)) : null;
              const ratioAvg = baseAvg > 0 ? Number((termAvg / baseAvg).toFixed(3)) : null;
              const rec = {
                name: it.term,
                queryUsed: qUsed,
                at: iso(),
                with: smallBase,
                geo,
                timeframe: "today 1-m",
                refScale: 0.15,
                termPeak,
                basePeak,
                points: s.length,
                ratioPeak,
                ratioAvg,
                termHasData: d.hasDataByTerm[qUsed] ?? null,
                series: s,
                baseSeries,
              };
              const col = analyzeCompareCurve(rec, { name: it.term });
              rec.collision = col.collision;
              rec.collisionReason = col.reason || "";
              smallCache[it.term.toLowerCase()] = rec;
              it.smallCmp = rec;
              smallDirty = true;
            }
          } catch (e) {
            if (/429/.test(String(e.message))) { trends429 = true; break; }
          }
          await sleep(1800);
        }
      }
    } catch (e) {
      log("dim", `  challenger 小基准补测跳过: ${e.message}`);
    }
  }
  if (smallDirty) writeJson(smallCachePath, smallCache, true);

  // 严格筛出通过「持续均值需求验证」的候选池（凡测过 Trends 为 0/毛刺一律拦截；遇 429 尚未测 Trends 的高置信 calc 下拉/标杆词开放直通 SERP 体检）
  const pendingCap = drainAllRoots ? 50 : 20;
  let pendingCalcCount = 0;
  const highConfCalc = smallQueue.filter((it) => it.track === "calc" && !it.cmp && !it.smallCmp && ((it.suggestRank != null && it.suggestRank <= 3) || (it.sitemapResonance || 0) >= 2));
  const highConfSet = new Set(highConfCalc.slice(0, pendingCap).map((x) => x.term.toLowerCase()));

  const demandVerified = pool.filter((it) => {
    const mainEv = evaluateSustainedDemand(it.cmp, { minRatioAvg: 0.08, minNonZeroRatio: 0.20, minNonZeroPoints: 6 });
    const smallEv = evaluateSustainedDemand(it.smallCmp, { minRatioAvg: 0.03, minNonZeroRatio: 0.30, minNonZeroPoints: 8 });
    const hotGenOk = it.track === "general" && (it.trendsVol || 0) >= 500 && (!it.cmp || mainEv.ok || smallEv.ok);
    if (mainEv.ok) {
      it.demandProof = `均值 vs GPTs ${mainEv.ratioAvg}×（持续 ${Math.round(mainEv.nonZeroRatio * 100)}%）`;
      it.sustained = mainEv;
      return true;
    }
    if (smallEv.ok) {
      it.demandProof = `均值 vs ${it.smallCmp.with || smallBase} ${smallEv.ratioAvg}×（持续 ${Math.round(smallEv.nonZeroRatio * 100)}%）`;
      it.sustained = smallEv;
      return true;
    }
    if (hotGenOk) {
      it.demandProof = `热搜量 ${it.trendsVol} (+${it.trendsGrowth || 0}%)`;
      return true;
    }
    if (!it.cmp && !it.smallCmp && it.track === "calc" && highConfSet.has(it.term.toLowerCase()) && pendingCalcCount < pendingCap) {
      it.pendingTrends = true;
      it.demandProof = (it.sitemapResonance || 0) >= 2
        ? `🔥 ${it.sitemapResonance}家标杆工具站共振（待 Trends 补曲线）`
        : `🔎 Google 下拉 #${it.suggestRank || 1}（待 Trends 补曲线）`;
      pendingCalcCount++;
      return true;
    }
    return false;
  });

  // 按赛道分层轮转排序送入漏斗 4（calc / tool / minigame / ai / general / guide）
  const rankDemand = (x) => (x.sustained && x.sustained.ok ? Number(x.sustained.ratioAvg || 0) : 0) + (x.trendsVol ? Math.min(0.4, x.trendsVol / 10000) : 0);
  const buckets = {
    calc: demandVerified.filter((x) => x.track === "calc").sort((a, b) => rankDemand(b) - rankDemand(a)),
    tool: demandVerified.filter((x) => x.track === "tool").sort((a, b) => rankDemand(b) - rankDemand(a)),
    minigame: demandVerified.filter((x) => x.track === "minigame").sort((a, b) => rankDemand(b) - rankDemand(a)),
    ai: demandVerified.filter((x) => x.track === "ai").sort((a, b) => rankDemand(b) - rankDemand(a)),
    general: demandVerified.filter((x) => x.track === "general").sort((a, b) => rankDemand(b) - rankDemand(a)),
    guide: demandVerified.filter((x) => x.track === "guide").sort((a, b) => rankDemand(b) - rankDemand(a)),
  };
  const serpQueue = [];
  const order = ["calc", "tool", "minigame", "ai", "general", "guide"];
  let addedAny = true;
  while (addedAny) {
    addedAny = false;
    for (const k of order) {
      if (buckets[k].length) {
        serpQueue.push(buckets[k].shift());
        addedAny = true;
      }
    }
  }

  const serpCachePath = dataPath(cfg, ".challenger-serp.json");
  const serpCache = readJson(serpCachePath, {}) || {};
  const cdxCachePath = dataPath(cfg, ".challenger-cdx.json");
  const cdxCache = readJson(cdxCachePath, {}) || {};
  const domCachePath = dataPath(cfg, ".challenger-domain.json");
  const domCache = readJson(domCachePath, {}) || {};
  const serpTtlMs = 14 * 86400_000;
  let serpDirty = false, cdxDirty = false, domDirty = false;
  let serpRunCount = 0;
  const maxSerpPerRun = maxSerpOverride || Number(cfg?.challenger?.maxSerpPerRun ?? 28);

  for (const it of serpQueue) {
    const k = it.term.toLowerCase();
    const hit = serpCache[k];
    if (hit && hit.at && nowMs - Date.parse(hit.at) < serpTtlMs) {
      it.serpAudit = hit;
      continue;
    }
    if (serpRunCount >= maxSerpPerRun) continue;
    try {
      const q = it.track === "minigame" ? `${it.term} game` : it.term;
      const audit = await auditSerpTop10(q);
      let youngest = null;
      for (const dom of audit.indie.slice(0, 2)) {
        const ageInfo = await lookupDomainAgeMonths(dom, cdxCache, nowMs);
        if (ageInfo) {
          cdxDirty = true;
          if (!youngest || ageInfo.ageMonths < youngest.ageMonths) youngest = ageInfo;
        }
        await sleep(600);
      }
      audit.youngestIndie = youngest;
      serpCache[k] = audit;
      it.serpAudit = audit;
      serpDirty = true;
      serpRunCount++;
      await sleep(2200);
    } catch (e) {
      log("dim", `  challenger SERP [${it.term}] 跳过: ${e.message}`);
      if (/限流|429/.test(String(e.message))) break;
    }
  }
  if (serpDirty) writeJson(serpCachePath, serpCache, true);
  if (cdxDirty) writeJson(cdxCachePath, cdxCache, true);

  await pMap(
    demandVerified.filter((x) => !x.domain).slice(0, 28),
    async (it) => {
      const slug = it.term.toLowerCase().replace(/[^a-z0-9]+/g, "");
      if (slug.length < 3 || slug.length > 26) return;
      const hit = domCache[slug];
      if (hit && hit.at && nowMs - Date.parse(hit.at) < serpTtlMs && hit.dotComFree !== null) {
        it.domain = hit;
        return;
      }
      try {
        const sig = await checkDomainSignals(it.term, { checkCerts: false });
        const rec = { slug: sig.slug, dotComFree: sig.dotComFree, at: iso() };
        domCache[slug] = rec;
        it.domain = rec;
        domDirty = true;
      } catch { /* ignore */ }
    },
    4
  );
  if (domDirty) writeJson(domCachePath, domCache, true);

  // 持久化记录每条词首次入选时间（支持前端「最新推荐优先」永远将新推放到第1）
  const fsPath = dataPath(cfg, ".challenger-firstseen.json");
  const fsMap = readJson(fsPath, {}) || {};
  let fsDirty = false;

  const items = demandVerified.map((it) => {
    const ev = scoreChallenger(it);
    const k = String(it.term || "").toLowerCase().trim();
    let rec = fsMap[k];
    if (!rec) {
      rec = { firstSeenAt: nowIso, auditedAt: ev.serpAudited ? nowIso : null };
      fsMap[k] = rec;
      fsDirty = true;
    } else if (ev.serpAudited && !rec.auditedAt) {
      rec.auditedAt = nowIso;
      fsDirty = true;
    }
    const isNewToday = (nowMs - Date.parse(rec.firstSeenAt)) <= 24 * 3600_000;
    return { ...it, ...ev, firstSeenAt: rec.firstSeenAt, auditedAt: rec.auditedAt, isNewToday };
  }).sort((a, b) => {
    const rk = { yes: 0, warn: 1, no: 2 };
    const ra = rk[a.verdict.k] ?? 2;
    const rb = rk[b.verdict.k] ?? 2;
    if (ra !== rb) return ra - rb;
    const ta = Date.parse(a.firstSeenAt || 0) || 0;
    const tb = Date.parse(b.firstSeenAt || 0) || 0;
    if (tb !== ta) return tb - ta;
    return b.beatScore - a.beatScore;
  });
  if (fsDirty) writeJson(fsPath, fsMap, true);

  const cursorDoc = readJson(dataPath(cfg, ".suggest-cursor.json"), {}) || {};
  const poolDoc = readJson(dataPath(cfg, ".suggest-pool.json"), {}) || {};

  const stats = {
    poolTotal: pool.length,
    demandVerified: items.length,
    serpAudited: items.filter((x) => x.serpAudited).length,
    strongGo: items.filter((x) => x.verdict.k === "yes").length,
    withUgcGap: items.filter((x) => x.hasUgcGap).length,
    withYoungSite: items.filter((x) => x.hasYoungSite).length,
    backlog: {
      rootsDone: Number(cursorDoc.scannedCount || cursorDoc.idx || 0),
      rootsTotal: Number(cursorDoc.totalRoots || 250),
      suggestPool: Number(poolDoc.count || 0),
      smallCmpDone: Object.keys(smallCache).length,
      smallCmpTarget: 300,
      pendingTrends: items.filter((x) => x.pendingTrends).length,
    },
    byTrack: {
      calc: items.filter((x) => x.track === "calc").length,
      tool: items.filter((x) => x.track === "tool").length,
      ai: items.filter((x) => x.track === "ai").length,
      minigame: items.filter((x) => x.track === "minigame").length,
      guide: items.filter((x) => x.track === "guide").length,
      general: items.filter((x) => x.track === "general").length,
    },
  };

  writeJson(outPath, { updated: nowIso, stats, items });
  log(
    "ok",
    `输出 data/challenger.json：全池 ${stats.poolTotal} → 需求验真 ${stats.demandVerified}（常规工具 ${stats.byTrack.calc}）· SERP ${stats.serpAudited} · 🟢 强烈建议反超 ${stats.strongGo}`
  );
  return { mode: "fresh", stats };
}

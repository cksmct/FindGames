/**
 * 在线 H5 小游戏专属发现、双轨分类（可独立自研 vs 合法 iframe 嵌套）与 Google Trends 验证雷达
 *
 * 为什么独立于 3000 条 games.json：
 *   games.json 90% 是 Roblox/iOS/Android/Steam 游戏，H5 小游戏排不上 Google Trends 配额。
 *   本模块专门抓取 6 大 H5 新源（GameDistribution + GameMonetize 官方合法 iframe 分发 API，
 *   以及 AzGames / 1Games / OnlineGames / TwoPlayerGames 4 大快反 H5 站群 Sitemap），
 *   合并现有 Poki / CrazyGames / itch.io Web 新游，做跨站共振聚类 + 双轨分类 +
 *   专属 Google Trends（vs GPTs + 二级小基准 vs gimkit）验证，输出 data/minigames.json。
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { dataPath, readJson, writeJson, iso, sleep, log, pMap } from "./util.mjs";
import { createSession, isTrendsRateLimited } from "./trends.mjs";
import { fetchCompareGroup, buildCompareQuery, analyzeCompareCurve, evaluateSustainedDemand, isGenericCollisionName } from "./interest.mjs";
import { checkDomainSignals } from "./serp.mjs";
import { discoverHotH5GameNames } from "./demand-discovery.mjs";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

export const H5_SITEMAPS = {
  azgames: {
    url: "https://azgames.io/sitemap.xml",
    exclude: "^/(?:new-games|trending-games|hot-games|popular-games|all-games|categories|tags|about|contact|privacy|terms|dmca|cookie|search|blog|news|sitemap)",
  },
  "1games": {
    url: "https://1games.io/sitemap.xml",
    exclude: "^/(?:new-games|hot-games|popular-games|all-tags|categories|tags|about|contact|privacy|terms|dmca|blog|search|.*\\.games$)",
  },
  onlinegames: {
    url: "https://www.onlinegames.io/sitemap.xml",
    exclude: "^/(?:t/|tag/|tags/|category/|categories/|about|contact|privacy|terms|blog|embed|developers|new-games|hot-games|popular)",
  },
  twoplayergames: {
    url: "https://www.twoplayergames.org/sitemap-games.xml",
    exclude: "^/(?:categories|tags|about|contact|privacy|terms|search)",
  },
};

const CLASSIC_BLOCK_RE =
  /\b(cut the rope|master chess|chess|basketball stars|subway surfers|temple run|angry birds|fruit ninja|flappy bird|pacman|pac-man|tetris|minesweeper|solitaire|mahjong|sudoku|2048|snake|wordle|nyt wordle|connections|strands|slope|run 3|moto x3m|happy wheels|geometry dash|cookie clicker|agar\.io|slither\.io|krunker|shell shockers|smash karts|1v1\.lol|1v1lol|stickman hook|fireboy and watergirl|papas|papa's|bloons|monkey mart|retro bowl|drift hunters|bitlife|among us|minecraft|roblox|fortnite|friday night funkin|fnf|crossy road|stick merge|drive mad|rooftop snipers|getaway shootout|basketball legends|football legends|soccer random|boxing random)\b/i;

const INDEPENDENT_MECHANIC_RE =
  /\b(clicker|idle|merge|2048|suika|wordle|word|crossword|puzzle|sort|color sort|water sort|block blast|block|sudoku|minesweeper|solitaire|quiz|trivia|guess|snake|flappy|brick|breaker|pinball|runner|tower defense|sprunki|brainrot|incredibox|piano|rhythm|typing|math|memory|match|mahjong|checkers|tic tac toe|pong|draw|line|physics|ball|balls|bubble|craft|alchemy|sandbox|tycoon|\.io\b|2 player|two player|mini|drop|stack|jump|flip|dash|spin|spinner|dino|farm|fish|cat|dog|pet|fruit|candy|jelly|honey|hex|hexa|tile|tiles|number|math|dice|card|cards|bingo|slime|blob|worm|hole|io)\b/i;

const HEAVY_NON_INDEPENDENT_RE =
  /\b(visual novel|horror story|3d simulator|open world|mmorpg|battle royale|fps shooter|grand theft|gta|driving simulator 3d|parking school 3d|truck simulator|flight simulator|sniper 3d|zombie survival 3d|story mode|chapter \d|episode \d)\b/i;

const GENERIC_SKIP_NAME_RE =
  /^(home|index|games?|new games?|hot games?|popular games?|trending games?|all games?|action|arcade|puzzle|racing|shooting|sports|strategy|adventure|casual|multiplayer|2 player|io games|unblocked|contact|about|privacy|terms|blog|news|sitemap|login|register|search|tags?|categories?|other|others|the king|my farm)$/i;

export function normGameKey(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(online|free|game|games|unblocked|html5|webgl|play)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function titleFromSlug(slug) {
  return String(slug || "")
    .replace(/\.(?:html?|php)$/i, "")
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map((w) => (w.length <= 2 && /^[a-z]+$/i.test(w) ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(" ");
}

function isCleanGameName(name) {
  const s = String(name || "").trim();
  if (!s || s.length < 3 || s.length > 48) return false;
  if (/%[0-9a-f]{2}/i.test(s) || /[^\x20-\x7e]/.test(s)) return false;
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length > 6 || /^\d+$/.test(s)) return false;
  if (GENERIC_SKIP_NAME_RE.test(s)) return false;
  return true;
}

export function classifyBuildMode(item) {
  const name = String(item.name || "");
  const meta = `${name} ${(item.categories || []).join(" ")} ${(item.tags || []).join(" ")}`;
  const canIframe = Boolean(item.iframeUrl);
  const heavy = HEAVY_NON_INDEPENDENT_RE.test(meta);
  const lightMech = INDEPENDENT_MECHANIC_RE.test(meta);
  const isLightCat = (item.categories || []).some((c) => /puzzle|casual|arcade|board|card|word|clicker|idle|hypercasual|educational|quiz|trivia|io/i.test(String(c)));
  const canIndependent = !heavy && (lightMech || isLightCat);

  let buildMode = "trend_only";
  if (canIndependent && canIframe) buildMode = "both";
  else if (canIframe) buildMode = "iframe";
  else if (canIndependent) buildMode = "independent";

  let iframeNote = "";
  if (canIframe) {
    iframeNote = `✅ 官方合法可嵌入（${item.iframeProvider || "H5分发库"}）`;
  } else if ((item.sources || []).some((s) => /poki|crazygames/i.test(s))) {
    iframeNote = "⚠️ Poki/CrazyGames 原站禁 iframe，建议 AI 自研复刻或去 GD/GM 找同款";
  } else if ((item.sources || []).some((s) => /itch/i.test(s))) {
    iframeNote = "需进 itch.io 页核实作者是否开放 Embed，或直接 AI 复刻轻量玩法";
  } else {
    iframeNote = "同行 H5 站上新风向词，可自研玩法或查 GD/GM 嵌入源";
  }

  return {
    buildMode,
    canIndependent,
    canIframe,
    iframeNote,
    isClassic: CLASSIC_BLOCK_RE.test(name),
  };
}

async function fetchJsonSafe(url, timeoutMs = 15000) {
  const res = await fetch(url, {
    headers: { "user-agent": UA, accept: "application/json,text/plain,*/*" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fetchTextSafe(url, timeoutMs = 18000) {
  const res = await fetch(url, {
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

function loadGz(file, fallback = null) {
  try {
    const buf = fs.readFileSync(file);
    const str = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf).toString("utf8") : buf.toString("utf8");
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function saveGz(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, zlib.gzipSync(Buffer.from(JSON.stringify(data), "utf8")));
}

async function fetchGameDistribution(limit = 60) {
  const url = `https://catalog.api.gamedistribution.com/api/v2.0/rss/All/?collection=all&categories=All&tags=All&subType=all&type=all&mobile=all&rewarded=all&amount=${limit}&page=1&format=json`;
  const data = await fetchJsonSafe(url);
  const arr = Array.isArray(data) ? data : (data.games || data.items || []);
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const x = arr[i];
    const name = String(x.Title || x.title || "").trim();
    const iframeUrl = String(x.Url || x.url || "").trim();
    if (!isCleanGameName(name) || !iframeUrl) continue;
    out.push({
      name,
      source: "gamedistribution",
      sourceLabel: "GameDistribution",
      rank: i + 1,
      pageUrl: iframeUrl,
      iframeUrl,
      iframeProvider: "GameDistribution",
      thumb: (Array.isArray(x.Asset) ? x.Asset[0] : x.thumb) || "",
      categories: Array.isArray(x.Category) ? x.Category : (x.category ? [x.category] : []),
      tags: Array.isArray(x.Tag) ? x.Tag.slice(0, 8) : [],
      description: String(x.Description || x.description || "").slice(0, 220),
      publishedAt: iso(),
      isNew: true,
    });
  }
  return out;
}

async function fetchGameMonetize(limit = 60) {
  const url = `https://gamemonetize.com/feed.php?format=0&num=${limit}&page=1`;
  const data = await fetchJsonSafe(url);
  const arr = Array.isArray(data) ? data : [];
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const x = arr[i];
    const name = String(x.title || "").trim();
    const iframeUrl = String(x.url || "").trim();
    if (!isCleanGameName(name) || !iframeUrl) continue;
    out.push({
      name,
      source: "gamemonetize",
      sourceLabel: "GameMonetize",
      rank: i + 1,
      pageUrl: iframeUrl,
      iframeUrl,
      iframeProvider: "GameMonetize",
      thumb: String(x.thumb || ""),
      categories: x.category ? [String(x.category)] : [],
      tags: String(x.tags || "").split(",").map((t) => t.trim()).filter(Boolean).slice(0, 8),
      description: String(x.description || "").slice(0, 220),
      publishedAt: iso(),
      isNew: true,
    });
  }
  return out;
}

async function fetchH5Sitemaps(cfg, nowMs, nowIso) {
  const dir = dataPath(cfg, ".minigame-sitemaps");
  fs.mkdirSync(dir, { recursive: true });
  const out = [];
  const stats = {};

  for (const [site, sCfg] of Object.entries(H5_SITEMAPS)) {
    const snapFile = path.join(dir, `${site}.json.gz`);
    const oldArr = loadGz(snapFile, null);
    const oldSet = Array.isArray(oldArr) ? new Set(oldArr) : null;
    const excludeRe = sCfg.exclude ? new RegExp(sCfg.exclude, "i") : null;
    try {
      const xml = await fetchTextSafe(sCfg.url);
      const blocks = xml.match(/<url\b[\s\S]*?<\/url>/gi) || [];
      const parsed = [];
      const seenUrl = new Set();
      for (const b of blocks) {
        const loc = (b.match(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\s\]]+)/i) || [])[1];
        if (!loc) continue;
        let u;
        try { u = new URL(loc.replace(/&amp;/g, "&").trim()); } catch { continue; }
        const p = u.pathname.replace(/\/+$/, "") || "/";
        if (p === "/" || (excludeRe && excludeRe.test(p))) continue;
        const segs = p.split("/").filter(Boolean);
        const leaf = segs[segs.length - 1];
        if (!leaf || segs.length > 2) continue;
        const name = titleFromSlug(leaf);
        if (!isCleanGameName(name) || CLASSIC_BLOCK_RE.test(name)) continue;
        const canon = `${u.origin}${p}`;
        if (seenUrl.has(canon)) continue;
        seenUrl.add(canon);
        const lastmod = (b.match(/<lastmod>\s*(?:<!\[CDATA\[)?\s*([^<\s\]]+)/i) || [])[1] || "";
        parsed.push({ canon, url: loc.replace(/&amp;/g, "&").trim(), name, lastmod });
      }
      if (!parsed.length) {
        stats[site] = { error: "empty" };
        continue;
      }

      let picked = [];
      let mode = "steady";
      if (oldSet === null) {
        mode = "cold-start";
        // 首轮：优先取有近 14 天 lastmod 的，若站点无 lastmod 则取末尾最新 20 条（通常新游追加在末尾）
        const withLm = parsed.filter((e) => e.lastmod && Number.isFinite(Date.parse(e.lastmod)));
        if (withLm.length) {
          picked = withLm.sort((a, b) => b.lastmod.localeCompare(a.lastmod)).slice(0, 20);
        } else {
          picked = parsed.slice(-20).reverse();
        }
      } else {
        picked = parsed.filter((e) => !oldSet.has(e.canon)).slice(0, 30);
      }

      saveGz(snapFile, parsed.map((e) => e.canon));
      stats[site] = { mode, total: parsed.length, picked: picked.length };
      for (let i = 0; i < picked.length; i++) {
        const e = picked[i];
        out.push({
          name: e.name,
          source: "h5-sitemap",
          sourceLabel: `H5站群 · ${site}`,
          sitemapSite: site,
          rank: i + 1,
          pageUrl: e.url,
          iframeUrl: null,
          iframeProvider: null,
          categories: ["H5"],
          tags: [],
          description: `${site} 近期新上 H5 小游戏页`,
          publishedAt: e.lastmod || nowIso,
          isNew: mode === "steady",
        });
      }
    } catch (e) {
      stats[site] = { error: String(e.message || e).slice(0, 100) };
      log("warn", `  h5-sitemap ${site} 失败：${e.message}`);
    }
    await sleep(1000);
  }
  return { items: out, stats };
}

function loadExistingH5FromGames(cfg) {
  const gamesDoc = readJson(dataPath(cfg, "games.json"), null);
  const out = [];
  if (!gamesDoc || !Array.isArray(gamesDoc.items)) return out;
  for (const g of gamesDoc.items) {
    const src = String(g.src || "").toLowerCase();
    if (src !== "poki" && src !== "crazygames" && src !== "itch") continue;
    if (!isCleanGameName(g.name) || CLASSIC_BLOCK_RE.test(g.name)) continue;
    out.push({
      name: String(g.name).trim(),
      source: src,
      sourceLabel: src === "poki" ? "Poki" : src === "crazygames" ? "CrazyGames" : "itch.io",
      rank: g.srcRank || 50,
      srcList: g.srcList || "",
      pageUrl: g.srcUrl || "",
      iframeUrl: null,
      iframeProvider: null,
      categories: [],
      tags: [],
      description: g.srcList ? `${src} (${g.srcList})` : src,
      publishedAt: g.srcCreated || g.first || null,
      firstSeenAt: g.first || null,
      existingCmp: g.cmp || null,
      existingSerp: g.serp || null,
      words: Array.isArray(g.words) ? g.words : [],
      isNew: !/hot|popular/i.test(String(g.srcList || "")) || src === "itch",
    });
  }
  return out;
}

export async function runMinigamesRadar(cfg, { force = false } = {}) {
  const outPath = dataPath(cfg, "minigames.json");
  const existing = readJson(outPath, null);
  const rem = Number(existing?.stats?.backlog?.remaining ?? 1);
  const refreshHours = Number(cfg?.minigames?.refreshHours ?? (rem > 0 ? 1 : 6));
  if (!force && existing && existing.updated) {
    const ageH = (Date.now() - Date.parse(existing.updated)) / 3600_000;
    if (Number.isFinite(ageH) && ageH < refreshHours) {
      return { mode: "cached", ageHours: Number(ageH.toFixed(1)), total: (existing.items || []).length };
    }
  }

  const nowMs = Date.now();
  const nowIso = iso(new Date(nowMs));
  log("info", "🕹️ H5 在线小游戏专属雷达启动（GameDistribution + GameMonetize + 4大H5站群 + Poki/CrazyGames/itch）…");

  const [gdRes, gmRes, smRes, hotH5Names] = await Promise.all([
    fetchGameDistribution(60).catch((e) => { log("warn", `  GameDistribution 失败: ${e.message}`); return []; }),
    fetchGameMonetize(60).catch((e) => { log("warn", `  GameMonetize 失败: ${e.message}`); return []; }),
    fetchH5Sitemaps(cfg, nowMs, nowIso),
    discoverHotH5GameNames().catch(() => []),
  ]);
  const legacyH5 = loadExistingH5FromGames(cfg);
  const hotH5Set = new Set(hotH5Names.map((n) => normGameKey(n)).filter(Boolean));

  log("dim", `    抓取完成：GD ${gdRes.length} · GM ${gmRes.length} · H5站群 ${smRes.items.length} · Poki/CG/itch ${legacyH5.length}`);

  // 合并同款游戏（跨源共振 + 合法 iframeUrl 继承）
  const byKey = new Map();
  const allRaw = [...gdRes, ...gmRes, ...smRes.items, ...legacyH5];

  for (const r of allRaw) {
    const key = normGameKey(r.name);
    if (!key || key.length < 3) continue;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, {
        key,
        name: r.name,
        sources: [r.source],
        sourceLabels: [r.sourceLabel],
        primarySource: r.source,
        rank: r.rank || 50,
        srcList: r.srcList || "",
        pageUrl: r.pageUrl || "",
        iframeUrl: r.iframeUrl || null,
        iframeProvider: r.iframeProvider || null,
        thumb: r.thumb || "",
        categories: Array.from(new Set(r.categories || [])),
        tags: Array.from(new Set(r.tags || [])),
        description: r.description || "",
        publishedAt: r.publishedAt || null,
        firstSeenAt: r.firstSeenAt || nowIso,
        cmp: r.existingCmp || null,
        serp: r.existingSerp || null,
        words: r.words || [],
        peerUrls: r.pageUrl ? [{ source: r.sourceLabel, url: r.pageUrl }] : [],
        isNew: Boolean(r.isNew),
      });
    } else {
      if (!prev.sources.includes(r.source)) prev.sources.push(r.source);
      if (!prev.sourceLabels.includes(r.sourceLabel)) prev.sourceLabels.push(r.sourceLabel);
      if (!prev.iframeUrl && r.iframeUrl) {
        prev.iframeUrl = r.iframeUrl;
        prev.iframeProvider = r.iframeProvider;
      }
      if (!prev.thumb && r.thumb) prev.thumb = r.thumb;
      if (r.rank && r.rank < prev.rank) prev.rank = r.rank;
      if (r.categories) prev.categories = Array.from(new Set([...prev.categories, ...r.categories]));
      if (r.tags) prev.tags = Array.from(new Set([...prev.tags, ...r.tags])).slice(0, 10);
      if (!prev.cmp && r.existingCmp) prev.cmp = r.existingCmp;
      if (!prev.serp && r.existingSerp) prev.serp = r.existingSerp;
      if (r.pageUrl && !prev.peerUrls.some((p) => p.url === r.pageUrl)) {
        prev.peerUrls.push({ source: r.sourceLabel, url: r.pageUrl });
      }
      if (r.isNew) prev.isNew = true;
    }
  }

  // 合并历史已验证有量的 H5 项（14 天内保留，不洗白）
  const prevItems = (existing && Array.isArray(existing.items)) ? existing.items : [];
  for (const old of prevItems) {
    if (!old || !old.key || byKey.has(old.key)) continue;
    const seenTs = old.firstSeenAt ? Date.parse(old.firstSeenAt) : NaN;
    if (!Number.isFinite(seenTs) || nowMs - seenTs > 14 * 86400_000) continue;
    byKey.set(old.key, old);
  }

  const items = Array.from(byKey.values()).map((it) => {
    const cls = classifyBuildMode(it);
    let hotSuggestMatch = false;
    if (hotH5Set.size && it.key) {
      for (const h of hotH5Set) {
        if (it.key === h || (h.length >= 5 && it.key.includes(h))) { hotSuggestMatch = true; break; }
      }
    }
    return {
      ...it,
      ...cls,
      hotSuggestMatch,
      resonanceCount: it.sourceLabels.length,
    };
  }).filter((it) => !it.isClassic);

  // 优先级排序（优先测 Google 下拉命中 + 共振 + 合法 iframe/可独立复刻）
  const priority = items.slice().sort((a, b) => {
    if ((b.hotSuggestMatch ? 1 : 0) !== (a.hotSuggestMatch ? 1 : 0)) return (b.hotSuggestMatch ? 1 : 0) - (a.hotSuggestMatch ? 1 : 0);
    if (b.resonanceCount !== a.resonanceCount) return b.resonanceCount - a.resonanceCount;
    const ma = a.buildMode === "both" ? 3 : a.buildMode === "iframe" || a.buildMode === "independent" ? 2 : 1;
    const mb = b.buildMode === "both" ? 3 : b.buildMode === "iframe" || b.buildMode === "independent" ? 2 : 1;
    if (mb !== ma) return mb - ma;
    const na = a.isNew ? 1 : 0;
    const nb = b.isNew ? 1 : 0;
    if (nb !== na) return nb - na;
    return (a.rank || 99) - (b.rank || 99);
  });

  // 1. 专属 Google Trends vs GPTs 验证（每轮最多 48 个未测新词，3 天缓存）
  const cmpCachePath = dataPath(cfg, ".minigames-cmp.json");
  const cmpCache = readJson(cmpCachePath, {}) || {};
  const ttlMs = 3 * 86400_000;
  const geo = (cfg.games && cfg.games.geos && cfg.games.geos[0]) || "US";
  const baseline = String(cfg.trendsCompare || "GPTs").trim();
  const todoCmp = [];
  let cmpDirty = false;

  for (const it of priority) {
    const hit = cmpCache[it.key];
    if (hit && hit.at && hit.timeframe === "today 1-m" && nowMs - Date.parse(hit.at) < ttlMs) {
      const col = analyzeCompareCurve(hit, { name: it.name });
      hit.collision = col.collision;
      hit.collisionReason = col.reason || "";
      it.cmp = hit;
    } else if (it.cmp && it.cmp.at && it.cmp.timeframe === "today 1-m" && nowMs - Date.parse(it.cmp.at) < ttlMs) {
      const col = analyzeCompareCurve(it.cmp, { name: it.name });
      it.cmp.collision = col.collision;
      it.cmp.collisionReason = col.reason || "";
    } else if (todoCmp.length < 28 && (it.canIframe || it.canIndependent) && !isGenericCollisionName(it.name)) {
      todoCmp.push(it);
    }
  }

  let session = null;
  if (todoCmp.length > 0 && baseline && !isTrendsRateLimited()) {
    try {
      session = await createSession(geo);
      if (session) {
        for (let i = 0; i < todoCmp.length; i += 4) {
          const group = todoCmp.slice(i, i + 4);
          const queries = group.map((x) => buildCompareQuery(x.name, "game"));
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
                name: it.name,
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
              const col = analyzeCompareCurve(rec, { name: it.name });
              rec.collision = col.collision;
              rec.collisionReason = col.reason || "";
              cmpCache[it.key] = rec;
              it.cmp = rec;
              cmpDirty = true;
            }
          } catch (e) {
            if (/429/.test(String(e.message))) break;
          }
          await sleep(1800);
        }
      }
    } catch (e) {
      log("warn", `  H5 vs GPTs 验证跳过: ${e.message}`);
    }
  }
  if (cmpDirty) writeJson(cmpCachePath, cmpCache, true);

  // 2. 二级小基准复测（vs "contexto"）：专测可独立自研/可合法 iframe 但未达 GPTs 门槛的 H5 新游（每轮 16 条）
  // 🛑 旧版用 "basket random" 实测比 GPTs 还大 7.5 倍导致小基准 0/659 通过，现改为轻量稳定单游戏标杆 "contexto"
  const smallCachePath = dataPath(cfg, ".minigames-small-cmp.json");
  const smallCache = readJson(smallCachePath, {}) || {};
  const smallBase = "contexto";
  const todoSmall = [];
  let smallDirty = false;
  const smallCandidates = priority.filter((x) => x.canIframe || x.canIndependent);
  for (const it of smallCandidates) {
    if (evaluateSustainedDemand(it.cmp).ok) continue;
    const hit = smallCache[it.key];
    if (hit && hit.at && hit.with === smallBase && hit.timeframe === "today 1-m" && nowMs - Date.parse(hit.at) < ttlMs) {
      const col = analyzeCompareCurve(hit, { name: it.name });
      hit.collision = col.collision;
      hit.collisionReason = col.reason || "";
      it.smallCmp = hit;
    } else if (todoSmall.length < 16 && !isGenericCollisionName(it.name)) {
      todoSmall.push(it);
    }
  }
  if (todoSmall.length > 0 && !isTrendsRateLimited()) {
    try {
      const sess = session || await createSession(geo);
      if (sess) {
        for (let i = 0; i < todoSmall.length; i += 4) {
          const group = todoSmall.slice(i, i + 4);
          const queries = group.map((x) => buildCompareQuery(x.name, "game"));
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
                name: it.name,
                queryUsed: qUsed,
                at: iso(),
                with: smallBase,
                geo,
                timeframe: "today 1-m",
                refScale: 0.2,
                termPeak,
                basePeak,
                points: s.length,
                ratioPeak,
                ratioAvg,
                termHasData: d.hasDataByTerm[qUsed] ?? null,
                series: s,
                baseSeries,
              };
              const col = analyzeCompareCurve(rec, { name: it.name });
              rec.collision = col.collision;
              rec.collisionReason = col.reason || "";
              smallCache[it.key] = rec;
              it.smallCmp = rec;
              smallDirty = true;
            }
          } catch (e) {
            if (/429/.test(String(e.message))) break;
          }
          await sleep(1800);
        }
      }
    } catch (e) {
      log("warn", `  H5 小基准复测跳过: ${e.message}`);
    }
  }
  if (smallDirty) writeJson(smallCachePath, smallCache, true);

  // 3. 判定 Google Trends 验证结果 + 为已验证通过的 H5 游戏免费补测 .com 空闲状态
  const domCachePath = dataPath(cfg, ".minigames-domain.json");
  const domCache = readJson(domCachePath, {}) || {};
  const domTtlMs = 7 * 86400_000;
  let domDirty = false;

  const GENERIC_SINGLE_WORD_RE = /^(hey|eggs|remember|ping|drift|dodge|delivery|bridge|bloom|peel|needle|pause|other|others|play|run|jump|drop|click|match|dash|rush|roll|fall|rise|grow|feed|hide|seek|find|push|pull|spin|flip|turn|move|stop|wait|walk|talk|look|read|draw|make|take|give|keep|hold|open|save|load|exit|back|next|home|help|info|more|less|best|good|cool|nice|fast|slow|high|dark|light|fire|ice|wind|rain|snow|star|moon|time|life|love|hate|fear|hope|wish|dream|soul|mind|body|hand|head|face|eyes|foot|food|water|house|room|door|road|city|town|king|queen|hero|boss|war|gun|car|bus|cat|dog|fish|bird|frog|duck|bear|wolf|lion|box|ball|cube|line|dot|spot|ring|coin|gold|gem|key|map|book|card|dice|word|name|code|hack|test|quiz|math|plus|zero|one|two|three|four|five|six|seven|eight|nine|ten|resonance|acceptance|revenge|breach|incremental|of the world|2 player games?|two player games?|last light|the long way)$/i;
  const verifiedItems = [];
  for (const it of items) {
    const cleanName = String(it.name || "").trim();
    const isGenericSingle = GENERIC_SINGLE_WORD_RE.test(cleanName) || isGenericCollisionName(cleanName) || (!/\s/.test(cleanName) && cleanName.length <= 8 && !/\d/.test(cleanName) && !/\.io$/i.test(cleanName));
    const mainEv = isGenericSingle ? { ok: false, isSpikeNoise: false } : evaluateSustainedDemand(it.cmp, { minRatioAvg: 0.06, minRatioPeak: 0.08, minPeakAvg: 0.015, minNonZeroRatio: 0.18, minNonZeroPoints: 5, minPeakPoints: 3 });
    const smallEv = isGenericSingle ? { ok: false, isSpikeNoise: false } : evaluateSustainedDemand(it.smallCmp, { minRatioAvg: 0.08, minRatioPeak: 0.10, minPeakAvg: 0.02, minNonZeroRatio: 0.18, minNonZeroPoints: 5, minPeakPoints: 3 });
    const mainOk = mainEv.ok;
    const smallOk = smallEv.ok;
    it.trendsVerified = mainOk || smallOk;
    it.sustained = mainOk ? mainEv : (smallOk ? smallEv : mainEv);
    it.trendsTier = mainOk ? "gpts" : smallOk ? "small" : (isGenericSingle ? "collision" : (mainEv.isSpikeNoise ? "spike_noise" : (it.cmp && Number(it.cmp.ratioPeak) === 0 ? "zero" : (it.cmp && it.cmp.collision ? "collision" : "untested"))));
    if (it.trendsVerified) verifiedItems.push(it);
  }

  await pMap(
    verifiedItems.slice(0, 24),
    async (it) => {
      const slug = it.key.replace(/[^a-z0-9]+/g, "");
      if (slug.length < 3 || slug.length > 26) return;
      const hit = domCache[slug];
      if (hit && hit.at && nowMs - Date.parse(hit.at) < domTtlMs && hit.dotComFree !== null) {
        it.domain = hit;
        return;
      }
      try {
        const sig = await checkDomainSignals(it.name, { checkCerts: false });
        const rec = { slug: sig.slug, dotComFree: sig.dotComFree, at: iso() };
        domCache[slug] = rec;
        it.domain = rec;
        domDirty = true;
      } catch { /* ignore */ }
    },
    4
  );
  if (domDirty) writeJson(domCachePath, domCache, true);

  // 最终排序：已过 Trends 验证 > 共振数 > 建站模式（both > iframe/independent > trend_only）> 搜索比值
  items.sort((a, b) => {
    const va = a.trendsVerified ? 1 : 0;
    const vb = b.trendsVerified ? 1 : 0;
    if (vb !== va) return vb - va;
    const ta = a.trendsTier === "gpts" ? 2 : a.trendsTier === "small" ? 1 : 0;
    const tb = b.trendsTier === "gpts" ? 2 : b.trendsTier === "small" ? 1 : 0;
    if (tb !== ta) return tb - ta;
    const ra = a.sustained && a.sustained.ok ? Number(a.sustained.ratioAvg || 0) : 0;
    const rb = b.sustained && b.sustained.ok ? Number(b.sustained.ratioAvg || 0) : 0;
    if (rb !== ra) return rb - ra;
    return b.resonanceCount - a.resonanceCount || (a.rank || 99) - (b.rank || 99);
  });

  const actionableItems = items.filter((x) => x.canIframe || x.canIndependent);
  const smallDone = actionableItems.filter((x) => evaluateSustainedDemand(x.cmp).ok || (x.smallCmp && x.smallCmp.with === "basket random" && x.smallCmp.timeframe === "today 1-m")).length;

  const stats = {
    total: items.length,
    verified: verifiedItems.length,
    verifiedGpts: items.filter((x) => x.trendsTier === "gpts").length,
    verifiedSmall: items.filter((x) => x.trendsTier === "small").length,
    canIndependent: verifiedItems.filter((x) => x.canIndependent).length,
    canIframe: verifiedItems.filter((x) => x.canIframe).length,
    backlog: {
      actionableTotal: actionableItems.length,
      done: smallDone,
      remaining: Math.max(0, actionableItems.length - smallDone),
    },
    bySource: {
      gamedistribution: items.filter((x) => x.sources.includes("gamedistribution")).length,
      gamemonetize: items.filter((x) => x.sources.includes("gamemonetize")).length,
      "h5-sitemap": items.filter((x) => x.sources.includes("h5-sitemap")).length,
      poki: items.filter((x) => x.sources.includes("poki")).length,
      crazygames: items.filter((x) => x.sources.includes("crazygames")).length,
      itch: items.filter((x) => x.sources.includes("itch")).length,
    },
    sitemaps: smRes.stats,
  };

  writeJson(outPath, { updated: nowIso, stats, items });
  log(
    "ok",
    `输出 data/minigames.json：共 ${stats.total} 个 H5 小游戏 · ✅ 已通过 Google Trends 验证 ${stats.verified} 个（vs GPTs ${stats.verifiedGpts} · 小基准 ${stats.verifiedSmall} · 🛠️ 可自研 ${stats.canIndependent} · 🖼️ 可直接 iframe ${stats.canIframe}）`
  );
  return { mode: "fresh", stats };
}

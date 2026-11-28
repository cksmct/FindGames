/**
 * 真需求选词引擎（V2）
 *
 * 三大高性价比、零/低限流真需求通道：
 *   1. Google Autocomplete 220+ 词根轮换 + 动态裂变（HTTP 200 零限流，直接抓用户真实在搜词）
 *   2. 5 家非 AI 标杆工具站 Sitemap 24h 增量/精选监控（OmniCalculator / InchCalculator / RapidTables / TinyWow / Calculator.net）
 *   3. 零限流游戏攻略长尾词自动补齐（彻底解决 73% 游戏缺攻略词的问题）
 */
import zlib from "node:zlib";
import { dataPath, readJson, writeJson, iso, sleep, log, pMap } from "./util.mjs";
import { getAllSeedEntries } from "./seed-roots.mjs";
import { relevantTo, tokensOf, AAA_SUBSTR } from "./detect.mjs";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const SUGGEST_NOISE_RE =
  /\b(login|sign in|signin|sign up|signup|download|apk|crack|mod apk|free download|torrent|reddit|youtube|amazon|walmart|near me|phone number|customer service|jobs|salary at|stock price|wiki|wikipedia|meaning|definition|lyrics|movie|netflix|porn|xxx|nsfw|sex|nude|casino|betting|gambling|pdf free download)\b/i;

const TOOL_INTENT_KEEP_RE =
  /\b(calculator|converter|estimator|checker|generator|planner|tracker|splitter|formatter|compressor|counter|timer|countdown|maker|builder|finder|solver|tester|decoder|encoder|picker|resizer|cropper|trimmer|merger|remover|upscaler|enhancer|translator|summarizer|transcriber|detector|humanizer|viewer|analyzer|chart|simulator|spinner|tapper|metronome|unblocked|codes|tier list|interactive map|build|to jpg|to png|to webp|to pdf|to mp3|to mp4|to gif|to svg|to csv|to json|to rem|to grams|safe zone|thumbnail)\b/i;

/** 1. 单次 Google Autocomplete 查询（HTTP 200 零限流） */
export async function fetchGoogleSuggest(query, { hl = "en", gl = "us", timeoutMs = 8000 } = {}) {
  const q = String(query || "").trim();
  if (!q) return [];
  const u = `https://suggestqueries.google.com/complete/search?client=firefox&hl=${hl}&gl=${gl}&q=${encodeURIComponent(query)}`;
  const r = await fetch(u, {
    headers: { "user-agent": UA, "accept-language": "en-US,en;q=0.9" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) return [];
  const j = await r.json();
  return Array.isArray(j) && Array.isArray(j[1]) ? j[1].map((s) => String(s || "").trim()).filter(Boolean) : [];
}

function isGoodSuggestTerm(term) {
  const s = String(term || "").trim().toLowerCase();
  if (!s || s.length < 6 || s.length > 56) return false;
  if (/[^\x20-\x7e]/.test(s)) return false;
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 7) return false;
  if (SUGGEST_NOISE_RE.test(s)) return false;
  if (AAA_SUBSTR.test(s)) return false;
  return TOOL_INTENT_KEEP_RE.test(s);
}

/**
 * 2. 220+ 词根轮换 Google Autocomplete 裂变引擎
 * 每轮跑 maxRoots（默认 75）个词根（耗时 ~4 秒，零 429），3 轮覆盖全库 220+ 词根，
 * 结果滚动累积到 data/.suggest-pool.json（21 天保鲜），越跑越丰富。
 */
export async function discoverAutocompleteLeads(cfg, { maxRoots = 75 } = {}) {
  const allSeeds = getAllSeedEntries();
  const cursorPath = dataPath(cfg, ".suggest-cursor.json");
  const poolPath = dataPath(cfg, ".suggest-pool.json");
  const cursorDoc = readJson(cursorPath, { idx: 0 }) || { idx: 0 };
  const poolDoc = readJson(poolPath, { updated: "", items: {} }) || { updated: "", items: {} };
  const itemsMap = poolDoc.items || {};
  const nowMs = Date.now();
  const nowIso = iso(new Date(nowMs));

  const startIdx = Number(cursorDoc.idx || 0) % allSeeds.length;
  const batch = [];
  for (let i = 0; i < Math.min(maxRoots, allSeeds.length); i++) {
    batch.push(allSeeds[(startIdx + i) % allSeeds.length]);
  }
  const nextIdx = (startIdx + batch.length) % allSeeds.length;

  let fetchedRoots = 0;
  let newTerms = 0;

  await pMap(
    batch,
    async (seed) => {
      try {
        const list = await fetchGoogleSuggest(seed.q);
        fetchedRoots++;
        for (let rank = 0; rank < Math.min(8, list.length); rank++) {
          const term = list[rank].toLowerCase().trim();
          if (!isGoodSuggestTerm(term)) continue;
          if (term === seed.root.toLowerCase()) continue;
          const prev = itemsMap[term];
          const is2026 = /\b(2026|2027)\b/.test(term);
          if (!prev) {
            itemsMap[term] = {
              term,
              track: seed.track,
              cat: seed.cat,
              roots: [seed.root],
              bestRank: rank + 1,
              hits: 1,
              is2026,
              firstSeen: nowIso,
              lastSeen: nowIso,
            };
            newTerms++;
          } else {
            prev.lastSeen = nowIso;
            prev.hits = (prev.hits || 1) + 1;
            if (rank + 1 < (prev.bestRank || 99)) prev.bestRank = rank + 1;
            if (!prev.roots.includes(seed.root)) prev.roots.push(seed.root);
            if (is2026) prev.is2026 = true;
          }
        }
      } catch { /* single seed ignore */ }
      await sleep(110);
    },
    3
  );

  const kept = Object.values(itemsMap)
    .filter((x) => x && x.lastSeen && nowMs - Date.parse(x.lastSeen) <= 21 * 86400_000)
    .sort((a, b) => {
      const sa = (a.is2026 ? 25 : 0) + (a.roots?.length || 1) * 12 + (10 - Math.min(9, a.bestRank || 8)) * 3 + Math.min(10, a.hits || 1);
      const sb = (b.is2026 ? 25 : 0) + (b.roots?.length || 1) * 12 + (10 - Math.min(9, b.bestRank || 8)) * 3 + Math.min(10, b.hits || 1);
      return sb - sa;
    })
    .slice(0, 2500);

  const prunedMap = {};
  for (const it of kept) prunedMap[it.term] = it;

  const prevScanned = Number(cursorDoc.scannedCount || 0);
  const scannedCount = Math.min(allSeeds.length, Math.max(prevScanned, startIdx + fetchedRoots));
  writeJson(cursorPath, { idx: nextIdx, scannedCount, totalRoots: allSeeds.length, lastRun: nowIso }, true);
  writeJson(poolPath, { updated: nowIso, totalRoots: allSeeds.length, fetchedRoots, count: kept.length, items: prunedMap }, true);

  log("dim", `  Autocomplete 词根裂变：本轮扫 ${fetchedRoots}/${allSeeds.length} 词根 · 新增 ${newTerms} 词 · 池总量 ${kept.length} 词`);
  return kept.map((x) => ({
    term: x.term,
    track: x.track || "calc",
    source: `Google下拉裂变 (${x.cat || x.roots[0] || "常规工具"})`,
    url: `https://www.google.com/search?q=${encodeURIComponent(x.term)}`,
    summary: `真实 Google 搜索下拉 #${x.bestRank}（词根：${(x.roots || []).slice(0, 2).join(" / ")}${x.is2026 ? " · 🆕2026新需求" : ""}）`,
    suggestRank: x.bestRank || 8,
    suggestResonance: (x.roots || []).length,
    is2026: Boolean(x.is2026),
  }));
}

/** 3. 5 家实测 HTTP 200 的非 AI 标杆工具站 Sitemap（每 24h 拉取一次，优先抽取近期 lastmod 新增/更新工具页） */
const NON_AI_BENCHMARK_SITES = [
  {
    id: "omnicalculator",
    label: "OmniCalculator",
    url: "https://www.omnicalculator.com/sitemap-main.xml",
    extractSlug: (u) => {
      const m = u.match(/^https:\/\/www\.omnicalculator\.com\/[a-z0-9-]+\/([a-z0-9-]+)$/i);
      return m ? m[1] : null;
    },
  },
  {
    id: "inchcalculator",
    label: "InchCalculator",
    url: "https://www.inchcalculator.com/page-sitemap.xml",
    extractSlug: (u) => {
      const m = u.match(/^https:\/\/www\.inchcalculator\.com\/([a-z0-9-]+)\/?$/i);
      if (!m || /^(about|contact|privacy|terms|calculators|calculators-list|sitemap)/i.test(m[1])) return null;
      return m[1];
    },
  },
  {
    id: "tinywow",
    label: "TinyWow",
    url: "https://tinywow.com/sitemap.xml",
    extractSlug: (u) => {
      const m = u.match(/^https:\/\/tinywow\.com\/(?:pdf|image|video|tools|write)\/([a-z0-9-]+)$/i);
      return m ? m[1] : null;
    },
  },
  {
    id: "rapidtables",
    label: "RapidTables",
    url: "https://www.rapidtables.com/sitemap.xml",
    extractSlug: (u) => {
      const m = u.match(/^https:\/\/www\.rapidtables\.com\/(?:calc|convert|tools)\/[^/]+\/([a-z0-9-]+)\.html$/i);
      return m ? m[1] : null;
    },
  },
  {
    id: "calculatornet",
    label: "Calculator.net",
    url: "https://www.calculator.net/sitemap.xml",
    extractSlug: (u) => {
      const m = u.match(/^https:\/\/www\.calculator\.net\/([a-z0-9-]+-calculator)\.html$/i);
      return m ? m[1] : null;
    },
  },
];

async function fetchXmlText(url, timeoutMs = 15000) {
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

function parseUrlEntries(xml) {
  const out = [];
  for (const m of xml.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
    const block = m[1];
    const locM = block.match(/<loc>\s*([^<\s]+)\s*<\/loc>/i);
    if (!locM) continue;
    const modM = block.match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/i);
    out.push({ loc: locM[1].trim(), lastmod: modM ? modM[1].trim() : "" });
  }
  return out;
}

export async function fetchNonAiToolSitemaps(cfg, { force = false } = {}) {
  const cachePath = dataPath(cfg, ".nonai-sitemaps-cache.json");
  const cache = readJson(cachePath, null);
  const nowMs = Date.now();
  if (!force && cache && cache.updated && nowMs - Date.parse(cache.updated) < 24 * 3600_000 && Array.isArray(cache.items) && cache.items.length) {
    return cache.items;
  }

  const byTerm = new Map();
  let okSites = 0;

  await Promise.all(
    NON_AI_BENCHMARK_SITES.map(async (site) => {
      try {
        const xml = await fetchXmlText(site.url, 15000);
        const entries = parseUrlEntries(xml);
        if (!entries.length) return;
        okSites++;

        const withMod = entries
          .map((e) => ({ ...e, slug: site.extractSlug(e.loc), modMs: e.lastmod ? Date.parse(e.lastmod) : 0 }))
          .filter((e) => e.slug && e.slug.length >= 5 && e.slug.length <= 48);

        withMod.sort((a, b) => (b.modMs || 0) - (a.modMs || 0));
        const picked = withMod.slice(0, 80);

        for (const e of picked) {
          const term = e.slug.replace(/-/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
          if (!term || term.split(" ").length < 2 || term.split(" ").length > 6) continue;
          const prev = byTerm.get(term);
          const isRecent = e.modMs && nowMs - e.modMs <= 180 * 86400_000;
          if (!prev) {
            byTerm.set(term, {
              term,
              track: "calc",
              sites: [site.label],
              url: e.loc,
              lastmod: e.lastmod ? e.lastmod.slice(0, 10) : "",
              isRecent: Boolean(isRecent),
            });
          } else {
            if (!prev.sites.includes(site.label)) prev.sites.push(site.label);
            if (isRecent) prev.isRecent = true;
          }
        }
      } catch (err) {
        log("dim", `  非AI标杆站 [${site.label}] 跳过: ${err.message}`);
      }
    })
  );

  const items = Array.from(byTerm.values())
    .sort((a, b) => (b.sites.length - a.sites.length) || ((b.isRecent ? 1 : 0) - (a.isRecent ? 1 : 0)))
    .slice(0, 180)
    .map((x) => ({
      term: x.term,
      track: "calc",
      source: `非AI标杆站 (${x.sites.join(" · ")})`,
      url: x.url,
      summary: `${x.sites.length >= 2 ? `🔥 ${x.sites.length}家标杆工具站共振 · ` : ""}成熟常青工具页${x.lastmod ? `（更新 ${x.lastmod}）` : ""}，可做极速免登录/多语言单点反超`,
      sitemapResonance: x.sites.length,
      isRecentSitemap: x.isRecent,
    }));

  if (items.length) {
    writeJson(cachePath, { updated: iso(new Date(nowMs)), okSites, count: items.length, items }, true);
    log("dim", `  非AI标杆工具站 Sitemap：${okSites}/5 站成功 · 汇聚 ${items.length} 个细分常规工具词`);
  }
  return items;
}

/**
 * 4. 零限流游戏攻略长尾词自动裂变（彻底替代容易 429 的 Trends related_queries）
 */
export async function expandGameLongTails(gameName, src = "") {
  const base = String(gameName || "").replace(/\[[^\]]*\]|\([^)]*\)/g, " ").replace(/[^\x20-\x7e]/g, " ").replace(/\s+/g, " ").trim();
  if (!base || base.length < 3) return [];
  const words = base.split(/\s+/);
  const isAmbiguousShort = words.length <= 2 && (base.length <= 12 || /^(skiing|hour\s*\d+|house\s*\d+|light\s+up|gnomes|mandy|victory|breach|resonance|acceptance|revenge)$/i.test(base));
  const suffix = src === "roblox" ? "roblox" : "game";
  const probes = isAmbiguousShort
    ? [`${base} ${suffix} `, `${base} codes`, `${base} ${suffix} wiki`, `${base} tier list`]
    : [`${base} `, `${base} codes`, `${base} wiki`, `${base} tier list`];
  const nameTokens = tokensOf(base);
  const GAME_ANCHOR_RE = /\b(codes?|wiki|guide|tier\s*list|roblox|steam|game|gameplay|script|trello|discord|update|boss|quest|build|obby|badges?|items?|characters?|map|walkthrough)\b/i;
  const out = [];
  const seen = new Set([base.toLowerCase()]);
  for (const p of probes) {
    try {
      const list = await fetchGoogleSuggest(p, { timeoutMs: 6000 });
      for (const s of list.slice(0, 6)) {
        const low = s.toLowerCase().trim();
        if (!low || seen.has(low) || low.length > 64) continue;
        if (/\b(download|apk|crack|torrent|free download|steamunlocked|fitgirl|rule 34|r34|nsfw)\b/i.test(low)) continue;
        if (!low.includes(base.toLowerCase().split(" ")[0])) continue;
        if (!relevantTo(low, nameTokens)) continue;
        if (isAmbiguousShort && !GAME_ANCHOR_RE.test(low)) continue;
        seen.add(low);
        out.push(s.trim());
        if (out.length >= 12) return out;
      }
    } catch { /* ignore */ }
    await sleep(90);
  }
  return out;
}

/**
 * 5. 反向发现玩家真正在 Google 搜的热门 H5 小游戏名（供 minigames.mjs 交叉匹配合法 iframe 池）
 */
export async function discoverHotH5GameNames() {
  const seeds = [
    "unblocked games ", "poki ", "crazygames ", "browser game ",
    "online io game ", "2 player game ", "idle game online ",
  ];
  const names = new Set();
  for (const s of seeds) {
    try {
      const list = await fetchGoogleSuggest(s, { timeoutMs: 6000 });
      for (const q of list) {
        const cleaned = q
          .replace(/^(poki|crazygames|unblocked games|browser game|online io game|2 player game|idle game online)\s+/i, "")
          .replace(/\s+(unblocked|online|free|game|games|poki|crazygames|2026|76|66|911)$/i, "")
          .trim();
        if (cleaned.length >= 4 && cleaned.length <= 36 && !/^(free|online|best|top|new|games|site|app|login|school|classroom)/i.test(cleaned)) {
          names.add(cleaned);
        }
      }
    } catch { /* ignore */ }
    await sleep(100);
  }
  return Array.from(names);
}

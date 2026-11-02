/**
 * 游戏攻略站 Sitemap 增量突增监控（移植自 new-term-radar/radar/sitemaps.py + terms.py）
 *
 * ── 为什么需要它 ──────────────────────────────────────────────────────
 *   当一款 Roblox / Steam / 手游刚冒头时，头部攻略站（ProGameGuides、TryHardGuides、
 *   PocketGamer、Destructoid）会在当天连发 `/xxx-codes/`、`/xxx-tier-list/`、`/xxx-trello/`
 *   等多个内页 —— 这往往比 Google Trends 曲线起来早 3~7 天。
 *
 * ── 双重提取机制 ──────────────────────────────────────────────────────
 *   1. 增量突增（new-term-radar 原生算法）：对比上次快照，找出新增 URL 中 ≥3 条共用、
 *      但在旧 URL 基线里极少出现的词组（n-gram surge）。
 *   2. 高意图内页直提：对新增 URL（或首次运行时的近 7 天 `<lastmod>` URL），识别
 *      `<game>-codes` / `<game>-tier-list` / `<game>-trello` 结构，直接还原出干净的游戏名。
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { dataPath, readJson, writeJson, iso, sleep, log } from "./util.mjs";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

export const DEFAULT_GAME_SITEMAPS = {
  progameguides: {
    index: "https://progameguides.com/sitemap_index.xml",
    shards: "post-sitemap\\d*\\.xml$",
    maxShards: 2,
    tailShards: true,
    pauseSec: 1.5,
  },
  tryhardguides: {
    index: "https://tryhardguides.com/sitemap_index.xml",
    shards: "post-sitemap\\d*\\.xml$",
    maxShards: 2,
    tailShards: true,
    pauseSec: 1.5,
  },
  pocketgamer: {
    index: "https://www.pocketgamer.com/sitemap.xml",
    shards: "sitemap-articles-202[5-9]",
    maxShards: 2,
    tailShards: true,
    pauseSec: 1.5,
  },
  destructoid: {
    index: "https://www.destructoid.com/sitemap_index.xml",
    shards: "post-sitemap\\d*\\.xml$",
    maxShards: 2,
    tailShards: true,
    pauseSec: 1.5,
  },
};

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "how", "what", "when", "where", "who", "why",
  "all", "best", "new", "free", "top", "full", "list", "guide", "guides", "walkthrough", "tips", "tricks",
  "codes", "code", "redeem", "working", "active", "expired", "tier", "trello", "discord", "wiki", "link",
  "links", "update", "patch", "notes", "release", "date", "time", "countdown", "review", "news", "trailer",
  "gameplay", "download", "online", "mobile", "pc", "ps5", "xbox", "switch", "steam", "roblox", "minecraft",
  "fortnite", "genshin", "impact", "honkai", "star", "rail", "valorant", "pokemon", "zelda", "gta",
  "every", "get", "unlock", "fast", "easy", "complete", "explained", "locations", "location", "map",
  "build", "builds", "weapons", "weapon", "items", "item", "characters", "character", "boss", "bosses",
  "quest", "quests", "ending", "endings", "answer", "answers", "hint", "hints", "today", "daily",
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
  "2024", "2025", "2026", "2027",
]);

// 高意图攻略 URL 模式：从 slug 中精准剥出游戏名
const HIGH_INTENT_SLUG_RE =
  /^(?:roblox-)?([a-z0-9]+(?:-[a-z0-9]+){1,5}?)-(?:codes|tier-list|trello(?:-link)?|wiki(?:-link)?|script|controls|value-list)(?:-\d{4})?$/i;

function titleCase(slug) {
  return String(slug || "")
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

async function fetchXml(url, timeoutMs = 20000) {
  const res = await fetch(url.replace(/&amp;/g, "&"), {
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

function parseUrlEntries(xml) {
  const out = [];
  const urlBlocks = String(xml || "").match(/<url>[\s\S]*?<\/url>/gi) || [];
  if (urlBlocks.length) {
    for (const b of urlBlocks) {
      const loc = (b.match(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\s\]]+)/i) || [])[1];
      if (!loc) continue;
      const lastmod = (b.match(/<lastmod>\s*(?:<!\[CDATA\[)?\s*([^<\s\]]+)/i) || [])[1] || "";
      out.push({ loc: loc.replace(/&amp;/g, "&"), lastmod });
    }
    return out;
  }
  // 兼容纯 <loc> 索引
  const locs = String(xml || "").matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\s\]]+)/gi);
  for (const m of locs) out.push({ loc: m[1].replace(/&amp;/g, "&"), lastmod: "" });
  return out;
}

function extractGameFromUrl(url) {
  try {
    const u = new URL(url);
    const segs = u.pathname.split("/").filter(Boolean);
    if (!segs.length) return "";
    const last = segs[segs.length - 1].replace(/\.(html|xml|php)$/i, "");
    const m = last.match(HIGH_INTENT_SLUG_RE);
    if (m && m[1]) {
      const words = m[1].split("-").filter(Boolean);
      if (words.length >= 1 && words.length <= 6 && !words.every((w) => STOP_WORDS.has(w))) {
        return titleCase(m[1]);
      }
    }
    // 兼容 /<game>/codes/ 双层结构（如 pocketgamer.com/blox-fruits/codes/）
    if (segs.length >= 2 && /^(codes|tier-list|wiki|guides?)$/i.test(segs[segs.length - 1])) {
      const parent = segs[segs.length - 2].replace(/^roblox-/, "");
      const words = parent.split("-").filter(Boolean);
      if (words.length >= 1 && words.length <= 5 && !words.every((w) => STOP_WORDS.has(w))) {
        return titleCase(parent);
      }
    }
  } catch { /* ignore invalid url */ }
  return "";
}

function extractPhrases(url) {
  try {
    const u = new URL(url);
    const pathText = u.pathname
      .replace(/\b[0-9a-f]{8,}\b|\.(html|xml)$/gi, " ")
      .replace(/[/_\-]+/g, " ")
      .toLowerCase();
    const tokens = pathText.split(/\s+/).filter((w) => /^[a-z][a-z0-9]{1,20}$/.test(w) && !STOP_WORDS.has(w));
    const phrases = new Set();
    for (let i = 0; i < tokens.length; i++) {
      if (i + 1 < tokens.length) phrases.add(`${tokens[i]} ${tokens[i + 1]}`);
      if (i + 2 < tokens.length) phrases.add(`${tokens[i]} ${tokens[i + 1]} ${tokens[i + 2]}`);
    }
    return Array.from(phrases);
  } catch {
    return [];
  }
}

function isRecentIso(stamp, days = 7) {
  if (!stamp) return false;
  const t = Date.parse(stamp);
  if (!isFinite(t)) return false;
  return (Date.now() - t) / 86400_000 <= days;
}

/**
 * 采集游戏攻略站 Sitemap 的新增游戏名
 */
export async function fetchGameSitemaps(cfg) {
  const sCfg = cfg.games?.sitemaps || {};
  if (sCfg.enabled === false) return [];

  const sites = sCfg.sites || DEFAULT_GAME_SITEMAPS;
  const refreshHours = sCfg.refreshHours ?? 6;
  const dir = dataPath(cfg, ".game-sitemaps");
  fs.mkdirSync(dir, { recursive: true });

  const stateFile = path.join(dir, "_meta.json");
  const meta = readJson(stateFile, { updated: null, cachedItems: [] }) || { updated: null, cachedItems: [] };
  if (meta.updated) {
    const ageH = (Date.now() - new Date(meta.updated).getTime()) / 3600_000;
    if (isFinite(ageH) && ageH < refreshHours && Array.isArray(meta.cachedItems)) {
      log("dim", `    sitemap 沿用缓存（${ageH.toFixed(1)}h 前，${meta.cachedItems.length} 条）`);
      return meta.cachedItems;
    }
  }

  const out = [];
  const seenNames = new Set();

  for (const [site, spec] of Object.entries(sites)) {
    const snapFile = path.join(dir, `${site.replace(/[^a-z0-9_-]/gi, "_")}.json`);
    const prevSnap = readJson(snapFile, null);
    const oldSet = prevSnap && Array.isArray(prevSnap.urls) ? new Set(prevSnap.urls) : null;
    const pauseMs = Math.round((spec.pauseSec ?? 1.5) * 1000);

    try {
      const indexXml = await fetchXml(spec.index);
      let shardUrls = [spec.index];
      if (spec.shards) {
        const re = new RegExp(spec.shards, "i");
        const matched = parseUrlEntries(indexXml).map((x) => x.loc).filter((u) => re.test(u));
        const maxS = spec.maxShards || 2;
        shardUrls = spec.tailShards !== false ? matched.slice(-maxS) : matched.slice(0, maxS);
      }

      const currentEntries = [];
      for (let i = 0; i < shardUrls.length; i++) {
        if (i > 0 || spec.shards) await sleep(pauseMs);
        const xml = shardUrls[i] === spec.index ? indexXml : await fetchXml(shardUrls[i]);
        currentEntries.push(...parseUrlEntries(xml));
      }

      const currentUrls = Array.from(new Set(currentEntries.map((e) => e.loc)));
      writeJson(snapFile, { updated: iso(), count: currentUrls.length, urls: currentUrls.slice(-15000) }, true);

      // 首次建快照：提取带近 7 天 lastmod 的高意图新游内页；后续运行：提取所有新增 URL
      const targetEntries = oldSet
        ? currentEntries.filter((e) => !oldSet.has(e.loc))
        : currentEntries.filter((e) => isRecentIso(e.lastmod, 7));

      // 1. 高意图内页直接还原游戏名（xxx-codes / xxx-tier-list / xxx-trello）
      for (const e of targetEntries) {
        const gameName = extractGameFromUrl(e.loc);
        if (!gameName || gameName.length < 3) continue;
        const key = gameName.toLowerCase();
        if (seenNames.has(key)) continue;
        seenNames.add(key);
        out.push({
          name: gameName,
          rawName: gameName,
          source: "sitemap",
          kind: "new",
          list: `${site} sitemap`,
          url: e.loc,
          created: e.lastmod || iso(),
          prio: 3,
        });
      }

      // 2. 词频突增检测（当新增 URL ≥ 3 条共用同一个词组且旧基线极少出现时）
      if (oldSet && targetEntries.length >= 3) {
        const baseCounts = new Map();
        for (const u of oldSet) {
          for (const p of extractPhrases(u)) baseCounts.set(p, (baseCounts.get(p) || 0) + 1);
        }
        const newCounts = new Map();
        const exampleUrl = new Map();
        for (const e of targetEntries) {
          for (const p of extractPhrases(e.loc)) {
            newCounts.set(p, (newCounts.get(p) || 0) + 1);
            if (!exampleUrl.has(p)) exampleUrl.set(p, e.loc);
          }
        }
        for (const [phrase, cnt] of newCounts) {
          if (cnt < 3) continue;
          const baseCnt = baseCounts.get(phrase) || 0;
          if (baseCnt > 2) continue;
          const name = titleCase(phrase);
          const key = name.toLowerCase();
          if (seenNames.has(key)) continue;
          seenNames.add(key);
          out.push({
            name,
            rawName: name,
            source: "sitemap",
            kind: "surge",
            list: `${site} (+${cnt} urls)`,
            url: exampleUrl.get(phrase) || "",
            created: iso(),
            prio: 3,
          });
        }
      }
      log("dim", `    sitemap ${site}：扫描 ${currentUrls.length} 条（${oldSet ? `新增 ${targetEntries.length}` : `首轮近7天 ${targetEntries.length}`}）→ 提词 ${out.length} 累计`);
    } catch (e) {
      log("warn", `  sitemap ${site} 失败：${e.message}`);
    }
  }

  meta.updated = iso();
  meta.cachedItems = out.slice(0, 80);
  writeJson(stateFile, meta, true);
  return meta.cachedItems;
}

/**
 * 攻略深度（机制 / 道具 / Boss / Codes）评估 + 纯消消乐过滤 + 每日三渠道精选候选池
 *
 * 对齐站长实战工作流「第 1 步先收集、第 2 步再验尸」：
 *   1. itch.io newest (Play in browser) —— 竞争最少，按简介/玩法筛出有深度机制的 3~5 个
 *   2. Steam 新品 / 愿望单榜单 —— 质量高要抢快，聚合 New & Trending + Popular Upcoming 挑 3~5 个
 *   3. Roblox Discover (Rising / Up-and-Coming) —— 搜 Codes/图鉴最密集，优先低专站活水新游 3~5 个
 *   硬标准：必须有足够机制/道具/Boss/数值/Codes 可写攻略，纯消消乐与超休闲直接跳过。
 */
import { dataPath, writeJson, iso } from "./util.mjs";
import { AAA_FRANCHISES, looksNonEnglish } from "./detect.mjs";
import { isGenericCollisionName } from "./interest.mjs";

export const MATCH3_NO_GUIDE_RE =
  /\b(match[- ]?3|match[- ]?three|color[- ]?sort|water[- ]?sort|ball[- ]?sort|nut[- ]?sort|wood[- ]?nuts|screw[- ]?(?:jam|pin|master|puzzle)|unscrew|parking[- ]?jam|bus[- ]?jam|traffic[- ]?jam|arrow[- ]?clear|solitaire|mahjong|sudoku|jigsaw|word[- ]?search|crossword|word[- ]?connect|bubble[- ]?shooter|bubble[- ]?pop|block[- ]?blast|tile[- ]?(?:master|match|buster|club|triple)|triple[- ]?match|merge[- ]?fruit|fruit[- ]?merge|coloring[- ]?book|paint[- ]?by[- ]?number|spot[- ]?the[- ]?difference|find[- ]?the[- ]?difference|hidden[- ]?object|candy[- ]?crush|jewel[- ]?blast|brick[- ]?breaker|pinball|flappy|asmr|makeup[- ]?salon|hair[- ]?salon|nail[- ]?salon|pop[- ]?it|fidget|loop[- ]?sort|sort[- ]?puzzle|puzzle[- ]?game)\b/i;

const DEPTH_RULES = [
  {
    tag: "⚔️ Boss/RPG/战斗",
    pts: 32,
    re: /\b(rpg|arpg|jrpg|mmorpg|boss|bosses|dungeon|dungeons|raid|raids|souls|soulslike|action[- ]?rpg|classes?|skills?|skill[- ]?tree|talents?|abilities|builds?|combat|monster|monsters|enemies|level[- ]?up|quests?|adventure|hero|heroes|champion|champions|warrior|mage|necromancer|slayer|knight|dragon)\b/i,
  },
  {
    tag: "🃏 肉鸽/构筑/策略",
    pts: 30,
    re: /\b(roguelike|roguelite|deckbuilder|deckbuilding|synergy|relics?|perks?|survivors?|auto[- ]?battler|tactics|tactical|turn[- ]?based|strategy|tower[- ]?defense|td\b|card[- ]?battle|ccg|tcg|grid[- ]?based|wave[- ]?defense|rts)\b/i,
  },
  {
    tag: "🛠️ 道具/合成/建造生存",
    pts: 28,
    re: /\b(crafting|craft|recipes?|items?|weapons?|armor|loot|equipment|inventory|survival|survive|base[- ]?building|automation|factory|farming|mining|alchemy|potions?|upgrades?|tech[- ]?tree|sandbox|open[- ]?world|incremental|idle|prestige|rebirth|tycoon|simulator|evolution|colony|management|secrets?|endings?|escape[- ]?room|mystery|detective|horror|backrooms)\b/i,
  },
  {
    tag: "🎁 兑换码/图鉴/数值",
    pts: 25,
    re: /\b(codes?|redeem|tier[- ]?list|wiki|pets?|fruits?|units?|gacha|summon|rng|anime|stands?|quirks?|traits?|enchants?|mutations?|rarities|trading|values?|leaderboard)\b/i,
  },
];

const DEEP_GENRE_RE = /\b(rpg|role[- ]?playing|strategy|simulation|adventure|action|survival|horror|tower defense|fighting|shooter|sandbox|incremental|roguelike|tycoon|metroidvania)\b/i;
const CASUAL_ONLY_GENRE_RE = /^(casual|puzzle|board|card|word|trivia|educational)$/i;
const GUIDE_WORD_RE = /\b(codes?|wiki|guide|tier[- ]?list|build|builds|boss|recipes?|crafting|weapons?|items?|map|walkthrough|secrets?|endings?|trello|discord|script|values?|trade)\b/i;

/**
 * 评估单个游戏的「攻略深度」（是否有足够机制 / 道具 / Boss / Codes 可写攻略）
 */
export function evaluateGuideDepth(item = {}) {
  const name = String(item.name || "").trim();
  const desc = String(
    item.desc ||
    item.description ||
    item.shortDesc ||
    item.stats?.desc ||
    item.stats?.shortDesc ||
    ""
  ).trim();
  const genresArr = [
    ...(Array.isArray(item.genres) ? item.genres : []),
    ...(Array.isArray(item.stats?.genres) ? item.stats.genres : []),
    item.genre || "",
    item.stats?.genre || "",
    item.stats?.subgenre || "",
  ].filter(Boolean);
  const genreStr = genresArr.join(" ");
  const wordsArr = Array.isArray(item.words) ? item.words : [];
  const wordsStr = wordsArr.join(" ");
  const fullText = `${name} ${genreStr} ${desc} ${wordsStr}`;

  let score = 0;
  const tags = [];
  const reasons = [];

  for (const r of DEPTH_RULES) {
    const m = fullText.match(r.re);
    if (m) {
      score += r.pts;
      tags.push(r.tag);
      reasons.push(`${r.tag}(${m[0]})`);
    }
  }

  if (DEEP_GENRE_RE.test(genreStr) && score < 55) {
    score += 18;
    reasons.push(`类型:${genresArr.slice(0, 2).join("/")}`);
  }

  const guideWords = wordsArr.filter((w) => GUIDE_WORD_RE.test(String(w || "")));
  if (guideWords.length >= 2) {
    score += 20;
    if (!tags.includes("🎁 兑换码/图鉴/数值")) tags.push("📚 已有攻略词");
    reasons.push(`实测攻略词×${guideWords.length}`);
  } else if (guideWords.length === 1) {
    score += 10;
  }

  // Roblox Rising/Up-and-Coming 生态自带强兑换码/机制长尾基因，但仅在不命中纯消消乐时给底分
  const src = String(item.src || item.source || "").toLowerCase();
  if (src === "roblox" && !MATCH3_NO_GUIDE_RE.test(fullText)) {
    score += 12;
  }

  const hitMatch3 = MATCH3_NO_GUIDE_RE.test(`${name} ${desc}`);
  const casualOnly = genresArr.length > 0 && genresArr.every((g) => CASUAL_ONLY_GENRE_RE.test(String(g).trim()));
  const hasStrongDepth = tags.length >= 2 || (score >= 45 && !hitMatch3) || guideWords.length >= 2;
  const isMatch3 = (hitMatch3 && !hasStrongDepth) || (casualOnly && score < 20 && (src === "appstore" || src === "googleplay"));

  if (isMatch3) {
    return {
      score: 0,
      tier: "match3_skip",
      isMatch3: true,
      tags: ["🚫 纯消消乐/无攻略需求"],
      reasons: ["命中纯消消乐/超休闲特征，缺乏机制与道具攻略空间"],
    };
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  const tier = score >= 50 ? "deep" : score >= 25 ? "mid" : "shallow";
  return {
    score,
    tier,
    isMatch3: false,
    tags: tags.slice(0, 3),
    reasons: reasons.slice(0, 4),
  };
}

function triageLinks(name, channel, url) {
  const q = String(name || "").trim();
  const serpSuffix = channel === "roblox" ? " codes" : " wiki guide";
  return {
    sourceUrl: url || `https://www.google.com/search?q=${encodeURIComponent(q)}`,
    trendsUrl: `https://trends.google.com/trends/explore?date=now%207-d&geo=US&q=${encodeURIComponent(`${q},GPTs`)}`,
    serpUrl: `https://www.google.com/search?q=${encodeURIComponent(q + serpSuffix)}`,
    longtailUrl: `https://www.google.com/search?q=${encodeURIComponent(`"${q}" wiki guide boss items codes tier list`)}`,
  };
}

function ageDaysOfDate(dStr, nowMs) {
  if (!dStr) return null;
  const ts = Date.parse(dStr);
  if (!Number.isFinite(ts)) return null;
  const d = (nowMs - ts) / 86400_000;
  return d >= -365 && d <= 36500 ? Number(d.toFixed(1)) : null;
}

/**
 * 构建「今日三渠道精选候选池」（itch.io newest Web / Steam 新品愿望单 / Roblox Rising 各 5 个）
 * 写入 data/daily-pool.json 供看板顶部「第 1 步先收集 → 第 2 步一键验尸」展示。
 */
export function buildDailyTriagePool(cfg, { srcCandidates = [], games = [], watchItems = [], perChannel = 5 } = {}) {
  const nowMs = Date.now();
  const nowIso = iso(new Date(nowMs));

  const gameByKey = new Map();
  for (const g of games || []) {
    const k = String(g?.name || "").trim().toLowerCase();
    if (k) gameByKey.set(k, g);
  }

  const isValidName = (name) => {
    const s = String(name || "").trim();
    if (!s || s.length < 3 || s.length > 64) return false;
    if (AAA_FRANCHISES.test(s)) return false;
    if (looksNonEnglish(s)) return false;
    if (isGenericCollisionName(s)) return false;
    return true;
  };

  // ── 1. itch.io newest (Play in browser) ──
  const itchMap = new Map();
  const pushItch = (raw, fromLiveSrc = false) => {
    const name = String(raw.name || "").trim();
    if (!isValidName(name)) return;
    if (raw.browserPlayable === false) return;
    const k = name.toLowerCase();
    const g = gameByKey.get(k);
    const desc = String(raw.desc || raw.description || g?.desc || "").trim();
    const list = String(raw.list || raw.srcList || g?.srcList || "");
    const created = raw.created || raw.srcCreated || g?.srcCreated || g?.first || "";
    const ageD = ageDaysOfDate(created, nowMs);
    if (ageD != null && ageD > 35) return;
    const depth = evaluateGuideDepth({
      name,
      desc,
      genres: raw.genre ? [raw.genre] : [],
      words: g?.words || [],
      src: "itch",
    });
    if (depth.isMatch3) return;
    // 跳过极短单词（无数字无词根的泛词 Demo）
    const isSingleShort = !/\s/.test(name) && name.length <= 6 && !/\d/.test(name);
    if (isSingleShort && depth.score < 35) return;
    const isNewest = /newest/i.test(list) || raw.kind === "new";
    const isPopular = /popular|top-rated/i.test(list);
    const cmpPeak = g?.cmp?.ratioPeak != null && !g?.cmp?.collision ? Number(g.cmp.ratioPeak) : null;
    const serpDed = g?.serp?.dedicated ?? null;
    if (serpDed != null && serpDed >= 3) return;

    const pri =
      depth.score * 1.45 +
      (desc.length >= 25 ? 16 : 0) +
      (isNewest ? 18 : 0) +
      (isPopular ? 12 : 0) +
      (fromLiveSrc ? 10 : 0) +
      (ageD != null && ageD <= 7 ? 14 : ageD != null && ageD <= 14 ? 8 : 0) +
      (cmpPeak != null && cmpPeak >= 0.08 ? 18 : 0) +
      ((g?.words || []).length >= 2 ? 10 : 0);

    const prev = itchMap.get(k);
    if (!prev || pri > prev._pri) {
      itchMap.set(k, {
        name,
        channel: "itch",
        badge: isNewest ? "🆕 newest · Web" : isPopular ? "🔥 new&popular · Web" : "🌐 Play in browser",
        desc: desc.slice(0, 180),
        developer: raw.developer || g?.developer || "",
        publishedAt: created || null,
        ageDays: ageD,
        depth,
        metrics: {
          cmpPeak,
          serpDed,
          wordsCount: (g?.words || []).length,
        },
        links: triageLinks(name, "itch", raw.url || raw.srcUrl || g?.srcUrl || ""),
        _pri: pri,
      });
    }
  };
  for (const s of srcCandidates || []) if (s?.source === "itch") pushItch(s, true);
  for (const g of games || []) if (g?.src === "itch") pushItch(g, false);
  const itchPicks = Array.from(itchMap.values())
    .filter((x) => x.depth.score >= 25 || x.desc.length >= 30 || (x.metrics.cmpPeak != null && x.metrics.cmpPeak >= 0.08))
    .sort((a, b) => b._pri - a._pri)
    .slice(0, perChannel)
    .map(({ _pri, ...rest }) => rest);

  // ── 2. Steam 新品 / 愿望单榜单 ──
  const steamMap = new Map();
  const pushSteam = (raw, tagHint = "") => {
    const name = String(raw.name || "").trim();
    if (!isValidName(name)) return;
    const k = name.toLowerCase();
    const g = gameByKey.get(k);
    const st = g?.stats || {};
    const desc = String(raw.desc || raw.shortDesc || st.shortDesc || g?.desc || "").trim();
    const genres = (Array.isArray(st.genres) && st.genres.length) ? st.genres : (raw.genres || []);
    const depth = evaluateGuideDepth({
      name,
      desc,
      genres,
      words: g?.words || [],
      src: "steam",
    });
    if (depth.isMatch3) return;
    if (st.approval != null && st.approval < 65 && (st.reviews || 0) >= 20) return;

    const serpDed = g?.serp?.dedicated ?? raw.serp?.dedicated ?? null;
    if (serpDed != null && serpDed >= 3) return;

    const isWishlist = tagHint === "wishlist" || raw.kind === "popular-upcoming" || Boolean(st.comingSoon);
    const isPopularNew = tagHint === "popularnew" || raw.kind === "popular-new";
    const created = st.created || raw.released || raw.releaseDate || raw.srcCreated || "";
    const ageD = isWishlist ? null : ageDaysOfDate(created, nowMs);
    if (!isWishlist && ageD != null && ageD > 35) return;

    const playing = st.playing ?? null;
    const reviews = st.reviews ?? null;
    if (reviews != null && reviews >= 50000) return; // 跳过数万/数十万评价的成熟老巨作（如 Project Zomboid）
    const rank = raw.rank ?? g?.srcRank ?? null;
    const cmpPeak = (g?.cmp?.ratioPeak != null && !g?.cmp?.collision)
      ? Number(g.cmp.ratioPeak)
      : (raw.cmp?.ratioPeak != null && !raw.cmp?.collision ? Number(raw.cmp.ratioPeak) : null);

    let badge = "🆕 Steam 新品";
    if (isPopularNew) badge = rank ? `🔥 新品热门 #${rank}` : "🔥 Steam 新品热门";
    else if (isWishlist) {
      const daysU = raw.releaseInDays != null ? ` · ${raw.releaseInDays}天后发售` : "";
      badge = (rank ? `⭐ 愿望单 #${rank}` : "⭐ 即将发售") + daysU;
    } else if (ageD != null) {
      badge = `🆕 已发售 ${Math.max(0, Math.round(ageD))} 天`;
    }

    const pri =
      depth.score * 1.35 +
      (isPopularNew ? 28 : isWishlist ? 22 : 12) +
      (rank != null && rank <= 30 ? Math.max(0, 20 - Math.floor(rank / 2)) : 0) +
      (playing != null && playing >= 50 ? Math.min(24, Math.round(Math.log10(playing) * 8)) : 0) +
      (reviews != null && reviews >= 20 ? Math.min(14, Math.round(Math.log10(reviews) * 5)) : 0) +
      (cmpPeak != null && cmpPeak >= 0.08 ? 16 : 0) +
      (serpDed === 0 ? 12 : serpDed === 1 ? 6 : 0) +
      (raw.window === "build" ? 12 : raw.window === "close" ? 8 : 0);

    const prev = steamMap.get(k);
    if (!prev || pri > prev._pri) {
      steamMap.set(k, {
        name,
        channel: "steam",
        badge,
        desc: desc.slice(0, 180) || (genres.length ? `类型：${genres.join(" / ")}` : ""),
        genres: genres.slice(0, 3),
        publishedAt: created || null,
        ageDays: ageD,
        releaseInDays: raw.releaseInDays ?? null,
        depth,
        metrics: {
          playing,
          reviews,
          approval: st.approval ?? null,
          price: st.price || null,
          rank,
          cmpPeak,
          serpDed,
          wordsCount: (g?.words || []).length,
        },
        links: triageLinks(name, "steam", raw.url || raw.links?.page || g?.srcUrl || ""),
        _pri: pri,
      });
    }
  };
  for (const s of srcCandidates || []) {
    if (s?.source === "steam") pushSteam(s, s.kind === "popular-new" ? "popularnew" : s.kind === "popular-upcoming" ? "wishlist" : "");
  }
  for (const w of watchItems || []) {
    if (w?.source === "steam" && (w.window === "build" || w.window === "close" || w.window === "fresh")) {
      pushSteam(w, "wishlist");
    }
  }
  for (const g of games || []) if (g?.src === "steam") pushSteam(g, "");
  const steamPicks = Array.from(steamMap.values())
    .filter((x) => x.depth.score >= 25 || (x.metrics.playing || 0) >= 80 || (x.metrics.rank != null && x.metrics.rank <= 25))
    .sort((a, b) => b._pri - a._pri)
    .slice(0, perChannel)
    .map(({ _pri, ...rest }) => rest);

  // ── 3. Roblox Discover (Rising / Up-and-Coming) ──
  const robloxMap = new Map();
  const pushRoblox = (raw, isRisingTag = false) => {
    const name = String(raw.name || "").trim();
    if (!isValidName(name)) return;
    const k = name.toLowerCase();
    const g = gameByKey.get(k);
    const st = g?.stats || {};
    const playing = st.playing ?? raw.players ?? null;
    if (playing != null && playing < 50) return; // 跳过死服
    if (st.visits != null && st.visits >= 1e8) return; // 跳过亿级访问的老牌常青巨头（如 Murder Mystery 2 / Work at a Pizza Place）
    const created = st.created || raw.srcCreated || "";
    const ageD = ageDaysOfDate(created, nowMs);
    if (ageD != null && ageD > 45) return; // 聚焦 45 天内新游窗口
    const serpDed = g?.serp?.dedicated ?? null;
    if (serpDed != null && serpDed >= 3) return;
    if (st.approval != null && st.approval < 60) return;

    const desc = String(st.desc || raw.desc || g?.desc || "").trim();
    const listStr = String(raw.list || g?.srcList || "");
    const isRising = isRisingTag || raw.kind === "rising" || /up[- ]?and[- ]?coming|rising|trending|new/i.test(listStr);
    const depth = evaluateGuideDepth({
      name,
      desc,
      genre: st.genre || "",
      genres: [st.genre, st.subgenre].filter(Boolean),
      words: g?.words || [],
      src: "roblox",
    });
    if (depth.isMatch3) return;
    const hasCodesWord = (g?.words || []).some((w) => /\bcodes?\b/i.test(String(w || "")));
    const cmpPeak = g?.cmp?.ratioPeak != null && !g?.cmp?.collision ? Number(g.cmp.ratioPeak) : null;

    const badge = isRising
      ? `🚀 ${/up[- ]?and[- ]?coming/i.test(listStr) ? "Up-and-Coming" : "Rising / 趋势新晋"}`
      : (ageD != null ? `🆕 上线 ${Math.max(1, Math.round(ageD))} 天` : "🎮 Roblox 新游");

    const pri =
      depth.score * 1.3 +
      (isRising ? 24 : 10) +
      (hasCodesWord ? 18 : 0) +
      (playing != null && playing > 0 ? Math.min(28, Math.round(Math.log10(playing) * 7)) : 0) +
      (serpDed === 0 ? 18 : serpDed === 1 ? 10 : 0) +
      (ageD != null && ageD <= 14 ? 14 : ageD != null && ageD <= 30 ? 8 : 0) +
      (cmpPeak != null && cmpPeak >= 0.08 ? 14 : 0);

    const prev = robloxMap.get(k);
    if (!prev || pri > prev._pri) {
      robloxMap.set(k, {
        name,
        channel: "roblox",
        badge,
        desc: desc.slice(0, 180) || (st.genre ? `分类：${st.genre}${st.subgenre ? " / " + st.subgenre : ""}` : ""),
        publishedAt: created || null,
        ageDays: ageD,
        depth,
        metrics: {
          playing,
          visits: st.visits ?? null,
          approval: st.approval ?? null,
          cmpPeak,
          serpDed,
          wordsCount: (g?.words || []).length,
          hasCodesWord,
        },
        links: triageLinks(name, "roblox", raw.url || g?.srcUrl || ""),
        _pri: pri,
      });
    }
  };
  for (const s of srcCandidates || []) if (s?.source === "roblox") pushRoblox(s, s.kind === "rising");
  for (const g of games || []) if (g?.src === "roblox") pushRoblox(g, false);
  const robloxPicks = Array.from(robloxMap.values())
    .sort((a, b) => b._pri - a._pri)
    .slice(0, perChannel)
    .map(({ _pri, ...rest }) => rest);

  const doc = {
    updated: nowIso,
    perChannel,
    channels: {
      itch: {
        title: "itch.io newest (Play in browser)",
        subtitle: "每天都有新游戏，盯的人最少，竞争也最少 · 过滤 Demo/消消乐，只留有机制/道具/Boss 深度的网页新作",
        browseUrl: "https://itch.io/games/newest/platform-web",
        items: itchPicks,
      },
      steam: {
        title: "Steam 新品 / 愿望单榜单",
        subtitle: "游戏质量高但盯的人多，拼手速 · 聚合 New & Trending 与愿望单前列，过滤纯休闲",
        browseUrl: "https://store.steampowered.com/search/?filter=popularnew&category1=998",
        items: steamPicks,
      },
      roblox: {
        title: "Roblox Discover (Rising / Up-and-Coming)",
        subtitle: "搜「兑换码(Codes)」与图鉴最密集地带 · 优先 Rising 新晋榜 + 低专站活水新游",
        browseUrl: "https://www.roblox.com/charts",
        items: robloxPicks,
      },
    },
    stats: {
      itch: itchPicks.length,
      steam: steamPicks.length,
      roblox: robloxPicks.length,
      total: itchPicks.length + steamPicks.length + robloxPicks.length,
    },
  };

  writeJson(dataPath(cfg, "daily-pool.json"), doc, true);
  return doc;
}

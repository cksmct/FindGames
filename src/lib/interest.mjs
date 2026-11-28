/**
 * Google Trends 兴趣曲线 / 相关查询层（新游戏雷达用）
 *
 * explore 只调一次，两个 widget 复用同一份 token，所以「曲线 + 相关查询」只比单取曲线多 1 个请求：
 *   1) GET /trends/api/explore                          → widgets(token)
 *   2) GET /trends/api/widgetdata/multiline?token=…      → 7 天逐小时(169 点)兴趣值
 *      GET /trends/api/widgetdata/relatedsearches?token=… → 上升 / 热门相关查询（就是可做页面的攻略词）
 */
import { log, retry, iso, sleep } from "./util.mjs";
import { UA, isTrendsRateLimited, recordTrends429, recordTrendsOk } from "./trends.mjs";

const BASE = "https://trends.google.com/trends/api";

function headers(session, referer) {
  const h = {
    "user-agent": UA,
    "accept-language": session.hl || "en-US",
    referer,
  };
  if (session.cookie) h.cookie = session.cookie;
  return h;
}

function stripPrefix(text) {
  return JSON.parse(text.replace(/^\)\]\}',?\s*/, ""));
}

const refererOf = (keyword, geo) =>
  `https://trends.google.com/trends/explore?q=${encodeURIComponent(keyword)}&geo=${geo}`;

/**
 * 获取 explore 页的 widgets（曲线与相关查询的 token 都在这里）。
 * @param {string} [compare] 对比基准词（`config.trendsCompare`）。给了就**在同一次请求里**加第二个
 *   `comparisonItem` —— Trends 会把两条线放在**同一 0~100 尺度**上归一化，于是"这个游戏比基准词强多少"
 *   变成可读数字（各卡自己归一化时，峰值恒为 100，卡片之间根本没法比大小）。
 *   ⚠️ 代价：加了基准词之后，小词的整数取值会被压得很低（实测见 README），形状会变糙 ——
 *   所以曲线上屏的那份 `series` 仍然用**不带基准词**的请求取，基准只用于算"相对强度"。
 */
export async function explore(session, terms, geo, timeframe = "now 7-d") {
  const list = (Array.isArray(terms) ? terms : [terms]).map((t) => String(t || "").trim()).filter(Boolean);
  // 同一次请求里的多个词**共享同一 0~100 尺度** —— 这是唯一能让曲线互相比较的办法。
  // Trends 上限 5 个词，且同一个词不能出现两次（自比会报错）→ 先按小写去重再截断。
  const uniq = [];
  for (const t of list) if (!uniq.some((x) => x.toLowerCase() === t.toLowerCase())) uniq.push(t);
  if (!uniq.length) throw new Error("explore 至少需要一个关键词");
  const req = {
    comparisonItem: uniq.slice(0, 5).map((keyword) => ({ keyword, geo, time: timeframe })),
    category: 0,
    property: "",
  };
  const url = `${BASE}/explore?hl=${session.hl || "en-US"}&tz=${session.tz || "-480"}&req=${encodeURIComponent(
    JSON.stringify(req)
  )}`;
  if (isTrendsRateLimited()) {
    throw new Error("429 限流（全局熔断保护中）");
  }
  if (session && session.noCookie) {
    throw new Error("429 限流（缺少 NID cookie，拒绝裸奔请求）");
  }
  const text = await retry(
    async () => {
      if (isTrendsRateLimited()) throw new Error("429 限流（全局熔断保护中）");
      const r = await fetch(url, { headers: headers(session, refererOf(uniq[0], geo)), signal: AbortSignal.timeout(18000) });
      if (r.status === 429) {
        recordTrends429(3);
        throw new Error("429 限流");
      }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      recordTrendsOk();
      return r.text();
    },
    { retries: 1, base: 2500, label: `explore/${uniq[0]}` }
  );
  return stripPrefix(text).widgets || [];
}

/** 取某个 widget 的数据（曲线或相关查询共用） */
async function fetchWidget(session, widget, path, keyword, geo, label) {
  if (isTrendsRateLimited()) {
    throw new Error("429 限流（全局熔断保护中）");
  }
  const url = `${BASE}/widgetdata/${path}?hl=${session.hl || "en-US"}&tz=${
    session.tz || "-480"
  }&req=${encodeURIComponent(JSON.stringify(widget.request))}&token=${widget.token}`;
  const text = await retry(
    async () => {
      if (isTrendsRateLimited()) throw new Error("429 限流（全局熔断保护中）");
      const r = await fetch(url, { headers: headers(session, refererOf(keyword, geo)), signal: AbortSignal.timeout(18000) });
      if (r.status === 429) {
        recordTrends429(3);
        throw new Error("429 限流");
      }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      recordTrendsOk();
      return r.text();
    },
    { retries: 1, base: 2500, label: `${label}/${keyword}` }
  );
  return stripPrefix(text);
}

/**
 * 一次拿到：7 天曲线 + 上升相关查询 + 热门相关查询
 * @returns {Promise<null|{series:number[], points:{t:string,v:number}[], peak:number, rising:string[], top:string[]}>}
 */
export async function fetchInterest(session, keyword, geo, opts = {}) {
  const { timeframe = "now 7-d", sampleEveryHours = 4, withRelated = true, compare = "" } = opts;
  const cmpWith = String(compare || "").trim().toLowerCase() === String(keyword).trim().toLowerCase() ? "" : String(compare || "").trim();
  const widgets = await explore(session, cmpWith ? [keyword, cmpWith] : keyword, geo, timeframe);

  const ts = widgets.find((w) => w.id === "TIMESERIES");
  if (!ts) return null;

  const tsData = await fetchWidget(session, ts, "multiline", keyword, geo, "multiline");
  const raw = tsData.default?.timelineData || [];
  // 带基准词时每点有 2 个值：[0]=本词 · [1]=基准词（**同一尺度**）
  const points = raw.map((p) => ({
    t: new Date(Number(p.time) * 1000).toISOString(),
    v: Number(p.value?.[0]) || 0,
    c: cmpWith && p.value && p.value.length > 1 ? Number(p.value[1]) || 0 : null,
  }));
  const step = Math.max(1, Math.round(sampleEveryHours));
  const sampled = points.filter((_, i) => i % step === 0);
  const series = sampled.map((p) => p.v);
  const cmpSeries = cmpWith ? sampled.map((p) => p.c) : null;

  let rising = [];
  let top = [];
  const rq = withRelated ? widgets.find((w) => w.id === "RELATED_QUERIES") : null;
  if (rq) {
    try {
      const d = await fetchWidget(session, rq, "relatedsearches", keyword, geo, "related");
      const lists = d.default?.rankedList || [];
      const pick = (ranked) => (ranked?.rankedKeyword || []).map((k) => k.query).filter(Boolean);
      top = pick(lists[0]);
      rising = pick(lists[1]);
    } catch (e) {
      log("dim", `related/${keyword} 跳过: ${e.message}`);
    }
  }

  return {
    series,
    points: sampled,
    peak: series.length ? Math.max(...series) : 0,
    rising,
    top,
    cmpSeries,                                        // 与 series **同尺度**的基准词曲线（没要基准时为 null）
    compareWith: cmpWith,
  };
}

/** 单独取相关查询（备用入口） */
export async function fetchRelatedQueries(session, keyword, geo, timeframe = "now 7-d") {
  const widgets = await explore(session, keyword, geo, timeframe);
  const rq = widgets.find((x) => x.id === "RELATED_QUERIES");
  if (!rq) return { top: [], rising: [] };
  try {
    const d = await fetchWidget(session, rq, "relatedsearches", keyword, geo, "related");
    const lists = d.default?.rankedList || [];
    const pick = (ranked) => (ranked?.rankedKeyword || []).map((k) => k.query).filter(Boolean);
    return { top: pick(lists[0]), rising: pick(lists[1]) };
  } catch (e) {
    log("dim", `related/${keyword} 跳过: ${e.message}`);
    return { top: [], rising: [] };
  }
}

/**
 * **同尺度批量对比**：一次请求里放最多 5 个词（Trends 上限），它们的曲线共享同一 0~100 尺度，
 * 于是既能算"这个词相对基准词多强"，也能算"同组几个游戏谁更强"。
 *
 * 成本：1 次 explore + 1 次 multiline（**不论比较几个词**）→ 按组算远比逐词算便宜（逐词是 2 次/词）。
 *
 * 🛑 只能拿它算**比值**，不能当显示曲线：加了基准词之后小词的整数取值会被压得很粗
 * （实测 `Slime Out Fish` 全程只有 3 个不同取值：0 / 1 / 73）→ 曲线形状会糊掉。
 * 所以曲线上屏的那份仍然用不带基准词的请求取（见 fetchInterest），基准只负责"可比性"。
 *
 * @param {string[]} terms 2~5 个词（约定最后一个放基准词，但函数不做强制）
 */
export async function fetchCompareGroup(session, terms, geo, opts = {}) {
  const { timeframe = "now 7-d", sampleEveryHours = 4 } = opts;
  const list = (terms || []).map((t) => String(t || "").trim()).filter(Boolean).slice(0, 5);
  if (list.length < 2) throw new Error("对比至少需要 2 个词");
  const widgets = await explore(session, list, geo, timeframe);
  const ts = widgets.find((w) => w.id === "TIMESERIES");
  if (!ts) throw new Error("没有 TIMESERIES widget");
  const label = "compare/" + list.join("|");
  const tsData = await fetchWidget(session, ts, "multiline", label, geo, label);
  const raw = tsData.default?.timelineData || [];
  if (!raw.length) throw new Error("曲线为空");
  // 每个时间点应当返回与请求**同数**的列；列数不符说明有的词没数据 → 直接算失败（不猜、不写缓存）
  const cols = (raw[0].value || []).length;
  if (cols !== list.length) throw new Error(`列数不符（要 ${list.length} 列，返回 ${cols} 列）`);
  const step = Math.max(1, Math.round(sampleEveryHours));
  const sampled = raw.filter((_, i) => i % step === 0);
  const seriesByTerm = {};
  list.forEach((t, k) => { seriesByTerm[t] = sampled.map((p) => Number((p.value || [])[k]) || 0); });
  // `hasData[k]` 是 Google 自己给的"这个词这个点有没有可报告的量"标记（实测每个点都有）。
  // 用途：区分两种 0 —— ① 有数据但低于取整下限 ② 整个窗口根本没有数据（实测 Fishing Inc 全 169 点都是 false）。
  const hasDataByTerm = {};
  list.forEach((t, k) => {
    const flags = sampled.map((p) => (p.hasData ? p.hasData[k] : undefined));
    hasDataByTerm[t] = flags.some((x) => x === true) ? true
      : flags.every((x) => x === undefined) ? null
        : false;
  });
  return { geo, timeframe, terms: list, seriesByTerm, hasDataByTerm };
}

const peakOf = (a) => (a && a.length ? Math.max(...a) : 0);
const avgOf = (a) => (a && a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

const GAME_TOKEN_RE = /\b(simulator|tycoon|rpg|mmorpg|online|remastered|remake|edition|chronicles|quest|craft|blox|survivors|tactics|defense|idle|protocol|deluxe|vr|playtest|prologue|chapter|wars|warfare|fantasy|dragon|dungeon|knight|knights|zombie|zombies|bizarre|mecha|cyber|pixel|rogue|roguelike|mahjong|solitaire|minesweeper|reversi|cribbage|belote|chess|manager|empire|empires|frontiers|odyssey|origins|legends|saga|tales|arknights|castlevania|subnautica|godzilla|warhammer|pokemon|digimon|persona|elden|souls|melvor|archeage|rell|vox|punk)\b/i;

export function hasStrongGameToken(name) {
  const s = String(name || "").trim();
  if (!s) return false;
  if (GAME_TOKEN_RE.test(s)) return true;
  if (/\b[A-Za-z]+\s+(\d{1,2}|II|III|IV|V|VI|VII|VIII|IX|X)\b/.test(s)) return true;
  if (s.includes(":") && s.split(/\s+/).length >= 3) return true;
  return false;
}

const GENERIC_COLLISION_NAME_RE = /^(in this world|of the world|2 player games?|two player games?|multiplayer games?|free games?|new games?|online games?|browser games?|resonance|acceptance|revenge|breach|incremental|victory|skiing|gnomes!?|hour\s*\d+|house\s*\d+|room\s*\d+|floor\s*\d+|day\s*\d+|level\s*\d+|light up christmas!?|merry christmas!?|halloween!?|last light|the long way|the king|my farm|fast anything|rust anything|mandy|reloc|xcl|run)$/i;

const GAME_WORD_ANCHOR_RE = /\b(codes?|wiki|guide|tier\s*list|roblox|steam|gameplay|script|trello|discord|obby|badges?|walkthrough|playtest)\b/i;

export function isGenericCollisionName(name) {
  const s = String(name || "").replace(/[^\w\s!?'-]+/g, " ").replace(/\s+/g, " ").trim();
  if (!s) return false;
  if (GENERIC_COLLISION_NAME_RE.test(s)) return true;
  const words = s.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 1 && words[0].length <= 10 && !/\d/.test(words[0]) && !hasStrongGameToken(s)) {
    // 单个常见全小写/普通词（无数字、无专有游戏词根）极易发生跨领域词义碰撞
    if (/^(skiing|skating|surfing|fishing|hunting|cooking|baking|driving|parking|flying|running|jumping|climbing|boxing|wrestling|golf|tennis|soccer|football|baseball|basketball|bowling|archery|chess|checkers|poker|bingo|tag|hide|seek|escape|survive|growth|decay|echo|pulse|shift|drift|spark|bloom|shade|grace|faith|truth|peace|chaos|order|power|glory|honor|pride|wrath|greed|sloth|envy|lust|trust|doubt|grief|mercy|focus|logic|habit|orbit|prism|realm|vault|haven|oasis|abyss|nexus|apex|zenith|nadir|mirage|cipher|enigma|paradox|zen)$/i.test(words[0])) {
      return true;
    }
  }
  return false;
}

export function buildCompareQuery(name, kind = "game", item = null) {
  const raw = String(name || "").replace(/[+\[\]"]+/g, " ").replace(/\s+/g, " ").trim();
  if (!raw) return "";
  if (kind === "game") {
    const src = String((item && (item.src || item.primarySource)) || "").toLowerCase();
    const words = raw.split(/\s+/).filter(Boolean);
    if (/\.io$/i.test(raw)) return raw;
    if (hasStrongGameToken(raw) || /\b(game|roblox|steam|itch|poki)\b/i.test(raw)) return raw;
    if (isGenericCollisionName(raw)) {
      return src === "roblox" ? `${raw} roblox` : `${raw} video game`;
    }
    // 仅对单词标题或极短2词泛称追加消歧后缀；独特多词游戏名直接裸搜，避免拼 " game" 砍掉 80%+ 真实搜索量
    if (words.length === 1) {
      return src === "roblox" ? `${raw} roblox` : `${raw} game`;
    }
    if (src === "roblox" && words.length === 2 && raw.length <= 10) {
      return `${raw} roblox`;
    }
    return raw;
  }
  if (kind === "ai") {
    if (/\b(ai|gpt|llm|mcp|agent|cli|sdk|chat|bot|model|diffusion|voice|ocr|tts|rag)\b/i.test(raw)) return raw;
    if (raw.split(/\s+/).length === 1 && raw.length <= 10) return raw + " ai";
    return raw;
  }
  return raw;
}

export function analyzeCompareCurve(cmp, item = null) {
  if (!cmp || !Array.isArray(cmp.series) || !cmp.series.length) {
    return { status: "unmeasured", collision: null, reason: "" };
  }
  const s = cmp.series;
  const max = peakOf(s);
  if (max <= 0) {
    return {
      status: (cmp.termHasData === false || cmp.hasData === false) ? "no_data" : "rounded_zero",
      collision: null,
      reason: "",
    };
  }
  const min = Math.min(...s);
  const avg = avgOf(s);
  const nz = s.filter((v) => v > 0).length;
  const minMax = min / max;
  const avgMax = avg / max;
  const nzRatio = nz / s.length;
  const name = String(cmp.name || (item && (item.name || item.term)) || "");
  const queryUsed = String(cmp.queryUsed || cmp.query || "");
  const alreadyDisambiguated = /\b(game|ai|roblox|steam|video game)\b/i.test(queryUsed) && queryUsed.toLowerCase() !== name.toLowerCase();
  const strongToken = hasStrongGameToken(name);
  const isSingleShortWord = !/\s/.test(name.replace(/[^a-zA-Z0-9\s]/g, '').trim());
  const genericCollisionTitle = isGenericCollisionName(name);
  const members = Math.max(
    (item && item.community && item.community.discordMembers) || 0,
    (item && item.community && item.community.groupMembers) || 0
  );
  const playing = (item && item.stats && item.stats.playing) || (item && item.players) || 0;
  const visits = (item && item.stats && item.stats.visits) || 0;
  const hasHugeLiveTraffic = playing >= 2500 || visits >= 5e7 || members >= 50000;

  // 1. 强泛词/日常短语碰撞拦截（如 Skiing / HOUR 12 / Of The World / 2 Player Games / acceptance / revenge）
  if (genericCollisionTitle && !hasHugeLiveTraffic) {
    const strictDisamb = /\b(roblox|video game)\b/i.test(queryUsed) && !/\broblox\b/i.test(name);
    if (!strictDisamb || nzRatio >= 0.65) {
      return { status: "generic_collision", collision: "generic", reason: "泛词/日常短语撞名（非游戏专有搜索热度）" };
    }
  }
  // 2. 若条目自带相关词 words，但无一条含游戏锚点词（例如全是 kim jong un skiing / 圣诞发箍实物词），判定语义跑偏碰撞
  const itemWords = item && Array.isArray(item.words) ? item.words : [];
  if (itemWords.length >= 2 && !strongToken && !hasHugeLiveTraffic) {
    const gameAnchored = itemWords.filter((w) => GAME_WORD_ANCHOR_RE.test(String(w || "")));
    if (gameAnchored.length === 0) {
      return { status: "generic_collision", collision: "generic", reason: "相关搜索词无游戏意图（同名跨领域词义污染）" };
    }
  }
  if (/[+\[\]]/.test(name) && !alreadyDisambiguated && nzRatio >= 0.4) {
    return { status: "generic_collision", collision: "generic", reason: "标题含特殊符号(+/[])触发宽泛匹配" };
  }
  if (minMax >= 0.12 && nzRatio >= 0.80 && (!strongToken || isSingleShortWord) && !hasHugeLiveTraffic) {
    return { status: "generic_collision", collision: "generic", reason: "7天无零值高底噪(日常大词撞名)" };
  }
  if (nzRatio >= 0.50 && (avgMax >= 0.24 || (cmp.ratioPeak || 0) >= 0.5) && !strongToken && (!alreadyDisambiguated || (isSingleShortWord && nzRatio >= 0.70) || genericCollisionTitle) && !hasHugeLiveTraffic) {
    return { status: "generic_collision", collision: "generic", reason: "全周持续高频但无专有游戏词根(日常词组撞名)" };
  }
  if (nz <= 2 && s.length >= 20) {
    return { status: "single_spike", collision: "single_spike", reason: "仅1~2个采样点非零(孤立小时毛刺，均值近0)" };
  }
  return { status: "real", collision: null, reason: "", minMax, avgMax, nz, len: s.length, nzRatio };
}

/**
 * 严格持续需求判定（对齐 Google Trends 网页版右侧 Average interest，彻底过滤单小时毛刺）
 * @param {object|null} cmp
 * @param {{minRatioAvg?:number, minNonZeroRatio?:number, minNonZeroPoints?:number}} [opts]
 */
export function evaluateSustainedDemand(cmp, opts = {}) {
  const {
    minRatioAvg = 0.08,
    minRatioPeak = 0.08,
    minPeakAvg = 0.02,
    minNonZeroRatio = 0.20,
    minNonZeroPoints = 6,
    minPeakPoints = 3,
  } = opts;
  if (!cmp || !Array.isArray(cmp.series) || !cmp.series.length) {
    return { ok: false, ratioAvg: null, ratioPeak: null, nonZeroPoints: 0, totalPoints: 0, nonZeroRatio: 0, isSpikeNoise: false };
  }
  const s = cmp.series;
  const b = Array.isArray(cmp.baseSeries) ? cmp.baseSeries : [];
  const totalPoints = s.length;
  const nonZeroPoints = s.filter((v) => Number(v) > 0).length;
  const nonZeroRatio = totalPoints > 0 ? nonZeroPoints / totalPoints : 0;
  const avgTerm = avgOf(s);
  const avgBase = b.length ? avgOf(b) : 0;
  const ratioAvg = cmp.ratioAvg != null && Number.isFinite(Number(cmp.ratioAvg))
    ? Number(cmp.ratioAvg)
    : (avgBase > 0 ? Number((avgTerm / avgBase).toFixed(3)) : null);
  const ratioPeak = cmp.ratioPeak != null && Number.isFinite(Number(cmp.ratioPeak))
    ? Number(cmp.ratioPeak)
    : null;
  const hasCollision = Boolean(cmp.collision);
  const avgOk = ratioAvg != null
    && ratioAvg >= minRatioAvg
    && nonZeroRatio >= minNonZeroRatio
    && nonZeroPoints >= Math.min(minNonZeroPoints, Math.ceil(totalPoints * minNonZeroRatio));
  const peakOk = ratioPeak != null
    && ratioPeak >= minRatioPeak
    && nonZeroPoints >= minPeakPoints
    && ((ratioAvg != null && ratioAvg >= minPeakAvg) || nonZeroRatio >= 0.15);
  const ok = !hasCollision && (avgOk || peakOk);
  const isSpikeNoise = !ok && !hasCollision && Number(cmp.ratioPeak || 0) >= 0.1;
  return {
    ok,
    ratioAvg,
    ratioPeak,
    nonZeroPoints,
    totalPoints,
    nonZeroRatio: Number(nonZeroRatio.toFixed(3)),
    isSpikeNoise,
  };
}

/**
 * **小基准刻度**（2026-09-25 新增）：候选 + 小量级参照词放进**同一次** Trends 请求，
 * 回答「这个小游戏到底有没有可行情」—— 与 GPTs 共测**并行**的「绝对需求地板」（参照 gimkit / blooket）。
 *
 * 判读（🛑 与「未测」严格分开）：
 *   · 参照词在本组尺度有数据、候选峰值 **< 参照峰值** → `g.baseline.floor = true`
 *     → 前端判「需求低于最小参照」—— 连最小可行情都够不到，几乎确定没法做（用户口径）。
 *   · 候选峰值 ≥ 参照峰值 → 有量（大小看 ratio），不设硬结论。
 *   · 参照词本身无数据 → 本组**作废**（不写缓存，保持未测）—— 绝不编比值（负缓存禁令）。
 *
 * 只测「没有平台需求口径」的条目（itch / poki / crazygames / 热搜候选）——
 * 有 visits / ratings / reviews 的走「绝对需求地板」（那更准），不在这里重复花配额。
 *
 * ⚠️ 参照词（`games.baseline.refs`，默认 gimkit / blooket）是**启动假设**：
 *    两个教育游戏品牌，量级远小于 GPTs、又确有"养得起攻略站"的持续需求。
 *    跑两周后必须按成功/失败样本重标定（见 README 校准流程），别把默认值当真理。
 *
 * 有界：每轮 `maxPerRun`（默认 8）· 按来源公平抽样（pickFairShare）· 成功缓存 `ttlDays`（默认 7）·
 *       连续 `rateLimitStop`（默认 2）组限流即本轮收工。
 */
export async function enrichBaseline(items, session, cfg) {
  const g = (cfg && cfg.games) || {};
  const c = Object.assign(
    { enabled: true, maxPerRun: 8, ttlDays: 7, gapMs: 2500, rateLimitStop: 2, refs: ["gimkit", "blooket"] },
    g.baseline || {}
  );
  const out = { groups: 0, ok: 0, floor: 0, failed: 0, cached: 0, skipped: 0, eligible: 0, limited: 0 };
  if (!c.enabled || !session) return out;
  const refs = (Array.isArray(c.refs) ? c.refs : []).map((x) => String(x || "").trim()).filter(Boolean).slice(0, 2);
  if (!refs.length) return out;

  const now = Date.now();
  const ttl = (c.ttlDays || 7) * 86400000;
  const geoDefault = (g.geos || ["US"])[0];

  const todo = [];
  for (const it of items || []) {
    if (!it || !it.name) continue;
    // 有平台需求口径的条目走「绝对需求地板」（更准），不在这里花配额
    if (it.stats && (it.stats.visits != null || it.stats.platform === "steam" ||
        it.stats.platform === "ios" || it.stats.platform === "android")) continue;
    if (it.baseline && it.baseline.at && now - new Date(it.baseline.at).getTime() < ttl) { out.cached++; continue; }
    todo.push(it);
  }
  todo.sort((a, b) => (b.score || 0) - (a.score || 0));
  const picked = pickFairShare(todo, c.maxPerRun || 8);
  out.eligible = todo.length + out.cached;
  out.skipped = todo.length - picked.length;

  const slot = Math.max(1, 5 - refs.length);            // Trends 上限 5 词：候选 + 参照
  for (let i = 0; i < picked.length; i += slot) {
    const group = picked.slice(i, i + slot);
    const names = group.map((x) => String(x.name).trim());
    const geo = group[0].chart_geo || geoDefault;
    out.groups++;
    try {
      const d = await fetchCompareGroup(session, names.concat(refs), geo, {
        timeframe: g.timeframe || "now 7-d",
        sampleEveryHours: g.sampleEveryHours || 4,
      });
      const measurable = (term) => {
        const peak = peakOf(d.seriesByTerm[term] || []);
        const has = d.hasDataByTerm ? d.hasDataByTerm[term] : undefined;
        return (peak > 0 || has === true) ? peak : null;
      };
      const refPeaks = refs.map(measurable);
      const floorPeak = Math.min(...refPeaks.filter((v) => v != null));
      if (floorPeak == null || !isFinite(floorPeak)) {
        // 参照词全部无数据 → 本组作废（不写缓存，保持未测）
        out.failed += group.length;
        log("dim", `    小基准（${geo}）：参照词 ${refs.join("/")} 在本组尺度无数据 → 本组作废（不写缓存，保持未测）`);
      } else {
        const parts = [];
        for (const it of group) {
          const term = String(it.name).trim();
          const termPeak = peakOf(d.seriesByTerm[term] || []);
          const termHas = d.hasDataByTerm ? d.hasDataByTerm[term] : undefined;
          const measurableTerm = termPeak > 0 || termHas === true;
          const below = !measurableTerm || termPeak < floorPeak;
          it.baseline = {
            at: iso(), geo, refs, refPeaks, floorPeak, termPeak,
            termHasData: termHas ?? null,
            ratio: measurableTerm ? Number((termPeak / floorPeak).toFixed(3)) : null,
            floor: below,
          };
          if (below) out.floor++; else out.ok++;
          parts.push((measurableTerm ? termPeak + "/" + floorPeak : "无数据") + " " + term);
        }
        log("dim", `    小基准（${geo}·参照 ${refs.join("/")} 峰值 ${floorPeak}）：${parts.join(" · ")}`);
        out.limited = 0;
      }
    } catch (e) {
      out.failed += group.length;
      const limited = /429/.test(String(e.message));
      if (limited) out.limited++;
      log("warn", `    小基准取数失败（${names.join(" / ")}）：${e.message} —— 不写缓存，保持「未测」`);
      if (limited && out.limited >= (c.rateLimitStop || 2)) {
        log("warn", `    小基准连续 ${out.limited} 组限流 → 本轮提前结束（剩余留给下一轮）`);
        break;
      }
    }
    await sleep(c.gapMs || 2500);
  }
  return out;
}

/**
 * 按来源**公平抽样**（`enrichCompare` / `enrichCurveRefresh` 共用）。
 *
 * 🛑 为什么不能只按分数排序取前 N：实测"纯分数排序"会把 Roblox 饿死 ——
 *    它有 119 条曲线、只被抽到 5 条（4.2%），而同期的 itch/poki 都在 28%+，
 *    因为 Roblox 条目分数普遍偏低、数量却最多。和 `queue.mjs` 的 fairShare 同一个道理：
 *    想让"每个来源都被轮到"，就得让来源轮着来。
 */
function pickFairShare(sorted, max) {
  const bySrc = new Map();
  for (const g of sorted) {
    const k = g.src || "(heat)";
    if (!bySrc.has(k)) bySrc.set(k, []);
    bySrc.get(k).push(g);
  }
  const cursors = new Map(Array.from(bySrc.keys()).map((k) => [k, 0]));
  const out = [];
  while (out.length < max) {
    let advanced = false;
    for (const k of bySrc.keys()) {
      if (out.length >= max) break;
      const arr = bySrc.get(k), i = cursors.get(k);
      if (i >= arr.length) continue;
      cursors.set(k, i + 1);
      out.push(arr[i]);
      advanced = true;
    }
    if (!advanced) break;                                  // 所有来源都取完了
  }
  return out;
}

/**
 * 给雷达条目加"相对基准词的强度"（写入 `g.cmp`）—— 页面上一眼可比的那一行就是它。
 * 🔁 2026-09-27 复启（待校准）：2026-09-24 曾停用，实测 2/3 命中 0，0 里混着"已经凉了"与"被整数刻度取整"两类，
 * 当否决用会大面积错杀。原因与重启要点见 `web/app.js` 顶部的回退记录与 README。
 *
 * 为什么必须有：每张卡的迷你曲线是**按自己峰值归一化**的（`sparkSvg` 用自己的 min/max），
 * 峰值恒为 100 → **卡片高度互相不可比**（小词的平线会被拉得和大词一样高）。
 * 要"一目了然"地比大小，就必须有一条共同尺度，而这只能由 Trends 在同一次请求里给出。
 *
 * 有界：每轮最多 `maxPerRun` 个（默认 8），按 `batch`（默认 4）分组 + 基准词 = 最多 5 个一组；
 * 成功后挂在条目上（`g.cmp.at`），`ttlDays` 内不重测 —— 不另开缓存文件。
 * 失败（429 / 列数不符 / 无曲线）一律**不写** `g.cmp`，页面显示「未测」，绝不编一个比值。
 */
export async function enrichCompare(items, session, cfg) {
  const g = (cfg && cfg.games) || {};
  const c = Object.assign(
    { enabled: true, batch: 4, maxPerRun: 40, ttlDays: 7, gapMs: 2500, rateLimitStop: 2 },
    g.compareYardstick || {}
  );
  // `measured` / `eligible` 是给日志和页面看"覆盖率"的：可测 = 有曲线且有量、又不是基准词自己
  const out = { batches: 0, ok: 0, failed: 0, cached: 0, skipped: 0, limited: 0, measured: 0, eligible: 0 };
  // 基准词**只有一处事实源**：`config.trendsCompare`（页面上「查看趋势（vs XXX）」用的也是它）。
  // compareYardstick.baseline 只在需要临时换个基准时才写。
  const base = String(c.baseline || (cfg && cfg.trendsCompare) || "").trim();
  if (!c.enabled || !session || !base) {
    // 🆕 2026-09-29：**静默返回**正是「共测一直不出值」最难查的地方（页面只会一直显示「未测」✗）。
    //   如实报出缺哪一项。实测更正（2026-09-29）：机制本身正常（本地真会话 4/4 成功写出 cmp），
    //   线上**也在跑** —— `origin/radar-data` 里 269/3000 条已有 cmp（合格池 1387 → 覆盖 19%），
    //   页面显示「未测」只是**还没轮到它**（每轮上限 40 条、按分数优先、TTL 7 天）。
    //   保留这段日志是为了将来真出现「一直未测」时能一眼看出缺哪一项（会话 / 开关 / 基准词）。
    log("dim", `    共测跳过（vs ${base || "基准词"} 未执行）：` +
      (!c.enabled ? " compareYardstick.enabled=false" : "") +
      (!session ? " **没有 Trends 会话**" : "") +
      (!base ? " 没配 config.trendsCompare" : ""));
    return out;
  }

  const now = Date.now();
  const ttl = (c.ttlDays || 7) * 86400000;
  const geoDefault = (g.geos || ["US"])[0];

  const todo = [];
  for (const it of items || []) {
    if (!it || !it.name) continue;
    const isWebPriority = it.src === "poki" || it.src === "crazygames" || (it.src === "itch" && /popular|top-rated|hot/i.test(String(it.srcList || "")));
    if (!isWebPriority) {
      if ((it.series || []).length < 2) continue;                     // 没曲线 → 比不了，也不该为它花请求
      if (!(it.series || []).some((v) => Number(v) > 0)) continue;
    }
    const name = String(it.name).trim();
    if (name.toLowerCase() === base.toLowerCase()) continue;          // 自比无意义
    if (it.cmp && it.cmp.at && now - new Date(it.cmp.at).getTime() < ttl) { out.cached++; continue; }
    todo.push(it);
  }
  // 优先测有 SERP 竞争空位（建站推荐候选）的条目，再按分数降序
  todo.sort((a, b) => {
    const sa = a.serp && a.serp.open >= 3 ? 1 : 0;
    const sb = b.serp && b.serp.open >= 3 ? 1 : 0;
    if (sb !== sa) return sb - sa;
    return (b.score || 0) - (a.score || 0);
  });
  const pickedRaw = pickFairShare(todo, c.maxPerRun || 40);
  // 专有游戏词根与泛词分开分批，防止一个撞名大词把同组其它正常新游压扁为 0
  const picked = pickedRaw.filter((x) => hasStrongGameToken(x.name))
    .concat(pickedRaw.filter((x) => !hasStrongGameToken(x.name)));
  out.skipped = todo.length - picked.length;
  out.eligible = todo.length + out.cached;

  const size = Math.max(1, Math.min(4, c.batch || 4));                // 4 个候选 + 基准 = 5（Trends 上限）
  for (let i = 0; i < picked.length; i += size) {
    const group = picked.slice(i, i + size);
    const queries = group.map((x) => buildCompareQuery(x.name, "game", x));
    const geo = group[0].chart_geo || geoDefault;
    out.batches++;
    try {
      const d = await fetchCompareGroup(session, queries.concat(base), geo, {
        timeframe: "today 1-m",
        sampleEveryHours: 1,
      });
      const baseSeries = d.seriesByTerm[base] || [];
      const basePeak = peakOf(baseSeries);
      const baseAvg = avgOf(baseSeries);
      const groupPeak = Math.max(basePeak, ...queries.map((q) => peakOf(d.seriesByTerm[q] || [])));
      const parts = [];
      for (let idx = 0; idx < group.length; idx++) {
        const it = group[idx];
        const qUsed = queries[idx];
        const s = d.seriesByTerm[qUsed] || [];
        const termPeak = peakOf(s);
        const termAvg = avgOf(s);
        const ratioPeak = basePeak > 0 ? Number((termPeak / basePeak).toFixed(3)) : null;
        const ratioAvg = baseAvg > 0 ? Number((termAvg / baseAvg).toFixed(3)) : null;
        const rec = {
          name: String(it.name).trim(),
          queryUsed: qUsed,
          at: iso(), with: base, geo, refScale: 0.1,
          termPeak, basePeak, groupPeak, points: s.length,
          ratioPeak,
          ratioAvg,
          ratioVsRef: ratioPeak == null ? null : Number((ratioPeak / 0.1).toFixed(2)),
          termHasData: d.hasDataByTerm[qUsed] ?? null,
          note: basePeak > 0 ? "" : "基准词在本组尺度上取整为 0（量级差太大）→ 比值不可测",
          series: s, baseSeries,
        };
        const col = analyzeCompareCurve(rec, it);
        rec.collision = col.collision;
        rec.collisionReason = col.reason || "";
        it.cmp = rec;
        if (termPeak > 0 && (!it.series || it.series.length < 2)) {
          it.series = s;
          it.hype = hypeRatio(s);
        }
        out.ok++;
        parts.push((it.cmp.ratioPeak == null ? "不可测" : it.cmp.ratioPeak + "×") + " " + it.name);
      }
      log("dim", `    vs ${base}（${geo}）：${parts.join(" · ")}`);
      out.limited = 0;                                      // 成功即清零"连续限流"计数
    } catch (e) {
      out.failed += group.length;
      const limited = /429/.test(String(e.message));
      if (limited) out.limited++;
      log("warn", `    vs ${base} 取数失败（${queries.join(" / ")}）：${e.message} —— 不写缓存，保持「未测」`);
      // 🛑 连续限流就本轮提前收工（和曲线循环同一策略）：继续打只是浪费配额，还会把自己打进更长的封禁。
      //    剩下的候选留在下一轮 —— 覆盖率是靠"每轮都补一点"慢慢铺满的，不是靠一轮硬刚。
      if (limited && out.limited >= (c.rateLimitStop || 2)) {
        log("warn", `    vs ${base} 连续 ${out.limited} 组限流 → 本轮提前结束（剩余 ${picked.length - i - group.length} 个留给下一轮）`);
        break;
      }
    }
    await sleep(c.gapMs || 2500);
  }
  out.measured = out.cached + out.ok;
  return out;
}

/**
 * **曲线保鲜**（2026-09-24 新增）：重取"有曲线"条目的曲线，让卡片别再挂着过期快照。
 *
 * 为什么需要：卡片的曲线是**发现那一刻的快照**（`chart_at`），之后从不更新 ——
 * 于是一个 5 天前爆过、现在已经没人搜的游戏，卡片上还挂着那条漂亮曲线。
 * 更糟的是它会**顶着一个高分留在推荐页**（分数用的是旧曲线推出来的动能）。
 *
 * 判定"转凉"的口径（**必须与"取数失败"严格分开**）：
 *   · 请求成功、但曲线为空 / 全为 0  → `coolStreak++`；连续 `coolStreak` 次（默认 2）→ 标 `cooled: true`
 *   · 请求成功且有量             → 覆盖 `series / points / peak / hype / chart_at`，并清零 `coolStreak`、
 *                                  若原先标了 `cooled` 就**撤掉**（复活）
 *   · 请求失败（429 / 结构异常）  → **什么都不改**（保持原曲线、不累加 `coolStreak`）——
 *                                  限流不等于"这游戏凉了"，这是本项目一贯的负缓存禁令
 * 有界：每轮最多 `maxPerRun`（默认 10）、间隔 `gapMs`、连续 `rateLimitStop` 次限流即本轮收工；
 *       只取曲线（`withRelated: false`）→ 每条 2 次请求。
 *
 * 📌 待验证的改进（今天配额已被打满，没法测）：同一次请求里放**同一个词的 7 天 + 28 天两个窗口**
 *    （`comparisonItem` 里同一 keyword 不同 time），若可行则一次拿到"新鲜曲线 + 真实衰减"，
 *    比现在只看"有没有量"更灵敏。验证脚本思路：看 multiline 是否返回 2 列。
 */
export async function enrichCurveRefresh(items, session, cfg) {
  const g = (cfg && cfg.games) || {};
  const c = Object.assign(
    { enabled: true, hours: 48, maxPerRun: 10, gapMs: 2500, rateLimitStop: 2, coolStreak: 2 },
    g.curveRefresh || {}
  );
  const out = { tested: 0, ok: 0, failed: 0, limited: 0, cooled: 0, skipped: 0, eligible: 0 };
  if (!c.enabled || !session) return out;

  const now = Date.now();
  const maxAge = (c.hours || 48) * 3600000;
  const geoDefault = (g.geos || ["US"])[0];

  const todo = [];
  for (const it of items || []) {
    if (!it || !it.name) continue;
    if ((it.series || []).length < 2) continue;                       // 没曲线 → 不归这条通道管
    const at = it.chart_at || it.first;
    if (at && now - new Date(at).getTime() < maxAge) continue;        // 快照还新鲜
    todo.push(it);
  }
  // 最旧的快照优先（它们最可能是"过期的漂亮曲线"）；同级按分数
  todo.sort((a, b) => new Date(a.chart_at || a.first) - new Date(b.chart_at || b.first)
    || (b.score || 0) - (a.score || 0));
  const picked = pickFairShare(todo, c.maxPerRun || 10);
  out.eligible = todo.length;
  out.skipped = todo.length - picked.length;

  for (const it of picked) {
    out.tested++;
    try {
      const d = await fetchInterest(session, it.name, it.chart_geo || geoDefault, {
        timeframe: g.timeframe || "now 7-d",
        sampleEveryHours: g.sampleEveryHours || 4,
        withRelated: false,                                            // 只保鲜曲线，不重取相关词（省一半请求）
      });
      const series = (d && d.series) || [];
      const alive = series.length >= 2 && series.some((v) => Number(v) > 0);
      if (!alive) {
        it.coolStreak = (it.coolStreak || 0) + 1;
        it.cooled_at = iso();
        it.cool_geo = it.chart_geo || geoDefault;
        if (it.coolStreak >= (c.coolStreak || 2)) it.cooled = true;
        out.cooled++;
        log("dim", `    ❄️ ${it.name}：重取无数据（连续 ${it.coolStreak} 次）${it.cooled ? " → 标记「已转凉」" : "（还差 1 次）"}`);
      } else {
        it.series = series;
        if (d.points && d.points.length) it.points = d.points;
        it.peak = d.peak;
        it.hype = hypeRatio(series);                                   // 动能随新曲线更新。
        // 🛑 注意：`score` **不**随保鲜重算 —— 它的 vol/growth/weight 输入是发现时刻的快照，
        //    条目上没有存，硬算会失真。score 语义 = 「发现那一刻的验证优先级」（前端排序标签同此口径）。
        it.chart_at = iso();
        it.chart_geo = it.chart_geo || geoDefault;
        it.coolStreak = 0;
        if (it.cooled) { delete it.cooled; delete it.cooled_at; }       // 有量就复活：撤掉标记
        out.ok++;
      }
    } catch (e) {
      out.failed++;
      const limited = /429|限流/.test(String(e.message));
      if (limited) out.limited++;
      log("warn", `    ❄️ ${it.name} 曲线保鲜失败（**保持原样，不算转凉**）：${e.message}`);
      if (limited && out.limited >= (c.rateLimitStop || 2)) {
        log("warn", `    连续 ${out.limited} 次限流 → 本轮保鲜提前结束（剩余留给下一轮）`);
        break;
      }
    }
    await sleep(c.gapMs || 2500);
  }
  return out;
}

/** 判断曲线是否为"新近起飞"：后半段均值显著高于前半段 */
export function hypeRatio(series) {
  if (!series || series.length < 8) return 0;
  const mid = Math.floor(series.length / 2);
  const first = series.slice(0, mid);
  const last = series.slice(mid);
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const f = avg(first);
  const l = avg(last);
  if (f <= 0.5 && l > 0) return 99; // 从零起步 = 全新
  return f > 0 ? Number((l / f).toFixed(2)) : 0;
}

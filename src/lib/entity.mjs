/**
 * Google Trends 知识图谱（Knowledge Graph）实体核验（移植自 new-term-radar/radar/sidelights.py）
 *
 * ── 为什么需要它（零成本、无需任何 API Key）──────────────────────
 *   `detect.mjs` 的正则能拦常见球赛/彩票词，但拦不住层出不穷的【真人名 / 演员 / 球星 / 剧集 / 地方彩票】。
 *   而 Google 自己的自动补全接口 `trends.google.com/trends/api/autocomplete/<词>` 是完全免费公开的，
 *   且直接返回 Google 知识图谱给这个词打上的官方实体类型（`type` 字段），例如：
 *     · 真游戏：`Video game` / `Online game` / `Mobile game` / `Game series`
 *     · 非游戏：`Football player` / `Actor` / `Television series` / `Lottery` / `Sports team` / `Film`
 *
 * ── 三条护栏 ──────────────────────────────────────────────────
 *   ① 持久化缓存（`data/.entity-cache.json`，默认 30 天）—— 同一个词不重复请求
 *   ② 网络失败/超时返回 `{ status: "unknown" }`，**绝不误杀**候选（负缓存禁令）
 *   ③ 只有当同名实体明确属于非游戏类别、且没有任何同名游戏实体时，才判为否决（`veto: true`）
 */
import { readJson, writeJson, dataPath, iso, sleep, log } from "./util.mjs";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const GAME_ENTITY_RE =
  /\b(video game|online game|mobile game|computer game|browser game|console game|game series|video game series|roguelike|mmorpg|role-playing game|action game|simulation game|strategy game|puzzle game|fighting game|racing game|shooter game|platform game|survival game|horror game|indie game|roblox)\b/i;

const NON_GAME_ENTITY_RE =
  /\b(football player|soccer player|basketball player|baseball player|american football|cricketer|tennis player|chess player|athlete|boxer|wrestler|martial artist|golfer|racing driver|cyclist|swimmer|small forward|power forward|point guard|shooting guard|quarterback|running back|wide receiver|tight end|linebacker|cornerback|pitcher|catcher|infielder|outfielder|midfielder|striker|goalkeeper|defender|winger|head coach|jockey|horse trainer|racehorse|thoroughbred|horse race|actor|actress|film director|screenwriter|producer|politician|president|prime minister|monarch|royalty|singer|musician|musical artist|rapper|composer|band|musical group|author|writer|poet|journalist|youtuber|internet personality|model|businessperson|entrepreneur|scientist|philosopher|person|video game developer|video game publisher|video game designer|fictional character|football club|soccer club|sports team|basketball team|baseball team|hockey team|national .* team|sports league|tournament|championship|athletic|television series|tv series|television show|television program|miniseries|soap opera|reality television|film|movie|short film|documentary|anime|manga|comic|book|novel|magazine|newspaper|song|single|album|ep|soundtrack|lottery|gambling|casino|bookmaker|company|corporation|bank|airline|retailer|restaurant|telecommunications|mobile virtual network|Automotive|car model|automobile|motorcycle|smartphone|operating system|programming language|political party|government agency|university|college|school|hospital|city|town|village|country|state|province|island|mountain|river|hurricane|typhoon|cyclone|disease|syndrome|medication|drug|chemical|star|constellation|exoplanet)\b/i;

const plain = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9\u00c0-\u024f]+/g, "");

/**
 * 查询单个词的 Google Trends 知识图谱实体类型
 * @param {string} name
 * @param {number} [timeoutMs=10000]
 * @returns {Promise<{status:"game"|"non_game"|"topic"|"none"|"error", type:string, title:string, veto:boolean}>}
 */
export async function fetchEntity(name, timeoutMs = 10000) {
  const url = `https://trends.google.com/trends/api/autocomplete/${encodeURIComponent(name)}?hl=en-US&tz=0`;
  try {
    const res = await fetch(url, {
      headers: { "user-agent": UA, accept: "application/json, text/plain, */*" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { status: "error", type: "", title: "", veto: false };
    const raw = await res.text();
    const idx = raw.indexOf("{");
    if (idx < 0) return { status: "none", type: "", title: "", veto: false };
    const parsed = JSON.parse(raw.slice(idx));
    const topics = parsed?.default?.topics || [];
    const target = plain(name);
    if (!target) return { status: "none", type: "", title: "", veto: false };

    const exact = topics.filter((t) => plain(t?.title) === target);
    if (!exact.length) return { status: "none", type: "", title: "", veto: false };

    // 1. 优先找明确是游戏的同名实体（例如既有同名电影又有同名游戏时，不误杀游戏）
    const gameHit = exact.find((t) => GAME_ENTITY_RE.test(String(t?.type || "")));
    if (gameHit) {
      return { status: "game", type: String(gameHit.type || ""), title: String(gameHit.title || name), veto: false };
    }

    // 2. 找明确是非游戏的实体（人名 / 球星 / 球队 / 影视 / 彩票 / 政客 / 歌手等）
    const nonGameHit = exact.find((t) => NON_GAME_ENTITY_RE.test(String(t?.type || "")));
    if (nonGameHit) {
      return { status: "non_game", type: String(nonGameHit.type || ""), title: String(nonGameHit.title || name), veto: true };
    }

    // 3. 其它（如 "Topic" 等未细分类型）
    const first = exact[0];
    return { status: "topic", type: String(first?.type || "Topic"), title: String(first?.title || name), veto: false };
  } catch {
    return { status: "error", type: "", title: "", veto: false };
  }
}

function loadCache(cfg) {
  const doc = readJson(dataPath(cfg, ".entity-cache.json"));
  return doc && typeof doc.entries === "object" ? doc : { updated: null, entries: {} };
}

/**
 * 批量对热搜候选和存量词做 Google 知识图谱实体核验
 * @param {Array} cands 候选列表（含 trusted 与非 trusted）
 * @param {object} cfg
 * @param {Array<object>} [knownList=[]] 已追踪的游戏条目
 */
export async function verifyEntities(cands, cfg = {}, knownList = []) {
  const eCfg = cfg.games?.entityCheck || {};
  if (eCfg.enabled === false) {
    return { kept: cands, dropped: [], verdicts: new Map(), stats: { mode: "off", checked: 0, cached: 0, games: 0, vetoed: 0 } };
  }

  const cache = loadCache(cfg);
  const ttlMs = (eCfg.cacheDays || 30) * 86400_000;
  const maxPerRun = eCfg.maxPerRun ?? 50;
  const gapMs = eCfg.gapMs ?? 250;
  const now = Date.now();
  const verdicts = new Map();

  // 收集需要核验的词（只对非目录直收的热搜词做否决，目录直收的只贴 KG 标签不否决）
  const pool = new Map();
  for (const c of cands) {
    if (c.trusted) continue;
    const k = String(c.q || "").toLowerCase().trim();
    if (k && !pool.has(k)) pool.set(k, { q: c.q, trusted: false });
  }
  for (const g of knownList) {
    if (g.src) continue;
    const k = String(g.name || "").toLowerCase().trim();
    if (k && !pool.has(k)) pool.set(k, { q: g.name, trusted: false });
  }

  let checked = 0, cached = 0, games = 0, vetoed = 0;
  let dirty = false;

  for (const [k, item] of pool) {
    const hit = cache.entries[k];
    if (hit && hit.at && now - new Date(hit.at).getTime() < ttlMs) {
      verdicts.set(k, hit);
      cached++;
      if (hit.status === "game") games++;
      if (hit.veto && !item.trusted) vetoed++;
      continue;
    }
    if (checked >= maxPerRun) continue;
    if (checked > 0 && gapMs > 0) await sleep(gapMs);
    const res = await fetchEntity(item.q);
    checked++;
    if (res.status === "error") continue; // 失败不写缓存
    const entry = { status: res.status, type: res.type, title: res.title, veto: res.veto, at: iso() };
    cache.entries[k] = entry;
    verdicts.set(k, entry);
    dirty = true;
    if (res.status === "game") games++;
    if (res.veto && !item.trusted) vetoed++;
  }

  if (dirty) {
    // 容量控制：最多保留 8000 条
    const keys = Object.keys(cache.entries);
    if (keys.length > 8000) {
      keys
        .sort((a, b) => new Date(cache.entries[b]?.at || 0) - new Date(cache.entries[a]?.at || 0))
        .slice(8000)
        .forEach((k) => delete cache.entries[k]);
    }
    cache.updated = iso();
    writeJson(dataPath(cfg, ".entity-cache.json"), cache, true);
  }

  const kept = [];
  const dropped = [];
  for (const c of cands) {
    const k = String(c.q || "").toLowerCase().trim();
    const v = verdicts.get(k);
    if (v) {
      c.kgType = v.type || "";
      c.kgStatus = v.status || "";
      if (v.status === "game" && !c.trusted) {
        c.weight = Math.max(c.weight || 2, 4); // Google 知识图谱确认为 Video game，直接提升识别权重
        c.reason = (c.reason ? c.reason + "+" : "") + `KG:${v.type}`;
      }
    }
    if (v && v.veto && !c.trusted) {
      dropped.push({ ...c, kgType: v.type, kgTitle: v.title });
    } else {
      kept.push(c);
    }
  }

  return {
    kept,
    dropped,
    verdicts,
    stats: { mode: "on", checked, cached, games, vetoed },
  };
}

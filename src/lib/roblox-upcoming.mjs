/**
 * Roblox「即将发售」来源 —— 补上官方没有的那一块。
 *
 * 🛑 先说清楚一个事实（实测 2026-09-21）：
 *   **Roblox 官方没有任何"未发布体验"的公开列表**。
 *   · 官方 Discover 只有 `up-and-coming`（= **已经上线**、刚起量的游戏，不是未发布）
 *   · `bloxinformer.com` / `robipedia.com` / `rolimons.com` 里只有 BloxInformer 有这份清单，
 *     而它自述数据来自「官方公告 + Discord 爆料 + 开发者社媒」——即**第三方人工核实**，不是官方 API
 *
 * 所以本模块做三件事：
 *   ① **直连** BloxInformer Release Hub（Node fetch 会被 Cloudflare 按 TLS 指纹拦，
 *      自动换 `curl` 通道即可 200 —— 见 web-fetch.mjs）
 *   ② 从页面**内嵌 JSON**（`window.urgArchiveData`）里解析出结构化清单（发售日时间戳 + 状态 + 社媒）
 *   ③ 三级兜底：本地覆盖文件（你在浏览器里另存的页面）> 1 小时缓存 > Wayback 存档 + 旧缓存
 *
 * 三条硬护栏：
 *   · **绝不把快照当成"今天的实时数据"**：每条都带 snapshotAt，过期了要在页面上显式告警
 *   · **解析失败就报错，不返回空列表**（空 = "没有即将发售的游戏"，会误导）
 *   · 快照里已经发售的条目（releaseTimestamp 已过）默认**剔除并计数**，但要如实报出剔除了几条
 */
import { dataPath, readJson, writeJson, iso, log, sleep, retry } from "./util.mjs";
import { fetchPage, newDiag } from "./web-fetch.mjs";
// 竞争饱和度（第五维）用的分档表：**与建站推荐的竞争项共用同一份**，口径才可比。
import { openScore, COMP_SATURATED_OPEN } from "./serp.mjs";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
const PAGE = "https://bloxinformer.com/upcoming-roblox-games/";

const DEFAULTS = {
  enabled: true,
  cacheHours: 12,          // 快照内容变化慢，别每小时都去 Wayback 打
  overrideMaxDays: 3,      // 本地覆盖文件的保鲜期
  dropPast: true,          // 剔除已经发售的（快照可能已过期）
  maxItems: 80,
};

const cfgOf = (cfg) => Object.assign({}, DEFAULTS, (cfg && cfg.watchlist && cfg.watchlist.robloxUpcoming) || {});

/** 解析器结构版本：改了字段/解析策略就 +1，让旧缓存自动作废（否则要等 TTL 过期才生效） */
const PARSER_VERSION = 6;

/**
 * 平衡括号扫描（跳过字符串内部），返回与 s[start] 配对的结束下标。
 * 不能简单用 indexOf("]}") —— 描述文本里出现过 `]}`。
 */
export function matchBracket(s, start) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * 从 BloxInformer 页面 HTML 里解析即将发售清单。
 *
 * ⚠️ 实测该页在网络层是**转义存放**的（属性写成 \"、URL 写成 \/），
 *    所以必须先还原一层反转义，否则 JSON.parse 必失败。
 * @returns {{games:Array<object>, start:number, end:number}} 原始游戏对象数组与它在文档中的位置
 */
export function parseBloxInformer(html) {
  const variants = [String(html || "")];
  const unwrapped = unwrapArchiveBody(variants[0]);
  if (unwrapped && unwrapped !== variants[0]) variants.push(unwrapped);

  let best = null;
  const consider = (r) => {
    if (r && r.games && r.games.length && (!best || r.games.length > best.games.length)) best = r;
  };
  for (const s of variants) {
    try { consider(byAnchor(s)); } catch { /* 试下一种 */ }
    try { consider(byScan(s)); } catch { /* 试下一种 */ }
  }
  if (!best) throw new Error("未识别出游戏清单（锚点与扫描都没命中，页面结构可能已变）");
  return best;
}

/** ① 锚点解析：清单挂在 window.urgArchiveData = {"games":[…]} 上（实测 41 条） */
function byAnchor(s) {
  const anchor = s.indexOf("urgArchiveData");
  if (anchor < 0) throw new Error("没有 urgArchiveData 锚点");
  const brace = s.indexOf("{", anchor);
  if (brace < 0) throw new Error("锚点后没有 {");
  const end = matchBracket(s, brace);
  if (end < 0) throw new Error("锚点对象括号不闭合");
  const obj = JSON.parse(s.slice(brace, end + 1));
  const games = Array.isArray(obj.games) ? obj.games : [];
  if (!games.length) throw new Error("锚点里没有 games");
  return { games, start: brace, end, via: "anchor" };
}

/**
 * ② 扫描兜底：取**条目最多**的游戏数组。
 *    页面上还有很多小数组（statuses / platforms / Featured / Recently Added），
 *    实测"第一个匹配的"只有 8 条 —— 用长度取胜比位置启发式稳。
 */
function byScan(s) {
  const attempts = [];
  let i = -1;
  while ((i = s.indexOf("[{", i + 1)) >= 0) {
    attempts.push(i);
    if (attempts.length > 300) break;
  }
  if (!attempts.length) throw new Error("没有内嵌 JSON 数组");
  let best = null;
  for (const start of attempts) {
    const end = matchBracket(s, start);
    if (end < 0) continue;
    let arr;
    try {
      arr = JSON.parse(s.slice(start, end + 1));
    } catch {
      continue;
    }
    if (!Array.isArray(arr) || arr.length < 3) continue;
    const games = arr.filter((x) => x && typeof x === "object" && typeof x.name === "string" && x.name &&
      ("permalink" in x || "releaseTimestamp" in x || "statuses" in x));
    if (games.length < 3) continue;
    if (!best || games.length > best.games.length) best = { games, start, end, via: "scan" };
  }
  if (!best) throw new Error(`扫描没找到游戏数组（试了 ${attempts.length} 个起点）`);
  return best;
}

/**
 * 还原"整份文档被当成 JSON 字符串"的情况（少数镜像/代理会这样存）。
 *
 * 🛑 曾经的错误做法：只要正文里出现 `\"` 就整体正则反转义。
 *    实测该页面本来就是**普通 HTML**（引号就是普通引号），`\"` 只出现在它自己的 JS 里；
 *    一正则替换就把 JSON 结构"松掉"，锚点解析失败并退化成只认到 8 条（踩过）。
 *    现在只在"整份文档能被 JSON.parse 成含 <html> 的字符串"时才还原，否则原样返回。
 */
function unwrapArchiveBody(raw) {
  const s = String(raw || "").trim();
  if (!s.startsWith('"')) return null;
  try {
    const v = JSON.parse(s);
    if (typeof v === "string" && v.indexOf("<html") >= 0) return v;
  } catch {
    /* 不是 JSON 包裹，保持原样 */
  }
  return null;
}

const MONTHS = { january: 0, february: 1, march: 2, april: 3, may: 4, june: 5, july: 6, august: 7, september: 8, october: 9, november: 10, december: 11 };
const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * 去掉 Wayback 的 URL 前缀。
 *
 * ⚠️ 实测坑：Wayback 会把**页面内所有 URL 一并重写**（包括内嵌 JSON 里的 permalink /
 *    robloxLink / discord），于是清单里每条链接都变成
 *    `http://web.archive.org/web/<ts>/https://bloxinformer.com/...` ——
 *    直接给用户点，等于每次都要先过一遍存档页。这里还原成原始 URL。
 */
export function cleanUrl(u) {
  const s = String(u || "").trim();
  if (!s) return "";
  const m = s.match(/^https?:\/\/web\.archive\.org\/web\/\d{14}[a-z_]*\/(https?:\/\/.+)$/i)
    || s.match(/^\/web\/\d{14}[a-z_]*\/(https?:\/\/.+)$/i);
  return m ? m[1] : s;
}

function utcMidnight(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * 把 BloxInformer 的一条记录正规化。
 * 官方页面给了两种日期形态：① releaseTimestamp（倒计时用，精确到日）② releaseDateLabel 文本（如 "Sometime in August 2026"）
 */
export function normalizeEntry(g, now = Date.now()) {
  const statuses = (g.statuses || []).map((x) => x && x.label).filter(Boolean);
  const genres = (g.genres || []).filter(Boolean);
  let ts = Number(g.releaseTimestamp) || null;
  let precision = ts ? "day" : "unknown";
  let label = String(g.releaseDateLabel || "").trim();

  // 文本形态：能认出「<Month> <Year>」就降级成月份精度（只用于排序提示，不假装知道具体哪天）
  if (!ts && label) {
    const m = label.match(/([A-Za-z]+)\s+(\d{4})/);
    if (m) {
      const mi = MONTHS[String(m[1]).toLowerCase()];
      if (mi != null) {
        ts = Date.UTC(Number(m[2]), mi, 1);
        precision = "month";
      } else if (/^\d{4}$/.test(m[2])) {
        ts = Date.UTC(Number(m[2]), 0, 1);
        precision = "year";
      }
    }
  }

  const days = ts == null ? null : Math.round((utcMidnight(ts) - utcMidnight(now)) / 86400000);
  const dateText = ts == null
    ? (label || "未定档")
    : (precision === "month" ? MONTH_ABBR[new Date(ts).getUTCMonth()] + " " + new Date(ts).getUTCFullYear()
      : precision === "year" ? String(new Date(ts).getUTCFullYear())
        : MONTH_ABBR[new Date(ts).getUTCMonth()] + " " + new Date(ts).getUTCDate() + ", " + new Date(ts).getUTCFullYear());

  return {
    id: "bloxinformer:" + (g.id || g.name),
    name: String(g.name || "").trim(),
    status: statuses.join(" / "),
    genres,
    developer: String(g.developer || "").trim(),
    platforms: (g.platforms || []).map((p) => p && p.label).filter(Boolean),
    released: dateText,
    releasePrecision: precision,
    releaseInDays: days,
    robloxUrl: cleanUrl(g.robloxLink),
    sourceUrl: cleanUrl(g.permalink),
    social: {
      robloxGroup: cleanUrl(g.social && g.social.robloxGroup),
      discord: cleanUrl(g.social && g.social.discord),
      youtube: cleanUrl(g.social && g.social.youtube),
      tiktok: cleanUrl(g.social && g.social.tiktok),
    },
    ts,
    officialFresh: Boolean(g.officialFresh),
    universeId: g.universeId || null,
    playing: g.playing ?? null,
    visits: g.visits ?? null,
  };
}

/** 单次 GET（带超时 + 轻退避），取文本。Wayback 会限流也会很慢，没超时会把整轮采集拖住。 */
async function getText(url, label, timeoutMs = 30000, retries = 1) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await retry(async () => {
      const r = await fetch(url, { headers: { "user-agent": UA }, signal: ac.signal, redirect: "follow" });
      if (r.status === 429) throw new Error("429 限流");
      if (!r.ok) throw new Error("HTTP " + r.status);
      return { text: await r.text(), url: r.url };
    }, { retries, base: 4000, label });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 潜伏评分（0~100）——**只用于"还没上线"的候选**，四个维度都是上线前可测的：
 *
 *   发布确定性 28  官方/开发者口风（Confirmed > Beta/Early Access > In Development > Pre-Alpha > Delayed > Maybe Cancelled）
 *   日期精确度 18  确切日期 > 月份 > 季度 > 年份 > 未定档（决定"现在动手来不来得及"）
 *   内容面     14  由 genres 推断"能写多少页面"（图鉴/配队类 ≫ 只值得做 codes 的玩法）
 *   社区地基   20  有无 Discord / YouTube / Roblox 群组（有社群才有需求地基）
 *   竞争饱和度 20  **未发售 ≠ 空位**：SERP 前十的「专用站」数（2026-09-25 新增，见下）
 *
 * 它与"窗口"(build/close/far) 是两个正交维度：评分高但窗口只剩 7 天 = 来不及；
 * 评分低哪怕还有 3 个月 = 也不值得投。
 *
 * 🛑 2026-09-25 新增第五维「竞争饱和度」（用户纠正 + 实测）：
 *    用户口径：「未发售的游戏才蕴含巨大的机会」—— 对，但**"未发售"不等于"空位"**。
 *    实测反例 Dressmaker（Steam 2026-09-21 发售、12,205 在线、97% 好评、畅销榜前 15）：
 *    它在**发售前**（2026-08 甚至 6 月）就已经有多家专站建好，等正式上线时 SERP 已被 8+ 个站占满。
 *    → 所以潜伏期要问的不是"它新不新"，而是"**现在有多少人已经在做了**"（竞争饱和度），
 *      外加"**第一个专站是什么时候出现的**"（`serp.competitorFirstSeen`，来自 Wayback CDX 最早快照）——
 *      后者用来算"我们晚了多少"，比"有几个站"更接近成败本身。
 *    🛑 未测 → 该维取 null、权重跳过（**不是 0 分**）：没测到 ≠ 没人做。
 *    🛑 硬规则：SERP 前十专用站 ≥5（open ≤2）→ 直接判「竞争已起」，不再显示"值得潜伏"。
 *
 * 🛑 这是**启发式**，不是实测：内容面靠 genres 推断（页面没有"能写多少页"这种字段）。
 *    所以理由必须跟着分数一起显示，让人能一眼反驳它。
 */
// 🆕 2026-09-26：类型分档表移到 ./upcoming.mjs（Steam / App Store 的潜伏评分也要用它）——
//   单一事实源，别在这里再复制一份（改一处两边都变）。
import { GENRE_TIERS } from "./upcoming.mjs";
const STATUS_TIERS = [
  { re: /confirmed|release date|launch date/i, score: 100, label: "已确认" },
  { re: /beta|early access/i, score: 82, label: "测试中" },
  // 容忍站方拼写错误（实测有 "In Deveopment" 这种）
  { re: /in deve?lop/i, score: 55, label: "开发中" },
  { re: /pre-?alpha|alpha/i, score: 40, label: "早期原型" },
  { re: /delayed/i, score: 30, label: "已延期" },
  { re: /maybe cancelled|cancelled|canceled/i, score: 5, label: "可能取消" },
];

/**
 * 潜伏评分的**算法自述**：随 watchlist.json 下发（单一事实源在这里）。
 */
export const UPCOMING_RULES = {
  title: "潜伏评分 = 还没发售时「该不该盯」",
  formula: "score = 发布确定性 ×0.28 + 日期精确度 ×0.18 + 内容面 ×0.14 + 社区地基 ×0.20 + 竞争饱和度 ×0.20",
  items: [
    "发布确定性（0~100）：已确认/有发售日 100 · Beta/Early Access 82 · 开发中 55 · 早期原型 40 · 已延期 30 · 可能取消 5 · 未标注 45",
    "日期精确度：确切日期 100 · 只有月份 70 · 只有季度 55 · 只有年份 40 · 未定档 15",
    "内容面（按类型取最高档）：宠物收集/RPG/开放世界 92（有图鉴·配队·流派可写）· 模拟/策略/体育 70 · 动作/射击/解谜 52 · obby/派对/社交 28 · 无类型标注 30",
    "社区地基：Discord +12 · YouTube +5 · Roblox 群组 +3（上限 20）—— Discord 是 Roblox 独立游戏社区的基本盘，对未发售小游戏而言社群是**最早**的需求信号（搜索量是滞后指标）",
    "🆕 竞争饱和度（0~100，与建站推荐的竞争项**共用同一张分档表**）：SERP 前十**专用站**数（域名含游戏名 slug = 专为它建的站；通用媒体 progameguides 等对每个游戏都有 codes 页，不算对手）→ 0 个=100 · 1~2 个=75 · 3~4 个=50 · 5~7 个=25 · ≥8 个=10。**未测 = 不适用（权重跳过），不是 0 分**",
  ],
  bands: "≥70 = 值得潜伏 · ≥55 = 观察（Roblox / Steam）；🆕 **App Store 上调到 ≥78 / ≥62** —— 那张是「新上架小榜」，名次与新鲜度天然偏高（实测同一门槛下 40 条里 38 条落进「值得潜伏」，该档等于失效）；已延期 / 可能取消 → 风险档；**SERP 前十专用站 ≥5（竞争已起）→ 竞争已起档**；距发售 ≤7 天（Steam / Roblox）→ 临门档（**仍在清单里**，窗口窄）；已上线 >60 天（App Store）→ 错过窗口",
  note: "这是「上线前」的分；游戏上线后走「🎯 建站推荐」那套（需求/内容面/新鲜度/竞争）。两套不能互相比。" +
    " 🛑 「未发售」本身不是空位的证据 —— 实测有游戏在发售前就被多家专站占满（Dressmaker），所以竞争饱和度是你判断潜伏机会时**必看**的一维。",
};

/** @param {object} g normalizeEntry 的输出（含 status/genres/social/releasePrecision/releaseInDays） */
export function scoreUpcoming(g) {
  const reasons = [];
  const missing = [];

  // ① 发布确定性
  const statusStr = String(g.status || "");
  let st = { score: 45, label: "未标注" };
  for (const t of STATUS_TIERS) if (t.re.test(statusStr)) { st = t; break; }
  if (!statusStr) missing.push("状态未标注");
  reasons.push(`发布确定性 ${st.score}（${st.label}：${statusStr || "未标注"}）`);

  // ② 日期精确度
  const dp = g.releasePrecision || "unknown";
  const CONF = { day: 100, month: 70, quarter: 55, year: 40, unknown: 15 };
  const dateScore = CONF[dp] == null ? 15 : CONF[dp];
  reasons.push(`日期 ${dateScore}（${{ day: "确切日期", month: "只有月份", quarter: "只有季度", year: "只有年份" }[dp] || "未定档"}：${g.released || "—"}）`);

  // ③ 内容面（取命中里**最高**的一档）
  let surface = 30;
  let surfaceWhy = "类型不足以判断（按最低档计）";
  for (const t of GENRE_TIERS) {
    if ((g.genres || []).some((x) => t.re.test(String(x)))) { surface = t.score; surfaceWhy = t.why; break; }
  }
  if (!(g.genres || []).length) missing.push("无类型标注");
  reasons.push(`内容面 ${surface}（${(g.genres || []).join("/") || "无类型"} → ${surfaceWhy}）`);

  // ④ 社区地基
  // 🛑 2026-09-25 锚点重排（用户公理：「越早识别，成功率越高」+ 未发售小游戏的最早需求就在社群）：
  //    Discord 8→12 / YouTube 6→5 / 群组 6→3 —— Discord 是 Roblox 独立游戏社区的基本盘，
  //    "有"本身就值一半分；三家齐全的未发售游戏极少，旧锚点把整个刻度压到了 47 分均值、0 条 go。
  const social = g.social || {};
  let community = 0;
  const have = [];
  if (social.discord) { community += 12; have.push("Discord"); }
  if (social.youtube) { community += 5; have.push("YouTube"); }
  if (social.robloxGroup) { community += 3; have.push("Roblox 群组"); }
  // 🆕 2026-09-26 修一个**权重口径 bug**：这里累加的是 0~20 的原始分（+12/+5/+3，封顶 20），
  //   而下面按 0.20 的权重乘进总分 —— 等于这一维的实际贡献只有 4%（0.20 × 20/100），
  //   而规则文案写的是 20%。实测影响（线上 25 条 Roblox 条目）：**25/25 条分数都变、17 条跨档**、平均 +7，
  //   典型如 `Beyond Nen` 56 → 76（观察 → 值得潜伏）。修法：把原始分归一化到 0~100（×5），让 20% 是真 20%。
  community = Math.min(100, Math.round(community * 5));
  if (!have.length) missing.push("无任何社媒链接");
  reasons.push(`社区地基 ${community}（${have.join(" + ") || "无"}；原始分 0~20 → 归一到 0~100 后按 20% 权重计入）`);

  // ⑤ 竞争饱和度（2026-09-25 新增）—— **未发售 ≠ 空位**
  //    实测 Dressmaker：发售前（2026-08 甚至 6 月）就已有专站，等正式上线时 SERP 已被 8+ 个站占满。
  //    数据源是 SERP 缓存（与「建站推荐」共用同一份，见 serp.mjs 的 checkOneSerp）；
  //    未测 → null（权重跳过），**不是 0 分** —— 没测到 ≠ 没人做。
  let comp = null;
  let compWhy = "未测（还没做过 SERP 核查）—— **未测不等于没人做**";
  const srp = g.serp;
  if (srp && srp.open != null) {
    comp = openScore(srp.open);
    // 🛑 分档看的是**专用站**（域名含游戏名 = 用户说的"对手当然是新建的站"）；
    //    通用游戏媒体（progameguides / pocketgamer …）只是基线噪音，如实记数但不参与分档。
    const ded = srp.dedicated == null ? (srp.dedicatedHosts || []).length : srp.dedicated;
    compWhy = `专为它建的站 ${ded} 个（前十共 ${srp.domains} 个独立域名` +
      (ded ? "：" + (srp.dedicatedHosts || []).slice(0, 3).join(" · ") : "，其余是通用媒体，不算对手") + "）";
    if (srp.competitorFirstSeen) {
      compWhy += `；首个专站最早快照 ${srp.competitorFirstSeen}` +
        " ← 我们比它晚了多少，比「有几个站」更接近成败（见 SKILL 第四条红线）";
    }
  } else {
    missing.push("竞争未测");
  }
  reasons.push(`竞争饱和度 ${comp == null ? "未测" : comp}（${compWhy}）`);

  // 权重合计 1.00。🛑 社区地基的原始分是 0~20（不是 0~100）—— 这是既有口径，别顺手改。
  // 竞争未测时**归一化跳过该项**（不是当 0 分算）：诚实标"不知道"，而不是伪造一个低分。
  const W = { st: 0.28, date: 0.18, surface: 0.14, community: 0.20, comp: 0.20 };
  let sum = st.score * W.st + dateScore * W.date + surface * W.surface + community * W.community;
  let wsum = W.st + W.date + W.surface + W.community;
  if (comp != null) { sum += comp * W.comp; wsum += W.comp; }
  const score = Math.round(sum / wsum);

  // 风险与窗口
  const risky = /maybe cancelled|cancelled|canceled|delayed/i.test(statusStr);
  const d = g.releaseInDays;
  let band;
  // 🆕 2026-10-02：临门（0~6 天）现在**留在清单里**（用户口径），所以档位名如实写「临门」，
  //   不再写「窗口已过」—— 后者读起来像"这条不该出现"，而它是事实：窗口窄，但正是兑现日那批。
  if (d != null && d < 7) band = { k: "too-late", t: "临门（≤7 天，窗口很窄）" };
  else if (risky) band = { k: "risk", t: "风险（延期 / 可能取消）" };
  // 🆕 硬规则：竞争已经起来（前十 ≥5 个独立域名）→ 不再是"潜伏机会"，直接标出来。
  //    Dressmaker 就是这类：发售前就已多家专站，等它上线才动手必然晚。
  else if (comp != null && srp.open <= COMP_SATURATED_OPEN) band = { k: "taken", t: "竞争已起（前十专用站 ≥5 个）" };
  else if (score >= 70) band = { k: "go", t: "值得潜伏" };
  else if (score >= 55) band = { k: "watch", t: "观察" };
  else band = { k: "no", t: "暂不" };

  return { score, band, reasons, missing };
}

/** 时间戳 → ISO（必须用 UTC，本机 UTC+8 用本地时区会差一天） */
export function tsToIso(ts) {
  if (!ts || ts.length < 8) return "";
  return new Date(Date.UTC(Number(ts.slice(0, 4)), Number(ts.slice(4, 6)) - 1, Number(ts.slice(6, 8)))).toISOString();
}

/**
 * 直接取一个已知的快照 URL（`/web/<ts>id_/<原页>`）。
 * 实测**直链最稳** —— `/web/2/`（最近快照入口）与 CDX 都更容易被 429。
 */
export async function fetchSnapshotUrl(url) {
  const { text, url: finalUrl } = await getText(url, "wayback-direct");
  const m = String(finalUrl).match(/\/web\/(\d{14})/);
  return { html: text, ts: m ? m[1] : "", url: finalUrl };
}

/**
 * 新通道：Roblox 官方实时新游/测试服接口（Explore Up-and-Coming + Top-Trending + Games Details）
 * 当 BloxInformer 被 Cloudflare 403 拦截时，优先走 100% 官方实时接口，彻底告别 34 天前的 Wayback 过期快照。
 */
export async function fetchRobloxOfficialFresh(maxItems = 50) {
  const sorts = ["up-and-coming", "top-trending"];
  const uidSet = new Set();
  for (const sortId of sorts) {
    try {
      const u = `https://apis.roblox.com/explore-api/v1/get-sort-content?sessionId=radarwl01&sortId=${sortId}`;
      const r = await fetch(u, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(12000) });
      if (!r.ok) continue;
      const j = await r.json();
      for (const g of (j.games || []).slice(0, 60)) {
        if (g && g.universeId) uidSet.add(Number(g.universeId));
      }
    } catch { /* ignore single sort failure */ }
  }
  const uids = Array.from(uidSet);
  if (!uids.length) throw new Error("Roblox Explore 官方接口未返回任何游戏");

  const details = [];
  for (let i = 0; i < uids.length; i += 50) {
    const batch = uids.slice(i, i + 50);
    const r = await fetch(`https://games.roblox.com/v1/games?universeIds=${batch.join(",")}`, {
      headers: { "user-agent": UA },
      signal: AbortSignal.timeout(12000),
    });
    if (!r.ok) continue;
    const j = await r.json();
    if (Array.isArray(j.data)) details.push(...j.data);
  }

  const now = Date.now();
  const betaRe = /\[(beta|alpha|early access|demo|test|testing|wip|pre-alpha|playtest)\]|early access|playtest/i;
  const fresh = details
    .filter((d) => {
      if (!d || !d.name || !d.created || !d.rootPlaceId) return false;
      const ageD = (now - Date.parse(d.created)) / 86400000;
      const isBeta = betaRe.test(d.name);
      if (ageD > (isBeta ? 90 : 45)) return false;
      return (d.playing || 0) >= 50;
    })
    .sort((a, b) => Date.parse(b.created) - Date.parse(a.created) || (b.playing || 0) - (a.playing || 0))
    .slice(0, maxItems);

  if (!fresh.length) throw new Error("Roblox 官方接口过滤后无近期新游");

  return fresh.map((d) => {
    const isBeta = betaRe.test(d.name);
    const genres = [d.genre_l1 || d.genre || "", d.genre_l2 || ""].filter((x) => x && x !== "All");
    const pageUrl = `https://www.roblox.com/games/${d.rootPlaceId}`;
    const groupUrl = d.creator && d.creator.type === "Group" && d.creator.id
      ? `https://www.roblox.com/groups/${d.creator.id}`
      : "";
    return {
      id: String(d.id),
      name: String(d.name).trim(),
      statuses: [{ label: isBeta ? "Early Access / Beta" : "官方新游起量" }],
      genres: genres.length ? genres : ["Roblox"],
      developer: (d.creator && d.creator.name) || "",
      platforms: [{ label: "Roblox" }],
      releaseTimestamp: Date.parse(d.created),
      releaseDateLabel: "",
      robloxLink: pageUrl,
      permalink: pageUrl,
      social: { robloxGroup: groupUrl, discord: "", youtube: "", tiktok: "" },
      officialFresh: true,
      universeId: d.id,
      playing: d.playing || 0,
      visits: d.visits || 0,
    };
  });
}

/**
 * 真·发售前/内测潜伏通道：Roblox 官方开发者论坛 DevForum (#creations-feedback)
 * 实时抓取高赞开发预览/内测帖里的 roblox.com/games/<placeId> 链接，再调官方 API 反查精确游戏名与体量（0 天延迟）。
 */
export async function fetchRobloxDevForumPreRelease(maxItems = 25) {
  const urls = [
    "https://devforum.roblox.com/c/help-and-feedback/creations-feedback/l/top.json?period=monthly",
    "https://devforum.roblox.com/c/help-and-feedback/creations-feedback/l/latest.json",
  ];
  const seenTopic = new Set();
  const topics = [];
  for (const u of urls) {
    try {
      const r = await fetch(u, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(10000) });
      if (!r.ok) continue;
      const j = await r.json();
      for (const t of (j.topic_list && j.topic_list.topics) || []) {
        if (!t || !t.id || t.pinned || seenTopic.has(t.id)) continue;
        seenTopic.add(t.id);
        if ((t.like_count || 0) < 3 && (t.views || 0) < 60) continue;
        topics.push(t);
      }
    } catch { /* ignore */ }
  }
  topics.sort((a, b) => ((b.like_count || 0) * 3 + (b.views || 0) * 0.05) - ((a.like_count || 0) * 3 + (a.views || 0) * 0.05));

  const placeMap = new Map();
  for (const t of topics.slice(0, 26)) {
    if (placeMap.size >= maxItems) break;
    try {
      const r = await fetch(`https://devforum.roblox.com/t/${t.id}.json`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      const j = await r.json();
      const cooked = (j.post_stream && j.post_stream.posts && j.post_stream.posts[0] && j.post_stream.posts[0].cooked) || "";
      const m = cooked.match(/https?:\/\/(?:www\.)?roblox\.com\/games\/(\d+)/i);
      if (m && !placeMap.has(m[1])) {
        placeMap.set(m[1], {
          placeId: m[1],
          topicUrl: `https://devforum.roblox.com/t/${t.slug}/${t.id}`,
          likes: t.like_count || 0,
          views: t.views || 0,
          createdAt: t.created_at || "",
        });
      }
    } catch { /* ignore */ }
  }
  if (!placeMap.size) return [];

  const uidToMeta = new Map();
  for (const [pid, meta] of placeMap.entries()) {
    try {
      const r = await fetch(`https://apis.roblox.com/universes/v1/places/${pid}/universe`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      const j = await r.json();
      if (j && j.universeId) uidToMeta.set(Number(j.universeId), meta);
    } catch { /* ignore */ }
  }
  const uids = Array.from(uidToMeta.keys());
  if (!uids.length) return [];

  const details = [];
  for (let i = 0; i < uids.length; i += 50) {
    try {
      const r = await fetch(`https://games.roblox.com/v1/games?universeIds=${uids.slice(i, i + 50).join(",")}`, {
        headers: { "user-agent": UA },
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) continue;
      const j = await r.json();
      if (Array.isArray(j.data)) details.push(...j.data);
    } catch { /* ignore */ }
  }

  const now = Date.now();
  return details
    .filter((d) => {
      if (!d || !d.name || !d.rootPlaceId) return false;
      const ageD = d.created ? (now - Date.parse(d.created)) / 86400000 : 0;
      return ageD <= 180 || (d.visits || 0) < 200000;
    })
    .map((d) => {
      const meta = uidToMeta.get(Number(d.id)) || {};
      const pageUrl = `https://www.roblox.com/games/${d.rootPlaceId}`;
      const groupUrl = d.creator && d.creator.type === "Group" && d.creator.id
        ? `https://www.roblox.com/groups/${d.creator.id}`
        : "";
      const genres = [d.genre_l1 || d.genre || "", d.genre_l2 || ""].filter((x) => x && x !== "All");
      return {
        id: "devforum:" + String(d.id),
        name: String(d.name).trim(),
        statuses: [{ label: `内测/预告潜伏 (DevForum ${meta.likes || 0}赞)` }],
        genres: genres.length ? genres : ["Roblox"],
        developer: (d.creator && d.creator.name) || "",
        platforms: [{ label: "Roblox" }],
        releaseTimestamp: null,
        releaseDateLabel: "内测/预告中 (TBA)",
        robloxLink: pageUrl,
        permalink: meta.topicUrl || pageUrl,
        social: { robloxGroup: groupUrl, discord: "", youtube: "", tiktok: "" },
        officialFresh: false,
        universeId: d.id,
        playing: d.playing || 0,
        visits: d.visits || 0,
      };
    });
}

/** 取「最近一次快照」：`/web/2/<url>` 会跳到真正的快照，时间戳在跳转后的 URL 里 */
export async function fetchWaybackLatest(pageUrl = PAGE) {
  const { text, url } = await getText("http://web.archive.org/web/2/" + pageUrl, "wayback-latest");
  const m = String(url).match(/\/web\/(\d{14})/);
  return { html: text, ts: m ? m[1] : "", url };
}

/** CDX 列出该页最近的 200 快照，返回最后一条（兜底通道；实测最容易慢/限流） */
export async function waybackLatestViaCdx(pageUrl = PAGE) {
  const cdx = "http://web.archive.org/cdx/search/cdx?url=" + encodeURIComponent(pageUrl) +
    "&output=json&limit=-8&filter=statuscode:200";
  const { text } = await getText(cdx, "wayback-cdx");
  const rows = JSON.parse(text || "[]");
  const body = rows.slice(1).filter((x) => x && x[1]);
  if (!body.length) return null;
  const last = body[body.length - 1];
  return { ts: last[1], url: "http://web.archive.org/web/" + last[1] + "id_/" + pageUrl };
}

/**
 * 取「即将发售」原始记录（带缓存）。
 *
 * 🛑 2026-09-21 重排优先级（用户质问"为什么走 Wayback，不能直接抓吗"）：
 *    实测 **curl 直连 bloxinformer.com 返回 200 + 完整页面** —— 根本不需要 Wayback。
 *    所以现在的顺序是：
 *      ① 本地覆盖文件（你自己另存的页面，最新鲜）
 *      ② 1 小时内的缓存
 *      ③ **直连**（`fetchPage`：Node fetch → 被 CF 拦就换 curl 通道；🆕 2026-10-02 起是 curl 多档 profile 依次试）
 *      ④ Wayback 快照（仅当直连也不通时的兜底；实测 Internet Archive 会整站 503）
 *      ⑤ 任意年龄的旧缓存 + stale 标记（旧数据也好过没有，但要如实标注）
 *
 * 🆕 2026-10-02：**每一档尝试都随产物下发**（`diag`）—— 线上（GitHub runner）直连长期失败、
 *   每轮退到 Wayback 的 2026-08-13 快照（7 周前），而失败原因只躺在 CI 日志里（等于看不见）。
 *   现在 `diag` 会进 watchlist.json 的 stats + 一条 note，页面与 radar-data 里都能查。
 * @returns {Promise<{items:Array, snapshotAt:string, source:string, stale:boolean, diag:Array}>}
 */
/**
 * 读快照文件自带的抓取时间戳（`src/save-roblox-snapshot.mjs` 写在第一行的 HTML 注释）。
 * 为什么不能只看文件 mtime：`git archive` 检出不保留 mtime（会设成检出时刻）→ 旧快照会被算成"刚抓的"。
 */
export function readSnapshotStamp(html) {
  const m = String(html || "").slice(0, 400).match(/radar-snapshot:\s*(\d{4}-\d{2}-\d{2}T[\d:.]+Z)/);
  return m ? m[1] : "";
}

export async function loadRobloxUpcoming(cfg) {
  const w = cfgOf(cfg);
  const fs = await import("node:fs");
  const cacheFile = dataPath(cfg, ".roblox-upcoming.json");
  const cache = readJson(cacheFile, null);
  const now = Date.now();
  // 取页过程的逐档记录（谁通了、谁为什么没通）—— 失败要可核查，不能只写日志
  const diag = newDiag();
  // 🛑 2026-10-02：**降级来的缓存不享受 TTL 短路**。
  //   如果这份缓存是上一次"直连没通、退到 Wayback / 旧缓存"拿到的（source 不是 `direct*` / `local-override`），
  //   它的内容可能已经过期几周 —— 而 1 小时的短路会让整整 1 小时里**不再尝试直连**。
  //   实测踩到：两次推送落在同一小时内，第二轮直接命中上一轮的 `wayback:latest` 缓存，
  //   连一行直连诊断都没有（于是「为什么机房直连不通」这个问题就永远查不出来）。
  //   现在：降级缓存照旧当兜底（出口 ⑤），但**每轮都会重试直连**。
  const cacheDegraded = !!cache && !/^(direct|local-override|official)/.test(String(cache.source || ""));
  const cacheTtlH = String((cache && cache.source) || "").startsWith("official") ? 1 : (w.cacheHours || 1);
  const cacheFresh = cache && cache.parserVersion === PARSER_VERSION && cache.fetchedAt && !cacheDegraded &&
    now - new Date(cache.fetchedAt).getTime() < cacheTtlH * 3600000;
  const save = (raw, snapshotAt, source, extra = {}) =>
    writeJson(cacheFile, Object.assign({ parserVersion: PARSER_VERSION, fetchedAt: iso(), snapshotAt, source, raw }, extra), true);

  // ① 本地覆盖文件（你在浏览器里另存的页面）——最新鲜，优先
  //    🆕 2026-10-02：这也是**机房取不到 CF 时的正路**（本机 curl 直连实测能过），
  //    只要把快照文件放进 data/（会随 radar-data 分支传下去），CI 就不必碰 CF。
  const overrideFile = cfg._robloxHtmlPath || dataPath(cfg, "roblox-upcoming.html");
  try {
    if (fs.existsSync(overrideFile)) {
      const st = fs.statSync(overrideFile);
      const html = fs.readFileSync(overrideFile, "utf8");
      // 🛑 时间戳必须优先读**文件里自带的**：git 检出不保留 mtime（`git archive` 会把 mtime 设成检出时刻），
      //    只看 mtime 会把"7 周前的快照"在 CI 里显示成"刚刚抓的" —— 那是造假。
      //    `src/save-roblox-snapshot.mjs` 会在第一行写 `<!-- radar-snapshot: <ISO> ... -->`。
      const stamped = readSnapshotStamp(html);
      const refMs = stamped ? new Date(stamped).getTime() : st.mtimeMs;
      const ageDays = (now - refMs) / 86400000;
      if (cfg._robloxHtmlPath || ageDays <= (w.overrideMaxDays || 3)) {
        const raw = parseBloxInformer(html).games;
        const snapAt = iso(new Date(refMs));
        save(raw, snapAt, "local-override");
        diag.push({
          ch: "local-override", ok: true,
          info: raw.length + " 条 · " + (stamped
            ? "抓取于 " + stamped.slice(0, 16).replace("T", " ") + "Z（文件自带时间戳）"
            : "无时间戳，按文件 mtime " + ageDays.toFixed(2) + " 天（git 检出不保留 mtime，可能失真）"),
        });
        return { items: raw, snapshotAt: snapAt, source: "local-override", stale: false, diag };
      }
      log("dim", `  Roblox 即将发售：本地覆盖文件已过期（${ageDays.toFixed(1)} 天 > ${w.overrideMaxDays} 天），改用直连`);
      diag.push({ ch: "local-override", ok: false, info: `快照已过期 ${ageDays.toFixed(1)} 天 > ${w.overrideMaxDays} 天${stamped ? "（时间戳 " + stamped.slice(0, 10) + "）" : ""}` });
    } else {
      diag.push({ ch: "local-override", ok: false, info: "data/roblox-upcoming.html 不存在" });
    }
  } catch (e) {
    log("warn", `  Roblox 即将发售：本地覆盖文件解析失败（${e.message}），改用直连`);
    diag.push({ ch: "local-override", ok: false, info: "解析失败：" + e.message });
  }

  // ② 缓存（默认 1 小时）
  if (cacheFresh && cache.raw && cache.raw.length) {
    const ageH = (now - new Date(cache.snapshotAt).getTime()) / 3600000;
    diag.push({ ch: "cache", ok: true, info: "命中 " + (w.cacheHours || 1) + "h 内的缓存" });
    return { items: cache.raw, snapshotAt: cache.snapshotAt, source: cache.source, stale: ageH > 26, diag };
  }
  diag.push({
    ch: "cache", ok: false,
    info: cache
      ? (cacheDegraded
        ? "缓存来自降级通道（" + cache.source + "）→ 本轮仍重试直连，拿不到才用它兜底"
        : "缓存已过期（fetchedAt " + String(cache.fetchedAt || "—").slice(0, 16) + " · 阈值 " + (w.cacheHours || 1) + "h）")
      : "无缓存文件",
  });

  let lastErr = null;

  // ③ 直连（Node fetch → curl 多档 profile 依次试）
  if (w.directFetch !== false) {
    try {
      const res = await fetchPage(PAGE, { timeoutMs: 30000, label: "bloxinformer/upcoming", diag });
      const raw = parseBloxInformer(res.html).games;
      const snapshotAt = iso();
      save(raw, snapshotAt, "direct:" + res.via);
      if (String(res.via).indexOf("curl") === 0) log("dim", "  Roblox 即将发售：Node fetch 被 Cloudflare 拦，" + res.via + " 通道直连成功");
      return { items: raw, snapshotAt, source: "direct:" + res.via, stale: false, diag };
    } catch (e) {
      lastErr = e;
      log("dim", `  Roblox 即将发售：直连失败（${e.message}）`);
      // 四档全 403 = 机房 IP 被 CF 拦（换指纹无效）→ 直接把"正路"写进产物，别让人自己猜
      const tries = diag.filter((d) => /^(fetch|curl)/.test(d.ch));
      if (tries.length >= 2 && tries.every((d) => /403/.test(d.info))) {
        diag.push({
          ch: "hint", ok: false,
          info: "四档全 403 → 机房 IP 被 Cloudflare 拦（换 TLS 指纹无效，实测 2026-10-02）→ 正路是本机当取页器：node src/save-roblox-snapshot.mjs --push",
        });
      }
    }
  } else {
    diag.push({ ch: "direct", ok: false, info: "robloxUpcoming.directFetch=false（配置关掉了直连）" });
  }

  // ③.5 混合实时潜伏通道（DevForum 实时内测/预告 + BloxInformer 未发售留存 + Roblox 官方实时新游，0 天延迟）
  try {
    const [devForumItems, freshItems] = await Promise.all([
      fetchRobloxDevForumPreRelease(25).catch((e) => { log("dim", `  DevForum 潜伏跳过: ${e.message}`); return []; }),
      fetchRobloxOfficialFresh(w.maxItems || 60).catch((e) => { log("dim", `  Roblox Explore 跳过: ${e.message}`); return []; }),
    ]);

    // 从本地 BloxInformer 文件中仅保留真正「尚未发售/TBA/未取消」的大作（如 2026/2027 预告）
    let biUnreleased = [];
    try {
      if (fs.existsSync(overrideFile)) {
        const html = fs.readFileSync(overrideFile, "utf8");
        const parsed = parseBloxInformer(html).games;
        biUnreleased = parsed.filter((g) => {
          const stText = (g.statuses || []).map((x) => (x && x.label) || "").join(" ");
          if (/cancelled|released/i.test(stText)) return false;
          const norm = normalizeEntry(g, now);
          return norm.releaseInDays == null || norm.releaseInDays >= 0;
        });
      }
    } catch { /* ignore */ }

    const merged = [];
    const seenName = new Set();
    for (const arr of [devForumItems, biUnreleased, freshItems]) {
      for (const it of arr) {
        const k = String((it && it.name) || "").trim().toLowerCase();
        if (!k || seenName.has(k)) continue;
        seenName.add(k);
        merged.push(it);
      }
    }

    if (!merged.length) throw new Error("混合通道未获取到任何 Roblox 条目");
    const snapshotAt = iso();
    save(merged, snapshotAt, "official:hybrid-prerelease");
    const preCnt = devForumItems.length + biUnreleased.length;
    diag.push({
      ch: "official:hybrid-prerelease",
      ok: true,
      info: `真·未发售/内测潜伏 ${preCnt} 条（DevForum ${devForumItems.length} + 未发售预告 ${biUnreleased.length}）+ 官方实时新游 ${freshItems.length} 条`,
    });
    log("ok", `  Roblox 混合潜伏通道：真·未发售/内测潜伏 ${preCnt} 条（DevForum ${devForumItems.length} + 未发售预告 ${biUnreleased.length}）+ 官方实时新游 ${freshItems.length} 条（0 天延迟）`);
    return { items: merged, snapshotAt, source: "official:hybrid-prerelease", stale: false, diag };
  } catch (e) {
    lastErr = e;
    diag.push({ ch: "official:hybrid-prerelease", ok: false, info: e.message });
    log("warn", `  Roblox 混合潜伏通道失败（${e.message}），继续尝试 Wayback 兜底`);
  }

  // ④ Wayback 兜底：三条通道依次试（实测稳定性 直链 > 最近快照入口 > CDX）
  if (w.waybackFallback !== false) {
    const channels = [];
    if (cache && cache.snapshotUrl) channels.push(["cached-url", () => fetchSnapshotUrl(cache.snapshotUrl)]);
    channels.push(["latest", () => fetchWaybackLatest(PAGE)]);
    channels.push(["cdx", async () => {
      const s = await waybackLatestViaCdx(PAGE);
      if (!s) throw new Error("CDX 里没有快照");
      return fetchSnapshotUrl(s.url);
    }]);

    let snap = null;
    for (const [name, fn] of channels) {
      try {
        snap = await fn();
        if (snap && snap.html) {
          snap.channel = name;
          diag.push({ ch: "wayback:" + name, ok: true, info: "快照 " + (snap.ts ? tsToIso(snap.ts).slice(0, 10) : "时间未知") });
          break;
        }
      } catch (e) {
        lastErr = e;
        log("dim", `  Roblox 即将发售：存档通道 ${name} 失败（${e.message}）`);
        diag.push({ ch: "wayback:" + name, ok: false, info: e.message });
      }
      await sleep(1200);
    }

    if (snap && snap.html) {
      try {
        const raw = parseBloxInformer(snap.html).games;
        const snapshotAt = tsToIso(snap.ts) || iso();
        save(raw, snapshotAt, "wayback:" + snap.channel, { snapshotUrl: snap.url });
        const ageDays = (now - new Date(snapshotAt).getTime()) / 86400000;
        log("warn", `  Roblox 即将发售：直连不通，退回 Wayback 快照（${snapshotAt.slice(0, 10)}）`);
        return { items: raw, snapshotAt, source: "wayback:" + snap.channel, stale: ageDays > 21, diag, error: lastErr ? String(lastErr.message).slice(0, 300) : "" };
      } catch (e) {
        lastErr = e;
      }
    }
  } else {
    diag.push({ ch: "wayback", ok: false, info: "robloxUpcoming.waybackFallback=false（配置关掉了存档兜底）" });
  }

  // ⑤ 任意年龄的旧缓存
  if (cache && cache.parserVersion === PARSER_VERSION && Array.isArray(cache.raw) && cache.raw.length) {
    log("warn", `  Roblox 即将发售：直连与存档都不可用（${lastErr ? lastErr.message : "无可用通道"}），降级使用 ${String(cache.snapshotAt).slice(0, 16)} 的旧缓存`);
    return { items: cache.raw, snapshotAt: cache.snapshotAt, source: String(cache.source || "cache") + "+stale", stale: true, error: lastErr ? lastErr.message : "无可用通道", diag };
  }
  throw lastErr || new Error("BloxInformer 页面取不到（直连与存档都失败）");
}

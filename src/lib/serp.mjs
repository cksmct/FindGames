/**
 * 竞争的**自动 SERP 核查**（2026-09-24 新增）
 *
 * ── 为什么需要它 ─────────────────────────────────────────────────────────────
 * `compRoom()`（前端算分）的竞争项只有两条来源：**人工 SERP 核查**（最准，但要人一条条看）
 * 与**上线时长推断**（拿官方上线日当代理）。而**安卓条目永远拿不到上线日**
 * （实测 Play 详情页既无 `datePublished` 也无 "Released on"，只有 "Updated on"）——
 * 于是它们的竞争项恒为「未测」→ 按既定护栏**总分只能是 null** → 在 🎯 建站推荐里
 * 「看得见、判不了」。这不是数据缺一点，而是整条安卓来源没有出口。
 *
 * ── 为什么是 DuckDuckGo ────────────────────────────────────────────────────
 * 实测 2026-09-24：`html.duckduckgo.com/html/?q=<查询词>` 可**直连**（200，约 33KB，
 * 40 条结果链接，标题正常）。结果链接形如 `/l/?uddg=<urlencoded>` —— 解码后即可
 * 数出**独立域名**，而"数一下前十有几个独立域名占位"正是人工核查的那一步
 * （见前端「查竞争（SERP）」按钮的提示）。把它自动化 = 把"人工优先"的口径变成每轮自动跑。
 * （对照：AppBrain / APKPure / APKMirror 对 Node fetch 与 curl 均 403；QooApp 202 空响应。）
 *
 * ── 三条护栏（都是既有纪律的重复应用）──────────────────────────────────────
 *  1. **限流不等于没有竞争**：429 / 挑战页 / 结构变化一律**不写缓存**，该条目继续显示「未测」，
 *     绝不当成"0 个域名 = 竞争极低"（负缓存禁令，与 Roblox 429 同源）。
 *  2. **取样范围（2026-09-25 修正）**：原先只测「拿不到官方上线日」的条目 —— 结果是
 *     **最需要核查的新游戏反而被跳过**（有官方上线日 → 跳过 → 竞争项被"上线时长推断"接管
 *     → 白送满分）。Dressmaker 事故就是这么来的：上线 4 天拿到 comp=100，
 *     而真实 SERP 上已有 8+ 个专为该游戏新建的站。现在**抢首发区间（≤ maxAgeDays）也测**；
 *     老条目才有 age 推断可用，不重复花请求。前端 `compRoom` 是配套改的（两边必须同改）。
 *  3. **判据是域名数，不是结果总数**（谷歌早已取消精确结果数）：同一站点的子域算一个，
 *     并排掉应用商店 / 视频社交 / 通用百科 —— 它们不是"占位的专业站"。
 *
 * ── 🆕 2026-09-25：Wayback CDX 查「首个专站出现日」──────────────────────────
 * 竞争项回答的是"**对手有几个站**"，但决定成败的是"**我们比最早进场者晚了多少**"
 * （用户口径：「我们不惧怕竞争，只是不能比别人晚太多」）。后者需要"第一个专站何时出现"。
 * 做法：对 SERP 前十的独立域名各查一次 Wayback CDX 的**最早快照**，取最早的日期写进
 * `g.serp.competitorFirstSeen` → 前端 `lagMultOf()` 据此算 `ourLagDays` 并乘在总分上。
 * 实测（2026-09-25）：`dressmakers.wiki` 最早快照 `20260914023600` —— 发售（9-21）前 7 天就存在。
 *   🛑 这是**下界**：未被 Wayback 收录的域名查不到（`dressmaker.wiki` 就没被收录）→ 实际可能更早。
 *      查不到就返回 null（不猜、不罚）。
 */
import { dataPath, readJson, writeJson, iso, log, sleep } from "./util.mjs";
import { evaluateSustainedDemand } from "./interest.mjs";
import { AAA_FRANCHISES } from "./detect.mjs";
import { MATCH3_NO_GUIDE_RE } from "./guide-depth.mjs";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
const DDG = "https://html.duckduckgo.com/html/?q=";

/** 不算"占位专业站"的域名：应用商店 / 视频社交 / 通用百科 */

/**
 * 🛑 平台自指 / 官方域名（2026-09-25）：**永不算"为这个游戏新建的站"**。
 *   事故：条目 `Roblox` 的前十里 `roblox.com` 含游戏名 slug → 被判成 1 个"专用站" → `dedicated = 1`
 *   → 「通用媒体已垄断」硬否**失效**（那条要求 `dedicated === 0`）→ 竞争给 75 分 → 87 分排到推荐**第一**。
 *   判据：这些域名是**官方页 / 平台本体**（roblox.com / steampowered.com / play.google.com …），不是对手。
 *   名单随产物下发（`SERP_RULES.platformOwn`），前端据此**重算旧记录** —— 不必等 7 天重测。
 */
export const PLATFORM_OWN_DOMAINS = [
  "roblox.com", "robloxlabs.com",
  "steampowered.com", "steamcommunity.com", "steamdb.info",
  "apple.com", "itunes.apple.com",
  "google.com", "play.google.com", "android.com",
  "itch.io", "poki.com", "crazygames.com",
  "xbox.com", "nintendo.com", "playstation.com", "epicgames.com",
];
const PLATFORM_OWN = new Set(PLATFORM_OWN_DOMAINS);
/** 名称本身就是平台 / 渠道（不是作品）时，任何域名都不算它的专用站 */
const PLATFORM_NAMES = /^(roblox|steam|playstation|xbox|nintendo|google play|app store|itch|poki|crazygames)$/i;
const NOISE = /^(play\.google\.com|apps\.apple\.com|itunes\.apple\.com|youtube\.com|youtu\.be|facebook\.com|instagram\.com|tiktok\.com|x\.com|twitter\.com|pinterest\.[a-z.]+|twitch\.tv|discord\.com|discord\.gg|wikipedia\.org|amazon\.[a-z.]+|google\.[a-z.]+|bing\.com|duckduckgo\.com|linkedin\.com|threads\.net|snapchat\.com)$/;

// 多段后缀（co.uk / com.br / co.jp …）：算站点时要多取一层，否则会把不同站点并成一个
const MULTI_TLD = /\.(co|com|net|org|gov|edu|ac|or|ne|go)\.[a-z]{2}$/;

/** 主机名 → 站点（剥 www；近似 eTLD+1） */
function siteOf(host) {
  const h = String(host || "").toLowerCase().replace(/^www\./, "");
  if (!h) return "";
  const parts = h.split(".");
  if (MULTI_TLD.test(h)) return parts.slice(-3).join(".");
  return parts.slice(-2).join(".");
}

/**
 * **专用站数** → 竞争档 open（1~5，5 = 最空）。🛑 这几档就是人工核查的判据，别随手调。
 *
 * 🛑 2026-09-25 口径修正（用户：「**我们的对手当然是新建的站**」）：
 *   分档输入从"前十独立域名**总数**"改为"**专为这个游戏建的站数**"。
 *   原因（实测 2026-09-25 真实采集）：Roblox 潜伏条目的前十全是
 *   `progameguides.com / pocketgamer.com / beebom.com / destructoid.com / tryhardguides.com / bloxinformer.com` ——
 *   这些**通用游戏媒体/数据站**对**每个**游戏都写 `codes` 页，是基线噪音；
 *   按总数分档会让 5/5 条 Roblox 条目全被判「竞争已起」（档 1~2），把最该做的标的误杀。
 *   而 Dressmaker 的 `dressmaker.wiki / dressmakers.wiki / dressmaker-game.wiki …` 才是真对手。
 */
const BANDS = [[0, 5], [2, 4], [4, 3], [7, 2], [Infinity, 1]];
const bandOf = (n) => (BANDS.find(([max]) => n <= max) || BANDS[BANDS.length - 1])[1];

/** 归一化成 slug（只留 a-z0-9）—— 用于判断"这个域名是不是为这个游戏建的" */
const slugOf = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");

/**
 * 判断一个域名是不是**专为这个游戏建的站**：域名（eTLD+1）里含游戏名 slug。
 *   实测：`dressmaker.wiki` → 含 `dressmaker` ✅ · `nethros.wiki` → 含 `nethros` ✅
 *         `progameguides.com` / `pocketgamer.com` → 不含游戏名 ❌（通用媒体）
 * 🛑 游戏名 slug 短于 4 字符时**不做判断**（避免 `abc` 这类误匹配）→ 一律算通用站。
 */
const GENERAL_MEDIA_SITES = new Set([
  "gamespot.com", "gamerant.com", "ign.com", "pcgamer.com", "fandom.com", "progameguides.com",
  "pocketgamer.com", "destructoid.com", "beebom.com", "tryhardguides.com", "rockpapershotgun.com",
  "polygon.com", "kotaku.com", "eurogamer.net", "vg247.com", "dexerto.com", "sportskeeda.com",
  "screenrant.com", "thegamer.com", "dualshockers.com", "game8.co", "xmodhub.com", "wemod.com",
  "nexusmods.com", "unknowncheats.me", "cheats.co", "cheatbook.de", "miraheze.org", "cdkeysforgames.com",
  "novocoupons.com", "checkcharm.com", "easygametips.com", "urgametips.com", "gamestratwiki.com",
  "wikitactics.com", "magicgameworld.com", "gamewatcher.com", "chaptercheats.com", "obbydrop.com",
  "kodegg.com", "creatorexchange.io", "playstationlifestyle.net", "bloxinformer.com", "reddit.com",
  "silvergames.com", "y8.com", "kbhgames.com", "lagged.com", "gameflare.com", "kongregate.com",
  "newgrounds.com", "coolmathgames.com", "gamepix.com", "twoplayergames.org", "playminigames.net",
  "y9freegames.com", "minijuegos.com", "1001games.com", "gamesgames.com", "armorgames.com", "friv.com"
]);
const SERP_STOP_WORDS = new Set(["the","of","a","an","in","on","to","for","and","or","at","by","from","with","is","my","your"]);
const SERP_GENERIC_WORDS = new Set([
  "simulator","tycoon","game","games","online","remastered","remake","edition","chronicles","legends",
  "origins","odyssey","survivors","defense","strategy","adventure","adventures","mystery","stories",
  "story","world","worlds","island","kingdom","empire","empires","planet","project","protocol",
  "manager","dungeon","dragon","knights","knight","warfare","hunters","hunter","racing","football",
  "college","hockey","shadow","shadows","fantasy","eternal","infinite","ultimate","deluxe","complete"
]);

export function isDedicatedSite(site, name) {
  const s = String(site || "").toLowerCase().replace(/^www\./, "");
  const g = slugOf(name);
  if (g.length < 4) return false;
  if (PLATFORM_NAMES.test(String(name || "").trim())) return false;
  if (PLATFORM_OWN.has(s) || GENERAL_MEDIA_SITES.has(s)) return false;
  const hostSlug = slugOf(s.split(".")[0]);
  if (slugOf(s).includes(g) || hostSlug.includes(g)) return true;
  const tokens = String(name || "").toLowerCase().replace(/[^a-z0-9\s]+/g, " ").split(/\s+/).filter(Boolean);
  const contentTokens = tokens.filter((t) => !SERP_STOP_WORDS.has(t));
  if (contentTokens.length >= 2) {
    const noStopSlug = contentTokens.join("");
    if (noStopSlug.length >= 5 && hostSlug.includes(noStopSlug)) return true;
    const tail2 = contentTokens.slice(-2).join("");
    if (tail2.length >= 6 && hostSlug.includes(tail2)) return true;
  }
  for (const t of contentTokens) {
    if (t.length >= 7 && !SERP_GENERIC_WORDS.has(t) && hostSlug.includes(t)) return true;
  }
  return false;
}

/**
 * open(1~5) → 分数（分高 = 竞争低）。**人工核查 / 自动 SERP / 潜伏评分三处共用同一张表**，
 * 口径才可比。
 * 🛑 前端 `web/app.js` 有一份同值的 `OPEN_SCORE`（浏览器端无法 import），
 *    改这里必须同步改那边 —— 两处不一致会让"人工填的 open"和"机器测的域名数"失去可比性。
 */
export const OPEN_SCORE = [10, 25, 50, 75, 100];
export const openScore = (v) => OPEN_SCORE[Math.max(1, Math.min(5, Math.round(v))) - 1];
/** 竞争"已被占满"的判据：≥5 个独立域名（open ≤ 2）。潜伏评分据此直接标「竞争已起」 */
export const COMP_SATURATED_OPEN = 2;

/**
 * SERP 缓存结构版本（2026-09-25）。
 * v2 = 专用站口径（有 dedicated / dedicatedHosts 字段，open 按专用站数分档）。
 * v1 = open 按「前十独立域名总数」分档、无 dedicated 字段 —— 与新口径**不可比**：
 *      同一条记录 v1 可能给 10 分（域名多），按新口径应是 100 分（一个专用站都没有）。
 * 所以凡读到 v1 记录一律当**未测**（既不是 0 竞争，也不是负缓存），等重测补齐。
 * 🛑 版本判定必须在**所有读写点一致**：本文件的采集（enrichSerpComp）、潜伏评分
 *    （watchlist.mjs 共用同一份 .serp-cache.json）、以及前端 compRoom（games.json 里
 *    已经烘进条目的旧记录）—— 漏掉任何一处，同一份缓存就会有两种口径在同时算分。
 */
export const SERP_CACHE_VERSION = 2;
/** 这条 SERP 记录是不是当前口径（v2）？旧口径记录不能算"已测"。 */
export const isCurrentSerpRecord = (rec) => !!rec && rec.dedicated != null;

/**
 * 自述随产物下发（`games.json.serp`）→ 前端规则块据实展示，**单一事实源在这里**，
 * 前端不再手抄一份档位（手抄过一次就已经抄错了，见 demandAnchorsText 的教训）。
 */
export const SERP_RULES = {
  title: "竞争 = 自动 SERP 核查（「<游戏名> codes」前十的「专用站」数）",
  source: "DuckDuckGo HTML 结果页（零密钥，实测可直连）",
  query: "<游戏名> codes",
  bands: "**专用站**数（域名含游戏名 slug ＝「专为这个游戏建的站」）→ 0 个=100 · 1~2 个=75 · 3~4 个=50 · 5~7 个=25 · ≥8 个=10",
  noise: "不计入：应用商店（Play / App Store）· 视频社交（YouTube / Facebook / TikTok / X / Pinterest 等）· 通用百科（Wikipedia）",
  // 🆕 机器可读：分档表 + 平台自指域名随产物下发 → 前端据此**重算**旧记录（不必等 7 天重测）
  bandTable: BANDS.map((b) => [Number.isFinite(b[0]) ? b[0] : 1e15, b[1]]),
  platformOwn: PLATFORM_OWN_DOMAINS,
  caveats: [
    "🛑 2026-09-25 修正：**平台自指 / 官方域名不算「专用站」**（roblox.com · steampowered.com · play.google.com …），名称本身就是平台/渠道时（Roblox / Steam / Poki …）任何域名都不算专用站。实测事故：条目 `Roblox` 的前十里 `roblox.com` 含游戏名 slug → 被判成 1 个专用站 → `dedicated = 1` → 「通用媒体已垄断」硬否**失效**（那条要求 dedicated === 0）→ 竞争给 75 分 → 87 分排到推荐**第一**",
    "🛑 2026-09-25 口径修正（用户：「**我们的对手当然是新建的站**」）：分档输入从「前十独立域名**总数**」改为「**专用站数**」（域名含游戏名 slug，如 `dressmaker.wiki` / `nethros.wiki`）。实测反例：Roblox 潜伏条目的前十全是 `progameguides.com` / `pocketgamer.com` / `beebom.com` / `destructoid.com` / `tryhardguides.com` —— 这些通用媒体对**每个**游戏都写 codes 页，按总数分档会把 5/5 条全判「竞争已起」，误杀最该做的标的",
    "通用站数仍如实记在 `domains` / `hosts` 里（那是事实），只是**不参与分档**；`dedicated` / `dedicatedHosts` 才是判据",
    "🛑 2026-09-25 结构版本：v2 = 专用站口径（`dedicated`）。v1 记录（无 `dedicated`、open 按域名总数分档）与新口径**不可比** → 一律当**未测**，不等 7 天 TTL 就作废重测（缓存文件由 `_v` 整体作废；已烘进 `games.json` 的旧记录由前端 `compRoom` 同一判定拦住）",
    "🛑 2026-09-25 取样范围修正：旧版只测「拿不到官方上线日」的条目，结果**最需要核查的新游戏反而被跳过**（有上线日 → 跳过 → 竞争项被上线时长推断接管 → 白送满分，Dressmaker 事故）。现在「无上线日 **或** 上线 ≤ `maxAgeDays`（默认 180 天）」都测",
    "🛑 2026-09-25 加**需求门槛**（方案 A）：上面那两类还要再满足 `minVisits 1e6`（Roblox 终身访问）/ `minPlaying 100` 或 `minReviews 100`（Steam）/ `minRatings 1000`（手游）才测。原因：线上 1115 条里需要实测的有 950 条，而 DDG 通道每轮只成功约 2 条 → 铺满要 20 天，期间 950 条长期「竞争未测（不给总分）」。加门槛后降到约 151 条（Brave 1 天 / DDG 3 天）。**低需求条目因此会长期停在「未测」——这是刻意的取舍，不是故障**",
    "🆕 `g.serp.competitorFirstSeen` ＝ 前十**专用站**的 Wayback CDX 最早快照（**下界**：未被收录的域名查不到，如 `dressmaker.wiki`）。前端据此算 `ourLagDays`（我们比首个专站晚了多少）→ **>30 天直接判「我们晚了」**；查不到就跳过，不猜",
    "查询词固定为「<游戏名> codes」：它是最值钱的长尾，也是竞争最先被占的位置",
    "自动通道默认走 DuckDuckGo 作代理（实测限流很紧，常返回反爬页）；人工核查建议看 Google —— 两者数字会略有差异",
    "测失败（限流 / 挑战页 / 页面结构变化）不写缓存，该条目保持「未测」—— 限流不等于没有竞争",
    "🛑 「专用站=0」不是无条件的好消息：**前十 6+ 家全是通用媒体 + 需求顶级（demand≥80）= 大作形态的饱和**（通用媒体只给有量的游戏写 codes 页）。前端对这种组合直接判「通用媒体已垄断」，不再当空位",
  ],
  note: "人工核查（config.json 的 games.competition）优先级仍高于它：人看一眼比机器数域名更准。人工核查时也请只数「**专为该游戏建的站**」。",
};

/**
 * 取一次 SERP 的原始主机名列表（未去噪、未去重）。
 * @throws 解析不出结果页结构时抛错（**由调用方决定不写缓存**）
 */
async function serpHosts(query, c) {
  const provider = String(c.provider || "ddg").toLowerCase();
  if (provider === "brave") return braveHosts(query, c);
  if (provider !== "ddg") throw new Error("未知 provider：" + provider + "（只认 ddg / brave）");
  return ddgHosts(query, c);
}

/**
 * ⚠️ **可选通道**：Brave Search API —— 稳定、有 JSON，但**要绑卡**（免费计划只验证身份、不扣款）。
 *
 * 🛑 2026-09-25 核实并更正（此前这里写的是"免费额度 2,000 次/月"，**那是过时信息，别再照着抄**）：
 *    官方现价 `Search $5 / 1,000 次请求`，所有套餐「每月 $5 免费额度」自动到账
 *    → 免费层实际约 **1,000 次/月**，且 **FAQ 明确要求绑定信用卡**。
 *    （网上"2,000 次免绑卡"是旧政策：2026-01 的博客仍那样写，2026-05 的记录已与官方页面一致。）
 *
 * 📊 本项目用量（2026-09-25 估算）：稳态 ≈ **780 次/月**（建站推荐 168 ÷ 7 天 TTL + 潜伏 25 ÷ 14 天 TTL
 *    ≈ 26 条/天）→ 占免费额度 **78%**，几乎没有余量。
 *    → 所以**默认不推荐换 Brave**：DDG 通道每轮约 2 条 × 24 轮 = **48 条/天**，已覆盖 26 条/天的稳态需求，
 *      代价只是**首次铺满约 4 天**（需求门槛之前是 20 天，方案 A 已把它压下来）。
 *    什么时候值得换：需实测条目涨到 300+，或首次铺满的时间变得不可接受。
 *
 * 需要环境变量 `BRAVE_API_KEY`（或用 `serpComp.apiKey`）—— 没配就按失败处理（不写缓存，保持「未测」）。
 */
async function braveHosts(query, c) {
  const key = (c.apiKey || process.env.BRAVE_API_KEY || "").trim();
  if (!key) throw new Error("未配置 BRAVE_API_KEY（provider=brave 需要它；或把 provider 换回 ddg）");
  const r = await fetch("https://api.search.brave.com/res/v1/web/search?count=20&q=" + encodeURIComponent(query), {
    headers: { accept: "application/json", "x-subscription-token": key },
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error("HTTP " + r.status + (r.status === 401 || r.status === 403 ? "（key 无效或额度用尽）" : ""));
  const j = await r.json();
  const hosts = ((j.web && j.web.results) || [])
    .map((x) => { try { return new URL(x.url).href; } catch { return ""; } })
    .filter(Boolean);
  if (!hosts.length) throw new Error("返回里没有结果（查询词太窄或额度受限）");
  return hosts;
}

/**
 * ⚠️ 兜底通道：DuckDuckGo HTML 结果页（零密钥，但**限流很紧**）。
 * 实测 2026-09-24：单 IP 连打时**前 2 次 200、第 3 次起返回 202 反爬页**（约 14KB，无 `result__a`）。
 * 所以它只适合"每轮少量 + 长间隔"，成功率高度依赖当时的 IP 与配额；
 * 失败会被记成 failures 并保持「未测」（**绝不写负缓存**）。
 */
async function bingHosts(query, c) {
  const r = await fetch("https://www.bing.com/search?setlang=en-US&cc=US&count=15&q=" + encodeURIComponent(query), {
    headers: {
      "user-agent": UA,
      "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "accept-language": "en-US,en;q=0.9",
    },
    signal: AbortSignal.timeout((c && c.timeoutMs) || 18000),
  });
  if (!r.ok) throw new Error("Bing HTTP " + r.status);
  const html = await r.text();
  const hosts = [];
  // 1) 提取 Bing cite / a[href^="http"] 结果（含 u=a1aHR0c... 编码跳转与直连 href）
  for (const m of html.matchAll(/<li[^>]+class="[^"]*\bb_algo\b[^"]*"[\s\S]*?<a[^>]+href="([^"]+)"/gi)) {
    let raw = m[1].replace(/&amp;/g, "&");
    try {
      if (/bing\.com\/ck\/a/i.test(raw)) {
        const uParam = new URL(raw).searchParams.get("u") || "";
        if (uParam.startsWith("a1")) {
          const b64 = uParam.slice(2).replace(/-/g, "+").replace(/_/g, "/");
          raw = Buffer.from(b64, "base64").toString("utf8");
        }
      }
      const u = new URL(raw);
      const h = u.hostname.toLowerCase();
      if (/^https?:$/i.test(u.protocol) && !/(^|\.)(bing\.com|microsoft\.com|msn\.com|live\.com)$/.test(h)) {
        hosts.push(u.href);
      }
    } catch { /* ignore */ }
  }
  if (!hosts.length) throw new Error("Bing 结果页未解析出有效外链");
  return hosts;
}

async function yahooHosts(query, c) {
  const r = await fetch("https://search.yahoo.com/search?p=" + encodeURIComponent(query), {
    headers: { "user-agent": UA, "accept-language": "en-US,en;q=0.9" },
    signal: AbortSignal.timeout((c && c.timeoutMs) || 20000),
  });
  if (!r.ok) throw new Error("Yahoo HTTP " + r.status);
  const html = await r.text();
  const hosts = [];
  for (const m of html.matchAll(/RU=(https?%3A%2F%2F[^/"'&]+[^/]*)\/RK=/gi)) {
    try {
      const u = decodeURIComponent(m[1]);
      const h = new URL(u).hostname.toLowerCase();
      if (!/(^|\.)(yahoo\.com|bing\.com|microsoft\.com|s\.yimg\.com)$/.test(h)) {
        hosts.push(new URL(u).href);
      }
    } catch { /* ignore */ }
  }
  if (!hosts.length) throw new Error("Yahoo 结果页未解析出有效外链");
  return hosts;
}

export async function fetchSerpTopUrls(query, c = {}) {
  return ddgHosts(query, c);
}

async function ddgHosts(query, c = {}) {
  let ddgErr = null;
  try {
    const r = await fetch(DDG + encodeURIComponent(query), {
      headers: { "user-agent": UA, "accept-language": "en-US,en;q=0.9" },
      signal: AbortSignal.timeout(c.timeoutMs || 16000),
    });
    if (!r.ok) throw new Error("HTTP " + r.status + (r.status === 202 ? "（被限流/反爬页）" : ""));
    const html = await r.text();
    if (!/result__a/.test(html)) {
      if (/no results/i.test(html)) return [];
      throw new Error("结果页结构变了/被挑战（" + html.length + "B）");
    }
    const hosts = [];
    for (const m of html.matchAll(/uddg=([^&"']+)/g)) {
      try { hosts.push(new URL(decodeURIComponent(m[1])).href); } catch { /* 解不开的链接直接丢 */ }
    }
    if (!hosts.length) throw new Error("结果页里没解析出链接（结构可能变了）");
    return hosts;
  } catch (e) {
    ddgErr = e;
  }
  // DDG 触发 202 挑战或连接重置时，依次无缝回退 Bing 与 Yahoo
  try {
    return await bingHosts(query, c);
  } catch {
    try {
      return await yahooHosts(query, c);
    } catch {
      throw ddgErr;
    }
  }
}

/**
 * 主机名列表 → 测量结果（只数前 topN 个独立站点，对齐"数前十"的口径）。
 * 🛑 分档（`open`）用 **专用站数**，不是独立域名总数 —— 见 BANDS 上的口径说明。
 *    两个数都留下：`domains`/`hosts` 是原始事实（含通用媒体），`dedicated`/`dedicatedHosts` 才是判据。
 */
function measure(hosts, c, name) {
  const topN = c.topN || 10;
  const sites = []; let homepages = 0, innerPages = 0;
  for (const h of hosts) {
    let host = h, isHome = false;
    if (/^https?:\/\//i.test(String(h || ""))) { try { const u = new URL(h); host = u.host; isHome = !u.pathname || u.pathname === "/"; } catch { host = h; } }
    const s = siteOf(host);
    if (!s || NOISE.test(s) || sites.includes(s)) continue;
    sites.push(s);
    if (isHome) homepages++; else innerPages++;
    if (sites.length >= topN) break;
  }
  const dedicated = sites.filter((s) => isDedicatedSite(s, name));
  return {
    domains: sites.length,                    // 前十独立域名总数（含通用游戏媒体）
    hosts: sites,
    dedicated: dedicated.length,              // 其中"专为这个游戏建的站"（已排除平台自指域名）
    dedicatedHosts: dedicated,
    ownExcluded: sites.filter((s) => PLATFORM_OWN.has(s)),   // 被排除的平台 / 官方域名（如实留痕）
    open: bandOf(dedicated.length),           // 🛑 分档输入 = 专用站数
    homepages,
    innerPages,
    shape: dedicated.length === 0 && homepages <= 1 ? "beatable" : dedicated.length >= 3 ? "saturated" : "contested",
  };
}

/**
 * 从一条 SERP 记录里**重算**竞争字段（🆕 2026-09-25）。
 *
 * 为什么需要：`dedicated` / `open` 是写记录时算好的标量，但口径改过（专用站定义、平台自指域名）
 * → 旧记录里的标量会失真。而 `hosts` / `dedicatedHosts` 是**原始事实**，可以随时重算：
 * 凡是消费这条记录的地方（潜伏评分、前端 compRoom）都该用 `deriveComp()`，而不是直接读标量。
 * 这样口径修正立刻生效，不必等 7 天 TTL 重测（实测事故：`Roblox` 靠 roblox.com 拿下 75 分排第一）。
 */
export function deriveComp(rec) {
  if (!rec) return null;
  const hosts = rec.hosts || [];
  const dedRaw = rec.dedicatedHosts || [];
  const ded = dedRaw.filter((h) => !PLATFORM_OWN.has(h));
  const own = dedRaw.filter((h) => PLATFORM_OWN.has(h));
  if (!dedRaw.length && rec.dedicated == null) return Object.assign({}, rec, { dedicated: null, open: null, ownExcluded: own });
  const n = dedRaw.length ? ded.length : rec.dedicated;
  return Object.assign({}, rec, {
    domains: rec.domains == null ? hosts.length : rec.domains,
    dedicated: n,
    dedicatedHosts: dedRaw.length ? ded : [],
    ownExcluded: own,
    open: bandOf(n),
    shape: rec.shape || (n === 0 && (rec.homepages || 0) <= 1 ? "beatable" : n >= 3 ? "saturated" : "contested"),
  });
}

/**
 * Wayback CDX：某域名**最早一次快照**的日期（YYYY-MM-DD）。
 * 用途：估计"首个专站是什么时候出现的" → 前端算 `ourLagDays = 我们首次发现日 − 这个日期`。
 *
 * 三种返回（必须分清，别混成一种）：
 *   - 有快照 → 日期字符串
 *   - 明确没有快照（`[]` / 只有表头）→ `null`（**是有效测量**："这个域名 Wayback 没收录"，不是失败）
 *   - HTTP 失败 / 超时 → **抛错**（由调用方跳过，不写任何东西）
 */
async function cdxFirstSeen(domain, c) {
  const url = "http://web.archive.org/cdx/search/cdx?url=" + encodeURIComponent(domain) +
    "&output=json&limit=1&fl=timestamp";
  // 🛑 2026-09-25 实测：**批量请求时 Wayback 会大量返回 503 / 超时**
  //    （首轮真实采集：15 次 CDX 只成功 1 次，间隔当时是 1.2s 且无重试）。
  //    所以这里加线性退避重试 + 拉长间隔；仍失败则抛错，由调用方跳过（不猜、不罚）。
  const tries = Math.max(1, c.tries == null ? 2 : c.tries);
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, {
        headers: { "user-agent": UA, accept: "application/json" },
        signal: AbortSignal.timeout(c.timeoutMs || 15000),
      });
      if (r.status === 429 || r.status === 503) throw new Error("HTTP " + r.status + "（Wayback 限流）");
      if (!r.ok) throw new Error("HTTP " + r.status);
      const t = (await r.text()).trim();
      if (!t || t === "[]") return null;                   // 无快照（≠ 失败）
      let j;
      try { j = JSON.parse(t); } catch { throw new Error("CDX 返回不是 JSON（" + t.length + "B）"); }
      const ts = j && j[1] && j[1][0];                     // j[0] 是表头行，j[1] 才是首条记录
      if (!ts || !/^\d{14}$/.test(String(ts))) return null;
      const s = String(ts);
      return s.slice(0, 4) + "-" + s.slice(4, 6) + "-" + s.slice(6, 8);
    } catch (e) {
      lastErr = e;
      if (i < tries - 1) await sleep((c.retryGapMs == null ? 3000 : c.retryGapMs) * (i + 1));
    }
  }
  throw lastErr;
}

/**
 * **单条** SERP 核查（含 CDX 首个专站）—— 主循环与**潜伏清单**共用这一份实现。
 *
 * 2026-09-25 抽出：潜伏清单（未发售条目）也需要"竞争饱和度"，
 *   因为**未发售 ≠ 空位** —— 实测 Dressmaker 在发售前（2026-08 甚至 6 月）就有专站在做。
 *   两条链共用同一份测量逻辑，口径才不会漂。
 *
 * @returns {object} rec（可直接写缓存 / 挂到 `g.serp`）；**抛错 = 测量失败**，调用方不得写缓存
 */
export async function checkDomainSignals(name, { checkCerts = true } = {}) {
  const out = { slug: slugOf(name), dotComFree: null, newCerts: [] };
  if (out.slug.length >= 3 && out.slug.length <= 32) {
    try {
      const rDot = await fetch(`https://rdap.verisign.com/com/v1/domain/${out.slug}.com`, {
        headers: { "user-agent": UA, accept: "application/rdap+json" },
        signal: AbortSignal.timeout(6000),
      });
      if (rDot.status === 404) out.dotComFree = true;
      else if (rDot.status === 200) out.dotComFree = false;
    } catch { /* ignore */ }
  }
  if (checkCerts && out.slug.length >= 5 && out.slug.length <= 28) {
    try {
      const rCrt = await fetch(`https://crt.sh/?q=${encodeURIComponent("%" + out.slug + "%")}&output=json&exclude=expired`, {
        headers: { "user-agent": UA, accept: "application/json" },
        signal: AbortSignal.timeout(7000),
      });
      if (rCrt.ok) {
        const rows = await rCrt.json();
        const sinceIso = new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10);
        const certs = new Set();
        for (const row of Array.isArray(rows) ? rows : []) {
          const cn = String(row?.common_name || "").toLowerCase().replace(/^\*\./, "");
          const nb = String(row?.not_before || "").slice(0, 10);
          if (nb >= sinceIso && cn.includes(out.slug) && !PLATFORM_OWN.has(siteOf(cn))) certs.add(cn);
        }
        out.newCerts = Array.from(certs).slice(0, 5);
      }
    } catch { /* ignore */ }
  }
  return out;
}

export async function checkOneSerp(name, cfg) {
  const c = Object.assign(
    { query: "{q} codes", topN: 10, cdx: { enabled: true, maxDomains: 3, timeoutMs: 15000, gapMs: 1200 } },
    (cfg && cfg.games && cfg.games.serpComp) || {}
  );
  const q = String(c.query || "{q} codes").replace("{q}", name);
  const m = measure(await serpHosts(q, c), c, name);
  const rec = Object.assign({ at: iso(), query: q }, m);
  // 🆕 移植自 new-term-radar/radar/dotcom.py & sidelights.py：免费查精确 .com 是否未注册 + crt.sh 近 7 天新签发证书
  const slug = slugOf(name);
  if (slug.length >= 4 && slug.length <= 32) {
    try {
      const rDot = await fetch(`https://rdap.verisign.com/com/v1/domain/${slug}.com`, {
        headers: { "user-agent": UA, accept: "application/rdap+json" },
        signal: AbortSignal.timeout(8000),
      });
      if (rDot.status === 404) rec.dotComFree = true;
      else if (rDot.status === 200) rec.dotComFree = false;
    } catch { /* 网络超时留空，不猜 */ }
  }
  if (slug.length >= 5 && slug.length <= 28) {
    try {
      const rCrt = await fetch(`https://crt.sh/?q=${encodeURIComponent("%" + slug + "%")}&output=json&exclude=expired`, {
        headers: { "user-agent": UA, accept: "application/json" },
        signal: AbortSignal.timeout(10000),
      });
      if (rCrt.ok) {
        const rows = await rCrt.json();
        const sinceIso = new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10);
        const certs = new Set();
        for (const row of Array.isArray(rows) ? rows : []) {
          const cn = String(row?.common_name || "").toLowerCase().replace(/^\*\./, "");
          const nb = String(row?.not_before || "").slice(0, 10);
          if (nb >= sinceIso && cn.includes(slug) && !PLATFORM_OWN.has(siteOf(cn))) certs.add(cn);
        }
        rec.newCerts = Array.from(certs).slice(0, 5);
      }
    } catch { /* crt.sh 限流频繁，跳过不报错 */ }
  }
  // 🛑 CDX 只查**专用站**（`dedicatedHosts`）—— 我们要回答的是"**第一个为这个游戏建的站**
  //    什么时候出现"，通用媒体站（progameguides 等）的首次快照没有意义（它们对所有游戏都有页）。
  //    附带收益：请求量大降（多数条目的专用站是 0~1 个），Wayback 的限流压力随之变小。
  //    没有专用站 → 完全不查 CDX（正确：没人专门做，就不存在"我们晚了"）。
  if (c.cdx && c.cdx.enabled !== false && (m.dedicatedHosts || []).length) {
    const seen = [];
    for (const d of (m.dedicatedHosts || []).slice(0, c.cdx.maxDomains || 3)) {
      try {
        const at = await cdxFirstSeen(d, c.cdx);
        if (at) seen.push({ domain: d, at });
      } catch (e) {
        log("dim", `      CDX ${d} 跳过（不猜）：${e.message}`);
      }
      await sleep(c.cdx.gapMs || 1200);
    }
    if (seen.length) {
      seen.sort((a, b) => String(a.at).localeCompare(String(b.at)));
      rec.competitorFirstSeen = seen[0].at;              // 最早 = 首个专站出现日（**下界**）
      rec.competitorSeenList = seen;
    }
  }
  return rec;
}

/**
 * 给"竞争项本来只能标未测"的条目做自动 SERP 核查，结果写进 `g.serp`。
 *
 * 有界：每轮最多 `maxPerRun` 次请求（默认 12）+ 间隔 `gapMs`（默认 3s）+ 成功后缓存 `ttlDays` 天。
 * 缓存里**只放测成功的**；过期条目会在预算内重测，重测不到就继续显示「未测」。
 *
 * @returns {{tested:number, ok:number, failed:number, cached:number}}
 */
export async function enrichSerpComp(items, cfg) {
  const c = Object.assign(
    {
      enabled: true, maxPerRun: 12, ttlDays: 7, gapMs: 3000, query: "{q} codes", topN: 10,
      onlyUnknownAge: true,   // 保留：无官方上线日的条目一律测（它们本来只能标未测）
      maxAgeDays: 180,        // 🆕 2026-09-25：抢首发区间（上线 ≤180 天）**也要测**
      cdx: { enabled: true, maxDomains: 3, timeoutMs: 15000, gapMs: 1200 },
    },
    (cfg && cfg.games && cfg.games.serpComp) || {}
  );
  const out = { tested: 0, ok: 0, failed: 0, cached: 0, firstSeen: 0 };
  if (!c.enabled) return out;

  const file = dataPath(cfg, ".serp-cache.json");
  // 🛑 结构版本（2026-09-25）：v2 = 专用站口径（dedicated / dedicatedHosts，open 按专用站分档）。
  //    v1 条目（open 按独立域名总数分档、无 dedicated 字段）与新口径不可比 → 主动作废重测，
  //    不等 7 天 TTL —— 实测线上 46 条缓存里混着 9-24 的旧口径数据仍在参与计分。
  //    `_v` 是保留键：清理循环与命中判定都要跳过它；watchlist 侧共用同一份缓存、同一套版本判定
  //    （版本号定义在文件顶部的 SERP_CACHE_VERSION / isCurrentSerpRecord，单一事实源）。
  let cache = readJson(file, {}) || {};
  let versionDropped = 0;
  let versionStamped = false;
  if (cache._v !== SERP_CACHE_VERSION) {
    for (const [k, v] of Object.entries(cache)) {
      if (k === "_v") continue;
      // 只作废**旧口径记录**（无 dedicated 字段）；已经是当前口径的记录留着 ——
      // 它们虽然是"没有版本号时代"写进去的，但形状已经是 v2，扔掉等于白扔已花掉的请求配额
      // （线上实测：46 条缓存里 27 条旧口径、19 条已是当前口径）。
      if (isCurrentSerpRecord(v)) continue;
      delete cache[k];
      versionDropped++;
    }
    cache._v = SERP_CACHE_VERSION;
    versionStamped = true;
  }
  const now = Date.now();
  const ttl = (c.ttlDays || 7) * 86400000;

  const keyOf = (name) => String(name || "").trim().toLowerCase();
  const demandOf = (g) => {
    const st = g.stats || {};
    return st.visits ?? st.playing ?? st.ratings ?? st.reviews ?? 0;
  };
  const ageDaysOf = (g) => {
    const cr = (g.stats && g.stats.created) || g.srcCreated;
    if (!cr) return null;
    const d = (Date.now() - new Date(cr).getTime()) / 86400000;
    return isFinite(d) ? d : null;
  };
  /**
   * 需求是否过实测门槛（🆕 2026-09-25，方案 A）。
   * 🛑 为什么必须有它：线上 `games.json` 1115 条里，「无上线日 403 + 抢首发区间 547」= **950 条**
   *    都需要实测，而 DDG 通道每轮只成功约 2 条 → 铺满要 **475 轮 ≈ 20 天**，
   *    期间会有 950 条长期挂在「竞争未测（不给总分）」，等于把推荐页打瘫。
   *    加门槛后（默认档）需实测降到 **约 151 条** → Brave 1 天 / DDG 3 天铺满。
   * 阈值按平台分开（数量级差 4~6 倍，绝不能共用一条线）：
   *   Roblox 终身访问 ≥ `minVisits` · Steam 在线 ≥ `minPlaying` 或评价数 ≥ `minReviews` · 手游评分人数 ≥ `minRatings`
   */
  const overDemand = (g) => {
    const st = g.stats || {};
    const p = st.platform || (st.visits != null ? "roblox" : "none");
    if (p === "steam") {
      return (st.playing == null ? 0 : st.playing) >= (c.minPlaying == null ? 100 : c.minPlaying) ||
        (st.reviews == null ? 0 : st.reviews) >= (c.minReviews == null ? 100 : c.minReviews);
    }
    if (p === "ios" || p === "android") {
      return (st.ratings == null ? 0 : st.ratings) >= (c.minRatings == null ? 1000 : c.minRatings);
    }
    if (p === "roblox") {
      return (st.visits == null ? 0 : st.visits) >= (c.minVisits == null ? 1e6 : c.minVisits);
    }
    // 🛑 无官方数据的条目（platform none，实测 449 条）：**拿不到任何需求数字**，
    //    按上面的口径它们永远过不了门槛 → 永久「未测」死角。
    //    而这里面恰恰有真游戏（实测样本：`aion 2` / `fire emblem` / `horizon forbidden west`）。
    //    → 改用**内容面**当门槛：有 ≥ `minWords`（默认 3）个可做词 = 有东西可写，才值得查竞争。
    if (g.src === "poki" || g.src === "crazygames" || (g.src === "itch" && /popular|top-rated|hot/i.test(String(g.srcList || "")))) return true;
    return (g.words || []).length >= (c.minWords == null ? 3 : c.minWords);
  };

  /**
   * 哪些条目需要实测？
   *   - 拿不到官方上线日 → 只能靠实测（旧行为，安卓）
   *   - **抢首发区间（≤ maxAgeDays）→ 也测**（🆕 2026-09-25，见文件头第 2 条护栏）
   *   - 其余（>maxAgeDays 的老条目）已有 age 推断可用，不重复花请求
   * 🆕 上面两类都要**再过一道需求门槛**（`overDemand`）—— 低需求的长尾不值得占稀缺的请求配额。
   *    `onlyUnknownAge: false` 可退回"全部测"，仅调试用。
   */
  const CLASSIC_OLD_GAME_RE = /\b(subnautica|nier\s*:?\s*automata|graveyard keeper|red dead redemption|beat saber|iracing|codenames|stardew valley|terraria|hollow knight|celeste|hades|dead cells|cuphead|undertale|witcher 3|skyrim|fallout 4|dark souls|sekiro|bloodborne|elden ring|cyberpunk 2077|baldur'?s gate 3)\b/i;

  const needSerp = (g) => {
    const nm = String(g.name || "").trim();
    if (!nm || AAA_FRANCHISES.test(nm) || CLASSIC_OLD_GAME_RE.test(nm)) return false;
    // 🆕 纯消消乐 / 无攻略需求的手游直接跳过 SERP，把稀缺配额留给 itch / Steam / Roblox 三大主渠道
    if (MATCH3_NO_GUIDE_RE.test(nm) && (g.src === "appstore" || g.src === "googleplay" || !(g.words || []).length)) return false;
    const a = ageDaysOf(g);
    const maxAge = Math.min(120, c.maxAgeDays == null ? 120 : c.maxAgeDays);
    // 🛑 严禁已上线超过 maxAge 天（如 2010~2024 年的老游戏）无视年龄霸占每轮稀缺 SERP 配额！
    if (a != null && a > maxAge) {
      return c.onlyUnknownAge === false;
    }
    if (evaluateSustainedDemand(g.cmp).ok) return true;
    if (a != null && a <= (c.minAgeDays == null ? 7 : c.minAgeDays)) {
      return (g.words || []).length >= (c.minWords == null ? 3 : c.minWords) || overDemand(g);
    }
    return overDemand(g);
  };

  // 🛑 版本作废要落到**条目上**，不能只清缓存文件：`g.serp` 是上一轮已经写进 games.json 的
  //    记录，不清掉它，前端 compRoom 那道判定就得永远替后端兜底（也会让 doctor 一直报旧口径）。
  //    清掉之后，本轮过门槛的会被重测；没过门槛的保持「未测」—— 这正是"作废"该有的样子。
  let itemDropped = 0;
  for (const g of items || []) {
    if (g && g.serp && !isCurrentSerpRecord(g.serp)) { delete g.serp; itemDropped++; }
  }
  if (itemDropped) log("dim", `    清除条目上的旧口径竞争记录 ${itemDropped} 条（等重测补齐）`);

  const todo = [];
  for (const g of items || []) {
    if (!g || !g.name) continue;
    const k = keyOf(g.name);
    const hit = cache[k];
    // 🛑 旧口径（v1）记录不当命中：版本升级清的是**缓存文件**，而同样的旧记录可能已经写进了
    //    games.json 的条目（前端 compRoom 有同一道判定）；这里再拦一次，两条腿口径才一致。
    const fresh = hit && hit.at && now - new Date(hit.at).getTime() < ttl && isCurrentSerpRecord(hit);
    if (fresh) { g.serp = hit; out.cached++; continue; }     // 命中缓存 → 直接挂上，不发请求
    if (!needSerp(g)) continue;
    todo.push(g);
  }
  // 🛑 排序 = 测了会不会改变行动（2026-09-25 再修）：
  //    过饱和（亿级需求）的老条目即便测出来也几乎必然「通用媒体已垄断」→ 只从「未测」变「否」，不改变任何行动；
  //    而未过饱和的老条目，测出来的竞争分**直接决定它能不能进可做档**。
  //    实测教训：只按 demand 排序时，12 条/轮的配额第一轮就被 Adopt Me! / Blox Fruits / Piggy 这类巨头吃光，
  //    而真正靠「年龄猜竞争」撑在可做档的条目（如 mall game 66 分排推荐第二）永远轮不到。
  const saturated = (g) => {
    const st = g.stats || {};
    return (st.visits != null && st.visits >= 1e8) || (st.ratings != null && st.ratings >= 1e7);
  };
  const isFreshCandidate = (g) => {
    const a = ageDaysOf(g);
    if (a != null && a <= 21) return true;
    if (g.first && (now - new Date(g.first).getTime()) / 86400000 <= 14) return true;
    return false;
  };
  const isCoreChannel = (g) => (g.src === "roblox" || g.src === "steam" || g.src === "itch") ? 1 : 0;
  const hasSust = (g) => evaluateSustainedDemand(g.cmp).ok ? 1 : 0;
  todo.sort((a, b) =>
    (saturated(a) ? 1 : 0) - (saturated(b) ? 1 : 0) ||
    (isCoreChannel(b) - isCoreChannel(a)) ||
    (isFreshCandidate(b) ? 1 : 0) - (isFreshCandidate(a) ? 1 : 0) ||
    (hasSust(b) - hasSust(a)) ||
    demandOf(b) - demandOf(a)
  );

  const runCap = cfg._serpMaxPerRun != null
    ? Number(cfg._serpMaxPerRun)
    : (todo.some((x) => hasSust(x)) ? Math.max(20, c.maxPerRun || 12) : (c.maxPerRun || 12));
  for (const g of todo.slice(0, runCap)) {
    out.tested++;
    try {
      const rec = await checkOneSerp(g.name, cfg);
      cache[keyOf(g.name)] = rec;
      g.serp = rec;
      out.ok++;
      if (rec.competitorFirstSeen) out.firstSeen++;
      log("dim", `    SERP ${g.name}：独立域名 ${rec.domains} → 竞争档 ${rec.open}（${(rec.hosts || []).slice(0, 3).join(" · ") || "无人占位"}）` +
        (rec.competitorFirstSeen ? `；首个专站最早快照 ${rec.competitorFirstSeen}` : "；首个专站日期未取得（下界缺失，不猜）"));
    } catch (e) {
      // 🛑 失败一律不写缓存：限流/挑战 ≠ 没有竞争（写进去就成了负缓存）
      out.failed++;
      log("warn", `    SERP ${g.name} 失败（保持「未测」，不写缓存）：${e.message}`);
    }
    await sleep(cfg._serpMaxPerRun && cfg._serpMaxPerRun >= 30 ? 2200 : (c.gapMs || 3000));
  }

  // 清掉长期用不到的条目（列表 30 天滚动，缓存留 60 天足够）
  let dropped = 0;
  for (const [k, v] of Object.entries(cache)) {
    if (k === "_v") continue;
    if (!v || !v.at || now - new Date(v.at).getTime() > 60 * 86400000) { delete cache[k]; dropped++; }
  }
  if (versionDropped) log("dim", `    SERP 缓存版本对齐 v${SERP_CACHE_VERSION}：作废旧口径条目 ${versionDropped} 个（1~2 轮内重测补齐）`);
  if (out.ok || dropped || versionStamped) writeJson(file, cache, true);
  return out;
}

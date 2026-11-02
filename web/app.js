/* Keyword Radar 看板：纯静态，读 data/*.json 渲染 */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function fmtVol(v) {
    if (!v) return "—";
    if (v >= 1e6) return v / 1e6 + "M";
    if (v >= 1e3) return v / 1e3 + "K";
    return String(v);
  }
  /**
   * 计数专用格式化：**必须把 0 和"未取得"分开**。
   * fmtVol(0) 会返回 "—"，而 0（真的没人玩/没有评价）和 null（没抓到）是完全不同的结论 ——
   * 数据层已经严格区分（缺失写 null），展示层不能又给混回去。
   */
  function fmtCount(v) {
    if (v == null) return "未取得";
    if (v === 0) return "0";
    return fmtVol(v);
  }
  function rel(iso) {
    if (!iso) return "";
    var m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    if (m < 1) return "刚刚";
    if (m < 60) return m + " 分钟前";
    if (m < 1440) return Math.round(m / 60) + " 小时前";
    return Math.round(m / 1440) + " 天前";
  }
  function fetchJson(u) {
    return fetch(u, { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error(r.status);
      return r.json();
    });
  }

  // ── 平滑曲线 ──
  function smoothPath(pts) {
    if (pts.length < 3) return "M" + pts.map(function (p) { return p[0] + "," + p[1]; }).join("L");
    var d = "M" + pts[0][0] + "," + pts[0][1];
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[Math.max(0, i - 1)], p1 = pts[i],
          p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
      d += "C" + (p1[0] + (p2[0] - p0[0]) / 6) + "," + (p1[1] + (p2[1] - p0[1]) / 6) +
           " " + (p2[0] - (p3[0] - p1[0]) / 6) + "," + (p2[1] - (p3[1] - p1[1]) / 6) +
           " " + p2[0] + "," + p2[1];
    }
    return d;
  }
  var _n = 0;
  function sparkSvg(series, color) {
    var W = 260, H = 64, n = series.length;
    if (n < 2) return "";
    var gid = "gr" + _n++;
    var mx = Math.max.apply(null, series), mn = Math.min.apply(null, series);
    var span = mx - mn || 1;
    var pts = series.map(function (v, i) {
      return [(i / (n - 1)) * W, H - 6 - ((v - mn) / span) * (H - 14)];
    });
    var line = smoothPath(pts);
    var area = line + "L" + W + "," + H + "L0," + H + "Z";
    var c = color || "#4f9cf9";
    return (
      '<svg class="spark" viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="none">' +
      '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="' + c + '" stop-opacity="0.35"/>' +
      '<stop offset="1" stop-color="' + c + '" stop-opacity="0.02"/></linearGradient></defs>' +
      '<path fill="url(#' + gid + ')" d="' + area + '"/>' +
      '<path fill="none" stroke="' + c + '" stroke-width="2" d="' + line + '"/></svg>'
    );
  }

  // ══════════════════════════════════════════════════════════════════════
  // 🔁 复启中：「vs 基准词（GPTs）」同尺度对比（2026-09-24 首版 → 当日停用 → 2026-09-27 复启待校准）
  //
  // 首版实测（2026-09-24，36 条）：**2/3 算出来是 0**（24 条），而"0"里混着两种完全不同的东西：
  //   ① 该词这 7 天真的没有可报告数据 —— 实测 `Fishing Inc` **单独取也没有数据** = "这游戏已经凉了"，不是尺度问题；
  //   ② 有数据，但被共享尺度的**整数刻度**取整成 0。
  //   → 当时整口径停用（`compareYardstick.enabled: false`），代码保留在 `src/lib/interest.mjs`。
  //
  // 2026-09-27 复启（开关打开）：`GPTs` 在 Trends 里的均值只有 **1**（同期 `online games` 37 · `free games` 63），
  //   即它是**最小**的锚、不会把条目整体压平 → 先复启拿真实的「× GPTs」分布，**阈值与"0 怎么读"按数据再定**。
  // 🛑 两条旧结论仍然有效，别丢：
  //   ① **不要拿 0 当硬否决** —— 0 里混着"真没数据"与"被取整"，错杀小游戏的代价最大（我们盯的就是小游戏）；
  //   ② 分母是整数刻度的词 → 低端精度粗（±1 单位 ≈ ±100%）→ 判定请用**分档**，不要用 `0.1×` 这种小数。
  //
  // 💡 顺带发现的真问题（比基准词更有价值）：① 那就是**"已经凉了"的信号**，但它不需要基准词也能测 ——
  //   刷新条目自己的曲线即可（卡片的曲线是**发现那一刻的快照**，`chart_at` 之后从不更新）。
  // ══════════════════════════════════════════════════════════════════════

  // ── 状态 ──
  var state = {
    tab: "pick", geo: "ALL", cat: "all", vol: 0, growth: 0,
    noise: false, watch: false, q: "", rowsShown: 200, poolQ: "", gameSort: "first", pick: "all", pickSort: "verdict", pickQ: "",
    gsrc: "all",
    watchSort: "assess", watchSrc: "all", watchQ: "", watchTba: false, aiSrc: "all", aiCat: "all", aiSort: "default", aiQ: "",
  };
  var trends = null, history = null, games = null, pool = null, poolIndex = null, watch = null;
  var CATS = {}, GEOS = [];

  // ── 数据新鲜度：三份产物各自的"更新于"都显示在页头 ──
  // 用户关心的是"我现在看到的是不是最新的"：热词来自 trends.json，雷达来自 games.json，
  // 潜伏列表来自 watchlist.json —— 它们是**三份独立产物**，时间戳必须分别显示，不能只给一个。
  var FRESH = {};
  function renderFresh() {
    var el = $("fresh-extra");
    if (!el) return;
    var bits = [];
    if (FRESH.games) bits.push("雷达 " + rel(FRESH.games));
    if (FRESH.watch) bits.push("潜伏 " + rel(FRESH.watch));
    if (FRESH.ai) bits.push("AI " + rel(FRESH.ai));
    el.textContent = bits.length ? " · " + bits.join(" · ") : "";
  }
  // ── 🆕 2026-10-03 自动刷新：从书签打开就够了，页面自己跟上新数据（用户口径）──
  // 背景：页面是"打开那一刻拉一次"，采集跑完（每小时 :20 起、约 8~13 分钟）不会自己变；
  //   用户想从书签一直开着看 → 需要页面自己发现"新一轮数据已经落盘"再重载。
  // 🛑 探针用 `data/.state.json`（**100 字节**）：它的 `lastRun` 由 `collect.mjs` 的第 5 步
  //   （收尾）写入 → "它变了"= 这一轮所有产物都已经写完了 → 此刻重载一定拿到新数据。
  //   被否掉的两个方案：① 拿 `games.json`（**5.1MB**）/ `watchlist.json`（366KB）当探针 ——
  //   每 3 分钟为看一个时间戳去下载+解析整份产物，纯浪费；② 每 N 分钟无脑 reload ——
  //   会把正在看的列表滚回顶部，还可能反复重载同一份旧数据（用户看不出"为什么用不掉"）。
  var AUTO = { everyMs: 3 * 60 * 1000, probe: "data/.state.json", key: "lastRun" };
  var _auto = { base: null, at: null, fails: 0 };
  function renderAutoFresh() {
    var el = $("auto-fresh");
    if (!el) return;
    if (!_auto.at) { el.textContent = ""; return; }
    el.textContent = " · 自动刷新已就绪（上次检查 " + rel(new Date(_auto.at).toISOString()) + "）" +
      (_auto.fails ? " · ⚠ 连续失败 " + _auto.fails + " 次（服务在重启？）" : "");
  }
  /**
   * 探一次"轮次记账文件"。`lastRun` 变了 → 先把原因写进页头，再重载
   * （别让它"莫名闪一下"：用户要能看出这是自动刷新，不是页面崩了）。
   * 失败（服务停了/正在重启）**不改基准、不重载** —— 只计数并如实显示。
   */
  function pollFresh() {
    fetchJson(AUTO.probe).then(function (d) {
      _auto.at = Date.now();
      _auto.fails = 0;
      var now = d && d[AUTO.key];
      if (now && _auto.base && now !== _auto.base) {
        var el = $("auto-fresh");
        if (el) el.textContent = " · 发现新一轮数据（" + rel(now) + "）→ 正在刷新…";
        setTimeout(function () { location.reload(); }, 700);
        return;
      }
      if (now) _auto.base = now;
      renderAutoFresh();
    }).catch(function () {
      _auto.at = Date.now();
      _auto.fails++;
      renderAutoFresh();
    });
  }
  function startAutoRefresh() {
    pollFresh();   // 先记下"当前是哪一轮"，作为对比基准
    setInterval(pollFresh, AUTO.everyMs);
    // 后台页签里定时器会被浏览器节流（≥1 分钟）→ 切回来时补一次，避免"回来了还是旧的"
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && _auto.at && Date.now() - _auto.at > 60000) pollFresh();
    });
    bindScrollMemory();   // 配套：重载不该把滚动位置弄丢（见下）
  }
  /**
   * 🆕 自动刷新的配套：重载之后回到原来的位置。
   * 页签/平台本来就在 URL hash 里（`#games/steam` → 天然可恢复），滚动位置不在，这里补上。
   * 只写 `sessionStorage`（**只对这一个标签页生效**，新开的页签不受影响）；hash 不同则不还原
   * —— 换了页/平台还硬爬回旧位置会让人找不到北。
   * 🛑 前 2 秒不写回：那一刻内容还在渲染，`scrollY` 是被截断的假值，写进去就把真实位置覆盖了。
   */
  function bindScrollMemory() {
    var KEY = "radar:view", ready = false, t = null;
    try {
      var raw = sessionStorage.getItem(KEY);
      var v = raw ? JSON.parse(raw) : null;
      if (v && v.hash === location.hash) setTimeout(function () { window.scrollTo(0, v.y || 0); }, 700);
    } catch (e) { /* 隐私模式下 sessionStorage 可能直接抛错 —— 不影响主流程 */ }
    setTimeout(function () { ready = true; }, 2000);
    window.addEventListener("scroll", function () {
      if (!ready) return;
      clearTimeout(t);
      t = setTimeout(function () {
        try { sessionStorage.setItem(KEY, JSON.stringify({ hash: location.hash, y: Math.round(window.scrollY) })); } catch (e) {}
      }, 250);
    });
  }
  // 对比基准词：来自 config.json 的 trendsCompare，由 trends.json 透出
  // 所有点出去的 Google Trends 链接都会带上它，形成"该词 vs 基准词"的对比图
  /**
   * 「× 基准词」徽标（2026-09-27 复启后让共测数据在卡片上可见）。
   * 🛑 两条 2026-09-24 的实测结论必须体现在显示上：
   *   ① `ratioPeak === 0` **不写成「0 倍需求」** —— 0 里混着「该词这 7 天真的没有可报告数据（已凉）」
   *      与「有数据但被共享尺度的整数刻度取整成 0」两类，都不是可靠的否决依据（错杀小游戏代价最大）；
   *   ② 分母是整数刻度的词 → 低端精度很粗（±1 单位 ≈ ±100%）→ 只给**分档**，不给小数阈值。
   */
  /**
   * 共测覆盖率（2026-09-29 新增）。
   * 为什么：用户明明看到 269 条已有值，却在 3000 条列表里**找不到任何一张有值的卡** —— 进度不可见。
   * 分母取「有曲线」的条目：那是共测能被测的池子（**精确资格判定在 `src/lib/interest.mjs` 的 enrichCompare**，
   * 这里只做粗口径进度显示、不复制那条公式）。没曲线的条目要先等雷达采到曲线才会轮到。
   */
  function cmpCoverage() {
    if (!COMPARE || !games || !games.items) return "";
    var done = 0, pool = 0;
    for (var i = 0; i < games.items.length; i++) {
      var g = games.items[i];
      if (g.cmp) done++;
      if ((g.series || []).length > 1) pool++;
    }
    if (!pool) return "";
    return " · 共测覆盖 " + done + "/" + pool + "（" + Math.round((done / pool) * 100) + "%，按分数排队 · 每轮 40 条）";
  }
  var CLIENT_GAME_TOKEN_RE = /\b(simulator|tycoon|rpg|mmorpg|online|remastered|remake|edition|chronicles|quest|craft|blox|survivors|tactics|defense|idle|protocol|deluxe|vr|playtest|prologue|chapter|wars|warfare|fantasy|dragon|dungeon|knight|knights|zombie|zombies|bizarre|mecha|cyber|pixel|rogue|roguelike|mahjong|solitaire|minesweeper|reversi|cribbage|belote|chess|manager|empire|empires|frontiers|odyssey|origins|legends|saga|tales|arknights|castlevania|subnautica|godzilla|warhammer|pokemon|digimon|persona|elden|souls|melvor|archeage|rell|vox|punk)\b/i;
  function hasStrongGameTokenClient(name) {
    var s = String(name || "").trim();
    if (!s) return false;
    if (CLIENT_GAME_TOKEN_RE.test(s)) return true;
    if (/\b[A-Za-z]+\s+(\d{1,2}|II|III|IV|V|VI|VII|VIII|IX|X)\b/.test(s)) return true;
    if (s.indexOf(":") >= 0 && s.split(/\s+/).length >= 3) return true;
    return false;
  }
  function analyzeCmpClient(c, item) {
    if (!c) return { collision: null, reason: "" };
    if (c.collision) return { collision: c.collision, reason: c.collisionReason || "" };
    var s = c.series || [];
    if (!s.length) return { collision: null, reason: "" };
    var max = Math.max.apply(null, s);
    if (max <= 0) return { collision: null, reason: "" };
    var min = Math.min.apply(null, s);
    var avg = s.reduce(function (a, b) { return a + b; }, 0) / s.length;
    var nz = s.filter(function (v) { return v > 0; }).length;
    var minMax = min / max, avgMax = avg / max, nzRatio = nz / s.length;
    var name = String(c.name || (item && (item.name || item.term)) || "");
    var qUsed = String(c.queryUsed || "");
    var disamb = /\b(game|ai|roblox|steam)\b/i.test(qUsed) && qUsed.toLowerCase() !== name.toLowerCase();
    var strong = hasStrongGameTokenClient(name) || disamb;
    var playing = (item && item.stats && item.stats.playing) || (item && item.players) || 0;
    var visits = (item && item.stats && item.stats.visits) || 0;
    var members = Math.max((item && item.community && item.community.discordMembers) || 0, (item && item.community && item.community.groupMembers) || 0);
    var bigLive = playing >= 2000 || visits >= 5e7 || members >= 50000;
    if (/[+\[\]]/.test(name) && !disamb && nzRatio >= 0.4) return { collision: "generic", reason: "标题含特殊符号(+/[])触发宽泛匹配" };
    if (minMax >= 0.12 && nzRatio >= 0.80 && !strong && !bigLive) return { collision: "generic", reason: "7天无零值高底噪(日常大词撞名)" };
    if (nzRatio >= 0.50 && (avgMax >= 0.24 || (c.ratioPeak || 0) >= 0.5) && !strong && !bigLive) return { collision: "generic", reason: "全周持续高频但无专有游戏词根(日常词组撞名)" };
    if (nz <= 1 && s.length >= 20) return { collision: "single_spike", reason: "7天仅1个采样点非零(单点采样噪点)" };
    return { collision: null, reason: "" };
  }
  function cmpTier(x) {
    if (x == null) return null;
    if (x === 0) return { k: "below", t: "低于锚点（不作否决）" };
    if (x < 1) return { k: "t1", t: "不足 1×" };
    if (x < 3) return { k: "t2", t: "1~3×" };
    if (x < 10) return { k: "t3", t: "3~10×" };
    return { k: "t4", t: "≥10×" };
  }
  function cmpBadge(g) {
    if (!COMPARE) return "";
    var c = g == null ? null : g.cmp;
    if (!c || c.ratioPeak == null) {
      return '<div class="gmeta dim" title="共测：把候选与「' + esc(COMPARE) + '」放进同一次 Trends 请求后比峰值。' +
        '本轮还没测到它（有界限速，覆盖是渐进的）">相对 ' + esc(COMPARE) + '：未测</div>';
    }
    var col = analyzeCmpClient(c, g);
    var tt = cmpTier(c.ratioPeak);
    var zero = c.termPeak === 0 || c.ratioPeak === 0;
    var why = zero
      ? (c.termHasData === false ? "Google 未报告该词（7天零搜索）" : "被整数刻度取整（<0.5%同组峰值）")
      : col.collision === "generic"
        ? "⚠️ 疑似泛词撞名（" + col.reason + "）"
        : col.collision === "single_spike"
          ? "⚠️ 单点采样噪点（仅1时段非零）"
          : tt.t;
    var tip = "峰值 " + c.ratioPeak + "× · 周均 " + (c.ratioAvg == null ? "—" : c.ratioAvg + "×") +
      (c.queryUsed ? " · 查询词：「" + c.queryUsed + "」" : "") +
      "（" + String(c.at || "").slice(0, 10) + " 测）\n同一次 Trends 请求里的共享 0~100 整数刻度" +
      (col.collision ? "\n⚠️ 碰撞检测：" + col.reason : "");
    var dualChart = (c.series && c.series.length > 1 && c.baseSeries && c.baseSeries.length > 1)
      ? '<div style="margin-top:4px;">' + sparkCompare(c.series, c.baseSeries, c.refScale || 0.1) + "</div>"
      : "";
    var cls = zero ? "wk-cmp z" : col.collision ? "wk-cmp warn" : tt.k === "t4" ? "wk-cmp hi" : "wk-cmp";
    return '<div class="gmeta cmp-box" title="' + esc(tip) + '"><span class="' + cls + '">📊 相对 ' + esc(COMPARE) + "：<b>" + esc(c.ratioPeak + "×") +
      '</b> <i class="dim">' + esc(why) + "</i></span>" + dualChart + "</div>";
  }
  var COMPARE = "";
  // 链接里 geo 的缺省值（config.json 的 trendsDefaultGeo），用于"全部地区"视图
  var DEFAULT_GEO = "US";
  // 竞争强度的人工判断（config.json 的 games.competition）。
  // 为什么要它：长尾是否被专用 wiki / 专业站占据，**自动抓不到** —— 只能人去查。
  // 但它恰恰是最能翻转结论的那一项：Slayers 2 自动分 96（体量在可做区间、好评 98.7%、12 个攻略词），
  // 而实测它有 3 个专用 wiki + progameguides 专属 hub，是饱和的。
  // 自动分排它第一、人工判断说别做 —— 所以必须留一个覆盖入口，否则第一个推荐就是错的。
  var MANUAL_COMP = {};

  /**
   * 构造 Google Trends 链接。
   *
   * ⚠️ 必须用新路径 `/explore`，不能用旧的 `/trends/explore`：
   *    实测（同一时刻交替请求、连测两轮结果一致）旧路径对非浏览器客户端稳定返回 429，
   *    新路径稳定返回 200。且新 UI 的相关词面板能看到的词更多。
   *
   * 参数顺序与 Google 自己的链接完全一致：date → geo → q。
   * geo 恒有值 —— 缺 geo 会退回全球口径，与"从某个地区榜单点进来"的上下文不符。
   * q 整体 encodeURIComponent，逗号会编码成 %2C —— 与 Google 自己生成的链接格式一致。
   */
  function exploreUrl(term, geo) {
    var t = String(term == null ? "" : term).trim();
    if (!t) return "https://trends.google.com/explore";
    var g = geo && geo !== "ALL" ? geo : DEFAULT_GEO;
    // 带上对比基准词；同时避免自比（term 本身就是基准词时）出现 "GPTs,GPTs"
    var q = COMPARE && COMPARE.toLowerCase() !== t.toLowerCase() ? t + "," + COMPARE : t;
    return "https://trends.google.com/explore?date=now%207-d&geo=" + encodeURIComponent(g) +
      "&q=" + encodeURIComponent(q);
  }

  /** config.json 会一起发布，所以改 trendsCompare 不必等下一轮采集 */
  function applyCompare(v) {
    if (v === undefined || v === null) return;
    var next = String(v || "");
    if (next === COMPARE) return;
    COMPARE = next;
    if (state.tab === "hot") renderHot();
    else if (state.tab === "games") renderGames();
  }

  /** 一次性应用 config.json 里与 Trends 链接相关的配置 */
  function applyTrendsConfig(cfg) {
    if (!cfg) return;
    var g = String(cfg.trendsDefaultGeo || "").trim().toUpperCase();
    if (g && g !== DEFAULT_GEO) DEFAULT_GEO = g;
    if (cfg.competition && typeof cfg.competition === "object") {
      MANUAL_COMP = {};
      for (var k in cfg.competition) MANUAL_COMP[String(k).toLowerCase().trim()] = cfg.competition[k];
      if (state.tab === "pick") renderPick();
    }
    applyCompare(cfg.trendsCompare);
  }

  /** 取某个游戏的人工竞争判断（大小写/首尾空格无关）。没有则返回 null。 */
  function manualComp(name) {
    return MANUAL_COMP[String(name || "").toLowerCase().trim()] || null;
  }

  function catNames(ids) {
    return (ids || []).map(function (c) { return CATS[c]; }).filter(Boolean).slice(0, 2).join(" · ");
  }
  function trendsLink(q, g) {
    return exploreUrl(q, g);
  }
  function pass(r, v, g) {
    if (state.noise && r.noise) return false;
    if (state.watch && !(r.watch && r.watch.length)) return false;
    if (state.cat !== "all" && (r.cats || []).indexOf(Number(state.cat)) < 0) return false;
    if (state.vol && (v || 0) < state.vol) return false;
    if (state.growth && (g || 0) < state.growth) return false;
    if (state.q && r.q.toLowerCase().indexOf(state.q) < 0) return false;
    return true;
  }
  function relatedOf(q) {
    if (!poolIndex) return [];
    return poolIndex[(q || "").toLowerCase()] || [];
  }

  // ── 筛选条 ──
  function buildBars() {
    var geos = ["ALL"].concat(GEOS);
    $("geo-bar").innerHTML = geos.map(function (g) {
      return '<button data-geo="' + g + '"' + (g === state.geo ? ' class="on"' : "") + ">" +
        (g === "ALL" ? "🌐 全球" : esc(g)) + "</button>";
    }).join("");
    $("cat-bar").innerHTML =
      '<button data-cat="all"' + (state.cat === "all" ? ' class="on"' : "") + ">全部分类</button>" +
      Object.keys(CATS).map(function (c) {
        return '<button data-cat="' + c + '"' + (String(state.cat) === c ? ' class="on"' : "") + ">" + esc(CATS[c]) + "</button>";
      }).join("");
    $("vol-bar").innerHTML = [[0, "全部量"], [20000, "≥2万"], [100000, "≥10万"], [500000, "≥50万"]]
      .map(function (p) {
        return '<button data-vol="' + p[0] + '"' + (p[0] === state.vol ? ' class="on"' : "") + ">" + p[1] + "</button>";
      }).join("");
    $("growth-bar").innerHTML = [[0, "全部涨幅"], [200, "≥200%"], [500, "≥500%"], [1000, "≥1000%"]]
      .map(function (p) {
        return '<button data-growth="' + p[0] + '"' + (p[0] === state.growth ? ' class="on"' : "") + ">" + p[1] + "</button>";
      }).join("");
  }

  // ── 实时热词 ──
  function renderHot() {
    var el = $("hot-table");
    if (!trends) { el.innerHTML = '<p class="empty">加载中…</p>'; return; }
    var isAll = state.geo === "ALL";
    var rows = [];
    if (isAll) {
      var byQ = {};
      Object.keys(trends.items).forEach(function (g) {
        trends.items[g].forEach(function (r) {
          var c = byQ[r.q];
          if (!c) { c = byQ[r.q] = Object.assign({}, r, { _geo: g, _geos: [] }); }
          else if ((r.vol || 0) > (c.vol || 0)) { var gs = c._geos; c = byQ[r.q] = Object.assign({}, r, { _geo: g, _geos: gs }); }
          if (byQ[r.q]._geos.indexOf(g) < 0) byQ[r.q]._geos.push(g);
          if (r.new) byQ[r.q].new = 1;
        });
      });
      rows = Object.keys(byQ).map(function (q) { return byQ[q]; });
      rows.sort(function (a, b) { return (b.vol || 0) - (a.vol || 0); });
    } else {
      rows = (trends.items[state.geo] || []).map(function (r) { return Object.assign({}, r, { _geo: state.geo }); });
    }
    rows = rows.filter(function (r) { return pass(r, r.vol, r.growth); });
    if (!rows.length) { el.innerHTML = '<p class="empty">该筛选下暂无数据</p>'; return; }

    var body = rows.slice(0, state.rowsShown).map(function (r, i) {
      var rels = relatedOf(r.q);
      return '<tr class="row" data-q="' + esc(r.q) + '" data-geo="' + esc(r._geo) + '">' +
        '<td class="num dim">' + (i + 1) + "</td>" +
        "<td>" + (r.new ? "🆕 " : "") + esc(r.q) +
          (r.zh ? '<div class="sub">' + esc(r.zh) + "</div>" : "") + "</td>" +
        (isAll ? '<td class="dim">' + esc((r._geos || [r._geo]).slice(0, 5).join(" ")) + "</td>" : "") +
        '<td class="dim hide-sm">' + (catNames(r.cats) || "—") +
          (r.noise ? ' <span class="tag">🔇' + esc(r.noise) + "</span>" : "") +
          (r.watch && r.watch.length ? ' <span class="tag star">★</span>' : "") + "</td>" +
        '<td class="num">' + fmtVol(r.vol) + "</td>" +
        '<td class="num ' + ((r.growth || 0) >= 1000 ? "hot" : "up") + '">' + (r.growth ? "+" + r.growth + "%" : "—") + "</td>" +
        '<td class="num dim">' + (rels.length ? rels.length : "—") + "</td>" +
        '<td><a href="' + trendsLink(r.q, r._geo) + '" target="_blank" rel="noopener">趋势</a></td>' +
        "</tr>";
    }).join("");

    el.innerHTML = '<div class="table-wrap"><table><thead><tr>' +
      '<th class="num">#</th><th>热搜词</th>' + (isAll ? "<th>地区</th>" : "") +
      '<th class="hide-sm">分类</th><th class="num">搜索量</th><th class="num">涨幅</th><th class="num">相关词</th><th></th>' +
      "</tr></thead><tbody>" + body + "</tbody></table></div>" +
      (rows.length > state.rowsShown ? '<button class="more" id="hot-more">显示更多（共 ' + rows.length + " 条）</button>" : "");
  }

  function toggleDetail(tr) {
    var next = tr.nextElementSibling;
    if (next && next.classList.contains("detail")) { next.remove(); return; }
    var rels = relatedOf(tr.getAttribute("data-q"));
    var cols = tr.children.length;
    var dtr = document.createElement("tr");
    dtr.className = "detail";
    var html = rels.length
      ? rels.map(function (x) {
          return '<span class="chip">' + esc(x.q) + " <b>×" + x.count + "</b></span>";
        }).join("")
      : '<span class="dim">该词暂无相关词记录（可能父词搜索量低于词池收录阈值）</span>';
    dtr.innerHTML = '<td colspan="' + cols + '"><div class="relbox"><span class="reltitle">相关搜索词：</span>' + html + "</div></td>";
    tr.parentNode.insertBefore(dtr, tr.nextSibling);
  }

  // ── 7 天留档 ──
  function renderHist() {
    var el = $("hist-table");
    if (!history) {
      el.innerHTML = '<p class="empty">加载中…</p>';
      fetchJson("data/history.json").then(function (d) {
        history = d;
        renderHist();
        for (var i = 2; i <= (d.chunks || 1); i++) {
          (function (n) {
            fetchJson("data/history-p" + n + ".json").then(function (p) {
              history.items = history.items.concat(p.items || []);
              history.items.sort(function (a, b) { return (b.vol_peak || 0) - (a.vol_peak || 0); });
              if (state.tab === "hist") renderHist();
            }).catch(function () {});
          })(i);
        }
      }).catch(function () { el.innerHTML = '<p class="empty">暂无留档，先跑一次采集</p>'; });
      return;
    }
    var items = history.items || [];
    var isAll = state.geo === "ALL";
    var rows;
    if (isAll) {
      var byQ = {};
      items.forEach(function (r) {
        var c = byQ[r.q];
        if (!c) { c = byQ[r.q] = Object.assign({}, r, { _geo: r.geo, _geos: [] }); }
        else if ((r.vol_peak || 0) > (c.vol_peak || 0)) { var gs = c._geos; c = byQ[r.q] = Object.assign({}, r, { _geo: r.geo, _geos: gs }); }
        if (byQ[r.q]._geos.indexOf(r.geo) < 0) byQ[r.q]._geos.push(r.geo);
      });
      rows = Object.keys(byQ).map(function (q) { return byQ[q]; });
      rows.sort(function (a, b) { return (b.vol_peak || 0) - (a.vol_peak || 0); });
    } else {
      rows = items.filter(function (r) { return r.geo === state.geo; })
        .map(function (r) { return Object.assign({}, r, { _geo: r.geo }); });
    }
    rows = rows.filter(function (r) {
      return pass({ q: r.q, cats: r.cats, noise: r.noise, watch: r.watch }, r.vol_peak, r.growth_peak);
    });
    if (!rows.length) { el.innerHTML = '<p class="empty">该筛选下暂无留档</p>'; return; }
    el.innerHTML = '<div class="table-wrap"><table><thead><tr>' +
      '<th class="num">#</th><th>热搜词</th>' + (isAll ? "<th>地区</th>" : "") +
      '<th class="hide-sm">分类</th><th class="num">峰值量</th><th class="num">峰值涨幅</th><th class="num">上榜</th><th>最后在榜</th>' +
      "</tr></thead><tbody>" +
      rows.slice(0, state.rowsShown).map(function (r, i) {
        return "<tr><td class=\"num dim\">" + (i + 1) + "</td><td>" + esc(r.q) + "</td>" +
          (isAll ? '<td class="dim">' + esc((r._geos || [r._geo]).slice(0, 5).join(" ")) + "</td>" : "") +
          '<td class="dim hide-sm">' + (catNames(r.cats) || "—") +
            (r.noise ? ' <span class="tag">🔇' + esc(r.noise) + "</span>" : "") + "</td>" +
          '<td class="num">' + fmtVol(r.vol_peak) + "</td>" +
          '<td class="num ' + ((r.growth_peak || 0) >= 1000 ? "hot" : "up") + '">' + (r.growth_peak ? "+" + r.growth_peak + "%" : "—") + "</td>" +
          '<td class="num dim">×' + (r.sightings || 1) + "</td>" +
          '<td class="dim">' + rel(r.last) + "</td></tr>";
      }).join("") + "</tbody></table></div>" +
      (rows.length > state.rowsShown ? '<button class="more" id="hist-more">显示更多（共 ' + rows.length + " 条）</button>" : "");
  }

  // ── 新游戏雷达 ──
  // 原站是按「最新信号」倒序（实测 388 条里只有 last 是单调键）；
  // 我们默认按「最新发现」，因为目的是一时间发现新游戏；两种都放开给用户切。
  var GAME_SORTS = {
    first: function (a, b) { return new Date(b.first) - new Date(a.first); },
    last: function (a, b) { return new Date(b.last || b.first) - new Date(a.last || a.first); },
    score: function (a, b) { return (b.score || 0) - (a.score || 0) || new Date(b.first) - new Date(a.first); },
  };
  var GAME_SORT_LABEL = { first: "最新发现", last: "最新信号", score: "分数" };
  // 来源徽标：榜单来源 → 点出去看原始作品页（原站没有这一步）
  var SRC_LABEL = {
    roblox: "Roblox", steam: "Steam",
    appstore: "iOS", googleplay: "Android",
    itch: "itch.io", poki: "Poki", crazygames: "CrazyGames", sitemap: "攻略站Sitemap",
  };
  function srcLink(g) {
    var label = SRC_LABEL[g.src] || g.src;
    if (g.srcList) label += " · " + g.srcList;
    if (!g.srcUrl) return esc(label);
    return '<a class="srclink" target="_blank" rel="noopener" href="' + g.srcUrl + '">' + esc(label) + "</a>";
  }

  // ── 🎮 平台筛选（新游戏雷达 与 建站推荐 共用同一个条件）──
  //
  // 为什么必须做：来源扩到 6 个之后，Roblox 的候选量比其它平台高一个数量级
  // （实测 games.json 里 roblox 74 · steam 3 · 各手机/网页来源 1~2），
  // 不筛的话列表**永远是 Roblox 刷屏**，等于其它来源看不见。
  //
  // 两页共用同一个 `state.gsrc`（它们本来就是同一批 data/games.json 的两种视图），
  // 所以在任一页切换，另一页的按钮也要同步点亮 —— 否则切过去按钮状态是错的。
  var GSRC_LABEL = {
    all: "全部平台", roblox: "Roblox", steam: "Steam",
    appstore: "iOS", googleplay: "Android", itch: "itch.io", poki: "Poki",
    crazygames: "CrazyGames", sitemap: "攻略站Sitemap", other: "热搜/其他",
  };
  /** 归一化来源键：认得的六个平台照原样，其余（含热搜候选的空 src）都归 `other` */
  function gsrcKey(g) {
    var s = String((g && g.src) || "");
    return SRC_LABEL[s] ? s : "other";
  }
  function gsrcMatch(g) {
    return state.gsrc === "all" || gsrcKey(g) === state.gsrc;
  }
  function eachGsrcBtn(fn) {
    ["game-src", "pick-src"].forEach(function (id) {
      var el = $(id);
      if (!el) return;
      Array.prototype.forEach.call(el.querySelectorAll("button[data-gsrc]"), fn);
    });
  }
  /** 按钮上直接写各平台的条数 —— 用户要的就是"别让 Roblox 霸占"，得先看得见分布 */
  function updateGsrcCounts() {
    if (!games) return;
    var cnt = { all: 0 };
    (games.items || []).forEach(function (g) {
      var k = gsrcKey(g);
      cnt.all++;
      cnt[k] = (cnt[k] || 0) + 1;
    });
    eachGsrcBtn(function (b) {
      var k = b.dataset.gsrc;
      var base = b.dataset.label || k;
      var n = cnt[k] || 0;
      b.textContent = base + (k === "all" ? " " + cnt.all : n ? " " + n : "");
      // 该平台一条都没有时置灰：点进去只会看到空列表，不如提前说清楚
      b.disabled = k !== "all" && !n;
    });
  }
  function syncGsrc() {
    eachGsrcBtn(function (b) { b.classList.toggle("on", b.dataset.gsrc === state.gsrc); });
  }

  // ── 「按平台分开浏览」：把平台筛选写进 URL hash，可以直接收藏 / 分享某个平台的视图 ──
  //     #games/roblox  → 新游戏雷达 · 只看 Roblox
  //     #pick/appstore → 建站推荐 · 只看 iOS
  //     #games         → 新游戏雷达 · 全部平台
  var HASH_TABS = ["hot", "hist", "pick", "watch", "games", "pool", "ai"];
  function syncHash() {
    if (state.tab !== "games" && state.tab !== "pick") return;
    var want = "#" + state.tab + (state.gsrc === "all" ? "" : "/" + state.gsrc);
    try {
      if (location.hash !== want && typeof history !== "undefined" && history.replaceState) {
        history.replaceState(null, "", want);
      }
    } catch (e) { /* 无 history 的环境（如测试桩）忽略 */ }
  }
  /** 启动时按 hash 直接进入某个平台视图（这样"分开浏览"就是一个个可收藏的地址） */
  function initFromHash() {
    var parts = String(location.hash || "").replace(/^#/, "").split("/");
    var tab = parts[0];
    var src = parts[1];
    if (HASH_TABS.indexOf(tab) < 0) return;
    if (src && GSRC_LABEL[src]) { state.gsrc = src; syncGsrc(); }
    if (tab !== state.tab) switchTab(tab);
  }

  function renderGames() {
    var el = $("game-cards");
    if (!games) { el.innerHTML = '<p class="empty">加载中…</p>'; return; }
    // 🎮 先按平台过滤，再排序切片 —— 否则 Roblox 的几十条会把其它平台全挤下去
    var sorted = (games.items || []).filter(function (g) {
      if (!gsrcMatch(g)) return false;
      var c = (g.stats && g.stats.created) || g.srcCreated;
      if (c) {
        var ageD = (Date.now() - new Date(c).getTime()) / 864e5;
        if (isFinite(ageD) && ageD > 90) return false;
      }
      return true;
    }).sort(GAME_SORTS[state.gameSort] || GAME_SORTS.first);
    var items = sorted.slice(0, state.rowsShown);
    var meta = $("game-meta");
    if (meta) meta.textContent = "共 " + sorted.length + " 个 · 平台：" + (GSRC_LABEL[state.gsrc] || "全部平台") +
      " · 排序：" + (GAME_SORT_LABEL[state.gameSort] || "最新发现") + cmpCoverage();
    el.innerHTML = items.map(function (g) {
      var age = (Date.now() - new Date(g.first).getTime()) / 864e5;
      var chart = (g.series || []).length > 1
        ? sparkSvg(g.series, "#7a5cf0") +
          '<div class="gmeta">📷 快照于 ' + String(g.chart_at || g.first).slice(0, 10) + " · 之后的走势见「查看趋势」</div>"
        : '<div class="nochart">' + (age < 7 ? "曲线采集中…" : "暂无曲线") + "</div>";
      var times = "首次发现 " + rel(g.first) + (g.last !== g.first ? " · 最新信号 " + rel(g.last) : "") +
        ((g.sightings || 1) > 1 ? " · 上榜 ×" + g.sightings : "");
      // ❄️ 曲线保鲜的结论：重取**成功但拿不到量**才算转凉（取数失败不算 —— 见 interest.mjs）
      var cooled = g.cooled
        ? '<div class="pk-verdict pk-flag">❄️ 曲线已转凉：保鲜重取连续 ' + (g.coolStreak || 2) + " 次没有量（最近 " +
          String(g.cooled_at || "").slice(0, 10) + "）—— 大概率已经过气，别急着投产能</div>"
        : "";
      // 攻略词：每个词点出去都是「该词 vs 基准词」的对比图
      // （单个新词/长尾词单独看几乎是一条平线，配上基准词才有可比性）
      var hot = {};
      (g.rising || []).forEach(function (w) { hot[w] = 1; });
      var words = (g.words || g.rising || []).slice(0, 10);
      var tipBase = COMPARE ? "在 Google Trends 上与「" + esc(COMPARE) + "」对比" : "在 Google Trends 查看趋势";
      var kwHtml = words.length
        ? '<div class="kwrow"><span class="kwlabel">可做页面的词</span>' +
          words.map(function (w) {
            return '<a class="kwchip' + (hot[w] ? " up" : "") + '" target="_blank" rel="noopener" title="' +
              tipBase + (hot[w] ? "（上升词）" : "") + '" href="' + exploreUrl(w, g.chart_geo) + '">' +
              (hot[w] ? "🔥 " : "") + esc(w) + "</a>";
          }).join("") + "</div>"
        : "";
      return '<div class="gcard"><div class="ghead"><h3>' + esc(g.name) + "</h3>" +
        // 🆕 2026-09-26：四个输入全空 → 显示「未测」（0 分读起来像结论，实际是缺证据）
// 🆕 2026-09-27 🚀 角标：从零起飞候选（量级 ≥0.1×GPTs + 首见新 + 上线 ≤90 天 + 是游戏）
(g.zeroRise && g.zeroRise.ok ? '<span class="wk-band wk-go" title="' + esc("🚀 从零起飞候选：" + (g.zeroRise.why || "") + (g.scoreParts && g.scoreParts.zeroRise ? "（已计分 +" + g.scoreParts.zeroRiseBoost + "）" : "（候选：等精度验证，尚未计分）")) + '">🚀</span>' : "") +
'<span class="score">' + scoreText(g) + "</span></div>" +
        '<div class="gmeta">' + times + (g.reason ? " · " + esc(g.reason) : "") +
        (g.geos && g.geos.length ? " · 热于 " + esc(g.geos.slice(0, 4).join("/")) : "") +
        (g.chart_geo ? " · 曲线地区 " + esc(g.chart_geo) : "") +
        (g.src ? " · " + srcLink(g) : "") + "</div>" +
        scoreDetail(g) +
        cooled +
        chart + kwHtml +
        cmpBadge(g) +
        '<div class="gmeta"><a href="' + exploreUrl(g.name, g.chart_geo) + '" target="_blank" rel="noopener">查看趋势' +
        (COMPARE ? "（vs " + esc(COMPARE) + "）" : "") + " →</a></div></div>";
    }).join("") || '<p class="empty">还没发现新游戏，多跑几轮采集</p>';
    if (sorted.length > state.rowsShown) {
      el.innerHTML += '<button class="more" id="games-more">显示更多（共 ' + sorted.length + " 个）</button>";
      $("games-more").onclick = function () { state.rowsShown += 60; renderGames(); };
    }
  }

  // ══════════════════════════════════════════════════════════════════════
  // 建站可做性（🎯 建站推荐）
  //
  // 🛑 2026-09-21 用户修正（重要，别改回去）：
  //    **「访问量/流量大」不是负面因素** —— 负面因素是「**竞争高**」和「**上线时间长**」。
  //    旧实现把访问量做成"中间高、两端低"的竞争余量，等于**用访问量反推竞争**，方向反了：
  //      访问量 = 需求（有人搜）→ 应该**正向**计分；
  //      竞争   = 要独立测（人工 SERP 核查优先，其次用上线时长推断）；测不到就标「竞争未测」。
  //
  // 🛑 2026-09-25 权重重排（用户公理：「越早识别，成功率越高；先手 = 最大收益」）：
  //    **发现提前量(lead) 升为第一权重** —— 它是"能不能领先"最直接的单一预测项；
  //    需求规模/内容面各降一档（它们是"值得做"的必要条件，但不区分"早做"与"晚做"）；
  //    动能/新鲜度降档（momentum 已有 momentum 豁免与转凉标记两条独立通道，不再需要高分）。
  // 七项（合计 100）：
  //   发现提前量 24  **我们比发售早了多少**（我方时机，见 discoveryLeadScore）—— 第一权重
  //   需求规模   20  访问量 / 在线人数，log 归一，**单调递增**
  //   内容面     16  已挖到的攻略词数量 ≈ 能做的页面数
  //   竞争       14  分高 = 竞争低。人工 SERP 核查 > 自动 SERP 核查 > 未测
  //   口碑       10  好评率
  //   需求动能    8  7 天曲线后半段 vs 前半段
  //   新鲜度      8  **游戏距上线多久**，越老越难挤（"上线时间长"的兑现）
  // 另两个**全局乘数**（是否决性/一票性质的信息，不参与加权平均）：
  //   人工 lagHours  = **对手多快发稿**（竞争烈度）
  //   自动 ourLagDays = **我们比首个专站晚了几天**（我方滞后，见 lagMultOf）
  //
  // 🛑 2026-09-25 修正（重要，别改回去）：**竞争项不再用「上线时长推断」**。
  //    实测反例 Dressmaker（Steam 2026-09-21 发售，97% 好评、12,205 在线、畅销榜前 15）：
  //      ageDays=4 → 旧版 fresh=100 **且** comp=100（"新鲜=竞争低"），总分 96~100 判「值得做」；
  //      而现实是 SERP 已有 8+ 个**专为该游戏新建**的站，且多个在**发售前**就铺好了稿。
  //    根因：ageDays 一个变量驱动了 fresh 与 comp 两项 → "新"被双计 32 分（约占三分之一权重）；
  //      而"新"恰恰是**抢首发最拥挤**的区间，不是最空的区间。
  //    → 竞争只认真测（人工 / 自动 SERP）；抢首发区间（≤180 天）不再白送满分，
  //      我方时机改由 **发现提前量(lead)** 单独承担 —— 它才是"能不能领先"的正确变量。
  //
  // 判据来自 2026-09-25 的两个实测对照（同为"新游戏"，结论相反）：
  //   DW3 复刻版   → 我们进场时**距发售还有 6 天**（lead=+6），仅晚于首个专站 17 天 → 可做
  //   Dressmaker   → 我们进场时**已上线 4 天**（lead=−4），且晚于首个专站 45~110 天 → 不可做
  // 🛑 注意区分两个不同的量，别混：**"对手有多少个站"（竞争）≠"我们比最早进场者晚了多少"（我方滞后）**。
  //    决定成败的是后者；前者只是后者的后果。用户口径：「我们不惧怕竞争，只是不能比别人晚太多。」
  //
  // 反面案例（Royale High）：访问 1045 亿（需求拉满）、但上线 9 年 + 需求同比 -38% +
  // 7 家专业站 8 小时内发稿 + 长尾被社区垄断 → 这是**竞争与时长**否掉的，
  // 不是"因为它访问量太大"否掉的。
  // ══════════════════════════════════════════════════════════════════════
  // 🆕 2026-09-25：**发现提前量从加权维度改成加分项**（用户口径：「提前量可以说是加分项，没有就 0 分」）。
  //   为什么改：它原来权重最高（24/100），但实测几乎恒为负 —— 可算的 1525 条里 lead>0 只有 7 条（0.5%）、
  //   中位 −4.6 天，于是「权重第一的维度」对绝大多数条目只是恒定的低分拖累：既没区分度，又压掉真实差异。
  //   现在：leadBonus = round(leadScore × 0.12) → 100→+12 · 90→+11 · 80→+10 · 55→+7 · 35→+4 · 15→+2 · 5→+1；
  //   无数据 / 老游戏（>365 天，该维度不适用）→ **+0**（不是"未测"，就是 0，符合"没有就 0 分"）。
  //   🛑 **晚发现的惩罚不在这里重复罚**：已由 lag 乘数（晚于首个专站 ×0.3~1.15）与新鲜度两项承担。
  var PICK_W = { demand: 20, surface: 16, comp: 14, momentum: 8, fresh: 8, quality: 10 };
  /**
   * 🆕 2026-09-26 加分上限 12 → **25**，并且**与“流量”挂钩**（用户口径：「一个游戏如果能提前发现、
   *   还具备一定的流量，大概率就是机会」）。
   * 为什么改：原先只按提前量档位给（35 分 → +4），在 0~100 的加权量纲旁边完全不成比例，等于没奖到。
   * 现在：leadBonus = 25 × (leadScore/100) × 流量因子(demand)
   *   流量因子：demand ≥80 → 1 · ≥60 → 0.85 · ≥40 → 0.6 · ≥20 → 0.35 · <20 → 0.15；
   *             需求缺（itch/poki 无官方计数）→ 0.5（中性：不奖流量，也不因“没测到”罚）
   * 🛑 为什么按需求加权、而不是一律给满：**先手本身不是机会，“先手 + 有人搜”才是**；
   *   线上 ≤7 天的新条目占大头，一律给满会让“早发现的死游戏”靠加分挤进推荐。
   * 🛑 它仍是加分项：在乘数之后相加，不参与加权平均，也不改变硬否决（发现太晚 / 需求地板 / 通用媒体垄断）。
   */
  var LEAD_BONUS_MAX = 8;
  function leadDemandFactor(demand) {
    if (demand == null) return 0.5;
    if (demand >= 80) return 1;
    if (demand >= 60) return 0.85;
    if (demand >= 40) return 0.6;
    if (demand >= 20) return 0.35;
    return 0.15;
  }
  /**
   * 🆕 2026-09-25 **缺项怎么算**：按中性值 50 补进固定分母（PICK_W_TOTAL），而**不是**"按有值维度归一化"。
   * 为什么不能用归一化（实测过，同一天）：归一化下"只有一项有值、且恰好是 100"的噪音条直接拿满分 ——
   *   线上 2217 条立刻冒出 8 条 itch 小游戏并列 100 分排第一（TurboNinja Preview / Sapamuk (Demo) / Dear Fridge, …），
   *   与旧版事故同形（preScore 的注释：Caravan SandWitch / 10000000 靠"只有 momentum"并列 100）。
   * 中性值的效果：缺证据的条目只能落在中位附近，**不可能靠缺项冲到前面**；缺项在卡片上照样标明（角标 + 明细）。
   * 语义上它是"保守假设"：不知道就当中等，比当满分诚实，也比当 0 分公平。
   */
  var PICK_NEUTRAL = 50;
  var PICK_W_TOTAL = 0;
  for (var _pw in PICK_W) PICK_W_TOTAL += PICK_W[_pw];
  var PICK_LABEL = {
    demand: "需求规模", surface: "内容面", comp: "竞争(分高=竞争低)",
    momentum: "需求动能", fresh: "新鲜度(上线时长)", quality: "口碑",
    lead: "发现提前量(加分项)",
  };

  function clamp01(v) { return Math.max(0, Math.min(100, v)); }
  var avgOf = function (a) { return a.length ? a.reduce(function (x, y) { return x + y; }, 0) / a.length : 0; };

  // ── 🆕 需求速度（2026-09-25）：两次官方计数观测的差分 ──
  // 小游戏恰恰要看**速度**而不是存量：1 万访问的老游和 1 万访问的上周新游是两个结论。
  // 后端 keepStatsPrev 在每次刷新官方数据时把旧观测挪进 statsPrev，这里算 per-day 增量。
  // 观测间隔 <12h 的差分噪声太大（Roblox 访问量按小时跳动），返回 null 不显示。
  function velocityOf(g) {
    var p = g.statsPrev, s = g.stats || {};
    if (!p || !p.at || !s.fetchedAt) return null;
    var days = (new Date(s.fetchedAt) - new Date(p.at)) / 86400000;
    if (!(days >= 0.5)) return null;
    var kinds = ["visits", "playing", "ratings", "reviews"];
    for (var i = 0; i < kinds.length; i++) {
      var k = kinds[i];
      if (s[k] != null && p[k] != null) return { kind: k, perDay: Math.round((s[k] - p[k]) / days), days: Math.round(days) };
    }
    return null;
  }

  // ── 🆕 绝对需求地板（2026-09-25）：平台计数下限 → 低于 = 攻略站回不了本 ──
  // 🛑 与「未测」严格分开：**可测但低于地板** → 硬 no（理由写明数字）；拿不到数字 → 不判，标未测。
  // 🛑 锚点是**启动假设**（常识拍定，不是回归结果）：跑两周后按成功/失败样本校准，
  //    校准前对个别条目的异议走 feedback / 人工 competition 覆盖，别直接改这里的数。
  //    未发售条目不适用（它们还没上线，走潜伏线），pickVerdict 里的调用点在 comingSoon 之后。
  //    itch/poki/热搜等无平台量的来源不适用地板 → 由「小基准刻度」（baseline.floor）负责。
  var DEMAND_FLOORS = [
    //  [ageDays 上限, Roblox 终身访问, Roblox 在线, Steam 评价数, 手游评分人数]
    [30, 1e5, 100, 30, 300],
    [180, 1e6, 300, 100, 1000],
    [Infinity, 5e6, 500, 300, 3000],
  ];
  function demandFloorVerdict(g, ageDays) {
    var st = g.stats || {};
    var plt = platformOf(st);
    var fl = null;
    for (var i = 0; i < DEMAND_FLOORS.length; i++) {
      if (ageDays != null && ageDays <= DEMAND_FLOORS[i][0]) { fl = DEMAND_FLOORS[i]; break; }
    }
    if (!fl) return null;
    var tier = ageDays <= 30 ? "新游地板（上线≤30天）" : ageDays <= 180 ? "成长地板（≤180天）" : "成熟地板（>180天）";
    if (plt === "roblox") {
      if (st.visits == null && st.playing == null) return null;
      var vOk = st.visits != null && st.visits >= fl[1];
      var pOk = st.playing != null && st.playing >= fl[2];
      if (!vOk && !pOk) return { why: tier + "：Roblox 终身访问 " + fmtCount(st.visits) + " / 当前在线 " + fmtCount(st.playing) +
        "，均低于门槛（访问 " + fmtCount(fl[1]) + " 或在线 " + fmtCount(fl[2]) + "）—— 搜攻略的人撑不起一个站" };
    } else if (plt === "steam") {
      if (st.reviews == null) return null;
      if (st.reviews < fl[3]) return { why: tier + "：Steam 评价 " + fmtCount(st.reviews) + " 低于门槛 " + fmtCount(fl[3]) + "（评价数 ≈ 销量代理）" };
    } else if (plt === "ios" || plt === "android") {
      if (st.ratings == null) return null;
      if (st.ratings < fl[4]) return { why: tier + "：评分人数 " + fmtCount(st.ratings) + " 低于门槛 " + fmtCount(fl[4]) + "（装机量不公开，评分人数是唯一代理）" };
    }
    return null;
  }

  // ── 📖 评分规则展示（用户要求"把规则打在每个页面上"）──
  // 原则：**数字从代码常量生成**（PICK_W / demandScore 的锚点），不手抄 —— 规则与实现才不会漂移。
  // 雷达分与潜伏分的规则由后端随产物下发（games.scoring / watch.rules），单一事实源在算分函数旁边。
  function rulesHtml(rules) {
    if (!rules) return "";
    var out = '<div class="rl-formula"><b>' + esc(rules.title || "评分规则") + "</b>" +
      (rules.formula ? '<code>' + esc(rules.formula) + "</code>" : "") + "</div>";
    (rules.weights || []).forEach(function (w) {
      out += '<div class="rl-item"><b>' + esc(w[0]) + "（权重 " + w[1] + "）</b>" + (w[2] ? "：" + esc(w[2]) : "") + "</div>";
    });
    (rules.items || []).forEach(function (x) { out += '<div class="rl-item">' + esc(x) + "</div>"; });
    (rules.caveats || []).forEach(function (x) { out += '<div class="rl-item rl-warn">⚠️ ' + esc(x) + "</div>"; });
    if (rules.bands) out += '<div class="rl-item"><b>分档</b>：' + esc(rules.bands) + "</div>";
    if (rules.note) out += '<div class="rl-note">' + esc(rules.note) + "</div>";
    return out;
  }
  function fillRules(id, html) { var el = $(id); if (el) el.innerHTML = html; }

  /** 建站推荐的规则：权重来自 PICK_W，锚点来自 demandScore/freshAgeScore/compRoom —— 与实现同文件 */
  /**
   * 建站推荐的规则（**每次渲染时现算**，不是一次性常量）：
   * 竞争那一行要用 games.json 下发的 SERP 档位 —— 单一事实源在后端 `src/lib/serp.mjs`，
   * 前端只负责展示，绝不手抄一份（手抄过就抄错过一次，见 demandAnchorsText 的注释）。
   */
  function pickRules() {
    var sr = (games && games.serp) || null;
    var serpTxt = sr
      ? "自动 SERP 核查（" + (sr.query || "<游戏名> codes") + "：" + (sr.bands || "前十独立域名数分档") + "）"
      : "自动 SERP 核查（后端每轮把「<游戏名> codes」前十的独立域名数写进条目，见 src/lib/serp.mjs）";
    var caveats = [
      "🛑 2026-09-25 已修「上线时间被计两遍」：旧版新鲜度(16) + 竞争(16) 同由 ageDays 驱动，于是刚上线的游戏白拿 32 分（约占三分之一权重）。现在**抢首发区间（≤180 天）的竞争项不再用上线时长推断**，拿不到实测就如实标「未测」；我方时机改由新项**发现提前量(lead)** 承担。实测反例 Dressmaker（Steam 发售 4 天 / 97% 好评 / 12,205 在线）：旧版给 96~100 分判「值得做」，而 SERP 已有 8+ 个专为该游戏新建的站、且多个在**发售前**就铺好了稿",
      "Roblox 的需求未按上线年龄归一：同样 1000 万访问，上线 1 个月和上线 3 年同分（终身访问量口径的固有偏差）",
      "三套需求锚点与内容面档位是启发式（方向对、数值拍定），不是数据回归拟合的结果",
      "🆕 绝对需求地板与小基准刻度（2026-09-25）：平台计数低于「需求地板」→ 判「需求低于地板」；搜索峰值低于小基准参照词 → 判「需求低于最小参照」。两者都是**可测但不够**的硬 no，与「未测」严格分开。地板锚点是启动假设，运行两周后按成功/失败样本校准；itch/poki/热搜等无平台量来源靠小基准刻度",
      "🆕 需求速度：两次官方计数观测的差分（statsPrev，间隔 ≥12h 才显示）—— 同样的存量，增速完全不同",
      "❄️ 曲线保鲜：卡片曲线是「发现那一刻的快照」，超过 curveRefresh.hours（默认 48h）会重取；重取**成功但连续 2 次没有量** → 标「已转凉」并在推荐页降到「观察」。取数失败（429）不算转凉",
      "0 与「未测」端到端分开：数据层缺失写 null，展示层也不把 0 渲染成 —（否则\"真的是 0\"与\"没抓到\"无法区分）",
    ];
    // SERP 核查的自述（含"只覆盖拿不到上线日的条目"这类边界）直接来自后端，避免两处漂移
    if (sr && sr.caveats) caveats = caveats.concat(sr.caveats);
    if (sr && sr.note) caveats.push(sr.note);
    return {
      title: "建站可做性 0~100 ＝ 六项加权平均 × 乘数 ＋ 发现提前量加分(0~+12)",
      formula: "总分 = Σ(分项 × 权重) ÷ Σ权重(固定) × 乘数 ＋ 提前量加分；🆕 缺项不再让总分为空：缺的那几项按**中性 50** 计入固定分母并在卡片上标「参考」（2026-09-25 用户口径：数据不全也要给分；但**不做有值维度归一化** —— 实测那样会让「只有一项有值」的噪音条拿满分并列第一）。🛑 竞争缺项同样按 50 计入，但结论仍是「竞争未测」、卡片标「上界」—— 不会升级成值得做；有值维度 <2 项才不给分（真的判不了）",
      weights: [
        ["需求规模", PICK_W.demand, demandAnchorsText()],
        ["内容面", PICK_W.surface, "已挖到的攻略词数：≥8=100 · ≥5=80 · ≥3=55 · ≥1=30 · 0 词=未测"],

        ["竞争", PICK_W.comp, "分高=竞争低。优先级：人工 SERP 核查 > " + serpTxt + " > 上线时长推断（**仅 >180 天的老条目**：≤1 年=40 · ≤2 年=25 · ≤4 年=15 · 更久=5；需求过饱和【亿级访问 / 千万评分】不给推断）> 未测。🛑 抢首发区间（≤180 天）**不用**上线时长推断 —— 实测「新」恰恰是竞争最拥挤的区间（Dressmaker 上线 4 天已有 8+ 个专站）"],
        ["需求动能", PICK_W.momentum, "7 天曲线后 1/4 vs 前 1/4（从零起飞=100；无曲线=未测）"],
        ["新鲜度(上线时长)", PICK_W.fresh, "**游戏**距上线：≤30 天=100 · 1 年≈40 · 5 年≈10（只认官方上线日，绝不用\"首次发现时间\"）"],
        ["口碑", PICK_W.quality, "好评率 50%→0 · 95%→100；手游用星级（≥4.5★→100 · 3.5★→50 · ≤2.5★→0；0 人评=未测）"],
      ],
      items: [
        "🎁 **发现提前量 = 加分项（0 ~ +" + LEAD_BONUS_MAX + "）**，算式：**上限 × 提前量档位 × 流量因子**。「提前量档位」= 官方上线日 − 我们首次发现日 → 发售前 ≥30 天=100%（拿满 25）· ≥7 天=90% · 发售前 7 天内=80% · 上线后 1 周内=55% · 后 1 月内=35% · 后 3 月内=15% · 更晚=5%；「流量因子」按需求规模 = ≥80→1 · ≥60→0.85 · ≥40→0.6 · ≥20→0.35 · <20→0.15 · 需求缺→0.5。🛑 为什么乘流量：**先手本身不是机会，「先手 + 有人搜」才是**（一律给满会让「早发现的死游戏」挤进推荐）。**无数据 / 上线超 1 年 → +0**。它不参与加权平均、也不改变硬否决（发现太晚 / 需求地板 / 通用媒体垄断）；晚发现的惩罚由乘数②与新鲜度承担，不重复罚",
        "🛑 **两个全局乘数**（不参与加权，直接乘在总分上，两者独立）：① 对手发稿滞后 `lagHours`（人工填，衡量**对手多快**发稿 = 竞争烈度）→ ≤12h ×0.6 · ≤24h ×0.8 · ≥72h ×1.1；② 我方滞后 `ourLagDays`（自动算，衡量**我们比首个专站晚了多少**；**>30 天直接判「我们晚了」**）→ ≤3 天 ×1.15 · ≤14 天 ×1.0 · ≤30 天 ×0.85 · ≤60 天 ×0.65 · ≤120 天 ×0.45 · 更晚 ×0.3",
        "🛑 **「对手有多少个站」≠「我们比最早进场者晚了多少」** —— 决定成败的是后者。用户口径：「我们不惧怕竞争，只是不能比别人晚太多。」",
        "`ourLagDays` 的首个专站日期来自 Wayback CDX 最早快照，是**下界**（未被 Wayback 收录的域名查不到，实际可能更早）",
      ],
      caveats: caveats,
      note: "不同平台必须用不同规则：Roblox=终身访问量、Steam=当前在线、手游=评分人数+星级（装机量与首发日 Play 不提供）。三套锚点绝不混用 —— 数量级差 4~6 倍，混用会让一边永远满分、另一边永远 0 分。",
    };
  }
  /**
   * 需求锚点文本 —— **数字从 demandScore 算出**，绝不手抄。
   * 🛑 2026-09-24 review 踩到：手抄的 Steam 锚点写成 "100≈21 · 1000≈43"，而代码是 log10(v)/3.7×100
   *    → 实际 54 / 81。规则块正是给人看的那一层，抄错就等于用错口径去解释分数。
   *    （Roblox / 手游那两组当时恰好抄对了，纯属运气 —— 所以统一改成"从公式生成"。）
   */
  function demandAnchorsText() {
    var rbx = [1e5, 1e6, 1e7, 1e8].map(function (v) { return fmtCount(v) + "=" + Math.round(demandScore(v, "roblox")); });
    var stm = [100, 1000, 5000].map(function (v) { return fmtCount(v) + "≈" + Math.round(demandScore(v, "steam")); });
    var mob = [100, 1e4, 1e6].map(function (v) { return fmtCount(v) + "=" + Math.round(demandScore(v, "mobile")); });
    // 🆕 2026-10-10 第四套锚点：热搜搜索量（**只有三个平台计数都拿不到时**才用它兜底）
    var hot = [1e3, 1e4, 1e5, 1e6].map(function (v) { return fmtCount(v) + "/天=" + Math.round(hotDemandScore(v)); });
    return "四套锚点，绝不混用 —— Roblox：终身访问量（" + rbx.join(" · ") +
      "）；Steam：当前在线（" + stm.join(" · ") +
      "，缺失退回评价数时锚点未换算，大作会被低估）；iOS/Android：评分人数（" + mob.join(" · ") +
      "，装机量不公开，这是唯一代理）；🆕 热搜搜索量（**只有上面三个都拿不到时**才兜底，自建站发行的网页游戏走这条）：7 天峰值（" +
      hot.join(" · ") + "），尺子与「从零起飞」同一把（gpt = 1 万/天）";
  }

  /**
   * 需求规模（单调递增，log 归一）。三个平台的口径不同，**必须分开锚点**：
   *   Roblox：终身访问量 —— 1e5→0 · 1e6→33 · 1e7→66 · 1e8→100
   *   Steam ：当前在线人数（拿不到就用评价数当代理）—— 1→0 · 100→54 · 5000→100
   *   App Store / Google Play：**评分人数**（两家都不公开装机量）—— 1e2→0 · 1e3→25 · 1e4→50 · 1e5→75 · 1e6→100
   * 🛑 不能用同一条曲线：Roblox 是"终身累计"、Steam 是"此刻在线"、手游是"评分数"，
   *    数量级差 4~6 个数量级，混用会让一边永远满分、另一边永远 0 分。
   */
  function demandScore(v, kind) {
    if (v == null || v <= 0) return null;
    if (kind === "steam") return clamp01((Math.log10(v) / 3.7) * 100);
    if (kind === "mobile") return clamp01(((Math.log10(v) - 2) / 4) * 100);
    return clamp01((Math.log10(v) - 5) * 33);
  }
  /**
   * 🆕 2026-10-10 **热搜需求（无平台计数条目的需求兜底）** —— Lagos Life 事故的另一半。
   *
   * 为什么需要：demandScore 只读**平台官方计数**（Roblox 终身访问 / Steam 当前在线 / 手游评分人数）。
   *   自建域名发行的网页游戏（lagoslife.app 这类）三个计数**一个都没有** → 需求规模恒为「未测」
   *   → 缺的 20 分权重按中性 50 计入 → 分数天花板被压到 ~75，卡片上还常驻一个「未测」。
   *   而它们的需求其实**测得到**：热搜搜索量就在 scoreParts.vol（7 天峰值，与雷达分同源）。
   *
   * 锚点（**启动假设**，与项目既有的 GPTs 尺子同源：gpt = 10,000/天，见 detect.mjs 的 GPTS_BUCKET
   *   与「从零起飞」的 0.1×GPTs = 1,000/天 门槛 —— 这套尺子已在 CHANGELOG 校准过，不另造一套）：
   *   1,000/天（0.1×GPTs，刚够「有量级」）→ 20 · 1 万（1×GPTs）→ 55 · 10 万 → 90 · ≥100 万 → 100
   *   < 1,000 按 log 线性落到 0（低了就是低了，不额外惩罚）。
   * 🛑 与「小基准刻度」（baseline）分工：那是**同尺度对比**（测「比不比得过最小参照词」），
   *   这里是**绝对量级**（回答「有多少人在搜」）—— 两者互不参与对方的分档。
   */
  function hotDemandScore(vol) {
    if (vol == null || vol <= 0) return null;
    var anchors = [[1e3, 20], [1e4, 55], [1e5, 90], [1e6, 100]];
    if (vol >= anchors[anchors.length - 1][0]) return 100;
    if (vol < anchors[0][0]) return clamp01((Math.log10(Math.max(vol, 1)) / 3) * anchors[0][1]);
    for (var i = 0; i < anchors.length - 1; i++) {
      if (vol > anchors[i + 1][0]) continue;
      var lo = Math.log10(anchors[i][0]), hi = Math.log10(anchors[i + 1][0]);
      var t = (Math.log10(vol) - lo) / (hi - lo);
      return clamp01(anchors[i][1] + t * (anchors[i + 1][1] - anchors[i][1]));
    }
    return 100;
  }
  /** 该条目的「热搜需求」：**只在平台计数拿不到时**才用（有官方计数时官方口径优先，绝不叠加、也不取最大） */
  function hotDemandOf(g) {
    if (platformOf(g.stats) !== "none") return null;
    return hotDemandScore(g.scoreParts && g.scoreParts.vol);
  }
  /** 平台判定：`stats.platform` 是唯一事实源（手机端由 mobile.mjs 写入 ios/android） */
  function platformOf(st) {
    var p = (st && st.platform) || "";
    if (p === "steam" || p === "ios" || p === "android") return p;
    if (st && st.visits != null) return "roblox";
    return "none";
  }
  /** 内容面：已挖到的攻略词数量 ≈ 可直接做的页面数 */
  function surfaceScore(words) {
    var n = (words || []).length;
    if (n >= 8) return 100;
    if (n >= 5) return 80;
    if (n >= 3) return 55;
    if (n >= 1) return 30;
    return 0;
  }
  /** 需求动能：7 天曲线后半段 vs 前半段 */
  function momentumScore(series) {
    var v = (series || []).map(Number).filter(function (x) { return isFinite(x); });
    if (v.length < 8) return null;
    var q = Math.max(1, Math.floor(v.length / 4));
    var f = avgOf(v.slice(0, q)), l = avgOf(v.slice(-q));
    if (f <= 0.5) return l > 0 ? 100 : null; // 从零起飞
    return clamp01(50 + ((l - f) / f) * 50);
  }
  /** 口碑：50% 好评 → 0 分，95% → 100 分 */
  function qualityScore(approval) {
    if (approval == null) return null;
    return clamp01(((approval - 50) / 45) * 100);
  }
  /**
   * 口碑（手游）：用**星级**而非好评率 —— App Store / Play 只给 0~5 星，没有好评/差评二分。
   * 锚点：≥4.5★ → 100 · 3.5★ → 50 · ≤2.5★ → 0。
   * 🛑 `ratings === 0` 是"刚上架还没人评"，**不是口碑差** → 返回 null（未测），
   *    否则每个新上架的手游都会被当成"口碑 0 分"而永远推不出来。
   */
  function mobileQuality(st) {
    if (st.ratings == null || st.ratings <= 0 || st.rating == null) return null;
    return clamp01(((st.rating - 2.5) / 2) * 100);
  }
  /**
   * 上线时长（天）：**只认官方上线日 stats.created**（Roblox 接口给的）。
   *
   * 🛑 绝不能退化成「首次发现时间 g.first」：那是我们数据库里的时间，不是游戏的上线时间。
   *    实测踩过：拿 g.first 当 ageDays 后，没有官方数据的词（sony playstation / gta 6 …）
   *    因为"1 天前才发现"被算成上线 1 天 → 竞争项直接 100 分 → 排到推荐榜第一。
   *    拿不到就返回 null，让竞争项标「未测」，而不是编一个"新鲜=竞争低"。
   */
  function ageDaysOf(g) {
    // 优先官方上线日（stats.created）；没有官方数据的来源（itch 的 createDate 等）退回 srcCreated。
    // 两者都是"作品真正的上架时间"；绝不用 g.first（那只是我们数据库里的时间）。
    var c = (g.stats && g.stats.created) || g.srcCreated;
    if (!c) return null;
    var d = (Date.now() - new Date(c).getTime()) / 86400000;
    return isFinite(d) ? d : null;
  }
  /** 新鲜度（越新越高）：≤1 月 100 · 1 年 40 · 5 年 10 · 10 年 0 */
  function freshAgeScore(ageDays) {
    if (ageDays == null) return null;
    if (ageDays <= 30) return 100;
    if (ageDays <= 365) return clamp01(100 - ((ageDays - 30) / 335) * 60);
    if (ageDays <= 1825) return clamp01(40 - ((ageDays - 365) / 1460) * 30);
    return clamp01(10 - ((ageDays - 1825) / 1825) * 10);
  }
  /** open 1~5 → 分数。人工核查与自动 SERP 核查**共用同一张表**，两套口径才可比 */
  var OPEN_SCORE = [10, 25, 50, 75, 100];
  function openScore(v) { return OPEN_SCORE[Math.max(1, Math.min(5, Math.round(v))) - 1]; }
  /** 竞争来源文案（人工 / 自动 SERP / 上线时长推断 / 未测） */
  var COMP_LABEL = { manual: "人工核查", serp: "自动 SERP 核查", age: "上线时长推断", unknown: "未测" };
  /** 自动 SERP 核查结果的有效期：后端 7 天重测一轮，这里再兜一道 —— 超过 30 天就当作没有（宁可标未测） */
  var SERP_STALE_DAYS = 30;
  /** 平台自指 / 官方域名 + 分档表：**随产物下发**（单一事实源 src/lib/serp.mjs），这里只是兜底副本 */
  var SERP_PLATFORM_OWN = ["roblox.com", "robloxlabs.com", "steampowered.com", "steamcommunity.com", "steamdb.info",
    "apple.com", "itunes.apple.com", "google.com", "play.google.com", "android.com",
    "itch.io", "poki.com", "crazygames.com", "xbox.com", "nintendo.com", "playstation.com", "epicgames.com"];
  var SERP_BANDS = [[0, 5], [2, 4], [4, 3], [7, 2], [1e15, 1]];
  function serpBandOf(n) {
    var t = (games && games.serp && games.serp.bandTable) || SERP_BANDS;
    for (var i = 0; i < t.length; i++) if (n <= t[i][0]) return t[i][1];
    return 1;
  }
  function serpPlatformOwn() { return (games && games.serp && games.serp.platformOwn) || SERP_PLATFORM_OWN; }
  /**
   * 从 SERP **原始事实**（hosts / dedicatedHosts）重算竞争字段（🆕 2026-09-25）。
   * 为什么：`dedicated` / `open` 是写记录时的标量，口径改过后会失真；hosts 是原始事实，随时可重算。
   * 实测事故：条目 `Roblox` 的前十里 `roblox.com`（官方页）含游戏名 slug → 被判成 1 个专用站
   * → 「通用媒体已垄断」硬否失效（那条要求 dedicated === 0）→ 竞争 75 分 → 87 分排推荐第一。
   */
  var GENERAL_MEDIA_CLIENT = {
    "gamespot.com":1, "gamerant.com":1, "ign.com":1, "pcgamer.com":1, "fandom.com":1, "progameguides.com":1,
    "pocketgamer.com":1, "destructoid.com":1, "beebom.com":1, "tryhardguides.com":1, "rockpapershotgun.com":1,
    "polygon.com":1, "kotaku.com":1, "eurogamer.net":1, "vg247.com":1, "dexerto.com":1, "sportskeeda.com":1,
    "screenrant.com":1, "thegamer.com":1, "dualshockers.com":1, "game8.co":1, "xmodhub.com":1, "wemod.com":1,
    "nexusmods.com":1, "unknowncheats.me":1, "cheats.co":1, "cheatbook.de":1, "miraheze.org":1, "cdkeysforgames.com":1,
    "novocoupons.com":1, "checkcharm.com":1, "easygametips.com":1, "urgametips.com":1, "gamestratwiki.com":1,
    "wikitactics.com":1, "magicgameworld.com":1, "gamewatcher.com":1, "chaptercheats.com":1, "obbydrop.com":1,
    "kodegg.com":1, "creatorexchange.io":1, "playstationlifestyle.net":1, "bloxinformer.com":1, "reddit.com":1
  };
  var SERP_STOP_CLIENT = { "the":1,"of":1,"a":1,"an":1,"in":1,"on":1,"to":1,"for":1,"and":1,"or":1,"at":1,"by":1,"from":1,"with":1,"is":1,"my":1,"your":1 };
  var SERP_GENERIC_CLIENT = {
    "simulator":1,"tycoon":1,"game":1,"games":1,"online":1,"remastered":1,"remake":1,"edition":1,"chronicles":1,"legends":1,
    "origins":1,"odyssey":1,"survivors":1,"defense":1,"strategy":1,"adventure":1,"adventures":1,"mystery":1,"stories":1,
    "story":1,"world":1,"worlds":1,"island":1,"kingdom":1,"empire":1,"empires":1,"planet":1,"project":1,"protocol":1,
    "manager":1,"dungeon":1,"dragon":1,"knights":1,"knight":1,"warfare":1,"hunters":1,"hunter":1,"racing":1,"football":1,
    "college":1,"hockey":1,"shadow":1,"shadows":1,"fantasy":1,"eternal":1,"infinite":1,"ultimate":1,"deluxe":1,"complete":1
  };
  function isDedicatedHostClient(site, name, ownList) {
    var s = String(site || "").toLowerCase().replace(/^www\./, "");
    if (!s || GENERAL_MEDIA_CLIENT[s]) return false;
    if (ownList && ownList.indexOf(s) >= 0) return false;
    var g = String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    if (g.length < 4) return false;
    var hostSlug = s.split(".")[0].replace(/[^a-z0-9]+/g, "");
    if (s.replace(/[^a-z0-9]+/g, "").indexOf(g) >= 0 || hostSlug.indexOf(g) >= 0) return true;
    var tokens = String(name || "").toLowerCase().replace(/[^a-z0-9\s]+/g, " ").split(/\s+/).filter(Boolean);
    var contentTokens = tokens.filter(function (t) { return !SERP_STOP_CLIENT[t]; });
    if (contentTokens.length >= 2) {
      var noStop = contentTokens.join("");
      if (noStop.length >= 5 && hostSlug.indexOf(noStop) >= 0) return true;
      var tail2 = contentTokens.slice(-2).join("");
      if (tail2.length >= 6 && hostSlug.indexOf(tail2) >= 0) return true;
    }
    for (var i = 0; i < contentTokens.length; i++) {
      var t = contentTokens[i];
      if (t.length >= 7 && !SERP_GENERIC_CLIENT[t] && hostSlug.indexOf(t) >= 0) return true;
    }
    return false;
  }
  function serpDerived(sc, gName) {
    if (!sc) return null;
    var own = serpPlatformOwn();
    var dedRaw = sc.dedicatedHosts || [];
    var allHosts = sc.hosts || [];
    var dedMap = {}, ded = [], excl = [];
    for (var i = 0; i < dedRaw.length; i++) {
      var h = dedRaw[i];
      if (own.indexOf(h) >= 0) excl.push(h);
      else if (!dedMap[h]) { dedMap[h] = 1; ded.push(h); }
    }
    if (gName && allHosts.length) {
      for (var j = 0; j < allHosts.length; j++) {
        var hj = allHosts[j];
        if (!dedMap[hj] && own.indexOf(hj) < 0 && isDedicatedHostClient(hj, gName, own)) {
          dedMap[hj] = 1;
          ded.push(hj);
        }
      }
    }
    var n = (dedRaw.length || ded.length) ? ded.length : (sc.dedicated == null ? null : sc.dedicated);
    return {
      domains: sc.domains == null ? allHosts.length : sc.domains,
      dedicated: n, dedicatedHosts: ded, ownExcluded: excl,
      open: n == null ? null : serpBandOf(n),
    };
  }

  /**
   * 竞争（分高 = 竞争低 = 好挤进去）。
   * 优先级：人工 SERP 核查（最准）> **自动 SERP 核查**（后端写进 g.serp，见 src/lib/serp.mjs）> 上线时长推断（**仅老条目**）> 未测(null)。
   * 🛑 绝不拿访问量推断竞争 —— 那是需求，不是竞争。
   * 自动 SERP 这一档是 2026-09-24 为**安卓**加的：它拿不到官方上线日 → 本来竞争项恒为未测 → 总分只能是 null。
   *
   * 🛑 2026-09-25 修正：**抢首发区间（≤180 天）不再用上线时长推断竞争**。
   *    "新 = 竞争低"实测是错的：Dressmaker（Steam 发售 4 天、97% 好评、12,205 在线）
   *    SERP 上已有 8+ 个专为该游戏新建的站，且多个在**发售前**就铺好了稿。
   *    这一段拿不到实测就如实标「未测」（前端会引导点「查竞争」），而不是编一个满分。
   *    注意：这个改动的前提是后端 `serpComp` 也会覆盖新条目（否则新游戏会全变未测）——
   *    见 src/lib/serp.mjs 的 `maxAgeDays`。
   * 🛑 结构版本（2026-09-25）：自动 SERP 那一档**只认当前口径(v2)记录** —— 判据是有没有
   *    `dedicated` 字段（专用站口径）。v1 记录（open 按"前十独立域名总数"分档）与新口径不可比
   *    → 当**未测**，等后端重测（后端同一判定见 src/lib/serp.mjs 的 isCurrentSerpRecord）。
   */
  function compRoom(g, ageDays) {
    var mc = manualComp(g.name);
    if (mc && mc.open != null) return { score: openScore(mc.open), source: "manual" };
    var sc = g.serp;
    // 🛑 2026-09-25：两件事一起改 ——
    //    ① 结构版本：`dedicated` 缺失 = v1 记录（open 按"前十独立域名总数"分档）→ 与新口径不可比，当未测；
    //    ② 平台自指域名：用**原始事实**（hosts / dedicatedHosts）重算，把 roblox.com 这类官方页从"专用站"里剔掉。
    //    只做①不做②的话，条目 `Roblox` 仍会靠 roblox.com 拿 75 分、还绕过「通用媒体已垄断」硬否 → 排推荐第一。
    var d = serpDerived(sc, g.name);
    if (sc && d && d.open != null && sc.at && (Date.now() - new Date(sc.at).getTime()) / 86400000 <= SERP_STALE_DAYS) {
      return {
        score: openScore(d.open), source: "serp",
        domains: d.domains, hosts: sc.hosts || [], query: sc.query || "", at: sc.at,
        dedicated: d.dedicated, dedicatedHosts: d.dedicatedHosts, ownExcluded: d.ownExcluded,
        competitorFirstSeen: sc.competitorFirstSeen || null,
      };
    }
    if (ageDays == null) return { score: null, source: "unknown" };    if (ageDays == null) return { score: null, source: "unknown" };
    if (ageDays <= 180) {
      return {
        score: null, source: "unknown",
        why: "抢首发区间（上线 ≤180 天）不给上线时长推断 —— 实测「新」恰恰是竞争最拥挤的区间（Dressmaker 上线 4 天已 8+ 个专站），待人工 / 自动 SERP 核查",
      };
    }
    // 🛑 2026-09-25 收紧（治「中生代热游」误判）：旧档 ≤1 年=80 · ≤2 年=60 给得太宽 ——
    //    实测 mall game（上线 17 个月 / 1445 万访问）拿 comp=60 → 71 分判「值得做」，
    //    Blue Lock: Rivals（上线 2 年 / 49 亿访问）同样 yes；这一段的长尾必然已被通用媒体铺满。
    //    另：需求过饱和（亿级访问 / 千万级评分）的条目连收紧后的推断都不给 —— 推断值本身就是失真的。
    var stSat = g.stats || {};
    if ((stSat.visits != null && stSat.visits >= 1e8) || (stSat.ratings != null && stSat.ratings >= 1e7)) {
      return { score: null, source: "unknown", why: "需求过饱和（访问 / 评分达亿级量级），上线时长推断不适用 —— 待自动 / 人工 SERP 实测" };
    }
    var s = ageDays <= 365 ? 40
      : ageDays <= 730 ? 25
        : ageDays <= 1460 ? 15 : 5;
    return { score: s, source: "age" };
  }

  /**
   * 发现提前量（**我方时机**）：`官方上线日 − 我们首次发现日`（g.first）。
   *   正数 = 我们在**发售前**就发现了它（领先 N 天）；负数 = 上线之后才发现（滞后 N 天）。
   *
   * 为什么必须单独一项：决定成败的不是"对手有几个站"，而是"**我们比最早进场者晚了多少**"。
   *   实测 2026-09-25 的两个对照（同为"新游戏"，结论相反，差别不在竞争数量）：
   *     DW3 复刻版   → 进场时**距发售还有 6 天**（+6）→ 可做（research）
   *     Dressmaker   → 进场时**已上线 4 天**（−4），且晚于首个专站 45~110 天 → 不可做（watch）
   *   用户口径：「我们不惧怕竞争，只是不能比别人晚太多。」
   *
   * 🛑 `g.first` 的**正确用途就在这里**。它当 ageDays 用是错的（那是游戏上线时间，
   *    见 ageDaysOf 的红线：拿首次发现时间当上线时长会让新词白拿竞争满分），
   *    但它恰恰是"我们多早"的唯一数据源 —— 是**用错了地方**，不是字段本身有问题。
   *
   * 适用边界：只在"游戏仍处新周期"（ageDays ≤ 365）时给分；老游戏返回 null（不适用，权重跳过）——
   *    不能因为"我们 5 年后才发现"就把老游戏判死（技能明确：老游戏同样可以进入优先队列）。
   */
  function discoveryLeadDays(g) {
    var c = (g.stats && g.stats.created) || g.srcCreated;
    // 🆕 2026-09-25：优先用**潜伏期首次发现时间**（`firstSeenAt`，来自 watchlist 的 firstSeen）。
    //    它才是"我们最早看到它"的时间；没有才退回雷达入库时间 `first`。
    //    没有这一层，潜伏转正的条目 lead 恒为负（实测 1115 条里 712 条 lead<0、**0 条 lead>0**），
    //    "发售前发现"的先手红利永远兑现不了 —— `lead` 就只实现了"惩罚晚发现"的一半。
    var f = g.firstSeenAt || g.first;
    if (!c || !f) return null;
    var d = (new Date(c).getTime() - new Date(f).getTime()) / 86400000;
    return isFinite(d) ? d : null;
  }
  function discoveryLeadScore(leadDays, ageDays) {
    if (leadDays == null) return null;
    if (ageDays != null && ageDays > 365) return null;
    if (leadDays >= 30) return 100;   // 发售前 1 个月以上就发现 = 显著先手
    if (leadDays >= 7) return 90;     // 发售前 1 周
    if (leadDays > 0) return 80;      // 发售前 7 天内
    if (leadDays >= -7) return 55;    // 上线后一周内（还有机会，但已被动）
    if (leadDays >= -30) return 35;
    if (leadDays >= -90) return 15;
    return 5;                         // 晚了 3 个月以上：窗口基本关了
  }

  /**
   * 我方滞后（**全局乘数**）：`我们首次发现日 − 首个专站的最早快照日`。
   *   数据源 `g.serp.competitorFirstSeen` —— 后端用 Wayback CDX 查 SERP 前十域名各取最早快照
   *   （见 src/lib/serp.mjs；🛑 这是**下界**，未被 Wayback 收录的域名查不到，实际可能更早）。
   *   负数/很小 = 我们没比最早的专站晚 → 有位置；正很大 = 晚了 → 直接压总分。
   *
   * 🛑 与人工 `lagHours` 的区别（别混，两者独立相乘）：
   *     lagHours  = **对手多快发稿**（竞争烈度）
   *     ourLagDays = **我们晚了多少**（我方时机）
   *   拿不到首个专站日期时返回 ×1 —— 不猜、不罚。
   */
  function lagMultOf(g) {
    // 🛑 与 discoveryLeadDays 同一口径（2026-09-25）：优先用潜伏期首见时间 firstSeenAt，
    //    没有才退回雷达入库时间 first —— 否则同一张卡上"发现提前量"认潜伏首见、
    //    "我方滞后"只认入库时间，潜伏转正条目的 ourLagDays 会被系统性高估。
    var f = g.firstSeenAt || g.first;
    var cs = (g.serp && g.serp.competitorFirstSeen) || null;
    if (!f || !cs) return { mult: 1, lagDays: null, firstSeen: null };
    var d = (new Date(f).getTime() - new Date(cs).getTime()) / 86400000;
    if (!isFinite(d)) return { mult: 1, lagDays: null, firstSeen: cs };
    // 🛑 分档刻意偏严：抢首发语境下"晚 30 天以上"基本等于先手已失
    //    （对手早被你晚这些天，页面已被收录、外链已积累、长尾已覆盖）。
    //    分档由 2026-09-25 的两个实测样本拍定（晚 17 天仍可做 / 晚 44+ 天不可做）——
    //    这是**启发式**，运行 1~2 个月后应按成功样本校准（与早期爆发轨的校准方式一致）。
    var m = d <= 3 ? 1.15 : d <= 14 ? 1.0 : d <= 30 ? 0.85 : d <= 60 ? 0.65 : d <= 120 ? 0.45 : 0.3;
    // 🛑 限时活动不享受"我们没晚"的奖励：活动类站点天然都是活动开始才建 → ourLagDays ≈ 0 是假信号
    if (isLimitedEvent(g) && m > 1) m = 1;
    return { mult: m, lagDays: d, firstSeen: cs };
  }

  function rankability(g) {
    var st = g.stats || {};
    var plt = platformOf(st);
    var ageDays = ageDaysOf(g);
    var comp = compRoom(g, ageDays);
    // 我方时机（2026-09-25 新增）：官方上线日 − 我们首次发现日（正 = 发售前就发现）
    var leadDays = discoveryLeadDays(g);
    // 需求口径按平台分开（见 demandScore 的注释）：
    //   steam → 当前在线，缺失退回评价数（评价数 ≈ 销量代理）
    //   ios / android → 评分人数（两家都不公开装机量，这是唯一可得的规模代理）
    //   roblox → 终身访问量
    var demandRaw, demandKind;
    if (plt === "steam") {
      demandRaw = st.playing != null && st.playing > 0 ? st.playing : st.reviews;
      demandKind = "steam";
    } else if (plt === "ios" || plt === "android") {
      demandRaw = st.ratings != null && st.ratings > 0 ? st.ratings : null;
      demandKind = "mobile";
    } else {
      demandRaw = st.visits;
      demandKind = "roblox";
    }
    var leadScore = discoveryLeadScore(leadDays, ageDays);
    // 🆕 2026-10-10：平台计数缺失时用**热搜量级**兜底（见 hotDemandScore 的注释）——
    //   否则 lagoslife.app 这类自建站网页游戏的需求规模永远是「未测」。
    var demandVal = demandScore(demandRaw, demandKind);
    if (demandVal == null) demandVal = hotDemandOf(g);
    var parts = {
      demand: demandVal,
      // 🛑 0 与「未测」分开（2026-09-24 review 发现的 bug）：没挖到词可能是"真的没词"，
      //    也可能只是"从来没取过相关词"（目录直收条目 / 取词失败）。后者给 0 分会把
      //    "信息缺失"伪装成"内容面为 0"—— 标 null（未测），加权时跳过并显示在缺项里。
      surface: (g.words || []).length ? surfaceScore(g.words) : null,
      fresh: freshAgeScore(ageDays),
      comp: comp.score,
      // 我方时机已移出加权维度 → 见上面的 LEAD_BONUS_*（加分项，无数据算 +0）
      momentum: momentumScore(g.series),
      quality: (plt === "ios" || plt === "android") ? mobileQuality(st) : qualityScore(st.approval),
    };
    // 提前量加分：25 × 提前量档位 × 流量因子（见 LEAD_BONUS_MAX 的注释）
    var leadFactor = leadDemandFactor(parts.demand);
    var leadBonus = leadScore == null ? 0 : Math.round(LEAD_BONUS_MAX * (leadScore / 100) * leadFactor);
    // 🛑 竞争测不到就不给总分，**绝不做权重归一化**。
    //    踩过的坑：把缺失项的权重让给其它项后，sony playstation / fc 27 / gta 6 / fifa 27
    //    靠 内容面100 + 动能 + 新鲜度 凑出 99 分排到第一 —— 而它们恰恰是最做不了的那批。
    //    缺失不等于满分，也不等于 0，而是"判断不了"，必须如实显示为 —。
    var sum = 0, wsum = 0, missing = [], known = 0;
    for (var k in PICK_W) {
      if (parts[k] == null) { missing.push(k); continue; }
      known++;
      sum += parts[k] * PICK_W[k];
      wsum += PICK_W[k];
    }
    var mc = manualComp(g.name);
    // 只把「对手发稿滞后」当全局乘数（open 已经进了竞争项，不能重复计一次）
    // 🆕 2026-09-25：拆出 manualMult —— 原先 manual.mult 存的是**总乘数**（含我方滞后），
    //    卡片却把它标成「发稿滞后乘数」：两个乘数同时生效时，那个数字对谁都不成立（明细要能核对）。
    var manualMult = 1;
    if (mc && mc.lagHours != null) {
      manualMult = mc.lagHours <= 12 ? 0.6 : mc.lagHours <= 24 ? 0.8 : mc.lagHours >= 72 ? 1.1 : 1;
    }
    var mult = manualMult;
    // 我方滞后乘数（2026-09-25 新增）：**我们比首个专站晚了几天**。与上面的 lagHours 独立相乘
    // （前者是"对手多快"，后者是"我们多晚"，两个不同的量）。无数据时 ×1，不猜不罚。
    var lag = lagMultOf(g);
    mult *= lag.mult;
    // 🆕 2026-09-25 **缺项不再让总分为空**（用户口径：数据不全也要给分，缺的部分略掉但标明）：
    //   ① 非竞争缺项本来就已「略过 + 标注」（按有值维度加权；缺项数在下一条 missing 里）；
    //   ② **竞争缺项也给数字，但那个数字只是上界** —— 结论仍走「竞争未测」，不会升级成"值得做"。
    //      为什么不敢把竞争当普通缺项：踩过的坑 —— 归一化曾让 sony playstation / gta 6 / fifa 27 靠
    //      「内容面 100 + 动能 + 新鲜度」凑出 99 分排到第一，而它们恰恰是最做不了的那批。
    //      收益：至少「未测」这一档内部有了可比顺序（旧版这一档 score 全为 null → 排序等于没排）。
    // 证据太薄（有值维度 <2）仍然沉底 —— 那是真的判不了，不是"给个中间分"（与 preScore 的下限同一条原则）
    if (known < 2) {
      return { score: null, parts: parts, missing: missing, comp: comp, ageDays: ageDays, mult: mult,
        leadDays: leadDays, leadBonus: leadBonus, leadScore: leadScore, leadFactor: leadFactor, lag: lag, incomplete: true,
        bounds: comp.score == null ? "上界" : "", reason: known ? "too-few-dims" : "no-dims" };
    }
    var baseWeighted = ((sum + PICK_NEUTRAL * (PICK_W_TOTAL - wsum)) / PICK_W_TOTAL) * mult;
    // 将基础加权分缩放到 (100 - LEAD_BONUS_MAX) 区间内再叠加提前量加分，彻底消除 >100 溢出并保留梯度
    var rawScore = baseWeighted * ((100 - LEAD_BONUS_MAX) / 100) + leadBonus;
    if (g.cmp) {
      var cmpCol = analyzeCmpClient(g.cmp, g);
      if (g.cmp.termPeak === 0 && g.cmp.termHasData === false) {
        rawScore *= 0.90; // Google 未报告该词（零搜索）打 9 折
      } else if (!cmpCol.collision && g.cmp.ratioPeak != null && g.cmp.ratioPeak >= 0.3) {
        rawScore = Math.min(100, rawScore + Math.min(2, g.cmp.ratioPeak * 0.5));
      }
    }
    return {
      score: Math.round(clamp01(rawScore)),
      rawScore: Math.round(rawScore * 10) / 10,
      known: known,
      parts: parts, missing: missing, comp: comp, ageDays: ageDays, mult: mult,
      leadDays: leadDays, leadBonus: leadBonus, leadScore: leadScore, leadFactor: leadFactor, lag: lag,
      incomplete: missing.length > 0,   // 图上标「参考」：有维度没算进总分
      bounds: comp.score == null ? "上界" : "",   // 标注：竞争未测 → 这只是上界
      manual: mc ? { mult: manualMult, lagHours: mc.lagHours != null ? mc.lagHours : null, note: mc.note || "" } : null,
    };
  }

  // 排序用：先按结论档位，再按分数。
  // 为什么不能只按分数：实测会出现"巨头级 67 分"排在"可小试 63 分"前面 ——
  // 分数高只是因为它内容面和口碑都不错，但它压根做不了，排前面会误导。
  var VERDICT_RANK = { yes: 0, warn: 1, unknown: 2, no: 3 };

  /**
   * **待测优先度**（0~100）——只用于「🔍 竞争待核查」这一批的排序。
   *
   * 🛑 它**不是可做性分数**，也**不能**顶替总分：竞争项缺失时把其它项归一化凑一个总分，
   *    正是旧版的事故（`sony playstation` / `gta 6` 靠"内容面 + 动能 + 新鲜度"凑出 99 分排到第一）。
   *    所以这里用一个**不同名、不同权重**的指标，它只回答一个问题：
   *    「这批**看得见、判不了**的条目里，我该先去看哪一条？」
   *
   * 权重刻意与 PICK_W 不同：这批缺的正是竞争项，而**需求高的条目会被自动补测**
   *   （`serpComp` 有需求门槛：Roblox 访问 ≥1e6 / Steam 在线 ≥100 或评价 ≥100 / 手游评分人数 ≥1000），
   *   所以这里更看重「机器暂时看不到、需要人亲自看一眼」的信号：
   *   内容面(surface，决定值不值得做) 与 我方时机(lead，决定来不来得及)。
   */
  var PRE_W = { demand: 30, surface: 25, lead: 20, momentum: 15, quality: 10 };
  function preScore(r) {
    if (!r || !r.parts) return null;
    // 🛑 **绝不做归一化**（这条是踩过坑才写的，2026-09-25）：
    //    第一版写成 `sum / wsum`（只对非空项归一化），实测 946 条未测条目里
    //    一堆"只有 momentum 有值"的噪音条并列 **100 分**，`Caravan SandWitch` / `10000000` /
    //    `wow forever beta installieren` 排到了最前面 —— 与 README 警告过的事故同形
    //    （sony playstation / gta 6 靠"内容面+动能"归一化凑 99 分排第一）。
    //    → 改用**固定分母**（PRE_W 合计 100）：缺项就是少拿分。对"待测优先度"而言
    //      "缺项多 = 证据少 = 不值得优先看"是**语义正确的**，不是误罚。
    //    必须配合一条下限：连"值不值得看"的依据都没有（内容面/需求/动能全缺）→ 返回 null 沉底。
    if (r.parts.surface == null && r.parts.demand == null && r.parts.momentum == null) return null;
    var sum = 0;
    for (var k in PRE_W) {
      // 🆕 2026-09-25：lead 已移出加权维度（改成加分项）→ 这里改取 r.leadScore（同一个 0~100 口径）。
      //   🛑 不改就会静默漂移：parts.lead 永远是 undefined → 待测优先度整体低 20 分。
      var v = k === "lead" ? r.leadScore : r.parts[k];
      if (v != null) sum += v * PRE_W[k];
    }
    return Math.round(sum / 100);
  }

  /**
   * 限时活动提示（只是提醒，不参与打分）。
   *
   * 为什么需要：评分不区分「持久需求」和「一次性活动」。
   * 实测案例 The Hunt: Roblox 20 —— 评分 80（值得做），但它 9/17–9/28 只有 12 天窗口，
   * 活动一结束需求就断崖归零，新站在 8 天内不可能有排名。光看分数会得出相反结论。
   * 这是启发式，会有误报 —— 所以只做黄色提示，不否决、不扣分。
   */
  var EVENT_HINT = /\b(the hunt|event|festival|anniversary|carnival|season \d|update \d)\b/i;
  /**
   * 限时活动（🛑 2026-09-25：从"只提示"升级为"**不进可做档**"）。
   *
   * 为什么必须升级：实测 The Hunt: Roblox 20 拿 87 分（还叠了 ×1.15）排到推荐**第二**，
   * 而它 9/17–9/28 只有 12 天窗口、当时只剩 3 天 —— 新站在窗口内不可能有排名，活动一结束需求断崖。
   * 更糟的是"早发现"那条乘数在这里**天然被满足**：活动类站点几乎都是活动开始才建，
   * 于是 ourLagDays ≈ 0 → 白拿 ×1.15。对"找能做站的游戏"，这类标的不是机会而是陷阱。
   *
   * 判据是启发式（名字里 the hunt / event / season N / update N …），会有误报 ——
   * 所以**只降档、不硬否**（降到「观察」并写清理由），想做时效页的人仍可自己判断。
   */
  function isLimitedEvent(g) { return EVENT_HINT.test(String(g.name || "")); }
  function eventFlag(g) {
    if (!isLimitedEvent(g)) return "";
    return "⚠️ 限时活动：窗口通常 1~2 周、结束即需求断崖 —— 已**不计入「值得做」**（除非只做时效页；活动还没开始的另算）";
  }

  /** 自动竞争核查用的查询词（随 games.json 下发，单一事实源在 src/lib/serp.mjs） */
  function serpQueryOf(name) {
    var sr = (games && games.serp) || null;
    return String((sr && sr.query) || "{q} codes").replace("{q}", name);
  }
  /**
   * 查竞争的一次点击：**与自动通道同一个查询词**，两边的数字才可比。
   * （自动通道走 DuckDuckGo 作代理，人工看的是 Google —— 真实战场，所以以人眼为准。）
   */
  function serpSearchUrl(name) {
    return "https://www.google.com/search?q=" + encodeURIComponent(serpQueryOf(name));
  }
  /** 查长尾（更宽的一眼看法）：wiki / tier list / comps / guide —— 看有没有人已经在做站 */
  function longtailSearchUrl(name) {
    return "https://www.google.com/search?q=" + encodeURIComponent("\"" + name + "\" wiki tier list comps guide");
  }

  /** 结论档位。与 roblox-game-breakout-scanner 技能同一套口径，但**不再拿访问量当否决项**。 */
  function pickVerdict(g, r) {
    var st = g.stats || {};
    // 人工判断优先级最高：它是最具体的信息，且自动分看不到长尾垄断这件事
    var mc = manualComp(g.name);
    if (mc && mc.open != null && mc.open <= 2) {
      return { k: "no", t: "竞争饱和（人工判断）", why: mc.note || "长尾已被专用 wiki / 专业站占据" };
    }
    // 🛑 2026-09-25 新增：**通用媒体已垄断** → 直接否，不看总分。
    // 「专用站=0」对独立小游戏是空位；但 codes 前十 6+ 家全是通用媒体 + 需求顶级 = 大作的饱和形态：
    // 通用媒体只给有量的游戏写 codes 页，它们的"全覆盖"本身就是长尾被占死的证据。
    // （实测事故：Clash of Clans / Roblox 靠这条凑出竞争 100 分判「值得做」排到最前。）
    // 兼容旧口径缓存（无 dedicated 字段）：v1 的 open≤2 = 独立域名总数 ≥8，同样是"媒体全覆盖"。
    var sc0 = g.serp;
    var d0 = serpDerived(sc0, g.name);
    // 旧口径记录（v1，无 dedicated 字段）兼容：v1 的 open ≤2 = 独立域名总数 ≥8，同样是"媒体全覆盖"
    var legacySaturated = sc0 && sc0.dedicated == null && sc0.open != null && sc0.open <= 2 && (sc0.domains || 0) >= 6;
    if (sc0 && d0 && d0.open != null && (d0.dedicated === 0 || legacySaturated) &&
        (d0.domains || 0) >= 6 && r.parts.demand != null && r.parts.demand >= 80) {
      return { k: "no", t: "通用媒体已垄断",
        why: "「" + (sc0.query || serpQueryOf(g.name)) + "」前十 " + d0.domains +
          " 个域名全是通用媒体、无一专用站" +
          (d0.ownExcluded && d0.ownExcluded.length ? "（平台自指域名 " + d0.ownExcluded.join("/") + " 不算专用站）" : "") +
          "，且需求分 " + Math.round(r.parts.demand) + "（≥80）—— 大作形态的饱和：长尾被通用媒体全覆盖，专用站少不是空位" };
    }
    // 🆕 同行专门站扎堆一票否决（dedicated >= 4）：前十已有 4+ 个专门站说明红海已成，不再标值得做
    if (sc0 && d0 && d0.dedicated != null && d0.dedicated >= 4) {
      return { k: "no", t: "专门站已扎堆",
        why: "「" + (sc0.query || serpQueryOf(g.name)) + "」前十已有 " + d0.dedicated +
          " 个同行专门站（" + (d0.dedicatedHosts || []).slice(0, 4).join(" · ") + "）—— 同行已抢先铺满，新站极难拿前排" };
    }
    // 🛑 2026-09-25 新增：**我们先手太晚**    // 🛑 2026-09-25 新增：**我们先手太晚** → 直接降档，不看总分。
    //    依据：用户口径「我们不惧怕竞争，只是不能比别人晚太多」+ 实测对照
    //    （Dressmaker：我们首次发现日晚于首个专站最早快照 45~110 天 → 无论总分多高都做不了）。
    //    放在 comingSoon 之前：未发售游戏的 leadDays 为正，不会被这两条命中。
    //    阈值 30 天来自 2026-09-25 两个实测样本（晚 17 天仍可做 / 晚 44+ 天不可做）——
    //    是启发式，不是回归结果；运行时可用 config 覆盖。
    if (r.lag && r.lag.lagDays != null && r.lag.lagDays > 30) {
      return {
        k: "no", t: "我们晚了",
        why: "我们首次发现日比首个专站的最早快照（" + String(r.lag.firstSeen).slice(0, 10) + "）晚 " + Math.round(r.lag.lagDays) +
          " 天（>30 天）—— 先手已失，这不是靠更努力能追回的差（只能靠换维度抹平：工具 / 硬数据）",
      };
    }
    //    🛑 边界：**只对"新周期"（ageDays ≤ 365）生效**。老游戏不能套这条 ——
    //       一个 5 年前上线的游戏，"我们 5 年后才发现"是常态，不是"晚"；
    //       它该走 age 推断 + 人工核查，而不是被抢首发口径判死。
    //       （实测踩过：不加这个边界，上线 1826 天的老游戏直接命中 → no，与"老游戏同样可进优先队列"冲突。）
    if (r.ageDays != null && r.ageDays <= 365 && r.leadDays != null && r.leadDays <= -30) {
      // 🆕 momentum 豁免（2026-09-25）：lead 只回答"我们多晚发现"，不回答"需求是否还在涨"。
      //    上线 3 个月后才爆红（大更新 / 主播带火）的游戏，攻略需求是现在才产生的 ——
      //    线上 333 条落在 -90~-30 桶，其中不少是被这条一刀切误杀的爆红盘。
      if (r.parts.momentum != null && r.parts.momentum >= 80) {
        return {
          k: "warn", t: "晚发现但需求在涨",
          why: "上线 " + Math.round(-r.leadDays) + " 天后我们才发现，但 7 天曲线动能仍在爬升（momentum " + Math.round(r.parts.momentum) + "）—— 这波热度才是窗口，建议快速试水 1~2 页",
        };
      }
      return {
        k: "no", t: "发现太晚",
        why: "游戏已上线 " + Math.round(-r.leadDays) + " 天我们才发现（>30 天）—— 抢首发窗口已过；要么等竞品出清（模板站群通常弃站），要么换维度（工具 / 硬数据）",
      };
    }
    // 未发售的走「潜伏线」，不该用"能不能挤进去"这套（还没上线谈不上挤）
    if (st.comingSoon) {
      return { k: "unknown", t: "未发售", why: "还没上线 —— 这类走「🚀 潜伏列表」那条线评估（窗口 + 潜伏评分）" };
    }
    // ❄️ 曲线保鲜：重取**成功但连续拿不到量** = 需求在退潮 → 降到「观察」档。
    //    不硬否：一是留人工/业务判断的空间，二是"连续 N 次"已经排除了一次性的取数异常
    //    （真正的一次性异常是"取数失败"，那根本不会累加冷却计数）。
    if (g.cooled) {
      return {
        k: "warn", t: "曲线已转凉",
        why: "曲线保鲜重取连续 " + (g.coolStreak || 2) + " 次拿不到量（" + String(g.cooled_at || "").slice(0, 10) +
          "）—— 需求在退潮，先别投产能",
      };
    }
    // 🆕 小基准刻度（2026-09-25）：连"已知最小行情"的参照词都比不过 → 快速否定。
    //    itch / poki / 热搜等无平台量的来源主要靠它；与「未测」严格分开（floor=true 是测出来的）。
    if (g.baseline && g.baseline.floor) {
      return {
        k: "no", t: "需求低于最小参照",
        why: "7 天搜索峰值 " + g.baseline.termPeak + " 低于参照词「" + (g.baseline.floorRef || "基准") + "」（峰值 " +
          g.baseline.floorPeak + "，同一请求共享尺度）—— 连最小可行情都够不到，几乎确定没法做",
      };
    }
    // 🆕 绝对需求地板（2026-09-25）：平台计数低于下限 → 硬 no。可测但不够，不是"未测"。
    var floorHit = demandFloorVerdict(g, r.ageDays);
    if (floorHit) {
      return { k: "no", t: "需求低于地板", why: floorHit.why };
    }
    // 🛑 竞争测不到就不下结论 —— 但要给"怎么补"的动作（点「查竞争」看 SERP），
    //    而不是像旧版那样用访问量硬推断一个"巨头级"。
    // 🆕 2026-09-25 「数据不足」单独一档：有值维度 <2（线上 1396 条，绝大多数是"只有名字 + 一个上架日期"的目录条目）。
    //    为什么不混进「竞争未测」：那会让人以为"只差竞争这一项"，实际是整体判不了；
    //    为什么不给中间分：给个 50 分等于编造（用户要的"数据不全也给分"在 ≥2 项证据时已经成立）。
    if (r.score == null && r.known != null && r.known < 2) {
      return { k: "unknown", t: "数据不足（判不了）",
        why: "有值维度只有 " + r.known + " 项（缺：" + r.missing.map(function (k) { return PICK_LABEL[k]; }).join(" · ") +
          "）—— 评分至少要 2 项证据，缺证据时给分就是编造。补法：需求看源站页、相关词与曲线等采集配额（见「分数明细」）" };
    }
    if (r.comp.score == null) {
      return { k: "unknown", t: "竞争未测",
        why: "既没有官方上线日、也没有人工/自动 SERP 核查结果（自动核查每轮最多补 12 条，没轮到就仍是未测）。" +
          "卡片上的 " + (r.score == null ? "—" : r.score) + " 分是**上界参考**（缺竞争项，其余维度归一化后算的）—— " +
          "点「查竞争」看 SERP 再决定" };
    }
    if (st.approval != null && st.approval < 60) return { k: "no", t: "口碑偏低", why: "好评 " + st.approval + "%，游戏本身在流失玩家" };
    // 手游没有好评率，只有星级 —— 同一个判断换个口径（≤3.0★ 且**有人评**；
    // 0 人评是"刚上架还没人评"，不能当口碑差，否则新上架的手游全被否掉）
    if ((st.platform === "ios" || st.platform === "android") && st.ratings > 0 && st.rating != null && st.rating < 3.0) {
      return { k: "no", t: "口碑偏低", why: "评分 " + st.rating + "★（" + fmtCount(st.ratings) + " 人评），手游的留存问题会直接反映在星级上" };
    }
    if (!(g.words || []).length) return { k: "warn", t: "没挖到攻略词", why: "没有可做页面的词 —— 可能需求弱，也可能只是本轮还没挖到" };
    // 上线很久 → 长尾多半已固化：不否决，但降档（"上线时间长是负面因素"的兑现）
    if (r.ageDays != null && r.ageDays > 1460 && r.score >= 65) {
      return { k: "warn", t: "上线超 4 年", why: "长尾大概率已固化（新鲜度与竞争项已扣分），建议先做 1~2 页试水" };
    }
    // 🛑 2026-09-25：限时活动不进可做档（见 isLimitedEvent 的注释）—— 窗口短到建站来不及，且"早发现"在这里是假信号
    if (isLimitedEvent(g)) {
      return { k: "warn", t: "限时活动（不进可做档）",
        why: "名字像限时活动：这类窗口通常 1~2 周，活动一结束需求断崖，新站来不及被收录。" +
          "分数只反映「此刻有多热」，不反映「能不能做成站」—— 要嘛确认还有 ≥1 个月的窗口，要嘛只做 1~2 页时效页" };
    }
    if (sc0 && d0 && d0.dedicated != null && d0.dedicated >= 2 && r.score >= 65) {
      return { k: "warn", t: "已有专门站（需差异化）",
        why: "SERP 前十已有 " + d0.dedicated + " 个同行专门站（" + (d0.dedicatedHosts || []).slice(0, 3).join(" · ") + "）—— 纯平铺 codes 页已无先手，建议做计算器/配队/互动地图差异化切入" };
    }
    if (r.score >= 65) return { k: "yes", t: "值得做", why: "需求够 + 竞争未饱和（竞争来源：" + (COMP_LABEL[r.comp.source] || "未测") + "）" };
    if (r.score >= 45) return { k: "warn", t: "可小试", why: "有条件但不够硬，建议先做 1~2 页试水" };
    return { k: "no", t: "不建议", why: "" };
  }

  function pickRow(g) {
    var r = rankability(g);
    var v = pickVerdict(g, r);
    var evt = eventFlag(g);
    var st = g.stats || {};
    if (r.score > 100) r.score = 100;
    var bars = "";
    for (var k in PICK_W) {
      var val = r.parts[k];
      bars += '<div class="pk-bar" title="' + PICK_LABEL[k] + " · 权重 " + PICK_W[k] + '">' +
        '<span class="pk-name">' + PICK_LABEL[k] + "</span>" +
        '<span class="pk-track"><i style="width:' + (val == null ? 0 : Math.round(val)) + '%"></i></span>' +
        '<span class="pk-val">' + (val == null ? "—" : Math.round(val)) + "</span></div>";
    }
    var words = (g.words || []).map(function (w) {
      return '<a class="kwchip" target="_blank" rel="noopener" href="' + exploreUrl(w, g.chart_geo) + '">' + esc(w) + "</a>";
    }).join("");
    var age = r.ageDays == null ? "未取得" : (r.ageDays < 30 ? Math.round(r.ageDays) + " 天" : (r.ageDays / 365).toFixed(1) + " 年");
    var compSrc = COMP_LABEL[r.comp.source] || "未测";
    // 平台口径不同，展示也必须分开，否则会把"评分人数"写成"访问量"：
    //   Roblox → 终身访问量 + 好评率
    //   Steam  → 此刻在线 + 评价数 + 好评率 + 发售日
    //   手游    → 评分人数 + 星级（**没有好评率**；Android 连首发日都没有 → 如实标未测）
    var metaLine;
    if (st.platform === "steam") {
      metaLine = "需求 在线 " + fmtCount(st.playing) +
        " · 评价 " + fmtCount(st.reviews) +
        " · 好评 " + (st.approval == null ? "未取得" : st.approval + "%") +
        " · 发售 " + (st.releaseText ? esc(st.releaseText) : "未取得") +
        (st.price ? " · " + esc(st.price) : "");
    } else if (st.platform === "ios" || st.platform === "android") {
      var plat = st.platform === "ios" ? "iOS" : "Android";
      metaLine = "需求 评分 " + (st.ratings ? fmtCount(st.ratings) + " 人" : "未取得（还没人评）") +
        " · 评分 " + (st.rating == null || !st.ratings ? "未取得" : st.rating + "★") +
        " · 上线 " + (st.created
          ? esc(String(st.created).slice(0, 10)) + "（" + age + "）"
          : "未取得" + (st.createdUnknown ? "（" + esc(plat + "：" + st.createdUnknown) + "）" : "")) +
        (st.updated ? " · 更新 " + esc(String(st.updated).slice(0, 10)) : "") +
        (st.price ? " · " + esc(st.price) : "");
    } else if (platformOf(st) === "none") {
      // 🆕 2026-10-10 无平台计数的条目（自建站网页游戏）：需求只能由热搜量级承担 —— 如实标出口径，
      //   别让人以为「什么数据都没有」（这正是 Lagos Life 一开始被读成「没需求」的原因）。
      var hv = g.scoreParts && g.scoreParts.vol;
      var hd = hotDemandOf(g);
      metaLine = "需求 热搜 " + (hv ? fmtVol(hv) + "/天" : "未测") +
        (hd != null ? "（≈" + (Math.round((hv || 0) / 100) / 100) + "×GPTs · 需求分 " + Math.round(hd) + "）" : "") +
        " · 平台计数 无（自建站网页游戏：Roblox / Steam / 手游三个口径都不适用） · 上线 " +
        (r.ageDays == null ? "未取得" : age);
    } else {
      // Roblox 的 visits 是**终身累计**：同样 1000 万，上线 1 个月和上线 3 年的热度完全不同。
      // 打分仍用终身量（见规则块的已知偏差），但这里把「月均」算出来给人看 —— 口径差异要可见，不能只藏在公式里。
      var perMo = (st.visits != null && r.ageDays) ? Math.round(st.visits / Math.max(1, r.ageDays / 30)) : null;
      metaLine = "需求 访问 " + fmtCount(st.visits) +
        (perMo != null ? "（月均≈" + fmtCount(perMo) + "）" : "") +
        " · 好评 " + (st.approval == null ? "未取得" : st.approval + "%") + " · 上线 " +
        (st.created ? esc(String(st.created).slice(0, 10)) : "未取得") + "（" + age + "）";
    }
    // 我方时机（2026-09-25 新增）：lead / ourLagDays 现在是权重第三高的项，不能只藏在公式里 ——
    // 它才是"能不能领先"的直接证据，必须在卡片上看得见。
    var leadTxt = "";
    if (r.leadDays != null) {
      var ld = r.leadDays;
      leadTxt += " · " + (ld > 0
        ? "🟢 发现于发售前 " + Math.round(ld) + " 天"
        : "🔴 上线后 " + Math.round(-ld) + " 天才发现");
    }
    if (r.lag && r.lag.lagDays != null) {
      var lg = Math.round(r.lag.lagDays);
      leadTxt += " · " + (lg <= 7
        ? "🟢 未晚于首个专站" + (lg < 0 ? "（领先 " + Math.abs(lg) + " 天）" : "（同期）")
        : "🔴 晚于首个专站 " + lg + " 天" + (r.lag.firstSeen ? "（最早 " + String(r.lag.firstSeen).slice(0, 10) + "）" : ""));
    }
    // 竞争分档的依据要看得到：**专用站**才是对手，通用媒体是基线噪音
    if (r.comp.source === "serp" && r.comp.domains != null) {
      leadTxt += " · 竞争 前十 " + r.comp.domains + " 域名 / 专用站 " +
        (r.comp.dedicated == null ? "—" : r.comp.dedicated);
      if (g.serp) {
        var shVal = g.serp.shape || (r.comp.dedicated === 0 ? "beatable" : r.comp.dedicated >= 3 ? "saturated" : "contested");
        var shLbl = shVal === "beatable" ? "🟢可超越" : shVal === "contested" ? "🟡有争夺" : "🔴已饱和";
        leadTxt += "（" + shLbl + (g.serp.homepages != null ? " " + g.serp.homepages + "首页/" + (g.serp.innerPages || 0) + "内页" : "") + "）";
        if (g.serp.dotComFree != null) {
          leadTxt += " · " + (g.serp.dotComFree ? "🟢.com未注册" : ".com已占");
        }
        var certList = Array.isArray(g.serp.newCerts) ? g.serp.newCerts : [];
        var certCnt = Array.isArray(g.serp.newCerts) ? certList.length : (g.serp.newCerts || 0);
        if (certCnt > 0) {
          leadTxt += ' · <span title="' + esc(certList.join(", ")) + '">⚠️近7天新证书×' + certCnt + "</span>";
        }
      }
    }
    if (g.kgType) {
      leadTxt += " · 🏷️KG:" + g.kgType;
    }
    // 🆕 小基准刻度（2026-09-25）：与最小行情参照词同尺度比过 —— 无平台量来源的"需求"证据
    if (g.baseline) {
      leadTxt += " · 小基准 峰值 " + (g.baseline.termPeak || 0) + " vs 参照 " + g.baseline.floorPeak +
        (g.baseline.floor ? "（🔴 低于最小参照）" : "（×" + (g.baseline.ratio == null ? "—" : g.baseline.ratio) + "）");
    }
    // 🆕 需求速度（2026-09-25）：两次官方观测的差分 —— 小游戏看增速比看存量更准
    var vel = velocityOf(g);
    if (vel && vel.perDay > 0) {
      metaLine += " · 速度 +" + fmtVol(vel.perDay) + " " +
        (vel.kind === "visits" ? "访问/天" : vel.kind === "playing" ? "在线/天" : vel.kind === "ratings" ? "评分/天" : "评价/天") +
        "（近 " + vel.days + " 天差分）";
    }
    metaLine += leadTxt;
    return '<div class="gcard pk-card">' +
      '<div class="ghead"><h3>' + esc(g.name) + '</h3><span class="score pk-' + v.k + '" title="' + esc(scoreTip(r)) + '">' +
      (r.score == null ? "—" : r.score) +
      (r.bounds ? '<sup class="refmark">' + r.bounds + "</sup>" : (r.incomplete ? '<sup class="refmark">参考</sup>' : "")) +
      "</span></div>" +
      '<div class="pk-verdict pk-' + v.k + '">' + v.t + (v.why ? " · " + esc(v.why) : "") + "</div>" +
      (evt ? '<div class="pk-verdict pk-flag">' + esc(evt) + "</div>" : "") +
      (r.leadDays != null && r.leadDays >= 7
        ? '<div class="pk-verdict pk-flag">🚀 首发窗口：发售前 ' + Math.round(r.leadDays) + " 天已发现（提前量加成 +" + (r.leadBonus == null ? 0 : r.leadBonus) + "；先手是成功率最高的单一变量）</div>"
        : "") +
      // 来自潜伏清单转正的条目：没有 Trend 曲线，需求动能项会是"缺项"，必须说明原因
      (/潜伏/.test(String(g.reason || "")) ? '<div class="pk-verdict pk-flag">来自「🚀 潜伏列表」转正（该游戏上线时被潜伏清单抓到；暂无 Google Trends 曲线，所以需求动能缺失）</div>' : "") +
      (r.score == null ? '<div class="pk-verdict pk-flag">📉 分数：不给（有值维度 ' + (r.known == null ? 0 : r.known) +
        "/6）—— 缺证据时给个中间分等于编造；缺的是：" + (r.missing || []).map(function (k) { return PICK_LABEL[k]; }).join(" · ") + "</div>" : "") +
      (r.manual ? '<div class="pk-verdict pk-flag">' + (r.manual.lagHours != null
        ? "人工竞争：对手发稿滞后 ×" + r.manual.mult + "（" + r.manual.lagHours + " 小时内发稿）"
        : "人工竞争：已人工核查竞争档（无发稿滞后记录 → 乘数 ×1）") +
        (r.manual.note ? " · " + esc(r.manual.note) : "") + "</div>" : "") +
      bars +
      pickDetail(g, r, v) +
      cmpBadge(g) +
      '<div class="gmeta">' + metaLine + "</div>" +
      '<div class="gmeta">竞争来源 ' + esc(compSrc) +
      (r.comp.domains != null ? "（" + r.comp.domains + " 个独立域名占位" +
        (r.comp.hosts && r.comp.hosts.length ? "：" + esc(r.comp.hosts.slice(0, 3).join(" · ")) : "") + "）" : "") +
      " · 攻略词 " + (g.words || []).length + " 个</div>" +
      // 竞争未测 → 给出"填一行就有分"的可复制片段（人工核查仍是首选口径，比机器数域名更准）
      (r.comp.score == null
        ? '<div class="gmeta pk-dim">🔎 <b>待测优先度 ' + (preScore(r) == null ? "—" : preScore(r)) + "</b>（" +
          ["demand", "surface", "lead", "momentum", "quality"].map(function (k) {
            return String(PICK_LABEL[k]).replace(/\(.*?\)/g, "") + " " + (r.parts[k] == null ? "—" : Math.round(r.parts[k]));
          }).join(" · ") + "）" +
          "　🛑 这不是可做性分数，只回答「这批**看得见、判不了**的条目里，该先看谁」<br>" +
          "竞争未测 → 点「查竞争（SERP）」数一下前十有几个**专为该游戏建的站**（域名含游戏名，如 dressmaker.wiki / nethros.wiki；通用媒体 progameguides / pocketgamer 不算，它们对每个游戏都有 codes 页），" +
          "再把这一行加进 config.json 的 <code>games.competition</code>，下一轮就有分：<br>" +
          '<code>"' + esc(g.name) + '": {"open": 3},</code>' +
          "　（open 5=0 个专用站 · 4=1~2 个 · 3=3~4 个 · 2=5~7 个 · 1=≥8 个）</div>"
        : "") +
      '<div class="kwrow">' +
      (g.srcUrl ? '<a class="kwchip" target="_blank" rel="noopener" href="' + esc(g.srcUrl) + '">' +
        esc(SRC_LABEL[g.src] || "作品") + " 页</a>" : "") +
      '<a class="kwchip up" target="_blank" rel="noopener" title="数一下前十有几个【专为该游戏建的站】（域名含游戏名）；通用媒体不算 —— 它们对每个游戏都有 codes 页。与自动通道同一个查询词" href="' + serpSearchUrl(g.name) + '">查竞争（SERP）</a>' +
      '<a class="kwchip" target="_blank" rel="noopener" title="更宽的一眼看法：wiki / tier list / comps / guide 有没有人已经在做" href="' + longtailSearchUrl(g.name) + '">查长尾</a>' +
      '<a class="kwchip" target="_blank" rel="noopener" href="' + exploreUrl(g.name, g.chart_geo) + '">Google Trends</a>' +
      "</div>" +
      (words ? '<div class="kwrow"><span class="kwlabel">可做的词</span>' + words + "</div>" : "") +
      (r.missing.length
        ? '<div class="gmeta pk-dim">缺项（未计入，不是 0）：' + r.missing.map(function (k) { return PICK_LABEL[k]; }).join(" · ") + "</div>"
        : "") +
      "</div>";
  }

  /**
   * 🆕 2026-09-25 分数明细（雷达分）：逐项显示「这一分是怎么来的」。
   * 为什么：用户要按分数给算法反馈 —— 只给一个总分没法讨论，必须能看见每一项的输入与得分。
   * 🛑 只渲染后端算好的 scoreParts（公式在 src/lib/detect.mjs 的 scoreBreakdown），前端不重算（铁律 7）。
   *    老条目没有这个字段（2026-09-25 才加）：如实说明，等它下一轮被刷新（每条 6 小时一轮）。
   */
  var r1 = function (v) { return v == null || !isFinite(v) ? "—" : String(Math.round(Number(v) * 10) / 10); };
  function hypeWord(h) { return h >= 99 ? "爆发 ≥99" : h >= 3 ? "起飞 ≥3" : h >= 1.5 ? "微升 ≥1.5" : "平 <1.5"; }
  /**
   * 🆕 2026-09-26 雷达分的**显示口径**（判定在后端 scoreBreakdown 里，这里只渲染 —— 铁律 7）。
   *   `measured === false`（四项输入全空）→ 「未测」；否则给数字。
   *   为什么要区分：0 分读起来像「评估结论：差」，而事实是「我们没测到」—— 实测线上 2047/3000 条属于这类。
   */
  function isUnmeasured(g) { var p = g.scoreParts; return !!(p && p.measured === false); }
  function scoreText(g) { return isUnmeasured(g) ? "未测" : "score " + (g.score || 0); }
  function scoreNum(g) { return isUnmeasured(g) ? "未测" : (g.score || 0); }
  /**
   * 🆕 2026-09-26「流量·搜索量」这一行的口径（用户看到 0 以为坏了 —— 其实是**不适用**）：
   *   · 搜索量 > 0 → 正常显示量与得分
   *   · 搜索量 = 0 且是**来源型**条目（Steam / 手游 / Roblox / itch…）→「不适用」：
   *     我们的搜索量只来自 **Google Trends 的上升/相关词榜**，目录型游戏名从不上榜；它的流量证据在下一行「官方量级」。
   *     实测：线上这类有 **865 条**（如 DARK SOULS III / FF VII REMAKE 官方量级 100/100 → 流量满分 30）。
   *   · 搜索量 = 0 且没有官方量级 → 整条会被标「未测」（上一版已处理，1746 条）。
   * 🛑 判定在后端（scoreBreakdown 的 measured / vol / official），这里只负责把「不适用」与「缺数据」区分开显示。
   */
  function volRowFor(g, p) {
    if (p.vol > 0) {
      return [fmtVol(p.vol) + (p.volRound == null ? "" : (p.volRound === p.vol ? "" : "（7 天峰值；本轮采样 " + fmtVol(p.volRound) + "）")) + " → log₂(量/1000)×2（<1 千不倒扣）", p.volScore];
    }
    if (g.src) {
      return ["不适用：名字不在 Trends 上升/相关词榜（我们的搜索量只从那来）→ 流量由下一行「官方量级」承担", 0];
    }
    return ["本轮没取到（热搜型条目却没有量：该词这轮没进榜）", 0];
  }

  /**
   * 🆕 2026-09-26「动能·涨幅」这一行与 搜索量 同源（都来自关键词通道的**绝对量**数据）——
   *   所以来源型条目拿不到时同样是「**不适用**」，不是「无」。它们的动能由上一行「起飞档」承担
   *   （实测：线上 865 条来源型条目属于这类，其中不少是动能满分 12）。
   */
  function growthRowFor(g, p) {
    if (p.growth > 0) {
      var txt = "+" + p.growth + "%";
      if (p.growthRound != null) {
        if (p.growthRound !== p.growth) txt += "（峰值；本轮 " + p.growthRound + "%）";
      }
      return [txt + " → ÷1000（无曲线时的兜底）", r1(p.growthRatio * 12)];
    }
    if (g.src) {
      return ["不适用：与搜索量同源（关键词通道的绝对量），来源型条目拿不到 → 动能由上一行「起飞档」承担", 0];
    }
    return ["本轮没取到（热搜型条目却没有涨幅）", 0];
  }

  function scoreDetail(g) {
    var p = g.scoreParts;
    if (!p) {
      return '<details class="sdetail"><summary>分数明细（' + scoreNum(g) + "）</summary>" +
        '<div class="sd-note">明细字段是 2026-09-25 之后才随条目下发的，这条还没回填 —— 下一轮采集（每条 6 小时一轮）会带上。</div></details>';
    }
    // 2026-09-26 新口径：流量 = max(搜索量, 官方量级)；动能 = max(起飞档, 涨幅档)。
    // 老条目（改动之前算的分）没有 traffic 字段 → 如实标成旧口径并列旧口径四项，不假装是新口径。
    var volRow = volRowFor(g, p);
    var growthRow = growthRowFor(g, p);
    var rows = p.traffic == null
      ? [
          ["搜索量", fmtVol(p.vol) + "（旧口径 log₂）", p.volScore],
          ["涨幅", "+" + (p.growth == null ? 0 : p.growth) + "% ÷100", p.growthScore],
          ["起飞档", "hype " + r1(p.hype) + "（" + hypeWord(p.hype == null ? 0 : p.hype) + "）", p.hypeScore],
          ["识别权重", "权重 " + (p.weight == null ? 0 : p.weight) + " ×2（已于 2026-09-26 去掉）", p.weightScore],
          ["人工加分", "已于 2026-09-26 去掉", p.feedbackBoost == null ? 0 : p.feedbackBoost],
        ]
      : [
          ["流量·搜索量(Trends)", volRow[0], volRow[1]],
          ["流量·官方量级", p.official == null ? "无官方计数（itch/poki 这类来源没有）" : Math.round(p.official) + "/100（Roblox 访问 · Steam 在线 · 手游评分人数）", p.officialScore],
          ["流量小计", "取两者<b>最大</b>，不叠加（同一件事的两种测法）", p.traffic],
          ["动能·起飞档", "hype " + r1(p.hype) + "（7 天曲线后段÷前段，" + hypeWord(p.hype == null ? 0 : p.hype) + "）", r1(p.hypeRatio * 12)],
          ["动能·涨幅", growthRow[0], growthRow[1]],
          ["动能小计", "取两者<b>最大</b>，不叠加（都在说「在涨」）", p.momentumScore],
        ];
    // 🆕 2026-09-27 🚀 从零起飞：候选状态如实标（未计分时写清「候选」，别让人以为它在计分）
    if (g.zeroRise) {
      var zrScored = !!(p.zeroRise && p.zeroRiseBoost);
      rows.push(["🚀 从零起飞" + (zrScored ? "（已计分）" : "（候选，未计分）"), esc(g.zeroRise.why || "") + (zrScored ? " → 专项 +" + p.zeroRiseBoost + "（量级是绝对的信号，压过流量主项）" : " → 等精度验证后再计分（避免彩票/老游戏尖峰顶到榜首）"), zrScored ? p.zeroRiseBoost : 0]);
    }
    return '<details class="sdetail"><summary>分数明细（' + scoreNum(g) + " 怎么来的）</summary>" +
      '<table class="sd"><thead><tr><th>项</th><th>依据</th><th class="num">得分</th></tr></thead><tbody>' +
      rows.map(function (x) {
        return "<tr><td>" + x[0] + "</td><td>" + x[1] + '</td><td class="num">' + r1(x[2]) + "</td></tr>";
      }).join("") +
      '<tr class="sd-total"><td>合计</td><td>雷达分 = 验证优先级，不是可做性</td><td class="num">' + scoreNum(g) + "</td></tr>" +
      (isUnmeasured(g)
        ? '<tr><td colspan="3" class="sd-note">🛑 <b>未测</b>：四项输入全空（没有 Trends 搜索量 / 没有平台官方计数 / 没有曲线起飞档 / 没有涨幅）—— 这不是「评得差」，是<b>我们没测到</b>。要让它有分只能补数据：取曲线 / 等它上 Steam·手游（有公开计数）/ 等它成为搜索词。</td></tr>'
        : "") +
      '<tr><td colspan="3" class="sd-note">🆕 2026-09-26：<b>识别权重</b>不再计分（仍作准入闸：低量候选必须权重>=3）、<b>人工加分</b>已去掉（feedback.block 的否决仍有效）；涨幅与起飞改为<b>取最大</b>，不再叠加</td></tr>' +
      "</tbody></table></details>";
  }

  /**
   * 🆕 2026-09-25 分数角标的说明（title）：**缺了哪几项**、以及「上界」是什么意思。
   * 为什么必须有：缺项也给分是用户明确要的，但不标明就会被当成「实测总分」用 ——
   *   尤其竞争未测时，那个数字只是上界（实测竞争一旦饱和，分数会明显下降）。
   */
  function scoreTip(r) {
    var miss = (r.missing || []).map(function (k) { return PICK_LABEL[k]; }).join(" · ");
    var t = miss ? "缺项（按中性 50 计入固定分母）：" + miss : "六维都有值";
    if (r.leadBonus) t += "　· 含发现提前量加分 +" + r.leadBonus + "（= 上限 " + LEAD_BONUS_MAX + " × 提前量 " +
      Math.round(r.leadScore == null ? 0 : r.leadScore) + "% × 流量因子 " + (r.leadFactor == null ? "—" : r.leadFactor) + "）";
    if (r.bounds === "上界") t += "　🛑 竞争未测 → 这是上界：实测竞争一旦饱和，分数会明显下降";
    return t;
  }

  /**
   * 🆕 2026-09-25 分数明细（可做性分）：值 × 权重 = 贡献，再 ÷ 累计权重、× 两个乘数、+ 提前量加分。
   * 🛑 缺项（null）既不参与、也**不归一化**（历史事故：归一化能把 gta 6 凑到 99 分）—— 明细里如实写「缺项」。
   */
  function pickDetail(g, r, v) {
    var rows = "", sum = 0, wsum = 0;
    for (var k in PICK_W) {
      var val = r.parts[k] == null ? null : r.parts[k];
      var w = PICK_W[k];
      if (val != null) { sum += val * w; wsum += w; }
      rows += "<tr><td>" + PICK_LABEL[k] + (val == null ? " ✱" : "") + '</td><td class="num">' + (val == null ? "—" : Math.round(val)) +
        '</td><td class="num">' + w + '</td><td class="num">' + Math.round((val == null ? PICK_NEUTRAL : val) * w) + "</td></tr>";
    }
    rows += '<tr><td>发现提前量（加分项）</td><td class="num">' + (r.leadScore == null ? "无数据" : Math.round(r.leadScore)) +
      '</td><td class="num">上限 ' + LEAD_BONUS_MAX + " × 流量 " + (r.leadFactor == null ? "—" : r.leadFactor) +
      '</td><td class="num">+' + (r.leadBonus || 0) + "</td></tr>";
    // 缺项按中性值补进固定分母（与 rankability 同一口径）：这样"有值维度少"不会虚高
    var sumAll = sum + PICK_NEUTRAL * (PICK_W_TOTAL - wsum);
    var avg = sumAll / PICK_W_TOTAL;
    var tail = [];
    if (r.manual && r.manual.lagHours != null) tail.push("×" + r.manual.mult + "（对手 " + r.manual.lagHours + " 小时内发稿）");
    if (r.lag && r.lag.mult !== 1) tail.push("×" + r.lag.mult + "（我方" + (r.lag.lagDays > 7 ? "晚于首个专站 " + Math.round(r.lag.lagDays) + " 天" : "未晚于首个专站") + "）");
    var math = "Σ(值×权重) " + Math.round(sumAll) + "（缺项按中性 " + PICK_NEUTRAL + " 计）÷ Σ权重 " + PICK_W_TOTAL + " = " + r1(avg) +
      (tail.length ? " → " + tail.join(" ") : "") + " → " + r1(avg == null ? null : avg * r.mult) +
      " + 提前量加分 " + (r.leadBonus || 0) + " = " + (r.score == null ? "—（给不出分）" : r.score);
    return '<details class="sdetail"><summary>分数明细（' + (r.score == null ? "—" : r.score) + " 怎么来的）</summary>" +
      '<table class="sd"><thead><tr><th>维度</th><th class="num">值</th><th class="num">权重</th><th class="num">值×权重</th></tr></thead><tbody>' +
      rows +
      '<tr class="sd-total"><td>加权</td><td class="num">—</td><td class="num">' + wsum + '</td><td class="num">' + Math.round(sum) + "</td></tr>" +
      "</tbody></table>" +
      '<div class="sd-note">' + esc(math) +
      (r.bounds === "上界" ? "<br>🛑 竞争未测 → 这个数是<b>上界</b>（缺竞争项，那 14 权重按中性 50 计入）" : "") +
      (r.missing.length ? "<br>✱ 缺项按<b>中性 " + PICK_NEUTRAL + "</b> 计入固定分母（不是 0、也不是满分 —— 缺证据的条目只能落在中位附近）：" + r.missing.map(function (k) { return PICK_LABEL[k]; }).join(" · ") : "") +
      (r.score == null ? "<br>🛑 有值维度不足 2 项 → 不给分（沉底）：证据太薄，给个中间分等于编造" : "") +
      (v && v.k === "no" && v.why ? "<br>硬否决：" + esc(v.why) : "") +
      "</div></details>";
  }

  function renderPick() {
    var el = $("pick-cards");
    if (!games) { el.innerHTML = '<p class="empty">加载中…</p>'; return; }
    // 与「新游戏雷达」共用同一个平台筛选（同一批数据、两种视图）
    var pq = state.pickQ.toLowerCase();
    var all = (games.items == null ? [] : games.items).filter(function (g) {
      if (!gsrcMatch(g)) return false;
      if (pq && String(g.name).toLowerCase().indexOf(pq) < 0) return false;
      return true;
    }).map(function (g) {
      var r = rankability(g);
      return { g: g, r: r, v: pickVerdict(g, r) };
    });
    var rows = all;
    if (state.pick === "todo") rows = all.filter(function (x) { return x.v.k === "yes"; });
    else if (state.pick === "nowords") rows = all.filter(function (x) { return !(x.g.words || []).length; });
    // 🔍 竞争待核查：把"看得见、判不了"的那批集中起来（下面是它们专属的排序）
    else if (state.pick === "nocomp") rows = all.filter(function (x) { return x.r.comp.score == null; });
    // 🚀 首发窗口（2026-09-25 新增，先手公理）：发售前发现（lead>0）或未晚于首个专站（lag≤7 天）
    else if (state.pick === "lead") {
      rows = all.filter(function (x) {
        if (x.r.leadDays != null && x.r.leadDays > 0) return true;
        return x.r.lag && x.r.lag.lagDays != null && x.r.lag.lagDays <= 7;
      });
    }
    // 排序：
    //   verdict（默认）先按结论档位、同档按分数 —— 避免"可小试 63 分"被"不建议 67 分"压下去
    //   newest / oldest 按**上线日**（正是"新鲜度"项的输入）—— 想抢新游戏就用这个
    rows = rows.slice().sort(function (a, b) {
      // 🆕 2026-09-25 **细项排名**（用户要求）：按某一项的值降序，缺项沉底。
      //   用途：核对"这一项的打分是否合理" —— 例如"按内容面排"看最强的 20 条是不是真的内容面强。
      //   `dim:score` = 总分（含缺项归一化的参考分）；`dim:pre` = 待测优先度；`dim:lead` = 提前量加分。
      if (state.pickSort.indexOf("dim:") === 0) {
        var dk = state.pickSort.slice(4);
        var va = dk === "score" ? a.r.score : dk === "pre" ? preScore(a.r) : dk === "lead" ? a.r.leadScore : a.r.parts[dk];
        var vb = dk === "score" ? b.r.score : dk === "pre" ? preScore(b.r) : dk === "lead" ? b.r.leadScore : b.r.parts[dk];
        if (va == null && vb == null) return 0;
        if (va == null) return 1;
        if (vb == null) return -1;
        if (vb !== va) return vb - va;
        return (b.r.score == null ? -1 : b.r.score) - (a.r.score == null ? -1 : a.r.score);
      }
      // 竞争待核查视图按**待测优先度**降序（总分恰恰是缺的那个，用不了）。
      // 🛑 2026-09-25 改：原先只按需求降序，但**需求高的会被自动补测**（serpComp 有需求门槛），
      //    真正容易被漏掉的是"需求没过门槛、但内容面好 / 我方时机不差"的那批 ——
      //    所以改用 preScore（demand 30 + surface 25 + lead 20 + momentum 15 + quality 10）。
      if (state.pick === "nocomp") {
        var pa = preScore(a.r), pb = preScore(b.r);
        if (pa == null && pb == null) return 0;
        if (pa == null) return 1;
        if (pb == null) return -1;
        if (pb !== pa) return pb - pa;
        return ((b.r.parts.demand == null ? -1 : b.r.parts.demand)) - ((a.r.parts.demand == null ? -1 : a.r.parts.demand));
      }
      if (state.pickSort === "newest" || state.pickSort === "oldest") {
        var va = a.r.ageDays, vb = b.r.ageDays;
        // 无上线数据的一律沉底（两个都是 null 也是一样）。
        // 🛑 不能拿 Infinity 当哨兵：Infinity - Infinity = NaN，比较函数返回 NaN 会让整个排序乱掉
        //    （实测踩过：选「最早上线」时，没有上线数据的 gta vi 反而排在第一）。
        if (va == null && vb == null) return 0;
        if (va == null) return 1;
        if (vb == null) return -1;
        return state.pickSort === "newest" ? va - vb : vb - va;
      }
      var ra = VERDICT_RANK[a.v.k], rb = VERDICT_RANK[b.v.k];
      if (ra !== rb) return ra - rb;
      var sa = a.r.score == null ? -1 : a.r.score, sb = b.r.score == null ? -1 : b.r.score;
      if (sb !== sa) return sb - sa;
      var rwa = a.r.rawScore == null ? sa : a.r.rawScore, rwb = b.r.rawScore == null ? sb : b.r.rawScore;
      if (rwb !== rwa) return rwb - rwa;
      return (b.r.parts.demand || 0) - (a.r.parts.demand || 0);
    });
    var shown = rows.slice(0, state.rowsShown);
    var yes = all.filter(function (x) { return x.v.k === "yes"; }).length;
    var judgeable = all.filter(function (x) { return x.r.score != null; }).length;
    // 🛑 竞争未测的条数必须显式给出：它们是"看得见、判不了"的那批，
    //    沉在列表里最容易被忽略 —— 点「🔍 竞争待核查」能按待测优先度集中看。
    var unmeasured = all.length - judgeable;
    $("pick-meta").textContent = "共 " + all.length + " 个（平台：" + (GSRC_LABEL[state.gsrc] || "全部平台") + "）· 可评估 " + judgeable +
      " 个 · 值得做 " + yes + " 个 · 竞争未测 " + unmeasured + " 个（点「🔍 竞争待核查」按待测优先度看）· 显示 " + shown.length;
    el.innerHTML = shown.map(function (x) { return pickRow(x.g); }).join("") ||
      '<p class="empty">没有符合条件的游戏</p>';
    if (rows.length > shown.length) {
      el.innerHTML += '<button class="more" id="pick-more">显示更多（共 ' + rows.length + " 个）</button>";
      $("pick-more").onclick = function () { state.rowsShown += 60; renderPick(); };
    }
  }

  // ══════════════════════════════════════════════════════════════════════
  // 🚀 潜伏列表（data/watchlist.json）
  //
  // 与「🎮 新游戏雷达」的分工：
  //   雷达      = 哪个游戏**在火**（要 Trends 曲线，吃配额、可能被限流）
  //   潜伏列表  = **还没火的时候该盯谁**（愿望单序位 / 发售日 / 未发售清单，零配额）
  //
  // 🛑 2026-09-21 用户反馈后改版（重要）：
  //    旧版是卡片流，按"窗口"分组 → 结果顶部全是「未定档 / TBA」的 Roblox 条目，
  //    **看不出哪个游戏最近发售**，等于没有信息量。
  //    现在改成**表格 + 默认按发售日从近到远排序**，「距今」单独成列（带颜色），
  //    未定档的默认折叠（无法按日期排序的东西不该占据版面）。
  //
  // 🛑 另一条约定不变：**每条必须给出可点链接**（商店页 / 来源页 / Trends / SERP / Discord）。
  //    trends.status 可能是 not-queried（省配额）或 429（被限流）——不显示曲线，但链接照给。
  //    绝不允许因为"没测到"就把条目藏起来。
  // ══════════════════════════════════════════════════════════════════════
  var WINDOW_LABEL = {
    build: "🟢 黄金窗口",
    fresh: "🆕 新上架（手游）",
    close: "🟡 临门 ≤30 天",
    far: "⚪ 远期 / 未定档",
    // 🆕 2026-10-02：临门（0~6 天）现在**就在清单里**（`watchlist.includeTooLate: true`）——
    //   档位名只描述事实（窗口窄），不再写「已来不及」（那读起来像"这条不该显示"）。
    "too-late": "🔴 临门 ≤7 天（窗口窄）",
    live: "🔵 已上线",
  };
  var W_ORDER = { build: 0, fresh: 1, close: 2, far: 3, "too-late": 4, live: 5 };
  var TRENDS_LABEL = {
    "not-queried": "未测",
    "429": "限流",
    empty: "无数据",
    error: "失败",
    ok: "已测",
  };
  var PRECISION_LABEL = { quarter: "季度", year: "仅年份", month: "仅月份", unknown: "未定档", day: "" };

  /** 距今文案（正数=还有几天，0/负=已到发售日 / 手游已上架几天） */
  function daysText(it) {
    if (it.releaseInDays == null) return "未定档";
    var d = it.releaseInDays;
    if (d < 0) return (it.source === "appstore" ? "已上架 " : "已发售 ") + Math.abs(d) + " 天";
    if (d === 0) return "就是今天";
    return d + " 天后";
  }

  // 🛑 2026-10-03：**默认顺序由服务端算好，前端不再重算**（单一事实源）。
  //   旧版这里有一份 `watchPrimary()` 复制服务端的主键，两边必然漂移 ——
  //   实测后果：服务端按"来源分层（steam 优先）"定 maxItems 截断，前端按 `rank` 排，
  //   于是"谁被留下"和"谁排在前面"是两套标准。
  //   现在：服务端输出即最终顺序（距离升序 + 同距离内发售/上架交错，见 watchlist.mjs），
  //   前端这个档位返回 0 = 保持服务端顺序；其它排序键靠**稳定排序**兜底（并列时仍按服务端顺序）。
  //   需要的"天数"字段（releaseInDays / daysSince）仍在条目里，别的排序键继续用。

  /** 表格里的链接列：永远给全，测不到也不影响点击 */
  function watchLinks(it) {
    var L = it.links || {};
    var out = [];
    if (L.page) {
      var isRbx = String(L.page).indexOf("roblox.com") > 0;
      out.push('<a target="_blank" rel="noopener" href="' + esc(L.page) + '">' +
        (it.source === "roblox" ? (isRbx ? "Roblox 页" : "来源页")
          : it.source === "appstore" ? "App Store 页" : "商店页") + "</a>");
    }
    if (L.source && L.source !== L.page) out.push('<a target="_blank" rel="noopener" href="' + esc(L.source) + '">BloxInformer</a>');
    if (L.trends) out.push('<a target="_blank" rel="noopener" href="' + esc(L.trends) + '">Trends</a>');
    if (L.serp) out.push('<a target="_blank" rel="noopener" href="' + esc(L.serp) + '">SERP</a>');
    if (L.discord) out.push('<a target="_blank" rel="noopener" href="' + esc(L.discord) + '">Discord</a>');
    return out.join(" · ");
  }

  var WATCH_SORTS = {
    // ⏱ 最近发售（默认）：**直接沿用服务端顺序**（距离升序 + 同距离内「发售/上架」交错）。
    //   不在前端重算 —— 两份公式必然漂移（详见上面那段注释）。
    date: function () { return 0; },
    // 🪟 窗口优先：黄金窗口最前
    window: function (a, b) {
      var wa = W_ORDER[a.window] == null ? 9 : W_ORDER[a.window];
      var wb = W_ORDER[b.window] == null ? 9 : W_ORDER[b.window];
      return wa - wb || WATCH_SORTS.date(a, b);
    },
    // 🔥 热度：Steam 愿望单序位（越小越热）；Roblox 无热度指标 → 按已有在线人数
    heat: function (a, b) {
      var ha = a.source === "steam" && a.rank ? a.rank : 1e6 - (a.players || 0);
      var hb = b.source === "steam" && b.rank ? b.rank : 1e6 - (b.players || 0);
      return ha - hb;
    },
    // 🎯 机会优先（默认）：先按结论档位（值得潜伏/值得先做 → 观察 → 临门≤7天 → 竞争已起/风险/暂不），同档按潜伏评分与 GPTs 热度比降序
    assess: function (a, b) {
      var BAND_ORDER = { go: 0, watch: 1, "too-late": 2, taken: 3, risk: 4, no: 5 };
      var ka = (a.assess && a.assess.band && a.assess.band.k) || "no";
      var kb = (b.assess && b.assess.band && b.assess.band.k) || "no";
      var ba = BAND_ORDER[ka] == null ? 5 : BAND_ORDER[ka];
      var bb = BAND_ORDER[kb] == null ? 5 : BAND_ORDER[kb];
      if (ba !== bb) return ba - bb;
      var da = a.releaseInDays != null ? 0 : 1, db = b.releaseInDays != null ? 0 : 1;
      if (da !== db) return da - db;
      var sa = a.assess && a.assess.score != null ? a.assess.score : -1;
      var sb = b.assess && b.assess.score != null ? b.assess.score : -1;
      if (sa !== sb) return sb - sa;
      var colA = a.cmp ? analyzeCmpClient(a.cmp, a).collision : null;
      var colB = b.cmp ? analyzeCmpClient(b.cmp, b).collision : null;
      var ca = (a.cmp && a.cmp.ratioPeak != null && !colA) ? a.cmp.ratioPeak : -1;
      var cb = (b.cmp && b.cmp.ratioPeak != null && !colB) ? b.cmp.ratioPeak : -1;
      if (ca !== cb) return cb - ca;
      return WATCH_SORTS.window(a, b);
    },
    // vs 基准词（2026-09-30）：真实搜索曲线优先按比值降序；泛词撞名排在真实曲线之后；未测沉底
    cmp: function (a, b) {
      var colA = a.cmp ? analyzeCmpClient(a.cmp, a).collision : null;
      var colB = b.cmp ? analyzeCmpClient(b.cmp, b).collision : null;
      var ra = a.cmp && a.cmp.ratioPeak != null ? a.cmp.ratioPeak : null;
      var rb = b.cmp && b.cmp.ratioPeak != null ? b.cmp.ratioPeak : null;
      if (ra == null && rb == null) return WATCH_SORTS.date(a, b);
      if (ra == null) return 1;
      if (rb == null) return -1;
      var validA = !colA && ra > 0 ? 1 : (ra > 0 ? 0 : -1);
      var validB = !colB && rb > 0 ? 1 : (rb > 0 ? 0 : -1);
      if (validA !== validB) return validB - validA;
      if (rb !== ra) return rb - ra;
      return WATCH_SORTS.date(a, b);
    },
    name: function (a, b) { return String(a.name).localeCompare(String(b.name)); },
  };

  function watchMatch(it) {
    if (state.watchSrc !== "all" && it.source !== state.watchSrc) return false;
    if (state.watchQ && String(it.name).toLowerCase().indexOf(state.watchQ) < 0) return false;
    // 未定档默认折叠：它们无法按日期排序，堆在最前面只会淹掉有日期的条目
    if (!state.watchTba && it.releaseInDays == null && !(state.watchSort === "assess" && it.assess && it.assess.band && it.assess.band.k === "go")) return false;
    return true;
  }

  /** 评估列：分数 + 分档，鼠标悬停看四个分项的理由（让人能一眼反驳） */
  /**
   * 评估列：三来源各有自己的评分（Roblox/Steam 未发售 = 潜伏；App Store 已上架 = 新上架「值得先做」）；
   * 没有评分的（各维全缺）→ **给出可操作的去处**，别只写一句「未进雷达」。
   * 🆕 2026-09-26（用户反馈）：旧版对 App Store / Steam 一律写「走建站推荐评估」，但常常兑现不了 ——
   *   旧版 Steam 清单只显示距发售 ≥7 天的条目（<7 天那轮就转正、从清单消失），
   *   所以清单里看到的 Steam 条目此刻**必然不在雷达里**。现在分三种情况如实说。
   * 🆕 2026-10-02：临门（0~6 天）已留在清单（`watchlist.includeTooLate: true`），
   *   所以下面「≥7 天」那句不再写「清单只收 ≥7 天」（那句话已经不成立了）。
   */
  function assessCell(it) {
    var a = it.assess;
    if (a) {
      if (a.score == null) {
        // 🆕 2026-09-26：评分器跑过但**各维度全缺**（列不出分）—— 如实说「数据不足」，
        //   绝不显示 null；理由与缺项照旧挂在 title 上，便于核对。
        return '<span class="dim" title="' + esc("数据不足：\n" + a.reasons.join("\n") +
          (a.missing.length ? "\n缺：" + a.missing.join(" / ") : "")) + '">数据不足（' + esc(a.band.t) + "）</span>";
      }
      var tip = "评分 " + a.score + " · " + a.band.t + "\n" + a.reasons.join("\n") +
        (a.missing.length ? "\n缺：" + a.missing.join(" / ") : "") +
        (it.serp && it.serp.at ? "\nSERP 测于 " + String(it.serp.at).slice(0, 10) : "");
      return '<span class="wk-band wk-' + a.band.k + '" title="' + esc(tip) + '">' + a.score + " " + esc(a.band.t) + "</span>";
    }
    if (gameByName(it.name)) {
      return '<a href="#" class="wk-goto" data-pick-name="' + esc(it.name) + '" title="切到「🎯 建站推荐」并按名字筛出这一条">在「🎯 建站推荐」里看 →</a>';
    }
    var d = it.releaseInDays;
    var why;
    if (d == null) why = "尚未定档 → 暂不评估（定档后临门那一轮会转正进雷达）";
    else if (d >= 7) why = "未进雷达（还有 " + d + " 天发售：还没到转正窗口，临门那一轮才推入雷达队列）";
    else if (d >= 0) why = "未进雷达（临门 " + d + " 天：本轮已推入雷达队列，下一轮采集后出现；清单里保留显示）";
    else if (d >= -14) why = "未进雷达（已发售 " + Math.abs(d) + " 天：在转正窗口内，下一轮出现）";
    else why = "未进雷达（已发售 " + Math.abs(d) + " 天，超出 14 天转正窗口 → 不会自动补入；可在建站推荐按名字搜）";
    return '<span class="dim" title="潜伏评分覆盖三来源：Roblox 五维（发布确定性/日期/内容面/社区/竞争）· Steam 六维（愿望单序位/发售窗口/可玩信号/官方热度/日期/竞争）· App Store 六维（榜单名次/新鲜度/口碑证据/内容面/开发者/竞争）">' + esc(why) + "</span>";
  }

  /**
   * 双线迷你图：候选（蓝实线）与**基准词的 0.1× 参照线**（橙虚线），同一刻度。
   * 为什么不用 sparkSvg：那个按单条序列自己归一化（峰值恒 100）→ 两条线放一起会变成一样高的假象。
   * 为什么参照线缩 0.1×：基准词量级通常远大于未发售游戏，直接画基准线会把候选压成一条平线
   *   （用户口径 2026-09-30：绝不能是一条直线）→ 缩比后候选的形状才看得见；
   *   缩比在 tooltip 里明确标注，是「为了让形状可见」的取景，不是美化数据。
   */
  function sparkCompare(term, base, refScale) {
    var t = term || [], b = base || [];
    if (t.length < 2) return "";
    var rs = refScale > 0 ? refScale : 0.1;
    var n = t.length, bb = [], k;
    for (k = 0; k < n; k++) bb.push((b[k] || 0) * rs);
    var mx = Math.max.apply(null, t.concat(bb).concat([1]));
    var W = 132, H = 34;
    function pathOf(arr) {
      var out = [];
      for (var i = 0; i < arr.length; i++) {
        out.push((i === 0 ? "M" : "L") + ((i / (n - 1)) * W).toFixed(1) + "," + (H - 4 - (arr[i] / mx) * (H - 10)).toFixed(1));
      }
      return out.join(" ");
    }
    return "<svg class=\"spark2\" viewBox=\"0 0 " + W + " " + H + "\" preserveAspectRatio=\"none\">" +
      "<path fill=\"none\" stroke=\"#ffb03a\" stroke-width=\"1\" stroke-dasharray=\"3 3\" d=\"" + pathOf(bb) + "\"/>" +
      "<path fill=\"none\" stroke=\"#4f9cf9\" stroke-width=\"1.6\" d=\"" + pathOf(t) + "\"/></svg>";
  }

  /**
   * 「相对基准词」单元格（2026-09-30 新增）。
   * 口径与雷达页的 cmpBadge 同一套（别各写一份）：
   *   · 比值来自同一次 Trends 请求的共享 0~100 整数刻度 → 低端精度粗，只看分档；
   *   · 0 不作否决（两种来源：Google 未报告该词 / 比值小到整数刻度看不见）；
   *   · 未测就是未测，绝不用 0 冒充。
   */
  function watchCmpCell(it) {
    if (it.source === "appstore") {
      return "<span class=\"dim\" title=\"这一支是已上架的新上架手游，不属于潜伏标的 → 不做 vs 基准词共测\">—</span>";
    }
    var c = it.cmp;
    if (!c) {
      return "<span class=\"dim\" title=\"共测按预算逐轮铺满，这条本轮还没轮到 —— 未测 ≠ 没有需求\">未测</span>";
    }
    if (c.ratioPeak == null) {
      return "<span class=\"dim\" title=\"" + esc(String(c.note || "基准词在本组尺度上取整为 0 → 比值不可测")) + "\">不可测</span>";
    }
    var col = analyzeCmpClient(c, it);
    var tt = cmpTier(c.ratioPeak);
    var zero = c.termPeak === 0 || c.ratioPeak === 0;
    var rs = c.refScale == null ? 0.1 : c.refScale;
    var why = zero
      ? (c.termHasData === false ? "Google 未报告该词" : "被整数刻度取整")
      : col.collision === "generic"
        ? "⚠️ 泛词撞名"
        : col.collision === "single_spike"
          ? "⚠️ 单点噪点"
          : tt.t;
    var tip = "峰值 " + c.ratioPeak + "× " + COMPARE + "（周均 " + (c.ratioAvg == null ? "—" : c.ratioAvg + "×") + "）" +
      (c.queryUsed ? "\n查询词：「" + c.queryUsed + "」" : "") +
      (col.collision ? "\n⚠️ 异常提示：" + col.reason + "（不参与潜伏加分与优先排序）" : "") +
      "\n绝对刻度：候选峰值 " + c.termPeak + " / 基准峰值 " + c.basePeak + " / 本组最高 " + c.groupPeak +
      "\n第二口径：÷(基准×" + rs + ") = " + (c.ratioVsRef == null ? "—" : c.ratioVsRef + "×") +
      "\n图上橙虚线 = 基准词×" + rs + " 的参照线 · 蓝实线 = 候选词走势" +
      "\n测于 " + String(c.at || "").slice(0, 16).replace("T", " ") + " · " + (c.geo || "");
    var cls = zero ? " z" : col.collision ? " warn" : tt.k === "t4" ? " hi" : "";
    return "<span class=\"wk-cmp" + cls + "\" title=\"" + esc(tip) + "\">" +
      c.ratioPeak + "× " + esc(COMPARE || "GPTs") + "<i class=\"dim\"> " + esc(why) + "</i></span>" + sparkCompare(c.series, c.baseSeries, c.refScale);
  }

  /** 共测覆盖（分母 = 服务端算的未发售池 stats.compare.pool） */
  function cmpMeta() {
    var cp = watch && watch.stats && watch.stats.compare;
    if (!cp || cp.mode !== "on") return "";
    return " · vs " + cp.baseline + " 已测 " + cp.measured + "/" + cp.pool + "（本轮新测 " + cp.ok + " · 待补 " + cp.skipped +
      " · 0 值 " + (cp.noData + cp.zero) + "：Google 未报告 " + cp.noData + " / 取整 " + cp.zero + "，不作否决）";
  }

  function watchRowHtml(it, i) {
    var bits = [];
    if ((it.genres || []).length) bits.push(esc(it.genres.slice(0, 3).join(" / ")));
    if (it.developer) bits.push(esc(it.developer));
    if (it.price) bits.push(esc(it.price));
    if (it.source === "steam") bits.push(it.demo ? "有 Demo" : "无 Demo");
    // 手游：评分人数 = 需求规模代理，星级 = 口碑；`ratings = 0` 是"还没人评"而不是"口碑差"
    if (it.source === "appstore") {
      bits.push(it.ratings ? "评分 " + (it.rating == null ? "—" : it.rating + "★") + "（" + fmtCount(it.ratings) + " 人）" : "评分 未取得（刚上架还没人评）");
    }
    if (it.status) bits.push(esc(it.status));
    // 🆕 2026-09-26：Steam 潜伏条目也补官方数据（评价数 / 好评率 / 在线）—— 与雷达侧同一份缓存与限额。
    // 🛑 **只在有值时才显示**：实测潜伏清单里 39 条 Steam 条目全是未发售，评价数/在线本来就是 0（抓成功、真没有），
    //    打出「评分 — · 评价 0」只是噪音。这批数据的直接价值是**预填雷达侧的缓存**（下一轮少发约百次请求）。
    if (it.source === "steam" && it.stats) {
      var s2 = it.stats;
      var rev2 = s2.reviews == null ? 0 : s2.reviews;
      var play2 = s2.playing == null ? 0 : s2.playing;
      if (rev2 > 0) {
        bits.push("评分 " + (s2.approval == null ? "—" : s2.approval + "%") + " · 评价 " + fmtCount(rev2) +
          (play2 > 0 ? " · 在线 " + fmtCount(play2) : ""));
      } else if (play2 > 0) {
        bits.push("在线 " + fmtCount(play2));
      }
    }
    // 官方关联结果（搜索/来源页解析出来的）：把置信度与拒绝原因如实显示，别让人以为都是确认过的
    var CONF = { high: "高", medium: "中", low: "低" };
    if (it.universeId) bits.push("官方关联" + (CONF[it.matchConfidence] || "?"));
    if (it.linkRejected) bits.push("⚠️ 归属不符：" + esc(it.linkRejected));
    if (it.live && it.liveStats) bits.push("访问 " + fmtCount(it.liveStats.visits) + " · 在线 " + fmtCount(it.liveStats.playing));
    var src = it.source === "roblox"
      ? "Roblox · " + esc(it.list || "BloxInformer") + (it.dataAt ? "（数据 " + String(it.dataAt).slice(0, 16).replace("T", " ") + "）" : "")
      : it.source === "appstore"
        ? "iOS · " + esc(it.list || "新上架") + (it.rank ? " #" + it.rank : "") + (it.geo ? " · " + esc(it.geo) : "")
        : "Steam" + (it.list ? " · " + esc(it.list) : "") + (it.rank ? " 愿望单#" + it.rank : "") +
          (sourceUrl("steam") ? " · <a target=\"_blank\" rel=\"noopener\" href=\"" + esc(sourceUrl("steam")) + "\" title=\"愿望单榜原始页面（我们读的就是这个榜）\">愿望单榜↗</a>" : "");
    var pr = PRECISION_LABEL[it.releasePrecision] || "";
    // 已经能玩的 → 窗口一律显示「已上线」（它的"还有几天"已经没有意义了）
    var win = it.live ? "live" : it.window;
    return "<tr>" +
      '<td class="num dim">' + (i + 1) + "</td>" +
      "<td><b>" + storeLinkHtml(it) + "</b>" + (bits.length ? '<div class="sub">' + bits.join(" · ") + "</div>" : "") + "</td>" +
      '<td class="hide-sm">' + assessCell(it) + "</td>" +
      '<td class="num">' + watchCmpCell(it) + "</td>" +
      '<td class="dim hide-sm">' + src + "</td>" +
      "<td>" + esc(it.released || "—") + (pr ? ' <span class="tag">' + pr + "</span>" : "") + "</td>" +
      '<td class="num ' + (win === "build" ? "up" : win === "close" ? "hot" : "dim") + '">' + (it.live ? "已可玩" : daysText(it)) + "</td>" +
      '<td><span class="tag">' + (WINDOW_LABEL[win] || esc(win || "—")) + "</span></td>" +
      '<td class="dim">' + watchLinks(it) + "</td>" +
      "</tr>";
  }

  /** 统计面板：BloxInformer 那份清单的规模、状态、窗口、评估分布（用户要的"统计"） */
  function renderWatchStats() {
    var el = $("watch-stats");
    if (!el) return;
    var s = (watch && watch.stats && watch.stats.robloxStats) || null;
    if (!s) { el.innerHTML = ""; return; }
    var chip = function (label, arr) {
      return '<div class="wk-stat"><span class="k">' + esc(label) + "</span>" +
        (arr || []).map(function (x) {
          return '<span class="wk-chip">' + esc(x[0]) + " <b>" + x[1] + "</b></span>";
        }).join("") + "</div>";
    };
    el.innerHTML =
      '<div class="wk-stat wk-stat-head"><span class="k">Roblox 未发售清单</span>' +
      '<span class="wk-chip">数据来源 <b>' + esc(s.sourceLabel) + "</b></span>" +
      '<span class="wk-chip">数据时间 <b>' + esc(String(s.dataAt).slice(0, 16).replace("T", " ")) + "</b></span>" +
      '<span class="wk-chip">原始 <b>' + s.fetchedFromSource + "</b></span>" +
      '<span class="wk-chip">剔除已发售 <b>' + s.droppedPast + "</b></span>" +
      '<span class="wk-chip">保留 <b>' + s.kept + "</b></span>" +
      '<span class="wk-chip">平均分 <b>' + (s.avgScore == null ? "—" : s.avgScore) + "</b></span></div>" +
      chip("有确切日期 / 有 Roblox 页 / 有 Discord", [["确切日期", s.dated], ["Roblox 页", s.withRobloxPage], ["Discord", s.withDiscord], ["YouTube", s.withYoutube]]) +
      chip("官方关联（搜索接口）", [
        ["已关联", s.linked], ["高置信", s.linkedHighConfidence],
        ["归属不符拒绝", s.linkRejected], ["已上线(可玩)", s.liveDetected], ["本轮交雷达", s.promotedToRadar], ["本轮新搜索", s.linkSearched],
      ]) +
      chip("按状态", s.byStatus) +
      chip("按窗口", s.byWindow) +
      chip("按潜伏评估", s.byBand) +
      chip("类型 Top", s.byGenre) +
      (function () {
        // 🆕 2026-09-26：三来源共用的分档统计（上面那块只统计 Roblox）
        var as = (watch.stats == null ? null : watch.stats.assess);
        if (!as) return "";
        return chip("三来源潜伏评估（Roblox · Steam · App Store）", [["已评分", as.scored], ["未评分", as.unscored]]) +
          chip("按来源", as.bySource) +
          chip("按分档", as.byBand) +
          chip("平均分", [["三来源", as.avgScore == null ? "—" : as.avgScore]]);
      })();
  }

  function renderWatch() {
    var el = $("watch-table");
    if (!el) return;
    if (!watch) { el.innerHTML = '<p class="empty">加载中…（若长期为空：先跑一次 <code>npm run watchlist</code>）</p>'; return; }
    var all = watch.items || [];
    var dated = all.filter(function (x) { return x.releaseInDays != null; });
    var rows = all.filter(watchMatch).slice().sort(WATCH_SORTS[state.watchSort] || WATCH_SORTS.date);
    var st = watch.stats || {};
    var meta = $("watch-meta");
    if (meta) {
      meta.textContent = "共 " + all.length + " 条（Steam " + (st.steam || 0) + " / Roblox " + (st.roblox || 0) +
        " / iOS 新上架 " + (st.appstore || 0) + "）· 有发售日 " + dated.length + " · 未定档 " + (all.length - dated.length) +
        (state.watchTba ? "（已展开）" : "（已折叠）") + " · 显示 " + rows.length + cmpMeta();
    }
    renderWatchStats();
    var notes = $("watch-notes");
    if (notes) {
      notes.innerHTML = (watch.notes || []).map(function (n) {
        return '<div class="wk-note">' + esc(n) + "</div>";
      }).join("");
    }
    if (!rows.length) { el.innerHTML = '<p class="empty">该筛选下暂无候选（换来源，或点「显示未定档」）</p>'; return; }
    el.innerHTML = '<div class="table-wrap"><table><thead><tr>' +
      // 🆕 2026-09-26：列头改成「评估（潜伏/新上架）」—— Roblox/Steam 是未发售（潜伏），
//   App Store 那支是**已上架的「新上架」**（用户问过「为什么上架了还有潜伏」）。
'<th class="num">#</th><th>游戏</th><th class="hide-sm">评估（潜伏/新上架）</th><th class="num">GPTs 对比</th><th class="hide-sm">来源</th><th>发售日</th>' +
      '<th class="num">距今</th><th>窗口</th><th>链接</th>' +
      "</tr></thead><tbody>" + rows.map(watchRowHtml).join("") + "</tbody></table></div>";
  }

  // ── 关键词池 ──
  function renderPool() {
    var el = $("pool-table");
    if (!pool) { el.innerHTML = '<p class="empty">加载中…</p>'; return; }
    var q = state.poolQ;
    var items = (pool.items || []).filter(function (x) {
      if (state.noise && x.noise) return false;
      if (state.watch && !(x.watch && x.watch.length)) return false;
      if (q && x.q.toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    $("pool-meta").textContent = "共 " + items.length + " 个词（词池总量 " + (pool.total || 0) + "）";
    el.innerHTML = '<div class="table-wrap"><table><thead><tr>' +
      '<th class="num">#</th><th>词</th><th>类型</th><th class="num">被带出次数</th><th class="hide-sm">来自哪些热搜</th><th class="num">搜索量</th><th>地区</th>' +
      "</tr></thead><tbody>" +
      items.slice(0, state.rowsShown).map(function (x, i) {
        return "<tr><td class=\"num dim\">" + (i + 1) + "</td>" +
          "<td>" + (x.watch && x.watch.length ? "★ " : "") + esc(x.q) + "</td>" +
          '<td class="dim">' +
            (x.kind === "trending" ? "热搜词" : x.kind === "game" ? "🎮 攻略词" : "相关词") + "</td>" +
          '<td class="num">' + (x.count || 0) + "</td>" +
          '<td class="dim hide-sm">' + esc((x.parents || []).slice(0, 3).join(", ") || "—") + "</td>" +
          '<td class="num">' + fmtVol(x.vol) + "</td>" +
          '<td class="dim">' + esc((x.geo || []).slice(0, 4).join(" ")) + "</td></tr>";
      }).join("") + "</tbody></table></div>" +
      (items.length > state.rowsShown ? '<button class="more" id="pool-more">显示更多（共 ' + items.length + " 条）</button>" : "");
  }

  // ── CSV ──
  function downloadCsv(name, rows, cols) {
    var e = function (v) {
      var s = v == null ? "" : String(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    var body = [cols.join(",")].concat(rows.map(function (r) { return cols.map(function (c) { return e(r[c]); }).join(","); })).join("\n");
    var blob = new Blob(["\uFEFF" + body], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
  }

  function currentHotRows() {
    if (!trends) return [];
    var out = [];
    Object.keys(trends.items).forEach(function (g) {
      if (state.geo !== "ALL" && g !== state.geo) return;
      trends.items[g].forEach(function (r) {
        if (pass(r, r.vol, r.growth)) {
          out.push({ q: r.q, geo: g, vol: r.vol, growth: r.growth, cats: (r.cats || []).join("|"), noise: r.noise || "", watch: (r.watch || []).join("|"), is_new: r.new ? 1 : 0 });
        }
      });
    });
    return out;
  }

  var aiRadar = null;
  function aiFilteredLeads() {
    if (!aiRadar) return [];
    var leads = (aiRadar.leads || []).slice();
    var srcFilter = state.aiSrc || "all";
    var catFilter = state.aiCat || "all";
    var qFilter = (state.aiQ || "").toLowerCase();
    var out = leads.filter(function (l) {
      var srcs = ((l.sources || []).concat(l.kinds || []).concat(l.signals || [])).join(" ").toLowerCase();
      if (srcFilter !== "all") {
        if (srcFilter === "breakout") {
          if (srcs.indexOf("breakout") < 0 && srcs.indexOf("github") < 0) return false;
        } else if (srcFilter === "producthunt") {
          if (srcs.indexOf("product hunt") < 0 && srcs.indexOf("producthunt") < 0) return false;
        } else if (srcFilter === "show hn") {
          if (srcs.indexOf("show hn") < 0) return false;
        } else if (srcFilter === "openrouter") {
          if (srcs.indexOf("openrouter") < 0) return false;
        } else if (srcFilter === "other") {
          if (srcs.indexOf("breakout") >= 0 || srcs.indexOf("github") >= 0 || srcs.indexOf("product hunt") >= 0 || srcs.indexOf("show hn") >= 0 || srcs.indexOf("openrouter") >= 0) return false;
        }
      }
      if (catFilter !== "all" && (l.category || "tool") !== catFilter) return false;
      if (qFilter) {
        var text = [l.term || "", l.summary || "", (l.sources || []).join(" "), (l.signals || []).join(" "), (l.examples || []).join(" "), (l.variants || []).join(" ")].join(" ").toLowerCase();
        if (text.indexOf(qFilter) < 0) return false;
      }
      return true;
    });
    var sortBy = state.aiSort || "default";
    if (sortBy === "newest") {
      out.sort(function (a, b) {
        var ta = a.publishedAt ? Date.parse(a.publishedAt) : (a.ageDays != null ? Date.now() - a.ageDays * 86400000 : 0);
        var tb = b.publishedAt ? Date.parse(b.publishedAt) : (b.ageDays != null ? Date.now() - b.ageDays * 86400000 : 0);
        return (tb || 0) - (ta || 0);
      });
    } else if (sortBy === "velocity") {
      out.sort(function (a, b) {
        var va = a.velocity != null ? a.velocity : (a.hnPoints || 0);
        var vb = b.velocity != null ? b.velocity : (b.hnPoints || 0);
        return vb - va;
      });
    } else if (sortBy === "dotcom") {
      out.sort(function (a, b) {
        var da = a.domain && a.domain.dotComFree === true ? 2 : (a.domain && a.domain.dotComFree === false ? 0 : 1);
        var db = b.domain && b.domain.dotComFree === true ? 2 : (b.domain && b.domain.dotComFree === false ? 0 : 1);
        if (db !== da) return db - da;
        return (b.velocity || 0) - (a.velocity || 0);
      });
    }
    return out;
  }

  function renderAi() {
    var box = $("ai-content");
    if (!box) return;
    if (!aiRadar) {
      box.innerHTML = '<p class="empty">AI &amp; 工具新词雷达数据加载中，或尚未生成 <code>data/ai-radar.json</code>（运行 <code>npm run ai-radar</code> 生成）…</p>';
      return;
    }
    var leads = aiRadar.leads || [];
    var breakouts = (aiRadar.breakout && aiRadar.breakout.repos) || aiRadar.breakouts || [];
    var ranked = (aiRadar.keywords && aiRadar.keywords.rows) || aiRadar.ranked || [];
    var filteredLeads = aiFilteredLeads();
    var metaEl = $("ai-meta");
    if (metaEl) {
      var updIso = aiRadar.updated || aiRadar.generated_at;
      var upd = updIso ? rel(updIso) : "未知";
      var freeDotComCount = leads.filter(function (x) { return x.domain && x.domain.dotComFree === true; }).length;
      metaEl.innerHTML = "更新于 <b>" + esc(upd) + "</b> · 新词线索 <b>" + filteredLeads.length + "</b>/" + leads.length +
        " 条 · 🟢.com未注册 <b>" + freeDotComCount + "</b> 个 · GitHub 爆发仓库 <b>" + breakouts.length + "</b> 个";
    }
    var html = "";
    if (ranked.length) {
      html += '<h3 style="margin:12px 0 8px;font-size:15px;">🏆 关键词建站决策榜（含搜索趋势 &amp; SERP 竞争）</h3>';
      html += '<div class="table-wrap"><table class="tbl"><thead><tr><th>排名</th><th>关键词</th><th>判定</th><th>日均搜索</th><th>SERP竞争</th><th>理由</th></tr></thead><tbody>';
      ranked.forEach(function (r, idx) {
        var dec = r.decision || r.verdict || "watch";
        var vCls = dec === "prioritize" || dec === "STRONG GO" || dec === "GO" ? "pk-go" : dec === "watch" || dec === "WATCH" ? "pk-watch" : "pk-skip";
        html += "<tr><td>" + (idx + 1) + "</td><td><b>" + esc(r.phrase || r.keyword || "") + "</b></td>" +
          '<td><span class="badge ' + vCls + '">' + esc(dec) + "</span></td>" +
          "<td><b>" + (r.per_day != null ? fmtVol(r.per_day) + "/天" : (r.total_score != null ? r.total_score : "—")) + "</b></td>" +
          "<td>" + esc((r.competition && r.competition.shape) || r.serp_shape || "—") + "</td>" +
          '<td class="sub">' + esc(r.why || (r.reasons || []).join("；") || "") + "</td></tr>";
      });
      html += "</tbody></table></div>";
    }
    html += '<h3 style="margin:14px 0 8px;font-size:15px;">🌱 早期新词与产品线索（含发现时间、源头上架时间与免费域名/证书核查）</h3>';
    if (!filteredLeads.length) {
      html += '<p class="empty">当前筛选条件下暂无匹配的新词线索</p>';
    } else {
      html += '<div class="table-wrap"><table class="tbl"><thead><tr>' +
        "<th>#</th><th>新词 / 产品名</th><th>⏱ 发现 / 上架时间</th><th>赛道 &amp; 模态</th><th>信号源 &amp; 热度</th><th class=\"num\">GPTs 对比</th><th>🌐 域名与同行</th><th>建议验证搜索词（点词看Trends）</th><th>代表上下文与原帖</th>" +
        "</tr></thead><tbody>";
      filteredLeads.forEach(function (l, idx) {
        var cat = l.category || "tool";
        var catBadge = cat === "ai" ? '<span class="badge pk-go">🤖 AI模型/Agent</span>'
          : cat === "media" ? '<span class="badge pk-watch">🎬 音视频/图像</span>'
          : cat === "game" ? '<span class="badge">🎮 游戏/模拟器</span>'
          : '<span class="badge">🛠 开发/效率工具</span>';
        var fmt = l.format || "text";
        var fmtBadge = fmt === "video" ? ' <span class="badge pk-watch">🎬视频</span>'
          : fmt === "voice" ? ' <span class="badge pk-watch">🎙语音</span>'
          : fmt === "image" ? ' <span class="badge">🖼图像</span>' : "";

        // 发现时间 + 源头上架时间
        var timeParts = [];
        if (l.ageDays != null) {
          var ad = Number(l.ageDays);
          var ageStr = ad < 1 ? "🚀 今日新上架（" + Math.max(1, Math.round(ad * 24)) + "h前）" : "🚀 " + ad.toFixed(1) + " 天前上架";
          var pubTip = l.publishedAt ? "源头发布时间：" + String(l.publishedAt).slice(0, 19).replace("T", " ") + " UTC" : "";
          timeParts.push('<span title="' + esc(pubTip) + '"><b>' + esc(ageStr) + "</b></span>");
        } else if (l.publishedAt) {
          timeParts.push('<span title="' + esc(l.publishedAt) + '"><b>🚀 ' + esc(rel(l.publishedAt)) + "上架</b></span>");
        }
        var seenIso = l.firstSeenAt || aiRadar.updated;
        if (seenIso) {
          timeParts.push('<span class="sub" title="雷达首次捕获：' + esc(seenIso) + '">👁 首见 ' + esc(rel(seenIso)) + "</span>");
        }
        var timeHtml = timeParts.join("<br>") || '<span class="sub">—</span>';

        // 信号源与热度指标
        var srcArr = l.sources && l.sources.length ? l.sources : (l.kinds || []);
        var srcBadges = srcArr.map(function (s) {
          return '<span class="badge">' + esc(s) + "</span>";
        }).join(" ");
        var metricHtml = "";
        if (l.stars != null) {
          metricHtml = '<div class="sub" style="margin-top:3px;">★ <b>' + fmtVol(l.stars) + "</b>" +
            (l.velocity ? ' · <span style="color:#7ee787">+' + fmtVol(l.velocity) + "/天</span>" : "") + "</div>";
        } else if (l.hnPoints != null && l.hnPoints > 0) {
          metricHtml = '<div class="sub" style="margin-top:3px;">▲ <b>' + l.hnPoints + "</b> pts</div>";
        }

        // 域名与同行证书
        var domHtml = '<span class="sub">未测</span>';
        if (l.domain && l.domain.dotComFree !== null) {
          var dc = l.domain.dotComFree
            ? '<span class="badge pk-go" title="' + esc(l.domain.slug + ".com 尚未注册") + '">🟢 .com未注册</span>'
            : '<span class="sub" title="' + esc(l.domain.slug + ".com 已被注册") + '">.com已占</span>';
          var nc = (l.domain.newCerts || []).length;
          var certBadge = nc > 0
            ? '<br><span class="badge pk-watch" title="近7天新签发证书域名：' + esc(l.domain.newCerts.join(", ")) + '">⚠️ 7天新证书×' + nc + "</span>"
            : "";
          domHtml = dc + certBadge;
        }

        // 建议验证搜索词（variants）
        var vars = l.variants && l.variants.length ? l.variants : [l.term];
        var qLinks = vars.slice(0, 3).map(function (q) {
          var tUrl = "https://trends.google.com/trends/explore?date=now%207-d&q=" + encodeURIComponent(q + (COMPARE ? "," + COMPARE : ""));
          return '<a class="kwchip" target="_blank" rel="noopener" href="' + esc(tUrl) + '" title="在 Google Trends 对比 7 天搜索趋势">📈 ' + esc(q) + "</a>";
        }).join(" ");

        // 代表上下文与原帖链接
        var pUrl = l.primaryUrl || (l.repo ? "https://github.com/" + l.repo : "") || (Array.isArray(l.about) ? l.about[0] : "");
        var summaryText = l.summary || (Array.isArray(l.about) ? l.about[1] : "") || ((l.examples || [])[0] || "");
        var exHtml = pUrl
          ? '<a target="_blank" rel="noopener" href="' + esc(pUrl) + '">🔗 原帖/仓库</a> · ' + esc(summaryText)
          : esc(summaryText);

        var sUrl = "https://www.google.com/search?q=" + encodeURIComponent(l.term || "");
        var tMainUrl = "https://trends.google.com/trends/explore?date=now%207-d&q=" + encodeURIComponent((l.term || "") + (COMPARE ? "," + COMPARE : ""));
        var nameLink = pUrl || sUrl;
        html += "<tr><td>" + (idx + 1) + "</td>" +
          '<td><b><a target="_blank" rel="noopener" href="' + esc(nameLink) + '">' + esc(l.term || "") + "</a></b>" +
          '<div class="sub" style="margin-top:2px;"><a target="_blank" rel="noopener" href="' + esc(tMainUrl) + '">📈Trends</a> · <a target="_blank" rel="noopener" href="' + esc(sUrl) + '">🔍SERP</a></div></td>' +
          '<td style="white-space:nowrap;">' + timeHtml + "</td>" +
          '<td style="white-space:nowrap;">' + catBadge + fmtBadge + "</td>" +
          '<td style="white-space:nowrap;">' + srcBadges + metricHtml + "</td>" +
          '<td class="num">' + watchCmpCell({ name: l.term, cmp: l.cmp, source: "ai" }) + "</td>" +
          '<td style="white-space:nowrap;">' + domHtml + "</td>" +
          "<td>" + qLinks + "</td>" +
          '<td class="sub">' + exHtml + "</td></tr>";
      });
      html += "</tbody></table></div>";
    }
    if (breakouts.length) {
      html += '<h3 style="margin:18px 0 8px;font-size:15px;">🚀 GitHub 早期飙升仓库（14天内新建 · 按日均涨星速度排序）</h3>';
      html += '<div class="table-wrap"><table class="tbl"><thead><tr><th>#</th><th>仓库</th><th>⏱ 创建时间</th><th>★ Stars</th><th>⚡ 日均涨星</th><th>单日增量</th><th>可搜索产品词</th><th>简介</th></tr></thead><tbody>';
      breakouts.forEach(function (b, idx) {
        var repoFull = b.repo || b.full_name || "";
        var repoName = b.name || repoFull.split("/").pop() || repoFull;
        var ghUrl = b.url || ("https://github.com/" + repoFull);
        var vel = b.velocity != null ? b.velocity : b.stars_per_day;
        var ageStr = b.age_days != null ? Number(b.age_days).toFixed(1) + " 天前" : "—";
        var createdTip = b.created_at ? "创建于 " + b.created_at : "";
        var tUrl = "https://trends.google.com/trends/explore?date=now%207-d&q=" + encodeURIComponent(repoName.replace(/[-_.]+/g, " "));
        html += "<tr><td>" + (idx + 1) + "</td>" +
          '<td><a target="_blank" rel="noopener" href="' + esc(ghUrl) + '"><b>' + esc(repoFull) + "</b></a></td>" +
          '<td style="white-space:nowrap;" title="' + esc(createdTip) + '">' + esc(ageStr) + "</td>" +
          '<td style="white-space:nowrap;">★ <b>' + fmtVol(b.stars || 0) + "</b></td>" +
          '<td style="white-space:nowrap;color:#7ee787;"><b>+' + (vel != null ? fmtVol(Math.round(Number(vel))) : "—") + "/天</b></td>" +
          '<td style="white-space:nowrap;">' + (b.delta != null ? "+" + fmtVol(b.delta) : "—") + "</td>" +
          '<td><a target="_blank" rel="noopener" href="' + esc(tUrl) + '" title="点此查看 Google Trends"><code>' + esc(repoName.replace(/[-_.]+/g, " ").toLowerCase()) + "</code></a></td>" +
          '<td class="sub">' + esc(b.description || "") + "</td></tr>";
      });
      html += "</tbody></table></div>";
    }
    box.innerHTML = html;
  }

  // ── 切换 ──
  /** 潜伏 → 建站推荐 深链（用户反馈：说走建站推荐评估，可我在建站推荐里根本看不到） */
  function gameByName(name) {
    if (!games) return null;
    var k = String(name).toLowerCase();
    var hit = null;
    (games.items == null ? [] : games.items).some(function (g) {
      if (String(g.name).toLowerCase() === k) { hit = g; return true; }
      return false;
    });
    return hit;
  }
  function gotoPick(name) {
    state.pickQ = String(name).toLowerCase();
    state.rowsShown = 200;
    switchTab("pick");
    var el = $("pick-q");
    if (el) el.value = name;
    renderPick();
  }
  /** 原始榜单页 URL（后端 stats.sourceUrls 下发，前端不手抄 —— 铁律 7） */
  function sourceUrl(k) {
    if (!watch) return "";
    var ws = watch.stats;
    if (!ws) return "";
    if (!ws.sourceUrls) return "";
    var u = ws.sourceUrls[k];
    return u == null ? "" : String(u);
  }
  /** 商店页链接挂到游戏名上（置顶）：Steam 商店 / App Store / Roblox 游戏页 */
  function storeLinkHtml(it) {
    var u = it.links == null ? "" : (it.links.page == null ? "" : it.links.page);
    if (!u) u = it.url == null ? "" : it.url;
    if (!u) return esc(it.name);
    return '<a target="_blank" rel="noopener" href="' + esc(u) + '" title="打开商店页 / 游戏页（愿望单、公告、评论都在这）">' + esc(it.name) + "</a>";
  }
  document.addEventListener("click", function (ev) {
    var t = ev.target;
    var a = t == null ? null : (t.closest ? t.closest("[data-pick-name]") : null);
    if (!a) return;
    ev.preventDefault();
    gotoPick(a.getAttribute("data-pick-name"));
  });
  // 🛑 不能在这里用 debounce()：它是文件后面才定义的 `var`（1981 行）—— 顶层直接调用会 TypeError。
  //    实测踩到：vm 里加载 app.js 直接抛 'debounce is not a function'（页面会白屏）。改自管定时器。
  var pickQEl = $("pick-q");
  var pickQTimer = 0;
  if (pickQEl) pickQEl.addEventListener("input", function (e) {
    var v = e.target.value;
    if (pickQTimer) clearTimeout(pickQTimer);
    pickQTimer = setTimeout(function () {
      state.pickQ = String(v == null ? "" : v).trim();
      state.rowsShown = 200;
      renderPick();
    }, 180);
  });
  function switchTab(tab) {
    state.tab = tab;
    state.rowsShown = 200;
    Array.prototype.forEach.call(document.querySelectorAll("#tabs button[data-tab]"), function (x) {
      var isOn = x.dataset.tab === tab || (tab === "games" && x.dataset.tab === "pick" && !x.closest("#nav-more"));
      x.classList.toggle("on", isOn);
    });
    var nm = $("nav-more");
    if (nm) nm.classList.toggle("has-on", tab === "pool" || tab === "hist" || tab === "games");
    syncHash();   // 当前页（含平台）写进 URL：切页/切平台都是可收藏的地址
    $("panel-hot").hidden = tab !== "hot";
    $("panel-hist").hidden = tab !== "hist";
    $("panel-pick").hidden = tab !== "pick";
    $("panel-watch").hidden = tab !== "watch";
    $("panel-games").hidden = tab !== "games";
    $("panel-pool").hidden = tab !== "pool";
    if ($("panel-ai")) $("panel-ai").hidden = tab !== "ai";
    // 顶部那排筛选（地区/分类/搜索）只服务"实时热词 / 7天留档"
    $("filters").hidden = tab === "games" || tab === "pool" || tab === "pick" || tab === "watch" || tab === "ai";
    if (tab === "hot") renderHot();
    if (tab === "hist") renderHist();
    if (tab === "pick") renderPick();
    if (tab === "watch") renderWatch();
    if (tab === "games") renderGames();
    if (tab === "pool") renderPool();
    if (tab === "ai") renderAi();
  }

  // ── 事件 ──
  $("tabs").addEventListener("click", function (ev) {
    var b = ev.target.closest("button[data-tab]");
    if (!b) return;
    switchTab(b.dataset.tab);
    var nm = $("nav-more");
    if (nm && nm.open) nm.open = false;
  });
  document.addEventListener("click", function (ev) {
    var gb = ev.target && ev.target.closest ? ev.target.closest("button[data-goto-tab]") : null;
    if (gb) { switchTab(gb.getAttribute("data-goto-tab")); return; }
    var nm = $("nav-more");
    if (nm && nm.open && (!ev.target.closest || !ev.target.closest("#nav-more"))) nm.open = false;
  });

  function bindBar(id, attr, setter) {
    $(id).addEventListener("click", function (ev) {
      var b = ev.target.closest("button[data-" + attr + "]");
      if (!b) return;
      setter(b.dataset[attr]);
      Array.prototype.forEach.call($(id).querySelectorAll("button"), function (x) { x.classList.toggle("on", x === b); });
      if (state.tab === "hot") renderHot();
      else if (state.tab === "hist") renderHist();
      else if (state.tab === "pick") renderPick();
      else if (state.tab === "games") renderGames();
      else if (state.tab === "pool") renderPool();
    });
  }
  bindBar("geo-bar", "geo", function (v) { state.geo = v; });
  bindBar("cat-bar", "cat", function (v) { state.cat = v; });
  bindBar("vol-bar", "vol", function (v) { state.vol = Number(v); });
  bindBar("growth-bar", "growth", function (v) { state.growth = Number(v); });
  bindBar("pick-sort", "psort", function (v) { state.pickSort = v; });
  // 🛑 之前漏了这行：`#pick-bar` 的三个筛选按钮（全部/值得做/缺攻略词）**点了没反应** —— 死 UI。
  //    现在补上绑定，并新增「🔍 竞争待核查」。
  bindBar("pick-bar", "pick", function (v) { state.pick = v; state.rowsShown = 200; });

  // 🎮 平台筛选（两页共用）：任一页点了，两个按钮组一起同步，并重渲染当前页
  ["game-src", "pick-src"].forEach(function (id) {
    var el = $(id);
    if (!el) return;
    el.addEventListener("click", function (ev) {
      var b = ev.target.closest("button[data-gsrc]");
      if (!b || b.disabled) return;
      state.gsrc = b.dataset.gsrc;
      state.rowsShown = 200;   // 换平台 = 新的列表，重置"显示更多"的展开量
      syncGsrc();
      syncHash();              // 地址栏跟着变成 #games/<平台>，可直接收藏
      if (state.tab === "pick") renderPick(); else renderGames();
    });
  });

  $("noise-btn").addEventListener("click", function () {
    state.noise = !state.noise;
    this.classList.toggle("on", state.noise);
    if (state.tab === "pool") renderPool(); else if (state.tab === "hot") renderHot(); else renderHist();
  });
  $("watch-btn").addEventListener("click", function () {
    state.watch = !state.watch;
    this.classList.toggle("on", state.watch);
    if (state.tab === "pool") renderPool(); else if (state.tab === "hot") renderHot(); else renderHist();
  });
  var debounce = function (fn, ms) {
    var t;
    return function () { clearTimeout(t); t = setTimeout(fn, ms); };
  };
  $("search").addEventListener("input", debounce(function (e) {
    state.q = e.target.value.trim().toLowerCase();
    renderHot();
  }, 180));
  $("pool-search").addEventListener("input", debounce(function (e) {
    state.poolQ = e.target.value.trim().toLowerCase();
    renderPool();
  }, 180));
  $("csv-btn").addEventListener("click", function () {
    downloadCsv("hot-keywords.csv", currentHotRows(), ["q", "geo", "vol", "growth", "cats", "noise", "watch", "is_new"]);
  });
  $("game-sort").addEventListener("click", function (ev) {
    var b = ev.target.closest("button[data-sort]");
    if (!b) return;
    state.gameSort = b.dataset.sort;
    state.rowsShown = 200;
    Array.prototype.forEach.call(this.querySelectorAll("button"), function (x) { x.classList.toggle("on", x === b); });
    renderGames();
  });
  // 🚀 潜伏列表：排序 / 来源两个单选组 + 未定档开关
  function bindWatchGroup(id, attr, key) {
    $(id).addEventListener("click", function (ev) {
      var b = ev.target.closest("button[data-" + attr + "]");
      if (!b) return;
      state[key] = b.dataset[attr];
      Array.prototype.forEach.call(this.querySelectorAll("button"), function (x) { x.classList.toggle("on", x === b); });
      renderWatch();
    });
  }
  bindWatchGroup("watch-sort", "wsort", "watchSort");
  bindWatchGroup("watch-src", "src", "watchSrc");
  if ($("ai-src")) {
    $("ai-src").addEventListener("click", function (ev) {
      var b = ev.target.closest("button[data-aisrc]");
      if (!b) return;
      state.aiSrc = b.dataset.aisrc;
      Array.prototype.forEach.call(this.querySelectorAll("button"), function (x) { x.classList.toggle("on", x === b); });
      renderAi();
    });
  }
  if ($("ai-cat")) {
    $("ai-cat").addEventListener("click", function (ev) {
      var b = ev.target.closest("button[data-aicat]");
      if (!b) return;
      state.aiCat = b.dataset.aicat;
      Array.prototype.forEach.call(this.querySelectorAll("button"), function (x) { x.classList.toggle("on", x === b); });
      renderAi();
    });
  }
  if ($("ai-sort")) {
    $("ai-sort").addEventListener("click", function (ev) {
      var b = ev.target.closest("button[data-aisort]");
      if (!b) return;
      state.aiSort = b.dataset.aisort;
      Array.prototype.forEach.call(this.querySelectorAll("button"), function (x) { x.classList.toggle("on", x === b); });
      renderAi();
    });
  }
  if ($("ai-csv")) {
    $("ai-csv").addEventListener("click", function () {
      var rows = aiFilteredLeads().map(function (l) {
        return {
          term: l.term || "",
          category: l.category || "tool",
          format: l.format || "text",
          sources: (l.sources || []).join("|"),
          firstSeenAt: l.firstSeenAt || "",
          publishedAt: l.publishedAt || "",
          ageDays: l.ageDays != null ? l.ageDays : "",
          stars: l.stars != null ? l.stars : "",
          velocity: l.velocity != null ? l.velocity : "",
          dotComFree: l.domain && l.domain.dotComFree != null ? l.domain.dotComFree : "",
          newCerts7d: l.domain && l.domain.newCerts ? l.domain.newCerts.length : 0,
          variants: (l.variants || []).join("|"),
          url: l.primaryUrl || "",
          summary: l.summary || ""
        };
      });
      downloadCsv("ai-new-terms.csv", rows, ["term", "category", "format", "sources", "firstSeenAt", "publishedAt", "ageDays", "stars", "velocity", "dotComFree", "newCerts7d", "variants", "url", "summary"]);
    });
  }
  if ($("ai-search")) {
    $("ai-search").addEventListener("input", debounce(function (e) {
      state.aiQ = e.target.value.trim().toLowerCase();
      renderAi();
    }, 180));
  }
  $("watch-search").addEventListener("input", debounce(function (e) {
    state.watchQ = e.target.value.trim().toLowerCase();
    renderWatch();
  }, 180));
  $("watch-tba").addEventListener("click", function () {
    state.watchTba = !state.watchTba;
    this.classList.toggle("on", state.watchTba);
    renderWatch();
  });
  $("watch-csv").addEventListener("click", function () {
    if (!watch) return;
    // CSV 导出**不受"未定档折叠"影响**：导出要全（折叠只是看板上的降噪）
    var csvRows = (watch.items || []).filter(function (it) {
      if (state.watchSrc !== "all" && it.source !== state.watchSrc) return false;
      if (state.watchQ && String(it.name).toLowerCase().indexOf(state.watchQ) < 0) return false;
      return true;
    }).sort(WATCH_SORTS[state.watchSort] || WATCH_SORTS.date);
    downloadCsv("watchlist.csv", csvRows.map(function (it) {
      var L = it.links || {};
      return {
        name: it.name, source: it.source, list: it.list || "", rank: it.rank || "",
        window: it.window || "", released: it.released || "", releaseInDays: it.releaseInDays == null ? "" : it.releaseInDays,
        releasePrecision: it.releasePrecision || "", players: it.players || "",
        assessScore: it.assess ? it.assess.score : "", assessBand: it.assess ? it.assess.band.t : "",
        assessReasons: it.assess ? it.assess.reasons.join(" | ") : "",
        status: it.status || "",
        genres: (it.genres || []).join("|"), developer: it.developer || "", price: it.price || "", demo: it.demo ? 1 : 0,
        // 手游专用：评分人数（需求代理）与星级（口碑）；列里保留空值以便 Excel 里筛
        rating: it.rating == null ? "" : it.rating, ratings: it.ratings == null ? "" : it.ratings,
        daysSince: it.daysSince == null ? "" : it.daysSince,
        trendsStatus: (it.trends && it.trends.status) || "",
        cmpWith: it.cmp ? it.cmp.with : "", cmpPeakRatio: it.cmp && it.cmp.ratioPeak != null ? it.cmp.ratioPeak : "",
        cmpVsRef: it.cmp && it.cmp.ratioVsRef != null ? it.cmp.ratioVsRef : "",
        cmpTermPeak: it.cmp ? it.cmp.termPeak : "", cmpBasePeak: it.cmp ? it.cmp.basePeak : "",
        cmpHasData: it.cmp ? String(it.cmp.termHasData) : "", cmpAt: it.cmp ? it.cmp.at : "",
        store: L.page || "", trends: L.trends || "", serp: L.serp || "",
      };
    }), ["name", "source", "list", "rank", "window", "assessScore", "assessBand", "assessReasons", "status",
        "released", "releaseInDays", "daysSince", "releasePrecision", "players", "genres", "developer", "price", "demo",
        "rating", "ratings", "trendsStatus", "store", "trends", "serp"]);
  });
  $("pool-csv").addEventListener("click", function () {
    if (!pool) return;
    downloadCsv("keyword-pool.csv", (pool.items || []).map(function (x) {
      return { q: x.q, kind: x.kind, count: x.count, vol: x.vol, growth: x.growth, geo: (x.geo || []).join("|"), parents: (x.parents || []).join("|"), watch: (x.watch || []).join("|") };
    }), ["q", "kind", "count", "vol", "growth", "geo", "parents", "watch"]);
  });

  document.addEventListener("click", function (ev) {
    var t = ev.target;
    if (t && t.id === "hot-more") { state.rowsShown += 500; renderHot(); return; }
    if (t && t.id === "hist-more") { state.rowsShown += 500; renderHist(); return; }
    if (t && t.id === "pool-more") { state.rowsShown += 500; renderPool(); return; }
    var tr = t && t.closest && t.closest("tr.row");
    if (tr && !t.closest("a")) toggleDetail(tr);
  });

  // ── 启动 ──
  // 先按 URL hash 落位（#games/roblox 这类地址可直接收藏/分享），再拉数据；
  // 三份产物是异步各自的，所以每加载完一份都会按 state.tab 决定要不要重渲染（见下）。
  initFromHash();
  fillRules("rules-pick-body", rulesHtml(pickRules()));   // 建站推荐的规则在前端常量里（与实现同文件）；games.json 到达后会再填一次（要用后端下发的 SERP 档位）
  fetchJson("data/trends.json").then(function (d) {
    trends = d;
    CATS = d.cats || {};
    GEOS = d.geos || Object.keys(d.items || {});
    COMPARE = d.compareWith || "";
    if (d.defaultGeo) DEFAULT_GEO = String(d.defaultGeo).toUpperCase();
    // config.json 会跟产物一起发布，优先用它（改配置 push 即生效，不必等下一轮采集）
    fetchJson("data/config.json").then(applyTrendsConfig).catch(function () {});
    $("updated").textContent = "更新于 " + rel(d.updated);
    buildBars();
    renderHot();
  }).catch(function () {
    $("hot-table").innerHTML = '<p class="empty">还没有数据，先在终端跑一次：<code>npm run collect</code></p>';
  });
  fetchJson("data/games.json").then(function (d) {
    games = d;
    FRESH.games = d.updated || null;
    renderFresh();
    // 雷达分数的算法自述（随产物下发；缺失时给兜底文案，不静默空白）
    fillRules("rules-games-body", rulesHtml(d.scoring || { title: "雷达分数", note: "本份数据未带算法说明（旧产物），规则见 README。" }));
    // 推荐页的规则块要**重填一次**：竞争那一行引用 games.json 下发的自动 SERP 档位（后端是唯一事实源）
    fillRules("rules-pick-body", rulesHtml(pickRules()));
    updateGsrcCounts();   // 平台按钮上直接显示各来源条数（看清分布，别被单平台刷屏）
    if (state.tab === "games") renderGames();
    if (state.tab === "pick") renderPick();
    if ( $("filters") ) $("filters").hidden = state.tab !== "hot" && state.tab !== "hist";
  }).catch(function () {});
  // 潜伏列表：独立文件（data/watchlist.json），零 Trends 配额，随每小时采集一起刷新
  fetchJson("data/watchlist.json").then(function (d) {
    watch = d;
    FRESH.watch = d.updated || null;
    renderFresh();
    fillRules("rules-watch-body", rulesHtml(d.rules || { title: "潜伏评分", note: "本份数据未带算法说明（旧产物），规则见 README。" }));
    if (state.tab === "watch") renderWatch();
  }).catch(function () {});
  fetchJson("data/ai-radar.json").then(function (d) {
    aiRadar = d;
    FRESH.ai = d.updated || d.generated_at || null;
    renderFresh();
    if (state.tab === "ai") renderAi();
  }).catch(function () {
    if (state.tab === "ai") renderAi();
  });
  // 词池用于行内"相关词"展开，后台静默加载
  fetchJson("data/keywords.json").then(function (d) {
    pool = d;
    poolIndex = {};
    (d.items || []).forEach(function (x) {
      if (x.kind !== "related") return;
      (x.parents || []).forEach(function (p) {
        var k = String(p).toLowerCase();
        (poolIndex[k] = poolIndex[k] || []).push({ q: x.q, count: x.count || 0 });
      });
    });
    Object.keys(poolIndex).forEach(function (k) {
      poolIndex[k].sort(function (a, b) { return b.count - a.count; });
      poolIndex[k] = poolIndex[k].slice(0, 30);
    });
    renderHot();
  }).catch(function () {});

  // ── 收尾：启动自动刷新（探针与原理见本文件上方 AUTO 那段注释）──
  // 放最后：它只关心"现在是哪一轮"，与上面的取数互不依赖；先让页面把数据渲出来再开始轮询。
  startAutoRefresh();
})();

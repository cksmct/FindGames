/**
 * 潜伏列表的「vs 基准词（GPTs）」共测（2026-09-30 新增）
 *
 * 为什么单独一份：潜伏清单的条目**没有曲线**（原设计零 Trends 配额），
 * 所以雷达那套 `enrichCompare`（要求 `it.series` 有量）在这里一条都用不上 ——
 * 它只会静默跳过全部条目，这就是「潜伏页永远看不到 vs GPTs」的直接原因。
 *
 * 做法：把**候选 + 基准词**放进**同一次** Trends explore 请求（最多 5 个词 → 4+1），
 * 拿到共享尺度后给每个候选写一条 `cmp` 记录，落进旁路缓存 `.watchlist-compare.json`
 * （点文件，不上站；条目按名字读缓存 → 被 maxItems 截掉的条目下次进清单时也有值）。
 *
 * 三条硬约束（与项目一贯口径一致）：
 *   ① **不拿 0 当否决**：0 有两种来源（Google 未报告该词 / 比值小到整数刻度看不见），
 *      页面只如实显示，**不参与潜伏评分、不降档**（用户口径 2026-09-30）；
 *   ② 失败（429 / 列数不符 / 空曲线）**不写缓存**，条目保持「未测」—— 限流 ≠ 没需求；
 *   ③ 共测**先于雷达**（buildWatchlist 在 collect.mjs 里跑在雷达之前）→ 配额自然优先。
 *
 * 参照刻度 `refScale`（默认 0.1）：基准词量级远大于未发售游戏时会整体压平（用户口径：
 * 「绝不能是一条直线」）→ 除 `ratioPeak`（÷基准）外另算 `ratioVsRef`（÷(基准×0.1) = ×10），
 * 迷你图上把基准线按 0.1× 缩比画出来，小词才有可见形状。两个数都如实标注口径。
 */
import { dataPath, readJson, writeJson, iso, log, sleep } from "./util.mjs";
import { fetchCompareGroup, buildCompareQuery, analyzeCompareCurve, hasStrongGameToken } from "./interest.mjs";

export const WL_CMP_VERSION = 1;

const DEFAULTS = {
  enabled: true,
  baseline: "",
  batch: 4,
  maxPerRun: 60,
  ttlDays: 7,
  gapMs: 2500,
  rateLimitStop: 2,
  sources: ["steam", "roblox"],
  onlyUnreleased: true,
  refScale: 0.1,
};

export function cmpCfg(cfg) {
  const w = (cfg && cfg.watchlist) || {};
  const c = Object.assign({}, DEFAULTS, w.compare || {});
  c.sources = (c.sources || DEFAULTS.sources).map((s) => String(s).toLowerCase());
  if (!c.baseline) c.baseline = (cfg && cfg.trendsCompare) || "";
  if (!(c.refScale > 0)) c.refScale = 0.1;
  return c;
}

const keyOf = (n) => String(n || "").trim().toLowerCase();
const peakOf = (a) => (a && a.length ? Math.max.apply(null, a) : 0);
const avgOf = (a) => (a && a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

/** 缓存文件（点文件 → 不会被工作流打包上站） */
export function compareCachePath(cfg) {
  return dataPath(cfg, ".watchlist-compare.json");
}

export function loadCompareCache(cfg) {
  const doc = readJson(compareCachePath(cfg), null);
  if (!doc || doc._v !== WL_CMP_VERSION || !doc.items) return { _v: WL_CMP_VERSION, updated: "", items: {} };
  return doc;
}

/** 条目是否需要测（未测 / 过期 / 基准词换了 → 都要重测） */
export function needsCompare(it, cache, c, now) {
  const rec = cache.items[keyOf(it.name)];
  if (!rec || !rec.at) return true;
  if (String(rec.with || "") !== String(c.baseline || "")) return true;
  const expectedQ = buildCompareQuery(it.name, "game");
  if (expectedQ !== it.name && rec.queryUsed !== expectedQ && analyzeCompareCurve(rec, it).collision === "generic") return true;
  // Trends 直接拒词（HTTP 400）不是「未测」，而是「测不了」→ 30 天内不再为它花请求
  if (rec.blocked) return now - new Date(rec.at).getTime() >= 30 * 86400000;
  return now - new Date(rec.at).getTime() >= (c.ttlDays || 7) * 86400000;
}

/** 把缓存里的测量结果贴回条目（被 maxItems 截掉的条目下次进清单照样有值） */
export function attachCompare(items, cache) {
  let n = 0;
  for (const it of items || []) {
    if (!it || !it.name) continue;
    const rec = cache.items[keyOf(it.name)];
    if (rec) {
      if (!rec.name) rec.name = String(it.name);
      const col = analyzeCompareCurve(rec, it);
      rec.collision = col.collision;
      rec.collisionReason = col.reason || "";
      it.cmp = rec;
      n++;
    }
  }
  return n;
}

/** 候选排序：Steam 愿望单序位（越小越热）→ 潜伏评分 → 距发售近的优先 */
function cmpPriority(a, b) {
  const ra = a.rank == null ? 1e6 : Number(a.rank);
  const rb = b.rank == null ? 1e6 : Number(b.rank);
  if (ra !== rb) return ra - rb;
  const sa = a.assess && a.assess.score != null ? a.assess.score : -1;
  const sb = b.assess && b.assess.score != null ? b.assess.score : -1;
  if (sa !== sb) return sb - sa;
  const da = a.releaseInDays == null ? 1e6 : Math.max(0, a.releaseInDays);
  const db = b.releaseInDays == null ? 1e6 : Math.max(0, b.releaseInDays);
  return da - db;
}

/** 只测**未发售**：iOS 那支是「已上架」（window=fresh），不是潜伏标的（用户口径 2026-09-30） */
export function isCandidate(it, c) {
  if (!it || !it.name) return false;
  if (c.sources.length && c.sources.indexOf(String(it.source || "").toLowerCase()) < 0) return false;
  if (c.onlyUnreleased) {
    if (it.source === "appstore") return false;
    if (it.releaseInDays != null && it.releaseInDays < 0) return false;
  }
  return true;
}

/**
 * 跑一轮共测。
 * @param {object} opts { maxPerRun, geo } —— maxPerRun 覆盖配置（一次性全量用）
 */
export async function enrichWatchlistCompare(cfg, session, items, opts = {}) {
  const c = cmpCfg(cfg);
  const out = {
    mode: "off", baseline: c.baseline, refScale: c.refScale,
    pool: 0, eligible: 0, measured: 0, cached: 0, ok: 0, failed: 0,
    batches: 0, limited: 0, skipped: 0, zero: 0, noData: 0, blocked: 0, pruned: 0,
  };
  const cache = loadCompareCache(cfg);
  out.cached = attachCompare(items, cache);
  const maxPerRun = opts.maxPerRun == null ? c.maxPerRun : Number(opts.maxPerRun);
  if (!c.enabled || !session || !c.baseline || !(maxPerRun > 0)) {
    out.mode = "off";
    log("dim", "    潜伏共测跳过（vs " + (c.baseline || "基准词") + " 未执行）：" +
      (!c.enabled ? " watchlist.compare.enabled=false" : "") +
      (!session ? " 没有 Trends 会话" : "") +
      (!c.baseline ? " 没配 config.trendsCompare" : "") +
      (!(maxPerRun > 0) ? " 预算为 0" : ""));
    return out;
  }
  const now = Date.now();
  const geo = opts.geo || (cfg.games && cfg.games.geos && cfg.games.geos[0]) || cfg.trendsDefaultGeo || "US";
  const pool = [];
  for (const it of items || []) if (isCandidate(it, c)) pool.push(it);
  out.pool = pool.length;
  const todo = pool.filter((it) => needsCompare(it, cache, c, now));
  out.eligible = todo.length;
  todo.sort(cmpPriority);
  const pickedRaw = todo.slice(0, maxPerRun);
  // 专有词根与泛词分批隔离，防止泛词大词把同组其它候选挤压取整为 0
  const picked = pickedRaw.filter((x) => hasStrongGameToken(x.name))
    .concat(pickedRaw.filter((x) => !hasStrongGameToken(x.name)));
  out.skipped = todo.length - picked.length;
  const size = Math.max(1, Math.min(4, c.batch || 4));
  const gapMs = c.gapMs == null ? 2500 : c.gapMs;

  async function measure(group) {
    if (!group || !group.length) return true;
    const names = group.map((x) => String(x.name).trim());
    const queries = group.map((x) => buildCompareQuery(x.name, "game"));
    out.batches++;
    try {
      const d = await fetchCompareGroup(session, queries.concat(c.baseline), geo, {
        timeframe: (cfg.games && cfg.games.timeframe) || "now 7-d",
        sampleEveryHours: (cfg.games && cfg.games.sampleEveryHours) || 4,
      });
      const baseSeries = d.seriesByTerm[c.baseline] || [];
      const basePeak = peakOf(baseSeries);
      const groupPeak = Math.max.apply(null, [basePeak].concat(queries.map((q) => peakOf(d.seriesByTerm[q] || []))));
      const parts = [];
      for (let idx = 0; idx < group.length; idx++) {
        const it = group[idx];
        const name = String(it.name).trim();
        const qUsed = queries[idx];
        const s = d.seriesByTerm[qUsed] || [];
        const termPeak = peakOf(s);
        const ratioPeak = basePeak > 0 ? Number((termPeak / basePeak).toFixed(3)) : null;
        const ratioAvg = avgOf(baseSeries) > 0 ? Number((avgOf(s) / avgOf(baseSeries)).toFixed(3)) : null;
        const rec = {
          name, queryUsed: qUsed, at: iso(), with: c.baseline, geo, refScale: c.refScale,
          termPeak, basePeak, groupPeak, points: s.length,
          ratioPeak, ratioAvg,
          ratioVsRef: ratioPeak == null ? null : Number((ratioPeak / c.refScale).toFixed(2)),
          termHasData: d.hasDataByTerm[qUsed] === undefined ? null : d.hasDataByTerm[qUsed],
          baseHasData: d.hasDataByTerm[c.baseline] === undefined ? null : d.hasDataByTerm[c.baseline],
          note: basePeak > 0 ? "" : "基准词在本组尺度上取整为 0（量级差太大）→ 比值不可测",
          series: s, baseSeries,
        };
        const col = analyzeCompareCurve(rec, it);
        rec.collision = col.collision;
        rec.collisionReason = col.reason || "";
        cache.items[keyOf(name)] = rec;
        it.cmp = rec;
        out.ok++;
        if (termPeak === 0) { if (rec.termHasData === false) out.noData++; else out.zero++; }
        parts.push((ratioPeak == null ? "不可测" : ratioPeak + "x") + " " + name);
      }
      log("dim", "    vs " + c.baseline + "（" + geo + "）：" + parts.join(" · "));
      out.limited = 0;
    } catch (e) {
      const msg = String((e && e.message) || "");
      if (/400/.test(msg) && group.length > 1) {
        const half = Math.ceil(group.length / 2);
        log("warn", "    vs " + c.baseline + " 整组 400（" + names.join(" / ") + "）→ 拆半重试，避免一个坏词连坐其它游戏");
        const a = await measure(group.slice(0, half));
        await sleep(gapMs);
        const b = await measure(group.slice(half));
        return a && b;
      }
      if (/400/.test(msg)) {
        const it = group[0];
        const name = String(it.name).trim();
        const rec = {
          name, at: iso(), with: c.baseline, geo, refScale: c.refScale, blocked: true, error: msg,
          termPeak: null, basePeak: null, groupPeak: null, points: 0,
          ratioPeak: null, ratioAvg: null, ratioVsRef: null, termHasData: null, baseHasData: null,
          note: "Trends explore 直接拒绝了这个查询（HTTP 400）—— 与我们无关，是 Google 侧不接受这个词；30 天内不再重试",
        };
        cache.items[keyOf(name)] = rec;
        it.cmp = rec;
        out.blocked++;
        log("warn", "    " + name + "：Trends 拒绝该查询（HTTP 400）→ 如实标「不可测」");
        return true;
      }
      out.failed += group.length;
      const limited = /429/.test(msg);
      if (limited) out.limited++;
      log("warn", "    vs " + c.baseline + " 取数失败（" + names.join(" / ") + "）：" + msg + " —— 不写缓存，保持「未测」");
      if (limited && out.limited >= (c.rateLimitStop || 2)) return false;
    }
    await sleep(gapMs);
    return true;
  }

  for (let i = 0; i < picked.length; i += size) {
    const keep = await measure(picked.slice(i, i + size));
    if (!keep) {
      log("warn", "    潜伏共测连续 " + out.limited + " 组限流 → 本轮提前结束（剩余 " + Math.max(0, picked.length - i - size) + " 个留给下一轮）");
      break;
    }
  }
  const cutoff = now - 90 * 86400000;
  for (const k of Object.keys(cache.items)) {
    const r = cache.items[k];
    if (!r || !r.at || new Date(r.at).getTime() < cutoff) { delete cache.items[k]; out.pruned++; }
  }
  // 「有结果」按**池内实际有值的条目**重算（不是 cached+ok）：
  //   ① blocked（Trends 拒词）不算「有结果」——它是「测不了」，页面要如实分开；
  //   ② 同一轮里既没进过缓存、也没测成功的条目本来就不该被算进去。
  let withValue = 0, blockedN = 0;
  for (const it of pool) {
    const r = cache.items[keyOf(it.name)];
    if (!r) continue;
    if (r.blocked) blockedN++; else withValue++;
  }
  out.measured = withValue;
  out.blocked = blockedN;
  out.mode = "on";
  cache._v = WL_CMP_VERSION;
  cache.updated = iso();
  writeJson(compareCachePath(cfg), cache, true);
  return out;
}


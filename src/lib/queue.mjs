/**
 * 候选队列：来源层每轮会产出几百个新名字，而 Google Trends 曲线接口限流严格，
 * 必须按新鲜度与先手价值分级排队验证。
 *
 * 文件：data/.queue.json（以 . 开头 → 不会被打包进静态站点）
 */
import { dataPath, readJson, writeJson, iso } from "./util.mjs";
import { AAA_FRANCHISES, looksNonEnglish } from "./detect.mjs";

const KEY = (s) => String(s || "").trim().toLowerCase();

/**
 * 队列优先级（5 = VIP 刚上架/潜伏转正，1 小时内必验）：
 *   5  VIP 新星       —— 潜伏清单转正（via=watchlist-live）或源头创建 ≤ 14 天的真新作
 *   4  Roblox / iOS新 —— 活跃度最高的新游来源
 *   3  真·新上架      —— Steam 新发售/未发售、Poki/CrazyGames/itch 热门新作
 *   2  网页小游戏     —— itch 普通列表
 *   1  榜单常客       —— Steam 热销、App Store 畅销、Google Play 热门榜（48h 快速淘汰，绝不积压）
 */
const PRIO = (it) => {
  if (it.prio) return it.prio;
  if (it.via === "watchlist-live") return 5;
  if (it.created) {
    const ageDays = (Date.now() - Date.parse(it.created)) / 86400_000;
    if (Number.isFinite(ageDays) && ageDays >= -2 && ageDays <= 14) return 5;
  }
  if (it.source === "roblox") return 4;
  if (it.source === "appstore") return String(it.kind || "").startsWith("new") ? 4 : 1;
  if (it.source === "poki" || it.source === "crazygames") return 3;
  if (it.source === "itch") return (it.kind === "hot" || /popular|top-rated/i.test(String(it.list || ""))) ? 3 : 2;
  if (it.source === "googleplay") return 1;
  if (it.kind === "new" || it.kind === "upcoming") return 3;
  return 1;
};

export function loadQueue(cfg) {
  const j = readJson(dataPath(cfg, ".queue.json"));
  const items = j && Array.isArray(j.items) ? j.items : [];
  return { updated: (j && j.updated) || null, items };
}

export function pushQueue(cfg, incoming, known) {
  const q = loadQueue(cfg);
  const have = new Map(q.items.map((x) => [KEY(x.name), x]));
  const seen = [];
  let added = 0;
  let bumped = 0;
  const now = iso();
  for (const it of incoming || []) {
    const rawName = String((it && it.name) || "").trim();
    const k = KEY(rawName);
    if (!k || k.length < 2 || rawName.length > 52) continue;
    if (AAA_FRANCHISES.test(rawName) || looksNonEnglish(rawName)) continue;
    if (known && known.has(k)) { seen.push(k); continue; }
    const prio = PRIO(it);
    const exist = have.get(k);
    if (exist) {
      if (prio > (exist.prio || 0)) { exist.prio = prio; bumped++; }
      for (const k2 of Object.keys(it)) {
        if (k2 === "addedAt" || k2 === "prio") continue;
        if (it[k2] !== undefined) exist[k2] = it[k2];
      }
      continue;
    }
    const item = Object.assign({}, it, { addedAt: now, prio });
    have.set(k, item);
    q.items.push(item);
    added++;
  }
  const g = cfg.games || {};
  const max = Math.min(1200, (g.queue && g.queue.max) || 1200);
  const ttlHigh = Math.min(7, (g.queue && g.queue.ttlDays) || 7) * 86400000;
  const ttlLow = 2 * 86400000;
  const nowMs = Date.now();
  q.items = q.items
    .filter((x) => {
      if (!x || !x.addedAt || AAA_FRANCHISES.test(String(x.name || "")) || looksNonEnglish(String(x.name || ""))) return false;
      const age = nowMs - new Date(x.addedAt).getTime();
      return age <= ((x.prio || 1) <= 1 ? ttlLow : ttlHigh);
    })
    .sort((a, b) => (b.prio || 0) - (a.prio || 0) || String(b.addedAt).localeCompare(String(a.addedAt)))
    .slice(0, max);
  writeJson(dataPath(cfg, ".queue.json"), { updated: now, items: q.items }, true);
  return { added, bumped, total: q.items.length, seen };
}

export function peekQueue(cfg, n) {
  const limit = Math.max(0, n);
  const items = loadQueue(cfg).items.slice()
    .sort((a, b) => (b.prio || 0) - (a.prio || 0) || String(b.addedAt).localeCompare(String(a.addedAt)));
  const g = (cfg && cfg.games) || {};
  if ((g.queue && g.queue.fairShare) === false) return items.slice(0, limit);

  // VIP (prio >= 5) 刚上架或潜伏转正的新游优先插队直通，剩余名额按来源公平轮转
  const vip = items.filter((x) => (x.prio || 0) >= 5).slice(0, Math.ceil(limit * 0.5));
  const vipSet = new Set(vip.map((x) => KEY(x.name)));
  const rest = items.filter((x) => !vipSet.has(KEY(x.name)));

  const bySrc = new Map();
  for (const it of rest) {
    const k = it.source || "unknown";
    if (!bySrc.has(k)) bySrc.set(k, []);
    bySrc.get(k).push(it);
  }
  const order = Array.from(bySrc.keys())
    .sort((a, b) => ((bySrc.get(b)[0] || {}).prio || 0) - ((bySrc.get(a)[0] || {}).prio || 0));
  const cursor = new Map(order.map((k) => [k, 0]));
  const out = [...vip];
  while (out.length < limit) {
    let advanced = false;
    for (const k of order) {
      if (out.length >= limit) break;
      const arr = bySrc.get(k);
      const i = cursor.get(k);
      if (i >= arr.length) continue;
      cursor.set(k, i + 1);
      out.push(arr[i]);
      advanced = true;
    }
    if (!advanced) break;
  }
  return out;
}

export function dropQueue(cfg, names) {
  const kill = new Set((names || []).map(KEY));
  const q = loadQueue(cfg);
  const items = q.items.filter((x) => !kill.has(KEY(x.name)));
  writeJson(dataPath(cfg, ".queue.json"), { updated: iso(), items }, true);
  return q.items.length - items.length;
}

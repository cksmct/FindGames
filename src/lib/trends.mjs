/**
 * Google Trends 采集层
 *
 * 数据源：trends.google.com 的 batchexecute 内部接口 rpcid=i0OFE
 * （即 "Trending Now / 实时上升热搜" 面板背后那一个请求）。
 *
 * 单项返回结构（已实测确认）：
 *   [0]  query      热搜词
 *   [2]  geo        地区码
 *   [3]  [ts]       时间戳(秒)
 *   [6]  vol        搜索量分桶 100/200/.../1000000/2000000
 *   [8]  growth     涨幅分桶 50/75/100/200/.../1000 (%)
 *   [9]  rel[]      相关搜索词(最多 150+)
 *   [10] cats[]     官方分类 ID 数组(可多个)
 */
import { log, retry, sleep } from "./util.mjs";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

const HOME = "https://trends.google.com/?geo=US";
const BATCH =
  "https://trends.google.com/_/TrendsUi/data/batchexecute?rpcids=i0OFE&hl=en-US&tz=-480&sct=1";

/** 建立会话：拿到 NID 等 cookie，后续请求带上可显著降低被拦概率 */
export async function createSession() {
  const session = { cookie: "", tz: "-480", hl: "en-US" };
  try {
    const r = await fetch(HOME, { headers: { "user-agent": UA, "accept-language": session.hl } });
    const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
    session.cookie = sc.map((c) => c.split(";")[0]).join("; ");
  } catch (e) {
    log("warn", `获取 Google cookie 失败(${e.message})，将不带 cookie 继续`);
  }
  return session;
}

function headers(session, referer) {
  const h = {
    "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
    "user-agent": UA,
    "accept-language": session.hl,
    origin: "https://trends.google.com",
    referer,
  };
  if (session.cookie) h.cookie = session.cookie;
  return h;
}

/** 解析 batchexecute 的 )]}' 前缀响应，取出目标 rpc 的 JSON */
function unwrapBatch(text) {
  for (const line of text.split("\n")) {
    if (!line.includes('"wrb.fr"')) continue;
    try {
      const arr = JSON.parse(line);
      if (arr?.[0]?.[1] !== "i0OFE") continue;
      return JSON.parse(arr[0][2]);
    } catch {
      /* 继续找 */
    }
  }
  return null;
}

/** 从 /trending SSR HTML 的 AF_initDataCallback(key:'ds:0') 提取与 i0OFE 同构的 data[1] 数组 */
function unwrapSsr(html) {
  const m = String(html || "").match(/AF_initDataCallback\(\{\s*key:\s*['"]ds:0['"][\s\S]*?data:([\s\S]*?),\s*sideChannel:/);
  if (!m) return null;
  try {
    const parsed = JSON.parse(m[1]);
    return Array.isArray(parsed?.[1]) ? parsed[1] : null;
  } catch {
    return null;
  }
}

function decodeXmlEntity(s) {
  return String(s || "")
    .replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
}

/** RSS 备用通道：/trending/rss?geo=...，构造与 normalizeItem 兼容的数组条目 */
async function fetchRssFallback(geo) {
  const url = `https://trends.google.com/trending/rss?geo=${encodeURIComponent(geo)}`;
  const r = await fetch(url, {
    headers: { "user-agent": UA, "accept-language": "en-US,en;q=0.9" },
    signal: AbortSignal.timeout(20000),
  });
  if (r.status === 429) throw new Error("429 限流");
  if (!r.ok) throw new Error(`RSS HTTP ${r.status}`);
  const xml = await r.text();
  const out = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const block = m[1];
    const titleM = block.match(/<title>([\s\S]*?)<\/title>/);
    const q = titleM ? decodeXmlEntity(titleM[1]) : "";
    if (!q) continue;
    const trafM = block.match(/<ht:approx_traffic>([\s\S]*?)<\/ht:approx_traffic>/);
    const vol = trafM ? Number(String(trafM[1]).replace(/[+,]/g, "").trim()) || 0 : 0;
    const pubM = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
    const ms = pubM ? Date.parse(pubM[1].trim()) : NaN;
    const tsArr = Number.isFinite(ms) ? [Math.floor(ms / 1000)] : null;
    out.push([q, null, geo, tsArr, null, null, vol, null, 0, [], []]);
  }
  if (!out.length) throw new Error("RSS 空响应");
  return out;
}

/** 原 batchexecute i0OFE 通道（作为 SSR 失败时的第 1 级回退） */
async function fetchBatch(session, geo, hours) {
  const payload = JSON.stringify([null, null, geo, 0, null, hours, 1]);
  const body = "f.req=" + encodeURIComponent(JSON.stringify([[["i0OFE", payload, null, "generic"]]]));
  const url = BATCH;
  const referer = `https://trends.google.com/trends/trendingsearches/realtime?geo=${geo}&category=all`;

  const text = await retry(
    async () => {
      const r = await fetch(url, { method: "POST", headers: headers(session, referer), body, signal: AbortSignal.timeout(20000) });
      if (r.status === 429) throw new Error("429 限流");
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const t = await r.text();
      if (!t || t.length < 50) throw new Error("空响应");
      return t;
    },
    { label: `trends-batch/${geo}` }
  );

  const data = unwrapBatch(text);
  if (!data || !Array.isArray(data[1])) throw new Error("响应结构异常");
  return data[1];
}

/**
 * 拉取某地区的实时上升热搜（原始 item 数组）
 * 主通道走 /trending SSR 页面内嵌的 ds:0 数据；失败依次回退 batchexecute(i0OFE) 与 RSS
 * @param {object} session
 * @param {string} geo 地区码，如 "US"
 * @param {number} hours 观察窗口小时数(实测 48 与 24 差异不大)
 */
export async function fetchRealtime(session, geo, hours = 48) {
  const hl = session.hl || "en-US";
  const pageUrl = `https://trends.google.com/trending?geo=${encodeURIComponent(geo)}&hl=${encodeURIComponent(hl)}&hours=${hours}`;
  const reqHeaders = { "user-agent": UA, "accept-language": hl };
  if (session.cookie) reqHeaders.cookie = session.cookie;

  let lastErr = null;
  try {
    const items = await retry(
      async () => {
        const r = await fetch(pageUrl, { headers: reqHeaders, signal: AbortSignal.timeout(25000) });
        if (r.status === 429) throw new Error("429 限流");
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const html = await r.text();
        if (!html || html.length < 200) throw new Error("空响应");
        const arr = unwrapSsr(html);
        if (!arr) throw new Error("SSR 响应结构异常");
        return arr;
      },
      { label: `trends/${geo}` }
    );
    if (Array.isArray(items) && items.length) return items;
  } catch (e) {
    lastErr = e;
  }

  try {
    return await fetchBatch(session, geo, hours);
  } catch (e) {
    lastErr = lastErr || e;
  }

  try {
    return await fetchRssFallback(geo);
  } catch (e) {
    throw lastErr || e;
  }
}

/** 归一化单条 item */
export function normalizeItem(item, geo) {
  const q = typeof item?.[0] === "string" ? item[0].trim() : "";
  if (!q) return null;
  const tsSec = Array.isArray(item[3]) ? item[3][0] : null;
  return {
    q,
    geo: item[2] || geo,
    ts: tsSec ? new Date(tsSec * 1000).toISOString() : null,
    vol: Number(item[6]) || 0,
    growth: Number(item[8]) || 0,
    cats: Array.isArray(item[10]) ? item[10].map(Number).filter(Boolean) : [],
    rel: Array.isArray(item[9]) ? item[9].filter((x) => typeof x === "string" && x.trim()) : [],
  };
}

/** 采集一个地区并归一化 + 同词去重(保留更高搜索量) */
export async function collectGeo(session, geo, opts = {}) {
  const { minVol = 0, maxRelated = 20, hours = 24 } = opts;
  const raw = await fetchRealtime(session, geo, hours);
  const byQ = new Map();
  for (const it of raw) {
    const n = normalizeItem(it, geo);
    if (!n) continue;
    if (n.vol < minVol) continue;
    const prev = byQ.get(n.q);
    if (!prev || n.vol > prev.vol) {
      n.rel = n.rel.slice(0, maxRelated);
      byQ.set(n.q, n);
    }
  }
  return Array.from(byQ.values());
}

export { UA, sleep };

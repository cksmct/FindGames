/**
 * 📈 站点数据（GSC + GA4 + Bing Webmaster）本地采集 —— 2026-11-03 新增
 *
 * 目标：不用每次登录三家后台，本机看板直接看自己账号下所有站点的数据。
 *
 * 授权方式（一次配置，永久免登录）：
 *   · Google（GSC + GA4）：Google Cloud **服务账号** JSON 密钥 → 用 Node 内置 crypto 签 JWT 换 access token
 *     （零依赖；只申请只读 scope：webmasters.readonly / analytics.readonly）。
 *     需要把服务账号邮箱加到 GSC 资源（受限用户即可）与 GA4 媒体资源（查看者）。
 *   · Bing：Bing Webmaster「设置 → API 访问」生成的 API Key。
 *
 * 站点列表**全部从 API 自动发现**（GSC sites.list / GA4 accountSummaries + dataStreams / Bing GetUserSites），
 * 不硬编码任何域名；三家数据按主机名（去 www）合并成一张站点卡。
 *
 * 🛑 隐私：产物写到 `data/.site-stats.json`（**点文件**）——
 *    publish-local.mjs / CI 只发布非点文件 → 私有分析数据永远不会被推上 Cloudflare Pages。
 *    密钥放在 `secrets/`（已加入 .gitignore，且 serve.mjs 只托管 web/ 与 data/，不会被看板暴露）。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ROOT, dataPath, readJson, writeJson, iso, log, sleep } from "./util.mjs";

const DEFAULTS = {
  enabled: true,
  refreshHours: 6,
  googleKeyFile: "secrets/google-service-account.json",
  bingKeyFile: "secrets/bing.json",
  days: 56,            // 拉 56 天日序列 → 可算 28 天 vs 前 28 天
  topQueries: 50,
  topPages: 30,
};

export function siteStatsCfg(cfg) {
  return Object.assign({}, DEFAULTS, (cfg && cfg.siteStats) || {});
}
export function siteStatsPath(cfg) {
  return dataPath(cfg, ".site-stats.json");
}

// ───────────────────────── 通用工具 ─────────────────────────
const ymd = (d) => d.toISOString().slice(0, 10);
const daysAgo = (n) => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - n); return d; };
const r1 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10) / 10);
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);

/** 统一主机名：sc-domain:foo.com / https://www.foo.com/ / foo.com → foo.com */
export function hostOf(u) {
  let s = String(u || "").trim().toLowerCase();
  if (!s) return "";
  s = s.replace(/^sc-domain:/, "");
  s = s.replace(/^[a-z]+:\/\//, "");
  s = s.split("/")[0].split("?")[0];
  return s.replace(/^www\./, "");
}

async function httpJson(url, opts = {}, label = "") {
  const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(opts.timeoutMs || 30000) });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (!res.ok) {
    const msg = (body && (body.error?.message || body.error_description || body.Message || body.message)) || text.slice(0, 200);
    const err = new Error(`${label} HTTP ${res.status}: ${msg}`);
    err.status = res.status;
    throw err;
  }
  return body;
}

/** 把日序列切成「最近 n 天 / 前 n 天」并求和（CTR、排名按展示加权） */
function windowSums(daily, n, keys) {
  const sorted = (daily || []).slice().sort((a, b) => (a.date < b.date ? -1 : 1));
  const cur = sorted.slice(-n);
  const prev = sorted.slice(-2 * n, -n);
  const agg = (rows) => {
    if (!rows.length) return null;
    const o = { days: rows.length };
    for (const k of keys) o[k] = rows.reduce((s, r) => s + (r[k] || 0), 0);
    if (keys.includes("impressions")) {
      o.ctr = o.impressions > 0 ? r3(o.clicks / o.impressions) : null;
      const wp = rows.reduce((s, r) => s + (r.position || 0) * (r.impressions || 0), 0);
      o.position = o.impressions > 0 && rows.some((r) => r.position != null) ? r1(wp / o.impressions) : null;
    }
    return o;
  };
  return { cur: agg(cur), prev: agg(prev) };
}
function pctChange(cur, prev) {
  if (cur == null || prev == null || prev === 0) return null;
  return r3((cur - prev) / prev);
}

// ───────────────────────── Google 服务账号令牌 ─────────────────────────
const tokenCache = new Map();
async function googleToken(sa, scopes) {
  const key = scopes.join(" ");
  const hit = tokenCache.get(key);
  if (hit && hit.exp - 60 > Date.now() / 1000) return hit.token;
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = b64({ alg: "RS256", typ: "JWT" }) + "." + b64({
    iss: sa.client_email, scope: key, aud: sa.token_uri || "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  });
  const sig = crypto.createSign("RSA-SHA256").update(unsigned).sign(sa.private_key).toString("base64url");
  const body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: unsigned + "." + sig });
  const d = await httpJson(sa.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body,
  }, "Google 令牌");
  tokenCache.set(key, { token: d.access_token, exp: now + (d.expires_in || 3600) });
  return d.access_token;
}

// ───────────────────────── GSC ─────────────────────────
const GSC_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";

async function gscQuery(token, siteUrl, body) {
  const url = "https://www.googleapis.com/webmasters/v3/sites/" + encodeURIComponent(siteUrl) + "/searchAnalytics/query";
  const d = await httpJson(url, {
    method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify(body),
  }, "GSC query");
  return (d && d.rows) || [];
}

/** 维度表：当前 28 天 vs 前 28 天，带点击/展示/排名变化 */
function diffRows(cur, prev) {
  const pm = new Map(prev.map((r) => [r.keys[0], r]));
  return cur.map((r) => {
    const p = pm.get(r.keys[0]);
    return {
      key: r.keys[0],
      clicks: r.clicks, impressions: r.impressions, ctr: r3(r.ctr), position: r1(r.position),
      prevClicks: p ? p.clicks : 0, prevImpressions: p ? p.impressions : 0, prevPosition: p ? r1(p.position) : null,
      posDelta: p ? r1(p.position - r.position) : null,   // 正 = 排名上升
      isNew: !p,
    };
  });
}

async function collectGsc(sa, c) {
  const token = await googleToken(sa, [GSC_SCOPE]);
  const list = await httpJson("https://www.googleapis.com/webmasters/v3/sites", { headers: { authorization: "Bearer " + token } }, "GSC sites");
  const sites = ((list && list.siteEntry) || []).filter((s) => s.permissionLevel && s.permissionLevel !== "siteUnverifiedUser");
  const out = [];
  // GSC 有 2~3 天延迟：终点取 2 天前，避免最后几天的残缺数据拉低环比
  const end = ymd(daysAgo(2));
  const start = ymd(daysAgo(2 + c.days - 1));
  const s28 = ymd(daysAgo(2 + 27));
  const p28s = ymd(daysAgo(2 + 55)), p28e = ymd(daysAgo(2 + 28));
  const s7 = ymd(daysAgo(2 + 6));
  const p7s = ymd(daysAgo(2 + 34)), p7e = ymd(daysAgo(2 + 7));
  for (const s of sites) {
    try {
      const daily = (await gscQuery(token, s.siteUrl, { startDate: start, endDate: end, dimensions: ["date"], rowLimit: 500 }))
        .map((r) => ({ date: r.keys[0], clicks: r.clicks, impressions: r.impressions, ctr: r3(r.ctr), position: r1(r.position) }));
      const [qCur, qPrev, pCur, pPrev, q7, q7prev] = await Promise.all([
        gscQuery(token, s.siteUrl, { startDate: s28, endDate: end, dimensions: ["query"], rowLimit: 500 }),
        gscQuery(token, s.siteUrl, { startDate: p28s, endDate: p28e, dimensions: ["query"], rowLimit: 1000 }),
        gscQuery(token, s.siteUrl, { startDate: s28, endDate: end, dimensions: ["page"], rowLimit: 300 }),
        gscQuery(token, s.siteUrl, { startDate: p28s, endDate: p28e, dimensions: ["page"], rowLimit: 500 }),
        gscQuery(token, s.siteUrl, { startDate: s7, endDate: end, dimensions: ["query"], rowLimit: 500 }),
        gscQuery(token, s.siteUrl, { startDate: p7s, endDate: p7e, dimensions: ["query"], rowLimit: 1000 }),
      ]);
      const queries = diffRows(qCur, qPrev);
      const pages = diffRows(pCur, pPrev);
      // 机会词：展示多、点击率低、排名在前两页 → 改标题/描述最容易涨点击
      const opportunities = queries
        .filter((q) => q.impressions >= 100 && (q.ctr || 0) < 0.02 && q.position != null && q.position <= 20)
        .sort((a, b) => b.impressions - a.impressions).slice(0, 20);
      // 新出现的词：近 7 天有展示、前 28 天完全没有
      const prevSet = new Set(q7prev.map((r) => r.keys[0]));
      const newQueries = q7.filter((r) => !prevSet.has(r.keys[0]) && r.impressions >= 10)
        .map((r) => ({ key: r.keys[0], clicks: r.clicks, impressions: r.impressions, ctr: r3(r.ctr), position: r1(r.position) }))
        .sort((a, b) => b.impressions - a.impressions).slice(0, 20);
      out.push({
        siteUrl: s.siteUrl, host: hostOf(s.siteUrl), permission: s.permissionLevel, range: { start, end },
        daily,
        w7: windowSums(daily, 7, ["clicks", "impressions"]),
        w28: windowSums(daily, 28, ["clicks", "impressions"]),
        queries: queries.sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions).slice(0, c.topQueries),
        pages: pages.sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions).slice(0, c.topPages),
        opportunities, newQueries,
      });
    } catch (e) {
      out.push({ siteUrl: s.siteUrl, host: hostOf(s.siteUrl), error: e.message });
    }
    await sleep(300);
  }
  return out;
}

// ───────────────────────── GA4 ─────────────────────────
const GA_SCOPE = "https://www.googleapis.com/auth/analytics.readonly";

async function gaReport(token, prop, body) {
  const d = await httpJson("https://analyticsdata.googleapis.com/v1beta/" + prop + ":runReport", {
    method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify(body),
  }, "GA4 runReport");
  return (d && d.rows) || [];
}

async function collectGa(sa, c) {
  const token = await googleToken(sa, [GA_SCOPE]);
  const props = [];
  let pageToken = "";
  do {
    const d = await httpJson("https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200" + (pageToken ? "&pageToken=" + pageToken : ""),
      { headers: { authorization: "Bearer " + token } }, "GA4 accountSummaries");
    for (const a of (d && d.accountSummaries) || []) {
      for (const p of a.propertySummaries || []) props.push({ property: p.property, displayName: p.displayName, account: a.displayName });
    }
    pageToken = (d && d.nextPageToken) || "";
  } while (pageToken);

  const out = [];
  for (const p of props) {
    try {
      // 网站数据流的 defaultUri → 主机名（用来与 GSC / Bing 站点合并，不靠人工填）
      let hosts = [];
      try {
        const ds = await httpJson("https://analyticsadmin.googleapis.com/v1beta/" + p.property + "/dataStreams",
          { headers: { authorization: "Bearer " + token } }, "GA4 dataStreams");
        hosts = ((ds && ds.dataStreams) || []).map((s) => hostOf(s.webStreamData && s.webStreamData.defaultUri)).filter(Boolean);
      } catch { /* 无数据流权限时只靠 displayName 展示 */ }
      const range = { startDate: c.days + "daysAgo", endDate: "yesterday" };
      const dailyRows = await gaReport(token, p.property, {
        dateRanges: [range], dimensions: [{ name: "date" }],
        metrics: [{ name: "activeUsers" }, { name: "sessions" }, { name: "screenPageViews" }, { name: "engagementRate" }],
        orderBys: [{ dimension: { dimensionName: "date" } }], limit: 500,
      });
      const daily = dailyRows.map((r) => {
        const d = r.dimensionValues[0].value;
        const m = r.metricValues.map((x) => Number(x.value));
        return { date: d.slice(0, 4) + "-" + d.slice(4, 6) + "-" + d.slice(6, 8), users: m[0], sessions: m[1], views: m[2], engagement: r3(m[3]) };
      });
      const r28 = { startDate: "28daysAgo", endDate: "yesterday" };
      const [srcRows, pageRows] = await Promise.all([
        gaReport(token, p.property, {
          dateRanges: [r28], dimensions: [{ name: "sessionSourceMedium" }],
          metrics: [{ name: "sessions" }, { name: "activeUsers" }, { name: "engagementRate" }],
          orderBys: [{ metric: { metricName: "sessions" }, desc: true }], limit: 20,
        }),
        gaReport(token, p.property, {
          dateRanges: [r28], dimensions: [{ name: "pagePath" }],
          metrics: [{ name: "screenPageViews" }, { name: "activeUsers" }, { name: "averageSessionDuration" }],
          orderBys: [{ metric: { metricName: "screenPageViews" }, desc: true }], limit: c.topPages,
        }),
      ]);
      out.push({
        property: p.property, displayName: p.displayName, account: p.account, hosts,
        host: hosts[0] || "",
        daily,
        w7: windowSums(daily, 7, ["users", "sessions", "views"]),
        w28: windowSums(daily, 28, ["users", "sessions", "views"]),
        sources: srcRows.map((r) => ({ key: r.dimensionValues[0].value, sessions: Number(r.metricValues[0].value), users: Number(r.metricValues[1].value), engagement: r3(Number(r.metricValues[2].value)) })),
        pages: pageRows.map((r) => ({ key: r.dimensionValues[0].value, views: Number(r.metricValues[0].value), users: Number(r.metricValues[1].value), avgDuration: r1(Number(r.metricValues[2].value)) })),
      });
    } catch (e) {
      out.push({ property: p.property, displayName: p.displayName, host: "", error: e.message });
    }
    await sleep(300);
  }
  return out;
}

// ───────────────────────── Bing Webmaster ─────────────────────────
const BING = "https://ssl.bing.com/webmaster/api.svc/json/";
/** Bing 的日期格式："/Date(1730419200000-0700)/" → YYYY-MM-DD */
function bingDate(s) {
  const m = /Date\((\d+)/.exec(String(s || ""));
  return m ? ymd(new Date(Number(m[1]))) : null;
}
async function bingCall(key, method, params = {}) {
  const qs = new URLSearchParams({ ...params, apikey: key }).toString();
  const d = await httpJson(BING + method + "?" + qs, {}, "Bing " + method);
  return d && d.d != null ? d.d : d;
}

async function collectBing(apiKey, c) {
  const sites = (await bingCall(apiKey, "GetUserSites")) || [];
  const out = [];
  for (const s of sites) {
    const siteUrl = s.Url;
    if (!siteUrl) continue;
    if (s.IsVerified === false) { out.push({ siteUrl, host: hostOf(siteUrl), error: "站点未验证" }); continue; }
    try {
      const traffic = (await bingCall(apiKey, "GetRankAndTrafficStats", { siteUrl })) || [];
      const byDate = new Map();
      for (const t of traffic) {
        const d = bingDate(t.Date);
        if (!d) continue;
        byDate.set(d, { date: d, clicks: t.Clicks || 0, impressions: t.Impressions || 0 });
      }
      const cutoff = ymd(daysAgo(c.days));
      const daily = Array.from(byDate.values()).filter((x) => x.date >= cutoff).sort((a, b) => (a.date < b.date ? -1 : 1));
      // 查询词：Bing 按周返回多行 → 按词聚合（排名按展示加权）
      const qRows = (await bingCall(apiKey, "GetQueryStats", { siteUrl })) || [];
      const qm = new Map();
      const q28cut = ymd(daysAgo(35));
      for (const q of qRows) {
        const d = bingDate(q.Date);
        if (d && d < q28cut) continue;
        const k = q.Query;
        const o = qm.get(k) || { key: k, clicks: 0, impressions: 0, _wp: 0 };
        o.clicks += q.Clicks || 0;
        o.impressions += q.Impressions || 0;
        o._wp += (q.AvgImpressionPosition || 0) * (q.Impressions || 0);
        qm.set(k, o);
      }
      const queries = Array.from(qm.values()).map((o) => ({
        key: o.key, clicks: o.clicks, impressions: o.impressions,
        ctr: o.impressions > 0 ? r3(o.clicks / o.impressions) : null,
        position: o.impressions > 0 ? r1(o._wp / o.impressions) : null,
      })).sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions).slice(0, c.topQueries);
      // 爬取：最近一天的抓取/索引/错误数 + 近 28 天错误合计
      let crawl = null;
      try {
        const cs = ((await bingCall(apiKey, "GetCrawlStats", { siteUrl })) || [])
          .map((x) => ({ date: bingDate(x.Date), crawled: x.CrawledPages || 0, errors: x.CrawlErrors || 0, inIndex: x.InIndex || 0,
            c4xx: x.Code4xx || 0, c5xx: x.Code5xx || 0, blocked: x.BlockedByRobotsTxt || 0, inLinks: x.InLinks || 0 }))
          .filter((x) => x.date).sort((a, b) => (a.date < b.date ? -1 : 1));
        const last = cs[cs.length - 1] || null;
        const recent = cs.filter((x) => x.date >= ymd(daysAgo(28)));
        crawl = {
          latest: last,
          errors28: recent.reduce((s, x) => s + x.errors, 0),
          c4xx28: recent.reduce((s, x) => s + x.c4xx, 0),
          c5xx28: recent.reduce((s, x) => s + x.c5xx, 0),
          daily: recent,
        };
      } catch (e) { crawl = { error: e.message }; }
      let issues = [];
      try {
        issues = ((await bingCall(apiKey, "GetCrawlIssues", { siteUrl })) || []).slice(0, 30)
          .map((x) => ({ url: x.Url, issue: x.Issues, code: x.HttpCode, inLinks: x.InLinks }));
      } catch { /* 部分站点无此数据 */ }
      out.push({
        siteUrl, host: hostOf(siteUrl), daily,
        w7: windowSums(daily, 7, ["clicks", "impressions"]),
        w28: windowSums(daily, 28, ["clicks", "impressions"]),
        queries, crawl, issues,
      });
    } catch (e) {
      out.push({ siteUrl, host: hostOf(siteUrl), error: e.message });
    }
    await sleep(400);
  }
  return out;
}

// ───────────────────────── 合并 + 异常提醒 ─────────────────────────
function buildAlerts(site) {
  const al = [];
  const drop = (label, w, k, minPrev) => {
    if (!w || !w.cur || !w.prev) return;
    const ch = pctChange(w.cur[k], w.prev[k]);
    if (ch != null && ch <= -0.3 && w.prev[k] >= minPrev) {
      al.push({ level: ch <= -0.5 ? "high" : "mid", text: `${label} 近 7 天 ${w.cur[k]}，较前 7 天 ${w.prev[k]} 下降 ${Math.round(-ch * 100)}%` });
    }
  };
  if (site.gsc && !site.gsc.error) {
    drop("GSC 点击", site.gsc.w7, "clicks", 20);
    drop("GSC 展示", site.gsc.w7, "impressions", 200);
    const opp = (site.gsc.opportunities || []).length;
    if (opp) al.push({ level: "info", text: `${opp} 个高展示低点击词（展示 ≥100、CTR <2%、排名 ≤20）→ 优化标题/描述最容易涨点击` });
    const nq = (site.gsc.newQueries || []).length;
    if (nq) al.push({ level: "info", text: `${nq} 个近 7 天新出现的搜索词（前 28 天没有）` });
  }
  if (site.ga && !site.ga.error) {
    drop("GA4 用户", site.ga.w7, "users", 30);
    drop("GA4 会话", site.ga.w7, "sessions", 30);
  }
  if (site.bing && !site.bing.error) {
    drop("Bing 点击", site.bing.w7, "clicks", 10);
    const cr = site.bing.crawl;
    if (cr && !cr.error && (cr.c5xx28 > 0 || cr.errors28 > 0)) {
      al.push({ level: cr.c5xx28 > 0 ? "high" : "mid", text: `Bing 近 28 天爬取错误 ${cr.errors28}（5xx ${cr.c5xx28} / 4xx ${cr.c4xx28}）` });
    }
  }
  for (const k of ["gsc", "ga", "bing"]) {
    if (site[k] && site[k].error) al.push({ level: "mid", text: `${k.toUpperCase()} 拉取失败：${site[k].error}` });
  }
  return al;
}

function mergeSites(gsc, ga, bing) {
  const map = new Map();
  const get = (h) => {
    if (!map.has(h)) map.set(h, { host: h, gsc: null, ga: null, bing: null });
    return map.get(h);
  };
  // GSC 同一主机可能同时有 sc-domain 与 URL 前缀两个资源 → 优先 sc-domain（覆盖全子域、全协议）
  for (const s of gsc) {
    if (!s.host) continue;
    const site = get(s.host);
    if (!site.gsc || (String(s.siteUrl).startsWith("sc-domain:") && !String(site.gsc.siteUrl).startsWith("sc-domain:"))) site.gsc = s;
  }
  for (const p of ga) {
    const hs = (p.hosts && p.hosts.length) ? p.hosts : [];
    const h = hs.find((x) => map.has(x)) || hs[0] || ("ga:" + p.displayName);
    const site = get(h);
    if (!site.ga) site.ga = p;
  }
  for (const b of bing) {
    if (!b.host) continue;
    const site = get(b.host);
    if (!site.bing) site.bing = b;
  }
  const sites = Array.from(map.values());
  for (const s of sites) s.alerts = buildAlerts(s);
  // 默认按 28 天 GSC 点击降序，其次 GA 用户
  sites.sort((a, b) => ((b.gsc?.w28?.cur?.clicks || 0) - (a.gsc?.w28?.cur?.clicks || 0)) || ((b.ga?.w28?.cur?.users || 0) - (a.ga?.w28?.cur?.users || 0)));
  return sites;
}

// ───────────────────────── 入口 ─────────────────────────
function loadGoogleKey(c) {
  const f = path.resolve(ROOT, c.googleKeyFile);
  if (!fs.existsSync(f)) return { missing: f };
  try {
    const j = JSON.parse(fs.readFileSync(f, "utf8"));
    if (!j.client_email || !j.private_key) return { bad: f, why: "不是服务账号 JSON（缺 client_email / private_key）" };
    return { sa: j, file: f };
  } catch (e) { return { bad: f, why: e.message }; }
}
function loadBingKey(c) {
  const f = path.resolve(ROOT, c.bingKeyFile);
  if (process.env.BING_WEBMASTER_API_KEY) return { key: process.env.BING_WEBMASTER_API_KEY, file: "env:BING_WEBMASTER_API_KEY" };
  if (!fs.existsSync(f)) return { missing: f };
  try {
    const j = JSON.parse(fs.readFileSync(f, "utf8"));
    if (!j.apiKey) return { bad: f, why: "缺 apiKey 字段" };
    return { key: j.apiKey, file: f };
  } catch (e) { return { bad: f, why: e.message }; }
}

export async function runSiteStats(cfg, { force = false } = {}) {
  const c = siteStatsCfg(cfg);
  if (c.enabled === false && !force) return { skipped: true, why: "siteStats.enabled=false" };
  const outFile = siteStatsPath(cfg);
  const prev = readJson(outFile, null);
  if (!force && prev && prev.updated && Date.now() - new Date(prev.updated).getTime() < c.refreshHours * 3600 * 1000) {
    return { skipped: true, why: `距上次 < ${c.refreshHours}h` };
  }
  const gk = loadGoogleKey(c);
  const bk = loadBingKey(c);
  const status = {
    google: { configured: !!gk.sa, keyFile: c.googleKeyFile, email: gk.sa ? gk.sa.client_email : null, error: gk.bad ? gk.why : null },
    gsc: { ok: false, sites: 0, error: null },
    ga: { ok: false, properties: 0, error: null },
    bing: { configured: !!bk.key, keyFile: c.bingKeyFile, ok: false, sites: 0, error: bk.bad ? bk.why : null },
  };
  let gsc = [], ga = [], bing = [];
  if (gk.sa) {
    try { gsc = await collectGsc(gk.sa, c); status.gsc = { ok: true, sites: gsc.length, error: null }; }
    catch (e) { status.gsc.error = e.message; }
    try { ga = await collectGa(gk.sa, c); status.ga = { ok: true, properties: ga.length, error: null }; }
    catch (e) { status.ga.error = e.message; }
  }
  if (bk.key) {
    try { bing = await collectBing(bk.key, c); Object.assign(status.bing, { ok: true, sites: bing.length, error: null }); }
    catch (e) { status.bing.error = e.message; }
  }
  // 三家都没配 → 也写一份（只含 status），让看板显示配置指引而不是空白
  const doc = { updated: iso(), refreshHours: c.refreshHours, status, sites: mergeSites(gsc, ga, bing) };
  // 某一家本轮整体失败（网络 / 限流）→ 沿用上一轮该家数据，避免看板突然清空
  if (prev && prev.sites) {
    for (const k of ["gsc", "ga", "bing"]) {
      if (status[k].ok || !(k === "bing" ? bk.key : gk.sa)) continue;
      for (const ps of prev.sites) {
        if (!ps[k]) continue;
        const cur = doc.sites.find((s) => s.host === ps.host);
        if (cur && !cur[k]) { cur[k] = Object.assign({}, ps[k], { stale: prev.updated }); }
        else if (!cur) doc.sites.push(Object.assign({ host: ps.host, gsc: null, ga: null, bing: null }, { [k]: Object.assign({}, ps[k], { stale: prev.updated }) }));
      }
    }
    for (const s of doc.sites) s.alerts = buildAlerts(s);
  }
  writeJson(outFile, doc, true);
  log("ok", `站点数据：GSC ${status.gsc.ok ? status.gsc.sites + " 个站" : (status.google.configured ? "失败 " + status.gsc.error : "未配置")}` +
    ` · GA4 ${status.ga.ok ? status.ga.properties + " 个媒体资源" : (status.google.configured ? "失败 " + status.ga.error : "未配置")}` +
    ` · Bing ${status.bing.ok ? status.bing.sites + " 个站" : (status.bing.configured ? "失败 " + status.bing.error : "未配置")}` +
    ` → data/.site-stats.json（点文件，不会被发布）`);
  return doc;
}

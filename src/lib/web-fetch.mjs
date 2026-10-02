/**
 * 取网页层（通用）—— **直连优先，curl 兜底**。
 *
 * 为什么需要它（2026-09-21 用户质问"为什么走 Wayback，不能直接抓吗"，实测结论）：
 *   Cloudflare 拦的不是 User-Agent，而是 **TLS / HTTP-2 指纹**。
 *   · Node 的 `fetch`（undici）握手特征明显不是浏览器 → 对 bloxinformer.com 稳定返回
 *     403「Attention Required / you have been blocked」（改 UA、加 header 都没用）；
 *   · 无头 Chrome（`--headless=new --dump-dom`）同样被硬拦（更严格的规则）；
 *   · **`curl.exe`（Windows 10+ / Linux 自带）却能直接 200**，拿到完整 38KB 页面。
 *   所以正确姿势不是"退回存档"，而是"换一个指纹像正常客户端的取页器"。
 *
 * 🆕 2026-10-02：**单档 curl 不够用** —— 线上（GitHub runner）直连一直失败、
 *   每轮都退到 Wayback（而那边只有 7 周前的快照，见 roblox-upcoming.mjs 的注释）。
 *   问题在于"一个 IP + 一个指纹"只有一次机会：
 *     · 机房 IP（Azure）可能被 CF 按**IP 声誉**额外挑战 → 换指纹无效，得换出口；
 *     · 但**指纹**也是变量（同一 IP 下 curl 能过、undici 不能过就是证据）。
 *   所以现在把 curl 拆成**多档 profile 依次试**，并把每一档的结果**如实记进产物**
 *   （`diag`）—— 失败原因不能再只躺在 CI 日志里（那是看不见的静默失败）。
 *
 * 判定"挑战页"必须看**内容特征**而不是只看状态码：CF 的托管挑战经常返回 200 + 一段 JS。
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { log } from "./util.mjs";

const run = promisify(execFile);

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
const ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8";

/** 被 Cloudflare / 人机验证挡住的特征（页面很短 + 命中这些串） */
const CHALLENGE_MARKERS = [
  "Attention Required!",
  "Just a moment",
  "_cf_chl_opt",
  "cf-error-details",
  "you have been blocked",
  "Enable JavaScript and cookies to continue",
  "Checking your browser before accessing",
];

export function looksLikeChallenge(html) {
  const s = String(html || "");
  if (s.length > 60000) return false; // 真页面通常远大于挑战页
  return CHALLENGE_MARKERS.some((m) => s.includes(m));
}

/**
 * curl 的请求档位。**顺序 = 尝试顺序**，前面的通过就不再往后打。
 *
 * 🛑 每一档都必须"补一个真实的浏览器特征"，不要堆重复的尝试：
 *   · plain     —— 现状（Windows 10 自带 curl 也支持），历史实测能过 CF；
 *   · chrome-h2 —— 补齐完整 Chrome 头（sec-ch-ua / sec-fetch-* / priority）+ 强制 HTTP/2 + TLS1.3 上限。
 *                  CF 的 bot score 会看头序与 ALPN，只改 UA 是无效的（2026-09-21 已实测）；
 *   · http1     —— 反过来强制 HTTP/1.1。少数 WAF 规则对 h2 更敏感，留一条反向通道。
 */
const CHROME_HEADERS = [
  "-H", "sec-ch-ua: \"Chromium\";v=\"122\", \"Not(A:Brand\";v=\"24\", \"Google Chrome\";v=\"122\"",
  "-H", "sec-ch-ua-mobile: ?0",
  "-H", "sec-ch-ua-platform: \"Windows\"",
  "-H", "sec-fetch-mode: navigate",
  "-H", "sec-fetch-site: none",
  "-H", "sec-fetch-user: ?1",
  "-H", "sec-fetch-dest: document",
  "-H", "upgrade-insecure-requests: 1",
  "-H", "priority: u=0, i",
];

export const CURL_PROFILES = {
  plain: (url, timeoutMs) => [
    "-sS", "-L", "--compressed",
    "--max-time", String(Math.max(5, Math.round(timeoutMs / 1000))),
    "-A", UA,
    "-H", "Accept: " + ACCEPT,
    "-H", "Accept-Language: en-US,en;q=0.9",
    "-H", "Sec-Fetch-Mode: navigate",
    "-H", "Sec-Fetch-Site: none",
    "-H", "Upgrade-Insecure-Requests: 1",
    "-w", "\n__STATUS__%{http_code}",
    url,
  ],
  "chrome-h2": (url, timeoutMs) => [
    "-sS", "-L", "--compressed", "--http2", "--tlsv1.2", "--tls-max", "1.3",
    "--max-time", String(Math.max(5, Math.round(timeoutMs / 1000))),
    "-A", UA,
    "-H", "Accept: " + ACCEPT,
    "-H", "Accept-Language: en-US,en;q=0.9",
    ...CHROME_HEADERS,
    "-w", "\n__STATUS__%{http_code}",
    url,
  ],
  http1: (url, timeoutMs) => [
    "-sS", "-L", "--compressed", "--http1.1",
    "--max-time", String(Math.max(5, Math.round(timeoutMs / 1000))),
    "-A", UA,
    "-H", "Accept: " + ACCEPT,
    "-H", "Accept-Language: en-US,en;q=0.9",
    "-w", "\n__STATUS__%{http_code}",
    url,
  ],
};

/** curl 直取（stdout 取字节后按 UTF-8 解，避免 Windows 终端编码问题） */
export async function curlGet(url, { timeoutMs = 30000, label = "curl", profile = "plain" } = {}) {
  const bin = process.platform === "win32" ? "curl.exe" : "curl";
  const mk = CURL_PROFILES[profile] || CURL_PROFILES.plain;
  const args = mk(url, timeoutMs);
  const { stdout } = await run(bin, args, { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
  let text = Buffer.isBuffer(stdout) ? stdout.toString("utf8") : String(stdout);
  let status = 0;
  const m = text.match(/\n__STATUS__(\d{3})\s*$/);
  if (m) { status = Number(m[1]); text = text.slice(0, m.index); }
  if (status && (status < 200 || status >= 300)) throw new Error(label + " HTTP " + status);
  return text;
}

/** 一轮取页里每档尝试的结果（会随产物下发，用于"为什么退到存档"的可核查） */
export function newDiag() {
  return [];
}

function pushDiag(diag, ch, ok, info) {
  if (Array.isArray(diag)) diag.push({ ch, ok, info: String(info || "").slice(0, 200) });
}

/**
 * 取一个页面：先 fetch，遇到拦截再按 profile 依次 curl。
 * @param {object} [opts]
 * @param {Array}  [opts.diag] 传入数组则把每档结果写进去（挂在产物上，别只写日志）
 * @returns {Promise<{html:string, via:string, status:number, diag:Array}>}
 * @throws 所有通道都失败时抛错（调用方决定回退到缓存还是存档）
 */
export async function fetchPage(url, { timeoutMs = 30000, label = "page", forceCurl = false, diag = null } = {}) {
  const errors = [];

  if (!forceCurl) {
    try {
      const r = await fetch(url, {
        headers: { "user-agent": UA, accept: ACCEPT, "accept-language": "en-US,en;q=0.9" },
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const html = await r.text();
      const ch = looksLikeChallenge(html);
      if (r.ok && !ch) { pushDiag(diag, "fetch", true, "HTTP " + r.status + " · " + html.length + "B"); return { html, via: "fetch", status: r.status }; }
      errors.push(`fetch HTTP ${r.status}${ch ? "（人机验证页）" : ""}`);
      pushDiag(diag, "fetch", false, `HTTP ${r.status}${ch ? " 人机验证页" : ""} · ${html.length}B`);
    } catch (e) {
      errors.push("fetch " + e.message);
      pushDiag(diag, "fetch", false, e.message);
    }
  }

  for (const profile of ["plain", "chrome-h2", "http1"]) {
    try {
      const html = await curlGet(url, { timeoutMs, label: label + "/curl-" + profile, profile });
      if (!looksLikeChallenge(html)) {
        pushDiag(diag, "curl:" + profile, true, html.length + "B");
        return { html, via: "curl:" + profile, status: 200 };
      }
      errors.push("curl(" + profile + ") 也拿到人机验证页");
      pushDiag(diag, "curl:" + profile, false, "人机验证页 · " + html.length + "B");
    } catch (e) {
      errors.push("curl(" + profile + ") " + e.message);
      pushDiag(diag, "curl:" + profile, false, e.message);
    }
  }

  throw new Error(`${label} 取页失败：${errors.join(" · ")}`);
}

/** 需要时把过程写进日志（默认静默，避免每轮刷屏） */
export function logFetch(result, label) {
  if (result && String(result.via).indexOf("curl") === 0) log("dim", `  ${label}：走 ${result.via} 通道（Node fetch 被拦截）`);
}

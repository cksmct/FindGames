/**
 * 四赛道通用 SERP 竞争度校验 + 免费域名可注册检测 + 红黄绿灯评级引擎
 *
 * 复用现有 `serp.mjs` 的免费三引擎 SERP（DDG → Bing → Yahoo）和 `checkDomainSignals`（RDAP + crt.sh），
 * 但改用面向四大站型的通用竞争口径（不再写死 `{q} codes` 游戏后缀）：
 *   1. 纯前端免费小工具（AdSense 变现）
 *   2. AI 图片 / 视频玩法与 Prompt 模板站
 *   3. 新模型 / 新软件衍生需求站
 *   4. 游戏工具 / 攻略 / 资讯站
 */
import { fetchSerpTopUrls, checkDomainSignals } from "./serp.mjs";
import { sleep, iso } from "./util.mjs";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const MULTI_TLD = /\.(co|com|net|org|gov|edu|ac|or|ne|go)\.[a-z]{2}$/;

function siteOf(host) {
  const h = String(host || "").toLowerCase().replace(/^www\./, "");
  if (!h) return "";
  const parts = h.split(".");
  if (MULTI_TLD.test(h)) return parts.slice(-3).join(".");
  return parts.slice(-2).join(".");
}

const asciiFold = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d");

const slugOf = (s) => asciiFold(s).toLowerCase().replace(/[^a-z0-9]+/g, "");

/** 弱竞争 UGC / 社媒 / 论坛平台（占前排越多，说明独立工具站越空缺） */
const WEAK_UGC_SITES = new Set([
  "reddit.com", "tiktok.com", "youtube.com", "youtu.be", "quora.com",
  "pinterest.com", "pinterest.co.uk", "instagram.com", "facebook.com",
  "x.com", "twitter.com", "threads.net", "medium.com", "substack.com",
  "discord.com", "discord.gg", "twitch.tv", "tumblr.com", "linkedin.com",
  "steamcommunity.com", "fandom.com", "knowyourmeme.com", "urbandictionary.com",
  "answers.com", "stackexchange.com", "stackoverflow.com", "deviantart.com",
  "artstation.com", "behance.net", "dribbble.com", "xiaohongshu.com", "zhihu.com",
]);

/** 高权重大厂 / 头部工具站 / 大型游戏媒体（前排占满则难以正面硬刚） */
const GIANT_SITES = new Set([
  // 设计/AI/剪辑/工具大厂
  "canva.com", "adobe.com", "capcut.com", "media.io", "fotor.com", "veed.io",
  "photoroom.com", "picsart.com", "kapwing.com", "invideo.io", "clipchamp.com",
  "runwayml.com", "krea.ai", "pika.art", "luma.ai", "lumalabs.ai", "klingai.com",
  "pixverse.ai", "pollo.ai", "aiease.ai", "insmind.com", "pixelcut.ai", "clipfly.ai",
  "myedit.online", "wondershare.com", "filmora.wondershare.com", "remove.bg",
  "ilovepdf.com", "iloveimg.com", "smallpdf.com", "pdf24.org", "cloudconvert.com",
  "convertio.co", "ezgif.com", "photopea.com", "figma.com", "notion.so",
  "shutterstock.com", "dreamstime.com", "gettyimages.com", "istockphoto.com",
  "freepik.com", "vecteezy.com", "paperlesspost.com", "tenorshare.ai", "hitpaw.com",
  "makeviral.ai", "godofprompt.ai", "vevo.com",
  // 顶级科技/平台大厂
  "google.com", "openai.com", "chatgpt.com", "anthropic.com", "claude.ai",
  "microsoft.com", "apple.com", "amazon.com", "github.com", "huggingface.co",
  "wikipedia.org", "wikihow.com", "forbes.com", "techradar.com", "theverge.com",
  "wired.com", "cnet.com", "pcmag.com", "zapier.com", "hubspot.com",
  "shopify.com", "play.google.com", "apps.apple.com", "store.steampowered.com",
  "steampowered.com", "roblox.com", "itch.io", "poki.com", "crazygames.com",
  // 大型游戏媒体
  "ign.com", "gamespot.com", "pcgamer.com", "gamerant.com", "polygon.com",
  "kotaku.com", "dexerto.com", "sportskeeda.com", "beebom.com", "progameguides.com",
  "pocketgamer.com", "destructoid.com", "eurogamer.net", "vg247.com", "thegamer.com",
  "screenrant.com", "dualshockers.com", "game8.co",
]);

const STOP_WORDS = new Set([
  "the", "of", "a", "an", "in", "on", "to", "for", "and", "or", "at", "by", "from", "with",
  "is", "my", "your", "how", "make", "create", "free", "online", "best", "new", "app", "tool",
  "ai", "video", "photo", "image", "trend", "viral", "generator", "maker", "prompt", "prompts",
]);

/** 判断一个非大厂、非 UGC 域名是不是针对该热词新建的精准专用小站 */
function isDedicatedToolSite(site, keyword, isHomepage) {
  if (!site || WEAK_UGC_SITES.has(site) || GIANT_SITES.has(site)) return false;
  const hostCore = slugOf(site.split(".")[0]);
  const fullSlug = slugOf(keyword);
  if (fullSlug.length >= 4 && hostCore.includes(fullSlug)) return true;

  const tokens = String(keyword || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));

  if (tokens.length >= 2) {
    const joined = tokens.join("");
    if (joined.length >= 6 && hostCore.includes(joined)) return true;
    const first2 = tokens.slice(0, 2).join("");
    if (first2.length >= 6 && hostCore.includes(first2)) return true;
    const last2 = tokens.slice(-2).join("");
    if (last2.length >= 6 && hostCore.includes(last2)) return true;
  }
  // 唯一长特征词匹配（如 seedance / kling / wrapped / obby）
  for (const t of tokens) {
    if (t.length >= 7 && hostCore.includes(t)) return true;
  }
  // 首页直接排进前 10 且包含任意 2 个关键词 token，通常是专门工具站
  if (isHomepage && tokens.length >= 2) {
    const hits = tokens.filter((t) => hostCore.includes(t)).length;
    if (hits >= 2) return true;
  }
  return false;
}

/** 自动归类到用户关注的四大工具站赛道（仅基于关键词、分类和背景，避免被 toolIdea 里的 API/模型实现词误导） */
export function classifyTrack(item) {
  const kw = String(item.keyword || "").toLowerCase();
  const text = `${kw} ${item.category || ""} ${item.summary || ""}`.toLowerCase();

  if (
    /\b(roblox|steam|minecraft|fortnite|genshin|valorant|pokemon|game|games|gaming|codes|tier list|wiki|walkthrough|mod|mods|skin|skins|seed|seeds|obby|rpg|fps|dps|hitbox|patch|dlc|boss)\b/.test(
      text
    ) ||
    /游戏|攻略|兑换码/.test(text)
  ) {
    return { id: "game_tool", label: "游戏工具/攻略站" };
  }

  // 只有在关键词本身包含具体模型/软件产品名或模型落地页分类时，才归为新模型/软件衍生站
  if (
    /\b(kling|veo|sora|seedance|midjourney|flux|claude|gemini|o3|o4|grok|deepseek|qwen|llama|wan\s*\d|hunyuan|runway|hailuo|minimax|pika|suno|udio|cursor|windsurf|higgsfield|pricing|alternative|benchmark)\b/.test(
      kw
    ) ||
    /新模型|模型落地页/.test(String(item.category || ""))
  ) {
    return { id: "model_ecosystem", label: "新模型/软件衍生站" };
  }

  if (
    /\b(prompt|prompts|ai dance|ai trend|ai meme|ai video|ai photo|ai image|ai filter|face swap|image to video|text to video|wrapped|style|portrait|avatar|anime|ghibli|action figure|plush|cartoon|figurine|doll|yearbook|kiss|hug|dance|viral|template|obsession|split screen|hairstyle|vevo|trend)\b/.test(
      text
    ) ||
    /提示词|病毒模板|图生视频|文生视频|特效|变装|照片|动画|贺卡|灵兽|合影|发型|剪辑玩法/.test(text) ||
    item.source === "media_io_new"
  ) {
    return { id: "ai_play_prompt", label: "AI 玩法/Prompt 模板站" };
  }

  return { id: "frontend_tool", label: "纯前端免费小工具" };
}

/** 判断是否为短周期爆梗（决定优先发母站子页还是开独立新站） */
export function isShortLivedTrend(item) {
  const text = `${item.keyword || ""} ${item.summary || ""} ${item.riskAndTiming || ""} ${item.category || ""}`.toLowerCase();
  return (
    /\b(christmas|xmas|halloween|valentine|new year|2026|2027|wrapped|meme|tiktok|viral|trend|dance|challenge|santa|grinch|elf)\b/.test(
      text
    ) || /圣诞|新年|跨年|节日|一波流|时效|短期|爆梗|病毒/.test(text)
  );
}

/** 额外免费检查连字符 .com 和 .ai 精确域名（RDAP 官方公开接口，超时不阻塞） */
async function checkExtraDomains(keyword) {
  const words = asciiFold(keyword)
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return { hyphenComFree: null, dotAiFree: null, candidates: [] };

  const joined = words.join("");
  const hyphen = words.length > 1 ? words.join("-") : "";
  const out = {
    joinedCom: joined.length >= 3 && joined.length <= 40 ? `${joined}.com` : null,
    hyphenCom: hyphen && hyphen.length <= 45 ? `${hyphen}.com` : null,
    dotAi: joined.length >= 3 && joined.length <= 32 ? `${joined}.ai` : null,
    joinedComFree: null,
    hyphenComFree: null,
    dotAiFree: null,
  };

  const probe = async (rdapBase, domain) => {
    try {
      const r = await fetch(`${rdapBase}${domain}`, {
        headers: { "user-agent": UA, accept: "application/rdap+json" },
        signal: AbortSignal.timeout(4500),
      });
      if (r.status === 404) return true;
      if (r.status === 200) return false;
    } catch { /* ignore */ }
    return null;
  };

  const [jRes, hRes, aiRes] = await Promise.all([
    out.joinedCom ? probe("https://rdap.verisign.com/com/v1/domain/", out.joinedCom) : null,
    out.hyphenCom ? probe("https://rdap.verisign.com/com/v1/domain/", out.hyphenCom) : null,
    out.dotAi ? probe("https://rdap.identitydigital.services/rdap/domain/", out.dotAi) : null,
  ]);
  out.joinedComFree = jRes;
  out.hyphenComFree = hRes;
  out.dotAiFree = aiRes;
  return out;
}

/**
 * 对单个候选词执行四赛道通用 SERP + 域名信号体检
 */
export async function analyzeToolSerp(keyword, opts = {}) {
  const topN = opts.topN || 10;
  let urls = [];
  let serpError = null;
  try {
    urls = await fetchSerpTopUrls(keyword, { timeoutMs: 16000 });
  } catch (e) {
    serpError = e.message;
  }

  const seenSites = new Set();
  const topResults = [];
  const weakUgcHosts = [];
  const giantHosts = [];
  const dedicatedHosts = [];
  const otherHosts = [];
  let homepageCount = 0;

  for (const rawUrl of urls) {
    let u;
    try {
      u = new URL(rawUrl);
    } catch {
      continue;
    }
    const site = siteOf(u.hostname);
    if (!site || seenSites.has(site)) continue;
    seenSites.add(site);

    const isHomepage = !u.pathname || u.pathname === "/" || /^\/[a-z]{2}(?:-[a-z]{2})?\/?$/i.test(u.pathname);
    if (isHomepage) homepageCount++;

    let bucket = "other";
    if (WEAK_UGC_SITES.has(site)) {
      bucket = "weak_ugc";
      weakUgcHosts.push(site);
    } else if (GIANT_SITES.has(site)) {
      bucket = "giant";
      giantHosts.push(site);
    } else if (isDedicatedToolSite(site, keyword, isHomepage)) {
      bucket = "dedicated";
      dedicatedHosts.push(site);
    } else {
      otherHosts.push(site);
    }

    topResults.push({ site, url: rawUrl, isHomepage, bucket });
    if (topResults.length >= topN) break;
  }

  // 并发执行 RDAP（支持拉丁重音折叠后的精确域名）；crt.sh 默认关闭防止每次超时 7 秒，传 checkCerts:true 时开启
  const extraDomain = await checkExtraDomains(keyword);
  const baseDomain = opts.checkCerts
    ? await checkDomainSignals(asciiFold(keyword), { checkCerts: true })
    : { slug: slugOf(keyword), dotComFree: extraDomain.joinedComFree, newCerts: [] };

  return {
    at: iso(),
    query: keyword,
    ok: !serpError && topResults.length > 0,
    error: serpError,
    totalSites: topResults.length,
    weakUgcCount: weakUgcHosts.length,
    weakUgcHosts,
    giantCount: giantHosts.length,
    giantHosts,
    dedicatedCount: dedicatedHosts.length,
    dedicatedHosts,
    otherHosts,
    homepageCount,
    top5: topResults.slice(0, 5),
    domain: {
      slug: baseDomain.slug,
      joinedCom: extraDomain.joinedCom,
      dotComFree: extraDomain.joinedComFree ?? baseDomain.dotComFree,
      hyphenCom: extraDomain.hyphenCom,
      hyphenComFree: extraDomain.hyphenComFree,
      dotAi: extraDomain.dotAi,
      dotAiFree: extraDomain.dotAiFree,
      newCerts7d: baseDomain.newCerts || [],
    },
  };
}

/**
 * 综合原站信号 + 真实 SERP 竞争度 + Google Trends vs GPTs + 域名信号，给出红黄绿灯评级与落地建议
 */
export function evaluateOpportunity(item, serp, trends) {
  const track = classifyTrack(item);
  const shortLived = isShortLivedTrend(item);
  const reasons = [];
  const warnings = [];

  const direction = String(item.direction || "");
  const isFalling = /明显回落|已回落/.test(direction);
  const isCooling = /回落中/.test(direction);

  const ratioPeak = trends?.ratioPeak ?? null;
  const trendsGrowing = trends?.slope > 0.05;
  const trendsFalling = trends?.slope != null && trends.slope < -0.35;

  // 1) 硬否决判定（🔴 红灯）
  if (isFalling && !(ratioPeak != null && ratioPeak >= 0.08 && !trendsFalling)) {
    warnings.push(`原站显示「${direction}」，热度已过巅峰`);
    return buildResult("red", 20, track, shortLived, reasons, warnings, item, serp);
  }
  if (serp?.ok && serp.dedicatedCount >= 4) {
    warnings.push(`前 10 已出现 ${serp.dedicatedCount} 个精准专站（${serp.dedicatedHosts.slice(0, 3).join(", ")}），红海竞争`);
    return buildResult("red", 25, track, shortLived, reasons, warnings, item, serp);
  }
  if (serp?.ok && serp.giantCount >= 6 && serp.weakUgcCount === 0) {
    warnings.push(`前 10 被 ${serp.giantCount} 个高权重大厂占满且无 UGC 空位`);
    return buildResult("red", 28, track, shortLived, reasons, warnings, item, serp);
  }
  if ((serp?.domain?.newCerts7d?.length || 0) >= 4) {
    warnings.push(`近 7 天已有 ${serp.domain.newCerts7d.length} 个同行抢注同词 SSL 证书，站群已涌入`);
    return buildResult("red", 30, track, shortLived, reasons, warnings, item, serp);
  }

  // 2) 量化打分（基础 50 分）
  let score = 50;

  if (item.dualSignal) {
    score += 18;
    reasons.push("第一梯队 + Media.io 双信号共振");
  } else if (item.source === "trend_delivery_tier1") {
    score += 10;
    reasons.push("入选 trend.delivery 第一梯队");
  } else if (item.source === "media_io_new") {
    score += 6;
    reasons.push("Media.io Explore Zone 刚上新，大厂已验证社媒热度");
  }

  if (item.growthPct != null) {
    if (item.growthPct >= 200) {
      score += 12;
      reasons.push(`近期涨幅 +${item.growthPct}% 飙升`);
    } else if (item.growthPct >= 80) {
      score += 6;
      reasons.push(`近期涨幅 +${item.growthPct}%`);
    } else if (item.growthPct < -25) {
      score -= 12;
      warnings.push(`近期涨幅 ${item.growthPct}% 回落`);
    }
  }

  if (isCooling) {
    score -= 10;
    warnings.push("原站标注「回落中」，需快进快出");
  }

  // 结合上游哥飞新词披露的 dedicatedPages（前两页专门工具/专题页数）修正竞争评估
  const upDed = item.upstreamDedicatedPages;
  if (upDed != null) {
    if (upDed >= 10) {
      score -= 18;
      warnings.push(`上游标注 dedicatedPages=${upDed}（前两页同类专题页偏多，必须强差异化）`);
    } else if (upDed >= 6) {
      score -= 8;
      warnings.push(`上游标注 dedicatedPages=${upDed}（已有一定同类竞争）`);
    } else if (upDed <= 2) {
      score += 8;
      reasons.push(`上游实测 dedicatedPages=${upDed}（专门页极少）`);
    }
  }

  if (serp?.ok) {
    if (serp.dedicatedCount === 0) {
      score += 18;
      reasons.push("SERP 前 10 为 0 精准专站（蓝海空位）");
    } else if (serp.dedicatedCount === 1) {
      score += 8;
      reasons.push(`SERP 前 10 仅 1 个专站（${serp.dedicatedHosts[0]}）`);
    } else if (serp.dedicatedCount >= 2) {
      score -= 10;
      warnings.push(`已有 ${serp.dedicatedCount} 个专站进场（${serp.dedicatedHosts.join(", ")}）`);
    }

    if (serp.weakUgcCount >= 3) {
      score += 12;
      reasons.push(`前 10 有 ${serp.weakUgcCount} 个社媒/论坛弱竞争位（${serp.weakUgcHosts.slice(0, 3).join(", ")}）`);
    } else if (serp.weakUgcCount >= 1) {
      score += 4;
    }

    if (serp.giantCount >= 4) {
      score -= 12;
      warnings.push(`大厂占 ${serp.giantCount} 席（${serp.giantHosts.slice(0, 3).join(", ")}），正面对撞难`);
    } else if (serp.giantCount <= 1) {
      score += 6;
      reasons.push("大厂几乎未占位");
    }
  } else {
    warnings.push(`SERP 暂未测通（${serp?.error || "网络波动"}），建议点下方 Google 链接人工复核`);
  }

  if (trends?.ok) {
    if (ratioPeak >= 0.2) {
      score += 12;
      reasons.push(`Google Trends 峰值达 ${ratioPeak.toFixed(2)}× GPTs（大流量信号）`);
    } else if (ratioPeak >= 0.04) {
      score += 6;
      reasons.push(`Google Trends 峰值 ${ratioPeak.toFixed(2)}× GPTs（已起量）`);
    } else if (trends.hasData === false) {
      score -= 4;
      warnings.push("Google Trends 7 天美区暂未出曲线（极早期或偏社媒内热）");
    }
    if (trendsGrowing) {
      score += 5;
      reasons.push("近 7 天搜索曲线仍在爬坡");
    } else if (trendsFalling) {
      score -= 8;
      warnings.push("近 7 天 Google Trends 曲线走低");
    }
  }

  if (serp?.domain?.dotComFree === true) {
    score += 5;
    reasons.push(`精确域名 ${serp.domain.joinedCom} 当前未注册`);
  } else if (serp?.domain?.dotAiFree === true) {
    score += 2;
    reasons.push(`精确域名 ${serp.domain.dotAi} 当前未注册`);
  }

  score = Math.max(0, Math.min(100, Math.round(score)));

  let light = "yellow";
  const highUpstreamComp = item.upstreamDedicatedPages != null && item.upstreamDedicatedPages >= 10;
  if (score >= 74 && serp?.ok && serp.dedicatedCount <= 1 && serp.giantCount <= 3 && !isCooling && !highUpstreamComp) {
    light = "green";
  } else if (score < 48) {
    light = "red";
  }

  return buildResult(light, score, track, shortLived, reasons, warnings, item, serp);
}

function buildResult(light, score, track, shortLived, reasons, warnings, item, serp) {
  const dotComFree = serp?.domain?.dotComFree === true;
  const dotAiFree = serp?.domain?.dotAiFree === true;
  const slug = asciiFold(item.keyword || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  let siteStrategy = "母站子页快测";
  if (light === "red") {
    siteStrategy = "放弃 / 仅作观察";
  } else if (!shortLived && light === "green" && (dotComFree || dotAiFree) && (serp?.dedicatedCount || 0) <= 1) {
    siteStrategy = "可开独立新站（EMD）或母站重度专题";
  } else if (shortLived) {
    siteStrategy = "发母站子页（短周期爆梗，靠老域名当天秒收录）";
  } else {
    siteStrategy = "发母站子页测试，GSC 起量后再拆独立站";
  }

  // 错位切入角度（避免与原站作者的 findimageprompt 撞车）
  const angles = [];
  if (track.id === "ai_play_prompt") {
    angles.push("避开纯文字 Prompt 撞车：优先做纯前端可交互小工具/示例对比页，或叠加西/葡/日/德多语言页");
  } else if (track.id === "model_ecosystem") {
    angles.push("避开品牌主词硬刚：主攻 pricing calculator / prompt templates / free alternative / vs 对比长尾");
  } else if (track.id === "game_tool") {
    angles.push("避开泛攻略站：优先做交互式计算器 / Codes 实时追踪 / Build 生成器等强停留工具页");
  } else {
    angles.push("纯浏览器本地计算（零 API 成本）直接提供开箱即用结果 + 配套 FAQ 承接长尾词");
  }
  if ((serp?.weakUgcCount || 0) >= 2) {
    angles.push("前排大量社媒/论坛讨论，页面首屏直接放「一键在线体验/模板复制」可快速压过纯讨论帖");
  }

  return {
    light, // green | yellow | red
    badge: light === "green" ? "🟢 绿灯（立刻做）" : light === "yellow" ? "🟡 黄灯（母站测）" : "🔴 红灯（放弃）",
    score,
    track,
    shortLived,
    siteStrategy,
    suggestedSlug: `/${track.id === "ai_play_prompt" ? "templates" : track.id === "game_tool" ? "games" : "tools"}/${slug}`,
    differentiationAngle: angles.join("；"),
    reasons,
    warnings,
  };
}

/** 简单延迟封装，供主流程节流 */
export const serpPause = (ms = 1400) => sleep(ms);


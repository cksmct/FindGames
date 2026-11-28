/**
 * AI & 工具新词雷达桥接与增强层（物理合入 radar/ Python 引擎）
 *
 * 职责：
 *   1. 由 collect.mjs 统一调度：按冷却间隔（默认 6 小时）自动在后台触发 Python `radar` 引擎
 *   2. 智能感知密钥：未配 AISA_API_KEY 时自动以纯免费模式（HF 热门榜 + GitHub 爆发 + Product Hunt / Show HN / OpenRouter / App Store / Awesome 新上架）运行；配了 Key 自动解锁全量信号与关键词决策表
 *   3. 补齐双时间轴（`firstSeenAt` 雷达首见时间 + `publishedAt` / `ageDays` 源头上架时间）、清洗噪音（剥离 `:batch` 重复项、空壳仓库、长句标题）、自动划分赛道（AI模型 / 音视频图像 / 开发效率工具 / 游戏工具），并免费检测 `.com` 域名空闲与 `crt.sh` 近 7 天新证书抢注情况
 *   4. 产物统一写入 `data/ai-radar.json`，供 127.0.0.1:8787 看板「🤖 AI & 工具新词」Tab 直接读取
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { ROOT, dataPath, readJson, writeJson, iso, log, pMap, sleep } from "./util.mjs";
import { checkDomainSignals } from "./serp.mjs";
import { createSession, isTrendsRateLimited } from "./trends.mjs";
import { fetchCompareGroup, buildCompareQuery, analyzeCompareCurve, evaluateSustainedDemand } from "./interest.mjs";
import { fetchToolSitemaps } from "./tool-sitemaps.mjs";

const FREE_SKIP = [
  "x", "newsites", "revenue", "asks", "sellers", "builders",
  "money", "gsc", "review", "judge", "usecases", "sidelights", "tutorials",
];

const GAME_RE = /\b(game|games|gaming|zelda|totk|botw|nintendo|steam|roblox|minecraft|simulator|rpg|emulator|recomp|recompilation|play your own|vulkan renderer|playdate|godot|unity|unreal)\b/i;
const AI_RE = /\b(ai|llm|llms|gpt|claude|gemini|deepseek|qwen|kimi|llama|mistral|openrouter|huggingface|civitai|model|models|inference|tensor|fp16|bf16|agent|agentic|prompt|diffusion|lora|checkpoint|tts|stt|ocr|embedding|rag|vlm|multimodal|token|neural|transformer|openai|anthropic)\b|智能体|大模型|模型|生图|试穿/i;
const MEDIA_RE = /\b(video|audio|voice|speech|music|song|caption|captions|subtitle|transcribe|photo|image|images|picture|pose|gallery|avatar|canvas|slide|slides|camera|render|3d|shader)\b|视频|音频|语音|图片|画廊|图集|字幕/i;
const NON_WEB_RE = /\b(0day|zero[- ]day|lockscreen|bypass|jailbreak|mobilegestalt|bootloader|firmware|router|modem|decompilation|recompilation|recomp\b|pc port|emulator|switch 2 emulator|xbox series|compatibility layer|victory[- ]nvidia|victory[- ]fork|\bxcl\b|portwatch|xnulinux|kernel module|bare-metal bootable|location simulator|windows explorer|titlebar|blur[- ]mica|acrylic|rainmeter|debloat|android[- ]tv|google[- ]tv|clean[- ]?your[- ]?tv|free[- ]my[- ]tv|aerial[- ]tv|f[- ]?ck[- _]data[- _]brokers|windows modern media player|video downloader gui|gitdesk|mouse[- ]keyboard[- ]sharing|\bkvm\b|client for windows|for windows 10|for windows 11|bios|kernel|driver|rootkit|android[- ]ad[- ]cleaner|windows narrator|ios \d+\.x|mac ?os running in your terminal|wireless device battery|battery monitor|desk panel|phonebox|turn an old android phone|cornhole news|kids news|fact-checked news|wise care|crack|keygen|pro win|pc release)\b|(?:\bwindows\b.*\bgui\b)|(?:[- ]windows$)|(?:^windows[- ])|光猫|凭据提取|国产安卓手机系统|国产电视|海外移居手册/i;
const MONTHS_MAP = {
  january: "01", february: "02", march: "03", april: "04", may: "05", june: "06",
  july: "07", august: "08", september: "09", october: "10", november: "11", december: "12",
};

function detectFormat(term, summary, currentFmt) {
  const txt = `${term || ""} ${summary || ""}`;
  if (/\b(video|videos|clipping|clips|9:16|shorts|reels|mp4|animate|animation|avatar|lip[- ]?sync|text-to-video|image-to-video|t2v|i2v|sora|veo|kling|ltx|fastframes|opusclip)\b|视频|剪辑|切片/i.test(txt)) return "video";
  if (/\b(voice|audio|tts|stt|speech|music|song|podcast|isolator|stem|vocals?|transcribe|dubbing)\b|音频|语音|人声/i.test(txt)) return "voice";
  if (/\b(text-to-image|image-to-image|image generation|photo editor|watermark|upscale|inpaint|background remov|flux|sdxl|lora|pose|pixel art|selfie)\b|生图|修图|去水印/i.test(txt)) return "image";
  if (/\b(llm serving|inference|mcp server|coding agent|skill for)\b/i.test(txt)) return "text";
  return currentFmt || "text";
}

function detectBackfillDate(term, summary, nowMs) {
  const txt = `${summary || ""} ${term || ""}`;
  const m = txt.match(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(202[0-5])\b/i);
  if (!m) return null;
  const year = Number(m[2]);
  const curYear = new Date(nowMs).getUTCFullYear();
  if (!Number.isFinite(year) || year >= curYear) return null;
  const mm = MONTHS_MAP[m[1].toLowerCase()] || "01";
  return { publishedAt: `${year}-${mm}-01T00:00:00.000Z`, oldBackfill: true };
}

function classifyLead(lead, descText) {
  const full = `${lead.term || ""} ${descText || ""} ${(lead.signals || []).join(" ")}`;
  if (GAME_RE.test(full)) return "game";
  if ((lead.kinds || []).includes("hf") || /openrouter|civitai/i.test(full) || AI_RE.test(full)) return "ai";
  if (["video", "voice", "image"].includes(lead.format) || MEDIA_RE.test(full)) return "media";
  return "tool";
}

function isNoiseLead(lead, descText = "") {
  const term = String((lead && lead.term) || "").trim();
  if (!term) return true;
  if (/%[0-9a-f]{2}/i.test(term)) return true;
  // 1. OpenRouter 计费后缀重复项：(batch) / :batch / :free
  if (/(\(batch\)|:batch|:free|\(free\))$/i.test(term)) return true;
  // 2. 超过 5 个单词的标题长句，或以冠词/疑问词开头的非专有名词句子
  const words = term.split(/\s+/);
  if (words.length > 5) return true;
  if (words.length >= 4 && /^(a|an|the|how|why|what|my|i|we)\b/i.test(term)) return true;
  // 3. GitHub 爆发仓库但完全没有简介的空壳玩梗仓库（如 unclebob/ub-mode: ""）
  const ex0 = String((lead.examples || [])[0] || "").trim();
  if (lead.repo && ex0 === `${lead.repo}:`) return true;
  // 4. 老牌手机修图/动画/壁纸 App 混入 App Store 榜单，或无真实上架日的纯 App Store 榜单常客
  if (/\b(inshot|wallpics|live wallpapers|flipaclip|loomy|capcut|canva|picsart|remini|faceapp|meitu|bazaart)\b/i.test(term)) return true;
  if (Array.isArray(lead.sources) && lead.sources.length === 1 && lead.sources[0] === "App Store" && !lead.publishedAt && !lead.published_at) return true;
  // 5. 非 Web 极客本地脚本 / 越狱 / 光猫 / 模拟器 / 地方新闻（无法做成 Web 网站）
  const full = `${term} ${descText || ""} ${(lead.examples || []).join(" ")}`;
  if (NON_WEB_RE.test(term) || NON_WEB_RE.test(full)) return true;
  return false;
}

/**
 * 对 Python 产出的原始 JSON 进行结构化增强（幂等，也可直接用于升级存量 data/ai-radar.json）
 */
export async function enrichAiRadarDoc(rawDoc, cfg, { nowIso = iso(), prevDoc = null, toolSitemapRes = null } = {}) {
  const stateDir = dataPath(cfg, "ai-state");
  fs.mkdirSync(stateDir, { recursive: true });

  const firstSeenPath = path.join(stateDir, "first-seen.json");
  const firstSeenMap = readJson(firstSeenPath, {}) || {};

  const domainCachePath = path.join(stateDir, "domain-cache.json");
  const domainCache = readJson(domainCachePath, {}) || {};
  const nowMs = Date.now();
  const domainTtlMs = 3 * 86400_000;

  // 建立 GitHub breakout repo 索引，反查 stars / velocity / delta / age_days / created_at / description
  const repoMap = new Map();
  const breakoutRepos = ((rawDoc.breakout || {}).repos || []).filter((r) => (r.description || "").trim());
  for (const r of breakoutRepos) {
    if (r.repo) repoMap.set(String(r.repo).toLowerCase(), r);
  }

  // 建立 Feed 条目索引（producthunt / hn / openrouter / civitai / appstore / awesome）
  const feedItemMap = new Map();
  const feedNew = (rawDoc.feed || {}).new || {};
  for (const [feedName, arr] of Object.entries(feedNew)) {
    for (const item of Array.isArray(arr) ? arr : []) {
      const k = String(item.name || "").toLowerCase().trim();
      if (k && !feedItemMap.has(k)) {
        feedItemMap.set(k, { ...item, feedName });
      }
    }
  }

  const rawLeads = Array.isArray(rawDoc.leads) ? rawDoc.leads : [];
  const cleanedLeads = [];

  for (const l of rawLeads) {
    if (toolSitemapRes && l && l.toolSitemap) continue;
    const termKey = String(l.term || "").toLowerCase().trim();
    const repoInfo = l.repo ? repoMap.get(String(l.repo).toLowerCase()) : null;
    const feedInfo = feedItemMap.get(termKey) || null;

    let primaryUrl = "";
    let summary = "";
    if (Array.isArray(l.about) && l.about.length >= 1) {
      primaryUrl = l.about[0] || "";
      summary = l.about[1] || "";
    }
    if (!primaryUrl && l.repo) {
      primaryUrl = `https://github.com/${l.repo}`;
    }
    if (!primaryUrl && feedInfo && feedInfo.url) {
      primaryUrl = feedInfo.url;
    }
    if (!summary) {
      if (repoInfo && repoInfo.description) {
        summary = repoInfo.description;
      } else if (feedInfo && feedInfo.about) {
        summary = feedInfo.about;
      } else if ((l.examples || []).length) {
        summary = String(l.examples[0])
          .replace(/^([^:]+:\s*)/, "")
          .trim();
      }
    }

    if (isNoiseLead(l, summary)) continue;

    // 1. 源头上架时间（publishedAt & ageDays）
    // 优先基于 publishedAt 实时计算 ageDays，防止旧记录冻结在历史天数；若简介包含往年发布月份则标为补录老模型
    let publishedAt = l.published_at || l.publishedAt || (repoInfo && repoInfo.created_at) || (feedInfo && feedInfo.published_at) || "";
    let ageDays = null;
    let oldBackfill = Boolean(l.oldBackfill);
    const bf = detectBackfillDate(l.term, summary, nowMs);
    if (bf) {
      publishedAt = bf.publishedAt;
      oldBackfill = true;
    }
    if (publishedAt) {
      const ts = Date.parse(publishedAt);
      if (isFinite(ts)) ageDays = Math.max(0.1, Math.round(((nowMs - ts) / 86400_000) * 10) / 10);
    }
    if (ageDays == null) {
      ageDays = l.age_days ?? l.ageDays ?? (repoInfo ? repoInfo.age_days : null);
      if (!publishedAt && ageDays != null && isFinite(ageDays)) {
        publishedAt = new Date(nowMs - Number(ageDays) * 86400_000).toISOString();
      }
    }

    // 2. 雷达首见时间（firstSeenAt）
    const prevSeen = firstSeenMap[termKey];
    let firstSeenAt = (prevSeen && prevSeen.firstSeenAt) || l.firstSeenAt || "";
    if (!firstSeenAt) {
      firstSeenAt = rawDoc.updated || nowIso;
    }
    firstSeenMap[termKey] = {
      term: l.term,
      firstSeenAt,
      lastSeenAt: nowIso,
      ...(publishedAt ? { publishedAt } : {}),
    };

    // 3. 信号源标签
    const sources = [];
    for (const sig of l.signals || []) {
      if (/github/i.test(sig)) sources.push("GitHub 爆发");
      else if (/product hunt/i.test(sig)) sources.push("Product Hunt");
      else if (/show hn/i.test(sig)) sources.push("Show HN");
      else if (/openrouter/i.test(sig)) sources.push("OpenRouter");
      else if (/civitai/i.test(sig)) sources.push("Civitai");
      else if (/app store/i.test(sig)) sources.push("App Store");
      else if (/awesome/i.test(sig)) sources.push("Awesome 精选");
      else if (/hugging face|hf/i.test(sig)) sources.push("HuggingFace");
      else sources.push(sig.replace(/\s+新上架$/, ""));
    }
    if (!sources.length && Array.isArray(l.kinds)) {
      for (const k of l.kinds) sources.push(k);
    }

    // 4. 热度 / 速度指标提取
    let stars = l.stars ?? (repoInfo ? repoInfo.stars : null);
    let velocity = l.velocity ?? (repoInfo ? repoInfo.velocity : null);
    let hnPoints = l.score ?? (feedInfo ? feedInfo.score : null);
    if (stars == null && (l.signals || []).length) {
      const mStar = String(l.signals[0]).match(/★(\d+)\(均\s*(\d+)\/天\)/);
      if (mStar) {
        stars = Number(mStar[1]);
        velocity = Number(mStar[2]);
      }
    }

    // 5. 搜索变体补齐与模态/赛道重判
    const variants = Array.isArray(l.variants) && l.variants.length
      ? l.variants
      : [l.term, `${l.term} ai`, `${l.term} online`].slice(0, 2);

    const format = detectFormat(l.term, summary, l.format);
    const category = classifyLead({ ...l, format }, summary);

    cleanedLeads.push({
      ...l,
      format,
      ...(oldBackfill ? { oldBackfill: true } : {}),
      firstSeenAt,
      publishedAt: publishedAt || null,
      ageDays: ageDays ?? null,
      sources: Array.from(new Set(sources)),
      primaryUrl,
      summary,
      stars,
      velocity,
      hnPoints,
      variants,
      category,
    });
  }

  // 补充：将 breakoutRepos 中尚未进入 cleanedLeads 的高质量早期飙升仓库一并纳入，丰富工具站与 AI 站线索
  const existingTerms = new Set(cleanedLeads.map((x) => String(x.term || "").toLowerCase().trim()));
  const existingRepos = new Set(cleanedLeads.filter((x) => x.repo).map((x) => String(x.repo).toLowerCase()));
  for (const r of breakoutRepos) {
    const repoKey = String(r.repo || "").toLowerCase();
    if (!repoKey || existingRepos.has(repoKey)) continue;
    const rawName = r.name || repoKey.split("/").pop() || "";
    const term = rawName.replace(/[-_.]+/g, " ").trim().toLowerCase();
    if (!term || existingTerms.has(term) || term.length < 3) continue;
    if (/^(google ai pro|free|test|demo|my )/i.test(term)) continue;
    const desc = String(r.description || "").trim();
    if (!desc || desc.toLowerCase() === rawName.toLowerCase()) continue;
    if (isNoiseLead({ term, repo: r.repo, examples: [desc] }, desc)) continue;

    const prevSeen = firstSeenMap[term];
    const firstSeenAt = (prevSeen && prevSeen.firstSeenAt) || rawDoc.updated || nowIso;
    const publishedAt = r.created_at || (r.age_days != null ? new Date(nowMs - Number(r.age_days) * 86400_000).toISOString() : null);
    const pubTs = publishedAt ? Date.parse(publishedAt) : NaN;
    const ageDays = isFinite(pubTs) ? Math.max(0.1, Math.round(((nowMs - pubTs) / 86400_000) * 10) / 10) : (r.age_days ?? null);
    firstSeenMap[term] = {
      term,
      firstSeenAt,
      lastSeenAt: nowIso,
      ...(publishedAt ? { publishedAt } : {}),
    };
    const format = detectFormat(term, desc, "text");
    const pseudoLead = {
      term,
      repo: r.repo,
      format,
      signals: [`GitHub ★${r.stars || 0}(均 ${Math.round(r.velocity || 0)}/天)`],
    };
    const category = classifyLead(pseudoLead, desc);
    cleanedLeads.push({
      ...pseudoLead,
      firstSeenAt,
      publishedAt,
      ageDays,
      sources: ["GitHub 爆发"],
      primaryUrl: r.url || `https://github.com/${r.repo}`,
      summary: desc,
      stars: r.stars ?? null,
      velocity: r.velocity ?? null,
      hnPoints: null,
      variants: [term, `${term} online`, `${term} tool`].slice(0, 3),
      category,
    });
    existingTerms.add(term);
    existingRepos.add(repoKey);
  }

  // 合入 Web 工具工厂 Sitemap 增量与多厂共振线索（覆盖/增强同类词，不做普通噪音裁切前的重复堆叠）
  const tsLeads = Array.isArray(toolSitemapRes && toolSitemapRes.leads) ? toolSitemapRes.leads : [];
  if (tsLeads.length) {
    const byTerm = new Map(cleanedLeads.map((x) => [String(x.term || "").toLowerCase().trim(), x]));
    for (const tsLead of tsLeads) {
      const tk = String(tsLead.term || "").toLowerCase().trim();
      if (!tk) continue;
      if (isNoiseLead(tsLead, tsLead.summary || "")) continue;
      const existingMatch = byTerm.get(tk);
      if (existingMatch) {
        existingMatch.toolSitemap = tsLead.toolSitemap;
        existingMatch.sources = Array.from(new Set([...(existingMatch.sources || []), ...(tsLead.sources || [])]));
        if (!existingMatch.primaryUrl && tsLead.primaryUrl) existingMatch.primaryUrl = tsLead.primaryUrl;
        continue;
      }
      const prevSeen = firstSeenMap[tk];
      const firstSeenAt = (prevSeen && prevSeen.firstSeenAt) || tsLead.firstSeenAt || nowIso;
      const publishedAt = tsLead.publishedAt || firstSeenAt;
      const pubTs = publishedAt ? Date.parse(publishedAt) : NaN;
      const ageDays = isFinite(pubTs) ? Math.max(0.1, Math.round(((nowMs - pubTs) / 86400_000) * 10) / 10) : 0.1;
      firstSeenMap[tk] = {
        term: tsLead.term,
        firstSeenAt,
        lastSeenAt: nowIso,
        ...(publishedAt ? { publishedAt } : {}),
      };
      const format = detectFormat(tsLead.term, tsLead.summary || "", tsLead.format);
      const category = classifyLead({ ...tsLead, format }, tsLead.summary || "");
      const item = {
        ...tsLead,
        format,
        category,
        firstSeenAt,
        publishedAt,
        ageDays,
      };
      cleanedLeads.push(item);
      existingTerms.add(tk);
      byTerm.set(tk, item);
    }
  }

  // 增量合并 + 14 天滚动保留：防止 Python 增量轮巡无新 Feed 时将当天/本周已有线索洗白
  const prevLeads = prevDoc && Array.isArray(prevDoc.leads) ? prevDoc.leads : [];
  for (const old of prevLeads) {
    if (!old || (toolSitemapRes && old.toolSitemap) || isNoiseLead(old, old.summary || "")) continue;
    const termKey = String(old.term || "").toLowerCase().trim();
    if (!termKey || existingTerms.has(termKey)) continue;
    let publishedAt = old.publishedAt || null;
    let oldBackfill = Boolean(old.oldBackfill);
    const bf = detectBackfillDate(old.term, old.summary || "", nowMs);
    if (bf) {
      publishedAt = bf.publishedAt;
      oldBackfill = true;
    }
    let ageDays = old.ageDays ?? null;
    if (publishedAt) {
      const pubTs = Date.parse(publishedAt);
      if (isFinite(pubTs)) ageDays = Math.max(0.1, Math.round(((nowMs - pubTs) / 86400_000) * 10) / 10);
    }
    let effAge = ageDays;
    if (effAge == null && old.firstSeenAt) {
      const seenTs = Date.parse(old.firstSeenAt);
      if (isFinite(seenTs)) effAge = Math.max(0.1, (nowMs - seenTs) / 86400_000);
    }
    if (effAge == null || effAge > 14) continue;
    const format = detectFormat(old.term, old.summary || "", old.format);
    const category = classifyLead({ ...old, format }, old.summary || "");
    cleanedLeads.push({
      ...old,
      format,
      category,
      ...(oldBackfill ? { oldBackfill: true } : {}),
      publishedAt,
      ageDays,
    });
    existingTerms.add(termKey);
  }

  writeJson(firstSeenPath, firstSeenMap, true);

  // 按有效新鲜度（无发布日回退 firstSeenAt，修复 HF 新模型被当 99 天沉底的问题）+ 模态（video/voice 优先）+ 社区速度排序
  const effAgeOf = (x) => {
    if (x.ageDays != null) return Number(x.ageDays);
    const ts = x.firstSeenAt ? Date.parse(x.firstSeenAt) : NaN;
    return isFinite(ts) ? Math.max(0.1, (nowMs - ts) / 86400_000) : 99;
  };
  const fmtBoost = (x) => (x.format === "video" ? 2 : x.format === "voice" ? 1 : 0);
  const tsBucketOf = (x) => {
    if (!x.toolSitemap) return null;
    if (!x.toolSitemap.isBaselineOnly && x.toolSitemap.resonanceCount >= 2) return 0;
    if (!x.toolSitemap.isBaselineOnly) return 1;
    return 2;
  };
  const priorityLeads = cleanedLeads.slice().sort((a, b) => {
    const ba = a.oldBackfill ? 1 : 0;
    const bb = b.oldBackfill ? 1 : 0;
    if (ba !== bb) return ba - bb;
    const ea = effAgeOf(a);
    const eb = effAgeOf(b);
    const bucketA = tsBucketOf(a) ?? (ea <= 1 ? 0 : ea <= 3 ? 1 : ea <= 7 ? 2 : 3);
    const bucketB = tsBucketOf(b) ?? (eb <= 1 ? 0 : eb <= 3 ? 1 : eb <= 7 ? 2 : 3);
    if (bucketA !== bucketB) return bucketA - bucketB;
    const resDiff = (b.toolSitemap ? b.toolSitemap.resonanceCount : 0) - (a.toolSitemap ? a.toolSitemap.resonanceCount : 0);
    if (resDiff !== 0) return resDiff;
    if (fmtBoost(b) !== fmtBoost(a)) return fmtBoost(b) - fmtBoost(a);
    return (b.velocity || b.hnPoints || 0) - (a.velocity || a.hnPoints || 0) || ea - eb;
  });

  // 6. 为前 48 个高优新词免费检测 .com 是否未注册 + crt.sh 近 7 天新证书数（带 3 天缓存）
  const toCheckDomain = priorityLeads.slice(0, 48);
  let domainDirty = false;
  await pMap(
    toCheckDomain,
    async (lead) => {
      const key = String(lead.term || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
      if (key.length < 3 || key.length > 30) return;
      const hit = domainCache[key];
      if (hit && hit.at && nowMs - new Date(hit.at).getTime() < domainTtlMs && hit.dotComFree !== null) {
        lead.domain = hit;
        return;
      }
      const sig = await checkDomainSignals(lead.term, { checkCerts: true });
      const rec = {
        slug: sig.slug,
        dotComFree: sig.dotComFree,
        newCerts: sig.newCerts || [],
        at: iso(),
      };
      domainCache[key] = rec;
      lead.domain = rec;
      domainDirty = true;
    },
    4
  );
  // 其余已缓存的也顺带挂上
  for (const lead of cleanedLeads) {
    if (lead.domain) continue;
    const key = String(lead.term || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    if (domainCache[key]) lead.domain = domainCache[key];
  }
  if (domainDirty) {
    writeJson(domainCachePath, domainCache, true);
  }

  // 7. 为 AI & 工具新词测 vs GPTs 7 天同尺度双线对比（缓存 3 天，按新鲜度与增速优先挑前 40 个未测词补齐）
  const cmpCachePath = dataPath(cfg, ".ai-compare.json");
  const cmpCache = readJson(cmpCachePath, {}) || {};
  const cmpTtlMs = 3 * 86400 * 1000;
  const baseline = String(cfg.trendsCompare || "GPTs").trim();
  const geo = (cfg.games && cfg.games.geos && cfg.games.geos[0]) || cfg.trendsDefaultGeo || "US";
  let cmpDirty = false;
  const todoCmp = [];
  for (const lead of priorityLeads) {
    const k = String(lead.term || "").toLowerCase().trim();
    if (!k) continue;
    const hit = cmpCache[k];
    if (hit && hit.at && nowMs - new Date(hit.at).getTime() < cmpTtlMs) {
      const col = analyzeCompareCurve(hit, lead);
      hit.collision = col.collision;
      hit.collisionReason = col.reason || "";
      lead.cmp = hit;
    } else if (todoCmp.length < 40) {
      todoCmp.push(lead);
    }
  }
  let sharedSession = null;
  if (todoCmp.length > 0 && baseline && !isTrendsRateLimited()) {
    try {
      sharedSession = await createSession(geo);
      if (sharedSession) {
        for (let i = 0; i < todoCmp.length; i += 4) {
          const group = todoCmp.slice(i, i + 4);
          const queries = group.map((x) => buildCompareQuery(x.term, "ai"));
          try {
            const d = await fetchCompareGroup(sharedSession, queries.concat(baseline), geo, {
              timeframe: "today 1-m",
              sampleEveryHours: 1,
            });
            const baseSeries = d.seriesByTerm[baseline] || [];
            const basePeak = baseSeries.length ? Math.max(...baseSeries) : 0;
            const baseAvg = baseSeries.length ? baseSeries.reduce((a, b) => a + b, 0) / baseSeries.length : 0;
            const groupPeak = Math.max(basePeak, ...queries.map((q) => {
              const s = d.seriesByTerm[q] || [];
              return s.length ? Math.max(...s) : 0;
            }));
            for (let idx = 0; idx < group.length; idx++) {
              const lead = group[idx];
              const qUsed = queries[idx];
              const s = d.seriesByTerm[qUsed] || [];
              const termPeak = s.length ? Math.max(...s) : 0;
              const termAvg = s.length ? s.reduce((a, b) => a + b, 0) / s.length : 0;
              const ratioPeak = basePeak > 0 ? Number((termPeak / basePeak).toFixed(3)) : null;
              const ratioAvg = baseAvg > 0 ? Number((termAvg / baseAvg).toFixed(3)) : null;
              const rec = {
                name: lead.term,
                queryUsed: qUsed,
                at: iso(),
                with: baseline,
                geo,
                refScale: 0.1,
                termPeak,
                basePeak,
                groupPeak,
                points: s.length,
                ratioPeak,
                ratioAvg,
                ratioVsRef: ratioPeak == null ? null : Number((ratioPeak / 0.1).toFixed(2)),
                termHasData: d.hasDataByTerm[qUsed] ?? null,
                note: basePeak > 0 ? "" : "基准词在本组尺度上取整为 0 → 比值不可测",
                series: s,
                baseSeries,
              };
              const col = analyzeCompareCurve(rec, lead);
              rec.collision = col.collision;
              rec.collisionReason = col.reason || "";
              cmpCache[String(lead.term).toLowerCase().trim()] = rec;
              lead.cmp = rec;
              cmpDirty = true;
            }
          } catch (e) {
            if (/429/.test(String(e.message))) break;
          }
          await sleep(2000);
        }
      }
    } catch (e) {
      log("dim", "AI 新词 vs GPTs 共测跳过: " + e.message);
    }
  }
  if (cmpDirty) {
    writeJson(cmpCachePath, cmpCache, true);
  }

  // 8. 二级小基准复测（vs "heic to jpg"）：专测未达 GPTs 门槛的高信号工具/AI 词，区分“彻底零搜索伪需求”与“中小长尾刚需词”
  const smallCmpPath = dataPath(cfg, ".ai-small-compare.json");
  const smallCmpCache = readJson(smallCmpPath, {}) || {};
  const smallBase = String((cfg.aiRadar && cfg.aiRadar.smallBenchmark) || "heic to jpg").trim();
  let smallDirty = false;
  const todoSmall = [];
  for (const lead of priorityLeads) {
    if (!lead.cmp || evaluateSustainedDemand(lead.cmp).ok) continue;
    const isHighSignal = Boolean(
      lead.toolSitemap ||
      lead.format === "video" ||
      lead.format === "voice" ||
      lead.format === "image" ||
      (lead.velocity || 0) >= 200 ||
      (lead.domain && lead.domain.dotComFree === true)
    );
    if (!isHighSignal) continue;
    const k = String(lead.term || "").toLowerCase().trim();
    if (!k) continue;
    const hit = smallCmpCache[k];
    if (hit && hit.at && hit.with === smallBase && hit.timeframe === "today 1-m" && nowMs - new Date(hit.at).getTime() < cmpTtlMs) {
      const col = analyzeCompareCurve(hit, lead);
      hit.collision = col.collision;
      hit.collisionReason = col.reason || "";
      lead.smallCmp = hit;
    } else if (todoSmall.length < 16) {
      todoSmall.push(lead);
    }
  }
  if (todoSmall.length > 0 && smallBase && !isTrendsRateLimited()) {
    try {
      const sess = sharedSession || await createSession(geo);
      if (sess) {
        for (let i = 0; i < todoSmall.length; i += 4) {
          const group = todoSmall.slice(i, i + 4);
          const queries = group.map((x) => buildCompareQuery(x.term, "ai"));
          try {
            const d = await fetchCompareGroup(sess, queries.concat(smallBase), geo, {
              timeframe: "today 1-m",
              sampleEveryHours: 1,
            });
            const baseSeries = d.seriesByTerm[smallBase] || [];
            const basePeak = baseSeries.length ? Math.max(...baseSeries) : 0;
            const baseAvg = baseSeries.length ? baseSeries.reduce((a, b) => a + b, 0) / baseSeries.length : 0;
            for (let idx = 0; idx < group.length; idx++) {
              const lead = group[idx];
              const qUsed = queries[idx];
              const s = d.seriesByTerm[qUsed] || [];
              const termPeak = s.length ? Math.max(...s) : 0;
              const termAvg = s.length ? s.reduce((a, b) => a + b, 0) / s.length : 0;
              const ratioPeak = basePeak > 0 ? Number((termPeak / basePeak).toFixed(3)) : null;
              const ratioAvg = baseAvg > 0 ? Number((termAvg / baseAvg).toFixed(3)) : null;
              const rec = {
                name: lead.term,
                queryUsed: qUsed,
                at: iso(),
                with: smallBase,
                geo,
                timeframe: "today 1-m",
                refScale: 0.25,
                termPeak,
                basePeak,
                points: s.length,
                ratioPeak,
                ratioAvg,
                termHasData: d.hasDataByTerm[qUsed] ?? null,
                series: s,
                baseSeries,
              };
              const col = analyzeCompareCurve(rec, lead);
              rec.collision = col.collision;
              rec.collisionReason = col.reason || "";
              smallCmpCache[String(lead.term).toLowerCase().trim()] = rec;
              lead.smallCmp = rec;
              smallDirty = true;
            }
          } catch (e) {
            if (/429/.test(String(e.message))) break;
          }
          await sleep(2000);
        }
      }
    } catch (e) {
      log("dim", "AI 新词二级小基准复测跳过: " + e.message);
    }
  }
  if (smallDirty) {
    writeJson(smallCmpPath, smallCmpCache, true);
  }

  const tsMeta = (toolSitemapRes && toolSitemapRes.meta) || rawDoc.toolSitemaps || (prevDoc && prevDoc.toolSitemaps) || null;
  return {
    ...rawDoc,
    updated: rawDoc.updated || nowIso,
    leads: cleanedLeads,
    ...(tsMeta ? { toolSitemaps: tsMeta } : {}),
    breakout: {
      ...(rawDoc.breakout || {}),
      repos: breakoutRepos,
    },
  };
}

export async function runAiRadar(cfg, { force = false } = {}) {
  const aiCfg = cfg.aiRadar || {};
  if (aiCfg.enabled === false && !force) {
    return { mode: "off", skipped: true };
  }

  const outJsonPath = dataPath(cfg, "ai-radar.json");
  const outMdPath = dataPath(cfg, "ai-report.md");
  const stateDir = dataPath(cfg, "ai-state");
  const radarCfgPath = path.join(ROOT, "radar", "config.json");

  const refreshHours = aiCfg.refreshHours ?? 6;
  const existing = readJson(outJsonPath);
  if (!force && existing && existing.updated) {
    const ageHours = (Date.now() - new Date(existing.updated).getTime()) / 3600_000;
    if (isFinite(ageHours) && ageHours < refreshHours) {
      return {
        mode: "cached",
        ageHours: Number(ageHours.toFixed(1)),
        leads: (existing.leads || []).length,
      };
    }
  }

  fs.mkdirSync(stateDir, { recursive: true });
  const lockPath = path.join(stateDir, ".run.lock");
  const existingLock = readJson(lockPath);
  if (existingLock && existingLock.startedAt && Date.now() - Number(existingLock.startedAt) < 10 * 60_000) {
    log("dim", `AI 雷达已有并发实例在运行（pid=${existingLock.pid}），跳过本轮重复执行`);
    return { mode: "locked", skipped: true };
  }
  writeJson(lockPath, { pid: process.pid, startedAt: Date.now() }, true);

  try {
    const hasAisa = Boolean(
      (process.env.AISA_API_KEY && process.env.AISA_API_KEY.trim()) ||
      fs.existsSync(path.join(process.env.USERPROFILE || process.env.HOME || "", ".aisa", "key"))
    );

    const skipList = hasAisa
      ? (aiCfg.skip || [])
      : [...FREE_SKIP, ...(aiCfg.sitemaps === true ? [] : ["sitemaps"])];

    const pyArgs = [
      "-m", "radar", "daily",
      "--config", radarCfgPath,
      "--state", stateDir,
      "--out", outMdPath,
    ];
    if (skipList.length) {
      pyArgs.push("--skip", Array.from(new Set(skipList)).join(","));
    }

    const logDir = path.join(ROOT, "logs");
    fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, "ai-radar.log");

    log("info", `AI & 工具新词雷达启动（${hasAisa ? "完整模式" : "免费信号模式"}，冷却 ${refreshHours}h）…`);
    const t0 = Date.now();

    const exitCode = await new Promise((resolve) => {
      const outStream = fs.createWriteStream(logFile, { flags: "a" });
      outStream.write(`\n===== ${iso()} python ${pyArgs.join(" ")} =====\n`);
      const child = spawn("python", pyArgs, {
        cwd: ROOT,
        env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
        windowsHide: true,
      });
      child.stdout.on("data", (c) => outStream.write(c));
      child.stderr.on("data", (c) => outStream.write(c));
      child.on("error", (err) => {
        outStream.write(`ERROR: ${err.message}\n`);
        outStream.end(() => resolve(1));
      });
      child.on("close", (code) => {
        outStream.end(`===== ${iso()} exit=${code} (${((Date.now() - t0) / 1000).toFixed(1)}s) =====\n`, () => {
          resolve(code ?? 1);
        });
      });
    });

    const rawReportJson = outMdPath.replace(/\.md$/i, ".json");
    const rawDoc = readJson(rawReportJson);
    if (rawDoc && typeof rawDoc === "object") {
      const baseDoc = {
        updated: iso(),
        mode: hasAisa ? "full" : "free",
        exitCode,
        elapsedSec: Math.round((Date.now() - t0) / 1000),
        ...rawDoc,
      };
      let toolSitemapRes = null;
      try {
        toolSitemapRes = await fetchToolSitemaps(cfg, { force });
      } catch (e) {
        log("warn", `工具大厂 Sitemap 扫描跳过：${e.message}`);
      }
      const enriched = await enrichAiRadarDoc(baseDoc, cfg, { nowIso: baseDoc.updated, prevDoc: existing, toolSitemapRes });
      writeJson(outJsonPath, enriched);
      try { fs.unlinkSync(rawReportJson); } catch { /* ignore */ }
      log("ok", `输出 data/ai-radar.json（净候选新词 ${(enriched.leads || []).length} 个 · 爆发仓库 ${((enriched.breakout || {}).repos || []).length} 个 · 用时 ${enriched.elapsedSec}s）`);
      return {
        mode: enriched.mode,
        leads: (enriched.leads || []).length,
        repos: ((enriched.breakout || {}).repos || []).length,
        elapsedSec: enriched.elapsedSec,
      };
    }

    log("warn", `AI 雷达未生成有效 JSON（exit=${exitCode}），保留旧产物。详见 logs/ai-radar.log`);
    return { mode: "error", exitCode };
  } finally {
    try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
  }
}

/**
 * 单独刷新 Web 工具工厂 Sitemap 雷达，并与现有 data/ai-radar.json 合流及补测 .com / vs GPTs
 */
export async function runToolSitemapsOnly(cfg, { force = true } = {}) {
  const outJsonPath = dataPath(cfg, "ai-radar.json");
  const existing = readJson(outJsonPath) || { leads: [] };
  const toolSitemapRes = await fetchToolSitemaps(cfg, { force });
  const nowIso = iso();
  const baseDoc = {
    updated: existing.updated || nowIso,
    mode: existing.mode || "free",
    ...existing,
  };
  const enriched = await enrichAiRadarDoc(baseDoc, cfg, { nowIso, prevDoc: existing, toolSitemapRes });
  enriched.updated = nowIso;
  writeJson(outJsonPath, enriched);
  log("ok", `工具大厂 Sitemap 已合流至 data/ai-radar.json（总线索 ${(enriched.leads || []).length} 条）`);
  return {
    leads: (enriched.leads || []).length,
    toolSitemaps: enriched.toolSitemaps || null,
  };
}

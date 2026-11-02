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
import { createSession } from "./trends.mjs";
import { fetchCompareGroup, buildCompareQuery, analyzeCompareCurve } from "./interest.mjs";

const FREE_SKIP = [
  "x", "newsites", "revenue", "asks", "sellers", "builders",
  "money", "gsc", "review", "judge", "usecases", "sidelights", "tutorials",
];

const GAME_RE = /\b(game|games|gaming|zelda|totk|botw|nintendo|steam|roblox|minecraft|simulator|rpg|emulator|recomp|recompilation|play your own|vulkan renderer|playdate|godot|unity|unreal)\b/i;
const AI_RE = /\b(ai|llm|llms|gpt|claude|gemini|deepseek|qwen|kimi|llama|mistral|openrouter|huggingface|civitai|model|models|inference|tensor|fp16|bf16|agent|agentic|prompt|diffusion|lora|checkpoint|tts|stt|ocr|embedding|rag|vlm|multimodal|token|neural|transformer|openai|anthropic)\b|智能体|大模型|模型|生图|试穿/i;
const MEDIA_RE = /\b(video|audio|voice|speech|music|song|caption|captions|subtitle|transcribe|photo|image|images|picture|pose|gallery|avatar|canvas|slide|slides|camera|render|3d|shader)\b|视频|音频|语音|图片|画廊|图集|字幕/i;

function classifyLead(lead, descText) {
  const full = `${lead.term || ""} ${descText || ""} ${(lead.signals || []).join(" ")}`;
  if (GAME_RE.test(full)) return "game";
  if ((lead.kinds || []).includes("hf") || /openrouter|civitai/i.test(full) || AI_RE.test(full)) return "ai";
  if (["video", "voice", "image"].includes(lead.format) || MEDIA_RE.test(full)) return "media";
  return "tool";
}

function isNoiseLead(lead) {
  const term = String(lead.term || "").trim();
  if (!term) return true;
  // 1. OpenRouter 计费后缀重复项：(batch) / :batch / :free
  if (/(\(batch\)|:batch|:free|\(free\))$/i.test(term)) return true;
  // 2. 超过 5 个单词的标题长句，或以冠词/疑问词开头的非专有名词句子
  const words = term.split(/\s+/);
  if (words.length > 5) return true;
  if (words.length >= 4 && /^(a|an|the|how|why|what|my|i|we)\b/i.test(term)) return true;
  // 3. GitHub 爆发仓库但完全没有简介的空壳玩梗仓库（如 unclebob/ub-mode: ""）
  const ex0 = String((lead.examples || [])[0] || "").trim();
  if (lead.repo && ex0 === `${lead.repo}:`) return true;
  return false;
}

/**
 * 对 Python 产出的原始 JSON 进行结构化增强（幂等，也可直接用于升级存量 data/ai-radar.json）
 */
export async function enrichAiRadarDoc(rawDoc, cfg, { nowIso = iso() } = {}) {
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
    if (isNoiseLead(l)) continue;
    const termKey = String(l.term || "").toLowerCase().trim();
    const repoInfo = l.repo ? repoMap.get(String(l.repo).toLowerCase()) : null;
    const feedInfo = feedItemMap.get(termKey) || null;

    // 1. 源头上架时间（publishedAt & ageDays）
    let publishedAt = l.published_at || l.publishedAt || (repoInfo && repoInfo.created_at) || (feedInfo && feedInfo.published_at) || "";
    let ageDays = l.age_days ?? l.ageDays ?? (repoInfo ? repoInfo.age_days : null);
    if (!publishedAt && ageDays != null && isFinite(ageDays)) {
      publishedAt = new Date(nowMs - Number(ageDays) * 86400_000).toISOString();
    }
    if (ageDays == null && publishedAt) {
      const ts = Date.parse(publishedAt);
      if (isFinite(ts)) ageDays = Math.max(0.1, Math.round(((nowMs - ts) / 86400_000) * 10) / 10);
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

    // 3. 信号源标签与主链接提取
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

    // 5. 搜索变体补齐（如果非 GitHub 源没有 variants，则自动生成常用搜索词变体）
    const variants = Array.isArray(l.variants) && l.variants.length
      ? l.variants
      : [l.term, `${l.term} ai`, `${l.term} online`].slice(0, 2);

    const category = classifyLead(l, summary);

    cleanedLeads.push({
      ...l,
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

  writeJson(firstSeenPath, firstSeenMap, true);

  // 6. 为前 25 个新词免费检测 .com 是否未注册 + crt.sh 近 7 天新证书数（带 3 天缓存）
  const toCheckDomain = cleanedLeads.slice(0, 25);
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
  for (const lead of cleanedLeads.slice(25)) {
    const key = String(lead.term || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    if (domainCache[key]) lead.domain = domainCache[key];
  }
  if (domainDirty) {
    writeJson(domainCachePath, domainCache, true);
  }

  // 7. 为 AI & 工具新词测 vs GPTs 7 天同尺度双线对比（缓存 3 天，每轮最多测 16 个）
  const cmpCachePath = dataPath(cfg, ".ai-compare.json");
  const cmpCache = readJson(cmpCachePath, {}) || {};
  const cmpTtlMs = 3 * 86400 * 1000;
  const baseline = String(cfg.trendsCompare || "GPTs").trim();
  const geo = (cfg.games && cfg.games.geos && cfg.games.geos[0]) || cfg.trendsDefaultGeo || "US";
  let cmpDirty = false;
  const todoCmp = [];
  for (const lead of cleanedLeads) {
    const k = String(lead.term || "").toLowerCase().trim();
    if (!k) continue;
    const hit = cmpCache[k];
    if (hit && hit.at && nowMs - new Date(hit.at).getTime() < cmpTtlMs) {
      const col = analyzeCompareCurve(hit, lead);
      hit.collision = col.collision;
      hit.collisionReason = col.reason || "";
      lead.cmp = hit;
    } else if (todoCmp.length < 16) {
      todoCmp.push(lead);
    }
  }
  if (todoCmp.length > 0 && baseline) {
    try {
      const session = await createSession(geo);
      if (session) {
        for (let i = 0; i < todoCmp.length; i += 4) {
          const group = todoCmp.slice(i, i + 4);
          const queries = group.map((x) => buildCompareQuery(x.term, "ai"));
          try {
            const d = await fetchCompareGroup(session, queries.concat(baseline), geo, {
              timeframe: "now 7-d",
              sampleEveryHours: 4,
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

  return {
    ...rawDoc,
    updated: rawDoc.updated || nowIso,
    leads: cleanedLeads,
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
    const enriched = await enrichAiRadarDoc(baseDoc, cfg, { nowIso: baseDoc.updated });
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
}

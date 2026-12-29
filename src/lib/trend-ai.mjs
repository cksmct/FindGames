/**
 * DeepSeek AI 错位建站决策卡模块（Phase 2）
 *
 * 设计原则：
 *   1. 只对已通过初筛的 🟢 绿灯与 🟡 黄灯标的批量调用（省 Token，每批最多 10 个合并 1 次请求）；
 *   2. 30 天持久化 JSON 缓存（data/trend-verify/ai-cache.json），同一词绝不重复花钱；
 *   3. 优先读取 DEEPSEEK_API_KEY，兼容 JUDGE_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY；
 *   4. 无密钥或接口异常时优雅降级为规则卡片，绝不阻塞主流程与网页发布。
 */
import path from "node:path";
import { readJson, writeJson, log, iso, retry } from "./util.mjs";

const PROVIDERS = [
  { name: "deepseek", env: "DEEPSEEK_API_KEY", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { name: "deepseek", env: "JUDGE_API_KEY", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { name: "openai", env: "OPENAI_API_KEY", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { name: "gemini", env: "GEMINI_API_KEY", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.5-flash-lite" },
];

const TRACK_LABELS = {
  frontend_tool: "纯前端免费小工具",
  ai_play_prompt: "AI 玩法/Prompt 模板站",
  model_ecosystem: "新模型/软件衍生站",
  game_tool: "游戏工具/攻略站",
};

const SYSTEM_PROMPT = `你是一位资深出海 SEO 独立开发者与微型工具站产品军师。
你会收到一批刚通过 SERP 竞争度和域名体检的新词候选（含真实前 5 占位域名、专站数、大厂数、UGC 弱竞争位、域名可注状态）。
请为每个词给出**高度可执行、避免和同行撞车**的中文建站决策卡。

要求：
1. track 必须精确归入以下 4 个枚举之一：
   - "frontend_tool"（纯浏览器前端即可实现的免费实用小工具，适合 AdSense 变现，如转换器/生成器/计算器/倒计时/压缩/裁剪/出题器/年度报告解析器）
   - "ai_play_prompt"（AI 图片/视频玩法、特效模板、Prompt 提示词专题站）
   - "model_ecosystem"（具体新模型/新软件的衍生需求，如定价计算、替代品、对比、教程）
   - "game_tool"（游戏工具、兑换码、计算器、攻略站）
2. siteType 只能是："母站子页"、"独立新站"、"暂缓观察"。
   - 严禁与客观档位冲突：凡是「🔵 早期信号（美区未出曲线）」、「🟡 竞争已起/需复核」、或节日/社媒短周期爆梗（活 1~4 周，含已过节日如2026圣诞），**必须选 "母站子页" 或 "暂缓观察"，严禁建议 "独立新站"**！
   - 只有「🟢 强验证」且具 3 个月以上生命周期的非节日词才允许选 "独立新站"。
3. differentiation（错位切入点）：明确说怎么避开原作者或大厂内页；严禁引用“与上一个词合并”等批次顺序语句（每张卡独立阅读）；若 SERP 标注未测通，严禁臆测或评论前5占位网站！
4. mvp：24 小时内能上线的最小可行功能（简明具体，25~60 字；需符合真实技术可行性，不要把视频/3D/AI换脸说成纯前端无API）。
5. seoTitle：30~58 字符的自然英文 SEO Title（含核心词，不堆砌；严禁出现过去年份如 2024/2025；必须 100% 符合 Google AdSense 安全规范，严禁色情/低俗/未成年不当词汇）。
6. seoSlug：干净小写连字符英文 slug（不含域名和前导斜杠）。
7. monetization：简短变现建议（如 "纯前端 AdSense" / "免费模板 + 外部AI工具联盟" / "免费试用2次 + Credits订阅"）。
8. verdict：20~45 字的一针见血结论。

严格只输出 JSON，格式如下（cards 长度必须等于输入词数，normKey 原样照抄）：
{"cards":[{"normKey":"...","track":"frontend_tool","siteType":"母站子页","verdict":"...","differentiation":"...","mvp":"...","seoTitle":"...","seoSlug":"...","monetization":"..."}]}`;

function resolveAiProvider() {
  const customUrl = (process.env.TREND_AI_BASE_URL || "").trim();
  const customModel = (process.env.TREND_AI_MODEL || "").trim();
  for (const p of PROVIDERS) {
    const key = (process.env[p.env] || "").trim();
    if (key) {
      return {
        provider: p.name,
        keyFrom: p.env,
        apiKey: key,
        baseUrl: customUrl || p.baseUrl,
        model: customModel || p.model,
      };
    }
  }
  return null;
}

function parseAiCards(text, validKeys) {
  if (!text) return [];
  let obj = null;
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  for (const cand of [fence?.[1], text]) {
    if (!cand) continue;
    try { obj = JSON.parse(cand.trim()); break; } catch { /* next */ }
    const brace = cand.match(/\{[\s\S]*\}/);
    if (brace) {
      try { obj = JSON.parse(brace[0]); break; } catch { /* next */ }
    }
  }
  if (!obj || !Array.isArray(obj.cards)) return [];
  const allowed = new Set(validKeys);
  const out = [];
  for (const c of obj.cards) {
    const k = String(c?.normKey || "").trim();
    if (!allowed.has(k)) continue;
    const trackId = TRACK_LABELS[c.track] ? c.track : null;
    out.push({
      normKey: k,
      trackId,
      trackLabel: trackId ? TRACK_LABELS[trackId] : null,
      siteType: ["母站子页", "独立新站", "暂缓观察"].includes(c.siteType) ? c.siteType : "母站子页",
      verdict: String(c.verdict || "").slice(0, 120),
      differentiation: String(c.differentiation || "").slice(0, 180),
      mvp: String(c.mvp || "").slice(0, 160),
      seoTitle: String(c.seoTitle || "").slice(0, 80),
      seoSlug: String(c.seoSlug || "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80),
      monetization: String(c.monetization || "").slice(0, 80),
    });
  }
  return out;
}

function buildBatchUserPrompt(records) {
  const todayBJ = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const lines = records.map((r, i) => {
    const it = r.item;
    const s = r.serp;
    const serpInfo = s?.ok
      ? `专站=${s.dedicatedCount} 大厂=${s.giantCount} UGC=${s.weakUgcCount} | 前5=${(s.top5 || []).map((x) => `${x.site}[${x.bucket}]`).join(", ")}`
      : `SERP未测通/疑似搜偏（严禁评论前5网站，仅基于关键词与背景分析）`;
    const domInfo = s?.domain?.tooLongForEmd
      ? "长尾词(不建议买精确域名)"
      : `.com(${s?.domain?.dotComFree === true ? "可注" : s?.domain?.dotComFree === false ? "已注" : "?"}) .ai(${s?.domain?.dotAiFree === true ? "可注" : "已注/未知"})`;
    return [
      `${i + 1}. normKey="${it.normKey}" | keyword="${it.keyword}" | 冒出日=${r.firstSeenDay || it.day}`,
      `   来源=${it.tier} | 背景=${it.summary || "无"}`,
      `   客观档位=${r.eval.objectiveTag || r.eval.badge} | ${serpInfo}`,
      `   域名=${domInfo} | 30d Trends=${r.trends?.ok && r.trends.ratioPeak > 0 ? `均值${r.trends.ratioAvg}x/峰${r.trends.ratioPeak}x GPTs` : "美区未出曲线"}`,
      it.toolIdea ? `   同行参考点子(需错位)=${it.toolIdea.slice(0, 120)}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  });
  return `当前北京时间：${todayBJ}（注意：已过去的节日不要当成萌芽期，严禁在 SEO Title 中写过去年份）。\n请为以下 ${records.length} 个机会词生成独立可读的错位建站决策卡 JSON：\n\n${lines.join("\n\n")}`;
}

/**
 * 为可执行标的（绿灯 + 黄灯）批量补充 DeepSeek 决策卡
 * @param {Array} records
 * @param {object} opts
 * @param {string} opts.outDir data/trend-verify 目录
 * @param {boolean} [opts.force=false]
 */
export async function enrichWithAiDecisions(records, { outDir, force = false } = {}) {
  const cacheFile = path.join(outDir, "ai-cache.json");
  const cache = readJson(cacheFile, { updatedAt: null, entries: {} });
  const entries = cache.entries || {};
  const nowMs = Date.now();
  const ttlMs = 30 * 86400_000;

  const stats = { mode: "off", provider: null, model: null, cached: 0, generated: 0, error: null };
  const actionable = records.filter((r) => r.eval && r.eval.light !== "skip" && r.eval.light !== "red");
  if (!actionable.length) return stats;

  // 先挂载已有缓存
  const needAi = [];
  for (const r of actionable) {
    const k = r.item.normKey;
    const hit = entries[k];
    if (!force && hit && hit.at && nowMs - Date.parse(hit.at) < ttlMs) {
      applyAiCard(r, hit.card);
      stats.cached++;
    } else {
      needAi.push(r);
    }
  }

  const provider = resolveAiProvider();
  if (!provider) {
    stats.mode = "no-key";
    log("dim", `  AI 决策卡未配置密钥（未发现 GEMINI_API_KEY / DEEPSEEK_API_KEY），沿用规则决策卡（已复用缓存 ${stats.cached} 条）`);
    return stats;
  }

  stats.provider = provider.provider;
  stats.model = provider.model;
  stats.mode = "active";

  if (!needAi.length) {
    log("ok", `${provider.provider} 决策卡：全部 ${stats.cached} 条命中缓存（0 Token 消耗）`);
    return stats;
  }

  log("info", `调用 ${provider.provider} (${provider.model}) 生成 ${needAi.length} 条错位建站决策卡（已命中缓存 ${stats.cached} 条）...`);

  const batchSize = 8;
  for (let i = 0; i < needAi.length; i += batchSize) {
    const chunk = needAi.slice(i, i + batchSize);
    const validKeys = chunk.map((r) => r.item.normKey);
    try {
      const content = await retry(
        async () => {
          const resp = await fetch(`${provider.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${provider.apiKey}`,
            },
            body: JSON.stringify({
              model: provider.model,
              temperature: 0.3,
              response_format: { type: "json_object" },
              messages: [
                { role: "system", content: SYSTEM_PROMPT },
                { role: "user", content: buildBatchUserPrompt(chunk) },
              ],
            }),
            signal: AbortSignal.timeout(45000),
          });
          if (!resp.ok) {
            const errBody = (await resp.text()).slice(0, 200);
            throw new Error(`HTTP ${resp.status}: ${errBody}`);
          }
          const data = await resp.json();
          return data?.choices?.[0]?.message?.content || "";
        },
        { retries: 2, base: 3000, label: `AI(${provider.model}) 批次 ${Math.floor(i / batchSize) + 1}` }
      );

      const cards = parseAiCards(content, validKeys);
      const byKey = new Map(cards.map((c) => [c.normKey, c]));
      for (const r of chunk) {
        const card = byKey.get(r.item.normKey);
        if (card) {
          applyAiCard(r, card);
          entries[r.item.normKey] = { at: iso(), model: provider.model, card };
          stats.generated++;
        }
      }
    } catch (e) {
      stats.error = e.message;
      log("warn", `  ${provider.provider} 决策卡本批降级为规则模式：${e.message}`);
    }
  }

  // 清理过期缓存
  for (const [k, v] of Object.entries(entries)) {
    if (v?.at && nowMs - Date.parse(v.at) > 45 * 86400_000) delete entries[k];
  }
  writeJson(cacheFile, { updatedAt: iso(), entries }, true);
  log("ok", `${provider.provider} 决策卡完成：新生成 ${stats.generated} 条 · 复用缓存 ${stats.cached} 条`);
  return stats;
}

export function applyAiCard(record, card) {
  record.ai = card;
  if (card.trackId && card.trackLabel) {
    record.eval.track = { id: card.trackId, label: card.trackLabel };
  }
  // 🛑 站型硬约束：🔴跳过锁定放弃；只有「🟢强验证」且非短周期节日词才允许 AI 建议「独立新站」
  if (record.eval.light === "skip") {
    record.eval.siteStrategy = "放弃 / 仅作观察";
  } else if (card.siteType) {
    const canBeStandalone = record.eval.light === "verified" && !record.eval.shortLived && !record.serp?.domain?.tooLongForEmd;
    if (card.siteType === "独立新站" && !canBeStandalone) {
      record.eval.siteStrategy =
        record.eval.light === "early"
          ? "母站子页（早期信号未出曲线前，先发子页验证再考虑域名）"
          : "母站子页（短周期/竞争已起，靠老域名快速收录）";
    } else {
      record.eval.siteStrategy = card.siteType;
    }
  }
  if (card.differentiation) {
    record.eval.differentiationAngle = card.differentiation;
  }
  if (card.seoSlug) {
    const prefix =
      record.eval.track?.id === "ai_play_prompt"
        ? "/templates/"
        : record.eval.track?.id === "game_tool"
          ? "/games/"
          : "/tools/";
    record.eval.suggestedSlug = `${prefix}${card.seoSlug}`;
  }
}


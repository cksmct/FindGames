/**
 * 🚀「从零起飞」候选审计（2026-09-27）
 *
 * 用户口径（2026-09-27）：「我最喜欢的一类词是 —— 它原来没流量，但最近几天和 GPTs 比起来有流量；
 *   这类词大概率意味着机会，比其他任何信号都准」。四个定稿回答：
 *   ① 时间锚：30 天前 20 天 ≈ 0（更长窗口）
 *   ② 尺子：还是要和 GPTs 比 —— 比值是 0 就不算信号，至少要几分之一
 *   ③ 分数：高分 + 专属筛选（两者都要）
 *   ④ 硬否决：只有上线 ≤90 天的名字才算
 *
 * 本工具**只出名单、不改任何数据**（先让你核对判据，再落库/上分）。
 *
 * 判据（逐条可解释，全部打印）：
 *   ① 曲线前段 ≈ 0（默认前 1/2；7 天窗 ≈ 3.5 天）—— 现在还没有 30 天曲线，故用 ⑤ 近似前 20 天
 *   ② 最近 1/8 有量（末段 > 0）
 *   ③ 仍在上行（末段 > 前 1/8）或 未回落（末段 ≥ 峰值 × 0.6）
 *   ④ 上线 ≤ --days 天（默认 90；缺上线日的条目单列，不混进名单）
 *   ⑤ 首见 ≤ --seen 天（默认 30）—— 近似「30 天前那 20 天里没有量」（我们最早见到它就是最近）
 *
 * ⚠️ 缺口（如实标出，不假装）：
 *   · 曲线只有 7 天窗 → 「前 20 天≈0」只能近似；把窗口改成 30 天是计划第 0 步
 *   · 「≥ 0.1×GPTs」需要**绝对量桶**：只有进过 Trends 上升榜的词才有（我们把 vol 记在 scoreParts.vol）。
 *     本工具会把有桶值的比例打出来，没值的标「—」（不编数字）
 *
 * 用法：
 *   node src/audit-zero-rise.mjs                      # 本地 data/games.json
 *   node src/audit-zero-rise.mjs --from-ref origin/radar-data --top 40
 *   node src/audit-zero-rise.mjs --days 60 --seen 21  # 调门槛
 */
import fs from "node:fs";
import { execFileSync } from "node:child_process";

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.indexOf("--") !== 0) continue;
  const k = a.slice(2);
  const v = process.argv[i + 1];
  if (v == null) { args[k] = true; continue; }
  if (v.indexOf("--") === 0) { args[k] = true; continue; }
  args[k] = v;
  i++;
}
const topN = Number(args.top == null ? 30 : args.top);
const maxAgeDays = Number(args.days == null ? 90 : args.days);
const maxSeenDays = Number(args.seen == null ? 30 : args.seen);
/** GPTs 的绝对量桶（我们池里 `gpt` = 10,000/天）—— 阈值用它当分母，页面上就能显示「≈0.1×GPTs」这种可核对的说法 */
const GPTS_BUCKET = 10000;

function loadDoc() {
  if (args["from-ref"]) {
    const ref = String(args["from-ref"]);
    return JSON.parse(execFileSync("git", ["show", ref + ":data/games.json"], { maxBuffer: 1e9 }).toString("utf8"));
  }
  return JSON.parse(fs.readFileSync("data/games.json", "utf8"));
}

const doc = loadDoc();
const now = Date.parse(doc.updated);
const items = Array.isArray(doc.items) ? doc.items : [];
const avg = (a) => a.reduce((p, q) => p + q, 0) / a.length;

/** 上线天数：只认**官方上线日**（Roblox/Steam 的 stats.created、itch/iOS 的 srcCreated）；拿不到就 null */
function ageDaysOf(x) {
  const st = x.stats;
  let when = null;
  if (st != null) when = st.created;
  if (!when) when = x.srcCreated;
  if (!when) return null;
  const t = Date.parse(when);
  if (!isFinite(t)) return null;
  return (now - t) / 86400000;
}
const rows = [];
const skip = {};
const bump = (k) => { skip[k] = (skip[k] == null ? 0 : skip[k]) + 1; };

for (const x of items) {
  const raw = x.series == null ? [] : x.series;
  const v = raw.map(Number).filter((n) => isFinite(n));
  if (v.length < 8) { bump("无曲线（<8 点）"); continue; }
  const q8 = Math.max(1, Math.floor(v.length / 8));
  const front = avg(v.slice(0, Math.floor(v.length / 2)));
  const tail = avg(v.slice(-q8));
  const prev = avg(v.slice(-2 * q8, -q8));
  const peak = Math.max.apply(null, v);
  const age = ageDaysOf(x);
  const seen = x.firstSeenAt ? (now - Date.parse(x.firstSeenAt)) / 86400000 : null;

  if (!(front <= 0.5)) { bump("前段本来就有量（不是从零起）"); continue; }
  if (!(tail > 0)) { bump("最近没有量（没起飞）"); continue; }
  if (age == null) { bump("⚠️ 拿不到上线日（保守排除，单列）"); continue; }
  if (age > maxAgeDays) { bump("上线 >" + maxAgeDays + " 天（硬否决：多为折扣/新闻尖峰）"); continue; }
  const rising = tail > prev;
  if (!rising) { if (!(tail >= peak * 0.6)) { bump("已回落（末段 < 峰值 60%）"); continue; } }
  if (seen != null) { if (seen > maxSeenDays) { bump("我们 >" + maxSeenDays + " 天前就见过它（不是新冒头）"); continue; } }
  // 🆕 2026-09-27 形态过滤：曲线里非零点太少 = 稀疏单点尖峰（Trends 对长尾词的取整产物），**不是起飞**。
  //   实测：不加这条时 36 条命中**全部**同形（末20/峰100）、且 0 条有绝对量级 → 直接当信号会污染榜首。
  const nonzero = v.filter((n) => n > 0).length;
  const tailNz = v.slice(-q8).filter((n) => n > 0).length;
  if (nonzero < 3) { bump("稀疏单点尖峰（非零点 <3，不算起飞）"); continue; }
  if (tailNz < 2) { bump("末段只有 1 个非零点（孤点，不算起飞）"); continue; }

  const p = x.scoreParts;
  const vol = p == null ? null : p.vol;
  rows.push({
    name: x.name, src: x.src == null ? "热搜" : x.src,
    tail: Math.round(tail), prev: Math.round(prev), peak: peak, front: Math.round(front * 10) / 10,
    age: Math.round(age), seen: seen == null ? null : Math.round(seen),
    rising: rising, score: x.score,
    vol: vol, volVsGpts: vol == null ? null : Math.round((vol / GPTS_BUCKET) * 1000) / 1000,
    official: p == null ? null : p.official,
    reason: String(x.reason == null ? "" : x.reason).slice(0, 28),
  });
}

rows.sort((a, b) => b.tail - a.tail);
const withVol = rows.filter((r) => r.vol > 0).length;
const withOff = rows.filter((r) => r.official != null).length;

console.log("");
console.log("🚀「从零起飞」候选名单（数据 " + doc.updated + " · 全库 " + items.length + " 条）");
console.log("判据：曲线前 1/2≈0 · 最近 1/8 有量 · 仍在上行或未回落(≥峰值60%) · 上线 ≤" + maxAgeDays + " 天 · 首见 ≤" + maxSeenDays + " 天");
console.log("命中 " + rows.length + " 条 · 其中有 Trends 绝对量桶 " + withVol + " 条 · 有官方量级 " + withOff + " 条");
console.log("🛑 按你的判据（「和 GPTs 比是 0 就不算信号」）：只有**有绝对量桶**的那 " + withVol + " 条是可判定的；其余是「我们没有尺子量到」，不是「量为 0」。");
console.log("");
const pad = (s, n) => String(s).padStart(n);
for (const r of rows.slice(0, topN)) {
  const ratio = (r.vol == null ? "—" : (r.vol > 0 ? r.volVsGpts + "×GPTs" : "桶未测到"));
  console.log("  末" + pad(r.tail, 3) + "/峰" + pad(r.peak, 3) + " · 上线" + pad(r.age, 4) + "天 · 首见" + pad(r.seen == null ? "—" : r.seen + "天", 6) +
    " · 量级 " + pad(ratio, 10) + " · score " + pad(r.score, 2) + "  " + r.name.slice(0, 40) + "  [" + r.src + "] " + r.reason + (r.rising ? " · 仍在爬" : ""));
}
if (rows.length > topN) console.log("  …还有 " + (rows.length - topN) + " 条（--top 调整）");
console.log("");
console.log("被排除的原因（逐条计数，全库）：");
const ent = Object.keys(skip).map((k) => [k, skip[k]]).sort((a, b) => b[1] - a[1]);
for (const e of ent) console.log("   " + String(e[1]).padStart(5) + "  " + e[0]);
console.log("");
console.log("🛑 两个缺口（计划里已列）：① 曲线只有 7 天窗 → 「前 20 天≈0」用「首见 ≤" + maxSeenDays + " 天」近似；");
console.log("   ② 「≥ 0.1×GPTs」需要绝对量桶 —— 只有进过 Trends 上升榜的词才有（本名单 " + withVol + "/" + rows.length + " 条有），其余标「—」不编数字。");
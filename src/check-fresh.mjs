/**
 * 产物新鲜度断言（2026-09-28 新增）。
 *
 * 🛑 为什么需要它：`radar.yml` 的「采集」步骤是 `continue-on-error: true`（尽力而为、不阻塞发布），
 *   于是 **2026-09-27 20:59 → 09-28 01:13 的 12 小时里雷达一直是空转**：
 *   `collect.mjs` 在第 684 行抛 `ReferenceError`（TDZ），工作流却每轮都是绿的 ✗，
 *   只有产物不更新 —— 最后是用户从页面上的「雷达 12 小时前」发现的。
 *   这道断言把「产物有没有更新」变成**红叉**：放在发布**之后** + `if: always()`，
 *   所以它既不会挡住发布，又能在 Actions 里显性报错（定时工作流失败 GitHub 会发邮件）。
 *
 * 上限取 3 小时：cron 是每小时 :23（且刻意避开整点以免被 GitHub 延迟），3h = 容 2 次延迟。
 */
import fs from "node:fs";
const LIMIT_H = Number(process.env.FRESH_LIMIT_H || 3);
const now = Date.now();
const want = [
  ["data/games.json", "雷达（新游戏雷达）", true],
  ["data/watchlist.json", "潜伏列表", true],
  ["data/trends.json", "热词", false],
];
let bad = 0;
for (const [f, label, hard] of want) {
  if (!fs.existsSync(f)) { console.log((hard ? "::error::" : "::warning::") + label + " 产物缺失：" + f); if (hard) bad++; continue; }
  let j = null;
  try { j = JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { console.log("::error::" + label + " 读不出来：" + e.message); if (hard) bad++; continue; }
  const t = j.updated == null ? null : new Date(j.updated);
  if (t == null || isNaN(t.getTime())) { console.log("::warning::" + label + " 没有 updated 字段（无法判断新鲜度）"); continue; }
  const h = (now - t.getTime()) / 3600000;
  const line = label + "：" + h.toFixed(1) + " 小时前（" + j.updated + "）";
  if (h > LIMIT_H) { console.log((hard ? "::error::" : "::warning::") + line + " → 超过 " + LIMIT_H + "h 上限，采集很可能静默失败"); if (hard) bad++; }
  else console.log("✓ " + line);
}
console.log(bad ? ("❌ 新鲜度断言失败 " + bad + " 项（采集可能静默失败，请看上面 ::error::）") : "✅ 新鲜度断言通过");
process.exit(bad ? 1 : 0);

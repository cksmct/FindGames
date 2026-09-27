import fs from "node:fs";
const CR = String.fromCharCode(13), L10 = String.fromCharCode(10), Q = String.fromCharCode(34);
const f = "src/lib/interest.mjs";
const raw = fs.readFileSync(f, "utf8");
const crlf = raw.includes(CR);
const lines = raw.split(CR + L10).join(L10).split(L10);
const i0 = lines.findIndex((l) => l.indexOf("const todo = [];") >= 0);
if (i0 < 0) throw new Error("找不到 todo 行");
console.log("资格判定块从第 " + (i0 + 1) + " 行开始：");
let touched = 0;
for (let k = i0 + 1; k < Math.min(i0 + 34, lines.length); k++) {
  const l = lines[k];
  if (l.indexOf("scoreParts") >= 0) continue;
  if (l.indexOf(".vol") < 0) continue;
  console.log("   原: " + l.trim());
  const neu = l.replace(/\b([A-Za-z_$][A-Za-z0-9_$]*)\.vol\b/g, "volOf($1)");
  lines[k] = neu;
  console.log("   改: " + neu.trim());
  touched++;
}
if (!touched) throw new Error("资格块里没找到 .vol —— 假设不成立，停下不改");
const j = lines.findIndex((l) => l.indexOf("export async function enrichCompare") >= 0);
if (j < 0) throw new Error("找不到 enrichCompare");
lines.splice(j, 0,
  "/**",
  " * 🆕 2026-09-27 条目的量级取值：**新版条目把量级存在 `scoreParts.vol`**（顶层没有 vol 字段），",
  " *   而资格判定原来只读 `item.vol` → 线上 36 条有量级的条目**全部被判成「无量」**，共测因此从不启动",
  " *   （实测：线上只有 1 条历史遗留的 `cmp`、其余 0 条；本地 eligible 恒为 0）。",
  " *   这里两处都看 —— 这是「共测一直没结果」最可能的根因（先修它，再验证）。",
  " */",
  "function volOf(it) {",
  "  if (it == null) return 0;",
  "  if (it.scoreParts != null) { if (it.scoreParts.vol != null) return it.scoreParts.vol; }",
  "  return it.vol == null ? 0 : it.vol;",
  "}",
  "");
fs.writeFileSync(f, crlf ? lines.join(CR + L10) : lines.join(L10));
console.log("patched " + f + "（替换 " + touched + " 处 + 注入 volOf）");
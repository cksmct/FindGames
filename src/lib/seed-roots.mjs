/**
 * 全品类 11 大赛道 · 220+ 高商业意图功能词根矩阵（可随时自由增删）
 * 用于驱动 Google Autocomplete 下拉裂变与非 AI 常规工具 / AI / 游戏工具长尾发现。
 */
export const SEED_CATEGORIES = {
  finance: {
    track: "calc",
    label: "💰 金融/税率/电商佣金/薪资",
    roots: [
      "fee calculator", "profit calculator", "margin calculator", "tax calculator",
      "paycheck calculator", "salary calculator", "overtime calculator", "hourly to salary",
      "mortgage calculator", "loan payoff calculator", "compound interest calculator", "retirement calculator",
      "roi calculator", "vat calculator", "sales tax calculator", "shipping cost calculator",
      "currency converter", "crypto tax calculator", "dividend calculator", "inflation calculator",
      "tip calculator", "rent affordability calculator", "car payment calculator", "apr calculator",
    ],
  },
  home_diy: {
    track: "calc",
    label: "🏠 装修/建筑/DIY/园艺/家居",
    roots: [
      "concrete calculator", "paint calculator", "flooring calculator", "tile calculator",
      "mulch calculator", "gravel calculator", "soil calculator", "fence calculator",
      "deck calculator", "roofing calculator", "drywall calculator", "wallpaper calculator",
      "btu calculator", "square footage calculator", "board foot calculator", "stair calculator",
      "curtain size calculator", "rug size calculator", "ac size calculator", "solar panel calculator",
      "electricity cost calculator",
    ],
  },
  health_pet: {
    track: "calc",
    label: "💪 健康/健身/育儿/宠物",
    roots: [
      "calorie calculator", "macro calculator", "tdee calculator", "bmi calculator",
      "body fat calculator", "protein calculator", "water intake calculator", "sleep calculator",
      "due date calculator", "ovulation calculator", "pace calculator", "one rep max calculator",
      "bac calculator", "dog age calculator", "dog food calculator", "cat age calculator",
      "aquarium volume calculator", "caffeine calculator", "ideal weight calculator",
    ],
  },
  file_media: {
    track: "calc",
    label: "📄 文件/图片/PDF/音视频处理",
    roots: [
      "to jpg converter", "to png converter", "to webp converter", "to pdf converter",
      "pdf to", "to mp3 converter", "to mp4 converter", "to gif converter",
      "to svg converter", "compress image to", "resize image for", "crop image to",
      "merge pdf", "split pdf", "image color picker", "background remover",
      "watermark remover", "video compressor", "audio trimmer", "passport photo maker",
      "favicon generator", "ico converter",
    ],
  },
  dev_text: {
    track: "calc",
    label: "💻 开发者/数据/文本/编码",
    roots: [
      "json to", "csv to", "xml to", "yaml to", "sql formatter", "regex tester",
      "cron generator", "base64 decode", "jwt decoder", "hash generator", "uuid generator",
      "password generator", "qr code generator", "barcode generator", "diff checker",
      "word counter", "character counter", "case converter", "lorem ipsum generator",
      "markdown to", "color converter", "hex to", "px to rem", "aspect ratio calculator",
      "chmod calculator", "subnet calculator", "timestamp converter",
    ],
  },
  edu_math: {
    track: "calc",
    label: "📚 学习/考试/数学/科学",
    roots: [
      "gpa calculator", "grade calculator", "final grade calculator", "citation generator",
      "apa citation", "mla citation", "percentage calculator", "fraction calculator",
      "standard deviation calculator", "slope calculator", "matrix calculator", "integral calculator",
      "derivative calculator", "molarity calculator", "unit converter", "scientific notation converter",
      "roman numeral converter", "binary converter", "reading time calculator",
    ],
  },
  life_travel: {
    track: "calc",
    label: "🍳 烹饪/旅行/汽车/日期换算",
    roots: [
      "air fryer converter", "baking converter", "cups to grams", "recipe converter",
      "cooking time calculator", "gas mileage calculator", "fuel cost calculator", "road trip cost calculator",
      "ev charging calculator", "tire size calculator", "luggage size checker", "time zone converter",
      "time duration calculator", "age calculator", "days between dates", "days until",
      "countdown to", "business days calculator", "ring size converter", "shoe size converter",
      "clothing size converter",
    ],
  },
  creator_seo: {
    track: "calc",
    label: "📱 社媒/创作者/营销/命名",
    roots: [
      "tiktok safe zone", "youtube thumbnail", "youtube money calculator", "tiktok money calculator",
      "engagement rate calculator", "hashtag generator", "username generator", "business name generator",
      "brand name generator", "bio generator", "font generator", "fancy text generator",
      "ascii art generator", "meme generator", "signature generator", "invoice generator",
      "receipt generator", "resume builder", "utm builder", "meta tag generator",
      "robots txt generator", "schema generator",
    ],
  },
  interactive_test: {
    track: "calc",
    label: "🎲 硬件检测/互动测试/抽签计时",
    roots: [
      "wheel spinner", "random name picker", "random number generator", "team generator",
      "bracket generator", "bingo card generator", "crossword maker", "word search maker",
      "flashcard maker", "quiz maker", "personality test", "typing test",
      "reaction time test", "cps test", "mic test", "webcam test",
      "dead pixel test", "keyboard test", "controller test", "bpm tapper",
      "metronome online", "pomodoro timer", "stopwatch online",
    ],
  },
  ai_tools: {
    track: "ai",
    label: "🤖 AI 垂直实用工具",
    roots: [
      "ai generator", "ai remover", "ai enhancer", "ai upscaler",
      "ai translator", "ai summarizer", "ai transcriber", "ai detector",
      "ai humanizer", "ai voice generator", "ai video generator", "ai logo generator",
      "ai headshot generator", "ai interior design", "ai tattoo generator", "ai floor plan",
      "ai diagram generator", "ai presentation maker", "ai music generator", "ai sound effect generator",
    ],
  },
  game_tools: {
    track: "guide",
    label: "🎮 游戏工具/数值计算/攻略",
    roots: [
      "sensitivity converter", "edpi calculator", "dps calculator", "damage calculator",
      "build planner", "tier list maker", "interactive map", "roblox codes",
      "unblocked games", "browser games", "2 player games", "idle games online",
      "clicker games online", "wordle solver", "anagram solver", "scrabble word finder",
      "chess opening explorer", "minecraft seed map", "minecraft crafting calculator",
    ],
  },
};

/** 动态目标年份（11~12 月自动切到下一年，避免挖出即将过期的旧年份词） */
const _now = new Date();
export const TARGET_YEAR = _now.getMonth() >= 10 ? _now.getFullYear() + 1 : _now.getFullYear();

/** 动态新词裂变种子（专门挖当前/下一年刚冒出的长尾新需求） */
export const DYNAMIC_FISSION_SEEDS = [
  { q: "fee calculator ", track: "calc", cat: "电商/平台费率裂变" },
  { q: "profit calculator ", track: "calc", cat: "电商/平台利润裂变" },
  { q: `tax calculator ${TARGET_YEAR} `, track: "calc", cat: `${TARGET_YEAR}税率新规裂变` },
  { q: `calculator ${TARGET_YEAR} `, track: "calc", cat: `${TARGET_YEAR}新计算器裂变` },
  { q: "converter for ", track: "calc", cat: "场景转换器裂变" },
  { q: "checker for ", track: "calc", cat: "场景检测器裂变" },
  { q: "size calculator ", track: "calc", cat: "尺寸估算裂变" },
  { q: "cost calculator ", track: "calc", cat: "成本估算裂变" },
  { q: "estimator ", track: "calc", cat: "估算工具裂变" },
  { q: `countdown ${TARGET_YEAR} `, track: "calc", cat: `${TARGET_YEAR}倒计时裂变` },
  { q: "ai generator for ", track: "ai", cat: "AI细分场景裂变" },
  { q: `unblocked games ${TARGET_YEAR} `, track: "minigame", cat: `${TARGET_YEAR}小游戏裂变` },
  { q: `roblox codes ${TARGET_YEAR} `, track: "guide", cat: `${TARGET_YEAR} Roblox新游裂变` },
];

/** 展平全部 220+ 词根列表 */
export function getAllSeedEntries() {
  const out = [];
  for (const [catKey, info] of Object.entries(SEED_CATEGORIES)) {
    for (const root of info.roots) {
      out.push({ q: root + " ", root, track: info.track, cat: info.label, catKey, isFission: false });
    }
  }
  for (const d of DYNAMIC_FISSION_SEEDS) {
    out.push({ q: d.q, root: d.q.trim(), track: d.track, cat: d.cat, catKey: "fission", isFission: true });
  }
  return out;
}

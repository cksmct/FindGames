/**
 * 加工层：噪音标注、新游戏识别、可解释打分
 *
 * 说明：原站(FindNews)的 noise/游戏识别/score 具体规则无法从产物反推（只有结果没有规则），
 * 这里是我们自建的一套白盒规则，全部可读可改。
 */

// 官方分类 ID
export const CAT = {
  AUTOS: 1, BEAUTY: 2, BIZ: 3, ENT: 4, FOOD: 5, GAMES: 6, HEALTH: 7, HOBBIES: 8,
  JOBS: 9, LAW: 10, OTHER: 11, PETS: 13, POLITICS: 14, SCIENCE: 15, SHOPPING: 16,
  SPORTS: 17, TECH: 18, TRAVEL: 19, CLIMATE: 20,
};

// ── 噪音规则：给出"为什么这条对做站点的人没用"的短标签 ──
const ADULT = /\b(porn|xxx|sex|nude|escort|onlyfans|xnxx|xvideos)\b/i;
const WEATHER_WORDS = /(?:\b(?:weather|rain|storm|typhoon|hurricane|monsoon|temperature|forecast|snow|flood|cyclone|heatwave|earthquake|tsunami|wildfire|volcano|tornado|outbreak|e coli|bom melbourne|tiempo de|alerta extremo|tempestade|pron[oó]stico|m[eé]t[eé]o|wetter)\b|天気|날씨)/i;
const RE_ONE_TOKEN = /^[\p{L}\p{N}][\p{L}\p{N}'-]*$/u;

const NOISE_RULES = [
  { label: "敏感", test: (q) => ADULT.test(q) },
  { label: "天气", test: (q, cats) => cats.includes(CAT.CLIMATE) || WEATHER_WORDS.test(q) },
  { label: "体育", test: (q, cats) => (cats.length > 0 && cats.every((c) => c === CAT.SPORTS)) || (cats.includes(CAT.SPORTS) && /\b(vs\.?|x|score|match|highlights|lineup|standings|live)\b/i.test(q)) || /\b[a-z\u00c0-\u024f]{3,}\s+(?:vs\.?|x)\s+[a-z\u00c0-\u024f]{3,}\b/i.test(q) },
  { label: "金融/日常", test: (q) => /\b(gold rate|silver rate|petrol price|diesel price|share price|stock price|ipo stocks?|lottery result|powerball|mega millions)\b/i.test(q) },
  { label: "政治", test: (q, cats) => cats.includes(CAT.POLITICS) },
  { label: "纯人名词", test: (q, cats) => {
      const words = q.trim().split(/\s+/);
      return cats.includes(CAT.ENT) && words.length <= 3 && words.every((w) => /^[A-Z]/.test(w));
    } },
  { label: "单字泛词", test: (q) => {
      const words = q.trim().split(/\s+/);
      return words.length === 1 && RE_ONE_TOKEN.test(q) && q.length <= 8 && q === q.toLowerCase();
    } },
];

/** 返回噪音标签，空字符串表示非噪音 */
export function noiseLabel(q, cats = []) {
  for (const r of NOISE_RULES) {
    try {
      if (r.test(q, cats)) return r.label;
    } catch {
      /* 单条规则异常不影响整体 */
    }
  }
  return "";
}

// ── 新游戏识别 ──
const GAME_PLATFORMS =
  /\b(roblox|minecraft|fortnite|steam|xbox|playstation|ps5|nintendo|switch|epic games|gta|grand theft auto|valorant|genshin|honkai|wuthering|zelda|pokemon|pokémon|among us|stardew|terraria|dota|league of legends|overwatch|apex|call of duty|pubg|free fire|mobile legends|clash|brawl stars|genshin impact)\b/i;
// 🛑 曾经把这个词表里的 \bgame\b 当成"游戏意图"证据，是严重设计错误：
//    英文里 "<队名> game"（chivas game / padres game / yankees game）语义恰恰是**比赛**，与游戏相反。
//    实测仅这一个词就让 4 条体育赛事通过。赛事语义改由 FIXTURE_FORM 单独处理。
const GAME_SIGNALS =
  /\b(gameplay|release date|early access|playtest|beta|demo|trailer|update|patch|codes|tier list|roblox|wiki|steam deck|playstation|xbox|switch 2|mobile)\b/i;
// 明确不是游戏的常见实体（避免把体育/影视续作/博彩当游戏）
const NOT_GAME =
  /\b(vs|nfl|nba|mlb|nhl|ufc|f1|premier league|netflix|hulu|disney\+|episode|season \d|box office|election|senate|congress|movie|film|pel[ií]cula|cinema)\b/i;
// Google 把"彩票/博彩"归到 Games 分类，必须显式剔除
// 注意：非 ASCII 词（xổ số 等）不能用 \b 包裹 —— JS 的 \b 只认 \w，越南语字母不算词字符，加了 \b 会永不匹配
const GAMBLING =
  /\b(lottery|lotteries|lotto\w*|sambad|kerala|jackpot|casino|betting|bet|slots?|poker|rummy|dear lottery|sikkim|nagaland|powerball|mega millions|tambola|matka|satta|win5|result[s]? (?:today|yesterday))\b/i;
// 博彩品牌 / 比分站：它们的分类**含 Games(6)**，所以"纯体育=噪音"的规则拦不住，必须单独列。
// 实测漏网：betmgm[17,6]、draftkings sportsbook[6,17]、livescore[6,17]
const BETTING_BRAND =
  /\b(draftkings|fanduel|betmgm|bet365|william ?hill|pokerstars|bovada|caesars|pointsbet|betano|betway|1xbet|melbet|pin-?up|betfair|livescore|flashscore|sofascore)\b/i;
// 体育媒体 / 联赛组织 —— 不是"新游戏作品"（实测漏网：cpbl[6,17,18]）
const SPORTS_MEDIA =
  /\b(espn|ncaa|cpbl|npb|kbo|premier league|la ?liga|serie a|bundesliga|eredivisie|mls|uefa|fifa ranking|europa conference league|championship table|star sports|nbc sports|sky sports|tennis scores|lol worlds|worlds 20\d\d|\w+ fc|(?:india|pakistan|bangladesh|australia|england|new zealand|sri lanka|south africa)\s+a)\b/i;
// 技术组件 / 评测媒体 —— 不是作品本体（实测漏网：denuvo[6]、gamestar[6]）
// tcg/trading card 是实体集换卡（"pokemon cards" 类的热搜是买卡不是玩游戏）
const NOT_A_WORK = /\b(denuvo|gamestar|ign|gamespot|polygon|kotaku|eurogamer|game informer|newsround|teesside live|warhammer community|secret lair|mtg booster|unreal engine|unity engine|dlss|fsr|ray ?tracing|tcg|trading card|cyberattack)\b/i;
// 🆕 2026-09-27 扩闸（**实测清单**，来自「从零起飞」候选复盘）：这些词当时都进了 games.json，
//   而且会被 +30 顶到榜首 —— 都是同一类漏网的补充，不是拍脑袋加词：
//   `euromillions`（彩票品牌，原 GAMBLING 没收录）· `sportsbet`（连写，`\bbet\b` 匹配不到）
//   · `fan duel`（品牌带空格，原 BETTING_BRAND 只写了 `fanduel`）· `set for life results`（开奖结果，
//   原规则要求 `results today|yesterday`）· `new york times` / `paint news`（媒体）
//   · `wordle hints` / `patch notes` / `promotion`（游戏**附属内容**，不是作品本体）。
//   🛑 存量由既有「存量重筛」在本轮清掉（同一份 gameCandidate 判定，不用另写迁移）。
const GAMBLING_EXTRA =
  /\b(euromillions|euro ?millions|set for life|national lottery|thunderball|scratch ?cards?|sportsbet|fan ?duel|bet ?mgm|draft ?kings|paddy ?power|casino ?bonus|free ?spins?|slot ?machines?|\w*lottery\w*|\w*lotto\w*|the lott|pick [34]|millionaire|unclaimed ticket|prizepicks|ladbrokes|dear result|mcdonalds monopoly|live ?scores?|itv win win)\b/i;
const MEDIA_OUTLET =
  /\b(new ?york ?times|nytimes|washington ?post|the ?guardian|bbc|cnn|reuters|bloomberg|forbes|headlines?)\b/i;
// 实测漏网 `paint news` / `nintendo switch news`：**「<词> news」这种新闻短语**一律不算游戏名
// （用 \\w+ + news 的形态匹配；不动 `News Tower` 这类词首 News 的真游戏名）
const NEWS_PHRASE = /\b\w+ news\b/i;
const ATTACHED_CONTENT =
  /\b(hints?|answers?|patch ?notes|update ?notes|promo ?codes?|promotion|discount|coupon|deals?|black ?friday|cyber ?monday|walkthrough|countdown|release ?time|tier ?lists?)\b/i;

const GAMBLING_I18N =
  /(xổ số|kết quả xổ|xs\s*(mb|mn|mt)|ngày \d{1,2} tháng|หวย|ロト|当選番号|toto|loto|sorteio|lotofácil|lotomania|quina|primitiva|sorteo|loter[ií]a|mega ?sena|loteria|caixa|timemania|melate|quiniela|bol[ãa]o|大樂透|威力彩|今彩|六合彩|双色球|大乐透|福利彩票|ロト7|로또|복권|福彩|體彩|당첨|\b539\b)/i;
// 赛事查询不是游戏作品："celtic game today" 是赛程，不是游戏名
// （只覆盖 "<赛事> + 时间词"；裸的 "<队名> game" 由 FIXTURE_FORM 覆盖）
const FIXTURE = /\b(game|match|fixture|kickoff)s? (today|tonight|live|score|result|on tv|time|channel)\b/i;
// 赛事 / 盘口词形。**必须与 Sports 分类(17)同时出现**才判定为赛事 ——
// 因为单个 "game" 太泛。这是修 chivas game 类误判的主力：
// Google 把球赛标为 [17]，但把博彩站标成 [6,17]（同时含 Games 分类），
// 所以"纯体育就判噪音"的规则拦不住博彩站，必须在这里拦。
const FIXTURE_FORM =
  /\b(game|games|match|fixture|kickoff|vs|versus|x|odds|sportsbook|standings|scoreboard|result|results|highlights|lineup|lineups|live stream|injur(?:y|ies)|transfer|transfers|squad|halftime|full ?time|recap|preview)\b/i;
// 订阅服务 / 云游戏平台 —— 是服务，不是"新游戏作品"。
// 实测 "xbox game pass" 会被收录，且它的分类是 [18,6]（不含 17），躲过了赛事规则。
const SERVICE_ONLY =
  /\b(xbox game ?pass|game ?pass|ps ?plus|playstation plus|nintendo switch online|switch online|ea play|geforce now|stadia|amazon luna|xbox cloud gaming|playstation store|game stores|xbox disc to digital)\b/i;
// 赛马 / 赛事（Google 有时归到 Games 分类）
const HORSE_RACING = /\b(horse racing|racing disqualification|grand national|kentucky derby|derby day|breeders'? cup|melbourne cup|cox plate|geelong cup|caulfield cup|flemington|randwick|ascot races|racing post|race card|chess olympiad|olympiad 20\d\d)\b/i;
// 主机/外设本身不是"新游戏"
const HARDWARE_ONLY =
  /^((sony )?playstation( ?[3-6])?( pro)?|(sony )?ps ?[3-6]( pro)?|xbox( series( [xs])?| nano)?|nintendo( switch( ?2)?)?|switch ?2|steam deck|graphics card|gpu|anbernic\b.*)$/i;


// 应用商店/发行平台本身不是游戏（Google 把它们归进 Games 分类，实测 "google play" 会被误收）
const STORE_ONLY =
  /^(google play( ?store)?|play store|app ?store|microsoft store|steam( store)?|epic games( store)?|nintendo e?shop|itch\.io)$/i;
// ── 人名检测（零依赖，无需任何 API key）─────────────────────────
// 为什么需要：人名与真游戏【词形完全同形】，正则区分不了 ——
//   Leslie Benzies / Don Lee / Mia Ristic / Bruce Straley / Bill Skarsgård / Diogo Morgado
//   Poly Loot     / Blox Fruits / Rat Lab / Slayers 2 / Infant God / Sword Warriors
// 词典能让"首词是不是常见教名"成为区分信号，覆盖实测 24% 的人名噪音，且不联网、不花钱。
//
// 边界（诚实交代）：
//  · 覆盖不了非西方人名，也不如 LLM —— 它只是"没有 key 时也能用"的兜底，不是等价替代
//  · 只在"仅靠 Google 分类这一条证据"时才启用（见 gameCandidate 里的调用），
//    有平台词/意图词（weight≥3）的候选实测几乎全是真游戏，不能误伤
const GIVEN_NAMES = new Set(
  (
    // 英语
    "aaron adam adrian alan albert alex alexander alfred alice alicia allen alvin amanda amber amy andrea andrew angela angelo anita ann anna anne anthony antonio april arnold arthur ashley aubrey audrey barbara barry benjamin bernard bernie beth betty beverly bill billy blake bob bobby bonnie brad bradley brandon brenda brent brett brian bruce bryan caleb calvin cameron carl carla carlos carmen carol caroline carrie catherine cathy chad charles charlie charlotte chase chelsea cheryl chris christian christina christine christopher cindy claire clara clarence claude clifford clint clyde cody colin connie connor conrad corey courtney craig crystal curtis cynthia daisy dale dallas dana dan dana daniel danielle danny darlene darrell darren daryl dave david dawn dean deborah debra denise dennis derek derrick desmond diana diane diego dolores dominic don donald donna dora doris dorothy douglas duncan dustin dwayne dwight dylan earl ed eddie edgar edith edward edwin eileen elaine eleanor elena elias elizabeth ella ellen elmer eloise elsa elsie emily emma eric erica erik erin ernest esther eugene eva evan evelyn everett felix fernando flora florence floyd frances francis francisco frank franklin fred freda frederick gabriel gail gary gene george gerald geraldine gilbert gina giovanni gladys glen glenn gloria gordon grace graham grant greg gregory gwendolyn hank hannah hans harold harriet harry harvey hazel heather hector helen henry herbert herman hilda holly homer hope howard hugh hugo ian irene iris irma isaac isabel ivan jack jackie jacob jacqueline jaime jake james jamie jan jane janet janice jared jason javier jay jean jeff jeffrey jenny jenna jennifer jeremy jerome jerry jesse jessica jesus jill jim jimmy joan joanna joanne joe joel joey johanna john johnny jon jonathan jordan jorge jose josef joseph josephine josh joshua joy joyce juan judith judy julia julian julie julio june justin kara karen kate katherine kathleen kathy katie keith kelly ken kenneth kent kerry kevin kim kimberly kirk kristen kristin kurt kyle lance larry laura lauren laurie lawrence lee leo leon leonard leroy leslie lester lewis liam lila lillian lily linda lisa lloyd lois lori lorraine louis louise lucas lucia lucille lucy luis luke luther lydia lynn mabel mabel madeline mae maggie malcolm manuel marc marcia marco marcus margaret maria marian marie marilyn marion mark marlene marsha marshall martha martin marvin mary mason matt matthew maureen maurice max maxine may mei mel melanie melissa melody melvin mercedes meredith mia michael michele michelle miguel mike mildred miles milton minnie miriam mitchell molly monica morgan morris moses murray myra myrtle nancy naomi natalie nathan nathaniel neil nelson nestor nicholas nick nicolas nina noah nora norma norman nathan olga olive oliver olivia oscar otis owen pablo pam pamela pat patricia patrick patsy paul paula pauline pearl pedro peggy penny percy perry pete peter phil philip phillip phoebe phyllis pierre polly rachel ralph ramon randall randy raul ray raymond rebecca regina reginald rene rex rhonda ricardo richard rick ricky rita robert roberta roberto robin rodney roger roland ron ronald ronnie rosa rose ross roy ruben ruby rudolph russell ruth ryan sally salvador sam samantha samuel sandra santiago sara sarah saul scott sean selena serena seth shane shannon sharon shawn sheila shelley sherry shirley sidney simon sofia sonia sonny sophia sophie spencer stacey stacy stan stanley stella stephen steve steven stuart sue susan susie suzanne sylvia tamara tammy tanya tara ted teresa terrance terrence terry tessa thelma theodore theresa thomas tiffany tim timothy tina toby todd tom tommy toni tony tracy travis trevor tricia trisha troy tyler tyrone ursula valerie van vanessa vera vernon veronica victor victoria vincent violet virginia vivian vivien wade wallace walt walter wanda warren wayne wendell wendy wesley whitney wilbur wilfred will willard william willie wilma winifred winston yolanda yvonne zachary zoe"
    +
    // 西/葡/法/德/意/北欧/其他常见名
    " adolfo agustin alejandra alejandro alessandro alfonso alonso alvaro amparo ana andres angeles antonia antonio arturo aurelio beatriz benito bernardo blanca camila carmela carmen carolina catalina cesar claudia concepcion consuelo cristian cristina dolores eduardo elena emilio enrique ernesto esperanza esteban estela esther eugenio federico felipe fernanda fernando francisca francisco gabriela gerardo gloria gonzalo graciela gregorio guadalupe guillermo gustavo hernando hugo ignacio ines isabel javier jenaro jesus joaquin jorge jose juan julia luis luz manuel marcela margarita maria marisol marta martin mateo mauricio mercedes miguel monica natalia nicolas octavio pablo paloma patricia paula pedro pilar rafael ramon raquel raul ricardo roberto rodrigo rosa rosario ruben salvador sandra santiago sergio silvia sofia sonia teresa tomas valentina veronica vicente victor virginia ximena "
    +
    " adrien alain albert andre antoine armand arnaud aurelie benoit bernard brigitte camille catherine cedric celeste chantal charles claire claude corinne damien daniel david denis denise didier dominique edouard elodie emilie emmanuel etienne fabrice florence franck francois frederic gabriel genevieve georges gerald geraldine gilbert gilles gregory guillaume helene henri herve hugues isabelle jacques jean jerome joel joseph julien laurent laurence luc lucie madeleine marc marcel marguerite marie mathieu mathilde maurice michel monique nathalie nicolas noel olivier pascal patrice patrick philippe pierre raymond rene robert roland sabine sebastien serge simone sophie stephane sylvie therese thierry valerie veronique vincent yves "
    +
    " andreas anke annette ansgar barbara bernd birgit brigitte claudia dieter dirk elke frank franz gerd gerhard gisela gunther hans hartmut heike heinz helga helmut ingrid jens joachim johannes jurgen karin klaus konrad lars manfred marcus martina matthias monika olaf otto petra rainer ralf reinhard renate rudolf sabine siegfried stefan steffen susanne thorsten thomas ulf ulrich ursula uta uwe volker werner wolfgang "
    +
    " alessandra alessio angelo antonio chiara cristina dario davide elena emanuele enrico fabio federica filippo francesca giacomo gianluca giorgio giovanni giulia giuseppe lorenzo luca luigi marco margherita maria matteo massimo michele paola paolo pietro riccardo roberto rossella salvatore sergio simone stefano valentina vittorio "
    +
    " anders anette anna bjorn carl christian dag erik espen fredrik geir gunnar hans ingrid jan jens johan jorgen karin karl kristian lars lena lise magnus marit martin mats nils ola olav per rasmus sigrid sofie stein sven sverre thor tobias trond ulla "
    +
    " ahmed ali amir ayesha fatima hassan hussein imran khalid mohammed muhammad omar rashid saeed salman tariq yusuf zara "
    +
    " aiko akiko daiki daisuke haruto haruka hina hiroshi ichiro kaito kaori kenji kenta mai maki masaru mei michiko naoko ryo sakura sato satoshi shinji takashi takeshi tomoko yuki yuko yumi "
    +
    " ananya arjun deepak ganesh kavya krishna lakshmi meera neha priya rahul rajesh ramesh sanjay sneha sunita vijay vikram "
    +
    // 葡语补充（实测漏网：diogo / tiago / joao 这类巴西、葡萄牙高频名）
    " diogo tiago joao joão pedro henrique lucas gabriel matheus guilherme felipe bruno thiago leandro fabio vinicius duarte joaquim caio murilo otavio renan vinicius"
  ).split(/\s+/).filter(Boolean)
);

// 人名词形：纯拉丁字母词（含重音/连字符/撇号）。
// 🛑 曾经写成"首字母必须大写" —— 但 **Google 热搜词全是小写**（"leslie benzies" 而非
//    "Leslie Benzies"），导致该规则实测命中 0 个。所以只校验"是不是纯字母词"，
//    大小写在比较教名时统一转小写，不靠大小写做判断。
const ALPHA_WORD = /^[\p{Script=Latin}\p{M}][\p{Script=Latin}\p{M}'’\-]*$/u;
const hasDigit = /\d/;

/**
 * 是否"像人名"。零依赖兜底 —— 没有 LLM key 时也能过滤掉最大的一类噪音（实测占 24%）。
 * 判据：2~3 个纯字母词 + 无数字 + 首词是常见教名。
 * @param {string} q
 * @returns {boolean}
 */
export function looksLikePerson(q) {
  const s = String(q || "").trim();
  const words = s.split(/\s+/);
  if (words.length < 2 || words.length > 3) return false; // 人名通常 2~3 个词
  if (hasDigit.test(s)) return false;                     // 游戏常带数字（slayers 2 / gta 6）
  if (!words.every((w) => ALPHA_WORD.test(w))) return false; // 混入符号/缩写就不算人名
  return GIVEN_NAMES.has(words[0].toLowerCase());
}

// 泛化的游戏类词，没有具体指向
const GENERIC_WORD =
  /^(multi ?joueur|multiplayer|jeux|juegos|jogo|jogos|spiel|spiele|giochi|oyun|games?|gameplay|video ?game|videojuegos|gaming)$/i;
// 必须先剥掉修饰词再判断 —— 实测 "free games" / "jeux gratuit" 正是靠修饰词躲过锚定匹配的
const GENERIC_MODIFIER =
  /\b(free|new|best|top|all|online|gratis|gratuit|gratuits|gratuite|kostenlos|gratuitos|completo|espanol|español)\b/gi;
const stripGenericModifiers = (q) => q.trim().replace(GENERIC_MODIFIER, " ").replace(/\s+/g, " ").trim();
// ── 英文闸（🆕 2026-09-25；用户口径：我们做的是**英文站**）─────────────────────────
// 为什么需要：`latinOnly` 只排掉**非拉丁字母体系**（中/日/韩/西里尔/阿拉伯…），而西/德/法/葡/土/北欧
//   全是拉丁字母 → 一律放行。实测线上 2220 条里：43 条带重音字母（Kahvehane Simülatörü ·
//   Le Président, à vos règles · Esquimó a Grande Aventura）、外加小语种日期短语（24 de septiembre）
//   与小语种功能词（Las aventuras de Chorizo）—— 对英文站毫无价值，还白占曲线配额：这些词的地区
//   不在偏好里，曲线只能**回退到 US 取**，算出一条与本词无关的曲线 —— 这就是「卡片写着 US、
//   词却是德语」的来源。
// 判据（可解释，见 nonEnglishEvidence）：三条独立证据任一条成立即判非英文 ——
//   ① 带重音/变音字母（é à ü ñ ß ø å …）：英文关键词里几乎不出现。代价是误杀「Me 262 Königsberg WW2」
//      这类含德文地名的英文标题，可接受；`games.englishOnly: false` 可整体关掉这个闸。
//   ② 小语种日期短语（<数字> de septiembre / 24. September / 18 septembre）—— 事件词，不是游戏。
//   ③ 小语种功能词（und/für/avec/pour/não/del/los …）或 ≥2 个弱功能词（el/la/con/des/les …）。
const NON_EN_ACCENT = /[\u00c0-\u00ff\u0100-\u017f]/;
const NON_EN_DATE = /\b\d{1,2}[.\s]+(de\s+|del\s+)?(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre|janeiro|fevereiro|março|maio|junho|julho|setembro|outubro|novembro|dezembro|januar|februar|märz|juni|juli|oktober|dezember|janvier|février|mars|avril|juin|juillet|août|septembre|octobre|novembre|décembre)\b/i;
const NON_EN_STRONG = /\b(und|für|über|nicht|sind|das|der|dem|den|von|zum|zur|não|avec|pour|dans|quand|pourquoi|comment|warum|del|los|las|dos|uma|desde|donde|cuando|dónde|quién)\b/i;
const NON_EN_WEAK = /\b(el|la|que|para|con|por|como|más|mais|et|sur|les|des|une|est|una|auch|noch|schon|vom|beim|seu|sua|pelo|pela)\b/gi;
/** 英文闸证据：返回命中了哪几条（空数组 = 看着像英文）。可解释，便于回答「这条为什么被挡」 */
export function nonEnglishEvidence(q) {
  const t = String(q || "");
  const out = [];
  // 非拉丁字母体系（中/日/韩/西里尔/阿拉伯…）：latinOnly 的语义并进来 —— 来源型条目原先整段跳过，
  // 实测线上有 18 条中日韩名（呱唧大陆 / フロアーⅩⅢの心象 / Βρες Με）从目录通道漏进来。
  if (NON_LATIN.test(t)) out.push("非拉丁字母体系");
  if (NON_EN_ACCENT.test(t)) out.push("带重音/变音字母");
  if (NON_EN_DATE.test(t)) out.push("小语种日期短语");
  if (NON_EN_STRONG.test(t)) out.push("小语种功能词");
  const weak = (t.match(NON_EN_WEAK) || []).length;
  if (weak >= 2) out.push("多个小语种功能词×" + weak);
  return out;
}
export const looksNonEnglish = (q) => nonEnglishEvidence(q).length > 0;

// 新闻 / 法律 / 公司事件 —— 热搜里常见，但不是游戏作品（2026-09-25 实测漏网三条：
//   xbox studio changes and restructuring · amazon ftc prime settlement update · nintendo lawsuit …）
const NEWS_ONLY = /\b(settlement|lawsuit|class action|restructuring|layoffs?|merger|acquisition|earnings|antitrust|shareholders?|stock price|ipo|studio changes)\b/i;

// 明确不是游戏的身份类词 / 平台类词（不是"新游戏"）
const NOT_GAME_EXTRA =
  /\b(vtuber|virtual youtuber|バーチャルyoutuber|youtuber|influencer|streamer|celebrity|twitch|discord|reddit|tiktok|instagram|facebook|spotify)\b/i;

// 非拉丁文字体系（做英文站时，这些词不可能是你要的页面标题）
// 用白名单：只放行拉丁字母/数字/标点/符号/空格，其余文字体系一律否决。
// 比"列举非拉丁脚本"可靠 —— 列举法一定会漏语种（藏文、蒙文、僧伽罗文、缅甸文……）
// 注意 \p{Script=Latin} 含变音符号，所以 "New Pokémon Snap" 能正常通过
const NON_LATIN =
  /[^\p{Script=Latin}\p{N}\p{P}\p{S}\p{Z}]/u; // 以下为废弃的旧列举法（有 typo）：\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Arabic}\p{Script=Thai}\p{Script{Cyrillic}\p{Script{Hebrew}\p{Script{Devanagari}\p{Script{Bengali}\p{Script{Tamil}\p{Script{Telugu}\p{Script{Khmer}\p{Script{Lao}\p{Script{Myanmar}\p{Script{Georgian}\p{Script{Armenian}]/u;

// ── AAA 大作 / 饱和品牌 ───────────────────────────────────────
// 这些不是"新游戏该不该建站"的问题，而是"**根本不可能排上去**"的问题。
// `gta 6` / `fifa 27` / `roblox` 这类词，攻略站多如牛毛、且官方站权重极高，
// 对做内容站的人是纯噪音 —— 出现在雷达里只会浪费取曲线的配额。
// 注意：默认**关闭**（`games.excludeAAA`），因为也有人想拿它看大盘热度。
// 自建 IP 续作不在名单里（那种恰恰是能做的新赛道）。
// 🛑 2026-09-25 导出：目录直收 / 队列曲线通道也要过这道闸（collect.mjs 共用）——
//    excludeAAA 只在热搜候选里生效时，Roblox 榜单 / Play 热榜照样把 AAA 灌进库
//    （实测线上 25 条：Roblox / Clash of Clans / Township / Royal Match…）。
export const AAA_FRANCHISES =
  /^(fortnite|minecraft|gta.*|grand theft auto.*|call of duty.*|cod|warzone|valorant|apex legends|overwatch|league of legends|lol|roblox|genshin impact|honkai.*|counter[- ]strike.*|cs ?2|csgo|fifa.*|ea sports fc.*|nba ?2k.*|pubg.*|brawl stars|clash royale|clash of clans|mobile legends|free fire|honor of kings|pokémon go|pokemon go|candy crush.*|among us|township.*|royal match.*|block ?blast.*|pou|fishdom.*|gardenscapes.*|homescapes.*|coin master.*|subway surf.*|whiteout survival.*|last war.*|rise of kingdoms.*|state of survival.*)$/i;

/**
 * 🆕 2026-09-25：**包含式** AAA 闸 —— 只用于**热搜词**（不用于目录里的作品名）。
 * 为什么：AAA_FRANCHISES 是整串锚定（^…$），而热搜词常带修饰与顺序变化 —— 实测漏网
 *   `edition collector gta 6` · `collector gta 6` · `rockstar games gta vi` · `roblox-tunisie`。
 * 为什么不给目录名也用：目录里真有「Golf Clash」/「Coil Clash」/「Guhe Township Waterfall」这类
 *   名字里恰好含通用词的真游戏（实测 clash 7 条、township 1 条）→ 只有品牌性极强的词才敢做子串匹配。
 */
export const AAA_SUBSTR =
  /\b(gta|grand theft auto|rockstar games|call of duty|minecraft|fortnite|valorant|apex legends|overwatch|league of legends|genshin|honkai|counter-strike|cs2|fifa|ea sports fc|nba 2k|pubg|brawl stars|candy crush|pokemon|pokémon|roblox|among us|free fire|mobile legends)\b/i;

/**
 * 判断一条热搜是否"可能是新游戏"
 * @param {{q:string,cats:number[]}} item
 * @param {{latinOnly?:boolean}} [opts] latinOnly=true 时只收拉丁字母名（做英文站的推荐配置）
 * @returns {{ok:boolean, reason:string, weight:number}}
 */
export function gameCandidate(item, opts = {}) {
  const q = item.q || "";
  const cats = item.cats || [];
  if (opts.latinOnly && NON_LATIN.test(q)) return { ok: false, reason: "非英文名", weight: 0 };
  // 🆕 英文闸（默认开，`games.englishOnly: false` 可关）：见 NON_EN_* 常量段的注释
  if (opts.englishOnly !== false) {
    const ev = nonEnglishEvidence(q);
    if (ev.length) return { ok: false, reason: "非英文（" + ev.join("/") + "）", weight: 0 };
  }
  // AAA 大作 / 饱和品牌：可选开关（games.excludeAAA），默认关。
  //   热搜词额外走**包含式**（AAA_SUBSTR）：`edition collector gta 6` 不以 gta 开头，整串锚定抓不到。
  if (opts.excludeAAA && (AAA_FRANCHISES.test(q.trim()) || (opts.trendTerm && AAA_SUBSTR.test(q)))) {
    return { ok: false, reason: "AAA大作(不可做)", weight: 0 };
  }
  // 🆕 新闻 / 法律 / 公司事件：不是游戏作品（做站也无从下手）
  if (NEWS_ONLY.test(q)) return { ok: false, reason: "新闻/法律事件", weight: 0 };
  // 🆕 2026-09-27 扩闸：彩票/博彩补充 + 媒体 + 附属内容（都不是作品本体；实测漏网清单见上面注释）
  if (GAMBLING_EXTRA.test(q)) return { ok: false, reason: "彩票/博彩", weight: 0 };
  if (MEDIA_OUTLET.test(q)) return { ok: false, reason: "新闻媒体", weight: 0 };
  if (NEWS_PHRASE.test(q)) return { ok: false, reason: "新闻短语", weight: 0 };
  if (ATTACHED_CONTENT.test(q)) return { ok: false, reason: "附属内容（攻略/更新/促销词）", weight: 0 };
  if (!q || NOT_GAME.test(q) || NOT_GAME_EXTRA.test(q)) return { ok: false, reason: "非游戏实体", weight: 0 };
  // 体育分类 + 赛事词形 = 比赛/盘口，不是游戏作品
  if (cats.includes(CAT.SPORTS) && FIXTURE_FORM.test(q)) return { ok: false, reason: "体育赛事/盘口", weight: 0 };
  if (SERVICE_ONLY.test(q)) return { ok: false, reason: "订阅服务", weight: 0 };
  if (FIXTURE.test(q)) return { ok: false, reason: "赛事查询", weight: 0 };
  if (HORSE_RACING.test(q)) return { ok: false, reason: "赛马", weight: 0 };
  if (GAMBLING.test(q) || GAMBLING_I18N.test(q) || BETTING_BRAND.test(q)) return { ok: false, reason: "博彩/彩票", weight: 0 };
  if (SPORTS_MEDIA.test(q)) return { ok: false, reason: "体育媒体/联赛", weight: 0 };
  if (NOT_A_WORK.test(q)) return { ok: false, reason: "非作品实体", weight: 0 };
  if (HARDWARE_ONLY.test(q.trim())) return { ok: false, reason: "主机硬件", weight: 0 };
  if (STORE_ONLY.test(q.trim())) return { ok: false, reason: "应用商店", weight: 0 };
  // 剥掉修饰词后仍是泛化词 → 泛化词（"free games" / "jeux gratuit"）
  if (GENERIC_WORD.test(q.trim()) || GENERIC_WORD.test(stripGenericModifiers(q))) return { ok: false, reason: "泛化词", weight: 0 };
  const inGameCat = cats.includes(CAT.GAMES);
  const platform = GAME_PLATFORMS.test(q);
  const signal = GAME_SIGNALS.test(q);
  if (!inGameCat && !platform) return { ok: false, reason: "无游戏信号", weight: 0 };
  let weight = 0;
  if (inGameCat) weight += 2;
  if (platform) weight += 2;
  if (signal) weight += 1;
  // 只在"仅靠 Google 分类"这一条证据（weight≤2 且无平台词）时才用词典判人名 ——
  // 有平台词/意图词的候选（weight≥3）实测几乎全是真游戏，判人名会误伤。
  if (weight <= 2 && !platform && looksLikePerson(q)) return { ok: false, reason: "疑似人名", weight: 0 };
  return { ok: true, reason: [inGameCat && "Games分类", platform && "游戏平台词", signal && "游戏意图词"].filter(Boolean).join("+"), weight };
}

/**
 * 可解释打分：搜索量分 + 涨幅分 + 起飞分 + 发现权重
 * 与原站 score 数值不追求一致（其算法未知），仅保证越大越值得做。
 */
/**
 * 🆕 2026-09-25：把雷达分**拆成明细**（用户要求「标出每个游戏的分数具体是怎么来的」，要能逐项核对）。
 * 🛑 公式只有这一份：`scoreKeyword` 就是 `scoreBreakdown().total`，前端只渲染不重算（铁律 7）。
 * 返回值同时带上**原始输入**（vol/growth/hype/weight/feedbackBoost）—— 否则页面只能显示得分、看不到依据。
 */
/**
 * 🆕 2026-09-26 雷达分的**公式版本号**：改公式/加字段时**必须 +1**。
 * 为什么需要（用户两次问「存量改不了」都是同一个病根）：采集侧只在「官方量级变了」或「条目重新成为候选」时才重算分数 ——
 *   于是**公式改了、存量却停在旧版**：实测 2483/3000 条没有 scoreParts 字段、另有条目缺 measured/volRound 等新字段。
 *   有了版本号，采集侧一句 `g.scoreParts.v !== SCORE_VERSION` 就能把全库在一轮内迁移到最新公式（幂等、不花任何配额）。
 */
/** 🆕 2026-09-27「🚀 从零起飞」专项加分：用户口径「这是绝对的信号，要确保它们排在最前列」→ 给到能压过一切的量级 */
export const ZERO_RISE_BOOST = 30;
/** GPTs 的绝对量桶（我们池里 gpt = 10,000/天）：0.1×GPTs = 1,000/天 是「有量级」的门槛 */
export const GPTS_BUCKET = 10000;

export const SCORE_VERSION = 3;

export function scoreBreakdown({ vol = 0, volRound = null, growth = 0, growthRound = null, hype = 0, official = null, zeroRise = false, zeroRiseWhy = "" } = {}) {
  // 低量不倒扣：log₂ 尺度在 vol<1000 时为负，钳到 0（低量真游戏不该被扣分）
  const volScore = vol > 0 ? Math.min(TRAFFIC_MAX, Math.max(0, Math.log2(vol / 1000) * 2) * (TRAFFIC_MAX / 22)) : 0;
  const officialScore = official == null ? 0 : Math.min(TRAFFIC_MAX, (official / 100) * TRAFFIC_MAX);
  // 🛑 流量证据**取最强者，不叠加**：Trends 搜索量 与 平台官方量级 是同一件事的两种测法
  //    （尤其来源型条目只有后者）—— 叠加会把“两边都有数据”变成额外加分。
  const traffic = Math.max(volScore, officialScore);
  const hypeRatio = hype > 0 ? hypeTier(hype) / 8 : 0;
  const growthRatio = Math.min(1, (growth || 0) / 1000);
  const momentumRatio = Math.max(hypeRatio, growthRatio);
  const momentumScore = Math.round(MOMENTUM_MAX * momentumRatio);
  // 🆕 2026-09-26 「未测」标记（用户口径：数据缺失要标明，不能假装是 0 分）：
  //   四项输入（Trends 搜索量 / 平台官方量级 / 起飞档 / 涨幅）**全空** = 我们**没测到**，不是「评得差」。
  //   页面据此显示「未测」；total 仍是 0（排序上自然沉底，与「未测」语义一致）。
  //   实测线上：3000 条里 2047 条属于这类（无曲线 1788 · 无官方计数 1939 · 名字不在搜索词留档 2047）。
  let measured = false;
  if (vol > 0) measured = true;
  if (official != null) measured = true;
  if (hype > 0) measured = true;
  if ((growth || 0) > 0) measured = true;
  return {
    vol, volRound, growth, growthRound, hype, official,
    volScore, officialScore, traffic, hypeRatio, growthRatio, momentumRatio, momentumScore,
    measured,
    // 🆕 2026-09-27「从零起飞」：判定在采集侧（zeroRiseOf），这里只落盘 + 加分 —— 公式只有这一份
    zeroRise: zeroRise === true,
    zeroRiseWhy: zeroRiseWhy,
    zeroRiseBoost: zeroRise === true ? ZERO_RISE_BOOST : 0,
    v: SCORE_VERSION,
    total: Math.round(traffic + momentumScore + (zeroRise === true ? ZERO_RISE_BOOST : 0)),
  };
}

/** 起飞档（hype = 7 天曲线后段÷前段）→ 0~8。与 scoreBreakdown 同源，供页面解释「这条为什么加 8 分」 */
export const hypeTier = (hype) => (hype >= 99 ? 8 : hype >= 3 ? 5 : hype >= 1.5 ? 2 : 0);

/** 雷达分的两项上限（2026-09-26 重做）：流量 30 + 动能 12 = 42 */
export const TRAFFIC_MAX = 30;
export const MOMENTUM_MAX = 12;

/**
 * 平台官方量级 → 0~100（雷达分里“流量”的另一半测法：来源型条目没有 Trends 数据，但有官方计数）。
 * 🛑 锚点与前端 @@web/app.js@@ 的 @@demandScore@@ **同一套**（Roblox 终身访问 1e5→0 · 1e6→33 · 1e7→66 · 1e8→100；
 *    Steam 当前在线（缺失退回评价数）1→0 · 100→54 · 5000→100；手游评分人数 1e2→0 · 1e3→25 · 1e4→50 · 1e5→75 · 1e6→100）。
 *    镜像而非共享：前端是静态页面，不能 import 后端模块 —— 改锚点必须**两边一起改**（README「🧾 分数明细」有对照表）。
 */
export function officialDemandScore(stats) {
  const st = stats || {};
  const plt = st.platform || (st.visits != null ? "roblox" : "");
  let raw = null;
  let kind = "";
  if (plt === "roblox") { raw = st.visits; kind = "roblox"; }
  else if (plt === "steam") { raw = (st.playing != null ? st.playing : st.reviews); kind = "steam"; }
  else if (plt === "ios" || plt === "android") { raw = st.ratings; kind = "mobile"; }
  if (raw == null || raw <= 0) return null;
  if (kind === "steam") return Math.max(0, Math.min(100, (Math.log10(raw) / 3.7) * 100));
  if (kind === "mobile") return Math.max(0, Math.min(100, ((Math.log10(raw) - 2) / 4) * 100));
  return Math.max(0, Math.min(100, (Math.log10(raw) - 5) * 33));
}

export function scoreKeyword(input) {
  return scoreBreakdown(input).total;
}

/**
 * 雷达分数的**算法自述**：随 games.json 下发，前端据实展示（单一事实源在这里，别在前端再抄一份）。
 * 🛑 措辞必须说清它是「优先级分」不是「可做性分」—— 否则用户会把 score=14 当成"比 6 分的可做性高"。
 */
export const SCORE_RULES = {
  title: "雷达分数 = 验证优先级，不是可做性",
  formula: "score = 流量(0~30) + 动能(0~12)；流量 = max(Trends 搜索量, 平台官方量级)，动能 = max(起飞档, 涨幅档)",
  items: [
    "**流量（主项，0~30）**：Trends 搜索量（log₂ 尺度归一：2 千≈2.7 · 2 万≈11.7 · 20 万≈20 · 200 万≈30）**与**平台官方量级（Roblox 终身访问 / Steam 当前在线 / 手游评分人数，同一套锚点）**取两者最大、不叠加** —— 它们是同一件事的两种测法，来源型条目只有后者",
    "**动能（0~12）**：起飞档（7 天曲线后段÷前段：≥99→8 · ≥3→5 · ≥1.5→2 · 其余 0）与 涨幅档（+1000%→12 · +500%→6）**取最大、不叠加**（2026-09-26 去重：两者都在说“在涨”，重复计分等于给它双倍权重）",
    "🆕 2026-09-26 去掉两项：**识别权重**（原 ×2）与 **人工加分**（原 feedback.boost +6）。理由：识别权重对来源型条目是恒定 3（= 固定 +6，排序上等于常数，无信息）；人工加分线上从未使用。**权重的准入作用保留**（低量候选必须权重≥3），**feedback.block 的否决保留**",
  ],
  note: "用途：决定本轮先验证谁。0~100 的「建站可做性」分数在「🎯 建站推荐」，那是另一套（加权平均 + 竞争门槛）。",
};

/**
 * 用户反馈：block = 永久否决（"我说了不要就别再推"）；boost = 加分（"我认为值得做"）。
 *
 * 为什么加这个：噪音过滤规则只能靠"猜词形"，而人看一眼就知道该不该做。
 * 反馈是**确定性信号**，优先级高于任何启发式规则。
 * 精确匹配（忽略大小写与首尾空格），刻意不做模糊匹配 —— 模糊会连带误伤相似的真词。
 *
 * @param {string} q
 * @param {{block?:string[], boost?:string[]}} [fb]
 * @returns {""|"block"|"boost"}
 */
export function feedbackVerdict(q, fb) {
  if (!fb) return "";
  const k = String(q || "").trim().toLowerCase();
  if (!k) return "";
  for (const b of fb.block || []) if (String(b).trim().toLowerCase() === k) return "block";
  for (const b of fb.boost || []) if (String(b).trim().toLowerCase() === k) return "boost";
  return "";
}

/** 反馈加分的分值：够大能显著提前，但不至于盖过"全新游戏"的优先级 */
/**
 * @deprecated 2026-09-26：雷达分已不再使用人工加分（用户判断：这一项没用）。
 *   保留常量只为兼容旧引用；@@feedback.block@@ 的**否决**仍然有效（那是另一回事）。
 */
export const FEEDBACK_BOOST_PTS = 0;

// ── 相关查询的相关性过滤 ──
// Google 的 Rising 列表有已知问题：会混入同期爆红的**无关**词
// （实测 GTA VI 的 rising 里有 kroger / helldivers / brain eating amoeba）。
// Top 列表（最热门相关查询）质量高得多，所以只过滤 Rising，不动 Top。
const STOP = new Set(["the", "and", "of", "for", "with", "vs", "de", "la", "el", "le", "les", "des", "und", "der", "in", "on", "to", "from", "by", "at"]);

// 泛词表：单独命中其中一个泛词不足以证明该查询属于这款多词游戏
const GENERIC_GAME_WORD = new Set([
  "potato", "peel", "escape", "playtime", "simulator", "tycoon", "idle", "clicker",
  "tower", "defense", "battle", "world", "story", "online", "mobile", "roblox",
  "game", "games", "magic", "pixel", "block", "craft", "survival", "racing",
  "driving", "hunting", "fishing", "cooking", "farming", "mining", "planet",
  "project", "legend", "legends", "heroes", "hero", "clash", "war",
  "wars", "arena", "quest", "chronicles", "empire", "kingdom", "island", "city",
  "life", "obby", "rng", "piece", "anime", "box", "ball", "drop",
  "run", "runner", "jump", "parkour", "mystery", "horror", "night", "dark",
  "black", "white", "red", "blue", "green", "dead", "last", "first", "new",
  "super", "ultra", "mega", "mini", "tiny", "big", "little", "good", "bad",
]);

const NON_GAME_REL_NOISE = /\b(society|literary|pie|recipe|recipes|soup|salad|mashed|baked|boiled|fried|calories|nutrition|novel|book|author|netflix|imdb|rotten tomatoes|movie|movies|film|trailer\s+19\d\d|trailer\s+20[01]\d|sewing\s+machine|near\s+me|lyrics|meaning|definition|dictionary|translate|synonym|weather|stock\s+price|restaurant|hotel|flights?\s+from|flights?\s+to|how\s+long\s+is\s+a\s+flight|hulu|amazon\s+prime|sacha\s+baron|cast\s+of|actor|actress|kim\s+jong|trump|biden|president|daughter|olympics?|olympic|freestyle\s+skiing|ski\s+resort|headband|headbands|sweater|sweaters|hats?|tree\s+lights|christmas\s+tree|christmas\s+lights|outdoor\s+lights|decorations?|decor|warriors\s+in\s+this\s+world|you\s+will\s+have|place\s+in\s+this\s+world|how\s+many\s+people\s+are|as\s+he\s+is\s+so\s+are\s+we|on\s+this\s+day\s+in\s+history|bible|scripture|necklace|earrings|shirt|hoodie|walmart|target|amazon|temu|shein)\b/i;

/** 把游戏名切成实词（长度 ≥3，去停用词；CJK 按空格切也一样work） */
export function tokensOf(name) {
  return String(name || "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length >= 3 && !STOP.has(t));
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 相关词是否真正属于该游戏（防跨界污染与其它游戏乱入） */
export function relevantTo(word, tokens) {
  if (!tokens || !tokens.length) return true;
  const w = String(word || "").toLowerCase().trim();
  if (!w) return false;
  if (NON_GAME_REL_NOISE.test(w)) return false;

  const wTokens = new Set(w.split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  const matched = tokens.filter((t) => wTokens.has(t) || (t.length >= 5 && w.includes(t)));
  if (!matched.length) return false;

  if (tokens.length === 1) {
    const t0 = tokens[0];
    const GAME_INTENT_RE = /\b(codes?|wiki|guide|tier\s*list|build|steam|roblox|release|update|gameplay|download|mod|script|discord|trello|map|boss|quest|characters?|weapons?|items?|walkthrough|review|price|ps5|xbox|switch|pc|ios|apk|game|badges?|obby)\b/i;
    const COMMON_SINGLE_NOUN = /^(dogs?|cats?|cars?|fish|birds?|horses?|animals?|pets?|food|fruits?|potato|apple|banana|pizza|burger|coffee|house|home|room|hotel|hospital|school|prison|jail|mall|shop|store|market|bank|farm|park|zoo|city|town|village|island|world|earth|moon|sun|stars?|sky|space|ocean|sea|river|lake|forest|mountain|cave|desert|snow|rain|fire|water|wind|ice|gold|silver|iron|diamond|stone|rock|wood|paper|book|music|song|dance|movie|film|show|news|time|life|love|war|peace|king|queen|prince|princess|knight|ninja|pirate|zombie|vampire|ghost|demon|angel|dragon|monster|alien|robot|hero|villain|baby|kid|boy|girl|man|woman|family|friend|boss|work|job|money|cash|rich|poor|fast|slow|big|small|tall|short|long|high|low|hot|cold|warm|cool|dark|light|bright|black|white|red|blue|green|yellow|pink|purple|orange|brown|grey|gray|dead|alive|good|bad|evil|crazy|wild|free|lost|found|hidden|secret|magic|power|speed|jump|run|fly|swim|drive|ride|fight|shoot|kill|die|eat|drink|sleep|dream|play|win|lose|find|seek|hide|escape|survive|build|craft|mine|dig|fish|hunt|cook|bake|clean|wash|paint|draw|write|read)$/i;
    if (COMMON_SINGLE_NOUN.test(t0) || GENERIC_GAME_WORD.has(t0) || t0.length <= 4 || w === "the " + t0) {
      return GAME_INTENT_RE.test(w);
    }
    return matched.length === 1;
  }

  const seqRe = new RegExp(tokens.map(escapeRe).join("(?:[\\s\\-_]+\\w+){0,1}[\\s\\-_]+"), "i");
  if (seqRe.test(w)) return true;

  if (matched.length >= 2) {
    const firstIdx = w.indexOf(matched[0]);
    const secondIdx = w.indexOf(matched[1]);
    if (firstIdx >= 0 && secondIdx > firstIdx) return true;
  }

  if (matched.length === 1) {
    const t = matched[0];
    if (t.length >= 6 && !GENERIC_GAME_WORD.has(t) &&
        /\b(codes?|wiki|guide|tier\s*list|build|steam|roblox|release|update|gameplay|download|mod|script|discord|trello|map|boss|quest|characters?|weapons?|items?|walkthrough|review|price|ps5|xbox|switch|pc|ios|apk)\b/i.test(w)) {
      return true;
    }
  }

  return false;
}

/** 判断是否命中"与我相关"监控词 */
export function matchWatch(q, watch = []) {
  const low = q.toLowerCase();
  return watch.filter((w) => w && low.includes(String(w).toLowerCase()));
}

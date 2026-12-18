/* 岛上的小牧场 · v1.0.0
 * 架构：game.json（内容表，清单 data 注入）+ main.js（引擎）
 * 宿主：岛仔 SDK v1 / QuickJS / 30ms / 4MiB / 零权限 / 60 秒刷新
 * 设计要点：
 *  - 生长按绝对时间 end_at 结算，离线无需补帧，天气变化不会让已种作物跳变
 *  - 全部随机来自 LCG(st.rng)，随存档持久化，同一次输入可复现
 *  - 天气 / 访客 / 连续天数按 input.today 确定性生成
 *  - 画布 hit 区承载多标签交互，status.actions 只放三个高频主操作
 */
var W = 387, H = 356;
var DATA_FILE = "game.json";

/* ---------------- 小工具 ---------------- */
function fmt(v) {
  var s = String(Math.max(0, Math.floor(v || 0))), o = "", c = 0;
  for (var i = s.length - 1; i >= 0; i--) {
    o = s.charAt(i) + o; c++;
    if (c % 3 === 0 && i > 0) o = "," + o;
  }
  return o;
}
function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
function num(v, d) { v = Number(v); return isFinite(v) ? v : (d || 0); }
function str(v) { return v == null ? "" : String(v); }
function short(s, n) { s = str(s); return s.length > n ? s.slice(0, n) : s; }
/* 按像素宽度把中文为主的文案折成多行（中文约 1×size，ASCII 约 0.55×size） */
function wrapText(s, maxW, size) {
  s = str(s);
  if (!s) return [];
  var lines = [], cur = "", w = 0;
  for (var i = 0; i < s.length; i++) {
    var ch = s.charAt(i);
    var cw = (ch.charCodeAt(0) > 255) ? size : size * 0.55;
    if (w + cw > maxW && cur) { lines.push(cur); cur = ""; w = 0; }
    cur += ch; w += cw;
  }
  if (cur) lines.push(cur);
  return lines;
}
function pad2(n) { return n < 10 ? "0" + n : String(n); }
function nowMs(input) {
  return (input && typeof input.now === "number" && isFinite(input.now)) ? input.now : Date.now();
}
function byId(arr, id) {
  for (var i = 0; i < arr.length; i++) if (arr[i].id === id) return arr[i];
  return null;
}
function hash(s) {
  var h = 2166136261;
  for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 16777619) >>> 0; }
  return h >>> 0;
}
function rnd(st) {
  st.rng = (Math.imul ? (Math.imul(st.rng, 1664525) + 1013904223) >>> 0
                      : (st.rng * 1664525 + 1013904223) >>> 0);
  return st.rng;
}
function rint(st, n) { return n > 0 ? rnd(st) % n : 0; }
function dateOf(input, now) {
  if (input && /^\d{4}-\d{2}-\d{2}$/.test(str(input.today))) return input.today;
  var off = (input && input.tz && isFinite(input.tz.offset_minutes)) ? input.tz.offset_minutes : 480;
  var d = new Date(now + off * 60000);
  return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate());
}
function monthOf(dk) { return num(dk.slice(5, 7), 1); }
function dayNum(dk) {
  var t = Date.parse(dk + "T00:00:00Z");
  return isFinite(t) ? Math.floor(t / 86400000) : 0;
}
function hhmm(ms, off) {
  var d = new Date(ms + off * 60000);
  return pad2(d.getUTCHours()) + ":" + pad2(d.getUTCMinutes());
}
/* 倒计时格式化：把剩余毫秒转成「Xh Ym」/「Xm Ys」/「Ys」等紧凑可读文本。 */
function countdown(ms) {
  var s = Math.max(0, Math.ceil(ms / 1000));
  var m = Math.floor(s / 60), sec = s % 60;
  var h = Math.floor(m / 60), min = m % 60;
  if (h > 0) return h + "时" + min + "分";
  if (m > 0) return (sec > 0 ? m + "分" + sec + "秒" : m + "分");
  return s + "秒";
}
function unitPrice(G, key) {
  var c = byId(G.crops, key);
  if (c) return c.p;
  if (key.indexOf("ap_") === 0) {
    var a = byId(G.animals, key.slice(3));
    if (a) return a.p;
  }
  return 0;
}
function itemName(G, key) {
  var c = byId(G.crops, key);
  if (c) return c.n;
  if (key.indexOf("ap_") === 0) {
    var a = byId(G.animals, key.slice(3));
    if (a) return a.pn;
  }
  return key;
}

/* ---------------- 内容表（未注入 data 时的降级镜像） ---------------- */
var FALLBACK = {
  meta: { name: "岛上放置：小牧场", content_version: 1, max_plots: 6, max_animals: 6, start_plots: 2, start_animals: 3, start_coins: 120, start_feed: 20, perfect_crystal_chance: 0.5, rush_minutes: 30, bag_start: 30 },
  crops: [
    { id: "luobo", n: "樱桃萝卜", g: "萝", ic: "luobo", c: "#E8705F", m: 8, p: 12, x: 4, l: 1, s: 0, d: 3, r: 0, tip: "长得最快" },
    { id: "xiaomai", n: "金小麦", g: "麦", ic: "xiaomai", c: "#E8B84B", m: 12, p: 18, x: 6, l: 1, s: 0, d: 5, r: 0, tip: "四季可种" },
    { id: "fanqie", n: "日晒番茄", g: "番", ic: "fanqie", c: "#E25C4B", m: 22, p: 40, x: 12, l: 2, s: 2, d: 14, r: 0, tip: "夏季作物" },
    { id: "caomei", n: "春之草莓", g: "莓", ic: "caomei", c: "#E5547E", m: 28, p: 58, x: 16, l: 2, s: 1, d: 20, r: 0, tip: "春季限定" }
  ],
  animals: [
    { id: "ji", n: "芦花鸡", g: "鸡", ic: "ji", c: "#F5D06A", m: 20, pn: "鸡蛋", pg: "卵", y: 1, f: 2, p: 18, l: 1, cost: 60, x: 8, r: 0 },
    { id: "ya", n: "溪边鸭", g: "鸭", ic: "ya", c: "#E8C98A", m: 28, pn: "鸭蛋", pg: "卵", y: 1, f: 3, p: 26, l: 2, cost: 140, x: 14, r: 0 }
  ],
  upgrades: [
    { id: "plots", n: "开垦新田", d: "田地 +1 格", cat: "田地", ic: "plots", mx: 4, b: 180, k: 2.6, e: 1, l: 1 },
    { id: "water", n: "灌溉水渠", d: "自动浇水，生长每级 -8%", cat: "田地", ic: "water", mx: 3, b: 260, k: 2.4, e: 0.08, l: 2 },
    { id: "pen", n: "加宽动物棚", d: "可养动物 +1 只（最多 6 只）", cat: "动物", ic: "pen", mx: 3, b: 300, k: 2.2, e: 1, l: 2 },
    { id: "lab", n: "作物研究社", d: "售价每级 +5%", cat: "经营", ic: "lab", mx: 5, b: 480, k: 2.3, e: 0.05, l: 4 }
  ],
  achievements: [
    { id: "a_first", n: "第一锄", d: "完成第一次收成", t: "harvest", v: 1, rc: 60, rx: 10, rk: 0 },
    { id: "a_h10", n: "熟练农人", d: "累计收成 10 次", t: "harvest", v: 10, rc: 180, rx: 30, rk: 0 },
    { id: "a_lv3", n: "站稳脚跟", d: "牧场达到 3 级", t: "level", v: 3, rc: 220, rx: 0, rk: 0 },
    { id: "a_prod20", n: "初拾卵乳", d: "动物累计产出 20 次", t: "prod", v: 20, rc: 380, rx: 60, rk: 1 },
    { id: "a_prod100", n: "牧场盈箱", d: "动物累计产出 100 次", t: "prod", v: 100, rc: 1400, rx: 220, rk: 3 },
    { id: "a_ani6", n: "六畜满栏", d: "同时饲养 6 只动物", t: "animals", v: 6, rc: 1600, rx: 240, rk: 4 }
  ],
  weathers: [
    { id: "sunny", n: "晴", g: "晴", c: "#F2C14E", gm: 0.90, pm: 1.00, rv: 0.00, tip: "日照充足" },
    { id: "cloudy", n: "阴", g: "阴", c: "#A9B4C4", gm: 1.05, pm: 1.00, rv: 0.00, tip: "慢慢来" },
    { id: "rain", n: "雨", g: "雨", c: "#6C9BD2", gm: 0.95, pm: 1.00, rv: 0.02, tip: "自动浇水" },
    { id: "wind", n: "风", g: "风", c: "#7FC8B0", gm: 1.00, pm: 1.10, rv: 0.02, tip: "售价 +10%" },
    { id: "snow", n: "雪", g: "雪", c: "#D7E4F2", gm: 1.15, pm: 1.05, rv: 0.05, tip: "稀有访客常来" },
    { id: "rainbow", n: "虹", g: "虹", c: "#C89BE8", gm: 0.85, pm: 1.25, rv: 0.14, tip: "售价 +25%" }
  ],
  seasons: [
    { id: 1, n: "春", c: "#8FCB9B", months: [3, 4, 5], tip: "樱花与草莓" },
    { id: 2, n: "夏", c: "#6FBF8E", months: [6, 7, 8], tip: "番茄与蓝莓" },
    { id: 3, n: "秋", c: "#E0A65A", months: [9, 10, 11], tip: "丰收季节" },
    { id: 4, n: "冬", c: "#9FB8D8", months: [12, 1, 2], tip: "雪参与月华" }
  ],
  visitors: [
    { id: "v_baker", n: "面包师阿禾", g: "禾", d: "闻到麦香", gift: "coins", amt: 90, lv: 1, w: 24 },
    { id: "v_child", n: "邻家小孩", g: "童", d: "塞来一把饲料", gift: "feed", amt: 18, lv: 2, w: 20 }
  ],
  titles: ["新来的", "见习农人", "田埂常客", "小有名气", "岛上粮仓", "牧场主", "风物收藏家", "四季之友", "星光农夫", "传奇牧场", "岛的守望者"],
  order: { count: 3, min_qty: 2, max_qty: 6, min_mult: 1.6, max_mult: 2.5, xp_per: 4, expire_hours: 6, crystal_chance: 0.35, refresh_cost: 2 },
  quality: [
    { id: "perfect", n: "完美", m: 1.00, until: 30, c: "#E9C64A" },
    { id: "fresh", n: "新鲜", m: 0.90, until: 120, c: "#8FCB77" },
    { id: "late", n: "稍放", m: 0.80, until: -1, c: "#A9B4C4" }
  ],
  level: { base: 60, pow: 1.6, max: 20 },
  tabs: [
    { id: "farm", n: "牧场", g: "田" }, { id: "seed", n: "播种", g: "种" },
    { id: "shop", n: "工坊", g: "坊" }, { id: "order", n: "订单", g: "单" },
    { id: "dex", n: "图鉴", g: "鉴" }, { id: "ach", n: "成就", g: "章" },
    { id: "log", n: "日志", g: "记" }
  ]
};
var G = FALLBACK;
function loadData(input) {
  var d = input && input.data && input.data[DATA_FILE];
  G = (d && typeof d === "object" && d.crops && d.upgrades && d.tabs && d.meta) ? d : FALLBACK;
}

/* ---------------- 派生配置与环境 ---------------- */
function upLevel(st, id) { return num(st.up[id], 0); }
function upgradeCost(G, u, lv) { return Math.round(u.b * Math.pow(u.k, lv)); }
function needXp(G, lv) { return Math.round(G.level.base * Math.pow(lv, G.level.pow)); }

function configOf(set, st, input, now) {
  var pace = str(set.pace || "normal");
  var pMul = pace === "hard" ? 1.3 : 1;
  var gMul = pace === "easy" ? 0.75 : (pace === "hard" ? 1.25 : 1);
  var offMap = { "6h": 6, "24h": 24, "72h": 72, "7d": 168 };
  var capH = num(offMap[str(set.offline || "24h")], 24);
  return {
    pace: pace,
    priceBase: pMul,
    growBase: gMul,
    notify: set.notify !== "false",
    farmName: short(str(set.farm_name || G.meta.name), 12),
    plotsCap: clamp(G.meta.start_plots + upLevel(st, "plots") * 1, 1, G.meta.max_plots),
    animalCap: clamp(G.meta.start_animals + upLevel(st, "pen") * 1, 1, G.meta.max_animals),
    xpMul: 1 + upLevel(st, "decor") * 0.10,
    labMul: 1 + upLevel(st, "lab") * 0.05,
    orderMul: 1 + upLevel(st, "trade") * 0.12,
    visitorBonus: upLevel(st, "lens") * 0.10,
    autoWater: upLevel(st, "water") > 0,
    autoFert: upLevel(st, "fert") > 0,
    autoFeed: upLevel(st, "autofeed") > 0,
    greenhouse: (function(){ var g = byId(G.upgrades, "green"); return g && upLevel(st, "green") >= g.mx; })(),
    growTech: 1 - upLevel(st, "water") * 0.08 - upLevel(st, "clock") * 0.06 - upLevel(st, "green") * 0.10,
    priceTech: 1 + upLevel(st, "lab") * 0.05 + upLevel(st, "fert") * 0.08,
    feedTech: 1 + upLevel(st, "lab") * 0.05,
    bagCap: num(G.meta && G.meta.bag_start, 30) + upLevel(st, "barn") * 10,
    offlineMs: capH * 3600000,
    tz: (input && input.tz && isFinite(input.tz.offset_minutes)) ? input.tz.offset_minutes : 480
  };
}
function envOf(st, cfg, input, now) {
  var dk = dateOf(input, now);
  var mon = monthOf(dk);
  /* 用绝对分钟数做时间基准（now 毫秒时间戳，全局稳定），
     季节/天气都按「分钟桶」轮换，刷新任意次结果一致，且能算倒计时。 */
  var totalMin = Math.floor(now / 60000);
  /* 季节：每 season_minutes 分钟换一季（缺省 60 分钟 = 1 小时），四季循环。 */
  var sMin = Math.max(1, num(G.meta && G.meta.season_minutes, 60));
  var sidx = ((Math.floor(totalMin / sMin) % G.seasons.length) + G.seasons.length) % G.seasons.length;
  var season = byId(G.seasons, G.seasons[sidx].id) || G.seasons[0];
  var seasonNextAt = (Math.floor(totalMin / sMin) + 1) * sMin;      /* 下一季切换的分钟刻度 */
  /* 天气：每 weather_minutes 分钟换一次（缺省 20 分钟），按分钟桶哈希出天气。 */
  var wMin = Math.max(1, num(G.meta && G.meta.weather_minutes, 20));
  var wbucket = Math.floor(totalMin / wMin);
  var wk = "w|" + wbucket;
  var h = hash(wk) % 100;
  /* 重新分配权重，让风雨雪虹更常出现，减少晴/阴长期霸榜：
     虹 8 / 雪 12 / 雨 16 / 风 20 / 晴 24 / 阴 20 */
  var wid = h < 8 ? "rainbow" : (h < 20 ? "snow" : (h < 36 ? "rain" : (h < 56 ? "wind" : (h < 80 ? "sunny" : "cloudy"))));
  var weather = byId(G.weathers, wid) || G.weathers[0];
  var weatherNextAt = (wbucket + 1) * wMin;                          /* 下一天气切换的分钟刻度 */
  return {
    date: dk, month: mon, season: season, weather: weather,
    seasonNextAt: seasonNextAt, weatherNextAt: weatherNextAt,
    seasonSecLeft: Math.max(0, seasonNextAt * 60000 - now),
    weatherSecLeft: Math.max(0, weatherNextAt * 60000 - now),
    growMul: clamp(cfg.growBase * weather.gm * cfg.growTech, 0.30, 3),
    priceMul: cfg.priceBase * weather.pm * cfg.priceTech,
    inSeason: function (crop) { return crop.s === 0 || crop.s === season.id || cfg.greenhouse; },
    seasonBonus: function (crop) { return (crop.s !== 0 && crop.s === season.id) ? 1.20 : 1; }
  };
}

/* ---------------- 存档 ---------------- */
function freshState(now, dk) {
  var st = {
    v: 1, coins: G.meta.start_coins, crystals: 0, feed: G.meta.start_feed,
    xp: 0, level: 1, rng: (hash(dk + "|seed") || 12345) >>> 0,
    tab: "farm", page: 0, sel_crop: G.crops[0].id,
    plots: [], animals: [], bag: {}, up: {},
    dex: { c: {}, a: {}, v: {}, w: {} }, ach: {},
    stats: { harvest: 0, coins: 0, orders: 0, prod: 0, rare: 0, perfect: 0,
             upgrades: 0, streak: 1, crystals: 0, visitors: 0, days: 1 },
    orders: [], order_seq: 0, log: [], notified: [],
    last_settle: now, last_day: dk, visitor_day: "", visitor_id: "", visitor_claimed: true,
    free_seeds: 0, daily: { harvest: 0, coins: 0, orders: 0 },
    dig_pending: -1, swap_pending: -1,
    last_event: "牧场开张了，先去「播种」选一种作物吧", notice: null,
    confetti: false, greeted: 0
  };
  var i;
  for (i = 0; i < G.meta.max_plots; i++) st.plots.push(null);
  for (i = 0; i < G.upgrades.length; i++) st.up[G.upgrades[i].id] = 0;
  addLog(st, "开张 · 起始资金 " + fmt(st.coins) + " 金、饲料 " + st.feed + " 份", now);
  return st;
}
function loadState(saved, set, input, now) {
  if (!saved || typeof saved !== "object") return freshState(now, dateOf(input, now));
  var st = saved;
  var def = freshState(now, dateOf(input, now));
  var keys = ["coins", "crystals", "feed", "xp", "level", "rng", "tab", "page", "sel_crop",
              "last_settle", "last_day", "visitor_day", "visitor_id", "visitor_claimed",
              "free_seeds", "order_seq", "greeted"];
  for (var i = 0; i < keys.length; i++) if (st[keys[i]] === undefined) st[keys[i]] = def[keys[i]];
  if (!st.bag || typeof st.bag !== "object") st.bag = {};
  if (!st.up || typeof st.up !== "object") st.up = {};
  if (!st.dex || typeof st.dex !== "object") st.dex = { c: {}, a: {}, v: {}, w: {} };
  for (var d in { c: 1, a: 1, v: 1, w: 1 }) if (!st.dex[d]) st.dex[d] = {};
  if (!st.ach || typeof st.ach !== "object") st.ach = {};
  if (!st.stats || typeof st.stats !== "object") st.stats = def.stats;
  for (var k in def.stats) if (!isFinite(st.stats[k])) st.stats[k] = 0;
  if (!st.daily || typeof st.daily !== "object") st.daily = def.daily;
  if (st.dig_pending === undefined || !isFinite(st.dig_pending)) st.dig_pending = -1;
  if (st.swap_pending === undefined || !isFinite(st.swap_pending)) st.swap_pending = -1;
  if (!Array.isArray(st.plots)) st.plots = [];
  while (st.plots.length < G.meta.max_plots) st.plots.push(null);
  if (st.plots.length > G.meta.max_plots) st.plots.length = G.meta.max_plots;
  if (!Array.isArray(st.animals)) st.animals = [];
  if (!Array.isArray(st.orders)) st.orders = [];
  if (!Array.isArray(st.log)) st.log = [];
  if (!Array.isArray(st.notified)) st.notified = [];
  for (var j = 0; j < G.upgrades.length; j++) {
    var u = G.upgrades[j];
    st.up[u.id] = clamp(num(st.up[u.id], 0), 0, u.mx);
  }
  st.rng = (num(st.rng, 12345) >>> 0) || 12345;
  st.level = clamp(num(st.level, 1), 1, G.level.max);
  st.coins = Math.max(0, num(st.coins, 0));
  st.crystals = Math.max(0, num(st.crystals, 0));
  st.feed = Math.max(0, num(st.feed, 0));
  st.xp = Math.max(0, num(st.xp, 0));
  st.notice = null;
  st.confetti = false;
  return st;
}

/* ---------------- 记录、奖励、成就 ---------------- */
function addLog(st, s, now) {
  st.log.unshift({ t: now, s: short(s, 46) });
  if (st.log.length > 14) st.log.length = 14;
}
function markNotified(st, id) {
  for (var i = 0; i < st.notified.length; i++) if (st.notified[i] === id) return false;
  st.notified.push(id);
  if (st.notified.length > 80) st.notified.splice(0, st.notified.length - 80);
  return true;
}
function notify(st, cfg, id, title, body) {
  if (!cfg.notify || st.notice) return;
  if (!markNotified(st, id)) return;
  st.notice = { id: short(id, 60), title: short(title, 40), body: short(body, 120) };
}
function gainXp(st, cfg, amount, now) {
  st.xp += Math.max(0, Math.round(amount));
  var guard = 0;
  while (st.level < G.level.max && st.xp >= needXp(G, st.level) && guard++ < 25) {
    st.xp -= needXp(G, st.level);
    st.level++;
    var bonus = 80 * st.level;
    st.coins += bonus;
    st.crystals += st.level % 3 === 0 ? 1 : 0;
    addLog(st, "升级！Lv." + st.level + " " + titleOf(st.level) + " · 赠 " + fmt(bonus) + " 金", now);
    notify(st, cfg, "lv_" + st.level, "牧场升到 " + st.level + " 级", "解锁了新的作物与设施，赠 " + fmt(bonus) + " 金币。");
    st.confetti = true;
  }
}
function titleOf(lv) { return G.titles[clamp(lv - 1, 0, G.titles.length - 1)]; }
function dexCount(o) { var n = 0; for (var k in o) if (o[k]) n++; return n; }
function achValue(st, t) {
  switch (t) {
    case "harvest": return st.stats.harvest;
    case "coins": return st.stats.coins;
    case "level": return st.level;
    case "crops": return dexCount(st.dex.c);
    case "animals": return st.animals.length;
    case "animaldex": return dexCount(st.dex.a);
    case "orders": return st.stats.orders;
    case "prod": return st.stats.prod;
    case "visitors": return st.stats.visitors;
    case "rare": return st.stats.rare;
    case "upgrades": return st.stats.upgrades;
    case "barn": return upLevel(st, "barn");
    case "streak": return st.stats.streak;
    case "perfect": return st.stats.perfect;
    case "crystals": return st.stats.crystals;
  }
  return 0;
}
function checkAch(st, cfg, now) {
  for (var i = 0; i < G.achievements.length; i++) {
    var a = G.achievements[i];
    if (st.ach[a.id]) continue;
    if (achValue(st, a.t) >= a.v) {
      st.ach[a.id] = 1;
      st.coins += a.rc; st.crystals += a.rk; st.stats.crystals += a.rk;
      if (a.rx) gainXp(st, cfg, a.rx, now);
      addLog(st, "成就「" + a.n + "」· +" + fmt(a.rc) + " 金" + (a.rk ? " +" + a.rk + " 晶" : ""), now);
      notify(st, cfg, "ach_" + a.id, "成就达成：" + a.n, a.d + "，获得 " + fmt(a.rc) + " 金币。");
      st.confetti = true;
    }
  }
}
function bagAdd(st, cfg, key, qty, value) {
  var b = st.bag[key] || { q: 0, v: 0 };
  var total = 0;
  for (var k in st.bag) total += st.bag[k].q;
  var room = Math.max(0, cfg.bagCap - total);
  var put = Math.min(qty, room);
  var unit = qty > 0 ? value / qty : 0;
  b.q += put; b.v += Math.round(unit * put);
  st.bag[key] = b;
  if (put < qty) {
    /* 仓库满：不再折现，溢出部分直接丢失，提示升级 */
    addLog(st, "仓库已满，「" + (key.indexOf("ap_") === 0 ? "" : "") + "」溢出 " + (qty - put) + " 件丢失，去工坊扩建仓库", st.last_settle);
  }
  return put;
}
function bagQty(st, key) { return st.bag[key] ? st.bag[key].q : 0; }
function bagCount(st) { var n = 0; for (var k in st.bag) n += st.bag[k].q; return n; }
function bagValue(st) { var v = 0; for (var k in st.bag) v += st.bag[k].v; return v; }
function bagTake(st, key, qty) {
  var b = st.bag[key];
  if (!b || b.q < qty) return 0;
  var ratio = qty / b.q;
  var v = Math.round(b.v * ratio);
  b.q -= qty; b.v -= v;
  if (b.q <= 0) delete st.bag[key];
  return v;
}

/* ---------------- 订单 ---------------- */
function orderPool(st, cfg) {
  var p = [], i;
  for (i = 0; i < G.crops.length; i++) if (G.crops[i].l <= st.level) p.push(G.crops[i].id);
  for (i = 0; i < st.animals.length; i++) p.push("ap_" + st.animals[i].id);
  return p;
}
function newOrder(st, cfg, now, idx) {
  var pool = orderPool(st, cfg);
  var key = pool[rint(st, pool.length)] || G.crops[0].id;
  var o = G.order;
  var qty = o.min_qty + rint(st, o.max_qty - o.min_qty + 1);
  var mult = o.min_mult + (rint(st, 10) / 10) * (o.max_mult - o.min_mult) / 0.9;
  mult = clamp(mult, o.min_mult, o.max_mult);
  var unit = unitPrice(G, key);
  var reward = Math.round(unit * qty * mult * cfg.orderMul);
  var crystal = (rnd(st) % 100) < o.crystal_chance * 100 ? 1 : 0;
  st.order_seq++;
  return { id: "o" + st.order_seq + "_" + idx, key: key, qty: qty, mult: mult,
           reward: reward, xp: qty * o.xp_per, crystal: crystal,
           at: now, expire: now + o.expire_hours * 3600000 };
}
function refreshOrders(st, cfg, now) {
  var want = G.order.count;
  var changed = false;
  for (var i = 0; i < st.orders.length; i++) {
    if (!st.orders[i] || st.orders[i].expire <= now) { st.orders[i] = newOrder(st, cfg, now, i); changed = true; }
  }
  while (st.orders.length < want) { st.orders.push(newOrder(st, cfg, now, st.orders.length)); changed = true; }
  if (st.orders.length > want) st.orders.length = want;
  if (changed) addLog(st, "商队送来新的订单", now);
}

/* ---------------- 天气 / 访客 / 跨日 ---------------- */
function dailyTick(st, cfg, env, now) {
  if (st.last_day === env.date) return;
  var diff = dayNum(env.date) - dayNum(st.last_day);
  st.stats.streak = (diff === 1) ? st.stats.streak + 1 : 1;
  st.stats.days++;
  st.last_day = env.date;
  st.daily = { harvest: 0, coins: 0, orders: 0 };
  addLog(st, "第 " + st.stats.days + " 天 · 连续照看 " + st.stats.streak + " 天", now);
  if (diff > 1) addLog(st, "离开了 " + diff + " 天，田里的东西都还好好长着", now);
  checkAch(st, cfg, now);
}
function visitorTick(st, cfg, env, now) {
  if (st.visitor_day === env.date) return;
  var p = 0.42 + cfg.visitorBonus + env.weather.rv;
  if ((hash(env.date + "|v") % 1000) / 1000 >= p) { st.visitor_day = env.date; st.visitor_id = ""; return; }
  var pool = [], i;
  for (i = 0; i < G.visitors.length; i++) {
    var v = G.visitors[i];
    if (v.lv > st.level) continue;
    if (v.rare && env.weather.rv + cfg.visitorBonus < 0.08) continue;
    var w = Math.max(1, num(v.w, 10) + (v.rare ? Math.round((env.weather.rv + cfg.visitorBonus) * 60) : 0));
    for (var j = 0; j < w; j++) pool.push(v);
  }
  if (!pool.length) { st.visitor_day = env.date; st.visitor_id = ""; return; }
  var pick = pool[rint(st, pool.length)];
  st.visitor_day = env.date;
  st.visitor_id = pick.id;
  st.visitor_claimed = false;
  addLog(st, "访客「" + pick.n + "」来了： " + pick.d, now);
  notify(st, cfg, "vis_" + env.date + "_" + pick.id, "有客来访：" + pick.n, pick.d + "，去牧场页接待一下吧。");
}

/* ---------------- 主结算 ---------------- */
function qualityOf(G, lateMin) {
  var q = G.quality;
  for (var i = 0; i < q.length; i++) if (q[i].until < 0 || lateMin < q[i].until) return q[i];
  return q[q.length - 1];
}
function plotEnd(plot, G, st, env, cfg) {
  var c = byId(G.crops, plot.crop);
  if (!c) return 0;
  return plot.at + c.m * 60000 * plot.gm;
}
function settle(st, cfg, env, now) {
  var eff = Math.min(now, st.last_settle + cfg.offlineMs);
  var dt = Math.max(0, eff - st.last_settle);
  var i, a, c, n;

  /* 图鉴：天气 */
  if (!st.dex.w[env.weather.id]) { st.dex.w[env.weather.id] = 1; addLog(st, "图鉴 +1：" + env.weather.n + "天", now); }

  /* 动物：按间隔批量结算，饲料决定能否产出 */
  var prod = 0;
  for (i = 0; i < st.animals.length; i++) {
    a = st.animals[i];
    var def = byId(G.animals, a.id);
    if (!def) continue;
    var interval = Math.max(60000, Math.round(def.m * 60000 * cfg.growTech * env.weather.gm * cfg.growBase));
    if (!isFinite(a.at)) a.at = st.last_settle;
    n = Math.floor((eff - a.at) / interval);
    if (n <= 0) continue;
    var maxN = Math.max(1, Math.floor(cfg.offlineMs / interval));
    if (n > maxN) { a.at = eff - interval * maxN; n = maxN; }
    var did = 0;
    for (var q = 0; q < n; q++) {
      if (st.feed < def.f) {
        if (cfg.autoFeed && st.coins >= def.f * 2) {
          st.coins -= def.f * 2; st.feed += def.f;
        } else break;
      }
      st.feed -= def.f;
      did++;
    }
    if (did > 0) {
      var val = Math.round(def.p * def.y * did * cfg.feedTech);
      bagAdd(st, cfg, "ap_" + def.id, def.y * did, val);
      st.stats.prod += did;
      prod += def.y * did;
      a.at += did * interval;
    }
    /* 离线超过上限时（eff < now），把产出锚点推进到 now，跳过超限时段，
       避免刷新/重开时把同一段离线时间重复结算 */
    if (eff < now) a.at = now;
    else if (a.at > now) a.at = now;
  }
  if (prod > 0) addLog(st, "动物产出 " + prod + " 件，已放进仓库", now);

  /* 订单刷新 */
  refreshOrders(st, cfg, now);
  dailyTick(st, cfg, env, now);
  visitorTick(st, cfg, env, now);

  /* 成熟提醒（合并成一条，按日期 + 成熟格数去重） */
  var ready = 0;
  for (i = 0; i < cfg.plotsCap; i++) {
    var p = st.plots[i];
    if (p && plotEnd(p, G, st, env, cfg) <= now) ready++;
  }
  if (ready > 0) {
    notify(st, cfg, "ripe_" + env.date + "_" + ready + "_" + st.stats.harvest, "有 " + ready + " 格作物可以收了",
      "去牧场页点成熟的田，或按「一键收获」。放久了品质会稍微降一点，但不会枯死。");
  }
  st.last_settle = now;
  checkAch(st, cfg, now);
  if (dt > 0) st.last_event = "已结算 " + (dt < 60000 ? "刚刚" : Math.round(dt / 60000) + " 分钟") + " 的牧场变化";
}

/* ---------------- 动作 ---------------- */
function cropOf(st, G, id) { return byId(G.crops, id); }
function canPlant(st, cfg, env, crop) {
  if (!crop) return "没有选中作物";
  if (crop.l > st.level) return "需要牧场 " + crop.l + " 级";
  if (!env.inSeason(crop)) return "不是当季作物（需玻璃温室）";
  if (st.coins < crop.d && st.free_seeds <= 0) return "金币不够买种子";
  return "";
}
function plant(st, cfg, env, idx, now) {
  if (idx < 0 || idx >= cfg.plotsCap) return "这块田还没开垦";
  if (st.plots[idx]) return "这格已经种了东西";
  var crop = cropOf(st, G, st.sel_crop);
  var err = canPlant(st, cfg, env, crop);
  if (err) return err;
  if (st.free_seeds > 0) st.free_seeds--;
  else st.coins -= crop.d;
  st.plots[idx] = { crop: crop.id, at: now, gm: env.growMul, water: cfg.autoWater || env.weather.id === "rain", fert: cfg.autoFert };
  return "播下「" + crop.n + "」，约 " + Math.round(crop.m * env.growMul) + " 分钟成熟";
}
function harvestOne(st, cfg, env, idx, now) {
  var p = st.plots[idx];
  if (!p) return { msg: "这格是空的", got: 0 };
  var end = plotEnd(p, G, st, env, cfg);
  if (end > now) return { msg: "还没熟，再等 " + Math.max(1, Math.ceil((end - now) / 60000)) + " 分钟", got: 0 };
  var crop = byId(G.crops, p.crop);
  if (!crop) { st.plots[idx] = null; return { msg: "清掉了一格未知作物", got: 0 }; }
  var late = (now - end) / 60000;
  var q = qualityOf(G, late);
  var mul = env.priceMul * env.seasonBonus(crop) * q.m * (p.water ? 1.06 : 1) * (p.fert ? 1.12 : 1);
  var value = Math.max(1, Math.round(crop.p * mul));
  var got = bagAdd(st, cfg, crop.id, 1, value);
  st.plots[idx] = null;
  st.stats.harvest++; st.daily.harvest++;
  var crystal = 0;
  if (q.id === "perfect") {
    st.stats.perfect++;
    /* 完美收获：有概率掉少量水晶（额外奖励，不影响正常记录） */
    var cc = num(G.meta && G.meta.perfect_crystal_chance, 0.5);
    if (cc > 0 && (rnd(st) % 100) < Math.round(cc * 100)) {
      crystal = 1;
      st.crystals += crystal; st.stats.crystals += crystal;
    }
  }
  if (crop.r) st.stats.rare++;
  st.dex.c[crop.id] = 1;
  gainXp(st, cfg, crop.x * cfg.xpMul * q.m, now);
  var hmsg = "收获「" + crop.n + "」· " + q.n + " · 估值 " + fmt(value) + " 金";
  if (crystal > 0) hmsg += " · 掉落 " + crystal + " 枚水晶";
  return { msg: hmsg, got: got, rare: crop.r, value: value, crystal: crystal };
}
function act(st, id, cfg, env, input, now) {
  var set = input.settings || {};
  var m, i, u, lv, cost, def, res;

  /* 切页与翻页 */
  if (id.indexOf("tab_") === 0) {
    var t = id.slice(4);
    if (byId(G.tabs, t)) { st.tab = t; st.page = 0; return "切换到「" + byId(G.tabs, t).n + "」"; }
    return "未知页面";
  }
  if (id === "page_prev") { st.page = Math.max(0, st.page - 1); return "上一页"; }
  if (id === "page_next") { st.page++; return "下一页"; }

  /* 选种 */
  if (id.indexOf("sel_") === 0) {
    var cid = id.slice(4);
    var cr = byId(G.crops, cid);
    if (!cr) return "未知作物";
    st.sel_crop = cid;
    return "选中「" + cr.n + "」· " + cr.tip + "（去牧场页点空田播种）";
  }

  /* 田地：空则播种，熟则收获，未熟则可用水晶催熟 */
  if (id.indexOf("plot_") === 0) {
    var idx = num(id.slice(5), -1);
    if (idx < 0 || idx >= cfg.plotsCap) return "这块田还没开垦";
    if (!st.plots[idx]) return plant(st, cfg, env, idx, now);
    var pp = st.plots[idx];
    var pend = plotEnd(pp, G, st, env, cfg);
    if (pend <= now) {
      res = harvestOne(st, cfg, env, idx, now);
      if (res.rare) notify(st, cfg, "rare_" + st.stats.rare, "稀有作物收成！", "「" + itemName(G, st.sel_crop) + "」这类稀有作物已收入图鉴。");
      checkAch(st, cfg, now);
      return res.msg;
    }
    /* 未熟：催熟水晶按剩余时间计算（每 30 分钟 1 水晶，不足按 1 计） */
    var leftMin = Math.max(1, Math.ceil((pend - now) / 60000));
    var rushMin = num(G.meta && G.meta.rush_minutes, 30);
    var rushCost = Math.max(1, Math.ceil(leftMin / rushMin));
    if (st.crystals < rushCost) return "还没熟，再等 " + leftMin + " 分钟（催熟需 " + rushCost + " 水晶，每 " + rushMin + " 分钟 1 水晶）";
    st.crystals -= rushCost;
    var cc = byId(G.crops, pp.crop);
    /* 把播种时间前移，使结束时间 = now，作物即刻成熟 */
    var cc_grow = (cc ? cc.m * 60000 * (pp.gm || 1) : pend - pp.at);
    st.plots[idx].at = now - cc_grow;
    addLog(st, "用 " + rushCost + " 枚水晶催熟了「" + (cc ? cc.n : "作物") + "」", now);
    res = harvestOne(st, cfg, env, idx, now);
    return "催熟成功（-" + rushCost + " 水晶） · " + res.msg;
  }

  /* 点击其他区域（空白处）：取消待确认的铲除/更换 */
  if (id === "cancel_pending" || id === "cancel_dig" || id === "cancel_swap") {
    if (st.dig_pending >= 0) { st.dig_pending = -1; return "已取消铲除"; }
    if (st.swap_pending >= 0) { st.swap_pending = -1; return "已取消更换"; }
    return "没有待确认的操作";
  }

  /* 点铲除按钮：首次=选中待确认；若已是待确认态再点=确认铲除 */
  if (id.indexOf("digpick_") === 0) {
    var didx = num(id.slice(8), -1);
    if (didx < 0 || didx >= cfg.plotsCap) return "这块田还没开垦";
    if (!st.plots[didx]) { st.dig_pending = -1; return "这格本来就是空的"; }
    var dc = byId(G.crops, st.plots[didx].crop);
    if (st.dig_pending === didx) {
      /* 二次点击 = 确认铲除 */
      st.plots[didx] = null;
      st.dig_pending = -1;
      addLog(st, "铲掉了「" + (dc ? dc.n : "未知作物") + "」", now);
      return "已铲除「" + (dc ? dc.n : "未知作物") + "」，可以重新播种";
    }
    st.dig_pending = didx;
    return "已选中第 " + (didx + 1) + " 格「" + (dc ? dc.n : "作物") + "」，再点一次铲子确认铲除（点其他区域可取消）";
  }

  /* 点击其他区域：取消待更换动物 */
  if (id === "cancel_swap") {
    if (st.swap_pending < 0) return "没有待更换的动物";
    st.swap_pending = -1;
    return "已取消更换";
  }

  /* 点已养动物棚位：首次=选中待更换；再点同一只=确认放生（退一半领养费） */
  if (id.indexOf("swappick_") === 0) {
    var sidx = num(id.slice(9), -1);
    if (sidx < 0 || sidx >= st.animals.length) return "这个棚位没有动物";
    var sa = st.animals[sidx];
    var sdef = byId(G.animals, sa.id);
    if (st.swap_pending === sidx) {
      /* 二次点击 = 确认放生，退还 50% 领养费 */
      var refund = Math.round((sdef ? sdef.cost : 0) / 2);
      st.animals.splice(sidx, 1);
      st.swap_pending = -1;
      if (refund > 0) { st.coins += refund; st.stats.coins += refund; }
      addLog(st, "放生了「" + (sdef ? sdef.n : "动物") + "」" + (refund ? "，退还 " + fmt(refund) + " 金" : ""), now);
      return "已放生「" + (sdef ? sdef.n : "动物") + "」" + (refund ? "，退还 " + fmt(refund) + " 金，可去工坊领养新的" : "");
    }
    st.swap_pending = sidx;
    return "已选中「" + (sdef ? sdef.n : "动物") + "」，再点一次确认放生（退一半领养费，点其他区域取消）";
  }

  /* 一键收获 */
  if (id === "harvest") {
    var got = 0, val = 0, cnt = 0;
    for (i = 0; i < cfg.plotsCap; i++) {
      if (!st.plots[i]) continue;
      res = harvestOne(st, cfg, env, i, now);
      if (res.got) { got += res.got; val += res.value; cnt++; }
    }
    if (!cnt) return "还没有成熟的作物";
    checkAch(st, cfg, now);
    st.confetti = true;
    return "一键收获 " + cnt + " 格 · 估值 " + fmt(val) + " 金，去「出售」变现";
  }

  /* 出售仓库全部 */
  if (id === "sell") {
    var v = bagValue(st), c2 = bagCount(st);
    if (c2 <= 0) return "仓库是空的，先去收获或等动物产出";
    st.bag = {};
    st.coins += v; st.stats.coins += v; st.daily.coins += v;
    gainXp(st, cfg, Math.round(v / 40) * cfg.xpMul, now);
    checkAch(st, cfg, now);
    st.confetti = true;
    return "出售 " + c2 + " 件 · 收入 " + fmt(v) + " 金";
  }

  /* 买饲料 */
  if (id === "feed") {
    var amount = 20, price = 40;
    if (st.coins < price) return "买 20 份饲料要 40 金，金币不够";
    st.coins -= price; st.feed += amount;
    return "买入 20 份饲料（现有 " + st.feed + " 份）";
  }

  /* 购买升级 */
  if (id.indexOf("buy_") === 0) {
    var uid = id.slice(4);
    u = byId(G.upgrades, uid);
    if (!u) return "未知设施";
    lv = upLevel(st, uid);
    if (st.level < u.l) return "需要牧场 " + u.l + " 级";
    if (lv >= u.mx) return "已经升满了";
    cost = upgradeCost(G, u, lv);
    if (st.coins < cost) return "还差 " + fmt(cost - st.coins) + " 金";
    st.coins -= cost;
    st.up[uid] = lv + 1;
    st.stats.upgrades++;
    gainXp(st, cfg, 12 + cost / 20, now);
    addLog(st, "建成「" + u.n + "」Lv." + (lv + 1) + " · 花费 " + fmt(cost) + " 金", now);
    checkAch(st, cfg, now);
    st.confetti = true;
    return "「" + u.n + "」升到 Lv." + (lv + 1) + " · " + u.d;
  }

  /* 购买动物 */
  if (id.indexOf("animal_") === 0) {
    var aid = id.slice(7);
    def = byId(G.animals, aid);
    if (!def) return "未知动物";
    if (st.level < def.l) return "需要牧场 " + def.l + " 级";
    if (st.animals.length >= cfg.animalCap) return "动物棚满了，去工坊升级";
    if (st.coins < def.cost) return "还差 " + fmt(def.cost - st.coins) + " 金";
    st.coins -= def.cost;
    st.animals.push({ id: aid, at: now });
    st.dex.a[aid] = 1;
    gainXp(st, cfg, def.x, now);
    addLog(st, "「" + def.n + "」住进了动物棚", now);
    checkAch(st, cfg, now);
    st.confetti = true;
    return "「" + def.n + "」入住 · 每 " + def.m + " 分钟产 " + def.y + " 份" + def.pn;
  }

  /* 接待访客 */
  if (id === "greet") {
    var v = byId(G.visitors, st.visitor_id);
    if (!v || st.visitor_claimed) return "现在没有等着接待的访客";
    st.visitor_claimed = true;
    st.stats.visitors++; st.greeted++;
    st.dex.v[v.id] = 1;
    var gift = "";
    if (v.gift === "coins") { st.coins += v.amt; st.stats.coins += v.amt; gift = fmt(v.amt) + " 金"; }
    else if (v.gift === "feed") { st.feed += v.amt; gift = v.amt + " 份饲料"; }
    else if (v.gift === "seeds") { st.free_seeds += 3; gift = "3 张免单种子券"; }
    else if (v.gift === "crystals") { st.crystals += v.amt; st.stats.crystals += v.amt; gift = v.amt + " 枚水晶"; }
    else if (v.gift === "xp") { gainXp(st, cfg, v.amt, now); gift = v.amt + " 经验"; }
    addLog(st, "接待「" + v.n + "」· 收到 " + gift, now);
    checkAch(st, cfg, now);
    st.confetti = true;
    return "接待「" + v.n + "」· 收到 " + gift;
  }

  /* 刷新订单（花水晶换一批全新订单） */
  if (id === "order_refresh") {
    var rc = Math.max(1, num(G.order && G.order.refresh_cost, 2));
    if (st.crystals < rc) return "刷新订单需要 " + rc + " 枚水晶，当前只有 " + st.crystals + " 枚";
    st.crystals -= rc;
    for (var oi2 = 0; oi2 < st.orders.length; oi2++) {
      st.orders[oi2] = newOrder(st, cfg, now, oi2);
    }
    addLog(st, "花 " + rc + " 枚水晶刷新了整批订单", now);
    return "已花 " + rc + " 枚水晶刷新订单，商队送来了新的一批";
  }

  /* 交付订单 */
  if (id.indexOf("deliver_") === 0) {
    var oi = num(id.slice(8), -1);
    var o = st.orders[oi];
    if (!o) return "订单不存在";
    if (o.expire <= now) return "这张订单已过期";
    if (bagQty(st, o.key) < o.qty) return "仓库里「" + itemName(G, o.key) + "」还差 " + (o.qty - bagQty(st, o.key)) + " 件";
    bagTake(st, o.key, o.qty);
    st.coins += o.reward; st.stats.coins += o.reward; st.daily.coins += o.reward;
    st.stats.orders++; st.daily.orders++;
    st.crystals += o.crystal; st.stats.crystals += o.crystal;
    gainXp(st, cfg, o.xp * cfg.xpMul, now);
    st.orders[oi] = newOrder(st, cfg, now, oi);
    addLog(st, "交付订单 · " + itemName(G, o.key) + "×" + o.qty + " → " + fmt(o.reward) + " 金", now);
    checkAch(st, cfg, now);
    st.confetti = true;
    return "订单完成 · +" + fmt(o.reward) + " 金 +" + o.xp + " 经验" + (o.crystal ? " +1 水晶" : "");
  }

  /* 重开（保留图鉴与成就之外的进度重置） */
  if (id === "reset") {
    st.tab = "farm"; st.page = 0;
    return "已在「牧场」页 · 数据可在已安装菜单导出备份";
  }
  return "未知操作：" + short(id, 20);
}

/* ---------------- 画布 ---------------- */
var THEMES = {
  /* 结构色用宿主语义令牌，自动跟随岛仔明暗主题；强调色固定为牧场绿。 */
  meadow: { bg: "$bg", card: "$card", ink: "$text", muted: "$muted", line: "$track",
            accent: "#5E9E6B", accent2: "#8FCB9B", track: "$track", gold: "#E0AE3C",
            warn: "#D9735B", danger: "#E0524D", soft: "$card", head: "#3F7D53", crystal: "#7FB8F5" }
};
var N = [], P = {};

/* ---------------- 矢量图标库 ----------------
 * 用 SVG path 画相关物品的示意图标，替换原来的汉字占位。
 * 所有 path 以 24×24 viewBox 设计，icon() 负责居中缩放到 (cx,cy) 半径 s。
 */
var ICONS = {
  /* 作物 */
  luobo:   { p: "M12 2C15 4 16 7 16 10C16 12 15 14 12 16C9 14 8 12 8 10C8 7 9 4 12 2Z", q: "M9 14C7 18 8 20 12 21C16 20 17 18 15 14" },
  xiaomai: { p: "M12 2C12 6 11 9 11 12M12 2C12 6 13 9 13 12M8 5C11 6 13 8 14 12M16 5C13 6 11 8 10 12", q: "M12 12V20M12 12C11 14 11 16 11 18M12 12C13 14 13 16 13 18" },
  baicai:  { p: "M12 3C6 3 5 9 5 13C5 18 8 20 12 20C16 20 19 18 19 13C19 9 18 3 12 3Z" },
  fanqie:  { p: "M12 5C7 5 5 10 5 14C5 18 8 20 12 20C16 20 19 18 19 14C19 10 17 5 12 5Z", q: "M12 5V3M12 5C10 4 9 3 8 3" },
  caomei:  { p: "M12 4C6 4 4 9 4 13C4 17 8 21 12 21C16 21 20 17 20 13C20 9 18 4 12 4Z", q: "M12 2C11 3 10 3 9 2M12 2C13 3 14 3 15 2" },
  yumi:    { p: "M12 2C12 7 10 10 9 14M12 2C12 7 14 10 15 14M8 16C8 20 16 20 16 16C16 13 12 12 8 16Z" },
  nangua:  { p: "M12 4C6 4 4 9 4 13C4 18 9 21 12 21C15 21 20 18 20 13C20 9 18 4 12 4Z" },
  lanmei:  { p: "M12 5C8 5 6 8 6 11C6 14 9 16 12 16C15 16 18 14 18 11C18 8 16 5 12 5Z", q: "M12 2V5" },
  mogu:    { p: "M12 8C6 8 4 11 4 13C4 16 8 17 12 17C16 17 20 16 20 13C20 11 18 8 12 8Z", q: "M9 17V20M15 17V20" },
  putao:   { p: "M8 8C5 8 4 10 4 12C4 14 5 15 7 15M10 10C9 11 8 12 8 14M12 8C10 7 8 7 6 8M16 8C19 8 20 10 20 12C20 14 19 15 17 15M14 10C15 11 16 12 16 14", q: "M12 3V7" },
  yinghua: { p: "M12 5C12 8 10 9 10 12M12 5C12 8 14 9 14 12M12 5C10 6 8 7 7 9M12 5C14 6 16 7 17 9M8 13C9 14 11 14 12 14C13 14 15 14 16 13", q: "M12 3V5" },
  xigua:   { p: "M12 6C5 6 3 12 3 15C3 19 7 21 12 21C17 21 21 19 21 15C21 12 19 6 12 6Z", q: "M12 8V19M8 12H16" },
  renshen: { p: "M12 3C12 7 11 9 9 11M12 3C12 7 13 9 15 11M9 11C8 15 9 18 12 20M15 11C16 15 15 18 12 20M12 20C10 19 8 18 7 16", q: "M12 3C11 5 11 6 10 8" },
  jinsui:  { p: "M12 2C12 6 11 9 11 13M12 2C12 6 13 9 13 13M7 6C10 7 12 9 13 13M17 6C14 7 12 9 11 13", q: "M12 13V20M12 13L10 19M12 13L14 19" },
  xingguo: { p: "M12 3L14 9L20 10L15 14L17 20L12 16L7 20L9 14L4 10L10 9Z" },
  yuehua:  { p: "M12 4C14 6 16 7 16 10C16 13 13 15 12 18M12 4C10 6 8 7 8 10C8 13 11 15 12 18", q: "M12 18C12 19 11 20 10 20M12 18C12 19 13 20 14 20" },
  /* 动物 */
  ji:      { p: "M12 4C8 4 6 7 6 10C6 12 7 13 8 14C8 16 7 18 5 19L7 21C9 20 10 19 11 19C12 21 14 21 15 19C16 19 17 20 19 21L21 19C19 18 18 16 18 14C19 13 20 12 20 10C20 7 16 4 12 4Z", q: "M10 8C10 9 11 9 11 8M15 8C15 9 16 9 16 8" },
  ya:      { p: "M6 6C9 5 11 6 12 8C13 6 15 5 18 6C19 8 19 10 18 12C18 15 16 17 12 18C8 17 6 15 6 12C5 10 5 8 6 6Z", q: "M12 18V21M10 21H14" },
  tu:      { p: "M12 5C8 5 6 8 6 11C6 13 7 14 9 15C9 17 8 19 8 20C11 19 13 19 16 20C16 19 15 17 15 15C17 14 18 13 18 11C18 8 16 5 12 5Z", q: "M9 7C8 5 8 3 9 2C10 3 11 5 11 7M15 7C16 5 16 3 15 2C14 3 13 5 13 7" },
  yang:    { p: "M12 4C7 4 5 8 5 11C5 13 7 15 9 16C9 18 8 20 8 21C11 20 13 20 16 21C16 20 15 18 15 16C17 15 19 13 19 11C19 8 17 4 12 4Z", q: "M10 7C9 6 8 6 7 6M14 7C15 6 16 6 17 6" },
  niu:     { p: "M8 5C5 5 4 8 5 11C6 13 8 14 9 15C9 18 8 20 7 21L17 21C16 20 15 18 15 15C16 14 18 13 19 11C20 8 19 5 16 5C14 5 12 6 12 8C12 6 10 5 8 5Z", q: "M10 8C10 9 11 9 11 8M15 8C15 9 16 9 16 8" },
  feng:    { p: "M12 5C12 8 10 10 8 12M12 5C12 8 14 10 16 12M8 12C8 16 12 19 16 19C18 19 19 18 19 16M16 12C16 16 12 17 9 15", q: "M12 3V5" },
  lu:      { p: "M12 5C9 5 7 8 8 11C9 13 10 14 12 15C14 14 15 13 16 11C17 8 15 5 12 5Z", q: "M12 5L9 3M12 5L15 3M9 3L8 1M15 3L16 1M12 5L12 3M8 11L5 10M16 11L19 10" },
  tuoniao: { p: "M12 6C9 6 7 9 8 12C9 14 10 15 12 16C14 15 15 14 16 12C17 9 15 6 12 6Z", q: "M12 16V20M10 20H14M11 7C10 6 9 6 8 7M13 7C14 6 15 6 16 7" },
  /* 设施 */
  plots:   { p: "M4 6H20V18H4Z M4 10H20 M4 14H20 M12 10V14" },
  water:   { p: "M5 9C8 6 10 6 12 9C14 6 16 6 19 9", q: "M6 13H18M7 17H17" },
  fert:    { p: "M6 8L18 8L16 16L8 16Z", q: "M12 4V8" },
  green:   { p: "M6 5H18V19H6Z", q: "M6 12H18M12 5V19" },
  barn:    { p: "M5 8L12 4L19 8V20H5Z", q: "M5 12H19M8 16H11" },
  autofeed:{ p: "M12 4C16 4 18 7 18 11C18 15 15 18 12 18C9 18 6 15 6 11C6 7 8 4 12 4Z", q: "M9 8C10 9 10 10 9 11M14 8C13 9 13 10 14 11" },
  pen:     { p: "M4 8H20V20H4Z M4 8L12 3L20 8 M8 20V12H16V20" },
  lab:     { p: "M9 3H15V10L19 16C19 18 18 20 16 20H8C6 20 5 18 5 16L9 10Z", q: "M9 13H15" },
  trade:   { p: "M4 7H20L17 11H7Z M4 14H20L17 18H7Z" },
  lens:    { p: "M9 5C13 5 16 8 16 12C16 16 13 19 9 19C5 19 2 16 2 12C2 8 5 5 9 5Z", q: "M15 15L21 21" },
  clock:   { p: "M12 4C16 4 20 8 20 12C20 16 16 20 12 20C8 20 4 16 4 12C4 8 8 4 12 4Z", q: "M12 8V12L15 14" },
  decor:   { p: "M12 4C13 6 15 7 17 7C15 9 14 11 12 12M12 4C11 6 9 7 7 7C9 9 10 11 12 12M12 12V20M8 16H16" },
  /* 天气 */
  sunny:   { p: "M12 4C16 4 20 8 20 12C20 16 16 20 12 20C8 20 4 16 4 12C4 8 8 4 12 4Z", q: "M12 1V3M12 21V23M1 12H3M21 12H23M4 4L6 6M18 18L20 20M20 4L18 6M6 18L4 20" },
  cloudy:  { p: "M7 15C4 15 3 12 5 10C6 8 9 8 10 10C11 8 14 7 16 8C18 9 18 12 16 13C17 14 17 16 15 17H7Z" },
  rain:    { p: "M7 12C4 12 3 9 5 7C6 5 9 5 10 7C11 5 14 4 16 5C18 6 18 9 16 10C17 11 17 13 15 14H7Z", q: "M8 16L7 18M12 16L11 18M16 16L15 18" },
  wind:    { p: "M4 9C6 7 8 8 8 10M4 9C3 10 3 11 4 12H18M16 15C17 14 19 15 18 17C17 19 15 18 16 16" },
  snow:    { p: "M7 12C4 12 3 9 5 7C6 5 9 5 10 7C11 5 14 4 16 5C18 6 18 9 16 10C17 11 17 13 15 14H7Z", q: "M12 16V21M10 18L14 18M11 20L13 20" },
  rainbow: { p: "M4 16C6 8 10 5 12 5C14 5 18 8 20 16", q: "M7 16C8 11 10 9 12 9C14 9 16 11 17 16M10 16C11 14 12 13 14 13" },
  /* 访客（人物头像） */
  visitor: { p: "M12 12C14 12 16 13 16 15V20H8V15C8 13 10 12 12 12Z M12 12C10 12 9 10 9 8C9 6 10 5 12 5C14 5 15 6 15 8C15 10 14 12 12 12Z" },
  /* 通用：对勾、铲子、刷新（均为开放路径，用描边绘制） */
  check:   { stroke: "M5 13L10 18L19 7" },
  shovel:  { stroke: "M5 19L14 10L16 8C18 6 21 6 21 9C21 12 18 13 16 11L15 10L6 19Z" },
  refresh: { stroke: "M20 12C20 7 16 3 11 3C7 3 4 5 2 8M2 8H6M2 8V4M4 12C4 17 8 21 13 21C17 21 20 19 22 16M22 16H18M22 16V20" }
};

/* 绘制一个矢量图标，居中于 (cx,cy)，图标最大边长 2*s（24 坐标系） */
function icon(ic, cx, cy, s, color, extra) {
  var d = ICONS[ic];
  if (!d) return null;
  var g = { group: [], translate: [cx - s, cy - s], scale: s / 12 };
  /* stroke 图标：纯描边（勾、叉等开放图形），不填充，避免开放路径被自动闭合 */
  if (d.stroke) {
    g.group.push({ path: d.stroke, stroke: color, width: 2.4 });
  } else {
    g.group.push({ path: d.p, fill: color });
    if (d.q) g.group.push({ path: d.q, stroke: color, width: 1.2 });
  }
  if (extra) for (var k in extra) g[k] = extra[k];
  N.push(g);
  return g;
}

function rect(x, y, w, h, fill, extra) {
  var o = { rect: [x, y, w, h], fill: fill };
  if (extra) for (var k in extra) o[k] = extra[k];
  N.push(o); return o;
}
function text(s, x, y, size, fill, extra) {
  var o = { text: s, at: [x, y], size: size, fill: fill };
  if (extra) for (var k in extra) o[k] = extra[k];
  N.push(o); return o;
}
function circle(cx, cy, r, fill, extra) {
  var o = { circle: [cx, cy, r], fill: fill };
  if (extra) for (var k in extra) o[k] = extra[k];
  N.push(o); return o;
}
function hit(x, y, w, h, action, hint) {
  var o = { rect: [x, y, w, h], fill: "#00000000", hit: { action: action } };
  if (hint) o.hover = { opacity: 1, lift: 1, hint: short(hint, 40) };
  N.push(o); return o;
}
function card(x, y, w, h, fill, extra) {
  return rect(x, y, w, h, fill || P.card, { r: 6, stroke: P.line, width: 1 });
}
function bar(x, y, w, h, pct, fill) {
  rect(x, y, w, h, P.track, { r: 2 });
  if (pct > 0) rect(x, y, Math.max(2, Math.round(w * clamp(pct, 0, 1))), h, fill || P.accent, { r: 2 });
}
function btn(x, y, w, h, label, action, sub, enabled) {
  var bg = enabled === false ? P.track : P.accent;
  rect(x, y, w, h, bg, { r: 6 });
  text(label, x + w / 2, y + (sub ? 13 : h / 2 + 4), 11,
       enabled === false ? P.muted : "#FFFFFF", { align: "center", weight: 700 });
  if (sub) text(sub, x + w / 2, y + h - 3, 8, enabled === false ? P.muted : "#FFFFFF", { align: "center", opacity: 0.85 });
  if (enabled !== false) hit(x, y, w, h, action, label);
}

function drawHeader(st, cfg, env, now) {
  /* 不再自绘整块不透明背景，交给宿主的卡片表面（surface:card）渲染；
     头部只放等级 + 经验条，用 $card 细条弱化分界，和岛仔原生界面融合。 */
  var title = "Lv." + st.level + " · " + titleOf(st.level);
  text(title, 10, 18, 13, P.ink, { weight: 700 });
  var need = needXp(G, st.level);
  bar(12, 28, 250, 7, st.xp / need, P.accent2);
  text(fmt(st.xp) + "/" + fmt(need), W - 12, 34, 10, P.muted, { align: "right" });

  var bagFull = bagCount(st) >= cfg.bagCap;
  var cells = [
    { x: 8, l: "金币", v: fmt(st.coins), c: P.gold },
    { x: 101, l: "水晶", v: fmt(st.crystals), c: P.crystal },
    { x: 194, l: "饲料", v: fmt(st.feed) + " 份", c: P.accent2 },
    { x: 287, l: "仓库", v: bagFull ? fmt(bagCount(st)) + " 件（已满）" : fmt(bagCount(st)) + " 件/" + fmt(bagValue(st)) + " 金", c: bagFull ? P.danger : P.warn }
  ];
  for (var i = 0; i < cells.length; i++) {
    var c = cells[i];
    card(c.x, 44, 90, 24);
    rect(c.x, 44, 3, 24, c.c, { r: 2 });
    text(c.l, c.x + 8, 53, 8, P.muted);
    text(c.v, c.x + 8, 63, 9, (bagFull && c.l === "仓库") ? P.danger : P.ink, { weight: 700 });
  }
  var v = byId(G.visitors, st.visitor_id);
  var envTxt = env.season.n + "季 · " + env.weather.n + "天 · " + env.date.slice(5);
  text(envTxt, 8, 80, 9, P.muted);
  /* 右侧：季节/天气轮换倒计时（换季、换天分别显示），比原来的连续天数更直观 */
  var cd = "换季 " + countdown(env.seasonSecLeft) + " · 换天 " + countdown(env.weatherSecLeft);
  if (v && !st.visitor_claimed) {
    text("访客：" + v.n, W - 8, 72, 9, P.warn, { align: "right", weight: 700 });
    text(cd, W - 8, 80, 8, P.muted, { align: "right" });
  } else {
    text(cd, W - 8, 80, 8, P.muted, { align: "right" });
  }
}
function drawTabs(st) {
  for (var i = 0; i < G.tabs.length; i++) {
    var t = G.tabs[i], x = 8 + i * 53, on = st.tab === t.id;
    rect(x, 88, 50, 20, on ? P.accent : P.card, { r: 5, stroke: on ? P.accent : P.line, width: 1 });
    text(t.n, x + 25, 102, 10, on ? "#FFFFFF" : P.muted, { align: "center", weight: on ? 700 : 400 });
    hit(x, 88, 50, 20, "tab_" + t.id, "查看" + t.n);
  }
}
function pager(st, total, per, y) {
  var pages = Math.max(1, Math.ceil(total / per));
  if (st.page >= pages) st.page = pages - 1;
  text("第 " + (st.page + 1) + "/" + pages + " 页", 193, y + 10, 9, P.muted, { align: "center" });
  if (st.page > 0) { rect(8, y, 40, 16, P.card, { r: 4, stroke: P.line, width: 1 }); text("上一页", 28, y + 11, 9, P.ink, { align: "center" }); hit(8, y, 40, 16, "page_prev"); }
  if (st.page < pages - 1) { rect(W - 48, y, 40, 16, P.card, { r: 4, stroke: P.line, width: 1 }); text("下一页", W - 28, y + 11, 9, P.ink, { align: "center" }); hit(W - 48, y, 40, 16, "page_next"); }
  return pages;
}
function rowHit(x, y, w, h, action, hint) { hit(x, y, w, h, action, hint); }

/* --- 牧场页 --- */
function drawFarm(st, cfg, env, now) {
  var i, x, y, p, c, end, pct, q;
  var readyN = 0;
  /* 待铲除/待更换确认态：铺一层透明「取消」热区覆盖内容空白区（tab 与 footer 按钮之外），
     点击其他区域即可取消。放在地块/动物棚 hit 之前 push，优先级最低，只有点到空白才命中。 */
  if (st.dig_pending >= 0 || st.swap_pending >= 0) {
    hit(0, 110, W, 196, "cancel_pending", "点击取消");
  }
  for (i = 0; i < cfg.plotsCap; i++) {
    p = st.plots[i];
    if (p && plotEnd(p, G, st, env, cfg) <= now) readyN++;
  }
  text("田地 " + cfg.plotsCap + " 格 · 成熟 " + readyN + " · 点空田播种 / 点熟田收获 / 点未熟田用水晶催熟", 8, 120, 9, P.muted);
  for (i = 0; i < G.meta.max_plots; i++) {
    x = 8 + i * 62; y = 126;
    var open = i < cfg.plotsCap;
    card(x, y, 57, 62, open ? P.card : P.soft);
    if (!open) {
      text("未开垦", x + 28, y + 28, 9, P.muted, { align: "center" });
      text("工坊升级", x + 28, y + 43, 8, P.muted, { align: "center" });
      continue;
    }
    p = st.plots[i];
    var pendTip = p ? plotEnd(p, G, st, env, cfg) : 0;
    var tipLeft = p && pendTip > now ? Math.max(1, Math.ceil((pendTip - now) / 60000)) : 0;
    var tipRushMin = num(G.meta && G.meta.rush_minutes, 30);
    var tipCost = tipLeft ? Math.max(1, Math.ceil(tipLeft / tipRushMin)) : 0;
    /* 地块主体 hit 先 push（数组靠前），铲除按钮 hit 后 push（靠后），
       宿主命中按正序、后者覆盖前者，铲除按钮才能优先命中 */
    rowHit(x, y, 57, 62, "plot_" + i, p ? (pendTip <= now ? "点击收获" : (st.crystals > 0 ? "点击催熟（" + tipCost + " 水晶）" : "还没成熟，催熟需 " + tipCost + " 水晶")) : "在这格播下选中作物");
    if (!p) {
      rect(x + 8, y + 10, 41, 28, P.track, { r: 4 });
      text("＋", x + 28, y + 30, 16, P.muted, { align: "center" });
      text("播种", x + 28, y + 50, 9, P.muted, { align: "center" });
    } else {
      c = byId(G.crops, p.crop);
      if (!c) { text("?", x + 28, y + 30, 16, P.muted, { align: "center" }); }
      else {
        end = plotEnd(p, G, st, env, cfg);
        pct = clamp((now - p.at) / Math.max(1, end - p.at), 0, 1);
        var ripe = pct >= 1;
        /* 背景用淡色作物色块区分，图标改用墨色（ink）保证和底色强对比，一眼看清是什么 */
        rect(x + 6, y + 6, 45, 28, c.c, { r: 4, opacity: 0.18 });
        icon(c.ic || c.id, x + 28, y + 20, 13, P.ink);
        text(c.n, x + 28, y + 38, 8, P.ink, { align: "center", weight: 700 });
        bar(x + 6, y + 43, 45, 4, pct, ripe ? P.gold : P.accent);
        if (ripe) {
          q = qualityOf(G, (now - end) / 60000);
          text(q.n + " · 可收", x + 28, y + 56, 9, q.c || P.gold, { align: "center", weight: 700 });
        } else {
          text("剩 " + Math.max(1, Math.ceil((end - now) / 60000)) + " 分", x + 28, y + 56, 9, P.muted, { align: "center" });
        }
        /* 右上角铲除按钮：首次点=选中待确认，再点=确认铲除 */
        var pending = st.dig_pending === i;
        if (pending) {
          /* 待确认态：红框高亮整格 + 底部红条提示"确认铲除" */
          rect(x + 1, y + 1, 55, 60, P.warn, { r: 6, stroke: P.warn, width: 1.5, opacity: 0.12 });
        }
        rect(x + 40, y + 2, 15, 15, pending ? P.warn : P.track, { r: 4, stroke: pending ? P.warn : P.line, width: 1 });
        icon("shovel", x + 47.5, y + 9.5, 6, pending ? "#FFFFFF" : P.warn);
        if (pending) {
          rect(x + 4, y + 52, 49, 9, P.warn, { r: 3 });
          text("确认铲除", x + 28, y + 58, 8, "#FFFFFF", { align: "center", weight: 700 });
        }
        hit(x + 40, y + 2, 15, 15, "digpick_" + i, pending ? "再点一次确认铲除" : "点此铲除「" + c.n + "」");
      }
    }
  }
  /* 动物棚 */
  text("动物棚 " + st.animals.length + "/" + cfg.animalCap + " · 点已养动物可更换 · 自动产出进仓库，消耗饲料", 8, 200, 9, P.muted);
  for (i = 0; i < cfg.animalCap; i++) {
    x = 8 + i * 62; y = 206;
    card(x, y, 57, 40);
    var a = st.animals[i];
    if (!a) {
      text("空位", x + 28, y + 18, 9, P.muted, { align: "center" });
      text("去工坊领养", x + 28, y + 31, 8, P.muted, { align: "center" });
      rowHit(x, y, 57, 40, "shop_animal", "去工坊领养动物");
      continue;
    }
    var d = byId(G.animals, a.id);
    if (!d) continue;
    var interval = Math.max(60000, Math.round(d.m * 60000 * cfg.growTech * env.weather.gm * cfg.growBase));
    var left = Math.max(0, Math.ceil((a.at + interval - now) / 60000));
    var swapping = st.swap_pending === i;
    if (swapping) rect(x + 1, y + 1, 55, 38, P.warn, { r: 5, stroke: P.warn, width: 1.5, opacity: 0.12 });
    rect(x + 5, y + 5, 22, 22, d.c, { r: 11, opacity: 0.30 });
    icon(d.ic || d.id, x + 16, y + 16, 9, d.c);
    text(d.n.slice(0, 3), x + 30, y + 16, 9, P.ink, { weight: 700 });
    if (swapping) {
      rect(x + 28, y + 22, 27, 14, P.warn, { r: 4 });
      text("放生", x + 41, y + 32, 8, "#FFFFFF", { align: "center", weight: 700 });
    } else {
      text(left <= 0 ? "即将产出" : "剩 " + left + " 分", x + 30, y + 29, 8, P.muted);
    }
    bar(x + 5, y + 33, 47, 3, clamp((now - a.at) / interval, 0, 1), d.c);
    rowHit(x, y, 57, 40, "swappick_" + i, swapping ? "再点一次确认放生（退一半领养费）" : "点此更换「" + d.n + "」");
  }
  /* 访客 / 提示 */
  var v = byId(G.visitors, st.visitor_id);
  y = 252;
  card(8, y, W - 16, 44, P.soft);
  if (v && !st.visitor_claimed) {
    circle(28, y + 22, 13, P.gold, { opacity: 0.35 });
    icon("visitor", 28, y + 22, 10, P.gold);
    text("访客 " + v.n + " · " + v.d, 50, y + 18, 10, P.ink, { weight: 700 });
    text("点右侧接待领取礼物，每天最多一位访客", 50, y + 33, 9, P.muted);
    btn(W - 76, y + 9, 60, 26, "接待", "greet", "", true);
  } else {
    text("今日提示", 18, y + 15, 9, P.muted);
    var tip = env.season.tip + " · " + env.weather.tip + "。收成进仓库，「出售」变现，「订单」溢价更高。";
    /* 提示文案自动换行为两行，完整显示，不被右侧按钮与卡片边界裁切 */
    var tipLines = wrapText(tip, W - 32, 10);
    for (var tl = 0; tl < tipLines.length && tl < 2; tl++) {
      text(tipLines[tl], 18, y + 29 + tl * 12, 10, P.ink);
    }
  }
}

/* --- 播种页 --- */
function drawSeed(st, cfg, env, now) {
  var sel = byId(G.crops, st.sel_crop) || G.crops[0];
  card(8, 112, W - 16, 32, P.soft);
  circle(28, 128, 12, sel.c, { opacity: 0.20 });
  icon(sel.ic || sel.id, 28, 128, 9, sel.c);
  text("当前选中 " + sel.n + " · " + short(sel.tip, 24), 46, 124, 10, P.ink, { weight: 700 });
  var gm = Math.round(sel.m * env.growMul);
  text("成熟 " + gm + " 分 · 售价 " + sel.p + " · 种子 " + sel.d + " 金 · 经验 " + sel.x +
       (sel.s ? " · " + (byId(G.seasons, sel.s) || { n: "?" }).n + "季" : " · 四季") +
       (sel.r ? " · 稀有" : ""), 46, 138, 9, P.muted);
  var per = 5, start = st.page * per, list = G.crops.slice(start, start + per);
  for (var i = 0; i < list.length; i++) {
    var c = list[i], y = 148 + i * 28;
    var unlocked = c.l <= st.level;
    var seasonOk = env.inSeason(c);
    var on = c.id === st.sel_crop;
    card(8, y, W - 16, 26, on ? P.track : P.card);
    if (on) {
      rect(8, y, W - 16, 26, P.track, { r: 6, stroke: P.line, width: 1 });
      rect(8, y, 3, 26, P.accent, { r: 2 });
    }
    rect(12, y + 4, 18, 18, c.c, { r: 4, opacity: unlocked ? 0.22 : 0.08 });
    icon(c.ic || c.id, 21, y + 13, 8, unlocked ? c.c : P.muted);
    text(c.n + (on ? " ✓" : ""), 36, y + 12, 10, unlocked ? P.ink : P.muted, { weight: on ? 700 : 400 });
    text(short(c.tip, 22), 36, y + 23, 8, P.muted);
    text(c.m + "分", 232, y + 17, 9, P.muted, { align: "right" });
    text(fmt(c.p) + "金", 282, y + 17, 9, P.gold, { align: "right", weight: 700 });
    var tag = !unlocked ? "Lv." + c.l : (!seasonOk ? "非当季" : (c.r ? "稀有" : "可种"));
    text(tag, W - 14, y + 17, 9, (unlocked && seasonOk) ? P.accent : P.warn, { align: "right", weight: 700 });
    rowHit(8, y, W - 16, 26, "sel_" + c.id, "选中" + c.n + "后去牧场页点空田");
  }
  pager(st, G.crops.length, per, 290);
}

/* --- 工坊页 --- */
function drawShop(st, cfg, env, now) {
  if (st.shop_tab !== "animal") st.shop_tab = "up";
  var isUp = st.shop_tab === "up";
  rect(8, 112, 62, 20, isUp ? P.accent : P.card, { r: 5, stroke: isUp ? P.accent : P.line, width: 1 });
  text("设施升级", 39, 126, 10, isUp ? "#FFFFFF" : P.muted, { align: "center" });
  hit(8, 112, 62, 20, "shop_up");
  rect(74, 112, 62, 20, !isUp ? P.accent : P.card, { r: 5, stroke: !isUp ? P.accent : P.line, width: 1 });
  text("领养动物", 105, 126, 10, !isUp ? "#FFFFFF" : P.muted, { align: "center" });
  hit(74, 112, 62, 20, "shop_animal");
  text(isUp ? "点击购买 · 价格随等级递增" : "点击领养 · 需要饲料才会产出", W - 8, 126, 9, P.muted, { align: "right" });
  var per = 5;
  if (isUp) {
    var start = st.page * per, list = G.upgrades.slice(start, start + per);
    for (var i = 0; i < list.length; i++) {
      var u = list[i], y = 136 + i * 30;
      var lv = upLevel(st, u.id), full = lv >= u.mx, lock = st.level < u.l;
      var cost = full ? 0 : upgradeCost(G, u, lv);
      var can = !full && !lock && st.coins >= cost;
      card(8, y, W - 16, 28, can ? P.card : P.soft);
      rect(12, y + 5, 18, 18, can ? P.accent : P.track, { r: 4, opacity: 0.25 });
      icon(u.ic, 21, y + 14, 8, can ? P.accent : P.muted);
      text(u.n + "  Lv." + lv + "/" + u.mx, 36, y + 12, 10, lock ? P.muted : P.ink, { weight: 700 });
      text(short(u.d, 26), 36, y + 24, 8, P.muted);
      text(full ? "已满级" : (lock ? "Lv." + u.l + " 解锁" : fmt(cost) + " 金"), W - 12, y + 18, 10,
           full ? P.muted : (can ? P.gold : P.warn), { align: "right", weight: 700 });
      if (can) rowHit(8, y, W - 16, 28, "buy_" + u.id, "购买 " + u.n + " Lv." + (lv + 1));
    }
    pager(st, G.upgrades.length, per, 290);
  } else {
    var s2 = st.page * per, l2 = G.animals.slice(s2, s2 + per);
    for (var j = 0; j < l2.length; j++) {
      var a = l2[j], yy = 136 + j * 30;
      var lock2 = st.level < a.l, full2 = st.animals.length >= cfg.animalCap;
      var can2 = !lock2 && !full2 && st.coins >= a.cost;
      card(8, yy, W - 16, 28, can2 ? P.card : P.soft);
      rect(12, yy + 5, 18, 18, a.c, { r: 9, opacity: can2 ? 0.35 : 0.12 });
      icon(a.ic || a.id, 21, yy + 14, 8, can2 ? a.c : P.muted);
      text(a.n + (st.dex.a[a.id] ? " · 已收录" : ""), 36, yy + 12, 10, lock2 ? P.muted : P.ink, { weight: 700 });
      text(a.m + "分产 " + a.y + " 份" + a.pn + " · 饲料 " + a.f + "/次 · 单价 " + a.p,
           36, yy + 24, 8, P.muted);
      text(full2 ? "棚满" : (lock2 ? "Lv." + a.l : fmt(a.cost) + " 金"), W - 12, yy + 18, 10,
           can2 ? P.gold : P.warn, { align: "right", weight: 700 });
      if (can2) rowHit(8, yy, W - 16, 28, "animal_" + a.id, "领养 " + a.n);
    }
    pager(st, G.animals.length, per, 290);
  }
}

/* --- 订单页 --- */
function drawOrders(st, cfg, env, now) {
  var rc = Math.max(1, num(G.order && G.order.refresh_cost, 2));
  text("商队订单 · 交付比直接出售更划算，每 " + G.order.expire_hours + " 小时换一批", 8, 120, 9, P.muted);
  /* 右上角刷新按钮：花水晶换一批全新订单 */
  var canRefresh = st.crystals >= rc;
  rect(W - 52, 112, 44, 20, canRefresh ? P.accent : P.track, { r: 5 });
  text("刷新", W - 30, 122, 9, canRefresh ? "#FFFFFF" : P.muted, { align: "center", weight: 700 });
  if (canRefresh) hit(W - 52, 112, 44, 20, "order_refresh", "花 " + rc + " 水晶换一批订单");
  for (var i = 0; i < st.orders.length; i++) {
    var o = st.orders[i], y = 126 + i * 56;
    if (!o) continue;
    var have = bagQty(st, o.key), ok = have >= o.qty && o.expire > now;
    card(8, y, W - 16, 52, ok ? P.soft : P.card);
    circle(28, y + 26, 12, ok ? P.accent : P.track, { opacity: 0.30 });
    text(String(i + 1), 28, y + 31, 12, ok ? P.accent : P.muted, { align: "center", weight: 700 });
    text(itemName(G, o.key) + " ×" + o.qty, 48, y + 15, 11, P.ink, { weight: 700 });
    text("仓库 " + have + "/" + o.qty + " · " + (o.expire > now ? "剩 " + Math.ceil((o.expire - now) / 60000) + " 分" : "已过期"),
         48, y + 30, 9, ok ? P.accent : P.muted);
    text("×" + o.mult.toFixed(1) + " 溢价 · +" + o.xp + " 经验" + (o.crystal ? " · +1 水晶" : ""), 48, y + 44, 9, P.muted);
    text("+" + fmt(o.reward) + " 金", W - 74, y + 20, 11, P.gold, { align: "right", weight: 700 });
    btn(W - 70, y + 27, 56, 20, ok ? "交付" : "备货中", "deliver_" + i, "", ok);
  }
}

/* --- 图鉴页 --- */
function drawDex(st, cfg, env, now) {
  var groups = [
    { n: "作物", d: st.dex.c, total: G.crops.length, c: P.accent },
    { n: "动物", d: st.dex.a, total: G.animals.length, c: P.gold },
    { n: "访客", d: st.dex.v, total: G.visitors.length, c: P.crystal },
    { n: "天气", d: st.dex.w, total: G.weathers.length, c: P.warn }
  ];
  text("风物图鉴 · 收成、领养、接待与天气变化都会留下记录", 8, 120, 9, P.muted);
  for (var i = 0; i < groups.length; i++) {
    var g = groups[i], n = dexCount(g.d), y = 128 + i * 34;
    card(8, y, W - 16, 30);
    text(g.n, 16, y + 19, 11, P.ink, { weight: 700 });
    bar(58, y + 12, 210, 6, n / g.total, g.c);
    text(n + " / " + g.total, W - 14, y + 19, 10, g.c, { align: "right", weight: 700 });
  }
  var got = [];
  for (var k in st.dex.c) got.push(itemName(G, k));
  text("已收录作物：" + (got.length ? short(got.slice(0, 8).join(" · "), 50) : "还没有，快去播种"), 8, 278, 9, P.muted);
  var an = [];
  for (var a in st.dex.a) { var ad = byId(G.animals, a); if (ad) an.push(ad.n); }
  text("已收录动物：" + (an.length ? short(an.join(" · "), 50) : "还没有，去工坊领养"), 8, 292, 9, P.muted);
}

/* --- 成就页 --- */
function drawAch(st, cfg, env, now) {
  var done = 0;
  for (var k in st.ach) if (st.ach[k]) done++;
  text("成就 " + done + "/" + G.achievements.length + " · 达成后自动发放金币、经验或水晶", 8, 120, 9, P.muted);
  var per = 6, start = st.page * per, list = G.achievements.slice(start, start + per);
  for (var i = 0; i < list.length; i++) {
    var a = list[i], y = 126 + i * 28, on = !!st.ach[a.id];
    var cur = Math.min(achValue(st, a.t), a.v);
    card(8, y, W - 16, 26, on ? P.soft : P.card);
    /* 状态图标：未完成画空心方框，完成画绿色 ✓ */
    if (on) {
      icon("check", 20, y + 13, 9, P.accent);
    } else {
      rect(12, y + 6, 16, 16, P.card, { r: 4, stroke: P.line, width: 1.5 });
    }
    text(a.n, 34, y + 12, 10, on ? P.ink : P.muted, { weight: 700 });
    text(short(a.d, 24), 34, y + 23, 8, P.muted);
    text(on ? "已达成" : cur + "/" + a.v, W - 78, y + 17, 9, on ? P.accent : P.muted, { align: "right" });
    text("+" + fmt(a.rc) + "金" + (a.rk ? " +" + a.rk + "晶" : ""), W - 12, y + 17, 9, P.gold, { align: "right" });
  }
  pager(st, G.achievements.length, per, 290);
}

/* --- 日志页 --- */
function drawLog(st, cfg, env, now) {
  text("牧场日志 · 最近 " + Math.min(10, st.log.length) + " 条", 8, 120, 9, P.muted);
  for (var i = 0; i < Math.min(10, st.log.length); i++) {
    var e = st.log[i], y = 126 + i * 17;
    rect(8, y, W - 16, 16, i % 2 ? P.soft : P.card, { r: 3 });
    text(hhmm(e.t, cfg.tz), 14, y + 11, 8, P.muted);
    text(e.s, 52, y + 11, 9, i === 0 ? P.ink : P.muted, { weight: i === 0 ? 700 : 400 });
  }
  if (!st.log.length) text("还没有记录", 193, 150, 10, P.muted, { align: "center" });
}

function drawFooter(st, cfg, env, now) {
  var ready = 0;
  for (var i = 0; i < cfg.plotsCap; i++) {
    var p = st.plots[i];
    if (p && plotEnd(p, G, st, env, cfg) <= now) ready++;
  }
  var bq = bagCount(st), bv = bagValue(st);
  var bagFullF = bq >= cfg.bagCap;
  btn(8, 306, 119, 26, "一键收获", "harvest", ready ? "成熟 " + ready + " 格" : "暂无成熟", ready > 0);
  btn(133, 306, 119, 26, "出售仓库", "sell", bagFullF ? fmt(bq) + " 件（已满）" : (bq ? fmt(bq) + " 件 / " + fmt(bv) + " 金" : "仓库是空的"), bq > 0);
  btn(258, 306, 119, 26, "买饲料", "feed", "40 金 / 20 份 · 现有 " + st.feed, st.coins >= 40);
  rect(8, 336, W - 16, 16, P.soft, { r: 4 });
  text(short(st.last_event, 56), 14, 347, 9, P.ink);
}

function render(st, cfg, env, now) {
  N = []; P = THEMES.meadow;
  drawHeader(st, cfg, env, now);
  drawTabs(st);
  var t = st.tab;
  if (t === "seed") drawSeed(st, cfg, env, now);
  else if (t === "shop") drawShop(st, cfg, env, now);
  else if (t === "order") drawOrders(st, cfg, env, now);
  else if (t === "dex") drawDex(st, cfg, env, now);
  else if (t === "ach") drawAch(st, cfg, env, now);
  else if (t === "log") drawLog(st, cfg, env, now);
  else drawFarm(st, cfg, env, now);
  drawFooter(st, cfg, env, now);
  return { height: H, nodes: N };
}

/* ---------------- 常驻小画布 ---------------- */
function pinned(st, cfg, env, now) {
  var P2 = THEMES.meadow;
  var ready = 0;
  for (var i = 0; i < cfg.plotsCap; i++) {
    var p = st.plots[i];
    if (p && plotEnd(p, G, st, env, cfg) <= now) ready++;
  }
  var n1 = [
    { rect: [0, 0, 126, 22], fill: P2.card, r: 4, stroke: P2.line, width: 1 },
    { text: "Lv." + st.level, at: [5, 10], size: 9, fill: P2.ink, weight: 700 },
    { text: fmt(st.coins) + " 金", at: [40, 10], size: 9, fill: P2.gold, weight: 700 },
    { text: ready ? "可收 " + ready : env.weather.n + " " + env.season.n, at: [121, 10], size: 8, fill: P2.muted, align: "right" },
    { rect: [5, 15, 116, 3], fill: P2.track, r: 2 },
    { rect: [5, 15, Math.max(2, Math.round(116 * clamp(st.xp / needXp(G, st.level), 0, 1))), 3], fill: P2.accent2, r: 2 }
  ];
  var msg = st.log.length ? st.log[0].s : cfg.farmName + " · 一切安好";
  var n2 = [
    { rect: [0, 0, 126, 22], fill: P2.card, r: 4, stroke: P2.line, width: 1 },
    { text: "仓 " + fmt(bagCount(st)) + " 件", at: [5, 10], size: 8, fill: P2.muted },
    { text: "Lv." + st.level + " · 连续 " + st.stats.streak + " 天", at: [121, 10], size: 8, fill: P2.muted, align: "right" },
    { group: [{ text: short(msg, 40) + "   ", at: [4, 20], size: 9, fill: P2.ink,
                max_width: 116, loop: { kind: "flow", period_ms: 9000 } }], clip: [3, 12, 120, 10] }
  ];
  /* 常驻画布只允许绑定、数字翻动与横向滚动文字，不能用 pulse/animate/burst 等循环；
     有成熟作物时改用静态金色文字提示，避免宿主判定「状态数据格式无效」。 */
  if (ready > 0) n1[3].fill = P2.gold;
  return { canvas: [{ width: 126, nodes: n1 }, { width: 126, nodes: n2 }] };
}

/* ---------------- 输出 ---------------- */
function nextRefreshAt(st, cfg, env, now) {
  /* 基础 15 秒刷新一次，让季节/天气倒计时及时更新；
     并在「下一次换季 / 换天」的时刻强制刷新，切换时立即生效。 */
  var t = now + 15000, i, e;
  if (env && env.seasonNextAt) t = Math.min(t, env.seasonNextAt * 60000);
  if (env && env.weatherNextAt) t = Math.min(t, env.weatherNextAt * 60000);
  for (i = 0; i < cfg.plotsCap; i++) {
    var p = st.plots[i];
    if (p) { e = plotEnd(p, G, st, env, cfg); if (e > now && e < t) t = e; }
  }
  for (i = 0; i < st.animals.length; i++) {
    var a = st.animals[i], d = byId(G.animals, a.id);
    if (!d) continue;
    e = a.at + Math.round(d.m * 60000 * cfg.growTech * env.weather.gm * cfg.growBase);
    if (e > now && e < t) t = e;
  }
  return Math.round(Math.max(now + 15000, t) / 1000);
}
function output(st, input, cfg, env, now) {
  var ready = 0, i;
  for (i = 0; i < cfg.plotsCap; i++) {
    var p = st.plots[i];
    if (p && plotEnd(p, G, st, env, cfg) <= now) ready++;
  }
  var v = byId(G.visitors, st.visitor_id);
  var deliverable = 0;
  for (i = 0; i < st.orders.length; i++) {
    var o = st.orders[i];
    if (o && o.expire > now && bagQty(st, o.key) >= o.qty) deliverable++;
  }
  var done = 0;
  for (var k in st.ach) if (st.ach[k]) done++;
  var stt = {
    state: ready > 0 ? "succeeded" : "running",
    label: short(cfg.farmName, 12) + " · Lv." + st.level,
    summary: env.season.n + "季 " + env.weather.n + "天 · 连续 " + st.stats.streak + " 天 · 第 " + st.stats.days + " 天 · " +
             (ready ? ready + " 格待收" : (deliverable ? deliverable + " 张订单可交付" : "一切安好")),
    progress_pct: Math.round(clamp(st.xp / needXp(G, st.level), 0, 1) * 100),
    metrics: [
      { label: "金币", value: fmt(st.coins) + " 金" },
      { label: "水晶", value: fmt(st.crystals) + " 枚" },
      { label: "仓库", value: fmt(bagCount(st)) + " 件 / " + fmt(bagValue(st)) + " 金" },
      { label: "待收作物", value: ready + " / " + cfg.plotsCap + " 格" },
      { label: "动物 / 饲料", value: st.animals.length + " 只 / " + fmt(st.feed) + " 份" },
      { label: "图鉴 / 成就", value: (dexCount(st.dex.c) + dexCount(st.dex.a) + dexCount(st.dex.v) + dexCount(st.dex.w)) + " / " + done }
    ],
    items: [],
    tags: [env.season.n + "季", env.weather.n + "天", short(titleOf(st.level), 8), cfg.pace === "easy" ? "悠闲" : (cfg.pace === "hard" ? "慢耕" : "标准")],
    alert: ready ? "有 " + ready + " 格成熟了，品质会随时间轻微下降（最低 8 折），但不会枯死" :
           (v && !st.visitor_claimed ? "访客「" + v.n + "」在等你接待" :
           (deliverable ? "有 " + deliverable + " 张订单可以交付，比直接出售更划算" : "作物按真实时间生长，关掉岛仔也在长；下次回来一并结算")),
    actions: [
      { id: "harvest", label: "一键收获" },
      { id: "sell", label: "出售仓库" },
      { id: "feed", label: "买饲料" }
    ]
  };
  if (ready) stt.items.push({ label: "成熟田地 " + ready + " 格", detail: "点「一键收获」把作物放进仓库", state: "succeeded", action: "harvest" });
  if (v && !st.visitor_claimed) stt.items.push({ label: "访客 " + v.n, detail: v.d, state: "running", action: "greet" });
  if (deliverable) stt.items.push({ label: "可交付订单 " + deliverable + " 张", detail: "溢价 1.6~2.5 倍，另有经验与水晶", state: "running", action: "tab_order" });
  if (st.animals.length === 0) stt.items.push({ label: "动物棚还空着", detail: "去「工坊 → 领养动物」添一只", state: "idle", action: "tab_shop" });
  if (bagCount(st)) stt.items.push({ label: "仓库 " + fmt(bagCount(st)) + " 件", detail: "估值 " + fmt(bagValue(st)) + " 金", state: "running", action: "sell" });
  var result = {
    status: stt,
    canvas: render(st, cfg, env, now),
    pinned: pinned(st, cfg, env, now),
    storage: st,
    next_refresh_at: nextRefreshAt(st, cfg, env, now)
  };
  if (st.notice) result.notice = st.notice;
  return result;
}

/* ---------------- 入口 ---------------- */
function prepare(input) {
  loadData(input);
  var now = nowMs(input);
  var set = input.settings || {};
  var st = loadState(input.storage, set, input, now);
  var cfg = configOf(set, st, input, now);
  var env = envOf(st, cfg, input, now);
  settle(st, cfg, env, now);
  return { st: st, cfg: cfg, env: env, now: now, set: set };
}
function refresh(input) {
  var c = prepare(input);
  return output(c.st, input, c.cfg, c.env, c.now);
}
function action(input) {
  var c = prepare(input);
  var a = input.action || {};
  var id = str(a.id || "");
  /* 工坊子标签 */
  if (id === "shop_up" || id === "shop_animal") {
    c.st.shop_tab = id === "shop_animal" ? "animal" : "up";
    c.st.page = 0;
    c.st.tab = "shop";
    c.st.last_event = id === "shop_animal" ? "领养动物 · 需要饲料才会产出" : "设施升级 · 价格随等级递增";
  } else {
    c.st.last_event = act(c.st, id, c.cfg, c.env, input, c.now);
  }
  checkAch(c.st, c.cfg, c.now);
  return output(c.st, input, c.cfg, c.env, c.now);
}


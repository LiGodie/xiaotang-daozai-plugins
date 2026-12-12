// 分色待办 · 岛仔 SDK v1 独立状态页
// refresh / action 每次都从头运行，待办与全部交互状态都存放在 storage。

// 8 个预设色（整体提亮，保证黑色文字对比足够）
var COLOR_HEX = {
    red: "#FF8F8A", orange: "#FFB35C", yellow: "#FFD85E", green: "#8FDD86",
    teal: "#6FDDD3", blue: "#82B4FF", purple: "#C29BFA", pink: "#FF9ECC"
};
var DEFAULT_COLORS = [
    { key: "c0", hex: COLOR_HEX.red },
    { key: "c1", hex: COLOR_HEX.yellow },
    { key: "c2", hex: COLOR_HEX.blue },
    { key: "c3", hex: COLOR_HEX.green }
];
var MODES = ["smart", "color", "date", "added", "urgent"];
var MODE_LABEL = { smart: "置顶", color: "颜色", date: "日期", added: "添加", urgent: "紧急" };
var MODE_FULL = { smart: "置顶优先", color: "颜色优先", date: "日期优先", added: "添加顺序", urgent: "紧急度优先" };
var WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

// 最坏 hit：3 页签 + 1 全部 + 8 色块 + 1 撤销 + 2 翻页 + 1 日期按钮 + 2×PAGE_SIZE = 64
var PAGE_SIZE = 24;
var FILTER_TOP = 44;     // 颜色筛选栏
var LIST_TOP = 68;       // 列表起点（下移给筛选栏让位）
var PAGER_TOP = 270;     // 翻页条
var INPUT_TOP = 298;     // 输入区（须与 plugin.json 的 canvasFields 对齐）
var CANVAS_H = 330;
var NAME_MAX_W = 168;    // 行内名称可见宽
var MAX_TODOS = 200;     // 远低于 storage 256 KiB，超限可在写入前当场拦截
var CAROUSEL_PERIOD = 8; // 宿主每 8 秒切一张常驻画布
var CAROUSEL_SLIDES = 32;
var TEXT_BUDGET = 1700;  // 宿主限 2000 字（含 hover.hint），留 300 字余量
var HINT_BUDGET = 500;   // 名称 hint 的总预算，按当页行数分摊；给常驻轮播留出文字额度
var LIMIT_MSG = "已达 " + MAX_TODOS + " 条上限，未保存。草稿已保留，删掉一条可再添加";

function str(value) {
    return value === null || value === undefined ? "" : "" + value;
}

function clean(value, max) {
    var s = str(value).trim();
    return s.length > max ? s.slice(0, max) : s;
}

// 按显示宽度截断并补省略号，末尾预留一个全角位；宿主仍会以 max_width 兜底
function ellipsis(s, maxW, fullW) {
    var out = "", w = 0, cut = false;
    for (var i = 0; i < s.length; i++) {
        var cw = s.charCodeAt(i) > 255 ? fullW : fullW * 0.57;
        if (w + cw > maxW - fullW) { cut = true; break; }
        w += cw;
        out += s.charAt(i);
    }
    return cut ? out + "…" : out;
}

// 深拷贝：递归复制比 JSON 往返快（storage 是纯 JSON，语义等价）
function clone(value) {
    if (value === null || typeof value !== "object") return value;
    var out, i;
    if (Array.isArray(value)) {
        out = [];
        for (i = 0; i < value.length; i++) out.push(clone(value[i]));
        return out;
    }
    out = {};
    for (i in value) out[i] = clone(value[i]);
    return out;
}

function pad2(n) {
    return n < 10 ? "0" + n : "" + n;
}

// 11px 字号下的文字宽度估算：全角 11、半角 7，两侧各留 8（只用于「突出显示」的药丸定宽）
function pillWidth(text) {
    var s = str(text), w = 0;
    for (var i = 0; i < s.length; i++) w += s.charCodeAt(i) > 255 ? 11 : 7;
    return w + 16;
}

// ---- 日期：全部纯整数运算，时区只用宿主传入的 tz.offset_minutes ----
// 宿主注入 now（UTC 毫秒）、today（本地日期）、tz.offset_minutes（本地相对 UTC 的分钟偏移）。
// 不用引擎的本地 Date 构造/解析：宿主 QuickJS 的本地时区语义与系统不一致（实测只偏移 8 分钟）。

// 读取定长数字，遇非数字返回 -1
function dig(s, start, len) {
    var v = 0;
    for (var i = 0; i < len; i++) {
        var c = s.charCodeAt(start + i) - 48;
        if (c < 0 || c > 9) return -1;
        v = v * 10 + c;
    }
    return v;
}

// 公历 → 1970-01-01 起的天数（Howard Hinnant 算法）。d 可溢出到下月，与宿主 Date 一致
function dayNumber(y, m, d) {
    var yy = y, mm = m;
    if (mm <= 2) {
        yy--;
        mm += 12;
    }
    var era = Math.floor(yy / 400);
    var yoe = yy - era * 400;
    var doy = Math.floor((153 * (mm - 3) + 2) / 5) + d - 1;
    return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719468;
}

// 日序号 → 公历 { y, m, d }（dayNumber 的逆运算，Hinnant）
function civilFromDays(z) {
    z += 719468;
    var era = Math.floor(z / 146097);
    var doe = z - era * 146097;
    var yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
    var y = yoe + era * 400;
    var doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
    var mp = Math.floor((5 * doy + 2) / 153);
    var d = doy - Math.floor((153 * mp + 2) / 5) + 1;
    var m = mp + (mp < 10 ? 3 : -9);
    return { y: m <= 2 ? y + 1 : y, m: m, d: d };
}

var NO_DATE = { day: null, ms: NaN, clock: false };

// "YYYY-MM-DD" / "YYYY-MM-DD HH:mm" → { day, ms, clock }
// day：日期部分合法时的日序号，否则 null；ms：按宿主 tz 偏移换算的 UTC 时间戳，否则 NaN；
// clock：是否为「日期 时间」形态（时间越界仍为 true，与原 hasClock 正则一致）
// 边界按宿主实测：月须 1-12、日须 1-31（超出当月天数按 Date 规则溢出到下月）、时 0-23、分 0-59
function scanDate(s, offsetMin) {
    var n = s.length;
    if (n !== 10 && n !== 16) return NO_DATE;
    if (s.charCodeAt(4) !== 45 || s.charCodeAt(7) !== 45) return NO_DATE;
    if (n === 16 && (s.charCodeAt(10) !== 32 || s.charCodeAt(13) !== 58)) return NO_DATE;
    var y = dig(s, 0, 4), mo = dig(s, 5, 2), d = dig(s, 8, 2);
    if (y < 0 || mo < 0 || d < 0) return NO_DATE;
    var clock = n === 16, h = 0, mi = 0;
    if (clock) {
        h = dig(s, 11, 2);
        mi = dig(s, 14, 2);
        if (h < 0 || mi < 0) clock = false;
    }
    var day = mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? dayNumber(y, mo, d) : null;
    var ms = NaN;
    // 本地墙钟 → UTC 毫秒：日序 * 1440 + 时分 - 宿主偏移；与 now（UTC 毫秒）同尺度直接比较
    if (day !== null && clock && h <= 23 && mi <= 59)
        ms = (day * 1440 + h * 60 + mi - (offsetMin || 0)) * 60000;
    return { day: day, ms: ms, clock: clock };
}

function splitDateTime(raw, today) {
    var s = clean(raw, 20);
    var match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2}))?$/.exec(s);
    if (!match) {
        match = /^(\d{1,2})[-\/](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2}))?$/.exec(s);
        if (match) {
            var year = /^\d{4}$/.test(str(today).slice(0, 4)) ? str(today).slice(0, 4) : "2026";
            return {
                date: year + "-" + pad2(parseInt(match[1], 10)) + "-" + pad2(parseInt(match[2], 10)),
                hour: match[3] ? parseInt(match[3], 10) : 0,
                minute: match[4] ? parseInt(match[4], 10) : 0,
                hasTime: !!match[3]
            };
        }
        return { date: "", hour: 0, minute: 0, hasTime: false };
    }
    return {
        date: match[1] + "-" + pad2(parseInt(match[2], 10)) + "-" + pad2(parseInt(match[3], 10)),
        hour: match[4] ? parseInt(match[4], 10) : 0,
        minute: match[5] ? parseInt(match[5], 10) : 0,
        hasTime: !!match[4]
    };
}

function normalizeDate(raw, today) {
    var parts = splitDateTime(raw, today);
    if (!parts.date) return "";
    return parts.date + " " + pad2(parts.hour) + ":" + pad2(parts.minute);
}

// UTC 毫秒 → 宿主本地墙钟 "YYYY-MM-DD HH:mm"（纯整数，不经过引擎的本地 Date）
function localNow(nowMs, today, offsetMin) {
    if (isNaN(nowMs)) return normalizeDate(str(today) + " 09:00", today);
    var localMin = Math.floor(nowMs / 60000) + (offsetMin || 0);
    var day = Math.floor(localMin / 1440);
    var mod = localMin - day * 1440;
    var c = civilFromDays(day);
    return c.y + "-" + pad2(c.m) + "-" + pad2(c.d) + " " +
        pad2(Math.floor(mod / 60)) + ":" + pad2(mod % 60);
}

// 时长文案：按精度收敛，不出现「0 时」「0 分」
function countdownText(milliseconds, isLeft) {
    var mins = Math.floor(milliseconds / 60000);
    if (mins < 1) return isLeft ? "剩 不到1分" : "逾期不到1分";
    var days = Math.floor(mins / 1440);
    var hours = Math.floor((mins % 1440) / 60);
    var minutes = mins % 60;
    var prefix = isLeft ? "剩 " : "逾 ";
    if (days > 0) return prefix + days + "天" + (hours > 0 ? hours + "时" : "");
    if (hours > 0) return prefix + hours + "时" + (minutes > 0 ? minutes + "分" : "");
    return prefix + minutes + "分";
}

// 真实日期文案：同年 12/25 14:00；跨年补两位年份 27/01/08 08:30，避免与今年同月同日混淆
function dateOnlyText(date, todayYear) {
    var s = str(date);
    if (s.length < 10 || s.charCodeAt(4) !== 45) return "";
    var base = s.slice(5, 7) + "/" + s.slice(8, 10);
    var y = dig(s, 0, 4);
    if (todayYear && y >= 0 && y !== todayYear) base = pad2(y % 100) + "/" + base;
    var time = s.slice(11, 16);
    return time ? base + " " + time : base;
}

// 底部日期按钮文案：同年 12-20 09:00；跨年 27-01-08 08:30
function dateButtonText(date, todayYear) {
    var s = str(date);
    if (s.length < 10) return s;
    var y = dig(s, 0, 4);
    return (todayYear && y >= 0 && y !== todayYear ? pad2(y % 100) + "-" : "") + s.slice(5);
}

// 行内日期文案，p 为 scanDate 的结果，days 为与今天的天数差（null 表示算不出）
// mode: window = 仅到期前 24 小时倒计时；all = 全部未到期日期倒计时；off = 不倒计时
// overdueMode: highlight / normal = 显示「逾期N天」；actual = 给真实日期时间
function dateTextOf(date, p, days, nowMs, mode, overdueMode, todayYear) {
    var ms = p.ms;
    var clockOk = p.clock && ms === ms && nowMs === nowMs;
    var late = clockOk ? ms < nowMs : (days !== null && days < 0);
    if (late) {
        if (overdueMode === "actual") return dateOnlyText(date, todayYear);
        if (clockOk && nowMs - ms < 86400000) return countdownText(nowMs - ms, false);
        if (clockOk) {
            var lateDays = days !== null && days < 0 ? -days : Math.floor((nowMs - ms) / 86400000);
            return "逾期" + lateDays + "天";
        }
        return days !== null ? "逾期" + (-days) + "天" : dateOnlyText(date, todayYear);
    }
    if (days === 0) {
        var todayClock = str(date).slice(11, 16);
        if (!todayClock) return "今天";
        if (mode !== "off" && clockOk && ms - nowMs < 86400000) return countdownText(ms - nowMs, true);
        return "今天 " + todayClock;
    }
    if (mode === "all") {
        if (clockOk) return countdownText(ms - nowMs, true);
        if (days !== null) return "剩 " + days + "天";
        return dateOnlyText(date, todayYear);
    }
    if (days === 1) return "明天";
    return dateOnlyText(date, todayYear);
}

// 轮播筛选用：2 = 已逾期，1 = 不足 24 小时且未逾期，0 = 其他（含无日期）
// 判定口径与行内「逾期 / 临近」一致：有时间才比到毫秒，纯日期只认天数
function dueKind(item, todayDay, nowMs, offsetMin) {
    if (!item.date) return 0;
    var p = scanDate(str(item.date), offsetMin);
    if (p.day === null) return 0;
    var clockOk = p.clock && p.ms === p.ms && nowMs === nowMs;
    if (clockOk ? p.ms < nowMs : p.day < todayDay) return 2;
    return clockOk && p.ms - nowMs < 86400000 ? 1 : 0;
}

// ---- 颜色 ----

function presetHex(name) {
    var hex = COLOR_HEX[name];
    return typeof hex === "string" ? hex : "";
}

function loadColors(settings) {
    var raw = settings && settings.colors;
    var rows = [];
    if (raw) {
        if (Array.isArray(raw)) {
            rows = raw;
        } else {
            try {
                var parsed = JSON.parse(str(raw));
                if (Array.isArray(parsed)) rows = parsed;
            } catch (e) {
                rows = [];
            }
        }
    }
    var colors = [];
    for (var i = 0; i < rows.length && colors.length < 8; i++) {
        var row = rows[i] || {};
        var hex = presetHex(str(row.hex).toLowerCase()); // 只认 8 个预设色名
        if (!hex) continue;                              // 空行跳过，选色面板随设置增减
        colors.push({ key: "c" + i, hex: hex });
    }
    return colors.length ? colors : DEFAULT_COLORS.slice();
}

// 一次建好三张表，替代逐条线性扫描
function colorMaps(colors) {
    var byKey = Object.create(null), byHex = Object.create(null), index = Object.create(null);
    for (var i = 0; i < colors.length; i++) {
        var c = colors[i];
        byKey[c.key] = c.hex;
        index[c.key] = i;
        var hex = c.hex.toLowerCase();
        if (byHex[hex] === undefined) byHex[hex] = c.key;
    }
    return { byKey: byKey, byHex: byHex, index: index };
}

// 历史颜色值（hex 或颜色名）→ 当前调色板的 key
function resolveColorKey(maps, colors, value, index) {
    var raw = str(value).trim();
    if (maps.index[raw] !== undefined) return raw; // 绝大多数已是 "c0"…"c7"，直接命中
    raw = raw.toLowerCase();
    var named = presetHex(raw);
    if (named) raw = named.toLowerCase();
    var key = maps.byHex[raw];
    if (key !== undefined) return key;
    var match = /^c(\d+)$/.exec(raw);
    if (match) {
        var n = parseInt(match[1], 10);
        if (n >= 0 && n < colors.length) return colors[n].key;
    }
    // 旧版自定义 hex 统一回退到预设色
    return colors[colors.length > index ? index : 0].key;
}

function colorHex(maps, colors, key, fallbackIndex) {
    var hex = maps.byKey[key];
    if (hex !== undefined) return hex;
    return colors[colors.length > fallbackIndex ? fallbackIndex : 0].hex;
}

function findColor(colors, key) {
    for (var i = 0; i < colors.length; i++) {
        if (colors[i].key === key) return colors[i];
    }
    return null;
}

// ---- 存储 ----

function defaultStorage() {
    return {
        todos: [
            { id: "t1", name: "交房租", date: "2026-12-20 09:00", color: "c0", pinned: true, created: 1, done_at: null },
            { id: "t2", name: "买返程车票", date: "2026-12-25 14:00", color: "c2", pinned: false, created: 2, done_at: null },
            { id: "t3", name: "体检预约", date: "2027-01-08 08:30", color: "c3", pinned: false, created: 3, done_at: null },
            { id: "t4", name: "整理桌面文件", date: "2026-12-31 18:00", color: "c1", pinned: false, created: 4, done_at: null }
        ],
        nextId: 5,
        editing: null,
        menuId: null,
        picking: false,
        recolor: null,
        cal: null,
        sortMenu: false,
        view: "active",
        sortMode: "color",
        sortTouched: false,
        page: 0,
        draft: { name: "", date: "" },
        limitNotice: "",
        colorFilter: "",
        undo: null
    };
}

function findTodo(state, id) {
    for (var i = 0; i < state.todos.length; i++) {
        if (state.todos[i].id === id) return state.todos[i];
    }
    return null;
}

function normalize(state, colors, maps) {
    if (!state || typeof state !== "object") state = defaultStorage();
    if (!Array.isArray(state.todos)) state.todos = [];
    if (state.todos.length > MAX_TODOS) state.todos = state.todos.slice(0, MAX_TODOS);
    // 一次建 id 索引，替代后面 4 次全表扫描（200 条时省约 800 次比较）
    var byId = Object.create(null);
    for (var i = 0; i < state.todos.length; i++) {
        var item = state.todos[i] || {};
        item.id = clean(item.id, 20) || ("t" + (i + 1));
        item.name = clean(item.name, 60) || ("待办 " + (i + 1));
        item.date = clean(item.date, 20);
        item.color = resolveColorKey(maps, colors, item.color, i % colors.length);
        item.pinned = !!item.pinned;
        item.created = parseInt(item.created, 10);
        if (isNaN(item.created)) item.created = i + 1;
        item.done_at = item.done_at ? clean(item.done_at, 10) : null;
        state.todos[i] = item;
        if (byId[item.id] === undefined) byId[item.id] = item; // 重复 id 取第一条，与 findTodo 一致
    }
    state.nextId = parseInt(state.nextId, 10);
    if (isNaN(state.nextId) || state.nextId < 1) state.nextId = state.todos.length + 1;
    if (MODES.indexOf(state.sortMode) < 0) state.sortMode = "color";
    state.sortTouched = !!state.sortTouched;
    if (!state.sortTouched && state.sortMode === "smart") state.sortMode = "color";
    if (state.view !== "done") state.view = "active";
    delete state.last_import;
    delete state.importMsg;
    delete state.importHelp;
    state.page = parseInt(state.page, 10);
    if (isNaN(state.page) || state.page < 0) state.page = 0;
    state.picking = !!state.picking;
    state.sortMenu = !!state.sortMenu;
    state.recolor = state.recolor ? clean(state.recolor, 20) : null;
    if (state.recolor && !byId[state.recolor]) state.recolor = null;
    if (state.recolor) state.picking = false;
    if (state.cal && typeof state.cal === "object") {
        state.cal.target = str(state.cal.target);
        state.cal.date = clean(state.cal.date, 10);
        state.cal.hour = parseInt(state.cal.hour, 10);
        state.cal.minute = parseInt(state.cal.minute, 10);
        if (isNaN(state.cal.hour) || state.cal.hour < 0 || state.cal.hour > 23) state.cal.hour = 9;
        if (isNaN(state.cal.minute) || state.cal.minute < 0 || state.cal.minute > 59) state.cal.minute = 0;
        state.cal.withTime = !!state.cal.withTime;
        state.cal.month = clean(state.cal.month, 7);
        if (!/^\d{4}-\d{2}$/.test(state.cal.month)) state.cal.month = state.cal.date.slice(0, 7);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(state.cal.date)) state.cal = null;
    } else {
        state.cal = null;
    }
    if (state.cal && state.cal.target !== "draft" && !byId[state.cal.target]) state.cal = null;
    if (!state.draft || typeof state.draft !== "object") resetDraft(state);
    state.draft.name = clean(state.draft.name, 60);
    state.draft.date = clean(state.draft.date, 20);
    state.limitNotice = clean(state.limitNotice, 60);
    state.colorFilter = str(state.colorFilter);
    if (state.colorFilter && maps.index[state.colorFilter] === undefined) state.colorFilter = "";
    // 撤销快照：只保留一次机会，字段脏或 id 已被占用就丢弃
    state.undo = state.undo && typeof state.undo === "object" && !Array.isArray(state.undo) ? state.undo : null;
    if (state.undo) {
        state.undo.id = clean(state.undo.id, 20) || ("t" + (state.todos.length + 1));
        state.undo.name = clean(state.undo.name, 60) || "待办";
        state.undo.date = clean(state.undo.date, 20);
        state.undo.color = resolveColorKey(maps, colors, state.undo.color, 0);
        state.undo.pinned = !!state.undo.pinned;
        state.undo.created = parseInt(state.undo.created, 10);
        if (isNaN(state.undo.created)) state.undo.created = state.todos.length + 1;
        state.undo.done_at = state.undo.done_at ? clean(state.undo.done_at, 10) : null;
        if (byId[state.undo.id] !== undefined) state.undo = null;
    }
    if (state.editing && !byId[state.editing]) state.editing = null;
    state.menuId = state.menuId ? clean(state.menuId, 20) : null;
    if (state.menuId && !byId[state.menuId]) state.menuId = null;
    if (state.menuId) closePanels(state, "menuId");
    return state;
}

// 关闭除 keep 以外的全部浮层，保证同一时刻只有一个。
// editing 是「编辑目标」不是浮层：只有显式的保存/放弃/删除/完成才清，任意面板开关都不碰它
function closePanels(state, keep) {
    if (keep !== "picking") state.picking = false;
    if (keep !== "recolor") state.recolor = null;
    if (keep !== "cal") state.cal = null;
    if (keep !== "sortMenu") state.sortMenu = false;
    if (keep !== "menuId") state.menuId = null;
}

function resetDraft(state) {
    state.draft = { name: "", date: "" };
}

// ---- 日历 ----

function monthParts(month) {
    var match = /^(\d{4})-(\d{2})$/.exec(str(month));
    if (!match) return null;
    return { y: parseInt(match[1], 10), m: parseInt(match[2], 10) };
}

// 日历只用纯整数：不调用 Date（宿主 QuickJS 的本地 Date 语义与系统不一致）
function shiftMonth(month, delta) {
    var parts = monthParts(month) || { y: 2026, m: 12 };
    var total = parts.y * 12 + parts.m - 1 + delta;
    var y = Math.floor(total / 12);
    return y + "-" + pad2(total - y * 12 + 1);
}

function daysInMonth(month) {
    var parts = monthParts(month) || { y: 2026, m: 12 };
    var m = parts.m;
    if (m < 1 || m > 12) return 30;
    if (m === 2) return parts.y % 4 === 0 && (parts.y % 100 !== 0 || parts.y % 400 === 0) ? 29 : 28;
    return m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
}

function firstWeekday(month) {
    var parts = monthParts(month) || { y: 2026, m: 12 };
    // 1970-01-01 是周四(4)，dayNumber 是距该日的天数
    var w = (dayNumber(parts.y, parts.m, 1) + 4) % 7;
    return w < 0 ? w + 7 : w;
}

function defaultCalTime(nowMs, today, offsetMin) {
    var parts = isNaN(nowMs) ? splitDateTime(str(today) + " 09:00", today)
                             : splitDateTime(localNow(nowMs + 3600000, today, offsetMin), today);
    if (!parts.date) parts = { date: today, hour: 9, minute: 0, hasTime: true };
    parts.minute = 0;
    return parts;
}

function openCalendar(state, rawDate, target, today, nowMs, offsetMin) {
    var parts = splitDateTime(rawDate, today);
    if (!parts.date) {
        var fallback = defaultCalTime(nowMs, today, offsetMin);
        parts.date = fallback.date;
        parts.hour = fallback.hour;
        parts.minute = fallback.minute;
        parts.hasTime = false;
    }
    state.cal = {
        target: target,
        date: parts.date,
        hour: parts.hour,
        minute: parts.minute,
        withTime: !!parts.hasTime,
        month: parts.date.slice(0, 7)
    };
}

function applyCalendar(state) {
    if (!state.cal) return;
    var dateTime = state.cal.date;
    if (state.cal.withTime) dateTime += " " + pad2(state.cal.hour) + ":" + pad2(state.cal.minute);
    if (state.cal.target === "draft") {
        state.draft.date = dateTime;
    } else {
        var item = findTodo(state, state.cal.target);
        if (item) item.date = dateTime;
    }
    state.cal = null;
}

// 日历从编辑态弹出：确认/取消/清除后都保留编辑目标，并让草稿日期与它一致
function endCalendar(state, target) {
    state.cal = null;
    if (target === "draft") return;
    var item = state.editing ? findTodo(state, state.editing) : null;
    if (item) state.draft.date = item.date;
}

// ---- 排序 ----
// 把每组排序键压成一个数字再比较：200 条约 1500 次比较，每次只做两次数组取值和一次减法，
// 避免在比较器里反复分支。val 统一加上偏移量变正数，day 上限约 2.93e6（9999 年）不会串到上一位。
var SORT_VAL_BASE = 1000000;
var SORT_COL_BASE = 4000000;
var SORT_CREATED_CAP = 200000000;

function sortedTodos(todos, mode, maps, todayDay, nowMs, offsetMin) {
    var rows = [];
    for (var i = 0; i < todos.length; i++) {
        var item = todos[i];
        var p = item.date ? scanDate(item.date, offsetMin) : NO_DATE;
        var day = p.day === null || todayDay === null ? null : p.day - todayDay;
        var val = (day === null ? 999999 : day) + SORT_VAL_BASE;
        var ci = maps.index[item.color];
        if (ci === undefined) ci = 999;
        var key;
        if (mode === "urgent") {
            // 紧急度：2 已逾期 → 1 不足 24 小时 → 0 其他；同档按到期时间升序，无日期垫底
            var kind = 0;
            if (p.day !== null) {
                var ck = p.clock && p.ms === p.ms && nowMs === nowMs;
                if (ck ? p.ms < nowMs : (todayDay !== null && p.day < todayDay)) kind = 2;
                else if (ck && p.ms - nowMs < 86400000) kind = 1;
            }
            key = (2 - kind) * 10000000 + val; // 间隔 1e7 > val 上限 2e6，不串位
        } else if (mode === "date") key = val * 16 + ci;
        else if (mode === "added") key = Math.min(item.created, SORT_CREATED_CAP) * SORT_COL_BASE + val;
        else key = ci * SORT_COL_BASE + val;
        rows.push([item.pinned ? 0 : 1, key, item.created, item]);
    }
    // 置顶永远在最前（跨颜色）；排序方式只决定组内先后。"smart" 才需要第三键
    var byKey = mode === "smart"
        ? function (a, b) { return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]; }
        : function (a, b) { return a[0] - b[0] || a[1] - b[1]; };
    rows.sort(byKey);
    var list = [];
    for (var j = 0; j < rows.length; j++) list.push(rows[j][3]);
    return list;
}

// ---- 动作计算 ----
function compute(input) {
    var settings = input.settings || {};
    var colors = loadColors(settings);
    var maps = colorMaps(colors);
    var statMode = str(settings.stat_mode) === "total" ? "total" : "today";
    var carouselMode = str(settings.carousel_mode);
    if (["all", "pinned", "color", "urgent", "late"].indexOf(carouselMode) < 0) carouselMode = "off";
    var carouselColor = parseInt(settings.carousel_color, 10);
    if (isNaN(carouselColor) || carouselColor < 1 || carouselColor > 8) carouselColor = 1;
    var countdownMode = str(settings.countdown_mode);
    if (["window", "all", "off"].indexOf(countdownMode) < 0) {
        // 兼容旧版 countdown_hours：0 视为关闭，其余按 24 小时窗口
        countdownMode = parseInt(settings.countdown_hours, 10) === 0 ? "off" : "window";
    }
    var overdueMode = str(settings.overdue_mode);
    if (["highlight", "normal", "actual"].indexOf(overdueMode) < 0) overdueMode = "normal";
    var soonMode = str(settings.countdown_soon);
    if (["highlight", "normal"].indexOf(soonMode) < 0) soonMode = "normal";
    var pinnedTime = str(settings.pinned_time) === "show";

    var state = normalize(clone(input.storage) || defaultStorage(), colors, maps);
    var actionObj = input.action && typeof input.action === "object" ? input.action : {};
    var id = str(actionObj.id);
    var form = actionObj.form && typeof actionObj.form === "object" ? actionObj.form : {};
    var prevMenuId = str(state.menuId);
    var nowMs = parseInt(input.now, 10);
    if (isNaN(nowMs)) nowMs = Date.now();
    // 宿主时间信息：tz.offset_minutes 为本地相对 UTC 的分钟偏移；倒计时、逾期、日历共用这一套
    var tz = input.tz;
    if (typeof tz === "string") { try { tz = JSON.parse(tz); } catch (e) { tz = null; } }
    var offsetMin = tz && typeof tz === "object" ? parseInt(tz.offset_minutes, 10) : NaN;
    if (isNaN(offsetMin)) offsetMin = 0;
    var today = str(input.today);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) today = localNow(nowMs, today, offsetMin).slice(0, 10);

    // 撤销只给一次：删除动作会重新生成快照，其余任意操作都让机会失效
    var undoBefore = state.undo;
    if (id && id !== "undo-delete" && id.indexOf("delete-") !== 0) {
        state.undo = null;
        if (undoBefore && str(state.limitNotice).indexOf("已删除") === 0) state.limitNotice = "";
    }

    // 除「…」自身开关外，任何卡片操作都收起改动页
    if (id && id.indexOf("more-") !== 0 && id !== "close-menu") state.menuId = null;
    var calTarget = state.cal ? state.cal.target : null;

    if (id.indexOf("more-") === 0) {
        var moreId = id.slice(5);
        if (findTodo(state, moreId)) {
            state.menuId = prevMenuId === moreId ? null : moreId;
            closePanels(state, "menuId");
        }
    } else if (id === "close-menu") {
        state.menuId = null;
    } else if (id === "add") {
        state.cal = null;
        state.recolor = null;
        state.sortMenu = false;
        var name = clean(form.name, 60);
        // 状态页表单无 date 字段，必须保留日历已选的值，否则「选日期 → 回车 → 选色」会冲掉截止时间
        var formDate = normalizeDate(form.date, today);
        var draftDate = state.draft.date || formDate;
        if (state.picking && !name) {
            state.picking = false;
            resetDraft(state);
            state.limitNotice = "";
        } else if (state.editing) {
            var target = findTodo(state, state.editing);
            if (target) {
                if (name) target.name = name;
                if (formDate) target.date = formDate;
            }
            state.editing = null;
            resetDraft(state);
            state.limitNotice = "";
        } else if (name) {
            if (state.todos.length >= MAX_TODOS) {
                // 已达上限：不写入、进不了选色，保留草稿并说明原因
                state.limitNotice = LIMIT_MSG;
                state.picking = false;
                state.draft = { name: name, date: draftDate };
            } else {
                state.picking = true;
                state.draft = { name: name, date: draftDate };
                state.limitNotice = "";
            }
        }
    } else if (id === "cal-draft") {
        openCalendar(state, state.draft.date, "draft", today, nowMs, offsetMin);
        closePanels(state, "cal");
    } else if (id.indexOf("cal-item-") === 0) {
        var calItem = findTodo(state, id.slice(9));
        if (calItem) {
            openCalendar(state, calItem.date, calItem.id, today, nowMs, offsetMin);
            closePanels(state, "cal");
        }
    } else if (state.cal && id === "cal-prev") {
        state.cal.month = shiftMonth(state.cal.month, -1);
    } else if (state.cal && id === "cal-next") {
        state.cal.month = shiftMonth(state.cal.month, 1);
    } else if (state.cal && id.indexOf("cal-day-") === 0) {
        var pickedDay = clean(id.slice(8), 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(pickedDay)) {
            state.cal.date = pickedDay;
            state.cal.month = pickedDay.slice(0, 7);
        }
    } else if (state.cal && id === "cal-time-toggle") {
        state.cal.withTime = !state.cal.withTime;
    } else if (state.cal && id === "cal-hour-up") {
        state.cal.hour = (state.cal.hour + 1) % 24;
    } else if (state.cal && id === "cal-hour-down") {
        state.cal.hour = (state.cal.hour + 23) % 24;
    } else if (state.cal && id === "cal-min-up") {
        state.cal.minute = (state.cal.minute + 5) % 60;
    } else if (state.cal && id === "cal-min-down") {
        state.cal.minute = (state.cal.minute + 55) % 60;
    } else if (state.cal && id === "cal-ok") {
        applyCalendar(state);
        endCalendar(state, calTarget);
    } else if (state.cal && id === "cal-cancel") {
        endCalendar(state, calTarget);
    } else if (state.cal && id === "cal-clear") {
        if (calTarget === "draft") state.draft.date = "";
        else {
            var clearItem = findTodo(state, calTarget);
            if (clearItem) clearItem.date = "";
        }
        endCalendar(state, calTarget);
    } else if (id.indexOf("pick-") === 0) {
        var picked = findColor(colors, id.slice(5));
        if (picked && state.recolor) {
            var changed = findTodo(state, state.recolor);
            if (changed) changed.color = picked.key;
            state.recolor = null;
        } else if (picked && state.picking) {
            if (state.todos.length >= MAX_TODOS) {
                // 二次保险：选色面板打开期间条数若被改满，同样不写入、不递增 id
                state.limitNotice = LIMIT_MSG;
                state.picking = false;
            } else {
                var newId = "t" + state.nextId;
                state.nextId++;
                state.todos.push({
                    id: newId,
                    name: state.draft.name,
                    date: state.draft.date,
                    color: picked.key,
                    pinned: false,
                    created: state.nextId,
                    done_at: null
                });
                state.picking = false;
                state.editing = null; // 选色新增与编辑态互斥，异常并存时以新增为准
                resetDraft(state);
                state.limitNotice = "";
                state.view = "active";
            }
        }
    } else if (id === "cancel-pick") {
        // 编辑态下改色/选色面板被取消：草稿要恢复到编辑目标，不能清空成「看起来在新增」
        var cancelEdit = state.editing ? findTodo(state, state.editing) : null;
        state.picking = false;
        state.recolor = null;
        if (cancelEdit) state.draft = { name: cancelEdit.name, date: cancelEdit.date };
        else resetDraft(state);
    } else if (id === "sortmenu") {
        state.sortMenu = true;
        closePanels(state, "sortMenu");
    } else if (id === "cancel-sort") {
        state.sortMenu = false;
    } else if (id.indexOf("setsort-") === 0) {
        var mode = id.slice(8);
        if (MODES.indexOf(mode) >= 0) {
            state.sortMode = mode;
            state.sortTouched = true;
        }
        state.sortMenu = false;
    } else if (id.indexOf("recolor-") === 0) {
        var recolorItem = findTodo(state, id.slice(8));
        if (recolorItem) {
            closePanels(state);
            state.recolor = recolorItem.id;
        }
    } else if (id === "view-active" || id === "view-done" || id === "show-done") {
        // 切页签不动编辑态：切回来还能接着改
        state.view = id === "view-done" ? "done"
            : (id === "view-active" ? "active" : (state.view === "active" ? "done" : "active"));
        closePanels(state);
    } else if (id.indexOf("done-") === 0) {
        var doneItem = findTodo(state, id.slice(5));
        if (doneItem) {
            doneItem.done_at = today;
            if (state.editing === doneItem.id) state.editing = null;
            if (state.recolor === doneItem.id) state.recolor = null;
        }
    } else if (id.indexOf("restore-") === 0) {
        var restoreItem = findTodo(state, id.slice(8));
        if (restoreItem) restoreItem.done_at = null;
    } else if (id.indexOf("pin-") === 0) {
        var pinnedItem = findTodo(state, id.slice(4));
        if (pinnedItem) pinnedItem.pinned = !pinnedItem.pinned;
    } else if (id.indexOf("delete-") === 0) {
        var deleteId = id.slice(7);
        var deleted = findTodo(state, deleteId);
        state.todos = state.todos.filter(function (item) { return item.id !== deleteId; });
        if (state.editing === deleteId) state.editing = null;
        if (state.recolor === deleteId) state.recolor = null;
        state.undo = deleted ? clone(deleted) : null;
        state.limitNotice = deleted ? "已删除「" + clean(deleted.name, 8) + "」，点↩撤销" : "";
    } else if (id === "undo-delete") {
        if (state.undo && state.todos.length < MAX_TODOS) {
            state.todos.push(state.undo);
            state.undo = null;
            state.limitNotice = "";
        }
    } else if (id === "filter-all") {
        state.colorFilter = "";
        state.page = 0;
    } else if (id.indexOf("filter-") === 0) {
        var filterKey = id.slice(7);
        if (maps.index[filterKey] !== undefined) {
            state.colorFilter = filterKey;
            state.page = 0;
        }
    } else if (id === "page-prev") {
        state.page = Math.max(0, (parseInt(state.page, 10) || 0) - 1);
    } else if (id === "page-next") {
        state.page = (parseInt(state.page, 10) || 0) + 1;
    } else if (id.indexOf("edit-") === 0) {
        var editItem = findTodo(state, id.slice(5));
        if (editItem) {
            closePanels(state);
            state.editing = editItem.id;
            state.draft = { name: editItem.name, date: editItem.date };
        }
    }

    // 动作可能删掉浮层指向的目标：当场收敛引用，不等下一次 refresh 自愈
    if (state.cal && state.cal.target !== "draft" && !findTodo(state, state.cal.target)) state.cal = null;
    if (state.menuId && !findTodo(state, state.menuId)) state.menuId = null;
    if (state.recolor && !findTodo(state, state.recolor)) state.recolor = null;
    if (state.editing && !findTodo(state, state.editing)) state.editing = null;

    return {
        state: state, today: today, nowMs: nowMs, offsetMin: offsetMin,
        countdownMode: countdownMode, soonMode: soonMode, overdueMode: overdueMode,
        colors: colors, maps: maps, statMode: statMode,
        carouselMode: carouselMode, carouselColor: carouselColor,
        pinnedTime: pinnedTime,
        todayDay: scanDate(today).day
    };
}

// ---- 画布节点 ----
function buttonNode(rect, text, action, opts) {
    opts = opts || {};
    return {
        group: [
            { rect: rect, r: opts.r || 8, fill: opts.fill || "$bg", stroke: opts.stroke || "$track", width: 1 },
            {
                text: text,
                at: [rect[0] + rect[2] / 2, rect[1] + rect[3] / 2 + 4],
                size: opts.size || 11,
                align: "center",
                fill: opts.color || "$text",
                weight: opts.weight === undefined ? 700 : opts.weight
            }
        ],
        hit: { action: action },
        hover: { opacity: 0.85, hint: opts.hint || text }
    };
}

// 行首按钮：未完成画勾、已完成画回转箭头，位置与尺寸完全一致
function markNode(item, top, isDone) {
    var x = 22, cy = top + 20;
    var group = [
        { rect: [x - 8, top + 10, 16, 20], r: 6, fill: "#00000000" },
        { rect: [x - 7, cy - 7, 14, 14], r: 4, fill: "#0000001A" }
    ];
    if (isDone) {
        group.push({ path: "M" + (x + 3.5) + " " + (cy - 3) + " L" + (x - 3.5) + " " + (cy - 3) + " L" + (x - 3.5) + " " + (cy + 3), stroke: "#000000", width: 1.3, cap: "round" });
        group.push({ path: "M" + (x - 3.5) + " " + (cy - 3) + " Q" + (x + 4) + " " + (cy - 7) + " " + (x + 3.5) + " " + (cy + 3), stroke: "#000000", width: 1.3, cap: "round" });
    } else {
        group.push({ path: "M" + (x - 3.5) + " " + cy + " L" + (x - 1) + " " + (cy + 2.5) + " L" + (x + 4) + " " + (cy - 3.5), stroke: "#000000", width: 1.3, cap: "round" });
    }
    return {
        group: group,
        hit: { action: (isDone ? "restore-" : "done-") + item.id },
        hover: { hint: isDone ? "取消完成" : "标记完成" }
    };
}

function moreNode(item, top) {
    var x = 356, cy = top + 20;
    return {
        group: [
            { rect: [x - 10, top + 10, 20, 20], r: 6, fill: "#00000000" },
            { circle: [x - 6, cy, 1.7], fill: "#000000" },
            { circle: [x, cy, 1.7], fill: "#000000" },
            { circle: [x + 6, cy, 1.7], fill: "#000000" }
        ],
        hit: { action: "more-" + item.id },
        hover: { hint: "更多操作" }
    };
}

function calendarNodes(state, today) {
    var nodes = [];
    var cal = state.cal;
    nodes.push({ rect: [6, 44, 375, 262], r: 12, fill: "$card", stroke: "$track", width: 1 });
    nodes.push(buttonNode([16, 52, 28, 24], "‹", "cal-prev", { hint: "上个月" }));
    nodes.push({ text: str(cal.month).replace("-", "年") + "月", at: [194, 69], size: 13, align: "center", weight: 700, fill: "$text" });
    nodes.push(buttonNode([280, 52, 50, 24], "清除", "cal-clear", { hint: "清除日期" }));
    nodes.push(buttonNode([337, 52, 36, 24], "›", "cal-next", { hint: "下个月" }));

    for (var w = 0; w < 7; w++) {
        nodes.push({ text: WEEKDAYS[w], at: [46 + w * 50, 91], size: 10, align: "center", fill: "$muted", weight: 700 });
    }

    var firstDay = firstWeekday(cal.month);
    var totalDays = daysInMonth(cal.month);
    for (var index = 0; index < 42; index++) {
        var dayNumber = index - firstDay + 1;
        if (dayNumber < 1 || dayNumber > totalDays) continue;
        var x = 22 + (index % 7) * 50;
        var y = 96 + Math.floor(index / 7) * 25;
        var cellDate = cal.month + "-" + pad2(dayNumber);
        var selected = cellDate === cal.date;
        var isToday = cellDate === today;
        nodes.push({
            group: [
                { rect: [x, y, 44, 22], r: 8, fill: selected ? "#E26663" : (isToday ? "$card" : "$bg"), stroke: selected ? "#E26663" : "$track", width: 1 },
                { text: String(dayNumber), at: [x + 22, y + 16], size: 11, align: "center", fill: selected ? "#FFFFFF" : (isToday ? "#E26663" : "$text"), weight: 700 }
            ],
            hit: { action: "cal-day-" + cellDate },
            hover: { hint: cellDate }
        });
    }

    nodes.push(buttonNode([16, 248, 92, 24], cal.withTime ? "时间:开" : "时间:关", "cal-time-toggle", {
        fill: cal.withTime ? "#E26663" : "$bg",
        stroke: cal.withTime ? "#E26663" : "$track",
        color: cal.withTime ? "#FFFFFF" : "$muted",
        hint: "时间是可选项"
    }));
    if (cal.withTime) {
        nodes.push(buttonNode([116, 248, 22, 24], "−", "cal-hour-down", { hint: "小时减一" }));
        nodes.push({ text: pad2(cal.hour), at: [149, 266], size: 12, align: "center", weight: 700, fill: "$text" });
        nodes.push(buttonNode([160, 248, 22, 24], "+", "cal-hour-up", { hint: "小时加一" }));
        nodes.push({ text: ":", at: [192, 266], size: 12, align: "center", weight: 700, fill: "$text" });
        nodes.push(buttonNode([202, 248, 22, 24], "−", "cal-min-down", { hint: "分钟减五" }));
        nodes.push({ text: pad2(cal.minute), at: [235, 266], size: 12, align: "center", weight: 700, fill: "$text" });
        nodes.push(buttonNode([246, 248, 22, 24], "+", "cal-min-up", { hint: "分钟加五" }));
    } else {
        nodes.push({ text: "仅日期，点左侧开启时间", at: [120, 266], size: 10, fill: "$muted", max_width: 148, lines: 1, weight: 700 });
    }
    nodes.push(buttonNode([278, 248, 44, 24], "确定", "cal-ok", { fill: "#E26663", stroke: "#E26663", color: "#FFFFFF", weight: 700 }));
    nodes.push(buttonNode([328, 248, 44, 24], "取消", "cal-cancel", { hint: "关闭日历" }));
    return nodes;
}

// 宿主的「画布文字」计数把 hover.hint 也算进去，按同一口径统计
function textChars(nodes) {
    var total = 0;
    for (var i = 0; i < nodes.length; i++) {
        var nd = nodes[i];
        if (typeof nd.text === "string") total += nd.text.length;
        if (nd.hover && typeof nd.hover.hint === "string") total += nd.hover.hint.length;
        if (nd.group && nd.group.length) total += textChars(nd.group);
    }
    return total;
}

// 常驻项的日期/倒计时文案：仅当设置打开时生成，与行内同一套时间口径
function pinnedTimeOf(item, result) {
    if (!result.pinnedTime || !item.date) return "";
    var p = scanDate(item.date, result.offsetMin);
    var days = p.day === null || result.todayDay === null ? null : p.day - result.todayDay;
    var ty = parseInt(str(result.today).slice(0, 4), 10);
    return clean(dateTextOf(item.date, p, days, result.nowMs, result.countdownMode, "normal", ty), 16);
}

// 轮播卡片文字量估算：名称 ≤20（+ 可选的日期/倒计时），只算长度
function slideCost(item, result) {
    var t = pinnedTimeOf(item, result);
    return (clean(item.name, 20) || "待办").length + (t ? t.length + 3 : 0);
}

// 一张常驻小画布 = 一条待办（左侧色块 + 可横向滚动的名称；默认不显示日期/倒计时）
function carouselSlide(item, index, colors, maps, result) {
    var title = clean(item.name, 20) || "待办";
    var t = pinnedTimeOf(item, result);
    if (t) title += " · " + t;
    return {
        width: 150,
        fit_width: true,
        nodes: [
            { translate: [1, 6], group: [
                { rect: [0, 0, 9, 11], r: 3, fill: colorHex(maps, colors, item.color, index), stroke: "#00000033", width: 1 }
            ] },
            { clip: [15, 0, 133, 22], group: [
                { text: title, at: [15, 15.5], size: 11.5, fill: "$text",
                  max_width: 133, lines: 1, weight: 700,
                  id: "pin-" + item.id,
                  loop: { kind: "flow", period_ms: 4900 } }
            ] }
        ]
    };
}

function summaryOf(state, isDoneView) {
    if (state.limitNotice && !state.cal) return state.limitNotice;
    if (state.cal) return "选日期；时间可选，点确定保存";
    if (state.sortMenu) return "选择一种排序方式，选中后立即生效";
    if (state.recolor) return "点颜色修改标签，点取消返回";
    if (state.picking) return "选一个颜色即可添加，或点取消";
    if (state.menuId) return "右侧选择操作，点取消返回";
    if (state.editing) {
        var editingItem = findTodo(state, state.editing);
        return "正在编辑：" + clean(editingItem ? editingItem.name : "", 16) + " · 回车保存，清空回车放弃";
    }
    return isDoneView ? "点↩取消完成；点…管理这条" : "回车添加 → 选色 · 勾完成 · 点…置顶/改色/编辑/删除";
}

function render(result) {
    var state = result.state;
    var today = result.today;
    var nowMs = result.nowMs;
    var offsetMin = result.offsetMin;
    var todayDay = result.todayDay;
    var countdownMode = result.countdownMode;
    var soonMode = result.soonMode;
    var overdueMode = result.overdueMode;
    var colors = result.colors;
    var maps = result.maps;
    var todayYear = parseInt(today.slice(0, 4), 10);
    if (isNaN(todayYear)) todayYear = 0;

    var active = [], done = [], pinnedCount = 0, todayDone = 0;
    for (var i = 0; i < state.todos.length; i++) {
        var t = state.todos[i];
        if (t.done_at) {
            done.push(t);
            if (str(t.done_at).slice(0, 10) === today) todayDone++;
        } else {
            active.push(t);
            if (t.pinned) pinnedCount++;
        }
    }
    var isDoneView = state.view === "done";
    var list = isDoneView
        ? done.slice().sort(function (a, b) {
            var x = str(a.done_at), y = str(b.done_at);
            return x < y ? 1 : (x > y ? -1 : 0);
        })
        : sortedTodos(active, state.sortMode, maps, todayDay, nowMs, offsetMin);
    if (state.colorFilter) {
        var filterKeyNow = state.colorFilter;
        list = list.filter(function (it) { return it.color === filterKeyNow; });
    }
    var stat = result.statMode === "total" ? done.length : todayDone;

    var totalPages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    var page = parseInt(state.page, 10);
    if (isNaN(page) || page < 0) page = 0;
    if (page > totalPages - 1) page = totalPages - 1;
    state.page = page;
    var pageList = list.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

    var fullMark = state.todos.length >= MAX_TODOS ? " · 已满" : "";
    var label = isDoneView
        ? "已完成 " + done.length + " 项（累计）"
        : "待办 " + active.length + " 项" + (pinnedCount ? " · 置顶 " + pinnedCount : "") + fullMark;

    var status = {
        state: "idle",
        label: label,
        summary: summaryOf(state, isDoneView),
        fields: [
            { key: "name", label: "待办内容", max: 60, value: state.draft.name }
        ],
        actions: [{ id: "add", label: "添加" }]
    };

    var nodes = [];
    nodes.push({ rect: [0, 0, 387, 40], r: 10, fill: "$card" });
    var tabTop = 5;
    var tabH = 30;
    var tabGap = 6;
    var tabW = (387 - 12 - tabGap * 2) / 3; // 左右各留 6px，三等分
    function tabNode(text, i, action, opts) {
        var rect = [6 + i * (tabW + tabGap), tabTop, tabW, tabH];
        return {
            group: [
                { rect: rect, r: 9, fill: opts.fill || "$bg", stroke: "$track", width: 1 },
                {
                    text: text,
                    at: [rect[0] + rect[2] / 2, rect[1] + rect[3] / 2 + 5],
                    size: 12,
                    align: "center",
                    weight: 700,
                    fill: opts.color || "$text"
                }
            ],
            hit: { action: action },
            hover: { opacity: 0.85, hint: opts.hint || text }
        };
    }
    nodes.push(tabNode("待办 " + active.length, 0, "view-active", {
        fill: isDoneView ? "$bg" : "$card",
        color: isDoneView ? "$muted" : "#E26663",
        hint: "查看待办"
    }));
    var statTotal = result.statMode === "total";
    nodes.push(tabNode((statTotal ? "累计完成 " : "今日完成 ") + stat, 1, "view-done", {
        fill: isDoneView ? "$card" : "$bg",
        color: isDoneView ? "#E26663" : "$muted",
        hint: statTotal ? "查看已完成事项（累计完成数）" : "查看已完成事项（今日完成数）"
    }));
    nodes.push(tabNode("排序:" + MODE_LABEL[state.sortMode], 2, "sortmenu", { hint: "选择排序方式" }));

    var top = LIST_TOP;

    // 颜色筛选栏：只在列表页常驻；色块沿用设置的顺序，撤销按钮共用同一行右端
    function filterNodes() {
        var fNodes = [], fy = FILTER_TOP, fh = 20;
        fNodes.push(buttonNode([6, fy, 34, fh], "全部", "filter-all", {
            fill: state.colorFilter ? "$bg" : "$card",
            stroke: state.colorFilter ? "$track" : "#E26663",
            size: 10, r: 6, hint: "显示全部颜色"
        }));
        for (var fc = 0; fc < colors.length && fc < 8; fc++) {
            var fx = 44 + fc * 34;
            var on = state.colorFilter === colors[fc].key;
            fNodes.push({
                group: [
                    { rect: [fx, fy + 1, 30, 18], r: 8, fill: colors[fc].hex,
                      stroke: on ? "#E26663" : "$track", width: on ? 2 : 1 }
                ],
                hit: { action: "filter-" + colors[fc].key },
                hover: { opacity: 0.85, hint: "只看第 " + (fc + 1) + " 个颜色" }
            });
        }
        if (state.undo) {
            fNodes.push(buttonNode([320, fy, 60, fh], "↩ 撤销", "undo-delete", {
                fill: "#E26663", stroke: "#E26663", color: "#FFFFFF",
                size: 10, r: 6, hint: "恢复刚删除的待办"
            }));
        }
        return fNodes;
    }

    // 只读预览：排序菜单与「…」改动页共用，左半显示当页前 5 行
    function previewRows(count) {
        for (var pv = 0; pv < count; pv++) {
            var pit = pageList[pv];
            var py = top + pv * 40;
            nodes.push({ rect: [4, py + 2, 186, 36], r: 10, fill: colorHex(maps, colors, pit.color, pv % colors.length) + "E6" });
            nodes.push({ text: ellipsis(pit.name, 168, 12), at: [16, py + 25], size: 12, fill: "#000000", max_width: 168, lines: 1, weight: 700 });
        }
    }

    if (state.cal) {
        nodes = nodes.concat(calendarNodes(state, today));
    } else if (state.sortMenu) {
        previewRows(Math.min(pageList.length, 5));
        nodes.push({ rect: [194, 44, 187, 202], r: 12, fill: "$card", stroke: "$track", width: 1 });
        nodes.push({ text: "选择排序方式", at: [206, 64], size: 12, weight: 700, fill: "$text", max_width: 163, lines: 1 });
        for (var m = 0; m < MODES.length; m++) {
            var mode = MODES[m], my = 74 + m * 30; // 5 档紧凑排列，仍在同一面板内
            var current = state.sortMode === mode;
            nodes.push({
                group: [
                    { rect: [202, my, 171, 26], r: 9, fill: current ? "$card" : "$bg", stroke: "$track", width: 1 },
                    { text: MODE_FULL[mode], at: [212, my + 18], size: 11, fill: current ? "#E26663" : "$text", max_width: 151, lines: 1, weight: 700 }
                ],
                hit: { action: "setsort-" + mode },
                hover: { opacity: 0.85, hint: MODE_FULL[mode] }
            });
        }
        nodes.push(buttonNode([202, 226, 171, 20], "取消", "cancel-sort", { hint: "关闭" }));
    } else if (state.picking || state.recolor) {
        var recolorItem = state.recolor ? findTodo(state, state.recolor) : null;
        var panelTitle = recolorItem ? "改颜色 · " + recolorItem.name : "选颜色 · " + state.draft.name;
        nodes.push({ rect: [6, 48, 375, 80], r: 12, fill: "$card", stroke: "$track", width: 1 });
        nodes.push({ text: ellipsis(panelTitle, 285, 12), at: [18, 70], size: 12, fill: "$text", max_width: 285, lines: 1, weight: 700 });
        for (var c = 0; c < colors.length && c < 8; c++) {
            nodes.push({
                group: [
                    { rect: [18 + c * 37, 82, 32, 28], r: 9, fill: colors[c].hex, stroke: "$track", width: 1 }
                ],
                hit: { action: "pick-" + colors[c].key },
                hover: { opacity: 0.85, hint: "选择这个颜色" }
            });
        }
        nodes.push(buttonNode([318, 82, 52, 28], "取消", "cancel-pick", { hint: "取消" }));
    } else if (state.menuId) {
        var menuItem = findTodo(state, state.menuId);
        if (menuItem) {
            previewRows(Math.min(pageList.length, 5));
            nodes.push({ rect: [194, 48, 187, 196], r: 12, fill: "$card", stroke: "$track", width: 1 });
            nodes.push({ text: ellipsis("操作 · " + menuItem.name, 163, 12), at: [206, 70], size: 12, weight: 700, fill: "$text", max_width: 163, lines: 1 });
            var menuRows = [
                { label: menuItem.pinned ? "取消置顶" : "置顶", action: "pin-" + menuItem.id },
                { label: "改色", action: "recolor-" + menuItem.id },
                { label: "编辑", action: "edit-" + menuItem.id },
                { label: "删除", action: "delete-" + menuItem.id }
            ];
            for (var mi = 0; mi < menuRows.length; mi++) {
                var row = menuRows[mi], rowY = 80 + mi * 34;
                nodes.push({
                    group: [
                        { rect: [202, rowY, 171, 30], r: 9, fill: "$bg", stroke: "$track", width: 1 },
                        { text: row.label, at: [212, rowY + 20], size: 11, fill: mi === 3 ? "#E26663" : "$text", max_width: 151, lines: 1, weight: 700 }
                    ],
                    hit: { action: row.action },
                    hover: { opacity: 0.85, hint: row.label }
                });
            }
            nodes.push(buttonNode([202, 216, 171, 24], "取消", "close-menu", { hint: "关闭" }));
        }
    } else {
        nodes = nodes.concat(filterNodes());
        var rowHeight = 40;
        var viewHeight = 200; // 整 5 行：228 会露出第 6 行上半截并被分页条压住
        var dateRight = 342; // 日期右缘：紧贴「…」按钮左侧
        var hintCap = Math.floor(HINT_BUDGET / Math.max(1, pageList.length));
        var rowNodes = [];
        for (var r = 0; r < pageList.length; r++) {
            var item = pageList[r];
            var y = top + r * rowHeight;
            rowNodes.push({ rect: [4, y + 2, 379, 36], r: 10, fill: "$card", stroke: "$track", width: 1 });
            rowNodes.push({ rect: [4, y + 2, 379, 36], r: 10, fill: colorHex(maps, colors, item.color, r % colors.length) + "E6" });
            rowNodes.push(markNode(item, y, isDoneView));
            // 名称按可见宽度截断并补省略号；被截时 hover.hint 放全文（计入 2000 字预算）
            var fullName = str(item.name);
            var shownName = ellipsis(fullName, NAME_MAX_W, 14);
            var nameNode = { text: shownName, at: [40, y + 25], size: 14, fill: "#000000", max_width: NAME_MAX_W, lines: 1, weight: 700 };
            if (shownName !== fullName) {
                var hint = fullName.slice(0, hintCap);
                nameNode.hover = { hint: hint.length < fullName.length ? hint + "…" : hint };
            }
            rowNodes.push(nameNode);
            if (item.date) {
                // 一行只解析一次日期，供逾期判断、临近判断与文案共用
                var p = scanDate(item.date, offsetMin);
                var days = p.day === null || todayDay === null ? null : p.day - todayDay;
                var clockOk = p.clock && p.ms === p.ms && nowMs === nowMs;
                var rowLate = clockOk ? p.ms < nowMs : (days !== null && days < 0);
                // 「已完成」页签只回看截止日期：不标逾期、不突出
                var late = !isDoneView && rowLate;
                var soon = !isDoneView && !rowLate && clockOk &&
                    countdownMode !== "off" && p.ms - nowMs < 86400000;
                var highlighted = (late && overdueMode === "highlight") || (soon && soonMode === "highlight");
                var text = dateTextOf(item.date, p, days, nowMs, countdownMode, isDoneView ? "actual" : overdueMode, todayYear);
                // 日期贴「…」左侧：右缘固定，按文字长度向左展开；上限 110 容得下跨年带年份的文案
                var pillW = Math.min(110, pillWidth(text));
                var pillX = dateRight - pillW;
                if (highlighted) {
                    rowNodes.push({ rect: [pillX, y + 8, pillW, 24], r: 12, fill: "#FFFFFFCC" });
                }
                rowNodes.push({
                    text: text, at: [pillX + pillW / 2, y + 24], size: 11, align: "center",
                    fill: highlighted ? "#7F1D1D" : "#000000", max_width: pillW - 8, lines: 1, weight: 700
                });
            }
            rowNodes.push(moreNode(item, y));
        }
        nodes.push({
            group: rowNodes,
            clip: [0, top, 387, viewHeight],
            scroll: { axis: "y", content: Math.max(viewHeight, top + pageList.length * rowHeight) }
        });
        if (totalPages > 1 || state.colorFilter) {
            // 筛选态即使只有一页也显示状态文字，让用户知道当前不是全量
            nodes.push({
                text: (page + 1) + "/" + totalPages + " 页 · 共 " + list.length + " 项" + (state.colorFilter ? "（已筛选）" : ""),
                at: [10, PAGER_TOP + 16], size: 9, fill: "$muted", max_width: 230, lines: 1, weight: 700
            });
            if (page > 0) nodes.push(buttonNode([262, PAGER_TOP, 56, 24], "上一页", "page-prev", { hint: "上一页" }));
            if (page < totalPages - 1) nodes.push(buttonNode([324, PAGER_TOP, 56, 24], "下一页", "page-next", { hint: "下一页" }));
        }
    }

    if (!state.cal) {
        nodes.push({ rect: [6, INPUT_TOP, 240, 28], r: 8, fill: "$card", stroke: "$track", width: 1 });
        nodes.push({
            group: [
                { rect: [252, INPUT_TOP, 129, 28], r: 8, fill: "$card", stroke: "$track", width: 1 },
                { text: state.draft.date ? dateButtonText(state.draft.date, todayYear) : (state.editing ? "改日期" : "日期/时间"), at: [263, INPUT_TOP + 18], size: 11, fill: state.draft.date ? "$text" : "$muted", max_width: 106, lines: 1, weight: 700 }
            ],
            // 编辑态复用这个按钮改「当前编辑那条」的日期，不额外占 hit
            hit: { action: state.editing ? "cal-item-" + state.editing : "cal-draft" },
            hover: { opacity: 0.85, hint: state.editing ? "日历：修改这条待办的日期时间" : "弹出日历选择日期，时间可选" }
        });
    }

    // ---- 岛上常驻位轮播：pinned.canvas 由宿主每 8 秒切换 ----
    var carMode = str(result.carouselMode);
    var carColor = parseInt(result.carouselColor, 10);
    if (isNaN(carColor) || carColor < 1) carColor = 1;
    var carKey = colors.length ? colors[Math.min(carColor - 1, colors.length - 1)].key : "";
    var carItems = [];
    if (carMode !== "off") {
        var carBase = isDoneView ? sortedTodos(active, state.sortMode, maps, todayDay, nowMs, offsetMin) : list;
        for (var ci = 0; ci < carBase.length; ci++) {
            var cit = carBase[ci];
            if (carMode === "pinned" && !cit.pinned) continue;
            if (carMode === "color" && cit.color !== carKey) continue;
            if (carMode === "urgent" || carMode === "late") {
                var kind = dueKind(cit, todayDay, nowMs, offsetMin);
                if (carMode === "late" ? kind !== 2 : kind === 0) continue;
            }
            carItems.push(cit);
        }
    }
    var carSlides = carItems;
    var carNext = null;
    // 主画布与常驻画布共用「2000 字」额度，主画布用得多就缩小轮播批次
    var baseChars = textChars(nodes);
    var carBatch = CAROUSEL_SLIDES;
    if (carItems.length) {
        var costSum = 0;
        for (var csi = 0; csi < carItems.length; csi++) costSum += slideCost(carItems[csi], result);
        var fitByText = Math.floor((TEXT_BUDGET - baseChars) / (Math.ceil(costSum / carItems.length) || 1));
        if (fitByText < carBatch) carBatch = fitByText > 0 ? fitByText : 0;
    }
    if (carBatch === 0) {
        carSlides = [];
    } else if (carItems.length > carBatch) {
        // 按估算批次取窗口；实际字数超预算就缩小批次重取，保证位移等于实际张数、不跳过待办
        for (var tryNo = 0; tryNo < 3 && carBatch > 0; tryNo++) {
            var carWin = Math.floor(Math.floor(nowMs / 1000) / (CAROUSEL_PERIOD * carBatch));
            var carStart = (carWin * carBatch) % carItems.length;
            var picked = carItems.slice(carStart, carStart + carBatch)
                .concat(carItems.slice(0, Math.max(0, carStart + carBatch - carItems.length)));
            var fits = 0;
            var usedChars = baseChars;
            for (var fi = 0; fi < picked.length; fi++) {
                var fitCost = slideCost(picked[fi], result);
                if (usedChars + fitCost > TEXT_BUDGET) break;
                usedChars += fitCost;
                fits++;
            }
            if (fits === picked.length) {
                carSlides = picked;
                carNext = (carWin + 1) * CAROUSEL_PERIOD * carBatch;
                break;
            }
            carBatch = fits;
        }
        if (carNext === null) carSlides = [];
    }

    var out = {
        status: status,
        canvas: { height: CANVAS_H, nodes: nodes },
        storage: state
    };
    if (carSlides.length) {
        var carCanvases = [];
        for (var si = 0; si < carSlides.length; si++) {
            carCanvases.push(carouselSlide(carSlides[si], si, colors, maps, result));
        }
        out.pinned = { canvas: carCanvases.length === 1 ? carCanvases[0] : carCanvases };
        if (carNext) out.next_refresh_at = carNext;
    }
    return out;
}

function refresh(input) {
    return render(compute(input || {}));
}

function action(input) {
    return render(compute(input || {}));
}

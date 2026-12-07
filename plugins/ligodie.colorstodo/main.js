// 分色待办 · 岛仔 SDK v1 独立状态页
// 每次 refresh / action 都从头运行；待办、编辑/选色/日历/排序状态全部保存在 storage。

// 8 个预设色：整体提亮，保证黑色文字在底色上有足够对比
var COLOR_HEX = {
    red: "#FF8F8A", orange: "#FFB35C", yellow: "#FFD85E", green: "#8FDD86",
    teal: "#6FDDD3", blue: "#82B4FF", purple: "#C29BFA", pink: "#FF9ECC"
};
// 默认只有 4 个预设色（红黄蓝绿），其余槽位由用户在设置页自行添加
var DEFAULT_COLORS = [
    { key: "c0", label: "", hex: COLOR_HEX.red },
    { key: "c1", label: "", hex: COLOR_HEX.yellow },
    { key: "c2", label: "", hex: COLOR_HEX.blue },
    { key: "c3", label: "", hex: COLOR_HEX.green }
];
var MODES = ["smart", "color", "date", "added"];
var MODE_LABEL = { smart: "置顶", color: "颜色", date: "日期", added: "添加" };
var MODE_FULL = { smart: "置顶优先", color: "颜色优先", date: "日期优先", added: "添加顺序" };
var WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];
// 单页待办上限（5 的倍数）。宿主每画布最多 64 个点击区：
//   收起态 = 固定 4（3 页签 / 草稿日期）+ 翻页键最多 2 + 每行 2（完成、…）
//   20 行时为 4 + 2 + 40 = 46；展开「…」菜单时列表为只读预览，右半 4 项 + 取消 = 5
//   即便按「展开时行仍可点」的最坏估计也只有 4 + 2 + 40 + 5 = 51，均留有余量。
var PAGE_SIZE = 20;
// 岛上常驻位轮播（照便签本）：宿主每 8 秒切一张 pinned.canvas，单批最多 32 张
var CAROUSEL_PERIOD = 8;
var CAROUSEL_SLIDES = 32;

function str(value) {
    return value === null || value === undefined ? "" : String(value);
}

function clean(value, max) {
    return str(value).replace(/^\s+|\s+$/g, "").slice(0, max);
}

function clone(value) {
    try {
        return JSON.parse(JSON.stringify(value));
    } catch (e) {
        return null;
    }
}

function pad2(n) {
    return (n < 10 ? "0" : "") + n;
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
        // 只认 8 个预设色名，不再支持自定义 HEX
        var hex = COLOR_HEX[str(row.hex).toLowerCase()];
        // 空行/被删行直接跳过，保证选色面板数量随设置增删同步变化
        if (!hex) continue;
        colors.push({ key: "c" + i, label: "", hex: hex });
    }
    return colors.length ? colors : DEFAULT_COLORS.slice();
}

// 把历史颜色值（hex 或颜色名）映射为当前调色板的标签 key。
function resolveColorKey(value, colors, index) {
    var raw = str(value).trim().toLowerCase();
    var byName = COLOR_HEX[raw];
    if (byName) raw = byName.toLowerCase();
    for (var i = 0; i < colors.length; i++) {
        if (colors[i].hex.toLowerCase() === raw) return colors[i].key;
    }
    var keyMatch = /^c(\d+)$/.exec(raw);
    if (keyMatch) {
        var n = parseInt(keyMatch[1], 10);
        if (n >= 0 && n < colors.length) return colors[n].key;
    }
    // 旧版本遗留的自定义 hex 统一回退到预设色，确保只用 8 个预设色
    return colors[colors.length > index ? index : 0].key;
}

function colorHex(colors, key, fallbackIndex) {
    for (var i = 0; i < colors.length; i++) {
        if (colors[i].key === key) return colors[i].hex;
    }
    return colors[colors.length > fallbackIndex ? fallbackIndex : 0].hex;
}

function findColor(colors, key) {
    for (var i = 0; i < colors.length; i++) {
        if (colors[i].key === key) return colors[i];
    }
    return null;
}

function colorIndex(colors, key, fallbackIndex) {
    for (var i = 0; i < colors.length; i++) {
        if (colors[i].key === key) return i;
    }
    return fallbackIndex === undefined ? 999 : fallbackIndex;
}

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
        draft: { name: "", date: "" }
    };
}

function findTodo(state, id) {
    for (var i = 0; i < state.todos.length; i++) {
        if (state.todos[i].id === id) return state.todos[i];
    }
    return null;
}

function normalize(state, colors) {
    if (!state || typeof state !== "object") state = defaultStorage();
    if (!Array.isArray(colors) || !colors.length) colors = DEFAULT_COLORS.slice();
    if (!Array.isArray(state.todos)) state.todos = [];
    if (state.todos.length > 50) state.todos = state.todos.slice(0, 50);
    for (var i = 0; i < state.todos.length; i++) {
        var item = state.todos[i] || {};
        item.id = clean(item.id, 20) || ("t" + (i + 1));
        item.name = clean(item.name, 60) || ("待办 " + (i + 1));
        item.date = clean(item.date, 20);
        item.color = resolveColorKey(item.color, colors, i % colors.length);
        item.pinned = !!item.pinned;
        item.created = parseInt(item.created, 10);
        if (isNaN(item.created)) item.created = i + 1;
        item.done_at = item.done_at ? clean(item.done_at, 10) : null;
        state.todos[i] = item;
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
    if (state.recolor && !findTodo(state, state.recolor)) state.recolor = null;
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
    if (state.cal && state.cal.target !== "draft" && !findTodo(state, state.cal.target)) state.cal = null;
    if (!state.draft || typeof state.draft !== "object") state.draft = { name: "", date: "" };
    state.draft.name = clean(state.draft.name, 60);
    state.draft.date = clean(state.draft.date, 20);
    if (state.editing && !findTodo(state, state.editing)) state.editing = null;
    // 「…」改动页：目标必须存在，且与其它弹层互斥
    state.menuId = state.menuId ? clean(state.menuId, 20) : null;
    if (state.menuId && !findTodo(state, state.menuId)) state.menuId = null;
    if (state.menuId) {
        state.cal = null;
        state.sortMenu = false;
        state.picking = false;
        state.recolor = null;
        state.editing = null;
    }
    return state;
}

// ---- 日期时间工具 ----
function toMs(value) {
    var s = str(value).trim();
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(s)) return Date.parse(s.replace(" ", "T") + ":00+08:00");
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return Date.parse(s + "T00:00:00+08:00");
    return NaN;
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

function localNow(nowMs, today) {
    if (isNaN(nowMs)) {
        return normalizeDate(str(today) + " 09:00", today);
    }
    return new Date(nowMs + 8 * 3600000).toISOString().slice(0, 16).replace("T", " ");
}

function dayDiff(date, today) {
    if (!date || !today) return null;
    var target = toMs(str(date).slice(0, 10));
    var base = toMs(str(today).slice(0, 10));
    if (isNaN(target) || isNaN(base)) return null;
    return Math.round((target - base) / 86400000);
}

function countdownText(milliseconds, isLeft) {
    var hours = Math.floor(milliseconds / 3600000);
    var minutes = Math.floor((milliseconds % 3600000) / 60000);
    var body;
    if (hours > 0) body = hours + "时" + minutes + "分";
    else if (minutes > 0) body = minutes + "分";
    else body = "不到1分";
    return (isLeft ? "剩" : "逾") + body;
}

function dateShort(date, today, nowMs, threshold) {
    var ms = toMs(date);
    var days = dayDiff(date, today);
    var hasTime = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(str(date));
    if (hasTime && !isNaN(ms) && !isNaN(nowMs) && threshold > 0) {
        var diff = ms - nowMs;
        if (diff >= 0 && diff < threshold * 3600000) return countdownText(diff, true);
        if (diff < 0 && diff > -24 * 3600000) return countdownText(-diff, false);
    }
    if (days === 0) {
        var todayTime = str(date).slice(11, 16);
        return todayTime ? "今天 " + todayTime : "今天";
    }
    if (days === 1) return "明天";
    if (days !== null && days < 0) return "逾期" + (-days) + "天";
    var base = str(date).slice(5, 10).replace("-", "/");
    var time = str(date).slice(11, 16);
    return base + (time ? " " + time : "");
}

// ---- 日历工具 ----
function monthParts(month) {
    var match = /^(\d{4})-(\d{2})$/.exec(str(month));
    if (!match) return null;
    return { y: parseInt(match[1], 10), m: parseInt(match[2], 10) };
}

function shiftMonth(month, delta) {
    var parts = monthParts(month) || { y: 2026, m: 12 };
    var date = new Date(Date.UTC(parts.y, parts.m - 1 + delta, 1));
    return date.getUTCFullYear() + "-" + pad2(date.getUTCMonth() + 1);
}

function daysInMonth(month) {
    var parts = monthParts(month) || { y: 2026, m: 12 };
    return new Date(Date.UTC(parts.y, parts.m, 0)).getUTCDate();
}

function firstWeekday(month) {
    var parts = monthParts(month) || { y: 2026, m: 12 };
    return new Date(Date.UTC(parts.y, parts.m - 1, 1)).getUTCDay();
}

function defaultCalTime(nowMs, today) {
    var base = isNaN(nowMs) ? toMs(str(today) + " 09:00") : nowMs + 3600000;
    var parts = splitDateTime(localNow(base, today), today);
    if (!parts.date) parts = { date: today, hour: 9, minute: 0, hasTime: true };
    parts.minute = 0;
    return parts;
}

function openCalendar(state, rawDate, target, today, nowMs) {
    var parts = splitDateTime(rawDate, today);
    if (!parts.date) {
        var fallback = defaultCalTime(nowMs, today);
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

// ---- 排序 ----
function sortedTodos(state, today, colors) {
    var list = state.todos.slice();
    list.sort(function (a, b) {
        var pinA = a.pinned ? 0 : 1;
        var pinB = b.pinned ? 0 : 1;
        // 置顶优先级最高：任何排序模式下，置顶事项都排在所有非置顶事项之前（跨颜色）。
        // 排序方式只决定「置顶组内部」与「非置顶组内部」的先后。
        if (pinA !== pinB) return pinA - pinB;
        var dayA = a.date ? dayDiff(a.date, today) : null;
        var dayB = b.date ? dayDiff(b.date, today) : null;
        var valA = dayA === null ? 999999 : dayA;
        var valB = dayB === null ? 999999 : dayB;
        var colA = colorIndex(colors, a.color, colors.length);
        var colB = colorIndex(colors, b.color, colors.length);
        if (state.sortMode === "color") {
            if (colA !== colB) return colA - colB;
            return valA - valB;
        }
        if (state.sortMode === "date") {
            if (valA !== valB) return valA - valB;
            return colA - colB;
        }
        if (state.sortMode === "added") {
            if (a.created !== b.created) return a.created - b.created;
            return valA - valB;
        }
        if (colA !== colB) return colA - colB;
        if (valA !== valB) return valA - valB;
        return a.created - b.created;
    });
    return list;
}

// ---- 动作计算 ----
function compute(input) {
    var settings = input.settings || {};
    var colors = loadColors(settings);
    var statMode = str(settings.stat_mode) === "total" ? "total" : "today";
    var carouselMode = str(settings.carousel_mode);
    if (["all", "pinned", "color"].indexOf(carouselMode) < 0) carouselMode = "off";
    var carouselColor = parseInt(settings.carousel_color, 10);
    if (isNaN(carouselColor) || carouselColor < 1 || carouselColor > 8) carouselColor = 1;
    var threshold = parseInt(settings.countdown_hours, 10);
    if (isNaN(threshold) || threshold < 0) threshold = 24;
    var state = normalize(clone(input.storage) || defaultStorage(), colors);
    var actionObj = input.action && typeof input.action === "object" ? input.action : {};
    var id = str(actionObj.id);
    var form = actionObj.form && typeof actionObj.form === "object" ? actionObj.form : {};
    var prevMenuId = str(state.menuId);
    var nowMs = parseInt(input.now, 10);
    if (isNaN(nowMs)) nowMs = Date.now();
    var today = str(input.today);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) today = localNow(nowMs, today).slice(0, 10);

    // 除「…」自身开关外，任何卡片操作都收起改动页（点菜单项后自动关闭）
    if (id && id.indexOf("more-") !== 0 && id !== "close-menu") state.menuId = null;

    if (id.indexOf("more-") === 0) {
        var moreId = id.slice(5);
        var moreItem = findTodo(state, moreId);
        if (moreItem) {
            state.menuId = prevMenuId === moreId ? null : moreId;
            state.cal = null;
            state.sortMenu = false;
            state.picking = false;
            state.recolor = null;
            state.editing = null;
        }
    } else if (id === "close-menu") {
        state.menuId = null;
    } else if (id === "add") {
        state.cal = null;
        state.recolor = null;
        state.sortMenu = false;
        var name = clean(form.name, 60);
        var date = normalizeDate(form.date, today);
        if (state.picking && !name) {
            state.picking = false;
            state.draft = { name: "", date: "" };
        } else if (state.editing) {
            var target = findTodo(state, state.editing);
            if (target) {
                if (name) target.name = name;
                if (date) target.date = date;
            }
            state.editing = null;
            state.draft = { name: "", date: "" };
        } else if (name) {
            state.picking = true;
            state.draft = { name: name, date: date };
        }
    } else if (id === "cal-draft") {
        openCalendar(state, state.draft.date, "draft", today, nowMs);
        state.picking = false;
        state.recolor = null;
        state.sortMenu = false;
        state.editing = null;
    } else if (id.indexOf("cal-item-") === 0) {
        var calItem = findTodo(state, id.slice(9));
        if (calItem) {
            openCalendar(state, calItem.date, calItem.id, today, nowMs);
            state.picking = false;
            state.recolor = null;
            state.sortMenu = false;
            state.editing = null;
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
    } else if (state.cal && id === "cal-cancel") {
        state.cal = null;
    } else if (state.cal && id === "cal-clear") {
        if (state.cal.target === "draft") state.draft.date = "";
        else {
            var clearItem = findTodo(state, state.cal.target);
            if (clearItem) clearItem.date = "";
        }
        state.cal = null;
    } else if (id.indexOf("pick-") === 0) {
        var picked = findColor(colors, id.slice(5));
        if (picked && state.recolor) {
            var changed = findTodo(state, state.recolor);
            if (changed) changed.color = picked.key;
            state.recolor = null;
        } else if (picked && state.picking) {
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
            state.draft = { name: "", date: "" };
            state.view = "active";
        }
    } else if (id === "cancel-pick") {
        state.picking = false;
        state.recolor = null;
        state.draft = { name: "", date: "" };
    } else if (id === "sortmenu") {
        state.sortMenu = true;
        state.picking = false;
        state.recolor = null;
        state.cal = null;
        state.editing = null;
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
            state.recolor = recolorItem.id;
            state.picking = false;
            state.sortMenu = false;
            state.cal = null;
            state.editing = null;
        }
    } else if (id === "view-active" || id === "show-done") {
        state.view = id === "view-active" ? "active" : (state.view === "active" ? "done" : "active");
        state.picking = false;
        state.recolor = null;
        state.sortMenu = false;
        state.cal = null;
    } else if (id === "view-done") {
        state.view = "done";
        state.picking = false;
        state.recolor = null;
        state.sortMenu = false;
        state.cal = null;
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
        state.todos = state.todos.filter(function (item) { return item.id !== deleteId; });
        if (state.editing === deleteId) state.editing = null;
        if (state.recolor === deleteId) state.recolor = null;
    } else if (id === "page-prev") {
        state.page = Math.max(0, (parseInt(state.page, 10) || 0) - 1);
    } else if (id === "page-next") {
        state.page = (parseInt(state.page, 10) || 0) + 1;
    } else if (id.indexOf("edit-") === 0) {
        var editItem = findTodo(state, id.slice(5));
        if (editItem) {
            state.editing = editItem.id;
            state.draft = { name: editItem.name, date: editItem.date };
            state.picking = false;
            state.recolor = null;
            state.sortMenu = false;
            state.cal = null;
        }
    }

    return {
        state: state, today: today, nowMs: nowMs, threshold: threshold,
        colors: colors, statMode: statMode,
        carouselMode: carouselMode, carouselColor: carouselColor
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

function doneNode(item, top) {
    // 完成按钮放在原白色圆点位置（行首），让置顶后仍可一键完成
    var x = 22;
    var cy = top + 20;
    return {
        group: [
            { rect: [x - 8, top + 10, 16, 20], r: 6, fill: "#00000000" },
            { rect: [x - 7, cy - 7, 14, 14], r: 4, fill: "#0000001A" },
            { path: "M" + (x - 3.5) + " " + cy + " L" + (x - 1) + " " + (cy + 2.5) + " L" + (x + 4) + " " + (cy - 3.5), stroke: "#000000", width: 1.3, cap: "round" }
        ],
        hit: { action: "done-" + item.id },
        hover: { hint: "标记完成" }
    };
}

function restoreNode(item, top) {
    var x = 22;
    var cy = top + 20;
    return {
        group: [
            { rect: [x - 8, top + 10, 16, 20], r: 6, fill: "#00000000" },
            { rect: [x - 7, cy - 7, 14, 14], r: 4, fill: "#0000001A" },
            { path: "M" + (x + 3.5) + " " + (cy - 3) + " L" + (x - 3.5) + " " + (cy - 3) + " L" + (x - 3.5) + " " + (cy + 3), stroke: "#000000", width: 1.3, cap: "round" },
            { path: "M" + (x - 3.5) + " " + (cy - 3) + " Q" + (x + 4) + " " + (cy - 7) + " " + (x + 3.5) + " " + (cy + 3), stroke: "#000000", width: 1.3, cap: "round" }
        ],
        hit: { action: "restore-" + item.id },
        hover: { hint: "取消完成" }
    };
}

function pinNode(item, top) {
    var x = 310;
    var cy = top + 20;
    var color = item.pinned ? "#E26663" : "#00000033";
    var pinPath = "M" + x + " " + (cy - 7) +
        " Q" + (x - 5.5) + " " + (cy - 8) + " " + (x - 5.5) + " " + (cy - 1) +
        " Q" + (x - 5.5) + " " + (cy + 3) + " " + x + " " + (cy + 7) +
        " Q" + (x + 5.5) + " " + (cy + 3) + " " + (x + 5.5) + " " + (cy - 1) +
        " Q" + (x + 5.5) + " " + (cy - 8) + " " + x + " " + (cy - 7) + " Z";
    return {
        group: [
            { rect: [x - 7, top + 10, 14, 20], r: 6, fill: "#00000000" },
            { path: pinPath, fill: color }
        ],
        hit: { action: "pin-" + item.id },
        hover: { hint: item.pinned ? "取消置顶" : "置顶" }
    };
}

function deleteNode(item, top) {
    var x = 356;
    var cy = top + 20;
    return {
        group: [
            { rect: [x - 8, top + 10, 16, 20], r: 6, fill: "#00000000" },
            { line: [x - 3, cy - 3, x + 3, cy + 3], stroke: "#000000", width: 1.4, cap: "round" },
            { line: [x + 3, cy - 3, x - 3, cy + 3], stroke: "#000000", width: 1.4, cap: "round" }
        ],
        hit: { action: "delete-" + item.id },
        hover: { hint: "删除" }
    };
}

// 行内「…」按钮：位于完成按钮右侧，只负责打开右半分屏改动页
function moreNode(item, top) {
    var x = 356;
    var cy = top + 20;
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
        var col = index % 7;
        var row = Math.floor(index / 7);
        var x = 22 + col * 50;
        var y = 96 + row * 25;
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

// 一张常驻小画布 = 一条待办（左侧颜色块 + 可横向滚动的名称/日期文字）
function carouselSlide(item, index, colors, today, nowMs, threshold) {
    var hex = colorHex(colors, item.color, index);
    var title = clean(str(item.name), 40) || "待办";
    var dt = item.date ? dateShort(item.date, today, nowMs, threshold) : "";
    if (dt) title = clean(title + " · " + dt, 60);
    return {
        width: 150,
        fit_width: true,
        nodes: [
            { translate: [1, 6], group: [
                { rect: [0, 0, 9, 11], r: 3, fill: hex, stroke: "#00000033", width: 1 }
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

function render(result) {
    var state = result.state;
    var today = result.today;
    var nowMs = result.nowMs;
    var threshold = result.threshold;
    var colors = result.colors;
    var active = [];
    var done = [];
    for (var i = 0; i < state.todos.length; i++) {
        if (state.todos[i].done_at) done.push(state.todos[i]);
        else active.push(state.todos[i]);
    }
    var isDoneView = state.view === "done";
    var list = isDoneView
        ? done.slice().sort(function (a, b) { return str(b.done_at).localeCompare(str(a.done_at)); })
        : sortedTodos({ todos: active, sortMode: state.sortMode }, today, colors);
    var pinnedCount = 0;
    for (var j = 0; j < active.length; j++) {
        if (active[j].pinned) pinnedCount++;
    }
    var todayDone = 0;
    for (var k = 0; k < done.length; k++) {
        if (str(done[k].done_at).slice(0, 10) === today) todayDone++;
    }
    var stat = result.statMode === "total" ? done.length : todayDone;

    // 宿主每画布最多 64 个点击区。行内改为「完成 + …」两个 hit 后，
    // 单页上限取 PAGE_SIZE = 20（5 的倍数）：4 固定 + 2 翻页 + 2*20 = 46。
    // 展开「…」改动页时列表为只读预览，右半 4 项 + 取消 = 5，仍留有余量。
    // 只有总条数超过单页上限（totalPages > 1）时才渲染翻页键，并把其 hit 计入预算。
    var pageSize = PAGE_SIZE;
    var totalPages = Math.max(1, Math.ceil(list.length / pageSize));
    var page = parseInt(state.page, 10);
    if (isNaN(page) || page < 0) page = 0;
    if (page > totalPages - 1) page = totalPages - 1;
    state.page = page;
    var pageList = list.slice(page * pageSize, (page + 1) * pageSize);

    var label = isDoneView
        ? "已完成 " + done.length + " 项"
        : "待办 " + active.length + " 项" + (pinnedCount ? " · 置顶 " + pinnedCount : "");
    var summary = state.cal
        ? "选日期；时间可选，点确定保存"
        : state.sortMenu
            ? "选择一种排序方式，选中后立即生效"
            : state.recolor
                ? "点颜色修改标签，点取消返回"
                : state.picking
                    ? "选一个颜色即可添加，或点取消"
                    : state.menuId
                        ? "右侧选择操作，点取消返回"
                        : isDoneView
                            ? "点↩取消完成；点…管理这条"
                            : "回车添加 → 选色 · 勾完成 · 点…置顶/改色/编辑/删除";

    var status = {
        state: "idle",
        label: label,
        summary: summary,
        fields: [
            { key: "name", label: "待办内容", max: 60, value: state.draft.name }
        ],
        actions: [{ id: "add", label: "添加" }]
    };

    var nodes = [];
    nodes.push({ rect: [0, 0, 387, 40], r: 10, fill: "$card" });
    // 标题行：三个等宽、等高、文字统一居中的标签
    var tabTop = 5;
    var tabH = 30;
    var tabGap = 6;
    var tabW = (387 - 12 - tabGap * 2) / 3; // 左右各留 6px，三等分
    function tabRect(i) {
        return [6 + i * (tabW + tabGap), tabTop, tabW, tabH];
    }
    function tabNode(text, rect, action, opts) {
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
    nodes.push(tabNode("待办 " + active.length, tabRect(0), "view-active", {
        fill: isDoneView ? "$bg" : "$card",
        color: isDoneView ? "$muted" : "#E26663",
        hint: "查看待办"
    }));
    nodes.push(tabNode("已完成 " + stat, tabRect(1), "view-done", {
        fill: isDoneView ? "$card" : "$bg",
        color: isDoneView ? "#E26663" : "$muted",
        hint: "查看已完成事项"
    }));
    nodes.push(tabNode("排序:" + MODE_LABEL[state.sortMode], tabRect(2), "sortmenu", {
        hint: "选择排序方式"
    }));

    var top = 44;
    if (state.cal) {
        nodes = nodes.concat(calendarNodes(state, today));
    } else if (state.sortMenu) {
        // 排序菜单只占卡片右半部分；左半部分保留待办列表只读预览，不再整页替换
        // 只读预览最多 5 行：单页 20 行时避免画到画布外，且预览不带任何 hit
        var previewCount = Math.min(pageList.length, 5);
        for (var pv = 0; pv < previewCount; pv++) {
            var pit = pageList[pv];
            var py = top + pv * 40;
            var pHex = colorHex(colors, pit.color, pv % colors.length);
            nodes.push({ rect: [4, py + 2, 186, 36], r: 10, fill: pHex + "E6" });
            nodes.push({ text: pit.name, at: [16, py + 25], size: 12, fill: "#000000", max_width: 168, lines: 1, weight: 700 });
        }
        nodes.push({ rect: [194, 48, 187, 196], r: 12, fill: "$card", stroke: "$track", width: 1 });
        nodes.push({ text: "选择排序方式", at: [206, 70], size: 12, weight: 700, fill: "$text", max_width: 163, lines: 1 });
        for (var m = 0; m < MODES.length; m++) {
            (function (mode, row) {
                var y = 80 + row * 34;
                var current = state.sortMode === mode;
                var group = [
                    { rect: [202, y, 171, 30], r: 9, fill: current ? "$card" : "$bg", stroke: "$track", width: 1 },
                    { text: MODE_FULL[mode], at: [212, y + 20], size: 11, fill: current ? "#E26663" : "$text", max_width: 151, lines: 1, weight: 700 }
                ];
                nodes.push({
                    group: group,
                    hit: { action: "setsort-" + mode },
                    hover: { opacity: 0.85, hint: MODE_FULL[mode] }
                });
            })(MODES[m], m);
        }
        nodes.push(buttonNode([202, 216, 171, 24], "取消", "cancel-sort", { hint: "关闭" }));
    } else if (state.picking || state.recolor) {
        var recolorItem = state.recolor ? findTodo(state, state.recolor) : null;
        var panelTitle = recolorItem ? "改颜色 · " + recolorItem.name : "选颜色 · " + state.draft.name;
        nodes.push({ rect: [6, 48, 375, 80], r: 12, fill: "$card", stroke: "$track", width: 1 });
        nodes.push({ text: panelTitle, at: [18, 70], size: 12, fill: "$text", max_width: 285, lines: 1, weight: 700 });
        for (var c = 0; c < colors.length && c < 8; c++) {
            (function (chipObj, x) {
                nodes.push({
                    group: [
                        { rect: [x, 82, 32, 28], r: 9, fill: chipObj.hex, stroke: "$track", width: 1 }
                    ],
                    hit: { action: "pick-" + chipObj.key },
                    hover: { opacity: 0.85, hint: "选择这个颜色" }
                });
            })(colors[c], 18 + c * 37);
        }
        nodes.push(buttonNode([318, 82, 52, 28], "取消", "cancel-pick", { hint: "取消" }));
    } else if (state.menuId) {
        // 「…」改动页：与排序菜单一致，左半只读列表预览，右半放 4 项操作
        var menuItem = findTodo(state, state.menuId);
        if (menuItem) {
            var menuPreview = Math.min(pageList.length, 5);
            for (var mp = 0; mp < menuPreview; mp++) {
                var mpIt = pageList[mp];
                var mpY = top + mp * 40;
                var mpHex = colorHex(colors, mpIt.color, mp % colors.length);
                nodes.push({ rect: [4, mpY + 2, 186, 36], r: 10, fill: mpHex + "E6" });
                nodes.push({ text: mpIt.name, at: [16, mpY + 25], size: 12, fill: "#000000", max_width: 168, lines: 1, weight: 700 });
            }
            nodes.push({ rect: [194, 48, 187, 196], r: 12, fill: "$card", stroke: "$track", width: 1 });
            nodes.push({ text: "操作 · " + menuItem.name, at: [206, 70], size: 12, weight: 700, fill: "$text", max_width: 163, lines: 1 });
            var menuRows = [
                { label: menuItem.pinned ? "取消置顶" : "置顶", action: "pin-" + menuItem.id },
                { label: "改色", action: "recolor-" + menuItem.id },
                { label: "编辑", action: "edit-" + menuItem.id },
                { label: "删除", action: "delete-" + menuItem.id }
            ];
            for (var mi = 0; mi < menuRows.length; mi++) {
                (function (row, idx) {
                    var my = 80 + idx * 34;
                    nodes.push({
                        group: [
                            { rect: [202, my, 171, 30], r: 9, fill: "$bg", stroke: "$track", width: 1 },
                            { text: row.label, at: [212, my + 20], size: 11, fill: idx === 3 ? "#E26663" : "$text", max_width: 151, lines: 1, weight: 700 }
                        ],
                        hit: { action: row.action },
                        hover: { opacity: 0.85, hint: row.label }
                    });
                })(menuRows[mi], mi);
            }
            nodes.push(buttonNode([202, 216, 171, 24], "取消", "close-menu", { hint: "关闭" }));
        }
    } else {
        var rowHeight = 40;
        var viewHeight = 228;
        var rowNodes = [];
        for (var r = 0; r < pageList.length; r++) {
            var item = pageList[r];
            var y = top + r * rowHeight;
            var rowHex = colorHex(colors, item.color, r % colors.length);
            rowNodes.push({ rect: [4, y + 2, 379, 36], r: 10, fill: "$card", stroke: "$track", width: 1 });
            // 半透明程度大幅降低（E6≈90%），亮色更实，黑字对比足够明显
            rowNodes.push({ rect: [4, y + 2, 379, 36], r: 10, fill: rowHex + "E6" });
            // 白色圆点已删除：完成/恢复按钮占行首原圆点位置
            // 行内仍只有「完成」与「…」两个点击区
            if (isDoneView) {
                rowNodes.push(restoreNode(item, y));
            } else {
                rowNodes.push(doneNode(item, y));
            }
            rowNodes.push({ text: item.name, at: [40, y + 25], size: 14, fill: "#000000", max_width: 168, lines: 1, weight: 700 });
            if (item.date) {
                rowNodes.push({
                    text: dateShort(item.date, today, nowMs, threshold),
                    at: [214, y + 25], size: 9, fill: "#000000", max_width: 72, lines: 1, weight: 700
                });
            }
            rowNodes.push(moreNode(item, y));
        }
        nodes.push({
            group: rowNodes,
            clip: [0, top, 387, viewHeight],
            scroll: { axis: "y", content: Math.max(viewHeight, top + pageList.length * rowHeight) }
        });
        if (totalPages > 1) {
            nodes.push({
                text: (page + 1) + "/" + totalPages + " 页 · 共 " + list.length + " 项",
                at: [10, 264], size: 9, fill: "$muted", max_width: 230, lines: 1, weight: 700
            });
            // 首/末页只画可用方向；翻页键 hit 已计入 64 上限预算
            if (page > 0) nodes.push(buttonNode([262, 246, 56, 24], "上一页", "page-prev", { hint: "上一页" }));
            if (page < totalPages - 1) nodes.push(buttonNode([324, 246, 56, 24], "下一页", "page-next", { hint: "下一页" }));
        }
    }

    if (!state.cal) {
        nodes.push({ rect: [6, 278, 240, 28], r: 8, fill: "$card", stroke: "$track", width: 1 });
        nodes.push({
            group: [
                { rect: [252, 278, 129, 28], r: 8, fill: "$card", stroke: "$track", width: 1 },
                { text: state.draft.date ? state.draft.date.slice(5) : "日期/时间", at: [263, 296], size: 11, fill: state.draft.date ? "$text" : "$muted", max_width: 106, lines: 1, weight: 700 }
            ],
            // 编辑态下复用这个按钮改「当前编辑那条」的日期，不丢日期功能也不增加 hit
            hit: { action: state.editing ? "cal-item-" + state.editing : "cal-draft" },
            hover: { opacity: 0.85, hint: state.editing ? "日历：修改这条待办的日期时间" : "弹出日历选择日期，时间可选" }
        });
    }

    // ---- 岛上常驻位：按设置轮播待办（pinned.canvas 数组由宿主每 8 秒切换）----
    var carMode = str(result.carouselMode);
    var carColor = parseInt(result.carouselColor, 10);
    if (isNaN(carColor) || carColor < 1) carColor = 1;
    var carKey = colors.length ? colors[Math.min(carColor - 1, colors.length - 1)].key : "";
    var carBase = sortedTodos({ todos: active, sortMode: state.sortMode }, today, colors);
    var carItems = [];
    if (carMode !== "off") {
        for (var ci = 0; ci < carBase.length; ci++) {
            var cit = carBase[ci];
            if (carMode === "pinned" && !cit.pinned) continue;
            if (carMode === "color" && cit.color !== carKey) continue;
            carItems.push(cit);
        }
    }
    var carSlides = carItems;
    var carNext = null;
    if (carItems.length > CAROUSEL_SLIDES) {
        var carNowSec = Math.floor(nowMs / 1000);
        var carWin = Math.floor(carNowSec / (CAROUSEL_PERIOD * CAROUSEL_SLIDES));
        var carStart = (carWin * CAROUSEL_SLIDES) % carItems.length;
        carSlides = carItems.slice(carStart, carStart + CAROUSEL_SLIDES)
            .concat(carItems.slice(0, Math.max(0, carStart + CAROUSEL_SLIDES - carItems.length)));
        carNext = (carWin + 1) * CAROUSEL_PERIOD * CAROUSEL_SLIDES;
    }

    var out = {
        status: status,
        canvas: { height: 312, nodes: nodes },
        storage: state
    };
    if (carSlides.length) {
        var carCanvases = [];
        for (var si = 0; si < carSlides.length; si++) {
            carCanvases.push(carouselSlide(carSlides[si], si, colors, today, nowMs, threshold));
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

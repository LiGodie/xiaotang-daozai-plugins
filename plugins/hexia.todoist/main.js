// Todoist 待办 · 岛仔插件（api: 1 / runtime: js / owner: status）
//
// 取数：清单声明了三个只读 HTTPS 来源，都由宿主按 Authorization: Bearer 带令牌请求
//   tasks = 设置里的默认筛选；week = 7 天内；all = 全部未完成
// 展示：独立状态详情页，返回 {status, storage}。
//   页面内按钮切换筛选档 / 展开更多，数据来自 storage 里的三档快照，不用等下次联网。
// 计数：Todoist 单次最多返回 50 条，带 next_cursor 时这只是下限，显示成「至少 N 项」，不翻页。
// 列表：宿主 statusLayout 最多渲染 8 项（硬限制），一屏最多 8 条；每次联网的第一页最多 50 条
//   都会缓存在快照里，展开到 8 条后可用「看后面 N 条 / 回到开头」逐屏浏览这些已缓存条目。

var CACHE_VERSION = 3;
var MAX_CACHE = 50;
var MAX_ITEMS = 8;
var STEP = 3;

var TAB_TASKS = 0;
var TAB_WEEK = 1;
var TAB_ALL = 2;
var TABS = [
    { key: "tasks", name: "默认" },
    { key: "week", name: "本周" },
    { key: "all", name: "全部" }
];

var URL_TODO = "https://todoist.com/app/today";
var URL_TOKEN = "https://todoist.com/app/settings/integrations/developer";
var URL_TASK = "https://app.todoist.com/app/task/";

// 没授权本机应用时，页面底部提示一次路径来源（路径由宿主管理，插件预置不了）
var NOTE_NO_APP = "想点列表直接开客户端：设置 → 插件 → 本机应用添加 Todoist.exe";

// 有告警时不叠加提示，免得压掉真正的错误信息
function withNote(status, appId) {
    if (!appId && !status.alert) status.note = NOTE_NO_APP;
    return status;
}

// 已授权本机应用（apps.launch）时点行直接启动程序，没授权就回落成打开网页
function appOf(input) {
    var list = input && input.localApps;
    if (!Array.isArray(list)) return "";
    for (var i = 0; i < list.length; i++) {
        var app = list[i];
        if (app && typeof app === "object" && app.id) return String(app.id);
    }
    return "";
}

function openButton(appId) {
    if (appId) return { id: "launch", label: "打开待办" };
    return { id: "open-today", label: "打开待办", open: URL_TODO };
}

// ── 文本与日期小工具 ─────────────────────────────────────────

function oneLine(v) {
    return String(v === null || v === undefined ? "" : v)
        .replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function clip(v, n) {
    var arr = Array.from(oneLine(v));
    return arr.length <= n ? arr.join("") : arr.slice(0, n - 1).join("") + "…";
}

function pad2(n) {
    return String(n).padStart(2, "0");
}

// "YYYY-MM-DD" → 以天为单位的整数；不是这个格式就返回 null
function dayNum(v) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v === null || v === undefined ? "" : v));
    if (!m) return null;
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000;
}

function labelOfDay(n) {
    var d = new Date(n * 86400000);
    return pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate());
}

function tzOffsetOf(input) {
    var tz = input && input.tz;
    if (tz && Number.isFinite(Number(tz.offset_minutes))) return Number(tz.offset_minutes);
    return -new Date().getTimezoneOffset();
}

function todayOf(input) {
    var t = input && input.today;
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(t || ""))) return String(t);
    var ms = Number(input && input.now);
    if (!Number.isFinite(ms) || ms <= 0) ms = Date.now();
    var d = new Date(ms + tzOffsetOf(input) * 60000);
    return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate());
}

function todayNumOf(input) {
    var n = dayNum(todayOf(input));
    return n === null ? Math.floor(Date.now() / 86400000) : n;
}

// ── 设置 ────────────────────────────────────────────────────

function settingsOf(input) {
    var s = (input && input.settings) || {};
    var raw = Number(s.max_items);
    var max = Number.isFinite(raw) ? Math.floor(raw) : 5;
    if (max < 1) max = 1;
    if (max > MAX_ITEMS) max = MAX_ITEMS;
    var filter = oneLine(s.filter) || "today | overdue";
    if (Array.from(filter).length > 200) filter = Array.from(filter).slice(0, 200).join("");
    return {
        filter: filter,
        target: /^\d{4}-\d{2}-\d{2}$/.test(String(s.target || "")) ? String(s.target) : "",
        max: max
    };
}

// 默认页快照绑定的筛选值：宿主按原始设置拼 URL，这里同样取原文比较，不做归一化
// （宁可筛选稍有改动时不复用旧缓存，也不用别的项目的清单顶替）
function filterOf(input) {
    var s = input && input.settings;
    if (!s || typeof s !== "object") return "";
    return typeof s.filter === "string" ? s.filter : "";
}

// 快照能否用于当前筛选：只有「默认」档绑定筛选；无法确认旧快照属于哪个筛选（旧版本没有 q 字段）也不复用
function cacheMatches(key, snap, filter) {
    if (key !== "tasks") return true;
    return !!snap && snap.filter !== null && snap.filter === filter;
}

// ── 数据源 ──────────────────────────────────────────────────

function sourceOf(input, key) {
    var all = input && input.sources;
    if (all && all[key]) return all[key];
    // 旧写法只有一个 source 或只声明了 tasks
    if (key === "tasks") {
        if (input && input.source) return input.source;
        if (all && typeof all === "object") {
            var keys = Object.keys(all);
            if (keys.length === 1) return all[keys[0]];
        }
    }
    return null;
}

function taskOf(raw, offMin) {
    if (!raw || typeof raw !== "object") return null;
    var content = oneLine(raw.content);
    if (!content) return null;
    var due = raw.due && typeof raw.due === "object" ? raw.due : null;
    var day = "";
    var time = "";
    if (due) {
        var dateStr = oneLine(due.date);
        var stamp = oneLine(due.datetime) || dateStr;
        var m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(stamp);
        if (m) {
            day = m[1];
            time = m[2] + ":" + m[3];
            // 带 Z 或显式偏移的时刻是绝对时间，换算到本机时区再显示
            if (/Z$|[+-]\d{2}:\d{2}$/.test(stamp)) {
                var ms = Date.parse(stamp);
                if (Number.isFinite(ms)) {
                    var d = new Date(ms + offMin * 60000);
                    day = d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate());
                    time = pad2(d.getUTCHours()) + ":" + pad2(d.getUTCMinutes());
                }
            }
        } else if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
            day = dateStr;
        }
    }
    return {
        id: oneLine(raw.id),
        content: content,
        day: day,
        time: time,
        pri: Number(raw.priority) || 1,
        rec: !!(due && due.is_recurring)
    };
}

function sortTasks(list) {
    list.sort(function (a, b) {
        var da = dayNum(a.day);
        var db = dayNum(b.day);
        if (da === null && db !== null) return 1;
        if (db === null && da !== null) return -1;
        if (da !== null && db !== null && da !== db) return da - db;
        if (a.pri !== b.pri) return b.pri - a.pri;
        return a.content < b.content ? -1 : a.content > b.content ? 1 : 0;
    });
    return list;
}

function readTasks(src, offMin) {
    if (!src || typeof src !== "object") return { tasks: [], error: "missing" };
    var status = String(src.status || "");
    if (status === "unconfigured") return { tasks: [], error: "noToken" };
    if (status === "offline") return { tasks: [], error: "offline" };
    var body = typeof src.text === "string" ? src.text.replace(/^\uFEFF/, "").trim() : "";
    if (!body) return { tasks: [], error: "empty" };

    var json;
    try {
        json = JSON.parse(body);
    } catch (e) {
        return { tasks: [], error: "badJson" };
    }

    var rows = null;
    if (json && Array.isArray(json.results)) rows = json.results;
    else if (Array.isArray(json)) rows = json; // 老接口的裸数组，顺手兼容
    if (rows) {
        var tasks = [];
        for (var i = 0; i < rows.length; i++) {
            var t = taskOf(rows[i], offMin);
            if (t) tasks.push(t);
        }
        // 非空列表却一条有效任务都解析不出：数据不可用，不能当成 0 条
        if (rows.length && !tasks.length) return { tasks: [], error: "unusable" };
        // 带 next_cursor 说明还有下一页：本页条数只当下限，不当总数
        var more = false;
        if (json && typeof json === "object" && !Array.isArray(json)) more = !!json.next_cursor;
        return { tasks: sortTasks(tasks), more: more, seen: tasks.length, error: "" };
    }

    // 错误正文：{error, error_tag, error_code}
    var tag = json && typeof json === "object" ? oneLine(json.error_tag || json.error) : "";
    var code = json && typeof json === "object" ? Number(json.error_code) : 0;
    if (/UNAUTHORIZED|AUTHENTICATION/i.test(tag) || code === 477) return { tasks: [], error: "badToken" };
    if (/ARGUMENT/i.test(tag)) return { tasks: [], error: "badFilter" };
    if (/RATE|LIMIT/i.test(tag)) return { tasks: [], error: "busy" };
    if (tag) return { tasks: [], error: "api", detail: clip(tag, 40) };
    return { tasks: [], error: "badJson" };
}

// ── 快照 ────────────────────────────────────────────────────

function packTasks(tasks) {
    var keep = [];
    for (var i = 0; i < tasks.length && i < MAX_CACHE; i++) {
        keep.push([tasks[i].id, clip(tasks[i].content, 40), tasks[i].day, tasks[i].time, tasks[i].pri]);
    }
    return keep;
}

function unpackTasks(rows) {
    var out = [];
    if (!Array.isArray(rows)) return out;
    for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        if (!Array.isArray(row) || !row[1]) continue;
        out.push({
            id: String(row[0] || ""),
            content: oneLine(row[1]),
            day: String(row[2] || ""),
            time: String(row[3] || ""),
            pri: Number(row[4]) || 1,
            rec: false
        });
    }
    return sortTasks(out);
}

// 每档快照除了明细还要记元数据，断网沿用时不丢总数：
//   n 上次同步看到的总条数（m=1 时只是下限）；m 响应带 next_cursor；
//   t / o 上次同步的今天 / 逾期条数；f=1 这份是断网时沿用的旧数据；
//   list 最多 MAX_CACHE 条明细，供断网和切档展示
//   d 同步当天日期（跨天后不能把旧的小计当今天）；t/o 为 null 表示小计无法算出
//   a=1 表示这份缓存是数据不可用（非断网）时保留下来的
function makeSnap(tasks, n, more, counts, stale, day, data, filter) {
    var t = counts && counts.today !== null && counts.today !== undefined ? counts.today : null;
    var o = counts && counts.overdue !== null && counts.overdue !== undefined ? counts.overdue : null;
    return {
        n: n,
        m: more ? 1 : 0,
        t: t,
        o: o,
        d: day || "",
        f: stale ? 1 : 0,
        a: data ? 1 : 0,
        q: typeof filter === "string" ? filter : "",
        list: packTasks(tasks)
    };
}

function numOrNull(v) {
    if (v === null || v === undefined || v === "") return null;
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
}

function isDataError(code) {
    return code === "unusable" || code === "badJson" || code === "api";
}

function snapOf(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    var n = Number(raw.n);
    if (!Number.isFinite(n) || n < 0) return null;
    return {
        n: Math.floor(n),
        more: !!raw.m,
        today: numOrNull(raw.t),
        overdue: numOrNull(raw.o),
        day: typeof raw.d === "string" ? raw.d : "",
        stale: !!raw.f,
        data: !!raw.a,
        filter: typeof raw.q === "string" ? raw.q : null,
        tasks: unpackTasks(raw.list)
    };
}

function pageFromSnap(snap) {
    if (!snap) return null;
    return {
        tasks: snap.tasks,
        n: snap.n,
        more: snap.more,
        today: snap.today,
        overdue: snap.overdue,
        day: snap.day,
        stale: snap.stale,
        data: snap.data,
        cached: snap.tasks.length
    };
}

// 小计按「当前是哪一天」算：同步当天直接用快照；跨了天且明细完整（缓存条数不少于总数）就按明细重算，
// 明细不全（如老版本只存了前 20 条）则返回 null，界面不显示今天/逾期
function countsAfterDay(tasks, n, day, dayStr, todayNum, today, overdue) {
    if (day === dayStr && today !== null && overdue !== null) {
        return { today: today, overdue: overdue };
    }
    if (tasks.length >= n) return countsOf(tasks, todayNum);
    return { today: null, overdue: null };
}

function adjustPageCounts(page, dayStr, todayNum) {
    if (!page) return page;
    var c = countsAfterDay(page.tasks, page.n, page.day, dayStr, todayNum, page.today, page.overdue);
    page.today = c.today;
    page.overdue = c.overdue;
    return page;
}

function countsKnown(page) {
    return page.today !== null && page.today !== undefined && page.overdue !== null && page.overdue !== undefined;
}

function tabOf(input) {
    var n = Number(input && input.storage && input.storage.tab);
    if (!Number.isFinite(n)) return TAB_TASKS;
    n = Math.floor(n);
    return n >= 0 && n < TABS.length ? n : TAB_TASKS;
}

function moreOf(input) {
    var n = Number(input && input.storage && input.storage.more);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(Math.floor(n), MAX_ITEMS);
}

function offOf(input) {
    var n = Number(input && input.storage && input.storage.off);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(Math.floor(n), MAX_CACHE);
}

function maxOf(settings, more) {
    return Math.min(MAX_ITEMS, settings.max + more);
}

// 单屏窗口起点：只能落在已缓存条目内，尾部不越界（最后一屏贴齐末尾）
function normOff(off, cached, max) {
    if (cached <= max) return 0;
    var last = cached - max;
    if (off < 0) return 0;
    return off > last ? last : off;
}

// 下一屏起点；走到末尾后回到开头，循环浏览
function nextOff(off, cached, max) {
    if (cached <= max) return 0;
    var last = cached - max;
    var nxt = off + max;
    if (nxt > last) nxt = last;
    return nxt === off ? 0 : nxt;
}

// ── 状态页 ──────────────────────────────────────────────────

function detailOf(task, todayNum) {
    var n = dayNum(task.day);
    if (n === null) return "无日期";
    var diff = todayNum - n; // >0 逾期，0 今天，<0 将来
    if (diff > 0) return "逾期 " + diff + " 天";
    if (diff === 0) return task.time ? "今天 " + task.time : "今天";
    if (diff === -1) return "明天";
    return labelOfDay(n);
}

function countdownOf(target, todayNum) {
    var n = dayNum(target);
    if (n === null) return "";
    var diff = n - todayNum;
    if (diff > 0) return "距 " + labelOfDay(n) + " " + diff + " 天";
    if (diff === 0) return labelOfDay(n) + " 就是今天";
    return labelOfDay(n) + " 已过 " + -diff + " 天";
}

function countsOf(tasks, todayNum) {
    var today = 0;
    var overdue = 0;
    for (var i = 0; i < tasks.length; i++) {
        var n = dayNum(tasks[i].day);
        if (n === null) continue;
        if (n < todayNum) overdue++;
        else if (n === todayNum) today++;
    }
    return { today: today, overdue: overdue };
}

// list 组件：每项前一个空选框；授权了本机应用就点行启动程序，否则打开该任务的网页
// 颜色点：逾期红、今天蓝、以后灰
function listOf(tasks, todayNum, start, max, appId) {
    var out = [];
    var show = Math.min(tasks.length - start, max, MAX_ITEMS);
    for (var i = 0; i < show; i++) {
        var t = tasks[start + i];
        var n = dayNum(t.day);
        var item = { label: "□ " + clip(t.content, 26) };
        var detail = detailOf(t, todayNum);
        if (detail) item.detail = clip(detail, 80);
        if (n !== null && n < todayNum) item.state = "error";
        else if (n !== null && n === todayNum) item.state = "running";
        else item.state = "idle";
        if (appId) item.action = "launch";
        else if (t.id) item.open = URL_TASK + encodeURIComponent(t.id);
        out.push(item);
    }
    return out;
}

function tabButtonLabel(tab) {
    if (tab === TAB_TASKS) return "看本周";
    if (tab === TAB_WEEK) return "看全部";
    return "看默认";
}

function actionsOf(tab, off, total, cached, max, auth, appId) {
    if (auth) {
        return [
            { id: "open-token", label: "令牌设置", open: URL_TOKEN },
            openButton(appId)
        ];
    }
    var list = [{ id: "tab", label: tabButtonLabel(tab) }];
    if (max < MAX_ITEMS && total > max) {
        list.push({ id: "more", label: "再看 3 条" });
    } else if (max >= MAX_ITEMS && cached > max) {
        var nxt = nextOff(off, cached, max);
        if (nxt === 0) list.push({ id: "next", label: "回到开头" });
        else {
            var fresh = Math.min(nxt + max, cached) - Math.min(off + max, cached);
            // 宿主限制按钮名 1–6 字：不带空格写作「看后面8条」（fresh 最多 8，共 5 字）
            list.push({ id: "next", label: "看后面" + fresh + "条" });
        }
    }
    list.push(openButton(appId));
    return list.slice(0, 3);
}

// 标题行：把总数、统计、位置/隐藏条数、倒计时压成一行，省掉独立的摘要行
// 有下一页时 n 只是下限：写「至少 N 项」/「N+」；断网沿用旧快照写「缓存」
// 翻屏到后面时写「第 9–16 项」代替「另 N 项」
function headOf(settings, page, todayNum, tab, off, shown, stale) {
    var plus = page.more ? "+" : "";
    var parts = [];
    if (stale) parts.push(page.more ? "缓存 " + page.n + "+ 项" : "缓存 " + page.n + " 项");
    else parts.push(page.more ? "至少 " + page.n + " 项" : page.n + " 项待办");
    if (tab !== TAB_TASKS) parts.push(TABS[tab].name);
    if (countsKnown(page)) {
        if (page.overdue > 0) parts.push("逾期 " + page.overdue + plus);
        else parts.push("今天 " + page.today + plus);
    }
    if (off > 0) parts.push("第 " + (off + 1) + "–" + (off + shown) + " 项");
    else if (page.n > shown) parts.push("另 " + (page.n - shown) + plus + " 项");
    // 倒计时放最后：超过 40 字时先去掉它，位置/隐藏条数保留
    var count = countdownOf(settings.target, todayNum);
    if (count) parts.push(count);
    // 宿主限制 label 1–40 字：超了从末尾往前去掉不重要的部分，避免截半个词
    var label = parts.join(" · ");
    while (Array.from(label).length > 40 && parts.length > 2) {
        parts.pop();
        label = parts.join(" · ");
    }
    return clip(label, 40);
}

function pageOf(settings, page, todayNum, tab, more, off, stale, appId) {
    var tasks = page.tasks;
    var max = maxOf(settings, more);
    off = normOff(off, tasks.length, max);
    var shown = Math.min(tasks.length - off, max);
    var status = {
        state: stale ? (page.data ? "error" : "offline") : tasks.length ? "succeeded" : "idle",
        label: headOf(settings, page, todayNum, tab, off, shown, stale),
        items: listOf(tasks, todayNum, off, max, appId),
        actions: actionsOf(tab, off, tasks.length, tasks.length, max, false, appId)
    };
    if (!tasks.length) status.label = stale ? "缓存为空" : "没有待办";
    if (stale) {
        var only = page.cached < page.n ? "（明细只存了前 " + page.cached + " 条）" : "";
        var why = page.data ? "Todoist 返回的数据不可用，显示上次同步的内容" : "暂时连不上 Todoist，显示上次同步的内容";
        status.alert = why + only;
    }
    return status;
}

function errorStatus(code, detail, tab, more, appId) {
    var auth = code === "noToken" || code === "badToken";
    var base = { actions: actionsOf(tab, 0, 0, 0, 0, auth, appId) };
    if (code === "noToken") {
        base.state = "paused";
        base.label = "等待授权";
        base.alert = "在插件授权里填 Todoist API 令牌";
    } else if (code === "badToken") {
        base.state = "error";
        base.label = "令牌无效";
        base.alert = "重新授权 Todoist，或到开发者设置里换一个新令牌";
    } else if (code === "badFilter") {
        base.state = "error";
        base.label = "筛选条件有误";
        base.alert = "检查设置里的筛选条件，例如 today | overdue";
    } else if (code === "busy") {
        base.state = "offline";
        base.label = "请求太频繁";
        base.alert = "Todoist 限流了，稍后自动重试";
    } else if (code === "offline") {
        base.state = "offline";
        base.label = "连不上 Todoist";
        base.alert = "网络或 Todoist 暂时不可用，稍后自动重试";
    } else if (code === "api") {
        base.state = "error";
        base.label = "Todoist 报错";
        base.alert = clip("返回：" + (detail || "未知错误"), 120);
    } else if (code === "missing") {
        base.state = "paused";
        base.label = "等待授权";
        base.alert = "还没有可用的 Todoist 数据源";
    } else if (code === "empty") {
        base.state = "offline";
        base.label = "没有返回数据";
        base.alert = "Todoist 返回了空内容，稍后自动重试";
    } else if (code === "unusable") {
        base.state = "error";
        base.label = "数据不可用";
        base.alert = "Todoist 返回的列表里没有可解析的任务，稍后自动重试";
    } else {
        base.state = "error";
        base.label = "返回格式异常";
        base.alert = "Todoist 返回的内容不是预期的 JSON";
    }
    return base;
}

// ── 岛上常驻（island.pinned）──────────────────────────────────
// text 最多 12 字，value 最多 24 字。收起时显示在岛体上，随 refresh 更新。
// 总数取快照里的 n；有下一页加「+」，断网沿用旧快照加「·缓存」
function pinnedOf(page) {
    if (!page || !page.n) return { text: "无待办" };
    var plus = page.more ? "+" : "";
    var text = "待办 " + page.n + plus + (page.stale ? "·缓存" : "");
    var value = "";
    if (!countsKnown(page)) {
        // 跨天后小计算不出：只保留总数，不带今天/逾期小计
    } else if (page.overdue > 0) value = "逾期 " + page.overdue + plus;
    else if (page.today > 0) value = "今天 " + page.today + plus;
    var out = { text: clip(text, 12) };
    if (value) out.value = clip(value, 24);
    return out;
}

function pinnedFrom(pages) {
    var page = pages && pages["tasks"];
    if (!page) return null;
    if (!page.n) {
        // 没有缓存（断网 / 令牌问题）不显示数字；确实同步到 0 条才写「无待办」
        return page.error ? null : { text: "无待办" };
    }
    return pinnedOf(page);
}

// ── 入口 ────────────────────────────────────────────────────

function refresh(input) {
    var settings = settingsOf(input);
    var todayNum = todayNumOf(input);
    var tab = tabOf(input);
    var more = moreOf(input);
    var off = offOf(input);

    var nowMs = Number(input && input.now);
    if (!Number.isFinite(nowMs) || nowMs <= 0) nowMs = Date.now();

    var old = input && input.storage && typeof input.storage === "object" ? input.storage : null;
    var oldTabs = old && old.v === CACHE_VERSION && old.tabs && typeof old.tabs === "object" ? old.tabs : {};

    var tzOff = tzOffsetOf(input);
    var todayStr = todayOf(input);
    var filter = filterOf(input);
    var tabs = { tasks: null, week: null, all: null };
    var pages = {};

    for (var i = 0; i < TABS.length; i++) {
        var key = TABS[i].key;
        var read = readTasks(sourceOf(input, key), tzOff);
        var prev = snapOf(oldTabs[key]);
        // 令牌 / 数据源问题不拿旧快照兜底，免得看起来像正常数据
        var noFallback = read.error === "noToken" || read.error === "badToken" || read.error === "missing";
        // 默认档快照还必须属于当前筛选；筛选变了或旧快照认不出筛选时不沿用
        var sameFilter = cacheMatches(key, prev, filter);
        if (read.error) {
            if (prev && prev.tasks.length && sameFilter && !noFallback) {
                // 断网/数据不可用沿用旧快照：总数、明细留着并标缓存；跨天后小计按明细重算，算不出则留空
                var counts = countsAfterDay(prev.tasks, prev.n, prev.day, todayStr, todayNum, prev.today, prev.overdue);
                var data = isDataError(read.error);
                tabs[key] = makeSnap(prev.tasks, prev.n, prev.more, counts, true, todayStr, data, key === "tasks" ? filter : "");
                pages[key] = {
                    tasks: prev.tasks, n: prev.n, more: prev.more, today: counts.today, overdue: counts.overdue,
                    day: todayStr, stale: true, data: data, cached: prev.tasks.length, error: read.error, detail: read.detail
                };
            } else {
                pages[key] = {
                    tasks: [], n: 0, more: false, today: 0, overdue: 0,
                    day: todayStr, stale: false, data: false, cached: 0, error: read.error, detail: read.detail
                };
            }
        } else {
            var tasks = read.tasks;
            var n = tasks.length;
            var counts = countsOf(tasks, todayNum);
            tabs[key] = makeSnap(tasks, n, read.more, counts, false, todayStr, false, key === "tasks" ? filter : "");
            pages[key] = {
                tasks: tasks, n: n, more: read.more, today: counts.today, overdue: counts.overdue,
                day: todayStr, stale: false, data: false, cached: tasks.length, error: ""
            };
        }
    }

    var current = pages[TABS[tab].key];
    var appId = appOf(input);
    var status;
    off = normOff(off, current.tasks.length, maxOf(settings, more));
    if (current.error && !current.tasks.length) {
        status = errorStatus(current.error, current.detail, tab, more, appId);
    } else {
        status = pageOf(settings, current, todayNum, tab, more, off, current.stale, appId);
    }

    // 没有令牌或令牌失效时清掉三档快照，避免旧数据被当成有效结果
    if (current.error === "noToken" || current.error === "badToken") {
        tabs = { tasks: null, week: null, all: null };
    }

    var out = {
        status: withNote(status, appId),
        pinned: pinnedFrom(pages),
        storage: { v: CACHE_VERSION, at: nowMs, day: todayStr, tab: tab, more: more, off: off, tabs: tabs, app: appId }
    };
    return out;
}

// 页面内按钮：只切快照，不发请求；切档时请宿主 60 秒后再联网刷新一次
function action(input) {
    var settings = settingsOf(input);
    var todayNum = todayNumOf(input);
    var st = input && input.storage && typeof input.storage === "object" ? input.storage : null;
    var id = input && input.action ? String(input.action.id || "") : "";
    // 点击时优先用宿主本次给的授权列表，拿不到就沿用上次刷新记下的应用 id
    var appId = appOf(input) || (st && st.v === CACHE_VERSION ? String(st.app || "") : "");

    if (!st || st.v !== CACHE_VERSION) {
        return {
            status: {
                state: "idle",
                label: "还没有数据",
                alert: "等这次联网刷新完成后再点",
                items: [],
                actions: actionsOf(TAB_TASKS, 0, 0, 0, 0, false, appId)
            }
        };
    }
    var tab = tabOf(input);
    var more = moreOf(input);
    var off = offOf(input);
    if (id === "tab") {
        tab = (tab + 1) % TABS.length;
        off = 0;
    } else if (id === "more") {
        more = Math.min(more + STEP, MAX_ITEMS);
        off = 0;
    }

    var todayStr = todayOf(input);
    var filter = filterOf(input);
    var pageSnap = snapOf(st.tabs && st.tabs[TABS[tab].key]);
    var page = cacheMatches(TABS[tab].key, pageSnap, filter)
        ? adjustPageCounts(pageFromSnap(pageSnap), todayStr, todayNum)
        : null;
    // 默认档快照存在但不属于当前筛选：不能顶替显示，等下次联网刷新取新筛选
    var pageMismatch = !!pageSnap && !page;
    var tasksSnap = snapOf(st.tabs && st.tabs[TABS[TAB_TASKS].key]);
    var tasksPage = cacheMatches(TABS[TAB_TASKS].key, tasksSnap, filter)
        ? adjustPageCounts(pageFromSnap(tasksSnap), todayStr, todayNum)
        : null;
    var tasks = page ? page.tasks : [];
    var max = maxOf(settings, more);
    off = normOff(off, tasks.length, max);
    if (id === "next") off = nextOff(off, tasks.length, max);
    var status;
    if (page && tasks.length) {
        status = pageOf(settings, page, todayNum, tab, more, off, page.stale, appId);
    } else if (pageMismatch) {
        status = {
            state: "offline",
            label: "等待新筛选数据",
            alert: "筛选条件已更改，等下次联网刷新后再看",
            items: [],
            actions: actionsOf(tab, 0, 0, 0, 0, false, appId)
        };
    } else {
        status = {
            state: "idle",
            label: "这档没有数据",
            items: [],
            actions: actionsOf(tab, 0, 0, 0, 0, false, appId)
        };
    }

    var nowMs = Number(input && input.now);
    if (!Number.isFinite(nowMs) || nowMs <= 0) nowMs = Date.now();

    var out = {
        status: withNote(status, appId),
        pinned: tasksPage ? (tasksPage.n ? pinnedOf(tasksPage) : { text: "无待办" }) : null,
        storage: { v: CACHE_VERSION, at: Number(st.at) || nowMs, day: String(st.day || ""), tab: tab, more: more, off: off, tabs: st.tabs, app: appId }
    };
    // 点列表行或「打开待办」：宿主按授权记录启动本机程序（路径与命令行都在宿主侧）
    if (id === "launch" && appId) out.launchApp = appId;
    if (id === "tab") out.next_refresh_at = Math.floor(nowMs / 1000) + 60;
    return out;
}

// GitHub 通知 · 岛仔插件（api: 1 / runtime: js / owner: status）
// 两路数据，都通过插件授权里的经典令牌（notifications 作用域）调用：
//   1. GET https://api.github.com/notifications —— 未读通知
//   2. GET https://api.github.com/user/repos —— 自己名下的仓库（star / fork / 未关闭 issue）
// 仓库数会与上次快照比对，涨了就提醒，用来感知「有人来看我的仓库」。
// GitHub 的通知接口不支持细粒度令牌，见 README。

const W = 387;
const MAX_PIN = 12;
const CACHE_VERSION = 2;

const ACCENT = "#6E40C9";
const GREEN = "#4FC08D";
const BLUE = "#4C8DF6";

const REASON = {
  mention: { label: "提及", color: "#9B7BF7" },
  team_mention: { label: "团队提及", color: "#9B7BF7" },
  assign: { label: "指派", color: "#4C8DF6" },
  review_requested: { label: "待评审", color: "#E8A15C" },
  approval_requested: { label: "待审批", color: "#E8A15C" },
  security_alert: { label: "安全", color: "#E05B4F" },
  author: { label: "我发起的", color: "#4FC08D" },
  comment: { label: "评论", color: "#5B8DEF" },
  state_change: { label: "状态", color: "#4FC08D" },
  subscribed: { label: "订阅", color: "#8A8A90" },
  manual: { label: "手动", color: "#8A8A90" },
  ci_activity: { label: "CI", color: "#4FC08D" },
  agent_session_finished: { label: "Copilot", color: "#4FC08D" }
};
// 设置里的「通知类型」复选框：一个开关管一类原因，开关全部关掉时退化成不筛选
const FILTER_GROUPS = [
  { key: "f_mention", reasons: ["mention", "team_mention"] },
  { key: "f_assign", reasons: ["assign", "review_requested", "approval_requested"] },
  { key: "f_security", reasons: ["security_alert"] },
  { key: "f_comment", reasons: ["comment", "state_change", "author"] },
  { key: "f_subscribe", reasons: ["subscribed", "manual", "ci_activity", "agent_session_finished"] }
];
// 这里列过的原因才知道该不该被关掉；GitHub 以后新增的原因不在表里，一律照常显示
const KNOWN_REASONS = FILTER_GROUPS.reduce(function (a, g) { return a.concat(g.reasons); }, []);

// ── 画布尺寸与间距（4 的倍数，单侧留白统一 12） ──
const HEAD_H = 36;
const LIST_TOP = 36;
const LIST_VIEW_H = 258;
const FOOT_Y = 300;
const CANVAS_H = 336;
const GUTTER = 12;
const ROW_N = 44;
const ROW_R = 48;
// 分页：列表只渲染当前页，控制整张画布的文字总量（宿主上限约 2000 字）
const PAGE_NOTIF = 8;
const PAGE_REPO = 6;
// ── 系统提醒卡：单条 3 行；多条前 2 条各 2 行，末行写「还有 N 条」──
// 宿主详情面板宽度有限，按 15px 估算每行不超过 430px；单条长标题最多折成 3 行。
const NOTICE_TITLE_MAX = 24;
const NOTICE_LINE_SIZE = 15;
const NOTICE_LINE_MAX_W = 430;
const NOTICE_SINGLE_TITLE_LINES = 3;
const NOTICE_MULTI_ITEMS = 2;
// 正文按「行宽」折行只能保证单行不溢出，整段仍可能越过宿主的 120 字上限（真实长标题
// 三条就 140 字以上）。超限的提醒会被判不合规，而 seen 基线在同一轮已经推进，
// 这批通知就永久丢了，所以拼完必须再按总字数收一次口。
const NOTICE_BODY_MAX = 120;
// 折行时别让「，。」这类收尾标点跑到下一行开头：把上一行最后一个字符带下去。
const NOTICE_CLOSE_PUNCT = "，。！？；：、）】》」』…";

// ── 字号角色（只有 4 档：15 / 12 / 10 / 10，辅助信息也用 meta 档，靠字重和颜色分层） ──
const T_TITLE = 15;   // 页面标题
const T_ROW = 12;     // 行主信息
const T_META = 10;    // 行次信息、时间、计数
const T_BTN = 10;     // 按钮文字

// 十六进制颜色加透明度（#RRGGBB + alpha）；主题令牌（$xxx）无法追加 alpha，原样返回
function withAlpha(hex, a) {
  const m = /^#([0-9a-fA-F]{6})$/.exec(String(hex || ""));
  if (!m) return hex;
  const v = Math.max(0, Math.min(255, Math.round(a * 255)));
  return hex + v.toString(16).padStart(2, "0");
}
// 彩色小胶囊（原因 / 增量）：返回 [底, 字] 两个平级节点，baseline 为文字基线 y。
// 垂直模型与 buttonNodes 一致（baseline = 矩形中心 + 4），避免小字在底色里下沉。
function chipNodes(x, baseline, label, color, size) {
  const fs = size || 9;
  const w = textW(label, fs) + 12;
  const h = fs + 6;
  const y = Math.round(baseline - h / 2 - 4);
  return [
    rect(x, y, w, h, 4, withAlpha(color, 0.15)),
    text(label, x + 6, baseline, fs, { weight: 700, fill: color })
  ];
}
// 统一按钮：primary 实心品牌色 / soft 浅色强调 / 默认卡片底；disabled 时不挂热区
function buttonNodes(x, y, w, label, hit, opt) {
  opt = opt || {};
  const h = opt.h || 24;
  const fs = opt.size || 9;
  const enabled = opt.enabled !== false;
  const fill = !enabled ? "$track"
    : opt.primary ? ACCENT
      : opt.soft ? withAlpha(ACCENT, 0.12) : "$card";
  const hoverFill = opt.primary ? "#5B34A8" : "$track";
  const baseOpt = {};
  if (enabled && hit) { baseOpt.hover = { fill: hoverFill }; baseOpt.hit = hit; }
  const nodes = [rect(x, y, w, h, opt.r || 7, fill, baseOpt)];
  nodes.push(text(label, x + w / 2, y + h / 2 + 4, fs, {
    align: "center",
    weight: 600,
    fill: !enabled ? "$dim" : opt.primary ? "#FFFFFF" : (opt.color || "$text")
  }));
  return nodes;
}

function clip(s, n) {
  const arr = [...String(s ?? "").replace(/[\x00-\x1f\x7f-\x9f]/g, "").trim()];
  return arr.length <= n ? arr.join("") : arr.slice(0, n - 1).join("") + "…";
}
function textW(s, size) {
  let w = 0;
  for (const ch of String(s ?? "")) {
    w += ch.codePointAt(0) > 0x2E7F ? size : size * 0.56;
  }
  return w;
}
// 画布文字不换行，按估算宽度手动折行，避免标题顶到右侧或被硬切。
function wrapWidth(s, size, maxWidth) {
  const arr = [...String(s ?? "")];
  const lines = [];
  let cur = "";
  let w = 0;
  for (const ch of arr) {
    const cw = ch.codePointAt(0) > 0x2E7F ? size : size * 0.56;
    if (w + cw > maxWidth && cur) {
      lines.push(cur);
      cur = ch;
      w = cw;
    } else {
      cur += ch;
      w += cw;
    }
  }
  if (cur) lines.push(cur);
  return lines.slice(0, 4);
}
// 悬停详情浮层：宿主对超长的一「行」会直接截断（不会自动折行），这里按浮层估算宽度
// 先折成多行，超过 maxLines 时在末行加省略号。宿主约束：details 1–10 行、每行 ≤96 字。
const HOVER_LINE_W = 300;
function hoverLines(v, maxLines) {
  const text = singleLine(v);
  if (!text) return [];
  const size = 9;
  const limit = Math.max(1, maxLines || 2);
  const wrapped = wrapWidth(text, size, HOVER_LINE_W);
  if (wrapped.length <= limit) return wrapped.slice(0, limit);
  const out = wrapped.slice(0, limit);
  let last = out[limit - 1] || "";
  const budget = HOVER_LINE_W - textW("…", size);
  while (last && textW(last, size) > budget) last = [...last].slice(0, -1).join("");
  out[limit - 1] = (last || "") + "…";
  return out;
}
function singleLine(v) {
  return String(v ?? "")
    .replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}
// 提醒正文按「像素宽度」截断：宿主详情面板不是等宽字体，按字数截会让中文行过长。
function clipNoticeLine(v) {
  const text = singleLine(v);
  if (!text) return "";
  if (textW(text, NOTICE_LINE_SIZE) <= NOTICE_LINE_MAX_W) return text;
  let out = "";
  let w = 0;
  // 给末尾的「…」留一个字宽
  for (const ch of text) {
    const cw = ch.codePointAt(0) > 0x2E7F ? NOTICE_LINE_SIZE : NOTICE_LINE_SIZE * 0.56;
    if (w + cw > NOTICE_LINE_MAX_W - NOTICE_LINE_SIZE) break;
    out += ch;
    w += cw;
  }
  return (out || [...text][0] || "") + "…";
}
// 单条通知的标题允许折行：先按面板宽度换行，超过上限才在最后一行加「…」。
function wrapNoticeLines(v, maxLines) {
  const text = singleLine(v);
  if (!text) return [];
  const lines = [];
  let cur = "";
  let w = 0;
  for (const ch of text) {
    const cw = ch.codePointAt(0) > 0x2E7F ? NOTICE_LINE_SIZE : NOTICE_LINE_SIZE * 0.56;
    if (w + cw > NOTICE_LINE_MAX_W && cur) {
      if (NOTICE_CLOSE_PUNCT.indexOf(ch) >= 0) {
        const chars = [...cur];
        const last = chars.pop();
        if (chars.length) {
          lines.push(chars.join(""));
          cur = last + ch;
          w = textW(last, NOTICE_LINE_SIZE) + cw;
          continue;
        }
      }
      lines.push(cur);
      cur = ch;
      w = cw;
    } else {
      cur += ch;
      w += cw;
    }
  }
  if (cur) lines.push(cur);
  // 折行可能把空格留在行首/行尾（英文标题尤其明显）：清掉再判断行数。
  const cleaned = lines.map(function (line) { return singleLine(line); }).filter(Boolean);
  if (cleaned.length <= maxLines) return cleaned;
  const kept = cleaned.slice(0, maxLines);
  kept[kept.length - 1] = clipNoticeLine(kept[kept.length - 1] + "…");
  return kept;
}
// 按总字数给整段正文收口：整行放得下就整行保留，放不下的那行截断收尾，后面的行丢掉。
// 行间换行符也算 1 字，与宿主计数口径一致。
function fitBody(lines, max) {
  const out = [];
  let used = 0;
  for (let i = 0; i < lines.length; i++) {
    const arr = [...String(lines[i] ?? "")];
    if (!arr.length) continue;
    const nl = out.length ? 1 : 0;
    if (used + arr.length + nl <= max) {
      out.push(arr.join(""));
      used += arr.length + nl;
      continue;
    }
    // 这一行放不下：留 1 字给末尾的「…」，能塞多少塞多少，然后停
    const room = max - used - nl - 1;
    if (room > 0) out.push(arr.slice(0, room).join("") + "…");
    break;
  }
  return out.join("\n");
}
// 宿主的 HTTP 错误有时只给 status，不给正文；message / error 是唯一能拿到原因的两个字段
// （同类插件 jackson.github-feed 也是这么读的）。拿不到就返回空，交给后面的兜底文案。
function srcMessage(src) {
  if (!src || typeof src !== "object") return "";
  return singleLine(src.message) || singleLine(src.error) || "";
}
function reasonMeta(reason) {
  return REASON[reason] || { label: "通知", color: "#8A8A90" };
}
// subject.type = 这条通知指向什么东西，和 reason（为什么找你）是两个维度，可以并存
const NOTIF_TYPE = {
  Issue: "Issue",
  PullRequest: "PR",
  Discussion: "讨论",
  Release: "Release",
  Commit: "提交",
  RepositoryVulnerabilityAlert: "安全告警",
  RepositoryDependabotAlertsThread: "Dependabot",
  CheckSuite: "CI",
  RepositoryInvitation: "邀请"
};
function typeLabel(t) {
  return NOTIF_TYPE[t] || "";
}
function num(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return "0";
  // 1000 进一档：12345 → 12.3k。之前按 /1000 再 /10 算，整整小了 10 倍。
  if (v >= 999950) return String(Math.round(v / 100000) / 10) + "m";
  if (v >= 10000) return String(Math.round(v / 100) / 10) + "k";
  return String(Math.round(v));
}
// 通知接口只认经典令牌（notifications 作用域）：细粒度令牌会返回
// 「Resource not accessible by personal access token」。这条 403 在通知和仓库两个接口都会出现，
// 所以文案不写死某一个接口，交给画布里的两步指引去说清勾哪个 scope。
// 限流（含以 403 出现的 rate limit / 风控）：这是暂时状态，绝不能当成撤权去清缓存。
function isRateLimitText(m) {
  return /rate limit|too many requests|secondary rate|abuse detection|requests per (hour|minute)|retry-after|请求过于频繁|触发了?限流|访问频率过高/i.test(m);
}
// 明确的令牌失效 / 未授权：换令牌前不可能恢复，可以清旧身份数据。
function isBadTokenText(m) {
  return /bad credentials|unauthorized|invalid (token|credential|authentication)|token (expired|revoked|invalid)|authentication failed|requires authentication|令牌无效|令牌已过期|未授权/i.test(m);
}
// 必须是 GitHub 给出的「具体授权范围 / 资源不可访问 / SSO 未授权」文案。
// 裸 "forbidden" / 只有状态码不算证据——那可能只是限流或风控，按推断 scope? 处理。
function isScopeText(m) {
  return /not accessible by personal access token|resource not accessible|requires?[^\n]{0,40}scope|missing[^\n]{0,30}scope|insufficient[^\n]{0,40}(permission|scope)|does not have[^\n]{0,40}permission|must grant[^\n]{0,30}scope|granted[^\n]{0,20}scope|SAML|single sign-on|权限不足|缺少[^\n]{0,16}权限/i.test(m);
}
function friendlyError(msg) {
  const m = String(msg || "");
  // 顺序：限流最优先（限流常以 403 出现），再到令牌失效、明确的授权范围问题。
  if (isRateLimitText(m) || /\b429\b/.test(m)) {
    return { msg: "请求过于频繁，稍后自动重试，本地列表先保留", kind: "network" };
  }
  if (isBadTokenText(m) || /\b401\b/.test(m)) {
    return { msg: "令牌无效或已过期，请重新授权", kind: "token" };
  }
  if (isScopeText(m)) {
    return { msg: "令牌缺少所需权限：经典令牌要勾 notifications（读通知）、repo（读私有仓库）", kind: "scope" };
  }
  // 只有 403 / forbidden 状态、没有更具体的正文：可能缺 scope，也可能是暂时限流或风控。
  // 标成推断的 scope?：可以给权限指引，但不清缓存、不清已见基线、不清上次成功时间，等下一轮重试。
  if (/\b403\b|forbidden/i.test(m)) {
    return { msg: "接口暂时拒绝了请求：可能是令牌权限不足（通知需 notifications、仓库需 repo），也可能是暂时限流，稍后自动重试", kind: "scope?" };
  }
  if (/\b404\b|not found/i.test(m)) return { msg: "请求地址不存在", kind: "network" };
  return { msg: m, kind: "" };
}
// 宿主 0.6.75 起，取数失败会在 source.reason 里给出结构化原因：
// {kind:"http_status",code:403}，或表示 DNS / 超时 / 连接失败的 kind。
// 有它就不用再从 message 文本里猜——以前 403 分不清是缺 scope 还是限流。
function sourceReason(src) {
  const r = src && src.reason;
  if (!r || typeof r !== "object") return null;
  return { kind: singleLine(r.kind), code: Number(r.code) || 0 };
}
function reasonError(r, serverMsg) {
  if (!r) return null;
  const m = String(serverMsg || "");
  if (r.kind === "http_status") {
    // 结构化状态码也要结合响应正文：宿主可能只给 {kind:"http_status",code:403}，
    // 但限流原因在 message / text 里。顺序与 friendlyError 保持一致。
    if (r.code === 429 || isRateLimitText(m)) {
      return { msg: "请求过于频繁，稍后自动重试，本地列表先保留", kind: "network" };
    }
    if (r.code === 401 || isBadTokenText(m)) {
      return { msg: "令牌无效或已过期，请重新授权", kind: "token" };
    }
    if (r.code === 403) {
      // 只有正文明确是授权范围 / 资源不可访问 / 撤权类问题，才按确认 scope 处理（会清旧数据）。
      if (isScopeText(m)) {
        return { msg: "令牌缺少所需权限：经典令牌要勾 notifications（读通知）、repo（读私有仓库）", kind: "scope" };
      }
      // 其余 403（含无正文、限流文案未被上面截获、风控等）一律是推断 scope?：
      // 给权限与重试指引，但保留缓存 / 基线 / 成功时间，等宿主下一轮重试。
      return { msg: "接口暂时拒绝了请求：可能是令牌权限不足（通知需 notifications、仓库需 repo），也可能是暂时限流，稍后自动重试", kind: "scope?" };
    }
    if (r.code === 404) return { msg: "请求地址不存在", kind: "network" };
    return { msg: "GitHub 返回 HTTP " + r.code + "，稍后自动重试", kind: "network" };
  }
  if (/timeout/i.test(r.kind)) return { msg: "请求超时，检查网络或代理", kind: "network" };
  if (/dns|connect|resolve|address/i.test(r.kind)) return { msg: "无法连接 api.github.com，检查网络或代理", kind: "network" };
  return { msg: "网络异常，宿主会自动重试", kind: "network" };
}
// 通知 → 网页链接：能拼具体页面就拼，认不出的类型一律回仓库页（回退永远是能打开的那个）。
// 不能拿 API 地址直接替换字符串：/pulls/ → /pull/ 会误伤仓库名叫 pulls 的情况，
// 而且 CheckSuite / 安全告警这些路径在网页端根本不存在（实测 404）。
function resolveUrl(n) {
  const subject = n && n.subject ? n.subject : {};
  const type = String(subject.type || "");
  const latest = singleLine(subject.latest_comment_url);
  if (latest.startsWith("https://github.com/")) return latest.split("#")[0];
  const repo = n && n.repository ? singleLine(n.repository.full_name) : "";
  const html = n && n.repository ? singleLine(n.repository.html_url) : "";
  const repoPage = html.startsWith("https://github.com/")
    ? html.split("#")[0]
    : (repo ? "https://github.com/" + repo : "https://github.com/");
  if (!repo) return repoPage;
  const api = singleLine(subject.url);
  const base = "https://github.com/" + repo;
  const idIn = function (seg) {
    const m = api.match(new RegExp("/" + seg + "/(\\d+)(?:$|[/?#])"));
    return m ? m[1] : "";
  };
  if (type === "PullRequest") { const num = idIn("pulls"); return num ? base + "/pull/" + num : repoPage; }
  if (type === "Issue") { const num = idIn("issues"); return num ? base + "/issues/" + num : repoPage; }
  if (type === "Discussion") { const num = idIn("discussions"); return num ? base + "/discussions/" + num : repoPage; }
  if (type === "Commit") {
    const m = api.match(/\/commits\/([0-9a-f]{7,40})/i);
    return m ? base + "/commit/" + m[1] : repoPage;
  }
  // CI 没有单次运行的网页地址，落到 Actions 列表
  if (type === "CheckSuite") return base + "/actions";
  // 安全告警 / Dependabot 的网页入口是仓库的 security 页（需要登录），API 路径会 404
  if (type === "RepositoryVulnerabilityAlert" || type === "RepositoryDependabotAlertsThread") {
    return base + "/security/dependabot";
  }
  // Release 的 /releases/{id} 网页端没有对应页，其余未知类型同样回仓库页
  return repoPage;
}
function relTime(iso, now, off) {
  const ms = Date.parse(String(iso || ""));
  if (!Number.isFinite(ms)) return "";
  const diff = Math.max(0, (Number(now) || Date.now()) - ms);
  const min = Math.floor(diff / 60000);
  if (min < 1) return "刚刚";
  if (min < 60) return min + " 分钟前";
  const hr = Math.floor(min / 60);
  if (hr < 24) return hr + " 小时前";
  if (hr < 48) return "昨天";
  // 超过两天就只给日期，按用户时区算，免得 UTC 跨零点时差一天
  const lp = localParts(ms, Number.isFinite(Number(off)) ? Number(off) : tzOffsetOf(null));
  return String(lp.mo + 1).padStart(2, "0") + "-" + String(lp.d).padStart(2, "0");
}
// 宿主的脚本引擎跑在 UTC（实测 getHours() 等于 getUTCHours()），
// 而 input.tz 会给出 { name, offset_minutes }，界面上的钟点必须按它换算才和用户手表一致。
function tzOffsetOf(tz) {
  if (tz && typeof tz === "object" && Number.isFinite(Number(tz.offset_minutes))) return Number(tz.offset_minutes);
  if (Number.isFinite(Number(tz)) && String(tz) !== "") return Number(tz);
  return -(new Date()).getTimezoneOffset();
}
function localParts(ms, off) {
  const d = new Date(Number(ms) + Number(off) * 60000);
  return {
    y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(),
    h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds()
  };
}
function parseNotifs(src) {
  if (!src || typeof src.text !== "string" || !src.text.trim()) return { items: [], message: "" };
  let json;
  try {
    json = JSON.parse(src.text.replace(/^\uFEFF/, ""));
  } catch (e) {
    return { items: [], message: "返回格式异常" };
  }
  // JSON.parse("null") 也能成功，后面取 json.message 会直接抛错，整页渲染失败
  if (!json || typeof json !== "object") return { items: [], message: "返回格式异常" };
  if (Array.isArray(json)) {
    const items = [];
    for (const n of json) {
      if (!n || !n.subject) continue;
      const reason = String(n.reason || "subscribed");
      const title = singleLine(n.subject.title);
      if (!title) continue;
      items.push({
        id: String(n.id || title),
        title: title,
        repo: singleLine(n.repository && n.repository.full_name) || "GitHub",
        reason: reason,
        type: singleLine(n.subject.type),
        time: String(n.updated_at || ""),
        url: resolveUrl(n)
      });
    }
    items.sort(function (a, b) { return a.time < b.time ? 1 : a.time > b.time ? -1 : 0; });
    return { items: items, message: "" };
  }
  const msg = singleLine(json.message);
  return { items: [], message: msg || "获取失败" };
}

function parseRepos(src) {
  if (!src || typeof src.text !== "string" || !src.text.trim()) return { items: [], message: "" };
  let json;
  try {
    json = JSON.parse(src.text.replace(/^\uFEFF/, ""));
  } catch (e) {
    return { items: [], message: "返回格式异常" };
  }
  if (!json || typeof json !== "object") return { items: [], message: "返回格式异常" };
  if (!Array.isArray(json)) {
    return { items: [], message: singleLine(json.message) || "获取失败" };
  }
  const items = [];
  for (const r of json) {
    if (!r || !r.full_name) continue;
    const full = singleLine(r.full_name);
    const html = singleLine(r.html_url);
    items.push({
      full: full,
      name: singleLine(r.name) || full,
      stars: Number(r.stargazers_count) || 0,
      forks: Number(r.forks_count) || 0,
      issues: Number(r.open_issues_count) || 0,
      pushed: String(r.pushed_at || r.updated_at || ""),
      // html_url 来自接口，不校验就会把任意域名塞进「在 GitHub 打开」的动作链接
      url: html.startsWith("https://github.com/") ? html : "https://github.com/" + full,
      priv: !!r.private,
      fork: !!r.fork
    });
  }
  items.sort(function (a, b) {
    if (b.stars !== a.stars) return b.stars - a.stars;
    return a.pushed < b.pushed ? 1 : a.pushed > b.pushed ? -1 : 0;
  });
  return { items: items, message: "" };
}

function collect(input) {
  const settings = input.settings || {};
  const sources = input.sources || {};
  const storage = input.storage || {};
  // now 约定是毫秒时间戳。万一传进来的是秒级（小于 1e12），先折算成毫秒——
  // 否则所有「几分钟前」和底栏时刻都会掉到 1970 年，看起来像插件坏了。
  let now = Number(input.now) || Date.now();
  if (now > 0 && now < 1e12) now = now * 1000;
  // 复选框：勾了哪几类就留哪几类；一个都没勾（或全关）时不筛选，避免面板突然全空
  let allowed = [];
  for (const g of FILTER_GROUPS) {
    if (String(settings[g.key] ?? "true") !== "false") allowed = allowed.concat(g.reasons);
  }
  const filter = allowed.length ? allowed : null;
  const maxItems = Math.min(50, Math.max(1, Number(settings.max_items) || 30));
  const maxRepos = Math.min(20, Math.max(1, Number(settings.max_repos) || 8));

  const nSrc = sources.notifications || {};
  const rSrc = sources.repos || {};

  let allRaw = [];
  let all = [];
  let error = "";
  let errorKind = "";
  // 宿主给了结构化 reason 时，说明失败原因已经确定，后面那段「两路互推」不能再改写它
  let notifReasoned = false;
  if (nSrc.status === "ready") {
    const notifBody = typeof nSrc.text === "string" && nSrc.text.trim() !== "";
    const p = parseNotifs(nSrc);
    const nMsg = srcMessage(nSrc);
    if (p.message) {
      const fe = friendlyError(p.message);
      error = fe.msg; errorKind = fe.kind;
    } else if (!notifBody) {
      // 空响应（304 / 代理吞掉正文之类）不能当成「一条未读都没有」：
      // 那会清掉 seen 基线，下一轮把几十条旧未读全当新通知重弹一遍，还会让刘海瞬间归零。
      // 正文是空的时候才轮到 message / error 说明原因；正文合法时 message 一律忽略
      // （宿主正常响应上带个 "OK" 之类，不能因此把一整批通知丢掉）。
      if (nMsg) {
        const fe = friendlyError(nMsg);
        error = fe.msg; errorKind = fe.kind;
      } else {
        error = "通知接口没有返回数据"; errorKind = "empty";
      }
    } else {
      allRaw = p.items;
    }
  } else if (nSrc.status === "unconfigured") {
    error = "请先在插件授权里填写 GitHub 令牌";
    errorKind = "noToken";
  } else {
    const p = parseNotifs(nSrc);
    const nMsg = srcMessage(nSrc);
    const serverMsg = p.message || nMsg;
    const fe = serverMsg ? friendlyError(serverMsg) : null;
    const rr = reasonError(sourceReason(nSrc), serverMsg);
    // 具体服务端文案优先于纯状态码推断；两者都没有时才按普通网络抖动兜底。
    const picked = (fe && fe.kind) ? fe : rr;
    if (p.items.length) {
      allRaw = p.items;
      // 离线但正文里还带着数据：照常展示，同时把宿主给的原因记下来
      if (picked) { error = picked.msg; errorKind = picked.kind; notifReasoned = true; }
    } else if (picked) {
      error = picked.msg; errorKind = picked.kind; notifReasoned = true;
    } else if (fe && fe.msg) {
      // 有一句看不懂的正文：保留原文案，但不当成「已确认原因」，仍允许另一路反推
      error = fe.msg; errorKind = "network";
    } else {
      error = "网络异常，宿主会自动重试"; errorKind = "network";
    }
  }
  // 过滤影响列表与系统提醒（关掉的类型不打扰），但不影响 seen 基线：
  // 基线始终按未过滤的全量写，开关来回切不会把旧通知误判成新通知。
  // 未知 reason 一律放行，避免漏掉 GitHub 以后新增的类型。
  all = filter
    ? allRaw.filter(function (it) { return KNOWN_REASONS.indexOf(it.reason) < 0 || filter.indexOf(it.reason) >= 0; })
    : allRaw;

  let stale = false;
  // 一路失败、另一路成功时宿主仍会回调插件（见下方「反推」那段），所以这里的缓存回退是可达的：
  // 通知取不到就先把上次的列表摆出来，标成「缓存数据」，别让面板突然变空。
  // 两路都失败时宿主会用自己的「数据源失联」卡片接管整页，这段自然轮不到。
  if (!all.length && error && errorKind !== "noToken" && errorKind !== "scope" && errorKind !== "token") {
    // 缓存来自磁盘，可能被上一版写坏（null / 缺字段），先过滤再用，别让整页渲染挂掉
    const cached = Array.isArray(storage.items)
      ? storage.items.filter(function (it) { return it && typeof it === "object" && it.id; })
      : [];
    if (cached.length && storage.v === CACHE_VERSION) {
      all = cached;
      stale = true;
    }
  }

  let repos = [];
  let repoError = "";
  let repoErrorKind = "";
  let repoReasoned = false;
  if (rSrc.status === "ready") {
    const repoBody = typeof rSrc.text === "string" && rSrc.text.trim() !== "";
    const p = parseRepos(rSrc);
    const rMsg = srcMessage(rSrc);
    if (p.message) {
      const fe = friendlyError(p.message);
      repoError = fe.msg; repoErrorKind = fe.kind;
    } else if (!repoBody) {
      // 空正文必须在这里就定性（"这一路这次没取到"），不能留到缓存回退之后再补：
      // 那时 repos 已经被旧缓存填上，反推会把它误判成「缺 repo 权限」，下一轮清掉快照。
      // 同通知分支：正文合法时忽略 message，别把正常数据当成错误。
      if (rMsg) {
        const fe = friendlyError(rMsg);
        repoError = fe.msg; repoErrorKind = fe.kind;
      } else {
        repoError = "仓库接口没有返回数据"; repoErrorKind = "empty";
      }
    } else {
      repos = p.items;
    }
  } else if (rSrc.status === "unconfigured") {
    repoError = error || "请先在插件授权里填写 GitHub 令牌";
    repoErrorKind = error ? errorKind : "noToken";
  } else if (rSrc.status) {
    const p = parseRepos(rSrc);
    repos = p.items;
    const rMsg = srcMessage(rSrc);
    const serverMsg = p.message || rMsg;
    const fe = serverMsg ? friendlyError(serverMsg) : null;
    const rr = reasonError(sourceReason(rSrc), serverMsg);
    const picked = (fe && fe.kind) ? fe : rr;
    if (picked) { repoError = picked.msg; repoErrorKind = picked.kind; repoReasoned = true; }
    else if (!repos.length) { repoError = "网络异常，宿主会自动重试"; repoErrorKind = "network"; }
  }

  let repoStale = false;
  // 同通知分支：仓库那一路失败时先把上次的列表摆出来，标「缓存数据」（可达，见上方说明）。
  if (!repos.length && repoError && repoErrorKind !== "noToken" && repoErrorKind !== "scope" && repoErrorKind !== "token"
      && Array.isArray(storage.repoList) && storage.v === CACHE_VERSION) {
    const cachedRepos = storage.repoList.filter(function (r) { return r && typeof r === "object" && r.full; });
    if (cachedRepos.length) {
      repos = cachedRepos;
      repoStale = true;
    }
  }

  // 宿主在 HTTP 错误时常常只给 status、不回传响应体，插件拿不到 GitHub 的 403 文案。
  // 两路是同一个域名、同一个令牌：只要另一路这次真取到了，就证明网络通、令牌有效，
  // 失败的那一路更可能是权限或被限流——注意这是「推断」，不是证据，所以：
  //   1) 只改文案，errorKind 标成 scope?，不清缓存、不清 seen（一次性抖动不该让用户改令牌）；
  //   2) 文案里保留「或这一路暂时被限流」，别把话说死；重试节奏交给宿主退避。
  // 有服务端 message 时走 friendlyError，那种才是确认过的 scope / token。
  const notifFetched = nSrc.status === "ready" && !error;
  const repoFetched = rSrc.status === "ready" && !repoError;
  const tzOff = tzOffsetOf(input.tz);
  if (error && errorKind === "network" && repoFetched && !notifReasoned) {
    error = "通知接口拒绝了请求：令牌多半缺少 notifications 权限，或这一路暂时被限流";
    errorKind = "scope?";
  } else if (repoError && repoErrorKind === "network" && notifFetched && !repoReasoned) {
    repoError = "仓库接口拒绝了请求：令牌多半缺少 repo 权限，或这一路暂时被限流";
    repoErrorKind = "scope?";
  }
  // 底栏「上次取到数据」的时刻按路记：一路失败时，那一栏的时刻必须停住，
  // 否则「通知 403 + 仓库正常」会让通知栏显示一个刚刷新的假时刻。
  // 切栏 / 翻页 / 进详情这些 action 不重新取数，也不能让时刻前进（点「刷新」才允许）。
  const actionId = input.action && input.action.id ? String(input.action.id) : "";
  const advancing = !actionId || actionId === "refresh";
  // 旧版本的 storage 只有 lastFetchAt、没有分路时刻：用它回填一次，
  // 否则升级后的第一屏会出现「有旧数据，底栏却写尚未取到」。
  // 关键是区分「字段不存在」和「字段是 0」：凭据错误会把那一侧显式清成 0，
  // 若用 `Number(x) || legacyAt` 回填，0 会被当成缺失，把失败侧的时刻捡成另一侧的时刻，
  // 通知 403 + 仓库成功时通知栏就会显示上一轮仓库的取数时间。所以只在两个新字段都不存在时才回填。
  const hasNotifAt = storage.lastNotifAt !== undefined && storage.lastNotifAt !== null;
  const hasRepoAt = storage.lastRepoAt !== undefined && storage.lastRepoAt !== null;
  const legacyAt = (!hasNotifAt && !hasRepoAt) ? (Number(storage.lastFetchAt) || 0) : 0;
  const lastNotifAt = (notifFetched && advancing) ? now : (hasNotifAt ? (Number(storage.lastNotifAt) || 0) : legacyAt);
  const lastRepoAt = (repoFetched && advancing) ? now : (hasRepoAt ? (Number(storage.lastRepoAt) || 0) : legacyAt);
  const lastFetchAt = Math.max(lastNotifAt, lastRepoAt);

  // 快照用「未过滤」的仓库列表构建：被屏蔽的仓库也持续更新基线，
  // 取消屏蔽后不会把屏蔽期间的变化一次性误报
  const reposAll = repos.slice();

  // ── 屏蔽仓库：设置里的 owner/repo 文本名单（批量/高级）+ 仓库详情一键屏蔽（存 storage） ──
  const settingMuted = [];
  const muteRaw = String(settings.mute_repos || "").toLowerCase().trim();
  if (muteRaw && muteRaw !== "-") {
    muteRaw.split(/[,，、\s]+/).forEach(function (s) { if (s) settingMuted.push(s); });
  }
  let canvasMuted = Array.isArray(storage.mutedRepos)
    ? storage.mutedRepos.map(function (s) { return singleLine(s); }).filter(Boolean)
    : [];
  let lastMuted = singleLine(storage.lastMuted || "");
  let lastMutedAt = Number(storage.lastMutedAt) || 0;
  // 一键屏蔽的目标是当前仓库详情的选中项；用 storage 里的 kind/selKey，因为动作发生在切视图之前
  const muteTarget = (storage.kind === "repo" && storage.selKey) ? String(storage.selKey) : "";
  if (actionId === "mute-current" && muteTarget) {
    const key = muteTarget.toLowerCase();
    if (!canvasMuted.some(function (f) { return f.toLowerCase() === key; })) {
      canvasMuted.push(muteTarget);
      lastMuted = muteTarget;
      lastMutedAt = now;
    }
  } else if (actionId === "unmute-last" && lastMuted) {
    const key = lastMuted.toLowerCase();
    canvasMuted = canvasMuted.filter(function (f) { return f.toLowerCase() !== key; });
    lastMuted = "";
    lastMutedAt = 0;
  }
  // 撤销条只在屏蔽后一小段时间内出现，避免几天后还挂着
  const lastMutedRecent = !!lastMuted && lastMutedAt > 0 && (now - lastMutedAt) < 10 * 60 * 1000;
  const muteKeys = {};
  settingMuted.forEach(function (k) { muteKeys[k] = true; });
  canvasMuted.forEach(function (f) { muteKeys[f.toLowerCase()] = true; });
  if (Object.keys(muteKeys).length) {
    repos = repos.filter(function (r) { return !muteKeys[r.full.toLowerCase()]; });
  }
  // 被屏蔽筛掉的个数：空列表时用来区分「名下真没有仓库」和「都屏蔽了」
  const reposHidden = reposAll.length - repos.length;

  // ── 列表 / 详情双视图：点列表条目进入画布内详情页（参照 jackson.github-feed） ──
  let tab = storage.tab === "repo" ? "repo" : storage.tab === "notif" ? "notif" : "";
  if (actionId === "tab-notif") tab = "notif";
  else if (actionId === "tab-repo") tab = "repo";
  if (!tab) tab = all.length ? "notif" : (repos.length ? "repo" : "notif");
  // 仓库那边空着但通知有内容时，别让用户停在空栏目上；
  // 但用户自己点的「仓库」不能被切走，否则「都被不监控排除了」这类空态永远看不到。
  // 刚屏蔽完最后一个仓库时别跳走：用户需要在原地看到「撤销屏蔽」
  if (tab === "repo" && !repos.length && all.length && !repoError
    && actionId !== "tab-repo" && actionId !== "mute-current") tab = "notif";
  const notifList = all.slice(0, maxItems);
  const repoList = repos.slice(0, maxRepos);
  let view = storage.view === "detail" ? "detail" : "list";
  let kind = storage.kind === "repo" ? "repo" : "notif";
  let sel = 0;
  let selHit = !storage.selKey;
  if (view === "detail" && storage.selKey) {
    const arr = kind === "repo" ? repoList : notifList;
    for (let i = 0; i < arr.length; i++) {
      const key = kind === "repo" ? arr[i].full : arr[i].id;
      if (key === storage.selKey) { sel = i; selHit = true; break; }
    }
  }
  // 原来那条已经不在了（被新通知挤下页、被屏蔽、被删掉）：回列表，
  // 不能悄悄跳到第 1 条，用户会以为「我点开的那条内容变了」。
  if (view === "detail" && !selHit) view = "list";
  if (actionId === "back") {
    view = "list";
  } else if (actionId.indexOf("open-notif-") === 0) {
    const idx = Number(actionId.slice(11));
    if (Number.isFinite(idx) && notifList[idx]) { kind = "notif"; sel = idx; view = "detail"; tab = "notif"; }
  } else if (actionId.indexOf("open-repo-") === 0) {
    const idx = Number(actionId.slice(10));
    if (Number.isFinite(idx) && repoList[idx]) { kind = "repo"; sel = idx; view = "detail"; tab = "repo"; }
  } else if (view === "detail" && actionId === "prev") {
    sel = Math.max(0, sel - 1);
  } else if (view === "detail" && actionId === "next") {
    sel = sel + 1;
  }
  if (view === "detail") {
    const arr = kind === "repo" ? repoList : notifList;
    if (!arr.length) view = "list";
    else {
      if (sel < 0) sel = 0;
      if (sel > arr.length - 1) sel = arr.length - 1;
    }
  }

  // ── 分页：列表只渲染当前页，控制整张画布的文字总量，未读总数仍看 all.length ──
  let notifPage = Math.max(0, Number(storage.notifPage) || 0);
  let repoPage = Math.max(0, Number(storage.repoPage) || 0);
  if (actionId === "prev-page") { if (tab === "notif") notifPage--; else repoPage--; }
  else if (actionId === "next-page") { if (tab === "notif") notifPage++; else repoPage++; }
  const notifPages = Math.max(1, Math.ceil(notifList.length / PAGE_NOTIF));
  const repoPages = Math.max(1, Math.ceil(repoList.length / PAGE_REPO));
  notifPage = Math.min(Math.max(0, notifPage), notifPages - 1);
  repoPage = Math.min(Math.max(0, repoPage), repoPages - 1);
  const pageNotifs = notifList.slice(notifPage * PAGE_NOTIF, notifPage * PAGE_NOTIF + PAGE_NOTIF);
  const pageRepos = repoList.slice(repoPage * PAGE_REPO, repoPage * PAGE_REPO + PAGE_REPO);

  return {
    settings: settings, storage: storage, now: now,
    maxItems: maxItems, maxRepos: maxRepos,
    // 未读总数必须是「未过滤」的：类型开关只决定列不列出来，不改变「你有 12 条未读」这件事。
    // 取不到数据时退回缓存条数，别让岛仔条瞬间归零。
    all: all, allRaw: allRaw, shown: notifList, unread: allRaw.length || all.length,
    repos: repos, reposAll: reposAll, reposHidden: reposHidden,
    mutedRepos: canvasMuted, lastMuted: lastMuted,
    lastMutedAt: lastMutedAt, lastMutedRecent: lastMutedRecent,
    repoError: repoError, repoErrorKind: repoErrorKind, repoStale: repoStale,
    error: error, errorKind: errorKind, stale: stale,
    lastFetchAt: lastFetchAt, lastNotifAt: lastNotifAt, lastRepoAt: lastRepoAt, tzOff: tzOff,
    notifOk: nSrc.status === "ready" && !error,
    repoOk: rSrc.status === "ready" && !repoError,
    view: view, kind: kind, sel: sel, tab: tab,
    notifPage: notifPage, repoPage: repoPage,
    notifPages: notifPages, repoPages: repoPages,
    pageNotifs: pageNotifs, pageRepos: pageRepos
  };
}

// 与上次快照比对，得出 star / fork / 未关闭 issue 的增量
function diffRepos(repos, snap) {
  const out = [];
  for (const r of repos) {
    const prev = snap && snap[r.full];
    if (!prev) continue;
    const ds = r.stars - (Number(prev.s) || 0);
    const df = r.forks - (Number(prev.f) || 0);
    const di = r.issues - (Number(prev.i) || 0);
    if (ds > 0 || df > 0 || di > 0) {
      out.push({ repo: r, ds: ds, df: df, di: di, weight: ds * 3 + df * 2 + di });
    }
  }
  out.sort(function (a, b) { return b.weight - a.weight; });
  return out;
}
function deltaText(d) {
  const parts = [];
  if (d.ds > 0) parts.push("★+" + d.ds);
  if (d.df > 0) parts.push("Fork+" + d.df);
  // 和列表里的计数同口径：open_issues 含 PR，所以一处写 Issue+PR，另一处也写 Issue+PR
  if (d.di > 0) parts.push("Issue+PR+" + d.di);
  return parts.join(" ");
}
// 刘海/状态页的短摘要：只取第一个非零维度，避免出现 "★+0" 这种错误文案
function deltaShort(d) {
  if (d.ds > 0) return "★+" + d.ds;
  if (d.df > 0) return "Fork+" + d.df;
  if (d.di > 0) return "Issue+PR+" + d.di;
  return "★+1";
}
// 仓库增量转成可入库的平铺结构，补发提醒时复用同一份数据
function serializeDeltas(deltas) {
  return deltas.map(function (d) {
    return { full: d.repo.full, name: d.repo.name, ds: d.ds, df: d.df, di: d.di,
             stars: d.repo.stars, forks: d.repo.forks, issues: d.repo.issues };
  });
}
function repoNotice(deltas, ver) {
  const d0 = deltas[0];
  const single = deltas.length === 1;
  const top = deltas.slice(0, 3).map(function (d) { return clip(d.name + " " + deltaText(d), 38); });
  return {
    // 带上轮次版本：同一组计数再次出现（先单仓库、后多仓库但 top 计数相同）时，
    // 只靠计数拼 id 会被宿主按 id 去重吞掉，所以把这一轮的时间戳也拼进去。
    id: "ghrepo-" + d0.full.replace(/\//g, " · ") + "-" + d0.stars + "-" + d0.forks + "-" + d0.issues
      + (ver ? "-" + String(ver) : ""),
    title: single ? (d0.name + " " + deltaText(d0)) : deltas.length + " 个仓库有新动静",
    body: single
      ? ("现在 ★" + num(d0.stars) + " · Fork " + num(d0.forks) + " · Issue+PR " + num(d0.issues))
      : top.join("\n"),
    icon: "star"
  };
}
// 合并多批待补发的仓库增量：同一仓库跨轮累加增减量，数值取最新
function mergeDeltas(a, b) {
  const map = {};
  for (const d of (a || []).concat(b || [])) {
    const prev = map[d.full];
    map[d.full] = prev
      ? { full: d.full, name: d.name,
          ds: prev.ds + d.ds, df: prev.df + d.df, di: prev.di + d.di,
          stars: d.stars, forks: d.forks, issues: d.issues }
      : d;
  }
  const merged = Object.keys(map).map(function (k) { return map[k]; });
  merged.sort(function (x, y) {
    return (y.ds * 3 + y.df * 2 + y.di) - (x.ds * 3 + x.df * 2 + x.di);
  });
  return merged;
}

// 系统提醒的标题/正文。宿主 notice 只有标题和正文两个格子，不能加按钮/链接；
// 这里只做纯文本：单条 3 行，多条前 2 条各 2 行 + 「还有 N 条」。
function noticeMeta(it, state) {
  return [
    typeLabel(it.type),
    reasonMeta(it.reason).label,
    relTime(it.time, state.now, state.tzOff)
  ].filter(Boolean).join(" · ");
}
function buildNoticeContent(items, state) {
  const single = items.length === 1;
  const title = single
    ? (clip(items[0].title, NOTICE_TITLE_MAX) || "新 GitHub 通知")
    : items.length + " 条新 GitHub 通知";
  let lines = [];
  // 「还有 N 条」是这批通知还有更多的唯一线索，先给它留好位置，免得被总字数收口吃掉
  let tail = "";
  if (single) {
    const it = items[0];
    const metaLine = clipNoticeLine(noticeMeta(it, state));
    const repoLine = clipNoticeLine(it.repo);
    const metaCost = metaLine ? [...metaLine].length : 0;
    const repoCost = repoLine ? [...repoLine].length : 0;
    // 标题行数按剩余预算往下试。英文长标题 3 行就能吃掉 118 字，
    // 会把「类型·时间」整行挤掉（实测：一条 CI 长标题只剩 3 行标题）。
    // 两轮优先：先保证标题 + 时间 + 仓库都在，标题能折几行就折几行；
    // 实在放不下仓库，再退到「标题 + 时间」。
    let chosen = null;
    for (let pass = 0; pass < 2 && !chosen; pass++) {
      const wantRepo = pass === 0 && !!repoLine;
      for (let n = NOTICE_SINGLE_TITLE_LINES; n >= 1; n--) {
        const tl = wrapNoticeLines(it.title, n);
        const cost = tl.reduce(function (s, l) { return s + [...l].length; }, 0)
          + Math.max(0, tl.length - 1);
        const need = cost + (metaLine ? 1 + metaCost : 0) + (wantRepo ? 1 + repoCost : 0);
        if (need <= NOTICE_BODY_MAX) {
          chosen = { lines: tl, withRepo: wantRepo };
          break;
        }
      }
    }
    if (!chosen) chosen = { lines: wrapNoticeLines(it.title, 1), withRepo: false };
    chosen.lines.forEach(function (line) { if (line) lines.push(line); });
    if (metaLine) lines.push(metaLine);
    if (chosen.withRepo && repoLine) lines.push(repoLine);
  } else {
    items.slice(0, NOTICE_MULTI_ITEMS).forEach(function (it) {
      const titleLine = clipNoticeLine(it.title);
      const repoLine = clipNoticeLine(it.repo);
      if (titleLine) lines.push(titleLine);
      if (repoLine) lines.push(repoLine);
    });
    if (items.length > NOTICE_MULTI_ITEMS) {
      tail = "还有 " + (items.length - NOTICE_MULTI_ITEMS) + " 条";
    }
  }
  const budget = tail ? NOTICE_BODY_MAX - [...tail].length - 1 : NOTICE_BODY_MAX;
  const head = fitBody(lines, budget);
  return { title: title, body: tail ? (head ? head + "\n" + tail : tail) : head };
}

function text(value, x, y, size, options) {
  return Object.assign({ text: String(value), at: [x, y], size: size }, options || {});
}
function rect(x, y, w, h, r, fill, options) {
  return Object.assign({ rect: [x, y, w, h], r: r, fill: fill }, options || {});
}
function circle(x, y, r, fill) {
  return { circle: [x, y, r], fill: fill };
}
function line(x1, y1, x2, y2, width, color) {
  return { line: [x1, y1, x2, y2], width: width, stroke: color, fill: color };
}
// 把一个节点整体下移 dy（组内坐标都是画布绝对坐标）
function shiftY(node, dy) {
  const out = Object.assign({}, node);
  if (out.text !== undefined) out.at = [out.at[0], out.at[1] + dy];
  else if (out.rect) out.rect = [out.rect[0], out.rect[1] + dy, out.rect[2], out.rect[3]];
  else if (out.circle) out.circle = [out.circle[0], out.circle[1] + dy, out.circle[2]];
  else if (out.line) out.line = [out.line[0], out.line[1] + dy, out.line[2], out.line[3] + dy];
  return out;
}

// 通知原因解释：光看「提及 / 订阅」这类标签，用户不知道为什么会收到这条
const REASON_HINT = {
  mention: "有人在评论或 PR 里 @ 了你",
  team_mention: "有人 @ 了你所在的团队",
  assign: "有人把 Issue 或 PR 指派给你",
  review_requested: "有人请求你评审这个 Pull Request",
  approval_requested: "有人请求你审批这次部署",
  security_alert: "仓库触发了安全告警",
  author: "你发起的内容有了新动态",
  comment: "你参与的 Issue 或 PR 有新评论",
  state_change: "Issue 或 PR 的状态变了",
  subscribed: "你关注或参与过的会话有新动态",
  ci_activity: "仓库的 CI 跑完了",
  manual: "你手动订阅了这个会话",
  agent_session_finished: "Copilot 任务已经结束"
};
function reasonHint(reason) {
  return REASON_HINT[reason] || "这个会话有新动态";
}

// ── 画布内详情页：返回 / 上一条 / 下一条 / 在 GitHub 打开 ──
function detailCanvas(state) {
  const kind = state.kind === "repo" ? "repo" : "notif";
  const list = kind === "repo" ? state.repos.slice(0, state.maxRepos) : state.shown;
  const item = list[state.sel];
  const total = Math.max(1, list.length);
  const nodes = [
    rect(GUTTER, 8, 68, 24, 8, "$track", { hover: { fill: "$card" }, hit: { action: "back" } }),
    text("‹ 返回", GUTTER + 34, 24, T_BTN, { align: "center", weight: 600, fill: "$text" }),
    text(kind === "notif" ? "通知详情" : "仓库详情", 92, 24, T_TITLE, { weight: 700, fill: "$text", max_width: 180 }),
    text(state.sel + 1 + " / " + total, W - GUTTER, 24, T_META, { align: "right", fill: "$muted" }),
    line(GUTTER, 44, W - GUTTER, 44, 1, "$track")
  ];
  if (!item) {
    nodes.push(text("没有可显示的内容", W / 2, 140, T_ROW, { align: "center", fill: "$muted" }));
    return { height: CANVAS_H, nodes: nodes };
  }

  if (kind === "notif") {
    const meta = reasonMeta(item.reason);
    const contentW = W - GUTTER * 2;
    const lines = wrapWidth(item.title, 14, contentW).slice(0, 3);
    lines.forEach(function (ln, i) {
      nodes.push(text(ln, GUTTER, 72 + i * 20, 14, { weight: 700, fill: "$text", max_width: contentW }));
    });
    // 仓库出处
    const repoY = 72 + (lines.length - 1) * 20 + 18;
    nodes.push(text(clip(item.repo, 46), GUTTER, repoY, T_META, { fill: "$muted", max_width: contentW }));
    // 元信息卡：原因胶囊 + 类型 + 时间
    const cardTop = repoY + 8;
    const cardH = 24;
    nodes.push(rect(GUTTER, cardTop, contentW, cardH, 7, "$card"));
    const baseY = cardTop + 16;
    let cx = GUTTER + 8;
    chipNodes(cx, baseY, meta.label, meta.color).forEach(function (n) { nodes.push(n); });
    cx += textW(meta.label, 9) + 12 + 8;
    const dType = typeLabel(item.type);
    if (dType) {
      nodes.push(text(dType, cx, baseY, T_META,
        { weight: 700, fill: item.type === "PullRequest" ? BLUE : "$muted" }));
    }
    const timeStr = relTime(item.time, state.now, state.tzOff);
    if (timeStr) nodes.push(text(timeStr, W - GUTTER - 10, baseY, T_META, { align: "right", fill: "$muted" }));
    // 说明卡填满到底部按钮上方；长标题时按剩余高度裁行，绝不压到按钮
    const hintTop = cardTop + cardH + 10;
    const hintBottom = FOOT_Y - 10;
    if (hintBottom - hintTop > 26) {
      nodes.push(rect(GUTTER, hintTop, contentW, hintBottom - hintTop, 8, "$card"));
      const hint = reasonHint(item.reason) + "。在 GitHub 打开并标记已读后，下一轮刷新会从列表移除。";
      const hl = wrapWidth(hint, T_META, contentW - 20);
      const maxLines = Math.floor((hintBottom - hintTop - 16) / 16);
      hl.slice(0, Math.max(1, maxLines)).forEach(function (ln, i) {
        nodes.push(text(ln, GUTTER + 10, hintTop + 17 + i * 16, T_META, { fill: "$muted", max_width: contentW - 20 }));
      });
    }
  } else {
    const contentW = W - GUTTER * 2;
    const nameText = clip(item.name, 26);
    nodes.push(text(nameText, GUTTER, 76, T_TITLE, { weight: 700, fill: "$text", max_width: 210 }));
    if (item.fork) {
      nodes.push(text("fork", GUTTER + Math.min(textW(nameText, T_TITLE), 210) + 8, 76, T_META, { weight: 700, fill: BLUE }));
    }
    nodes.push(text(clip(item.full, 44), GUTTER, 96, T_META, { fill: "$muted", max_width: 250 }));
    nodes.push(text(item.priv ? "私有" : "公开", W - GUTTER, 96, T_META, { align: "right", fill: "$muted" }));

    // 三个指标卡：数值 + 标签，扫一眼就知道仓库体量
    const stats = [
      { label: "星标", value: num(item.stars) },
      { label: "Fork", value: num(item.forks) },
      { label: "Issue+PR", value: num(item.issues) }
    ];
    const gap = 9;
    const tw = (contentW - gap * 2) / 3;
    const tileTop = 108;
    const tileH = 52;
    for (let i = 0; i < stats.length; i++) {
      const sx = GUTTER + i * (tw + gap);
      nodes.push(rect(sx, tileTop, tw, tileH, 8, "$card"));
      nodes.push(text(stats[i].value, sx + 12, tileTop + 23, 15, { weight: 700, fill: "$text" }));
      nodes.push(text(stats[i].label, sx + 12, tileTop + 40, 9, { fill: "$muted" }));
    }
    nodes.push(text("最近推送 " + relTime(item.pushed, state.now, state.tzOff), GUTTER, 180, T_META, { fill: "$muted" }));

    const hintTop = 190;
    const hintBottom = FOOT_Y - 10;
    nodes.push(rect(GUTTER, hintTop, contentW, hintBottom - hintTop, 8, "$card"));
    const hint = wrapWidth(
      "星标、Fork、Issue 增长会在列表标绿并弹提醒；点下方可屏蔽此仓库，屏蔽期间基线仍更新，取消后不会补报。",
      T_META, contentW - 20
    );
    const maxLines = Math.floor((hintBottom - hintTop - 16) / 16);
    hint.slice(0, Math.max(1, maxLines)).forEach(function (ln, i) {
      nodes.push(text(ln, GUTTER + 10, hintTop + 17 + i * 16, T_META, { fill: "$muted", max_width: contentW - 20 }));
    });
  }

  const footer = FOOT_Y;
  const link = item.url || "";
  let bx = GUTTER;
  if (link) {
    buttonNodes(bx, footer, 104, "在 GitHub 打开", { open: link }, { primary: true }).forEach(function (n) { nodes.push(n); });
    bx += 108;
    buttonNodes(bx, footer, 56, "复制链接", { copy: link }).forEach(function (n) { nodes.push(n); });
    bx += 60;
  }
  if (kind === "repo") {
    buttonNodes(bx, footer, 88, "屏蔽此仓库", { action: "mute-current" },
      { soft: true, color: ACCENT }).forEach(function (n) { nodes.push(n); });
  }

  const hasPrev = state.sel > 0;
  const hasNext = state.sel < total - 1;
  // 右侧簇：上一条 / 下一条。不放「刷新」——插件动作无法命令宿主立即重新拉取数据源。
  buttonNodes(303, footer, 34, "‹", { action: "prev" }, { enabled: hasPrev, size: 13 }).forEach(function (n) { nodes.push(n); });
  buttonNodes(341, footer, 34, "›", { action: "next" }, { enabled: hasNext, size: 13 }).forEach(function (n) { nodes.push(n); });

  return { height: CANVAS_H, nodes: nodes };
}

function buildCanvas(state) {
  if (state.view === "detail") return detailCanvas(state);
  const totalStars = state.repos.reduce(function (s, r) { return s + r.stars; }, 0);
  const nodes = [];

  // 品牌块：紫色底 + 包内 GitHub 标识
  nodes.push(rect(GUTTER, 8, 20, 20, 6, ACCENT));
  nodes.push({ image: "bell.svg", rect: [GUTTER + 3, 11, 14, 14], fit: "contain" });
  nodes.push(text("GitHub", 38, 22, 12, { weight: 700, fill: "$text" }));

  // 头部＝iOS 风格分段控件：滑块带稳定 id，切栏时由宿主补间滑动
  const tab = state.tab === "repo" ? "repo" : "notif";
  const segs = [
    { key: "notif", label: "通知 " + state.unread },
    { key: "repo", label: "仓库 " + state.repos.length }
  ];
  const segWs = segs.map(function (s) { return Math.max(58, textW(s.label, 10) + 26); });
  const trackW = segWs.reduce(function (a, b) { return a + b; }, 0);
  const tx = W - GUTTER - trackW;
  nodes.push(rect(tx, 6, trackW, 26, 8, "$track"));
  let sx = tx;
  segs.forEach(function (s, i) {
    if (s.key === tab) {
      nodes.push(rect(sx + 3, 9, segWs[i] - 6, 20, 6, "$card",
        { id: "seg-thumb", animate: { ms: 220, ease: "spring" }, shadow: "sm" }));
    }
    sx += segWs[i];
  });
  sx = tx;
  segs.forEach(function (s, i) {
    const sw = segWs[i];
    const on = s.key === tab;
    // 热区透明；文字后画，避免被 hover 底色盖住
    nodes.push(rect(sx, 6, sw, 26, 8, "#00000000", { hit: { action: "tab-" + s.key } }));
    nodes.push(text(s.label, sx + sw / 2, 23, 10,
      { align: "center", weight: on ? 700 : 600, fill: on ? "$text" : "$muted" }));
    sx += sw;
  });
  nodes.push(line(0, HEAD_H, W, HEAD_H, 1, "$track"));

  const rows = [];
  let y = 0;

  // 错误按当前栏归属：通知栏只说通知那一路的错，仓库栏只说仓库那一路的错。
  // 混在一起会把「缺 repo」说成「缺 notifications」，指引就指反了。
  const repoSide = tab === "repo";
  const errMsg = repoSide ? state.repoError : state.error;
  const errKind = repoSide ? state.repoErrorKind : state.errorKind;
  const sideErr = repoSide ? state.error : state.repoError;
  const listIsEmpty = tab === "notif" ? !state.shown.length : !state.repos.length;
  // 空态：这一栏自己没有错误时，才轮到「暂无未读 / 还没有仓库」这类文案；
  // 另一栏的错误只用一行红字提示（见下方 else 分支），不整页搬过来。
  // 宿主在两路都失败时会用自己的「数据源失联」卡片接管，所以这里主要服务「一路成功、一路失败」。
  if (listIsEmpty) {
    // 空/错状态跟着当前分段走，只喊一次
    const noToken = errKind === "noToken";
    const scopeIssue = errKind === "scope" || errKind === "scope?";
    const tokenIssue = errKind === "token";
    if (errMsg) {
      nodes.push(text("获取失败", W / 2, 74, T_TITLE, { align: "center", weight: 700, fill: "$text" }));
      const rl = wrapWidth(errMsg, T_META, W - GUTTER * 4);
      for (let i = 0; i < Math.min(rl.length, 2); i++) {
        nodes.push(text(rl[i], W / 2, 98 + i * 18, T_META, { align: "center", fill: "#E05B4F", max_width: W - GUTTER * 4 }));
      }

      // 两步指引：告诉用户去哪、勾什么，而不是只说「请换经典令牌」
      // 不再引导点「测试连接」（那颗按钮已删）：改完令牌后宿主下一轮取数会自己带上新凭据
      // 挂在仓库栏时说 repo，挂在通知栏时说 notifications——指错 scope 比不说更糟
      const steps = noToken
        ? ["点下面的按钮在 GitHub 建一个经典令牌（Tokens classic）",
           "勾选 notifications（要读私有仓库再补 repo）后复制，填进插件授权"]
        : scopeIssue
          ? ["打开 GitHub → Settings → Developer settings → Tokens (classic)",
             repoSide
               ? "勾选 repo（要读私有仓库必须勾），复制后填回插件授权"
               : "勾选 notifications（要读私有仓库再补 repo），复制后填回插件授权"]
          : tokenIssue
            ? ["在插件授权里重新填写 GitHub 令牌（ghp_ 开头）",
               "确认令牌没被吊销或过期，填好后等下一轮刷新"]
            : ["检查网络或代理能否访问 api.github.com",
               "稍等片刻，宿主下一轮取数会自动重试"];
      let gy = 98 + Math.min(rl.length, 2) * 18 + 16;
      for (let i = 0; i < steps.length; i++) {
        const sl = wrapWidth(steps[i], T_META, W - GUTTER * 2 - 18);
        nodes.push(text(String(i + 1), GUTTER, gy + 12, T_META, { weight: 700, fill: ACCENT }));
        for (let j = 0; j < Math.min(sl.length, 2); j++) {
          nodes.push(text(sl[j], GUTTER + 14, gy + 12 + j * 17, T_META, { fill: "$muted", max_width: W - GUTTER * 2 - 14 }));
        }
        gy += Math.min(sl.length, 2) * 17 + 8;
      }

      // 令牌问题直接给一个建令牌的深链（scope 已预勾），省掉翻四层设置
      if (noToken || scopeIssue || tokenIssue) {
        const scopes = repoSide ? "notifications,repo" : "notifications";
        const tokenUrl = "https://github.com/settings/tokens/new?scopes=" + scopes + "&description=Daozai";
        gy += 6;
        buttonNodes(GUTTER, gy, 150, "打开令牌创建页", { open: tokenUrl },
          { primary: true, h: 26, size: 10 }).forEach(function (n) { nodes.push(n); });
        buttonNodes(GUTTER + 158, gy, 96, "复制链接", { copy: tokenUrl },
          { h: 26, size: 10 }).forEach(function (n) { nodes.push(n); });
      }
    } else {
      // 品牌图标让空态更像一个完整产品，而不是空白报错框
      nodes.push(rect(W / 2 - 20, 78, 40, 40, 11, ACCENT));
      nodes.push({ image: "bell.svg", rect: [W / 2 - 11, 87, 22, 22], fit: "contain" });
      // 这一栏本身没出错，但另一栏错了：一行红字说明，而不是把别人的错误整页摆过来
      if (sideErr) {
        const sideMain = String(sideErr).split("：")[0];
        nodes.push(text(clip(sideMain, 30), GUTTER, 58, T_META, { fill: "#E05B4F", max_width: W - GUTTER * 2 }));
      }
      if (tab === "notif") {
        if (state.unread > 0) {
          // 有未读但一条都没列出来 = 全被类型开关挡住了。
          // 说「暂无未读」会让用户以为真没有，岛仔条上的数字又对不上。
          nodes.push(text(state.unread + " 条未读被类型筛选隐藏", W / 2, 140, T_TITLE, { align: "center", weight: 700, fill: "$text" }));
          nodes.push(text("在设置里打开对应的通知类型开关就会显示", W / 2, 168, T_META,
            { align: "center", fill: "$muted", max_width: W - GUTTER * 4 }));
          nodes.push(text("它们仍算未读，不会因为看不见就消失", W / 2, 190, T_META,
            { align: "center", fill: "$muted", max_width: W - GUTTER * 4 }));
        } else {
          nodes.push(text("暂无未读通知", W / 2, 140, T_TITLE, { align: "center", weight: 700, fill: "$text" }));
          nodes.push(text("被提及、被指派、被请求评审时出现在这里", W / 2, 168, T_META,
            { align: "center", fill: "$muted", max_width: W - GUTTER * 4 }));
          nodes.push(text("星标、Fork、新 Issue 的变化看「仓库」那一栏", W / 2, 190, T_META,
            { align: "center", fill: "$muted", max_width: W - GUTTER * 4 }));
        }
      } else if (state.reposHidden > 0) {
        // 仓库确实有，只是全被屏蔽了，别让用户以为令牌没权限
        nodes.push(text("仓库都被「不监控的仓库」排除了", W / 2, 140, T_TITLE, { align: "center", weight: 700, fill: "$text" }));
        // 一键屏蔽在插件存储、设置名单在宿主设置，两套互不相通：按能否撤销给不同说明，
        // 别让用户以为一键屏蔽会回填到设置文本框。
        const muteHint = state.lastMuted
          ? "一键屏蔽保存在插件内，点下方可撤销；长期固定请把 owner/repo 填进设置"
          : "可在仓库详情一键屏蔽（仅存插件内），或把 owner/repo 填进设置名单";
        nodes.push(text(muteHint, W / 2, 168, T_META,
          { align: "center", fill: "$muted", max_width: W - GUTTER * 4 }));
        if (state.lastMuted) {
          buttonNodes(W / 2 - 72, 188, 144, "撤销最近屏蔽", { action: "unmute-last" },
            { soft: true, color: ACCENT }).forEach(function (n) { nodes.push(n); });
        }
      } else {
        nodes.push(text("还没有读到仓库", W / 2, 140, T_TITLE, { align: "center", weight: 700, fill: "$text" }));
        nodes.push(text("名下没有公开仓库；私有仓库要在令牌里勾上 repo 才会出现", W / 2, 168, T_META,
          { align: "center", fill: "$muted", max_width: W - GUTTER * 4 }));
      }
    }
    // 错误/空态不放插件内「刷新」：数据源由宿主按周期与失败退避抓取，插件按钮无法令其立即
    // 重新请求；更新令牌后宿主会在新一轮自动带上新凭据。取数时间统一看宿主底部「最近取数」。
    return { height: CANVAS_H, nodes: nodes };
  }

  // ── 一路出错但另一路还在：顶部留一行提示，别静默失败 ──
  // 通知失败时不管当前在哪一栏都要提示：停在「仓库」栏同样会看不到通知已经取不到。
  // 仓库失败时也一样——原来只在仓库栏显示，人在通知栏就完全看不到。
  // 顶部只有一行宽度，取错误文案的主句（冒号前），完整原因和指引在对应栏里。
  const bannerMsg = tab === "repo"
    ? (state.error || "")
    : (state.error || (state.shown.length ? state.repoError : ""));
  if (bannerMsg) {
    const banner = String(bannerMsg).split("：")[0];
    rows.push(text(clip(banner, 30), GUTTER, y + 15, T_META, { fill: "#E05B4F", max_width: W - GUTTER * 2 }));
    y += 26;
  }

  if (tab === "notif") {
    state.pageNotifs.forEach(function (it, ni) {
      const gIdx = state.notifPage * PAGE_NOTIF + ni;
      const meta = reasonMeta(it.reason);
      const tg = typeLabel(it.type);
      const timeStr = relTime(it.time, state.now, state.tzOff);
      const titleMaxW = W - GUTTER * 2;

      // 第二行：原因胶囊 + 类型 + 仓库，右侧固定时间
      const baseY = y + 33;
      const rightW = Math.max(48, textW(timeStr, 9) + 4);
      let mx = GUTTER;
      const chipW = textW(meta.label, 9) + 12;
      mx += chipW + 7;
      if (tg) {
        mx += textW(tg, 9) + 5;
      }
      const repoAvail = Math.max(40, W - GUTTER - rightW - mx - 6);

      // 每一行悬停都给一致的详情卡：列表里被截断的标题/仓库在浮层中折行补全。
      // 行数克制（标题 2 行 + 仓库 1 行 + 元信息 1 行），控制整画布文字总量。
      const hover = { fill: "$card" };
      const dl = [];
      hoverLines(it.title, 2).forEach(function (l) { dl.push(l); });
      hoverLines(it.repo, 1).forEach(function (l) { dl.push(l); });
      const metaLine = [tg, meta.label, timeStr].filter(Boolean).join(" · ");
      hoverLines(metaLine, 1).forEach(function (l) { dl.push(l); });
      if (dl.length) hover.details = dl.slice(0, 4);
      rows.push(rect(4, y, W - 8, ROW_N - 4, 8, "#00000000",
        { hover: hover, hit: { action: "open-notif-" + gIdx } }));

      rows.push(text(clip(it.title, 40), GUTTER, y + 17, 12,
        { weight: 600, fill: "$text", max_width: titleMaxW }));
      chipNodes(GUTTER, baseY, meta.label, meta.color).forEach(function (n) { rows.push(n); });
      let tx = GUTTER + chipW + 7;
      if (tg) {
        rows.push(text(tg, tx, baseY, 9, { weight: 700, fill: it.type === "PullRequest" ? BLUE : "$muted" }));
        tx += textW(tg, 9) + 5;
      }
      rows.push(text(clip(it.repo, 30), tx, baseY, 9, { fill: "$muted", max_width: repoAvail }));
      rows.push(text(timeStr, W - GUTTER, baseY, 9, { align: "right", fill: "$muted", max_width: rightW }));
      y += ROW_N;
    });
    if (state.notifPage === state.notifPages - 1 && state.all.length > state.shown.length) {
      rows.push(text("还有 " + (state.all.length - state.shown.length) + " 条未读未显示，可调大“通知最多显示条数”", GUTTER, y + 16,
        T_META, { fill: "$muted", max_width: W - GUTTER * 2 }));
      y += 24;
    }
    if (state.notifPage === state.notifPages - 1 && state.unread > state.all.length) {
      // 头部数字按未过滤算，列表按过滤算：把差额说清楚，别让两个数字打架
      rows.push(text("另有 " + (state.unread - state.all.length) + " 条被类型筛选隐藏", GUTTER, y + 16,
        T_META, { fill: "$muted", max_width: W - GUTTER * 2 }));
      y += 24;
    }
  } else {
    if (state.repoError && state.repos.length) {
      rows.push(text(clip(state.repoError, 34), GUTTER, y + 15, T_META, { fill: "#E8A15C", max_width: W - GUTTER * 2 }));
      y += 26;
    }
    // 刚屏蔽完且列表还有其他仓库：顶部给一条可点撤销的提示条
    if (state.lastMutedRecent) {
      rows.push(rect(4, y, W - 8, 30, 8, withAlpha(ACCENT, 0.10),
        { hover: { fill: withAlpha(ACCENT, 0.18) }, hit: { action: "unmute-last" } }));
      rows.push(text("已屏蔽 " + clip(state.lastMuted, 26), GUTTER + 4, y + 19, 9,
        { weight: 600, fill: ACCENT, max_width: 250 }));
      rows.push(text("撤销", W - GUTTER - 4, y + 19, 9,
        { align: "right", weight: 700, fill: ACCENT }));
      y += 36;
    }
    state.pageRepos.forEach(function (r, ri) {
      const gIdx = state.repoPage * PAGE_REPO + ri;
      const d = state.deltaOf(r.full);
      const nameText = clip(r.name, 24);
      const rightStr = relTime(r.pushed, state.now, state.tzOff) + (r.priv ? " · 私有" : "");
      const issueText = "Issue+PR " + num(r.issues);
      const delta = d ? deltaText(d) : "";
      const baseY = y + 36;

      // 与通知行一致：悬停即看完整仓库名与指标，不依赖估算是否截断。
      const hover = { fill: "$card" };
      const rdl = [];
      hoverLines(r.full, 2).forEach(function (l) { rdl.push(l); });
      hoverLines(
        ["★" + num(r.stars), "Fork " + num(r.forks), issueText, rightStr].join(" · "), 1
      ).forEach(function (l) { rdl.push(l); });
      if (rdl.length) hover.details = rdl.slice(0, 3);
      rows.push(rect(4, y, W - 8, ROW_R - 4, 8, "#00000000",
        { hover: hover, hit: { action: "open-repo-" + gIdx } }));

      const nameW = Math.min(textW(nameText, 12), 170);
      rows.push(text(nameText, GUTTER, y + 18, 12, { weight: 600, fill: "$text", max_width: 170 }));
      if (r.fork) {
        rows.push(text("fork", GUTTER + nameW + 7, y + 18, 9, { weight: 700, fill: BLUE }));
      }
      rows.push(text("★ " + num(r.stars) + " · Fork " + num(r.forks), W - GUTTER, y + 18, 9,
        { align: "right", fill: "$muted" }));

      rows.push(text(issueText, GUTTER, baseY, 9, { fill: "$muted", max_width: 110 }));
      if (delta) {
        const dx = GUTTER + textW(issueText, 9) + 10;
        const dw = textW(delta, 9) + 12;
        rows.push(rect(dx, baseY - 11, dw, 13, 3, withAlpha(GREEN, 0.15)));
        rows.push(text(delta, dx + 6, baseY, 9, { weight: 700, fill: GREEN, max_width: 150 }));
      }
      rows.push(text(rightStr, W - GUTTER, baseY, 9,
        { align: "right", fill: "$muted", max_width: 110 }));
      y += ROW_R;
    });
    if (state.repoPage === state.repoPages - 1 && state.repos.length > state.maxRepos) {
      rows.push(text("还有 " + (state.repos.length - state.maxRepos) + " 个仓库 · ★" + num(totalStars), GUTTER, y + 16,
        T_META, { fill: "$muted", max_width: W - GUTTER * 2 }));
      y += 24;
    }
  }

  // 组内节点用的是画布绝对坐标，clip 只裁剪不偏移，所以整组下移到列表区起点
  const contentH = y + 8;
  nodes.push({
    group: rows.map(function (n) { return shiftY(n, LIST_TOP); }),
    clip: [0, LIST_TOP, W, LIST_VIEW_H],
    scroll: { axis: "y", content: contentH }
  });

  const needScroll = contentH > LIST_VIEW_H + 4;
  // 不在裁剪边缘画分隔线：那条线会正好压在被裁掉的那行文字上，看着像渲染坏了
  let hint = "";
  if (needScroll) hint = "向下滚查看更多";
  else if (state.stale || state.repoStale) hint = "缓存数据";

  // 底部分页：当前栏目的页码与翻页，未读总数始终显示在头部
  const pages = tab === "notif" ? state.notifPages : state.repoPages;
  const page = tab === "notif" ? state.notifPage : state.repoPage;
  if (pages > 1) {
    const prevOn = page > 0;
    const nextOn = page < pages - 1;
    nodes.push(rect(GUTTER, FOOT_Y + 2, 28, 24, 8, prevOn ? "$card" : "$track",
      prevOn ? { hover: { fill: "$track" }, hit: { action: "prev-page" } } : {}));
    nodes.push(text("‹", GUTTER + 14, FOOT_Y + 18, T_BTN, { align: "center", weight: 700, fill: prevOn ? "$text" : "$dim" }));
    nodes.push(text((page + 1) + "/" + pages, 54, FOOT_Y + 18, T_META, { align: "center", fill: "$muted", max_width: 40 }));
    nodes.push(rect(GUTTER + 70, FOOT_Y + 2, 28, 24, 8, nextOn ? "$card" : "$track",
      nextOn ? { hover: { fill: "$track" }, hit: { action: "next-page" } } : {}));
    nodes.push(text("›", GUTTER + 84, FOOT_Y + 18, T_BTN, { align: "center", weight: 700, fill: nextOn ? "$text" : "$dim" }));
  }
  // 底栏只保留左侧的滚动 / 缓存提示与分页。取数时刻看宿主底部「最近取数」，
  // 插件内也不再放「刷新」：点击动作无法命令宿主立即重新抓取，放了只会制造假反馈。
  const hintX = pages > 1 ? GUTTER + 110 : GUTTER;
  if (hint) {
    nodes.push(text(hint, hintX, FOOT_Y + 18, T_META,
      { fill: "$muted", max_width: W - GUTTER - hintX }));
  }
  return { height: CANVAS_H, nodes: nodes };
}

function refresh(input) {
  const state = collect(input);
  const storage = state.storage;

  // ── 新通知 ──
  // 去重键 = 线程 id + 更新时间：同一 Issue/PR 后续有新活动（updated_at 变）也要再提醒一次
  const seen = Array.isArray(storage.seen) ? storage.seen : [];
  const makeKey = function (it) { return it.id + "@" + it.time; };
  // seen 用"未过滤的全量"去重，切换类型开关不会把旧通知误判成新通知；
  // 只有本次成功读取才更新基线，未授权/错误不建基线，避免撤权后旧通知被当新通知
  const ids = state.notifOk ? state.allRaw.map(makeKey) : seen;
  const initialized = !!storage.initialized;
  const newItems = (initialized && state.notifOk)
    ? state.all.filter(function (it) { return seen.indexOf(makeKey(it)) < 0; })
    : [];

  // ── 仓库增量：首次只建快照，不提醒；有快照且本次成功读取才比对 ──
  const snap = storage.repoSnap && typeof storage.repoSnap === "object" ? storage.repoSnap : {};
  const hasSnap = Object.keys(snap).length > 0;
  const deltas = (state.repoOk && hasSnap) ? diffRepos(state.repos, snap) : [];
  const deltaMap = {};
  for (const d of deltas) deltaMap[d.repo.full] = d;
  // 设置里关掉「仓库变化也弹提醒」时，列表里的绿字还留着，只是不弹系统通知
  const notifyRepo = String(state.settings.notify_repo ?? "true") !== "false";

  // 上一轮被新通知挤掉的仓库增量，这一轮补发；通知成功读取才有意义。
  // 这份数组来自磁盘，可能被写坏（null / 缺 full），先过滤，别在 repoNotice 里读到 null.name。
  const pendingRaw = Array.isArray(storage.pendingRepoDeltas)
    ? storage.pendingRepoDeltas.filter(function (d) { return d && typeof d === "object" && d.full; })
    : [];
  const pendingDeltas = pendingRaw.length ? pendingRaw : null;
  const repoVer = String(state.now);
  let notice;
  let pendingOut = notifyRepo ? pendingDeltas : null;
  if (newItems.length) {
    const lead = newItems[0];
    // 通知 ID 也要带「活动版本」：宿主会按 notice.id 去重，
    // 同一线程 updated_at 变化时，只换线程 ID 的 ID 会被宿主吞掉，所以加上更新时间的时间戳
    const leadMs = Date.parse(String(lead.time || ""));
    const leadVer = Number.isFinite(leadMs) ? String(leadMs) : "0";
    const content = buildNoticeContent(newItems, state);
    notice = {
      id: "gh-" + String(lead.id).slice(0, 40) + "-" + leadVer,
      title: content.title,
      body: content.body,
      // 宿主 0.6.75 起 notice 可指定内置图标；star 最贴近 GitHub 的「关注/星标」语义。
      // 内置图标只有 heart/cake/ring/plane/star/gift/flag/calendar/coffee/coin/sun/moon/caps-lock，
      // 暂不支持插件自带 SVG（已另提需求）。
      icon: "star"
    };
    if (notifyRepo && deltas.length) pendingOut = mergeDeltas(pendingOut, serializeDeltas(deltas));
  } else if (notifyRepo && deltas.length) {
    // 本轮又有新增量：把上一轮积压的 pending 一起补发，避免只报本轮而丢掉前面的增量
    notice = repoNotice(mergeDeltas(pendingOut, serializeDeltas(deltas)), repoVer);
    pendingOut = null;
  } else if (notifyRepo && pendingDeltas) {
    notice = repoNotice(pendingDeltas, repoVer);
    pendingOut = null;
  }

  const newSnap = {};
  for (const r of state.reposAll) newSnap[r.full] = { s: r.stars, f: r.forks, i: r.issues };
  const newRepoList = state.repos.map(function (r) {
    return {
      full: r.full, name: r.name, stars: r.stars, forks: r.forks, issues: r.issues,
      pushed: r.pushed, url: r.url, priv: r.priv, fork: r.fork
    };
  });

  // 只有「确认过的凭据问题」算 cred：noToken（没填）/ scope（服务端明确说缺权限或撤权）/ token（401、坏令牌）。
  // 注意 scope? 是「只有状态码、原因不明的 403」推断，network 包含限流 / 429 / 抖动——这两类都不算 cred。
  const isCred = function (k) { return k === "noToken" || k === "scope" || k === "token"; };

  // 缓存写入策略：成功写新、其余一律保留旧，只有「确认过的凭据问题」才清空
  // （明确撤权 / 401 / 坏令牌 / 服务端明确说缺 scope）。限流、裸 403、scope? 推断和网络抖动都不能清：
  // 一次临时限流就把 seen / items / 上次成功时间清掉，下一轮会把几十条旧未读全当新通知重弹。
  let nextInit, nextSeen, nextItems;
  if (state.notifOk) {
    nextInit = true;
    nextSeen = ids.slice(0, 200);
    nextItems = state.all.map(function (it) {
      return { id: it.id, title: it.title, repo: it.repo, reason: it.reason, type: it.type || "", time: it.time, url: it.url };
    });
  } else if (isCred(state.errorKind)) {
    nextInit = false;
    nextSeen = [];
    nextItems = [];
  } else {
    nextInit = !!storage.initialized;
    nextSeen = seen.slice(0, 200);
    nextItems = Array.isArray(storage.items)
      ? storage.items.filter(function (it) { return it && typeof it === "object" && it.id; })
      : [];
  }

  let nextSnap, nextRepoList;
  if (state.repoOk) {
    nextSnap = newSnap;
    nextRepoList = newRepoList;
  } else if (isCred(state.repoErrorKind)) {
    nextSnap = {};
    nextRepoList = [];
  } else {
    // 空正文、未知 status、网络抖动：快照必须留着，否则这一轮的增量静默丢失
    nextSnap = (storage.repoSnap && typeof storage.repoSnap === "object") ? storage.repoSnap : {};
    nextRepoList = Array.isArray(storage.repoList)
      ? storage.repoList.filter(function (r) { return r && typeof r === "object" && r.full; })
      : [];
  }

  // 凭据被清空（撤权 / 无效 / 缺 scope）时连那一侧的取数时刻一起清掉：换了令牌就是换了身份。
  // 注意只清「确认过」的那一侧，另一侧照常保留。
  let nextNotifAt = state.lastNotifAt;
  let nextRepoAt = state.lastRepoAt;
  if (isCred(state.errorKind)) nextNotifAt = 0;
  if (isCred(state.repoErrorKind)) nextRepoAt = 0;
  const nextFetchAt = Math.max(nextNotifAt, nextRepoAt);

  const view = Object.assign({}, state, { deltaOf: function (full) { return deltaMap[full]; } });
  const latest = state.shown[0];
  const totalStars = state.repos.reduce(function (s, r) { return s + r.stars; }, 0);
  // 凭据类错误（401 / 服务端明确 403 / 推断缺 scope）不是「数据源失联」，而是用户在授权里填错了东西。
  // 这类错误必须让插件自己的指引页上场：返回 offline 会被宿主的「数据源失联」卡片整块顶掉。
  const credIssue = ["scope", "scope?", "token"].indexOf(state.errorKind) >= 0
    || ["scope", "scope?", "token"].indexOf(state.repoErrorKind) >= 0;
  const hadData = !!storage.initialized
    || !!(Number(storage.lastNotifAt) || Number(storage.lastRepoAt) || Number(storage.lastFetchAt));
  const bothFail = !!state.error && !!state.repoError;
  // 两路都挂、但以前取到过：也让插件自己说「取数失败」，否则用户只能看到宿主的失联卡片，
  // 连「去哪改令牌 / 要不要等一会」都不知道。从没成功过才交给宿主。
  const showOwn = credIssue || (bothFail && hadData);
  const ok = !!(state.shown.length || state.repos.length || (!state.error && !state.repoError) || showOwn);
  // 没填令牌时用 idle：离线态会让岛仔条显示「数据源不可用」，其实只是还没授权
  const stateName = ok ? "succeeded"
    : ((state.errorKind === "noToken" || state.repoErrorKind === "noToken") ? "idle" : "offline");

  const detailArr = state.kind === "repo" ? state.repos.slice(0, state.maxRepos) : state.shown;
  const detailItem = state.view === "detail" ? detailArr[state.sel] : null;
  const selKey = detailItem
    ? (state.kind === "repo" ? detailItem.full : detailItem.id)
    : storage.selKey;

  // 错误态下没有再拿「暂无未读通知」当摘要，否则岛仔条会说 GPU 一切正常、画布却在喊取数失败
  // 未读被类型筛选全部隐藏时 latest 为空，但 pinned 仍是「GitHub 2」——摘要要说同一件事，
  // 不能一边显示 2 条未读、一边说「暂无未读通知」。
  // 摘要按当前栏说话：这一栏自己报错时摘要就说这个错，别一边错误页一边报「N 个仓库」。
  const sideErrNow = state.tab === "repo" ? state.repoError : state.error;
  let summary;
  if (latest && !sideErrNow) summary = clip(latest.title, 24);
  else if (sideErrNow) summary = clip(sideErrNow, 20);
  else if (state.unread) summary = state.unread + " 条未读（被筛选隐藏）";
  else if (state.repos.length) summary = state.repos.length + " 个仓库 · ★" + totalStars;
  else summary = (state.error || state.repoError) ? clip(state.error || state.repoError, 20) : "暂无未读通知";
  const note = state.error
    ? clip(state.error, 40)
    : (state.repoError ? clip(state.repoError, 40) : undefined);

  // 详情页条目可能跨过列表分页边界，返回时让列表页跟着当前条目走
  const outNotifPage = (state.view === "detail" && state.kind === "notif")
    ? Math.floor(state.sel / PAGE_NOTIF) : state.notifPage;
  const outRepoPage = (state.view === "detail" && state.kind === "repo")
    ? Math.floor(state.sel / PAGE_REPO) : state.repoPage;

  // 刘海只输出常驻文本。曾试过新宿主的 pinned.primary「查看」按钮，但插件无法命令宿主
  // 展开状态页，点击只会得到宿主默认的「操作已完成」反馈，反而误导，故不提供主点击动作；
  // 点刘海的展开/悬停行为交还给宿主默认设置。
  const pinned = state.unread
    ? { text: clip("GitHub " + state.unread, MAX_PIN) }
    : (deltas.length ? { text: clip("GitHub " + deltaShort(deltas[0]), MAX_PIN) } : null);

  return {
    status: {
      state: stateName,
      label: state.unread ? "GitHub " + state.unread : (deltas.length ? "GitHub " + deltaShort(deltas[0]) : "GitHub"),
      summary: summary,
      note: note
    },
    canvas: buildCanvas(view),
    pinned: pinned,
    notice: notice,
    storage: {
      initialized: nextInit,
      seen: nextSeen,
      items: nextItems,
      lastFetchAt: nextFetchAt,
      lastNotifAt: nextNotifAt,
      lastRepoAt: nextRepoAt,
      repoSnap: nextSnap,
      repoList: nextRepoList,
      view: state.view,
      kind: state.kind,
      tab: state.tab,
      selKey: selKey,
      notifPage: outNotifPage,
      repoPage: outRepoPage,
      pendingRepoDeltas: pendingOut,
      mutedRepos: state.mutedRepos,
      lastMuted: state.lastMuted,
      lastMutedAt: state.lastMutedAt,
      v: CACHE_VERSION
    }
  };
}

function action(input) {
  return refresh(input);
}

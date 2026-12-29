// src/renderer/js/chat_utils.js
// 聊天/论坛/通知通用格式化辅助函数
import { escapeHtml } from './general_ui.js';
import { t } from '../i18n.js';
import { getSession } from './tf_api.js';

/** 头像缓存破坏版本号（上传头像后更新） */
const AVATAR_VERSION_KEY = 'TFUR_avatar_version';
let avatarVersion = (() => {
    try {
        return typeof localStorage !== 'undefined' ? (localStorage.getItem(AVATAR_VERSION_KEY) || '') : '';
    } catch {
        return '';
    }
})();

/**
 * 更新头像缓存版本号（同时持久化，确保跨页面刷新头像）
 * @param {string|number} version
 */
export function bumpAvatarVersion(version) {
    avatarVersion = version ? String(version) : String(Date.now());
    try {
        localStorage.setItem(AVATAR_VERSION_KEY, avatarVersion);
    } catch { /* ignore */ }
}

/**
 * 生成头像 URL
 * @param {'user'|'group'|'forum'} type
 * @param {number|string|null|undefined} id
 * @returns {string}
 */
export function avatarUrl(type, id) {
    const base = getSession().apiBase || '';
    if (!base || id === null || id === undefined || id === '') return '';
    const kind = ['user', 'group', 'forum'].includes(type) ? type : 'user';
    const version = avatarVersion ? `?t=${encodeURIComponent(avatarVersion)}` : '';
    return `${base}/avatar/get_avatar/${kind}/${encodeURIComponent(String(id))}${version}`;
}

/**
 * 把时间戳转换为秒（兼容毫秒与字符串）
 * @param {number|string|null|undefined} ts
 * @returns {number|null}
 */
export function toSeconds(ts) {
    if (ts === null || ts === undefined || ts === '') return null;
    const n = Number(ts);
    if (!Number.isFinite(n)) return null;
    return n > 1e12 ? n / 1000 : n;
}

/**
 * 格式化为简短时间：今天显示 HH:mm，否则 MM-DD HH:mm
 * @param {number|string|null} ts
 * @returns {string}
 */
export function formatTime(ts) {
    const sec = toSeconds(ts);
    if (sec === null) return '';
    const d = new Date(sec * 1000);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (d.getFullYear() === now.getFullYear()
        && d.getMonth() === now.getMonth()
        && d.getDate() === now.getDate()) {
        return hm;
    }
    if (d.getFullYear() === now.getFullYear()) {
        return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
    }
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}

/**
 * 格式化为完整日期时间
 * @param {number|string|null} ts
 * @returns {string}
 */
export function formatDateTime(ts) {
    const sec = toSeconds(ts);
    if (sec === null) return '';
    const d = new Date(sec * 1000);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 获取日期分组键（本地时区 YYYY-MM-DD）
 * @param {number|string|null} ts
 * @returns {string}
 */
export function dateKey(ts) {
    const sec = toSeconds(ts);
    if (sec === null) return '';
    const d = new Date(sec * 1000);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 格式化文件大小
 * @param {number|string|null} size
 * @returns {string}
 */
export function formatFileSize(size) {
    const n = Number(size);
    if (!Number.isFinite(n) || n < 0) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/**
 * 取名称首字符作为头像文字
 * @param {string|null|undefined} name
 * @returns {string}
 */
export function initials(name) {
    const text = String(name ?? '').trim();
    if (!text) return '?';
    const cleaned = text.replace(/^@/, '');
    // 英文/数字取前两个字符，中文取首字
    if (/^[\x00-\x7F]+$/.test(cleaned)) {
        return cleaned.slice(0, 2).toUpperCase();
    }
    return cleaned.slice(0, 1);
}

/**
 * 根据 uid 生成稳定色相
 * @param {number|string|null} uid
 * @returns {number}
 */
export function hueForUid(uid) {
    const n = Number(uid);
    if (!Number.isFinite(n)) return 207;
    return (n * 47) % 360;
}

/**
 * 生成头像内部 HTML（文字占位 + 头像图片）
 * @param {string} name
 * @param {Object} [options]
 * @param {number|string} [options.uid] - 用户/群/论坛 ID
 * @param {'user'|'group'|'forum'} [options.type] - 头像类型，默认 user
 * @param {boolean} [options.group] - 兼容旧参数，等价于 type=group
 * @returns {string}
 */
export function avatarInnerHtml(name, options = {}) {
    const type = options.type || (options.group ? 'group' : 'user');
    const id = options.uid ?? options.id;
    const url = avatarUrl(type, id);
    const img = url
        ? `<img class="avatar-img" src="${escapeHtml(url)}" alt="" loading="lazy" data-avatar="1">`
        : '';
    return `<span class="avatar-text">${escapeHtml(initials(name))}</span>${img}`;
}

/**
 * 生成头像 HTML
 * @param {string} name
 * @param {Object} [options]
 * @param {number|string} [options.uid]
 * @param {'user'|'group'|'forum'} [options.type]
 * @param {boolean} [options.group]
 * @param {boolean} [options.small]
 * @param {boolean} [options.muted]
 * @param {boolean} [options.profile] - 是否可点击跳转资料页（仅 user 类型默认开启）
 * @returns {string}
 */
export function avatarHtml(name, options = {}) {
    const classes = ['avatar'];
    const type = options.type || (options.group ? 'group' : 'user');
    if (options.group || type === 'group') classes.push('group');
    if (type === 'forum') classes.push('forum');
    if (options.small) classes.push('small');
    if (options.muted) classes.push('muted');
    const hue = (options.group || type === 'group') ? 258 : hueForUid(options.uid);
    const style = `background:hsl(${hue} 62% 46%);`;
    const id = options.uid ?? options.id;
    let profileAttr = '';
    if (type === 'user' && id !== null && id !== undefined && id !== '' && options.profile !== false) {
        profileAttr = ` data-profile-uid="${escapeHtml(String(id))}"`;
    }
    return `<div class="${classes.join(' ')}" style="${style}"${profileAttr}>${avatarInnerHtml(name, { ...options, type })}</div>`;
}

/**
 * 从 "U123" / "G4U123" / 123 等值解析用户 uid
 * @param {*} value
 * @returns {number|null}
 */
export function parseUid(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (/^\d+$/.test(trimmed)) return Number(trimmed);
        const m = trimmed.match(/(?:^|[^A-Za-z])U(\d+)$/) || trimmed.match(/(\d+)$/);
        if (m) return Number(m[1]);
    }
    return null;
}

/**
 * 从消息的 meta 字段中解析引用 mid（兼容对象与数字）
 * @param {*} meta
 * @returns {number}
 */
export function extractQuoteFromMeta(meta) {
    if (typeof meta === 'number' && Number.isFinite(meta)) return meta;
    if (typeof meta === 'string' && /^-?\d+$/.test(meta)) return Number(meta);
    if (meta && typeof meta === 'object') {
        const q = meta.quote;
        if (typeof q === 'number' && Number.isFinite(q)) return q;
        if (typeof q === 'string' && /^-?\d+$/.test(q)) return Number(q);
    }
    return -1;
}

/**
 * 截断文本
 * @param {string|null|undefined} text
 * @param {number} [max]
 * @returns {string}
 */
export function truncateText(text, max = 240) {
    const s = String(text ?? '');
    if (s.length <= max) return s;
    return `${s.slice(0, max)}…`;
}

/**
 * 渲染消息摘要文案（用于回复/转发预览/置顶列表/通知）
 * @param {Object|null} preview - quote_preview 或 forward_preview 对象
 * @returns {string}
 */
export function renderPreviewText(preview) {
    if (!preview || typeof preview !== 'object') return t('chat.previewUnavailable');
    const deleted = preview.deleted === 1 || preview.deleted === true || Boolean(preview.deleted_at);
    if (deleted) return t('chat.msgRecalled');
    if (preview.content_type === 'file') {
        const name = preview.file_name || preview.file?.file_name || preview.filename
            || preview.content || t('chat.fileFallback');
        return `${t('chat.filePrefix')} ${truncateText(name, 80)}`;
    }
    const content = preview.content ?? '';
    if (!content) return t('chat.previewUnavailable');
    return truncateText(content, 240);
}

/**
 * 渲染消息正文中 @提及高亮（输入已转义 HTML）
 * @param {string} text
 * @returns {string}
 */
export function highlightMentions(text) {
    const escaped = escapeHtml(text ?? '');
    return escaped.replace(/(^|[\s(（])@([^\s@<>]{1,64})/g, '$1<span class="mention">@$2</span>');
}

/**
 * 解析群聊搜索/信息接口返回的数组行
 * [gid, creater, groupname, members, admins, enter_hint, introduction, allow_direct_join, require_review]
 * @param {Array} row
 * @returns {Object|null}
 */
export function parseGroupArrayRow(row) {
    if (!Array.isArray(row) || row.length < 3) return null;
    let memberCount = 0;
    try {
        const members = typeof row[3] === 'string' ? JSON.parse(row[3]) : row[3];
        if (Array.isArray(members)) memberCount = members.length;
    } catch {
        memberCount = 0;
    }
    return {
        gid: Number(row[0]),
        creater: row[1] !== undefined && row[1] !== null ? Number(row[1]) : null,
        groupname: row[2] ?? `Group ${row[0]}`,
        member_count: memberCount,
        enter_hint: row[5] ?? '',
        introduction: row[6] ?? '',
        allow_direct_join: Boolean(row[7]),
        require_review: row[8] === undefined ? true : Boolean(row[8]),
    };
}

/**
 * 生成空的默认群元数据对象
 * @param {number} gid
 * @returns {Object}
 */
export function emptyGroupMeta(gid) {
    return {
        gid,
        members: [],
        settings: {},
        myRole: 0,
        loaded: false,
    };
}

/**
 * 角色字符串转数字
 * @param {string} role
 * @returns {number}
 */
export function roleToNumber(role) {
    if (role === 'owner') return 2;
    if (role === 'admin') return 1;
    return 0;
}

/**
 * 角色数字转展示名称
 * @param {string|number} role
 * @returns {string}
 */
export function roleLabel(role) {
    if (role === 'owner' || role === 2) return t('group.role.owner');
    if (role === 'admin' || role === 1) return t('group.role.admin');
    return t('group.role.member');
}

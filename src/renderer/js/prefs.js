// src/renderer/js/prefs.js
// 本地偏好设置：字体（字号/字体族/预设）与桌面通知开关
import { onLocaleChange } from '../i18n.js';

const FONT_KEY = 'TFUR_font_settings';
const NOTIFY_KEY = 'TFUR_notifications_enabled';
const MESSAGE_CACHE_KEY = 'TFUR_message_cache_enabled';

/** 字体预设 */
export const FONT_PRESETS = [
    { id: 'default', nameKey: 'settings.fontPreset.default', stack: '' },
    {
        id: 'sans',
        nameKey: 'settings.fontPreset.sans',
        stack: "'Segoe UI', 'Microsoft YaHei UI', 'PingFang SC', 'Noto Sans SC', 'Helvetica Neue', Tahoma, sans-serif",
    },
    {
        id: 'serif',
        nameKey: 'settings.fontPreset.serif',
        stack: "Georgia, 'Times New Roman', 'Songti SC', 'SimSun', 'Noto Serif SC', serif",
    },
    {
        id: 'mono',
        nameKey: 'settings.fontPreset.mono',
        stack: "'Cascadia Mono', 'Fira Code', Consolas, 'Courier New', monospace",
    },
    {
        id: 'kai',
        nameKey: 'settings.fontPreset.kai',
        stack: "'LXGWWenKaiMono', 'KaiTi', 'STKaiti', 'Kaiti SC', serif",
    },
    {
        id: 'yahei',
        nameKey: 'settings.fontPreset.yahei',
        stack: "'Microsoft YaHei', 'PingFang SC', 'Noto Sans SC', 'Segoe UI', sans-serif",
    },
];

const DEFAULT_FONT_SETTINGS = {
    preset: 'default',
    custom: '',
    size: 14,
};

const MIN_FONT_SIZE = 12;
const MAX_FONT_SIZE = 24;

function clampSize(size) {
    const n = Number(size);
    if (!Number.isFinite(n)) return DEFAULT_FONT_SETTINGS.size;
    return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(n)));
}

/**
 * 获取字体设置
 * @returns {{preset: string, custom: string, size: number}}
 */
export function getFontSettings() {
    try {
        const raw = localStorage.getItem(FONT_KEY);
        if (!raw) return { ...DEFAULT_FONT_SETTINGS };
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_FONT_SETTINGS };
        const preset = FONT_PRESETS.some((p) => p.id === parsed.preset) ? parsed.preset : 'default';
        return {
            preset,
            custom: typeof parsed.custom === 'string' ? parsed.custom.slice(0, 160) : '',
            size: clampSize(parsed.size),
        };
    } catch {
        return { ...DEFAULT_FONT_SETTINGS };
    }
}

/**
 * 保存部分字体设置并立即应用
 * @param {Partial<{preset: string, custom: string, size: number}>} partial
 * @returns {{preset: string, custom: string, size: number}}
 */
export function setFontSettings(partial = {}) {
    const next = { ...getFontSettings(), ...partial };
    if (!FONT_PRESETS.some((p) => p.id === next.preset)) next.preset = 'default';
    next.custom = String(next.custom ?? '').slice(0, 160);
    next.size = clampSize(next.size);
    try {
        localStorage.setItem(FONT_KEY, JSON.stringify(next));
    } catch (err) {
        console.warn('保存字体设置失败:', err);
    }
    applyFontSettings(next);
    return next;
}

/** 恢复默认字体设置 */
export function resetFontSettings() {
    try {
        localStorage.removeItem(FONT_KEY);
    } catch { /* ignore */ }
    const defaults = { ...DEFAULT_FONT_SETTINGS };
    applyFontSettings(defaults);
    return defaults;
}

/** 根据当前界面语言返回默认字体栈 */
function defaultStackForLocale() {
    const lang = (document.documentElement.lang || navigator.language || 'zh-CN').toLowerCase();
    if (lang.startsWith('zh')) {
        return "'LXGWWenKaiMono', 'KaiTi', serif";
    }
    return "'Segoe UI Light', 'Microsoft YaHei UI Light', 'Helvetica Neue', Tahoma, Geneva, Verdana, sans-serif";
}

/**
 * 计算最终字体族 CSS 值
 * @param {{preset: string, custom: string, size: number}} [settings]
 * @returns {string}
 */
export function getFontStack(settings = getFontSettings()) {
    const preset = FONT_PRESETS.find((p) => p.id === settings.preset) || FONT_PRESETS[0];
    const base = preset.stack || defaultStackForLocale();
    const custom = String(settings.custom || '').trim();
    if (!custom) return base;
    return `${custom}, ${base}`;
}

const PREF_STYLE_ID = 'tfur-preference-style';

function getPreferenceCss() {
    return `
:root { --tfur-font-size: 14px; }
html[lang] body,
html[lang] body [data-i18n],
html[lang] body button,
html[lang] body .tfur-button,
html[lang] body input,
html[lang] body textarea,
html[lang] body select,
html[lang] body .tfur-input,
html[lang] body .md-content,
html[lang] body .avatar,
html[lang] body .ws-status,
html[lang] body .file-card-icon { font-family: var(--tfur-font-family) !important; }

html[lang] body { font-size: var(--tfur-font-size) !important; }
html[lang] body .md-content,
html[lang] body .message-bubble,
html[lang] body .post-detail-content,
html[lang] body .comment-content,
html[lang] body .profile-intro,
html[lang] body .profile-sign,
html[lang] body .room-item-name,
html[lang] body .notify-title,
html[lang] body .notify-content,
html[lang] body .post-card-title,
html[lang] body .forum-item-name,
html[lang] body .member-name,
html[lang] body .tfur-input,
html[lang] body input,
html[lang] body textarea,
html[lang] body select,
html[lang] body .tfur-button,
html[lang] body button,
html[lang] body .about-card p,
html[lang] body .about-card li,
html[lang] body .about-card h3,
html[lang] body .tfur-modal-body,
html[lang] body .settings-info,
html[lang] body .admin-table,
html[lang] body .attachment-chip,
html[lang] body .file-card-name,
html[lang] body .sticker-pack-title,
html[lang] body .sticker-pack-desc,
html[lang] body .group-hint,
html[lang] body .quote-bar { font-size: var(--tfur-font-size) !important; }

html[lang] body .message-meta,
html[lang] body .room-item-time,
html[lang] body .room-item-preview,
html[lang] body .chat-header-sub,
html[lang] body .input-hint,
html[lang] body .message-quote,
html[lang] body .message-forward,
html[lang] body .message-status,
html[lang] body .muted-text,
html[lang] body .form-field > label,
html[lang] body .settings-subtitle,
html[lang] body .profile-sub,
html[lang] body .profile-section-title,
html[lang] body .notify-meta,
html[lang] body .post-card-meta,
html[lang] body .post-detail-meta,
html[lang] body .comment-head,
html[lang] body .member-role,
html[lang] body .status-tag,
html[lang] body .profile-stat-tag,
html[lang] body .ws-status,
html[lang] body .file-card-size,
html[lang] body .attachment-manage-row,
html[lang] body .sticker-pack-meta,
html[lang] body .sticker-item-name,
html[lang] body .post-pin-flag,
html[lang] body .room-pin-flag,
html[lang] body .room-mute-flag,
html[lang] body .tfur-button.small,
html[lang] body .list-section-title,
html[lang] body .panel-section-title,
html[lang] body .forum-item-count { font-size: calc(var(--tfur-font-size) * 0.86) !important; }

html[lang] body .post-detail-title,
html[lang] body .profile-username { font-size: calc(var(--tfur-font-size) * 1.6) !important; }
html[lang] body #current-chat-title,
html[lang] body #forum-view-title,
html[lang] body .view-header,
html[lang] body .settings-header h2 { font-size: calc(var(--tfur-font-size) * 1.25) !important; }
html[lang] body .md-content pre code { font-size: calc(var(--tfur-font-size) * 0.86) !important; }
html[lang] body .md-content code { font-size: 0.92em; }
`;
}

function ensurePreferenceStyle() {
    if (document.getElementById(PREF_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = PREF_STYLE_ID;
    style.textContent = getPreferenceCss();
    document.head.appendChild(style);
}

/**
 * 应用字体设置到 document
 * @param {{preset: string, custom: string, size: number}} [settings]
 */
export function applyFontSettings(settings) {
    if (typeof document === 'undefined' || !document.documentElement) return;
    const current = settings || getFontSettings();
    ensurePreferenceStyle();
    document.documentElement.style.setProperty('--tfur-font-size', `${clampSize(current.size)}px`);
    document.documentElement.style.setProperty('--tfur-font-family', getFontStack(current));
}

/** 是否开启桌面通知 */
export function getNotificationsEnabled() {
    try {
        const raw = localStorage.getItem(NOTIFY_KEY);
        return raw === null ? true : raw === '1';
    } catch {
        return true;
    }
}

/**
 * 设置桌面通知开关
 * @param {boolean} enabled
 */
export function setNotificationsEnabled(enabled) {
    try {
        localStorage.setItem(NOTIFY_KEY, enabled ? '1' : '0');
    } catch (err) {
        console.warn('保存通知设置失败:', err);
    }
}

/** 是否缓存聊天消息 */
export function getMessageCacheEnabled() {
    try {
        return localStorage.getItem(MESSAGE_CACHE_KEY) === '1';
    } catch {
        return false;
    }
}

/**
 * 设置聊天消息缓存开关
 * @param {boolean} enabled
 */
export function setMessageCacheEnabled(enabled) {
    try {
        localStorage.setItem(MESSAGE_CACHE_KEY, enabled ? '1' : '0');
    } catch (err) {
        console.warn('保存消息缓存设置失败:', err);
    }
}

let prefsInitialized = false;

/** 初始化偏好设置（各页面顶部调用） */
export function initPreferences() {
    applyFontSettings();
    if (!prefsInitialized) {
        prefsInitialized = true;
        onLocaleChange(() => {
            applyFontSettings();
        });
    }
}

// src/renderer/js/tf_api.js
// 渲染进程的 TFV5 API / 会话 / WebSocket 封装

/** @type {{authenticated: boolean, apiBase: string, uid: number, tcpPort: number, info: Object|null}|null} */
let cachedSession = null;

/**
 * 从主进程加载当前登录会话
 * @returns {Promise<Object>} 会话信息
 */
export async function loadSession() {
    const res = await window.electronAPI.sessionGet();
    if (!res || !res.success) {
        cachedSession = { authenticated: false, apiBase: '', uid: null, tcpPort: null, info: null };
        return cachedSession;
    }
    cachedSession = res.data;
    return cachedSession;
}

/**
 * 获取已缓存的会话信息
 * @returns {Object}
 */
export function getSession() {
    return cachedSession || { authenticated: false, apiBase: '', uid: null, tcpPort: null, info: null };
}

/**
 * 清除会话
 * @returns {Promise<void>}
 */
export async function clearSession() {
    cachedSession = null;
    try {
        window.dispatchEvent(new CustomEvent('tfur-session-cleared'));
    } catch { /* ignore */ }
    try {
        await window.electronAPI.sessionClear();
    } catch (err) {
        console.warn('清除会话失败:', err);
    }
}

/**
 * 把服务器返回的相对资源路径转为完整 URL
 * @param {string} path
 * @returns {string}
 */
export function absoluteUrl(path) {
    if (!path) return '';
    const base = getSession().apiBase || '';
    if (/^https?:\/\//i.test(path)) return path;
    return `${base}${path.startsWith('/') ? '' : '/'}${path}`;
}

/**
 * 判断服务端布尔返回值是否成功（兼容 "时间戳True" / true）
 * @param {*} value
 * @returns {boolean}
 */
export function isTrueValue(value) {
    if (value === true) return true;
    if (typeof value === 'string') return value.toLowerCase().includes('true');
    if (typeof value === 'number') return value === 1;
    return false;
}

/**
 * 调用 secret 类型 API，失败时抛出 Error
 * @param {string} endpoint - 以 / 开头的路径
 * @param {Object} [body]
 * @returns {Promise<*>}
 */
export async function apiSecret(endpoint, body = {}) {
    const res = await window.electronAPI.apiSecret(endpoint, body);
    if (!res || !res.success) {
        throw new Error(res?.error || 'API_ERROR');
    }
    return res.data;
}

/**
 * 调用 public 类型 GET API，失败时抛出 Error
 * @param {string} endpoint - 以 / 开头的路径
 * @param {Object} [params]
 * @returns {Promise<*>}
 */
export async function apiPublic(endpoint, params = {}) {
    const res = await window.electronAPI.apiPublic(endpoint, params);
    if (!res || !res.success) {
        throw new Error(res?.error || 'API_ERROR');
    }
    return res.data;
}

/**
 * 上传本地文件
 * @param {string} filePath
 * @returns {Promise<Object>} 上传返回对象（含 hash 与 file）
 */
export async function uploadFile(filePath) {
    const res = await window.electronAPI.uploadFile(filePath);
    if (!res || !res.success) {
        throw new Error(res?.error || 'UPLOAD_FAILED');
    }
    return res.data;
}

/**
 * 上传本地贴图文件
 * @param {string} filePath
 * @returns {Promise<Object>} 上传返回对象（含 hash 与 sticker）
 */
export async function uploadStickerFile(filePath) {
    const res = await window.electronAPI.uploadSticker(filePath);
    if (!res || !res.success) {
        throw new Error(res?.error || 'UPLOAD_FAILED');
    }
    return res.data;
}

/**
 * 上传用户头像
 * @param {string} filePath
 * @returns {Promise<*>} 服务端布尔返回值
 */
export async function uploadUserAvatar(filePath) {
    const res = await window.electronAPI.uploadUserAvatar(filePath);
    if (!res || !res.success) {
        throw new Error(res?.error || 'UPLOAD_FAILED');
    }
    return res.data;
}

/**
 * 更新主进程中的会话密码
 * @param {string} newPassword
 * @returns {Promise<boolean>}
 */
export async function updateSessionPassword(newPassword) {
    const res = await window.electronAPI.updateSessionPassword(newPassword);
    return Boolean(res?.success);
}

/**
 * 显示系统桌面通知
 * @param {{title: string, body: string, data?: Object}} payload
 * @returns {Promise<boolean>}
 */
export async function showDesktopNotification(payload) {
    try {
        const res = await window.electronAPI.showNotification(payload);
        return Boolean(res?.success);
    } catch (err) {
        console.warn('显示桌面通知失败:', err);
        return false;
    }
}

/**
 * 在系统浏览器中打开链接
 * @param {string} url
 * @returns {Promise<boolean>}
 */
export async function openExternal(url) {
    const res = await window.electronAPI.openExternal(url);
    return Boolean(res?.success);
}

/**
 * 把错误码/异常映射为可显示的文案 key
 * @param {Error|string} error
 * @returns {string} i18n key
 */
export function errorToMessageKey(error) {
    const code = String(error?.message || error || '');
    const map = {
        NO_SESSION: 'chat.error.noSession',
        TIMEOUT: 'chat.error.timeout',
        NETWORK_ERROR: 'chat.error.network',
        BAD_RESPONSE: 'chat.error.badResponse',
        DECRYPT_FAILED: 'chat.error.decrypt',
        FILE_TOO_LARGE: 'chat.error.fileTooLarge',
        FILE_NOT_FOUND: 'chat.error.fileNotFound',
        NOT_A_FILE: 'chat.error.fileNotFound',
        INVALID_FILE: 'chat.error.fileNotFound',
        FILE_READ_FAILED: 'chat.error.fileReadFailed',
        UPLOAD_FAILED: 'chat.error.uploadFailed',
        WS_NOT_CONNECTED: 'chat.error.wsNotConnected',
        WS_AUTH_FAILED: 'chat.error.wsAuthFailed',
        WS_UNAVAILABLE: 'chat.error.wsNotConnected',
        NO_TCP_PORT: 'chat.error.wsNotConnected',
        INVALID_SERVER: 'chat.error.network',
        INVALID_PUBLIC_KEY: 'chat.error.wsAuthFailed',
        USER_NOT_FOUND: 'contacts.userNotFound',
        REJECTED: 'chat.error.rejected',
        SEND_FAILED: 'chat.error.sendFailed',
    };
    return map[code] || 'chat.error.unknown';
}

/**
 * WS / 消息错误码映射
 * @param {string} code
 * @returns {string} i18n key
 */
export function wsErrorKey(code) {
    const map = {
        not_friends: 'chat.error.notFriends',
        not_group_member: 'chat.error.notGroupMember',
        rate_limited: 'chat.error.rateLimited',
        message_too_long: 'chat.error.messageTooLong',
        invalid_quote: 'chat.error.invalidQuote',
        invalid_target: 'chat.error.invalidTarget',
        invalid_file_hash: 'chat.error.invalidFileHash',
        file_not_owned: 'chat.error.fileNotOwned',
        client_mid_conflict: 'chat.error.clientMidConflict',
        group_not_found: 'chat.error.groupNotFound',
        banned: 'chat.error.banned',
        auth_failed: 'chat.error.authFailed',
        not_found: 'chat.error.notFound',
        forbidden: 'chat.error.forbidden',
        already_recalled: 'chat.error.alreadyRecalled',
        invalid_request: 'chat.error.invalidRequest',
    };
    return map[code] || 'chat.error.unknown';
}

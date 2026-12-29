// src/main/api.js
import axios from 'axios';
import fs from 'fs/promises';
import path from 'path';
import { TFCrypto } from './crypto.js';

/** 当前登录会话（仅保存在主进程内存中，不落盘） */
const state = {
    apiBase: null,
    uid: null,
    password: null,
    token: null,
    refreshToken: null,
    expiresAt: null,
    tcpPort: null,
    info: null,
};

/** 按服务器地址缓存 RSA 公钥 */
const publicKeyCache = new Map();

/** 会话持久化配置（由主进程注入） */
let persistence = null;

/** 串行化磁盘写入，避免并发读写同一文件 */
let persistQueue = Promise.resolve();

/**
 * 尝试把字符串解析为 JSON，失败则原样返回
 * @param {*} data
 * @returns {*}
 */
function parseMaybeJson(data) {
    if (typeof data !== 'string') return data;
    const trimmed = data.trim();
    if (!trimmed) return '';
    try {
        return JSON.parse(trimmed);
    } catch {
        return data;
    }
}

/**
 * 格式化网络错误为可读错误码/信息
 * @param {Error} error
 * @returns {Error}
 */
export function normalizeRequestError(error) {
    if (!error) return new Error('UNKNOWN_ERROR');
    if (error.code === 'ECONNABORTED' || /timeout/i.test(error.message || '')) {
        return new Error('TIMEOUT');
    }
    if (error.code === 'ERR_NETWORK' || /network error/i.test(error.message || '')) {
        return new Error('NETWORK_ERROR');
    }
    return error;
}

/**
 * 获取并缓存服务器 RSA 公钥
 * @param {string} apiBase
 * @param {{ force?: boolean }} [options]
 * @returns {Promise<string>} PEM 公钥
 */
export async function getServerPublicKey(apiBase, options = {}) {
    if (!apiBase) throw new Error('NO_SESSION');
    if (!options.force && publicKeyCache.has(apiBase)) {
        return publicKeyCache.get(apiBase);
    }
    try {
        const res = await axios.get(`${apiBase}/get_rsa_pub`, {
            timeout: 10000,
            responseType: 'text',
            transformResponse: [(data) => data],
        });
        const key = typeof res.data === 'string' ? res.data : String(res.data ?? '');
        if (!key.includes('BEGIN PUBLIC KEY')) {
            throw new Error('INVALID_PUBLIC_KEY');
        }
        publicKeyCache.set(apiBase, key);
        return key;
    } catch (error) {
        throw normalizeRequestError(error);
    }
}

export const ApiService = {
    /**
     * 配置会话持久化（由主进程在 app ready 后调用）
     * @param {Object} options
     * @param {string} options.filePath - 会话文件路径
     * @param {(text: string) => {encrypted: boolean, data: string}} [options.encrypt]
     * @param {(data: string) => string} [options.decrypt]
     */
    configurePersistence({ filePath, encrypt, decrypt } = {}) {
        if (!filePath) {
            persistence = null;
            return;
        }
        persistence = {
            filePath,
            encrypt: typeof encrypt === 'function' ? encrypt : (text) => ({ encrypted: false, data: text }),
            decrypt: typeof decrypt === 'function' ? decrypt : (data) => data,
        };
    },

    /**
     * 把当前会话（仅含 token 的会话）写入磁盘
     * @returns {Promise<void>}
     */
    async saveSession() {
        if (!persistence) return;
        const target = persistence;
        if (!state.token || state.uid === null || !state.apiBase) {
            // 旧版无 token 的会话不落盘，并清除之前保存的 token 会话
            await this.removeSavedSession();
            return;
        }
        const payload = {
            v: 1,
            apiBase: state.apiBase,
            uid: state.uid,
            token: state.token,
            refreshToken: state.refreshToken,
            expiresAt: state.expiresAt,
            tcpPort: state.tcpPort,
            info: state.info,
        };
        const json = JSON.stringify(payload);
        let content;
        try {
            content = JSON.stringify(target.encrypt(json));
        } catch (error) {
            console.warn('[ApiService] 加密登录状态失败:', error.message);
            return;
        }
        persistQueue = persistQueue.then(async () => {
            try {
                await fs.mkdir(path.dirname(target.filePath), { recursive: true });
                await fs.writeFile(target.filePath, content, { encoding: 'utf8', mode: 0o600 });
            } catch (error) {
                console.warn('[ApiService] 保存登录状态失败:', error.message);
            }
        });
        await persistQueue;
    },

    /**
     * 删除已保存的登录状态
     * @returns {Promise<void>}
     */
    removeSavedSession() {
        if (!persistence) return Promise.resolve();
        const target = persistence;
        persistQueue = persistQueue.then(async () => {
            try {
                await fs.unlink(target.filePath);
            } catch (error) {
                if (error.code !== 'ENOENT') {
                    console.warn('[ApiService] 清除登录状态失败:', error.message);
                }
            }
        });
        return persistQueue;
    },

    /**
     * 启动时从磁盘恢复登录状态（不发起网络请求）
     * @returns {Promise<boolean>} 是否成功恢复会话
     */
    async restoreSession() {
        if (!persistence) return false;
        const target = persistence;
        let raw;
        try {
            raw = await fs.readFile(target.filePath, 'utf8');
        } catch {
            return false;
        }
        try {
            const stored = JSON.parse(raw);
            let json;
            if (stored && typeof stored === 'object' && stored.encrypted === true) {
                json = target.decrypt(stored.data);
            } else if (stored && typeof stored === 'object' && typeof stored.data === 'string') {
                json = stored.data;
            } else {
                json = raw;
            }
            const data = typeof json === 'string' ? JSON.parse(json) : json;
            const uidNum = Number(data?.uid);
            const expiresNum = Number(data?.expiresAt);
            const validShape = data && typeof data === 'object'
                && typeof data.apiBase === 'string'
                && /^https?:\/\//i.test(data.apiBase)
                && Number.isFinite(uidNum) && uidNum > 0
                && typeof data.token === 'string' && data.token.length > 0;
            if (!validShape) {
                await this.removeSavedSession();
                return false;
            }
            // token 已过期：直接丢弃保存的会话
            if (Number.isFinite(expiresNum) && expiresNum > 0 && Date.now() / 1000 >= expiresNum) {
                await this.removeSavedSession();
                return false;
            }
            state.apiBase = data.apiBase;
            state.uid = uidNum;
            state.password = null;
            state.token = data.token;
            state.refreshToken = typeof data.refreshToken === 'string' && data.refreshToken ? data.refreshToken : null;
            state.expiresAt = Number.isFinite(expiresNum) && expiresNum > 0 ? expiresNum : null;
            state.tcpPort = data.tcpPort && Number.isFinite(Number(data.tcpPort)) ? Number(data.tcpPort) : null;
            state.info = data.info && typeof data.info === 'object' && !Array.isArray(data.info) ? data.info : null;
            return true;
        } catch (error) {
            console.warn('[ApiService] 恢复登录状态失败:', error.message);
            await this.removeSavedSession();
            return false;
        }
    },

    /**
     * 校验当前会话是否仍然有效（本地过期检查 + 服务端轻量探测）
     * @returns {Promise<{valid: boolean, reason: string}>}
     */
    async verifySession() {
        if (state.uid === null || !state.apiBase || (!state.token && !state.password)) {
            return { valid: false, reason: 'no_session' };
        }
        if (state.expiresAt && Date.now() / 1000 >= state.expiresAt) {
            await this.clearSession();
            return { valid: false, reason: 'expired' };
        }
        const snapshot = state.token || state.password;
        try {
            const data = await this.secretRequest('/notification/unread_count', {});
            // 会话在请求期间被主动清除/切换，不视为被退出
            if ((state.token || state.password) !== snapshot) {
                return { valid: true, reason: 'session_changed' };
            }
            if (typeof data === 'string' && /^\d+(?:\.\d+)?false$/i.test(data.trim())) {
                await this.clearSession();
                return { valid: false, reason: 'invalid' };
            }
            return { valid: true, reason: 'ok' };
        } catch (error) {
            const code = error?.message || '';
            if (code === 'NO_SESSION') return { valid: false, reason: 'no_session' };
            if (code === 'TIMEOUT' || code === 'NETWORK_ERROR') {
                return { valid: true, reason: 'network' };
            }
            return { valid: true, reason: 'unknown' };
        }
    },

    /**
     * 设置登录会话
     * @param {Object} session
     * @param {string} session.apiBase
     * @param {number|string} session.uid
     * @param {string} [session.password] - 旧版服务器使用的明文密码
     * @param {string} [session.token] - 新版服务器登录返回的 JWT token
     * @param {string} [session.refreshToken] - 刷新令牌
     * @param {number} [session.expiresAt] - token 过期时间戳（秒）
     * @param {number|string} [session.tcpPort]
     */
    setSession({ apiBase, uid, password, token, refreshToken, expiresAt, tcpPort }) {
        state.apiBase = apiBase;
        state.uid = Number(uid);
        state.password = password || null;
        state.token = typeof token === 'string' && token ? token : null;
        state.refreshToken = typeof refreshToken === 'string' && refreshToken ? refreshToken : null;
        state.expiresAt = Number.isFinite(Number(expiresAt)) && Number(expiresAt) > 0
            ? Number(expiresAt)
            : null;
        state.tcpPort = tcpPort ? Number(tcpPort) : null;
        state.info = null;
    },

    /**
     * 登录成功后建立会话并尝试拉取服务器信息补全 TCP 端口
     * @param {Object} session
     * @returns {Promise<void>}
     */
    async establishSession(session) {
        this.setSession(session);
        try {
            const info = await this.publicGet('/info');
            if (info && typeof info === 'object' && !Array.isArray(info)) {
                state.info = info;
                if (Number.isFinite(Number(info.port_tcp)) && Number(info.port_tcp) > 0) {
                    state.tcpPort = Number(info.port_tcp);
                }
            }
        } catch (error) {
            console.warn('[ApiService] 获取服务器信息失败:', error.message);
        }
        await this.saveSession();
    },

    /**
     * 获取可暴露给渲染进程的会话信息（不包含密码）
     * @returns {Object}
     */
    getSession() {
        const authenticated = state.uid !== null && !!state.apiBase && (!!state.token || !!state.password);
        return {
            authenticated,
            apiBase: state.apiBase,
            uid: state.uid,
            tcpPort: state.tcpPort,
            info: state.info,
        };
    },

    /**
     * 获取包含密码的完整会话（仅供主进程内部使用）
     * @returns {Object|null}
     */
    getRawSession() {
        if (state.uid === null || !state.apiBase || (!state.token && !state.password)) return null;
        return {
            apiBase: state.apiBase,
            uid: state.uid,
            password: state.password,
            token: state.token,
            refreshToken: state.refreshToken,
            expiresAt: state.expiresAt,
            tcpPort: state.tcpPort,
            info: state.info,
        };
    },

    async clearSession() {
        state.apiBase = null;
        state.uid = null;
        state.password = null;
        state.token = null;
        state.refreshToken = null;
        state.expiresAt = null;
        state.tcpPort = null;
        state.info = null;
        await this.removeSavedSession();
    },

    /**
     * 修改当前会话密码（用户自行修改密码后调用）
     * @param {string} newPassword
     * @returns {boolean}
     */
    updateSessionPassword(newPassword) {
        if (state.uid === null || !state.apiBase) return false;
        if (typeof newPassword !== 'string' || !newPassword) return false;
        state.password = newPassword;
        return true;
    },

    /**
     * 调用 secret 类型 API（RSA + AES 加密）
     * @param {string} endpoint - 以 / 开头的 API 路径
     * @param {Object} [body] - 业务字段（uid/password 由主进程自动附加）
     * @returns {Promise<*>} 解密后的响应数据
     */
    async secretRequest(endpoint, body = {}) {
        if (state.uid === null || !state.apiBase || (!state.token && !state.password)) {
            throw new Error('NO_SESSION');
        }
        if (typeof endpoint !== 'string' || !endpoint.startsWith('/')) {
            throw new Error('INVALID_ENDPOINT');
        }
        const authFields = state.token
            ? { token: state.token }
            : { uid: state.uid, password: state.password };
        const payload = {
            ...(body && typeof body === 'object' && !Array.isArray(body) ? body : {}),
            ...authFields,
        };

        let publicKey = await getServerPublicKey(state.apiBase);
        let encrypted;
        try {
            encrypted = TFCrypto.encryptRequest(payload, publicKey);
        } catch (error) {
            // 缓存的公钥可能已过期，强制刷新一次
            publicKey = await getServerPublicKey(state.apiBase, { force: true });
            encrypted = TFCrypto.encryptRequest(payload, publicKey);
        }

        let res;
        try {
            res = await axios.post(
                `${state.apiBase}${endpoint}`,
                { iv: encrypted.iv, key: encrypted.key, content: encrypted.content },
                { timeout: 30000, headers: { 'Content-Type': 'application/json' } }
            );
        } catch (error) {
            throw normalizeRequestError(error);
        }

        const envelope = parseMaybeJson(res.data);
        if (typeof envelope === 'string') {
            throw new Error('BAD_RESPONSE');
        }
        if (!envelope || typeof envelope !== 'object'
            || typeof envelope.iv !== 'string' || typeof envelope.content !== 'string') {
            throw new Error('BAD_RESPONSE');
        }

        const decrypted = TFCrypto.decryptResponse(envelope.content, encrypted.rawKey, envelope.iv);
        if (decrypted === null || decrypted === undefined) {
            throw new Error('DECRYPT_FAILED');
        }
        return decrypted;
    },

    /**
     * 调用 public 类型 GET API
     * @param {string} endpoint - 以 / 开头的 API 路径
     * @param {Object} [params] - 查询参数
     * @returns {Promise<*>}
     */
    async publicGet(endpoint, params = {}) {
        if (!state.apiBase) throw new Error('NO_SESSION');
        if (typeof endpoint !== 'string' || !endpoint.startsWith('/')) {
            throw new Error('INVALID_ENDPOINT');
        }
        let url = `${state.apiBase}${endpoint}`;
        const search = new URLSearchParams();
        if (params && typeof params === 'object') {
            Object.entries(params).forEach(([key, value]) => {
                if (value !== undefined && value !== null) search.append(key, String(value));
            });
        }
        const query = search.toString();
        if (query) url += `?${query}`;

        try {
            const res = await axios.get(url, { timeout: 15000 });
            return parseMaybeJson(res.data);
        } catch (error) {
            throw normalizeRequestError(error);
        }
    },

    /**
     * 读取本地文件并上传到服务器
     * @param {string} filePath - 本地绝对路径
     * @returns {Promise<Object>} 上传接口返回对象（含 hash 与 file 元数据）
     */
    async uploadFile(filePath) {
        if (typeof filePath !== 'string' || !filePath) throw new Error('INVALID_FILE');
        let stat;
        try {
            stat = await fs.stat(filePath);
        } catch {
            throw new Error('FILE_NOT_FOUND');
        }
        if (!stat.isFile()) throw new Error('NOT_A_FILE');

        const hardCap = 70 * 1024 * 1024;
        const maxFromServer = Number(state.info?.max_file_size);
        if (stat.size > hardCap
            || (Number.isFinite(maxFromServer) && maxFromServer > 0 && stat.size > maxFromServer)) {
            throw new Error('FILE_TOO_LARGE');
        }

        let buffer;
        try {
            buffer = await fs.readFile(filePath);
        } catch {
            throw new Error('FILE_READ_FAILED');
        }

        const result = await this.secretRequest('/file/upload_file', {
            filename: path.basename(filePath),
            file_b64: buffer.toString('base64'),
        });
        if (!result || typeof result !== 'object' || result.success !== true || !result.hash) {
            throw new Error('UPLOAD_FAILED');
        }
        return result;
    },

    /**
     * 读取本地图片并上传为贴图文件
     * @param {string} filePath - 本地绝对路径
     * @returns {Promise<Object>} 上传接口返回对象（含 hash 与 sticker 元数据）
     */
    async uploadSticker(filePath) {
        if (typeof filePath !== 'string' || !filePath) throw new Error('INVALID_FILE');
        let stat;
        try {
            stat = await fs.stat(filePath);
        } catch {
            throw new Error('FILE_NOT_FOUND');
        }
        if (!stat.isFile()) throw new Error('NOT_A_FILE');

        const hardCap = 20 * 1024 * 1024;
        const configured = Number(state.info?.max_sticker_size);
        const maxSize = Number.isFinite(configured) && configured > 0
            ? Math.min(hardCap, configured)
            : hardCap;
        if (stat.size > maxSize) {
            throw new Error('FILE_TOO_LARGE');
        }

        let buffer;
        try {
            buffer = await fs.readFile(filePath);
        } catch {
            throw new Error('FILE_READ_FAILED');
        }

        const result = await this.secretRequest('/sticker/upload', {
            filename: path.basename(filePath),
            file_b64: buffer.toString('base64'),
        });
        if (!result || typeof result !== 'object' || result.success !== true || !result.hash) {
            throw new Error('UPLOAD_FAILED');
        }
        return result;
    },

    /**
     * 读取本地图片并上传为用户头像
     * @param {string} filePath - 本地绝对路径
     * @returns {Promise<*>} 服务端返回值（时间戳 + True/False 字符串）
     */
    async uploadUserAvatar(filePath) {
        if (typeof filePath !== 'string' || !filePath) throw new Error('INVALID_FILE');
        let stat;
        try {
            stat = await fs.stat(filePath);
        } catch {
            throw new Error('FILE_NOT_FOUND');
        }
        if (!stat.isFile()) throw new Error('NOT_A_FILE');

        const hardCap = 10 * 1024 * 1024;
        const configured = Number(state.info?.max_avatar_size);
        const maxSize = Number.isFinite(configured) && configured > 0
            ? Math.min(hardCap, configured)
            : hardCap;
        if (stat.size > maxSize) {
            throw new Error('FILE_TOO_LARGE');
        }

        let buffer;
        try {
            buffer = await fs.readFile(filePath);
        } catch {
            throw new Error('FILE_READ_FAILED');
        }

        return await this.secretRequest('/avatar/upload_user_avatar', {
            pic: buffer.toString('base64'),
        });
    },
};

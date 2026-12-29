// src/main/ws.js
import crypto from 'crypto';
import { getServerPublicKey } from './api.js';

const PING_INTERVAL_MS = 50 * 1000;
const AUTH_TIMEOUT_MS = 10000;
const OPEN_TIMEOUT_MS = 8000;
const MAX_RECONNECT_PER_MINUTE = 5;
const MAX_RECONNECT_DELAY_MS = 30000;

/**
 * 使用会话 AES 密钥加密 WebSocket 数据包
 * @param {Object} payload
 * @param {Buffer} aesKey
 * @returns {string}
 */
function encryptEnvelope(payload, aesKey) {
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-256-cbc', aesKey, iv);
    const encrypted = Buffer.concat([
        cipher.update(JSON.stringify(payload), 'utf8'),
        cipher.final(),
    ]);
    return JSON.stringify({
        iv: iv.toString('base64'),
        content: encrypted.toString('base64'),
    });
}

/**
 * 解密 WebSocket 数据包
 * @param {string} text
 * @param {Buffer} aesKey
 * @returns {Object}
 */
function decryptEnvelope(text, aesKey) {
    const envelope = JSON.parse(text);
    if (!envelope || typeof envelope.iv !== 'string' || typeof envelope.content !== 'string') {
        throw new Error('BAD_ENVELOPE');
    }
    const iv = Buffer.from(envelope.iv, 'base64');
    const content = Buffer.from(envelope.content, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-cbc', aesKey, iv);
    const plain = Buffer.concat([decipher.update(content), decipher.final()]).toString('utf8');
    return JSON.parse(plain);
}

/**
 * 把 WebSocket 消息数据转为字符串
 * @param {*} data
 * @returns {Promise<string>}
 */
async function messageDataToText(data) {
    if (typeof data === 'string') return data;
    if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
    if (ArrayBuffer.isView(data)) {
        return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8');
    }
    if (data && typeof data.text === 'function') return await data.text();
    return String(data ?? '');
}

/**
 * 把服务器地址与 TCP 端口拼成 WebSocket URL
 * @param {Object} session
 * @returns {string}
 */
function buildWsUrl(session) {
    const apiUrl = new URL(session.apiBase);
    const hostname = apiUrl.hostname;
    const port = Number(session.tcpPort || session.info?.port_tcp);
    if (!Number.isFinite(port) || port <= 0) {
        throw new Error('NO_TCP_PORT');
    }
    const host = hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname;
    const scheme = apiUrl.protocol === 'https:' ? 'wss' : 'ws';
    return `${scheme}://${host}:${port}`;
}

/**
 * 比较两个会话是否指向同一服务器与账号
 * @param {Object|null} a
 * @param {Object|null} b
 * @returns {boolean}
 */
function isSameSession(a, b) {
    if (!a || !b) return false;
    return a.apiBase === b.apiBase
        && Number(a.uid) === Number(b.uid)
        && Number(a.tcpPort || 0) === Number(b.tcpPort || 0);
}

/**
 * TFV5 WebSocket 实时连接（单例使用）
 * 负责 RSA+AES 握手、AUTH.LOGIN、PING/PONG、断线重连与事件转发
 */
export class ChatSocket {
    /**
     * @param {Object} handlers
     * @param {(state: string) => void} [handlers.onState]
     * @param {(packet: Object) => void} [handlers.onPacket]
     */
    constructor({ onState, onPacket } = {}) {
        this.onState = typeof onState === 'function' ? onState : () => {};
        this.onPacket = typeof onPacket === 'function' ? onPacket : () => {};

        /** @type {WebSocket|null} */
        this.ws = null;
        /** @type {Buffer|null} */
        this.aesKey = null;
        /** @type {'disconnected'|'connecting'|'authenticating'|'connected'} */
        this.state = 'disconnected';
        /** @type {Object|null} */
        this.session = null;
        this.manualClose = false;
        this.generation = 0;
        this.pingTimer = null;
        this.reconnectTimer = null;
        this.reconnectAttempts = 0;
        this.reconnectWindowStart = 0;
        this.authWaiter = null;
        this.connectingPromise = null;
    }

    /**
     * 当前连接状态
     * @returns {string}
     */
    getState() {
        return this.state;
    }

    /**
     * 建立连接并完成认证
     * @param {Object} session - 含 apiBase/uid/password/tcpPort
     * @returns {Promise<string>} 连接状态
     */
    async connect(session) {
        const hasCredential = !!session && (!!session.token || !!session.password);
        if (!session || !session.apiBase || session.uid === undefined || session.uid === null || !hasCredential) {
            throw new Error('NO_SESSION');
        }
        const snapshot = {
            apiBase: session.apiBase,
            uid: Number(session.uid),
            password: session.password || null,
            token: session.token || null,
            tcpPort: session.tcpPort ?? session.info?.port_tcp ?? null,
            info: session.info ?? null,
        };

        if (this.state === 'connected' && isSameSession(this.session, snapshot)) {
            return this.state;
        }
        if (this.connectingPromise && isSameSession(this.session, snapshot)) {
            return this.connectingPromise;
        }

        // 切换会话/重连前清理旧连接
        this.manualClose = false;
        this._clearReconnectTimer();
        const gen = ++this.generation;
        this._closeSocketOnly();
        this.session = snapshot;

        const promise = this._connectOnce(gen)
            .then(() => {
                if (gen === this.generation) return this.state;
                return this.state;
            })
            .catch((error) => {
                if (gen === this.generation) {
                    this._rejectAuthWaiter(error);
                    this._closeSocketOnly();
                    this._setState('disconnected');
                    // 认证失败说明登录状态已失效，不再无限重连
                    if (!this.manualClose && error.message !== 'WS_AUTH_FAILED') {
                        this._scheduleReconnect();
                    }
                }
                throw error;
            })
            .finally(() => {
                if (this.connectingPromise === promise) this.connectingPromise = null;
            });

        this.connectingPromise = promise;
        return promise;
    }

    /**
     * 执行一次完整握手
     * @param {number} gen
     * @returns {Promise<void>}
     */
    async _connectOnce(gen) {
        const WebSocketImpl = globalThis.WebSocket;
        if (typeof WebSocketImpl !== 'function') {
            throw new Error('WS_UNAVAILABLE');
        }
        if (gen !== this.generation) throw new Error('WS_STALE');

        this._setState('connecting');
        const url = buildWsUrl(this.session);

        const ws = new WebSocketImpl(url);
        this.ws = ws;
        const isCurrent = () => gen === this.generation && this.ws === ws;

        await new Promise((resolve, reject) => {
            let settled = false;
            const finish = (fn, arg) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(arg);
            };
            const timer = setTimeout(() => finish(reject, new Error('WS_OPEN_TIMEOUT')), OPEN_TIMEOUT_MS);
            ws.addEventListener('open', () => finish(resolve), { once: true });
            ws.addEventListener('error', () => finish(reject, new Error('WS_CONNECT_FAILED')), { once: true });
            ws.addEventListener('close', () => finish(reject, new Error('WS_CONNECT_FAILED')), { once: true });
        });

        if (!isCurrent()) throw new Error('WS_STALE');

        ws.addEventListener('message', (event) => {
            if (!isCurrent()) return;
            this._handleMessage(event.data, gen).catch((error) => {
                console.warn('[WS] 消息处理失败:', error?.message || error);
            });
        });
        ws.addEventListener('close', () => {
            if (!isCurrent()) return;
            this._handleClose(gen);
        });
        ws.addEventListener('error', () => {
            // close 事件会跟随触发，重连逻辑统一在 close 中处理
        });

        this._setState('authenticating');

        // 1. 获取公钥并发送 AES 密钥更新包（明文 JSON）
        const publicKey = await getServerPublicKey(this.session.apiBase);
        if (!isCurrent()) throw new Error('WS_STALE');

        const aesKey = crypto.randomBytes(32);
        let encryptedAesKey;
        try {
            encryptedAesKey = crypto.publicEncrypt(
                {
                    key: publicKey,
                    padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
                    oaepHash: 'sha256',
                },
                aesKey
            );
        } catch {
            throw new Error('WS_KEY_ENCRYPT_FAILED');
        }
        this.aesKey = aesKey;
        ws.send(JSON.stringify({
            type: 'REQ.UPDATE_AES_KEY',
            aes_key: encryptedAesKey.toString('base64'),
        }));

        // 2. 发送加密的 AUTH.LOGIN
        const authPromise = new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this._rejectAuthWaiter(new Error('WS_AUTH_TIMEOUT'));
            }, AUTH_TIMEOUT_MS);
            this.authWaiter = { resolve, reject, timer, gen };
        });

        const authPacket = this.session.token
            ? { type: 'AUTH.LOGIN', uid: Number(this.session.uid), token: this.session.token }
            : { type: 'AUTH.LOGIN', uid: Number(this.session.uid), password: this.session.password };
        ws.send(encryptEnvelope(authPacket, aesKey));

        await authPromise;
        if (!isCurrent()) throw new Error('WS_STALE');

        this._setState('connected');
        this.reconnectAttempts = 0;
        this.reconnectWindowStart = 0;
        this._startPing(gen);
    }

    /**
     * 处理服务器推送的数据包
     * @param {*} rawData
     * @param {number} gen
     */
    async _handleMessage(rawData, gen) {
        if (gen !== this.generation) return;
        const text = await messageDataToText(rawData);
        if (gen !== this.generation) return;

        let packet = null;
        try {
            packet = decryptEnvelope(text, this.aesKey);
        } catch {
            try {
                packet = JSON.parse(text);
            } catch {
                return;
            }
        }
        if (!packet || typeof packet !== 'object') return;

        if (packet.type === 'AUTH.LOGIN_SUCCEEDED') {
            this._resolveAuthWaiter();
            return;
        }
        if (packet.type === 'AUTH.FAILED') {
            this._rejectAuthWaiter(new Error('WS_AUTH_FAILED'));
            return;
        }
        if (packet.type === 'PONG') return;

        if (this.state !== 'connected') {
            return;
        }
        this.onPacket(packet);
    }

    /**
     * 连接关闭处理
     * @param {number} gen
     */
    _handleClose(gen) {
        if (gen !== this.generation) return;
        const wasConnected = this.state === 'connected';
        this._rejectAuthWaiter(new Error('WS_CLOSED'));
        this._closeSocketOnly();
        this._setState('disconnected');
        if (wasConnected && !this.manualClose) {
            this._scheduleReconnect();
        }
    }

    _resolveAuthWaiter() {
        const waiter = this.authWaiter;
        if (!waiter) return;
        this.authWaiter = null;
        clearTimeout(waiter.timer);
        waiter.resolve();
    }

    _rejectAuthWaiter(error) {
        const waiter = this.authWaiter;
        if (!waiter) return;
        this.authWaiter = null;
        clearTimeout(waiter.timer);
        waiter.reject(error);
    }

    _startPing(gen) {
        this._stopPing();
        this.pingTimer = setInterval(() => {
            if (gen !== this.generation || this.state !== 'connected') return;
            try {
                this.send({ type: 'PING' });
            } catch {
                // 忽略心跳发送失败，断线由 close 事件处理
            }
        }, PING_INTERVAL_MS);
        if (typeof this.pingTimer.unref === 'function') this.pingTimer.unref();
    }

    _stopPing() {
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
    }

    _clearReconnectTimer() {
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
    }

    _closeSocketOnly() {
        this._stopPing();
        const ws = this.ws;
        this.ws = null;
        this.aesKey = null;
        if (ws) {
            try { ws.close(); } catch { /* ignore */ }
        }
    }

    _setState(state) {
        if (this.state === state) return;
        this.state = state;
        try { this.onState(state); } catch (error) { console.error('[WS] onState 回调异常:', error); }
    }

    _scheduleReconnect() {
        if (this.manualClose || !this.session || this.reconnectTimer) return;
        const now = Date.now();
        if (!this.reconnectWindowStart || now - this.reconnectWindowStart > 60000) {
            this.reconnectWindowStart = now;
            this.reconnectAttempts = 0;
        }
        this.reconnectAttempts += 1;

        let delay;
        if (this.reconnectAttempts > MAX_RECONNECT_PER_MINUTE) {
            delay = MAX_RECONNECT_DELAY_MS;
            this.reconnectAttempts = 0;
            this.reconnectWindowStart = Date.now();
        } else {
            const backoff = 500 * (2 ** (this.reconnectAttempts - 1));
            const jitter = Math.floor(Math.random() * 200) - 100;
            delay = Math.max(100, Math.min(MAX_RECONNECT_DELAY_MS, backoff + jitter));
        }

        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            if (this.manualClose || !this.session) return;
            const session = this.session;
            this.connect(session).catch(() => {
                // connect 内部已负责继续重连
            });
        }, delay);
        if (typeof this.reconnectTimer.unref === 'function') this.reconnectTimer.unref();
    }

    /**
     * 发送加密数据包
     * @param {Object} payload
     */
    send(payload) {
        if (this.state !== 'connected' || !this.ws) {
            throw new Error('WS_NOT_CONNECTED');
        }
        if (!this.aesKey) {
            throw new Error('WS_NOT_READY');
        }
        let data;
        try {
            data = encryptEnvelope(payload, this.aesKey);
        } catch (error) {
            throw new Error(`WS_ENCRYPT_FAILED:${error.message}`);
        }
        try {
            this.ws.send(data);
        } catch (error) {
            throw new Error(`WS_SEND_FAILED:${error.message}`);
        }
    }

    /** 主动断开并停止重连 */
    disconnect() {
        this.manualClose = true;
        this.generation += 1;
        this._clearReconnectTimer();
        this._rejectAuthWaiter(new Error('WS_CLOSED'));
        this._closeSocketOnly();
        this._setState('disconnected');
        this.session = null;
        this.connectingPromise = null;
    }
}

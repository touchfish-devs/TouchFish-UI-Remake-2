import { app, BrowserWindow, ipcMain, dialog, Menu, shell, Notification, session, safeStorage, clipboard } from 'electron';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import { TFCrypto } from './crypto.js';
import { AuthService } from './auth.js'
import { ApiService } from './api.js';
import { ChatSocket } from './ws.js';
import axios from 'axios';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

/** 主浏览器窗口 */
let mainWind = null;

/** 当前显示的桌面通知（防止被回收） */
const activeNotifications = new Set();

/** 渲染进程同步过来的右键菜单文案（随应用语言变化） */
let contextMenuLabels = null;

/** TFV5 WebSocket 实时连接 */
const chatSocket = new ChatSocket({
    onState: (state) => {
        if (mainWind && !mainWind.isDestroyed()) {
            mainWind.webContents.send('tf-ws-state', state);
        }
    },
    onPacket: (packet) => {
        if (mainWind && !mainWind.isDestroyed()) {
            mainWind.webContents.send('tf-ws-event', packet);
        }
    },
});

/**
 * 判断服务端是否返回成功（兼容时间戳 + True/False 字符串）
 * @param {*} value
 * @returns {boolean}
 */
function isTrueValue(value) {
    if (typeof value !== 'string') return false;
    return /^\d+(?:\.\d+)?true$/i.test(value.trim());
}

/**
 * 判断登录响应是否为新版服务器的 token 对象
 * @param {*} value
 * @returns {boolean}
 */
function isTokenLoginResponse(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value)
        && typeof value.token === 'string' && value.token.length > 0;
}

/**
 * 按系统语言构建菜单模板
 * @returns {Electron.MenuItemConstructorOptions[]}
 */
function buildMenuTemplate() {
    const isZh = (app.getLocale() || '').toLowerCase().startsWith('zh');
    const L = isZh ? {
        program: '程序', minimize: '最小化', quit: '退出',
        edit: '编辑', undo: '撤销', redo: '重做',
        cut: '剪切', copy: '复制', paste: '粘贴', selectAll: '全选',
        view: '视图', fullscreen: '全屏', devTools: '开发者工具',
    } : {
        program: 'Program', minimize: 'Minimize', quit: 'Quit',
        edit: 'Edit', undo: 'Undo', redo: 'Redo',
        cut: 'Cut', copy: 'Copy', paste: 'Paste', selectAll: 'Select All',
        view: 'View', fullscreen: 'Toggle Full Screen', devTools: 'Developer Tools',
    };

    return [
        {
            label: L.program,
            submenu: [
                { role: 'minimize', label: L.minimize },
                { role: 'quit', label: L.quit }
            ]
        },
        {
            label: L.edit,
            submenu: [
                { role: 'undo', label: L.undo },
                { role: 'redo', label: L.redo },
                { type: 'separator' },
                { role: 'cut', label: L.cut },
                { role: 'copy', label: L.copy },
                { role: 'paste', label: L.paste },
                { role: 'selectAll', label: L.selectAll }
            ]
        },
        {
            label: L.view,
            submenu: [
                { role: 'togglefullscreen', label: L.fullscreen },
                { role: 'toggleDevTools', label: L.devTools }
            ]
        }
    ];
}

/**
 * 初始化 User-Agent：统一以 tfur2/<版本号> 开头
 * 同时作用于 axios（主进程 API 请求）与 Electron 会话（渲染进程 fetch 等）
 */
function initUserAgent() {
    const prefix = `tfur2/${app.getVersion()}`;

    const axiosUA = axios.defaults.headers.common['User-Agent'];
    if (typeof axiosUA === 'string' && axiosUA && !axiosUA.startsWith(prefix)) {
        axios.defaults.headers.common['User-Agent'] = `${prefix} ${axiosUA}`;
    } else if (!axiosUA) {
        axios.defaults.headers.common['User-Agent'] = `${prefix} axios/${axios.VERSION}`;
    }

    try {
        const ses = session.defaultSession;
        const currentUA = ses.getUserAgent();
        if (currentUA && !currentUA.startsWith(prefix)) {
            ses.setUserAgent(`${prefix} ${currentUA}`);
        }
    } catch (error) {
        console.warn('[UA] 设置会话 User-Agent 失败:', error.message);
    }
}

/**
 * 配置登录会话持久化（优先使用系统安全存储加密 token）
 */
function configureSessionPersistence() {
    const filePath = path.join(app.getPath('userData'), 'tfur_session.json');
    const canEncrypt = (() => {
        try {
            return safeStorage.isEncryptionAvailable();
        } catch {
            return false;
        }
    })();

    ApiService.configurePersistence({
        filePath,
        encrypt: (text) => {
            if (!canEncrypt) return { encrypted: false, data: text };
            try {
                return { encrypted: true, data: safeStorage.encryptString(text).toString('base64') };
            } catch (error) {
                console.warn('[Session] 加密登录状态失败，使用明文保存:', error.message);
                return { encrypted: false, data: text };
            }
        },
        decrypt: (data) => {
            if (canEncrypt) {
                try {
                    return safeStorage.decryptString(Buffer.from(String(data), 'base64'));
                } catch (error) {
                    console.warn('[Session] 解密登录状态失败，按明文尝试:', error.message);
                }
            }
            return String(data);
        },
    });
}

/**
 * 获取全局右键菜单文案（优先使用渲染进程同步的国际化文案）
 * @returns {{cut: string, copy: string, paste: string, selectAll: string}}
 */
function getContextMenuLabels() {
    const isZh = (app.getLocale() || '').toLowerCase().startsWith('zh');
    const fallback = isZh
        ? { cut: '剪切', copy: '复制', paste: '粘贴', selectAll: '全选' }
        : { cut: 'Cut', copy: 'Copy', paste: 'Paste', selectAll: 'Select All' };
    const custom = contextMenuLabels || {};
    return {
        cut: custom.cut || fallback.cut,
        copy: custom.copy || fallback.copy,
        paste: custom.paste || fallback.paste,
        selectAll: custom.selectAll || fallback.selectAll,
    };
}

/**
 * 为 webContents 绑定全局右键菜单（复制/全选，可编辑区域额外提供剪切/粘贴）
 * @param {Electron.WebContents} webContents
 */
function attachContextMenu(webContents) {
    webContents.on('context-menu', (event, params) => {
        const labels = getContextMenuLabels();
        const flags = params.editFlags || {};
        const template = [];
        if (params.isEditable) {
            template.push(
                { role: 'cut', label: labels.cut, enabled: Boolean(flags.canCut) },
                { role: 'copy', label: labels.copy, enabled: Boolean(flags.canCopy) },
                { role: 'paste', label: labels.paste, enabled: Boolean(flags.canPaste) },
                { type: 'separator' },
                { role: 'selectAll', label: labels.selectAll, enabled: flags.canSelectAll !== false }
            );
        } else {
            template.push(
                { role: 'copy', label: labels.copy, enabled: Boolean(flags.canCopy) || Boolean(params.selectionText) },
                { type: 'separator' },
                { role: 'selectAll', label: labels.selectAll, enabled: flags.canSelectAll !== false }
            );
        }
        const win = BrowserWindow.fromWebContents(webContents) || mainWind;
        if (!win || win.isDestroyed()) return;
        Menu.buildFromTemplate(template).popup({ window: win });
    });
}

function createWindow() {
    const iconPath = path.join(__dirname, "../renderer/assets/images/TouchFishUR.ico");

    mainWind = new BrowserWindow({
        width: 1200,
        height: 800,
        autoHideMenuBar: false,
        webPreferences: {
            preload: path.join(__dirname, '../preload/preload.js'),
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true
        },
        title: "TouchFish UI Remake 2",
        icon: iconPath,
    });

    mainWind.webContents.on('before-input-event', (event, input) => {
        if (input.key === 'F5' || (input.shift && input.key === 'F5')) {
            event.preventDefault();
        }

        if ((input.control || input.meta) && input.key.toLowerCase() === 'r') {
            event.preventDefault();
        }

        if (input.key === 'F12') {
            // 是这样的，你还可以用 Ctrl+Shift+I 打开开发者工具
            event.preventDefault();
        }
    });

    attachContextMenu(mainWind.webContents);
    mainWind.loadFile(path.join(__dirname, '../renderer/index.html'));

    mainWind.on('closed', () => {
        chatSocket.disconnect();
        mainWind = null;
    });

    return mainWind;
}

app.whenReady().then(async () => {
    if (process.platform === 'win32') {
        app.setAppUserModelId('cn.piaoztsdy.touchfish_ui_remake-2');
    }
    initUserAgent();
    configureSessionPersistence();
    try {
        await ApiService.restoreSession();
    } catch (error) {
        console.warn('[Session] 恢复登录状态失败:', error.message);
    }
    createWindow();

    const menu = Menu.buildFromTemplate(buildMenuTemplate());
    Menu.setApplicationMenu(menu);

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});

/*
==================================================
ipcMain 函数
==================================================
*/

/** 接收渲染进程同步的右键菜单文案 */
ipcMain.on('context-menu-labels', (event, labels) => {
    if (!labels || typeof labels !== 'object') return;
    contextMenuLabels = {
        cut: String(labels.cut || ''),
        copy: String(labels.copy || ''),
        paste: String(labels.paste || ''),
        selectAll: String(labels.selectAll || ''),
    };
});

/** 写入系统剪贴板 */
ipcMain.handle('clipboard-write', async (event, text) => {
    try {
        clipboard.writeText(String(text ?? ''));
        return { success: true };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('auth-request', async (event, payload) => {
    const { type, apiBase, username, password, email, hash, captcha_stamp, captcha_code, uid, activateCode, tcpPort } = payload;

    try {
        let result;
        if (type === 'login') {
            result = await AuthService.login(apiBase, hash, username, password);
            if (isTokenLoginResponse(result) || isTrueValue(result)) {
                const useToken = isTokenLoginResponse(result);
                await ApiService.establishSession({
                    apiBase,
                    uid: Number(username),
                    password,
                    token: useToken ? result.token : null,
                    refreshToken: useToken ? result.refresh_token : null,
                    expiresAt: useToken ? result.expires_at : null,
                    tcpPort,
                });
            }
        } else if (type === 'register') {
            result = await AuthService.register(apiBase, hash, { username, password, email, captcha_stamp, captcha_code });
        } else if (type === 'getInfo') {
            result = await AuthService.getServerInfo(apiBase);
        } else if (type === 'getUID') {
            result = await AuthService.getUserInfoByUsername(apiBase, username);
        } else if (type === 'getCaptcha') {
            result = await AuthService.getCaptcha(apiBase);
        } else if (type === 'activate') {
            result = await AuthService.activateAccount(apiBase, hash, uid, activateCode);
        }
        return { success: true, data: result };
    } catch (error) {
        console.error("Auth Error:", error);
        return { success: false, error: error.message };
    }
});

ipcMain.handle('crypto-service', async (event, payload) => {
    const { type, data } = payload;

    try {
        let result;
        if (type === 'encrypt') {
            const { rsaPublicKey } = data;
            result = TFCrypto.encryptRequest(data, rsaPublicKey);
        } else if (type === 'decrypt') {
            const { rsaPrivateKey } = data;
            result = TFCrypto.decryptResponse(data, rsaPrivateKey);
        }
        return { success: true, data: result };
    } catch (error) {
        console.error("Crypto Error:", error);
        return { success: false, error: error.message };
    }
});

ipcMain.handle('select-file', async () => {
    const parentWindow = BrowserWindow.getFocusedWindow() || mainWind;

    const result = await dialog.showOpenDialog(parentWindow, {
        properties: ['openFile']
    });
    if (result.canceled || result.filePaths.length === 0) {
        return null;
    }

    return result.filePaths[0];
});

ipcMain.handle('get-app-ver', async (event) => {
    return app.getVersion();
})

ipcMain.handle('verify-public-key', async (event, payload) => {
    const { pemKey, expectedHash } = payload;
    try {
        const isValid = TFCrypto.verifyPublicKey(pemKey, expectedHash);
        return { success: true, isValid };
    } catch (error) {
        console.error("Verify Public Key Error:", error);
        return { success: false, error: error.message };
    }
});

/*
==================================================
TFV5 会话 / API / WebSocket IPC
==================================================
*/

/** 获取当前会话信息（不含密码） */
ipcMain.handle('session-get', async () => {
    try {
        return { success: true, data: ApiService.getSession() };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

/** 清除当前会话 */
ipcMain.handle('session-clear', async () => {
    try {
        chatSocket.disconnect();
        await ApiService.clearSession();
        return { success: true };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

/** 清除 Electron 网页缓存（不影响登录状态与本地设置） */
ipcMain.handle('clear-cache', async () => {
    try {
        const ses = session.defaultSession;
        await ses.clearCache();
        await ses.clearStorageData({ storages: ['cachestorage', 'shadercache'] });
        return { success: true };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

/** 校验当前登录状态（本地过期检查 + 服务端探测） */
ipcMain.handle('session-verify', async () => {
    try {
        const result = await ApiService.verifySession();
        if (!result.valid) chatSocket.disconnect();
        return { success: true, valid: result.valid, reason: result.reason };
    } catch (error) {
        console.error('Session Verify Error:', error.message);
        return { success: false, valid: true, reason: 'error', error: error.message };
    }
});

/** 调用 TFV5 secret 类型 API */
ipcMain.handle('api-secret', async (event, payload) => {
    const { endpoint, body } = payload || {};
    try {
        const data = await ApiService.secretRequest(endpoint, body || {});
        return { success: true, data };
    } catch (error) {
        console.error(`API Secret Error (${endpoint}):`, error.message);
        return { success: false, error: error.message };
    }
});

/** 调用 TFV5 public 类型 GET API */
ipcMain.handle('api-public', async (event, payload) => {
    const { endpoint, params } = payload || {};
    try {
        const data = await ApiService.publicGet(endpoint, params || {});
        return { success: true, data };
    } catch (error) {
        console.error(`API Public Error (${endpoint}):`, error.message);
        return { success: false, error: error.message };
    }
});

/** 读取本地文件并上传到服务器文件存储 */
ipcMain.handle('upload-file', async (event, filePath) => {
    try {
        const data = await ApiService.uploadFile(filePath);
        return { success: true, data };
    } catch (error) {
        console.error('Upload File Error:', error.message);
        return { success: false, error: error.message };
    }
});

/** 读取本地贴图文件并上传到服务器贴图存储 */
ipcMain.handle('upload-sticker', async (event, filePath) => {
    try {
        const data = await ApiService.uploadSticker(filePath);
        return { success: true, data };
    } catch (error) {
        console.error('Upload Sticker Error:', error.message);
        return { success: false, error: error.message };
    }
});

/** 读取本地图片并上传为用户头像 */
ipcMain.handle('upload-user-avatar', async (event, filePath) => {
    try {
        const data = await ApiService.uploadUserAvatar(filePath);
        return { success: true, data };
    } catch (error) {
        console.error('Upload User Avatar Error:', error.message);
        return { success: false, error: error.message };
    }
});

/** 更新主进程内存中的会话密码 */
ipcMain.handle('session-update-password', async (event, newPassword) => {
    try {
        const ok = ApiService.updateSessionPassword(newPassword);
        return { success: ok };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

/** 显示系统桌面通知 */
ipcMain.handle('show-notification', async (event, payload) => {
    try {
        if (!Notification.isSupported()) {
            return { success: false, error: 'NOT_SUPPORTED' };
        }
        const title = String(payload?.title ?? '').slice(0, 200);
        const body = String(payload?.body ?? '').slice(0, 1000);
        const data = payload?.data && typeof payload.data === 'object' ? payload.data : null;
        if (!title && !body) return { success: false, error: 'EMPTY_NOTIFICATION' };

        const notification = new Notification({ title, body });
        activeNotifications.add(notification);
        const cleanup = () => activeNotifications.delete(notification);
        notification.on('click', () => {
            cleanup();
            if (mainWind && !mainWind.isDestroyed()) {
                if (mainWind.isMinimized()) mainWind.restore();
                mainWind.show();
                mainWind.focus();
                mainWind.webContents.send('tf-notification-click', data || {});
            }
        });
        notification.on('close', cleanup);
        notification.on('failed', cleanup);
        notification.show();
        return { success: true };
    } catch (error) {
        console.error('Show Notification Error:', error.message);
        return { success: false, error: error.message };
    }
});

/** 在系统浏览器中打开外部链接（仅允许 http/https） */
ipcMain.handle('open-external', async (event, url) => {
    try {
        const parsed = new URL(String(url));
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error('UNSUPPORTED_PROTOCOL');
        }
        await shell.openExternal(parsed.toString());
        return { success: true };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

/** 建立 WebSocket 实时连接 */
ipcMain.handle('ws-connect', async () => {
    try {
        const session = ApiService.getRawSession();
        if (!session) throw new Error('NO_SESSION');
        const state = await chatSocket.connect(session);
        return { success: true, state };
    } catch (error) {
        if (error.message === 'WS_AUTH_FAILED') {
            // WebSocket 认证失败说明登录凭据已失效，清理会话并通知页面
            chatSocket.disconnect();
            await ApiService.clearSession();
            if (mainWind && !mainWind.isDestroyed()) {
                mainWind.webContents.send('tf-session-expired');
            }
        }
        return { success: false, error: error.message, state: chatSocket.getState() };
    }
});

/** 主动断开 WebSocket */
ipcMain.handle('ws-disconnect', async () => {
    try {
        chatSocket.disconnect();
        return { success: true };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

/** 通过 WebSocket 发送加密数据包 */
ipcMain.handle('ws-send', async (event, payload) => {
    try {
        chatSocket.send(payload);
        return { success: true };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

/** 查询 WebSocket 当前状态 */
ipcMain.handle('ws-status', async () => {
    return { success: true, state: chatSocket.getState() };
});

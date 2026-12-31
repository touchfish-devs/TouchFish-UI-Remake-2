const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
    /**
     * 发送鉴权相关请求（登录/注册/激活）
     * @param {Object} payload - 鉴权请求参数
     * @param {'login'|'register'|'activate'} payload.type - 操作类型
     * @param {string} payload.apiBase - API 基础地址
     * @param {string} [payload.username] - 用户名
     * @param {string} [payload.password] - 密码哈希
     * @param {string} [payload.email] - 邮箱
     * @param {string} [payload.hash] - 服务端盐值哈希
     * @param {string} [payload.captcha_stamp] - 验证码时间戳
     * @param {string} [payload.captcha_code] - 验证码
     * @param {string} [payload.uid] - 用户ID
     * @param {string} [payload.activateCode] - 激活码
     * @returns {Promise<{success: boolean, data?: Object, error?: string}>}
     */
    authRequest: (payload) => ipcRenderer.invoke('auth-request', payload),

    /**
     * 打开系统文件选择对话框
     * @returns {Promise<string|null>} 选中文件的绝对路径，取消返回 null
     */
    selectFile: () => ipcRenderer.invoke('select-file'),

    /**
     * TFv5 加解密服务
     * @param {Object} payload - 加解密参数
     * @param {'encrypt'|'decrypt'} payload.type - 操作类型
     * @param {string|Buffer} payload.data - 待处理的数据
     * @returns {Promise<{success: boolean, data?: string, error?: string}>}
     */
    cryptoService: (payload) => ipcRenderer.invoke('crypto-service', payload),

    /**
     * 验证服务端公钥指纹是否可信
     * @param {Object} payload - 验证参数
     * @param {string} payload.pemKey - PEM 格式的公钥字符串
     * @param {string} payload.expectedHash - 期待的哈希
     * @returns {Promise<{valid: boolean}>}
     */
    verifyPublicKey: (payload) => ipcRenderer.invoke('verify-public-key', payload),

    /**
     * 获取当前应用版本号
     * @returns {Promise<string>} 语义化版本号
     */
    getAppVer: () => ipcRenderer.invoke('get-app-ver'),

    /**
     * 获取当前登录会话信息（不含密码）
     * @returns {Promise<{success: boolean, data?: {authenticated: boolean, apiBase: string, uid: number, tcpPort: number, info: Object}, error?: string}>}
     */
    sessionGet: () => ipcRenderer.invoke('session-get'),

    /**
     * 清除当前登录会话并断开 WebSocket
     * @returns {Promise<{success: boolean, error?: string}>}
     */
    sessionClear: () => ipcRenderer.invoke('session-clear'),

    /**
     * 校验当前登录状态是否仍然有效（本地过期检查 + 服务端探测）
     * @returns {Promise<{success: boolean, valid?: boolean, reason?: string, error?: string}>}
     */
    sessionVerify: () => ipcRenderer.invoke('session-verify'),

    /**
     * 清除 Electron 网页缓存（不影响登录状态与本地设置）
     * @returns {Promise<{success: boolean, error?: string}>}
     */
    clearAppCache: () => ipcRenderer.invoke('clear-cache'),

    /**
     * 调用 TFV5 secret 类型 API（主进程完成 RSA+AES 加解密）
     * @param {string} endpoint - API 路径（以 / 开头）
     * @param {Object} [body] - 请求体业务字段
     * @returns {Promise<{success: boolean, data?: *, error?: string}>}
     */
    apiSecret: (endpoint, body = {}) => ipcRenderer.invoke('api-secret', { endpoint, body }),

    /**
     * 调用 TFV5 public 类型 GET API
     * @param {string} endpoint - API 路径（以 / 开头）
     * @param {Object} [params] - 查询参数
     * @returns {Promise<{success: boolean, data?: *, error?: string}>}
     */
    apiPublic: (endpoint, params = {}) => ipcRenderer.invoke('api-public', { endpoint, params }),

    /**
     * 读取本地文件并上传到服务器文件存储
     * @param {string} filePath - 本地文件绝对路径
     * @returns {Promise<{success: boolean, data?: Object, error?: string}>}
     */
    uploadFile: (filePath) => ipcRenderer.invoke('upload-file', filePath),

    /**
     * 读取本地贴图文件并上传到服务器贴图存储
     * @param {string} filePath - 本地文件绝对路径
     * @returns {Promise<{success: boolean, data?: Object, error?: string}>}
     */
    uploadSticker: (filePath) => ipcRenderer.invoke('upload-sticker', filePath),

    /**
     * 读取本地图片并上传为用户头像
     * @param {string} filePath - 本地图片绝对路径
     * @returns {Promise<{success: boolean, data?: *, error?: string}>}
     */
    uploadUserAvatar: (filePath) => ipcRenderer.invoke('upload-user-avatar', filePath),

    /**
     * 更新会话密码（用户修改密码后调用）
     * @param {string} newPassword
     * @returns {Promise<{success: boolean, error?: string}>}
     */
    updateSessionPassword: (newPassword) => ipcRenderer.invoke('session-update-password', newPassword),

    /**
     * 显示系统桌面通知
     * @param {{title: string, body: string, data?: Object}} payload
     * @returns {Promise<{success: boolean, error?: string}>}
     */
    showNotification: (payload) => ipcRenderer.invoke('show-notification', payload),

    /**
     * 监听桌面通知点击事件
     * @param {(data: Object) => void} callback
     * @returns {() => void} 取消监听函数
     */
    onNotificationClick: (callback) => {
        const listener = (_event, data) => callback(data);
        ipcRenderer.on('tf-notification-click', listener);
        return () => ipcRenderer.removeListener('tf-notification-click', listener);
    },

    /**
     * 在系统浏览器中打开外部链接（仅 http/https）
     * @param {string} url
     * @returns {Promise<{success: boolean, error?: string}>}
     */
    openExternal: (url) => ipcRenderer.invoke('open-external', url),

    /**
     * 建立 WebSocket 实时连接
     * @returns {Promise<{success: boolean, state?: string, error?: string}>}
     */
    wsConnect: () => ipcRenderer.invoke('ws-connect'),

    /**
     * 断开 WebSocket 实时连接
     * @returns {Promise<{success: boolean, error?: string}>}
     */
    wsDisconnect: () => ipcRenderer.invoke('ws-disconnect'),

    /**
     * 通过 WebSocket 发送加密数据包
     * @param {Object} payload
     * @returns {Promise<{success: boolean, error?: string}>}
     */
    wsSend: (payload) => ipcRenderer.invoke('ws-send', payload),

    /**
     * 查询 WebSocket 当前状态
     * @returns {Promise<{success: boolean, state?: string}>}
     */
    wsStatus: () => ipcRenderer.invoke('ws-status'),

    /**
     * 监听 WebSocket 推送数据包
     * @param {(packet: Object) => void} callback
     * @returns {() => void} 取消监听函数
     */
    onWsEvent: (callback) => {
        const listener = (_event, packet) => callback(packet);
        ipcRenderer.on('tf-ws-event', listener);
        return () => ipcRenderer.removeListener('tf-ws-event', listener);
    },

    /**
     * 监听 WebSocket 连接状态变化
     * @param {(state: string) => void} callback
     * @returns {() => void} 取消监听函数
     */
    onWsState: (callback) => {
        const listener = (_event, state) => callback(state);
        ipcRenderer.on('tf-ws-state', listener);
        return () => ipcRenderer.removeListener('tf-ws-state', listener);
    },

    /**
     * 监听主进程通知的登录失效事件
     * @param {() => void} callback
     * @returns {() => void} 取消监听函数
     */
    onSessionExpired: (callback) => {
        const listener = () => callback();
        ipcRenderer.on('tf-session-expired', listener);
        return () => ipcRenderer.removeListener('tf-session-expired', listener);
    },

    /**
     * 同步全局右键菜单文案（随当前界面语言变化）
     * @param {{cut: string, copy: string, paste: string, selectAll: string}} labels
     */
    setContextMenuLabels: (labels) => ipcRenderer.send('context-menu-labels', labels),

    /**
     * 写入系统剪贴板
     * @param {string} text
     * @returns {Promise<{success: boolean, error?: string}>}
     */
    clipboardWrite: (text) => ipcRenderer.invoke('clipboard-write', text),
});
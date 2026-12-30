// renderer.js
import { UI, escapeHtml, hydrateIcons } from './js/general_ui.js';
import { initI18n, t, onLocaleChange, createLangSwitcher } from './i18n.js';
import { initPreferences } from './js/prefs.js';

/** 服务器配置键名映射 */
const SERVER_KEYS = {
    ip: 'last_server_ip',
    apiPort: 'last_server_api_port',
    tcpPort: 'last_server_tcp_port',
};

/** 默认端口配置 */
const DEFAULT_PORTS = {
    api: '7001',
    tcp: '7002',
    tcpReg: '24174',
};

/**
 * 获取当前 APP 版本
 * @returns {string} version - 版本
 */
async function getAppVer() {
    try {
        return await window.electronAPI.getAppVer();

    } catch (err) {
        console.error(`获取版本错误: ${err}`);
    }
    return null;
}

/**
 * 从 localStorage 恢复服务器配置到指定输入框
 * @param {{ ip: HTMLElement, apiPort: HTMLElement, tcpPort: HTMLElement }} inputs - 输入框 ID
 */
function restoreServerConfig(inputs) {
    const saved = {
        ip: localStorage.getItem(SERVER_KEYS.ip),
        apiPort: localStorage.getItem(SERVER_KEYS.apiPort),
        tcpPort: localStorage.getItem(SERVER_KEYS.tcpPort),
    };
    if (saved.ip && inputs.ip) inputs.ip.value = saved.ip;
    if (saved.apiPort && inputs.apiPort) inputs.apiPort.value = saved.apiPort;
    if (saved.tcpPort && inputs.tcpPort) inputs.tcpPort.value = saved.tcpPort;
}

/**
 * 保存服务器配置到 localStorage
 * @param {{ ip: string, apiPort: string, tcpPort: string }} serverConfig - 连接参数
 */
function saveServerConfig(ip, apiPort, tcpPort) {
    localStorage.setItem(SERVER_KEYS.ip, ip);
    localStorage.setItem(SERVER_KEYS.apiPort, apiPort);
    localStorage.setItem(SERVER_KEYS.tcpPort, tcpPort);
}

/**
 * 从输入框读取并校验服务器配置
 * @param {Object} inputs - { ip: HTMLElement, apiPort: HTMLElement, tcpPort: HTMLElement }
 * @param {string} defaultTcpPort - TCP 默认端口
 * @returns {{ ip: string, apiPort: string, tcpPort: string, apiBase: string }}
 */
function getServerConfig(inputs, defaultTcpPort = DEFAULT_PORTS.tcp) {
    const ip = inputs.ip?.value?.trim();
    const apiPort = (inputs.apiPort?.value || DEFAULT_PORTS.api).trim();
    const tcpPort = (inputs.tcpPort?.value || defaultTcpPort).trim();

    if (!ip) throw new Error(t('server.ipRequired'));

    return { ip, apiPort, tcpPort, apiBase: `http://${ip}:${apiPort}` };
}

/**
 * 判断服务端响应是否成功
 * @param {*} data - 服务端响应数据
 * @returns {Boolean} 是否成功
 */
function isSuccessResponse(data) {
    // 新版服务器登录成功返回 token 对象；注册/激活等接口仍返回「时间戳True」字符串
    if (data && typeof data === 'object' && !Array.isArray(data)
        && typeof data.token === 'string' && data.token.length > 0) {
        return true;
    }
    if (typeof data !== 'string') return false;
    return /^\d+(?:\.\d+)?true$/i.test(data.trim());
}

/**
 * 遮蔽登录响应中的凭据，供本地诊断日志使用。
 * @param {*} value - 解密后的登录响应
 * @param {string} [fieldName] - 当前字段名
 * @returns {*} 可安全输出到控制台的响应副本
 */
function sanitizeAuthResponse(value, fieldName = '') {
    if (/(?:token|password|passwd|pwd|secret|authorization|cookie|credential|private.?key|api.?key)/i.test(fieldName)) {
        return '[REDACTED]';
    }
    if (typeof value === 'string') {
        if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)
            || /^[A-Za-z0-9_-]{32,}$/.test(value)) {
            return '[REDACTED]';
        }
        return value;
    }
    if (Array.isArray(value)) {
        return value.map((item) => sanitizeAuthResponse(item));
    }
    if (value && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, sanitizeAuthResponse(item, key)])
        );
    }
    return value;
}

/**
 * IPC authRequest，自动处理 loading / busy / 错误弹窗
 * @param {Object} params - 传给 electronAPI.authRequest 的参数
 * @param {Object} [options] - { showLoading: string, suppressError: boolean }
 * @returns {Promise<Object>} 原始响应对象
 */
async function safeAuthRequest(params, options = {}) {
    const { showLoading, suppressError = false } = options;

    try {
        UI.setBusy(true);
        if (showLoading) UI.showLoading(showLoading);

        const response = await window.electronAPI.authRequest(params);

        if (!suppressError && (!response || !response.success)) {
            throw new Error(response?.error || t('error.comm'));
        }

        return response;
    } catch (err) {
        if (!suppressError) {
            await UI.uialert(t('common.error'), t('error.commFailed', {
                detail: escapeHtml(err.message || err),
            }));
        }
        throw err;
    } finally {
        UI.hideLoading();
        UI.setBusy(false);
    }
}

/**
 * 通过用户名获取 UID
 */
async function getUidByUsername(apiBase, username) {
    try {
        const resp = await window.electronAPI.authRequest({
            type: 'getUID', apiBase, username,
        });
        if (resp?.success && resp.data?.uid != null) return resp.data.uid;
    } catch (err) {
        console.error('UID 查询失败:', err);
    }
    return null;
}

/**
 * 绑定点击事件
 */
function bindClick(id, handler) {
    const el = document.getElementById(id);
    if (el) el.onclick = handler;
    else console.warn(`renderer.js: 未找到元素 #${id}`);
}

/**
 * index.html
 */
function initIndex() {
    const date = new Date();
    const year = date.getFullYear(), month = date.getMonth() + 1, day = date.getDate();
    console.log(`今天是 ${year} 年, ${month} 月, ${day} 日`);

    const guideModal = document.getElementById('guide-modal');
    const loginCard = document.getElementById('login-card');
    const idonotknow = document.getElementById('yrj');

    const serverInputs = {
        ip: document.getElementById('server-ip'),
        apiPort: document.getElementById('server-api-port'),
        tcpPort: document.getElementById('server-tcp-port'),
    };

    const openFullscreen = () => document.documentElement.requestFullscreen();
    const showLoginDirectly = () => { loginCard.style.display = 'block'; };

    // --- 引导弹窗正文（含动态使用次数）与愚人节彩蛋日期：随语言切换重渲染 ---
    let useCount = 0;
    const renderGuideBody = () => {
        const el = document.getElementById('guide-body');
        if (el) el.innerHTML = t('index.guide.intro', { count: useCount });
    };
    const renderYrjDate = () => {
        const el = document.getElementById('yrj-date');
        if (el) el.innerHTML = t('index.yrj.date', { year });
    };
    onLocaleChange(renderGuideBody);
    onLocaleChange(renderYrjDate);

    // --- 记住密码 ---
    const rememberBtn = document.getElementById('remember-password-btn');
    if (rememberBtn) {
        const renderRememberBtn = () => {
            rememberBtn.textContent = localStorage.getItem('rememberedPassword')
                ? t('login.forgotPassword')
                : t('login.rememberPassword');
        };
        renderRememberBtn();
        onLocaleChange(renderRememberBtn);

        rememberBtn.addEventListener('click', () => {
            if (localStorage.getItem('rememberedPassword')) {
                localStorage.removeItem('rememberedPassword');
            } else {
                localStorage.setItem('rememberedPassword', document.getElementById('password').value.trim());
                UI.uialert(t('common.notice'), t('login.passwordSaved'));
            }
            renderRememberBtn();
        });
    }

    // --- 愚人节彩蛋 ---
    bindClick('yrj-exit', () => { idonotknow.style.display = 'none'; showLoginDirectly(); });
    bindClick('yrj-clickme', async () => {
        await alert(t('index.yrj.tricked'));
        openFullscreen();
        location.href = 'https://www.bilibili.com/video/BV1GJ411x7h7';
        openFullscreen();
    });

    // --- 引导弹窗 ---
    const skipAndShowLogin = (mode = 'true') => {
        localStorage.setItem('TFUR_skip_guide', mode);
        guideModal.style.display = 'none';
        showLoginDirectly();
    };
    bindClick('guide-skip-once', () => skipAndShowLogin('false'));
    bindClick('guide-skip-forever', () => skipAndShowLogin());
    bindClick('guide-view-intro-btn', () => { location.href = 'welcome.html'; });
    bindClick('login-back-btn', () => {
        try {
            document.getElementById('login-step-2').classList.remove('active');
        } catch (err) {
            console.error(`Clsslist remove error: ${err}`);
        }
        document.getElementById('login-step-1').classList.add('active');
    });

    // --- 登录步骤切换 ---
    bindClick('login-next-btn', async () => {
        try {
            const { ip, apiPort, tcpPort } = getServerConfig(serverInputs);
            saveServerConfig(ip, apiPort, tcpPort);
            document.getElementById('login-display-server').innerText = `${ip}:${apiPort}`;
            document.getElementById('login-step-1').classList.remove('active');
            document.getElementById('login-step-2').classList.add('active');

            const usrField = document.getElementById('username');
            if (localStorage.getItem('last_username')) usrField.value = localStorage.getItem('last_username');
            if (localStorage.getItem('rememberedPassword')) {
                document.getElementById('password').value = localStorage.getItem('rememberedPassword');
            }
        } catch (err) {
            await UI.uialert(t('error.missingParams'), escapeHtml(err.message));
        }
    });

    // --- 登录提交 ---
    bindClick('login-btn', async () => {
        const username = document.getElementById('username').value.trim();
        const pass = document.getElementById('password').value;

        if (!username || !pass) {
            await UI.uialert(t('error.missingInfo'), t('login.missingCredentials'));
            return;
        }

        try {
            const { apiBase, tcpPort } = getServerConfig(serverInputs);
            let uid = username;

            if (isNaN(username)) {
                const userInfo = await safeAuthRequest(
                    { type: 'getUID', apiBase, username },
                    { showLoading: t('login.communicating'), suppressError: true }
                );
                if (userInfo?.data?.uid != null) {
                    uid = userInfo.data.uid;
                } else {
                    throw new Error(t('login.userNotFound'));
                }
            }

            const response = await safeAuthRequest(
                { type: 'login', apiBase, username: uid, password: pass, tcpPort },
                { showLoading: t('login.communicating'), suppressError: true }
            );
            console.info(
                'Decrypted /auth/login response (sensitive values redacted):',
                sanitizeAuthResponse(response?.data)
            );

            if (response.success && isSuccessResponse(response.data)) {
                const serverinfo = await safeAuthRequest(
                    { type: 'getInfo', apiBase },
                    { suppressError: true }
                );
                if (serverinfo?.success) {
                    const session = await window.electronAPI.sessionGet();
                    if (!session?.success || !session.data?.authenticated) {
                        await UI.uialert(t('login.loginFailed'), t('login.sessionFailed'));
                        return;
                    }
                    localStorage.setItem('last_username', uid);
                    location.href = 'chat.html';
                    return;
                }
                await UI.uialert(t('login.connectionFailed'), t('login.cannotReadInfo'));
            } else {
                const documentedResult = typeof response.data === 'string'
                    ? response.data.trim().match(/^\d+(?:\.\d+)?(true|false)$/i)
                    : null;
                const documentedFailure = documentedResult?.[1].toLowerCase() === 'false';
                if (!documentedResult) {
                    console.warn('LOGIN: server response does not match the documented timestamp+True/False format');
                }
                const message = response.error || t(documentedFailure ? 'login.wrongPassword' : 'login.unexpectedResponse');
                await UI.uialert(t('login.loginFailed'), escapeHtml(message));
            }
        } catch (err) {
            await UI.uialert(t('common.error'), t('error.commFailed', {
                detail: escapeHtml(err.message || err),
            }));
        }
    });

    bindClick('go-reg-btn', () => {
        localStorage.setItem('TFUR_guide_read', true);
        location.href = 'reg.html';
    });

    // --- 初始化加载 ---
    const tryAutoLogin = async () => {
        try {
            const sess = await window.electronAPI.sessionGet();
            if (!sess?.success || !sess.data?.authenticated) return false;
            UI.showLoading(t('login.communicating'));
            const verify = await window.electronAPI.sessionVerify();
            UI.hideLoading();
            if (verify?.success && verify.valid) {
                location.href = 'chat.html';
                return true;
            }
        } catch (err) {
            UI.hideLoading();
            console.warn('自动登录检查失败:', err);
        }
        return false;
    };

    const runOnLoad = async () => {
        if (month === 4 && day === 1) {
            renderYrjDate();
            guideModal.style.display = 'none';
            loginCard.style.display = 'none';
            idonotknow.style.display = 'block';
        } else {
            if (await tryAutoLogin()) return;
            UI.showLoading(t('login.loadingConfig'));
            let count = parseInt(localStorage.getItem('TFUR_use_count') || '0', 10);
            const hasSkipped = localStorage.getItem('TFUR_skip_guide') === 'true';
            const readGuide = localStorage.getItem('TFUR_guide_read') === 'true';
            localStorage.setItem('TFUR_guide_read', 'false');
            count++;
            localStorage.setItem('TFUR_use_count', String(count));
            useCount = count;
            renderGuideBody();
            UI.hideLoading();

            if (count <= 1 && !readGuide) {
                await UI.uialert(t('login.firstUseTitle'), t('login.firstUseMsg'));
            }
            if (count > 5 || hasSkipped || readGuide) {
                showLoginDirectly();
            } else {
                guideModal.style.display = 'block';
            }
        }
    };

    restoreServerConfig(serverInputs);
    createLangSwitcher();
    runOnLoad();
}


/**
 * reg.html
 */
function initReg() {
    const serverInputs = {
        ip: document.getElementById('reg-server-ip'),
        apiPort: document.getElementById('reg-api-port'),
        tcpPort: document.getElementById('reg-tcp-port'),
    };
    const loader = document.getElementById('reg-loader');
    const step1 = document.getElementById('reg-step-1');
    const step2 = document.getElementById('reg-step-2');
    const step3 = document.getElementById('reg-step-3');
    const emailInput = document.getElementById('reg-email');
    const captchaArea = document.getElementById('reg-captcha-area');
    const captchaCodeInput = document.getElementById('reg-captcha-code');
    const captchaImg = document.getElementById('reg-captcha-img');

    let serverConfig = null;
    let captchaStamp = null;
    let activateUid = null;
    let currentUsername = '';

    // 邮箱占位符随服务器是否要求激活而变化，并随语言切换重渲染
    const renderEmailPlaceholder = () => {
        if (!emailInput) return;
        emailInput.placeholder = serverConfig?.email_activate
            ? t('reg.emailRequired')
            : t('reg.emailOptional');
    };
    onLocaleChange(renderEmailPlaceholder);

    const loadCaptcha = async (apiBase) => {
        try {
            const resp = await window.electronAPI.authRequest({ type: 'getCaptcha', apiBase });
            if (resp?.success && resp.data?.stamp && resp.data?.pic) {
                captchaStamp = resp.data.stamp;
                captchaImg.src = `data:image/png;base64,${resp.data.pic}`;
                captchaCodeInput.value = '';
                return true;
            }
        } catch (err) {
            console.error('验证码加载失败:', err);
        }
        captchaStamp = null;
        return false;
    };

    if (captchaImg) captchaImg.onclick = () => loadCaptcha(getServerConfig(serverInputs, DEFAULT_PORTS.tcpReg).apiBase);

    bindClick('reg-return-login-btn', () => { location.href = 'index.html'; });
    bindClick('reg-back-btn', () => {
        try {
            step2.classList.remove('active');
        } catch (err) {
            console.error(`Classlist remove error: ${err}`);
        }
        step1.classList.add('active');
    });

    // 恢复上次配置
    restoreServerConfig(serverInputs);

    // --- 检查服务器 ---
    bindClick('btn-check-server', async () => {
        const { ip, apiPort, apiBase } = getServerConfig(serverInputs, DEFAULT_PORTS.tcpReg);
        try {
            step1.classList.remove('active');
        } catch (err) {
            console.error(`Classlist remove error: ${err}`);
        }
        loader.style.display = 'flex';
        document.getElementById('reg-display-server').innerText = `${ip}:${apiPort}`;

        try {
            const resp = await safeAuthRequest({ type: 'getInfo', apiBase }, { suppressError: true });
            if (!resp?.success) throw new Error(resp?.error || t('error.comm'));

            serverConfig = {
                captcha: Boolean(resp.data?.captcha),
                email_activate: Boolean(resp.data?.email_activate),
            };
            renderEmailPlaceholder();

            step2.classList.add('active');
            if (serverConfig.captcha) {
                captchaArea.style.display = 'block';
                if (!(await loadCaptcha(apiBase))) {
                    await UI.uialert(t('common.notice'), t('reg.captchaFailed'));
                }
            } else {
                captchaArea.style.display = 'none';
            }
        } catch (err) {
            await UI.uialert(t('common.error'), t('error.serverCommLost', {
                detail: escapeHtml(err.message),
            }));
            step1.classList.add('active');
        } finally {
            loader.style.display = 'none';
        }
    });

    // --- 提交注册 ---
    bindClick('reg-submit-btn', async () => {
        const user = document.getElementById('reg-username').value.trim();
        const email = emailInput.value.trim();
        const pass = document.getElementById('reg-password').value;
        const confirm = document.getElementById('reg-confirm').value;

        if (user.length < 4 || !pass) { await UI.uialert(t('error.missingInfo'), t('reg.usernameMin')); return; }
        if (pass !== confirm) { await UI.uialert(t('error.validation'), t('reg.passwordMismatch')); return; }
        if (serverConfig?.email_activate && !email) { await UI.uialert(t('error.missingInfo'), t('reg.emailRequiredByServer')); return; }
        if (serverConfig?.email_activate && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { await UI.uialert(t('error.validation'), t('reg.emailInvalid')); return; }
        if (serverConfig?.captcha && !captchaStamp) { await UI.uialert(t('common.notice'), t('reg.captchaNotLoaded')); return; }
        if (serverConfig?.captcha && !captchaCodeInput.value.trim()) { await UI.uialert(t('error.missingInfo'), t('reg.captchaEmpty')); return; }

        try {
            const { ip, apiPort, tcpPort, apiBase } = getServerConfig(serverInputs, DEFAULT_PORTS.tcpReg);
            saveServerConfig(ip, apiPort, tcpPort);

            const result = await safeAuthRequest({
                type: 'register', apiBase, username: user, password: pass,
                email: email || undefined,
                captcha_stamp: serverConfig?.captcha ? captchaStamp : '',
                captcha_code: serverConfig?.captcha ? captchaCodeInput.value.trim() : '',
            }, { showLoading: t('reg.creating'), suppressError: true });

            if (!result?.success) throw new Error(result?.error || t('error.comm'));

            if (!isSuccessResponse(result.data)) {
                if (serverConfig?.captcha) await loadCaptcha(apiBase);
                await UI.uialert(t('reg.registerFailed'), escapeHtml(result.data) || t('reg.serverRejected'));
                return;
            }

            if (serverConfig?.email_activate) {
                currentUsername = user;
                activateUid = await getUidByUsername(apiBase, user);
                try {
                    step2.classList.remove('active');
                } catch (err) {
                    console.error(`Classlist remove error: ${err}`);
                }
                step3.classList.add('active');
            } else {
                await UI.uialert(t('reg.registerSuccess'), t('reg.readyToLogin'));
                location.href = 'index.html';
            }
        } catch (err) {
            await UI.uialert(t('reg.registerError'), t('error.detail', {
                detail: escapeHtml(err.message),
            }));
        }
    });

    // --- 激活账号 ---
    bindClick('reg-activate-btn', async () => {
        const codeText = document.getElementById('reg-activate-code').value.trim();
        const code = parseInt(codeText, 10);
        if (!codeText || isNaN(code)) { await UI.uialert(t('error.missingInfo'), t('reg.activateCodeRequired')); return; }

        try {
            const { apiBase } = getServerConfig(serverInputs, DEFAULT_PORTS.tcpReg);
            if (!activateUid) activateUid = await getUidByUsername(apiBase, currentUsername);
            if (!activateUid) throw new Error(t('reg.cannotGetUid'));

            const result = await safeAuthRequest({
                type: 'activate', apiBase, uid: activateUid, activateCode: code,
            }, { showLoading: t('reg.activating'), suppressError: true });

            if (result?.success && isSuccessResponse(result.data)) {
                await UI.uialert(t('reg.activateSuccess'), t('reg.activatedLogin'));
                location.href = 'index.html';
            } else {
                await UI.uialert(t('reg.activateFailed'), escapeHtml(result?.error) || t('reg.activateCodeInvalid'));
            }
        } catch (err) {
            await UI.uialert(t('reg.activateError'), t('error.detail', {
                detail: escapeHtml(err.message),
            }));
        }
    });
}


/**
 * welcome.html
 */
function initWelcome() {
    const infoCard = document.getElementById('info-card');
    if (infoCard) {
        infoCard.addEventListener('click', (e) => {
            const link = e.target.closest('.welcome-link');
            if (!link) return;
            if (link.id === 'TFUR1') UI.aalert('https://github.com/pztsdy/touchfish_ui_remake');
            else if (link.id === 'TFV5') UI.aalert('https://github.com/2044-space-elevator/TouchFish');
        });
    }

    const loadIcons = async () => {
        const icons = [
            ['icon-security', 'shield_lock'],
            ['icon-globe-off', 'globe_off'],
            ['icon-ui', 'calendar_person'],
            ['icon-more', 'grid'],
        ];
        for (const [id, name] of icons) {
            const el = document.getElementById(id);
            if (el) el.innerHTML = await UI.getIcon(name, 24, 'filled');
        }
    };

    let welcomeStep = 1;
    const renderStepText = (stepNum) => {
        const title = document.getElementById('welcome-title');
        const subtitle = document.getElementById('welcome-subtitle');
        if (stepNum === 2) {
            title.innerText = t('welcome.titleAbout');
            subtitle.innerText = t('welcome.subtitleAbout');
        } else {
            title.innerText = t('welcome.title');
            subtitle.innerText = t('welcome.subtitle');
        }
    };
    const nextStep = async (stepNum) => {
        document.querySelectorAll('.step-content').forEach(el => el.classList.remove('active'));
        document.getElementById(`step-${stepNum}`).classList.add('active');
        welcomeStep = stepNum;
        renderStepText(stepNum);
        try { document.getElementById('nowVer').innerHTML = await window.electronAPI.getAppVer(); } catch (err) {
            console.warn(err);
        }
    };
    onLocaleChange(() => renderStepText(welcomeStep));

    bindClick('welcome-next-btn', () => nextStep(2));
    bindClick('welcome-prev-btn', () => nextStep(1));
    bindClick('welcome-finish-btn', () => {
        localStorage.setItem('TFUR_guide_read', 'true');
        location.href = 'index.html';
    });

    loadIcons();
    createLangSwitcher();
}

// chat.html 相关逻辑位于 ./js/chat.js

/**
 * debug.html
 */
function initDebug() {
    const attit = document.getElementById('alerttit');
    const atext = document.getElementById('alerttext');

    bindClick('uialertbtn', () => UI.uialert(attit.value, atext.value));
    bindClick('aalertbtn', () => UI.aalert(attit.value, atext.value));
    bindClick('loadingbtn', () => {
        UI.showLoading(atext.value);
        setTimeout(() => UI.hideLoading(), document.getElementById('loadingTi').value * 1000);
    });
}


// ============================================================
// ============================================================
// 搜索我：滚动到底部

const pageInits = {
    index: initIndex,
    reg: initReg,
    welcome: initWelcome,
    debug: initDebug,
    chat: async () => {
        const mod = await import('./js/chat.js');
        await mod.initChat();
    },
    settings: async () => {
        const mod = await import('./js/settings.js');
        await mod.initSettings();
    },
    admin: async () => {
        const mod = await import('./js/settings.js');
        await mod.initSettings();
    },
    profile: async () => {
        const mod = await import('./js/profile.js');
        await mod.initProfile();
    },
};

const page = document.body.dataset.page;

initPreferences();
await initI18n();
hydrateIcons(document);

// 同步主进程全局右键菜单文案，并随语言切换更新
function syncContextMenuLabels() {
    try {
        if (!window.electronAPI?.setContextMenuLabels) return;
        window.electronAPI.setContextMenuLabels({
            cut: t('contextMenu.cut'),
            copy: t('contextMenu.copy'),
            paste: t('contextMenu.paste'),
            selectAll: t('contextMenu.selectAll'),
        });
    } catch (err) {
        console.warn('同步右键菜单文案失败:', err);
    }
}
syncContextMenuLabels();
onLocaleChange(syncContextMenuLabels);

// 头像加载失败时隐藏图片，露出文字头像占位
document.addEventListener('error', (e) => {
    const target = e.target;
    if (target && target.tagName === 'IMG' && target.dataset && target.dataset.avatar === '1') {
        target.style.display = 'none';
    }
}, true);

if (pageInits[page]) {
    pageInits[page]();
} else {
    console.warn(`renderer.js: 未识别的页面 data-page="${page}"`);
}

// ============================================================
// 登录状态实时监测（仅登录后页面）
// ============================================================

/** 需要登录才能访问的页面 */
const PROTECTED_PAGES = new Set(['chat', 'settings', 'profile']);

/** 是否已被服务端判定为退出登录 / 会话失效 */
let sessionExpiredHandling = false;
/** 进行中的登录状态检查（避免并发重复请求） */
let sessionCheckPromise = null;
/** 上次服务端校验时间（毫秒），进行节流 */
let lastSessionVerifyAt = 0;
/** 服务端校验最小间隔（毫秒） */
const SESSION_VERIFY_INTERVAL_MS = 1500;

// 用户主动退出登录时（tf_api.clearSession）避免误报「登录已失效」
window.addEventListener('tfur-session-cleared', () => {
    sessionExpiredHandling = true;
});

/**
 * 处理登录状态失效：清理本地会话并回到登录页
 * @returns {Promise<void>}
 */
async function handleSessionExpired() {
    if (sessionExpiredHandling) return;
    sessionExpiredHandling = true;
    try {
        await window.electronAPI.sessionClear();
    } catch (err) {
        console.warn('清理失效会话失败:', err);
    }
    try {
        await UI.uialert(t('session.expiredTitle'), t('session.expiredMessage'));
    } catch { /* ignore */ }
    location.href = 'index.html';
}

/**
 * 检查当前登录状态：每次点击先查本地会话，再按节流间隔向服务端确认
 * @returns {Promise<void>}
 */
async function checkSessionAlive() {
    if (!PROTECTED_PAGES.has(page) || sessionExpiredHandling) return;
    if (sessionCheckPromise) return sessionCheckPromise;

    sessionCheckPromise = (async () => {
        try {
            const sess = await window.electronAPI.sessionGet();
            if (!sess?.success || !sess.data?.authenticated) {
                await handleSessionExpired();
                return;
            }
            const now = Date.now();
            if (now - lastSessionVerifyAt < SESSION_VERIFY_INTERVAL_MS) return;
            const verify = await window.electronAPI.sessionVerify();
            lastSessionVerifyAt = Date.now();
            // 会话在用户操作中被主动切换/清除时不提示失效
            if (verify?.success && verify.valid === false && verify.reason !== 'session_changed') {
                await handleSessionExpired();
            }
        } catch (err) {
            console.warn('登录状态检查失败:', err);
        }
    })();

    try {
        await sessionCheckPromise;
    } finally {
        sessionCheckPromise = null;
    }
}

if (PROTECTED_PAGES.has(page)) {
    document.addEventListener('click', () => {
        checkSessionAlive();
    }, true);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) checkSessionAlive();
    });
    try {
        window.electronAPI.onSessionExpired(() => {
            handleSessionExpired();
        });
    } catch (err) {
        console.warn('注册登录失效监听失败:', err);
    }
}

console.log(
    "%c%s%c%s%c%s%c%s%c%s",
    "color: #0078d7; font-size: 24px; font-style: italic;",
    `欢迎使用 `,
    "color: #0078d7; font-size: 14px; font-style: italic; font-family: \"Times New Roman\", \"Times\", serif;",
    `Welcome to \n`,
    "color: blue; font-weight: bold; font-size: 16px; font-family: Tahoma, \"Segoe UI\", sans-serif;",
    `TouchFish UI Remake 2\n`,
    "font-family: \"Fira Code\", \"Courier New\", monospace; color: #666;",
    `
▄▄▄▄▄▄·▄▄▄  ▄• ▄▌▪    ▄▄▄  ▄▄▄ .• ▌ ▄ ·.  ▄▄▄· ▄ •▄ ▄▄▄ .  22222
▀•██ ▀█  ·  █▪██▌██   ▀▄ █·▀▄.▀··██ ▐███▪▐█ ▀█ █▌▄▌▪▀▄.▀·       2
  ▐█.▪█▀▀▪  █▌▐█▌▐█·  ▐▀▀▄ ▐▀▀▪▄▐█ ▌▐▌▐█·▄█▀▀█ ▐▀▀▄·▐▀▀▪▄   2222
  ▐█▌·██ .  ▐█▄█▌▐█▌  ▐█•█▌▐█▄▄▌██ ██▌▐█▌▐█▪ ▐▌▐█.█▌▐█▄▄▌  2
  ▀▀▀ ▀▀▀    ▀▀▀ ▀▀▀  .▀  ▀ ▀▀▀ ▀▀  █▪▀▀▀ ▀  ▀ ·▀  ▀ ▀▀▀   222222  Now Version: ${await getAppVer() || 'unknown'}

GitHub: https://github.com/touchfish-devs/TouchFish-UI-Remake-2
TFV5S:  https://github.com/2044-space-elevator/TouchFishServer
TFV5C:  https://github.com/ilovescratch2/TouchFish-Client
JOIN US:`, "font-family: \"Fira Code\", \"Courier New\", monospace; color: #78e8bf;", `      QQ: 1056812860  TFV5C: 4 (Group ID)`
);
console.log(
    "%c%s%c%s%c%s%c%s%c%s%c%s",
    "font-size: 28px; background-color: red; color: white;", `好孩子`,
    "font-size: 28px; background-color: yellow; color: red; font-style: italic;", `不要`,
    "font-size: 28px; background-color: red; color: white;", `随便在这里粘贴东西哦~\n`,
    "font-size: 28px; background-color: yellow; color: red; font-style: italic;", `NEVER PASTE`,
    "font-size: 28px; background-color: red; color: white;", ` or your account will be `,
    "font-size: 28px; background-color: yellow; color: red;", `STOLEN!`
);
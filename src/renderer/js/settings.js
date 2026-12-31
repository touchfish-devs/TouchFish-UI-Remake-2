// src/renderer/js/settings.js
import { UI, escapeHtml, hydrateIcons } from './general_ui.js';
import { t, onLocaleChange, getCurrentLocale, setLocaleAndPersist, AVAILABLE_LOCALES } from '../i18n.js';
import {
    loadSession, clearSession, apiSecret, apiPublic, isTrueValue,
    errorToMessageKey, wsErrorKey, uploadUserAvatar, updateSessionPassword,
    showDesktopNotification,
} from './tf_api.js';
import { avatarHtml, bumpAvatarVersion } from './chat_utils.js';
import {
    FONT_PRESETS, getFontSettings, setFontSettings, resetFontSettings,
    getFontStack, getNotificationsEnabled, setNotificationsEnabled,
    getMessageCacheEnabled, setMessageCacheEnabled,
} from './prefs.js';

const settingsState = {
    session: null,
    profile: null,
    stat: 'user',
    activeTab: 'personal',
    activeSections: { personal: 'account', general: 'appearance' },
    adminUsers: [],
    adminPagination: null,
    adminPage: 1,
    formMode: null,
    editingUid: null,
    adminLoaded: false,
    serverSettings: null,
    rootError: '',
    rootSuccess: '',
    localeBound: false,
};

/** Root 服务器设置表单字段 */
const ROOT_FIELDS = [
    { key: 'server_name', type: 'text' },
    { key: 'captcha', type: 'checkbox' },
    { key: 'file_last_time', type: 'number' },
    { key: 'groups_limit', type: 'number' },
    { key: 'single_group_max_people', type: 'number' },
    { key: 'max_file_size', type: 'number' },
    { key: 'max_avatar_size', type: 'number' },
    { key: 'user_storage_quota', type: 'number' },
    { key: 'max_message_length', type: 'number' },
    { key: 'min_group_name_length', type: 'number' },
    { key: 'max_group_name_length', type: 'number' },
    { key: 'max_post_content_length', type: 'number' },
    { key: 'max_sign_length', type: 'number' },
    { key: 'max_introduction_length', type: 'number' },
    { key: 'min_username_length', type: 'number' },
    { key: 'min_password_length', type: 'number' },
    { key: 'max_sticker_packs_per_user', type: 'number' },
    { key: 'max_stickers_per_pack', type: 'number' },
    { key: 'max_sticker_size', type: 'number' },
];

function byId(id) {
    return document.getElementById(id);
}

function describeError(err) {
    const code = String(err?.message || err || '').trim();
    if (!code) return t('chat.error.unknown');
    if (/^(admin|chat|contacts|group|forum|sticker|settings|profile)\./.test(code)) return t(code);
    if (code === 'forbidden') return t('admin.error.forbidden');
    const wsKey = wsErrorKey(code);
    if (wsKey !== 'chat.error.unknown') return t(wsKey);
    const key = errorToMessageKey(code);
    if (key !== 'chat.error.unknown') return t(key);
    return `${t('chat.error.unknown')} (${code})`;
}

function renderSettingsInfo(session) {
    const el = byId('settings-info');
    if (!el) return;
    if (!session || !session.authenticated) {
        el.innerHTML = `<div>${escapeHtml(t('settings.notLoggedIn'))}</div>`;
        return;
    }
    const info = session.info || {};
    const name = settingsState.profile?.username || `UID ${session.uid}`;
    el.innerHTML = `
        <div class="settings-user-line">
            ${avatarHtml(name, { uid: session.uid, type: 'user', profile: false })}
            <div><b>${escapeHtml(name)}</b></div>
        </div>
        <div><b>${escapeHtml(t('settings.accountUid'))}</b>${escapeHtml(session.uid)}</div>
        <div><b>${escapeHtml(t('settings.server'))}</b>${escapeHtml(session.apiBase || '-')}</div>
        <div><b>${escapeHtml(t('settings.serverName'))}</b>${escapeHtml(info.server_name || '-')}</div>
        <div><b>${escapeHtml(t('settings.tcpPort'))}</b>${escapeHtml(session.tcpPort ?? '-')}</div>`;
}

// ============================================================
// 常规设置：语言、字体、个人资料、密码、通知
// ============================================================

function setMessage(elId, text, isSuccess = false) {
    const el = byId(elId);
    if (!el) return;
    el.className = `form-error${isSuccess && text ? ' success' : ''}`;
    el.textContent = text || '';
}

/**
 * 更新滑动条已填充进度的 CSS 变量，用于自定义轨道样式
 * @param {HTMLInputElement|null} input - range 输入框
 */
function updateRangeFill(input) {
    if (!input) return;
    const min = Number(input.min);
    const max = Number(input.max);
    const value = Number(input.value);
    const lo = Number.isFinite(min) ? min : 0;
    const hi = Number.isFinite(max) ? max : 100;
    const pct = hi > lo ? ((Number(value) - lo) / (hi - lo)) * 100 : 0;
    input.style.setProperty('--tfur-range-progress', `${Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0))}%`);
}

function updateFontPreview() {
    const preview = byId('font-preview');
    if (!preview) return;
    const presetSel = byId('settings-font-preset');
    const customInput = byId('settings-font-custom');
    const sizeInput = byId('settings-font-size');
    const sizeValue = byId('settings-font-size-value');
    const settings = {
        preset: presetSel?.value || 'default',
        custom: customInput?.value || '',
        size: Number(sizeInput?.value) || 14,
    };
    preview.textContent = t('settings.fontPreviewText');
    preview.style.fontFamily = getFontStack(settings);
    preview.style.fontSize = `${settings.size}px`;
    if (sizeValue) sizeValue.textContent = `${settings.size}px`;
    updateRangeFill(sizeInput);
}

function renderProfileAvatar() {
    const el = byId('settings-profile-avatar');
    if (!el) return;
    const session = settingsState.session;
    if (!session || !session.authenticated) {
        el.innerHTML = '';
        return;
    }
    const name = settingsState.profile?.username || `UID ${session.uid}`;
    el.innerHTML = avatarHtml(name, { uid: session.uid, type: 'user', profile: false });
}

function renderGeneralProfileFields() {
    const p = settingsState.profile || {};
    const session = settingsState.session;
    const usernameInput = byId('profile-username-input');
    if (usernameInput) usernameInput.value = p.username || (session?.authenticated ? `UID ${session.uid}` : '');
    const emailInput = byId('profile-email-input');
    if (emailInput) emailInput.value = p.email || '';
    const signInput = byId('profile-sign-input');
    if (signInput) signInput.value = p.personal_sign || '';
    const introInput = byId('profile-intro-input');
    if (introInput) introInput.value = p.introduction || '';
    renderProfileAvatar();
}

function renderGeneralSettings() {
    // 语言
    const langSel = byId('settings-language');
    if (langSel) {
        const current = getCurrentLocale() || 'zh-CN';
        langSel.innerHTML = AVAILABLE_LOCALES.map((loc) => (
            `<option value="${escapeHtml(loc.id)}">${escapeHtml(t(loc.nameKey))}</option>`
        )).join('');
        langSel.value = current;
    }

    // 字体
    const fontSettings = getFontSettings();
    const presetSel = byId('settings-font-preset');
    if (presetSel) {
        presetSel.innerHTML = FONT_PRESETS.map((preset) => (
            `<option value="${escapeHtml(preset.id)}">${escapeHtml(t(preset.nameKey))}</option>`
        )).join('');
        presetSel.value = fontSettings.preset;
    }
    const customInput = byId('settings-font-custom');
    if (customInput) customInput.value = fontSettings.custom || '';
    const sizeInput = byId('settings-font-size');
    if (sizeInput) sizeInput.value = String(fontSettings.size);
    const sizeValue = byId('settings-font-size-value');
    if (sizeValue) sizeValue.textContent = `${fontSettings.size}px`;
    updateFontPreview();

    // 通知
    const notifyToggle = byId('settings-notifications-toggle');
    if (notifyToggle) notifyToggle.checked = getNotificationsEnabled();
    const cacheToggle = byId('settings-message-cache-toggle');
    if (cacheToggle) cacheToggle.checked = getMessageCacheEnabled();

    // 个人资料
    renderGeneralProfileFields();
    renderCacheInfo();
}

/**
 * 统计本地聊天消息缓存占用的会话数量与字符数
 * @returns {{rooms: number, bytes: number}}
 */
function getMessageCacheStats() {
    let rooms = 0;
    let bytes = 0;
    try {
        for (let i = 0; i < localStorage.length; i += 1) {
            const key = localStorage.key(i);
            if (!key) continue;
            if (key.startsWith('TFUR_room_msgs_v1:') || key.startsWith('TFUR_self_msgs_v1:')) {
                rooms += 1;
                bytes += (localStorage.getItem(key) || '').length;
            }
        }
    } catch { /* ignore */ }
    return { rooms, bytes };
}

/**
 * 格式化缓存大小文本
 * @param {number} bytes
 * @returns {string}
 */
function formatCacheSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * 更新缓存占用信息
 */
function renderCacheInfo() {
    const el = byId('settings-cache-info');
    if (!el) return;
    const stats = getMessageCacheStats();
    el.textContent = t('settings.cacheUsage', {
        rooms: stats.rooms,
        size: formatCacheSize(stats.bytes),
    });
}

/**
 * 清除本地聊天消息缓存与 Electron 网页缓存（不影响登录状态和设置）
 */
async function clearAppCache() {
    const ok = await UI.confirm(t('settings.clearCacheSection'), t('settings.clearCacheConfirm'));
    if (!ok) return;
    setMessage('settings-cache-msg', '');
    try {
        const keys = [];
        try {
            for (let i = 0; i < localStorage.length; i += 1) {
                const key = localStorage.key(i);
                if (key && (key.startsWith('TFUR_room_msgs_v1:') || key.startsWith('TFUR_self_msgs_v1:'))) {
                    keys.push(key);
                }
            }
            keys.forEach((key) => localStorage.removeItem(key));
        } catch (err) {
            console.warn('清除本地消息缓存失败:', err);
        }
        if (window.electronAPI?.clearAppCache) {
            const res = await window.electronAPI.clearAppCache();
            if (!res || !res.success) throw new Error(res?.error || 'CACHE_CLEAR_FAILED');
        }
        renderCacheInfo();
        setMessage('settings-cache-msg', t('settings.clearCacheDone'), true);
    } catch (err) {
        setMessage('settings-cache-msg', describeError(err));
    }
}

async function reloadSettingsProfile() {
    const session = settingsState.session;
    if (!session || !session.authenticated || session.uid === null || session.uid === undefined) return;
    try {
        const profile = await apiPublic(`/auth/uid/${session.uid}`);
        if (profile && typeof profile === 'object' && profile.uid !== undefined) {
            settingsState.profile = profile;
            settingsState.stat = profile.stat || settingsState.stat;
        }
    } catch (err) {
        console.warn('刷新个人资料失败:', err.message);
    }
}

async function saveProfileChanges() {
    const original = settingsState.profile || {};
    const sign = byId('profile-sign-input')?.value ?? '';
    const introduction = byId('profile-intro-input')?.value ?? '';
    const email = byId('profile-email-input')?.value?.trim() || '';
    const originalEmail = original.email || '';
    setMessage('profile-save-msg', '');
    try {
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            throw new Error('settings.emailInvalid');
        }
        if (!email && originalEmail) {
            throw new Error('settings.emailRequired');
        }
        if (sign !== (original.personal_sign || '')) {
            const res = await apiSecret('/auth/change_sign', { new_sign: sign });
            if (!isTrueValue(res)) throw new Error('settings.profileSaveFailed');
        }
        if (introduction !== (original.introduction || '')) {
            const res = await apiSecret('/auth/change_introduction', { new_introduction: introduction });
            if (!isTrueValue(res)) throw new Error('settings.profileSaveFailed');
        }
        if (email && email !== originalEmail) {
            const res = await apiSecret('/auth/change_email', { new_email: email });
            if (!isTrueValue(res)) throw new Error('settings.emailChangeFailed');
        }
        await reloadSettingsProfile();
        renderGeneralProfileFields();
        renderSettingsInfo(settingsState.session);
        setMessage('profile-save-msg', t('settings.profileSaved'), true);
    } catch (err) {
        setMessage('profile-save-msg', describeError(err));
    }
}

async function changeOwnPassword() {
    const newPwd = byId('password-new-input')?.value || '';
    const confirmPwd = byId('password-confirm-input')?.value || '';
    setMessage('password-save-msg', '');
    try {
        if (!newPwd) throw new Error('settings.passwordRequired');
        if (newPwd !== confirmPwd) throw new Error('settings.passwordMismatch');
        const res = await apiSecret('/auth/change_pwd', { new_pwd: newPwd });
        if (!isTrueValue(res)) throw new Error('settings.passwordChangeFailed');
        await updateSessionPassword(newPwd);
        try {
            if (localStorage.getItem('rememberedPassword') !== null) {
                localStorage.setItem('rememberedPassword', newPwd);
            }
        } catch { /* ignore */ }
        byId('password-new-input').value = '';
        byId('password-confirm-input').value = '';
        setMessage('password-save-msg', t('settings.passwordChanged'), true);
    } catch (err) {
        setMessage('password-save-msg', describeError(err));
    }
}

async function uploadOwnAvatar() {
    setMessage('settings-avatar-msg', '');
    let filePath = null;
    try {
        filePath = await window.electronAPI.selectFile();
    } catch (err) {
        console.warn('选择头像文件失败:', err);
        return;
    }
    if (!filePath) return;
    UI.showLoading(t('settings.uploadingAvatar'));
    try {
        const res = await uploadUserAvatar(filePath);
        if (!isTrueValue(res)) throw new Error('settings.avatarUploadFailed');
        bumpAvatarVersion();
        await reloadSettingsProfile();
        renderProfileAvatar();
        renderSettingsInfo(settingsState.session);
        setMessage('settings-avatar-msg', t('settings.avatarUpdated'), true);
    } catch (err) {
        setMessage('settings-avatar-msg', describeError(err));
    } finally {
        UI.hideLoading();
    }
}

function bindGeneralSettingsEvents() {
    const langSel = byId('settings-language');
    if (langSel) {
        langSel.addEventListener('change', async () => {
            await setLocaleAndPersist(langSel.value);
            renderGeneralSettings();
        });
    }

    const presetSel = byId('settings-font-preset');
    if (presetSel) {
        presetSel.addEventListener('change', () => {
            setFontSettings({ preset: presetSel.value });
            updateFontPreview();
        });
    }
    const customInput = byId('settings-font-custom');
    if (customInput) {
        customInput.addEventListener('input', () => {
            setFontSettings({ custom: customInput.value });
            updateFontPreview();
        });
    }
    const sizeInput = byId('settings-font-size');
    if (sizeInput) {
        sizeInput.addEventListener('input', () => {
            setFontSettings({ size: Number(sizeInput.value) });
            updateFontPreview();
        });
    }
    const fontResetBtn = byId('settings-font-reset-btn');
    if (fontResetBtn) {
        fontResetBtn.addEventListener('click', () => {
            resetFontSettings();
            renderGeneralSettings();
        });
    }

    const notifyToggle = byId('settings-notifications-toggle');
    if (notifyToggle) {
        notifyToggle.addEventListener('change', () => {
            setNotificationsEnabled(Boolean(notifyToggle.checked));
        });
    }
    const cacheToggle = byId('settings-message-cache-toggle');
    if (cacheToggle) {
        cacheToggle.addEventListener('change', () => {
            setMessageCacheEnabled(Boolean(cacheToggle.checked));
        });
    }
    const notifyTestBtn = byId('settings-notify-test-btn');
    if (notifyTestBtn) {
        notifyTestBtn.addEventListener('click', async () => {
            const ok = await showDesktopNotification({
                title: t('settings.notifyTestTitle'),
                body: t('settings.notifyTestBody'),
                data: {},
            });
            if (!ok) {
                await UI.uialert(t('common.error'), escapeHtml(t('settings.notifyUnsupported')));
            }
        });
    }

    const avatarBtn = byId('settings-avatar-btn');
    if (avatarBtn) avatarBtn.addEventListener('click', uploadOwnAvatar);
    const profileSaveBtn = byId('profile-save-btn');
    if (profileSaveBtn) profileSaveBtn.addEventListener('click', saveProfileChanges);
    const passwordSaveBtn = byId('password-save-btn');
    if (passwordSaveBtn) passwordSaveBtn.addEventListener('click', changeOwnPassword);
    const clearCacheBtn = byId('settings-clear-cache-btn');
    if (clearCacheBtn) clearCacheBtn.addEventListener('click', clearAppCache);
}

function updateTabVisibility() {
    const isAdmin = ['admin', 'root'].includes(settingsState.stat);
    const isRoot = settingsState.stat === 'root';
    const adminTab = byId('settings-tab-admin');
    const rootTab = byId('settings-tab-root');
    if (adminTab) adminTab.classList.toggle('unshown', !isAdmin);
    if (rootTab) rootTab.classList.toggle('unshown', !isRoot);
    const card = byId('settings-card');
    if (card) card.classList.toggle('wide', isAdmin || isRoot);
    if (settingsState.activeTab === 'admin' && !isAdmin) settingsState.activeTab = 'personal';
    if (settingsState.activeTab === 'root' && !isRoot) settingsState.activeTab = 'personal';
}

function setSettingsTab(tab) {
    if (tab === 'admin' && !['admin', 'root'].includes(settingsState.stat)) return;
    if (tab === 'root' && settingsState.stat !== 'root') return;
    if (!byId(`settings-panel-${tab}`)) return;
    settingsState.activeTab = tab;
    document.querySelectorAll('.settings-tab').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.settingsTab === tab);
    });
    ['personal', 'general', 'admin', 'root'].forEach((name) => {
        const panel = byId(`settings-panel-${name}`);
        if (panel) panel.classList.toggle('unshown', name !== tab);
    });
    document.querySelectorAll('[data-settings-subnav]').forEach((nav) => {
        nav.classList.toggle('unshown', nav.dataset.settingsSubnav !== tab);
    });
    renderActiveTab();
}

/**
 * 切换指定设置页内的子分区
 * @param {string} tab - 所属顶层标签页
 * @param {string} section - 子分区标识
 */
function setSettingsSection(tab, section) {
    const rootPanel = byId(`settings-panel-${tab}`);
    if (!rootPanel) return;
    const panel = rootPanel.querySelector(`[data-settings-panel="${section}"]`);
    if (!panel) return;
    settingsState.activeSections[tab] = section;
    rootPanel.querySelectorAll('[data-settings-panel]').forEach((item) => {
        item.classList.toggle('active', item === panel);
    });
    const subnav = document.querySelector(`[data-settings-subnav="${tab}"]`);
    if (subnav) {
        subnav.querySelectorAll('[data-settings-section]').forEach((item) => {
            item.classList.toggle('active', item.dataset.settingsSection === section);
        });
    }
}

function renderActiveTab() {
    const tab = settingsState.activeTab;
    if (tab === 'personal' || tab === 'general') {
        renderSettingsInfo(settingsState.session);
        renderGeneralSettings();
        setSettingsSection(tab, settingsState.activeSections[tab]);
    } else if (tab === 'admin') {
        if (!settingsState.adminLoaded) loadAdminUsers(settingsState.adminPage);
        else renderAdminUsers();
    } else if (tab === 'root') {
        if (!settingsState.serverSettings) loadRootSettings();
        else renderRootSettings();
    }
    hydrateIcons(document);
}

// ============================================================
// 用户管理（admin / root）
// ============================================================

async function loadAdminUsers(page = 1) {
    const listEl = byId('admin-user-list');
    if (listEl) listEl.innerHTML = `<div class="muted-text" style="padding:12px;">${escapeHtml(t('common.loading'))}</div>`;
    try {
        const res = await apiSecret('/auth/manage/list', { page: Number(page) || 1, page_size: 20 });
        if (!res || typeof res !== 'object' || Array.isArray(res) || !Array.isArray(res.users)) {
            throw new Error('admin.error.failed');
        }
        settingsState.adminUsers = res.users;
        settingsState.adminPagination = res.pagination || null;
        settingsState.adminPage = Number(res.pagination?.page) || Number(page) || 1;
        settingsState.adminLoaded = true;
        renderAdminUsers();
    } catch (err) {
        settingsState.adminLoaded = true;
        if (listEl) {
            listEl.innerHTML = `<div class="form-error" style="padding:10px;">${escapeHtml(describeError(err))}</div>`;
        }
    }
}

function statTag(stat) {
    const s = String(stat || 'user');
    const labelKey = `admin.statOption.${s}`;
    const translated = t(labelKey);
    const label = translated === labelKey ? s : translated;
    return `<span class="status-tag ${escapeHtml(s)}">${escapeHtml(label)}</span>`;
}

function renderAdminUsers() {
    const listEl = byId('admin-user-list');
    if (!listEl) return;
    const users = settingsState.adminUsers || [];
    if (!users.length) {
        listEl.innerHTML = `<div class="muted-text" style="padding:12px;">${escapeHtml(t('admin.noUsers'))}</div>`;
        renderAdminPagination();
        return;
    }
    const isRootOperator = settingsState.stat === 'root';
    const selfUid = Number(settingsState.session?.uid);
    listEl.innerHTML = `
        <table class="admin-table">
            <thead>
                <tr>
                    <th>UID</th>
                    <th>${escapeHtml(t('admin.username'))}</th>
                    <th>${escapeHtml(t('admin.auth'))}</th>
                    <th>${escapeHtml(t('admin.email'))}</th>
                    <th>${escapeHtml(t('admin.actions'))}</th>
                </tr>
            </thead>
            <tbody>
                ${users.map((u) => {
                    const uid = Number(u.uid);
                    const canManage = isRootOperator || ['user', 'banned'].includes(u.stat);
                    const isSelf = uid === selfUid;
                    const actions = [];
                    if (canManage) {
                        actions.push(`<button class="tfur-button small icon-text-btn" type="button" data-admin-action="edit" data-uid="${uid}"><span class="btn-icon" data-icon="edit" data-icon-size="16"></span><span>${escapeHtml(t('admin.edit'))}</span></button>`);
                        if (!isSelf) {
                            if (u.stat === 'banned') {
                                actions.push(`<button class="tfur-button small" type="button" data-admin-action="unban" data-uid="${uid}">${escapeHtml(t('admin.unban'))}</button>`);
                            } else {
                                actions.push(`<button class="tfur-button small" type="button" data-admin-action="ban" data-uid="${uid}">${escapeHtml(t('admin.ban'))}</button>`);
                            }
                            actions.push(`<button class="tfur-button small icon-text-btn" type="button" data-admin-action="delete" data-uid="${uid}"><span class="btn-icon" data-icon="delete" data-icon-size="16"></span><span>${escapeHtml(t('admin.delete'))}</span></button>`);
                        }
                    }
                    return `
                        <tr>
                            <td>${uid}</td>
                            <td>${escapeHtml(u.username || '')}${isSelf ? ` <span class="status-tag">${escapeHtml(t('group.you'))}</span>` : ''}</td>
                            <td>${statTag(u.stat)}</td>
                            <td>${escapeHtml(u.email || '')}</td>
                            <td class="admin-actions-cell">${actions.join('') || '<span class="muted-text">-</span>'}</td>
                        </tr>`;
                }).join('')}
            </tbody>
        </table>`;
    hydrateIcons(listEl);
    renderAdminPagination();
}

function renderAdminPagination() {
    const infoEl = byId('admin-page-info');
    const prevBtn = byId('admin-prev-page');
    const nextBtn = byId('admin-next-page');
    const p = settingsState.adminPagination;
    if (!p) {
        if (infoEl) infoEl.textContent = '';
        if (prevBtn) prevBtn.disabled = true;
        if (nextBtn) nextBtn.disabled = true;
        return;
    }
    const page = Number(p.page) || settingsState.adminPage || 1;
    const totalPages = Number(p.total_pages) || 1;
    const total = Number(p.total) || 0;
    if (infoEl) infoEl.textContent = t('admin.pageInfo', { page, totalPages, total });
    if (prevBtn) prevBtn.disabled = page <= 1;
    if (nextBtn) nextBtn.disabled = !p.has_more && page >= totalPages;
}

function hideUserForm() {
    settingsState.formMode = null;
    settingsState.editingUid = null;
    const wrap = byId('admin-user-form-wrap');
    if (wrap) wrap.classList.add('unshown');
    const errEl = byId('admin-form-error');
    if (errEl) errEl.textContent = '';
}

function populateAuthOptions(current) {
    const select = byId('admin-field-auth');
    if (!select) return;
    let options = settingsState.stat === 'root'
        ? ['user', 'banned', 'admin', 'root']
        : ['user', 'banned'];
    if (current && !options.includes(current)) options = [current, ...options];
    const selected = current || 'user';
    select.innerHTML = options.map((value) => {
        const labelKey = `admin.statOption.${value}`;
        const translated = t(labelKey);
        const label = translated === labelKey ? value : translated;
        return `<option value="${escapeHtml(value)}" ${value === selected ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    }).join('');
}

function openUserForm(user = null) {
    const wrap = byId('admin-user-form-wrap');
    if (!wrap) return;
    settingsState.formMode = user ? 'edit' : 'create';
    settingsState.editingUid = user ? Number(user.uid) : null;

    const titleEl = byId('admin-form-title');
    if (titleEl) {
        titleEl.textContent = user
            ? t('admin.editUserTitle', { name: user.username || `UID ${user.uid}` })
            : t('admin.newUserTitle');
    }
    byId('admin-field-username').value = user?.username || '';
    const pwdEl = byId('admin-field-password');
    pwdEl.value = '';
    pwdEl.placeholder = user ? t('admin.passwordKeep') : t('admin.passwordRequired');
    byId('admin-field-email').value = user?.email || '';
    byId('admin-field-sign').value = user?.personal_sign || '';
    byId('admin-field-intro').value = user?.introduction || '';
    populateAuthOptions(user?.stat || 'user');
    const errEl = byId('admin-form-error');
    if (errEl) errEl.textContent = '';
    wrap.classList.remove('unshown');
    byId('admin-field-username')?.focus();
}

async function saveUserForm() {
    const errEl = byId('admin-form-error');
    if (errEl) errEl.textContent = '';
    const username = byId('admin-field-username')?.value?.trim() || '';
    const password = byId('admin-field-password')?.value || '';
    const email = byId('admin-field-email')?.value?.trim() || '';
    const newAuth = byId('admin-field-auth')?.value || 'user';
    const sign = byId('admin-field-sign')?.value || '';
    const introduction = byId('admin-field-intro')?.value || '';

    try {
        if (settingsState.formMode === 'create') {
            if (!username || !password) throw new Error('admin.error.required');
            const payload = {
                username,
                target_password: password,
                new_auth: newAuth,
                sign,
                introduction,
            };
            if (email) payload.email = email;
            const res = await apiSecret('/auth/manage/create', payload);
            if (!isTrueValue(res)) throw new Error('admin.error.failed');
        } else if (settingsState.formMode === 'edit') {
            const payload = {
                change_uid: settingsState.editingUid,
                username,
                new_auth: newAuth,
                email,
                sign,
                introduction,
            };
            if (password) payload.target_password = password;
            const res = await apiSecret('/auth/manage/update', payload);
            if (!isTrueValue(res)) throw new Error('admin.error.failed');
        } else {
            return;
        }
        hideUserForm();
        await loadAdminUsers(settingsState.adminPage);
    } catch (err) {
        if (errEl) errEl.textContent = describeError(err);
    }
}

async function handleAdminUserAction(action, uid) {
    const user = settingsState.adminUsers.find((u) => Number(u.uid) === uid);
    if (action === 'edit') {
        if (user) openUserForm(user);
        return;
    }
    try {
        if (action === 'ban') {
            const ok = await UI.confirm(t('admin.ban'), t('admin.banConfirm', { name: user?.username || `UID ${uid}` }));
            if (!ok) return;
            const res = await apiSecret('/auth/manage/ban', { change_uid: uid });
            if (!isTrueValue(res)) throw new Error('admin.error.failed');
        } else if (action === 'unban') {
            const ok = await UI.confirm(t('admin.unban'), t('admin.unbanConfirm', { name: user?.username || `UID ${uid}` }));
            if (!ok) return;
            const res = await apiSecret('/auth/change_auth', { change_uid: uid, new_auth: 'user' });
            if (!isTrueValue(res)) throw new Error('admin.error.failed');
        } else if (action === 'delete') {
            const ok = await UI.confirm(t('admin.delete'), t('admin.deleteConfirm', { name: user?.username || `UID ${uid}` }));
            if (!ok) return;
            const res = await apiSecret('/auth/manage/delete', { change_uid: uid });
            if (!isTrueValue(res)) throw new Error('admin.error.failed');
        } else {
            return;
        }
        await loadAdminUsers(settingsState.adminPage);
    } catch (err) {
        await UI.uialert(t('common.error'), escapeHtml(describeError(err)));
    }
}

// ============================================================
// 服务器设置（root）
// ============================================================

async function loadRootSettings() {
    settingsState.rootError = '';
    settingsState.rootSuccess = '';
    try {
        const res = await apiSecret('/auth/server_settings/query', {});
        if (!res || typeof res !== 'object' || Array.isArray(res) || res.server_name === undefined) {
            throw new Error('admin.error.forbidden');
        }
        settingsState.serverSettings = res;
    } catch (err) {
        settingsState.serverSettings = null;
        settingsState.rootError = describeError(err);
    }
    renderRootSettings();
}

function renderRootSettings() {
    const form = byId('root-settings-form');
    const errEl = byId('root-settings-error');
    if (!form) return;
    if (!settingsState.serverSettings) {
        form.innerHTML = `<div class="muted-text">${escapeHtml(settingsState.rootError || t('common.loading'))}</div>`;
        if (errEl) {
            errEl.className = 'form-error';
            errEl.textContent = '';
        }
        return;
    }
    const s = settingsState.serverSettings;
    form.innerHTML = ROOT_FIELDS.map((field) => {
        const labelKey = `admin.setting.${field.key}`;
        const translated = t(labelKey);
        const label = translated === labelKey ? field.key : translated;
        const value = s[field.key];
        if (field.type === 'checkbox') {
            return `
                <div class="root-field checkbox-field">
                    <input type="checkbox" id="root-field-${field.key}" ${value ? 'checked' : ''}>
                    <label for="root-field-${field.key}">${escapeHtml(label)}</label>
                </div>`;
        }
        return `
            <div class="root-field">
                <label for="root-field-${field.key}">${escapeHtml(label)}</label>
                <input id="root-field-${field.key}" class="tfur-input" type="${field.type === 'number' ? 'number' : 'text'}" value="${escapeHtml(String(value ?? ''))}">
            </div>`;
    }).join('');
    if (errEl) {
        errEl.className = `form-error${settingsState.rootSuccess && !settingsState.rootError ? ' success' : ''}`;
        errEl.textContent = settingsState.rootError || settingsState.rootSuccess || '';
    }
}

async function saveRootSettings() {
    if (!settingsState.serverSettings) return;
    settingsState.rootError = '';
    settingsState.rootSuccess = '';
    try {
        const payload = {};
        for (const field of ROOT_FIELDS) {
            const el = byId(`root-field-${field.key}`);
            if (!el) continue;
            if (field.type === 'checkbox') {
                payload[field.key] = Boolean(el.checked);
            } else if (field.type === 'number') {
                const raw = String(el.value).trim();
                if (raw === '') continue;
                const num = Number(raw);
                if (!Number.isFinite(num)) throw new Error('admin.error.invalidNumber');
                payload[field.key] = Math.trunc(num);
            } else {
                const raw = String(el.value).trim();
                if (field.key === 'server_name' && !raw) throw new Error('admin.error.serverNameRequired');
                payload[field.key] = raw;
            }
        }
        const res = await apiSecret('/auth/server_settings/update', payload);
        if (!res || typeof res !== 'object' || Array.isArray(res) || res.server_name === undefined) {
            throw new Error('admin.error.failed');
        }
        settingsState.serverSettings = res;
        settingsState.rootSuccess = t('admin.settingsSaved');
        renderRootSettings();
    } catch (err) {
        settingsState.rootError = describeError(err);
        renderRootSettings();
    }
}

// ============================================================
// 初始化
// ============================================================

export async function initSettings() {
    bindGeneralSettingsEvents();

    const backBtn = byId('settings-back-btn');
    if (backBtn) {
        backBtn.onclick = () => {
            const session = settingsState.session;
            location.href = session && session.authenticated ? 'chat.html' : 'index.html';
        };
    }

    const logoutBtn = byId('settings-logout-btn');
    if (logoutBtn) {
        logoutBtn.onclick = async () => {
            const ok = await UI.confirm(t('settings.logout'), t('settings.logoutConfirm'));
            if (!ok) return;
            await clearSession();
            localStorage.removeItem('last_username');
            location.href = 'index.html';
        };
    }

    const tabs = byId('settings-tabs');
    if (tabs) {
        tabs.addEventListener('click', (e) => {
            const target = e.target;
            if (!(target instanceof Element)) return;
            const sectionBtn = target.closest('[data-settings-section]');
            if (sectionBtn) {
                const subnav = sectionBtn.closest('[data-settings-subnav]');
                const tab = subnav?.dataset.settingsSubnav || settingsState.activeTab;
                setSettingsSection(tab, sectionBtn.dataset.settingsSection);
                return;
            }
            const tabBtn = target.closest('.settings-tab');
            if (tabBtn && !tabBtn.classList.contains('unshown')) {
                setSettingsTab(tabBtn.dataset.settingsTab);
            }
        });
    }

    // 用户管理
    const newBtn = byId('admin-new-user-btn');
    if (newBtn) newBtn.onclick = () => openUserForm(null);
    const refreshBtn = byId('admin-refresh-btn');
    if (refreshBtn) refreshBtn.onclick = () => loadAdminUsers(settingsState.adminPage);
    const cancelBtn = byId('admin-cancel-user-btn');
    if (cancelBtn) cancelBtn.onclick = hideUserForm;
    const saveBtn = byId('admin-save-user-btn');
    if (saveBtn) saveBtn.onclick = saveUserForm;
    const listEl = byId('admin-user-list');
    if (listEl) {
        listEl.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-admin-action]');
            if (!btn) return;
            handleAdminUserAction(btn.dataset.adminAction, Number(btn.dataset.uid));
        });
    }
    const prevBtn = byId('admin-prev-page');
    if (prevBtn) {
        prevBtn.onclick = () => {
            const page = Number(settingsState.adminPagination?.page) || settingsState.adminPage || 1;
            if (page > 1) loadAdminUsers(page - 1);
        };
    }
    const nextBtn = byId('admin-next-page');
    if (nextBtn) {
        nextBtn.onclick = () => {
            const page = Number(settingsState.adminPagination?.page) || settingsState.adminPage || 1;
            loadAdminUsers(page + 1);
        };
    }

    // 服务器设置
    const rootRefresh = byId('root-refresh-btn');
    if (rootRefresh) rootRefresh.onclick = loadRootSettings;
    const rootSave = byId('root-save-btn');
    if (rootSave) rootSave.onclick = saveRootSettings;

    const session = await loadSession();
    settingsState.session = session;
    if (session && session.authenticated && session.uid !== null && session.uid !== undefined) {
        try {
            const profile = await apiPublic(`/auth/uid/${session.uid}`);
            if (profile && typeof profile === 'object' && profile.uid !== undefined) {
                settingsState.profile = profile;
                settingsState.stat = profile.stat || 'user';
            }
        } catch (err) {
            console.warn('获取当前用户信息失败:', err.message);
        }
    }
    updateTabVisibility();
    renderSettingsInfo(session);
    const requestedTab = new URLSearchParams(location.search).get('tab');
    const isAdminPage = document.body?.dataset?.page === 'admin';
    const fallbackTab = isAdminPage ? 'admin' : 'personal';
    const allowedTabs = ['personal', 'general', 'admin', 'root'];
    let initialTab = allowedTabs.includes(requestedTab) ? requestedTab : fallbackTab;
    if (!byId(`settings-panel-${initialTab}`)) initialTab = fallbackTab;
    if (initialTab === 'admin' && !['admin', 'root'].includes(settingsState.stat)) initialTab = 'personal';
    if (initialTab === 'root' && settingsState.stat !== 'root') initialTab = 'personal';
    setSettingsTab(initialTab);
    await hydrateIcons(document);

    if (!settingsState.localeBound) {
        settingsState.localeBound = true;
        onLocaleChange(() => {
            if (!byId('settings-card')) return;
            renderSettingsInfo(settingsState.session);
            updateTabVisibility();
            if (settingsState.activeTab === 'personal' || settingsState.activeTab === 'general') {
                renderGeneralSettings();
                setSettingsSection(settingsState.activeTab, settingsState.activeSections[settingsState.activeTab]);
            } else if (settingsState.activeTab === 'admin') {
                renderAdminUsers();
            } else if (settingsState.activeTab === 'root') {
                renderRootSettings();
            }
        });
    }
}

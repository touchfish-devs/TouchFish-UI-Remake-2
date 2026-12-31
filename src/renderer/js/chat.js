// src/renderer/js/chat.js
// chat.html 主控制器：私聊、群聊、论坛、通知与关于页
import { UI, escapeHtml, hydrateIcons } from './general_ui.js';
import { t, onLocaleChange } from '../i18n.js';
import { pinyin } from 'pinyin-pro';
import {
    loadSession, getSession, apiSecret, apiPublic, isTrueValue, uploadFile,
    uploadStickerFile, openExternal, errorToMessageKey, wsErrorKey, absoluteUrl,
    showDesktopNotification,
} from './tf_api.js';
import { getNotificationsEnabled, getMessageCacheEnabled } from './prefs.js';
import {
    renderMarkdown, renderInlineMarkdown, hydrateStickers, initMarkdownInteractions,
    stickerImageUrl, showMediaPreview, renderPinyin,
} from './markdown.js';
import {
    formatTime, formatDateTime, dateKey, formatFileSize, avatarHtml, avatarInnerHtml,
    parseUid, extractQuoteFromMeta, truncateText, renderPreviewText,
    parseGroupArrayRow, emptyGroupMeta, roleToNumber, roleLabel, hueForUid, initials,
} from './chat_utils.js';

/** 导航栏配置 */
const NAV_ITEMS = [
    { id: 'nav-chat', icon: 'chat', sidebar: 'chat-sidebar' },
    { id: 'nav-contacts', icon: 'people', sidebar: 'contacts-sidebar' },
    { id: 'nav-alert', icon: 'alert', sidebar: 'alert-sidebar' },
    { id: 'nav-admin', icon: 'shield_checkmark', sidebar: 'admin-sidebar' },
    { id: 'nav-forums', icon: 'chat_bubbles_question', sidebar: 'forums-sidebar' },
    { id: 'nav-info', icon: 'info', sidebar: 'info-sidebar' },
];

/** 关于页侧栏 */
const SIDEBAR_ABOUT = ['info-side-ver', 'info-side-license', 'info-side-credits'];
const ABOUT_TEMPLATES = {
    'info-side-ver': 'about-template-version',
    'info-side-license': 'about-template-license',
    'info-side-credits': 'about-template-credits',
};

/** 运行状态 */
const state = {
    session: null,
    serverInfo: null,
    me: { uid: null, username: '', stat: 'user' },
    wsState: 'disconnected',
    users: new Map(),
    failedUsers: new Set(),
    rooms: [],
    roomsById: new Map(),
    extraRooms: new Map(),
    activeRoomId: null,
    activeNav: null,
    messagesByRoom: new Map(),
    messageIndex: new Map(),
    /** 已开启拼音显示的消息键集合（roomId:mid） */
    showPinyin: new Set(),
    historyState: new Map(),
    pendingByClientMid: new Map(),
    unreadRooms: new Map(),
    typing: new Map(),
    typingSent: null,
    quoteTarget: null,
    mention: { candidates: null, loading: false, items: [], tokenStart: -1 },
    notifications: [],
    handledNotifications: new Set(),
    unreadNotifications: 0,
    selectedNotificationKey: null,
    groupMeta: new Map(),
    forums: [],
    activeForumId: null,
    activeForum: null,
    forumPosts: [],
    pinnedPid: null,
    activePostId: null,
    activePostData: null,
    forumSearchActive: false,
    activeModal: null,
    initializing: true,
    selfLoadedKey: null,
    sticker: {
        open: false,
        tab: 'mine',
        mine: null,
        mineIds: new Set(),
        selectedPackId: null,
        market: null,
        marketQuery: '',
        marketOrder: 'usage',
        created: null,
        loading: false,
        error: '',
    },
};

// ============================================================
// 基础辅助
// ============================================================

function byId(id) {
    return document.getElementById(id);
}

function bindClick(id, handler) {
    const el = byId(id);
    if (el) el.addEventListener('click', handler);
    else console.warn(`chat.js: 未找到元素 #${id}`);
}

function activeRoom() {
    return state.activeRoomId ? state.roomsById.get(state.activeRoomId) || null : null;
}

function registerUser(user) {
    if (!user || user.uid === undefined || user.uid === null) return;
    const uid = Number(user.uid);
    if (!Number.isFinite(uid)) return;
    const prev = state.users.get(uid) || {};
    state.users.set(uid, { ...prev, ...user, uid });
}

function getUserName(uid) {
    if (uid === null || uid === undefined) return t('chat.unknownUser');
    const n = Number(uid);
    if (Number.isFinite(n) && n === state.me.uid && state.me.username) return state.me.username;
    const user = state.users.get(n);
    if (user && user.username) return user.username;
    return `UID ${uid}`;
}

async function resolveUser(uid, force = false) {
    const n = Number(uid);
    if (!Number.isFinite(n)) return null;
    const cached = state.users.get(n);
    if (cached && cached.username && !force) return cached;
    if (state.failedUsers.has(n) && !force) return cached || null;
    try {
        const data = await apiPublic(`/auth/uid/${n}`);
        if (data && typeof data === 'object' && data.uid !== undefined && data.uid !== null) {
            registerUser({ ...data, uid: n });
            state.failedUsers.delete(n);
            return state.users.get(n);
        }
    } catch (err) {
        console.warn(`解析用户 ${uid} 失败:`, err.message);
    }
    state.failedUsers.add(n);
    return cached || null;
}

async function ensureUsers(uids) {
    const unique = [...new Set(uids.map(Number).filter((n) => Number.isFinite(n)))];
    await Promise.all(unique.map((n) => resolveUser(n)));
}

async function resolveMe() {
    try {
        const data = await apiPublic(`/auth/uid/${state.me.uid}`);
        if (data && typeof data === 'object' && data.uid !== undefined && data.uid !== null) {
            registerUser({ ...data, uid: state.me.uid });
            state.me.username = data.username || state.me.username;
            state.me.stat = data.stat || 'user';
        }
    } catch (err) {
        console.warn('获取当前用户信息失败:', err.message);
    }
    if (!state.me.username) state.me.username = `UID ${state.me.uid}`;
    const selfRoom = state.roomsById.get(getSelfRoomId());
    if (selfRoom) {
        selfRoom.username = state.me.username;
    }
    const reviewBtn = byId('btn-review-forums');
    const adminNav = byId('nav-admin');
    const rootSettingsBtn = byId('btn-root-settings');
    const isAdmin = ['admin', 'root'].includes(state.me.stat);
    if (adminNav) adminNav.classList.toggle('unshown', !isAdmin);
    if (reviewBtn) reviewBtn.classList.toggle('unshown', !isAdmin);
    const usersBtn = byId('btn-admin-users');
    if (usersBtn) usersBtn.classList.toggle('unshown', !isAdmin);
    if (rootSettingsBtn) rootSettingsBtn.classList.toggle('unshown', state.me.stat !== 'root');
    if (state.activeNav === 'nav-admin' && !isAdmin) {
        await setActiveNav('nav-chat');
    }
}

async function fetchServerInfo() {
    try {
        const info = await apiPublic('/info');
        if (info && typeof info === 'object' && !Array.isArray(info)) {
            state.serverInfo = info;
        }
    } catch (err) {
        console.warn('获取服务器信息失败:', err.message);
    }
}

function describeError(err) {
    const code = String(err?.message || err || '').trim();
    if (!code) return t('chat.error.unknown');
    if (/^(chat|contacts|group|forum|sticker|settings|admin)\./.test(code)) {
        return t(code);
    }
    const wsKey = wsErrorKey(code);
    if (wsKey !== 'chat.error.unknown') return t(wsKey);
    const key = errorToMessageKey(code);
    if (key !== 'chat.error.unknown') return t(key);
    return `${t('chat.error.unknown')} (${code})`;
}

async function showError(err) {
    await UI.uialert(t('common.error'), escapeHtml(describeError(err)));
}

async function showNotice(message) {
    await UI.uialert(t('common.notice'), escapeHtml(message));
}

/**
 * 生成桌面通知的消息摘要
 * @param {Object} msg
 * @returns {string}
 */
function notificationPreview(msg) {
    if (!msg) return '';
    if (isDeleted(msg)) return t('chat.msgRecalled');
    if (msg.content_type === 'file') {
        const name = msg.file_name || msg.file?.file_name || msg.file?.filename || '';
        return `${t('chat.filePrefix')} ${truncateText(name, 80)}`;
    }
    const raw = String(msg.content || '').trim();
    if (/^:[A-Za-z0-9_]+\+[A-Za-z0-9_-]+:$/.test(raw)) return t('sticker.button');
    return truncateText(raw.replace(/[`*_~>#]+/g, '').replace(/\s+/g, ' '), 120) || t('chat.noMessages');
}

/**
 * 处理桌面通知点击：打开对应会话或通知面板
 * @param {Object} data
 */
async function handleDesktopNotificationClick(data) {
    if (!data || typeof data !== 'object') return;
    if (data.roomId) {
        const roomId = String(data.roomId);
        if (!state.roomsById.has(roomId)) {
            await loadChatList();
        }
        if (state.roomsById.has(roomId)) {
            await setActiveNav('nav-chat');
            await selectRoom(roomId);
        }
        return;
    }
    if (data.action === 'alerts') {
        await setActiveNav('nav-alert');
        renderNotifications();
    }
}

function isDeleted(msg) {
    return Boolean(msg) && (msg.deleted === 1 || msg.deleted === true);
}

function getGidOfRoom(room) {
    if (!room) return null;
    if (room.room_type === 'group') return Number(room.partner_uid);
    if (typeof room.room_id === 'string' && room.room_id.startsWith('G')) return Number(room.room_id.slice(1));
    return null;
}

function roomTargetPrefix(room) {
    return room.room_type === 'group' ? `G${room.partner_uid}` : `U${room.partner_uid}`;
}

// ============================================================
// 与自己的私聊（本地存储）
// ============================================================

function isSelfRoom(room) {
    return Boolean(room)
        && room.room_type === 'direct'
        && Number(room.partner_uid) === Number(state.me.uid);
}

function getSelfRoomId() {
    return `U${state.me.uid}`;
}

function roomCacheKey(roomId) {
    const base = getSession().apiBase || state.session?.apiBase || '';
    return `TFUR_room_msgs_v1:${base}:${roomId}`;
}

/**
 * 从本机缓存恢复会话消息
 * @param {string} roomId
 * @returns {boolean}
 */
function loadRoomMessageCache(roomId) {
    if (!getMessageCacheEnabled() || state.messagesByRoom.has(roomId)) return false;
    try {
        const raw = localStorage.getItem(roomCacheKey(roomId));
        if (!raw) return false;
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return false;
        const messages = parsed.map((item) => normalizeHistoryMessage(item, roomId)).filter(Boolean);
        messages.forEach((msg) => {
            msg._roomId = roomId;
            msg.room_id = roomId;
            msg.status = 'sent';
            if (msg.mid !== null && msg.mid !== undefined) state.messageIndex.set(Number(msg.mid), msg);
        });
        messages.sort(compareMessages);
        state.messagesByRoom.set(roomId, messages);
        const hs = getHistoryState(roomId);
        hs.loaded = true;
        hs.loading = false;
        return messages.length > 0;
    } catch (err) {
        console.warn('读取聊天消息缓存失败:', err.message);
        return false;
    }
}

/**
 * 将会话消息保存到本机缓存
 * @param {string} roomId
 */
function saveRoomMessageCache(roomId) {
    if (!getMessageCacheEnabled()) return;
    try {
        const messages = (state.messagesByRoom.get(roomId) || []).slice(-500).map((msg) => ({
            mid: msg.mid,
            client_mid: msg.client_mid,
            sender_uid: msg.sender_uid,
            receiver_uid: msg.receiver_uid,
            group_id: msg.group_id,
            room_id: roomId,
            content: msg.content,
            content_type: msg.content_type,
            file_hash: msg.file_hash,
            file_name: msg.file_name,
            send_time: msg.send_time,
            quote: msg.quote,
            forwarded: msg.forwarded,
            deleted: msg.deleted,
            deleted_at: msg.deleted_at,
            deleted_by: msg.deleted_by,
            quote_preview: msg.quote_preview,
            forward_preview: msg.forward_preview,
            file: msg.file,
            mentioned_uids: msg.mentioned_uids || [],
        }));
        localStorage.setItem(roomCacheKey(roomId), JSON.stringify(messages));
    } catch (err) {
        console.warn('保存聊天消息缓存失败:', err.message);
    }
}

function selfStorageKey() {
    const base = getSession().apiBase || state.session?.apiBase || '';
    return `TFUR_self_msgs_v1:${base}:${state.me.uid}`;
}

function createSelfRoom() {
    const uid = Number(state.me.uid);
    const name = state.me.username || `UID ${uid}`;
    return {
        room_id: `U${uid}`,
        room_type: 'direct',
        partner_uid: uid,
        username: name,
        avatar: '',
        last_content: null,
        last_content_type: null,
        last_time: null,
        last_sender_uid: null,
        last_mid: null,
        last_deleted: false,
        last_deleted_at: null,
        last_file: null,
        is_friend: true,
        is_pinned: false,
        notify_level: null,
        is_self: true,
    };
}

function loadSelfMessages() {
    const key = selfStorageKey();
    if (state.selfLoadedKey === key) return state.messagesByRoom.get(getSelfRoomId()) || [];
    state.selfLoadedKey = key;
    const roomId = getSelfRoomId();
    let arr = [];
    try {
        const raw = localStorage.getItem(key);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                arr = parsed.map((item) => normalizeHistoryMessage(item, roomId)).filter(Boolean);
                arr.forEach((msg) => {
                    msg._roomId = roomId;
                    msg.room_id = roomId;
                    msg.status = 'sent';
                    if (msg.mid !== null && msg.mid !== undefined) {
                        state.messageIndex.set(Number(msg.mid), msg);
                    }
                });
                arr.sort(compareMessages);
            }
        }
    } catch (err) {
        console.warn('读取本地聊天记录失败:', err.message);
        arr = [];
    }
    state.messagesByRoom.set(roomId, arr);
    const hs = getHistoryState(roomId);
    hs.loaded = true;
    hs.loading = false;
    hs.hasMore = false;
    hs.lastSeq = 0;
    return arr;
}

function saveSelfMessages() {
    const key = selfStorageKey();
    const roomId = getSelfRoomId();
    const arr = state.messagesByRoom.get(roomId) || [];
    const trimmed = arr.slice(-500).map((m) => ({
        mid: m.mid,
        client_mid: m.client_mid,
        sender_uid: m.sender_uid,
        receiver_uid: m.receiver_uid,
        group_id: null,
        content: m.content,
        content_type: m.content_type,
        file_hash: m.file_hash,
        file_name: m.file_name,
        send_time: m.send_time,
        quote: m.quote,
        forwarded: m.forwarded,
        deleted: m.deleted,
        deleted_at: m.deleted_at,
        deleted_by: m.deleted_by,
        quote_preview: m.quote_preview,
        forward_preview: m.forward_preview,
        file: m.file,
        mentioned_uids: m.mentioned_uids || [],
    }));
    try {
        localStorage.setItem(key, JSON.stringify(trimmed));
    } catch (err) {
        console.warn('保存本地聊天记录失败:', err.message);
    }
}

function updateSelfRoomSummary(room) {
    if (!room) return;
    const arr = state.messagesByRoom.get(room.room_id) || [];
    const last = arr[arr.length - 1];
    if (last) {
        updateRoomLastMessage(room, last);
    } else {
        room.last_content = null;
        room.last_content_type = null;
        room.last_time = null;
        room.last_sender_uid = null;
        room.last_mid = null;
        room.last_deleted = false;
        room.last_deleted_at = null;
        room.last_file = null;
    }
}

function ensureSelfRoom() {
    loadSelfMessages();
    const roomId = getSelfRoomId();
    let room = state.roomsById.get(roomId);
    if (!room) {
        room = createSelfRoom();
        state.rooms.push(room);
        state.roomsById.set(roomId, room);
    }
    room.is_self = true;
    room.is_friend = true;
    room.username = state.me.username || room.username || `UID ${state.me.uid}`;
    updateSelfRoomSummary(room);
    return room;
}

function appendSelfMessage(room, draft) {
    ensureSelfRoom();
    const roomId = room.room_id;
    const arr = state.messagesByRoom.get(roomId) || [];
    const rand = Math.floor(Math.random() * 1000);
    const mid = Number(`${Date.now()}${String(rand).padStart(3, '0')}`);
    const msg = {
        mid,
        client_mid: draft.client_mid || makeClientMid(),
        sender_uid: state.me.uid,
        receiver_uid: state.me.uid,
        group_id: null,
        content: draft.content ?? '',
        content_type: draft.content_type === 'file' ? 'file' : 'plain',
        file_hash: draft.file_hash ?? null,
        file_name: draft.file_name ?? null,
        send_time: Date.now() / 1000,
        quote: Number.isFinite(Number(draft.quote)) ? Number(draft.quote) : -1,
        forwarded: Number.isFinite(Number(draft.forwarded)) ? Number(draft.forwarded) : -1,
        deleted: 0,
        deleted_at: null,
        deleted_by: null,
        quote_preview: draft.quote_preview ?? null,
        forward_preview: draft.forward_preview ?? null,
        file: draft.file ?? null,
        mentioned_uids: draft.mentioned_uids || [],
        room_id: roomId,
        room_seq: null,
        status: 'sent',
        error: null,
        _roomId: roomId,
    };
    arr.push(msg);
    arr.sort(compareMessages);
    state.messagesByRoom.set(roomId, arr);
    state.messageIndex.set(mid, msg);
    updateRoomLastMessage(room, msg);
    saveSelfMessages();
    renderRoomLists();
    renderContacts();
    if (state.activeRoomId === roomId) {
        renderMessages();
        scrollToBottom();
        updateRoomHeader();
    }
    return msg;
}

// ============================================================
// 贴图选择/管理面板
// ============================================================

const STICKER_IMAGE_TYPES = new Set(['png', 'jpg', 'jpeg', 'gif', 'bmp', 'svg', 'webp']);

function normalizeStickerItem(item) {
    if (!item || typeof item !== 'object') return null;
    return {
        id: item.id !== undefined && item.id !== null ? String(item.id) : '',
        pack_id: item.pack_id !== undefined && item.pack_id !== null ? String(item.pack_id) : '',
        slug: String(item.slug ?? ''),
        name: item.name ?? '',
        file_hash: String(item.file_hash ?? ''),
        file_type: String(item.file_type ?? '').toLowerCase(),
        size: Number(item.size) || 0,
    };
}

function normalizeStickerPack(pack) {
    if (!pack || typeof pack !== 'object') return null;
    const stickers = Array.isArray(pack.stickers)
        ? pack.stickers.map(normalizeStickerItem).filter(Boolean)
        : [];
    return {
        id: pack.id !== undefined && pack.id !== null ? String(pack.id) : '',
        creator_uid: pack.creator_uid !== undefined ? Number(pack.creator_uid) : null,
        name: String(pack.name ?? ''),
        description: String(pack.description ?? ''),
        prefix: String(pack.prefix ?? ''),
        icon_hash: pack.icon_hash || null,
        usage_count: Number(pack.usage_count) || 0,
        stickers,
    };
}

function stickerThumbHtml(hash, fileType, extraClass = '') {
    if (!hash) return `<span class="sticker-thumb-fallback">?</span>`;
    const type = String(fileType || '').toLowerCase();
    if (type && !STICKER_IMAGE_TYPES.has(type)) {
        return `<span class="sticker-thumb-fallback">${escapeHtml(type.toUpperCase())}</span>`;
    }
    return `<img class="${extraClass}" src="${escapeHtml(stickerImageUrl(hash))}" alt="" loading="lazy">`;
}

function updateStickerTabs() {
    const panel = byId('sticker-panel');
    if (!panel) return;
    panel.querySelectorAll('.sticker-tab').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.stickerTab === state.sticker.tab);
    });
}

function closeStickerPanel() {
    const panel = byId('sticker-panel');
    state.sticker.open = false;
    if (panel) panel.classList.add('unshown');
    const body = byId('sticker-panel-body');
    if (body) body.innerHTML = '';
}

function openStickerPanel() {
    const panel = byId('sticker-panel');
    if (!panel) return;
    hideMentionPopup();
    state.sticker.open = true;
    panel.classList.remove('unshown');
    updateStickerTabs();
    hydrateIcons(panel);
    loadStickerTab();
}

function toggleStickerPanel() {
    if (state.sticker.open) closeStickerPanel();
    else openStickerPanel();
}

async function loadStickerMine(force = false) {
    if (state.sticker.mine && !force) return state.sticker.mine;
    try {
        const data = await apiSecret('/sticker/mine', {});
        const list = Array.isArray(data) ? data : [];
        state.sticker.mine = list.map((entry) => {
            const pack = normalizeStickerPack(entry?.pack);
            if (!pack) return null;
            if (!pack.id && entry.pack_id) pack.id = String(entry.pack_id);
            return { pack_id: String(entry.pack_id ?? pack.id), order: Number(entry.order) || 0, pack };
        }).filter(Boolean).sort((a, b) => a.order - b.order);
        state.sticker.mineIds = new Set(state.sticker.mine.map((p) => p.pack_id));
        if (!state.sticker.selectedPackId
            || !state.sticker.mine.some((p) => p.pack_id === state.sticker.selectedPackId)) {
            state.sticker.selectedPackId = state.sticker.mine[0]?.pack_id || null;
        }
    } catch (err) {
        state.sticker.error = describeError(err);
        state.sticker.mine = state.sticker.mine || [];
    }
    return state.sticker.mine;
}

async function loadStickerMarket() {
    state.sticker.loading = true;
    state.sticker.error = '';
    renderStickerPanel();
    try {
        const data = await apiPublic('/sticker/market', {
            offset: 0,
            limit: 30,
            order: state.sticker.marketOrder || 'usage',
            query: state.sticker.marketQuery || '',
        });
        const items = data && Array.isArray(data.items) ? data.items : [];
        state.sticker.market = items.map(normalizeStickerPack).filter(Boolean);
    } catch (err) {
        state.sticker.error = describeError(err);
        state.sticker.market = [];
    } finally {
        state.sticker.loading = false;
    }
    renderStickerPanel();
}

async function loadStickerCreated(force = true) {
    if (state.sticker.created && !force) return state.sticker.created;
    try {
        const data = await apiSecret('/sticker/created', {});
        const items = Array.isArray(data) ? data
            : (data && Array.isArray(data.items) ? data.items : []);
        state.sticker.created = items.map(normalizeStickerPack).filter(Boolean);
    } catch (err) {
        state.sticker.error = describeError(err);
        state.sticker.created = state.sticker.created || [];
    }
    return state.sticker.created;
}

async function loadStickerTab() {
    const tab = state.sticker.tab;
    state.sticker.error = '';
    state.sticker.loading = true;
    renderStickerPanel();
    if (tab === 'mine') {
        await loadStickerMine(true);
    } else if (tab === 'market') {
        await loadStickerMine(false);
        await loadStickerMarket();
        return;
    } else if (tab === 'created') {
        await loadStickerCreated(true);
    }
    state.sticker.loading = false;
    renderStickerPanel();
}

function setStickerTab(tab) {
    if (!['mine', 'market', 'created'].includes(tab)) return;
    state.sticker.tab = tab;
    state.sticker.error = '';
    updateStickerTabs();
    loadStickerTab();
}

function renderStickerPanel() {
    const body = byId('sticker-panel-body');
    if (!body || !state.sticker.open) return;
    updateStickerTabs();

    if (state.sticker.loading) {
        body.innerHTML = `<div class="empty-hint">${escapeHtml(t('common.loading'))}</div>`;
        return;
    }
    if (state.sticker.error) {
        body.innerHTML = `<div class="empty-hint">${escapeHtml(state.sticker.error)}</div>`;
    }

    if (state.sticker.tab === 'mine') {
        renderStickerMineTab(body, Boolean(state.sticker.error));
    } else if (state.sticker.tab === 'market') {
        renderStickerMarketTab(body, Boolean(state.sticker.error));
    } else {
        renderStickerCreatedTab(body, Boolean(state.sticker.error));
    }
    hydrateIcons(body);
    hydrateStickers(body);
}

function renderStickerMineTab(body, appendMode) {
    const owned = state.sticker.mine || [];
    if (!owned.length) {
        if (!appendMode) {
            body.innerHTML = `<div class="empty-hint">${escapeHtml(t('sticker.noPacks'))}</div>`;
        }
        return;
    }
    const selectedId = state.sticker.selectedPackId || owned[0].pack_id;
    const selectedEntry = owned.find((p) => p.pack_id === selectedId) || owned[0];
    const selectedPack = selectedEntry.pack;

    const packTabs = owned.map((entry) => {
        const pack = entry.pack;
        const iconHash = pack.icon_hash || pack.stickers[0]?.file_hash || '';
        const iconType = pack.icon_hash ? 'png' : (pack.stickers[0]?.file_type || '');
        return `
            <button type="button" class="sticker-pack-tab${entry.pack_id === selectedId ? ' active' : ''}" data-pack-id="${escapeHtml(entry.pack_id)}">
                ${stickerThumbHtml(iconHash, iconType)}
                <span>${escapeHtml(pack.name || pack.prefix)}</span>
            </button>`;
    }).join('');

    const grid = selectedPack.stickers.length
        ? selectedPack.stickers.map((item) => `
            <button type="button" class="sticker-pick" title="${escapeHtml(item.name || item.slug)}"
                data-pack-prefix="${escapeHtml(selectedPack.prefix)}" data-slug="${escapeHtml(item.slug)}"
                data-hash="${escapeHtml(item.file_hash)}" data-type="${escapeHtml(item.file_type)}">
                ${stickerThumbHtml(item.file_hash, item.file_type)}
            </button>`).join('')
        : `<div class="empty-hint">${escapeHtml(t('sticker.packEmpty'))}</div>`;

    const html = `
        <div class="sticker-pack-row">${packTabs}</div>
        <div class="sticker-grid">${grid}</div>`;
    if (appendMode) body.innerHTML += html;
    else body.innerHTML = html;
}

function renderStickerMarketTab(body, appendMode) {
    const ownedIds = state.sticker.mineIds || new Set();
    const packs = state.sticker.market || [];
    const toolbar = `
        <div class="sticker-market-toolbar">
            <input id="sticker-market-search" class="tfur-input" type="text" value="${escapeHtml(state.sticker.marketQuery || '')}" placeholder="${escapeHtml(t('sticker.searchPlaceholder'))}">
            <select id="sticker-market-order">
                <option value="usage" ${state.sticker.marketOrder === 'usage' ? 'selected' : ''}>${escapeHtml(t('sticker.orderUsage'))}</option>
                <option value="date" ${state.sticker.marketOrder === 'date' ? 'selected' : ''}>${escapeHtml(t('sticker.orderDate'))}</option>
            </select>
            <button type="button" class="tfur-button small primary" data-action="sticker-market-search"><span class="btn-icon" data-icon="search" data-icon-size="16"></span></button>
        </div>`;

    const cards = packs.length ? packs.map((pack) => {
        const owned = ownedIds.has(pack.id);
        const previews = pack.stickers.slice(0, 12).map((item) => `
            <button type="button" class="sticker-pick" title="${escapeHtml(item.name || item.slug)}"
                data-pack-prefix="${escapeHtml(pack.prefix)}" data-slug="${escapeHtml(item.slug)}"
                data-hash="${escapeHtml(item.file_hash)}" data-type="${escapeHtml(item.file_type)}">
                ${stickerThumbHtml(item.file_hash, item.file_type)}
            </button>`).join('');
        return `
            <div class="sticker-pack-card">
                <div class="sticker-pack-card-head">
                    <div>
                        <div class="sticker-pack-title">${escapeHtml(pack.name)} <span class="sticker-pack-meta">:${escapeHtml(pack.prefix)}+</span></div>
                        <div class="sticker-pack-meta">${escapeHtml(t('sticker.usageCount', { count: pack.usage_count }))} · UID ${pack.creator_uid ?? '-'}</div>
                    </div>
                    <button type="button" class="tfur-button small${owned ? '' : ' primary'}" data-action="sticker-own" data-pack-id="${escapeHtml(pack.id)}" data-owned="${owned ? '1' : '0'}">${escapeHtml(owned ? t('sticker.removePack') : t('sticker.addPack'))}</button>
                </div>
                ${pack.description ? `<div class="sticker-pack-desc md-inline">${renderInlineMarkdown(pack.description)}</div>` : ''}
                <div class="sticker-grid">${previews || `<div class="empty-hint">${escapeHtml(t('sticker.packEmpty'))}</div>`}</div>
            </div>`;
    }).join('') : `<div class="empty-hint">${escapeHtml(t('sticker.marketEmpty'))}</div>`;

    const html = `${toolbar}<div class="sticker-pack-list">${cards}</div>`;
    if (appendMode) body.innerHTML += html;
    else body.innerHTML = html;
}

function renderStickerCreatedTab(body, appendMode) {
    const packs = state.sticker.created || [];
    const createForm = `
        <div class="sticker-create-form">
            <input id="sticker-new-name" class="tfur-input" type="text" placeholder="${escapeHtml(t('sticker.packName'))}">
            <input id="sticker-new-prefix" class="tfur-input" type="text" placeholder="${escapeHtml(t('sticker.packPrefix'))}">
            <input id="sticker-new-desc" class="tfur-input" type="text" placeholder="${escapeHtml(t('sticker.packDescription'))}">
            <button type="button" class="tfur-button small primary" data-action="sticker-create-pack"><span class="btn-icon" data-icon="add" data-icon-size="16"></span>${escapeHtml(t('sticker.createPack'))}</button>
        </div>`;

    const cards = packs.length ? packs.map((pack) => {
        const cells = pack.stickers.map((item) => `
            <div class="sticker-item-cell">
                <button type="button" class="sticker-pick" title="${escapeHtml(item.name || item.slug)}"
                    data-pack-prefix="${escapeHtml(pack.prefix)}" data-slug="${escapeHtml(item.slug)}">
                    ${stickerThumbHtml(item.file_hash, item.file_type)}
                </button>
                <span class="sticker-item-name">${escapeHtml(item.name || item.slug)}</span>
                <button type="button" class="sticker-item-delete" title="${escapeHtml(t('sticker.deleteSticker'))}"
                    data-action="sticker-delete-item" data-pack-id="${escapeHtml(pack.id)}" data-sticker-id="${escapeHtml(item.id)}">
                    <span class="btn-icon" data-icon="delete" data-icon-size="16"></span>
                </button>
            </div>`).join('');
        return `
            <div class="sticker-pack-card">
                <div class="sticker-pack-card-head">
                    <div>
                        <div class="sticker-pack-title">${escapeHtml(pack.name)} <span class="sticker-pack-meta">:${escapeHtml(pack.prefix)}+</span></div>
                        <div class="sticker-pack-meta">${escapeHtml(t('sticker.stickerCount', { count: pack.stickers.length }))}</div>
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        <button type="button" class="tfur-button small primary" data-action="sticker-add-item" data-pack-id="${escapeHtml(pack.id)}"><span class="btn-icon" data-icon="add" data-icon-size="16"></span>${escapeHtml(t('sticker.addSticker'))}</button>
                        <button type="button" class="tfur-button small" data-action="sticker-delete-pack" data-pack-id="${escapeHtml(pack.id)}"><span class="btn-icon" data-icon="delete" data-icon-size="16"></span>${escapeHtml(t('sticker.deletePack'))}</button>
                    </div>
                </div>
                ${pack.description ? `<div class="sticker-pack-desc md-inline">${renderInlineMarkdown(pack.description)}</div>` : ''}
                <div class="sticker-grid">${cells || `<div class="empty-hint">${escapeHtml(t('sticker.packEmpty'))}</div>`}</div>
            </div>`;
    }).join('') : `<div class="empty-hint">${escapeHtml(t('sticker.noCreatedPacks'))}</div>`;

    const html = `${createForm}<div class="sticker-pack-list">${cards}</div>`;
    if (appendMode) body.innerHTML += html;
    else body.innerHTML = html;
}

function insertTextAtCursor(text) {
    const input = byId('message-input');
    if (!input) return;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    input.value = `${input.value.slice(0, start)}${text}${input.value.slice(end)}`;
    const cursor = start + text.length;
    input.setSelectionRange(cursor, cursor);
    input.focus();
    updateInputHint();
    notifyTyping();
}

function insertStickerCode(prefix, slug) {
    if (!prefix || !slug) return;
    insertTextAtCursor(`:${prefix}+${slug}:`);
    closeStickerPanel();
}

async function handleStickerPanelAction(dataset, el) {
    const action = dataset.action;
    if (action === 'sticker-market-search') {
        const searchInput = byId('sticker-market-search');
        const orderSelect = byId('sticker-market-order');
        if (searchInput) state.sticker.marketQuery = searchInput.value.trim();
        if (orderSelect) state.sticker.marketOrder = orderSelect.value;
        state.sticker.loading = true;
        renderStickerPanel();
        await loadStickerMarket();
        return;
    }
    if (action === 'sticker-own') {
        const packId = dataset.packId;
        const currentlyOwned = dataset.owned === '1';
        try {
            const res = await apiSecret('/sticker/ownership', { pack_id: packId, owned: !currentlyOwned });
            if (!res || res.success !== true) throw new Error('API_ERROR');
            await loadStickerMine(true);
            if (state.sticker.tab === 'market') await loadStickerMarket();
            else renderStickerPanel();
        } catch (err) {
            await showError(err);
        }
        return;
    }
    if (action === 'sticker-create-pack') {
        const name = byId('sticker-new-name')?.value?.trim() || '';
        const prefix = byId('sticker-new-prefix')?.value?.trim() || '';
        const description = byId('sticker-new-desc')?.value?.trim() || '';
        if (!name || !prefix) {
            await showNotice(t('sticker.namePrefixRequired'));
            return;
        }
        try {
            const res = await apiSecret('/sticker/pack/create', { name, prefix, description });
            if (!res || res.success !== true) {
                throw new Error((res && res.error) || 'API_ERROR');
            }
            await loadStickerMine(true);
            await loadStickerCreated(true);
            renderStickerPanel();
        } catch (err) {
            await showError(describeStickerError(err));
        }
        return;
    }
    if (action === 'sticker-delete-pack') {
        const packId = dataset.packId;
        const ok = await UI.confirm(t('sticker.deletePack'), t('sticker.deletePackConfirm'));
        if (!ok) return;
        try {
            const res = await apiSecret('/sticker/pack/delete', { pack_id: packId });
            if (!res || res.success !== true) throw new Error('API_ERROR');
            await loadStickerMine(true);
            await loadStickerCreated(true);
            renderStickerPanel();
        } catch (err) {
            await showError(err);
        }
        return;
    }
    if (action === 'sticker-delete-item') {
        const packId = dataset.packId;
        const stickerId = dataset.stickerId;
        const ok = await UI.confirm(t('sticker.deleteSticker'), t('sticker.deleteStickerConfirm'));
        if (!ok) return;
        try {
            const res = await apiSecret('/sticker/item/delete', { pack_id: packId, sticker_id: stickerId });
            if (!res || res.success !== true) throw new Error('API_ERROR');
            await loadStickerMine(true);
            await loadStickerCreated(true);
            renderStickerPanel();
        } catch (err) {
            await showError(err);
        }
        return;
    }
    if (action === 'sticker-add-item') {
        const pack = (state.sticker.created || []).find((p) => p.id === dataset.packId);
        if (pack) openAddStickerModal(pack);
        return;
    }
    void el;
}

function describeStickerError(err) {
    const code = String(err?.message || err || '');
    const map = {
        invalid_request: 'sticker.error.invalidRequest',
        conflict: 'sticker.error.conflict',
        forbidden: 'sticker.error.forbidden',
        file_not_owned: 'sticker.error.fileNotOwned',
        unsupported_sticker_type: 'sticker.error.unsupportedType',
        sticker_too_large: 'sticker.error.tooLarge',
        limit_reached: 'sticker.error.limitReached',
        file_unavailable: 'sticker.error.fileUnavailable',
    };
    if (map[code]) return new Error(map[code]);
    return err;
}

function openAddStickerModal(pack) {
    const modal = openModal(t('sticker.addSticker'), { wide: false });
    let uploaded = null;
    modal.bodyEl.innerHTML = `
        <div class="form-field"><label>${escapeHtml(t('sticker.slugLabel'))}</label><input id="add-sticker-slug" class="tfur-input" type="text" placeholder="smile"></div>
        <div class="form-field"><label>${escapeHtml(t('sticker.displayNameLabel'))}</label><input id="add-sticker-name" class="tfur-input" type="text"></div>
        <div class="form-field">
            <label>${escapeHtml(t('sticker.fileLabel'))}</label>
            <div style="display:flex;align-items:center;gap:8px;">
                <button class="tfur-button small" type="button" id="add-sticker-file-btn"><span class="btn-icon" data-icon="attach" data-icon-size="16"></span>${escapeHtml(t('sticker.chooseFile'))}</button>
                <span id="add-sticker-file-name" class="muted-text">${escapeHtml(t('sticker.noFileChosen'))}</span>
            </div>
        </div>
        <div class="form-error" id="add-sticker-error"></div>`;
    hydrateIcons(modal.bodyEl);

    const fileBtn = byId('add-sticker-file-btn');
    if (fileBtn) {
        fileBtn.onclick = async () => {
            let filePath = null;
            try { filePath = await window.electronAPI.selectFile(); } catch { return; }
            if (!filePath) return;
            UI.showLoading(t('chat.uploading'));
            try {
                uploaded = await uploadStickerFile(filePath);
                const nameEl = byId('add-sticker-file-name');
                if (nameEl) nameEl.textContent = uploaded.sticker?.file_name || filePath.split(/[\\/]/).pop() || '';
            } catch (err) {
                await showError(describeStickerError(err));
            } finally {
                UI.hideLoading();
            }
        };
    }

    addModalButton(modal.actionsEl, t('ui.cancel'), { onClick: closeModal });
    addModalButton(modal.actionsEl, t('sticker.add'), {
        primary: true,
        onClick: async () => {
            const slug = byId('add-sticker-slug')?.value?.trim() || '';
            const name = byId('add-sticker-name')?.value?.trim() || '';
            const errEl = byId('add-sticker-error');
            if (!slug) {
                if (errEl) errEl.textContent = t('sticker.slugRequired');
                return;
            }
            if (!uploaded || !uploaded.hash) {
                if (errEl) errEl.textContent = t('sticker.fileRequired');
                return;
            }
            try {
                const res = await apiSecret('/sticker/item/create', {
                    pack_id: pack.id,
                    slug,
                    name: name || undefined,
                    file_hash: uploaded.hash,
                    size: Number(uploaded.sticker?.size) || 0,
                });
                if (!res || res.success !== true) {
                    throw new Error((res && res.error) || 'API_ERROR');
                }
                closeModal();
                await loadStickerMine(true);
                await loadStickerCreated(true);
                renderStickerPanel();
            } catch (err) {
                const mapped = describeStickerError(err);
                if (errEl) {
                    errEl.textContent = /^sticker\./.test(mapped.message || '')
                        ? t(mapped.message)
                        : describeError(mapped);
                }
            }
        },
    });
}

// ============================================================
// 模态框
// ============================================================

function closeModal() {
    if (!state.activeModal) return;
    document.removeEventListener('keydown', state.activeModal.onKey);
    try { state.activeModal.overlay.remove(); } catch { /* ignore */ }
    state.activeModal = null;
}

/**
 * 打开通用模态框
 * @param {string} title
 * @param {{ wide?: boolean }} [options]
 * @returns {{overlay: HTMLElement, modal: HTMLElement, titleEl: HTMLElement, bodyEl: HTMLElement, actionsEl: HTMLElement, close: Function}}
 */
function openModal(title, options = {}) {
    closeModal();
    const overlay = document.createElement('div');
    overlay.className = 'tfur-modal-overlay';
    const modal = document.createElement('div');
    modal.className = `tfur-modal${options.wide ? ' wide' : ''}`;
    const titleEl = document.createElement('div');
    titleEl.className = 'tfur-modal-title';
    titleEl.textContent = title;
    const bodyEl = document.createElement('div');
    bodyEl.className = 'tfur-modal-body';
    const actionsEl = document.createElement('div');
    actionsEl.className = 'tfur-modal-actions';
    modal.append(titleEl, bodyEl, actionsEl);
    overlay.appendChild(modal);
    overlay.addEventListener('mousedown', (e) => {
        if (e.target === overlay) closeModal();
    });
    const onKey = (e) => {
        if (e.key === 'Escape') closeModal();
    };
    document.addEventListener('keydown', onKey);
    byId('modal-root').appendChild(overlay);
    state.activeModal = { overlay, modal, titleEl, bodyEl, actionsEl, onKey, close: closeModal };
    return state.activeModal;
}

function addModalButton(container, text, options = {}) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `tfur-button${options.primary ? ' primary' : ''}`;
    btn.textContent = text;
    if (options.id) btn.id = options.id;
    btn.addEventListener('click', options.onClick || (() => {}));
    container.appendChild(btn);
    return btn;
}

// ============================================================
// 导航与关于页
// ============================================================

async function loadNavIcons(activeId = null) {
    const all = [...NAV_ITEMS, { id: 'nav-settings', icon: 'settings' }];
    await Promise.all(all.map(async (item) => {
        const key = item.id.replace('nav-', '');
        const iconEl = byId(`nav-icon-${key}`);
        if (!iconEl) return;
        const mode = activeId === item.id ? 'filled' : 'regular';
        const svg = await UI.getIcon(item.icon, 24, mode);
        if (svg) iconEl.innerHTML = svg;
    }));
}

function updateDetailVisibility() {
    const aboutMain = document.querySelector('.about-main');
    const chatMain = document.querySelector('.chat-main');
    const forumMain = document.querySelector('.forum-main');
    const adminMain = byId('admin-main');
    const notifyMain = byId('notify-main');
    const unselected = byId('detail-background');
    const nav = state.activeNav;

    const showAbout = nav === 'nav-info';
    const showForum = nav === 'nav-forums' && state.activeForumId !== null;
    const showChat = ['nav-chat', 'nav-contacts'].includes(nav) && Boolean(state.activeRoomId);
    const showAdmin = nav === 'nav-admin' && ['admin', 'root'].includes(state.me.stat);
    const showNotify = nav === 'nav-alert';

    if (aboutMain) aboutMain.classList.toggle('unshown', !showAbout);
    if (forumMain) forumMain.classList.toggle('unshown', !showForum);
    if (chatMain) chatMain.classList.toggle('unshown', !showChat);
    if (adminMain) adminMain.classList.toggle('unshown', !showAdmin);
    if (notifyMain) notifyMain.classList.toggle('unshown', !showNotify);
    if (unselected) unselected.classList.toggle('unshown', showAbout || showForum || showChat || showAdmin || showNotify);
}

async function setActiveNav(activeId) {
    if (activeId === 'nav-admin' && !['admin', 'root'].includes(state.me.stat)) return;
    state.activeNav = activeId;
    const background = byId('background');
    if (background) background.classList.add('unshown');

    NAV_ITEMS.forEach((item) => {
        const el = byId(item.id);
        const sidebarEl = byId(item.sidebar);
        const isActive = item.id === activeId;
        if (el) el.classList.toggle('active', isActive);
        if (sidebarEl) {
            sidebarEl.classList.toggle('active', isActive);
            sidebarEl.classList.toggle('unshown', !isActive);
        }
    });

    updateDetailVisibility();
    await loadNavIcons(activeId);
}

async function renderAboutPanel(activeId) {
    const contentEl = byId('about-content');
    const titleEl = byId('current-about-title');
    if (!contentEl || !titleEl) return;

    const activeEl = byId(activeId);
    const label = activeEl?.textContent?.trim() || t('chat.info');
    titleEl.textContent = label;
    SIDEBAR_ABOUT.forEach((id) => {
        const el = byId(id);
        if (el) el.classList.toggle('active', id === activeId);
    });

    const templateId = ABOUT_TEMPLATES[activeId] || ABOUT_TEMPLATES['info-side-ver'];
    const template = byId(templateId);
    if (!(template instanceof HTMLTemplateElement)) {
        console.error(`关于页模板未找到: ${templateId}`);
        return;
    }
    const content = template.content.cloneNode(true);
    const appName = content.querySelector('[data-about-app-name]');
    if (appName) appName.textContent = t('app.name');
    const appVersion = content.querySelector('[data-about-version]');
    if (appVersion) {
        let ver = 'unknown';
        try { ver = await window.electronAPI.getAppVer() || 'unknown'; } catch { /* ignore */ }
        appVersion.textContent = ver;
    }
    contentEl.replaceChildren(content);
}

// ============================================================
// 会话列表
// ============================================================

function sortRooms(rooms) {
    return [...rooms].sort((a, b) => {
        const pa = a.is_pinned ? 1 : 0;
        const pb = b.is_pinned ? 1 : 0;
        if (pa !== pb) return pb - pa;
        const ta = Number(a.last_time) || 0;
        const tb = Number(b.last_time) || 0;
        return tb - ta;
    });
}

function roomDisplayName(room) {
    if (!room) return '';
    if (room.room_type === 'direct') {
        if (Number(room.partner_uid) === Number(state.me.uid)) {
            return state.me.username || room.username || `UID ${room.partner_uid}`;
        }
        const user = state.users.get(Number(room.partner_uid));
        if (user && user.username) return user.username;
        return room.username || getUserName(room.partner_uid);
    }
    const meta = state.groupMeta.get(Number(room.partner_uid));
    return meta?.settings?.groupname || room.username || `Group ${room.partner_uid}`;
}

function roomPreviewText(room) {
    if (!room.last_time && (room.last_mid === null || room.last_mid === undefined)) {
        return t('chat.noMessages');
    }
    if (room.last_deleted) return t('chat.msgRecalled');
    if (room.last_content_type === 'file') {
        const name = room.last_file?.file_name || room.last_file?.filename || room.last_content || '';
        return `${t('chat.filePrefix')} ${name}`;
    }
    return room.last_content || '';
}

function renderRoomItem(room) {
    const name = roomDisplayName(room);
    const unread = state.unreadRooms.get(room.room_id) || 0;
    const isGroup = room.room_type === 'group';
    const activeCls = room.room_id === state.activeRoomId ? ' active' : '';
    const offlineCls = (!isGroup && room.is_friend === false) ? ' offline' : '';
    const pinFlag = room.is_pinned
        ? '<span class="room-pin-flag" data-icon="pin" data-icon-size="12" data-icon-mode="filled" aria-label="置顶"></span>'
        : '';
    const muteFlag = Number(room.notify_level) === 2
        ? `<span class="room-mute-flag">${escapeHtml(t('chat.muteShort'))}</span>` : '';
    const unreadHtml = unread > 0
        ? `<span class="room-unread">${unread > 99 ? '99+' : unread}</span>` : '';
    return `
        <div class="room-item${activeCls}${offlineCls}" data-room-id="${escapeHtml(room.room_id)}">
            ${avatarHtml(name, { uid: room.partner_uid, group: isGroup, small: false })}
            <div class="room-item-body">
                <div class="room-item-top">
                    <div class="room-item-name">${escapeHtml(name)}${muteFlag}</div>
                    <div class="room-item-time">${escapeHtml(formatTime(room.last_time))}${pinFlag}</div>
                </div>
                <div class="room-item-bottom">
                    <div class="room-item-preview md-inline">${renderInlineMarkdown(roomPreviewText(room))}</div>
                    ${unreadHtml}
                </div>
            </div>
        </div>`;
}

function renderRoomLists() {
    const direct = sortRooms(state.rooms.filter((r) => r.room_type === 'direct'));
    const groups = sortRooms(state.rooms.filter((r) => r.room_type === 'group'));
    const contactList = byId('contact-list');
    const groupList = byId('group-list');
    if (contactList) {
        contactList.innerHTML = direct.length
            ? direct.map(renderRoomItem).join('')
            : `<div class="empty-hint">${escapeHtml(t('chat.noConversation'))}</div>`;
        hydrateIcons(contactList, 14);
        hydrateStickers(contactList);
    }
    if (groupList) {
        groupList.innerHTML = groups.length
            ? groups.map(renderRoomItem).join('')
            : `<div class="empty-hint">${escapeHtml(t('chat.noGroup'))}</div>`;
        hydrateIcons(groupList, 14);
        hydrateStickers(groupList);
    }
}

function updateBadges() {
    let chatTotal = 0;
    for (const count of state.unreadRooms.values()) chatTotal += count;
    const friendRequests = state.notifications.filter((n) => isPendingFriendRequest(n)).length;

    const setBadge = (id, count) => {
        const el = byId(id);
        if (!el) return;
        if (count > 0) {
            el.textContent = count > 99 ? '99+' : String(count);
            el.classList.remove('unshown');
        } else {
            el.textContent = '';
            el.classList.add('unshown');
        }
    };
    setBadge('badge-chat', chatTotal);
    setBadge('badge-contacts', friendRequests);
    setBadge('badge-alert', state.unreadNotifications);
}

async function loadChatList() {
    try {
        const data = await apiSecret('/chat/list', {});
        if (!Array.isArray(data)) {
            if (typeof data === 'string' && data.toLowerCase().includes('false')) {
                throw new Error('auth_failed');
            }
            ensureSelfRoom();
            renderRoomLists();
            renderContacts();
            updateBadges();
            return;
        }
        state.rooms = data.map((room) => {
            const copy = { ...room };
            copy.room_id = String(copy.room_id);
            copy.partner_uid = Number(copy.partner_uid);
            copy.room_type = copy.room_type === 'group' ? 'group' : 'direct';
            copy.is_pinned = Boolean(copy.is_pinned);
            return copy;
        });
        state.roomsById = new Map(state.rooms.map((r) => [r.room_id, r]));
        state.rooms.forEach((room) => {
            if (room.room_type === 'direct' && room.username) {
                registerUser({ uid: room.partner_uid, username: room.username });
            }
        });
        // 合并临时房间（例如资料页发起的聊天）
        for (const [extraId, extraRoom] of [...state.extraRooms.entries()]) {
            if (state.roomsById.has(extraId)) {
                state.extraRooms.delete(extraId);
            } else {
                state.rooms.push(extraRoom);
                state.roomsById.set(extraId, extraRoom);
            }
        }
        // 合并与自己的私聊（本地存储）
        ensureSelfRoom();
        // 清理不存在的房间未读数
        for (const roomId of [...state.unreadRooms.keys()]) {
            if (!state.roomsById.has(roomId)) state.unreadRooms.delete(roomId);
        }
        // 如果当前房间已不存在（例如被踢出群聊），关闭聊天视图
        if (state.activeRoomId && !state.roomsById.has(state.activeRoomId)) {
            state.activeRoomId = null;
            state.quoteTarget = null;
            renderQuoteBar();
            updateDetailVisibility();
            updateRoomHeader();
        }
        renderRoomLists();
        renderContacts();
        renderFriendRequests();
        if (state.activeRoomId) {
            updateRoomHeader();
            updateInputState();
        }
        updateBadges();
    } catch (err) {
        console.error('加载会话列表失败:', err);
        try {
            ensureSelfRoom();
            renderRoomLists();
            renderContacts();
            updateBadges();
        } catch (innerErr) {
            console.warn('恢复本地会话列表失败:', innerErr);
        }
    }
}

// ============================================================
// 消息规范化与缓存
// ============================================================

function normalizeHistoryMessage(raw, roomId) {
    if (!raw || typeof raw !== 'object') return null;
    let groupId = null;
    if (raw.group_id !== undefined && raw.group_id !== null && Number(raw.group_id) !== 0) {
        groupId = Number(raw.group_id);
    } else if (typeof roomId === 'string' && roomId.startsWith('G')) {
        groupId = Number(roomId.slice(1));
    }
    let senderUid = null;
    if (raw.sender_uid !== undefined && raw.sender_uid !== null) senderUid = Number(raw.sender_uid);
    else senderUid = parseUid(raw.sender);

    const quoteNum = Number(raw.quote);
    const forwardedNum = Number(raw.forwarded);
    const seqNum = raw.room_seq !== undefined && raw.room_seq !== null ? Number(raw.room_seq) : null;

    return {
        mid: raw.mid !== undefined && raw.mid !== null ? Number(raw.mid) : null,
        client_mid: raw.client_mid ?? null,
        sender_uid: Number.isFinite(senderUid) ? senderUid : null,
        receiver_uid: raw.receiver_uid !== undefined && raw.receiver_uid !== null ? Number(raw.receiver_uid) : null,
        group_id: groupId,
        content: raw.content ?? null,
        content_type: raw.content_type === 'file' ? 'file' : 'plain',
        file_hash: raw.file_hash ?? null,
        file_name: raw.file_name ?? raw.file?.file_name ?? raw.file?.filename ?? null,
        send_time: Number(raw.send_time) || Date.now() / 1000,
        quote: Number.isFinite(quoteNum) ? quoteNum : -1,
        forwarded: Number.isFinite(forwardedNum) ? forwardedNum : -1,
        deleted: raw.deleted === true || Number(raw.deleted) === 1 ? 1 : 0,
        deleted_at: raw.deleted_at ?? null,
        deleted_by: raw.deleted_by ?? raw.deleted_by_uid ?? null,
        quote_preview: raw.quote_preview ?? null,
        forward_preview: raw.forward_preview ?? null,
        file: raw.file ?? null,
        mentioned_uids: Array.isArray(raw.mentioned_uids) ? raw.mentioned_uids : [],
        room_id: roomId,
        room_seq: Number.isFinite(seqNum) ? seqNum : null,
        status: 'sent',
        _roomId: roomId,
    };
}

function normalizePushMessage(push) {
    if (!push || typeof push !== 'object') return null;
    const isFile = push.event === 'message.file' || push.content_type === 'file';
    let roomId = typeof push.room_id === 'string' && push.room_id ? push.room_id : '';
    if (typeof roomId === 'string' && /^\d+$/.test(roomId)) roomId = `U${roomId}`;
    if (!roomId && push.group_id !== undefined && push.group_id !== null) {
        roomId = `G${push.group_id}`;
    }
    const senderUid = parseUid(push.sender ?? push.sender_id);
    const groupId = push.group_id !== undefined && push.group_id !== null
        ? Number(push.group_id)
        : (roomId.startsWith('G') ? Number(roomId.slice(1)) : null);

    let quote = extractQuoteFromMeta(push.meta);
    if (push.quote !== undefined && push.quote !== null && Number.isFinite(Number(push.quote))) {
        quote = Number(push.quote);
    }

    const fileHash = isFile ? (push.file_hash || (typeof push.content === 'string' ? push.content : '') || null) : null;
    let receiverUid = null;
    if (groupId === null && roomId.startsWith('U')) {
        const other = Number(roomId.slice(1));
        receiverUid = senderUid === state.me.uid ? other : state.me.uid;
    }

    const seqNum = push.room_seq !== undefined && push.room_seq !== null ? Number(push.room_seq) : null;
    return {
        mid: push.mid !== undefined && push.mid !== null ? Number(push.mid) : null,
        client_mid: push.client_mid ?? null,
        sender_uid: Number.isFinite(senderUid) ? senderUid : null,
        receiver_uid: receiverUid,
        group_id: groupId,
        content: isFile ? (fileHash || '') : (push.content ?? ''),
        content_type: isFile ? 'file' : 'plain',
        file_hash: fileHash,
        file_name: push.file?.file_name ?? push.file_name ?? null,
        send_time: Number(push.title) || Number(push.send_time) || Date.now() / 1000,
        quote,
        forwarded: Number.isFinite(Number(push.forwarded)) ? Number(push.forwarded) : -1,
        deleted: 0,
        deleted_at: null,
        deleted_by: null,
        quote_preview: push.quote_preview ?? null,
        forward_preview: push.forward_preview ?? null,
        file: push.file ?? null,
        mentioned_uids: Array.isArray(push.mentioned_uids) ? push.mentioned_uids : [],
        room_id: roomId,
        room_seq: Number.isFinite(seqNum) ? seqNum : null,
        mentioned_me: Boolean(push.mentions_me),
        should_alert: push.should_alert === undefined ? true : Boolean(push.should_alert),
        status: 'sent',
        _roomId: roomId,
    };
}

function compareMessages(a, b) {
    const ma = Number.isFinite(a.mid) ? a.mid : Number.MAX_SAFE_INTEGER;
    const mb = Number.isFinite(b.mid) ? b.mid : Number.MAX_SAFE_INTEGER;
    if (ma !== mb) return ma - mb;
    const sa = Number(a.room_seq) || 0;
    const sb = Number(b.room_seq) || 0;
    if (sa !== sb) return sa - sb;
    return (Number(a.send_time) || 0) - (Number(b.send_time) || 0);
}

/**
 * 插入或合并一条消息
 * @param {string} roomId
 * @param {Object} msg
 * @returns {{message: Object, isNew: boolean}|null}
 */
function insertMessage(roomId, msg) {
    if (!msg || !roomId) return null;
    let arr = state.messagesByRoom.get(roomId);
    if (!arr) {
        arr = [];
        state.messagesByRoom.set(roomId, arr);
    }
    const idx = arr.findIndex((m) => (
        (msg.mid !== null && msg.mid !== undefined && m.mid !== null && Number(m.mid) === Number(msg.mid))
        || (msg.client_mid && m.client_mid && m.client_mid === msg.client_mid)
    ));
    if (idx >= 0) {
        const existing = arr[idx];
        const preservedRoom = existing._roomId || roomId;
        Object.assign(existing, msg, { _roomId: preservedRoom, room_id: roomId });
        if (existing.mid !== null && existing.mid !== undefined) {
            state.messageIndex.set(Number(existing.mid), existing);
        }
        saveRoomMessageCache(roomId);
        return { message: existing, isNew: false };
    }
    msg._roomId = roomId;
    if (msg.room_id !== roomId) msg.room_id = roomId;
    arr.push(msg);
    arr.sort(compareMessages);
    if (msg.mid !== null && msg.mid !== undefined) {
        state.messageIndex.set(Number(msg.mid), msg);
    }
    saveRoomMessageCache(roomId);
    return { message: msg, isNew: true };
}

function getHistoryState(roomId) {
    let hs = state.historyState.get(roomId);
    if (!hs) {
        hs = { loaded: false, loading: false, hasMore: true, lastSeq: 0 };
        state.historyState.set(roomId, hs);
    }
    return hs;
}

function previewFromLocalMessage(mid) {
    const m = state.messageIndex.get(Number(mid));
    if (!m) return null;
    return {
        mid: m.mid,
        sender_uid: m.sender_uid,
        content_type: m.content_type,
        content: m.content_type === 'plain' ? truncateText(m.content || '', 240) : null,
        file_hash: m.file_hash,
        file_name: m.file_name || m.file?.file_name || m.file?.filename || null,
        deleted: m.deleted,
        deleted_at: m.deleted_at,
        file: m.file,
    };
}

function buildQuotePreview(quoteMid) {
    if (!Number.isFinite(Number(quoteMid)) || Number(quoteMid) < 0) return null;
    return previewFromLocalMessage(Number(quoteMid));
}

function updateRoomLastMessage(room, msg) {
    if (!room || !msg) return;
    room.last_content = isDeleted(msg) ? null : (msg.content ?? null);
    room.last_content_type = msg.content_type || 'plain';
    room.last_time = msg.send_time || Date.now() / 1000;
    room.last_sender_uid = msg.sender_uid ?? null;
    room.last_mid = msg.mid ?? null;
    room.last_deleted = isDeleted(msg);
    room.last_deleted_at = msg.deleted_at || null;
    room.last_file = (msg.content_type === 'file' && !isDeleted(msg))
        ? (msg.file || (msg.file_hash ? { hash: msg.file_hash, file_name: msg.file_name || msg.file_hash } : null))
        : null;
}

function createMinimalRoom(roomId, msg = {}) {
    if (roomId.startsWith('G')) {
        const gid = Number(roomId.slice(1));
        return {
            room_id: roomId,
            room_type: 'group',
            partner_uid: gid,
            username: `Group ${gid}`,
            avatar: '',
            is_friend: false,
            is_pinned: false,
            notify_level: null,
            last_time: msg.send_time || null,
            last_mid: msg.mid ?? null,
        };
    }
    const uid = Number(roomId.slice(1));
    return {
        room_id: roomId,
        room_type: 'direct',
        partner_uid: uid,
        username: getUserName(uid),
        avatar: '',
        is_friend: true,
        is_pinned: false,
        notify_level: null,
        last_time: msg.send_time || null,
        last_mid: msg.mid ?? null,
    };
}

// ============================================================
// 历史消息 / 同步
// ============================================================

async function loadHistory(roomId, { beforeMid = 0, append = false } = {}) {
    const room = state.roomsById.get(roomId);
    if (!room) return;
    if (isSelfRoom(room)) {
        loadSelfMessages();
        const hs = getHistoryState(roomId);
        hs.loaded = true;
        hs.loading = false;
        hs.hasMore = false;
        if (state.activeRoomId === roomId) {
            renderMessages();
            scrollToBottom();
        }
        return;
    }
    const hs = getHistoryState(roomId);
    if (hs.loading) return;

    const container = byId('messages-container');
    const prevHeight = container ? container.scrollHeight : 0;
    const prevTop = container ? container.scrollTop : 0;

    hs.loading = true;
    if (state.activeRoomId === roomId) renderMessages();

    const body = { before_mid: Number(beforeMid) || 0, limit: 50 };
    if (room.room_type === 'group') body.group_id = Number(room.partner_uid);
    else body.target_uid = Number(room.partner_uid);

    try {
        const res = await apiSecret('/message/history', body);
        if (!Array.isArray(res)) {
            hs.hasMore = false;
            hs.loaded = true;
            return;
        }
        let maxSeq = hs.lastSeq || 0;
        for (const raw of res) {
            const msg = normalizeHistoryMessage(raw, roomId);
            if (!msg) continue;
            insertMessage(roomId, msg);
            if (Number.isFinite(msg.room_seq) && msg.room_seq > maxSeq) maxSeq = msg.room_seq;
            if (Number.isFinite(msg.sender_uid)) {
                // 群成员名字通常由 ensureGroupMeta 提供，这里仅保证缓存里有占位
            }
        }
        hs.lastSeq = Math.max(hs.lastSeq || 0, maxSeq);
        hs.loaded = true;
        if (append) {
            if (res.length < 50) hs.hasMore = false;
        } else {
            hs.hasMore = res.length >= 50;
        }
    } catch (err) {
        console.warn('加载历史消息失败:', err.message);
        hs.loaded = true;
        if (!append) hs.hasMore = false;
        if (state.activeRoomId === roomId) renderMessages();
        showError(err);
    } finally {
        hs.loading = false;
        if (state.activeRoomId === roomId) {
            renderMessages();
            if (append && container) {
                container.scrollTop = prevTop + (container.scrollHeight - prevHeight);
            } else {
                scrollToBottom();
            }
            if (room.room_type === 'group') {
                ensureGroupMeta(room.partner_uid).then(() => {
                    if (state.activeRoomId === roomId) {
                        updateRoomHeader();
                        renderMessages();
                    }
                });
            }
        }
    }
}

async function syncRoom(roomId) {
    if (roomId === getSelfRoomId()) return;
    const hs = getHistoryState(roomId);
    if (!hs.loaded) return;
    if (hs.syncing) return;
    hs.syncing = true;
    let cursor = hs.lastSeq || 0;
    let changed = false;
    try {
        for (let guard = 0; guard < 10; guard += 1) {
            let res;
            try {
                res = await apiSecret('/message/sync', { room_id: roomId, last_seq: cursor, limit: 200 });
            } catch (err) {
                console.warn('同步消息失败:', err.message);
                break;
            }
            if (!res || typeof res !== 'object' || Array.isArray(res) || !Array.isArray(res.messages)) break;
            for (const raw of res.messages) {
                const msg = normalizeHistoryMessage(raw, roomId);
                if (!msg) continue;
                insertMessage(roomId, msg);
                changed = true;
                if (Number.isFinite(msg.room_seq) && msg.room_seq > cursor) cursor = msg.room_seq;
            }
            const currentSeq = Number(res.current_seq) || 0;
            if (!res.has_more) {
                hs.lastSeq = Math.max(hs.lastSeq || 0, cursor, currentSeq);
                break;
            }
            if (!res.messages.length) {
                hs.lastSeq = Math.max(hs.lastSeq || 0, cursor);
                break;
            }
            hs.lastSeq = Math.max(hs.lastSeq || 0, cursor);
        }
        hs.lastSeq = Math.max(hs.lastSeq || 0, cursor);
    } finally {
        hs.syncing = false;
    }
    if (changed) {
        const room = state.roomsById.get(roomId);
        const arr = state.messagesByRoom.get(roomId) || [];
        if (room && arr.length) updateRoomLastMessage(room, arr[arr.length - 1]);
        renderRoomLists();
        if (state.activeRoomId === roomId) {
            renderMessages();
            scrollToBottom();
        }
    }
}

async function ensureGroupMeta(gid, force = false) {
    const gidNum = Number(gid);
    if (!Number.isFinite(gidNum)) return emptyGroupMeta(gidNum);
    let meta = state.groupMeta.get(gidNum);
    if (meta && meta.loaded && !force) return meta;
    if (!meta) {
        meta = emptyGroupMeta(gidNum);
        state.groupMeta.set(gidNum, meta);
    }
    try {
        const res = await apiSecret('/group/members', { gid: gidNum });
        if (res && typeof res === 'object' && !Array.isArray(res) && Array.isArray(res.members)) {
            meta.members = res.members;
            meta.settings = res.settings && typeof res.settings === 'object' ? res.settings : {};
            res.members.forEach((m) => {
                registerUser({ uid: Number(m.uid), username: m.username });
            });
            const meMember = res.members.find((m) => Number(m.uid) === state.me.uid);
            meta.myRole = meMember ? roleToNumber(meMember.role) : 0;
            meta.loaded = true;
            state.groupMeta.set(gidNum, meta);
            if (meta.settings.groupname) {
                const room = state.roomsById.get(`G${gidNum}`);
                if (room) room.username = meta.settings.groupname;
            }
        }
    } catch (err) {
        console.warn('获取群信息失败:', err.message);
    }
    return meta;
}

function getGroupMetaSync(gid) {
    return state.groupMeta.get(Number(gid)) || emptyGroupMeta(Number(gid));
}

// ============================================================
// 消息渲染
// ============================================================

function isNearBottom() {
    const container = byId('messages-container');
    if (!container) return true;
    return container.scrollHeight - container.scrollTop - container.clientHeight < 120;
}

function scrollToBottom() {
    const container = byId('messages-container');
    if (!container) return;
    container.scrollTop = container.scrollHeight;
}

function canRecallMessage(msg) {
    if (!msg || msg.mid === null || msg.mid === undefined || isDeleted(msg)) return false;
    if (msg.sender_uid === state.me.uid) return true;
    if (['admin', 'root'].includes(state.me.stat)) return true;
    const room = activeRoom();
    if (room && room.room_type === 'group') {
        const meta = getGroupMetaSync(room.partner_uid);
        if (meta.myRole >= 1) return true;
    }
    return false;
}

function canPinMessage() {
    const room = activeRoom();
    if (!room || room.room_type !== 'group') return false;
    return getGroupMetaSync(room.partner_uid).myRole >= 1;
}

/**
 * 生成消息拼音显示状态键
 * @param {Object} msg
 * @returns {string}
 */
function pinyinKeyForMessage(msg) {
    if (!msg) return '';
    const roomId = msg.room_id || state.activeRoomId || '';
    const idPart = msg.mid !== null && msg.mid !== undefined
        ? `m:${msg.mid}`
        : `c:${msg.client_mid || ''}`;
    return `${roomId}:${idPart}`;
}

/**
 * 判断消息是否可显示拼音
 * @param {Object} msg
 * @returns {boolean}
 */
function canShowPinyin(msg) {
    return Boolean(msg)
        && !isDeleted(msg)
        && msg.content_type !== 'file'
        && String(msg.content || '').trim().length > 0;
}

/**
 * 当前消息是否已开启拼音显示
 * @param {Object} msg
 * @returns {boolean}
 */
function isPinyinShown(msg) {
    return Boolean(msg) && state.showPinyin.has(pinyinKeyForMessage(msg));
}

function renderMessageHtml(msg) {
    const own = msg.sender_uid === state.me.uid;
    const deleted = isDeleted(msg);
    const name = getUserName(msg.sender_uid);
    const isFile = msg.content_type === 'file';

    let forwardHtml = '';
    const forwardPreview = msg.forward_preview
        || (Number(msg.forwarded) >= 0 ? previewFromLocalMessage(msg.forwarded) : null);
    if (Number(msg.forwarded) >= 0 || forwardPreview) {
        const fSender = forwardPreview ? getUserName(forwardPreview.sender_uid) : '';
        const fText = renderPreviewText(forwardPreview);
        forwardHtml = `<div class="message-forward md-inline">${escapeHtml(t('chat.forwardFrom', { name: fSender || `#${msg.forwarded}` }))}: ${renderInlineMarkdown(fText)}</div>`;
    }

    let quoteHtml = '';
    const quotePreview = msg.quote_preview
        || (Number(msg.quote) >= 0 ? previewFromLocalMessage(msg.quote) : null);
    if (Number(msg.quote) >= 0 || quotePreview) {
        const qSender = quotePreview ? getUserName(quotePreview.sender_uid) : `#${msg.quote}`;
        const qText = quotePreview ? renderPreviewText(quotePreview) : t('chat.previewUnavailable');
        quoteHtml = `<div class="message-quote md-inline">${escapeHtml(t('chat.replyTo', { name: qSender }))}: ${renderInlineMarkdown(qText)}</div>`;
    }

    let bodyHtml = '';
    if (deleted) {
        bodyHtml = `<div class="message-bubble deleted">${escapeHtml(t('chat.msgRecalled'))}</div>`;
    } else if (isFile) {
        const file = msg.file || {};
        const fileName = msg.file_name || file.file_name || file.filename || t('chat.fileFallback');
        const fileSize = formatFileSize(file.size);
        const fileUrl = file.download_url || (msg.file_hash ? `/file/get_file/${msg.file_hash}` : '');
        const extRaw = (file.extension || fileName.match(/\.([^.]+)$/)?.[1] || '').replace(/^\./, '');
        const extLabel = (extRaw || 'FILE').toUpperCase().slice(0, 5);
        const previewType = ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg'].includes(extRaw.toLowerCase())
            ? 'image'
            : ['mp4', 'webm', 'ogg', 'mov', 'm4v'].includes(extRaw.toLowerCase())
                ? 'video'
                : '';
        bodyHtml = `
            <div class="file-card">
                <div class="file-card-icon">${escapeHtml(extLabel)}</div>
                <div class="file-card-info">
                    <div class="file-card-name">${escapeHtml(fileName)}</div>
                    <div class="file-card-size">${escapeHtml(fileSize || (msg.file_hash ? msg.file_hash.slice(0, 12) : ''))}</div>
                </div>
                ${previewType && fileUrl ? `<button class="tfur-button small" data-action="preview-media" data-url="${escapeHtml(fileUrl)}" data-media-type="${previewType}">${escapeHtml(t(previewType === 'image' ? 'chat.previewImage' : 'chat.previewVideo'))}</button>` : ''}
                ${fileUrl ? `<button class="tfur-button small" data-action="download-file" data-url="${escapeHtml(fileUrl)}">${escapeHtml(t('chat.download'))}</button>` : ''}
            </div>`;
    } else {
        const pinyinHtml = canShowPinyin(msg) && isPinyinShown(msg)
            ? renderPinyin(msg.content || '')
            : '';
        bodyHtml = `<div class="message-bubble md-content">${renderMarkdown(msg.content || '')}${pinyinHtml}</div>`;
    }

    let statusHtml = '';
    if (msg.status === 'sending') {
        statusHtml = `<div class="message-status">${escapeHtml(t('chat.sending'))}</div>`;
    } else if (msg.status === 'failed') {
        const raw = String(msg.error || '');
        const wsKey = wsErrorKey(raw);
        const errKey = wsKey !== 'chat.error.unknown' ? wsKey : errorToMessageKey(raw);
        statusHtml = `<div class="message-status failed" data-action="retry" data-client-mid="${escapeHtml(msg.client_mid || '')}">${escapeHtml(t('chat.sendFailed'))}: ${escapeHtml(t(errKey))}</div>`;
    }

    let actionsHtml = '';
    if (msg.mid !== null && msg.mid !== undefined && !deleted) {
        const midAttr = escapeHtml(String(msg.mid));
        actionsHtml += `<button class="message-action-btn" data-action="reply" data-mid="${midAttr}">${escapeHtml(t('chat.reply'))}</button>`;
        actionsHtml += `<button class="message-action-btn" data-action="forward" data-mid="${midAttr}">${escapeHtml(t('chat.forward'))}</button>`;
        if (canRecallMessage(msg)) {
            actionsHtml += `<button class="message-action-btn" data-action="recall" data-mid="${midAttr}">${escapeHtml(t('chat.recall'))}</button>`;
        }
        if (canPinMessage()) {
            actionsHtml += `<button class="message-action-btn" data-action="pin-message" data-mid="${midAttr}">${escapeHtml(t('chat.pinMessage'))}</button>`;
        }
    }

    const midStr = msg.mid !== null && msg.mid !== undefined ? String(msg.mid) : '';
    return `
        <div class="message-row${own ? ' own' : ''}" data-mid="${escapeHtml(midStr)}" data-client-mid="${escapeHtml(msg.client_mid || '')}">
            ${avatarHtml(name, { uid: msg.sender_uid })}
            <div class="message-body">
                <div class="message-meta">
                    <span>${escapeHtml(name)}</span>
                    <span>${escapeHtml(formatTime(msg.send_time))}</span>
                </div>
                ${forwardHtml}
                ${quoteHtml}
                ${bodyHtml}
                ${statusHtml}
                ${actionsHtml ? `<div class="message-actions">${actionsHtml}</div>` : ''}
            </div>
        </div>`;
}

function renderMessages() {
    const container = byId('messages-container');
    if (!container) return;
    const room = activeRoom();
    if (!room) {
        container.innerHTML = '';
        return;
    }
    const roomId = room.room_id;
    const arr = state.messagesByRoom.get(roomId) || [];
    const hs = getHistoryState(roomId);

    let html = '';
    if (hs.hasMore && hs.loaded) {
        html += `<button class="tfur-button small load-more-btn" data-action="load-more">${escapeHtml(t('chat.loadMore'))}</button>`;
    }
    if (hs.loading) {
        html += `<div class="system-notice">${escapeHtml(t('common.loading'))}</div>`;
    }
    if (!arr.length && hs.loaded && !hs.loading) {
        html += `<div class="empty-hint" style="text-align:center;">${escapeHtml(t('chat.noMessages'))}</div>`;
    }
    if (room.room_type === 'group') {
        const meta = getGroupMetaSync(room.partner_uid);
        if (meta.myRole === 0 && meta.loaded) {
            // 普通成员也允许发言，无需提示
        }
    }

    let lastDate = '';
    arr.forEach((msg) => {
        const dk = dateKey(msg.send_time);
        if (dk && dk !== lastDate) {
            html += `<div class="date-divider">${escapeHtml(formatDateTime(msg.send_time).slice(0, 10) || dk)}</div>`;
            lastDate = dk;
        }
        html += renderMessageHtml(msg);
    });
    container.innerHTML = html;
    hydrateStickers(container);
    hydrateIcons(container);
}

let activeMessageContextMenu = null;

function closeMessageContextMenu() {
    if (!activeMessageContextMenu) return;
    activeMessageContextMenu.remove();
    activeMessageContextMenu = null;
    document.removeEventListener('click', closeMessageContextMenu);
    document.removeEventListener('keydown', handleMessageContextMenuKeydown);
    document.removeEventListener('scroll', closeMessageContextMenu, true);
    window.removeEventListener('resize', closeMessageContextMenu);
}

function handleMessageContextMenuKeydown(event) {
    if (event.key === 'Escape') closeMessageContextMenu();
}

/**
 * 根据右键的消息行查找对应消息对象
 * @param {Element} row
 * @returns {Object|null}
 */
function findMessageForRow(row) {
    if (!row) return null;
    const midRaw = row.dataset.mid;
    if (midRaw !== undefined && midRaw !== '') {
        const midNum = Number(midRaw);
        if (Number.isFinite(midNum)) {
            const byIndex = state.messageIndex.get(midNum);
            if (byIndex) return byIndex;
        }
    }
    const clientMid = row.dataset.clientMid || '';
    const arr = state.messagesByRoom.get(state.activeRoomId) || [];
    return arr.find((m) => String(m.mid ?? '') === String(midRaw)
        || (clientMid && String(m.client_mid || '') === clientMid)) || null;
}

/**
 * 把文本写入系统剪贴板
 * @param {string} text
 * @returns {Promise<void>}
 */
async function copyTextToClipboard(text) {
    if (!text) return;
    try {
        if (window.electronAPI?.clipboardWrite) {
            await window.electronAPI.clipboardWrite(String(text));
            return;
        }
    } catch (err) {
        console.warn('写入剪贴板失败:', err);
    }
    try {
        await navigator.clipboard.writeText(String(text));
    } catch (err) {
        console.warn('写入剪贴板失败:', err);
    }
}

/**
 * 获取消息行可复制的文本（优先当前选区）
 * @param {Element} row
 * @param {Object|null} msg
 * @param {string} selectedText
 * @returns {string}
 */
function getMessageCopyText(row, msg, selectedText) {
    if (selectedText) return selectedText;
    const bubble = row?.querySelector('.message-bubble, .file-card');
    const rendered = bubble?.innerText?.trim();
    if (rendered) return rendered;
    return String(msg?.content || '').trim();
}

/**
 * 选中一条消息的全部文本
 * @param {Element} row
 */
function selectMessageRowText(row) {
    if (!row) return;
    const target = row.querySelector('.message-bubble, .file-card') || row;
    try {
        const range = document.createRange();
        range.selectNodeContents(target);
        const selection = window.getSelection();
        if (!selection) return;
        selection.removeAllRanges();
        selection.addRange(range);
    } catch (err) {
        console.warn('选中消息文本失败:', err);
    }
}

/**
 * 切换某条消息的拼音显示并局部重渲染
 * @param {Object|null} msg
 */
function toggleMessagePinyin(msg) {
    if (!msg || !canShowPinyin(msg)) return;
    const key = pinyinKeyForMessage(msg);
    if (state.showPinyin.has(key)) state.showPinyin.delete(key);
    else state.showPinyin.add(key);
    const container = byId('messages-container');
    const scrollTop = container ? container.scrollTop : 0;
    renderMessages();
    if (container) container.scrollTop = scrollTop;
}

function showMessageContextMenu(event, row) {
    const availableActions = [...row.querySelectorAll('.message-action-btn')]
        .filter((button) => ['reply', 'forward', 'recall'].includes(button.dataset.action));
    const msg = findMessageForRow(row);
    const canPinyin = canShowPinyin(msg);
    if (!availableActions.length && !canPinyin) return;
    event.preventDefault();
    closeMessageContextMenu();

    const selectedText = (() => {
        try {
            const selection = window.getSelection();
            return selection && !selection.isCollapsed ? selection.toString() : '';
        } catch {
            return '';
        }
    })();

    const menu = document.createElement('div');
    menu.className = 'message-context-menu';
    menu.setAttribute('role', 'menu');
    // 避免点击菜单时清除当前文本选区
    menu.addEventListener('mousedown', (e) => e.preventDefault());

    const addItem = (label, handler, opts = {}) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.setAttribute('role', 'menuitem');
        if (opts.action) item.dataset.action = opts.action;
        item.textContent = label;
        item.addEventListener('click', (clickEvent) => {
            clickEvent.stopPropagation();
            closeMessageContextMenu();
            handler();
        });
        menu.appendChild(item);
        return item;
    };
    const addSeparator = () => {
        const sep = document.createElement('div');
        sep.className = 'message-context-menu-sep';
        sep.setAttribute('role', 'separator');
        menu.appendChild(sep);
    };

    // 基础编辑操作：复制、全选
    addItem(t('contextMenu.copy'), () => {
        copyTextToClipboard(getMessageCopyText(row, msg, selectedText));
    }, { action: 'copy' });
    addItem(t('contextMenu.selectAll'), () => {
        selectMessageRowText(row);
    }, { action: 'select-all' });

    if (availableActions.length) {
        addSeparator();
        availableActions.forEach((actionButton) => {
            addItem(actionButton.textContent.trim(), () => {
                if (actionButton.isConnected) actionButton.click();
            }, { action: actionButton.dataset.action });
        });
    }

    if (canPinyin) {
        addSeparator();
        addItem(t(isPinyinShown(msg) ? 'chat.hidePinyin' : 'chat.showPinyin'), () => {
            toggleMessagePinyin(msg);
        }, { action: 'toggle-pinyin' });
    }

    document.body.appendChild(menu);

    const bounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(event.clientX, window.innerWidth - bounds.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(event.clientY, window.innerHeight - bounds.height - 8))}px`;
    activeMessageContextMenu = menu;
    document.addEventListener('click', closeMessageContextMenu);
    document.addEventListener('keydown', handleMessageContextMenuKeydown);
    document.addEventListener('scroll', closeMessageContextMenu, true);
    window.addEventListener('resize', closeMessageContextMenu);
}

// ============================================================
// 发送消息
// ============================================================

function makeClientMid() {
    return `c${state.me.uid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function canSendInRoom(room) {
    if (!room) return false;
    if (room.room_type === 'direct' && room.is_friend === false) return false;
    return true;
}

function updateInputState() {
    const room = activeRoom();
    const input = byId('message-input');
    const sendBtn = byId('btn-send');
    const attachBtn = byId('btn-attach');
    const hint = byId('input-hint');
    if (!input || !sendBtn || !attachBtn) return;

    const canSend = Boolean(room) && canSendInRoom(room);
    input.disabled = !canSend;
    sendBtn.disabled = !canSend;
    attachBtn.disabled = !canSend;

    if (!room) {
        input.value = '';
        if (hint) hint.textContent = '';
        return;
    }
    if (!canSend) {
        if (hint) hint.textContent = t('chat.notFriendHint');
        return;
    }
    const maxLen = Number(state.serverInfo?.max_message_length) || 10000;
    if (hint) hint.textContent = `${input.value.length}/${maxLen}`;
}

function updateInputHint() {
    const input = byId('message-input');
    const hint = byId('input-hint');
    if (!input || !hint) return;
    const room = activeRoom();
    if (!room || !canSendInRoom(room)) return;
    const maxLen = Number(state.serverInfo?.max_message_length) || 10000;
    hint.textContent = `${input.value.length}/${maxLen}`;
}

function renderQuoteBar() {
    const bar = byId('quote-bar');
    const textEl = byId('quote-bar-text');
    if (!bar || !textEl) return;
    if (!state.quoteTarget) {
        bar.classList.add('unshown');
        textEl.textContent = '';
        return;
    }
    const q = state.quoteTarget;
    const name = getUserName(q.sender_uid);
    const preview = renderPreviewText({
        sender_uid: q.sender_uid,
        content_type: q.content_type,
        content: q.content,
        file_hash: q.file_hash,
        file_name: q.file_name || q.file?.file_name,
        deleted: q.deleted,
        deleted_at: q.deleted_at,
        file: q.file,
    });
    textEl.textContent = `${t('chat.replyingTo', { name })}: ${preview}`;
    bar.classList.remove('unshown');
}

function setQuoteTarget(msg) {
    state.quoteTarget = msg;
    renderQuoteBar();
    const input = byId('message-input');
    if (input) input.focus();
}

function wsSendRaw(payload) {
    return window.electronAPI.wsSend(payload);
}

async function wsSend(payload) {
    const res = await wsSendRaw(payload);
    if (!res || !res.success) throw new Error(res?.error || 'WS_SEND_FAILED');
    return res;
}

function clearPendingEntry(entry) {
    if (!entry) return;
    if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
    }
    if (state.pendingByClientMid.get(entry.optimistic.client_mid) === entry) {
        state.pendingByClientMid.delete(entry.optimistic.client_mid);
    }
}

function finishPendingEntry(entry, mid) {
    const optimistic = entry.optimistic;
    if (entry.timer) clearTimeout(entry.timer);
    state.pendingByClientMid.delete(optimistic.client_mid);
    if (mid !== null && mid !== undefined) {
        optimistic.mid = Number(mid);
        state.messageIndex.set(Number(mid), optimistic);
    }
    optimistic.status = 'sent';
    optimistic.error = null;
    const room = state.roomsById.get(entry.roomId);
    if (room) {
        updateRoomLastMessage(room, optimistic);
        if (optimistic.mid === room.last_mid || room.last_mid === null) {
            room.last_mid = optimistic.mid ?? room.last_mid;
        }
    }
    renderRoomLists();
    if (state.activeRoomId === entry.roomId) {
        renderMessages();
        if (optimistic.sender_uid === state.me.uid) scrollToBottom();
    }
}

function failPendingEntry(entry, code) {
    const optimistic = entry.optimistic;
    if (entry.timer) clearTimeout(entry.timer);
    state.pendingByClientMid.delete(optimistic.client_mid);
    optimistic.status = 'failed';
    optimistic.error = code || 'SEND_FAILED';
    if (state.activeRoomId === entry.roomId) renderMessages();
}

async function sendViaRestEntry(entry) {
    if (state.pendingByClientMid.get(entry.optimistic.client_mid) !== entry) return;
    try {
        const result = await apiSecret('/message/send', entry.restBody);
        if (state.pendingByClientMid.get(entry.optimistic.client_mid) !== entry) return;
        if (result && typeof result === 'object' && !Array.isArray(result)) {
            if (result.success === false) {
                failPendingEntry(entry, result.error || 'invalid_request');
                return;
            }
            if (result.message && typeof result.message === 'object') {
                const serverMsg = normalizeHistoryMessage(
                    {
                        ...result.message,
                        client_mid: result.message.client_mid ?? entry.optimistic.client_mid,
                        room_id: entry.roomId,
                    },
                    entry.roomId
                );
                if (serverMsg) {
                    clearPendingEntry(entry);
                    entry.optimistic.status = 'sent';
                    insertMessage(entry.roomId, serverMsg);
                    const room = state.roomsById.get(entry.roomId);
                    if (room) updateRoomLastMessage(room, serverMsg);
                    renderRoomLists();
                    if (state.activeRoomId === entry.roomId) renderMessages();
                    return;
                }
            }
            if (result.mid !== undefined && result.mid !== null) {
                finishPendingEntry(entry, result.mid);
                return;
            }
        }
        const isFalse = typeof result === 'string' && result.toLowerCase().includes('false');
        failPendingEntry(entry, isFalse ? 'invalid_request' : 'BAD_RESPONSE');
    } catch (err) {
        failPendingEntry(entry, err.message || 'SEND_FAILED');
    }
}

async function dispatchOutgoing(room, optimistic, target, wsPayload, restBody) {
    const clientMid = optimistic.client_mid;
    const entry = {
        roomId: room.room_id,
        optimistic,
        target,
        wsPayload,
        restBody,
        fallbackTried: false,
        timer: null,
    };
    state.pendingByClientMid.set(clientMid, entry);

    entry.timer = setTimeout(() => {
        if (state.pendingByClientMid.get(clientMid) !== entry) return;
        if (!entry.fallbackTried) {
            entry.fallbackTried = true;
            sendViaRestEntry(entry);
        } else {
            failPendingEntry(entry, 'timeout');
        }
    }, 12000);

    if (state.wsState === 'connected') {
        try {
            await wsSend(wsPayload);
            return;
        } catch (err) {
            console.warn('WebSocket 发送失败，回退到 REST:', err.message);
        }
    }
    await sendViaRestEntry(entry);
}

async function sendTextMessageToRoom(room, text, quote = -1) {
    const target = roomTargetPrefix(room);
    const clientMid = makeClientMid();
    const quoteNum = Number.isFinite(Number(quote)) ? Number(quote) : -1;
    if (isSelfRoom(room)) {
        appendSelfMessage(room, {
            content: text,
            content_type: 'plain',
            quote: quoteNum,
            quote_preview: quoteNum >= 0 ? buildQuotePreview(quoteNum) : null,
        });
        return;
    }
    const optimistic = {
        mid: null,
        client_mid: clientMid,
        sender_uid: state.me.uid,
        receiver_uid: room.room_type === 'direct' ? Number(room.partner_uid) : null,
        group_id: room.room_type === 'group' ? Number(room.partner_uid) : null,
        content: text,
        content_type: 'plain',
        file_hash: null,
        file_name: null,
        send_time: Date.now() / 1000,
        quote: quoteNum,
        forwarded: -1,
        deleted: 0,
        deleted_at: null,
        deleted_by: null,
        quote_preview: quoteNum >= 0 ? buildQuotePreview(quoteNum) : null,
        forward_preview: null,
        file: null,
        mentioned_uids: [],
        room_id: room.room_id,
        room_seq: null,
        status: 'sending',
        error: null,
        _roomId: room.room_id,
    };
    insertMessage(room.room_id, optimistic);
    updateRoomLastMessage(room, optimistic);
    renderRoomLists();
    if (state.activeRoomId === room.room_id) {
        renderMessages();
        scrollToBottom();
    }

    const wsPayload = {
        type: 'message.plain',
        client_mid: clientMid,
        content: { send_to: target, plain: text, quote: quoteNum },
    };
    const restBody = {
        recipient: target,
        content: text,
        content_type: 'plain',
        client_mid: clientMid,
        quote: quoteNum,
    };
    await dispatchOutgoing(room, optimistic, target, wsPayload, restBody);
}

async function sendFileToRoom(room, existingFile = null) {
    let fileHash;
    let fileMeta;
    let fileName;
    if (existingFile) {
        fileHash = existingFile.file_hash;
        fileMeta = existingFile.file || null;
        fileName = existingFile.file_name || fileMeta?.file_name || fileHash;
    } else {
        let filePath = null;
        try {
            filePath = await window.electronAPI.selectFile();
        } catch (err) {
            console.warn('选择文件失败:', err);
            return;
        }
        if (!filePath) return;
        UI.showLoading(t('chat.uploading'));
        try {
            const uploaded = await uploadFile(filePath);
            fileHash = uploaded.hash;
            fileMeta = uploaded.file || null;
            fileName = fileMeta?.file_name || fileMeta?.filename || filePath.split(/[\\/]/).pop() || fileHash;
        } catch (err) {
            await showError(err);
            return;
        } finally {
            UI.hideLoading();
        }
    }
    if (!fileHash) return;

    const target = roomTargetPrefix(room);
    const clientMid = makeClientMid();
    const quoteNum = state.quoteTarget ? Number(state.quoteTarget.mid) : -1;
    const fullMeta = fileMeta
        ? { download_url: `/file/get_file/${fileHash}`, ...fileMeta, hash: fileHash, file_name: fileName }
        : { hash: fileHash, file_name: fileName, filename: fileName, size: 0, download_url: `/file/get_file/${fileHash}` };

    if (isSelfRoom(room)) {
        appendSelfMessage(room, {
            content: fileHash,
            content_type: 'file',
            file_hash: fileHash,
            file_name: fileName,
            file: fullMeta,
            quote: quoteNum,
            quote_preview: quoteNum >= 0 ? buildQuotePreview(quoteNum) : null,
        });
        return;
    }

    const optimistic = {
        mid: null,
        client_mid: clientMid,
        sender_uid: state.me.uid,
        receiver_uid: room.room_type === 'direct' ? Number(room.partner_uid) : null,
        group_id: room.room_type === 'group' ? Number(room.partner_uid) : null,
        content: fileHash,
        content_type: 'file',
        file_hash: fileHash,
        file_name: fileName,
        send_time: Date.now() / 1000,
        quote: quoteNum,
        forwarded: -1,
        deleted: 0,
        deleted_at: null,
        deleted_by: null,
        quote_preview: quoteNum >= 0 ? buildQuotePreview(quoteNum) : null,
        forward_preview: null,
        file: fullMeta,
        mentioned_uids: [],
        room_id: room.room_id,
        room_seq: null,
        status: 'sending',
        error: null,
        _roomId: room.room_id,
    };
    insertMessage(room.room_id, optimistic);
    updateRoomLastMessage(room, optimistic);
    renderRoomLists();
    if (state.activeRoomId === room.room_id) {
        renderMessages();
        scrollToBottom();
    }

    const wsPayload = {
        type: 'message.file',
        client_mid: clientMid,
        content: { send_to: target, file_hashes: fileHash, quote: quoteNum },
    };
    const restBody = {
        recipient: target,
        content: fileHash,
        content_type: 'file',
        client_mid: clientMid,
        quote: quoteNum,
        file_hash: fileHash,
    };
    await dispatchOutgoing(room, optimistic, target, wsPayload, restBody);
}

async function retryFailedMessage(clientMid) {
    const room = activeRoom();
    if (!room || !clientMid) return;
    const arr = state.messagesByRoom.get(room.room_id) || [];
    const msg = arr.find((m) => m.client_mid === clientMid && m.status === 'failed');
    if (!msg) return;
    const idx = arr.indexOf(msg);
    if (idx >= 0) arr.splice(idx, 1);
    if (msg.mid !== null && msg.mid !== undefined) state.messageIndex.delete(Number(msg.mid));
    renderMessages();
    if (msg.content_type === 'file') {
        await sendFileToRoom(room, { file_hash: msg.file_hash, file: msg.file, file_name: msg.file_name });
    } else {
        await sendTextMessageToRoom(room, msg.content, msg.quote);
    }
}

function handleAck(packet) {
    const entry = state.pendingByClientMid.get(packet.client_mid);
    if (!entry) return;
    if (packet.status === 'sent') {
        finishPendingEntry(entry, packet.mid);
    } else {
        failPendingEntry(entry, packet.error || 'invalid_request');
    }
}

// ============================================================
// 收到推送 / 撤回 / 输入状态
// ============================================================

async function handleIncomingMessage(push) {
    const msg = normalizePushMessage(push);
    if (!msg || !msg.room_id) return;
    const roomId = msg.room_id;

    let room = state.roomsById.get(roomId);
    if (!room) {
        await loadChatList();
        room = state.roomsById.get(roomId);
    }
    if (!room) {
        room = createMinimalRoom(roomId, msg);
        state.rooms.push(room);
        state.roomsById.set(roomId, room);
        if (room.room_type === 'direct') resolveUser(room.partner_uid);
    }

    const hs = getHistoryState(roomId);
    const prevSeq = hs.lastSeq || 0;
    const wasNearBottom = roomId === state.activeRoomId ? isNearBottom() : false;

    if (msg.client_mid) {
        const entry = state.pendingByClientMid.get(msg.client_mid);
        if (entry) clearPendingEntry(entry);
    }

    insertMessage(roomId, msg);

    if (Number.isFinite(msg.room_seq)) {
        if (prevSeq > 0 && msg.room_seq > prevSeq + 1) {
            syncRoom(roomId).catch((err) => console.warn('缺口补拉失败:', err.message));
        }
        if (msg.room_seq > (hs.lastSeq || 0)) hs.lastSeq = msg.room_seq;
    }

    updateRoomLastMessage(room, msg);
    clearTypingForUser(roomId, msg.sender_uid);

    const fromMe = msg.sender_uid === state.me.uid;
    if (!fromMe && roomId !== state.activeRoomId) {
        if (msg.should_alert !== false) {
            state.unreadRooms.set(roomId, (state.unreadRooms.get(roomId) || 0) + 1);
        }
    }
    if (!fromMe && msg.should_alert !== false && getNotificationsEnabled()) {
        const focusedInRoom = state.activeRoomId === roomId && document.hasFocus() && !document.hidden;
        if (!focusedInRoom) {
            const senderName = getUserName(msg.sender_uid);
            const isGroup = room.room_type === 'group';
            const roomName = isGroup ? roomDisplayName(room) : senderName;
            showDesktopNotification({
                title: isGroup ? `${roomName} · ${senderName}` : senderName,
                body: notificationPreview(msg),
                data: { roomId },
            });
        }
    }
    renderRoomLists();
    updateBadges();

    if (state.activeRoomId === roomId) {
        renderMessages();
        if (wasNearBottom || fromMe) scrollToBottom();
        updateRoomHeader();
        renderTyping();
    }
    if (room.room_type === 'direct') {
        const uid = Number(room.partner_uid);
        if (!state.users.has(uid) && !state.failedUsers.has(uid)) {
            resolveUser(uid).then(() => {
                renderRoomLists();
                if (state.activeRoomId === roomId) {
                    updateRoomHeader();
                    renderMessages();
                }
            });
        }
    }
}

function handleRecalled(push) {
    if (!push || push.mid === undefined || push.mid === null) return;
    const mid = Number(push.mid);
    let roomId = typeof push.room_id === 'string' && push.room_id ? push.room_id : '';
    if (!roomId && push.group_id !== undefined && push.group_id !== null) roomId = `G${push.group_id}`;
    let msg = state.messageIndex.get(mid) || null;
    if (!roomId && msg) roomId = msg._roomId || msg.room_id;
    if (!roomId) return;

    if (!msg) {
        const arr = state.messagesByRoom.get(roomId) || [];
        msg = arr.find((m) => Number(m.mid) === mid) || null;
    }
    if (!msg) {
        syncRoom(roomId).catch(() => {});
        return;
    }

    msg.deleted = 1;
    msg.deleted_at = push.deleted_at ?? Date.now() / 1000;
    msg.deleted_by = push.deleted_by ?? push.sender ?? null;
    msg.content = null;
    msg.file_hash = null;
    msg.file = null;
    msg.quote_preview = null;
    msg.forward_preview = null;

    for (const arr of state.messagesByRoom.values()) {
        for (const m of arr) {
            if (m.quote_preview && Number(m.quote_preview.mid) === mid) {
                m.quote_preview = { ...m.quote_preview, deleted: true, deleted_at: msg.deleted_at, content: null };
            }
            if (m.forward_preview && Number(m.forward_preview.mid) === mid) {
                m.forward_preview = { ...m.forward_preview, deleted: true, deleted_at: msg.deleted_at, content: null };
            }
        }
    }

    const room = state.roomsById.get(roomId);
    if (room && Number(room.last_mid) === mid) {
        room.last_deleted = true;
        room.last_content = null;
        room.last_deleted_at = msg.deleted_at;
    }
    const hs = getHistoryState(roomId);
    if (push.room_seq !== undefined && push.room_seq !== null) {
        hs.lastSeq = Math.max(hs.lastSeq || 0, Number(push.room_seq) || 0);
    }
    renderRoomLists();
    if (state.activeRoomId === roomId) {
        renderMessages();
        updateRoomHeader();
    }
}

function renderTyping() {
    const el = byId('chat-typing');
    const room = activeRoom();
    if (!el) return;
    if (!room) {
        el.textContent = '';
        return;
    }
    const map = state.typing.get(room.room_id);
    if (map && map.size > 0) {
        const names = [...map.keys()].map((uid) => getUserName(uid));
        el.textContent = t('chat.typing', { names: names.join(', ') });
        return;
    }
    if (room.room_type === 'group') {
        const meta = getGroupMetaSync(room.partner_uid);
        if (meta.loaded) {
            el.textContent = t('group.memberCount', { count: meta.members.length });
            return;
        }
    }
    el.textContent = '';
}

function clearTypingForUser(roomId, uid) {
    const map = state.typing.get(roomId);
    if (!map) return;
    const timer = map.get(Number(uid));
    if (timer) clearTimeout(timer);
    map.delete(Number(uid));
    if (!map.size) state.typing.delete(roomId);
}

function handleTypingPacket(packet, isStart) {
    const typer = Number(packet.uid);
    if (!Number.isFinite(typer) || typer === state.me.uid) return;
    let roomId = typeof packet.room_id === 'string' ? packet.room_id : '';
    if (roomId.startsWith('U')) roomId = `U${typer}`;
    if (!roomId) return;

    let map = state.typing.get(roomId);
    if (isStart) {
        if (!map) {
            map = new Map();
            state.typing.set(roomId, map);
        }
        const prev = map.get(typer);
        if (prev) clearTimeout(prev);
        const timer = setTimeout(() => {
            clearTypingForUser(roomId, typer);
            if (state.activeRoomId === roomId) renderTyping();
        }, 4000);
        map.set(typer, timer);
        if (!state.users.has(typer)) {
            resolveUser(typer).then(() => {
                if (state.activeRoomId === roomId) renderTyping();
            });
        }
    } else {
        clearTypingForUser(roomId, typer);
    }
    if (state.activeRoomId === roomId) renderTyping();
}

function notifyTyping() {
    const room = activeRoom();
    if (!room || state.wsState !== 'connected') return;
    if (state.typingSent && state.typingSent.roomId !== room.room_id) stopTypingNow();
    if (!state.typingSent) {
        wsSendRaw({ type: 'typing.start', room_id: room.room_id }).catch(() => {});
        state.typingSent = { roomId: room.room_id, timer: null };
    }
    if (state.typingSent.timer) clearTimeout(state.typingSent.timer);
    state.typingSent.timer = setTimeout(() => {
        stopTypingNow();
    }, 2500);
}

function stopTypingNow() {
    if (!state.typingSent) return;
    const { roomId, timer } = state.typingSent;
    if (timer) clearTimeout(timer);
    state.typingSent = null;
    if (state.wsState === 'connected') {
        wsSendRaw({ type: 'typing.stop', room_id: roomId }).catch(() => {});
    }
}

// ============================================================
// 连接状态
// ============================================================

function updateWsStatus() {
    const el = byId('ws-status');
    if (!el) return;
    const map = {
        connected: 'chat.ws.connected',
        connecting: 'chat.ws.connecting',
        authenticating: 'chat.ws.authenticating',
        disconnected: 'chat.ws.disconnected',
    };
    const key = map[state.wsState] || 'chat.ws.disconnected';
    el.textContent = t(key);
    el.dataset.state = state.wsState;
}

async function onWsConnected() {
    updateWsStatus();
    try {
        await loadChatList();
    } catch (err) {
        console.warn(err);
    }
    if (state.activeRoomId) {
        syncRoom(state.activeRoomId).catch((err) => console.warn(err));
    }
    loadNotifications().catch((err) => console.warn(err));
}

function wireWsListeners() {
    window.electronAPI.onWsState((wsState) => {
        const prev = state.wsState;
        state.wsState = wsState;
        updateWsStatus();
        if (wsState === 'connected' && prev !== 'connected') {
            onWsConnected();
        }
    });
    window.electronAPI.onWsEvent((packet) => {
        handleWsPacket(packet).catch((err) => console.warn('处理 WS 推送失败:', err));
    });
}

async function handleWsPacket(packet) {
    if (!packet || typeof packet !== 'object') return;
    switch (packet.type) {
        case 'MESSAGE.NEW':
            await handleIncomingMessage(packet.message);
            break;
        case 'MESSAGE.RECALLED':
            handleRecalled(packet.message);
            break;
        case 'NOTIFICATION.NEW':
            await handleNotificationPush(packet.notification);
            break;
        case 'message.ack':
            handleAck(packet);
            break;
        case 'typing.start':
            handleTypingPacket(packet, true);
            break;
        case 'typing.stop':
            handleTypingPacket(packet, false);
            break;
        default:
            break;
    }
}

async function connectWs() {
    state.wsState = 'connecting';
    updateWsStatus();
    try {
        const res = await window.electronAPI.wsConnect();
        if (!res || !res.success) {
            state.wsState = res?.state || 'disconnected';
        } else {
            state.wsState = res.state || 'connected';
        }
    } catch (err) {
        console.warn('连接 WebSocket 失败:', err);
        state.wsState = 'disconnected';
    }
    updateWsStatus();
}

// ============================================================
// 房间选择与头部操作
// ============================================================

async function selectRoom(roomId) {
    const room = state.roomsById.get(roomId);
    if (!room) return;
    if (state.activeRoomId && state.activeRoomId !== roomId) stopTypingNow();
    state.activeRoomId = roomId;
    state.unreadRooms.delete(roomId);
    state.quoteTarget = null;
    renderQuoteBar();
    hideMentionPopup();
    closeStickerPanel();
    if (isSelfRoom(room)) ensureSelfRoom();

    if (!['nav-chat', 'nav-contacts', 'nav-alert'].includes(state.activeNav)) {
        await setActiveNav('nav-chat');
    } else {
        updateDetailVisibility();
    }

    renderRoomLists();
    updateBadges();
    updateRoomHeader();
    updateInputState();

    if (room.room_type === 'direct') {
        const uid = Number(room.partner_uid);
        if (isSelfRoom(room)) {
            registerUser({ uid, username: state.me.username });
        } else {
            if (room.username) registerUser({ uid, username: room.username });
            if (!state.users.has(uid)) {
                resolveUser(uid).then(() => {
                    if (state.activeRoomId === roomId) {
                        updateRoomHeader();
                        renderMessages();
                        renderRoomLists();
                    }
                });
            }
        }
    }
    if (room.room_type === 'group') {
        ensureGroupMeta(room.partner_uid).then(() => {
            if (state.activeRoomId === roomId) {
                updateRoomHeader();
                renderMessages();
                renderTyping();
            }
        });
    }

    const hs = getHistoryState(roomId);
    if (!isSelfRoom(room)) loadRoomMessageCache(roomId);
    renderMessages();
    if (isSelfRoom(room)) {
        scrollToBottom();
        renderTyping();
    } else if (!hs.loaded && !hs.loading) {
        await loadHistory(roomId, { beforeMid: 0, append: false });
    } else {
        scrollToBottom();
        renderTyping();
        if (state.wsState === 'connected') {
            syncRoom(roomId).catch(() => {});
        }
    }
    const input = byId('message-input');
    if (input && !input.disabled) input.focus();
}

function updateRoomHeader() {
    const room = activeRoom();
    const titleEl = byId('current-chat-title');
    const avatarEl = byId('chat-avatar');
    const pinBtn = byId('btn-toggle-pin');
    const notifyBtn = byId('btn-toggle-notify');
    const groupInfoBtn = byId('btn-group-info');
    const pinnedBtn = byId('btn-pinned-messages');
    const hintEl = byId('group-enter-hint');

    if (!room) {
        if (titleEl) titleEl.textContent = t('chat.unselected');
        if (avatarEl) {
            avatarEl.innerHTML = '';
            delete avatarEl.dataset.profileUid;
        }
        if (pinBtn) pinBtn.classList.add('unshown');
        if (notifyBtn) notifyBtn.classList.add('unshown');
        if (groupInfoBtn) groupInfoBtn.classList.add('unshown');
        if (pinnedBtn) pinnedBtn.classList.add('unshown');
        if (hintEl) hintEl.classList.add('unshown');
        renderTyping();
        return;
    }

    const name = roomDisplayName(room);
    if (titleEl) titleEl.textContent = name;
    const isGroup = room.room_type === 'group';
    if (avatarEl) {
        avatarEl.className = `avatar${isGroup ? ' group' : ''}`;
        avatarEl.style.background = isGroup
            ? 'hsl(258 62% 46%)'
            : `hsl(${hueForUid(room.partner_uid)} 62% 46%)`;
        avatarEl.innerHTML = avatarInnerHtml(name, {
            uid: isGroup ? Number(room.partner_uid) : Number(room.partner_uid),
            type: isGroup ? 'group' : 'user',
        });
        if (!isGroup) avatarEl.dataset.profileUid = String(room.partner_uid);
        else delete avatarEl.dataset.profileUid;
    }

    if (pinBtn) {
        pinBtn.classList.remove('unshown');
        pinBtn.textContent = room.is_pinned ? t('chat.unpin') : t('chat.pin');
    }
    if (notifyBtn) {
        notifyBtn.classList.remove('unshown');
        const level = room.notify_level === null || room.notify_level === undefined
            ? 0 : Number(room.notify_level);
        notifyBtn.textContent = level === 2 ? t('chat.notifyMute')
            : (level === 1 ? t('chat.notifyMention') : t('chat.notifyAll'));
    }
    if (groupInfoBtn) groupInfoBtn.classList.toggle('unshown', !isGroup);
    if (pinnedBtn) pinnedBtn.classList.toggle('unshown', !isGroup);

    if (hintEl) {
        if (isGroup) {
            const meta = getGroupMetaSync(room.partner_uid);
            const hint = meta.settings?.enter_hint;
            if (hint) {
                hintEl.innerHTML = `<span class="md-inline">${renderInlineMarkdown(hint)}</span>`;
                hintEl.classList.remove('unshown');
                hydrateStickers(hintEl);
            } else {
                hintEl.classList.add('unshown');
            }
        } else {
            hintEl.classList.add('unshown');
        }
    }
    renderTyping();
}

async function toggleRoomPin() {
    const room = activeRoom();
    if (!room) return;
    if (isSelfRoom(room)) {
        room.is_pinned = !room.is_pinned;
        renderRoomLists();
        updateRoomHeader();
        return;
    }
    try {
        const res = await apiSecret('/chat/preferences/update', {
            room_id: room.room_id,
            is_pinned: !room.is_pinned,
        });
        if (!isTrueValue(res)) throw new Error('API_ERROR');
        room.is_pinned = !room.is_pinned;
        renderRoomLists();
        updateRoomHeader();
    } catch (err) {
        await showError(err);
    }
}

async function toggleRoomNotify() {
    const room = activeRoom();
    if (!room) return;
    const cur = room.notify_level === null || room.notify_level === undefined
        ? 0 : Number(room.notify_level);
    const next = (cur + 1) % 3;
    if (isSelfRoom(room)) {
        room.notify_level = next;
        renderRoomLists();
        updateRoomHeader();
        return;
    }
    try {
        const res = await apiSecret('/chat/preferences/update', {
            room_id: room.room_id,
            notify_level: next,
        });
        if (!isTrueValue(res)) throw new Error('API_ERROR');
        room.notify_level = next;
        renderRoomLists();
        updateRoomHeader();
    } catch (err) {
        await showError(err);
    }
}

async function recallMessage(mid) {
    const room = activeRoom();
    if (!room) return;
    const msg = state.messageIndex.get(Number(mid))
        || (state.messagesByRoom.get(room.room_id) || []).find((m) => Number(m.mid) === Number(mid));
    if (!msg) return;
    const ok = await UI.confirm(t('chat.recall'), t('chat.recallConfirm'));
    if (!ok) return;
    if (isSelfRoom(room)) {
        msg.deleted = 1;
        msg.deleted_at = Date.now() / 1000;
        msg.deleted_by = state.me.uid;
        msg.content = null;
        msg.file_hash = null;
        msg.file = null;
        msg.quote_preview = null;
        msg.forward_preview = null;
        const arr = state.messagesByRoom.get(room.room_id) || [];
        arr.forEach((m) => {
            if (m.quote_preview && Number(m.quote_preview.mid) === Number(mid)) {
                m.quote_preview = { ...m.quote_preview, deleted: true, deleted_at: msg.deleted_at, content: null };
            }
            if (m.forward_preview && Number(m.forward_preview.mid) === Number(mid)) {
                m.forward_preview = { ...m.forward_preview, deleted: true, deleted_at: msg.deleted_at, content: null };
            }
        });
        updateSelfRoomSummary(room);
        saveSelfMessages();
        renderRoomLists();
        if (state.activeRoomId === room.room_id) renderMessages();
        return;
    }
    try {
        const res = await apiSecret('/message/recall', { mid: Number(mid) });
        if (res && typeof res === 'object') {
            if (res.success === true) {
                const updated = res.message && typeof res.message === 'object' ? res.message : {};
                msg.deleted = 1;
                msg.deleted_at = updated.deleted_at ?? msg.deleted_at ?? Date.now() / 1000;
                msg.deleted_by = updated.deleted_by ?? state.me.uid;
                msg.content = null;
                msg.file_hash = null;
                msg.file = null;
                msg.quote_preview = null;
                msg.forward_preview = null;
                if (Number(room.last_mid) === Number(mid)) {
                    room.last_deleted = true;
                    room.last_content = null;
                    room.last_deleted_at = msg.deleted_at;
                }
                renderRoomLists();
                if (state.activeRoomId === room.room_id) renderMessages();
                return;
            }
            if (res.error) throw new Error(res.error);
        }
        throw new Error('already_recalled');
    } catch (err) {
        await showError(err);
    }
}

async function forwardMessage(mid) {
    const msg = state.messageIndex.get(Number(mid));
    if (!msg || isDeleted(msg)) return;
    ensureSelfRoom();
    const targets = [...state.rooms].filter((room) => room && room.room_id);
    const directTargets = targets.filter((room) => room.room_type === 'direct' && !isSelfRoom(room));
    const selfTarget = targets.find(isSelfRoom);
    const groupTargets = targets.filter((room) => room.room_type === 'group');
    const modal = openModal(t('chat.forwardSelectTitle'), { wide: true });
    modal.bodyEl.innerHTML = `
        <div class="forward-target-actions">
            <button class="tfur-button small" type="button" data-forward-select="all">${escapeHtml(t('chat.forwardSelectAll'))}</button>
            <button class="tfur-button small" type="button" data-forward-select="contacts">${escapeHtml(t('chat.forwardSelectContacts'))}</button>
            <button class="tfur-button small" type="button" data-forward-select="groups">${escapeHtml(t('chat.forwardSelectGroups'))}</button>
        </div>
        <div class="forward-target-list"></div>`;
    const list = modal.bodyEl.querySelector('.forward-target-list');
    const renderTargets = (label, rooms) => {
        if (!rooms.length) return '';
        return `<div class="forward-target-section">
            <div class="forward-target-heading">${escapeHtml(label)}</div>
            ${rooms.map((room) => `
                <label class="forward-target-item">
                    <input type="checkbox" value="${escapeHtml(room.room_id)}">
                    <span>${escapeHtml(roomDisplayName(room))}</span>
                </label>`).join('')}
        </div>`;
    };
    list.innerHTML = [
        renderTargets(t('chat.forwardSelf'), selfTarget ? [selfTarget] : []),
        renderTargets(t('chat.forwardContacts'), directTargets),
        renderTargets(t('chat.forwardGroups'), groupTargets),
    ].join('');
    modal.bodyEl.querySelectorAll('[data-forward-select]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const kind = btn.dataset.forwardSelect;
            list.querySelectorAll('input[type="checkbox"]').forEach((input) => {
                const room = state.roomsById.get(input.value);
                input.checked = kind === 'all'
                    || (kind === 'contacts' && room?.room_type === 'direct' && !isSelfRoom(room))
                    || (kind === 'groups' && room?.room_type === 'group');
            });
        });
    });
    addModalButton(modal.actionsEl, t('ui.cancel'), { onClick: closeModal });
    addModalButton(modal.actionsEl, t('chat.forward'), {
        primary: true,
        onClick: async () => {
            const selectedIds = [...list.querySelectorAll('input[type="checkbox"]:checked')].map((el) => el.value);
            closeModal();
            if (!selectedIds.length) return;
            for (const roomId of selectedIds) {
                const targetRoom = state.roomsById.get(roomId);
                if (targetRoom) await forwardMessageToRoom(msg, targetRoom);
            }
        },
    });
}

async function forwardMessageToRoom(msg, room) {
    if (!msg || !room) return;
    if (isSelfRoom(room)) {
        appendSelfMessage(room, {
            content: msg.content,
            content_type: msg.content_type,
            file_hash: msg.file_hash,
            file_name: msg.file_name,
            file: msg.file,
            forwarded: Number(msg.mid),
            forward_preview: previewFromLocalMessage(msg.mid),
            quote: -1,
        });
        saveRoomMessageCache(room.room_id);
        return;
    }
    const target = roomTargetPrefix(room);
    try {
        const result = await apiSecret('/message/send', {
            recipient: target,
            content: msg.content || msg.file_hash || '',
            content_type: msg.content_type || 'plain',
            forwarded: Number(msg.mid),
            client_mid: makeClientMid(),
        });
        if (result && typeof result === 'object') {
            if (result.success === false) throw new Error(result.error || 'invalid_request');
            if (result.message && typeof result.message === 'object') {
                const serverMsg = normalizeHistoryMessage({ ...result.message, room_id: room.room_id }, room.room_id);
                if (serverMsg) {
                    insertMessage(room.room_id, serverMsg);
                    updateRoomLastMessage(room, serverMsg);
                    renderRoomLists();
                    if (state.activeRoomId === room.room_id) {
                        renderMessages();
                        scrollToBottom();
                    }
                    return;
                }
            }
            if (result.mid !== undefined && result.mid !== null) {
                syncRoom(room.room_id).catch(() => {});
                return;
            }
        }
        throw new Error('invalid_request');
    } catch (err) {
        await showError(err);
    }
}

async function pinMessage(mid) {
    const room = activeRoom();
    if (!room || room.room_type !== 'group') return;
    const gid = Number(room.partner_uid);
    try {
        const res = await apiSecret('/group/pin_message', { gid, mid: Number(mid) });
        if (!isTrueValue(res)) throw new Error('API_ERROR');
        await showNotice(t('group.pinSuccess'));
    } catch (err) {
        await showError(err);
    }
}

async function handleLoadMore() {
    const room = activeRoom();
    if (!room) return;
    if (isSelfRoom(room)) return;
    const hs = getHistoryState(room.room_id);
    if (hs.loading || !hs.hasMore) return;
    const arr = state.messagesByRoom.get(room.room_id) || [];
    const mids = arr.map((m) => Number(m.mid)).filter((n) => Number.isFinite(n) && n > 0);
    if (!mids.length) {
        hs.hasMore = false;
        renderMessages();
        return;
    }
    await loadHistory(room.room_id, { beforeMid: Math.min(...mids), append: true });
}

// ============================================================
// 联系人
// ============================================================

function notificationKey(n) {
    if (!n) return '';
    if (n.id !== undefined && n.id !== null) return `id:${n.id}`;
    return `ts:${n.time_stamp}`;
}

function isPendingFriendRequest(n) {
    if (!n || !n.info || n.info.event !== 'friend.request') return false;
    if (n.read_at) return false;
    if (n._handled || state.handledNotifications.has(notificationKey(n))) return false;
    const senderUid = parseUid(n.info.sender);
    if (senderUid === null) return false;
    // 已经是好友的不再显示
    const room = state.roomsById.get(`U${senderUid}`);
    if (room && room.room_type === 'direct' && room.is_friend !== false) return false;
    return true;
}

/**
 * 获取联系人名称的无声调拼音。
 * @param {string} name - 联系人或群聊名称
 * @returns {string} 拼音文本
 */
function getContactPinyin(name) {
    return pinyin(String(name || ''), { toneType: 'none' }).trim();
}

/**
 * 按名称、完整拼音或拼音首字母匹配联系人。
 * @param {string} name - 联系人或群聊名称
 * @param {string} query - 筛选文本
 * @returns {boolean} 是否匹配
 */
function contactMatchesQuery(name, query) {
    if (!query) return true;
    const normalizedQuery = query.toLocaleLowerCase().replace(/\s+/g, '');
    const normalizedName = String(name || '').toLocaleLowerCase().replace(/\s+/g, '');
    const syllables = getContactPinyin(name).toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const fullPinyin = syllables.join('');
    const initials = syllables.map((part) => part[0]).join('');
    return normalizedName.includes(normalizedQuery)
        || fullPinyin.includes(normalizedQuery)
        || initials.includes(normalizedQuery);
}

/** 正在加载资料的联系人 uid 集合 */
const contactProfileLoading = new Set();
/** 正在加载群简介的 gid 集合 */
const contactGroupIntroLoading = new Set();

/**
 * 补全联系人用户资料（用于显示个性签名；chat/list 仅返回用户名）
 * @param {number|string} uid
 * @returns {Promise<Object|null>}
 */
async function ensureContactUserProfile(uid) {
    const n = Number(uid);
    if (!Number.isFinite(n)) return null;
    const cached = state.users.get(n);
    if (cached && Object.prototype.hasOwnProperty.call(cached, 'personal_sign')) return cached;
    if (contactProfileLoading.has(n) || state.failedUsers.has(n)) return cached || null;
    contactProfileLoading.add(n);
    try {
        const data = await apiPublic(`/auth/uid/${n}`);
        if (data && typeof data === 'object' && data.uid !== undefined && data.uid !== null) {
            registerUser({ ...data, uid: n });
            state.failedUsers.delete(n);
            return state.users.get(n);
        }
    } catch (err) {
        console.warn(`获取用户 ${uid} 资料失败:`, err.message);
        state.failedUsers.add(n);
    } finally {
        contactProfileLoading.delete(n);
    }
    return cached || null;
}

/**
 * 补全群简介（联系人列表下方显示群简介）
 * @param {number|string} gid
 * @returns {Promise<string>}
 */
async function ensureContactGroupIntro(gid) {
    const gidNum = Number(gid);
    if (!Number.isFinite(gidNum)) return '';
    let meta = state.groupMeta.get(gidNum);
    if (meta && meta.loaded && meta.settings
        && Object.prototype.hasOwnProperty.call(meta.settings, 'introduction')) {
        return meta.settings.introduction || '';
    }
    if (meta?.contactIntroLoaded) return meta.contactIntro || '';
    if (contactGroupIntroLoading.has(gidNum)) return meta?.contactIntro || '';
    contactGroupIntroLoading.add(gidNum);
    try {
        const data = await apiPublic(`/group/group_info/${gidNum}`);
        let intro = '';
        let groupname = '';
        if (Array.isArray(data)) {
            groupname = data[2] || '';
            intro = data[6] || '';
        } else if (data && typeof data === 'object') {
            groupname = data.groupname || data.group_name || '';
            intro = data.introduction || '';
        }
        meta = state.groupMeta.get(gidNum);
        if (!meta) {
            meta = emptyGroupMeta(gidNum);
            state.groupMeta.set(gidNum, meta);
        }
        meta.contactIntro = String(intro || '');
        meta.contactIntroLoaded = true;
        if (!meta.settings || typeof meta.settings !== 'object') meta.settings = {};
        if (meta.settings.introduction === undefined) {
            meta.settings.introduction = meta.contactIntro;
        }
        if (groupname && !meta.settings.groupname) {
            meta.settings.groupname = groupname;
        }
    } catch (err) {
        console.warn(`获取群 ${gid} 简介失败:`, err.message);
        meta = state.groupMeta.get(gidNum);
        if (!meta) {
            meta = emptyGroupMeta(gidNum);
            state.groupMeta.set(gidNum, meta);
        }
        meta.contactIntro = meta.contactIntro || '';
        meta.contactIntroLoaded = true;
    } finally {
        contactGroupIntroLoading.delete(gidNum);
    }
    return meta?.contactIntro || '';
}

function renderContactItem(room, { self = false, group = false } = {}) {
    const name = roomDisplayName(room);
    let subtitle = '';
    if (self) {
        const me = state.users.get(Number(state.me.uid));
        subtitle = me?.personal_sign || t('contacts.selfHint');
    } else if (group) {
        const meta = state.groupMeta.get(Number(room.partner_uid));
        subtitle = meta?.settings?.introduction
            || meta?.contactIntro
            || room.introduction
            || '';
    } else {
        const user = state.users.get(Number(room.partner_uid));
        subtitle = user?.personal_sign
            || room.personal_sign
            || room.sign
            || '';
    }
    subtitle = String(subtitle || '').replace(/\s+/g, ' ').trim();
    return `
        <div class="contact-item" data-room-id="${escapeHtml(room.room_id)}">
            ${avatarHtml(name, { uid: room.partner_uid, group, small: true })}
            <div class="room-item-body">
                <div class="room-item-name">${escapeHtml(name)}${self ? ` <span class="member-role">(${escapeHtml(t('contacts.self'))})</span>` : ''}</div>
                <div class="room-item-preview">${escapeHtml(subtitle)}</div>
            </div>
        </div>`;
}

function renderContacts() {
    const el = byId('contacts-list');
    const groupsEl = byId('contacts-groups-list');
    if (!el || !groupsEl) return;
    const query = byId('contacts-filter-input')?.value?.trim() || '';
    const selfRoom = ensureSelfRoom();
    const selfName = roomDisplayName(selfRoom);
    const selfHtml = contactMatchesQuery(selfName, query) ? renderContactItem(selfRoom, { self: true }) : '';
    const friends = state.rooms
        .filter((r) => r.room_type === 'direct' && r.is_friend !== false && !isSelfRoom(r))
        .filter((room) => contactMatchesQuery(roomDisplayName(room), query))
        .sort((a, b) => getContactPinyin(roomDisplayName(a)).localeCompare(getContactPinyin(roomDisplayName(b))));
    const groups = state.rooms
        .filter((r) => r.room_type === 'group')
        .filter((room) => contactMatchesQuery(roomDisplayName(room), query))
        .sort((a, b) => getContactPinyin(roomDisplayName(a)).localeCompare(getContactPinyin(roomDisplayName(b))));

    const friendContent = selfHtml + friends.map((room) => renderContactItem(room)).join('');
    el.innerHTML = friendContent || `<div class="empty-hint">${escapeHtml(query ? t('contacts.noMatches') : t('chat.noContacts'))}</div>`;
    groupsEl.innerHTML = groups.length
        ? groups.map((room) => renderContactItem(room, { group: true })).join('')
        : `<div class="empty-hint">${escapeHtml(query ? t('contacts.noMatches') : t('chat.noGroup'))}</div>`;

    // 异步补齐个性签名与群简介（仅在联系人面板打开时拉取，避免启动时大量请求）
    if (state.activeNav === 'nav-contacts') {
        const pendingTasks = [];
        const ensureProfile = (uid) => {
            const n = Number(uid);
            if (!Number.isFinite(n)) return;
            const user = state.users.get(n);
            const hasProfile = user && Object.prototype.hasOwnProperty.call(user, 'personal_sign');
            if (!hasProfile && !contactProfileLoading.has(n) && !state.failedUsers.has(n)) {
                pendingTasks.push(ensureContactUserProfile(n));
            }
        };
        ensureProfile(state.me.uid);
        friends.forEach((room) => ensureProfile(room.partner_uid));
        groups.forEach((room) => {
            const gid = Number(room.partner_uid);
            const meta = state.groupMeta.get(gid);
            const hasIntro = meta && meta.loaded && meta.settings
                && Object.prototype.hasOwnProperty.call(meta.settings, 'introduction');
            if (!hasIntro && !meta?.contactIntroLoaded && !contactGroupIntroLoading.has(gid)) {
                pendingTasks.push(ensureContactGroupIntro(gid));
            }
        });
        if (pendingTasks.length) {
            Promise.allSettled(pendingTasks).then(() => {
                if (state.activeNav === 'nav-contacts') renderContacts();
            });
        }
    }
}

function renderFriendRequests() {
    const el = byId('friend-requests-list');
    if (!el) return;
    const pending = state.notifications.filter(isPendingFriendRequest);
    if (!pending.length) {
        el.innerHTML = `<div class="empty-hint">${escapeHtml(t('contacts.noRequests'))}</div>`;
        updateBadges();
        return;
    }
    el.innerHTML = pending.map((n, index) => {
        const pos = state.notifications.indexOf(n);
        const senderUid = parseUid(n.info.sender);
        if (senderUid !== null && !state.users.has(senderUid) && !state.failedUsers.has(senderUid)) {
            resolveUser(senderUid).then(() => {
                if (state.activeNav === 'nav-contacts') renderFriendRequests();
                renderNotifications();
            });
        }
        const name = senderUid !== null ? getUserName(senderUid) : t('chat.unknownUser');
        return `
            <div class="request-row" data-notify-pos="${pos}">
                ${avatarHtml(name, { uid: senderUid, small: true })}
                <div class="member-main">
                    <div class="member-name">${escapeHtml(name)}</div>
                    <div class="member-role">${escapeHtml(n.info.content || '')}</div>
                </div>
                <div class="member-actions">
                    <button class="tfur-button small primary" data-action="friend-accept" data-uid="${senderUid ?? ''}" data-notify-pos="${pos}">${escapeHtml(t('contacts.accept'))}</button>
                    <button class="tfur-button small" data-action="friend-reject" data-uid="${senderUid ?? ''}" data-notify-pos="${pos}">${escapeHtml(t('contacts.reject'))}</button>
                </div>
            </div>`;
    }).join('');
    updateBadges();
}

function markNotificationHandled(notif) {
    if (!notif) return;
    notif._handled = true;
    state.handledNotifications.add(notificationKey(notif));
}

async function markNotificationRead(notif) {
    if (!notif || notif.read_at) return;
    try {
        if (notif.id !== undefined && notif.id !== null) {
            await apiSecret('/notification/mark_read', { ids: [notif.id] });
        }
        notif.read_at = Date.now() / 1000;
        state.unreadNotifications = Math.max(0, state.unreadNotifications - 1);
        updateBadges();
        renderNotifications();
        renderFriendRequests();
    } catch (err) {
        console.warn('标记通知已读失败:', err.message);
    }
}

/**
 * 根据当前选中键查找通知对象
 * @returns {Object|null}
 */
function selectedNotification() {
    if (!state.selectedNotificationKey) return null;
    return state.notifications.find((n) => notificationKey(n) === state.selectedNotificationKey) || null;
}

async function handleFriendDeal(uid, stat, notif) {
    if (uid === null || uid === undefined) return;
    try {
        const res = await apiSecret('/friend/deal_ship', { dealt: Number(uid), stat });
        if (!isTrueValue(res)) throw new Error('API_ERROR');
        if (notif) markNotificationHandled(notif);
        if (stat === 'allow') {
            await loadChatList();
        }
        renderNotifications();
        renderFriendRequests();
        renderContacts();
    } catch (err) {
        await showError(err);
    }
}

async function handleAddFriend() {
    const input = byId('add-friend-input');
    if (!input) return;
    const text = input.value.trim();
    if (!text) return;
    try {
        let uid;
        if (/^\d+$/.test(text)) {
            uid = Number(text);
        } else {
            const user = await apiPublic(`/auth/username/${encodeURIComponent(text)}`);
            if (!user || typeof user !== 'object' || user.uid === undefined || user.uid === null) {
                throw new Error('USER_NOT_FOUND');
            }
            registerUser({ ...user, uid: Number(user.uid) });
            uid = Number(user.uid);
        }
        const res = await apiSecret('/friend/add_friend', { added: uid, req_word: '' });
        if (isTrueValue(res)) {
            await showNotice(t('contacts.requestSent'));
            input.value = '';
        } else {
            await showNotice(t('contacts.requestFailed'));
        }
    } catch (err) {
        await showError(err);
    }
}

// ============================================================
// 通知
// ============================================================

function normalizeNotification(n) {
    if (!n || typeof n !== 'object') return null;
    const info = n.info && typeof n.info === 'object' ? n.info : {};
    return {
        id: n.id ?? null,
        time_stamp: n.time_stamp ?? null,
        read_at: n.read_at ?? null,
        info,
        _handled: state.handledNotifications.has(notificationKey(n)),
    };
}

async function loadNotifications() {
    try {
        const data = await apiSecret('/notification/list', { offset: 0, take: 100 });
        let items = [];
        if (Array.isArray(data)) items = data;
        else if (data && typeof data === 'object' && Array.isArray(data.items)) items = data.items;
        state.notifications = items.map(normalizeNotification).filter(Boolean);
        await refreshUnreadCount();
        renderNotifications();
        renderFriendRequests();
        updateBadges();
        // 预取通知发送者名称
        const senders = [...new Set(state.notifications
            .map((n) => parseUid(n.info?.sender))
            .filter((u) => u !== null && !state.users.has(u) && !state.failedUsers.has(u)))];
        if (senders.length) {
            ensureUsers(senders).then(() => {
                renderNotifications();
                renderFriendRequests();
            });
        }
    } catch (err) {
        console.warn('加载通知失败:', err.message);
    }
}

async function refreshUnreadCount() {
    try {
        const res = await apiSecret('/notification/unread_count', {});
        if (res && typeof res === 'object' && res.count !== undefined) {
            state.unreadNotifications = Number(res.count) || 0;
        } else {
            state.unreadNotifications = state.notifications.filter((n) => !n.read_at).length;
        }
    } catch (err) {
        state.unreadNotifications = state.notifications.filter((n) => !n.read_at).length;
    }
    updateBadges();
}

function notificationActionsHtml(n, meta, senderUid) {
    const event = n.info.event;
    const pos = state.notifications.indexOf(n);
    const buttons = [];
    const btn = (action, text, extra = '', primary = false) => {
        buttons.push(`<button class="tfur-button small${primary ? ' primary' : ''}" data-action="${action}" ${extra} data-notify-pos="${pos}">${escapeHtml(text)}</button>`);
    };
    const uidAttr = senderUid !== null ? `data-uid="${senderUid}"` : '';
    if (event === 'friend.request' && senderUid !== null) {
        btn('friend-accept', t('contacts.accept'), uidAttr, true);
        btn('friend-reject', t('contacts.reject'), uidAttr);
    } else if (event === 'group.join.request' && meta.rid !== undefined && meta.rid !== null) {
        btn('join-approve', t('group.approve'), `data-rid="${escapeHtml(String(meta.rid))}" data-gid="${escapeHtml(String(meta.gid ?? ''))}"`, true);
        btn('join-reject', t('group.reject'), `data-rid="${escapeHtml(String(meta.rid))}" data-gid="${escapeHtml(String(meta.gid ?? ''))}"`);
    } else if (event === 'forum.review.pending' && meta.qid !== undefined && meta.qid !== null) {
        btn('forum-approve', t('forum.approveReview'), `data-qid="${escapeHtml(String(meta.qid))}"`, true);
        btn('forum-reject', t('forum.rejectReview'), `data-qid="${escapeHtml(String(meta.qid))}"`);
    } else if (event.startsWith('forum.') && meta.fid !== undefined && meta.fid !== null) {
        if (meta.pid !== undefined && meta.pid !== null) {
            btn('open-post', t('forum.viewPost'), `data-fid="${escapeHtml(String(meta.fid))}" data-pid="${escapeHtml(String(meta.pid))}"`);
        } else {
            btn('open-forum', t('forum.viewForum'), `data-fid="${escapeHtml(String(meta.fid))}"`);
        }
    } else if (event === 'friend.accepted' && senderUid !== null) {
        btn('open-user', t('contacts.openChat'), `data-uid="${senderUid}"`);
    } else if (meta.gid !== undefined && meta.gid !== null && (
        event.startsWith('group.') || event.startsWith('messages.')
    )) {
        btn('open-group', t('group.openGroup'), `data-gid="${escapeHtml(String(meta.gid))}"`);
    }
    return buttons.length ? `<div class="notify-actions">${buttons.join('')}</div>` : '';
}

function renderNotificationHtml(n, index) {
    const info = n.info || {};
    const unread = !n.read_at;
    const senderUid = parseUid(info.sender);
    const key = notificationKey(n);
    const selected = key === state.selectedNotificationKey;
    const preview = String(info.content || '').replace(/\s+/g, ' ').trim();
    const avatarHtmlPart = senderUid !== null
        ? `<div class="notify-avatar">${avatarHtml(getUserName(senderUid), { uid: senderUid, small: true })}</div>`
        : '';
    return `
        <div class="notify-item${unread ? ' unread' : ''}${selected ? ' active' : ''}" data-notify-pos="${index}" data-notify-key="${escapeHtml(key)}">
            <div class="notify-row">
                ${avatarHtmlPart}
                <div class="notify-main">
                    <div class="notify-title">${unread ? '<span class="notify-dot"></span>' : ''}${escapeHtml(info.title || info.event || t('chat.notifications'))}</div>
                    <div class="notify-preview">${escapeHtml(preview)}</div>
                    <div class="notify-meta"><span>${escapeHtml(info.event || '')}</span><span>${escapeHtml(formatTime(n.time_stamp))}</span></div>
                </div>
            </div>
        </div>`;
}

/**
 * 渲染右侧通知详情面板（含快捷操作按钮）
 */
function renderNotificationDetail() {
    const el = byId('notify-detail');
    if (!el) return;
    const n = selectedNotification();
    if (!n) {
        el.innerHTML = `<div class="empty-hint notify-detail-empty">${escapeHtml(t('notify.selectHint'))}</div>`;
        return;
    }
    const info = n.info || {};
    const meta = info.meta && typeof info.meta === 'object' ? info.meta : {};
    const senderUid = parseUid(info.sender);
    const senderName = senderUid !== null ? getUserName(senderUid) : '';
    const actions = notificationActionsHtml(n, meta, senderUid);
    const avatarHtmlPart = senderUid !== null
        ? `<div class="notify-detail-avatar">${avatarHtml(senderName, { uid: senderUid })}</div>`
        : '';
    const contentHtml = info.content
        ? renderMarkdown(String(info.content))
        : `<div class="muted-text">-</div>`;
    el.innerHTML = `
        <div class="notify-detail-card">
            <div class="notify-detail-head">
                ${avatarHtmlPart}
                <div class="notify-detail-heading">
                    <div class="notify-detail-title">${escapeHtml(info.title || info.event || t('chat.notifications'))}</div>
                    <div class="notify-detail-meta">
                        ${senderUid !== null ? `<span>${escapeHtml(t('notify.sender'))}: ${escapeHtml(senderName)}</span>` : ''}
                        <span>${escapeHtml(info.event || '')}</span>
                        <span>${escapeHtml(formatDateTime(n.time_stamp) || formatTime(n.time_stamp))}</span>
                    </div>
                </div>
            </div>
            <div class="notify-detail-content md-content">${contentHtml}</div>
            ${actions ? `<div class="notify-detail-actions">${actions}</div>` : ''}
        </div>`;
    hydrateStickers(el);
    hydrateIcons(el);
}

function renderNotifications() {
    const el = byId('alert-list');
    if (!el) return;
    if (state.selectedNotificationKey
        && !state.notifications.some((n) => notificationKey(n) === state.selectedNotificationKey)) {
        state.selectedNotificationKey = null;
    }
    if (!state.notifications.length) {
        state.selectedNotificationKey = null;
        el.innerHTML = `<div class="empty-hint">${escapeHtml(t('chat.noNotifications'))}</div>`;
        renderNotificationDetail();
        updateBadges();
        return;
    }
    el.innerHTML = state.notifications.map((n, i) => renderNotificationHtml(n, i)).join('');
    hydrateStickers(el);
    hydrateIcons(el);
    renderNotificationDetail();
    // 预取发送者名称
    const missing = [...new Set(state.notifications
        .map((n) => parseUid(n.info?.sender))
        .filter((uid) => uid !== null && !state.users.has(uid) && !state.failedUsers.has(uid)))];
    if (missing.length) {
        ensureUsers(missing).then(() => {
            if (state.activeNav === 'nav-alert') renderNotifications();
            renderFriendRequests();
        });
    }
    updateBadges();
}

async function handleNotificationPush(raw) {
    const notif = normalizeNotification(raw);
    if (!notif) return;
    const key = notificationKey(notif);
    const exists = state.notifications.some((n) => notificationKey(n) === key);
    if (!exists) {
        state.notifications.unshift(notif);
        if (!notif.read_at) {
            state.unreadNotifications += 1;
        }
    }
    const senderUid = parseUid(notif.info?.sender);
    if (senderUid !== null && !state.users.has(senderUid)) {
        resolveUser(senderUid).catch(() => {});
    }
    renderNotifications();
    renderFriendRequests();
    updateBadges();

    if (getNotificationsEnabled() && !(document.hasFocus() && state.activeNav === 'nav-alert')) {
        showDesktopNotification({
            title: notif.info?.title || t('chat.notifications'),
            body: truncateText(String(notif.info?.content || '').replace(/[`*_~>#]+/g, ''), 200),
            data: { action: 'alerts' },
        });
    }

    const event = notif.info?.event || '';
    const meta = notif.info?.meta && typeof notif.info.meta === 'object' ? notif.info.meta : {};
    if (event === 'friend.accepted' || event === 'group.invited' || event === 'group.join.approved'
        || event === 'group.left' || event === 'group.member.removed' || event === 'group.deleted'
        || event === 'group.admin.added' || event === 'group.admin.removed') {
        loadChatList().catch(() => {});
    }
    if (event === 'messages.pinned' || event === 'messages.unpinned') {
        if (state.activeRoomId && meta.gid !== undefined && Number(meta.gid) === getGidOfRoom(activeRoom())) {
            // 若置顶列表打开则刷新
            if (state.activeModal && state.activeModal.kind === 'pinned') {
                openPinnedMessagesModal();
            }
        }
    }
    if (event.startsWith('forum.')) {
        loadForums().catch(() => {});
        if (state.activeForumId !== null) {
            if (state.activePostId) openPost(state.activeForumId, state.activePostId).catch(() => {});
            else loadForumPosts(state.activeForumId).catch(() => {});
        }
    }
}

async function markAllNotificationsRead() {
    try {
        const res = await apiSecret('/notification/mark_all_read', {});
        if (res && typeof res === 'object' && res.success === true) {
            const now = Date.now() / 1000;
            state.notifications.forEach((n) => { if (!n.read_at) n.read_at = now; });
            state.unreadNotifications = 0;
            updateBadges();
            renderNotifications();
            renderFriendRequests();
        }
    } catch (err) {
        await showError(err);
    }
}

async function clearAllNotifications() {
    const ok = await UI.confirm(t('notify.clearAll'), t('notify.clearConfirm'));
    if (!ok) return;
    try {
        const res = await apiSecret('/notification/delete_all', {});
        if (!isTrueValue(res)) throw new Error('API_ERROR');
        state.notifications = [];
        state.unreadNotifications = 0;
        state.selectedNotificationKey = null;
        updateBadges();
        renderNotifications();
        renderFriendRequests();
    } catch (err) {
        await showError(err);
    }
}

async function handleNotificationAction(dataset, notif) {
    const act = dataset.action;
    if (act === 'friend-accept' || act === 'friend-reject') {
        await handleFriendDeal(Number(dataset.uid), act === 'friend-accept' ? 'allow' : 'reject', notif);
        await markNotificationRead(notif);
        return;
    }
    if (act === 'join-approve' || act === 'join-reject') {
        const rid = Number(dataset.rid);
        const approved = act === 'join-approve';
        try {
            const res = await apiSecret('/group/handle_join_request', { rid, approved });
            if (!isTrueValue(res)) throw new Error('API_ERROR');
            markNotificationHandled(notif);
            await markNotificationRead(notif);
            const gid = Number(dataset.gid);
            if (Number.isFinite(gid)) {
                if (state.groupMeta.has(gid)) await ensureGroupMeta(gid, true);
                loadChatList().catch(() => {});
            }
            renderNotifications();
        } catch (err) {
            await showError(err);
        }
        return;
    }
    if (act === 'forum-approve' || act === 'forum-reject') {
        const qidRaw = dataset.qid;
        const qid = /^\d+$/.test(String(qidRaw)) ? Number(qidRaw) : qidRaw;
        try {
            let res;
            if (act === 'forum-approve') {
                res = await apiSecret('/forum/approve_forum', { qid });
            } else {
                const ok = await UI.confirm(t('forum.rejectReview'), t('forum.rejectReasonOptional'));
                if (!ok) return;
                res = await apiSecret('/forum/reject_forum', { qid, reason: '' });
            }
            if (!isTrueValue(res)) throw new Error('API_ERROR');
            markNotificationHandled(notif);
            await markNotificationRead(notif);
            loadForums().catch(() => {});
            renderNotifications();
        } catch (err) {
            await showError(err);
        }
        return;
    }
    if (act === 'open-post') {
        const fid = Number(dataset.fid);
        const pid = Number(dataset.pid);
        await markNotificationRead(notif);
        await setActiveNav('nav-forums');
        await openForum(fid);
        await openPost(fid, pid);
        return;
    }
    if (act === 'open-forum') {
        const fid = Number(dataset.fid);
        await markNotificationRead(notif);
        await setActiveNav('nav-forums');
        await openForum(fid);
        return;
    }
    if (act === 'open-group') {
        await markNotificationRead(notif);
        await openGroupByGid(Number(dataset.gid));
        return;
    }
    if (act === 'open-user') {
        await markNotificationRead(notif);
        await openDirectByUid(Number(dataset.uid));
    }
}

// ============================================================
// 群聊
// ============================================================

function openCreateGroupModal() {
    const modal = openModal(t('group.createTitle'));
    modal.bodyEl.innerHTML = `
        <div class="form-field">
            <label>${escapeHtml(t('group.name'))}</label>
            <input id="group-create-name" class="tfur-input" type="text" maxlength="50">
        </div>
        <div class="form-field">
            <label>${escapeHtml(t('group.introduction'))}</label>
            <textarea id="group-create-intro"></textarea>
        </div>
        <div class="form-field">
            <label>${escapeHtml(t('group.enterHint'))}</label>
            <input id="group-create-hint" class="tfur-input" type="text">
        </div>
        <label class="form-checkbox"><input type="checkbox" id="group-create-direct"> ${escapeHtml(t('group.allowDirectJoin'))}</label>
        <label class="form-checkbox"><input type="checkbox" id="group-create-review" checked> ${escapeHtml(t('group.requireReview'))}</label>
        <div class="form-error" id="group-create-error"></div>`;
    addModalButton(modal.actionsEl, t('ui.cancel'), { onClick: closeModal });
    addModalButton(modal.actionsEl, t('group.createConfirm'), {
        primary: true,
        onClick: async () => {
            const name = byId('group-create-name')?.value?.trim() || '';
            const intro = byId('group-create-intro')?.value || '';
            const hint = byId('group-create-hint')?.value || '';
            const allowDirect = Boolean(byId('group-create-direct')?.checked);
            const requireReview = Boolean(byId('group-create-review')?.checked);
            const errEl = byId('group-create-error');
            if (!name) {
                if (errEl) errEl.textContent = t('group.nameRequired');
                return;
            }
            try {
                const res = await apiSecret('/group/create_group', {
                    groupname: name,
                    introduction: intro,
                    enter_hint: hint,
                    allow_direct_join: allowDirect,
                    require_review: requireReview,
                });
                if (res && typeof res === 'object' && res.gid !== undefined && res.gid !== null) {
                    closeModal();
                    await showNotice(t('group.createSuccess'));
                    await loadChatList();
                    const roomId = `G${res.gid}`;
                    if (state.roomsById.has(roomId)) {
                        await setActiveNav('nav-chat');
                        await selectRoom(roomId);
                    }
                } else if (errEl) {
                    errEl.textContent = t('group.createFailed');
                }
            } catch (err) {
                if (errEl) errEl.textContent = describeError(err);
            }
        },
    });
}

function openJoinGroupModal() {
    const modal = openModal(t('group.join'), { wide: true });
    modal.bodyEl.innerHTML = `
        <div class="inline-form">
            <input id="group-search-input" class="tfur-input" type="text" placeholder="${escapeHtml(t('group.searchPlaceholder'))}">
            <button id="group-search-btn" class="tfur-button primary" type="button">${escapeHtml(t('group.search'))}</button>
        </div>
        <div id="group-search-results"><div class="empty-hint">${escapeHtml(t('group.searchHint'))}</div></div>`;
    addModalButton(modal.actionsEl, t('group.close'), { onClick: closeModal });

    const resultsEl = byId('group-search-results');
    const searchBtn = byId('group-search-btn');
    const input = byId('group-search-input');
    const doSearch = async () => {
        const q = input?.value?.trim() || '';
        if (!q) return;
        resultsEl.innerHTML = `<div class="empty-hint">${escapeHtml(t('common.loading'))}</div>`;
        try {
            const rows = await apiPublic(`/group/groupname_search/${encodeURIComponent(q)}`);
            if (!Array.isArray(rows) || !rows.length) {
                resultsEl.innerHTML = `<div class="empty-hint">${escapeHtml(t('group.searchEmpty'))}</div>`;
                return;
            }
            const groups = rows.map(parseGroupArrayRow).filter(Boolean);
            resultsEl.innerHTML = groups.map((g) => {
                const canJoin = g.allow_direct_join;
                return `
                    <div class="member-row" style="margin-top:6px;">
                        ${avatarHtml(g.groupname, { uid: g.gid, group: true, small: true })}
                        <div class="member-main">
                            <div class="member-name">${escapeHtml(g.groupname)} <span class="member-role">G${g.gid}</span></div>
                            <div class="member-role">${escapeHtml(g.introduction || '')} · ${escapeHtml(t('group.memberCount', { count: g.member_count }))}</div>
                        </div>
                        <div class="member-actions">
                            <button class="tfur-button small primary" type="button" data-gid="${g.gid}" ${canJoin ? '' : 'disabled'}>${escapeHtml(canJoin ? t('group.joinAction') : t('group.inviteOnly'))}</button>
                        </div>
                    </div>`;
            }).join('');
        } catch (err) {
            resultsEl.innerHTML = `<div class="empty-hint">${escapeHtml(describeError(err))}</div>`;
        }
    };
    if (searchBtn) searchBtn.onclick = doSearch;
    if (input) {
        input.onkeydown = (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                doSearch();
            }
        };
    }
    resultsEl.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-gid]');
        if (!btn || btn.disabled) return;
        const gid = Number(btn.dataset.gid);
        if (!Number.isFinite(gid)) return;
        try {
            const res = await apiSecret('/group/join', { gid });
            if (res && typeof res === 'object' && res.pending === true) {
                closeModal();
                await showNotice(t('group.joinPending'));
            } else if (res && typeof res === 'object' && res.pending === false) {
                closeModal();
                await showNotice(t('group.joinSuccess'));
                await loadChatList();
                if (state.roomsById.has(`G${gid}`)) {
                    await setActiveNav('nav-chat');
                    await selectRoom(`G${gid}`);
                }
            } else {
                await showNotice(t('group.joinFailed'));
            }
        } catch (err) {
            await showError(err);
        }
    });
}

async function openGroupByGid(gid) {
    if (!Number.isFinite(gid)) return;
    const roomId = `G${gid}`;
    if (!state.roomsById.has(roomId)) {
        await loadChatList();
    }
    if (!state.roomsById.has(roomId)) {
        await showNotice(t('group.notFound'));
        return;
    }
    await setActiveNav('nav-chat');
    await selectRoom(roomId);
}

async function renderGroupInfoModal(gid) {
    const modal = state.activeModal;
    if (!modal) return;
    modal.kind = 'group-info';
    const meta = await ensureGroupMeta(gid, true);
    let joinRequests = [];
    if (meta.myRole >= 1) {
        try {
            const res = await apiSecret('/group/join_requests', { gid });
            if (Array.isArray(res)) joinRequests = res;
        } catch (err) {
            console.warn('获取入群申请失败:', err.message);
        }
    }
    if (state.activeModal !== modal) return;

    const settings = meta.settings || {};
    const room = state.roomsById.get(`G${gid}`);
    const groupName = settings.groupname || room?.username || `Group ${gid}`;
    modal.titleEl.textContent = t('group.infoTitle', { name: groupName });

    const members = meta.members || [];
    const memberUids = new Set(members.map((m) => Number(m.uid)));
    const friendRooms = state.rooms.filter((r) => r.room_type === 'direct'
        && r.is_friend !== false && !memberUids.has(Number(r.partner_uid)));
    const inviteOptions = friendRooms.map((r) => (
        `<option value="${r.partner_uid}">${escapeHtml(roomDisplayName(r))} (UID ${r.partner_uid})</option>`
    )).join('');

    const settingsHtml = meta.myRole === 2
        ? `
            <div class="form-field"><label>${escapeHtml(t('group.name'))}</label><input id="gi-name" class="tfur-input" type="text" value="${escapeHtml(settings.groupname || '')}"></div>
            <div class="form-field"><label>${escapeHtml(t('group.introduction'))}</label><textarea id="gi-intro">${escapeHtml(settings.introduction || '')}</textarea></div>
            <div class="form-field"><label>${escapeHtml(t('group.enterHint'))}</label><input id="gi-hint" class="tfur-input" type="text" value="${escapeHtml(settings.enter_hint || '')}"></div>
            <label class="form-checkbox"><input type="checkbox" id="gi-direct" ${settings.allow_direct_join ? 'checked' : ''}> ${escapeHtml(t('group.allowDirectJoin'))}</label>
            <label class="form-checkbox"><input type="checkbox" id="gi-review" ${settings.require_review ? 'checked' : ''}> ${escapeHtml(t('group.requireReview'))}</label>
            <div><button class="tfur-button small primary" type="button" data-action="save-settings">${escapeHtml(t('group.saveSettings'))}</button></div>`
        : `
            <div class="muted-text">${escapeHtml(t('group.introduction'))}：<div class="md-content">${renderMarkdown(settings.introduction || '-')}</div></div>
            <div class="muted-text">${escapeHtml(t('group.enterHint'))}：<span class="md-inline">${renderInlineMarkdown(settings.enter_hint || '-')}</span></div>
            <div class="muted-text">${escapeHtml(t('group.allowDirectJoin'))}：${escapeHtml(settings.allow_direct_join ? t('group.enabled') : t('group.disabled'))} · ${escapeHtml(t('group.requireReview'))}：${escapeHtml(settings.require_review ? t('group.enabled') : t('group.disabled'))}</div>`;

    const membersHtml = members.length ? members.map((m) => {
        const uid = Number(m.uid);
        const isMe = uid === state.me.uid;
        const targetRole = roleToNumber(m.role);
        const actions = [];
        if (!isMe) {
            if (meta.myRole === 2 && targetRole === 0) actions.push(`<button class="tfur-button small" data-action="member-promote" data-uid="${uid}">${escapeHtml(t('group.promote'))}</button>`);
            if (meta.myRole === 2 && targetRole === 1) actions.push(`<button class="tfur-button small" data-action="member-demote" data-uid="${uid}">${escapeHtml(t('group.demote'))}</button>`);
            if (meta.myRole > targetRole) actions.push(`<button class="tfur-button small" data-action="member-remove" data-uid="${uid}">${escapeHtml(t('group.removeMember'))}</button>`);
            if (meta.myRole === 2) actions.push(`<button class="tfur-button small" data-action="member-transfer" data-uid="${uid}">${escapeHtml(t('group.transferOwner'))}</button>`);
        }
        return `
            <div class="member-row">
                ${avatarHtml(getUserName(uid), { uid, small: true })}
                <div class="member-main">
                    <div class="member-name">${escapeHtml(getUserName(uid))}${isMe ? ` (${escapeHtml(t('group.you'))})` : ''}</div>
                    <div class="member-role">UID ${uid} · ${escapeHtml(roleLabel(m.role))}</div>
                </div>
                ${actions.length ? `<div class="member-actions">${actions.join('')}</div>` : ''}
            </div>`;
    }).join('') : `<div class="empty-hint">${escapeHtml(t('group.noMembers'))}</div>`;

    const requestsHtml = meta.myRole >= 1 ? `
        <div class="group-section">
            <div class="section-heading">${escapeHtml(t('group.joinRequests'))}</div>
            ${joinRequests.length ? joinRequests.map((r) => `
                <div class="request-row">
                    <div class="member-main">
                        <div class="member-name">${escapeHtml(r.username || `UID ${r.uid}`)}</div>
                        <div class="member-role">${r.inviter_uid ? escapeHtml(t('group.invitedBy', { name: r.inviter_name || `UID ${r.inviter_uid}` })) : escapeHtml(t('group.selfApply'))}</div>
                    </div>
                    <div class="member-actions">
                        <button class="tfur-button small primary" data-action="join-approve" data-rid="${r.rid}">${escapeHtml(t('group.approve'))}</button>
                        <button class="tfur-button small" data-action="join-reject" data-rid="${r.rid}">${escapeHtml(t('group.reject'))}</button>
                    </div>
                </div>`).join('') : `<div class="empty-hint">${escapeHtml(t('group.noJoinRequests'))}</div>`}
        </div>` : '';

    const inviteHtml = `
        <div class="group-section">
            <div class="section-heading">${escapeHtml(t('group.inviteFriend'))}</div>
            ${friendRooms.length ? `
                <div class="form-row">
                    <select id="gi-invite-select" class="tfur-input">${inviteOptions}</select>
                    <button class="tfur-button small primary" type="button" data-action="invite-friend">${escapeHtml(t('group.invite'))}</button>
                </div>` : `<div class="empty-hint">${escapeHtml(t('group.noInvitableFriends'))}</div>`}
        </div>`;

    const dangerHtml = meta.myRole === 2
        ? `<div class="group-section"><button class="tfur-button small" type="button" data-action="delete-group">${escapeHtml(t('group.deleteGroup'))}</button></div>`
        : (meta.myRole >= 0 && members.some((m) => Number(m.uid) === state.me.uid)
            ? `<div class="group-section"><button class="tfur-button small" type="button" data-action="leave-group">${escapeHtml(t('group.leaveGroup'))}</button></div>` : '');

    modal.bodyEl.innerHTML = `
        <div class="group-section">
            <div class="section-heading">${escapeHtml(t('group.basicInfo'))}</div>
            ${settingsHtml}
        </div>
        <div class="group-section">
            <div class="section-heading">${escapeHtml(t('group.members'))} (${members.length})</div>
            ${membersHtml}
        </div>
        ${requestsHtml}
        ${inviteHtml}
        ${dangerHtml}`;
    hydrateStickers(modal.bodyEl);
    hydrateIcons(modal.bodyEl);
    addModalActions(modal, gid);
}

function addModalActions(modal, gid) {
    modal.actionsEl.innerHTML = '';
    addModalButton(modal.actionsEl, t('group.close'), { onClick: closeModal });

    // 避免重复绑定：替换 bodyEl 监听
    if (modal.bodyClickHandler) modal.bodyEl.removeEventListener('click', modal.bodyClickHandler);
    modal.bodyClickHandler = async (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn || btn.disabled) return;
        const action = btn.dataset.action;
        const uid = btn.dataset.uid ? Number(btn.dataset.uid) : null;
        const rid = btn.dataset.rid ? Number(btn.dataset.rid) : null;
        try {
            if (action === 'save-settings') {
                const groupname = byId('gi-name')?.value?.trim() || '';
                const introduction = byId('gi-intro')?.value || '';
                const enter_hint = byId('gi-hint')?.value || '';
                const allow_direct_join = Boolean(byId('gi-direct')?.checked);
                const require_review = Boolean(byId('gi-review')?.checked);
                if (!groupname) {
                    await showNotice(t('group.nameRequired'));
                    return;
                }
                const res = await apiSecret('/group/update_settings', {
                    gid, groupname, introduction, enter_hint, allow_direct_join, require_review,
                });
                if (!isTrueValue(res)) throw new Error('API_ERROR');
                await showNotice(t('group.settingsSaved'));
                await loadChatList();
                await renderGroupInfoModal(gid);
                updateRoomHeader();
                renderRoomLists();
                return;
            }
            if (action === 'member-promote') {
                const res = await apiSecret('/group/add_admin', { gid, added: uid });
                if (!isTrueValue(res)) throw new Error('API_ERROR');
            } else if (action === 'member-demote') {
                const res = await apiSecret('/group/remove_admin', { gid, removed: uid });
                if (!isTrueValue(res)) throw new Error('API_ERROR');
            } else if (action === 'member-remove') {
                const ok = await UI.confirm(t('group.removeMember'), t('group.removeMemberConfirm', { name: getUserName(uid) }));
                if (!ok) return;
                const res = await apiSecret('/group/remove_member', { gid, removed: uid });
                if (!isTrueValue(res)) throw new Error('API_ERROR');
            } else if (action === 'member-transfer') {
                const ok = await UI.confirm(t('group.transferOwner'), t('group.transferOwnerConfirm', { name: getUserName(uid) }));
                if (!ok) return;
                const res = await apiSecret('/group/transfer_owner', { gid, new_owner: uid });
                if (!isTrueValue(res)) throw new Error('API_ERROR');
            } else if (action === 'join-approve' || action === 'join-reject') {
                const res = await apiSecret('/group/handle_join_request', { rid, approved: action === 'join-approve' });
                if (!isTrueValue(res)) throw new Error('API_ERROR');
            } else if (action === 'invite-friend') {
                const sel = byId('gi-invite-select');
                const invited = sel ? Number(sel.value) : NaN;
                if (!Number.isFinite(invited)) return;
                const res = await apiSecret('/group/invite', { gid, invited_uid: invited });
                if (res && typeof res === 'object' && res.pending === true) await showNotice(t('group.invitePending'));
                else if (res && typeof res === 'object' && res.pending === false) {
                    await showNotice(t('group.inviteSuccess'));
                    await loadChatList();
                } else throw new Error('API_ERROR');
            } else if (action === 'leave-group') {
                const ok = await UI.confirm(t('group.leaveGroup'), t('group.leaveConfirm'));
                if (!ok) return;
                const res = await apiSecret('/group/leave', { gid });
                if (!isTrueValue(res)) throw new Error('API_ERROR');
                closeModal();
                state.activeRoomId = null;
                updateDetailVisibility();
                updateRoomHeader();
                await loadChatList();
                return;
            } else if (action === 'delete-group') {
                const ok = await UI.confirm(t('group.deleteGroup'), t('group.deleteConfirm'));
                if (!ok) return;
                const res = await apiSecret('/group/delete_group', { gid });
                if (!isTrueValue(res)) throw new Error('API_ERROR');
                closeModal();
                state.activeRoomId = null;
                updateDetailVisibility();
                updateRoomHeader();
                await loadChatList();
                return;
            }
            await ensureGroupMeta(gid, true);
            await renderGroupInfoModal(gid);
            updateRoomHeader();
            renderRoomLists();
        } catch (err) {
            await showError(err);
        }
    };
    modal.bodyEl.addEventListener('click', modal.bodyClickHandler);
}

async function openGroupInfoModal() {
    const room = activeRoom();
    if (!room || room.room_type !== 'group') return;
    const gid = Number(room.partner_uid);
    const modal = openModal(t('group.info'), { wide: true });
    modal.bodyEl.innerHTML = `<div class="empty-hint">${escapeHtml(t('common.loading'))}</div>`;
    await renderGroupInfoModal(gid);
}

async function openPinnedMessagesModal() {
    const room = activeRoom();
    if (!room || room.room_type !== 'group') return;
    const gid = Number(room.partner_uid);
    const modal = openModal(t('group.pinnedMessages'), { wide: true });
    modal.kind = 'pinned';
    addModalButton(modal.actionsEl, t('group.close'), { onClick: closeModal });
    modal.bodyEl.innerHTML = `<div class="empty-hint">${escapeHtml(t('common.loading'))}</div>`;
    try {
        await ensureGroupMeta(gid);
        if (state.activeModal !== modal) return;
        const meta = getGroupMetaSync(gid);
        const canUnpin = meta.myRole >= 1;
        const pins = await apiSecret('/group/pinned_messages', { gid });
        if (state.activeModal !== modal) return;
        if (!Array.isArray(pins) || !pins.length) {
            modal.bodyEl.innerHTML = `<div class="empty-hint">${escapeHtml(t('group.noPinned'))}</div>`;
        } else {
            const uids = [];
            pins.forEach((p) => {
                if (p.message?.sender_uid != null) uids.push(Number(p.message.sender_uid));
                if (p.pinned_by_uid != null) uids.push(Number(p.pinned_by_uid));
            });
            await ensureUsers(uids);
            if (state.activeModal !== modal) return;
            modal.bodyEl.innerHTML = pins.map((p) => {
                const m = p.message || {};
                const sender = getUserName(m.sender_uid);
                let text;
                if (isDeleted(m)) text = t('chat.msgRecalled');
                else if (m.content_type === 'file') text = `${t('chat.filePrefix')} ${m.file_name || m.file?.file_name || m.content || ''}`;
                else text = m.content || '';
                return `
                    <div class="pin-row">
                        <div class="member-main">
                            <div class="member-name">${escapeHtml(sender)} · ${escapeHtml(formatTime(m.send_time))}</div>
                            <div class="member-role md-inline" style="white-space:pre-wrap;word-break:break-word;">${renderInlineMarkdown(truncateText(text, 240))}</div>
                            <div class="member-role">${escapeHtml(t('group.pinnedBy', { name: getUserName(p.pinned_by_uid) }))}</div>
                        </div>
                        ${canUnpin ? `<div class="member-actions"><button class="tfur-button small" data-action="unpin" data-pin-id="${p.pin_id}">${escapeHtml(t('group.unpinMessage'))}</button></div>` : ''}
                    </div>`;
            }).join('');
            hydrateStickers(modal.bodyEl);
            hydrateIcons(modal.bodyEl);
        }
        modal.bodyEl.onclick = async (e) => {
            const btn = e.target.closest('[data-action="unpin"]');
            if (!btn) return;
            const pinId = Number(btn.dataset.pinId);
            try {
                const res = await apiSecret('/group/unpin_message', { gid, pin_id: pinId });
                if (!isTrueValue(res)) throw new Error('API_ERROR');
                await openPinnedMessagesModal();
            } catch (err) {
                await showError(err);
            }
        };
    } catch (err) {
        if (state.activeModal === modal) {
            modal.bodyEl.innerHTML = `<div class="empty-hint">${escapeHtml(describeError(err))}</div>`;
        }
    }
}

// ============================================================
// 论坛
// ============================================================

async function loadForums() {
    try {
        const data = await apiPublic('/forum/get_forum_list');
        if (!Array.isArray(data)) return;
        state.forums = data.map((row) => {
            if (Array.isArray(row)) {
                return {
                    fid: Number(row[0]),
                    name: row[1] ?? `Forum ${row[0]}`,
                    creater: row[2] !== undefined && row[2] !== null ? Number(row[2]) : null,
                    create_time: row[3],
                    introduction: row[4] || '',
                    post_num: Number(row[5]) || 0,
                };
            }
            return null;
        }).filter(Boolean);
        if (state.activeForumId !== null) {
            const f = state.forums.find((x) => x.fid === state.activeForumId);
            if (f) state.activeForum = f;
        }
        renderForumsSidebar();
        if (state.activeNav === 'nav-forums') renderForumView();
    } catch (err) {
        console.warn('加载论坛列表失败:', err.message);
    }
}

function renderForumsSidebar() {
    const el = byId('forums-list');
    if (!el) return;
    if (!state.forums.length) {
        el.innerHTML = `<div class="empty-hint">${escapeHtml(t('chat.noForums'))}</div>`;
        return;
    }
    el.innerHTML = state.forums.map((f) => `
        <div class="forum-item${f.fid === state.activeForumId ? ' active' : ''}" data-fid="${f.fid}">
            ${avatarHtml(f.name, { uid: f.fid, type: 'forum', small: true })}
            <div class="forum-item-body">
                <div class="forum-item-name">${escapeHtml(f.name)}</div>
                <div class="forum-item-intro md-inline">${renderInlineMarkdown(f.introduction || '')}</div>
            </div>
            <div class="forum-item-count">${escapeHtml(t('forum.postCount', { count: f.post_num }))}</div>
        </div>`).join('');
    hydrateStickers(el);
}

async function openForum(fid) {
    const fidNum = Number(fid);
    if (!Number.isFinite(fidNum)) return;
    let forum = state.forums.find((f) => f.fid === fidNum);
    if (!forum) {
        forum = {
            fid: fidNum,
            name: `Forum ${fidNum}`,
            creater: null,
            introduction: '',
            post_num: 0,
        };
    }
    if (state.activePostId) {
        state.activePostId = null;
        state.activePostData = null;
    }
    state.activeForumId = fidNum;
    state.activeForum = forum;
    if (state.activeNav !== 'nav-forums') await setActiveNav('nav-forums');
    updateDetailVisibility();
    renderForumsSidebar();
    await loadForumPosts(fidNum);
    renderForumView();
}

async function loadForumPosts(fid) {
    try {
        const data = await apiPublic(`/forum/get_post_list/${Number(fid)}`);
        let rows = [];
        let pinnedPid = null;
        if (data && typeof data === 'object' && !Array.isArray(data)) {
            if (Array.isArray(data.post_rows)) rows = data.post_rows;
            else if (Array.isArray(data.posts)) rows = data.posts;
            pinnedPid = data.pinned_pid ?? null;
        } else if (Array.isArray(data)) {
            rows = data;
        }
        rows = rows.map((p) => {
            if (Array.isArray(p)) {
                // 兼容旧版 [fid, pid, title, creater, content, send_time]
                return {
                    fid: Number(p[0]), pid: Number(p[1]), title: p[2],
                    creater: Number(p[3]), author_uid: Number(p[3]),
                    content: p[4], send_time: p[5], attachments: [],
                };
            }
            return {
                fid: Number(p.fid ?? fid),
                pid: Number(p.pid),
                title: p.title || '',
                creater: Number(p.creater ?? p.author_uid),
                author_uid: Number(p.author_uid ?? p.creater),
                content: p.content || '',
                send_time: p.send_time,
                attachments: Array.isArray(p.attachments) ? p.attachments : [],
            };
        }).filter((p) => Number.isFinite(p.pid));
        state.forumPosts = rows;
        state.pinnedPid = pinnedPid !== undefined && pinnedPid !== null ? Number(pinnedPid) : null;
        const uids = rows.map((p) => p.author_uid).filter((u) => Number.isFinite(u));
        if (uids.length) await ensureUsers(uids);
        renderForumView();
    } catch (err) {
        console.warn('加载帖子列表失败:', err.message);
        state.forumPosts = [];
        state.pinnedPid = null;
        renderForumView();
    }
}

function canManageForum() {
    const forum = state.activeForum;
    if (!forum) return false;
    if (['admin', 'root'].includes(state.me.stat)) return true;
    return Number(forum.creater) === state.me.uid;
}

function renderForumView() {
    if (state.activeNav !== 'nav-forums') return;
    const titleEl = byId('forum-view-title');
    const subEl = byId('forum-view-sub');
    const contentEl = byId('forum-content');
    const newPostBtn = byId('btn-new-post');
    const forum = state.activeForum;
    if (!forum || !contentEl) {
        updateDetailVisibility();
        return;
    }
    if (titleEl) titleEl.textContent = forum.name;
    if (subEl) {
        if (state.activePostId) {
            subEl.textContent = t('forum.postDetail');
        } else {
            const introHtml = forum.introduction
                ? `<span class="md-inline">${renderInlineMarkdown(forum.introduction)}</span> · `
                : '';
            subEl.innerHTML = `${introHtml}${escapeHtml(t('forum.postCount', { count: state.forumPosts.length || forum.post_num || 0 }))}`;
            hydrateStickers(subEl);
        }
    }
    if (newPostBtn) {
        newPostBtn.classList.toggle('unshown', Boolean(state.activePostId));
    }

    if (state.activePostId) {
        if (state.activePostData) {
            renderPostDetail(contentEl);
        } else {
            contentEl.innerHTML = `<div class="empty-hint">${escapeHtml(t('common.loading'))}</div>`;
        }
    } else {
        renderPostsList(contentEl, forum);
    }
    updateDetailVisibility();
}

function renderPostsList(container, forum) {
    let posts = [...state.forumPosts];
    posts.sort((a, b) => {
        const pa = state.pinnedPid !== null && Number(a.pid) === state.pinnedPid ? 1 : 0;
        const pb = state.pinnedPid !== null && Number(b.pid) === state.pinnedPid ? 1 : 0;
        if (pa !== pb) return pb - pa;
        return (Number(b.send_time) || 0) - (Number(a.send_time) || 0);
    });
    if (!posts.length) {
        container.innerHTML = `<div class="forum-card"><h3 style="margin-bottom:8px;">${escapeHtml(forum.name)}</h3><div class="muted-text md-inline">${renderInlineMarkdown(forum.introduction || '')}</div><div class="empty-hint" style="padding-left:0;">${escapeHtml(t('forum.noPosts'))}</div></div>`;
        hydrateStickers(container);
        return;
    }
    const canPin = canManageForum();
    container.innerHTML = posts.map((p) => {
        const isPinned = state.pinnedPid !== null && Number(p.pid) === state.pinnedPid;
        const author = getUserName(p.author_uid);
        return `
            <div class="post-card" data-pid="${p.pid}">
                <div class="post-card-head">
                    <div class="post-card-title md-inline">${isPinned ? `<span class="post-pin-flag">${escapeHtml(t('forum.pinned'))}</span>` : ''}${renderInlineMarkdown(p.title || t('forum.untitled'))}</div>
                    ${canPin ? `<button class="tfur-button small post-card-pin-btn" type="button" data-action="toggle-pin-post" data-pid="${escapeHtml(String(p.pid))}">${escapeHtml(isPinned ? t('forum.unpinPost') : t('forum.pinPost'))}</button>` : ''}
                </div>
                <div class="post-card-meta"><span class="post-author-chip">${avatarHtml(author, { uid: p.author_uid, small: true })}<span>${escapeHtml(author)}</span></span><span>${escapeHtml(formatTime(p.send_time))}</span>${p.attachments?.length ? `<span>${escapeHtml(t('forum.attachmentCount', { count: p.attachments.length }))}</span>` : ''}</div>
                <div class="post-card-preview">${escapeHtml(truncateText(p.content || '', 180))}</div>
            </div>`;
    }).join('');
    hydrateStickers(container);
    hydrateIcons(container);
}

function renderPostDetail(container) {
    const data = state.activePostData;
    if (!data || !data.post) {
        container.innerHTML = `<div class="empty-hint">${escapeHtml(t('forum.postNotFound'))}</div>`;
        return;
    }
    const post = data.post;
    const author = getUserName(post.author_uid);
    const canDeletePost = Number(post.author_uid) === state.me.uid || canManageForum();
    const canPin = canManageForum();
    const isPinned = state.pinnedPid !== null && Number(state.pinnedPid) === Number(post.pid);
    const attachments = Array.isArray(post.attachments) ? post.attachments : [];
    const attachmentHtml = attachments.length ? `
        <div class="attachment-list">
            ${attachments.map((a) => {
                const name = a.file_name || a.filename || a.hash || '';
                const url = a.download_url || `/file/get_file/${a.hash || ''}`;
                const size = formatFileSize(a.size);
                return `<span class="attachment-chip" data-action="open-attachment" data-url="${escapeHtml(url)}">${escapeHtml(name)}${size ? ` (${escapeHtml(size)})` : ''}</span>`;
            }).join('')}
        </div>` : '';

    const comments = Array.isArray(data.comments) ? data.comments : [];
    const commentsHtml = comments.length ? comments.map((c) => {
        const canDelete = Number(c.uid) === state.me.uid || canManageForum();
        const cAuthor = getUserName(c.uid);
        return `
            <div class="comment-card">
                <div class="comment-head">
                    <span class="comment-author">${avatarHtml(cAuthor, { uid: c.uid, small: true })}<span>${escapeHtml(cAuthor)}</span></span>
                    <span>${escapeHtml(formatDateTime(c.time))}${canDelete ? ` <button class="tfur-button small" data-action="delete-comment" data-time="${escapeHtml(String(c.time))}">${escapeHtml(t('forum.delete'))}</button>` : ''}</span>
                </div>
                <div class="comment-content md-content">${renderMarkdown(c.content || '')}</div>
            </div>`;
    }).join('') : `<div class="empty-hint">${escapeHtml(t('forum.noComments'))}</div>`;

    container.innerHTML = `
        <div class="post-detail">
            <div class="post-detail-title md-inline">${isPinned ? `<span class="post-pin-flag">${escapeHtml(t('forum.pinned'))}</span> ` : ''}${renderInlineMarkdown(post.title || t('forum.untitled'))}</div>
            <div class="post-detail-meta">
                <span class="post-author-chip">${avatarHtml(author, { uid: post.author_uid, small: true })}<span>${escapeHtml(author)} (UID ${post.author_uid})</span></span>
                <span>${escapeHtml(formatDateTime(post.send_time))}</span>
                <span>F${post.fid} · P${post.pid}</span>
            </div>
            ${attachmentHtml}
            <div class="post-detail-content md-content">${renderMarkdown(post.content || '')}</div>
            <div class="notify-actions">
                <button class="tfur-button small" data-action="back-to-posts">${escapeHtml(t('forum.backToPosts'))}</button>
                ${canPin ? `<button class="tfur-button small" data-action="toggle-pin-post">${escapeHtml(isPinned ? t('forum.unpinPost') : t('forum.pinPost'))}</button>` : ''}
                ${canDeletePost ? `<button class="tfur-button small" data-action="delete-post">${escapeHtml(t('forum.deletePost'))}</button>` : ''}
            </div>
        </div>
        <div class="section-heading">${escapeHtml(t('forum.comments', { count: comments.length }))}</div>
        ${commentsHtml}
        <div class="comment-form">
            <textarea id="post-comment-input" class="tfur-input" placeholder="${escapeHtml(t('forum.commentPlaceholder'))}"></textarea>
            <div style="display:flex;justify-content:flex-end;">
                <button class="tfur-button primary small" data-action="send-comment">${escapeHtml(t('forum.sendComment'))}</button>
            </div>
        </div>`;
    hydrateStickers(container);
    hydrateIcons(container);
}

async function openPost(fid, pid) {
    const fidNum = Number(fid);
    const pidNum = Number(pid);
    if (!Number.isFinite(fidNum) || !Number.isFinite(pidNum)) return;
    if (!state.activeForum || state.activeForum.fid !== fidNum) {
        const forum = state.forums.find((f) => f.fid === fidNum) || {
            fid: fidNum, name: `Forum ${fidNum}`, creater: null, introduction: '', post_num: 0,
        };
        state.activeForum = forum;
    }
    state.activeForumId = fidNum;
    state.activePostId = pidNum;
    state.activePostData = null;
    if (state.activeNav !== 'nav-forums') await setActiveNav('nav-forums');
    renderForumView();
    try {
        const [postData, commentsData] = await Promise.all([
            apiPublic(`/forum/get_post/${fidNum}/${pidNum}`),
            apiPublic(`/forum/get_all_comments/${fidNum}/${pidNum}`),
        ]);
        let post = null;
        if (postData && typeof postData === 'object' && !Array.isArray(postData) && postData.pid !== undefined) {
            post = {
                fid: Number(postData.fid ?? fidNum),
                pid: Number(postData.pid ?? pidNum),
                title: postData.title || '',
                creater: Number(postData.creater ?? postData.author_uid),
                author_uid: Number(postData.author_uid ?? postData.creater),
                content: postData.content || '',
                send_time: postData.send_time,
                attachments: Array.isArray(postData.attachments) ? postData.attachments : [],
            };
        }
        const comments = [];
        if (commentsData && typeof commentsData === 'object' && !Array.isArray(commentsData)) {
            Object.entries(commentsData).forEach(([time, value]) => {
                if (!Array.isArray(value)) return;
                comments.push({
                    time,
                    uid: Number(value[0]),
                    content: String(value[1] ?? ''),
                });
            });
            comments.sort((a, b) => Number(a.time) - Number(b.time));
        }
        if (!post) {
            state.activePostId = null;
            state.activePostData = null;
            renderForumView();
            await showNotice(t('forum.postNotFound'));
            return;
        }
        const uids = [post.author_uid, ...comments.map((c) => c.uid)];
        await ensureUsers(uids);
        state.activePostData = { post, comments };
        renderForumView();
        if (state.activePostId === pidNum && state.activeNav === 'nav-forums') renderForumShowInSidebar();
    } catch (err) {
        console.warn('打开帖子失败:', err.message);
        state.activePostId = null;
        state.activePostData = null;
        renderForumView();
        await showError(err);
    }
}

function renderForumShowInSidebar() {
    // 占位：确保论坛列表高亮当前论坛
    renderForumsSidebar();
}

async function openCreateForumModal() {
    const modal = openModal(t('forum.createTitle'));
    modal.bodyEl.innerHTML = `
        <div class="form-field"><label>${escapeHtml(t('forum.name'))}</label><input id="forum-create-name" class="tfur-input" type="text"></div>
        <div class="form-field"><label>${escapeHtml(t('forum.introduction'))}</label><textarea id="forum-create-intro"></textarea></div>
        <div class="form-error" id="forum-create-error"></div>`;
    addModalButton(modal.actionsEl, t('ui.cancel'), { onClick: closeModal });
    addModalButton(modal.actionsEl, t('forum.createConfirm'), {
        primary: true,
        onClick: async () => {
            const name = byId('forum-create-name')?.value?.trim() || '';
            const intro = byId('forum-create-intro')?.value || '';
            const errEl = byId('forum-create-error');
            if (!name) {
                if (errEl) errEl.textContent = t('forum.nameRequired');
                return;
            }
            try {
                const res = await apiSecret('/forum/create_forum', { forum_name: name, introduction: intro });
                if (!isTrueValue(res)) throw new Error('API_ERROR');
                closeModal();
                await showNotice(t('forum.createSuccess'));
                await loadForums();
            } catch (err) {
                if (errEl) errEl.textContent = describeError(err);
            }
        },
    });
}

async function openCreatePostModal() {
    const forum = state.activeForum;
    if (!forum) return;
    const modal = openModal(t('forum.newPost'), { wide: true });
    const attachments = [];
    modal.bodyEl.innerHTML = `
        <div class="form-field"><label>${escapeHtml(t('forum.postTitle'))}</label><input id="post-title-input" class="tfur-input" type="text"></div>
        <div class="form-field"><label>${escapeHtml(t('forum.postContent'))}</label><textarea id="post-content-input" style="min-height:140px;"></textarea></div>
        <div class="form-field">
            <label>${escapeHtml(t('forum.attachments'))}</label>
            <div><button class="tfur-button small" type="button" id="post-attach-btn">${escapeHtml(t('forum.addAttachment'))}</button></div>
            <div id="post-attachment-list"></div>
        </div>
        <div class="form-error" id="post-create-error"></div>`;

    const renderAttachments = () => {
        const listEl = byId('post-attachment-list');
        if (!listEl) return;
        listEl.innerHTML = attachments.map((a, i) => `
            <div class="attachment-manage-row">
                <span>${escapeHtml(a.file_name || a.filename || a.hash || '')}</span>
                <button class="tfur-button small" type="button" data-remove-index="${i}"><span class="btn-icon" data-icon="dismiss" data-icon-size="16"></span></button>
            </div>`).join('');
        hydrateIcons(listEl);
    };
    const attachBtn = byId('post-attach-btn');
    if (attachBtn) {
        attachBtn.onclick = async () => {
            let filePath = null;
            try { filePath = await window.electronAPI.selectFile(); } catch { return; }
            if (!filePath) return;
            UI.showLoading(t('chat.uploading'));
            try {
                const uploaded = await uploadFile(filePath);
                attachments.push({
                    hash: uploaded.hash,
                    file_name: uploaded.file?.file_name || uploaded.file?.filename || filePath.split(/[\\/]/).pop(),
                });
                renderAttachments();
            } catch (err) {
                await showError(err);
            } finally {
                UI.hideLoading();
            }
        };
    }
    const listEl = byId('post-attachment-list');
    if (listEl) {
        listEl.onclick = (e) => {
            const btn = e.target.closest('[data-remove-index]');
            if (!btn) return;
            const idx = Number(btn.dataset.removeIndex);
            if (Number.isInteger(idx)) {
                attachments.splice(idx, 1);
                renderAttachments();
            }
        };
    }

    addModalButton(modal.actionsEl, t('ui.cancel'), { onClick: closeModal });
    addModalButton(modal.actionsEl, t('forum.publish'), {
        primary: true,
        onClick: async () => {
            const title = byId('post-title-input')?.value?.trim() || '';
            const content = byId('post-content-input')?.value || '';
            const errEl = byId('post-create-error');
            if (!title && !content.trim()) {
                if (errEl) errEl.textContent = t('forum.postEmpty');
                return;
            }
            try {
                const res = await apiSecret('/forum/send_post', {
                    fid: forum.fid,
                    title,
                    content,
                    attachment_hashes: attachments.map((a) => a.hash),
                });
                if (!isTrueValue(res)) throw new Error('API_ERROR');
                closeModal();
                await showNotice(t('forum.publishSuccess'));
                await loadForumPosts(forum.fid);
                await loadForums();
            } catch (err) {
                if (errEl) errEl.textContent = describeError(err);
            }
        },
    });
}

async function handleForumContentClick(e) {
    const actionEl = e.target.closest('[data-action]');
    if (actionEl) {
        const action = actionEl.dataset.action;
        const fid = state.activeForumId;
        const pid = state.activePostId;
        try {
            if (action === 'open-attachment') {
                const url = actionEl.dataset.url;
                if (url) await openExternal(absoluteUrl(url));
                return;
            }
            if (action === 'back-to-posts') {
                state.activePostId = null;
                state.activePostData = null;
                renderForumView();
                return;
            }
            if (action === 'send-comment') {
                const input = byId('post-comment-input');
                const comment = input?.value?.trim() || '';
                if (!comment) return;
                const res = await apiSecret('/forum/comment', { fid, pid, comment });
                if (!isTrueValue(res)) throw new Error('API_ERROR');
                if (input) input.value = '';
                await openPost(fid, pid);
                return;
            }
            if (action === 'delete-post') {
                const ok = await UI.confirm(t('forum.deletePost'), t('forum.deletePostConfirm'));
                if (!ok) return;
                const res = await apiSecret('/forum/remove_post', { fid, pid });
                if (!isTrueValue(res)) throw new Error('API_ERROR');
                state.activePostId = null;
                state.activePostData = null;
                await loadForumPosts(fid);
                await loadForums();
                renderForumView();
                return;
            }
            if (action === 'delete-comment') {
                const time = actionEl.dataset.time;
                if (!time) return;
                const ok = await UI.confirm(t('forum.delete'), t('forum.deleteCommentConfirm'));
                if (!ok) return;
                const res = await apiSecret('/forum/remove_comment', { fid, pid, send_time: time });
                if (!isTrueValue(res)) throw new Error('API_ERROR');
                await openPost(fid, pid);
                return;
            }
            if (action === 'toggle-pin-post') {
                const targetPid = actionEl.dataset.pid !== undefined
                    ? Number(actionEl.dataset.pid)
                    : Number(pid);
                if (!Number.isFinite(targetPid)) return;
                const isPinned = state.pinnedPid !== null && Number(state.pinnedPid) === targetPid;
                const res = await apiSecret(isPinned ? '/forum/unpin_post' : '/forum/pin_post', { fid, pid: targetPid });
                if (!isTrueValue(res)) throw new Error('API_ERROR');
                await loadForumPosts(fid);
                renderForumView();
                return;
            }
        } catch (err) {
            await showError(err);
        }
        return;
    }
    if (state.activePostId) return;
    const card = e.target.closest('.post-card');
    if (card && card.dataset.pid) {
        await openPost(state.activeForumId, Number(card.dataset.pid));
    }
}

async function performForumSearch() {
    const input = byId('forum-search-input');
    const resultsEl = byId('forum-search-results');
    const listEl = byId('forums-list');
    if (!input || !resultsEl || !listEl) return;
    const query = input.value.trim();
    if (!query) {
        state.forumSearchActive = false;
        resultsEl.classList.add('unshown');
        resultsEl.innerHTML = '';
        listEl.classList.remove('unshown');
        return;
    }
    state.forumSearchActive = true;
    resultsEl.classList.remove('unshown');
    listEl.classList.add('unshown');
    resultsEl.innerHTML = `<div class="empty-hint">${escapeHtml(t('common.loading'))}</div>`;
    try {
        const data = await apiPublic('/forum/search', { query, offset: 0, limit: 30 });
        if (!data || typeof data !== 'object') {
            resultsEl.innerHTML = `<div class="empty-hint">${escapeHtml(t('forum.searchEmpty'))}</div>`;
            return;
        }
        const forums = Array.isArray(data.forums) ? data.forums : [];
        const posts = Array.isArray(data.posts) ? data.posts : [];
        if (!forums.length && !posts.length) {
            resultsEl.innerHTML = `<div class="empty-hint">${escapeHtml(t('forum.searchEmpty'))}</div>`;
            return;
        }
        const uids = posts.map((p) => Number(p.sender_uid)).filter((n) => Number.isFinite(n));
        if (uids.length) await ensureUsers(uids);
        let html = '';
        if (forums.length) {
            html += `<div class="list-section-title">${escapeHtml(t('chat.forums'))}</div>`;
            html += forums.map((f) => `
                <div class="forum-item" data-fid="${f.fid}">
                    <div class="forum-item-body">
                        <div class="forum-item-name">${escapeHtml(f.forum_name || `Forum ${f.fid}`)}</div>
                        <div class="forum-item-intro md-inline">${renderInlineMarkdown(f.introduction || '')}</div>
                    </div>
                    <div class="forum-item-count">${escapeHtml(t('forum.postCount', { count: f.post_num || 0 }))}</div>
                </div>`).join('');
        }
        if (posts.length) {
            html += `<div class="list-section-title">${escapeHtml(t('forum.posts'))}</div>`;
            html += posts.map((p) => `
                <div class="forum-item" data-fid="${p.fid}" data-pid="${p.pid}">
                    <div class="forum-item-body">
                        <div class="forum-item-name md-inline">${renderInlineMarkdown(p.title || t('forum.untitled'))}</div>
                        <div class="forum-item-intro md-inline">${escapeHtml(getUserName(p.sender_uid))} · ${renderInlineMarkdown(truncateText(p.content || '', 60))}</div>
                    </div>
                </div>`).join('');
        }
        resultsEl.innerHTML = html;
        hydrateStickers(resultsEl);
    } catch (err) {
        resultsEl.innerHTML = `<div class="empty-hint">${escapeHtml(describeError(err))}</div>`;
    }
}

function openReviewQueueModal() {
    if (!['admin', 'root'].includes(state.me.stat)) return;
    const modal = openModal(t('forum.reviewQueue'), { wide: true });
    const renderQueue = async () => {
        modal.bodyEl.innerHTML = `<div class="empty-hint">${escapeHtml(t('common.loading'))}</div>`;
        modal.actionsEl.innerHTML = '';
        addModalButton(modal.actionsEl, t('ui.cancel'), { onClick: closeModal });
        try {
            const data = await apiSecret('/forum/get_approving_forum_list', {});
            if (state.activeModal !== modal) return;
            if (!data || typeof data !== 'object' || Array.isArray(data)) {
                modal.bodyEl.innerHTML = `<div class="empty-hint">${escapeHtml(t('forum.reviewNoPermission'))}</div>`;
                return;
            }
            const entries = Object.entries(data).filter(([key]) => /^\d+$/.test(key));
            if (!entries.length) {
                modal.bodyEl.innerHTML = `<div class="empty-hint">${escapeHtml(t('forum.queueEmpty'))}</div>`;
                return;
            }
            modal.bodyEl.innerHTML = entries.map(([qid, item]) => `
                <div class="request-row">
                    <div class="member-main">
                        <div class="member-name">${escapeHtml(item.forumname || '')} ${item.type === 'edit' ? escapeHtml(t('forum.editReview')) : ''} <span class="member-role">Q${escapeHtml(qid)}</span></div>
                        <div class="member-role">${escapeHtml(item.introduction || '')}</div>
                    </div>
                    <div class="member-actions">
                        <button class="tfur-button small primary" data-action="review-approve" data-qid="${escapeHtml(qid)}">${escapeHtml(t('forum.approve'))}</button>
                        <button class="tfur-button small" data-action="review-reject" data-qid="${escapeHtml(qid)}">${escapeHtml(t('forum.reject'))}</button>
                    </div>
                </div>`).join('');
            modal.bodyEl.onclick = async (e) => {
                const btn = e.target.closest('[data-action]');
                if (!btn) return;
                const qidRaw = btn.dataset.qid;
                const qid = /^\d+$/.test(String(qidRaw)) ? Number(qidRaw) : qidRaw;
                try {
                    if (btn.dataset.action === 'review-approve') {
                        const res = await apiSecret('/forum/approve_forum', { qid });
                        if (!isTrueValue(res)) throw new Error('API_ERROR');
                    } else {
                        const ok = await UI.confirm(t('forum.rejectReview'), t('forum.rejectReasonOptional'));
                        if (!ok) return;
                        const res = await apiSecret('/forum/reject_forum', { qid, reason: '' });
                        if (!isTrueValue(res)) throw new Error('API_ERROR');
                    }
                    await renderQueue();
                    loadForums().catch(() => {});
                } catch (err) {
                    await showError(err);
                }
            };
        } catch (err) {
            if (state.activeModal === modal) {
                modal.bodyEl.innerHTML = `<div class="empty-hint">${escapeHtml(t('forum.reviewNoPermission'))}</div>`;
            }
        }
    };
    renderQueue();
}

// ============================================================
// 提及候选
// ============================================================

function hideMentionPopup() {
    const popup = byId('mention-popup');
    if (popup) {
        popup.classList.add('unshown');
        popup.innerHTML = '';
    }
    state.mention.items = [];
    state.mention.tokenStart = -1;
}

async function ensureMentionCandidates() {
    if (state.mention.candidates) return state.mention.candidates;
    if (state.mention.loading) return null;
    state.mention.loading = true;
    try {
        const data = await apiSecret('/auth/mention_candidates', {});
        if (Array.isArray(data)) {
            state.mention.candidates = data.map((item) => ({
                uid: Number(item.uid),
                username: String(item.username ?? ''),
            })).filter((item) => item.username);
        } else {
            state.mention.candidates = [];
        }
        return state.mention.candidates;
    } catch (err) {
        console.warn('加载提及候选失败:', err.message);
        return null;
    } finally {
        state.mention.loading = false;
    }
}

async function handleMentionInput() {
    const input = byId('message-input');
    const popup = byId('mention-popup');
    if (!input || !popup) return;
    const pos = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, pos);
    const match = before.match(/(^|\s)@([^\s@]{0,32})$/);
    if (!match) {
        hideMentionPopup();
        return;
    }
    const token = match[2] || '';
    const tokenStart = pos - token.length - 1; // '@' 的位置
    const candidates = await ensureMentionCandidates();
    if (!candidates) {
        hideMentionPopup();
        return;
    }
    const lower = token.toLowerCase();
    const items = candidates
        .filter((c) => c.uid !== state.me.uid && c.username.toLowerCase().includes(lower))
        .slice(0, 8);
    if (!items.length) {
        hideMentionPopup();
        return;
    }
    state.mention.items = items;
    state.mention.tokenStart = tokenStart;
    popup.innerHTML = items.map((c) => (
        `<div class="mention-item" data-uid="${c.uid}" data-username="${escapeHtml(c.username)}">@${escapeHtml(c.username)}</div>`
    )).join('');
    popup.classList.remove('unshown');
}

function insertMention(username) {
    const input = byId('message-input');
    if (!input) return;
    const pos = input.selectionStart ?? input.value.length;
    const start = state.mention.tokenStart >= 0 ? state.mention.tokenStart : pos;
    const before = input.value.slice(0, start);
    const after = input.value.slice(pos);
    const inserted = `@${username} `;
    input.value = `${before}${inserted}${after}`;
    const cursor = before.length + inserted.length;
    input.setSelectionRange(cursor, cursor);
    hideMentionPopup();
    input.focus();
    updateInputHint();
}

function selectMentionByIndex(index) {
    const item = state.mention.items[index];
    if (!item) return false;
    insertMention(item.username);
    return true;
}

// ============================================================
// 联系人快捷打开
// ============================================================

async function openDirectByUid(uid) {
    const uidNum = Number(uid);
    if (!Number.isFinite(uidNum)) return;
    if (uidNum === Number(state.me.uid)) {
        const selfRoom = ensureSelfRoom();
        await setActiveNav('nav-chat');
        await selectRoom(selfRoom.room_id);
        return;
    }
    const roomId = `U${uidNum}`;
    let room = state.roomsById.get(roomId);
    if (!room) {
        await loadChatList();
        room = state.roomsById.get(roomId);
    }
    if (!room) {
        const user = await resolveUser(uidNum);
        room = createMinimalRoom(roomId, {});
        room.username = user?.username || getUserName(uidNum);
        room.is_friend = false;
        state.extraRooms.set(roomId, room);
        state.rooms.push(room);
        state.roomsById.set(roomId, room);
    }
    await setActiveNav('nav-chat');
    await selectRoom(roomId);
}

// ============================================================
// 事件绑定
// ============================================================

function wireEvents() {
    // 导航栏
    NAV_ITEMS.forEach((item) => {
        bindClick(item.id, async () => {
            await setActiveNav(item.id);
            if (item.id === 'nav-chat') {
                renderRoomLists();
            } else if (item.id === 'nav-contacts') {
                renderContacts();
                renderFriendRequests();
            } else if (item.id === 'nav-alert') {
                renderNotifications();
                renderNotificationDetail();
            } else if (item.id === 'nav-forums') {
                renderForumsSidebar();
                if (state.activeForumId !== null) {
                    if (state.activePostId && state.activePostData) renderForumView();
                    else loadForumPosts(state.activeForumId).then(() => renderForumView());
                }
            } else if (item.id === 'nav-info') {
                await renderAboutPanel('info-side-ver');
            }
        });
    });
    bindClick('nav-settings', () => { location.href = 'settings.html'; });
    bindClick('btn-admin-users', () => {
        if (!['admin', 'root'].includes(state.me.stat)) return;
        location.href = 'admin.html?tab=admin';
    });
    bindClick('btn-root-settings', () => {
        if (state.me.stat !== 'root') return;
        location.href = 'admin.html?tab=root';
    });

    // 关于页
    SIDEBAR_ABOUT.forEach((id) => {
        bindClick(id, async () => { await renderAboutPanel(id); });
    });
    const aboutContent = byId('about-content');
    if (aboutContent) {
        aboutContent.addEventListener('click', (e) => {
            const link = e.target.closest('.out-link');
            if (link && link.dataset.url) UI.aalert(link.dataset.url);
        });
    }

    // 会话列表点击
    const roomClickHandler = async (e) => {
        const item = e.target.closest('[data-room-id]');
        if (!item) return;
        await selectRoom(item.dataset.roomId);
    };
    ['contact-list', 'group-list', 'contacts-list', 'contacts-groups-list'].forEach((id) => {
        const el = byId(id);
        if (el) el.addEventListener('click', roomClickHandler);
    });

    // 联系人
    bindClick('btn-add-friend', handleAddFriend);
    const contactsFilterInput = byId('contacts-filter-input');
    if (contactsFilterInput) {
        contactsFilterInput.addEventListener('input', renderContacts);
    }
    const addFriendInput = byId('add-friend-input');
    if (addFriendInput) {
        addFriendInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                handleAddFriend();
            }
        });
    }
    const friendReqEl = byId('friend-requests-list');
    if (friendReqEl) {
        friendReqEl.addEventListener('click', async (e) => {
            const btn = e.target.closest('[data-action]');
            if (!btn) return;
            const pos = Number(btn.dataset.notifyPos);
            const notif = Number.isInteger(pos) && state.notifications[pos] ? state.notifications[pos] : null;
            if (btn.dataset.action === 'friend-accept') {
                await handleFriendDeal(Number(btn.dataset.uid), 'allow', notif);
                await markNotificationRead(notif);
            } else if (btn.dataset.action === 'friend-reject') {
                await handleFriendDeal(Number(btn.dataset.uid), 'reject', notif);
                await markNotificationRead(notif);
            }
        });
    }

    // 通知
    const alertList = byId('alert-list');
    if (alertList) {
        alertList.addEventListener('click', async (e) => {
            const itemEl = e.target.closest('.notify-item');
            if (!itemEl) return;
            const pos = Number(itemEl.dataset.notifyPos);
            const notif = Number.isInteger(pos) && state.notifications[pos] ? state.notifications[pos] : null;
            if (!notif) return;
            state.selectedNotificationKey = notificationKey(notif);
            renderNotifications();
            if (!notif.read_at) await markNotificationRead(notif);
        });
    }
    const notifyDetail = byId('notify-detail');
    if (notifyDetail) {
        notifyDetail.addEventListener('click', async (e) => {
            const actionEl = e.target.closest('[data-action]');
            if (!actionEl) return;
            const actionPos = Number(actionEl.dataset.notifyPos);
            const actionNotif = Number.isInteger(actionPos) && state.notifications[actionPos]
                ? state.notifications[actionPos] : selectedNotification();
            await handleNotificationAction(actionEl.dataset, actionNotif);
        });
    }
    bindClick('btn-mark-all-read', markAllNotificationsRead);
    bindClick('btn-clear-notifications', clearAllNotifications);

    // 聊天头部
    bindClick('btn-toggle-pin', toggleRoomPin);
    bindClick('btn-toggle-notify', toggleRoomNotify);
    bindClick('btn-group-info', openGroupInfoModal);
    bindClick('btn-pinned-messages', openPinnedMessagesModal);

    // 输入区
    const sendBtn = byId('btn-send');
    if (sendBtn) sendBtn.addEventListener('click', handleSendClick);
    const attachBtn = byId('btn-attach');
    if (attachBtn) attachBtn.addEventListener('click', handleAttachClick);
    const input = byId('message-input');
    if (input) {
        input.addEventListener('input', () => {
            updateInputHint();
            handleMentionInput();
            notifyTyping();
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                if (state.mention.items.length && !byId('mention-popup')?.classList.contains('unshown')) {
                    e.preventDefault();
                    selectMentionByIndex(0);
                    return;
                }
                e.preventDefault();
                handleSendClick();
            }
        });
        input.addEventListener('keyup', (e) => {
            if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) handleMentionInput();
        });
    }
    const mentionPopup = byId('mention-popup');
    if (mentionPopup) {
        mentionPopup.addEventListener('click', (e) => {
            const item = e.target.closest('.mention-item');
            if (!item) return;
            e.preventDefault();
            insertMention(item.dataset.username || '');
        });
    }
    bindClick('btn-cancel-quote', () => {
        state.quoteTarget = null;
        renderQuoteBar();
    });

    // 消息区域事件委托
    const messagesContainer = byId('messages-container');
    if (messagesContainer) {
        messagesContainer.addEventListener('click', async (e) => {
            const actionEl = e.target.closest('[data-action]');
            if (!actionEl) return;
            const action = actionEl.dataset.action;
            try {
                if (action === 'load-more') {
                    await handleLoadMore();
                } else if (action === 'download-file') {
                    const url = actionEl.dataset.url;
                    if (url) await openExternal(absoluteUrl(url));
                } else if (action === 'preview-media') {
                    const url = actionEl.dataset.url;
                    if (url) showMediaPreview(absoluteUrl(url), actionEl.dataset.mediaType === 'video' ? 'video' : 'image');
                } else if (action === 'reply') {
                    const msg = state.messageIndex.get(Number(actionEl.dataset.mid));
                    if (msg) setQuoteTarget(msg);
                } else if (action === 'forward') {
                    await forwardMessage(Number(actionEl.dataset.mid));
                } else if (action === 'recall') {
                    await recallMessage(Number(actionEl.dataset.mid));
                } else if (action === 'pin-message') {
                    await pinMessage(Number(actionEl.dataset.mid));
                } else if (action === 'retry') {
                    await retryFailedMessage(actionEl.dataset.clientMid || '');
                }
            } catch (err) {
                await showError(err);
            }
        });
        messagesContainer.addEventListener('contextmenu', (e) => {
            const target = e.target;
            if (!(target instanceof Element)) return;
            const row = target.closest('.message-row');
            if (row) showMessageContextMenu(e, row);
        });
    }

    // 群聊弹窗入口
    bindClick('btn-create-group', openCreateGroupModal);
    bindClick('btn-join-group', openJoinGroupModal);

    // 论坛
    bindClick('btn-create-forum', openCreateForumModal);
    bindClick('btn-review-forums', openReviewQueueModal);
    bindClick('btn-forum-search', performForumSearch);
    const forumSearchInput = byId('forum-search-input');
    if (forumSearchInput) {
        forumSearchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                performForumSearch();
            }
        });
        forumSearchInput.addEventListener('input', () => {
            if (!forumSearchInput.value.trim() && state.forumSearchActive) {
                performForumSearch();
            }
        });
    }
    const forumsList = byId('forums-list');
    if (forumsList) {
        forumsList.addEventListener('click', async (e) => {
            const item = e.target.closest('[data-fid]');
            if (!item) return;
            await openForum(Number(item.dataset.fid));
        });
    }
    const forumSearchResults = byId('forum-search-results');
    if (forumSearchResults) {
        forumSearchResults.addEventListener('click', async (e) => {
            const item = e.target.closest('[data-fid]');
            if (!item) return;
            const fid = Number(item.dataset.fid);
            if (item.dataset.pid) {
                await openForum(fid);
                await openPost(fid, Number(item.dataset.pid));
            } else {
                await openForum(fid);
            }
        });
    }
    bindClick('forum-back-btn', async () => {
        if (state.activePostId) {
            state.activePostId = null;
            state.activePostData = null;
            renderForumView();
            if (state.activeForumId !== null) {
                loadForumPosts(state.activeForumId).catch(() => {});
            }
            return;
        }
        if (state.activeForumId !== null) {
            state.activeForumId = null;
            state.activeForum = null;
            state.forumPosts = [];
            state.pinnedPid = null;
            renderForumsSidebar();
            updateDetailVisibility();
        }
    });
    bindClick('btn-new-post', openCreatePostModal);
    const forumContent = byId('forum-content');
    if (forumContent) {
        forumContent.addEventListener('click', handleForumContentClick);
    }

    // 贴图面板
    bindClick('btn-sticker', toggleStickerPanel);
    bindClick('sticker-close-btn', closeStickerPanel);
    const stickerPanel = byId('sticker-panel');
    if (stickerPanel) {
        stickerPanel.addEventListener('click', async (e) => {
            const target = e.target;
            if (!(target instanceof Element)) return;
            const tabBtn = target.closest('.sticker-tab');
            if (tabBtn) {
                setStickerTab(tabBtn.dataset.stickerTab);
                return;
            }
            const packTab = target.closest('.sticker-pack-tab');
            if (packTab) {
                state.sticker.selectedPackId = packTab.dataset.packId || null;
                renderStickerPanel();
                return;
            }
            const actionEl = target.closest('[data-action]');
            if (actionEl) {
                await handleStickerPanelAction(actionEl.dataset, actionEl);
                return;
            }
            const pick = target.closest('.sticker-pick');
            if (pick && pick.dataset.packPrefix && pick.dataset.slug) {
                insertStickerCode(pick.dataset.packPrefix, pick.dataset.slug);
            }
        });
        stickerPanel.addEventListener('input', (e) => {
            if (e.target && e.target.id === 'sticker-market-search') {
                state.sticker.marketQuery = e.target.value;
            }
        });
        stickerPanel.addEventListener('keydown', (e) => {
            if (e.target && e.target.id === 'sticker-market-search' && e.key === 'Enter') {
                e.preventDefault();
                state.sticker.marketQuery = e.target.value.trim();
                loadStickerMarket();
            }
        });
        stickerPanel.addEventListener('change', (e) => {
            if (e.target && e.target.id === 'sticker-market-order') {
                state.sticker.marketOrder = e.target.value;
                loadStickerMarket();
            }
        });
    }

    // 头像加载失败时隐藏图片，露出文字头像占位
    document.addEventListener('error', (e) => {
        const target = e.target;
        if (target && target.tagName === 'IMG' && target.dataset && target.dataset.avatar === '1') {
            target.style.display = 'none';
        }
    }, true);

    // 点击用户头像跳转到资料页（捕获阶段，避免触发打开会话等操作）
    document.addEventListener('click', (e) => {
        const target = e.target;
        if (!(target instanceof Element)) return;
        const avatar = target.closest('[data-profile-uid]');
        if (!avatar) return;
        const uid = avatar.getAttribute('data-profile-uid');
        if (!uid) return;
        e.preventDefault();
        e.stopPropagation();
        location.href = `profile.html?uid=${encodeURIComponent(uid)}`;
    }, true);

    // Esc 关闭贴图面板
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && state.sticker.open && !state.activeModal) {
            closeStickerPanel();
        }
    });
}

async function handleSendClick() {
    const room = activeRoom();
    const input = byId('message-input');
    if (!room || !input) return;
    if (!canSendInRoom(room)) {
        await showNotice(t('chat.notFriendHint'));
        return;
    }
    const text = input.value.trim();
    if (!text) return;
    const maxLen = Number(state.serverInfo?.max_message_length) || 10000;
    if (text.length > maxLen) {
        await showNotice(t('chat.error.messageTooLong'));
        return;
    }
    const quote = state.quoteTarget ? Number(state.quoteTarget.mid) : -1;
    input.value = '';
    state.quoteTarget = null;
    renderQuoteBar();
    hideMentionPopup();
    closeStickerPanel();
    stopTypingNow();
    updateInputHint();
    await sendTextMessageToRoom(room, text, quote);
}

async function handleAttachClick() {
    const room = activeRoom();
    if (!room) return;
    if (!canSendInRoom(room)) {
        await showNotice(t('chat.notFriendHint'));
        return;
    }
    const hadQuote = Boolean(state.quoteTarget);
    closeStickerPanel();
    stopTypingNow();
    await sendFileToRoom(room);
    if (hadQuote) {
        state.quoteTarget = null;
        renderQuoteBar();
    }
}

// ============================================================
// 初始化
// ============================================================

let localeListenerBound = false;

export async function initChat() {
    const session = await loadSession();
    if (!session || !session.authenticated || session.uid === null || session.uid === undefined) {
        location.href = 'index.html';
        return;
    }
    state.session = session;
    state.me.uid = Number(session.uid);
    state.serverInfo = session.info || null;

    initMarkdownInteractions();
    wireEvents();
    if (!localeListenerBound) {
        localeListenerBound = true;
        onLocaleChange(() => {
            if (!byId('nav-chat')) return;
            renderRoomLists();
            renderNotifications();
            renderContacts();
            renderFriendRequests();
            renderForumsSidebar();
            renderForumView();
            renderMessages();
            updateRoomHeader();
            updateWsStatus();
            updateInputState();
            renderQuoteBar();
            updateBadges();
        });
    }

    await Promise.allSettled([loadNavIcons(null), resolveMe(), fetchServerInfo(), hydrateIcons(document)]);
    await setActiveNav('nav-chat');
    wireWsListeners();
    window.electronAPI.onNotificationClick((data) => {
        handleDesktopNotificationClick(data).catch((err) => console.warn('处理通知点击失败:', err));
    });

    await Promise.allSettled([loadChatList(), loadNotifications(), loadForums()]);

    const openRoom = new URLSearchParams(location.search).get('room');
    if (openRoom) {
        try { history.replaceState(null, '', 'chat.html'); } catch { /* ignore */ }
        if (openRoom.startsWith('U')) {
            await openDirectByUid(Number(openRoom.slice(1)));
        } else if (openRoom.startsWith('G')) {
            await openGroupByGid(Number(openRoom.slice(1)));
        }
    }
    updateRowHeaderIfNeeded();
    await connectWs();
}

function updateRowHeaderIfNeeded() {
    if (state.activeRoomId) updateRoomHeader();
}

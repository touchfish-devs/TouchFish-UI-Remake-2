// src/renderer/js/profile.js
// profile.html 用户资料页
import { UI, escapeHtml, hydrateIcons } from './general_ui.js';
import { t, onLocaleChange } from '../i18n.js';
import {
    loadSession, apiSecret, apiPublic, isTrueValue, errorToMessageKey, wsErrorKey,
} from './tf_api.js';
import {
    renderMarkdown, renderInlineMarkdown, hydrateStickers, initMarkdownInteractions,
} from './markdown.js';
import { avatarHtml, formatTime } from './chat_utils.js';

const profileState = {
    uid: null,
    viewerUid: null,
    user: null,
    isSelf: false,
    isFriend: false,
    error: '',
    friendRequested: false,
    loading: true,
    listenerBound: false,
};

function describeError(err) {
    const code = String(err?.message || err || '').trim();
    if (!code) return t('chat.error.unknown');
    if (/^(chat|contacts|group|forum|sticker|settings|admin|profile)\./.test(code)) return t(code);
    const wsKey = wsErrorKey(code);
    if (wsKey !== 'chat.error.unknown') return t(wsKey);
    const key = errorToMessageKey(code);
    if (key !== 'chat.error.unknown') return t(key);
    return `${t('chat.error.unknown')} (${code})`;
}

function statLabel(stat) {
    const key = `profile.stat.${stat || 'user'}`;
    const translated = t(key);
    return translated === key ? (stat || 'user') : translated;
}

function getTargetUidFromUrl() {
    const params = new URLSearchParams(location.search);
    const raw = params.get('uid');
    const uid = Number(raw);
    return Number.isFinite(uid) && uid >= 0 ? uid : null;
}

function renderProfile() {
    const card = document.getElementById('profile-card');
    if (!card) return;

    if (profileState.loading) {
        card.innerHTML = `<div class="profile-loading">${escapeHtml(t('common.loading'))}</div>`;
        return;
    }
    if (profileState.error || !profileState.user) {
        card.innerHTML = `<div class="profile-error">${escapeHtml(profileState.error || t('profile.notFound'))}</div>`;
        hydrateIcons(card);
        return;
    }

    const user = profileState.user;
    const uid = Number(user.uid ?? profileState.uid);
    const username = user.username || `UID ${uid}`;
    const sign = user.personal_sign || '';
    const intro = user.introduction || '';

    const canAddFriend = !profileState.isSelf && !profileState.isFriend && !profileState.friendRequested;
    const addFriendBtn = canAddFriend
        ? `<button class="tfur-button profile-secondary-btn" id="profile-add-friend-btn" type="button">
                <span class="btn-icon" data-icon="person_add" data-icon-size="16"></span>
                <span>${escapeHtml(t('profile.addFriend'))}</span>
           </button>`
        : (profileState.friendRequested
            ? `<div class="muted-text">${escapeHtml(t('profile.requestSent'))}</div>`
            : '');

    card.innerHTML = `
        <div class="profile-header">
            <div class="profile-avatar">
                ${avatarHtml(username, { uid, type: 'user', profile: false })}
            </div>
            <div class="profile-header-info">
                <div class="profile-username">${escapeHtml(username)}</div>
                <div class="profile-sub">
                    UID ${escapeHtml(String(uid))}
                    <span class="profile-stat-tag">${escapeHtml(statLabel(user.stat))}</span>
                </div>
                ${user.create_time ? `<div class="profile-sub">${escapeHtml(t('profile.createdAt', { time: formatTime(user.create_time) }))}</div>` : ''}
            </div>
        </div>
        <div class="profile-section">
            <div class="profile-section-title">${escapeHtml(t('profile.signature'))}</div>
            <div class="profile-sign md-inline">${sign ? renderInlineMarkdown(sign) : `<span class="muted-text">${escapeHtml(t('profile.empty'))}</span>`}</div>
        </div>
        <div class="profile-section">
            <div class="profile-section-title">${escapeHtml(t('profile.introduction'))}</div>
            <div class="profile-intro md-content">${intro ? renderMarkdown(intro) : `<span class="muted-text">${escapeHtml(t('profile.empty'))}</span>`}</div>
        </div>
        <div class="profile-actions">
            <button class="tfur-button primary profile-chat-btn" id="profile-chat-btn" type="button">
                <span class="btn-icon" data-icon="chat" data-icon-size="24" data-icon-mode="filled"></span>
                <span>${escapeHtml(t('profile.chat'))}</span>
            </button>
            ${addFriendBtn}
        </div>`;

    hydrateIcons(card);
    hydrateStickers(card);

    const chatBtn = document.getElementById('profile-chat-btn');
    if (chatBtn) {
        chatBtn.onclick = () => {
            location.href = `chat.html?room=U${encodeURIComponent(String(uid))}`;
        };
    }
    const addBtn = document.getElementById('profile-add-friend-btn');
    if (addBtn) {
        addBtn.onclick = async () => {
            addBtn.disabled = true;
            try {
                const res = await apiSecret('/friend/add_friend', { added: uid, req_word: '' });
                if (!isTrueValue(res)) throw new Error('API_ERROR');
                profileState.friendRequested = true;
                renderProfile();
            } catch (err) {
                addBtn.disabled = false;
                await UI.uialert(t('common.error'), escapeHtml(describeError(err)));
            }
        };
    }
}

async function loadProfile() {
    profileState.loading = true;
    profileState.error = '';
    renderProfile();

    const session = await loadSession();
    if (!session || !session.authenticated || session.uid === null || session.uid === undefined) {
        location.href = 'index.html';
        return;
    }
    profileState.viewerUid = Number(session.uid);
    const uid = getTargetUidFromUrl();
    if (uid === null) {
        profileState.loading = false;
        profileState.error = t('profile.invalidUid');
        renderProfile();
        return;
    }
    profileState.uid = uid;
    profileState.isSelf = uid === profileState.viewerUid;

    try {
        const user = await apiPublic(`/auth/uid/${uid}`);
        if (!user || typeof user !== 'object' || user.uid === undefined || user.uid === null) {
            throw new Error('profile.notFound');
        }
        profileState.user = user;
        if (!profileState.isSelf) {
            try {
                const rooms = await apiSecret('/chat/list', {});
                if (Array.isArray(rooms)) {
                    const room = rooms.find((r) => r.room_type === 'direct' && Number(r.partner_uid) === uid);
                    profileState.isFriend = Boolean(room && room.is_friend !== false);
                }
            } catch (err) {
                console.warn('查询好友关系失败:', err.message);
            }
        } else {
            profileState.isFriend = true;
        }
    } catch (err) {
        profileState.user = null;
        profileState.error = describeError(err);
    }
    profileState.loading = false;
    renderProfile();
}

export async function initProfile() {
    initMarkdownInteractions();

    const backBtn = document.getElementById('profile-back-btn');
    if (backBtn) {
        backBtn.onclick = () => {
            if (document.referrer && document.referrer.includes('chat.html')) {
                history.back();
            } else {
                location.href = 'chat.html';
            }
        };
    }

    document.addEventListener('error', (e) => {
        const target = e.target;
        if (target && target.tagName === 'IMG' && target.dataset && target.dataset.avatar === '1') {
            target.style.display = 'none';
        }
    }, true);

    if (!profileState.listenerBound) {
        profileState.listenerBound = true;
        onLocaleChange(() => {
            if (!document.getElementById('profile-card')) return;
            const titleEl = document.querySelector('.profile-topbar-title');
            if (titleEl) titleEl.textContent = t('profile.title');
            renderProfile();
        });
    }

    await hydrateIcons(document);
    await loadProfile();
}

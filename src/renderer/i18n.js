// src/renderer/i18n.js
const DEFAULT_LOCALE = 'zh-CN';
const LOCALE_STORAGE_KEY = 'TFUR_locale';
// 相对路径：应用通过 loadFile(file://) 加载页面，绝对路径会解析到盘符根目录
const LOCALES_PATH = './locales';

let currentLocale = null;
let messages = {};
let loadingPromise = null;
const localeListeners = [];

function normalizeLocale(l) {
    if (!l) return null;
    l = l.replace('_', '-');
    const base = l.split('-')[0];
    if (base === 'zh') return 'zh-CN';
    return base;
}

export async function loadLocale(locale, tried = new Set()) {
    locale = normalizeLocale(locale) || DEFAULT_LOCALE;

    if (tried.has(locale)) {
        console.warn(`[i18n] circular fallback detected for ${locale}`);
        messages[locale] = messages[locale] || {};
        currentLocale = locale;
        return messages[locale];
    }
    tried.add(locale);

    if (messages[locale]) {
        currentLocale = locale;
        return messages[locale];
    }

    try {
        const resp = await fetch(`${LOCALES_PATH}/${locale}.json`);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const json = await resp.json();
        messages[locale] = json;
        currentLocale = locale;
        return json;
    } catch (err) {
        const base = locale.split('-')[0];
        if (base !== locale && base.length === 2) {
            return loadLocale(base, tried);
        }
        if (locale !== DEFAULT_LOCALE) {
            return loadLocale(DEFAULT_LOCALE, tried);
        }
        console.error('[i18n] failed to load locale', locale, err);
        messages[DEFAULT_LOCALE] = messages[DEFAULT_LOCALE] || {};
        currentLocale = DEFAULT_LOCALE;
        return messages[DEFAULT_LOCALE];
    }
}

export function t(key, vars = {}) {
    if (!currentLocale) {
        console.warn('[i18n] locale not loaded, call loadLocale first');
        return `??${key}??`;
    }

    const dict = messages[currentLocale] || {};

    let str = dict[key];
    if (str === undefined && key.includes('.')) {
        str = key.split('.').reduce((obj, k) => {
            if (obj && typeof obj === 'object') return obj[k];
            return undefined;
        }, dict);
    }

    if (str === undefined) {
        const defaultDict = messages[DEFAULT_LOCALE] || {};
        str = defaultDict[key];
        if (str === undefined && key.includes('.')) {
            str = key.split('.').reduce((obj, k) => {
                if (obj && typeof obj === 'object') return obj[k];
                return undefined;
            }, defaultDict);
        }
    }

    if (str === undefined) {
        console.warn(`[i18n] missing key: ${key}`);
        return key;
    }

    return String(str).replace(/\{([^}]+)\}/g, (_, k) => {
        const v = vars[k.trim()];
        return v === undefined ? `{${k}}` : v;
    });
}

export function translatePage() {
    document.querySelectorAll('[data-i18n]').forEach(el => {
        const key = el.getAttribute('data-i18n');
        const text = t(key, parseVarsAttr(el.getAttribute('data-i18n-vars')));
        if (text !== undefined) el.textContent = text;
    });

    // 含 <br> / 嵌套 <span> 等 HTML 的元素用 innerHTML 翻译
    document.querySelectorAll('[data-i18n-html]').forEach(el => {
        const key = el.getAttribute('data-i18n-html');
        const text = t(key, parseVarsAttr(el.getAttribute('data-i18n-vars')));
        if (text !== undefined) el.innerHTML = text;
    });

    document.querySelectorAll('[data-i18n-attr]').forEach(el => {
        const raw = el.getAttribute('data-i18n-attr');
        if (!raw) return;
        raw.split(';').forEach(pair => {
            const [attr, k] = pair.split(':').map(s => s && s.trim());
            if (!attr || !k) return;
            const value = t(k);
            if (value) el.setAttribute(attr, value);
        });
    });

    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
        const key = el.getAttribute('data-i18n-placeholder');
        const value = t(key);
        if (value) el.placeholder = value;
    });

    if (document.documentElement) {
        document.documentElement.lang = currentLocale || DEFAULT_LOCALE;
    }

    if (document.documentElement) {
        document.documentElement.lang = currentLocale || DEFAULT_LOCALE;

        try { document.documentElement.classList.remove('lang-zh-CN', 'lang-en'); } catch (err) { console.warn(err); }
        document.documentElement.classList.add(`lang-${currentLocale || DEFAULT_LOCALE}`);
    }

    document.dispatchEvent(new CustomEvent('localeChanged', {
        detail: { locale: currentLocale }
    }));
}

function parseVarsAttr(raw) {
    if (!raw) return {};
    try {
        return JSON.parse(raw);
    } catch (_) {
        const out = {};
        raw.split(',').forEach(p => {
            const [k, v] = p.split(':').map(s => s && s.trim());
            if (k) out[k] = v;
        });
        return out;
    }
}

export function getCurrentLocale() {
    return currentLocale;
}

export function onLocaleChange(fn) {
    localeListeners.push(fn);
    return () => {
        const idx = localeListeners.indexOf(fn);
        if (idx > -1) localeListeners.splice(idx, 1);
    };
}

export async function setLocaleAndPersist(locale) {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    await loadLocale(locale);
    translatePage();
    localeListeners.forEach(fn => fn(currentLocale));
}

export function detectInitialLocale() {
    const stored = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (stored) return stored;
    if (typeof navigator !== 'undefined' && navigator.language) {
        return navigator.language;
    }
    return DEFAULT_LOCALE;
}

export async function ensureLocale() {
    if (currentLocale) return currentLocale;
    if (!loadingPromise) {
        loadingPromise = loadLocale(detectInitialLocale());
    }
    return loadingPromise;
}

/**
 * 初始化
 * @returns {string} 当前语言
 */
export async function initI18n() {
    const locale = detectInitialLocale();
    await loadLocale(locale);
    translatePage();
    return currentLocale;
}

/** 所有可用语言（与 locales 目录下的语言文件对应） */
export const AVAILABLE_LOCALES = [
    { id: 'zh-CN', nameKey: 'lang.name.zh-CN' },
    { id: 'en', nameKey: 'lang.name.en' },
];

/** Fluent UI 地球图标（16px regular） */
const LANG_GLOBE_ICON = '<svg width="16" height="16" viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg"><path d="M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12ZM8 3c.37 0 .88.36 1.31 1.32.1.2.18.43.26.68H6.43c.08-.25.16-.47.26-.68C7.12 3.36 7.63 3 8 3Zm-2.22.9c-.15.34-.29.7-.4 1.1H4a5.02 5.02 0 0 1 2.04-1.6c-.1.16-.18.33-.26.5ZM5.16 6a12.06 12.06 0 0 0 0 4H3.42a4.98 4.98 0 0 1 0-4h1.74Zm.22 5a7.53 7.53 0 0 0 .66 1.6A5.02 5.02 0 0 1 4 11h1.38Zm1.05 0h3.14a6.2 6.2 0 0 1-.26.68C8.88 12.64 8.37 13 8 13c-.37 0-.88-.36-1.31-1.32a6.2 6.2 0 0 1-.26-.68Zm3.4-1H6.17a10.94 10.94 0 0 1 0-4h3.64a10.94 10.94 0 0 1 0 4Zm.79 1H12a5.02 5.02 0 0 1-2.04 1.6c.1-.16.18-.33.26-.5.15-.34.29-.7.4-1.1Zm1.96-1h-1.74a12.05 12.05 0 0 0 0-4h1.74a4.98 4.98 0 0 1 0 4ZM9.96 3.4c.81.35 1.52.9 2.04 1.6h-1.38a7.53 7.53 0 0 0-.66-1.6Z"/></svg>';
/** Fluent UI 下拉箭头（12px regular） */
const LANG_ARROW_ICON = '<svg width="12" height="12" viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg"><path d="M3.15 5.65c.2-.2.5-.2.7 0L8 9.79l4.15-4.14a.5.5 0 0 1 .7.7l-4.5 4.5a.5.5 0 0 1-.7 0l-4.5-4.5a.5.5 0 0 1 0-.7Z"/></svg>';
/** Fluent UI 勾选图标（16px regular） */
const LANG_CHECK_ICON = '<svg width="16" height="16" viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg"><path d="M13.86 3.66a.5.5 0 0 1-.02.7l-7.93 7.48a.6.6 0 0 1-.84-.02L2.4 9.1a.5.5 0 0 1 .72-.7l2.4 2.44 7.65-7.2a.5.5 0 0 1 .7.02Z"/></svg>';

/**
 * 在页面右上角创建语言切换按钮（带地球图标与下拉语言列表）
 */
export function createLangSwitcher() {
    if (document.getElementById('tfur-lang-switcher')) return;

    const style = document.createElement('style');
    style.id = 'tfur-lang-switcher-style';
    style.textContent = `
        #tfur-lang-switcher {
            position: fixed;
            top: 12px;
            right: 12px;
            z-index: 10000;
            font-family: "LXGWWenKaiMono", serif;
            color: #fff;
            user-select: none;
        }
        html.lang-en #tfur-lang-switcher {
            font-family: 'Segoe UI Light', 'Microsoft YaHei UI Light', "Helvetica Neue", Tahoma, Geneva, Verdana, sans-serif;
        }
        #tfur-lang-switcher .tfur-lang-btn {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            height: 32px;
            padding: 0 10px;
            font: inherit;
            font-size: 12px;
            color: #fff;
            background: rgba(0, 0, 0, 0.35);
            border: 1px solid rgba(255, 255, 255, 0.3);
            backdrop-filter: blur(6px);
            transition: background 0.2s, border-color 0.2s;
        }
        #tfur-lang-switcher .tfur-lang-btn:hover {
            background: rgba(0, 0, 0, 0.5);
            border-color: rgba(255, 255, 255, 0.45);
        }
        #tfur-lang-switcher .tfur-lang-btn:active {
            background: rgba(0, 120, 215, 0.75);
            color: #fff;
        }
        #tfur-lang-switcher .tfur-lang-btn:focus-visible {
            outline: 1px solid #fff;
            outline-offset: 1px;
        }
        #tfur-lang-switcher .tfur-lang-icon,
        #tfur-lang-switcher .tfur-lang-arrow {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
        }
        #tfur-lang-switcher .tfur-lang-icon svg {
            width: 16px;
            height: 16px;
            display: block;
            fill: currentColor;
        }
        #tfur-lang-switcher .tfur-lang-arrow svg {
            width: 12px;
            height: 12px;
            display: block;
            fill: currentColor;
            opacity: 0.85;
            transition: transform 0.15s ease;
        }
        #tfur-lang-switcher.open .tfur-lang-arrow svg {
            transform: rotate(180deg);
        }
        #tfur-lang-switcher .tfur-lang-menu {
            position: absolute;
            top: calc(100% + 4px);
            right: 0;
            min-width: 148px;
            padding: 4px;
            display: flex;
            flex-direction: column;
            gap: 2px;
            background: rgba(0, 0, 0, 0.55);
            border: 1px solid rgba(255, 255, 255, 0.3);
            box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
            backdrop-filter: blur(10px);
            z-index: 10001;
        }
        #tfur-lang-switcher .tfur-lang-menu[hidden] {
            display: none;
        }
        #tfur-lang-switcher .tfur-lang-option {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            width: 100%;
            padding: 6px 8px;
            font: inherit;
            font-size: 12px;
            color: #fff;
            text-align: left;
            background: transparent;
            border: 1px solid transparent;
            transition: background 0.15s, border-color 0.15s;
        }
        #tfur-lang-switcher .tfur-lang-option:hover {
            background: rgba(255, 255, 255, 0.15);
            border-color: rgba(255, 255, 255, 0.2);
        }
        #tfur-lang-switcher .tfur-lang-option:active {
            background: var(--tfur-blue);
            color: #fff;
        }
        #tfur-lang-switcher .tfur-lang-option.active {
            background: rgba(0, 120, 215, 0.35);
            border-color: rgba(255, 255, 255, 0.25);
        }
        #tfur-lang-switcher .tfur-lang-option-check {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 14px;
            height: 14px;
            flex-shrink: 0;
        }
        #tfur-lang-switcher .tfur-lang-option-check svg {
            width: 14px;
            height: 14px;
            display: block;
            fill: currentColor;
        }
    `;
    document.head.appendChild(style);

    const wrap = document.createElement('div');
    wrap.id = 'tfur-lang-switcher';

    const btn = document.createElement('button');
    btn.id = 'tfur-lang-switcher-btn';
    btn.type = 'button';
    btn.className = 'tfur-lang-btn';
    btn.setAttribute('aria-haspopup', 'listbox');
    btn.setAttribute('aria-expanded', 'false');
    btn.innerHTML = `<span class="tfur-lang-icon">${LANG_GLOBE_ICON}</span><span class="tfur-lang-current"></span><span class="tfur-lang-arrow">${LANG_ARROW_ICON}</span>`;

    const menu = document.createElement('div');
    menu.className = 'tfur-lang-menu';
    menu.setAttribute('role', 'listbox');
    menu.hidden = true;

    const closeMenu = () => {
        menu.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
        wrap.classList.remove('open');
    };
    const openMenu = () => {
        menu.hidden = false;
        btn.setAttribute('aria-expanded', 'true');
        wrap.classList.add('open');
    };

    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (menu.hidden) openMenu();
        else closeMenu();
    });

    menu.addEventListener('click', async (e) => {
        const option = e.target instanceof Element ? e.target.closest('.tfur-lang-option') : null;
        if (!option) return;
        e.stopPropagation();
        const target = option.dataset.locale;
        closeMenu();
        if (target && target !== getCurrentLocale()) {
            await setLocaleAndPersist(target);
        }
    });

    document.addEventListener('click', (e) => {
        if (!wrap.contains(e.target)) closeMenu();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !menu.hidden) {
            closeMenu();
            btn.focus();
        }
    });

    const render = () => {
        const cur = getCurrentLocale() || DEFAULT_LOCALE;
        const curName = t(`lang.name.${cur}`);
        const label = curName && !curName.startsWith('??') ? curName : cur;
        const currentEl = btn.querySelector('.tfur-lang-current');
        if (currentEl) currentEl.textContent = label;
        const tooltip = t('lang.tooltip');
        btn.title = tooltip;
        btn.setAttribute('aria-label', tooltip);

        menu.replaceChildren(...AVAILABLE_LOCALES.map(({ id, nameKey }) => {
            const selected = id === cur;
            const item = document.createElement('button');
            item.type = 'button';
            item.className = `tfur-lang-option${selected ? ' active' : ''}`;
            item.dataset.locale = id;
            item.setAttribute('role', 'option');
            item.setAttribute('aria-selected', String(selected));
            const nameEl = document.createElement('span');
            nameEl.className = 'tfur-lang-option-name';
            const translated = t(nameKey);
            nameEl.textContent = translated && !translated.startsWith('??') ? translated : id;
            const checkEl = document.createElement('span');
            checkEl.className = 'tfur-lang-option-check';
            if (selected) checkEl.innerHTML = LANG_CHECK_ICON;
            item.append(nameEl, checkEl);
            return item;
        }));
    };
    onLocaleChange(render);
    render();
    wrap.append(btn, menu);
    document.body.appendChild(wrap);
}

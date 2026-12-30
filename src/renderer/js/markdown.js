// src/renderer/js/markdown.js
// Markdown + KaTeX + 贴图代码渲染（用于所有用户文本）
import MarkdownIt from '../../../node_modules/markdown-it/index.mjs';
import katex from '../../../node_modules/katex/dist/katex.mjs';
import { pinyin } from '../../../node_modules/pinyin-pro/dist/index.mjs';
import { apiPublic, getSession } from './tf_api.js';
import { UI } from './general_ui.js';
import { hydrateCodeBlocks } from './code_highlight.js';

const KATEX_OPTIONS = {
    throwOnError: false,
    strict: 'ignore',
    trust: false,
};

const STICKER_CODE_RE = /^:([A-Za-z0-9_]+)\+([A-Za-z0-9_-]+):/;
const STICKER_TYPES = new Set(['png', 'jpg', 'jpeg', 'gif', 'bmp', 'svg', 'webp']);

/** 判断双美元/单美元定界符 */
function isValidDelim(state, pos) {
    const prevChar = pos > 0 ? state.src.charCodeAt(pos - 1) : -1;
    const nextChar = pos + 1 <= state.posMax ? state.src.charCodeAt(pos + 1) : -1;
    let canOpen = true;
    let canClose = true;
    if (prevChar === 0x20 || prevChar === 0x09 || (nextChar >= 0x30 && nextChar <= 0x39)) {
        canClose = false;
    }
    if (nextChar === 0x20 || nextChar === 0x09) {
        canOpen = false;
    }
    return { can_open: canOpen, can_close: canClose };
}

/** 行内 $...$ 数学公式 */
function mathInline(state, silent) {
    if (state.src[state.pos] !== '$') return false;
    const res = isValidDelim(state, state.pos);
    if (!res.can_open) {
        if (!silent) state.pending += '$';
        state.pos += 1;
        return true;
    }
    const start = state.pos + 1;
    let match = start;
    while ((match = state.src.indexOf('$', match)) !== -1) {
        let pos = match - 1;
        while (state.src[pos] === '\\') pos -= 1;
        if (((match - pos) % 2) === 1) break;
        match += 1;
    }
    if (match === -1) {
        if (!silent) state.pending += '$';
        state.pos = start;
        return true;
    }
    if (match - start === 0) {
        if (!silent) state.pending += '$$';
        state.pos = start + 1;
        return true;
    }
    const closeRes = isValidDelim(state, match);
    if (!closeRes.can_close) {
        if (!silent) state.pending += '$';
        state.pos = start;
        return true;
    }
    if (!silent) {
        const token = state.push('math_inline', 'math', 0);
        token.markup = '$';
        token.content = state.src.slice(start, match);
    }
    state.pos = match + 1;
    return true;
}

/** 块级 $$...$$ 数学公式 */
function mathBlock(state, start, end, silent) {
    let firstLine;
    let lastLine = '';
    let next;
    let lastPos;
    let found = false;
    let pos = state.bMarks[start] + state.tShift[start];
    const max = state.eMarks[start];

    if (pos + 2 > max) return false;
    if (state.src.slice(pos, pos + 2) !== '$$') return false;

    pos += 2;
    firstLine = state.src.slice(pos, max);

    if (silent) return true;
    if (firstLine.trim().slice(-2) === '$$') {
        firstLine = firstLine.trim().slice(0, -2);
        found = true;
    }

    for (next = start; !found;) {
        next += 1;
        if (next >= end) break;
        pos = state.bMarks[next] + state.tShift[next];
        const lineMax = state.eMarks[next];
        if (pos < lineMax && state.tShift[next] < state.blkIndent) break;
        if (state.src.slice(pos, lineMax).trim().slice(-2) === '$$') {
            lastPos = state.src.slice(0, lineMax).lastIndexOf('$$');
            lastLine = state.src.slice(pos, lastPos);
            found = true;
        }
    }

    state.line = next + 1;
    const token = state.push('math_block', 'math', 0);
    token.block = true;
    token.content = (firstLine && firstLine.trim() ? `${firstLine}\n` : '')
        + state.getLines(start + 1, next, state.tShift[start], true)
        + (lastLine && lastLine.trim() ? lastLine : '');
    token.map = [start, state.line];
    token.markup = '$$';
    return true;
}

/** 贴图代码 :prefix+slug: */
function stickerRule(state, silent) {
    if (state.src[state.pos] !== ':') return false;
    const match = STICKER_CODE_RE.exec(state.src.slice(state.pos));
    if (!match) return false;
    if (!silent) {
        const token = state.push('sticker', 'sticker', 0);
        token.meta = { identifier: `${match[1]}+${match[2]}` };
        token.content = match[0];
    }
    state.pos += match[0].length;
    return true;
}

/** @用户名 高亮 */
function mentionRule(state, silent) {
    if (state.src[state.pos] !== '@') return false;
    if (state.pos > 0) {
        const prev = state.src[state.pos - 1];
        if (!/[\s(（\[【,，。:：;；]/.test(prev)) return false;
    }
    const rest = state.src.slice(state.pos);
    const match = /^@([^\s@<>()（）\[\]【】,，.。!！?？:：;；]{1,64})/.exec(rest);
    if (!match) return false;
    if (!silent) {
        const token = state.push('mention', 'mention', 0);
        token.content = match[0];
    }
    state.pos += match[0].length;
    return true;
}

/** 配置 markdown-it */
const md = new MarkdownIt({
    html: false,
    linkify: true,
    breaks: true,
    typographer: false,
});

md.inline.ruler.after('escape', 'math_inline', mathInline);
md.block.ruler.after('blockquote', 'math_block', mathBlock, {
    alt: ['paragraph', 'reference', 'blockquote', 'list'],
});
md.inline.ruler.after('backticks', 'sticker', stickerRule);
md.inline.ruler.after('sticker', 'mention', mentionRule);

md.renderer.rules.math_inline = (tokens, idx) => {
    try {
        return katex.renderToString(tokens[idx].content, { ...KATEX_OPTIONS, displayMode: false });
    } catch {
        return md.utils.escapeHtml(tokens[idx].content);
    }
};

md.renderer.rules.math_block = (tokens, idx) => {
    try {
        return `<div class="katex-block">${katex.renderToString(tokens[idx].content, { ...KATEX_OPTIONS, displayMode: true })}</div>\n`;
    } catch {
        return `<pre class="katex-error">${md.utils.escapeHtml(tokens[idx].content)}</pre>\n`;
    }
};

md.renderer.rules.sticker = (tokens, idx) => {
    const identifier = tokens[idx].meta?.identifier || '';
    const raw = tokens[idx].content || `:${identifier}:`;
    return `<span class="sticker-inline" data-sticker="${md.utils.escapeHtml(identifier)}">${md.utils.escapeHtml(raw)}</span>`;
};

md.renderer.rules.mention = (tokens, idx) => {
    return `<span class="mention">${md.utils.escapeHtml(tokens[idx].content)}</span>`;
};

md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx];
    const info = token.info ? md.utils.unescapeAll(token.info).trim() : '';
    const rawLang = info.split(/\s+/g)[0] || '';
    const escapedLang = md.utils.escapeHtml(rawLang);
    const classAttr = rawLang ? ` class="language-${escapedLang}"` : '';
    const langAttr = rawLang ? ` data-lang="${escapedLang}"` : '';
    return `<pre class="hljs-pre"${langAttr}><code${classAttr} data-code-lang="${escapedLang}">${md.utils.escapeHtml(token.content)}</code></pre>\n`;
};

// 链接与图片在新窗口/外部浏览器打开，避免应用内导航
const defaultLinkOpen = md.renderer.rules.link_open
    || ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    token.attrSet('target', '_blank');
    token.attrSet('rel', 'noopener noreferrer nofollow');
    token.attrSet('data-md-link', '1');
    return defaultLinkOpen(tokens, idx, options, env, self);
};

md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    token.attrSet('loading', 'lazy');
    token.attrSet('referrerpolicy', 'no-referrer');
    token.attrSet('class', 'md-image');
    token.attrSet('data-md-media', 'image');
    return self.renderToken(tokens, idx, options);
};

/**
 * 渲染完整 Markdown 文档（聊天消息、帖子正文、评论、个人介绍等）
 * @param {string|null|undefined} text
 * @returns {string} HTML（安全转义原始 HTML）
 */
export function renderMarkdown(text) {
    const source = String(text ?? '');
    if (!source) return '';
    try {
        return md.render(source);
    } catch (err) {
        console.warn('Markdown 渲染失败:', err);
        return `<p>${md.utils.escapeHtml(source)}</p>`;
    }
}

/** 匹配中文汉字连续片段 */
const PINYIN_HAN_RE = /\p{Script=Han}+/gu;

/**
 * 仅把中文汉字片段转换为无声调拼音，英文、数字、标点原样保留
 * @param {string} text
 * @returns {string}
 */
function hanToPinyinText(text) {
    return String(text ?? '').replace(PINYIN_HAN_RE, (run) => {
        try {
            const result = pinyin(run, { toneType: 'none' });
            return typeof result === 'string' ? result.trim() : run;
        } catch {
            return run;
        }
    });
}

/**
 * 生成拼音视图中的行内 HTML：中文转拼音，保留行内代码、数学公式、贴图、链接等特殊内容
 * @param {Array<Object>} children - markdown-it inline 子 token
 * @returns {string}
 */
function renderPinyinInline(children = []) {
    let html = '';
    let linkHref = null;
    for (const token of children) {
        switch (token.type) {
            case 'text':
                html += md.utils.escapeHtml(hanToPinyinText(token.content));
                break;
            case 'code_inline':
                html += `<code class="pinyin-special pinyin-inline-code">${md.utils.escapeHtml(token.content)}</code>`;
                break;
            case 'math_inline':
                html += `<span class="pinyin-special pinyin-math">${md.utils.escapeHtml(token.content)}</span>`;
                break;
            case 'sticker':
                html += `<span class="pinyin-special">${md.utils.escapeHtml(token.content)}</span>`;
                break;
            case 'mention':
                html += md.utils.escapeHtml(hanToPinyinText(token.content));
                break;
            case 'softbreak':
            case 'hardbreak':
                html += '\n';
                break;
            case 'image': {
                const label = token.content || token.attrGet('alt') || token.attrGet('src') || '';
                if (label) {
                    html += `<span class="pinyin-special">${md.utils.escapeHtml(label)}</span>`;
                }
                break;
            }
            case 'link_open':
                linkHref = token.attrGet('href') || '';
                break;
            case 'link_close':
                if (linkHref) {
                    html += `<span class="pinyin-special pinyin-link-url"> (${md.utils.escapeHtml(linkHref)})</span>`;
                }
                linkHref = null;
                break;
            case 'html_inline':
                break;
            default:
                if (Array.isArray(token.children) && token.children.length) {
                    html += renderPinyinInline(token.children);
                } else if (typeof token.content === 'string' && token.content) {
                    html += md.utils.escapeHtml(hanToPinyinText(token.content));
                }
                break;
        }
    }
    return html;
}

/**
 * 生成消息拼音视图 HTML：
 * - 所有中文转为无声调拼音，英文/数字/标点保留；
 * - 行内代码、数学公式、代码块等特殊内容原样保留；
 * - 跨行代码块仅显示第一行，其余以省略号代替。
 * @param {string|null|undefined} text - 原始消息 Markdown
 * @returns {string} HTML（含 .message-pinyin 外层，无内容时返回空字符串）
 */
export function renderPinyin(text) {
    const source = String(text ?? '');
    if (!source.trim()) return '';
    let tokens;
    try {
        tokens = md.parse(source, {});
    } catch (err) {
        console.warn('拼音视图解析失败:', err);
        const fallback = md.utils.escapeHtml(hanToPinyinText(source));
        return `<div class="message-pinyin"><div class="message-pinyin-line">${fallback}</div></div>`;
    }

    const blocks = [];
    for (const token of tokens) {
        if (token.type === 'inline') {
            const content = renderPinyinInline(token.children || []);
            if (content.trim()) blocks.push(content);
        } else if (token.type === 'fence' || token.type === 'code_block') {
            const lines = String(token.content || '').replace(/\r\n?/g, '\n').split('\n');
            while (lines.length && lines[lines.length - 1] === '') lines.pop();
            const firstLine = lines[0] || '';
            const display = lines.length > 1 ? `${firstLine}…` : firstLine;
            if (display) {
                blocks.push(`<code class="pinyin-special pinyin-code-block">${md.utils.escapeHtml(display)}</code>`);
            }
        } else if (token.type === 'math_block') {
            const formula = String(token.content || '').trim();
            if (formula) {
                blocks.push(`<span class="pinyin-special pinyin-math">${md.utils.escapeHtml(formula)}</span>`);
            }
        }
    }
    if (!blocks.length) return '';
    return `<div class="message-pinyin">${blocks.map((block) => `<div class="message-pinyin-line">${block}</div>`).join('')}</div>`;
}

/**
 * 渲染行内 Markdown（标题、签名等）
 * @param {string|null|undefined} text
 * @returns {string}
 */
export function renderInlineMarkdown(text) {
    const source = String(text ?? '');
    if (!source) return '';
    try {
        return md.renderInline(source);
    } catch (err) {
        console.warn('Markdown 行内渲染失败:', err);
        return md.utils.escapeHtml(source);
    }
}

/** 贴图查找缓存：identifier -> Promise<item|null> */
const stickerLookupCache = new Map();

/**
 * 生成贴图图片 URL
 * @param {string} fileHash
 * @returns {string}
 */
export function stickerImageUrl(fileHash) {
    if (!fileHash) return '';
    const base = getSession().apiBase || '';
    return `${base}/sticker/get/${encodeURIComponent(fileHash)}`;
}

/**
 * 查询贴图信息（带缓存）
 * @param {string} identifier - prefix+slug
 * @returns {Promise<Object|null>}
 */
export function lookupSticker(identifier) {
    if (!identifier) return Promise.resolve(null);
    if (stickerLookupCache.has(identifier)) return stickerLookupCache.get(identifier);
    const promise = (async () => {
        try {
            const item = await apiPublic(`/sticker/lookup/${encodeURIComponent(identifier)}`);
            if (item && typeof item === 'object' && item.file_hash) {
                return {
                    id: item.id,
                    pack_id: item.pack_id,
                    slug: item.slug,
                    name: item.name,
                    file_hash: item.file_hash,
                    file_type: String(item.file_type || '').toLowerCase(),
                    size: item.size || 0,
                };
            }
            return null;
        } catch (err) {
            console.warn(`查询贴图失败 ${identifier}:`, err.message);
            return null;
        }
    })();
    stickerLookupCache.set(identifier, promise);
    return promise;
}

/**
 * 把容器内所有 [data-sticker] 占位符替换为贴图图片
 * @param {ParentNode} root
 * @returns {Promise<void>}
 */
export async function hydrateStickers(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    hydrateCodeBlocks(root);
    const placeholders = [...root.querySelectorAll('[data-sticker]')]
        .filter((el) => el.dataset.stickerReady !== '1');
    await Promise.all(placeholders.map(async (el) => {
        el.dataset.stickerReady = '1';
        const identifier = el.getAttribute('data-sticker') || '';
        if (!identifier) return;
        const fallbackText = el.textContent || `:${identifier}:`;
        const item = await lookupSticker(identifier);
        if (!el.isConnected) return;
        if (!item) {
            // 未找到贴图时保留原代码文本
            el.textContent = fallbackText;
            el.classList.add('sticker-missing');
            return;
        }
        const type = item.file_type || '';
        if (type === 'tgs' || (type && !STICKER_TYPES.has(type))) {
            // 浏览器无法直接播放 TGS/Lottie，保留代码文本作为回退
            el.classList.add('sticker-unsupported');
            el.title = `:${identifier}:`;
            return;
        }
        const img = document.createElement('img');
        img.className = 'sticker-inline-img';
        img.src = stickerImageUrl(item.file_hash);
        img.alt = `:${identifier}:`;
        img.loading = 'lazy';
        img.dataset.stickerId = identifier;
        img.dataset.stickerHash = item.file_hash;
        img.dataset.stickerType = type;
        el.replaceChildren(img);
        el.classList.add('sticker-resolved');
    }));
}

/** 清空贴图查找缓存（测试或重新登录时可用） */
export function clearStickerCache() {
    stickerLookupCache.clear();
}

/**
 * 显示贴图大图预览
 * @param {string} identifier
 * @param {string} hash
 */
export function showStickerPreview(identifier, hash) {
    if (!hash) return;
    const overlay = document.createElement('div');
    overlay.className = 'sticker-preview-overlay';
    const img = document.createElement('img');
    img.src = stickerImageUrl(hash);
    img.alt = identifier ? `:${identifier}:` : '';
    const code = document.createElement('div');
    code.className = 'sticker-preview-code';
    code.textContent = identifier ? `:${identifier}:` : '';
    overlay.append(img, code);
    const close = () => {
        overlay.remove();
        document.removeEventListener('keydown', onKey);
    };
    const onKey = (e) => {
        if (e.key === 'Escape') close();
    };
    overlay.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
}

/**
 * 显示图片或视频预览
 * @param {string} src - 媒体地址
 * @param {"image"|"video"} type - 媒体类型
 * @param {string} [label=''] - 可选说明
 */
export function showMediaPreview(src, type = 'image', label = '') {
    if (!src) return;
    const overlay = document.createElement('div');
    overlay.className = 'sticker-preview-overlay media-preview-overlay';
    const media = document.createElement(type === 'video' ? 'video' : 'img');
    media.src = src;
    media.alt = label;
    if (type === 'video') {
        media.controls = true;
        media.autoplay = true;
    }
    overlay.appendChild(media);
    const close = () => {
        overlay.remove();
        document.removeEventListener('keydown', onKey);
    };
    const onKey = (e) => {
        if (e.key === 'Escape') close();
    };
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) close();
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
}

let markdownInteractionsBound = false;

/**
 * 绑定 Markdown 链接与贴图点击交互（全局一次）
 */
export function initMarkdownInteractions() {
    if (markdownInteractionsBound || typeof document === 'undefined') return;
    markdownInteractionsBound = true;

    document.addEventListener('click', (e) => {
        const target = e.target;
        if (!(target instanceof Element)) return;

        const media = target.closest('[data-md-media]');
        if (media) {
            e.preventDefault();
            e.stopPropagation();
            showMediaPreview(media.getAttribute('src') || '', 'image', media.getAttribute('alt') || '');
            return;
        }

        const stickerImg = target.closest('.sticker-inline-img');
        if (stickerImg) {
            e.preventDefault();
            e.stopPropagation();
            showStickerPreview(stickerImg.dataset.stickerId || '', stickerImg.dataset.stickerHash || '');
            return;
        }

        const link = target.closest('a[data-md-link]');
        if (link) {
            e.preventDefault();
            e.stopPropagation();
            const href = link.getAttribute('href') || '';
            if (!href) return;
            UI.aalert(href);
        }
    });
}

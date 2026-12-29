// src/renderer/js/code_highlight.js
// 使用 highlight.js 的 CJS 核心与语言文件进行异步代码高亮

const CORE_URL = '../../node_modules/highlight.js/lib/core.js';
const LANG_BASE = '../../node_modules/highlight.js/lib/languages/';

/** 语言别名 -> highlight.js 语言文件名 */
const LANGUAGE_ALIASES = {
    js: 'javascript',
    jsx: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    ts: 'typescript',
    tsx: 'typescript',
    py: 'python',
    python3: 'python',
    c: 'c',
    h: 'c',
    'c++': 'cpp',
    cc: 'cpp',
    cxx: 'cpp',
    hpp: 'cpp',
    cs: 'csharp',
    'c#': 'csharp',
    golang: 'go',
    rs: 'rust',
    sh: 'bash',
    zsh: 'bash',
    shell: 'shell',
    console: 'shell',
    html: 'xml',
    xhtml: 'xml',
    svg: 'xml',
    htm: 'xml',
    scss: 'scss',
    less: 'less',
    yml: 'yaml',
    md: 'markdown',
    jsonc: 'json',
    mysql: 'sql',
    postgres: 'sql',
    postgresql: 'sql',
    ps1: 'powershell',
    pwsh: 'powershell',
    docker: 'dockerfile',
    toml: 'ini',
};

/** 允许加载的语言文件白名单 */
const ALLOWED_LANGS = new Set([
    'javascript', 'typescript', 'python', 'cpp', 'c', 'csharp', 'java', 'go',
    'rust', 'bash', 'shell', 'json', 'xml', 'css', 'scss', 'less', 'sql',
    'markdown', 'yaml', 'php', 'kotlin', 'swift', 'lua', 'powershell', 'diff',
    'dockerfile', 'ini', 'ruby', 'r', 'perl', 'makefile', 'nginx', 'plaintext',
]);

let highlighterPromise = null;
const registeredLangs = new Set();

/**
 * 以 CommonJS 方式执行本地脚本并返回 module.exports
 * @param {string} url
 * @param {string} filename
 * @returns {Promise<*>}
 */
async function loadCommonJs(url, filename) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
    const source = await response.text();
    const module = { exports: {} };
    // eslint-disable-next-line no-new-func
    const fn = new Function('module', 'exports', `${source}\n//# sourceURL=${filename}`);
    fn(module, module.exports);
    return module.exports;
}

/**
 * 获取 highlight.js 实例
 * @returns {Promise<Object|null>}
 */
export function getHighlighter() {
    if (!highlighterPromise) {
        highlighterPromise = loadCommonJs(CORE_URL, 'highlight-core.js')
            .then((hljs) => {
                if (!hljs || typeof hljs.highlight !== 'function') {
                    throw new Error('Invalid highlight.js core');
                }
                return hljs;
            })
            .catch((err) => {
                console.warn('初始化代码高亮失败:', err);
                highlighterPromise = null;
                return null;
            });
    }
    return highlighterPromise;
}

/**
 * 规范化语言名
 * @param {string} raw
 * @returns {string|null}
 */
function normalizeLang(raw) {
    const lang = String(raw || '').trim().toLowerCase();
    if (!lang) return null;
    const mapped = LANGUAGE_ALIASES[lang] || lang;
    if (!ALLOWED_LANGS.has(mapped)) return null;
    return mapped;
}

/**
 * 确保指定语言已注册
 * @param {Object} hljs
 * @param {string} lang
 * @returns {Promise<boolean>}
 */
async function ensureLanguage(hljs, lang) {
    if (!lang) return false;
    if (registeredLangs.has(lang)) return true;
    if (lang === 'plaintext') return true;
    try {
        const definition = await loadCommonJs(`${LANG_BASE}${lang}.js`, `highlight-${lang}.js`);
        if (definition) {
            hljs.registerLanguage(lang, definition);
            registeredLangs.add(lang);
            return true;
        }
    } catch (err) {
        console.warn(`加载代码高亮语言失败 (${lang}):`, err.message);
    }
    return false;
}

/**
 * 对容器内所有代码块进行高亮（幂等）
 * @param {ParentNode} root
 * @returns {Promise<void>}
 */
export async function hydrateCodeBlocks(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const blocks = [...root.querySelectorAll('pre code[data-code-lang]')]
        .filter((el) => el.dataset.codeReady !== '1');
    if (!blocks.length) return;
    blocks.forEach((el) => { el.dataset.codeReady = '1'; });

    const hljs = await getHighlighter();
    if (!hljs) return;

    await Promise.all(blocks.map(async (el) => {
        if (!el.isConnected) return;
        const rawLang = el.getAttribute('data-code-lang') || '';
        const lang = normalizeLang(rawLang);
        if (!lang) {
            el.classList.add('hljs');
            return;
        }
        const ok = await ensureLanguage(hljs, lang);
        if (!ok) {
            el.classList.add('hljs');
            return;
        }
        const code = el.textContent || '';
        try {
            const result = hljs.highlight(code, { language: lang, ignoreIllegals: true });
            el.innerHTML = result.value;
            el.classList.add('hljs');
            el.dataset.highlighted = lang;
        } catch (err) {
            console.warn(`代码高亮失败 (${lang}):`, err.message);
            el.classList.add('hljs');
        }
    }));
}

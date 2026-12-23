// ============================================================
// LLMDuniya Playground — Client Logic (Backend-Integrated)
// ============================================================

// ---------- State ----------
const state = {
    chats: [],
    activeChatId: null,
    isGenerating: false,
    pendingImage: null,
    walletBalance: 0,
    credits: 0,
    displayBalance: 0,
    plan: 'Free',
    accountType: 'individual',
    user: null,
    localTaglines: [],
    localTagline: '',
    resumeChat: false
};

// ---------- DOM refs ----------
const historyList = document.getElementById('historyList');
const chatMessages = document.getElementById('chatMessages');
const emptyState = document.getElementById('emptyState');
const chatInput = document.getElementById('chatInput');
const sendBtn = document.getElementById('sendBtn');
const micBtn = document.getElementById('micBtn');
const attachBtn = document.getElementById('attachBtn');
const imageUpload = document.getElementById('imageUpload');
const imagePreviewContainer = document.getElementById('imagePreviewContainer');
const imagePreview = document.getElementById('imagePreview');
const removeImageBtn = document.getElementById('removeImageBtn');
const modelSelect = document.getElementById('modelSelect');
const userStatusWidget = document.getElementById('userStatusWidget');
const userProfileMini = document.getElementById('userProfileMini');
const sidebar = document.getElementById('sidebar');
const overlay = document.getElementById('overlay');

// ---------- Utilities ----------
function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

marked.setOptions({
    highlight: function (code, lang) {
        if (lang && hljs.getLanguage(lang)) {
            try { return hljs.highlight(code, { language: lang }).value; } catch (e) { /* noop */ }
        }
        return escapeHtml(code);
    },
    breaks: true,
    gfm: true
});

function renderMarkdown(text) {
    return DOMPurify.sanitize(marked.parse(text));
}

const MARK_COPY = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"></rect><path d="M5 15V5a2 2 0 0 1 2-2h10"></path></svg>`;
const MARK_REWRITE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15.5c1.2-4.2 4.4-6.5 8.2-6.5H16"/><path d="M13.2 5.2 17.2 9l-4 3.8"/><path d="M12 19.2h5.2"/><path d="M15.2 17.2l2.2 2-2.2 2"/></svg>`;
const MARK_COPIED = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.2 13.4 8.2 18.4 9.6 13.4 11 12 16 10.6 11 5.6 9.6 10.6 8.2z"/><path d="M7 16.5 9.2 18.8 14.5 13.5"/></svg>`;

function makeMark(kind, label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'mark-btn' + (kind === 'rewrite' ? ' rewrite' : '');
    button.dataset.act = kind;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = kind === 'rewrite' ? MARK_REWRITE : MARK_COPY;
    return button;
}

async function copyText(text, button) {
    const value = String(text || '');
    try {
        await navigator.clipboard.writeText(value);
    } catch (err) {
        const area = document.createElement('textarea');
        area.value = value;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.left = '-9999px';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
    }
    const previous = button.innerHTML;
    button.classList.add('done');
    button.innerHTML = MARK_COPIED;
    button.setAttribute('aria-label', 'Copied');
    window.setTimeout(() => {
        button.classList.remove('done');
        button.innerHTML = previous;
        button.setAttribute('aria-label', button.title);
    }, 1200);
}

function rewriteQuery(text) {
    if (state.isGenerating) return;
    chatInput.value = text;
    autoResizeInput();
    chatInput.focus();
    const end = chatInput.value.length;
    chatInput.setSelectionRange(end, end);
}

const LANG_INFO = (() => {
    const m = {};
    const add = (names, label, color) => names.forEach(n => { m[n] = { label, color }; });
    add(['javascript', 'js', 'mjs', 'cjs', 'node'], 'JavaScript', '#f7df1e');
    add(['typescript', 'ts'], 'TypeScript', '#3178c6');
    add(['jsx', 'tsx'], 'React', '#61dafb');
    add(['python', 'py', 'python3'], 'Python', '#4b8bbe');
    add(['bash', 'sh', 'shell', 'zsh', 'console'], 'Shell', '#4eaa25');
    add(['powershell', 'ps1'], 'PowerShell', '#5391fe');
    add(['html', 'htm'], 'HTML', '#e34c26');
    add(['xml', 'svg'], 'XML', '#e37933');
    add(['css'], 'CSS', '#2965f1');
    add(['scss', 'sass', 'less'], 'SCSS', '#cd6799');
    add(['json', 'jsonc'], 'JSON', '#cbcb41');
    add(['yaml', 'yml'], 'YAML', '#cb171e');
    add(['toml', 'ini'], 'Config', '#9c4221');
    add(['sql', 'mysql', 'pgsql', 'postgresql'], 'SQL', '#e38c00');
    add(['java'], 'Java', '#f89820');
    add(['kotlin', 'kt'], 'Kotlin', '#a97bff');
    add(['swift'], 'Swift', '#f05138');
    add(['c', 'h'], 'C', '#a8b9cc');
    add(['cpp', 'c++', 'cc', 'hpp'], 'C++', '#00599c');
    add(['csharp', 'cs', 'c#'], 'C#', '#9b4f96');
    add(['go', 'golang'], 'Go', '#00add8');
    add(['rust', 'rs'], 'Rust', '#dea584');
    add(['php'], 'PHP', '#777bb4');
    add(['ruby', 'rb'], 'Ruby', '#cc342d');
    add(['dart'], 'Dart', '#00b4ab');
    add(['lua'], 'Lua', '#000080');
    add(['perl', 'pl'], 'Perl', '#39457e');
    add(['r'], 'R', '#198ce7');
    add(['markdown', 'md'], 'Markdown', '#083fa1');
    add(['diff', 'patch'], 'Diff', '#41b883');
    add(['dockerfile', 'docker'], 'Dockerfile', '#2496ed');
    add(['graphql', 'gql'], 'GraphQL', '#e10098');
    add(['nginx'], 'Nginx', '#009639');
    add(['makefile', 'make'], 'Makefile', '#6d8086');
    add(['plaintext', 'text', 'txt'], 'Text', '#6b7280');
    return m;
})();

const AUTO_LANGS = ['python', 'javascript', 'typescript', 'bash', 'json', 'html', 'xml', 'css', 'sql', 'java', 'cpp', 'csharp', 'go', 'rust', 'php', 'yaml', 'kotlin', 'swift', 'ruby'];

// Highlights one <code> element in place; returns the detected language name for unlabeled blocks.
function highlightCode(code, lang) {
    const raw = code.textContent;
    if (!raw || raw.length > 60000) return null;
    try {
        let result;
        if (lang && hljs.getLanguage(lang)) {
            result = hljs.highlight(raw, { language: lang, ignoreIllegals: true });
        } else if (raw.length < 20000) {
            result = hljs.highlightAuto(raw, AUTO_LANGS);
        } else {
            return null;
        }
        code.innerHTML = result.value;
        code.classList.add('hljs');
        return result.relevance >= 5 ? result.language : null;
    } catch (e) {
        return null;
    }
}

function dressBlocks(contentEl) {
    contentEl.querySelectorAll('pre').forEach((pre) => {
        const code = pre.querySelector('code');
        if (!code || pre.querySelector('.code-bar')) return;
        const langMatch = (code.className || '').match(/language-([\w+#.-]+)/);
        const lang = langMatch ? langMatch[1].toLowerCase() : '';
        const detected = highlightCode(code, lang);
        const info = LANG_INFO[lang] || (detected && LANG_INFO[detected]) || null;
        const label = info ? info.label : (lang || 'Code');
        const bar = document.createElement('div');
        bar.className = 'code-bar';
        const name = document.createElement('span');
        name.className = 'code-lang';
        const dot = document.createElement('i');
        dot.className = 'lang-dot';
        if (info) dot.style.setProperty('--lang-color', info.color);
        const text = document.createElement('span');
        text.textContent = label;
        name.appendChild(dot);
        name.appendChild(text);
        bar.appendChild(name);
        bar.appendChild(makeMark('copy-code', 'Copy code'));
        pre.insertBefore(bar, pre.firstChild);
    });
    contentEl.querySelectorAll('table, blockquote').forEach((node) => {
        if (node.closest('.copy-block') || node.closest('pre')) return;
        const wrap = document.createElement('div');
        wrap.className = 'copy-block';
        node.parentNode.insertBefore(wrap, node);
        wrap.appendChild(node);
        const button = makeMark(node.tagName === 'TABLE' ? 'copy-table' : 'copy-quote', node.tagName === 'TABLE' ? 'Copy table' : 'Copy quote');
        button.classList.add('corner');
        wrap.appendChild(button);
    });
}

// ---------- Sidebar ----------
function toggleSidebar() {
    sidebar.classList.toggle('open');
    overlay.classList.toggle('active');
}

// ---------- Fetch helpers ----------
async function apiFetch(url, options = {}) {
    const res = await fetch(url, {
        credentials: 'include',
        headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            ...(options.headers || {})
        },
        ...options
    });
    if (res.status === 401) {
        window.location.href = '/login';
        throw new Error('Unauthorized');
    }
    return res;
}

let prefsSavePromise = Promise.resolve();
const prefsModal = document.getElementById('prefsModal');
const prefsBtn = document.getElementById('prefsBtn');
const prefsClose = document.getElementById('prefsClose');
const prefsSave = document.getElementById('prefsSave');
const prefsStatus = document.getElementById('prefsStatus');
const prefsReasoning = document.getElementById('prefsReasoning');
const prefsFormat = document.getElementById('prefsFormat');
const prefsStyle = document.getElementById('prefsStyle');

function setPrefsStatus(text, kind) {
    if (!prefsStatus) return;
    prefsStatus.textContent = text || '';
    prefsStatus.classList.toggle('ok', kind === 'ok');
    prefsStatus.classList.toggle('err', kind === 'err');
}

function closePrefsModal() {
    if (prefsModal) prefsModal.classList.remove('open');
}

async function openPrefsModal() {
    if (!prefsModal) return;
    prefsModal.classList.add('open');
    setPrefsStatus('Loading…');
    try {
        const res = await apiFetch('/api/preferences');
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not load preferences');
        if (data.reasoning_mode) prefsReasoning.value = data.reasoning_mode;
        if (data.output_format) prefsFormat.value = data.output_format;
        if (data.response_style) prefsStyle.value = data.response_style;
        setPrefsStatus('');
    } catch (err) {
        setPrefsStatus(err.message || 'Could not load preferences', 'err');
    }
}

async function savePrefs() {
    const prefs = {
        reasoning_mode: prefsReasoning.value,
        output_format: prefsFormat.value,
        response_style: prefsStyle.value
    };
    prefsSave.disabled = true;
    setPrefsStatus('Saving…');
    const job = (async () => {
        const res = await apiFetch('/api/preferences', { method: 'POST', body: JSON.stringify(prefs) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) throw new Error(data.error || 'Could not save preferences');
        return data;
    })();
    prefsSavePromise = job.catch(() => {});
    try {
        await job;
        setPrefsStatus('Saved. The next reply follows these settings.', 'ok');
        setTimeout(closePrefsModal, 700);
    } catch (err) {
        setPrefsStatus(err.message || 'Could not save preferences', 'err');
    } finally {
        prefsSave.disabled = false;
    }
}

if (prefsBtn) prefsBtn.addEventListener('click', openPrefsModal);
if (prefsClose) prefsClose.addEventListener('click', closePrefsModal);
if (prefsSave) prefsSave.addEventListener('click', savePrefs);
if (prefsModal) prefsModal.addEventListener('click', (e) => {
    if (e.target === prefsModal) closePrefsModal();
});
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && prefsModal && prefsModal.classList.contains('open')) {
        closePrefsModal();
    }
});

// ---------- User Data ----------
async function fetchUserData() {
    try {
        const res = await apiFetch('/api/user/status');
        if (!res.ok) throw new Error('Failed to fetch user status');
        const data = await res.json();
        
        state.user = {
            name: data.name || 'User',
            avatar: data.picture || ''
        };
        state.plan = data.plan || 'Free';
        state.accountType = (data.account_type || 'individual').toLowerCase();
        state.walletBalance = Number(data.wallet_balance || 0);
        state.credits = Number(data.credits || 0);
        state.displayBalance = data.display_balance !== undefined
            ? Number(data.display_balance)
            : (state.accountType === 'institutional' ? state.credits : state.walletBalance);
        state.localTaglines = Array.isArray(data.local_taglines) ? data.local_taglines : [];
        state.localTagline = '';

        try {
            const meRes = await apiFetch('/auth/me');
            if (meRes.ok) {
                const meData = await meRes.json();
                if (meData.user) {
                    state.user.name = meData.user.name || state.user.name;
                    state.user.avatar = meData.user.picture || state.user.avatar;
                }
            }
        } catch (e) { /* ignore */ }

    } catch (err) {
        console.error('Error fetching user:', err);
    }
}

// ---------- Chats (from DB) ----------
async function loadModels() {
    try {
        const res = await apiFetch('/api/models');
        if (!res.ok) return;
        const data = await res.json();
        const groups = { openai: 'OpenAI', anthropic: 'Anthropic', deepseek: 'DeepSeek', grok: 'Grok', gemini: 'Gemini', local: 'Local', openrouter: 'OpenRouter' };
        const buckets = {};
        (data.models || []).forEach(model => {
            const name = groups[model.provider] || (model.provider ? model.provider.charAt(0).toUpperCase() + model.provider.slice(1) : 'Other');
            (buckets[name] ||= []).push(model);
        });
        const names = Object.keys(buckets);
        if (!names.length) return;
        const current = modelSelect.value;
        modelSelect.innerHTML = names.map(name => {
            const options = buckets[name].map(model => `<option value="${escapeHtml(model.slug)}">${escapeHtml(model.label)}</option>`).join('');
            return `<optgroup label="${escapeHtml(name)}">${options}</optgroup>`;
        }).join('');
        if ([...modelSelect.options].some(option => option.value === current)) modelSelect.value = current;
    } catch (err) { /* keep the built-in list */ }
}

function renderHistorySkeleton() {
    if (!historyList) return;
    historyList.innerHTML = '';
    for (let i = 0; i < 5; i++) {
        const line = document.createElement('div');
        line.className = 'skeleton-loader skeleton-history-line';
        historyList.appendChild(line);
    }
}

async function fetchChats() {
    try {
        const res = await apiFetch('/api/chats');
        if (!res.ok) throw new Error('Failed to fetch chats');
        const data = await res.json();
        state.chats = (data.chats || []).map(c => ({
            id: c.id,
            title: c.title || 'Untitled Chat',
            messages: [],
            loaded: false
        }));
    } catch (err) {
        console.error('Error fetching chats:', err);
        state.chats = [];
    }
}

async function fetchChatMessages(chatId) {
    try {
        const res = await apiFetch(`/api/chats/${chatId}`);
        if (!res.ok) throw new Error('Failed to load chat');
        const data = await res.json();
        return data.messages || [];
    } catch (err) {
        console.error('Error fetching chat messages:', err);
        return [];
    }
}

function getActiveChat() {
    return state.chats.find(c => c.id === state.activeChatId) || null;
}

// ---------- History rendering ----------
function renderHistory() {
    historyList.innerHTML = '';
    if (!state.chats.length) {
        const empty = document.createElement('div');
        empty.className = 'history-item';
        empty.style.cursor = 'default';
        empty.style.opacity = '0.6';
        empty.textContent = 'No chats yet';
        historyList.appendChild(empty);
        return;
    }
    state.chats.forEach(chat => {
        const item = document.createElement('div');
        item.className = 'history-item' + (chat.id === state.activeChatId ? ' active' : '');
        item.textContent = chat.title || 'Untitled Chat';
        item.title = chat.title || 'Untitled Chat';
        item.onclick = async () => {
            state.activeChatId = chat.id;
            
            window.history.pushState({}, '', `/playground/${chat.id}`);
            sessionStorage.setItem('llmduniya-active-chat', String(chat.id));
            renderHistory();
            if (!chat.loaded) {
                chat.messages = await fetchChatMessages(chat.id);
                chat.loaded = true;
            }
            renderChat();
            if (window.innerWidth <= 768) toggleSidebar();
        };
        historyList.appendChild(item);
    });
}

// ---------- New Chat ----------
async function createNewChat() {
    if (state.isGenerating) return;
    try {
        const res = await apiFetch('/api/chats', { method: 'POST' });
        if (!res.ok) throw new Error('Failed to create chat');
        const data = await res.json();
        const newChat = { id: data.chatId, title: 'New Chat', messages: [], loaded: true };
        state.chats.unshift(newChat);
        state.activeChatId = newChat.id;
        
        window.history.pushState({}, '', `/playground/${newChat.id}`);
        sessionStorage.setItem('llmduniya-active-chat', String(newChat.id));
        renderHistory();
        renderChat();
        chatInput.focus();
        if (window.innerWidth <= 768 && sidebar.classList.contains('open')) toggleSidebar();
    } catch (err) {
        console.error('Create chat error:', err);
        alert('Could not create a new chat. Please try again.');
    }
}

// ---------- Greeting ----------
function pickUniqueLine(lines, storeKey, sessionKey, fresh) {
    const list = (lines || []).map(item => String(item || '').trim()).filter(Boolean);
    if (!list.length) {
        sessionStorage.removeItem(sessionKey);
        return '';
    }
    if (!fresh) {
        const kept = sessionStorage.getItem(sessionKey);
        if (kept && list.includes(kept)) return kept;
    }
    let seen = [];
    try { seen = JSON.parse(localStorage.getItem(storeKey) || '[]'); } catch (err) { seen = []; }
    if (!Array.isArray(seen)) seen = [];
    const unused = list.filter(item => !seen.includes(item));
    const pool = unused.length ? unused : list;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    localStorage.setItem(storeKey, JSON.stringify((unused.length ? seen.concat(pick) : [pick]).slice(-80)));
    sessionStorage.setItem(sessionKey, pick);
    return pick;
}

function assignWelcomeLines() {
    state.localTagline = pickUniqueLine(state.localTaglines, 'llmduniya-seen-taglines', 'llmduniya-tagline', !state.resumeChat);
}

function renderEmptyState() {
    const username = state.user && state.user.name ? state.user.name.split(' ')[0] : '';
    const greeting = username
        ? `Hello, <span>${escapeHtml(username)}</span>`
        : `Hello, <span>User</span>`;
    // Always show a tagline: prefer the localized one, fall back to a
    // default so the greeting never renders empty.
    const line = state.localTagline || 'Ask in any language. Every model in one place.';
    const tagline = `<p class="local-tagline">${escapeHtml(line)}</p>`;
    emptyState.innerHTML = `
        <h2>${greeting}</h2>
        ${tagline}
    `;
}

// ---------- Chat rendering ----------
function renderChat() {
    const chat = getActiveChat();
    chatMessages.innerHTML = '';

    if (!chat || chat.messages.length === 0) {
        renderEmptyState();
        chatMessages.appendChild(emptyState);
        return;
    }

    chat.messages.forEach(msg => {
        let textContent = msg.content;
        let imageContent = msg.image;

        if (Array.isArray(msg.content)) {
            textContent = msg.content.find(c => c.type === 'text')?.text || '';
            const imgPart = msg.content.find(c => c.type === 'image_url');
            if (imgPart && imgPart.image_url) {
                imageContent = imgPart.image_url.url;
            }
        }

        addMessageToDOM(msg.role, textContent, msg.tokens, imageContent, false, msg.cost);
    });
    scrollToBottom();
}

function formatCost(value) {
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount <= 0) return '';
    return '₹' + amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}

function setAssistantMeta(messageEl, content, tokens, cost) {
    if (!messageEl) return;
    if (typeof content === 'string') messageEl.dataset.raw = content;
    const contentRoot = messageEl.querySelector('.message-content');
    if (!contentRoot) return;
    const costLabel = formatCost(cost);
    if (!costLabel && !tokens) return;
    let tokenInfo = contentRoot.querySelector('.token-info');
    if (!tokenInfo) {
        tokenInfo = document.createElement('span');
        tokenInfo.className = 'token-info';
        const actions = contentRoot.querySelector('.msg-actions');
        if (actions) contentRoot.insertBefore(tokenInfo, actions);
        else contentRoot.appendChild(tokenInfo);
    }
    const parts = [];
    if (costLabel) parts.push(costLabel);
    if (tokens) parts.push(`${Number(tokens).toLocaleString('en-IN')} tokens`);
    tokenInfo.textContent = parts.join(' · ');
}

function addMessageToDOM(role, content, tokens, image, animate = true, cost = null) {
    if (emptyState.parentNode) emptyState.remove();

    const messageEl = document.createElement('div');
    messageEl.className = `message ${role === 'user' ? 'user' : 'ai'}`;

    const avatar = document.createElement('div');
    avatar.className = 'message-avatar';
    
    if (role === 'user') {
        const initial = state.user && state.user.name ? state.user.name.charAt(0).toUpperCase() : 'U';
        avatar.textContent = initial;
    } else {
        avatar.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor" stroke="none">
            <path d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z"></path>
        </svg>`;
    }

    const contentEl = document.createElement('div');
    contentEl.className = 'message-content';

    if (image) {
        const img = document.createElement('img');
        img.src = image;
        img.style.cssText = 'max-width:200px;border-radius:8px;margin-bottom:0.5rem;display:block;';
        contentEl.appendChild(img);
    }

    const textEl = document.createElement('div');
    const safeContent = typeof content === 'string' ? content : (content ? JSON.stringify(content) : '');

    if (role === 'user') {
        textEl.textContent = safeContent;
    } else {
        textEl.innerHTML = renderMarkdown(safeContent);
    }
    contentEl.appendChild(textEl);
    if (role !== 'user') dressBlocks(textEl);

    const costLabel = role === 'user' ? '' : formatCost(cost);
    if (costLabel || tokens) {
        const tokenInfo = document.createElement('span');
        tokenInfo.className = 'token-info';
        const parts = [];
        if (costLabel) parts.push(costLabel);
        if (tokens) parts.push(`${Number(tokens).toLocaleString('en-IN')} tokens`);
        tokenInfo.textContent = parts.join(' · ');
        contentEl.appendChild(tokenInfo);
    }

    const actions = document.createElement('div');
    actions.className = 'msg-actions';
    if (role === 'user') {
        actions.appendChild(makeMark('copy-msg', 'Copy query'));
        actions.appendChild(makeMark('rewrite', 'Rewrite and send'));
    } else if (!safeContent.startsWith('**Error:**')) {
        actions.appendChild(makeMark('copy-msg', 'Copy reply'));
    }
    if (actions.childElementCount) contentEl.appendChild(actions);

    messageEl.dataset.raw = safeContent;
    messageEl.appendChild(avatar);
    messageEl.appendChild(contentEl);

    if (animate) {
        messageEl.style.opacity = '0';
        messageEl.style.transform = 'translateY(8px)';
        requestAnimationFrame(() => {
            messageEl.style.transition = 'opacity 0.3s ease, transform 0.3s ease';
            messageEl.style.opacity = '1';
            messageEl.style.transform = 'translateY(0)';
        });
    }

    chatMessages.appendChild(messageEl);

    return messageEl;
}

function addLoadingMessage() {
    const messageEl = document.createElement('div');
    messageEl.className = 'message ai loading';
    messageEl.id = 'loadingMessage';
    messageEl.innerHTML = `
        <div class="message-avatar">
            <svg viewBox="0 0 24 24" fill="currentColor" stroke="none">
                <path d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z"></path>
            </svg>
        </div>
        <div class="message-content">
            <div class="loading-text">
                Thinking<span class="dot"></span><span class="dot"></span><span class="dot"></span>
            </div>
        </div>
    `;
    chatMessages.appendChild(messageEl);
    scrollToBottom();
    return messageEl;
}

function removeLoadingMessage() {
    const el = document.getElementById('loadingMessage');
    if (el) el.remove();
}

function scrollToBottom() {
    chatMessages.scrollTop = chatMessages.scrollHeight;
}

chatMessages.addEventListener('click', (event) => {
    const button = event.target.closest('.mark-btn');
    if (!button) return;
    const action = button.dataset.act;
    const message = button.closest('.message');
    if (action === 'copy-code') {
        const code = button.closest('pre')?.querySelector('code');
        copyText(code ? code.innerText : '', button);
        return;
    }
    if (action === 'copy-table' || action === 'copy-quote') {
        const block = button.closest('.copy-block');
        const clone = block.cloneNode(true);
        clone.querySelectorAll('button').forEach((item) => item.remove());
        copyText(clone.innerText.trim(), button);
        return;
    }
    if (action === 'copy-msg') {
        copyText(message?.dataset.raw || '', button);
        return;
    }
    if (action === 'rewrite') rewriteQuery(message?.dataset.raw || '');
});

// ---------- Wallet / Status ----------
function renderStatus() {
    const isInst = state.accountType === 'institutional';
    const label = isInst ? 'Credits' : 'Wallet Balance';
    const balance = state.displayBalance !== undefined
        ? state.displayBalance
        : (isInst ? state.credits : state.walletBalance);
    const displayVal = Number(balance || 0).toFixed(2);
    userStatusWidget.innerHTML = `
        <div class="status-widget">
            <span class="wallet-label">${label}</span>
            <span class="credits-text" id="creditsText">₹${displayVal}</span>
            ${isInst ? '' : '<a href="/buy" class="btn-buy">Buy</a>'}
        </div>
    `;
}

function updateCredits(newBalance) {
    const val = Math.max(0, Number(newBalance) || 0);
    if (state.accountType === 'institutional') {
        state.credits = val;
    } else {
        state.walletBalance = val;
    }
    state.displayBalance = val;
    const el = document.getElementById('creditsText');
    if (el) {
        el.textContent = '₹' + val.toFixed(2);
        el.classList.add('flash');
        setTimeout(() => el.classList.remove('flash'), 600);
    }
}

function renderUserProfile() {
    if (!state.user) {
        userProfileMini.innerHTML = `<div style="font-size:0.8rem;color:var(--text-muted);">Loading...</div>`;
        return;
    }
    const avatarSrc = state.user.avatar || `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(state.user.name)}`;
    userProfileMini.innerHTML = `
        <div class="user-info-mini">
            <img src="${avatarSrc}" class="user-avatar" alt="User avatar" onerror="this.src='https://api.dicebear.com/7.x/initials/svg?seed=User'">
            <div>
                <div style="font-size:0.8rem;font-weight:600;color:var(--text-primary);">${escapeHtml(state.user.name)}</div>
                <div style="font-size:0.7rem;color:var(--text-muted);">${escapeHtml(state.plan)} plan</div>
            </div>
        </div>
        <button class="btn-logout" onclick="logout()">Logout</button>
    `;
}

async function logout() {
    try {
        await fetch('/auth/logout', { method: 'POST', credentials: 'include' });
    } catch (e) { /* noop */ }
    window.location.href = '/login';
}

// ---------- Image attachment ----------
attachBtn.addEventListener('click', () => imageUpload.click());

imageUpload.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) return;
    if (file.size > 5 * 1024 * 1024) {
        alert('Image must be under 5MB.');
        return;
    }
    const reader = new FileReader();
    reader.onload = (ev) => {
        state.pendingImage = ev.target.result;
        imagePreview.src = state.pendingImage;
        imagePreviewContainer.classList.add('active');
    };
    reader.readAsDataURL(file);
    imageUpload.value = '';
});

removeImageBtn.addEventListener('click', () => {
    state.pendingImage = null;
    imagePreview.src = '';
    imagePreviewContainer.classList.remove('active');
});

// ---------- Input auto-resize ----------
function autoResizeInput() {
    chatInput.style.height = 'auto';
    chatInput.style.height = Math.min(chatInput.scrollHeight, 200) + 'px';
}
chatInput.addEventListener('input', autoResizeInput);

chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
    }
});

// ===== Agent Mode =====
// Agent Mode now lives on its own workspace page (/agent). The in-page
// modal markup is optional here, so every element below is looked up
// null-safely and bindings are guarded — a missing element must never
// throw and break the rest of the playground script.
const agentModeBtn = document.getElementById('agentModeBtn');
const agentFileModal = document.getElementById('agentFileModal');
const agentModalClose = document.getElementById('agentModalClose');
const agentModalConfirm = document.getElementById('agentModalConfirm');
const agentFileList = document.getElementById('agentFileList');
const agentSelectionCount = document.getElementById('agentSelectionCount');

const agentState = {
    enabled: false,
    selectedFiles: [],   // project-relative paths chosen in the modal
    open: false
};

function setAgentMode(on) {
    agentState.enabled = !!on;
    if (agentModeBtn) agentModeBtn.classList.toggle('active', agentState.enabled);
}

// Clicking the agent button navigates to the dedicated workspace page.
if (agentModeBtn) {
    agentModeBtn.addEventListener('click', () => {
        window.location.href = '/agent';
    });
}

function openAgentModal() {
    if (!agentFileModal) { window.location.href = '/agent'; return; }
    agentState.open = true;
    agentFileModal.classList.add('open');
    loadAgentFiles();
}
function closeAgentModal() {
    agentState.open = false;
    if (agentFileModal) agentFileModal.classList.remove('open');
}

if (agentModalClose) agentModalClose.addEventListener('click', closeAgentModal);
if (agentFileModal) agentFileModal.addEventListener('click', (e) => {
    if (e.target === agentFileModal) closeAgentModal();
});

async function loadAgentFiles() {
    if (!agentFileList) return;
    agentFileList.innerHTML = '<div style="padding:1.5rem;text-align:center;color:var(--text-muted,#71717a);">Loading files…</div>';
    try {
        const res = await fetch('/api/agent/files', { credentials: 'include' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        const files = Array.isArray(data.files) ? data.files : [];
        if (!files.length) {
            agentFileList.innerHTML = '<div style="padding:1.5rem;text-align:center;color:var(--text-muted,#71717a);">No .js or .html files found.</div>';
            return;
        }
        agentFileList.innerHTML = '';
        for (const f of files) {
            const path = typeof f === 'string' ? f : f.path;
            const size = (typeof f === 'object' && f.size != null) ? f.size : null;
            const item = document.createElement('label');
            item.className = 'agent-file-item';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.value = path;
            cb.checked = agentState.selectedFiles.includes(path);
            const fname = document.createElement('span');
            fname.className = 'fname';
            fname.textContent = path;
            const fmeta = document.createElement('span');
            fmeta.className = 'fmeta';
            fmeta.textContent = size != null ? (size >= 1024 ? Math.round(size / 1024) + ' KB' : size + ' B') : '';
            item.appendChild(cb);
            item.appendChild(fname);
            item.appendChild(fmeta);
            cb.addEventListener('change', () => {
                if (cb.checked) {
                    if (!agentState.selectedFiles.includes(path)) agentState.selectedFiles.push(path);
                } else {
                    agentState.selectedFiles = agentState.selectedFiles.filter(p => p !== path);
                }
                updateAgentSelection();
            });
            agentFileList.appendChild(item);
        }
        updateAgentSelection();
    } catch (err) {
        agentFileList.textContent = '';
        const fail = document.createElement('div');
        fail.style.cssText = 'padding:1.5rem;text-align:center;color:#f87171;';
        fail.textContent = 'Failed to load files: ' + (err.message || 'unknown error');
        agentFileList.appendChild(fail);
    }
}

function updateAgentSelection() {
    const n = agentState.selectedFiles.length;
    if (agentSelectionCount) agentSelectionCount.textContent = n + ' selected';
    if (agentModalConfirm) agentModalConfirm.disabled = n === 0;
}

if (agentModalConfirm) agentModalConfirm.addEventListener('click', () => {
    if (!agentState.selectedFiles.length) return;
    closeAgentModal();
    chatInput.focus();
});

async function runAgent(prompt) {
    if (!agentState.selectedFiles.length) {
        openAgentModal();
        return;
    }
    state.isGenerating = true;
    sendBtn.disabled = true;
    addMessageToDOM('user', prompt, null, null, true);
    let logEl = null;
    try {
        const messageEl = addMessageToDOM('assistant', '', null, null, true);
        const contentEl = messageEl.querySelector('.message-content') || messageEl;
        contentEl.innerHTML = '<div style="color:var(--text-muted,#71717a);">Starting agent sandbox…</div>';

        const res = await fetch('/api/agent/code', {
            method: 'POST',
            credentials: 'include',
            headers: {
                'Content-Type': 'application/json',
                'X-Requested-With': 'XMLHttpRequest'
            },
            body: JSON.stringify({ prompt, files: agentState.selectedFiles })
        });
        const ctype = res.headers.get('content-type') || '';
        if (!res.ok && !ctype.includes('text/event-stream')) {
            const errBody = await res.json().catch(() => ({}));
            throw new Error(errBody.error || ('HTTP ' + res.status));
        }
        const safeText = (t) => String(t == null ? '' : t)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const logs = [];
        let doneMsg = null;
        if (ctype.includes('text/event-stream') && res.body) {
            const reader = res.body.getReader();
            const decoder = new TextDecoder('utf-8');
            let buffer = '';
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const parts = buffer.split('\n\n');
                buffer = parts.pop();
                for (const part of parts) {
                    const payload = part.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('');
                    if (!payload) continue;
                    let msg;
                    try { msg = JSON.parse(payload); } catch (e) { continue; }
                    if (msg.log) {
                        logs.push(String(msg.log).replace(/\n$/, ''));
                        contentEl.innerHTML = '<pre class="agent-log">' + safeText(logs.join('\n')) + '</pre>';
                    }
                    if (msg.error) throw new Error(msg.error);
                    if (msg.done) doneMsg = msg;
                }
            }
        } else {
            doneMsg = await res.json();
            if (doneMsg.logs) logs.push(String(doneMsg.logs));
        }
        if (doneMsg && doneMsg.remainingCredits !== undefined) updateCredits(doneMsg.remainingCredits);
        let html = '<div style="white-space:pre-wrap;">' + safeText((doneMsg && (doneMsg.explanation || doneMsg.response)) || 'Agent finished.') + '</div>';
        if (logs.length) html += '<pre class="agent-log">' + safeText(logs.join('\n')) + '</pre>';
        contentEl.innerHTML = html;
    } catch (err) {
        const messageEl = addMessageToDOM('assistant', 'Agent error: ' + err.message, null, null, true);
        const contentEl = messageEl.querySelector('.message-content') || messageEl;
        contentEl.innerHTML = '<div style="color:#f87171;white-space:pre-wrap;">Agent error: ' + String(err.message).replace(/</g,'&lt;') + '</div>';
    } finally {
        state.isGenerating = false;
        sendBtn.disabled = false;
    }
}

sendBtn.addEventListener('click', () => sendMessage());

let listening = false;
const liveSpeech = document.getElementById('liveSpeech');
const captionDone = document.getElementById('captionDone');
const captionNow = document.getElementById('captionNow');
const captionHint = document.getElementById('captionHint');
const inputWrapper = document.getElementById('inputWrapper');
const chatArea = document.getElementById('chatArea');
const micNotice = document.getElementById('micNotice');
const micNoticeText = document.getElementById('micNoticeText');
const defaultPlaceholder = chatInput.placeholder;
let speechEpoch = 0;
let localStream = null;
let audioContext = null;
let audioSource = null;
let audioProcessor = null;
let speechSocket = null;
let spokenText = '';
let finishedSpeech = '';
let currentPartial = '';
let pcmQueue = [];
let pcmQueued = 0;
let recordedChunks = [];
let recordedSamples = 0;
let speechDone = null;
const MAX_RECORDED_SAMPLES = 16000 * 180;

function showMicNotice(message) {
    const text = message || 'The microphone is off. Allow the microphone for this site, then click Turn on.';
    if (/not configured|unavailable|Could not start speech/i.test(text)) {
        chatInput.placeholder = 'Speech is not ready yet. Try again in a moment.';
        return;
    }
    micNoticeText.textContent = text;
    micNotice.hidden = false;
}

function hideMicNotice() {
    micNotice.hidden = true;
}

document.getElementById('micNoticeClose').addEventListener('click', hideMicNotice);
micNotice.addEventListener('click', (event) => {
    if (event.target === micNotice) hideMicNotice();
});

function beginListening() {
    if (state.isGenerating || listening) return;
    hideMicNotice();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const resumed = ctx.resume();
    let micRequest;
    try {
        micRequest = navigator.mediaDevices.getUserMedia({
            audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
        });
    } catch (err) {
        ctx.close();
        showMicNotice('This browser cannot use the microphone on this page.');
        return;
    }
    startLocalSpeech(ctx, resumed, micRequest);
}

document.getElementById('micNoticeRetry').addEventListener('click', beginListening);

function setCaptionHint(message, isError) {
    captionHint.classList.toggle('error', !!isError);
    captionHint.innerHTML = isError
        ? ''
        : '<span class="listen-dot" aria-hidden="true"></span>';
    captionHint.appendChild(document.createTextNode(message));
    captionHint.hidden = false;
}

function paintSpeech() {
    const done = finishedSpeech.replace(/\s+/g, ' ').trim();
    const now = currentPartial.replace(/\s+/g, ' ').trim();
    captionDone.textContent = done;
    captionNow.textContent = now ? ((done ? ' ' : '') + now) : '';
    const empty = !done && !now;
    liveSpeech.classList.add('active');
    liveSpeech.classList.toggle('pending', empty);
    captionHint.hidden = !empty;
    if (empty) setCaptionHint('Listening', false);
    if (!empty) liveSpeech.scrollTop = liveSpeech.scrollHeight;
}

function clearSpeechUi() {
    listening = false;
    inputWrapper.classList.remove('recording');
    chatArea.classList.remove('speech-on');
    micBtn.classList.remove('listening');
    micBtn.setAttribute('aria-pressed', 'false');
    micBtn.setAttribute('aria-label', 'Speech');
    liveSpeech.classList.remove('active', 'pending');
    captionDone.textContent = '';
    captionNow.textContent = '';
    captionHint.hidden = false;
    captionHint.classList.remove('error');
    chatInput.placeholder = defaultPlaceholder;
}

function downsample(input, fromRate) {
    if (fromRate === 16000) return new Float32Array(input);
    const ratio = fromRate / 16000;
    const length = Math.max(1, Math.floor(input.length / ratio));
    const out = new Float32Array(length);
    for (let i = 0; i < length; i++) {
        const pos = i * ratio;
        const i0 = Math.floor(pos);
        const i1 = Math.min(i0 + 1, input.length - 1);
        const frac = pos - i0;
        out[i] = input[i0] * (1 - frac) + input[i1] * frac;
    }
    return out;
}

function floatTo16BitPCM(float32) {
    const out = new Int16Array(float32.length);
    for (let i = 0; i < float32.length; i++) {
        const sample = Math.max(-1, Math.min(1, float32[i]));
        out[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    }
    return out;
}

function releaseMic() {
    pcmQueue = [];
    pcmQueued = 0;
    if (audioSource) {
        try { audioSource.disconnect(); } catch (err) { /* already stopped */ }
        audioSource = null;
    }
    if (audioProcessor) {
        audioProcessor.onaudioprocess = null;
        if (audioProcessor.port) audioProcessor.port.onmessage = null;
        try { audioProcessor.disconnect(); } catch (err) { /* already stopped */ }
        audioProcessor = null;
    }
    if (audioContext) {
        audioContext.close().catch(() => {});
        audioContext = null;
    }
    if (localStream) {
        localStream.getTracks().forEach((track) => track.stop());
        localStream = null;
    }
}

function closeSpeechSocket() {
    const socket = speechSocket;
    speechSocket = null;
    if (!socket) return;
    if (socket.readyState === WebSocket.OPEN) {
        try { socket.send(JSON.stringify({ type: 'Terminate' })); } catch (err) { /* already closing */ }
    }
    try { socket.close(); } catch (err) { /* already closed */ }
}

function turnText(message) {
    const words = Array.isArray(message.words) ? message.words.map((word) => word.text).filter(Boolean).join(' ') : '';
    return (message.transcript || message.utterance || words || '').replace(/\s+/g, ' ').trim();
}

function queuePcm(samples) {
    if (samples && samples.length) {
        pcmQueue.push(samples);
        pcmQueued += samples.length;
    }
    const minSamples = 3200;
    if (pcmQueued < minSamples || !speechSocket || speechSocket.readyState !== WebSocket.OPEN) return;
    const count = Math.min(pcmQueued, 8000);
    const merged = new Float32Array(count);
    let filled = 0;
    while (filled < count && pcmQueue.length) {
        const chunk = pcmQueue[0];
        const need = count - filled;
        if (chunk.length <= need) {
            merged.set(chunk, filled);
            filled += chunk.length;
            pcmQueued -= chunk.length;
            pcmQueue.shift();
        } else {
            merged.set(chunk.subarray(0, need), filled);
            pcmQueue[0] = chunk.subarray(need);
            pcmQueued -= need;
            filled += need;
        }
    }
    speechSocket.send(floatTo16BitPCM(merged).buffer);
}

function flushPcm() {
    if (!pcmQueued || !speechSocket || speechSocket.readyState !== WebSocket.OPEN) {
        pcmQueue = [];
        pcmQueued = 0;
        return;
    }
    const merged = new Float32Array(pcmQueued);
    let filled = 0;
    pcmQueue.forEach((chunk) => {
        merged.set(chunk, filled);
        filled += chunk.length;
    });
    pcmQueue = [];
    pcmQueued = 0;
    if (merged.length >= 800) speechSocket.send(floatTo16BitPCM(merged).buffer);
}

async function startLocalSpeech(ctx, resumed, micRequest) {
    speechEpoch += 1;
    const epoch = speechEpoch;
    listening = true;
    audioContext = ctx;
    inputWrapper.classList.add('recording');
    chatArea.classList.add('speech-on');
    micBtn.classList.add('listening');
    micBtn.setAttribute('aria-pressed', 'true');
    micBtn.setAttribute('aria-label', 'Stop and send');
    chatInput.value = '';
    spokenText = '';
    finishedSpeech = '';
    currentPartial = '';
    pcmQueue = [];
    pcmQueued = 0;
    recordedChunks = [];
    recordedSamples = 0;
    paintSpeech();

    let token;
    let stream;
    try {
        const res = await apiFetch('/api/speech/token', { method: 'POST', body: '{}' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.token) throw new Error(data.error || 'Could not start speech');
        token = data.token;
        stream = await micRequest;
        await resumed;
    } catch (err) {
        if (epoch === speechEpoch) {
            releaseMic();
            clearSpeechUi();
            const denied = err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError');
            showMicNotice(denied || err.message === 'Unauthorized'
                ? 'The microphone is blocked. Allow it for this site, then click Turn on.'
                : (err.message || 'Speech is unavailable right now. Try again.'));
        } else {
            micRequest.then((openStream) => openStream.getTracks().forEach((track) => track.stop())).catch(() => {});
            ctx.close();
        }
        return;
    }
    if (epoch !== speechEpoch || !listening) {
        stream.getTracks().forEach((track) => track.stop());
        ctx.close();
        return;
    }

    localStream = stream;
    const socket = new WebSocket('wss://streaming.assemblyai.com/v3/ws?sample_rate=16000&encoding=pcm_s16le&token=' + encodeURIComponent(token));
    socket.binaryType = 'arraybuffer';
    speechSocket = socket;
    speechDone = null;

    socket.onmessage = (event) => {
        if (epoch !== speechEpoch) return;
        const raw = typeof event.data === 'string' ? event.data : '';
        if (!raw) return;
        let message;
        try { message = JSON.parse(raw); } catch (err) { return; }
        if (message.type === 'Turn') {
            const text = turnText(message);
            if (message.end_of_turn && text) {
                finishedSpeech = (finishedSpeech + ' ' + text).replace(/\s+/g, ' ').trim();
                currentPartial = '';
            } else {
                currentPartial = text;
            }
            spokenText = (finishedSpeech + ' ' + currentPartial).replace(/\s+/g, ' ').trim();
            paintSpeech();
            return;
        }
        if (message.type === 'Termination' && speechDone) speechDone();
    };
    socket.onopen = () => {
        if (epoch !== speechEpoch) return;
        paintSpeech();
        if (pcmQueued >= 800) queuePcm(new Float32Array(0));
    };
    socket.onerror = () => {
        if (epoch !== speechEpoch || !listening) return;
        setCaptionHint('Speech disconnected. Cancel and try again.', true);
    };
    socket.onclose = () => {
        if (speechDone) speechDone();
        else if (epoch === speechEpoch && listening) {
            releaseMic();
            clearSpeechUi();
            chatInput.placeholder = 'Speech disconnected. Click speech and try again.';
        }
    };

    if (audioContext.state === 'suspended') {
        try { await audioContext.resume(); } catch (err) { /* autoplay policy */ }
    }
    if (epoch !== speechEpoch || !listening) {
        releaseMic();
        closeSpeechSocket();
        return;
    }
    const onSamples = (samples) => {
        if (epoch !== speechEpoch || !listening) return;
        const pcm = downsample(samples, audioContext.sampleRate);
        if (pcm.length && recordedSamples < MAX_RECORDED_SAMPLES) {
            const room = MAX_RECORDED_SAMPLES - recordedSamples;
            const slice = pcm.length > room ? pcm.subarray(0, room) : pcm;
            recordedChunks.push(slice);
            recordedSamples += slice.length;
        }
        queuePcm(pcm);
    };
    audioSource = audioContext.createMediaStreamSource(localStream);
    let usedWorklet = false;
    if (audioContext.audioWorklet) {
        try {
            const worklet = `class PcmCapture extends AudioWorkletProcessor{process(inputs){const channel=inputs[0]&&inputs[0][0];if(channel&&channel.length)this.port.postMessage(channel.slice(0));return true}}registerProcessor('pcm-capture',PcmCapture);`;
            const workletUrl = URL.createObjectURL(new Blob([worklet], { type: 'application/javascript' }));
            await audioContext.audioWorklet.addModule(workletUrl);
            URL.revokeObjectURL(workletUrl);
            audioProcessor = new AudioWorkletNode(audioContext, 'pcm-capture');
            audioProcessor.port.onmessage = (event) => onSamples(event.data);
            usedWorklet = true;
        } catch (err) { /* fall back to the older recorder */ }
    }
    if (!usedWorklet) {
        audioProcessor = audioContext.createScriptProcessor(4096, 1, 1);
        audioProcessor.onaudioprocess = (event) => {
            event.outputBuffer.getChannelData(0).fill(0);
            onSamples(event.inputBuffer.getChannelData(0));
        };
    }
    audioSource.connect(audioProcessor);
    audioProcessor.connect(audioContext.destination);
    paintSpeech();
}

function finishLocalSpeech() {
    if (!listening && !speechSocket) return;
    const epoch = speechEpoch;
    listening = false;
    micBtn.classList.remove('listening');
    micBtn.setAttribute('aria-pressed', 'false');
    flushPcm();
    const socket = speechSocket;
    if (socket && socket.readyState === WebSocket.OPEN) {
        try { socket.send(JSON.stringify({ type: 'Terminate' })); } catch (err) { /* already closing */ }
    }
    if (currentPartial) {
        finishedSpeech = (finishedSpeech + ' ' + currentPartial).replace(/\s+/g, ' ').trim();
        spokenText = finishedSpeech;
        currentPartial = '';
    }
    paintSpeech();
    if (!spokenText) setCaptionHint('Sending…', false);

    let delivered = false;
    const deliver = async () => {
        if (delivered || epoch !== speechEpoch) return;
        delivered = true;
        speechEpoch += 1;
        speechDone = null;
        const note = (spokenText || finishedSpeech).replace(/^Listening…$/, '').replace(/^Connecting…$/, '').replace(/^Sending…$/, '').trim();
        const chunks = recordedChunks;
        const samples = recordedSamples;
        spokenText = '';
        finishedSpeech = '';
        recordedChunks = [];
        recordedSamples = 0;
        chatInput.value = '';
        releaseMic();
        closeSpeechSocket();
        clearSpeechUi();
        autoResizeInput();
        if (!note) {
            chatInput.placeholder = 'No speech heard. Click speech and try again.';
            return;
        }
        let speechAudioId = null;
        if (samples > 1600) {
            try { speechAudioId = await uploadSpeechWav(encodeWav(chunks, 16000)); } catch (err) { speechAudioId = null; }
        }
        sendMessage(note, speechAudioId);
    };
    speechDone = deliver;
    window.setTimeout(deliver, 1200);
}

function encodeWav(chunks, sampleRate) {
    let length = 0;
    chunks.forEach((chunk) => { length += chunk.length; });
    const buffer = new ArrayBuffer(44 + length * 2);
    const view = new DataView(buffer);
    const writeStr = (offset, value) => {
        for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + length * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, length * 2, true);
    let offset = 44;
    chunks.forEach((chunk) => {
        for (let i = 0; i < chunk.length; i++) {
            const sample = Math.max(-1, Math.min(1, chunk[i]));
            view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
            offset += 2;
        }
    });
    return buffer;
}

async function uploadSpeechWav(wav) {
    const res = await fetch('/api/speech/audio', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'audio/wav', 'X-Requested-With': 'XMLHttpRequest' },
        body: wav
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.id) return null;
    return data.id;
}

function cancelLocalSpeech() {
    if (!inputWrapper.classList.contains('recording')) return;
    speechEpoch += 1;
    speechDone = null;
    spokenText = '';
    finishedSpeech = '';
    currentPartial = '';
    recordedChunks = [];
    recordedSamples = 0;
    releaseMic();
    closeSpeechSocket();
    clearSpeechUi();
    chatInput.focus();
}

micBtn.addEventListener('click', () => {
    if (state.isGenerating) return;
    if (listening) finishLocalSpeech();
    else beginListening();
});
document.getElementById('speechCancel').addEventListener('click', cancelLocalSpeech);
document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && inputWrapper.classList.contains('recording')) {
        event.preventDefault();
        cancelLocalSpeech();
    }
});

// ---------- Send message ----------
async function sendMessage(presetText, speechAudioId) {
    const text = (typeof presetText === 'string' ? presetText : chatInput.value).trim();
    if ((!text && !state.pendingImage) || state.isGenerating) return;
    await prefsSavePromise;

    // Prevent sending images to models that do not support vision
    const selectedModel = modelSelect.value;
    if (state.pendingImage && (selectedModel.startsWith('deepseek') || selectedModel.startsWith('local'))) {
        alert("This model does not support image inputs. Please switch to an OpenAI, Claude, or Gemini model to send an image.");
        return;
    }

    chatInput.value = '';
    spokenText = '';
    finishedSpeech = '';
    currentPartial = '';
    liveSpeech.classList.remove('active', 'pending');
    captionDone.textContent = '';
    captionNow.textContent = '';
    autoResizeInput();

    let chat = getActiveChat();
    
    if (!chat || !chat.id) {
        await createNewChat();
        chat = getActiveChat();
        if (!chat) return;
    }

    if (!chat.id) {
        alert('Chat session lost. Please create a new chat.');
        return;
    }

    const userMessage = {
        role: 'user',
        content: text || '(image attached)',
        image: state.pendingImage || null
    };
    chat.messages.push(userMessage);

    if (chat.title === 'New Chat' || !chat.title) {
        chat.title = text ? (text.length > 40 ? text.slice(0, 40) + '…' : text) : 'Image Chat';
    }

    const imageToSend = state.pendingImage;
    const model = modelSelect.value;

    state.pendingImage = null;
    imagePreview.src = '';
    imagePreviewContainer.classList.remove('active');
    autoResizeInput();
    chatMessages.innerHTML = '';
    renderChat();
    renderHistory();

    state.isGenerating = true;
    sendBtn.disabled = true;
    micBtn.disabled = true;
    addLoadingMessage();

    try {
        const response = await callChatAPI(chat, model, imageToSend, typeof presetText === 'string', speechAudioId);
        removeLoadingMessage();

        const aiMessage = {
            role: 'assistant',
            content: response.content,
            tokens: response.tokens,
            cost: response.cost
        };
        chat.messages.push(aiMessage);
        setAssistantMeta(response.messageEl, response.content, response.tokens, response.cost);

        if (response.remainingCredits !== undefined) {
            updateCredits(response.remainingCredits);
        }
        scrollToBottom();
    } catch (err) {
        removeLoadingMessage();
        const errorContent = `**Error:** ${escapeHtml(err.message || 'Something went wrong. Please try again.')}`;
        addMessageToDOM('assistant', errorContent, null, null, true);
        scrollToBottom();
    } finally {
        state.isGenerating = false;
        sendBtn.disabled = false;
        micBtn.disabled = false;
        renderHistory();
    }
}

// ---------- API call (Streaming) ----------
async function callChatAPI(chat, model, imageDataUrl, fromSpeech, speechAudioId) {
    const messagesPayload = chat.messages
        .filter(m => m.role === 'user' || m.role === 'assistant')
        .map(m => {
            if (m.role === 'user' && m.image) {
                return {
                    role: 'user',
                    content: [
                        { type: 'text', text: m.content || '' },
                        { type: 'image_url', image_url: { url: m.image } }
                    ]
                };
            }
            return { role: m.role, content: m.content };
        });

    const res = await fetch('/api/chat', {
        method: 'POST',
        credentials: 'include',
        headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest'
        },
        body: JSON.stringify({
            messages: messagesPayload,
            model: model,
            chatId: chat.id,
            speech: fromSpeech === true,
            speechAudioId: fromSpeech ? speechAudioId : null
        })
    });

    if (!res.ok) {
        let msg = `Request failed (${res.status})`;
        try {
            const errJson = await res.json();
            if (errJson.error) msg = errJson.error;
        } catch (e) { /* noop */ }
        throw new Error(msg);
    }

    // Handle SSE Stream
    const callStart = performance.now();
    let clientFirstByteLogged = false;

    function sendClientMetric(name, value) {
        try {
            const body = JSON.stringify({ metrics: [{ name, value, tags: { model } }] });
            if (navigator.sendBeacon) {
                navigator.sendBeacon('/api/metrics/client', new Blob([body], { type: 'application/json' }));
            } else {
                fetch('/api/metrics/client', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
            }
        } catch (e) {}
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let finalResult = { content: '', tokens: 0, cost: 0, remainingCredits: 0, messageEl: null };
    let messageEl = null;
    let contentEl = null;
    let finished = false;

    let paintQueued = false;
    const paint = () => {
        paintQueued = false;
        if (!contentEl) return;
        contentEl.innerHTML = renderMarkdown(finalResult.content);
        dressBlocks(contentEl);
        scrollToBottom();
    };

    const applyChunk = (chunk) => {
        if (!chunk) return;
        if (!clientFirstByteLogged) {
            clientFirstByteLogged = true;
            const ttfb = Math.round(performance.now() - callStart);
            sendClientMetric('chat_ttfb', ttfb);
            sendClientMetric('time_to_first_byte', ttfb);
        }
        if (!messageEl) {
            removeLoadingMessage();
            messageEl = addMessageToDOM('assistant', '', null, null, true);
            contentEl = messageEl.querySelector('.message-content > div:first-child');
            finalResult.messageEl = messageEl;
        }
        finalResult.content += chunk;
        messageEl.dataset.raw = finalResult.content;
        if (!paintQueued) { paintQueued = true; requestAnimationFrame(paint); }
    };

    const applyDone = (data) => {
        const duration = Math.round(performance.now() - callStart);
        sendClientMetric('chat_ttco', duration);
        sendClientMetric('time_to_complete', duration);
        sendClientMetric('chat_latency', duration);
        sendClientMetric('latency', duration);
        if (data.tokenData) {
            finalResult.tokens = (data.tokenData.input || 0) + (data.tokenData.output || 0);
            finalResult.cost = data.tokenData.costInr;
        }
        if (data.remainingCredits !== undefined) {
            finalResult.remainingCredits = data.remainingCredits;
        }
        if (!messageEl) {
            removeLoadingMessage();
            messageEl = addMessageToDOM('assistant', 'No response received.', null, null, true);
            finalResult.messageEl = messageEl;
            finalResult.content = finalResult.content || 'No response received.';
        }
        paint();
        setAssistantMeta(messageEl, finalResult.content, finalResult.tokens, finalResult.cost);
        finished = true;
    };

    const consumeLine = (line) => {
        if (!line.startsWith('data: ')) return;
        const dataStr = line.replace(/^data: /, '');
        if (!dataStr) return;
        const data = JSON.parse(dataStr);
        if (data.error) throw new Error(data.error);
        if (data.chunk) applyChunk(data.chunk);
        if (data.done) applyDone(data);
    };

    const flushBuffer = (complete) => {
        const parts = buffer.split('\n\n');
        buffer = complete ? '' : (parts.pop() || '');
        for (const line of parts) consumeLine(line);
    };

    while (!finished) {
        const { done, value } = await reader.read();
        if (done) {
            buffer += decoder.decode();
            flushBuffer(true);
            break;
        }
        buffer += decoder.decode(value, { stream: true });
        flushBuffer(false);
    }
    return finalResult;
}

// ---------- Init ----------
function rememberOpenChat() {
    if (state.activeChatId) {
        sessionStorage.setItem('llmduniya-active-chat', String(state.activeChatId));
    }
    sessionStorage.setItem('llmduniya-resume-chat', '1');
}

function openedFromAnotherPage() {
    if (!document.referrer) return false;
    try {
        const from = new URL(document.referrer);
        if (from.origin !== location.origin) return false;
        const path = from.pathname.replace(/\/$/, '') || '/';
        return path !== '/playground' && path !== '/login';
    } catch (err) {
        return false;
    }
}

document.addEventListener('click', (event) => {
    const link = event.target.closest('a[href]');
    if (!link) return;
    let path = '';
    try {
        const url = new URL(link.href, location.origin);
        if (url.origin !== location.origin) return;
        path = url.pathname.replace(/\/$/, '') || '/';
    } catch (err) {
        return;
    }
    if (path === '/playground' || path === '/login') return;
    rememberOpenChat();
});

async function init() {
    renderHistorySkeleton();
    await Promise.all([fetchUserData(), fetchChats(), loadModels()]);

    let initialChatId = null;
    if (window.INITIAL_CHAT_ID) {
        initialChatId = String(window.INITIAL_CHAT_ID);
    }

    const resume = sessionStorage.getItem('llmduniya-resume-chat') === '1' || openedFromAnotherPage();
    sessionStorage.removeItem('llmduniya-resume-chat');
    state.resumeChat = resume;
    
    const savedId = initialChatId || (resume ? sessionStorage.getItem('llmduniya-active-chat') : null);
    const savedChat = savedId ? state.chats.find(chat => String(chat.id) === String(savedId)) : null;

    if (savedChat) {
        state.activeChatId = savedChat.id;
        if (!savedChat.loaded) {
            savedChat.messages = await fetchChatMessages(savedChat.id);
            savedChat.loaded = true;
        }
    } else {
        state.activeChatId = null;
        if (initialChatId) window.history.replaceState({}, '', '/playground');
    }

    assignWelcomeLines();
    renderHistory();
    renderChat();
    renderStatus();
    renderUserProfile();
}

init();

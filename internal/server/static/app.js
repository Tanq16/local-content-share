const PDFJS = '/static/js/pdfjs';
const DRAFT_COLORS = ['neutral', 'mauve', 'lavender', 'blue', 'teal', 'green', 'yellow', 'peach', 'red', 'pink'];
const EXPIRY_PRESETS = [
    { value: 'never', label: 'Never' },
    { value: '1h', label: '1h' },
    { value: '4h', label: '4h' },
    { value: '1d', label: '1d' },
    { value: '1w', label: '1w' },
    { value: '1m', label: '1m' },
    { value: 'custom', label: 'Custom' },
];
const EXPIRY_OPTIONS = [
    { value: 'never', label: 'Never expires' },
    { value: '1h', label: '1 hour' },
    { value: '4h', label: '4 hours' },
    { value: '1d', label: '1 day' },
    { value: '1w', label: '1 week' },
    { value: '1m', label: '1 month' },
    { value: 'custom', label: 'Pick a date' },
];
const SORT_KEY = 'lcs.sort';

const $$ = (sel, root = document) => root.querySelectorAll(sel);
const fillIcon = (name, cls) => `<i data-icon="${name}" class="${cls} fill-current"></i>`;
const playIcons = (key, cls) => `<span data-when="${key}-paused" class="inline-flex">${fillIcon('play', `${cls} translate-x-px`)}</span><span data-when="${key}-playing" class="inline-flex" hidden>${fillIcon('pause', cls)}</span>`;
const showWhen = (key, playing) => {
    $$(`[data-when="${key}-playing"]`).forEach((e) => { e.hidden = !playing; });
    $$(`[data-when="${key}-paused"]`).forEach((e) => { e.hidden = playing; });
};

const safeURL = (value) => {
    try {
        const u = new URL(value, location.origin);
        return ['http:', 'https:'].includes(u.protocol) ? u.href : '#';
    } catch {
        return '#';
    }
};

const hostOf = (value) => {
    try {
        return new URL(value).host;
    } catch {
        return value;
    }
};

const fmtSize = (bytes) => {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
    return `${(n / 1024 ** 3).toFixed(2)} GB`;
};

const fmtAge = (iso) => {
    if (!iso) return '';
    const diff = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (diff < 60) return 'just now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
};

const isExpired = (d) => Boolean(d.expiresAt && new Date(d.expiresAt).getTime() <= Date.now());

const fmtExpiry = (iso) => {
    if (!iso) return null;
    const ms = new Date(iso).getTime() - Date.now();
    const local = new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    if (ms <= 0) return { label: 'Expired', tone: 'red', tip: `Expired ${local}` };
    const mins = Math.ceil(ms / 60000);
    if (mins < 60) return { label: `${mins}m left`, tone: 'peach', tip: `Expires ${local}` };
    const hrs = Math.round(ms / 3600000);
    if (hrs < 24) return { label: `${hrs}h left`, tone: 'peach', tip: `Expires ${local}` };
    const days = Math.round(ms / 86400000);
    return { label: `${days}d left`, tone: 'neutral', tip: `Expires ${local}` };
};

const computeExpiryISO = (preset, dateStr, timeStr) => {
    if (!preset || preset === 'never') return null;
    const now = Date.now();
    const map = { '1h': 3600e3, '4h': 4 * 3600e3, '1d': 86400e3, '1w': 7 * 86400e3, '1m': 30 * 86400e3 };
    if (map[preset]) return new Date(now + map[preset]).toISOString();
    if (preset === 'custom' && dateStr) {
        const t = timeStr || '23:59';
        const d = new Date(`${dateStr}T${t}`);
        if (!Number.isNaN(d.getTime())) return d.toISOString();
    }
    return null;
};

const describeExpiry = (preset, dateStr, timeStr) => {
    const iso = computeExpiryISO(preset, dateStr, timeStr);
    if (!iso) return preset === 'custom' ? 'Choose a date and time in your local timezone.' : 'Does not expire automatically.';
    const formatted = new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    return `Expires ${formatted}`;
};

const lastLocalWrite = { drafts: 0, tasks: 0, links: 0, settings: 0 };

const scopeForUrl = (url) => {
    if (url.startsWith('/api/drafts')) return 'drafts';
    if (url.startsWith('/api/tasks')) return 'tasks';
    if (url.startsWith('/api/links')) return 'links';
    if (url.startsWith('/api/settings')) return 'settings';
    return '';
};

async function api(url, opts = {}) {
    if (opts.method && opts.method !== 'GET') {
        const scope = scopeForUrl(url);
        if (scope) lastLocalWrite[scope] = Date.now();
    }
    const res = await fetch(url, opts);
    if (res.status === 401 && !url.startsWith('/api/auth/login')) {
        app.signedOut();
        throw Object.assign(new Error('signed out'), { status: 401, signedOut: true });
    }
    if (!res.ok) {
        const raw = (await res.text()).trim();
        let msg = raw;
        let field = '';
        let restart = false;
        try {
            const parsed = JSON.parse(raw);
            msg = parsed.error || raw;
            field = parsed.field || '';
            restart = Boolean(parsed.restart);
        } catch {}
        throw Object.assign(new Error(msg || `Request failed (${res.status})`), {
            status: res.status,
            ...(field ? { field } : {}),
            ...(restart ? { restart } : {}),
        });
    }
    if (res.status === 204) return null;
    return res.json();
}

const mermaidConfig = () => {
    const css = getComputedStyle(document.documentElement);
    const c = (name) => css.getPropertyValue(`--ctp-${name}`).trim();
    return {
        startOnLoad: false,
        theme: 'base',
        look: 'classic',
        layout: 'dagre',
        fontFamily: 'Inter',
        ...Object.fromEntries(['flowchart', 'sequence', 'gantt', 'pie', 'gitGraph', 'state', 'timeline', 'mindmap'].map((d) => [d, { useMaxWidth: false }])),
        themeCSS: `${[0, 1, 2, 3].map((i) => `.taskText.activeText${i}, .taskText.activeCritText${i}`).join(', ')} { fill: ${c('base')} !important; }`,
        themeVariables: {
            darkMode: !document.documentElement.classList.contains('light'),
            background: c('base'),
            mainBkg: c('base'),

            primaryColor: c('surface0'),
            primaryTextColor: c('text'),
            primaryBorderColor: c('blue'),
            secondaryColor: c('surface1'),
            secondaryTextColor: c('text'),
            secondaryBorderColor: c('overlay1'),
            tertiaryColor: c('surface0'),
            tertiaryTextColor: c('text'),
            tertiaryBorderColor: c('surface2'),

            lineColor: c('blue'),
            arrowheadColor: c('blue'),
            textColor: c('text'),
            titleColor: c('mauve'),
            noteBkgColor: c('surface1'),
            noteTextColor: c('yellow'),
            noteBorderColor: c('surface2'),

            nodeBkg: c('surface0'),
            nodeBorder: c('blue'),
            clusterBkg: c('mantle'),
            clusterBorder: c('surface2'),
            defaultLinkColor: c('blue'),
            edgeLabelBackground: c('surface0'),
            nodeTextColor: c('text'),

            actorBkg: c('surface0'),
            actorBorder: c('blue'),
            actorTextColor: c('text'),
            actorLineColor: c('surface2'),
            signalColor: c('pink'),
            signalTextColor: c('text'),
            labelBoxBkgColor: c('surface1'),
            labelBoxBorderColor: c('surface2'),
            labelTextColor: c('text'),
            loopTextColor: c('yellow'),
            activationBorderColor: c('mauve'),
            activationBkgColor: c('surface1'),
            sequenceNumberColor: c('base'),

            sectionBkgColor: c('mantle'),
            altSectionBkgColor: c('base'),
            sectionBkgColor2: c('crust'),
            taskBkgColor: c('blue'),
            taskBorderColor: c('lavender'),
            taskTextColor: c('base'),
            taskTextLightColor: c('base'),
            taskTextDarkColor: c('text'),
            taskTextOutsideColor: c('text'),
            taskTextClickableColor: c('sky'),
            activeTaskBkgColor: c('mauve'),
            activeTaskBorderColor: c('pink'),
            doneTaskBkgColor: c('surface1'),
            doneTaskBorderColor: c('surface2'),
            critBkgColor: c('red'),
            critBorderColor: c('maroon'),
            gridColor: c('surface0'),
            todayLineColor: c('red'),

            pie1: c('mauve'), pie2: c('blue'), pie3: c('green'), pie4: c('yellow'),
            pie5: c('red'), pie6: c('teal'), pie7: c('peach'), pie8: c('sky'),
            pie9: c('pink'), pie10: c('sapphire'), pie11: c('maroon'), pie12: c('lavender'),
            pieTitleTextColor: c('text'),
            pieSectionTextColor: c('base'),
            pieLegendTextColor: c('text'),
            pieStrokeColor: c('base'),
            pieOuterStrokeColor: c('surface0'),

            git0: c('blue'), git1: c('mauve'), git2: c('green'), git3: c('yellow'),
            git4: c('red'), git5: c('teal'), git6: c('peach'), git7: c('sapphire'),
            gitInv0: c('base'), gitInv1: c('base'), gitInv2: c('base'), gitInv3: c('base'),
            gitInv4: c('base'), gitInv5: c('base'), gitInv6: c('base'), gitInv7: c('base'),
            commitLabelColor: c('subtext1'),
            commitLabelBackground: c('base'),
            tagLabelColor: c('base'),
            tagLabelBackground: c('yellow'),
            tagLabelBorder: c('peach'),

            labelBackgroundColor: c('surface0'),

            cScale0: c('surface0'), cScale1: c('blue'), cScale2: c('mauve'), cScale3: c('green'),
            cScale4: c('yellow'), cScale5: c('red'), cScale6: c('teal'), cScale7: c('peach'),
            cScale8: c('sky'), cScale9: c('pink'), cScale10: c('sapphire'), cScale11: c('lavender'),
        },
    };
};

const md = {
    loading: null,
    pending: [],
    draining: false,

    slug(text) {
        return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '');
    },

    ready() {
        md.loading ??= ui.load('/static/js/marked.umd.js', '/static/js/purify.min.js', '/static/js/highlight.min.js')
            .then(() => md.init())
            .catch((err) => {
                md.loading = null;
                throw err;
            });
        return md.loading;
    },

    init() {
        const icons = { tip: 'lightbulb', info: 'info', danger: 'triangle-alert', warning: 'triangle-alert', note: 'sticky-note' };
        marked.use({
            renderer: {
                code({ text, lang }) {
                    if (lang === 'mermaid') return `<div class="mermaid" data-scroll data-scroll-cue>${ui.esc(text)}</div>`;
                    const language = lang && hljs.getLanguage(lang) ? lang : 'plaintext';
                    return `<div class="group relative"><pre data-scroll data-scroll-cue><code class="hljs language-${language}">${ui.esc(text)}</code></pre></div>`;
                },
                checkbox({ checked }) {
                    return `<span role="checkbox" aria-checked="${checked}" tabindex="0" class="mr-2 inline-flex size-5 items-center justify-center rounded-lg align-top mt-[calc((1lh-1.25rem)/2)] transition-colors ${checked ? 'bg-mauve text-crust' : 'bg-surface1 hover:bg-surface2'}">${checked ? '<i data-icon="check" class="size-3.5" stroke-width="3"></i>' : ''}</span>`;
                },
                heading({ tokens, depth }) {
                    const text = this.parser.parseInline(tokens);
                    return `<h${depth} id="${md.slug(text.replace(/<[^>]*>/g, ''))}">${text}</h${depth}>`;
                },
                blockquote(token) {
                    const body = this.parser.parse(token.tokens);
                    const match = token.text.match(/^\[!(TIP|NOTE|INFO|WARNING|DANGER)\]/i);
                    if (!match) return `<blockquote>${body}</blockquote>`;
                    const type = match[1].toLowerCase();
                    return `<div class="callout ${type}"><span class="callout-icon"><i data-icon="${icons[type]}"></i></span><div class="callout-content">${body.replace(/<p>\s*\[!\w+\]\s*(?:<br\s*\/?>\s*)?/i, '<p>')}</div></div>`;
                },
            },
        });
    },

    async render(container, source, { draftId = '', compact = false, mermaidOn = true } = {}) {
        await md.ready();
        if (!container.isConnected) return;
        container.innerHTML = DOMPurify.sanitize(marked.parse(source || '', { gfm: true, breaks: true }), {
            ADD_ATTR: ['role', 'aria-checked', 'tabindex', 'data-scroll', 'data-scroll-cue', 'data-icon', 'stroke-width'],
        });
        const copy = compact ? '' : `<span class="absolute top-2 right-2 ${ui.cls.reveal}">${ui.iconButton('copy', { tip: 'Copy', size: 'sm', variant: 'secondary', attrs: 'data-action="md-copy"' })}</span>`;
        container.querySelectorAll('.group > pre > code[class*="language-"]').forEach((code) => {
            const language = code.className.split('language-')[1];
            if (language && language !== 'plaintext') {
                try {
                    code.innerHTML = hljs.highlight(code.textContent, { language }).value;
                } catch {}
            }
            if (compact) {
                code.parentElement.removeAttribute('data-scroll-cue');
            } else if (copy) {
                code.parentElement.insertAdjacentHTML('afterend', copy);
            }
        });
        if (draftId) {
            container.querySelectorAll('[role="checkbox"]').forEach((box, idx) => {
                box.dataset.action = 'draft-task';
                box.dataset.draftId = draftId;
                box.dataset.taskIndex = String(idx);
                if (box.getAttribute('aria-checked') === 'true') box.closest('li')?.classList.add('text-overlay0', 'line-through');
            });
        }
        container.querySelectorAll('table').forEach((table) => {
            const wrap = Object.assign(document.createElement('div'), { className: 'mb-4 overflow-x-auto' });
            wrap.dataset.scroll = '';
            wrap.dataset.scrollCue = '';
            wrap.dataset.table = '';
            table.replaceWith(wrap);
            wrap.appendChild(table);
        });
        if (mermaidOn) md.mermaid(container);
        else container.querySelectorAll('.mermaid').forEach((n) => {
            const pill = document.createElement('div');
            pill.className = 'mb-2 flex items-center gap-2 rounded-xl bg-base px-3 py-2 font-mono text-xs text-overlay1';
            pill.innerHTML = '<i data-icon="git-branch" class="size-3.5 shrink-0 text-teal"></i><span>Mermaid diagram · Click to view</span>';
            n.replaceWith(pill);
        });
        ui.icons(container);
    },

    mermaid(container) {
        if (!container.isConnected) return;
        container.querySelectorAll('.mermaid').forEach((n) => {
            n.dataset.src ??= n.textContent;
            n.removeAttribute('data-processed');
            n.removeAttribute('data-failed');
            n.textContent = n.dataset.src;
            md.seen.observe(n);
        });
    },

    seen: new IntersectionObserver((entries) => entries.forEach((e) => {
        if (!e.isIntersecting) return;
        md.seen.unobserve(e.target);
        md.pending.push(e.target);
        md.drain();
    })),

    fitter: new ResizeObserver((entries) => entries.forEach((e) => md.fit(e.target))),

    fit(node) {
        const svg = node.querySelector(':scope > svg');
        if (!node.isConnected || !svg) {
            md.fitter.unobserve(node);
            return;
        }
        const box = svg.viewBox.baseVal;
        if (!node.clientWidth || !box?.width) return;
        const css = getComputedStyle(node);
        const room = node.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
        const scale = Math.max(0.6, Math.min(1, room / box.width));
        svg.style.maxWidth = 'none';
        svg.style.width = `${box.width * scale}px`;
        svg.style.height = `${box.height * scale}px`;
    },

    async drain() {
        if (md.draining) return;
        md.draining = true;
        try {
            await Promise.all([document.fonts.ready, ui.load('/static/js/mermaid.min.js')]);
            mermaid.initialize(mermaidConfig());
            while (md.pending.length) {
                const n = md.pending.shift();
                if (!n.isConnected || n.hasAttribute('data-processed')) continue;
                try {
                    await mermaid.run({ nodes: [n] });
                    md.fit(n);
                    md.fitter.observe(n);
                } catch {
                    if (!n.querySelector('svg')) md.fail(n, 'This diagram has a syntax error');
                }
                await new Promise((r) => setTimeout(r));
            }
        } catch {
            md.pending.splice(0).forEach((n) => md.fail(n, 'The diagram renderer did not load', true));
        } finally {
            md.draining = false;
        }
    },

    fail(n, text, retry = false) {
        n.dataset.failed = '';
        n.innerHTML = `<div class="flex min-h-24 flex-col items-center justify-center gap-3 text-center text-sm"><span class="flex items-center gap-2"><i data-icon="circle-alert" class="size-4 shrink-0 text-red"></i>${ui.esc(text)}</span>${retry ? ui.button('Retry', { size: 'sm', icon: 'rotate-cw', action: 'md-retry' }) : ''}</div>`;
        ui.icons(n);
    },
};

const viewerBar = (title, tools = '', close = 'viewer-close') => `<div class="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center gap-2 p-3 *:pointer-events-auto">
    <span class="flex h-10 min-w-0 items-center rounded-full bg-surface0 px-4 max-sm:hidden"><span data-tip="${ui.esc(title)}" data-tip-truncate class="truncate text-sm text-text">${ui.esc(title)}</span></span>
    ${tools ? `<span class="ml-auto flex h-10 shrink-0 items-center gap-0.5 rounded-full bg-surface0 p-1">${tools}</span>` : '<span class="ml-auto"></span>'}
    ${ui.iconButton('x', { tip: 'Close', variant: 'secondary', action: close })}
</div>`;

const divider = '<span class="mx-1 h-5 w-px bg-surface1"></span>';

const openViewer = (html, onClose) => {
    ui.layer().insertAdjacentHTML('beforeend', html);
    const el = ui.layer().lastElementChild;
    const entry = {
        el,
        dismissible: true,
        close() {
            if (!el.isConnected) return;
            el.remove();
            ui.modal.drop(entry, onClose);
        },
    };
    ui.modal.push(entry);
    ui.icons(el);
    return entry;
};

const reader = {
    modules: null,
    view: null,
    task: null,
    seq: 0,
    pinch: 1,
    abort: null,
    observer: null,
    currentSrc: '',

    load() {
        reader.modules ||= (async () => {
            const css = ui.load(`${PDFJS}/web/pdf_viewer.css`);
            const lib = await import(`${PDFJS}/build/pdf.min.mjs`);
            lib.GlobalWorkerOptions.workerSrc = `${PDFJS}/build/pdf.worker.min.mjs`;
            const viewer = await import(`${PDFJS}/web/pdf_viewer.mjs`);
            await css;
            return { lib, viewer };
        })().catch((err) => {
            reader.modules = null;
            throw err;
        });
        return reader.modules;
    },

    tools() {
        const tool = (icon, tip, action) => ui.iconButton(icon, { tip, size: 'sm', variant: 'inset', action });
        return `<input name="reader-page" data-reader-page inputmode="numeric" autocomplete="off" aria-label="Page number" class="h-8 w-12 rounded-full bg-surface1 text-center text-sm text-text tabular-nums outline-none transition-shadow focus:ring-2 focus:ring-mauve/40 pointer-coarse:text-[16px]">
            <span data-reader-count class="px-1.5 text-xs whitespace-nowrap tabular-nums text-overlay1">/ 0</span>${divider}
            <span class="flex items-center gap-0.5">${tool('zoom-out', 'Zoom out', 'reader-zoom-out')}${tool('move-horizontal', 'Fit to width', 'reader-fit')}${tool('zoom-in', 'Zoom in', 'reader-zoom-in')}</span>${divider}
            ${tool('external-link', "Open in the browser's viewer", 'reader-open')}`;
    },

    openModal(draft) {
        reader.currentSrc = draft.src;
        const entry = openViewer(`<section class="fixed inset-0 z-50 bg-base">
            <div data-reader-container data-scroll tabindex="-1" class="absolute inset-0 overflow-auto overscroll-contain outline-none"><div class="pdfViewer pt-16 pb-3"></div></div>
            <div data-reader-loading class="pointer-events-none absolute inset-0 grid place-items-center text-overlay1">${ui.spinner('size-6')}</div>
            ${viewerBar(draft.title, reader.tools(), 'viewer-close')}
        </section>`, () => reader.close());
        reader.open(entry.el, draft);
    },

    async open(root, draft) {
        reader.close();
        const seq = reader.seq;
        const container = root.querySelector('[data-reader-container]');
        const loading = root.querySelector('[data-reader-loading]');
        const page = root.querySelector('[data-reader-page]');
        reader.abort = new AbortController();
        const { signal } = reader.abort;
        loading.hidden = false;
        try {
            const { lib, viewer } = await reader.load();
            if (seq !== reader.seq) return;
            const eventBus = new viewer.EventBus();
            const linkService = new viewer.PDFLinkService({ eventBus, externalLinkTarget: viewer.LinkTarget.BLANK, externalLinkRel: 'noopener noreferrer' });
            const pdfViewer = new viewer.PDFViewer({ container, viewer: container.firstElementChild, eventBus, linkService, removePageBorders: true, annotationEditorMode: lib.AnnotationEditorType.DISABLE });
            linkService.setViewer(pdfViewer);
            eventBus.on('pagesinit', () => {
                pdfViewer.currentScaleValue = ui.media.mobile() ? 'page-width' : 'auto';
                container.scrollTop = 0;
                loading.hidden = true;
            });
            eventBus.on('pagechanging', ({ pageNumber }) => { if (document.activeElement !== page) page.value = String(pageNumber); });
            eventBus.on('scalechanging', ({ presetValue }) => reader.renderFit(root, presetValue));
            new lib.TouchManager({
                container,
                isPinchingDisabled: () => !pdfViewer.pdfDocument,
                onPinching: (origin, prev, dist) => {
                    reader.pinch *= dist / prev;
                    const scale = pdfViewer.currentScale;
                    if (Math.round(scale * reader.pinch * 100) === Math.round(scale * 100)) return;
                    pdfViewer.updateScale({ scaleFactor: reader.pinch, origin, drawingDelay: 400 });
                    reader.pinch = 1;
                },
                onPinchEnd: () => { reader.pinch = 1; },
                signal,
            });
            reader.observer = new ResizeObserver(() => {
                const v = reader.view;
                if (v === pdfViewer && v.pdfDocument && ['auto', 'page-width', 'page-fit'].includes(v.currentScaleValue)) {
                    // PDF.js does not refit on resize; assigning the same preset recomputes it for the new width.
                    v.currentScaleValue = v.currentScaleValue;
                }
            });
            reader.observer.observe(container);
            reader.view = pdfViewer;
            reader.task = lib.getDocument({ url: draft.src, wasmUrl: `${PDFJS}/wasm/` });
            const doc = await reader.task.promise;
            if (seq !== reader.seq) return;
            pdfViewer.setDocument(doc);
            linkService.setDocument(doc);
            root.querySelector('[data-reader-count]').textContent = `/ ${doc.numPages}`;
            page.value = '1';
        } catch (err) {
            if (seq !== reader.seq) return;
            loading.innerHTML = ui.empty({ icon: 'file-x', title: `Could not open ${draft.title}`, hint: ui.esc(err.message) });
            ui.icons(loading);
        }

        page.addEventListener('focus', () => page.select(), { signal });
        page.addEventListener('keydown', (e) => { if (e.key === 'Enter') page.blur(); }, { signal });
        page.addEventListener('change', () => {
            const v = reader.view;
            if (!v?.pdfDocument) return;
            const n = Math.round(Number(page.value));
            if (n >= 1 && n <= v.pagesCount) v.currentPageNumber = n;
            page.value = String(v.currentPageNumber);
        }, { signal });
    },

    renderFit(root, preset) {
        const b = root.querySelector('[data-action="reader-fit"]');
        if (!b) return;
        const width = preset === 'page-width';
        b.innerHTML = `<i data-icon="${width ? 'move-vertical' : 'move-horizontal'}" class="size-4"></i>`;
        b.dataset.tip = width ? 'Fit page' : 'Fit to width';
        b.setAttribute('aria-label', b.dataset.tip);
        ui.icons(b);
    },

    close() {
        reader.seq++;
        reader.abort?.abort();
        reader.abort = null;
        reader.observer?.disconnect();
        reader.observer = null;
        reader.view?.setDocument(null);
        reader.view = null;
        reader.task?.destroy();
        reader.task = null;
    },
};

const vp = {
    rates: [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2],
    root: null,
    el: null,
    idleTimer: 0,
    tap: null,
    tapTimer: 0,
    flash: 0,
    flashTimer: 0,
    pointer: 'mouse',
    seeking: false,

    open(draft) {
        const btn = (icon, action, tip, { attrs = '', iconCls = 'size-[18px]' } = {}) => `<button type="button" data-action="${action}" data-tip="${tip}" aria-label="${tip}" ${attrs} class="inline-flex size-10 shrink-0 items-center justify-center rounded-full text-text transition-colors hover:bg-surface0/50 disabled:cursor-not-allowed disabled:opacity-40 aria-pressed:text-mauve ${ui.cls.focus}"><i data-icon="${icon}" class="${iconCls}"></i></button>`;
        const track = 'style="--track: color-mix(in oklab, var(--ctp-text) 22%, transparent)"';
        const fade = 'transition-opacity duration-200 group-[.idle]/player:pointer-events-none group-[.idle]/player:opacity-0';
        const entry = openViewer(`<section data-video-player tabindex="0" class="dark group/player fixed inset-0 z-50 overflow-hidden bg-crust text-text outline-none select-none [&.idle]:cursor-none [&:fullscreen]:bg-black">
            <div class="absolute inset-0 flex items-center justify-center [container-type:size]">
                <div data-video-frame class="relative aspect-[var(--ar)] w-[min(100cqw,calc(100cqh*var(--ar)))] [--ar:1.7778]"><video playsinline preload="metadata" class="size-full bg-black object-contain"></video></div>
            </div>
            <div data-video-loading hidden class="pointer-events-none absolute inset-0 grid place-items-center">${ui.spinner('size-8')}</div>
            <div data-video-flash class="pointer-events-none absolute top-1/2 -translate-y-1/2 rounded-full bg-crust/70 px-4 py-2 text-sm font-semibold tabular-nums opacity-0 backdrop-blur-sm transition-opacity duration-200"></div>
            <div data-controls class="absolute inset-x-0 top-0 flex items-center gap-3 bg-linear-to-b from-crust/85 to-transparent px-4 pt-3 pb-12 sm:px-5 ${fade}">
                <h2 data-video-title class="min-w-0 flex-1 truncate font-display text-[16px] font-medium">${ui.esc(draft.title)}</h2>
                <a href="/download/${ui.esc(draft.id)}" download class="inline-flex size-10 shrink-0 items-center justify-center rounded-full text-text transition-colors hover:bg-surface0/50 ${ui.cls.focus}" aria-label="Download" data-tip="Download"><i data-icon="download" class="size-[18px]"></i></a>
                ${ui.iconButton('x', { tip: 'Close', variant: 'secondary', action: 'viewer-close' })}
            </div>
            <div data-controls class="absolute inset-x-0 bottom-0 flex flex-col gap-1.5 bg-linear-to-t from-crust/90 via-crust/50 to-transparent px-3 pt-16 pb-4 sm:px-5 ${fade}">
                <div class="flex items-center gap-3 px-2">
                    <span data-video="time" class="min-w-10 text-right text-xs tabular-nums text-subtext1">0:00</span>
                    ${ui.seek({ attrs: `data-video="seek" ${track}` })}
                    <span data-video="duration" class="min-w-10 text-xs tabular-nums text-subtext1">0:00</span>
                </div>
                <div class="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
                    <div class="flex min-w-0 items-center gap-1">${btn('volume-2', 'vp-mute', 'Mute')}<span class="flex w-20 items-center max-md:hidden">${ui.seek({ label: 'Volume', attrs: 'data-video="volume" style="--fill: var(--ctp-text); --track: color-mix(in oklab, var(--ctp-text) 22%, transparent)"' })}</span></div>
                    <div class="flex items-center gap-2">
                        <button type="button" data-action="vp-toggle" aria-label="Play" class="inline-flex size-12 items-center justify-center rounded-full bg-mauve text-crust transition-colors hover:bg-mauve/85 ${ui.cls.focus}">${playIcons('video', 'size-5')}</button>
                    </div>
                    <div class="flex items-center justify-end gap-1">
                        <button type="button" data-action="vp-speed" data-tip="Playback speed" aria-haspopup="menu" class="inline-flex h-10 min-w-10 items-center justify-center rounded-full px-2 text-sm font-semibold tabular-nums text-text transition-colors hover:bg-surface0/50 ${ui.cls.focus}">1x</button>
                        ${btn('maximize', 'vp-fullscreen', 'Full screen')}
                    </div>
                </div>
            </div>
        </section>`, () => vp.detach());
        vp.mount(entry.el, draft);
    },

    mount(root, item) {
        vp.root = root;
        vp.el = root.querySelector('video');
        const v = vp.el;
        const q = (sel) => root.querySelector(sel);

        v.src = item.src || '';

        v.addEventListener('play', () => { vp.renderState(); vp.wake(); });
        v.addEventListener('pause', () => { vp.renderState(); vp.wake(); });
        ['timeupdate', 'durationchange', 'loadedmetadata'].forEach((t) => v.addEventListener(t, vp.renderProgress));
        v.addEventListener('loadedmetadata', () => {
            if (v.videoWidth && v.videoHeight) q('[data-video-frame]').style.setProperty('--ar', v.videoWidth / v.videoHeight);
        });
        v.addEventListener('waiting', () => { q('[data-video-loading]').hidden = false; });
        ['playing', 'canplay', 'pause', 'emptied', 'error'].forEach((t) => v.addEventListener(t, () => { q('[data-video-loading]').hidden = true; }));
        v.addEventListener('volumechange', vp.renderVolume);
        v.addEventListener('ratechange', () => { q('[data-action="vp-speed"]').textContent = `${v.playbackRate}x`; });

        const seek = q('[data-video="seek"]');
        seek.addEventListener('input', () => {
            vp.seeking = true;
            ui.setSeek(seek, Number(seek.value), Number(seek.max));
            q('[data-video="time"]').textContent = ui.clock(seek.value);
        });
        seek.addEventListener('change', () => {
            vp.seeking = false;
            v.currentTime = Number(seek.value);
            vp.wake();
        });
        q('[data-video="volume"]').addEventListener('input', (e) => {
            v.muted = false;
            v.volume = Number(e.target.value);
        });

        root.addEventListener('pointerdown', (e) => {
            vp.pointer = e.pointerType;
            if (e.target.closest('[data-controls]')) vp.wake();
        });
        root.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') vp.wake(); });
        root.addEventListener('click', (e) => {
            if (e.target.closest('button, input, a')) return;
            root.focus({ preventScroll: true });
            if (vp.pointer === 'mouse') vp.toggle();
            else vp.tapAt((e.clientX - root.getBoundingClientRect().left) / root.offsetWidth);
        });
        root.addEventListener('dblclick', (e) => {
            if (vp.pointer === 'mouse' && !e.target.closest('button, input, a')) vp.fullscreen();
        });
        root.addEventListener('keydown', vp.key);
        root.addEventListener('fullscreenchange', () => {
            ui.popover.close();
            ui.tooltip.hide();
            const full = document.fullscreenElement === root;
            const b = q('[data-action="vp-fullscreen"]');
            b.innerHTML = `<i data-icon="${full ? 'minimize' : 'maximize'}" class="size-[18px]"></i>`;
            b.dataset.tip = full ? 'Exit full screen' : 'Full screen';
            ui.icons(b);
        });
        vp.renderState();
        vp.renderProgress();
        vp.renderVolume();
        root.focus({ preventScroll: true });
    },

    detach() {
        if (document.fullscreenElement && document.fullscreenElement === vp.root) document.exitFullscreen();
        vp.el?.pause();
        clearTimeout(vp.idleTimer);
        clearTimeout(vp.tapTimer);
        vp.root = null;
        vp.el = null;
    },

    toggle() {
        if (!vp.el) return;
        if (vp.el.paused) vp.el.play().catch(() => {});
        else vp.el.pause();
    },

    skip(delta) {
        const v = vp.el;
        if (!v) return;
        v.currentTime = Math.max(0, Math.min(v.currentTime + delta, Number.isFinite(v.duration) ? v.duration : v.currentTime + delta));
        const flash = vp.root.querySelector('[data-video-flash]');
        const showing = !flash.classList.contains('opacity-0');
        vp.flash = showing && Math.sign(vp.flash) === Math.sign(delta) ? vp.flash + delta : delta;
        flash.textContent = `${vp.flash > 0 ? '+' : '-'}${Math.abs(vp.flash)}s`;
        flash.classList.toggle('left-[12%]', delta < 0);
        flash.classList.toggle('right-[12%]', delta > 0);
        flash.classList.remove('opacity-0');
        clearTimeout(vp.flashTimer);
        vp.flashTimer = setTimeout(() => flash.classList.add('opacity-0'), 700);
    },

    fullscreen() {
        if (document.fullscreenElement) document.exitFullscreen();
        else if (vp.root.requestFullscreen) vp.root.requestFullscreen().catch(() => ui.toast('Full screen was refused by the browser', { kind: 'error' }));
        else vp.el.webkitEnterFullscreen?.();
    },

    wake() {
        if (!vp.root) return;
        vp.root.classList.remove('idle');
        clearTimeout(vp.idleTimer);
        vp.idleTimer = setTimeout(() => {
            const hovered = matchMedia('(hover: hover)').matches && vp.root?.querySelector('[data-controls]:hover');
            if (!vp.root || vp.el.paused || vp.seeking || ui.popover.current || hovered) return;
            vp.root.classList.add('idle');
            ui.cursor.show(false);
        }, 3000);
    },

    tapAt(at) {
        const side = at < 0.3 ? -1 : at > 0.7 ? 1 : 0;
        const now = performance.now();
        const last = vp.tap;
        vp.tap = { side, at: now };
        clearTimeout(vp.tapTimer);
        if (side && last && last.side === side && now - last.at < 300) {
            vp.skip(side * 10);
            return;
        }
        const flip = () => {
            if (vp.root.classList.contains('idle')) vp.wake();
            else vp.root.classList.add('idle');
        };
        if (side) vp.tapTimer = setTimeout(flip, 300);
        else flip();
    },

    key(e) {
        if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input:not([type="range"])')) return;
        const actions = {
            ' ': vp.toggle,
            k: vp.toggle,
            ArrowLeft: () => vp.skip(e.shiftKey ? -30 : -10),
            ArrowRight: () => vp.skip(e.shiftKey ? 30 : 10),
            f: vp.fullscreen,
            m: () => { vp.el.muted = !vp.el.muted; },
        };
        const action = actions[e.key.length === 1 ? e.key.toLowerCase() : e.key];
        if (!action) return;
        e.preventDefault();
        action();
        vp.wake();
    },

    renderState() {
        if (!vp.el) return;
        const playing = !vp.el.paused;
        showWhen('video', playing);
        vp.root.querySelector('[data-action="vp-toggle"]').setAttribute('aria-label', playing ? 'Pause' : 'Play');
    },

    renderProgress() {
        if (!vp.el || vp.seeking) return;
        const v = vp.el;
        const d = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
        const c = Math.min(v.currentTime || 0, d);
        ui.setSeek(vp.root.querySelector('[data-video="seek"]'), c, d);
        vp.root.querySelector('[data-video="time"]').textContent = ui.clock(c);
        vp.root.querySelector('[data-video="duration"]').textContent = ui.clock(d);
    },

    renderVolume() {
        if (!vp.el) return;
        const v = vp.el;
        ui.setSeek(vp.root.querySelector('[data-video="volume"]'), v.muted ? 0 : v.volume, 1);
        const b = vp.root.querySelector('[data-action="vp-mute"]');
        b.innerHTML = `<i data-icon="${v.muted || v.volume === 0 ? 'volume-x' : 'volume-2'}" class="size-[18px]"></i>`;
        b.dataset.tip = v.muted ? 'Unmute' : 'Mute';
        ui.icons(b);
    },
};

const openImageGallery = (images, startIdx) => {
    let idx = startIdx;
    const renderImg = () => {
        const cur = images[idx];
        const tools = `${ui.iconButton('link-2', { tip: 'Copy direct URL', size: 'sm', variant: 'inset', attrs: `data-action="copy-url" data-url="${ui.esc(`${location.origin}/download/${cur.id}`)}"` })}<a href="/download/${ui.esc(cur.id)}" download aria-label="Download" data-tip="Download" class="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-overlay1 transition-colors hover:bg-surface1 hover:text-text ${ui.cls.focus}"><i data-icon="download" class="size-4"></i></a>`;
        const nav = images.length > 1 ? `
            <span class="absolute top-1/2 left-3 z-10 -translate-y-1/2">${ui.iconButton('chevron-left', { tip: 'Previous image', variant: 'secondary', attrs: 'data-img-nav="-1"', disabled: idx === 0 })}</span>
            <span class="absolute top-1/2 right-3 z-10 -translate-y-1/2">${ui.iconButton('chevron-right', { tip: 'Next image', variant: 'secondary', attrs: 'data-img-nav="1"', disabled: idx === images.length - 1 })}</span>` : '';
        return `<img src="${ui.esc(cur.src)}" alt="${ui.esc(cur.title)}" class="max-h-full max-w-full object-contain">${viewerBar(cur.title, tools, 'viewer-close')}${nav}`;
    };
    const onKey = (e) => {
        if (e.key === 'ArrowLeft' && idx > 0) { idx--; update(); }
        else if (e.key === 'ArrowRight' && idx < images.length - 1) { idx++; update(); }
    };
    const entry = openViewer(`<section class="dark fixed inset-0 z-50 flex items-center justify-center bg-crust">${renderImg()}</section>`, () => document.removeEventListener('keydown', onKey));
    const update = () => {
        entry.el.innerHTML = renderImg();
        ui.icons(entry.el);
        ui.cursor.resolveAt();
    };
    entry.el.addEventListener('click', (e) => {
        const nav = e.target.closest('[data-img-nav]');
        if (!nav) return;
        idx = Math.max(0, Math.min(images.length - 1, idx + Number(nav.dataset.imgNav)));
        update();
    });
    document.addEventListener('keydown', onKey);
};

const state = {
    me: null,
    loginErr: '',
    tokens: [],
    authLog: [],
    adminUsers: [],
    adminTokens: [],

    drafts: [],
    draftsStatus: 'loading',
    draftsError: '',
    draftFilter: 'all',
    draftSort: localStorage.getItem(SORT_KEY) || 'newest',
    draftQuery: '',
    showExpired: false,
    selecting: false,
    selected: new Set(),
    composerColor: 'neutral',
    composerExpiry: null,
    composerISO: null,

    tasks: [],
    tasksOpen: false,

    links: [],
    linksStatus: 'loading',
    linksError: '',
    resPath: '',
    resOpen: new Set(),
    resQuery: '',
    resHealth: 'all',

    settings: { defaultExpiry: 'never' },
};

const pickExpiryDate = (iso) => new Promise((resolve) => {
    const at = iso ? new Date(iso) : new Date(Date.now() + 86400e3);
    let answered = false;
    const m = ui.modal.open({
        title: 'Expire on',
        icon: 'calendar',
        size: 'sm',
        body: `<div class="grid grid-cols-[1fr_9rem] gap-2 pt-1">
            ${ui.datePicker({ name: 'pick-date', value: ui.ymd(at), placeholder: 'Date' })}
            ${ui.timePicker({ name: 'pick-time', value: iso ? at.toTimeString().slice(0, 5) : '09:00', hour12: true, placeholder: 'Time' })}
        </div>`,
        footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button('Set date', { variant: 'primary', attrs: 'data-pick' })}`,
        onClose: () => { if (!answered) resolve(null); },
    });
    m.el.addEventListener('click', (e) => {
        if (e.target.closest('[data-close]')) return m.close();
        if (!e.target.closest('[data-pick]')) return;
        const date = m.el.querySelector('[data-name="pick-date"]').dataset.value;
        const time = m.el.querySelector('[data-name="pick-time"]').dataset.value;
        answered = true;
        m.close();
        resolve(computeExpiryISO('custom', date, time));
    });
});

const shortDate = (iso) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const pageHead = (title, bar = '') => `<h1 class="mb-3 font-display text-2xl text-text ${pages[app.current].nav ? 'sm:hidden' : ''}">${title}</h1>${bar ? `<div data-bar class="mb-5 flex flex-wrap items-center gap-3">${bar}</div>` : ''}`;

const expiryControlHtml = (prefix, { preset = 'never', customDate = '', customTime = '' } = {}) => {
    const defDate = customDate || ui.ymd(new Date(Date.now() + 86400e3));
    const defTime = customTime || '09:00';
    return `<div data-expiry-group="${prefix}" class="flex flex-col gap-2">
        ${ui.segmented({ name: `${prefix}-expiry`, value: preset, options: EXPIRY_PRESETS })}
        <div data-custom-expiry ${preset === 'custom' ? '' : 'hidden'} class="grid grid-cols-[1fr_9rem] gap-2">
            ${ui.datePicker({ name: `${prefix}-date`, value: defDate, placeholder: 'Expiry date' })}
            ${ui.timePicker({ name: `${prefix}-time`, value: defTime, hour12: true, placeholder: 'Time' })}
        </div>
        <p data-expiry-hint class="px-1 text-xs text-overlay1">${ui.esc(describeExpiry(preset, defDate, defTime))}</p>
    </div>`;
};

const bindExpiryControl = (root, prefix) => {
    const box = root.querySelector(`[data-expiry-group="${prefix}"]`);
    const read = () => {
        const preset = box.querySelector(`[data-name="${prefix}-expiry"]`).dataset.value;
        const date = box.querySelector(`[data-name="${prefix}-date"]`).dataset.value;
        const time = box.querySelector(`[data-name="${prefix}-time"]`).dataset.value;
        return { preset, date, time, iso: computeExpiryISO(preset, date, time) };
    };
    const sync = () => {
        const { preset, date, time } = read();
        box.querySelector('[data-custom-expiry]').hidden = preset !== 'custom';
        box.querySelector('[data-expiry-hint]').textContent = describeExpiry(preset, date, time);
    };
    box.addEventListener('ui-change', sync);
    sync();
    return read;
};

const fileMetaIcon = (d) => {
    const map = {
        image: ['image', 'blue'],
        video: ['film', 'mauve'],
        pdf: ['file-text', 'red'],
        archive: ['file-archive', 'peach'],
        code: ['file-code', 'green'],
        csv: ['sheet', 'teal'],
    };
    return map[d.mediaKind] || ['file', 'neutral'];
};

const renderSnippetSource = (sourceEl, content) => {
    const code = sourceEl?.querySelector('code');
    if (!code) return;
    if (typeof hljs !== 'undefined') {
        try {
            code.innerHTML = hljs.highlight(content || '', { language: 'markdown' }).value;
            return;
        } catch {}
    }
    code.textContent = content || '';
};

const submitFormModal = async (m, fn) => {
    const panel = m.el.querySelector('[data-modal-body]');
    const go = m.el.querySelector('[type="submit"]');
    panel.querySelector('[data-form-error]')?.remove();
    if (go) go.disabled = true;
    ui.cursor.busy(true);
    try {
        await fn();
    } catch (err) {
        const input = err.field && m.el.querySelector(`[data-name="${CSS.escape(err.field)}"]`);
        if (input) {
            ui.invalid(input, err.message);
            input.focus();
        } else {
            panel.insertAdjacentHTML('afterbegin', `<div data-form-error class="pb-4">${ui.banner({ tone: 'red', icon: 'circle-alert', body: ui.esc(err.message) })}</div>`);
            ui.icons(panel.firstElementChild);
            ui.caret.request();
        }
    } finally {
        if (go) go.disabled = false;
        ui.cursor.busy(false);
    }
};

const openDraftPreview = (draft) => {
    if (draft.kind === 'file') {
        if (draft.mediaKind === 'image') {
            const imgs = state.drafts.filter((d) => d.kind === 'file' && d.mediaKind === 'image' && (d.id === draft.id || state.showExpired || !isExpired(d)));
            return openImageGallery(imgs, Math.max(0, imgs.findIndex((i) => i.id === draft.id)));
        }
        if (draft.mediaKind === 'video') return vp.open(draft);
        if (draft.mediaKind === 'pdf') return reader.openModal(draft);
        if (draft.mediaKind === 'code' || draft.mediaKind === 'csv') {
            const exp = fmtExpiry(draft.expiresAt);
            const abort = new AbortController();
            let loadedText = '';
            const m = ui.modal.open({
                title: draft.title,
                subtitle: `${fmtSize(draft.size)} · ${fmtAge(draft.createdAt)}`,
                icon: fileMetaIcon(draft)[0],
                tone: fileMetaIcon(draft)[1],
                size: 'lg',
                body: `${exp ? `<div class="mb-3 flex justify-end">${ui.chip(exp.label, { icon: 'clock', tone: exp.tone, tip: exp.tip })}</div>` : ''}
                    <div data-file-body class="group relative">
                        <div data-file-loading class="flex min-h-40 items-center justify-center rounded-2xl bg-base text-overlay1">${ui.spinner('size-5')}</div>
                        <pre data-file-pre data-scroll data-scroll-cue hidden class="${ui.cls.well} overflow-auto p-4 font-mono text-xs leading-relaxed text-text"></pre>
                        <span data-file-copy hidden class="absolute top-2 right-2 ${ui.cls.reveal}">${ui.iconButton('copy', { tip: 'Copy', size: 'sm', variant: 'secondary', attrs: 'data-copy-file' })}</span>
                    </div>`,
                footer: `${ui.button('Copy link', { icon: 'link-2', variant: 'ghost', action: 'copy-url', attrs: `data-url="${ui.esc(`${location.origin}/download/${draft.id}`)}"` })}<a href="/download/${ui.esc(draft.id)}" download class="inline-flex h-10 items-center justify-center gap-2 rounded-full bg-mauve px-4 text-sm font-medium text-crust transition-colors hover:bg-mauve/85 in-[.light]:bg-mauve/75 ${ui.cls.focus}"><i data-icon="download" class="size-4"></i><span>Download</span></a>`,
                onClose: () => abort.abort(),
            });
            m.el.addEventListener('click', (e) => {
                const copyBtn = e.target.closest('[data-copy-file]');
                if (copyBtn) ui.copy(loadedText, copyBtn);
            });
            fetch(`/download/${encodeURIComponent(draft.id)}`, { signal: abort.signal })
                .then(async (res) => {
                    if (res.status === 401) {
                        app.signedOut();
                        throw Object.assign(new Error('signed out'), { signedOut: true });
                    }
                    if (!res.ok) throw new Error(`Failed to load file (${res.status})`);
                    return res.text();
                })
                .then((text) => {
                    if (!m.el.isConnected) return;
                    loadedText = text;
                    m.el.querySelector('[data-file-loading]').hidden = true;
                    const pre = m.el.querySelector('[data-file-pre]');
                    pre.textContent = text;
                    pre.hidden = false;
                    m.el.querySelector('[data-file-copy]').hidden = false;
                })
                .catch((err) => {
                    if (err.name === 'AbortError' || !m.el.isConnected) return;
                    const box = m.el.querySelector('[data-file-body]');
                    box.innerHTML = ui.empty({ icon: 'file-x', title: 'Could not preview file', hint: ui.esc(err.message), fill: false });
                    ui.icons(box);
                });
            return;
        }
        window.location.href = `/download/${encodeURIComponent(draft.id)}`;
        return;
    }

    const exp = fmtExpiry(draft.expiresAt);
    let viewMode = 'rendered';
    const m = ui.modal.open({
        title: draft.title,
        subtitle: `${fmtSize(draft.size)} · ${fmtAge(draft.createdAt)}`,
        icon: 'file-text',
        tone: draft.color && draft.color !== 'neutral' ? draft.color : 'mauve',
        size: 'lg',
        body: `<div class="mb-3 flex flex-wrap items-center justify-between gap-2">
            ${ui.segmented({ name: 'snippet-view-mode', value: 'rendered', options: [{ value: 'rendered', label: 'Rendered', icon: 'eye' }, { value: 'source', label: 'Source', icon: 'code' }] })}
            ${exp ? ui.chip(exp.label, { icon: 'clock', tone: exp.tone, tip: exp.tip }) : ''}
        </div>
        <article data-snippet-rendered class="markdown-body"></article>
        <pre data-snippet-source data-scroll data-scroll-cue hidden class="${ui.cls.well} overflow-auto p-5 font-mono text-xs leading-relaxed text-text"><code class="hljs"></code></pre>`,
        footer: `${canWrite() ? ui.button('Delete', { icon: 'trash-2', variant: 'danger', attrs: 'data-modal-delete' }) : ''}${ui.button('Copy', { icon: 'copy', variant: 'secondary', attrs: 'data-modal-copy' })}${canWrite() ? ui.button('Edit', { icon: 'pencil', variant: 'primary', attrs: 'data-modal-edit' }) : ''}`,
    });

    const renderedEl = m.el.querySelector('[data-snippet-rendered]');
    const sourceEl = m.el.querySelector('[data-snippet-source]');
    md.render(renderedEl, draft.content, { draftId: draft.id, mermaidOn: true }).then(() => {
        if (m.el.isConnected) renderSnippetSource(sourceEl, draft.content);
    });

    m.el.addEventListener('ui-change', (e) => {
        if (e.detail.name !== 'snippet-view-mode') return;
        viewMode = e.detail.value;
        renderedEl.hidden = viewMode !== 'rendered';
        sourceEl.hidden = viewMode !== 'source';
    });
    m.el.addEventListener('click', async (e) => {
        const copyBtn = e.target.closest('[data-modal-copy]');
        if (copyBtn) {
            await ui.copy(draft.content, copyBtn);
        } else if (e.target.closest('[data-modal-edit]')) {
            m.close();
            openSnippetModal(draft);
        } else if (e.target.closest('[data-modal-delete]')) {
            m.close();
            await deleteDraft(draft);
        }
    });
};

const openSnippetModal = (draft) => {
    const presetInit = draft.expiresAt ? 'custom' : 'never';
    const customDate = draft.expiresAt ? ui.ymd(new Date(draft.expiresAt)) : '';
    const customTime = draft.expiresAt ? new Date(draft.expiresAt).toTimeString().slice(0, 5) : '';

    const m = ui.modal.open({
        title: 'Edit snippet',
        icon: 'pencil',
        tone: draft.color && draft.color !== 'neutral' ? draft.color : 'mauve',
        size: 'md',
        body: `<form id="snippet-form" novalidate class="flex flex-col gap-4 pt-1">
            ${ui.field('Title', ui.input({ name: 'draft-title', value: draft.title || '', placeholder: 'Optional (defaults to timestamp)', attrs: 'autofocus' }))}
            ${ui.field('Card color', ui.swatches({ name: 'draft-color', value: draft.color || 'neutral', colors: DRAFT_COLORS }), { group: true })}
            ${ui.field('Content', ui.textarea({ name: 'draft-content', value: draft.content || '', rows: 7, mono: true, placeholder: 'Write Markdown, code, or - [ ] checklists...' }))}
            ${ui.field('Expiration', expiryControlHtml('draft', { preset: presetInit, customDate, customTime }), { group: true })}
        </form>`,
        footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button('Save changes', { icon: 'check', variant: 'primary', type: 'submit', attrs: 'form="snippet-form"' })}`,
    });

    const readExpiry = bindExpiryControl(m.el, 'draft');
    const form = m.el.querySelector('#snippet-form');
    m.el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) m.close(); });
    form.addEventListener('input', (e) => {
        if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target);
    });
    form.addEventListener('ui-change', (e) => {
        if (e.detail.name === 'draft-date' || e.detail.name === 'draft-expiry') {
            const dateBtn = form.querySelector('[data-name="draft-date"]');
            if (dateBtn?.getAttribute('aria-invalid') === 'true') ui.invalid(dateBtn);
        }
    });
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const contentEl = form.querySelector('[data-name="draft-content"]');
        const content = contentEl.value.trim();
        if (!content) {
            ui.invalid(contentEl, 'Write some content for this snippet');
            return contentEl.focus();
        }
        const exp = readExpiry();
        if (exp.preset === 'custom' && !exp.iso) {
            const dateBtn = form.querySelector('[data-name="draft-date"]');
            ui.invalid(dateBtn, 'Choose an expiration date');
            return dateBtn?.focus();
        }
        const title = form.querySelector('[data-name="draft-title"]').value.trim();
        const color = form.querySelector('[data-name="draft-color"]').dataset.value;
        await submitFormModal(m, async () => {
            await api(`/api/drafts/${encodeURIComponent(draft.id)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ title: title || draft.title, content, color, expiresAt: exp.iso }),
            });
            m.close();
            ui.toast('Snippet updated', { kind: 'success' });
            await pages.dashboard.load();
        });
    });
};

const openRenameModal = (draft) => {
    const m = ui.modal.open({
        title: 'Rename item',
        icon: 'pencil',
        size: 'sm',
        body: `<form id="rename-form" novalidate class="flex flex-col gap-3 pt-1">
            ${ui.field('New name', ui.input({ name: 'draft-title', value: draft.title, attrs: 'autofocus' }))}
        </form>`,
        footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button('Rename', { variant: 'primary', type: 'submit', attrs: 'form="rename-form"' })}`,
    });
    const input = m.el.querySelector('[data-name="draft-title"]');
    requestAnimationFrame(() => input.select());
    m.el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) m.close(); });
    m.el.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target); });
    m.el.querySelector('form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const title = input.value.trim();
        if (!title) {
            ui.invalid(input, 'Enter a name');
            return input.focus();
        }
        await submitFormModal(m, async () => {
            await api(`/api/drafts/${encodeURIComponent(draft.id)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ title }),
            });
            m.close();
            ui.toast('Renamed', { kind: 'success' });
            await pages.dashboard.load();
        });
    });
};

const openExpiryModal = (draft) => {
    const presetInit = draft.expiresAt ? 'custom' : 'never';
    const customDate = draft.expiresAt ? ui.ymd(new Date(draft.expiresAt)) : '';
    const customTime = draft.expiresAt ? new Date(draft.expiresAt).toTimeString().slice(0, 5) : '';
    const m = ui.modal.open({
        title: 'Set expiration',
        subtitle: ui.esc(draft.title),
        icon: 'clock',
        size: 'md',
        body: `<form id="expiry-form" novalidate class="pt-1">${ui.field('Auto-delete after', expiryControlHtml('edit-exp', { preset: presetInit, customDate, customTime }), { group: true })}</form>`,
        footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button('Update expiry', { variant: 'primary', type: 'submit', attrs: 'form="expiry-form"' })}`,
    });
    const read = bindExpiryControl(m.el, 'edit-exp');
    const form = m.el.querySelector('form');
    m.el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) m.close(); });
    form.addEventListener('ui-change', (e) => {
        if (e.detail.name === 'edit-exp-date' || e.detail.name === 'edit-exp-expiry') {
            const dateBtn = form.querySelector('[data-name="edit-exp-date"]');
            if (dateBtn?.getAttribute('aria-invalid') === 'true') ui.invalid(dateBtn);
        }
    });
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const exp = read();
        if (exp.preset === 'custom' && !exp.iso) {
            const dateBtn = form.querySelector('[data-name="edit-exp-date"]');
            ui.invalid(dateBtn, 'Choose an expiration date');
            return dateBtn?.focus();
        }
        await submitFormModal(m, async () => {
            await api(`/api/drafts/${encodeURIComponent(draft.id)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ expiresAt: exp.iso }),
            });
            m.close();
            ui.toast('Expiration updated', { kind: 'success' });
            await pages.dashboard.load();
        });
    });
};

const deleteDraft = async (draft) => {
    const ok = await ui.confirm({
        title: 'Delete item?',
        message: `<span class="font-mono text-text">${ui.esc(draft.title)}</span> will be permanently removed.`,
        confirmLabel: 'Delete',
        danger: true,
        icon: 'trash-2',
    });
    if (!ok) return;
    try {
        await api(`/api/drafts/${encodeURIComponent(draft.id)}`, { method: 'DELETE' });
        state.selected.delete(draft.id);
        ui.toast('Deleted', { icon: 'trash-2' });
        await pages.dashboard.load();
    } catch (err) {
        ui.toast(err.message, { kind: 'error' });
    }
};

const allResourcePaths = () => [...new Set(state.links.flatMap((l) => (l.path || []).map((_, i) => l.path.slice(0, i + 1).join('/'))))].sort((a, b) => a.localeCompare(b));

const openResourceModal = (link = null) => {
    const editing = Boolean(link);
    const existingPaths = allResourcePaths();
    const initialPath = editing ? (link.path?.join('/') || '') : '';
    let ac = null;
    const closeAc = () => {
        if (!ac) return;
        ac.abort.abort();
        ac.ro.disconnect();
        ac.el.remove();
        ac = null;
    };

    const m = ui.modal.open({
        title: editing ? 'Edit resource' : 'Add resource',
        icon: editing ? 'pencil' : 'plus',
        size: 'md',
        body: `<form id="res-form" novalidate class="grid gap-4 pt-1 sm:grid-cols-2">
            <div class="sm:col-span-2">${ui.field('URL', ui.input({ name: 'res-url', type: 'url', icon: 'globe', mono: true, value: link?.url || '', placeholder: 'https://example.com', attrs: 'autofocus' }))}</div>
            ${ui.field('Name', ui.input({ name: 'res-name', value: link?.name || '', placeholder: 'Optional - defaults to URL' }))}
            ${ui.field('Path', ui.input({ name: 'res-path', icon: 'folder', mono: true, value: initialPath, placeholder: 'e.g. Dev/Go', attrs: 'role="combobox" aria-autocomplete="list" aria-expanded="false"' }))}
            <div class="sm:col-span-2">${ui.field('Description', ui.textarea({ name: 'res-desc', value: link?.description || '', rows: 3, placeholder: 'Short notes about this resource' }))}</div>
        </form>`,
        footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button(editing ? 'Save resource' : 'Add resource', { icon: editing ? 'check' : 'plus', variant: 'primary', type: 'submit', attrs: 'form="res-form"' })}`,
        onClose: closeAc,
    });

    const form = m.el.querySelector('#res-form');
    const pathInput = form.querySelector('[data-name="res-path"]');

    const pathMatches = (query) => {
        const q = query.trim();
        if (!q) return existingPaths.slice(0, 8);
        return existingPaths
            .map((p) => ({ p, s: ui.fuzzy(q, p) }))
            .filter((x) => x.s >= 0)
            .sort((a, b) => b.s - a.s || a.p.localeCompare(b.p))
            .slice(0, 8)
            .map((x) => x.p);
    };

    const showAc = (force = false) => {
        const items = pathMatches(pathInput.value);
        if (!items.length || (!force && items.length === 1 && items[0].toLowerCase() === pathInput.value.trim().toLowerCase())) {
            pathInput.setAttribute('aria-expanded', 'false');
            closeAc();
            return;
        }
        if (!ac) {
            const el = document.createElement('div');
            el.dataset.pathAc = '';
            el.className = 'fixed z-[75] rounded-2xl bg-mantle p-1.5 ring-1 ring-surface1 [animation:pop-in_.12s_ease-out]';
            const list = document.createElement('ul');
            list.setAttribute('role', 'listbox');
            list.dataset.scroll = '';
            list.className = 'max-h-56 overflow-y-auto';
            el.appendChild(list);
            ui.layer().appendChild(el);
            const place = () => {
                const r = pathInput.getBoundingClientRect();
                el.style.width = `${Math.min(r.width, innerWidth - 16)}px`;
                el.style.left = `${Math.max(8, Math.min(r.left, innerWidth - el.offsetWidth - 8))}px`;
                const below = r.bottom + 6;
                el.style.top = below + el.offsetHeight > innerHeight - 8 && r.top - el.offsetHeight - 6 > 8 ? `${r.top - el.offsetHeight - 6}px` : `${below}px`;
            };
            const abort = new AbortController();
            const ro = new ResizeObserver(place);
            ro.observe(el);
            document.addEventListener('pointerdown', (e) => {
                if (!el.contains(e.target) && !pathInput.contains(e.target)) {
                    pathInput.setAttribute('aria-expanded', 'false');
                    closeAc();
                }
            }, { signal: abort.signal });
            window.addEventListener('resize', place, { signal: abort.signal });
            list.addEventListener('pointerdown', (e) => {
                const li = e.target.closest('[data-ac-value]');
                if (!li) return;
                e.preventDefault();
                pathInput.value = li.dataset.acValue;
                pathInput.setAttribute('aria-expanded', 'false');
                closeAc();
                pathInput.focus();
            });
            list.addEventListener('mousemove', (e) => {
                const li = e.target.closest('[data-ac-idx]');
                if (!li || !ac) return;
                const next = Number(li.dataset.acIdx);
                if (next !== ac.active) {
                    ac.active = next;
                    drawAc();
                }
            });
            ac = { el, list, abort, ro, place, items, active: 0 };
        } else {
            ac.items = items;
            ac.active = Math.min(ac.active, items.length - 1);
        }
        pathInput.setAttribute('aria-expanded', 'true');
        drawAc();
    };

    const drawAc = () => {
        if (!ac) return;
        ac.list.innerHTML = ac.items.map((p, i) => `<li role="option" aria-selected="${i === ac.active}" data-ac-idx="${i}" data-ac-value="${ui.esc(p)}" class="flex cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 font-mono text-xs transition-colors ${i === ac.active ? 'bg-surface0 text-text' : 'text-subtext0'}"><i data-icon="folder" class="size-3.5 shrink-0 ${i === ac.active ? 'text-mauve' : 'text-overlay1'}"></i><span class="truncate">${ui.esc(p)}</span></li>`).join('');
        ui.icons(ac.list);
        ac.place();
    };

    pathInput.addEventListener('input', () => showAc(false));
    pathInput.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!ac) return showAc(true);
            ac.active = Math.min(ac.items.length - 1, ac.active + 1);
            drawAc();
        } else if (e.key === 'ArrowUp' && ac) {
            e.preventDefault();
            ac.active = Math.max(0, ac.active - 1);
            drawAc();
        } else if (e.key === 'Enter' && ac && ac.items[ac.active]) {
            e.preventDefault();
            pathInput.value = ac.items[ac.active];
            pathInput.setAttribute('aria-expanded', 'false');
            closeAc();
        } else if (e.key === 'Escape' && ac) {
            e.preventDefault();
            e.stopPropagation();
            pathInput.setAttribute('aria-expanded', 'false');
            closeAc();
        }
    });
    pathInput.addEventListener('blur', () => {
        pathInput.setAttribute('aria-expanded', 'false');
        closeAc();
    });

    m.el.addEventListener('click', (e) => {
        if (e.target.closest('[data-close]')) m.close();
    });
    form.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target); });
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const urlEl = form.querySelector('[data-name="res-url"]');
        const rawUrl = urlEl.value.trim();
        if (!/^https?:\/\/.+/i.test(rawUrl)) {
            ui.invalid(urlEl, 'Enter a valid http:// or https:// URL');
            return urlEl.focus();
        }
        const name = form.querySelector('[data-name="res-name"]').value.trim() || rawUrl;
        const path = pathInput.value.split('/').map((s) => s.trim()).filter(Boolean);
        const description = form.querySelector('[data-name="res-desc"]').value.trim();
        const payload = { url: rawUrl, name, description, path: path.length ? path : ['Uncategorized'] };
        await submitFormModal(m, async () => {
            await api(editing ? `/api/links/${encodeURIComponent(link.id)}` : '/api/links', {
                method: editing ? 'PUT' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            m.close();
            ui.toast(editing ? 'Resource updated' : 'Resource added', { kind: 'success' });
            await pages.resources.load();
        });
    });
};

const cardWeight = (d) => {
    if (d.kind === 'snippet') {
        const lines = String(d.content || '').split('\n').length;
        return 1.8 + Math.min(2.4, lines * 0.24);
    }
    if (d.mediaKind === 'image' || d.mediaKind === 'video') return 2.8;
    if (d.mediaKind === 'code' || d.mediaKind === 'csv') return 2.0;
    return 1.0;
};

const columnCountFor = (width) => {
    if (width >= 1800) return 4;
    if (width >= 920) return 3;
    if (width >= 580) return 2;
    return 1;
};

const authCard = (title, body) => `<div data-scroll="lane" class="-mr-3.5 grid h-full overflow-y-auto">
    <section class="${ui.cls.panel} m-auto flex w-full max-w-sm flex-col gap-5 p-6 sm:p-8">
        <div class="flex items-center gap-3"><img src="/static/icons/logo.svg" alt="" draggable="false" class="size-11"><span class="font-display text-xl font-medium text-text">Local Content Share</span></div>
        ${title ? `<h1 class="font-display text-2xl text-text">${ui.esc(title)}</h1>` : ''}
        ${body}
    </section>
</div>`;

const setSubmitBusy = (btn, busy, idleText, busyText) => {
    if (!btn) return;
    btn.disabled = busy;
    btn.innerHTML = busy
        ? `<i data-icon="loader-circle" class="size-4 shrink-0 animate-spin"></i><span>${ui.esc(busyText)}</span>`
        : `<span>${ui.esc(idleText)}</span>`;
    ui.icons(btn);
    ui.cursor.busy(busy);
};

const showFormError = (form, err) => {
    const input = err.field && form.querySelector(`[data-name="${CSS.escape(err.field)}"]`);
    if (input) {
        ui.invalid(input, err.message);
        input.focus();
        return;
    }
    form.querySelector('[data-form-error]')?.remove();
    form.insertAdjacentHTML('afterbegin', `<div data-form-error>${ui.banner({ tone: 'red', icon: 'circle-alert', body: ui.esc(err.message) })}</div>`);
    ui.icons(form.firstElementChild);
    ui.caret.request();
};

const openMFASetupModal = async (onDone) => {
    let data;
    ui.cursor.busy(true);
    try {
        data = await api('/api/auth/mfa', { method: 'POST' });
    } catch (err) {
        if (!err.signedOut) ui.toast(err.message, { kind: 'error' });
        return;
    } finally {
        ui.cursor.busy(false);
    }
    const grouped = (data.secret.match(/.{1,4}/g) || [data.secret]).join(' ');
    const m = ui.modal.open({
        title: 'Set up two-factor auth',
        icon: 'shield-check',
        size: 'sm',
        body: `<form id="mfa-enroll-form" novalidate class="flex flex-col gap-4 pt-1">
            <p class="text-sm text-subtext0">Scan this code with your authenticator app, then enter the 6-digit code.</p>
            <div data-qr class="light mx-auto size-52 shrink-0 rounded-3xl bg-crust p-1 text-text"></div>
            <div class="${ui.cls.well} flex items-center gap-2 p-1 pl-4">
                <code class="min-w-0 flex-1 font-mono text-sm break-all text-text select-all">${ui.esc(grouped)}</code>
                ${ui.iconButton('copy', { tip: 'Copy secret', size: 'sm', attrs: 'data-copy-mfa' })}
            </div>
            ${ui.field('Authenticator code', ui.input({ name: 'code', mono: true, autocomplete: 'one-time-code', placeholder: '000000', attrs: 'inputmode="numeric" maxlength="6" autofocus' }))}
        </form>`,
        footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button('Enable', { variant: 'primary', type: 'submit', attrs: 'form="mfa-enroll-form"' })}`,
    });
    ui.qr.render(m.el.querySelector('[data-qr]'), data.uri);
    m.el.addEventListener('click', (e) => {
        if (e.target.closest('[data-close]')) return m.close();
        const cp = e.target.closest('[data-copy-mfa]');
        if (cp) ui.copy(data.secret, cp);
    });
    m.el.addEventListener('input', (e) => {
        if (e.target.getAttribute?.('aria-invalid') === 'true') ui.invalid(e.target);
    });
    m.el.querySelector('form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const form = e.target;
        form.querySelector('[data-form-error]')?.remove();
        const codeInput = form.querySelector('[data-name="code"]');
        const code = codeInput.value.trim();
        if (!/^\d{6}$/.test(code)) {
            ui.invalid(codeInput, 'Enter the 6-digit code');
            return codeInput.focus();
        }
        const go = m.el.querySelector('[type="submit"]');
        setSubmitBusy(go, true, 'Enable', 'Enabling');
        try {
            await api('/api/auth/mfa', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ secret: data.secret, code }),
            });
            if (state.me) state.me.totp = true;
            m.close();
            ui.toast('Two-factor authentication enabled', { kind: 'success' });
            onDone?.();
        } catch (err) {
            if (!err.signedOut) showFormError(form, err);
        } finally {
            setSubmitBusy(go, false, 'Enable', 'Enabling');
        }
    });
};

const openMFARemoveModal = (onDone) => {
    const m = ui.modal.open({
        title: 'Remove two-factor auth',
        icon: 'shield-off',
        tone: 'red',
        size: 'sm',
        body: `<form id="mfa-remove-form" novalidate class="flex flex-col gap-4 pt-1">
            <p class="text-sm text-subtext0">Enter your current password to turn off two-factor authentication.</p>
            ${ui.field('Current password', ui.input({ name: 'password', type: 'password', autocomplete: 'current-password', attrs: 'autofocus' }))}
        </form>`,
        footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button('Remove', { variant: 'danger', type: 'submit', attrs: 'form="mfa-remove-form"' })}`,
    });
    m.el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) m.close(); });
    m.el.addEventListener('input', (e) => {
        if (e.target.getAttribute?.('aria-invalid') === 'true') ui.invalid(e.target);
    });
    m.el.querySelector('form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const form = e.target;
        form.querySelector('[data-form-error]')?.remove();
        const pwInput = form.querySelector('[data-name="password"]');
        if (!pwInput.value) {
            ui.invalid(pwInput, 'Enter your password');
            return pwInput.focus();
        }
        const go = m.el.querySelector('[type="submit"]');
        setSubmitBusy(go, true, 'Remove', 'Removing');
        try {
            await api('/api/auth/mfa', {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: pwInput.value }),
            });
            if (state.me) state.me.totp = false;
            m.close();
            ui.toast('Two-factor authentication removed', { kind: 'success' });
            onDone?.();
        } catch (err) {
            if (!err.signedOut) showFormError(form, err);
        } finally {
            setSubmitBusy(go, false, 'Remove', 'Removing');
        }
    });
};

const canWrite = () => state.me?.perm === 'write';
const canRead = () => state.me?.perm === 'read' || state.me?.perm === 'write';

const openSecretRevealModal = ({ title, icon = 'key-round', banner, secret }) => {
    const m = ui.modal.open({
        title,
        icon,
        size: 'sm',
        body: `<div class="flex flex-col gap-4 pt-1">
            ${ui.banner({ tone: 'peach', icon: 'triangle-alert', body: ui.esc(banner) })}
            <div class="${ui.cls.well} flex items-center gap-2 p-1 pl-4">
                <code class="min-w-0 flex-1 font-mono text-sm break-all text-text select-all">${ui.esc(secret)}</code>
                ${ui.iconButton('copy', { tip: 'Copy', size: 'sm', attrs: 'data-copy-secret' })}
            </div>
        </div>`,
        footer: ui.button('Done', { variant: 'primary', attrs: 'data-close' }),
    });
    m.el.addEventListener('click', (e) => {
        if (e.target.closest('[data-close]')) return m.close();
        const cp = e.target.closest('[data-copy-secret]');
        if (cp) ui.copy(secret, cp);
    });
};

const openTokenRevealModal = (tok) => openSecretRevealModal({
    title: tok.name,
    icon: 'key-round',
    banner: "Copy it now. It won't be shown again.",
    secret: tok.token,
});

const openNewUserModal = (onCreated) => {
    const m = ui.modal.open({
        title: 'New user',
        icon: 'users',
        size: 'sm',
        body: `<form id="new-user-form" novalidate class="flex flex-col gap-4 pt-1">
            ${ui.field('Username', ui.input({ name: 'username', placeholder: 'alex', attrs: 'autofocus' }))}
            ${ui.field('Workspace access', ui.segmented({
                name: 'access',
                value: 'write',
                full: true,
                options: [
                    { value: 'write', label: 'Write' },
                    { value: 'read', label: 'Read only' },
                    { value: 'none', label: 'None' },
                ],
            }), { group: true })}
        </form>`,
        footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button('Create user', { variant: 'primary', type: 'submit', attrs: 'form="new-user-form"' })}`,
    });
    m.el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) m.close(); });
    m.el.addEventListener('input', (e) => {
        if (e.target.getAttribute?.('aria-invalid') === 'true') ui.invalid(e.target);
    });
    m.el.querySelector('form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const form = e.target;
        form.querySelector('[data-form-error]')?.remove();
        const userInput = form.querySelector('[data-name="username"]');
        const username = userInput.value.trim();
        if (!username) {
            ui.invalid(userInput, 'Enter a username');
            return userInput.focus();
        }
        const access = form.querySelector('[data-name="access"]').dataset.value || 'write';
        const go = m.el.querySelector('[type="submit"]');
        setSubmitBusy(go, true, 'Create user', 'Creating');
        try {
            const created = await api('/api/admin/users', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, access }),
            });
            m.close();
            onCreated?.();
            openSecretRevealModal({
                title: `Temporary password for ${created.username}`,
                icon: 'key-round',
                banner: "Copy it now. It won't be shown again. The user must choose a new password at sign-in.",
                secret: created.password,
            });
        } catch (err) {
            if (!err.signedOut) showFormError(form, err);
        } finally {
            setSubmitBusy(go, false, 'Create user', 'Creating');
        }
    });
};

const passwordFormHtml = () => `<form data-password-form novalidate class="flex flex-col gap-3">
    ${ui.field('Current password', ui.input({ name: 'current', type: 'password', autocomplete: 'current-password' }))}
    ${ui.field('New password', ui.input({ name: 'password', type: 'password', autocomplete: 'new-password' }), { hint: 'At least 12 characters. Signs out your other devices.' })}
    ${ui.field('Confirm password', ui.input({ name: 'confirm', type: 'password', autocomplete: 'new-password' }))}
    <div class="flex justify-end pt-1">${ui.button('Update password', { variant: 'secondary', type: 'submit', attrs: 'data-submit' })}</div>
</form>`;

const bindPasswordForm = (form, onSaved) => {
    form.addEventListener('input', (e) => {
        if (e.target.getAttribute?.('aria-invalid') === 'true') ui.invalid(e.target);
    });
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        form.querySelector('[data-form-error]')?.remove();
        const cur = form.querySelector('[data-name="current"]');
        const next = form.querySelector('[data-name="password"]');
        const conf = form.querySelector('[data-name="confirm"]');
        if (!cur.value) { ui.invalid(cur, 'Enter your current password'); return cur.focus(); }
        if ([...next.value].length < 12) { ui.invalid(next, 'Password must be at least 12 characters'); return next.focus(); }
        if (next.value !== conf.value) { ui.invalid(conf, 'Passwords do not match'); return conf.focus(); }
        const btn = form.querySelector('[data-submit]');
        setSubmitBusy(btn, true, 'Update password', 'Updating');
        try {
            await api('/api/auth/password', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ current: cur.value, password: next.value }),
            });
            form.reset();
            ui.toast('Password updated', { kind: 'success' });
            onSaved?.();
        } catch (err) {
            if (!err.signedOut) showFormError(form, err);
        } finally {
            setSubmitBusy(btn, false, 'Update password', 'Updating');
        }
    });
};

const renderMFABox = (box) => {
    if (!box) return;
    const on = Boolean(state.me?.totp);
    box.innerHTML = `<div class="flex flex-wrap items-center justify-between gap-4 py-1">
        <div class="flex items-center gap-2.5">
            ${ui.chip(on ? 'On' : 'Off', { tone: on ? 'green' : 'neutral' })}
            <span class="text-sm text-subtext0">${on ? 'Authenticator app required at sign-in.' : 'Require a 6-digit code at sign-in.'}</span>
        </div>
        ${on
            ? ui.button('Remove', { icon: 'shield-off', variant: 'danger', size: 'sm', action: 'mfa-remove' })
            : ui.button('Set up', { icon: 'shield-check', size: 'sm', action: 'mfa-setup' })}
    </div>`;
    ui.icons(box);
};

const openNewTokenModal = (onCreated) => {
    const m = ui.modal.open({
        title: 'New agent token',
        icon: 'key-round',
        size: 'sm',
        body: `<form id="new-token-form" novalidate class="flex flex-col gap-4 pt-1">
            ${ui.field('Name', ui.input({ name: 'name', placeholder: 'Backup script', attrs: 'autofocus' }))}
            ${ui.field('Expiration', ui.segmented({
                name: 'days',
                value: '0',
                full: true,
                options: [
                    { value: '0', label: 'Never' },
                    { value: '30', label: '30 days' },
                    { value: '90', label: '90 days' },
                ],
            }), { group: true })}
            ${ui.field('Access', ui.segmented({
                name: 'scope',
                value: 'all',
                full: true,
                options: [
                    { value: 'all', label: 'Read and write' },
                    { value: 'read', label: 'Read only' },
                ],
            }), { group: true })}
        </form>`,
        footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button('Create token', { variant: 'primary', type: 'submit', attrs: 'form="new-token-form"' })}`,
    });
    m.el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) m.close(); });
    m.el.addEventListener('input', (e) => {
        if (e.target.getAttribute?.('aria-invalid') === 'true') ui.invalid(e.target);
    });
    m.el.querySelector('form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const form = e.target;
        form.querySelector('[data-form-error]')?.remove();
        const nameInput = form.querySelector('[data-name="name"]');
        const name = nameInput.value.trim();
        if (!name) {
            ui.invalid(nameInput, 'Name the token');
            return nameInput.focus();
        }
        const days = Number(form.querySelector('[data-name="days"]').dataset.value || '0');
        const scope = form.querySelector('[data-name="scope"]').dataset.value || 'all';
        const go = m.el.querySelector('[type="submit"]');
        setSubmitBusy(go, true, 'Create token', 'Creating');
        try {
            const created = await api('/api/auth/tokens', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, days, scope }),
            });
            m.close();
            onCreated?.();
            openTokenRevealModal(created);
        } catch (err) {
            if (!err.signedOut) showFormError(form, err);
        } finally {
            setSubmitBusy(go, false, 'Create token', 'Creating');
        }
    });
};

const fmtShortDate = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const fmtEventTime = (iso) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const eventTone = (name) => {
    if (name.endsWith('.failure') || name.endsWith('.locked')) return 'red';
    if (name.endsWith('.success') || name === 'setup.completed' || name === 'mfa.enrolled') return 'green';
    return 'neutral';
};

const pages = {
    setup: {
        bare: true,

        render() {
            return authCard('Create the admin account', `<form data-auth-form novalidate class="flex flex-col gap-4">
                ${ui.field('Setup token', ui.input({ name: 'token', mono: true, placeholder: 'From the server log', attrs: 'autofocus' }))}
                ${ui.field('Username', ui.input({ name: 'username', autocomplete: 'username', placeholder: 'alex' }), { hint: 'Manages users and settings. Holds no data of its own.' })}
                ${ui.field('Password', ui.input({ name: 'password', type: 'password', autocomplete: 'new-password' }), { hint: 'At least 12 characters' })}
                ${ui.field('Confirm password', ui.input({ name: 'confirm', type: 'password', autocomplete: 'new-password' }))}
                <div class="grid pt-1">${ui.button('Create admin account', { variant: 'primary', type: 'submit', attrs: 'data-submit' })}</div>
            </form>`);
        },

        mount(el) {
            const form = el.querySelector('[data-auth-form]');
            form.addEventListener('input', (e) => {
                if (e.target.getAttribute?.('aria-invalid') === 'true') ui.invalid(e.target);
            });
            form.addEventListener('submit', async (e) => {
                e.preventDefault();
                form.querySelector('[data-form-error]')?.remove();
                const tok = form.querySelector('[data-name="token"]');
                const user = form.querySelector('[data-name="username"]');
                const pw = form.querySelector('[data-name="password"]');
                const conf = form.querySelector('[data-name="confirm"]');
                if (!tok.value.trim()) { ui.invalid(tok, 'Enter the setup token'); return tok.focus(); }
                if (!user.value.trim()) { ui.invalid(user, 'Enter a username'); return user.focus(); }
                if ([...pw.value].length < 12) { ui.invalid(pw, 'Password must be at least 12 characters'); return pw.focus(); }
                if (pw.value !== conf.value) { ui.invalid(conf, 'Passwords do not match'); return conf.focus(); }
                const btn = form.querySelector('[data-submit]');
                setSubmitBusy(btn, true, 'Create admin account', 'Creating account');
                try {
                    await api('/api/auth/setup', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ token: tok.value.trim(), username: user.value.trim(), password: pw.value }),
                    });
                    await app.enterApp();
                } catch (err) {
                    if (!err.signedOut) showFormError(form, err);
                } finally {
                    setSubmitBusy(btn, false, 'Create admin account', 'Creating account');
                }
            });
        },
    },

    login: {
        bare: true,

        render() {
            return authCard('', `<form data-auth-form novalidate class="flex flex-col gap-4">
                ${ui.field('Username', ui.input({ name: 'username', autocomplete: 'username', attrs: 'autofocus' }))}
                ${ui.field('Password', ui.input({ name: 'password', type: 'password', autocomplete: 'current-password' }))}
                <div class="grid pt-1">${ui.button('Sign in', { variant: 'primary', type: 'submit', attrs: 'data-submit' })}</div>
            </form>`);
        },

        mount(el) {
            const form = el.querySelector('[data-auth-form]');
            const user = form.querySelector('[data-name="username"]');
            const pw = form.querySelector('[data-name="password"]');
            const btn = form.querySelector('[data-submit]');
            if (state.loginErr) {
                ui.invalid(pw, state.loginErr);
                state.loginErr = '';
            }
            form.addEventListener('input', (e) => {
                if (e.target.getAttribute?.('aria-invalid') === 'true') ui.invalid(e.target);
                if (form.dataset.locked === 'true') {
                    delete form.dataset.locked;
                    form.querySelector('[data-form-error]')?.remove();
                    btn.disabled = false;
                }
            });
            form.addEventListener('submit', async (e) => {
                e.preventDefault();
                form.querySelector('[data-form-error]')?.remove();
                if (!user.value.trim()) { ui.invalid(user, 'Enter your username'); return user.focus(); }
                if (!pw.value) { ui.invalid(pw, 'Enter your password'); return pw.focus(); }
                setSubmitBusy(btn, true, 'Sign in', 'Signing in');
                let locked = false;
                try {
                    const res = await api('/api/auth/login', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ username: user.value.trim(), password: pw.value }),
                    });
                    if (res.next === 'code') {
                        location.hash = '#/login-code';
                    } else if (res.next === 'password') {
                        location.hash = '#/login-password';
                    } else {
                        await app.enterApp();
                    }
                } catch (err) {
                    if (err.status === 403) {
                        locked = true;
                        form.dataset.locked = 'true';
                        form.insertAdjacentHTML('afterbegin', `<div data-form-error>${ui.banner({ tone: 'red', icon: 'octagon-alert', title: 'Account locked', body: ui.esc(err.message) })}</div>`);
                        ui.icons(form.firstElementChild);
                        ui.caret.request();
                    } else {
                        showFormError(form, err);
                    }
                } finally {
                    setSubmitBusy(btn, false, 'Sign in', 'Signing in');
                    if (locked) btn.disabled = true;
                }
            });
        },
    },

    'login-code': {
        bare: true,

        render() {
            return authCard('Enter your code', `<form data-auth-form novalidate class="flex flex-col gap-4">
                ${ui.field('Authenticator code', ui.input({ name: 'code', mono: true, autocomplete: 'one-time-code', placeholder: '000000', attrs: 'inputmode="numeric" maxlength="6" autofocus' }))}
                <div class="grid pt-1">${ui.button('Verify', { variant: 'primary', type: 'submit', attrs: 'data-submit' })}</div>
                <div class="flex justify-center">${ui.button('Use a different account', { variant: 'ghost', size: 'sm', action: 'auth-back-login' })}</div>
            </form>`);
        },

        mount(el) {
            const form = el.querySelector('[data-auth-form]');
            const codeInput = form.querySelector('[data-name="code"]');
            const btn = form.querySelector('[data-submit]');
            form.addEventListener('input', (e) => {
                if (e.target.getAttribute?.('aria-invalid') === 'true') ui.invalid(e.target);
            });
            form.addEventListener('submit', async (e) => {
                e.preventDefault();
                form.querySelector('[data-form-error]')?.remove();
                const code = codeInput.value.trim();
                if (!/^\d{6}$/.test(code)) { ui.invalid(codeInput, 'Enter the 6-digit code'); return codeInput.focus(); }
                setSubmitBusy(btn, true, 'Verify', 'Verifying');
                let locked = false;
                try {
                    const res = await api('/api/auth/login/code', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ code }),
                    });
                    if (res.next === 'password') location.hash = '#/login-password';
                    else await app.enterApp();
                } catch (err) {
                    if (err.status === 403) {
                        locked = true;
                        form.insertAdjacentHTML('afterbegin', `<div data-form-error>${ui.banner({ tone: 'red', icon: 'octagon-alert', title: 'Account locked', body: ui.esc(err.message) })}</div>`);
                        ui.icons(form.firstElementChild);
                    } else if (err.restart) {
                        state.loginErr = err.message;
                        location.hash = '#/login';
                        return;
                    } else {
                        showFormError(form, err);
                    }
                } finally {
                    setSubmitBusy(btn, false, 'Verify', 'Verifying');
                    if (locked) btn.disabled = true;
                }
            });
        },
    },

    'login-password': {
        bare: true,

        render() {
            return authCard('Choose a new password', `${ui.banner({ tone: 'blue', icon: 'info', body: 'You signed in with a temporary password.' })}
            <form data-auth-form novalidate class="flex flex-col gap-4">
                ${ui.field('New password', ui.input({ name: 'password', type: 'password', autocomplete: 'new-password', attrs: 'autofocus' }), { hint: 'At least 12 characters' })}
                ${ui.field('Confirm password', ui.input({ name: 'confirm', type: 'password', autocomplete: 'new-password' }))}
                <div class="grid pt-1">${ui.button('Save password', { variant: 'primary', type: 'submit', attrs: 'data-submit' })}</div>
                <div class="flex justify-center">${ui.button('Use a different account', { variant: 'ghost', size: 'sm', action: 'auth-back-login' })}</div>
            </form>`);
        },

        mount(el) {
            const form = el.querySelector('[data-auth-form]');
            const pw = form.querySelector('[data-name="password"]');
            const conf = form.querySelector('[data-name="confirm"]');
            const btn = form.querySelector('[data-submit]');
            form.addEventListener('input', (e) => {
                if (e.target.getAttribute?.('aria-invalid') === 'true') ui.invalid(e.target);
            });
            form.addEventListener('submit', async (e) => {
                e.preventDefault();
                form.querySelector('[data-form-error]')?.remove();
                if ([...pw.value].length < 12) { ui.invalid(pw, 'Password must be at least 12 characters'); return pw.focus(); }
                if (pw.value !== conf.value) { ui.invalid(conf, 'Passwords do not match'); return conf.focus(); }
                setSubmitBusy(btn, true, 'Save password', 'Saving');
                try {
                    await api('/api/auth/login/password', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ password: pw.value }),
                    });
                    await app.enterApp();
                } catch (err) {
                    if (err.restart) {
                        state.loginErr = err.message;
                        location.hash = '#/login';
                        return;
                    }
                    showFormError(form, err);
                } finally {
                    setSubmitBusy(btn, false, 'Save password', 'Saving');
                }
            });
        },
    },

    'admin-users': {
        nav: ['Users', 'users'],
        admin: true,
        root: null,

        render() {
            const bar = `<span class="flex items-center gap-2 text-sm text-overlay1"><i data-icon="user-round" class="size-4"></i><span class="font-mono text-text">${ui.esc(state.me?.username || '')}</span>${ui.chip('Admin', { tone: 'mauve' })}</span>
                <span class="ml-auto flex items-center gap-2">${ui.button('New user', { icon: 'plus', variant: 'primary', action: 'admin-user-new' })}${ui.button('Sign out', { icon: 'log-out', variant: 'ghost', action: 'sign-out' })}</span>`;
            return `<div data-scroll="lane" class="-mr-3.5 h-full overflow-y-auto">${pageHead('Users', bar)}<div class="flex flex-col gap-4">
                <section class="${ui.cls.panel} flex min-w-0 flex-col gap-3 p-5">
                    <header class="flex items-center gap-2"><h2 class="font-display text-[16px] font-medium text-text">Accounts</h2><span data-admin-users-count></span></header>
                    <div data-admin-users-box class="flex flex-col"></div>
                </section>
                <section class="${ui.cls.panel} flex min-w-0 flex-col gap-3 p-5">
                    <header class="flex items-center gap-2"><h2 class="font-display text-[16px] font-medium text-text">Agent tokens</h2><span data-admin-tokens-count></span></header>
                    <div data-admin-tokens-box class="flex flex-col"></div>
                </section>
            </div></div>`;
        },

        drawUsers() {
            const root = pages['admin-users'].root;
            if (!root) return;
            const cnt = root.querySelector('[data-admin-users-count]');
            const box = root.querySelector('[data-admin-users-box]');
            cnt.innerHTML = ui.count(state.adminUsers.length);
            if (!state.adminUsers.length) {
                box.innerHTML = ui.empty({ icon: 'users', title: 'No users yet', hint: 'Create a user to grant access to the workspace.', action: ui.button('New user', { icon: 'plus', variant: 'primary', size: 'sm', action: 'admin-user-new' }), fill: false });
                ui.icons(box);
                return;
            }
            const th = 'px-2 pb-2 text-left text-[11px] font-medium uppercase tracking-wider whitespace-nowrap text-overlay1 sm:px-3';
            const statusChip = (u) => {
                if (u.locked) return ui.chip('Locked', { tone: 'red' });
                if (u.must_change_password) return ui.chip('Temp password', { tone: 'yellow' });
                return ui.chip('Active');
            };
            box.innerHTML = `<div class="overflow-x-auto"><table class="w-full border-separate border-spacing-0 text-sm">
                <thead class="sticky top-0 z-10 bg-mantle"><tr>
                    <th class="${th} sm:w-[30%]">User</th>
                    <th class="${th} max-sm:hidden sm:w-[24%]">Status</th>
                    <th class="${th} max-md:hidden md:w-[22%]">2FA</th>
                    <th class="${th} sm:w-[18%]">Workspace</th>
                    <th class="${th} w-10 text-right"></th>
                </tr></thead>
                <tbody>${state.adminUsers.map((u) => `<tr class="group transition-colors hover:bg-surface0/50 [&>td:first-child]:rounded-l-2xl [&>td:last-child]:rounded-r-2xl">
                    <td class="px-2 py-2.5 sm:px-3">
                        <div class="flex min-w-0 items-center gap-3">
                            <span class="max-sm:hidden">${ui.avatar(u.username, u.locked ? 'red' : 'mauve')}</span>
                            <div class="min-w-0">
                                <p class="truncate font-mono text-sm font-medium text-text">${ui.esc(u.username)}</p>
                                <div class="mt-0.5 flex flex-wrap items-center gap-1 sm:hidden">
                                    ${statusChip(u)}
                                    ${u.totp ? ui.chip('2FA', { tone: 'green' }) : ''}
                                </div>
                            </div>
                        </div>
                    </td>
                    <td class="px-2 py-2.5 whitespace-nowrap max-sm:hidden sm:px-3">${statusChip(u)}</td>
                    <td class="px-2 py-2.5 whitespace-nowrap max-md:hidden sm:px-3">${u.totp ? ui.chip('Enabled', { tone: 'green', icon: 'shield-check' }) : '<span class="text-xs text-overlay1">Off</span>'}</td>
                    <td class="px-2 py-2.5 whitespace-nowrap sm:px-3">${ui.select({
                        name: `admin-access:${u.id}`,
                        value: u.access,
                        pill: true,
                        size: 'sm',
                        options: [
                            { value: 'write', label: 'Write' },
                            { value: 'read', label: 'Read only' },
                            { value: 'none', label: 'No access' },
                        ],
                    })}</td>
                    <td class="px-1 py-2 text-right whitespace-nowrap sm:px-2"><span class="${ui.cls.reveal}">${ui.iconButton('ellipsis', { tip: 'User actions', size: 'sm', action: 'admin-user-menu', attrs: `data-id="${ui.esc(u.id)}"` })}</span></td>
                </tr>`).join('')}</tbody>
            </table></div>`;
            ui.icons(box);
        },

        drawTokens() {
            const root = pages['admin-users'].root;
            if (!root) return;
            const cnt = root.querySelector('[data-admin-tokens-count]');
            const box = root.querySelector('[data-admin-tokens-box]');
            cnt.innerHTML = ui.count(state.adminTokens.length);
            if (!state.adminTokens.length) {
                box.innerHTML = ui.empty({ icon: 'key-round', title: 'No agent tokens', hint: 'Tokens created by users appear here.', fill: false });
                ui.icons(box);
                return;
            }
            const th = 'px-3 pb-2 text-left text-[11px] font-medium uppercase tracking-wider whitespace-nowrap text-overlay1';
            box.innerHTML = `<div class="overflow-x-auto"><table class="w-full border-separate border-spacing-0 text-sm">
                <thead class="sticky top-0 z-10 bg-mantle"><tr>
                    <th class="${th} sm:w-[22%]">Token</th>
                    <th class="${th} max-sm:hidden sm:w-[14%]">Owner</th>
                    <th class="${th} max-md:hidden md:w-[18%]">Prefix</th>
                    <th class="${th} max-sm:hidden sm:w-[14%]">Scope</th>
                    <th class="${th} max-lg:hidden lg:w-[14%]">Created</th>
                    <th class="${th} sm:w-[14%]">Expires</th>
                    <th class="${th} w-10 text-right"></th>
                </tr></thead>
                <tbody>${state.adminTokens.map((t) => {
                    const exp = t.expires ? (new Date(t.expires).getTime() <= Date.now()
                        ? ui.chip('Expired', { tone: 'red' })
                        : ui.chip(fmtShortDate(t.expires))) : '<span class="text-xs text-overlay1">Never</span>';
                    const scopeChip = t.scope === 'read' ? ui.chip('Read only', { tone: 'blue' }) : ui.chip('Read & write');
                    return `<tr class="group transition-colors hover:bg-surface0/50 [&>td:first-child]:rounded-l-2xl [&>td:last-child]:rounded-r-2xl">
                        <td class="px-3 py-2.5">
                            <p class="truncate text-sm font-medium text-text">${ui.esc(t.name)}</p>
                            <p class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-overlay1 sm:hidden"><span class="font-mono text-subtext1">${ui.esc(t.owner || '')}</span><span class="font-mono">${ui.esc(t.prefix)}</span>${t.scope === 'read' ? '<span class="text-blue">Read only</span>' : ''}</p>
                        </td>
                        <td class="px-3 py-2.5 font-mono text-xs text-subtext1 whitespace-nowrap max-sm:hidden">${ui.esc(t.owner || '')}</td>
                        <td class="px-3 py-2.5 font-mono text-xs text-overlay1 whitespace-nowrap max-md:hidden">${ui.esc(t.prefix)}</td>
                        <td class="px-3 py-2.5 whitespace-nowrap max-sm:hidden">${scopeChip}</td>
                        <td class="px-3 py-2.5 text-xs text-overlay1 tabular-nums whitespace-nowrap max-lg:hidden">${ui.esc(fmtShortDate(t.created))}</td>
                        <td class="px-3 py-2.5 whitespace-nowrap tabular-nums">${exp}</td>
                        <td class="px-2 py-2 text-right whitespace-nowrap">${ui.iconButton('trash-2', { tip: 'Revoke token', variant: 'danger', size: 'sm', action: 'admin-token-revoke', attrs: `data-id="${ui.esc(t.id)}"` })}</td>
                    </tr>`;
                }).join('')}</tbody>
            </table></div>`;
            ui.icons(box);
        },

        async load() {
            try {
                const [users, tokens] = await Promise.all([api('/api/admin/users'), api('/api/admin/tokens')]);
                state.adminUsers = users;
                state.adminTokens = tokens;
                pages['admin-users'].drawUsers();
                pages['admin-users'].drawTokens();
            } catch {}
        },

        leave() {
            pages['admin-users'].root = null;
        },

        async mount(el) {
            pages['admin-users'].root = el;
            el.addEventListener('ui-change', async (e) => {
                if (!e.detail.name?.startsWith('admin-access:')) return;
                const uid = e.detail.name.slice('admin-access:'.length);
                const u = state.adminUsers.find((x) => x.id === uid);
                if (!u) return;
                const prev = u.access;
                u.access = e.detail.value;
                try {
                    await api(`/api/admin/users/${encodeURIComponent(uid)}/access`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ access: e.detail.value }),
                    });
                    ui.toast(`Updated access for ${u.username}`, { kind: 'success' });
                } catch (err) {
                    u.access = prev;
                    pages['admin-users'].drawUsers();
                    if (!err.signedOut) ui.toast(err.message, { kind: 'error' });
                }
            });
            await pages['admin-users'].load();
        },
    },

    'admin-activity': {
        nav: ['Activity', 'clock'],
        admin: true,
        root: null,

        render() {
            const bar = `<span class="flex items-center gap-2 text-sm text-overlay1"><i data-icon="user-round" class="size-4"></i><span class="font-mono text-text">${ui.esc(state.me?.username || '')}</span>${ui.chip('Admin', { tone: 'mauve' })}</span>
                <span class="ml-auto flex items-center gap-2">${ui.button('Refresh', { icon: 'refresh-cw', size: 'sm', action: 'admin-log-refresh' })}${ui.button('Sign out', { icon: 'log-out', variant: 'ghost', action: 'sign-out' })}</span>`;
            return `<div class="flex h-full min-h-0 flex-col">${pageHead('Activity', bar)}<section class="${ui.cls.panel} flex min-h-0 flex-1 flex-col gap-3 p-5">
                <header class="flex items-center gap-2"><h2 class="font-display text-[16px] font-medium text-text">Auth log</h2><span data-admin-log-count></span></header>
                <div data-scroll="lane" data-admin-log-box class="min-h-0 flex-1 overflow-y-auto"></div>
            </section></div>`;
        },

        draw() {
            const root = pages['admin-activity'].root;
            if (!root) return;
            root.querySelector('[data-admin-log-count]').innerHTML = ui.count(state.authLog.length);
            const box = root.querySelector('[data-admin-log-box]');
            if (!state.authLog.length) {
                box.innerHTML = ui.empty({ icon: 'info', title: 'No auth activity yet' });
                ui.icons(box);
                return;
            }
            const th = 'px-3 pb-2 text-left text-[11px] font-medium uppercase tracking-wider whitespace-nowrap text-overlay1';
            box.innerHTML = `<table class="w-full border-separate border-spacing-0 text-sm">
                <thead class="sticky top-0 z-10 bg-mantle"><tr>
                    <th class="${th} sm:w-[22%]">Event</th>
                    <th class="${th} sm:w-[16%]">User</th>
                    <th class="${th} max-sm:hidden sm:w-[18%]">Client IP</th>
                    <th class="${th} max-md:hidden md:w-[26%]">Detail</th>
                    <th class="${th} sm:w-[18%] text-right">Time</th>
                </tr></thead>
                <tbody>${state.authLog.map((ev) => `<tr class="group transition-colors hover:bg-surface0/50 [&>td:first-child]:rounded-l-2xl [&>td:last-child]:rounded-r-2xl">
                    <td class="px-3 py-2 whitespace-nowrap">${ui.chip(ev.event, { tone: eventTone(ev.event), mono: true })}</td>
                    <td class="px-3 py-2 font-mono text-xs text-text whitespace-nowrap">${ev.user ? ui.esc(ev.user) : '<span class="text-overlay0">-</span>'}</td>
                    <td class="px-3 py-2 font-mono text-xs text-subtext0 tabular-nums whitespace-nowrap max-sm:hidden">${ui.esc(ev.client_ip || '')}</td>
                    <td class="px-3 py-2 text-xs text-overlay1 wrap-anywhere max-md:hidden">${ev.detail ? ui.esc(ev.detail) : '<span class="text-overlay0">-</span>'}</td>
                    <td class="px-3 py-2 text-right text-xs text-overlay1 tabular-nums whitespace-nowrap">${ui.esc(fmtEventTime(ev.time))}</td>
                </tr>`).join('')}</tbody>
            </table>`;
            ui.icons(box);
        },

        async load() {
            try {
                state.authLog = await api('/api/admin/log');
                pages['admin-activity'].draw();
            } catch {}
        },

        leave() {
            pages['admin-activity'].root = null;
        },

        async mount(el) {
            pages['admin-activity'].root = el;
            await pages['admin-activity'].load();
        },
    },

    'admin-settings': {
        nav: ['Settings', 'settings-2'],
        admin: true,
        root: null,

        render() {
            const row = (label, control, hint = '') => `<div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2"><div class="min-w-0"><p class="text-sm text-text">${label}</p>${hint}</div>${control}</div>`;
            const panel = (title, body) => `<section class="${ui.cls.panel} flex min-w-0 flex-col gap-3 p-5"><h2 class="font-display text-[16px] font-medium text-text">${title}</h2><div class="flex flex-col">${body}</div></section>`;
            const bar = `<span class="flex items-center gap-2 text-sm text-overlay1"><i data-icon="user-round" class="size-4"></i><span class="font-mono text-text">${ui.esc(state.me?.username || '')}</span>${ui.chip('Admin', { tone: 'mauve' })}</span><span class="ml-auto">${ui.button('Sign out', { icon: 'log-out', variant: 'ghost', action: 'sign-out' })}</span>`;
            const panels = [
                panel('App settings', `
                    ${row('Default expiration', ui.select({ name: 'set-expiry', value: state.settings.defaultExpiry, pill: true, size: 'sm', options: EXPIRY_OPTIONS.filter((p) => p.value !== 'custom') }))}
                    ${row('Theme', ui.segmented({ name: 'set-theme', value: ui.theme.light() ? 'light' : 'dark', options: [{ value: 'dark', label: 'Dark', icon: 'moon' }, { value: 'light', label: 'Light', icon: 'sun' }] }))}
                    ${row('Custom cursor and caret', ui.toggle({ name: 'drawn-pointer', label: 'Custom cursor and caret', checked: ui.cursor.drawn }))}`),
                panel('Two-factor', `<div data-mfa-box class="flex flex-col gap-3"></div>`),
                panel('Password', passwordFormHtml()),
            ];
            return `<div data-scroll="lane" class="-mr-3.5 h-full overflow-y-auto">${pageHead('Settings', bar)}<div class="grid items-start gap-4 lg:grid-cols-2">${panels.join('')}</div></div>`;
        },

        drawMFA() {
            renderMFABox(pages['admin-settings'].root?.querySelector('[data-mfa-box]'));
        },

        leave() {
            pages['admin-settings'].root = null;
        },

        mount(el) {
            pages['admin-settings'].root = el;
            pages['admin-settings'].drawMFA();
            bindPasswordForm(el.querySelector('[data-password-form]'));
            el.addEventListener('ui-change', async (e) => {
                if (e.detail.name === 'set-theme') {
                    ui.theme.set(e.detail.value === 'light');
                } else if (e.detail.name === 'drawn-pointer') {
                    ui.cursor.set(e.detail.value);
                } else if (e.detail.name === 'set-expiry') {
                    const prev = state.settings.defaultExpiry;
                    state.settings.defaultExpiry = e.detail.value;
                    try {
                        await api('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state.settings) });
                        ui.toast('Default expiration saved', { kind: 'success' });
                    } catch (err) {
                        state.settings.defaultExpiry = prev;
                        const sel = el.querySelector('[data-name="set-expiry"]');
                        if (sel) {
                            sel.dataset.value = prev;
                            const label = EXPIRY_OPTIONS.find((o) => o.value === prev)?.label || prev;
                            const lbl = sel.querySelector('[data-select-label]');
                            if (lbl) lbl.textContent = label;
                        }
                        if (!err.signedOut) ui.toast(err.message, { kind: 'error' });
                    }
                }
            });
        },
    },

    dashboard: {
        nav: ['Dashboard', 'layout-dashboard'],
        away: null,
        root: null,
        ro: null,
        cols: 0,

        render() {
            if (!canRead()) {
                return `<div class="flex h-full min-h-0 flex-col">${pageHead('Dashboard')}<div class="${ui.cls.panel} flex-1">${ui.empty({ icon: 'lock', title: 'No workspace access', hint: 'Ask the admin to grant you read or write access.' })}</div></div>`;
            }
            const bar = `<div data-bar class="mb-4 flex shrink-0 flex-wrap items-center gap-2.5">
                <span class="min-w-44 max-w-md flex-1 max-sm:basis-full">${ui.search({ name: 'drafts-q', placeholder: 'Search snippets and files', value: state.draftQuery, shortcut: ['/'] })}</span>
                ${ui.segmented({
                    name: 'drafts-filter',
                    value: state.draftFilter,
                    ground: true,
                    options: [
                        { value: 'all', label: 'All' },
                        { value: 'snippet', label: 'Snippets', icon: 'file-text', compact: true },
                        { value: 'file', label: 'Files', icon: 'paperclip', compact: true },
                    ],
                })}
                <span class="ml-auto flex items-center gap-1.5">
                    ${ui.select({
                        name: 'drafts-sort',
                        value: state.draftSort,
                        pill: true,
                        collapse: true,
                        icon: 'arrow-down-up',
                        options: [
                            { value: 'newest', label: 'Newest first' },
                            { value: 'oldest', label: 'Oldest first' },
                            { value: 'name', label: 'Name A-Z' },
                            { value: 'size', label: 'Largest first' },
                            { value: 'expiry', label: 'Expiring soon' },
                        ],
                    })}
                    ${ui.iconButton('square-check', { tip: 'Select', pressed: state.selecting, action: 'drafts-select-mode' })}
                    <span class="relative inline-flex lg:hidden">${ui.iconButton('list-todo', { tip: 'Tasks', variant: 'secondary', action: 'tasks-toggle' })}<span data-tasks-badge hidden class="pointer-events-none absolute -top-1 -right-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-mauve px-1 font-mono text-[10px] font-semibold text-crust tabular-nums"></span></span>
                </span>
            </div>`;
            const expiry = state.composerExpiry ?? state.settings.defaultExpiry;
            const colorTint = state.composerColor !== 'neutral' ? `bg-${state.composerColor}/10` : '';
            const captureDeck = `<div data-capture-deck class="flex flex-col gap-4">
                <form data-composer data-drop data-name="composer-drop" data-multiple data-cursor="text" novalidate class="cursor-text overflow-hidden rounded-3xl bg-mantle ring-2 ring-inset ring-transparent transition-[box-shadow,background-color] focus-within:ring-mauve/40 data-[over=true]:bg-mauve/10 data-[over=true]:ring-mauve/40">
                    <div data-composer-tint class="flex flex-col p-3.5 transition-colors ${colorTint}">
                        <input type="text" name="composer-title" data-composer-title placeholder="Title (optional)" autocomplete="off" class="w-full bg-transparent px-1.5 py-0.5 font-display text-[16px] font-medium text-text placeholder:text-overlay0 outline-none pointer-coarse:text-[16px]">
                        <textarea name="composer" data-composer-text data-scroll rows="2" placeholder="Write Markdown, paste text or files, or - [ ] checklist..." class="mt-1 max-h-56 min-h-14 w-full resize-none bg-transparent px-1.5 py-0.5 text-sm leading-relaxed text-text placeholder:text-overlay0 outline-none pointer-coarse:text-[16px]"></textarea>
                        <footer class="mt-2.5 flex items-center gap-1.5">
                            <span class="inline-flex 2xl:hidden">${ui.button('Upload', { icon: 'upload', variant: 'ghost', size: 'sm', collapse: true, attrs: 'data-ui="file"' })}<input type="file" hidden multiple name="composer-files" data-file="composer-files"></span>
                            <button type="button" data-action="composer-color" data-tip="Card color" aria-label="Card color" class="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-overlay1 transition-colors hover:bg-surface0 hover:text-text ${ui.cls.focus}"><span data-composer-dot class="size-3.5 rounded-full ${state.composerColor === 'neutral' ? 'bg-surface2 ring-1 ring-overlay0' : `bg-${state.composerColor}`}"></span></button>
                            ${ui.select({ name: 'composer-expiry', value: expiry, pill: true, size: 'sm', options: EXPIRY_OPTIONS })}
                            <span class="ml-auto">${ui.button('Save', { icon: 'plus', variant: 'primary', size: 'sm', type: 'submit' })}</span>
                        </footer>
                    </div>
                </form>
                <div data-drop data-name="composer-drop" data-multiple class="hidden 2xl:flex flex-col items-center justify-center gap-2 rounded-3xl bg-mantle p-5 text-center ring-2 ring-transparent transition-colors ring-inset data-[over=true]:bg-mauve/10 data-[over=true]:ring-mauve/40">
                    <span class="pointer-events-none flex size-10 items-center justify-center rounded-full bg-surface0 text-mauve"><i data-icon="upload" class="size-4"></i></span>
                    <span class="pointer-events-none"><span class="block text-sm font-medium text-text">Drop or paste files</span><span class="mt-0.5 block text-xs text-overlay1">Images, PDFs, videos, archives</span></span>
                    ${ui.fileButton({ name: 'composer-drop-files', label: 'Browse', icon: 'folder-open', size: 'sm', multiple: true })}
                </div>
            </div>`;

            const writable = canWrite();
            return `<div class="flex h-full min-h-0 flex-col">
                ${pageHead('Dashboard')}
                <div class="flex min-h-0 flex-1 gap-4">
                    <aside data-capture-slot="side" class="${writable ? 'hidden min-h-0 flex-col gap-4 2xl:flex 2xl:w-96 2xl:shrink-0' : 'hidden'}"></aside>
                    <div data-dash-main class="flex min-h-0 min-w-0 flex-1 flex-col">
                        ${bar}
                        <div data-scroll="lane" data-dash-feed class="-mr-3.5 min-h-0 flex-1 overflow-y-auto pt-0.5 pb-4 lg:mr-0">
                            <div data-capture-slot="top" class="${writable ? 'mb-4 2xl:hidden' : 'hidden'}">${captureDeck}</div>
                            <div data-bulk-bar hidden class="mb-4 flex flex-wrap items-center gap-2 rounded-3xl bg-mantle p-2 pl-4"></div>
                            <div data-drafts-body></div>
                        </div>
                    </div>
                    <div data-tasks-backdrop class="fixed inset-0 z-30 hidden bg-crust/70 lg:hidden"></div>
                    <aside data-tasks-panel class="flex min-h-0 flex-col rounded-3xl bg-mantle lg:w-80 xl:w-84 lg:shrink-0 max-lg:fixed max-lg:inset-y-3 max-lg:right-3 max-lg:z-40 max-lg:w-[min(21rem,calc(100vw-2rem))] max-lg:translate-x-[120%] max-lg:transition-transform">
                        <header class="flex min-h-8 shrink-0 items-center gap-2 px-4 pt-4 pb-2.5">
                            <i data-icon="list-todo" class="size-4 shrink-0 text-mauve"></i>
                            <h2 class="font-display text-[16px] font-medium leading-none text-text">Tasks</h2>
                            <span data-tasks-count class="inline-flex items-center"></span>
                            <span data-tasks-clear class="ml-auto inline-flex items-center"></span>
                            <span class="inline-flex items-center lg:hidden">${ui.iconButton('x', { tip: 'Close tasks', size: 'sm', action: 'tasks-close' })}</span>
                        </header>
                        <form data-task-form class="${writable ? 'flex shrink-0 items-center gap-1.5 px-3 pb-2' : 'hidden'}">
                            <input type="text" name="task-new" data-task-input placeholder="Add a task..." autocomplete="off" class="${ui.cls.input} flex-1 py-2">
                            ${ui.iconButton('plus', { tip: 'Add task', variant: 'secondary', size: 'md', action: 'task-submit' })}
                        </form>
                        <div data-scroll="lane" data-tasks-list class="min-h-0 flex-1 overflow-y-auto px-2 pb-3"></div>
                    </aside>
                </div>
            </div>`;
        },

        async mount(el) {
            if (!canRead()) return;
            pages.dashboard.root = el;
            pages.dashboard.away = new AbortController();
            const { signal } = pages.dashboard.away;
            const deck = el.querySelector('[data-capture-deck]');
            const topSlot = el.querySelector('[data-capture-slot="top"]');
            const sideSlot = el.querySelector('[data-capture-slot="side"]');
            const wideMQ = matchMedia('(min-width: 1536px)');
            const syncCaptureSlot = () => {
                const target = wideMQ.matches ? sideSlot : topSlot;
                if (deck.parentElement !== target) target.appendChild(deck);
            };
            syncCaptureSlot();
            wideMQ.addEventListener('change', syncCaptureSlot, { signal });

            const tasksPanel = el.querySelector('[data-tasks-panel]');
            const tasksBackdrop = el.querySelector('[data-tasks-backdrop]');
            const lgMQ = matchMedia('(min-width: 1024px)');
            const syncTasksDrawer = () => {
                if (lgMQ.matches) {
                    state.tasksOpen = false;
                    tasksPanel.style.translate = '';
                    tasksPanel.inert = false;
                    tasksBackdrop.classList.add('hidden');
                } else {
                    tasksPanel.style.translate = state.tasksOpen ? '0' : '';
                    tasksPanel.inert = !state.tasksOpen;
                    tasksBackdrop.classList.toggle('hidden', !state.tasksOpen);
                }
            };
            pages.dashboard.syncTasksDrawer = syncTasksDrawer;
            syncTasksDrawer();
            lgMQ.addEventListener('change', syncTasksDrawer, { signal });
            tasksBackdrop.addEventListener('click', () => { state.tasksOpen = false; syncTasksDrawer(); }, { signal });

            const feed = el.querySelector('[data-dash-feed]');
            if (state.composerExpiry === 'custom' && state.composerISO) {
                const lbl = el.querySelector('[data-name="composer-expiry"] [data-select-label]');
                if (lbl) lbl.textContent = shortDate(state.composerISO);
            }
            pages.dashboard.cols = columnCountFor(feed.clientWidth);
            pages.dashboard.ro = new ResizeObserver(() => {
                const next = columnCountFor(feed.clientWidth);
                if (next !== pages.dashboard.cols) {
                    pages.dashboard.cols = next;
                    if (state.draftsStatus === 'ready') pages.dashboard.drawBody();
                }
            });
            pages.dashboard.ro.observe(feed);

            if (canWrite()) {
                ui.dropOverlay({
                    root: el,
                    name: 'global-drop',
                    title: 'Drop files to share',
                    hint: 'Uploaded with your selected expiration setting',
                    multiple: true,
                    signal,
                });
            }

            el.addEventListener('ui-change', async (e) => {
                if (e.detail.name === 'drafts-q') {
                    state.draftQuery = e.detail.value;
                    pages.dashboard.drawBody();
                } else if (e.detail.name === 'drafts-filter') {
                    state.draftFilter = e.detail.value;
                    pages.dashboard.drawBody();
                } else if (e.detail.name === 'drafts-sort') {
                    state.draftSort = e.detail.value;
                    try { localStorage.setItem(SORT_KEY, e.detail.value); } catch {}
                    pages.dashboard.drawBody();
                } else if (e.detail.name === 'composer-expiry') {
                    const select = el.querySelector('[data-name="composer-expiry"]');
                    if (e.detail.value !== 'custom') {
                        state.composerExpiry = e.detail.value;
                        state.composerISO = null;
                        return;
                    }
                    const iso = await pickExpiryDate(state.composerISO);
                    if (iso) {
                        state.composerExpiry = 'custom';
                        state.composerISO = iso;
                        select.querySelector('[data-select-label]').textContent = shortDate(iso);
                    } else {
                        const back = state.composerExpiry ?? state.settings.defaultExpiry;
                        select.dataset.value = back;
                        select.querySelector('[data-select-label]').textContent = state.composerISO ? shortDate(state.composerISO) : EXPIRY_OPTIONS.find((o) => o.value === back).label;
                    }
                } else if (e.detail.name === 'global-drop' || e.detail.name === 'composer-drop') {
                    await pages.dashboard.upload(e.detail.value);
                }
            });

            const composer = el.querySelector('[data-composer]');
            const titleInput = composer.querySelector('[data-composer-title]');
            const text = composer.querySelector('[data-composer-text]');
            const grow = () => {
                text.style.height = 'auto';
                text.style.height = `${Math.max(56, text.scrollHeight)}px`;
            };
            text.addEventListener('input', grow);
            text.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) composer.requestSubmit();
            });
            titleInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    text.focus();
                }
            });
            text.addEventListener('paste', (e) => {
                const files = [...(e.clipboardData?.files || [])];
                if (!files.length) return;
                e.preventDefault();
                pages.dashboard.upload(files);
            });
            composer.addEventListener('submit', async (e) => {
                e.preventDefault();
                const content = text.value.trim();
                if (!content) return text.focus();
                const title = titleInput.value.trim();
                const go = composer.querySelector('[type="submit"]');
                if (go) go.disabled = true;
                ui.cursor.busy(true);
                try {
                    await api('/api/drafts', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            title,
                            content,
                            color: state.composerColor,
                            expiresAt: pages.dashboard.composerISO(),
                        }),
                    });
                    titleInput.value = '';
                    text.value = '';
                    state.composerColor = 'neutral';
                    pages.dashboard.syncComposerColor();
                    grow();
                    ui.toast('Snippet saved', { kind: 'success' });
                    await pages.dashboard.load();
                } catch (err) {
                    ui.toast(err.message, { kind: 'error' });
                } finally {
                    if (go) go.disabled = false;
                    ui.cursor.busy(false);
                }
            });

            const taskForm = el.querySelector('[data-task-form]');
            const taskInput = el.querySelector('[data-task-input]');
            taskForm.addEventListener('submit', async (e) => {
                e.preventDefault();
                const value = taskInput.value.trim();
                if (!value) return taskInput.focus();
                try {
                    const created = await api('/api/tasks', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ text: value }),
                    });
                    taskInput.value = '';
                    state.tasks.unshift(created);
                    pages.dashboard.drawTasks();
                } catch (err) {
                    ui.toast(err.message, { kind: 'error' });
                }
            });

            document.addEventListener('paste', async (e) => {
                if (!canWrite() || ui.modal.stack.length || e.target.closest?.(TEXT_FIELD)) return;
                const files = [...(e.clipboardData?.files || [])];
                const pasted = e.clipboardData?.getData('text/plain');
                if (files.length) {
                    e.preventDefault();
                    await pages.dashboard.upload(files);
                } else if (pasted?.trim()) {
                    e.preventDefault();
                    text.value = pasted;
                    text.focus();
                    grow();
                }
            }, { signal });

            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && state.tasksOpen) {
                    state.tasksOpen = false;
                    syncTasksDrawer();
                    return;
                }
                if (e.key !== '/' && e.key !== 'n') return;
                if (e.metaKey || e.ctrlKey || e.altKey || ui.modal.stack.length || e.target.closest?.(TEXT_FIELD)) return;
                if (e.key === '/') {
                    e.preventDefault();
                    el.querySelector('[data-name="drafts-q"]')?.focus();
                } else if (e.key === 'n') {
                    e.preventDefault();
                    text.focus();
                }
            }, { signal });

            await Promise.all([pages.dashboard.load(), pages.dashboard.loadTasks()]);
        },

        leave() {
            pages.dashboard.away?.abort();
            pages.dashboard.away = null;
            pages.dashboard.ro?.disconnect();
            pages.dashboard.ro = null;
            pages.dashboard.cardObserver?.disconnect();
            pages.dashboard.cardObserver = null;
            pages.dashboard.feedObserver?.disconnect();
            pages.dashboard.feedObserver = null;
            pages.dashboard.root = null;
        },

        theme() {
            pages.dashboard.drawBody();
        },

        syncComposerColor() {
            const root = pages.dashboard.root;
            if (!root) return;
            const tint = root.querySelector('[data-composer-tint]');
            const dot = root.querySelector('[data-composer-dot]');
            if (!tint || !dot) return;
            for (const c of DRAFT_COLORS) {
                if (c !== 'neutral') tint.classList.remove(`bg-${c}/10`);
            }
            if (state.composerColor !== 'neutral') tint.classList.add(`bg-${state.composerColor}/10`);
            dot.className = `size-3.5 rounded-full ${state.composerColor === 'neutral' ? 'bg-surface2 ring-1 ring-overlay0' : `bg-${state.composerColor}`}`;
        },

        async load({ silent = false } = {}) {
            if (!silent) {
                state.draftsStatus = 'loading';
                pages.dashboard.drawBody();
            }
            try {
                state.drafts = await api('/api/drafts');
                const ids = new Set(state.drafts.map((d) => d.id));
                for (const id of state.selected) {
                    if (!ids.has(id)) state.selected.delete(id);
                }
                state.draftsStatus = 'ready';
            } catch (err) {
                if (!silent) {
                    state.draftsStatus = 'error';
                    state.draftsError = err.message;
                }
            }
            pages.dashboard.drawBody();
        },

        async loadTasks() {
            try {
                state.tasks = await api('/api/tasks');
            } catch {}
            pages.dashboard.drawTasks();
        },

        composerISO() {
            const preset = state.composerExpiry ?? state.settings.defaultExpiry;
            return preset === 'custom' ? state.composerISO : computeExpiryISO(preset);
        },

        async upload(files) {
            if (!files?.length) return;
            const expiresAt = pages.dashboard.composerISO();
            const form = new FormData();
            if (expiresAt) form.append('expiresAt', expiresAt);
            for (const file of files) {
                form.append('files', file, file.name || `pasted-${Date.now()}.bin`);
            }
            ui.cursor.progress(true);
            try {
                await api('/api/drafts', { method: 'POST', body: form });
                ui.toast(`Uploaded ${files.length} file${files.length > 1 ? 's' : ''}`, { kind: 'success', icon: 'file-check' });
            } catch (err) {
                ui.toast(err.message, { kind: 'error' });
            } finally {
                ui.cursor.progress(false);
            }
            await pages.dashboard.load();
        },

        matching() {
            const q = state.draftQuery.trim().toLowerCase();
            return state.drafts.filter((d) => {
                if (state.draftFilter !== 'all' && d.kind !== state.draftFilter) return false;
                if (!q) return true;
                return `${d.title} ${d.content || ''} ${d.mime || ''}`.toLowerCase().includes(q);
            });
        },

        sortItems(list) {
            const cmp = {
                newest: (a, b) => new Date(b.updatedAt) - new Date(a.updatedAt),
                oldest: (a, b) => new Date(a.updatedAt) - new Date(b.updatedAt),
                name: (a, b) => a.title.localeCompare(b.title),
                size: (a, b) => (b.size || 0) - (a.size || 0),
                expiry: (a, b) => (a.expiresAt ? new Date(a.expiresAt).getTime() : Infinity) - (b.expiresAt ? new Date(b.expiresAt).getTime() : Infinity),
            }[state.draftSort];
            return list.slice().sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || cmp(a, b));
        },

        partitioned() {
            const matched = pages.dashboard.matching();
            return {
                live: pages.dashboard.sortItems(matched.filter((d) => !isExpired(d))),
                expired: pages.dashboard.sortItems(matched.filter(isExpired)),
            };
        },

        visible() {
            const { live, expired } = pages.dashboard.partitioned();
            return state.showExpired ? [...live, ...expired] : live;
        },

        pruneSelection() {
            if (!state.selecting || !state.selected.size) return;
            const visibleIds = new Set(pages.dashboard.visible().map((d) => d.id));
            for (const id of state.selected) {
                if (!visibleIds.has(id)) state.selected.delete(id);
            }
        },

        syncCardSelection(id) {
            const root = pages.dashboard.root;
            if (!root) return;
            const card = root.querySelector(`[data-draft-card="${CSS.escape(id)}"]`);
            if (!card) return;
            const checked = state.selected.has(id);
            card.classList.toggle('outline-2', checked);
            card.classList.toggle('-outline-offset-2', checked);
            card.classList.toggle('outline-mauve', checked);
            const cb = card.querySelector('[role="checkbox"]');
            if (!cb) return;
            cb.setAttribute('aria-checked', String(checked));
            const box = cb.firstElementChild;
            if (!box) return;
            box.className = `grid size-5 place-items-center rounded-lg ${checked ? 'bg-mauve text-crust' : 'bg-surface1'}`;
            box.innerHTML = checked ? '<i data-icon="check" class="size-3.5" stroke-width="3"></i>' : '';
            if (checked) ui.icons(box);
        },

        drawBulkBar() {
            const root = pages.dashboard.root;
            if (!root) return;
            pages.dashboard.pruneSelection();
            const bar = root.querySelector('[data-bulk-bar]');
            const topSlot = root.querySelector('[data-capture-slot="top"]');
            bar.hidden = !state.selecting;
            topSlot.classList.toggle('hidden', state.selecting);
            root.querySelector('[data-action="drafts-select-mode"]')?.setAttribute('aria-pressed', String(state.selecting));
            if (!state.selecting) return;
            const vis = pages.dashboard.visible();
            const n = state.selected.size;
            bar.innerHTML = `
                <span class="text-sm text-text tabular-nums">${n} selected</span>
                ${ui.button(n && n === vis.length ? 'Clear' : 'Select all', { size: 'sm', variant: 'ghost', action: 'drafts-select-all' })}
                <span class="ml-auto flex items-center gap-2">
                    ${ui.button('Download ZIP', { icon: 'archive', size: 'sm', disabled: n === 0, collapse: true, action: 'drafts-bulk-zip' })}
                    ${canWrite() ? ui.button('Delete', { icon: 'trash-2', size: 'sm', variant: 'danger', disabled: n === 0, collapse: true, action: 'drafts-bulk-delete' }) : ''}
                    ${ui.iconButton('x', { tip: 'Done selecting', size: 'sm', action: 'drafts-select-mode' })}
                </span>`;
            ui.icons(bar);
        },

        actionsFor(d) {
            const id = ui.esc(d.id);
            const checked = state.selected.has(d.id);
            if (state.selecting) {
                return `<button type="button" role="checkbox" aria-checked="${checked}" aria-label="Select ${ui.esc(d.title)}" data-action="draft-open" data-id="${id}" class="grid size-8 shrink-0 place-items-center rounded-full ${ui.cls.focus}"><span class="grid size-5 place-items-center rounded-lg ${checked ? 'bg-mauve text-crust' : 'bg-surface1'}">${checked ? '<i data-icon="check" class="size-3.5" stroke-width="3"></i>' : ''}</span></button>`;
            }
            const quick = d.kind === 'file'
                ? `<a href="/download/${id}" download aria-label="Download" data-tip="Download" class="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-overlay1 transition-colors hover:bg-surface0 hover:text-text ${ui.cls.focus}"><i data-icon="download" class="size-4"></i></a>`
                : ui.iconButton('copy', { tip: 'Copy', size: 'sm', action: 'copy-text', attrs: `data-id="${id}"` });
            return `${quick}${ui.iconButton('ellipsis', { tip: 'More', size: 'sm', action: 'draft-menu', attrs: `data-id="${id}"` })}`;
        },

        cardHtml(d) {
            const exp = fmtExpiry(d.expiresAt);
            const expired = isExpired(d);
            const checked = state.selected.has(d.id);
            const id = ui.esc(d.id);
            const ring = checked ? 'outline-2 -outline-offset-2 outline-mauve' : '';
            const dim = expired ? 'opacity-70' : '';
            const expirySpan = exp ? `<span data-tip="${ui.esc(exp.tip)}" class="${exp.tone === 'neutral' ? 'text-overlay1' : ui.tone.text(exp.tone)}">${exp.label}</span>` : '';

            if (d.kind === 'snippet') {
                const color = d.color && d.color !== 'neutral' ? d.color : '';
                const tint = color ? `bg-${color}/10` : '';
                const marker = d.pinned
                    ? `<i data-icon="pin" class="size-3.5 shrink-0 ${color ? `text-${color}` : 'text-mauve'}"></i>`
                    : '';
                return `<article data-draft-card="${id}" class="overflow-hidden rounded-3xl bg-mantle ${ring} ${dim}">
                    <div class="flex flex-col ${tint}">
                        <header class="flex items-center gap-1 pt-3.5 pr-2.5 pl-4 pb-1">
                            <button type="button" aria-label="Open ${ui.esc(d.title)}" data-action="draft-open" data-id="${id}" class="flex min-w-0 flex-1 items-center gap-2 rounded-lg py-0.5 text-left ${ui.cls.focus}">
                                ${marker}
                                <span data-tip="${ui.esc(d.title)}" data-tip-truncate class="truncate font-display text-[16px] font-medium text-text transition-colors hover:text-mauve">${ui.esc(d.title)}</span>
                            </button>
                            <span class="flex shrink-0 items-center">${pages.dashboard.actionsFor(d)}</span>
                        </header>
                        <div data-action="draft-open" data-id="${id}" class="cursor-pointer px-4 py-1.5">
                            <div data-md-card="${id}" class="markdown-body markdown-compact max-h-56 overflow-hidden"><p class="whitespace-pre-wrap">${ui.esc((d.content || '').slice(0, 280))}</p></div>
                        </div>
                        <footer class="flex items-center justify-between gap-2 px-4 pt-1.5 pb-3.5 text-xs text-overlay1 tabular-nums">
                            <span>${fmtSize(d.size)} · ${fmtAge(d.updatedAt || d.createdAt)}</span>
                            ${expirySpan}
                        </footer>
                    </div>
                </article>`;
            }

            if (d.mediaKind === 'image' || d.mediaKind === 'video') {
                const media = d.mediaKind === 'image'
                    ? `<img src="${ui.esc(d.src)}" alt="" draggable="false" class="h-44 w-full object-cover">`
                    : `<video data-video-thumb src="${ui.esc(d.src)}#t=0.1" muted playsinline preload="metadata" class="pointer-events-none h-44 w-full object-cover"></video>
                       <span class="dark absolute bottom-2.5 left-2.5 flex h-7 items-center gap-1.5 rounded-full bg-crust/80 px-2.5 font-mono text-[11px] text-text tabular-nums">${fillIcon('play', 'size-3')}<span data-video-dur>Video</span></span>`;
                return `<article data-draft-card="${id}" class="flex flex-col overflow-hidden rounded-3xl bg-mantle ${ring} ${dim}">
                    <button type="button" aria-label="Open ${ui.esc(d.title)}" data-action="draft-open" data-id="${id}" class="relative block h-44 w-full overflow-hidden bg-base text-left ${ui.cls.focus}">${media}</button>
                    <footer class="flex items-center gap-1 py-3 pr-2.5 pl-4">
                        <div class="min-w-0 flex-1">
                            <h3 class="flex items-center gap-1.5 text-sm font-medium text-text">${d.pinned ? '<i data-icon="pin" class="size-3.5 shrink-0 text-mauve"></i>' : ''}<span data-tip="${ui.esc(d.title)}" data-tip-truncate class="truncate">${ui.esc(d.title)}</span></h3>
                            <p class="mt-0.5 truncate text-xs text-overlay1 tabular-nums">${fmtSize(d.size)} · ${fmtAge(d.updatedAt || d.createdAt)}${exp ? ` · ${expirySpan}` : ''}</p>
                        </div>
                        <span class="flex shrink-0 items-center">${pages.dashboard.actionsFor(d)}</span>
                    </footer>
                </article>`;
            }

            const [ic, tone] = fileMetaIcon(d);
            return `<article data-draft-card="${id}" class="flex items-center gap-2 overflow-hidden rounded-3xl bg-mantle py-3.5 pr-2.5 pl-4 ${ring} ${dim}">
                <button type="button" aria-label="Open ${ui.esc(d.title)}" data-action="draft-open" data-id="${id}" class="flex min-w-0 flex-1 items-center gap-3 rounded-2xl text-left ${ui.cls.focus}">
                    ${ui.tile(ic, tone, 'md')}
                    <span class="min-w-0 flex-1">
                        <span class="flex items-center gap-1.5 text-sm font-medium text-text">${d.pinned ? '<i data-icon="pin" class="size-3.5 shrink-0 text-mauve"></i>' : ''}<span data-tip="${ui.esc(d.title)}" data-tip-truncate class="${ui.cls.rowText}">${ui.esc(d.title)}</span></span>
                        <span class="mt-0.5 block truncate text-xs text-overlay1 tabular-nums">${fmtSize(d.size)} · ${fmtAge(d.updatedAt || d.createdAt)}${exp ? ` · ${expirySpan}` : ''}</span>
                    </span>
                </button>
                <span class="flex shrink-0 items-center">${pages.dashboard.actionsFor(d)}</span>
            </article>`;
        },

        mountMasonry(container, items, cols, wireCards, feedObs) {
            const grid = document.createElement('div');
            let colEls;
            if (cols <= 1) {
                grid.className = 'flex flex-col gap-4';
                colEls = [grid];
            } else {
                const gridCls = { 2: 'grid-cols-2', 3: 'grid-cols-3', 4: 'grid-cols-4' }[cols] || 'grid-cols-3';
                grid.className = `grid ${gridCls} items-start gap-4`;
                colEls = Array.from({ length: cols }, () => {
                    const col = document.createElement('div');
                    col.className = 'flex min-w-0 flex-col gap-4';
                    grid.appendChild(col);
                    return col;
                });
            }
            container.appendChild(grid);

            const weights = new Array(colEls.length).fill(0);
            const batchSize = 40;
            let offset = 0;
            let sentinel = null;

            const appendBatch = () => {
                const slice = items.slice(offset, offset + batchSize);
                if (!slice.length) return;
                offset += slice.length;
                const added = [];
                for (const d of slice) {
                    let target = 0;
                    for (let i = 1; i < weights.length; i++) {
                        if (weights[i] < weights[target]) target = i;
                    }
                    colEls[target].insertAdjacentHTML('beforeend', pages.dashboard.cardHtml(d));
                    added.push(colEls[target].lastElementChild);
                    weights[target] += cardWeight(d);
                }
                added.forEach(wireCards);
                if (offset >= items.length && sentinel) {
                    feedObs.unobserve(sentinel);
                    sentinel.remove();
                    sentinel = null;
                }
            };

            appendBatch();
            if (offset < items.length) {
                sentinel = document.createElement('div');
                sentinel.className = 'h-px';
                sentinel._more = appendBatch;
                container.appendChild(sentinel);
                feedObs.observe(sentinel);
            }
        },

        drawBody() {
            const root = pages.dashboard.root;
            if (!root) return;
            pages.dashboard.cardObserver?.disconnect();
            pages.dashboard.cardObserver = null;
            pages.dashboard.feedObserver?.disconnect();
            pages.dashboard.feedObserver = null;
            pages.dashboard.drawBulkBar();
            const host = root.querySelector('[data-drafts-body]');
            const feed = root.querySelector('[data-dash-feed]');
            const cols = pages.dashboard.cols || columnCountFor(feed.clientWidth);
            const gridCls = { 1: 'grid-cols-1', 2: 'grid-cols-2', 3: 'grid-cols-3', 4: 'grid-cols-4' }[cols] || 'grid-cols-3';

            if (state.draftsStatus === 'loading') {
                host.innerHTML = `<div class="grid ${gridCls} gap-4">${Array.from({ length: 6 }, () => `<div class="flex flex-col gap-2.5 rounded-3xl bg-mantle p-4">
                    ${ui.skeleton('h-4 w-1/2')}${ui.skeleton('h-3 w-full')}${ui.skeleton('h-3 w-4/5')}${ui.skeleton('h-3 w-2/3')}
                    <div class="mt-4 flex justify-between">${ui.skeleton('h-3 w-24')}${ui.skeleton('h-3 w-12')}</div>
                </div>`).join('')}</div>`;
                return;
            }
            if (state.draftsStatus === 'error') {
                host.innerHTML = ui.banner({
                    tone: 'red',
                    icon: 'circle-alert',
                    title: 'Could not load items',
                    body: ui.esc(state.draftsError),
                    actions: ui.button('Retry', { icon: 'rotate-cw', size: 'sm', action: 'drafts-retry' }),
                });
                ui.icons(host);
                return;
            }

            const { live, expired } = pages.dashboard.partitioned();

            if (!live.length && (!expired.length || !state.showExpired)) {
                const expiredNotice = expired.length
                    ? ui.button(`Show ${expired.length} expired`, { size: 'sm', action: 'dash-toggle-expired' })
                    : '';
                host.innerHTML = ui.empty({
                    icon: state.draftQuery ? 'search-x' : 'inbox',
                    title: state.draftQuery ? 'No matching items' : 'Nothing shared yet',
                    hint: state.draftQuery ? `Nothing matches <span class="font-mono text-subtext0">${ui.esc(state.draftQuery)}</span>.` : 'Write a snippet or drop files anywhere on the page.',
                    action: expiredNotice,
                });
                ui.icons(host);
                return;
            }

            const byId = new Map(state.drafts.map((d) => [d.id, d]));
            const cardObs = new IntersectionObserver((entries) => {
                entries.forEach((entry) => {
                    if (!entry.isIntersecting) return;
                    const box = entry.target;
                    cardObs.unobserve(box);
                    if (box.dataset.mdRendered) return;
                    box.dataset.mdRendered = '1';
                    const d = byId.get(box.dataset.mdCard);
                    if (d) md.render(box, d.content, { draftId: d.id, compact: true, mermaidOn: false });
                });
            }, { root: feed, rootMargin: '300px 0px' });
            pages.dashboard.cardObserver = cardObs;

            const feedObs = new IntersectionObserver((entries) => {
                entries.forEach((entry) => {
                    if (entry.isIntersecting) entry.target._more?.();
                });
            }, { root: feed, rootMargin: '400px 0px' });
            pages.dashboard.feedObserver = feedObs;

            const wireCards = (node) => {
                if (!node) return;
                ui.icons(node);
                node.querySelectorAll('video[data-video-thumb]').forEach((v) => {
                    v.addEventListener('loadedmetadata', () => {
                        if (!Number.isFinite(v.duration) || v.duration <= 0) return;
                        const dur = v.parentElement?.querySelector('[data-video-dur]');
                        if (dur) dur.textContent = ui.clock(v.duration);
                    }, { once: true });
                });
                node.querySelectorAll('[data-md-card]:not([data-md-rendered])').forEach((box) => cardObs.observe(box));
            };

            host.innerHTML = '';
            if (live.length) pages.dashboard.mountMasonry(host, live, cols, wireCards, feedObs);
            if (expired.length) {
                host.insertAdjacentHTML('beforeend', `<div data-expired-divider class="${live.length ? 'mt-6' : 'mt-1'} flex items-center gap-3">
                    <span class="h-px flex-1 bg-surface1"></span>
                    <span class="flex items-center gap-1.5 text-xs text-overlay1">
                        <i data-icon="clock" class="size-3.5"></i>
                        <span>${expired.length} expired ${expired.length === 1 ? 'item' : 'items'}</span>
                        ${ui.button(state.showExpired ? 'Hide' : 'Show', { variant: 'ghost', size: 'sm', action: 'dash-toggle-expired' })}
                    </span>
                    <span class="h-px flex-1 bg-surface1"></span>
                </div>`);
                ui.icons(host.lastElementChild);
                if (state.showExpired) {
                    const sec = document.createElement('section');
                    sec.dataset.expiredSection = '';
                    sec.setAttribute('aria-label', 'Expired items');
                    sec.className = 'mt-4';
                    host.appendChild(sec);
                    pages.dashboard.mountMasonry(sec, expired, cols, wireCards, feedObs);
                }
            }
            ui.cursor.resolveAt();
        },

        drawTasks() {
            const root = pages.dashboard.root;
            if (!root) return;
            const open = state.tasks.filter((t) => !t.done);
            const done = state.tasks.filter((t) => t.done);

            const countHost = root.querySelector('[data-tasks-count]');
            const clearHost = root.querySelector('[data-tasks-clear]');
            const badge = root.querySelector('[data-tasks-badge]');
            const list = root.querySelector('[data-tasks-list]');

            countHost.innerHTML = ui.count(open.length, open.length ? 'mauve' : 'neutral');
            clearHost.innerHTML = done.length ? ui.button('Clear done', { variant: 'ghost', size: 'sm', action: 'tasks-clear-done' }) : '';
            if (badge) {
                badge.hidden = open.length === 0;
                badge.textContent = String(open.length);
            }

            if (!state.tasks.length) {
                list.innerHTML = ui.empty({ icon: 'list-todo', title: 'No tasks yet', hint: 'Add quick reminders above.', fill: false });
                ui.icons(root.querySelector('[data-tasks-panel]'));
                return;
            }

            const row = (t) => `<li class="flex items-start gap-2 rounded-2xl px-2.5 py-2 transition-colors hover:bg-surface0/50">
                <button type="button" role="checkbox" aria-checked="${Boolean(t.done)}" aria-label="${ui.esc(t.text)}" data-action="task-toggle" data-id="${ui.esc(t.id)}" class="group/check -my-1.5 -ml-1.5 grid size-8 shrink-0 place-items-center rounded-full ${ui.cls.focus}">
                    <span class="grid size-5 place-items-center rounded-full transition-colors ${t.done ? 'bg-green text-crust' : 'bg-surface1 group-hover/check:bg-surface2'}">${t.done ? '<i data-icon="check" class="size-3.5" stroke-width="3"></i>' : ''}</span>
                </button>
                <span class="min-w-0 flex-1 text-sm leading-5 break-words ${t.done ? 'text-overlay0 line-through' : 'text-text'}">${ui.esc(t.text)}</span>
                <span class="-my-1.5 -mr-1.5 inline-flex shrink-0">${ui.iconButton('x', { tip: 'Delete task', size: 'sm', variant: 'danger', action: 'task-delete', attrs: `data-id="${ui.esc(t.id)}"` })}</span>
            </li>`;

            const dividerRow = open.length && done.length ? '<li aria-hidden="true" class="mx-2.5 my-1.5 h-px bg-surface0"></li>' : '';
            list.innerHTML = `<ul class="flex flex-col gap-0.5">${open.map(row).join('')}${dividerRow}${done.map(row).join('')}</ul>`;
            ui.icons(root.querySelector('[data-tasks-panel]'));
            ui.cursor.resolveAt();
        },
    },

    resources: {
        nav: ['Resources', 'library'],
        away: null,
        root: null,

        render() {
            if (!canRead()) {
                return `<div class="flex h-full min-h-0 flex-col">${pageHead('Resources')}<div class="${ui.cls.panel} flex-1">${ui.empty({ icon: 'lock', title: 'No workspace access', hint: 'Ask the admin to grant you read or write access.' })}</div></div>`;
            }
            return `<div class="flex h-full min-h-0 flex-col">
                ${pageHead('Resources')}
                <div class="flex min-h-0 flex-1">
                    <nav data-scroll="lane" data-path-tree aria-label="Paths" class="mr-4 min-h-0 w-60 shrink-0 overflow-y-auto pb-2 max-md:hidden"></nav>
                    <section class="flex min-w-0 flex-1 flex-col rounded-3xl bg-mantle">
                        <header data-bar class="flex shrink-0 flex-wrap items-center gap-2 px-3 pt-3 pb-2 sm:px-4">
                            <div class="flex min-w-0 items-center gap-2 max-md:hidden">
                                <h2 data-res-title class="truncate font-display text-lg font-medium text-text">All resources</h2>
                                <span data-res-count></span>
                            </div>
                            <span data-res-path-pick class="md:hidden max-md:mr-auto"></span>
                            <span class="min-w-44 max-w-xs flex-1 md:ml-auto max-md:order-last max-md:max-w-none max-md:basis-full">${ui.search({ name: 'res-q', placeholder: 'Search resources...', value: state.resQuery, shortcut: ['/'] })}</span>
                            ${ui.select({
                                name: 'res-health',
                                value: state.resHealth,
                                pill: true,
                                size: 'sm',
                                collapse: true,
                                icon: 'list-filter',
                                options: [
                                    { value: 'all', label: 'All health', icon: 'list-filter' },
                                    { value: 'healthy', label: 'Healthy', dot: 'green' },
                                    { value: 'unhealthy', label: 'Unhealthy', dot: 'red' },
                                    { value: 'unknown', label: 'Pending', dot: 'overlay0' },
                                ],
                            })}
                            ${canWrite() ? ui.button('Add resource', { icon: 'plus', variant: 'primary', size: 'sm', collapse: true, action: 'res-new' }) : ''}
                        </header>
                        <div data-scroll="lane" data-res-body class="min-h-0 flex-1 overflow-y-auto px-2 pb-2"></div>
                    </section>
                </div>
            </div>`;
        },

        async mount(el) {
            if (!canRead()) return;
            pages.resources.root = el;
            pages.resources.away = new AbortController();
            const { signal } = pages.resources.away;

            el.addEventListener('ui-change', (e) => {
                if (e.detail.name === 'res-q') { state.resQuery = e.detail.value; pages.resources.drawList(); }
                else if (e.detail.name === 'res-health') { state.resHealth = e.detail.value; pages.resources.drawList(); }
                else if (e.detail.name === 'res-path') { state.resPath = e.detail.value; pages.resources.drawTree(); pages.resources.drawList(); }
            });

            el.addEventListener('click', (e) => {
                const toggle = e.target.closest('[data-res-toggle]');
                if (toggle) {
                    const p = toggle.dataset.resToggle;
                    if (state.resOpen.has(p)) state.resOpen.delete(p);
                    else state.resOpen.add(p);
                    pages.resources.drawTree();
                    return;
                }
                const btn = e.target.closest('[data-res-path]');
                if (!btn) return;
                state.resPath = btn.dataset.resPath;
                if (btn.dataset.hasChildren === 'true') state.resOpen.add(state.resPath);
                pages.resources.drawTree();
                pages.resources.drawList();
            });

            document.addEventListener('keydown', (e) => {
                if (e.key === '/' && !e.metaKey && !e.ctrlKey && !ui.modal.stack.length && !e.target.closest?.(TEXT_FIELD)) {
                    e.preventDefault();
                    el.querySelector('[data-name="res-q"]')?.focus();
                }
            }, { signal });

            await pages.resources.load();
        },

        leave() {
            pages.resources.away?.abort();
            pages.resources.away = null;
            pages.resources.listObserver?.disconnect();
            pages.resources.listObserver = null;
            pages.resources.root = null;
        },

        async load({ silent = false } = {}) {
            if (!silent) {
                state.linksStatus = 'loading';
                pages.resources.drawList();
            }
            try {
                state.links = await api('/api/links');
                state.linksStatus = 'ready';
            } catch (err) {
                if (!silent) {
                    state.linksStatus = 'error';
                    state.linksError = err.message;
                }
            }
            pages.resources.drawTree();
            pages.resources.drawList();
        },

        buildTree() {
            const root = { name: '', path: [], count: 0, children: new Map() };
            state.links.forEach((l) => {
                root.count++;
                let node = root;
                (l.path?.length ? l.path : ['Uncategorized']).forEach((seg) => {
                    if (!node.children.has(seg)) node.children.set(seg, { name: seg, path: [...node.path, seg], count: 0, children: new Map() });
                    node = node.children.get(seg);
                    node.count++;
                });
            });
            return root;
        },

        drawTree() {
            const root = pages.resources.root;
            if (!root) return;
            const nav = root.querySelector('[data-path-tree]');
            const tree = pages.resources.buildTree();
            const hasPath = (pathStr) => {
                if (!pathStr) return true;
                let node = tree;
                for (const seg of pathStr.split('/')) {
                    if (!node.children.has(seg)) return false;
                    node = node.children.get(seg);
                }
                return true;
            };
            if (state.resPath && !hasPath(state.resPath)) {
                const parts = state.resPath.split('/');
                while (parts.length && !hasPath(parts.join('/'))) parts.pop();
                state.resPath = parts.join('/');
            }
            if (state.resPath) {
                const segs = state.resPath.split('/');
                for (let i = 1; i < segs.length; i++) state.resOpen.add(segs.slice(0, i).join('/'));
            }

            const row = (label, pathStr, count, depth, { icon = 'folder', hasChildren = false, open = false } = {}) => {
                const on = state.resPath === pathStr;
                const chev = hasChildren
                    ? `<button type="button" aria-label="${open ? 'Collapse' : 'Expand'} ${ui.esc(label)}" data-res-toggle="${ui.esc(pathStr)}" class="grid size-6 shrink-0 place-items-center rounded-lg text-overlay1 transition-colors hover:bg-surface1 hover:text-text ${ui.cls.focus}"><i data-icon="${open ? 'chevron-down' : 'chevron-right'}" class="size-3.5"></i></button>`
                    : '';
                return `<div style="padding-left:${(hasChildren ? 6 : 12) + depth * 16}px" class="flex h-9 w-full items-center gap-1 rounded-xl pr-3 transition-colors ${on ? 'bg-surface0 text-text' : 'text-subtext0 hover:bg-surface0/50 hover:text-text'}">
                    ${chev}
                    <button type="button" data-res-path="${ui.esc(pathStr)}" data-has-children="${hasChildren}" class="flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-xl text-left text-sm ${ui.cls.focus}">
                        <i data-icon="${icon}" class="size-4 shrink-0 ${on ? 'text-mauve' : 'text-overlay1'}"></i>
                        <span class="min-w-0 flex-1 truncate">${ui.esc(label)}</span>
                        ${ui.count(count, on ? 'mauve' : 'neutral')}
                    </button>
                </div>`;
            };
            const walk = (node, depth) => [...node.children.values()]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((child) => {
                    const p = child.path.join('/');
                    const hasChildren = child.children.size > 0;
                    const open = hasChildren && state.resOpen.has(p);
                    return `${row(child.name, p, child.count, depth, { hasChildren, open })}${open ? walk(child, depth + 1) : ''}`;
                }).join('');
            nav.innerHTML = `<p class="${ui.cls.group}">Paths</p>${row('All resources', '', tree.count, 0, { icon: 'library' })}${walk(tree, 0)}`;
            ui.icons(nav);

            const flat = (node) => [...node.children.values()].sort((a, b) => a.name.localeCompare(b.name)).flatMap((c) => [{ value: c.path.join('/'), label: c.path.join(' / ') }, ...flat(c)]);
            const pick = root.querySelector('[data-res-path-pick]');
            pick.innerHTML = ui.select({ name: 'res-path', value: state.resPath, pill: true, size: 'sm', icon: 'folder', options: [{ value: '', label: 'All resources', icon: 'library' }, ...flat(tree)] });
            ui.icons(pick);
        },

        drawList() {
            const root = pages.resources.root;
            if (!root) return;
            pages.resources.listObserver?.disconnect();
            pages.resources.listObserver = null;
            const body = root.querySelector('[data-res-body]');
            const titleEl = root.querySelector('[data-res-title]');
            const countEl = root.querySelector('[data-res-count]');

            if (state.linksStatus === 'loading') {
                body.innerHTML = `<div class="flex flex-col gap-2 p-2">${Array.from({ length: 7 }, () => `<div class="flex items-center gap-3 rounded-2xl bg-surface0/50 p-3">${ui.skeleton('size-5 !rounded-full shrink-0')}<div class="flex flex-1 flex-col gap-2">${ui.skeleton('h-3.5 w-2/5')}${ui.skeleton('h-3 w-3/4')}</div>${ui.skeleton('h-3 w-24 max-md:hidden')}</div>`).join('')}</div>`;
                return;
            }
            if (state.linksStatus === 'error') {
                body.innerHTML = `<div class="p-3">${ui.banner({
                    tone: 'red',
                    icon: 'circle-alert',
                    title: 'Could not load resources',
                    body: ui.esc(state.linksError),
                    actions: ui.button('Retry', { icon: 'rotate-cw', size: 'sm', action: 'res-retry' }),
                })}</div>`;
                ui.icons(body);
                return;
            }

            const q = state.resQuery.trim().toLowerCase();
            const list = state.links.filter((l) => {
                const pathStr = (l.path || ['Uncategorized']).join('/');
                if (!q && state.resPath && pathStr !== state.resPath && !pathStr.startsWith(`${state.resPath}/`)) return false;
                const st = (l.health?.status || 'unknown').toLowerCase();
                if (state.resHealth !== 'all' && st !== state.resHealth) return false;
                if (!q) return true;
                return `${l.name} ${l.description} ${l.url} ${pathStr}`.toLowerCase().includes(q);
            });

            titleEl.textContent = q ? 'Search results' : (state.resPath || 'All resources');
            countEl.innerHTML = ui.count(list.length, 'neutral');

            if (!list.length) {
                body.innerHTML = ui.empty({
                    icon: q ? 'search-x' : 'library',
                    title: q ? 'No matching resources' : 'No resources here',
                    hint: q ? `Nothing matches <span class="font-mono text-subtext0">${ui.esc(state.resQuery)}</span>.` : 'Add a link to this path.',
                    action: q || !canWrite() ? '' : ui.button('Add resource', { icon: 'plus', variant: 'primary', size: 'sm', action: 'res-new' }),
                });
                ui.icons(body);
                return;
            }

            const rowHtml = (l) => {
                const st = (l.health?.status || 'unknown').toLowerCase();
                const [hIcon, hTone, hTip] = st === 'unhealthy'
                    ? ['triangle-alert', 'text-red', l.health?.error || 'Unhealthy']
                    : st === 'healthy'
                        ? ['circle-check', 'text-green', `Healthy (${l.health?.statusCode || 200})`]
                        : ['circle-help', 'text-overlay1', 'Not checked yet'];
                const pathStr = (l.path || ['Uncategorized']).join(' / ');
                return `<li class="group flex items-center gap-3 rounded-2xl px-3 py-2.5 transition-colors hover:bg-surface0/50">
                    <span data-tip="${ui.esc(hTip)}" class="grid size-6 shrink-0 place-items-center ${hTone}"><i data-icon="${hIcon}" class="size-4"></i></span>
                    <a href="${ui.esc(safeURL(l.url))}" target="_blank" rel="noopener" class="min-w-0 flex-1 ${ui.cls.focus} rounded-lg">
                        <span class="flex items-center gap-2">
                            <span class="min-w-0 ${ui.cls.rowText} text-sm font-medium text-text group-hover:text-mauve transition-colors">${ui.esc(l.name || l.url)}</span>
                            ${(!state.resPath || q) ? `<span class="shrink-0 max-sm:hidden">${ui.chip(pathStr, { mono: true })}</span>` : ''}
                        </span>
                        <span class="mt-0.5 block ${ui.cls.rowText} text-xs text-subtext0">${ui.esc(l.description || l.url)}</span>
                    </a>
                    <span class="shrink-0 font-mono text-xs text-overlay1 max-md:hidden">${ui.esc(hostOf(l.url))}</span>
                    <span class="flex shrink-0 items-center gap-1">
                        ${ui.iconButton('copy', { tip: 'Copy URL', size: 'sm', action: 'copy-res-url', attrs: `data-url="${ui.esc(l.url)}"` })}
                        ${ui.iconButton('ellipsis', { tip: 'Actions', size: 'sm', action: 'res-menu', attrs: `data-id="${ui.esc(l.id)}"` })}
                    </span>
                </li>`;
            };

            body.innerHTML = '<ul data-res-list class="flex flex-col gap-0.5"></ul>';
            const ul = body.firstElementChild;
            const batchSize = 60;
            let offset = 0;
            let sentinel = null;

            const appendBatch = () => {
                const slice = list.slice(offset, offset + batchSize);
                if (!slice.length) return;
                offset += slice.length;
                const tpl = document.createElement('template');
                tpl.innerHTML = slice.map(rowHtml).join('');
                ui.icons(tpl.content);
                ul.appendChild(tpl.content);
                if (offset >= list.length && sentinel) {
                    pages.resources.listObserver?.unobserve(sentinel);
                    sentinel.remove();
                    sentinel = null;
                }
            };

            appendBatch();
            if (offset < list.length) {
                sentinel = document.createElement('div');
                sentinel.className = 'h-px';
                body.appendChild(sentinel);
                pages.resources.listObserver = new IntersectionObserver((entries) => {
                    if (entries.some((e) => e.isIntersecting)) appendBatch();
                }, { root: body, rootMargin: '300px 0px' });
                pages.resources.listObserver.observe(sentinel);
            }
            ui.cursor.resolveAt();
        },
    },

    settings: {
        nav: ['Settings', 'settings-2'],
        root: null,

        render() {
            const row = (label, control, hint = '') => `<div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2"><div class="min-w-0"><p class="text-sm text-text">${label}</p>${hint}</div>${control}</div>`;
            const transfer = (name) => `<div class="flex gap-2">${ui.button('Export', { icon: 'download', size: 'sm', action: `export-${name}` })}${canWrite() ? ui.fileButton({ name: `import-${name}`, label: 'Import', icon: 'upload', accept: '.json', size: 'sm' }) : ''}</div>`;
            const panel = (title, body, { span = '', headRight = '' } = {}) => `<section class="${ui.cls.panel} flex min-w-0 flex-col gap-3 p-5 ${span}"><header class="flex items-center gap-2"><h2 class="font-display text-[16px] font-medium text-text">${title}</h2>${headRight ? `<span class="ml-auto flex items-center gap-2">${headRight}</span>` : ''}</header><div class="flex flex-col">${body}</div></section>`;
            const permChip = state.me?.perm === 'read' ? ui.chip('Read only', { tone: 'blue' }) : state.me?.perm === '' ? ui.chip('No access', { tone: 'peach' }) : '';
            const bar = `<span class="flex items-center gap-2 text-sm text-overlay1"><i data-icon="user-round" class="size-4"></i><span class="font-mono text-text">${ui.esc(state.me?.username || '')}</span>${permChip}</span><span class="ml-auto">${ui.button('Sign out', { icon: 'log-out', variant: 'ghost', action: 'sign-out' })}</span>`;
            const panels = [
                panel('Preferences', `
                    ${row('Theme', ui.segmented({ name: 'set-theme', value: ui.theme.light() ? 'light' : 'dark', options: [{ value: 'dark', label: 'Dark', icon: 'moon' }, { value: 'light', label: 'Light', icon: 'sun' }] }))}
                    ${row('Custom cursor and caret', ui.toggle({ name: 'drawn-pointer', label: 'Custom cursor and caret', checked: ui.cursor.drawn }))}`),
                ...(canRead() ? [panel('Backup', `
                    ${row('Snippets & files', transfer('drafts'), '<p data-count="drafts" class="text-xs text-overlay1 tabular-nums"></p>')}
                    ${row('Resources', transfer('links'), '<p data-count="links" class="text-xs text-overlay1 tabular-nums"></p>')}`)] : []),
                panel('Password', passwordFormHtml()),
                panel('Two-factor', `<div data-mfa-box class="flex flex-col gap-3"></div>`),
                panel('Agent tokens', `<div data-tokens-box class="flex flex-col gap-1"></div>`, {
                    span: 'lg:col-span-2',
                    headRight: ui.button('New token', { icon: 'plus', variant: 'primary', size: 'sm', action: 'token-new' }),
                }),
            ];
            return `<div data-scroll="lane" class="-mr-3.5 h-full overflow-y-auto">${pageHead('Settings', bar)}<div class="grid items-start gap-4 lg:grid-cols-2">${panels.join('')}</div></div>`;
        },

        drawMFA() {
            renderMFABox(pages.settings.root?.querySelector('[data-mfa-box]'));
        },

        drawTokens() {
            const box = pages.settings.root?.querySelector('[data-tokens-box]');
            if (!box) return;
            if (!state.tokens.length) {
                box.innerHTML = ui.empty({ icon: 'key-round', title: 'No agent tokens', hint: 'Create a bearer token for scripts or agents.', fill: false });
                ui.icons(box);
                return;
            }
            box.innerHTML = `<ul class="flex flex-col gap-1">${state.tokens.map((t) => {
                const exp = t.expires ? (new Date(t.expires).getTime() <= Date.now()
                    ? ui.chip('Expired', { tone: 'red' })
                    : ui.chip(`Expires ${fmtShortDate(t.expires)}`)) : ui.chip('Never');
                return `<li class="flex flex-wrap items-center gap-x-3 gap-y-2 ${ui.cls.row} px-3 py-2.5">
                    <div class="min-w-0 flex-1">
                        <p class="truncate text-sm font-medium text-text">${ui.esc(t.name)}</p>
                        <p class="flex flex-wrap items-center gap-x-2 text-xs text-overlay1"><span class="font-mono">${ui.esc(t.prefix)}</span><span>Created ${ui.esc(fmtShortDate(t.created))}</span></p>
                    </div>
                    <div class="flex flex-wrap items-center gap-1.5">
                        ${t.scope === 'read' ? ui.chip('Read only', { tone: 'blue' }) : ''}
                        ${exp}
                    </div>
                    ${ui.iconButton('trash-2', { tip: 'Revoke token', variant: 'danger', size: 'sm', action: 'token-revoke', attrs: `data-id="${ui.esc(t.id)}"` })}
                </li>`;
            }).join('')}</ul>`;
            ui.icons(box);
        },

        async refreshAuth() {
            try {
                state.tokens = await api('/api/auth/tokens');
                pages.settings.drawMFA();
                pages.settings.drawTokens();
            } catch {}
        },

        leave() {
            pages.settings.root = null;
        },

        async mount(el) {
            pages.settings.root = el;
            pages.settings.drawMFA();
            bindPasswordForm(el.querySelector('[data-password-form]'));
            const counts = () => {
                const dEl = el.querySelector('[data-count="drafts"]');
                const lEl = el.querySelector('[data-count="links"]');
                if (!dEl || !lEl) return;
                const live = state.drafts.filter((d) => !isExpired(d));
                const bytes = live.filter((d) => d.kind === 'file').reduce((s, d) => s + (d.size || 0), 0);
                dEl.textContent = `${live.length} items · ${fmtSize(bytes)}`;
                lEl.textContent = `${state.links.length} links`;
            };
            el.addEventListener('ui-change', async (e) => {
                if (e.detail.name === 'set-theme') {
                    ui.theme.set(e.detail.value === 'light');
                } else if (e.detail.name === 'drawn-pointer') {
                    ui.cursor.set(e.detail.value);
                } else if (e.detail.name === 'import-drafts' || e.detail.name === 'import-links') {
                    const file = e.detail.value?.[0];
                    if (!file) return;
                    const isDrafts = e.detail.name === 'import-drafts';
                    try {
                        const text = await file.text();
                        const res = await api(isDrafts ? '/api/drafts/import' : '/api/links/import', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: text,
                        });
                        const [d, l] = await Promise.all([api('/api/drafts'), api('/api/links')]);
                        state.drafts = d;
                        state.links = l;
                        counts();
                        const n = res.imported || 0;
                        const noun = isDrafts ? (n === 1 ? 'snippet' : 'snippets') : (n === 1 ? 'link' : 'links');
                        ui.toast(`Imported ${n} ${noun}`, { kind: 'success', icon: 'file-check' });
                    } catch (err) {
                        if (!err.signedOut) ui.toast(err.message, { kind: 'error' });
                    }
                }
            });
            try {
                const reqs = [api('/api/auth/tokens')];
                if (canRead()) reqs.push(api('/api/drafts'), api('/api/links'));
                const res = await Promise.all(reqs);
                state.tokens = res[0];
                if (canRead()) {
                    state.drafts = res[1];
                    state.links = res[2];
                    counts();
                }
                pages.settings.drawTokens();
            } catch {}
        },
    },
};

const app = {
    current: null,
    signingOut: null,

    home() {
        return state.me?.admin ? 'admin-users' : 'dashboard';
    },

    async boot() {
        try {
            const res = await fetch('/api/auth/me');
            if (!res.ok) {
                await app.signedOut();
                return;
            }
            state.me = await res.json();
            const s = await api('/api/settings').catch(() => ({ defaultExpiry: 'never' }));
            state.settings = { defaultExpiry: s?.defaultExpiry || 'never' };
            if (!state.me.admin && canRead()) connectEvents();
            app.route();
        } catch {
            await app.signedOut();
        }
    },

    async enterApp() {
        const res = await fetch('/api/auth/me');
        if (!res.ok) {
            await app.signedOut();
            return;
        }
        state.me = await res.json();
        const s = await api('/api/settings').catch(() => ({ defaultExpiry: 'never' }));
        state.settings = { defaultExpiry: s?.defaultExpiry || 'never' };
        if (!state.me.admin && canRead()) connectEvents();
        else disconnectEvents();
        const dest = `#/${app.home()}`;
        if (location.hash === dest) app.route();
        else location.hash = dest;
    },

    signedOut() {
        if (app.signingOut) return app.signingOut;
        disconnectEvents();
        state.me = null;
        while (ui.modal.stack.length) ui.modal.stack.at(-1).close();
        ui.popover.close();
        app.signingOut = fetch('/api/auth/setup')
            .then((r) => (r.ok ? r.json() : { pending: false }))
            .catch(() => ({ pending: false }))
            .then(({ pending }) => {
                const target = pending ? '#/setup' : '#/login';
                if (location.hash === target) app.route();
                else location.hash = target;
            })
            .finally(() => { app.signingOut = null; });
        return app.signingOut;
    },

    route() {
        const [name] = location.hash.replace(/^#\/?/, '').split('/');
        const target = pages[name] ? name : app.home();
        if (!state.me && !pages[target].bare) {
            app.signedOut();
            return;
        }
        if (state.me && pages[target].bare) {
            location.hash = `#/${app.home()}`;
            return;
        }
        if (state.me?.admin && !pages[target].admin) {
            location.hash = '#/admin-users';
            return;
        }
        if (state.me && !state.me.admin && pages[target].admin) {
            location.hash = '#/dashboard';
            return;
        }
        if (app.current) pages[app.current].leave?.();
        app.current = target;
        const bare = Boolean(pages[app.current].bare);
        const header = document.querySelector('body > header');
        header.hidden = bare;
        header.classList.toggle('hidden', bare);
        header.classList.toggle('flex', !bare);
        if (!bare) header.querySelector('a')?.setAttribute('href', `#/${app.home()}`);
        const old = document.getElementById('view');
        const el = old.cloneNode(false);
        old.replaceWith(el);
        ui.popover.close();
        ui.tooltip.hide();
        el.innerHTML = pages[app.current].render();
        Promise.resolve(pages[app.current].mount?.(el)).catch((err) => {
            if (!err.signedOut) ui.toast(err.message, { kind: 'error' });
        });
        if (!bare) app.renderNav();
        ui.icons(el);
        ui.cursor.resolveAt();
    },

    renderNav() {
        const nav = document.getElementById('nav');
        const held = nav.contains(document.activeElement);
        const isAdmin = Boolean(state.me?.admin);
        nav.innerHTML = Object.entries(pages).filter(([, p]) => p.nav && Boolean(p.admin) === isAdmin).map(([key, p]) => {
            const on = app.current === key;
            const [label, icon] = p.nav;
            return `<a href="#/${key}" draggable="false" class="flex h-9 items-center gap-2 rounded-full px-2.5 text-sm whitespace-nowrap transition-colors sm:px-4 ${on ? 'bg-surface0 text-text' : 'text-overlay1 hover:text-text'}" ${on ? 'aria-current="page"' : `data-tip="${ui.esc(label)}" data-tip-collapse data-tip-side="bottom"`}><i data-icon="${icon}" class="size-4 ${on ? 'text-mauve' : ''}"></i><span data-label class="${on ? 'max-sm:hidden' : 'max-xl:hidden'}">${ui.esc(label)}</span></a>`;
        }).join('');
        ui.icons(nav);
        if (held) nav.querySelector('[aria-current]')?.focus();
    },
};

const syncMFAViews = () => {
    pages.settings.drawMFA();
    pages['admin-settings'].drawMFA();
};

ui.on('auth-back-login', () => { location.hash = '#/login'; });
ui.on('sign-out', async () => {
    try { await fetch('/api/auth/logout', { method: 'POST' }); } catch {}
    app.signedOut();
});
ui.on('mfa-setup', () => openMFASetupModal(syncMFAViews));
ui.on('mfa-remove', () => openMFARemoveModal(syncMFAViews));
ui.on('token-new', () => openNewTokenModal(() => pages.settings.refreshAuth()));
ui.on('token-revoke', async (b) => {
    const t = state.tokens.find((x) => x.id === b.dataset.id);
    if (!t) return;
    const ok = await ui.confirm({
        title: 'Revoke token?',
        message: `<span class="font-medium text-text">${ui.esc(t.name)}</span> (<span class="font-mono text-text">${ui.esc(t.prefix)}</span>) will stop working immediately.`,
        confirmLabel: 'Revoke',
        danger: true,
        icon: 'trash-2',
    });
    if (!ok) return;
    try {
        await api(`/api/auth/tokens/${encodeURIComponent(t.id)}`, { method: 'DELETE' });
        ui.toast('Token revoked', { icon: 'trash-2' });
        pages.settings.refreshAuth();
    } catch (err) {
        if (!err.signedOut) ui.toast(err.message, { kind: 'error' });
    }
});

ui.on('admin-user-new', () => openNewUserModal(() => pages['admin-users'].load()));
ui.on('admin-log-refresh', () => pages['admin-activity'].load());
ui.on('admin-token-revoke', async (b) => {
    const t = state.adminTokens.find((x) => x.id === b.dataset.id);
    if (!t) return;
    const ok = await ui.confirm({
        title: 'Revoke token?',
        message: `<span class="font-medium text-text">${ui.esc(t.name)}</span> owned by <span class="font-mono text-text">${ui.esc(t.owner || '')}</span> will stop working immediately.`,
        confirmLabel: 'Revoke',
        danger: true,
        icon: 'trash-2',
    });
    if (!ok) return;
    try {
        await api(`/api/admin/tokens/${encodeURIComponent(t.id)}`, { method: 'DELETE' });
        ui.toast('Token revoked', { icon: 'trash-2' });
        pages['admin-users'].load();
    } catch (err) {
        if (!err.signedOut) ui.toast(err.message, { kind: 'error' });
    }
});
ui.on('admin-user-menu', (b) => {
    const u = state.adminUsers.find((x) => x.id === b.dataset.id);
    if (!u) return;
    const items = [
        { icon: 'key-round', label: 'Reset password', onSelect: async () => {
            const ok = await ui.confirm({
                title: `Reset password for ${u.username}?`,
                message: 'A temporary password will be generated, any lockout cleared, and all active sessions ended.',
                confirmLabel: 'Reset password',
                icon: 'key-round',
            });
            if (!ok) return;
            try {
                const res = await api(`/api/admin/users/${encodeURIComponent(u.id)}/password`, { method: 'POST' });
                await pages['admin-users'].load();
                openSecretRevealModal({
                    title: `Temporary password for ${u.username}`,
                    icon: 'key-round',
                    banner: "Copy it now. It won't be shown again. The user must choose a new password at sign-in.",
                    secret: res.password,
                });
            } catch (err) {
                if (!err.signedOut) ui.toast(err.message, { kind: 'error' });
            }
        } },
        ...(u.totp ? [{ icon: 'shield-off', label: 'Reset two-factor', onSelect: async () => {
            const ok = await ui.confirm({
                title: `Reset two-factor for ${u.username}?`,
                message: 'Their authenticator secret will be cleared and they can enroll a new one later.',
                confirmLabel: 'Reset two-factor',
                icon: 'shield-off',
            });
            if (!ok) return;
            try {
                await api(`/api/admin/users/${encodeURIComponent(u.id)}/mfa`, { method: 'DELETE' });
                ui.toast(`Reset two-factor for ${u.username}`, { kind: 'success' });
                pages['admin-users'].load();
            } catch (err) {
                if (!err.signedOut) ui.toast(err.message, { kind: 'error' });
            }
        } }] : []),
        { icon: 'log-out', label: 'Revoke sessions', onSelect: async () => {
            try {
                await api(`/api/admin/users/${encodeURIComponent(u.id)}/sessions`, { method: 'DELETE' });
                ui.toast(`Revoked sessions for ${u.username}`, { kind: 'success' });
            } catch (err) {
                if (!err.signedOut) ui.toast(err.message, { kind: 'error' });
            }
        } },
        '-',
        { icon: 'trash-2', label: 'Delete user', danger: true, onSelect: async () => {
            const ok = await ui.confirm({
                title: `Delete ${u.username}?`,
                message: 'Their account, active sessions, agent tokens, and workspace membership will be permanently removed.',
                confirmLabel: 'Delete user',
                danger: true,
                icon: 'trash-2',
            });
            if (!ok) return;
            try {
                await api(`/api/admin/users/${encodeURIComponent(u.id)}`, { method: 'DELETE' });
                ui.toast(`Deleted ${u.username}`, { icon: 'trash-2' });
                pages['admin-users'].load();
            } catch (err) {
                if (!err.signedOut) ui.toast(err.message, { kind: 'error' });
            }
        } },
    ];
    ui.menu(b, items);
});

ui.on('md-copy', (b) => ui.copy(b.closest('.group').querySelector('code').textContent, b));
ui.on('md-retry', (b) => md.mermaid(b.closest('.markdown-body')));
ui.on('viewer-close', () => ui.modal.stack.at(-1)?.close());
ui.on('reader-zoom-in', () => reader.view?.increaseScale());
ui.on('reader-zoom-out', () => reader.view?.decreaseScale());
ui.on('reader-fit', () => {
    if (reader.view) reader.view.currentScaleValue = reader.view.currentScaleValue === 'page-width' ? 'page-fit' : 'page-width';
});
ui.on('reader-open', () => window.open(reader.currentSrc, '_blank', 'noopener'));
ui.on('vp-toggle', () => vp.toggle());
ui.on('vp-mute', () => { if (vp.el) vp.el.muted = !vp.el.muted; });
ui.on('vp-fullscreen', () => vp.fullscreen());
ui.on('vp-speed', (b) => {
    if (!vp.el) return;
    const pop = ui.popover.open(b, vp.rates.map((r) => `<button type="button" data-rate="${r}" class="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm tabular-nums transition-colors ${r === vp.el.playbackRate ? 'bg-surface0 text-text' : 'text-subtext0 hover:bg-surface0 hover:text-text'}"><span class="flex-1">${r}x</span>${r === vp.el.playbackRate ? '<i data-icon="check" class="size-4 text-mauve"></i>' : ''}</button>`).join(''), { align: 'end', width: 140 });
    pop.addEventListener('click', (e) => {
        const r = e.target.closest('[data-rate]');
        if (!r) return;
        vp.el.playbackRate = Number(r.dataset.rate);
        ui.popover.close();
        vp.wake();
    });
});

ui.on('composer-color', (b) => {
    const pop = ui.popover.open(b, `<div class="p-1.5">${ui.swatches({ name: 'composer-swatch', value: state.composerColor, colors: DRAFT_COLORS })}</div>`, { align: 'start', width: 220 });
    pop.addEventListener('ui-change', (e) => {
        if (e.detail.name !== 'composer-swatch') return;
        state.composerColor = e.detail.value;
        pages.dashboard.syncComposerColor();
        ui.popover.close();
    });
});

ui.on('tasks-toggle', () => {
    state.tasksOpen = !state.tasksOpen;
    pages.dashboard.syncTasksDrawer?.();
});
ui.on('tasks-close', () => {
    state.tasksOpen = false;
    pages.dashboard.syncTasksDrawer?.();
});
ui.on('task-submit', () => {
    pages.dashboard.root?.querySelector('[data-task-form]')?.requestSubmit();
});
ui.on('task-toggle', async (b) => {
    if (!canWrite()) return;
    const task = state.tasks.find((t) => t.id === b.dataset.id);
    if (!task) return;
    const prev = task.done;
    task.done = !prev;
    pages.dashboard.drawTasks();
    try {
        await api(`/api/tasks/${encodeURIComponent(task.id)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ done: task.done }),
        });
    } catch (err) {
        task.done = prev;
        pages.dashboard.drawTasks();
        ui.toast(err.message, { kind: 'error' });
    }
});
ui.on('task-delete', async (b) => {
    if (!canWrite()) return;
    const id = b.dataset.id;
    const prev = state.tasks.slice();
    state.tasks = state.tasks.filter((t) => t.id !== id);
    pages.dashboard.drawTasks();
    try {
        await api(`/api/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch (err) {
        state.tasks = prev;
        pages.dashboard.drawTasks();
        ui.toast(err.message, { kind: 'error' });
    }
});
ui.on('tasks-clear-done', async () => {
    if (!canWrite()) return;
    const prev = state.tasks.slice();
    state.tasks = state.tasks.filter((t) => !t.done);
    pages.dashboard.drawTasks();
    try {
        await api('/api/tasks/clear-done', { method: 'POST' });
    } catch (err) {
        state.tasks = prev;
        pages.dashboard.drawTasks();
        ui.toast(err.message, { kind: 'error' });
    }
});

ui.on('dash-toggle-expired', () => {
    state.showExpired = !state.showExpired;
    pages.dashboard.drawBody();
    if (state.showExpired) {
        requestAnimationFrame(() => pages.dashboard.root?.querySelector('[data-expired-section]')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    }
});

ui.on('copy-res-url', (b) => ui.copy(b.dataset.url, b));

ui.on('copy-url', (b) => ui.copy(b.dataset.url, b));

ui.on('copy-text', (b) => {
    const d = state.drafts.find((x) => x.id === b.dataset.id);
    if (d) ui.copy(d.content || d.title, b);
});

ui.on('drafts-retry', () => pages.dashboard.load());
ui.on('res-retry', () => pages.resources.load());
ui.on('res-new', () => openResourceModal(null));

ui.on('drafts-select-mode', () => {
    state.selecting = !state.selecting;
    if (!state.selecting) state.selected.clear();
    pages.dashboard.drawBody();
});

ui.on('drafts-select-all', () => {
    pages.dashboard.pruneSelection();
    const vis = pages.dashboard.visible();
    if (state.selected.size === vis.length) state.selected.clear();
    else vis.forEach((d) => state.selected.add(d.id));
    vis.forEach((d) => pages.dashboard.syncCardSelection(d.id));
    pages.dashboard.drawBulkBar();
});

ui.on('drafts-bulk-zip', async () => {
    const ids = [...state.selected];
    try {
        const res = await fetch('/api/drafts/zip', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
        if (res.status === 401) {
            app.signedOut();
            return;
        }
        if (!res.ok) {
            const raw = (await res.text()).trim();
            let msg = raw;
            try { msg = JSON.parse(raw).error || raw; } catch {}
            throw new Error(msg || `Download failed (${res.status})`);
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = Object.assign(document.createElement('a'), { href: url, download: 'shared-bundle.zip' });
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        ui.toast(`Downloaded ZIP with ${ids.length} item${ids.length > 1 ? 's' : ''}`, { kind: 'success', icon: 'archive' });
    } catch (err) {
        ui.toast(err.message, { kind: 'error' });
    }
});

ui.on('drafts-bulk-delete', async () => {
    const ids = [...state.selected];
    const ok = await ui.confirm({
        title: `Delete ${ids.length} item${ids.length > 1 ? 's' : ''}?`,
        message: 'Selected snippets and files will be permanently removed.',
        confirmLabel: 'Delete all',
        danger: true,
        icon: 'trash-2',
    });
    if (!ok) return;
    try {
        await api('/api/drafts/bulk-delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
        state.selected.clear();
        state.selecting = false;
        ui.toast(`Deleted ${ids.length} item${ids.length > 1 ? 's' : ''}`, { icon: 'trash-2' });
        await pages.dashboard.load();
    } catch (err) {
        ui.toast(err.message, { kind: 'error' });
    }
});

ui.on('draft-open', (b, e) => {
    if (e.target.closest('[data-action="draft-task"], a[href]')) return;
    const d = state.drafts.find((x) => x.id === b.dataset.id);
    if (!d) return;
    if (state.selecting) {
        if (state.selected.has(d.id)) state.selected.delete(d.id);
        else state.selected.add(d.id);
        pages.dashboard.syncCardSelection(d.id);
        pages.dashboard.drawBulkBar();
        return;
    }
    openDraftPreview(d);
});

const toggleMarkdownCheckbox = (content, targetIdx) => {
    const lines = String(content || '').split('\n');
    let fence = '';
    let idx = 0;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
        if (fenceMatch) {
            const mark = fenceMatch[1];
            if (!fence) fence = mark[0].repeat(mark.length);
            else if (mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = '';
            continue;
        }
        if (fence) continue;
        const m = line.match(/^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\](?:\s.*|$))$/);
        if (m) {
            if (idx === targetIdx) {
                lines[i] = `${m[1]}${m[2].trim() ? ' ' : 'x'}${m[3]}`;
                break;
            }
            idx++;
        }
    }
    return lines.join('\n');
};

ui.on('draft-task', async (box, e) => {
    e.stopPropagation();
    if (!canWrite()) return;
    const d = state.drafts.find((x) => x.id === box.dataset.draftId);
    if (!d) return;
    const prev = d.content;
    const updated = toggleMarkdownCheckbox(prev, Number(box.dataset.taskIndex));
    if (updated === prev) return;
    d.content = updated;
    try {
        await api(`/api/drafts/${encodeURIComponent(d.id)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: updated }),
        });
        const cardBox = document.querySelector(`[data-md-card="${CSS.escape(d.id)}"]`);
        if (cardBox) md.render(cardBox, updated, { draftId: d.id, compact: true, mermaidOn: false });
        const modalBody = document.querySelector('[data-snippet-rendered]');
        if (modalBody) await md.render(modalBody, updated, { draftId: d.id, mermaidOn: true });
        const sourceEl = document.querySelector('[data-snippet-source]');
        if (sourceEl) renderSnippetSource(sourceEl, updated);
    } catch (err) {
        d.content = prev;
        ui.toast(err.message, { kind: 'error' });
    }
});

ui.on('draft-menu', (b) => {
    const d = state.drafts.find((x) => x.id === b.dataset.id);
    if (!d) return;
    const copyItem = { icon: 'link-2', label: 'Copy direct URL', onSelect: () => { ui.copy(`${location.origin}/download/${d.id}`); ui.toast('Direct URL copied', { kind: 'success', icon: 'link-2' }); } };
    const items = canWrite() ? [
        d.kind === 'snippet'
            ? { icon: 'pencil', label: 'Edit', onSelect: () => openSnippetModal(d) }
            : { icon: 'pencil', label: 'Rename', onSelect: () => openRenameModal(d) },
        copyItem,
        { icon: 'clock', label: 'Set expiration', onSelect: () => openExpiryModal(d) },
        { icon: 'pin', label: d.pinned ? 'Unpin' : 'Pin to top', onSelect: async () => {
            try {
                await api(`/api/drafts/${encodeURIComponent(d.id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pinned: !d.pinned }) });
                await pages.dashboard.load();
            } catch (err) {
                ui.toast(err.message, { kind: 'error' });
            }
        } },
        '-',
        { icon: 'trash-2', label: 'Delete', danger: true, onSelect: () => deleteDraft(d) },
    ] : [copyItem];
    ui.menu(b, items);
});

ui.on('res-menu', (b) => {
    const l = state.links.find((x) => x.id === b.dataset.id);
    if (!l) return;
    const openItem = { icon: 'external-link', label: 'Open link', onSelect: () => window.open(safeURL(l.url), '_blank', 'noopener') };
    ui.menu(b, canWrite() ? [
        openItem,
        { icon: 'pencil', label: 'Edit', onSelect: () => openResourceModal(l) },
        { icon: 'refresh-cw', label: 'Check health', onSelect: async () => {
            ui.cursor.progress(true);
            try {
                const updated = await api(`/api/links/${encodeURIComponent(l.id)}/check`, { method: 'POST' });
                const h = updated.health || {};
                if (h.status === 'healthy') ui.toast(`Health check passed (${h.statusCode || 200})`, { kind: 'success' });
                else ui.toast(h.error || 'Health check failed', { kind: 'error', icon: 'triangle-alert' });
                await pages.resources.load({ silent: true });
            } catch (err) {
                ui.toast(err.message, { kind: 'error' });
            } finally {
                ui.cursor.progress(false);
            }
        } },
        '-',
        { icon: 'trash-2', label: 'Delete', danger: true, onSelect: async () => {
            const ok = await ui.confirm({ title: 'Delete resource?', message: `<span class="font-medium text-text">${ui.esc(l.name)}</span> will be removed from Resources.`, confirmLabel: 'Delete', danger: true, icon: 'trash-2' });
            if (!ok) return;
            try {
                await api(`/api/links/${encodeURIComponent(l.id)}`, { method: 'DELETE' });
                ui.toast('Resource deleted', { icon: 'trash-2' });
                await pages.resources.load();
            } catch (err) {
                ui.toast(err.message, { kind: 'error' });
            }
        } },
    ] : [openItem]);
});

const exportJSON = async (endpoint, filename) => {
    try {
        const data = await api(endpoint);
        const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
        const a = Object.assign(document.createElement('a'), { href: url, download: filename });
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        ui.toast(`Exported ${filename}`, { kind: 'success', icon: 'download' });
    } catch (err) {
        ui.toast(err.message, { kind: 'error' });
    }
};

ui.on('export-drafts', () => exportJSON('/api/drafts/export', 'shared-export.json'));
ui.on('export-links', () => exportJSON('/api/links/export', 'resources-export.json'));

let eventSource = null;
let eventAbort = null;

const disconnectEvents = () => {
    eventSource?.close();
    eventSource = null;
    eventAbort?.abort();
    eventAbort = null;
};

const connectEvents = () => {
    disconnectEvents();
    if (typeof EventSource === 'undefined') return;
    const es = new EventSource('/api/events');
    const abort = new AbortController();
    eventSource = es;
    eventAbort = abort;
    let checkingAuth = false;
    const dirty = { reset: false, drafts: false, tasks: false, links: false };
    const outOfSight = () => document.visibilityState !== 'visible' || ui.modal.stack.length > 0;
    const refreshSettings = () => api('/api/settings').then((s) => { state.settings = { defaultExpiry: s.defaultExpiry || 'never' }; }).catch(() => {});

    const refreshActive = () => {
        if (app.current === 'dashboard') {
            if (state.draftsStatus === 'ready') pages.dashboard.load({ silent: true });
            pages.dashboard.loadTasks();
        } else if (app.current === 'resources' && state.linksStatus === 'ready') {
            pages.resources.load({ silent: true });
        }
    };

    const flush = () => {
        if (outOfSight()) return;
        const { reset, drafts, tasks, links } = dirty;
        dirty.reset = dirty.drafts = dirty.tasks = dirty.links = false;
        if (reset) {
            refreshActive();
            return;
        }
        if (drafts && app.current === 'dashboard' && state.draftsStatus === 'ready') pages.dashboard.load({ silent: true });
        if (tasks && app.current === 'dashboard') pages.dashboard.loadTasks();
        if (links && app.current === 'resources' && state.linksStatus === 'ready') pages.resources.load({ silent: true });
    };

    document.addEventListener('visibilitychange', flush, { signal: abort.signal });
    document.addEventListener('ui-overlay-close', flush, { signal: abort.signal });

    es.onerror = () => {
        if (checkingAuth || !state.me) return;
        checkingAuth = true;
        fetch('/api/auth/me')
            .then((r) => { if (r.status === 401) app.signedOut(); })
            .catch(() => {})
            .finally(() => { checkingAuth = false; });
    };

    es.addEventListener('reset', () => {
        refreshSettings();
        if (outOfSight()) {
            dirty.reset = true;
            return;
        }
        refreshActive();
    });
    es.addEventListener('change', (e) => {
        let scope = '';
        try { scope = JSON.parse(e.data).scope; } catch {}
        if (scope && Date.now() - (lastLocalWrite[scope] || 0) < 400) return;
        if (scope === 'settings') {
            refreshSettings();
            return;
        }
        if (outOfSight()) {
            if (scope === 'drafts' || scope === 'tasks' || scope === 'links') dirty[scope] = true;
            return;
        }
        if (scope === 'drafts' && app.current === 'dashboard' && state.draftsStatus === 'ready') pages.dashboard.load({ silent: true });
        else if (scope === 'tasks' && app.current === 'dashboard') pages.dashboard.loadTasks();
        else if (scope === 'links' && app.current === 'resources' && state.linksStatus === 'ready') pages.resources.load({ silent: true });
    });
};

ui.initDelegation();
ui.tooltip.init();
ui.initScrollObserver();
ui.initFiles();
ui.cursor.init();
ui.caret.init();
window.addEventListener('hashchange', () => app.route());
window.addEventListener('themechange', () => pages[app.current]?.theme?.(document.getElementById('view')));
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
app.boot();

// ==UserScript==
// @name         Textlate — перевод выделенного текста на месте
// @namespace    https://github.com/David0O7/Textlate
// @version      0.8.1
// @description  Выделяешь текст — появляется значок перевода, жмёшь — выделенный текст заменяется переводом прямо на странице.
// @author       David007
// @homepageURL  https://github.com/David0O7/Textlate
// @supportURL   https://github.com/David0O7/Textlate/issues
// @updateURL    https://raw.githubusercontent.com/David0O7/Textlate/main/textlate-translate.user.js
// @downloadURL  https://raw.githubusercontent.com/David0O7/Textlate/main/textlate-translate.user.js
// @icon         data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%231a73e8'/%3E%3Ctext x='50%25' y='54%25' dominant-baseline='middle' text-anchor='middle' fill='%23fff' font-family='sans-serif' font-size='28' font-weight='bold'%3E%E6%96%87A%3C/text%3E%3C/svg%3E
// @match        *://*/*
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      translate.googleapis.com
// @connect      lingva.ml
// @connect      lingva.garudalinux.org
// @connect      libretranslate.com
// @connect      cdn.jsdelivr.net
// @connect      tessdata.projectnaptha.com
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    // ================== НАСТРОЙКИ ==================
    const CONFIG = {
        // Минимальная длина выделения, чтобы показывать значок
        minSelectionLength: 1,
        // Значок перевода
        iconText: '文A',
    };

    // Значения по умолчанию; меняются через меню Tampermonkey/ScriptCat:
    // «⚙️ Textlate — настройки»
    const DEFAULTS = {
        provider: 'google',      // 'google' | 'lingva' | 'libre'
        targetIfCyrillic: 'en',  // куда переводить, если исходник — кириллица
        targetIfOther: 'ru',     // куда переводить всё остальное
        lingvaInstance: 'https://lingva.ml',
        libreUrl: 'https://libretranslate.com',
        libreApiKey: '',
        imgBadgeMode: 'selection', // 'selection' — по выделению, 'hover' — по наведению, 'off'
        overlayStyle: 'outline',   // вид перевода на картинке: 'outline' | 'gray'
        ocrLang: 'eng',            // язык текста на картинках (для OCR)
        dictEnabled: true,         // словарь при наведении с зажатым Alt
        blacklist: [],             // сайты, где скрипт спит (домен на строку)
    };

    const LANGS = [
        ['ru', 'Русский'], ['en', 'English'], ['uk', 'Українська'],
        ['de', 'Deutsch'], ['fr', 'Français'], ['es', 'Español'],
        ['it', 'Italiano'], ['pt', 'Português'], ['zh-CN', '中文'],
        ['ja', '日本語'], ['ko', '한국어'], ['ar', 'العربية'],
        ['tr', 'Türkçe'], ['pl', 'Polski'],
    ];

    function loadSettings() {
        const s = Object.assign({}, DEFAULTS);
        try {
            if (typeof GM_getValue === 'function') {
                Object.assign(s, GM_getValue('settings', {}) || {});
            }
        } catch (e) { /* скриптовый движок без хранилища — работаем на дефолтах */ }
        return s;
    }
    let settings = loadSettings();

    function saveSettings() {
        try {
            if (typeof GM_setValue === 'function') GM_setValue('settings', settings);
        } catch (e) { /* ignore */ }
    }

    const OCR_LANGS = [
        ['eng', 'Английский'],
        ['chi_sim', 'Китайский (упрощ.)'],
        ['chi_sim+eng', 'Китайский + английский'],
        ['jpn', 'Японский'],
        ['kor', 'Корейский'],
        ['rus', 'Русский'],
        ['eng+rus', 'Английский + русский'],
    ];

    // Чёрный список: на этих сайтах скрипт полностью спит — кроме меню настроек.
    function isBlacklisted(pattern) {
        const host = location.hostname.toLowerCase().replace(/^www\./, '');
        const p = String(pattern || '').toLowerCase().trim()
            .replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
        return !!p && (host === p || host.endsWith('.' + p));
    }
    if ((settings.blacklist || []).some(isBlacklisted)) {
        if (typeof GM_registerMenuCommand === 'function') {
            GM_registerMenuCommand('⚙️ Textlate — настройки', openSettings);
        }
        return;
    }
    // ===============================================

    const CYRILLIC_RE = /[\u0400-\u04FF]/g;
    const LATIN_RE = /[A-Za-z]/g;

    let current = null; // { range, text, images, input }
    let icon = null;        // контейнер панели (перевод + озвучка + настройки)
    let iconTranslate = null;
    let iconSpeak = null;
    let iconSettings = null;
    let busy = false;

    // ---------- Вспомогательные ----------

    function detectTargetLang(text) {
        const cyr = (text.match(CYRILLIC_RE) || []).length;
        const lat = (text.match(LATIN_RE) || []).length;
        return cyr > lat ? settings.targetIfCyrillic : settings.targetIfOther;
    }

    function isEditable(el) {
        return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ||
               el.isContentEditable;
    }

    function getSelectionInfo() {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;

        const text = sel.toString().trim();
        const anchor = sel.anchorNode;
        const el = anchor && (anchor.nodeType === 3 ? anchor.parentElement : anchor);
        if (!el) return null;

        // Не мешаем внутри полей ввода, где выделение делает сам пользователь:
        // там всё равно работаем иначе (см. replaceInInput).
        const range = sel.getRangeAt(0).cloneRange();

        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
            if (text.length < CONFIG.minSelectionLength) return null;
            return { text, range: null, images: [], input: { el, start: el.selectionStart, end: el.selectionEnd } };
        }
        if (el.isContentEditable) {
            return null; // v1: в contenteditable не трогаем, чтобы не ломать редакторы
        }

        // Картинки, попавшие в выделение (в т.ч. если выделена только картинка)
        const images = [];
        if (settings.imgBadgeMode === 'selection') {
            const ca = range.commonAncestorContainer;
            const root = ca.nodeType === 3 ? ca.parentNode : ca;
            if (root && root.querySelectorAll) {
                for (const img of root.querySelectorAll('img')) {
                    if (img.naturalWidth >= 80 && img.naturalHeight >= 30 &&
                        range.intersectsNode(img)) {
                        images.push(img);
                    }
                }
            }
        }

        if (text.length < CONFIG.minSelectionLength && !images.length) return null;
        return { text, range, images, input: null };
    }

    // ---------- Значок ----------

    function makeIconBtn(text, title, marginLeft) {
        const b = document.createElement('div');
        b.textContent = text;
        b.title = title;
        Object.assign(b.style, {
            display: 'inline-block',
            padding: '2px 7px',
            background: '#1a73e8',
            color: '#fff',
            fontSize: '13px',
            fontWeight: '600',
            borderRadius: '6px',
            boxShadow: '0 2px 8px rgba(0,0,0,.35)',
            cursor: 'pointer',
            lineHeight: '1.4',
            marginLeft: marginLeft ? '5px' : '0',
        });
        b.addEventListener('mousedown', (e) => e.preventDefault()); // не сбрасывать выделение
        return b;
    }

    function ensureIcon() {
        if (icon) return icon;
        icon = document.createElement('div');
        icon.id = 'textlate-icon';
        Object.assign(icon.style, {
            position: 'fixed',
            zIndex: '2147483647',
            userSelect: 'none',
            display: 'none',
            alignItems: 'center',
            fontFamily: 'sans-serif',
        });
        iconTranslate = makeIconBtn(CONFIG.iconText, 'Перевести выделенное', false);
        iconSpeak = makeIconBtn('🔊', 'Озвучить выделенное', true);
        iconSettings = makeIconBtn('⚙️', 'Настройки Textlate', true);
        iconTranslate.addEventListener('click', onIconClick);
        iconSpeak.addEventListener('click', onSpeakClick);
        iconSettings.addEventListener('click', () => {
            hideIcon();
            openSettings();
        });
        icon.appendChild(iconTranslate);
        icon.appendChild(iconSpeak);
        icon.appendChild(iconSettings);
        document.documentElement.appendChild(icon);
        return icon;
    }

    function positionIcon() {
        if (!current) return hideIcon();
        const ic = ensureIcon();

        let x, y;
        if (current.input) {
            const r = current.input.el.getBoundingClientRect();
            x = r.left; y = r.top - 30;
        } else {
            const r = current.range.getBoundingClientRect();
            if (r.width === 0 && r.height === 0) return hideIcon();
            x = r.right + 6;
            y = r.top - 28;
        }

        ic.style.display = 'flex';
        const w = ic.offsetWidth || 100;
        const h = ic.offsetHeight || 26;

        // держим значок в пределах окна
        x = Math.min(Math.max(4, x), window.innerWidth - w - 4);
        y = Math.min(Math.max(4, y), window.innerHeight - h - 4);

        ic.style.left = x + 'px';
        ic.style.top = y + 'px';
    }

    function hideIcon() {
        if (icon) icon.style.display = 'none';
    }

    // ---------- События выделения ----------

    let selTimer = null;
    function refreshSelection() {
        current = getSelectionInfo();
        current ? positionIcon() : hideIcon();
    }

    window.addEventListener('mouseup', (e) => {
        if (icon && icon.contains(e.target)) return;
        clearTimeout(selTimer);
        setTimeout(refreshSelection, 10);
    }, true);

    document.addEventListener('selectionchange', () => {
        clearTimeout(selTimer);
        selTimer = setTimeout(refreshSelection, 200);
    });

    document.addEventListener('keyup', (e) => {
        // выделение с клавиатуры (Shift+стрелки, Ctrl+A)
        if (e.shiftKey || e.key === 'a' || e.key === 'A' || e.key === 'ф' || e.key === 'Ф') {
            refreshSelection();
        }
    });

    window.addEventListener('mousedown', (e) => {
        // клик мимо значка — прячем (сам значок защищён mousedown+preventDefault)
        if (icon && !icon.contains(e.target)) hideIcon();
    }, true);

    window.addEventListener('scroll', () => { hideIcon(); hideImageBadge(); hideDict(); }, true);
    window.addEventListener('blur', () => { hideIcon(); hideImageBadge(); hideDict(); });

    // Переводы и OCR-кеш живут только в оперативной памяти вкладки и так
    // освобождаются при её закрытии; на всякий случай чистим и явно.
    window.addEventListener('pagehide', () => {
        ocrCache.clear();
    });
    window.addEventListener('resize', hideIcon);

    // ---------- Перевод ----------

    // ---------- HTTP-обёртка ----------

    function getGmXhr() {
        if (typeof GM_xmlhttpRequest === 'function') return GM_xmlhttpRequest;
        if (typeof GM !== 'undefined' && typeof GM.xmlHttpRequest === 'function') {
            return GM.xmlHttpRequest.bind(GM);
        }
        return null;
    }

    function httpRequest(opts) {
        const gmXhr = getGmXhr();
        return new Promise((resolve, reject) => {
            if (gmXhr) {
                gmXhr(Object.assign({
                    method: 'GET',
                    timeout: 15000,
                    onload: (r) => (r.status >= 200 && r.status < 300)
                        ? resolve(r.responseText)
                        : reject(new Error('HTTP ' + r.status)),
                    onerror: () => reject(new Error('network error')),
                    ontimeout: () => reject(new Error('timeout')),
                }, opts));
            } else {
                fetch(opts.url, {
                    method: opts.method || 'GET',
                    headers: opts.headers,
                    body: opts.data,
                })
                    .then((r) => r.ok ? r.text() : Promise.reject(new Error('HTTP ' + r.status)))
                    .then(resolve)
                    .catch((e) => reject(e));
            }
        });
    }

    // ---------- Сервисы перевода ----------

    async function translateWithGoogle(text, target) {
        const url = 'https://translate.googleapis.com/translate_a/single' +
            '?client=gtx&sl=auto&tl=' + encodeURIComponent(target) +
            '&dt=t&q=' + encodeURIComponent(text);
        const data = JSON.parse(await httpRequest({ url }));
        const out = (data[0] || []).map((seg) => (seg && seg[0]) || '').join('');
        if (!out) throw new Error('Пустой ответ переводчика');
        return out;
    }

    async function translateWithLingva(text, target) {
        const base = (settings.lingvaInstance || DEFAULTS.lingvaInstance).replace(/\/+$/, '');
        const url = base + '/api/v1/auto/' + encodeURIComponent(target) + '/' + encodeURIComponent(text);
        const data = JSON.parse(await httpRequest({ url }));
        if (!data.translation) throw new Error('Пустой ответ переводчика');
        return data.translation;
    }

    async function translateWithLibre(text, target) {
        const base = (settings.libreUrl || DEFAULTS.libreUrl).replace(/\/+$/, '');
        const body = { q: text, source: 'auto', target: target, format: 'text' };
        if (settings.libreApiKey) body.api_key = settings.libreApiKey;
        const data = JSON.parse(await httpRequest({
            method: 'POST',
            url: base + '/translate',
            headers: { 'Content-Type': 'application/json' },
            data: JSON.stringify(body),
        }));
        if (!data.translatedText) {
            throw new Error(data.error || 'Пустой ответ переводчика');
        }
        return data.translatedText;
    }

    const PROVIDERS = {
        google: { name: 'Google', fn: translateWithGoogle },
        lingva: { name: 'Lingva', fn: translateWithLingva },
        libre:  { name: 'LibreTranslate', fn: translateWithLibre },
    };

    async function translateText(text, target) {
        const p = PROVIDERS[settings.provider] || PROVIDERS.google;
        return p.fn(text, target);
    }

    // ---------- Замена текста ----------

    function markSpan(translated, original) {
        const span = document.createElement('span');
        span.textContent = translated;
        span.dataset.textlateOriginal = original;
        span.title = 'Оригинал: ' + original + ' (клик — вернуть)';
        span.style.borderBottom = '1px dotted rgba(26,115,232,.45)';
        span.style.cursor = 'pointer';
        return span;
    }

    // Разбираем выделение на фрагменты по текстовым узлам, НЕ разрушая структуру
    // страницы: каждый фрагмент живёт внутри своего абзаца/заголовка и заменяется
    // на месте, так что блоки, отступы и линии между абзацами остаются целыми.
    function collectFragments(range) {
        const ca = range.commonAncestorContainer;
        const root = ca.nodeType === 3 ? ca.parentNode : ca;

        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
        const frags = [];
        let n;
        while ((n = walker.nextNode())) {
            if (!range.intersectsNode(n)) continue;
            const start = n === range.startContainer ? range.startOffset : 0;
            const end = n === range.endContainer ? range.endOffset : n.nodeValue.length;
            const text = n.nodeValue.slice(start, end);
            if (text.trim()) frags.push({ node: n, start, end, text });
        }
        return frags;
    }

    // Заменяем часть текстового узла: [до][перевод][после] — соседние узлы не трогаем.
    // Пробелы по краям фрагмента сохраняем отдельно: переводчик их съедает,
    // и без этого соседние слова «слипаются» («Наанглийский», «1.Заголовок»).
    function replaceFragment(frag, translated) {
        const node = frag.node;
        const parent = node.parentNode;
        if (!parent) return; // узел уже убран со страницы самим сайтом

        const lead = (frag.text.match(/^\s*/) || [''])[0];
        const tail = (frag.text.match(/\s*$/) || [''])[0];

        const frag2 = document.createDocumentFragment();
        if (frag.start > 0 || lead) {
            frag2.appendChild(document.createTextNode(
                node.nodeValue.slice(0, frag.start) + lead));
        }
        frag2.appendChild(markSpan(translated, frag.text.trim()));
        if (frag.end < node.nodeValue.length || tail) {
            frag2.appendChild(document.createTextNode(
                tail + node.nodeValue.slice(frag.end)));
        }
        parent.replaceChild(frag2, node);
    }

    function replaceInInput(info, translated) {
        const { el, start, end } = info;
        if (start == null || end == null) return;
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
            if (typeof el.setRangeText === 'function') {
                el.setRangeText(translated, start, end, 'select');
            } else {
                el.value = el.value.slice(0, start) + translated + el.value.slice(end);
            }
            el.dispatchEvent(new Event('input', { bubbles: true }));
        } else {
            // contenteditable-подобные (на будущее)
            document.execCommand('insertText', false, translated);
        }
    }

    async function runPool(items, limit, worker) {
        let idx = 0;
        const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
            while (idx < items.length) {
                const i = idx++;
                await worker(items[i], i);
            }
        });
        await Promise.all(runners);
    }

    // ---------- Клик по значку ----------

    async function onIconClick() {
        if (!current || busy) return;
        busy = true;
        const job = current;
        iconTranslate.textContent = '…';
        icon.style.opacity = '0.7';

        try {
            if (job.input) {
                const target = detectTargetLang(job.text);
                const translated = await translateText(job.text, target);
                replaceInInput(job.input, translated);
            } else if (job.range) {
                // Переводим и заменяем каждый фрагмент отдельно, чтобы блоки
                // страницы (абзацы, заголовки, их оформление) не разрушались.
                const frags = collectFragments(job.range);
                const target = frags.length ? detectTargetLang(job.text) : null;
                await runPool(frags, 4, async (f) => {
                    try {
                        const translated = await translateText(f.text.trim(), target);
                        replaceFragment(f, translated);
                    } catch (err) {
                        console.warn('[Textlate] фрагмент не переведён:', f.text.slice(0, 50), err);
                    }
                });
            }
            // Картинки, попавшие в выделение, переводим тоже
            for (const img of (job.images || [])) {
                try {
                    await translateImage(img);
                } catch (err) {
                    console.warn('[Textlate] картинка не переведена:', err);
                }
            }
            // восстанавливаем кнопку перевода (иначе остаётся «…» и полупрозрачной)
            iconTranslate.textContent = CONFIG.iconText;
            iconTranslate.style.background = '#1a73e8';
            iconTranslate.title = 'Перевести выделенное';
            icon.style.opacity = '1';
            hideIcon();
            current = null;
            window.getSelection().removeAllRanges();
        } catch (err) {
            console.error('[Textlate] ошибка перевода:', err);
            iconTranslate.textContent = '✕';
            iconTranslate.style.background = '#d93025';
            iconTranslate.title = 'Ошибка перевода: ' + err.message;
            setTimeout(() => {
                iconTranslate.style.background = '#1a73e8';
                icon.style.opacity = '1';
                iconTranslate.textContent = CONFIG.iconText;
                iconTranslate.title = 'Перевести выделенное';
            }, 1500);
        } finally {
            busy = false;
        }
    }

    // ---------- Озвучка выделенного (Google TTS) ----------
    // Работает без перевода: выделил — нажал 🔊 — услышал. Если текст уже
    // переведён, можно выделить перевод и озвучить его так же.

    let currentAudio = null;
    let speakAborted = false;
    let speakBusy = false;

    // Язык озвучки — язык самого текста (не цель перевода)
    function detectSourceLang(text) {
        if (/[\u3040-\u30FF]/.test(text)) return 'ja';
        if (/[\uAC00-\uD7AF]/.test(text)) return 'ko';
        if (/[\u4E00-\u9FFF]/.test(text)) return 'zh-CN';
        if (/[\u0600-\u06FF]/.test(text)) return 'ar';
        const cyr = (text.match(CYRILLIC_RE) || []).length;
        const lat = (text.match(LATIN_RE) || []).length;
        return cyr > lat ? 'ru' : 'en';
    }

    function splitTtsChunks(text, maxLen = 190) {
        const clean = text.replace(/\s+/g, ' ').trim();
        if (clean.length <= maxLen) return clean ? [clean] : [];
        const chunks = [];
        let rest = clean;
        while (rest.length > maxLen) {
            let cut = rest.lastIndexOf('. ', maxLen);
            if (cut < maxLen * 0.4) cut = rest.lastIndexOf(' ', maxLen);
            if (cut <= 0) cut = maxLen;
            chunks.push(rest.slice(0, cut + 1).trim());
            rest = rest.slice(cut + 1).trim();
        }
        if (rest) chunks.push(rest);
        return chunks;
    }

    function stopAudio() {
        speakAborted = true;
        if (currentAudio) {
            const a = currentAudio;
            currentAudio = null;
            try {
                a.pause();
                URL.revokeObjectURL(a.src);
            } catch (e) { /* ignore */ }
        }
    }

    function fetchTtsChunk(chunk, lang) {
        const url = 'https://translate.googleapis.com/translate_tts' +
            '?ie=UTF-8&client=gtx&tl=' + lang + '&q=' + encodeURIComponent(chunk);
        // ВАЖНО: Google отдаёт TTS только без постороннего Referer — браузерный
        // <audio src> и fetch шлют Referer страницы и получают 404 HTML
        // («Format error» / «Failed to fetch»). Поэтому качаем через GM-запрос
        // с Referer домена Google и играем из blob.
        const gmXhr = getGmXhr();
        return gmXhr
            ? new Promise((resolve, reject) => {
                gmXhr({
                    method: 'GET',
                    url: url,
                    headers: { Referer: 'https://translate.googleapis.com/' },
                    responseType: 'arraybuffer',
                    timeout: 20000,
                    onload: (r) => (r.status >= 200 && r.status < 300)
                        ? resolve(r.response)
                        : reject(new Error('HTTP ' + r.status)),
                    onerror: () => reject(new Error('network error')),
                    ontimeout: () => reject(new Error('timeout')),
                });
              })
            : fetch(url).then((r) => r.ok
                ? r.arrayBuffer()
                : Promise.reject(new Error('HTTP ' + r.status)));
    }

    async function speakText(text, onEnd, onStart) {
        stopAudio();
        speakAborted = false;
        const lang = detectSourceLang(text);
        const chunks = splitTtsChunks(text);
        let started = false;
        for (const chunk of chunks) {
            if (speakAborted) break;
            const buf = await fetchTtsChunk(chunk, lang);
            if (speakAborted) break;
            await new Promise((resolve, reject) => {
                const audio = new Audio(
                    URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' })));
                currentAudio = audio;
                audio.onended = () => {
                    if (currentAudio === audio) currentAudio = null;
                    try { URL.revokeObjectURL(audio.src); } catch (e) { /* ignore */ }
                    resolve();
                };
                audio.onerror = () => {
                    if (currentAudio === audio) currentAudio = null;
                    reject(new Error('Ошибка воспроизведения'));
                };
                audio.play().then(() => {
                    if (!started) {
                        started = true;
                        if (onStart) onStart();
                    }
                }).catch(reject);
            });
        }
        if (!speakAborted && onEnd) onEnd();
    }

    function onSpeakClick() {
        if (!current || !current.text) return;
        if (currentAudio || speakBusy) {
            stopAudio(); // повторный клик — стоп
            speakBusy = false;
            iconSpeak.textContent = '🔊';
            iconSpeak.title = 'Озвучить выделенное';
            return;
        }
        speakBusy = true;
        iconSpeak.textContent = '…';
        speakText(
            current.text,
            () => {
                iconSpeak.textContent = '🔊';
                iconSpeak.title = 'Озвучить выделенное';
            },
            () => {
                iconSpeak.textContent = '■'; // играет; клик — стоп
                iconSpeak.title = 'Стоп';
            }
        )
            .catch((err) => {
                console.error('[Textlate] озвучка:', err);
                iconSpeak.textContent = '✕';
                iconSpeak.title = 'Ошибка озвучки';
                setTimeout(() => {
                    iconSpeak.textContent = '🔊';
                    iconSpeak.title = 'Озвучить выделенное';
                }, 1200);
            })
            .finally(() => { speakBusy = false; });
    }

    // ---------- Откат перевода по клику ----------

    document.addEventListener('click', (e) => {
        // Плашка на картинке: убираем — оригинал снова виден
        const plate = e.target.closest('.textlate-img-overlay');
        if (plate) {
            plate.remove();
            e.preventDefault();
            e.stopPropagation();
            return;
        }
        // Переведённый текст: возвращаем оригинал на место
        const span = e.target.closest('span[data-textlate-original]');
        if (span) {
            const parent = span.parentNode;
            if (parent) {
                parent.replaceChild(
                    document.createTextNode(span.dataset.textlateOriginal || ''), span);
            }
            e.preventDefault();
            e.stopPropagation();
        }
    }, true);

    // ---------- Перевод картинок (OCR + перевод) ----------
    // Схема как в Taobao-переводчиках: локальный OCR (Tesseract.js, грузится с CDN,
    // языковые модели качаются один раз при первом использовании), затем перевод
    // строк нашим конвейером, результат — плашки поверх картинки.

    let ocrWorker = null;
    let ocrWorkerLang = '';
    const ocrCache = new Map(); // src -> [{text, bbox}]
    let ocrProgressCb = null;

    // Кнопка перевода на картинках в режиме 'hover' (при наведении мыши)
    let imgBadge = null;
    let hoverImg = null;

    function ensureImgBadge() {
        if (imgBadge) return imgBadge;
        imgBadge = document.createElement('div');
        imgBadge.id = 'textlate-img-icon';
        imgBadge.textContent = CONFIG.iconText;
        Object.assign(imgBadge.style, {
            position: 'fixed',
            zIndex: '2147483647',
            padding: '1px 5px',
            background: '#1a73e8',
            color: '#fff',
            fontSize: '11px',
            fontWeight: '600',
            borderRadius: '5px',
            boxShadow: '0 2px 6px rgba(0,0,0,.35)',
            cursor: 'pointer',
            userSelect: 'none',
            display: 'none',
            lineHeight: '1.4',
            fontFamily: 'sans-serif',
        });
        imgBadge.title = 'Перевести текст на картинке';
        imgBadge.addEventListener('mousedown', (e) => e.preventDefault());
        imgBadge.addEventListener('click', () => translateImage(hoverImg, true));
        document.documentElement.appendChild(imgBadge);
        return imgBadge;
    }

    function hideImageBadge() {
        if (imgBadge) {
            imgBadge.style.display = 'none';
            hoverImg = null;
        }
    }

    document.addEventListener('mouseover', (e) => {
        if (settings.imgBadgeMode !== 'hover') return;
        const t = e.target;
        if (imgBadge && (t === imgBadge || imgBadge.contains(t))) return;
        if (t instanceof HTMLImageElement &&
            t.naturalWidth >= 80 && t.naturalHeight >= 30) {
            hoverImg = t;
            const b = ensureImgBadge();
            const r = t.getBoundingClientRect();
            b.style.left = Math.max(4, r.right - 26) + 'px';
            b.style.top = Math.max(4, r.top + 4) + 'px';
            b.style.display = 'block';
        } else {
            hideImageBadge();
        }
    }, true);

    // Мини-статус поверх картинки на время OCR/перевода («OCR: 40%», «Переводим…»)
    function showImageStatus(img, text) {
        const wrap = wrapImage(img);
        const div = document.createElement('div');
        div.className = 'textlate-img-status';
        div.textContent = text;
        Object.assign(div.style, {
            position: 'absolute',
            left: '50%',
            top: '50%',
            transform: 'translate(-50%,-50%)',
            background: 'rgba(0,0,0,.55)',
            color: '#fff',
            fontSize: '12px',
            padding: '3px 8px',
            borderRadius: '6px',
            fontFamily: 'sans-serif',
            pointerEvents: 'none',
        });
        wrap.appendChild(div);
        return {
            set: (t) => { div.textContent = t; },
            remove: () => div.remove(),
        };
    }

    function fetchImageBlob(src) {
        if (src.startsWith('data:')) {
            return fetch(src).then((r) => r.blob());
        }
        const gmXhr = getGmXhr();
        return new Promise((resolve, reject) => {
            if (!gmXhr) {
                fetch(src, { mode: 'cors' })
                    .then((r) => r.ok ? r.blob() : Promise.reject(new Error('HTTP ' + r.status)))
                    .then(resolve, reject);
                return;
            }
            gmXhr({
                method: 'GET',
                url: src,
                responseType: 'blob',
                timeout: 20000,
                onload: (r) => (r.status >= 200 && r.status < 300)
                    ? resolve(r.response)
                    : reject(new Error('HTTP ' + r.status + ' при загрузке картинки')),
                onerror: () => reject(new Error('не удалось загрузить картинку')),
                ontimeout: () => reject(new Error('таймаут загрузки картинки')),
            });
        });
    }

    // Tesseract.js грузится с CDN только при первом переводе картинки —
    // на всех остальных страницах скрипт стартует без лишних ~60 КБ.
    let tesseractLoading = null;
    function loadTesseract() {
        if (typeof Tesseract !== 'undefined') return Promise.resolve();
        if (tesseractLoading) return tesseractLoading;
        const url = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
        const gmXhr = getGmXhr();
        tesseractLoading = new Promise((resolve, reject) => {
            if (gmXhr) {
                gmXhr({
                    method: 'GET',
                    url: url,
                    timeout: 20000,
                    onload: (r) => {
                        try {
                            if (r.status !== 200) {
                                reject(new Error('HTTP ' + r.status + ' при загрузке OCR-библиотеки'));
                                return;
                            }
                            // Качаем код через GM (обход CSP сайта) и исполняем в песочнице
                            (0, eval)(r.responseText);
                            if (typeof Tesseract === 'undefined' && window.Tesseract) {
                                (0, eval)('Tesseract = window.Tesseract;');
                            }
                            typeof Tesseract !== 'undefined'
                                ? resolve()
                                : reject(new Error('OCR-библиотека не инициализировалась'));
                        } catch (e) {
                            reject(e);
                        }
                    },
                    onerror: () => reject(new Error('Не удалось загрузить OCR-библиотеку')),
                    ontimeout: () => reject(new Error('Таймаут загрузки OCR-библиотеки')),
                });
            } else {
                const s = document.createElement('script');
                s.src = url;
                s.onload = () => resolve();
                s.onerror = () => reject(new Error('Не удалось загрузить OCR-библиотеку'));
                document.head.appendChild(s);
            }
        }).catch((e) => {
            tesseractLoading = null; // следующая попытка сможет повторить
            throw e;
        });
        return tesseractLoading;
    }

    async function getOcrWorker(lang) {
        if (ocrWorker && ocrWorkerLang === lang) return ocrWorker;
        if (ocrWorker) {
            try { await ocrWorker.terminate(); } catch (e) { /* ignore */ }
            ocrWorker = null;
        }
        ocrWorker = await Tesseract.createWorker(lang, 1, {
            logger: (m) => {
                if (ocrProgressCb && m.status === 'recognizing text') {
                    ocrProgressCb(Math.round((m.progress || 0) * 100));
                }
            },
        });
        ocrWorkerLang = lang;
        return ocrWorker;
    }

    // Из результата OCR берём только осмысленные строки: остальное — шум
    // распознавания и графика иллюстраций, которую Tesseract принял за буквы
    // (отсюда гигантские «Э Б» и «Д%: 5» на местах картинок).
    function extractLines(data, imgW, imgH) {
        const lines = [];
        for (const block of (data.blocks || [])) {
            for (const p of (block.paragraphs || [])) {
                for (const l of (p.lines || [])) {
                    const text = (l.text || '').trim();
                    if (!text || !l.bbox) continue;
                    // Уверенность распознавания 0–100: мусор отсекаем
                    const conf = l.confidence == null ? 100 : l.confidence;
                    if (conf < 60) continue;
                    // Минимум 2 буквы/цифры — отбрасывает «э—», «°=» и т.п.
                    const wordChars = text.match(/[\p{L}\p{N}]/gu) || [];
                    if (wordChars.length < 2) continue;
                    // Слишком высокий «блок» — это не строка текста, а кусок графики
                    if (imgH && (l.bbox.y1 - l.bbox.y0) > imgH * 0.5) continue;
                    lines.push({ text: text, bbox: l.bbox });
                }
            }
        }
        return lines;
    }

    // Оборачиваем img в позиционированный span, чтобы класть плашки поверх.
    // Размеры сохраняем, чтобы верстка не поехала.
    function wrapImage(img) {
        const parent = img.parentNode;
        if (img.dataset.textlateWrapped === '1' &&
            parent && parent.dataset.textlateWrap === '1') {
            return parent;
        }
        const wrap = document.createElement('span');
        wrap.dataset.textlateWrap = '1';
        wrap.style.cssText =
            'position:relative;display:inline-block;line-height:0;' +
            'width:' + img.offsetWidth + 'px;height:' + img.offsetHeight + 'px;';
        parent.insertBefore(wrap, img);
        wrap.appendChild(img);
        img.style.width = '100%';
        img.style.height = '100%';
        img.dataset.textlateWrapped = '1';
        return wrap;
    }

    function findWrap(img) {
        return img.dataset.textlateWrapped === '1' ? img.parentNode : null;
    }

    function buildOverlay(line, translated, scale) {
        const b = line.bbox;
        const h = (b.y1 - b.y0) * scale;
        const div = document.createElement('div');
        div.className = 'textlate-img-overlay';
        div.textContent = translated;
        div.title = 'Оригинал: ' + line.text + ' (клик — убрать)';
        const styles = {
            position: 'absolute',
            left: (b.x0 * scale) + 'px',
            top: (b.y0 * scale) + 'px',
            width: ((b.x1 - b.x0) * scale) + 'px',
            minHeight: h + 'px',
            fontSize: Math.max(9, h * 0.78) + 'px',
            lineHeight: '1.15',
            padding: '0 2px',
            boxSizing: 'border-box',
            overflow: 'hidden',
            display: 'flex',
            alignItems: 'center',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            color: '#fff',
            cursor: 'pointer',
        };
        if (settings.overlayStyle === 'gray') {
            // Серая полупрозрачная плашка
            styles.background = 'rgba(85,85,85,.82)';
            styles.borderRadius = '2px';
        } else {
            // Прозрачная с тонкой рамкой (виден оригинал под переводом)
            styles.background = 'transparent';
            styles.outline = '1px solid rgba(128,128,128,.55)';
            styles.textShadow = '0 1px 2px rgba(0,0,0,.9), 0 0 4px rgba(0,0,0,.65)';
        }
        Object.assign(div.style, styles);
        return div;
    }

    // toggle=true (клик по кнопке при наведении): повторный клик убирает плашки.
    // toggle=false (перевод выделения): уже переведённые картинки пропускаем.
    // Снимок картинки ровно в том виде, в каком она показана на странице:
    // реальные экранные размеры + object-fit (cover/contain/fill) + DPR.
    // Иначе (srcset-варианты, кропы, ретина) координаты строк из OCR не
    // совпадают с экраном и плашки ложатся криво. Возвращает {blob, k},
    // где k — во сколько раз снимок больше экранных пикселей.
    function renderForOcr(img, blob) {
        return new Promise((resolve, reject) => {
            const url = URL.createObjectURL(blob);
            const probe = new Image();
            probe.onload = () => {
                try {
                    const box = img.getBoundingClientRect();
                    const cw = Math.max(1, Math.round(box.width));
                    const ch = Math.max(1, Math.round(box.height));
                    const k = Math.min(Math.max(window.devicePixelRatio || 1, 1), 2);
                    const canvas = document.createElement('canvas');
                    canvas.width = Math.round(cw * k);
                    canvas.height = Math.round(ch * k);
                    const ctx = canvas.getContext('2d');
                    ctx.fillStyle = '#fff';
                    ctx.fillRect(0, 0, canvas.width, canvas.height);

                    const iw = probe.naturalWidth;
                    const ih = probe.naturalHeight;
                    const fit = getComputedStyle(img).objectFit || 'fill';
                    if ((fit === 'cover' || fit === 'contain' || fit === 'scale-down') && iw && ih) {
                        let zoom = fit === 'contain'
                            ? Math.min(cw / iw, ch / ih)
                            : Math.max(cw / iw, ch / ih);
                        if (fit === 'scale-down') zoom = Math.min(zoom, 1);
                        const dw = iw * zoom * k;
                        const dh = ih * zoom * k;
                        ctx.drawImage(probe, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
                    } else {
                        ctx.drawImage(probe, 0, 0, canvas.width, canvas.height);
                    }
                    URL.revokeObjectURL(url);
                    canvas.toBlob((b) => b
                        ? resolve({ blob: b, k: k, w: canvas.width, h: canvas.height })
                        : reject(new Error('Не удалось снять копию картинки')), 'image/png');
                } catch (e) {
                    URL.revokeObjectURL(url);
                    reject(e);
                }
            };
            probe.onerror = () => {
                URL.revokeObjectURL(url);
                reject(new Error('не удалось прочитать картинку'));
            };
            probe.src = url;
        });
    }

    // Единый слой под все плашки картинки: удобные скрытие/удаление и клики
    // по плашкам (сам слой pointer-events:none не ловит лишнего).
    function getOverlayLayer(wrap) {
        let layer = wrap.querySelector(':scope > .textlate-layer');
        if (!layer) {
            layer = document.createElement('div');
            layer.className = 'textlate-layer';
            Object.assign(layer.style, {
                position: 'absolute',
                left: '0',
                top: '0',
                right: '0',
                bottom: '0',
                pointerEvents: 'none',
            });
            wrap.appendChild(layer);
        }
        return layer;
    }

    async function translateImage(img, toggle) {
        const oldWrap = findWrap(img);
        if (oldWrap && oldWrap.querySelector('.textlate-layer')) {
            if (toggle) {
                oldWrap.querySelector('.textlate-layer').remove();
            }
            return;
        }

        const status = showImageStatus(img, 'OCR…');
        let ok = false;
        try {
            const src = img.currentSrc || img.src;
            const lang = settings.ocrLang || 'eng';
            const cacheKey = src + '|' + lang;

            let cached = ocrCache.get(cacheKey);
            if (!cached) {
                await loadTesseract();
                const blob = await fetchImageBlob(src);
                const worker = await getOcrWorker(lang);
                status.set('Готовим снимок…');
                const shot = await renderForOcr(img, blob);
                status.set('Распознаём текст…');
                ocrProgressCb = (pct) => status.set('OCR: ' + pct + '%');
                const { data } = await worker.recognize(shot.blob, {}, { text: true, blocks: true });
                ocrProgressCb = null;
                cached = { lines: extractLines(data, shot.w, shot.h), k: shot.k };
                if (ocrCache.size > 30) ocrCache.clear();
                ocrCache.set(cacheKey, cached);
            }
            const lines = cached.lines;
            if (!lines.length) throw new Error('Текст на картинке не найден');

            const allText = lines.map((l) => l.text).join('\n');
            const target = detectTargetLang(allText);

            // Снимок сделан в экранных координатах с коэффициентом k —
            // переводим координаты OCR обратно в экранные пиксели
            const scale = 1 / cached.k;

            status.set('Переводим…');
            const wrap = wrapImage(img);
            const layer = getOverlayLayer(wrap);
            for (const line of lines) {
                try {
                    const translated = await translateText(line.text, target);
                    layer.appendChild(buildOverlay(line, translated, scale));
                } catch (err) {
                    console.warn('[Textlate] строка картинки не переведена:', err);
                }
            }
            ok = true;
        } catch (err) {
            console.error('[Textlate] перевод картинки:', err);
            status.set('✕ ' + err.message);
            setTimeout(() => status.remove(), 2000);
            return;
        }
        if (ok) status.remove();
    }

    // ---------- Словарь при Alt + наведении ----------
    // Зажимаешь Alt, наводишь на слово — всплывает карточка: перевод,
    // транскрипция и словарные статьи по частям речи (Google gtx, dt=bd).

    let dictPopup = null;
    let dictWord = '';
    let dictBusy = false;
    let dictTimer = null;
    const dictCache = new Map(); // 'word>lang' -> результат

    function escapeHtml(s) {
        return String(s).replace(/[&<>"']/g, (c) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
        }[c]));
    }

    function ensureDictPopup() {
        if (dictPopup) return dictPopup;
        dictPopup = document.createElement('div');
        dictPopup.id = 'textlate-dict';
        Object.assign(dictPopup.style, {
            position: 'fixed',
            zIndex: '2147483647',
            maxWidth: '280px',
            background: 'rgba(25,25,28,.94)',
            color: '#fff',
            fontSize: '13px',
            lineHeight: '1.5',
            fontFamily: 'sans-serif',
            padding: '8px 11px',
            borderRadius: '8px',
            boxShadow: '0 4px 16px rgba(0,0,0,.4)',
            display: 'none',
            pointerEvents: 'none',
            whiteSpace: 'pre-wrap',
        });
        document.documentElement.appendChild(dictPopup);
        return dictPopup;
    }

    function hideDict() {
        if (dictPopup) dictPopup.style.display = 'none';
        dictWord = '';
    }

    // Слово под курсором через caret-позицию
    function getWordAtPoint(x, y) {
        let range = null;
        if (document.caretRangeFromPoint) {
            range = document.caretRangeFromPoint(x, y);
        } else if (document.caretPositionFromPoint) {
            const pos = document.caretPositionFromPoint(x, y);
            if (pos) {
                range = document.createRange();
                range.setStart(pos.offsetNode, pos.offset);
            }
        }
        if (!range || !range.startContainer || range.startContainer.nodeType !== 3) return '';
        const text = range.startContainer.nodeValue || '';
        let i = Math.min(range.startOffset, text.length - 1);
        if (i < 0) return '';
        const isWord = (ch) => /[\p{L}\p{N}'’-]/u.test(ch);
        if (!isWord(text[i])) return '';
        let a = i;
        let b = i;
        while (a > 0 && isWord(text[a - 1])) a--;
        while (b < text.length - 1 && isWord(text[b + 1])) b++;
        return text.slice(a, b + 1);
    }

    async function lookupDictionary(word, target) {
        const key = word + '>' + target;
        if (dictCache.has(key)) return dictCache.get(key);
        const url = 'https://translate.googleapis.com/translate_a/single' +
            '?client=gtx&sl=auto&tl=' + encodeURIComponent(target) +
            '&dt=bd&dt=t&q=' + encodeURIComponent(word);
        const data = JSON.parse(await httpRequest({ url }));
        const result = { translit: '', translation: '', entries: [] };
        try {
            if (data[0] && data[0][0]) {
                result.translation = data[0][0][0] || '';
                // Транскрипция лежит в одном из хвостов сегмента — берём строку
                const tail = data[0][0][3] || data[0][0][2] || '';
                if (typeof tail === 'string') result.translit = tail;
            }
        } catch (e) { /* нет перевода — покажем что есть */ }
        for (const entry of (data[1] || [])) {
            if (!entry || !entry[1] || !entry[1].length) continue;
            result.entries.push({ pos: entry[0] || '', items: entry[1].slice(0, 5) });
        }
        if (dictCache.size > 200) dictCache.clear();
        dictCache.set(key, result);
        return result;
    }

    function showDictAt(x, y, word, res) {
        const p = ensureDictPopup();
        let html = '<b style="font-size:15px">' + escapeHtml(word) + '</b>';
        if (res.translit) {
            html += ' <span style="opacity:.65">[' + escapeHtml(res.translit) + ']</span>';
        }
        if (res.entries.length) {
            for (const en of res.entries) {
                html += '\n<i style="opacity:.65">' + escapeHtml(en.pos) + '</i>: ' +
                    en.items.map(escapeHtml).join(', ');
            }
        } else if (res.translation) {
            html += '\n' + escapeHtml(res.translation);
        } else {
            html += '\n<span style="opacity:.65">нет словарной статьи</span>';
        }
        p.innerHTML = html; // все вставки экранированы escapeHtml
        p.style.display = 'block';
        p.style.left = Math.min(Math.max(4, x + 14), window.innerWidth - p.offsetWidth - 8) + 'px';
        p.style.top = Math.min(Math.max(4, y + 18), window.innerHeight - p.offsetHeight - 8) + 'px';
    }

    document.addEventListener('mousemove', (e) => {
        if (!settings.dictEnabled) return;
        if (!e.altKey) {
            if (dictPopup && dictPopup.style.display === 'block') hideDict();
            return;
        }
        if (dictTimer || dictBusy) return;
        const x = e.clientX;
        const y = e.clientY;
        dictTimer = setTimeout(() => {
            dictTimer = null;
            const word = getWordAtPoint(x, y);
            if (!word || word.length < 2 || !/[\p{L}]/u.test(word)) {
                hideDict();
                return;
            }
            if (word === dictWord && dictPopup && dictPopup.style.display === 'block') return;
            dictWord = word;
            dictBusy = true;
            const target = detectTargetLang(word);
            lookupDictionary(word, target)
                .then((res) => {
                    if (dictWord === word) showDictAt(x, y, word, res);
                })
                .catch(() => { /* тихо: не мешаем чтению */ })
                .finally(() => { dictBusy = false; });
        }, 120);
    }, true);

    document.addEventListener('keyup', (e) => {
        if (e.key === 'Alt') hideDict();
    });

    // ---------- Панель настроек ----------

    function openSettings() {
        if (document.getElementById('textlate-settings')) return;

        const ocrOptions = (selected) => OCR_LANGS.map(([code, name]) =>
            '<option value="' + code + '"' + (code === selected ? ' selected' : '') + '>' +
            name + '</option>').join('');

        const SETTINGS_CSS = `
            #textlate-settings{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:2147483647;
                display:flex;align-items:center;justify-content:center;font-family:sans-serif}
            #textlate-settings .tl-box{background:#fff;color:#222;border-radius:12px;padding:20px 24px;
                width:360px;max-width:92vw;max-height:85vh;overflow:auto;box-shadow:0 8px 30px rgba(0,0,0,.4)}
            #textlate-settings h3{margin:0 0 12px;font-size:16px;color:#222}
            #textlate-settings .tl-ver{font-size:12px;font-weight:400;color:#888}
            #textlate-settings .tl-tabs{display:flex;gap:4px;border-bottom:1px solid #ddd;margin-bottom:4px}
            #textlate-settings .tl-tab{margin:0;padding:6px 14px;border:none;border-radius:8px 8px 0 0;
                background:#eee;color:#555;font-size:13px;cursor:pointer}
            #textlate-settings .tl-tab.active{background:#1a73e8;color:#fff}
            #textlate-settings label{display:block;font-size:12px;color:#555;margin:10px 0 3px}
            #textlate-settings select,#textlate-settings input,#textlate-settings textarea{width:100%;
                box-sizing:border-box;padding:6px;border:1px solid #ccc;border-radius:6px;
                font-size:13px;background:#fff;color:#222;font-family:inherit}
            #textlate-settings button{margin:16px 8px 0 0;padding:7px 14px;border:none;border-radius:6px;
                background:#1a73e8;color:#fff;cursor:pointer;font-size:13px}
            #textlate-settings button.tl-secondary{background:#e0e0e0;color:#333}
            #textlate-settings .tl-note{font-size:11px;color:#888;margin:12px 0 0;line-height:1.5}`;

        const langOptions = (selected) => LANGS.map(([code, name]) =>
            '<option value="' + code + '"' + (code === selected ? ' selected' : '') + '>' +
            name + '</option>').join('');

        const ver = (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version)
            ? ' <span class="tl-ver">v' + GM_info.script.version + '</span>'
            : '';

        const overlay = document.createElement('div');
        overlay.id = 'textlate-settings';
        const style = document.createElement('style');
        style.textContent = SETTINGS_CSS;
        overlay.appendChild(style);

        const box = document.createElement('div');
        box.className = 'tl-box';
        box.innerHTML =
              '<h3>⚙️ Textlate — настройки' + ver + '</h3>' +

              '<div class="tl-tabs">' +
                '<button type="button" class="tl-tab" data-tab="tl-tab-text">Текст</button>' +
                '<button type="button" class="tl-tab" data-tab="tl-tab-ocr">OCR / Картинки</button>' +
                '<button type="button" class="tl-tab" data-tab="tl-tab-misc">Прочее</button>' +
              '</div>' +

              '<div id="tl-tab-text">' +
                '<label>Сервис перевода</label>' +
                '<select id="tl-provider">' +
                  '<option value="google">Google (бесплатно, без ключа)</option>' +
                  '<option value="lingva">Lingva (открытое зеркало Google)</option>' +
                  '<option value="libre">LibreTranslate (свой сервер / ключ)</option>' +
                '</select>' +

                '<label>Кириллицу переводить на</label>' +
                '<select id="tl-cyr">' + langOptions(settings.targetIfCyrillic) + '</select>' +

                '<label>Остальные языки переводить на</label>' +
                '<select id="tl-other">' + langOptions(settings.targetIfOther) + '</select>' +

                '<label>Lingva — адрес инстанса</label>' +
                '<input id="tl-lingva" type="text" placeholder="https://lingva.ml">' +

                '<label>LibreTranslate — адрес сервера</label>' +
                '<input id="tl-libre-url" type="text" placeholder="https://libretranslate.com">' +

                '<label>LibreTranslate — API-ключ (если нужен)</label>' +
                '<input id="tl-libre-key" type="text" placeholder="">' +

                '<label style="display:flex;align-items:center;gap:8px;margin-top:14px">' +
                  '<input id="tl-dict" type="checkbox" style="width:auto"' +
                  (settings.dictEnabled ? ' checked' : '') + '>' +
                  'Словарь при наведении с зажатым Alt</label>' +
              '</div>' +

              '<div id="tl-tab-ocr" style="display:none">' +
                '<label>Кнопка перевода на картинках</label>' +
                '<select id="tl-imgmode">' +
                  '<option value="selection">При выделении (вместе с текстом)</option>' +
                  '<option value="hover">При наведении мыши</option>' +
                  '<option value="off">Не показывать</option>' +
                '</select>' +

                '<label>Вид перевода на картинке</label>' +
                '<select id="tl-imgstyle">' +
                  '<option value="outline">Прозрачный с тонкой рамкой</option>' +
                  '<option value="gray">Серая полупрозрачная плашка</option>' +
                '</select>' +

                '<label>Язык текста на картинках (OCR)</label>' +
                '<select id="tl-ocr">' + ocrOptions(settings.ocrLang) + '</select>' +

                '<p class="tl-note">OCR работает локально (Tesseract.js); при первом ' +
                'использовании скачается языковая модель ~10–20 МБ. Картинки можно ' +
                'переводить и вместе с выделенным текстом, и сами по себе. ' +
                'В режиме наведения повторный клик по кнопке убирает перевод.</p>' +
              '</div>' +

              '<div id="tl-tab-misc" style="display:none">' +
                '<label>Чёрный список сайтов (по одному домену на строку)</label>' +
                '<textarea id="tl-blacklist" rows="6" ' +
                  'placeholder="mail.google.com&#10;docs.google.com"></textarea>' +
                '<p class="tl-note">На этих сайтах скрипт не работает вообще. ' +
                'Поддомены учитываются: «taobao.com» закрывает и «world.taobao.com». ' +
                'После сохранения перезагрузите страницу.</p>' +
              '</div>' +

              '<div>' +
                '<button id="tl-save">Сохранить</button>' +
                '<button id="tl-close" class="tl-secondary">Закрыть</button>' +
              '</div>' +

              '<p class="tl-note">Примечание: при первом запросе к новому сервису ' +
              'Tampermonkey может спросить разрешение — выберите «Всегда разрешать домен».</p>';
        overlay.appendChild(box);

        overlay.querySelector('#tl-provider').value = settings.provider;
        overlay.querySelector('#tl-lingva').value = settings.lingvaInstance;
        overlay.querySelector('#tl-libre-url').value = settings.libreUrl;
        overlay.querySelector('#tl-libre-key').value = settings.libreApiKey;
        overlay.querySelector('#tl-imgmode').value = settings.imgBadgeMode;
        overlay.querySelector('#tl-imgstyle').value = settings.overlayStyle;
        overlay.querySelector('#tl-blacklist').value =
            (settings.blacklist || []).join('\n');

        // Переключение вкладок
        const tabs = overlay.querySelectorAll('.tl-tab');
        const showTab = (id) => {
            tabs.forEach((t) => t.classList.toggle('active', t.dataset.tab === id));
            ['tl-tab-text', 'tl-tab-ocr', 'tl-tab-misc'].forEach((pid) => {
                overlay.querySelector('#' + pid).style.display = pid === id ? '' : 'none';
            });
        };
        tabs.forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));
        showTab('tl-tab-text');

        const onEsc = (e) => { if (e.key === 'Escape') close(); };
        const close = () => {
            document.removeEventListener('keydown', onEsc);
            overlay.remove();
        };
        document.addEventListener('keydown', onEsc);
        overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
        overlay.querySelector('#tl-close').addEventListener('click', close);
        overlay.querySelector('#tl-save').addEventListener('click', () => {
            settings.provider = overlay.querySelector('#tl-provider').value;
            settings.targetIfCyrillic = overlay.querySelector('#tl-cyr').value;
            settings.targetIfOther = overlay.querySelector('#tl-other').value;
            settings.lingvaInstance = overlay.querySelector('#tl-lingva').value.trim() || DEFAULTS.lingvaInstance;
            settings.libreUrl = overlay.querySelector('#tl-libre-url').value.trim() || DEFAULTS.libreUrl;
            settings.libreApiKey = overlay.querySelector('#tl-libre-key').value.trim();
            settings.dictEnabled = overlay.querySelector('#tl-dict').checked;
            settings.imgBadgeMode = overlay.querySelector('#tl-imgmode').value;
            settings.overlayStyle = overlay.querySelector('#tl-imgstyle').value;
            settings.ocrLang = overlay.querySelector('#tl-ocr').value;
            settings.blacklist = overlay.querySelector('#tl-blacklist').value
                .split('\n').map((s) => s.trim()).filter(Boolean);
            saveSettings();
            close();
        });

        document.documentElement.appendChild(overlay);
    }

    if (typeof GM_registerMenuCommand === 'function') {
        GM_registerMenuCommand('⚙️ Textlate — настройки', openSettings);
    }
})();

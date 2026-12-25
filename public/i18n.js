/* Lightweight i18n runtime for tdl-webui.
 * - Locale files live in /static/i18n/<code>.json (served from public/i18n).
 * - Default preference is "auto": follow the browser/OS language.
 * - The choice is stored in localStorage ("tdl.lang") and can be changed live
 *   from the login / proxy modal (#lgLang).
 * - Falls back to zh-CN when a key is missing in the active locale.
 */
(function () {
  // To add a language: drop public/i18n/<code>.json (same keys as zh-CN.json) and add it here
  // (and to I18N_LANGS in server.js). Default preference "auto" follows the system language.
  const LANGS = [
    { code: 'zh-CN', native: '简体中文', rtl: false },
    { code: 'zh-TW', native: '繁體中文', rtl: false },
    { code: 'en', native: 'English', rtl: false },
    { code: 'ja', native: '日本語', rtl: false },
    { code: 'ko', native: '한국어', rtl: false },
    { code: 'es', native: 'Español', rtl: false },
    { code: 'fr', native: 'Français', rtl: false },
    { code: 'de', native: 'Deutsch', rtl: false },
    { code: 'pt', native: 'Português', rtl: false },
    { code: 'ru', native: 'Русский', rtl: false },
    { code: 'ar', native: 'العربية', rtl: true },
    { code: 'hi', native: 'हिन्दी', rtl: false },
  ];
  const BASE = 'zh-CN';
  const PREF_KEY = 'tdl.lang';
  const dicts = new Map();
  const listeners = [];
  let pref = 'auto';
  let lang = BASE;
  let dict = {};
  let baseDict = null;

  function normCode(code) {
    if (!code) return '';
    const c = String(code).trim().replace(/_/g, '-');
    const lower = c.toLowerCase();
    for (const l of LANGS) if (l.code.toLowerCase() === lower) return l.code;
    const primary = lower.split('-')[0];
    if (primary === 'zh') return /(hant|tw|hk|mo)/.test(lower) ? 'zh-TW' : 'zh-CN';
    for (const l of LANGS) if (l.code.toLowerCase().split('-')[0] === primary) return l.code;
    return '';
  }

  function detect() {
    let list = [];
    try {
      if (navigator.languages && navigator.languages.length) list = Array.from(navigator.languages);
      else if (navigator.language) list = [navigator.language];
    } catch (e) {}
    for (const x of list) {
      const n = normCode(x);
      if (n) return n;
    }
    return 'en';
  }

  function readPref() {
    try {
      const v = localStorage.getItem(PREF_KEY);
      if (v && (v === 'auto' || LANGS.some((l) => l.code === v))) return v;
    } catch (e) {}
    return 'auto';
  }

  async function fetchDict(code) {
    if (dicts.has(code)) return dicts.get(code);
    let d = {};
    try {
      const r = await fetch('/static/i18n/' + encodeURIComponent(code) + '.json', { cache: 'no-cache' });
      if (r.ok) d = await r.json();
    } catch (e) {}
    dicts.set(code, d || {});
    return dicts.get(code);
  }

  function t(key, vars) {
    let s = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : undefined;
    if (s == null && baseDict) s = baseDict[key];
    if (s == null) s = key;
    if (vars && typeof s === 'string') {
      s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null && vars[k] !== '' ? String(vars[k]) : ''));
    }
    return s;
  }

  function apply(root) {
    root = root || document;
    const each = (sel, fn) => { try { root.querySelectorAll(sel).forEach(fn); } catch (e) {} };
    each('[data-i18n]', (el) => { el.textContent = t(el.getAttribute('data-i18n')); });
    each('[data-i18n-html]', (el) => { el.innerHTML = t(el.getAttribute('data-i18n-html')); });
    each('[data-i18n-title]', (el) => { el.title = t(el.getAttribute('data-i18n-title')); });
    each('[data-i18n-ph]', (el) => { el.placeholder = t(el.getAttribute('data-i18n-ph')); });
    each('[data-i18n-aria]', (el) => { el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria'))); });
  }

  function info(code) {
    return LANGS.find((l) => l.code === code) || LANGS[0];
  }

  function buildLangSelect(sel) {
    if (!sel) return;
    const cur = pref;
    sel.innerHTML = '';
    const auto = document.createElement('option');
    auto.value = 'auto';
    auto.textContent = t('lg.langAuto', { lang: info(detect()).native });
    sel.appendChild(auto);
    for (const l of LANGS) {
      const o = document.createElement('option');
      o.value = l.code;
      o.textContent = l.native;
      sel.appendChild(o);
    }
    sel.value = cur;
  }

  async function ensure(code) {
    if (!baseDict) baseDict = await fetchDict(BASE);
    dict = await fetchDict(code);
  }

  async function setPref(p) {
    pref = p === 'auto' || LANGS.some((l) => l.code === p) ? p : 'auto';
    try { localStorage.setItem(PREF_KEY, pref); } catch (e) {}
    const next = pref === 'auto' ? detect() : pref;
    const changed = next !== lang;
    lang = next;
    await ensure(lang);
    const html = document.documentElement;
    html.lang = lang;
    const rtl = info(lang).rtl;
    html.dir = rtl ? 'rtl' : 'ltr';
    html.classList.toggle('rtl', rtl);
    apply(document);
    for (const fn of listeners) {
      try { fn(lang, changed); } catch (e) { console.error(e); }
    }
    return lang;
  }

  function onChange(fn) { listeners.push(fn); }

  // Expose the current language to API calls so server-generated messages localize too.
  const api = {
    LANGS,
    t,
    apply,
    onChange,
    setPref,
    detect,
    info,
    buildLangSelect,
    getPref: () => pref,
    getLang: () => lang,
    getDict: () => dict,
    tFor: (code, key, vars) => {
      const d = dicts.get(code) || {};
      let s = Object.prototype.hasOwnProperty.call(d, key) ? d[key] : undefined;
      if (s == null && baseDict) s = baseDict[key];
      if (s == null) s = key;
      if (vars && typeof s === 'string') s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null && vars[k] !== '' ? String(vars[k]) : ''));
      return s;
    },
  };
  window.I18N = api;

  pref = readPref();
  lang = pref === 'auto' ? detect() : pref;
  api.ready = ensure(lang).then(() => setPref(pref));
  api.ready.catch(() => {});
})();

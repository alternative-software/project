/* Мост между сгенерированным сайтом (в песочнице) и Шаритом.
 * Сайт работает в sandbox-iframe без доступа к нашему домену. Мост даёт ему:
 *  - localStorage, который сохраняется между визитами (через родительскую страницу);
 *  - window.sharit.lead(data) — отправку заявок владельцу;
 *  - window.sharit.url — публичную ссылку на сайт (для кнопок «поделиться»);
 *  - нормальную работу якорей и внешних ссылок внутри iframe.
 */
(function (global) {
  'use strict';

  function bridgeMain(init) {
    var mem = init && init.store && typeof init.store === 'object' ? init.store : {};
    var timer = null;
    function sync() {
      clearTimeout(timer);
      timer = setTimeout(function () {
        try { parent.postMessage({ __sharit: 1, type: 'store', data: mem }, '*'); } catch (e) {}
      }, 120);
    }
    function makeStorage(persist) {
      var data = persist ? mem : {};
      var api = {
        getItem: function (k) { k = String(k); return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
        setItem: function (k, v) { data[String(k)] = String(v); if (persist) sync(); },
        removeItem: function (k) { delete data[String(k)]; if (persist) sync(); },
        clear: function () { for (var k in data) { if (Object.prototype.hasOwnProperty.call(data, k)) delete data[k]; } if (persist) sync(); },
        key: function (i) { return Object.keys(data)[i] || null; }
      };
      Object.defineProperty(api, 'length', { get: function () { return Object.keys(data).length; } });
      return api;
    }
    try { Object.defineProperty(window, 'localStorage', { value: makeStorage(true), configurable: true }); } catch (e) {}
    try { Object.defineProperty(window, 'sessionStorage', { value: makeStorage(false), configurable: true }); } catch (e) {}

    var seq = 0;
    var pending = {};
    window.addEventListener('message', function (e) {
      var d = e.data;
      if (e.source !== parent || !d || d.__sharit !== 1) return;
      if (d.type === 'lead:result' && pending[d.id]) { pending[d.id](!!d.ok); delete pending[d.id]; }
    });

    window.sharit = {
      mode: init && init.mode,
      url: (init && init.url) || '',
      lead: function (data) {
        return new Promise(function (resolve) {
          var id = ++seq;
          var clean = {};
          try {
            for (var k in data) {
              if (Object.prototype.hasOwnProperty.call(data, k)) {
                var v = data[k];
                clean[String(k).slice(0, 60)] = String(v == null ? '' : (typeof v === 'object' ? JSON.stringify(v) : v)).slice(0, 1000);
              }
            }
          } catch (e) {}
          pending[id] = resolve;
          try { parent.postMessage({ __sharit: 1, type: 'lead', id: id, data: clean }, '*'); } catch (e) { resolve(false); return; }
          setTimeout(function () { if (pending[id]) { pending[id](true); delete pending[id]; } }, 8000);
        });
      }
    };

    var EXTERNAL = /^(https?:|mailto:|tel:|sms:|tg:|whatsapp:|viber:)/i;
    document.addEventListener('click', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a || e.defaultPrevented) return;
      var href = a.getAttribute('href') || '';
      if (a.hasAttribute('download') || /^(blob:|data:)/i.test(href)) return;
      if (EXTERNAL.test(href)) { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener'); return; }
      e.preventDefault();
      if (href.charAt(0) === '#' && href.length > 1) {
        var el = null;
        try { el = document.getElementById(decodeURIComponent(href.slice(1))) || document.querySelector('[name="' + href.slice(1).replace(/"/g, '') + '"]'); } catch (err) {}
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
    document.addEventListener('submit', function (e) {
      var action = e.target && e.target.getAttribute ? e.target.getAttribute('action') : null;
      if (!action || !/^https?:/i.test(action)) e.preventDefault();
    }, true);
  }

  function json(value) {
    return JSON.stringify(value)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
  }

  function inject(html, init) {
    var tag = '<script>(' + bridgeMain.toString() + ')(' + json(init || {}) + ');</' + 'script>';
    html = String(html || '');
    var m = /<head(\s[^>]*)?>/i.exec(html);
    if (m) return html.slice(0, m.index + m[0].length) + tag + html.slice(m.index + m[0].length);
    m = /<html(\s[^>]*)?>/i.exec(html);
    if (m) return html.slice(0, m.index + m[0].length) + tag + html.slice(m.index + m[0].length);
    return tag + html;
  }

  var SANDBOX = 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads';
  var bindings = typeof WeakMap === 'function' ? new WeakMap() : null;

  function readStore(key) {
    if (!key) return {};
    try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch (e) { return {}; }
  }

  function prepare(iframe) {
    iframe.setAttribute('sandbox', SANDBOX);
    if (!iframe.getAttribute('allow')) iframe.setAttribute('allow', 'clipboard-write; web-share; fullscreen');
  }

  // Полноценный показ сайта с мостом.
  function mount(iframe, html, opts) {
    opts = opts || {};
    prepare(iframe);
    var state = bindings && bindings.get(iframe);
    if (!state) {
      state = { opts: opts };
      state.handler = function (e) {
        if (e.source !== iframe.contentWindow) return;
        var d = e.data;
        if (!d || d.__sharit !== 1) return;
        var o = state.opts;
        if (d.type === 'store' && o.storeKey && d.data && typeof d.data === 'object') {
          try {
            var s = JSON.stringify(d.data);
            if (s.length < 500000) localStorage.setItem(o.storeKey, s);
          } catch (err) {}
        } else if (d.type === 'lead') {
          Promise.resolve(o.onLead ? o.onLead(d.data || {}) : true).then(function (ok) {
            try { iframe.contentWindow.postMessage({ __sharit: 1, type: 'lead:result', id: d.id, ok: !!ok }, '*'); } catch (err) {}
          });
        }
      };
      window.addEventListener('message', state.handler);
      if (bindings) bindings.set(iframe, state);
    }
    state.opts = opts;
    iframe.srcdoc = inject(html, { store: readStore(opts.storeKey), mode: opts.mode || 'live', url: opts.url || '' });
  }

  // Черновой показ во время генерации: без скриптов, чтобы недописанный код не ломался.
  function partial(iframe, html) {
    prepare(iframe);
    var safe = String(html || '').replace(/<script[\s\S]*?(<\/script>|$)/gi, '');
    iframe.srcdoc = safe;
  }

  global.SharitBridge = { mount: mount, partial: partial, inject: inject };
})(window);

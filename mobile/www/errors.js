/*
 * Pilotix app: the app's own page errors for Control room › Doctor (S-15e4).
 * Loaded first on the start page (index.html) and the page shown when a page can't load (offline.html): it catches only
 * these pages' own uncaught errors (a file of the app, https://localhost or capacitor://localhost; never a site's), with
 * the file and line, and keeps them in this page's localStorage (at most 10, the same error once per 10 minutes).
 * The start page hands them to the app's Android code (the AppErrors plugin, AppErrorsPlugin.java), which keeps them
 * until a Pilotix page signed in to a shop has sent them (website: lib/appErrors). On Android the offline page can't
 * use plugins: its errors wait here for the next start. No personal data: these pages show none. No outside files.
 */
(function () {
  'use strict';
  var PIECE = window.PILOTIX_PAGE === 'error' ? 'offline' : 'start';
  var KEY = 'pxAppErrors';
  var MAX = 10;
  var QUIET_MS = 10 * 60 * 1000;
  var told = {};

  function read() {
    try {
      var l = JSON.parse(localStorage.getItem(KEY) || '[]');
      return Array.isArray(l) ? l : [];
    } catch (e) { return []; }
  }
  function write(l) {
    try { localStorage.setItem(KEY, JSON.stringify(l.slice(-MAX))); } catch (e) {}
  }

  // an address of the app itself (its pages are served from the phone, not from a site)
  function ours(url) { return /^(https?|capacitor):\/\/localhost(?::\d+)?\//.test(String(url || '')); }
  // « door.js:12:3 »: the file's name only, never the whole address
  function place(url, line, col) {
    var f = String(url || '').split(/[?#]/)[0].split('/').pop();
    return f ? f + (line ? ':' + line + (col ? ':' + col : '') : '') : '';
  }
  // the first line of the stack that is the app's own: « door.js:12:3 »
  function fromStack(stack) {
    var m = String(stack || '').match(/((?:https?|capacitor):\/\/localhost(?::\d+)?\/[^\s)]+?):(\d+):(\d+)/);
    return m ? place(m[1], m[2], m[3]) : '';
  }

  function keep(message, where) {
    var msg = String(message || '').replace(/\s+/g, ' ').trim().slice(0, 250);
    if (!msg || /^Script error\.?$/.test(msg)) return;
    var text = where ? msg + ' — ' + where : msg;
    var now = Date.now();
    if (now - (told[text] || 0) < QUIET_MS) return;
    told[text] = now;
    var l = read();
    for (var i = 0; i < l.length; i++) if (l[i].message === text && now - l[i].at < QUIET_MS) return;
    l.push({ piece: PIECE, message: text, at: now });
    write(l);
    hand();
  }

  // to the app's Android code (start page only: Android gives the offline page no plugins); forgotten here once kept
  var handing = false;
  function hand() {
    var c = window.Capacitor;
    if (handing || !c || typeof c.nativePromise !== 'function') return;
    var heads = c.PluginHeaders || [];
    var has = false;
    for (var i = 0; i < heads.length; i++) if (heads[i] && heads[i].name === 'AppErrors') has = true;
    if (!has) return;
    // at most 3 a time (AppErrorsPlugin › PAGE_MAX): the rest go on the next hand
    var l = read().slice(0, 3);
    if (!l.length) return;
    handing = true;
    var given = l.map(function (e) { return { piece: e.piece, message: e.message }; });
    c.nativePromise('AppErrors', 'keep', { items: given }).then(function () {
      var gone = {};
      l.forEach(function (e) { gone[e.at + '|' + e.message] = true; });
      write(read().filter(function (e) { return !gone[e.at + '|' + e.message]; }));
      handing = false;
    }, function () { handing = false; });
  }

  window.addEventListener('error', function (e) {
    // a picture or a file that didn't load is not an error of the page's code
    if (typeof ErrorEvent === 'function' && !(e instanceof ErrorEvent)) return;
    var stack = e.error && e.error.stack;
    if (e.filename ? !ours(e.filename) : !fromStack(stack)) return;
    keep(e.message, fromStack(stack) || place(e.filename, e.lineno, e.colno));
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e.reason;
    var stack = r && r.stack;
    var where = fromStack(stack);
    if (!where) return; // only a refusal from the app's own code
    keep(r && r.message ? r.message : String(r), where);
  });

  // what an earlier page (or the offline page) kept: handed now
  hand();

  // for the tests (mobile/test/errors.test.mjs)
  window.PILOTIX_APP_ERRORS = { keep: keep, hand: hand, read: read, ours: ours, fromStack: fromStack, PIECE: PIECE };
})();

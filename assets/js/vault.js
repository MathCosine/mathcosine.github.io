/* the whole site is password-protected. this asks for the password, unscrambles
   the pages (vault/pages.enc) and shows them, then unscrambles the photo and the
   pdfs when they're needed. every .enc file is: salt (16 bytes), iv (12), data,
   AES-GCM with a key made from the password by PBKDF2-SHA256. */
(function () {
  'use strict';

  var ITERATIONS = 600000;
  var KEY_STORE = 'mc-vault-key';
  var td = new TextDecoder(), te = new TextEncoder();
  var site = null, key = null, current = null;
  var blobs = {};

  var form = document.getElementById('vault-form');
  if (!form) return;
  var input = document.getElementById('vault-pw');
  var button = form.querySelector('button');
  var msg = document.getElementById('vault-msg');

  function toB64(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }
  function fromB64(s) {
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function fetchBytes(name) {
    var r = await fetch('/vault/' + name, { cache: 'no-cache' });
    if (!r.ok) throw new Error('missing ' + name);
    return new Uint8Array(await r.arrayBuffer());
  }
  async function open(bytes, k) {
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(16, 28) }, k, bytes.slice(28)));
  }
  async function derive(password, salt) {
    var base = await crypto.subtle.importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: salt, iterations: ITERATIONS, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, true, ['decrypt']);
  }

  // the unscrambled key is kept for this tab only, so reloading or opening notes doesn't ask again
  async function rememberKey(k, salt) {
    try {
      var raw = new Uint8Array(await crypto.subtle.exportKey('raw', k));
      sessionStorage.setItem(KEY_STORE, JSON.stringify({ salt: toB64(salt), key: toB64(raw) }));
    } catch (e) { /* private mode: they'll just type it again */ }
  }
  function savedKey() {
    try { return JSON.parse(sessionStorage.getItem(KEY_STORE)); } catch (e) { return null; }
  }
  function forgetKey() {
    try { sessionStorage.removeItem(KEY_STORE); } catch (e) { /* nothing saved */ }
  }

  async function unlockWithPassword(password) {
    var bytes = await fetchBytes('pages.enc');
    var salt = bytes.slice(0, 16);
    var k = await derive(password, salt);
    var plain = await open(bytes, k);          // throws if the password is wrong
    await rememberKey(k, salt);
    start(k, plain);
  }

  async function unlockWithSavedKey() {
    var s = savedKey();
    if (!s) return false;
    try {
      var bytes = await fetchBytes('pages.enc');
      if (toB64(bytes.slice(0, 16)) !== s.salt) { forgetKey(); return false; }
      var k = await crypto.subtle.importKey('raw', fromB64(s.key), { name: 'AES-GCM' }, true, ['decrypt']);
      start(k, await open(bytes, k));
      return true;
    } catch (e) {
      forgetKey();
      return false;
    }
  }

  function start(k, plain) {
    key = k;
    site = JSON.parse(td.decode(plain));
    render(location.pathname, location.hash);
  }

  // ── showing pages ──

  function pageFor(path) {
    path = path.replace(/index\.html$/, '');
    return site.pages[path] ? path : '/404';
  }

  function render(path, hash) {
    current = pageFor(path);
    var page = site.pages[current];
    document.title = page.title;
    document.body.className = '';
    document.body.id = 'top';
    document.body.innerHTML = page.body;
    hydrate();
    var target = hash && document.getElementById(decodeURIComponent(hash.slice(1)));
    if (target) target.scrollIntoView();
    else window.scrollTo(0, 0);
  }

  function blobUrl(name, type) {
    if (!blobs[name]) {
      blobs[name] = fetchBytes(name + '.enc')
        .then(function (bytes) { return open(bytes, key); })
        .then(function (data) { return URL.createObjectURL(new Blob([data], { type: type })); });
    }
    return blobs[name];
  }

  function hydrate() {
    document.querySelectorAll('img[data-vault-img]').forEach(function (img) {
      blobUrl(img.dataset.vaultImg, 'image/jpeg').then(function (url) { img.src = url; });
    });
    if (window.MC) window.MC.init();
    if (window.SiteInit) window.SiteInit();
  }

  // links: pdfs are unscrambled on click; links to other pages swap the page in place
  document.addEventListener('click', function (e) {
    if (!site) return;
    var a = e.target.closest('a');
    if (!a) return;
    if (a.dataset.vaultFile) {
      e.preventDefault();
      var tab = window.open('', '_blank');
      blobUrl(a.dataset.vaultFile, 'application/pdf').then(function (url) {
        if (tab) tab.location.href = url; else location.href = url;
      });
      return;
    }
    if (a.target === '_blank' || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var url = new URL(a.getAttribute('href'), location.href);
    if (url.origin !== location.origin) return;
    var path = pageFor(url.pathname);
    if (path === current) return;                // same page: let the browser jump to the #section
    e.preventDefault();
    history.pushState(null, '', url.pathname + url.hash);
    render(url.pathname, url.hash);
  });

  window.addEventListener('popstate', function () {
    if (site && pageFor(location.pathname) !== current) render(location.pathname, location.hash);
  });

  // ── the password box ──

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (!input.value) return;
    button.disabled = true;
    msg.textContent = '';
    var was = button.textContent;
    button.textContent = 'Unlocking…';
    try {
      await unlockWithPassword(input.value);
    } catch (err) {
      button.disabled = false;
      button.textContent = was;
      msg.textContent = 'Incorrect password.';
      input.select();
    }
  });

  unlockWithSavedKey().then(function (ok) {
    if (!ok) { document.body.classList.add('is-ready'); input.focus(); }
  });
})();

/* 세움 3D 상담 · 컴퓨터에 저장하고 새 모델을 스스로 받는 부분.
   설치한 기기에서만 움직인다(install.html에서 설치했거나 앱 창으로 연 경우).
   저장소 파일 목록의 지문(sha)을 비교해 바뀐 파일만 받고, 다 받은 뒤 한 번에 바꾼다. */
(function () {
  'use strict';
  if (window.SeumOffline) return;
  var CACHE = 'seum-offline-v1', FLAG = 'seum.offline';
  var TREE = 'https://api.github.com/repos/seoulshop21-bit/seum3d-kiosk/git/trees/gh-pages?recursive=1';
  var base = new URL('./', location.href).href;
  var POINTER = base + '__offline/current.json';
  var SKIP = /^(\.|README|preview|setup\/|media\/intro\.mp4$)/;
  var TAG = '<script src="offline.js" async></script>';
  var TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
    json: 'application/json', webmanifest: 'application/manifest+json', png: 'image/png', jpg: 'image/jpeg',
    svg: 'image/svg+xml', woff2: 'font/woff2', mp4: 'video/mp4' };
  var listeners = [], chan = window.BroadcastChannel ? new BroadcastChannel('seum-offline') : null;
  var supported = !!(window.isSecureContext && navigator.serviceWorker && window.caches && navigator.locks && crypto.subtle);

  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function installed() {
    return get(FLAG) === '1' || /[?&]app=1\b/.test(location.search) ||   // USB 설치 파일이 만든 바로가기
       navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  }
  function emit(s, remote) {
    listeners.forEach(function (f) { f(s); });
    if (!remote && chan) chan.postMessage(s);
  }
  if (chan) chan.onmessage = function (e) { emit(e.data, true); };

  function blobUrl(sha) { return base + '__offline/blob/' + sha; }
  async function current(cache) {
    var r = await cache.match(POINTER);
    return r ? r.json() : null;
  }
  async function gitSha(buf) {
    var head = new TextEncoder().encode('blob ' + buf.byteLength + '\0');
    var all = new Uint8Array(head.length + buf.byteLength);
    all.set(head); all.set(new Uint8Array(buf), head.length);
    var d = new Uint8Array(await crypto.subtle.digest('SHA-1', all));
    return Array.from(d, function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  async function download(cache, f) {
    var url = base + f.path.split('/').map(encodeURIComponent).join('/') + '?__get=' + f.sha;
    var buf;
    for (var n = 1; ; n++) {   // 잠깐 끊긴 것은 바로 다시 받는다
      try {
        var r = await fetch(url, { cache: 'no-store' });
        if (!r.ok) throw new Error(f.path + ' ' + r.status);
        buf = await r.arrayBuffer();
        break;
      } catch (e) {
        if (n >= 4 || !navigator.onLine) throw e;
        await new Promise(function (ok) { setTimeout(ok, n * 1000); });
      }
    }
    // 사이트에 아직 옛 파일이 있으면(올리는 중) 지문이 달라 저장하지 않고 다음에 다시 받는다
    if (await gitSha(buf) !== f.sha) throw new Error(f.path + ' 아직 올리는 중');
    var parts = [buf];
    if (f.path === 'index.html') {
      // 이 스크립트가 빠진 화면이 저장되면 다시는 갱신이 안 되므로 넣어 준다
      var html = new TextDecoder().decode(buf);
      if (html.indexOf('src="offline.js"') < 0) parts.push(TAG);
    }
    var type = TYPES[f.path.split('.').pop()] || 'application/octet-stream';
    var blob = new Blob(parts, { type: type });
    await cache.put(blobUrl(f.sha), new Response(blob, { headers: {
      'Content-Type': type, 'Content-Length': String(blob.size), 'Accept-Ranges': 'bytes' } }));
  }
  function rank(p) { return p === 'index.html' ? 0 : /^pano\//.test(p) ? 3 : /\.mp4$/.test(p) ? 2 : 1; }

  async function sync() {
    var cache = await caches.open(CACHE), cur = await current(cache);
    var r = await fetch(TREE, { cache: 'no-cache' });
    if (!r.ok) throw new Error('목록 ' + r.status);
    var tree = await r.json();
    if (tree.truncated) throw new Error('목록이 잘림');
    var files = tree.tree.filter(function (f) { return f.type === 'blob' && !SKIP.test(f.path); });
    if (!files.some(function (f) { return f.path === 'index.html'; })) throw new Error('목록에 화면이 없음');
    files.sort(function (a, b) { return rank(a.path) - rank(b.path); });
    var map = {}; files.forEach(function (f) { map[f.path] = f.sha; });
    var first = !cur || !cur.complete;
    var same = !first && Object.keys(map).length === Object.keys(cur.files).length &&
      files.every(function (f) { return cur.files[f.path] === f.sha; });
    if (same) { emit({ state: 'ready', first: false }); return; }

    var have = new Set((await cache.keys()).map(function (q) { return q.url; }));
    var total = 0, done = 0, todo = [];
    files.forEach(function (f) { total += f.size; if (have.has(blobUrl(f.sha))) done += f.size; else todo.push(f); });
    var need = total - done;
    if (navigator.storage && navigator.storage.estimate) {
      var est = await navigator.storage.estimate();
      if (est.quota - est.usage < need * 1.1) { emit({ state: 'nospace', need: need }); return; }
    }
    function tell() { emit({ state: 'loading', first: first, done: done, total: total, need: need }); }
    async function point(complete) {
      var m = {}; have = new Set((await cache.keys()).map(function (q) { return q.url; }));
      files.forEach(function (f) { if (have.has(blobUrl(f.sha))) m[f.path] = f.sha; });
      await cache.put(POINTER, new Response(JSON.stringify({ files: m, complete: complete, at: Date.now() }),
        { headers: { 'Content-Type': 'application/json' } }));
    }
    tell();
    var next = 0, failed = null;
    async function worker() {
      while (next < todo.length && !failed) {
        var f = todo[next++];
        try { await download(cache, f); done += f.size; tell(); } catch (e) { failed = e; }
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    if (failed) {
      if (!cur || !cur.complete) await point(false);   // 처음 설치 중이면 받은 데까지라도 쓴다
      throw failed;
    }
    await point(true);
    var keep = new Set(files.map(function (f) { return blobUrl(f.sha); }).concat(POINTER));
    var old = (await cache.keys()).filter(function (q) { return !keep.has(q.url); });
    await Promise.all(old.map(function (q) { return cache.delete(q); }));
    emit({ state: first ? 'ready' : 'updated', first: first });
  }

  var timer = 0, fails = 0;
  function later(ms) { clearTimeout(timer); timer = setTimeout(run, ms); }
  function run() {
    clearTimeout(timer);
    return navigator.locks.request('seum-offline', function () { return sync(); })
      .then(function () { fails = 0; later(60 * 60 * 1000); })
      .catch(function (e) {
        console.info('[offline]', e && e.message);
        emit({ state: 'waiting', online: navigator.onLine });
        later(Math.min(5 * 60 * 1000, 20000 * Math.pow(2, fails++)));
      });
  }
  async function enable() {
    try { localStorage.setItem(FLAG, '1'); } catch (e) {}
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
    await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
  }
  window.SeumOffline = { supported: supported, installed: installed, on: function (f) { listeners.push(f); },
    start: function () { return enable().then(run); } };

  /* ---- 상담 화면 안에서만: 조용한 안내 + 자동 확인 ---- */
  var local = location.hostname === '127.0.0.1' && +location.port >= 47321 && +location.port <= 47329;   // USB로 깐 프로그램
  if (!local && (!supported || document.documentElement.hasAttribute('data-install') || !installed())) return;
  var pill, hideT;
  function show(text, btn, ms) {
    if (!pill) {
      pill = document.createElement('div');
      pill.id = 'seum-offline';
      pill.style.cssText = 'position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:9000;display:flex;gap:14px;align-items:center;' +
        'background:rgba(38,38,38,.94);color:#fff;padding:10px 18px;border-radius:4px;font:500 15px/1.4 Pretendard,"Malgun Gothic",sans-serif';
      document.body.appendChild(pill);
    }
    clearTimeout(hideT);
    pill.textContent = text; pill.hidden = false; pill.dataset.on = '1';
    if (btn) {
      var b = document.createElement('button');
      b.textContent = btn;
      b.style.cssText = 'font:inherit;font-weight:700;background:#fff;color:#262626;border:0;border-radius:3px;padding:8px 16px;cursor:pointer';
      b.onclick = function () { location.reload(); };
      pill.appendChild(b);
    }
    if (ms) hideT = setTimeout(function () { pill.dataset.on = ''; pill.style.display = 'none'; }, ms);
    place();
  }
  /* 상담 중에는 안 보이고 첫 화면에서만 보인다 */
  function atHome() {
    var h = document.getElementById('home');
    return !!h && getComputedStyle(h).display !== 'none' && !h.classList.contains('out');
  }
  function place() {
    if (!pill) return;
    var home = atHome() && !dual();
    pill.style.display = pill.dataset.on && home ? 'flex' : 'none';
  }
  setInterval(place, 1000);
  /* 새 내용을 받았으면 첫 화면에서 20초 동안 아무도 안 만질 때 스스로 바꾼다 (상담 중에는 절대 안 바꿈) */
  var touched = Date.now(), waiting = 0;
  ['pointerdown', 'pointermove', 'keydown', 'wheel'].forEach(function (n) {
    window.addEventListener(n, function () { touched = Date.now(); }, { passive: true, capture: true });
  });
  function resumable() { var r = document.getElementById('hm-resume'); return !!r && !r.hidden; }   // '보던 집 이어서 보기'가 떠 있는 동안은 기다린다
  function dual() { return /role-(control|display)/.test(document.documentElement.className); }   // TV와 나눠 쓰는 중
  function autoApply() {
    if (waiting) return;
    waiting = setInterval(function () {
      if (atHome() && !dual() && !resumable() && Date.now() - touched > 20000 && !document.querySelector('dialog[open]')) { clearInterval(waiting); location.reload(); }
    }, 2000);
  }
  listeners.push(function (s) {
    if (s.state === 'loading' && s.first) show('이 컴퓨터에 저장하는 중 ' + Math.floor(s.done / s.total * 100) + '%');
    else if (s.state === 'ready' && s.first) show('저장이 끝났어요. 이제 인터넷 없이도 열려요', null, 8000);
    else if (s.state === 'updated') { show('새 내용을 받았어요', '지금 적용'); autoApply(); }
    else if (s.state === 'nospace') show('저장 공간이 모자라요. 약 ' + Math.ceil(s.need / 1e6) + 'MB가 필요해요', null, 15000);
    else if (s.state === 'waiting' && pill && !/새 내용/.test(pill.textContent)) { pill.dataset.on = ''; place(); }
  });
  if (local) {   // 받는 일은 프로그램이 하고, 여기서는 다 받았는지만 물어본다
    var told = false, ask = function () {
      fetch('__seum/status', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (s) {
        if (s.updated) fresh();
      }).catch(function () {});
    };
    var fresh = function () { if (!told) { told = true; emit({ state: 'updated' }, true); } };
    // 창을 여러 개 열어 둔 경우: 이 창의 판이 저장된 판과 다른지 직접 견준다
    var mine = null, tag = function () {
      fetch('./', { method: 'HEAD', cache: 'no-store' }).then(function (r) {
        var t = r.headers.get('ETag'); if (!t) return;
        if (!mine) mine = t; else if (t !== mine) fresh();
      }).catch(function () {});
    };
    tag(); setInterval(tag, 5 * 60 * 1000);
    ask(); setInterval(ask, 30000);
    return;
  }
  enable().then(function () { later(8000); }, function (e) { console.info('[offline]', e && e.message); });
  window.addEventListener('online', function () { later(3000); });
})();

/* 세움 3D 상담 · 저장해 둔 파일로 여는 부분. 받는 일은 offline.js가 한다. */
const CACHE = 'seum-offline-v1';
const base = new URL('./', self.location).href;
const POINTER = base + '__offline/current.json';
const blobUrl = sha => base + '__offline/blob/' + sha;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

async function lookup(path) {
  const cache = await caches.open(CACHE);
  const p = await cache.match(POINTER);
  if (!p) return null;
  const sha = (await p.json()).files[path];
  return sha ? (await cache.match(blobUrl(sha))) || null : null;
}

/* 영상은 브라우저가 조각(Range)으로 달라고 하므로 잘라서 준다 */
async function ranged(res, header) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!m || (!m[1] && !m[2])) return res;
  const blob = await res.blob(), size = blob.size;
  let start = m[1] ? +m[1] : Math.max(0, size - +m[2]);
  let end = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
  if (start >= size || start > end)
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': res.headers.get('Content-Type'),
      'Content-Length': String(end - start + 1),
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes'
    }
  });
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith(base)) return;
  if (req.url.includes('?__get=')) return;            // 새 버전 받는 요청은 그대로 인터넷으로
  const path = decodeURIComponent(new URL(req.url).pathname.slice(new URL(base).pathname.length)) || 'index.html';
  if (path === 'sw.js') return;
  e.respondWith((async () => {
    let hit = null;
    try { hit = await lookup(path); } catch (err) { /* 저장소를 못 읽으면 인터넷으로 */ }
    if (!hit) return fetch(req);
    const range = req.headers.get('range');
    return range ? ranged(hit, range) : hit;
  })());
});

'use strict';
/* Shared by the page and the service worker: storage on the phone, and sending.
   A report is stored on the phone first and only then sent, so nothing is lost without reception. */
const REPO = 'Tomerby12-Besor/besor-field-inbox', API = 'https://api.github.com/repos/' + REPO;

function idb() {
  return new Promise((ok, no) => {
    const r = indexedDB.open('besor-field', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('queue', {keyPath: 'id'}); };
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
}
async function tx(store, mode, f) {
  const d = await idb();
  try {
    return await new Promise((ok, no) => {
      const t = d.transaction(store, mode), q = f(t.objectStore(store));
      t.oncomplete = () => ok(q && q.result); t.onerror = t.onabort = () => no(t.error);
    });
  } finally { d.close(); }
}
const kvGet = k => tx('kv', 'readonly', s => s.get(k));
const kvSet = (k, v) => tx('kv', 'readwrite', s => s.put(v, k));
const kvDel = k => tx('kv', 'readwrite', s => s.delete(k));
const queueAll = () => tx('queue', 'readonly', s => s.getAll());
const queuePut = r => tx('queue', 'readwrite', s => s.put(r));

function b64(bytes) {
  let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
  return btoa(s);
}
class SendError extends Error { constructor(kind) { super(kind); this.kind = kind; } }

/* fetch cannot tell how much was already uploaded, so the page uses XMLHttpRequest. The service worker has only fetch */
function upload(url, headers, body, progress) {
  if (!self.XMLHttpRequest) return fetch(url, {method: 'PUT', body, headers, signal: AbortSignal.timeout(300000)});
  return new Promise((ok, no) => {
    const x = new XMLHttpRequest(); x.open('PUT', url); for (const h in headers) x.setRequestHeader(h, headers[h]);
    x.timeout = 300000; x.upload.onprogress = e => { if (e.lengthComputable && progress) progress(e.loaded / e.total); };
    x.onload = () => ok({ok: x.status >= 200 && x.status < 300, status: x.status, text: async () => x.responseText, headers: {get: h => x.getResponseHeader(h)}});
    x.onerror = x.ontimeout = x.onabort = () => no(new Error('net')); x.send(body);
  });
}

async function put(token, path, bytes, message, progress) {
  const body = JSON.stringify({message, content: b64(bytes)});
  for (let n = 0; n < 4; n++) {
    let r;
    try {
      r = await upload(API + '/contents/' + path, {Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28'}, body, progress);
    } catch (e) { throw new SendError('net'); }
    if (r.ok) return;
    if (r.status === 422) {
      /* the file is already there: an earlier attempt arrived but its answer was lost */
      const t = await r.text(); if (/sha/i.test(t)) return; throw new SendError('server');
    }
    if (r.status === 409) { await new Promise(z => setTimeout(z, 700 * (n + 1))); continue; }
    if (r.status === 401 || r.status === 404) throw new SendError('auth');
    if (r.status === 403) throw new SendError(r.headers.get('x-ratelimit-remaining') === '0' || r.headers.get('retry-after') ? 'server' : 'auth');
    throw new SendError('server');
  }
  throw new SendError('server');
}

/* a report holds photos, and videos that were already converted to small MP4 files */
const fileName = (p, i) => (i + 1) + (p.type === 'video/mp4' ? '.mp4' : '.jpg');

/* photos first, report.json last: a folder that has report.json is complete */
async function sendOne(token, r, progress) {
  const dir = 'reports/' + r.id + '/';
  for (let i = r.done || 0; i < r.photos.length; i++) {
    await put(token, dir + fileName(r.photos[i], i), new Uint8Array(await r.photos[i].arrayBuffer()), r.id + ' photo ' + (i + 1), k => progress(k * r.photos[i].size));
    progress(r.photos[i].size, true);
    r.done = i + 1; await queuePut(r);
  }
  const meta = Object.assign({}, r.meta, {id: r.id, photos: r.photos.map(fileName), sentAt: new Date().toISOString()});
  await put(token, dir + 'report.json', new TextEncoder().encode(JSON.stringify(meta, null, 1)), r.id + ' report');
}

/* returns {left, err}. The lock keeps the page and the service worker from sending the same report together */
function flush(progress) {
  return navigator.locks.request('besor-send', async () => {
    const cfg = await kvGet('cfg'), all = (await queueAll()).sort((a, b) => a.id < b.id ? -1 : 1);
    if (!all.length) return {left: 0, err: ''};
    if (!cfg || !cfg.token) return {left: all.length, err: 'auth'};
    let left = all.length, sent = 0; const total = all.reduce((s, r) => s + r.photos.slice(r.done || 0).reduce((n, p) => n + p.size, 0), 0) || 1;
    const step = (n, full) => { if (progress) progress(Math.min(99, Math.floor((sent + n) / total * 100))); if (full) sent += n; };
    for (const r of all) {
      try { await sendOne(cfg.token, r, step); } catch (e) { return {left, err: e.kind || 'server'}; }
      const list = (await kvGet('sent')) || [];
      list.unshift({id: r.id, desc: r.meta.desc, date: r.meta.date, time: r.meta.time});
      await kvSet('sent', list.slice(0, 15));
      await tx('queue', 'readwrite', s => s.delete(r.id)); left--;
    }
    return {left: 0, err: ''};
  });
}

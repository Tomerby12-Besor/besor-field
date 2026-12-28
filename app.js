'use strict';
const $ = i => document.getElementById(i), pad = n => String(n).padStart(2, '0');
/* old: a photo from the gallery, {when: 'YYYY-MM-DDTHH:MM' in Israel, src: 'photo' or 'user', gps, where} */
const empty = () => ({photos: [], desc: '', at: 0, fix: null, old: null});
let draft = empty(), last = null, geoErr = '', cfg = null, sending = false, note = null, urls = [];

/* date and time in Israel, whatever the phone is set to */
function ilTime(ms) { const s = new Date(ms).toLocaleString('sv-SE', {timeZone: 'Asia/Jerusalem'}); return {date: s.slice(0, 10), time: s.slice(11, 16), sec: s.slice(17, 19)}; }
/* the other way: a clock time in Israel to a moment */
function ilMoment(w) { const z = Date.parse(w + 'Z'); let ms = z; for (let i = 0; i < 2; i++) ms = z - (Date.parse(new Date(ms).toLocaleString('sv-SE', {timeZone: 'Asia/Jerusalem'}).replace(' ', 'T') + 'Z') - ms); return ms; }
const ilNow = () => { const t = ilTime(Date.now()); return t.date + 'T' + t.time; };

/* ---------- location: the most accurate reading close to the moment of the photo ---------- */
const NEAR = 120000;
function onFix(p) {
  geoErr = ''; last = {lat: +p.coords.latitude.toFixed(6), lon: +p.coords.longitude.toFixed(6), acc: Math.round(p.coords.accuracy), at: p.timestamp};
  useFix(); showLoc();
}
function useFix() {
  if (draft.old) return; /* the phone is somewhere else now */
  if (!draft.at || !last || Math.abs(last.at - draft.at) > NEAR) return;
  if (!draft.fix || last.acc < draft.fix.acc) { draft.fix = last; saveDraft(); }
}
let watch = null;
function locate() {
  if (!navigator.geolocation) { geoErr = 'off'; showLoc(); return; }
  if (watch !== null) navigator.geolocation.clearWatch(watch);
  watch = navigator.geolocation.watchPosition(onFix, e => { geoErr = e.code === 1 ? 'denied' : 'off'; showLoc(); }, {enableHighAccuracy: true, maximumAge: 10000, timeout: 30000});
}
function showLoc() {
  $('loc').hidden = !!draft.old; const f = draft.at ? draft.fix : last, e = $('loc'); e.className = !f && geoErr ? 'bad' : '';
  e.textContent = f ? 'המיקום נקלט, דיוק של כ-' + f.acc + ' מטר' : geoErr === 'denied' ? 'אין הרשאה למיקום. צריך לאשר מיקום לאתר הזה בהגדרות של Chrome.' : geoErr ? 'המיקום לא נקלט. צריך לוודא שהמיקום בטלפון פועל.' : 'מחפש מיקום...';
}

/* ---------- photos ---------- */
async function shrink(file) {
  const b = await createImageBitmap(file), k = Math.min(1, 2000 / Math.max(b.width, b.height)), c = document.createElement('canvas');
  c.width = Math.round(b.width * k); c.height = Math.round(b.height * k); c.getContext('2d').drawImage(b, 0, 0, c.width, c.height); b.close();
  const out = await new Promise(ok => c.toBlob(ok, 'image/jpeg', .85)); if (!out) throw new Error('image'); return out;
}
$('cam').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const now = Date.now(); note = null;
  try { draft.photos.push(await shrink(f)); } catch (x) { note = ['bad', 'התמונה לא נקלטה. צריך לצלם שוב.']; status(); return; }
  if (!draft.at) draft.at = now;
  useFix(); locate(); await saveDraft(); draw(); status();
});
/* A photo from the gallery: date and place come from the photo itself, never from this moment. What is missing is asked for */
$('pick').addEventListener('change', async e => {
  const files = [...e.target.files]; e.target.value = ''; if (!files.length) return; note = null;
  for (const f of files) {
    const x = await readExif(f), first = !draft.photos.length; let p;
    try { p = await shrink(f); } catch (z) { note = ['bad', 'אחת התמונות לא נקלטה. אפשר לנסות תמונה אחרת.']; continue; }
    if (first) { draft.at = Date.now(); draft.fix = null; draft.old = {when: '', src: 'user', gps: null, where: ''}; }
    const o = draft.old, w = x.when && x.when <= ilNow() ? x.when : '';
    if (w && !o.when) { o.when = w; o.src = 'photo'; } else if (w && w.slice(0, 10) !== o.when.slice(0, 10)) note = ['bad', 'התמונות צולמו בתאריכים שונים. עדיף לשלוח כל תאריך בדיווח נפרד.'];
    if (x.gps && !o.gps) o.gps = x.gps;
    draft.photos.push(p);
  }
  await saveDraft(); draw(); status(!!note);
});
$('when').addEventListener('change', () => { if (draft.old) { draft.old.when = $('when').value; draft.old.src = 'user'; saveDraft(); drawOld(); } });
$('where').addEventListener('input', () => { if (draft.old) { draft.old.where = $('where').value; saveDraft(); } });
function drawOld() {
  const o = draft.old; $('old').hidden = !o; if (!o) return;
  $('when').max = ilNow(); $('when').value = o.when; $('where').value = o.where; $('whereBox').hidden = !!o.gps;
  $('whenT').textContent = [o.src === 'photo' ? 'התאריך והשעה נקראו מהתמונה.' : o.when ? '' : 'לתמונה אין תאריך. צריך למלא אותו.', o.gps ? 'המיקום נקרא מהתמונה.' : 'לתמונה אין מיקום.'].filter(Boolean).join(' ');
}
const saveDraft = () => kvSet('draft', draft).catch(() => {});

function draw() {
  urls.forEach(URL.revokeObjectURL); urls = [];
  $('thumbs').replaceChildren(...draft.photos.map((p, i) => {
    const d = document.createElement('div'), m = new Image(), b = document.createElement('button'), u = URL.createObjectURL(p); urls.push(u);
    m.src = u; m.alt = 'תמונה ' + (i + 1); b.type = 'button'; b.textContent = 'מחיקה'; b.setAttribute('aria-label', 'מחיקת תמונה ' + (i + 1));
    b.onclick = () => { draft.photos.splice(i, 1); if (!draft.photos.length) { draft.at = 0; draft.fix = null; draft.old = null; } saveDraft(); draw(); };
    d.append(m, b); return d;
  }));
  $('shoot').classList.toggle('more', draft.photos.length > 0); $('shootT').textContent = draft.photos.length ? 'עוד תמונה' : 'צילום תמונה';
  /* one report is either from here and now, or from the gallery */
  const n = draft.photos.length; $('shoot').hidden = !!draft.old; $('gal').hidden = n > 0 && !draft.old; $('galT').textContent = draft.old ? 'עוד תמונה מהגלריה' : 'הוספה מהגלריה'; drawOld(); showLoc();
}

/* ---------- sending ---------- */
$('desc').addEventListener('input', () => { draft.desc = $('desc').value; saveDraft(); });
$('form').addEventListener('submit', async e => {
  e.preventDefault(); if ($('send').disabled) return; const desc = $('desc').value.trim();
  if (!draft.photos.length) { note = ['bad', 'צריך לצלם תמונה או להוסיף מהגלריה לפני השליחה.']; status(true); return; }
  if (!desc) { note = ['bad', 'צריך לכתוב כמה מילים על מה שרואים.']; status(true); $('desc').focus(); return; }
  const o = draft.old, bad = !o ? '' : !o.when ? 'צריך למלא מתי צולמה התמונה.' : o.when > ilNow() ? 'התאריך שמולא עוד לא הגיע. צריך לתקן אותו.' : !o.gps && !o.where.trim() ? 'צריך לכתוב איפה זה צולם.' : '';
  if (bad) { note = ['bad', bad]; status(true); return; }
  $('send').disabled = true; note = null; $('send').textContent = 'שומר...';
  try {
    if (!o && !draft.fix && geoErr !== 'denied') { $('send').textContent = 'ממתין למיקום...'; for (let i = 0; i < 30 && !draft.fix && Date.now() - draft.at < NEAR; i++) await new Promise(z => setTimeout(z, 500)); }
    if (!o && !draft.fix && !confirm('המיקום לא נקלט. לשלוח בלי מיקום? כדאי לכתוב בתיאור איפה זה.')) return;
    const at = o ? ilMoment(o.when) : draft.at, t = ilTime(at), f = o ? o.gps : draft.fix;
    await queuePut({id: t.date + '_' + t.time.replace(':', '') + t.sec + '_' + Math.random().toString(36).slice(2, 6), done: 0, photos: draft.photos,
      meta: {v: 1, name: cfg.name, desc, takenAt: new Date(at).toISOString(), date: t.date, time: t.time, lat: f ? f.lat : null, lon: f ? f.lon : null, acc: f && f.acc ? f.acc : null, ...(o ? {src: 'gallery', timeSrc: o.src, place: o.gps ? '' : o.where.trim()} : {})}});
    draft = empty(); await kvDel('draft'); $('desc').value = ''; draw(); scrollTo(0, 0);
    navigator.serviceWorker && navigator.serviceWorker.ready.then(r => r.sync && r.sync.register('send')).catch(() => {});
    go(true);
  } catch (x) { note = ['bad', 'הדיווח לא נשמר. ייתכן שאין מקום פנוי בטלפון.']; status(true); }
  finally { $('send').disabled = false; $('send').textContent = 'שליחה'; }
});
let res = {left: 0, err: ''};
async function go(mine) {
  if (sending) { sending = 'again'; return; } sending = true; await status();
  try { res = await flush(); } catch (e) { res = {left: 1, err: 'server'}; }
  const again = sending === 'again'; sending = false;
  if (!res.left && mine) note = ['', 'הדיווח נשלח.'];
  await status(); hist(); if (again) go(mine);
}
async function status(top) {
  const n = (await queueAll()).length, e = $('status'), what = n === 1 ? 'דיווח אחד שמור' : n + ' דיווחים שמורים';
  const m = note || (!n ? null : sending ? ['wait', 'שולח...'] : res.err === 'auth' ? ['bad', what + ' בטלפון, אבל החיבור למשרד פג. צריך לבקש קישור הפעלה חדש.'] : ['wait', what + ' בטלפון. השליחה תתבצע לבד כשתהיה קליטה.']);
  e.hidden = !m; if (m) { e.className = m[0]; e.textContent = m[1]; } if (top) scrollTo(0, 0);
}
async function hist() {
  const s = (await kvGet('sent')) || []; $('hist').hidden = !s.length;
  $('list').replaceChildren(...s.slice(0, 5).map(r => { const l = document.createElement('li'), t = document.createElement('small'); t.textContent = r.date.split('-').reverse().join('.') + ' ' + r.time; l.append(r.desc, t); return l; }));
}

/* ---------- start ---------- */
let ask = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); ask = e; $('install').hidden = false; });
addEventListener('appinstalled', () => { $('install').hidden = true; });
$('install').onclick = () => { if (ask) { ask.prompt(); ask = null; $('install').hidden = true; } };
async function start() {
  /* the setup link carries the key after the #, which is never sent to any server */
  const p = new URLSearchParams(location.hash.slice(1));
  if (p.get('t')) { await kvSet('cfg', {token: p.get('t'), name: p.get('n') || ''}); history.replaceState(null, '', location.pathname); note = ['', 'האפליקציה מחוברת ומוכנה.']; }
  cfg = await kvGet('cfg'); $('nocfg').hidden = !!cfg; $('form').hidden = !cfg; if (!cfg) return;
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  const d = await kvGet('draft'); if (d) { draft = Object.assign(empty(), d); $('desc').value = d.desc; }
  draw(); hist(); locate(); go();
}
addEventListener('hashchange', start);
addEventListener('online', () => go());
document.addEventListener('visibilitychange', () => { if (!document.hidden && cfg) { locate(); go(); } });
setInterval(() => { if (cfg && !document.hidden) queueAll().then(q => q.length && go()); }, 60000);
if (navigator.serviceWorker) { navigator.serviceWorker.register('sw.js'); navigator.serviceWorker.addEventListener('message', () => { status(); hist(); }); }
start();

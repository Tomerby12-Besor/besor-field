/* Turns field reports into observation records for the flood documentation.
   Everything that can be worked out from the coordinates and the date is filled in here, without a language model.
   Holds no data and no secrets: all inputs are files given on the command line.

   node enrich.mjs --reports <dir with report folders> --ids <id,id> --map <saved floodmap.js> --segs <saved query> --events <saved query>
                   --links <links.json: {id:[url]}> --words <words.json: {id:{types,dmg,damage,actions}}> --user <db user id> --out <dir>
   Writes two documents per report to <out> (the record and its history entry), and prints a summary and the list of files to write. */
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run = promisify(execFile);

const arg = n => { const i = process.argv.indexOf('--' + n); return i < 0 ? '' : process.argv[i + 1]; };
const LAYER = 'https://ags.iplan.gov.il/arcgisiplan/rest/services/PlanningPublic/gvulot_retzef/MapServer/';
const TYPES = ['זרימה', 'הצפה', 'חסימת כביש', 'גלישת סכר', 'פריצת סכר', 'אחר'];
const STREAM_MAX = 1000, SEG_MAX = 300, NEAR_MAX = 5000, ROAD_MAX = 300;

/* ---------- geometry, on the Israeli grid in metres ---------- */
export function toItm(lat, lon) {
  const R = Math.PI / 180, a = 6378137, W = 1 / 298.257223563, G = 1 / 298.257222101, e2 = f => f * (2 - f), s = R / 3600;
  const f1 = lat * R, l1 = lon * R, N1 = a / Math.sqrt(1 - e2(W) * Math.sin(f1) ** 2);
  const m = 1 + 5.4248e-6, rx = -0.33077 * s, ry = -1.85269 * s, rz = 1.66969 * s;
  const X = (N1 * Math.cos(f1) * Math.cos(l1) + 24.0024) / m, Y = (N1 * Math.cos(f1) * Math.sin(l1) + 17.1032) / m, Z = (N1 * (1 - e2(W)) * Math.sin(f1) + 17.8444) / m;
  const x = X + rz * Y - ry * Z, y = -rz * X + Y + rx * Z, z = ry * X - rx * Y + Z;
  const p = Math.hypot(x, y), E = e2(G), L = Math.atan2(y, x); let F = Math.atan2(z, p * (1 - E));
  for (let i = 0; i < 6; i++) { const n = a / Math.sqrt(1 - E * Math.sin(F) ** 2); F = Math.atan2(z + E * n * Math.sin(F), p); }
  const M = q => a * ((1 - E / 4 - 3 * E ** 2 / 64 - 5 * E ** 3 / 256) * q - (3 * E / 8 + 3 * E ** 2 / 32 + 45 * E ** 3 / 1024) * Math.sin(2 * q) + (15 * E ** 2 / 256 + 45 * E ** 3 / 1024) * Math.sin(4 * q) - (35 * E ** 3 / 3072) * Math.sin(6 * q));
  const ep = E / (1 - E), n = a / Math.sqrt(1 - E * Math.sin(F) ** 2), T = Math.tan(F) ** 2, C = ep * Math.cos(F) ** 2, A = (L - 35.2045169444444 * R) * Math.cos(F), k0 = 1.0000067;
  return [219529.584 + k0 * n * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep) * A ** 5 / 120),
    626907.39 + k0 * (M(F) - M(31.7343936111111 * R) + n * Math.tan(F) * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * A ** 4 / 24 + (61 - 58 * T + T * T + 600 * C - 330 * ep) * A ** 6 / 720))];
}
const toLine = (p, g) => {
  let m = g.length === 1 ? Math.hypot(p[0] - g[0][0], p[1] - g[0][1]) : Infinity;
  for (let i = 1; i < g.length; i++) { const a = g[i - 1], x = g[i][0] - a[0], y = g[i][1] - a[1], l = x * x + y * y, t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / l)) : 0; m = Math.min(m, Math.hypot(p[0] - a[0] - t * x, p[1] - a[1] - t * y)); }
  return m;
};
const inside = (p, g) => { let c = false; for (let i = 0, j = g.length - 1; i < g.length; j = i++) if ((g[i][1] > p[1]) !== (g[j][1] > p[1]) && p[0] < (g[j][0] - g[i][0]) * (p[1] - g[i][1]) / (g[j][1] - g[i][1]) + g[i][0]) c = !c; return c; };
const dist = m => m < 1000 ? 'כ-' + Math.max(10, Math.round(m / 10) * 10) + " מ'" : 'כ-' + (m / 1000).toFixed(1) + ' ק"מ';

/* ---------- inputs ---------- */
/* a file saved from a tool: the JSON object after FLOODMAP=, whatever is around it */
export function readMap(file) {
  const t = fs.readFileSync(file, 'utf8'), a = t.indexOf('{', t.indexOf('window.FLOODMAP')); let d = 0, q = false, i = a;
  for (; i < t.length; i++) { const c = t[i]; if (c === '\\') { i++; continue; } if (c === '"') q = !q; else if (!q && c === '{') d++; else if (!q && c === '}' && --d === 0) break; }
  const m = JSON.parse(t.slice(a, i + 1)); if (!m.rivers.length || !Object.keys(m.segs).length) throw new Error('map'); return m;
}
export const readDocs = f => fs.readFileSync(f, 'utf8').split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l)).filter(x => x.id && x.data);
/* tributaries are drawn as "name-יובל": the record names the stream itself */
const base = n => n.replace(/\s*-\s*יובל.*$/, '').trim();

/* ---------- what the coordinates give ---------- */
async function query(layer, p, extra) {
  const q = new URLSearchParams({f: 'json', geometry: p.map(x => x.toFixed(1)).join(','), geometryType: 'esriGeometryPoint', inSR: '2039', outSR: '2039', spatialRel: 'esriSpatialRelIntersects', outFields: '*', returnGeometry: 'false', ...extra});
  for (let i = 0; ; i++) {
    try { const {stdout} = await run('curl', ['-sS', '-m', '20', LAYER + layer + '/query?' + q], {maxBuffer: 5e7}), j = JSON.parse(stdout); /* curl, because it uses the proxy of the session */ if (!j.features) throw new Error('no features'); return j.features; } catch (e) { if (i === 2) throw e; }
  }
}
const KIND = {'מועצה אזורית': 'מ.א. ', 'מועצה מקומית': 'מ.מ. ', 'עירייה': 'עיריית ', 'עיריה': 'עיריית '};
export async function admin(p) {
  const m = (await query(1, p))[0], a = m && m.attributes, kind = a && KIND[(a.Sug_Muni || '').trim()], name = a ? (a.Muni_Heb || '').trim() : '', auth = kind ? kind + name : '';
  if (kind && kind !== 'מ.א. ') return {auth, place: name};
  const named = f => { const v = (f.attributes.Vaad_Heb || '').trim(); return v && v !== 'שטח כללי' && f.attributes.Sug_Muni === 'מועצה אזורית' ? v : f.attributes.Sug_Muni !== 'מועצה אזורית' ? (f.attributes.Muni_Heb || '').trim() : ''; };
  const here = (await query(2, p)).map(named).find(Boolean); if (here) return {auth, place: here};
  const near = (await query(2, p, {distance: String(NEAR_MAX), units: 'esriSRUnit_Meter', returnGeometry: 'true', maxAllowableOffset: '10'})).filter(f => named(f) && f.geometry).map(f => ({n: named(f), m: Math.min(...f.geometry.rings.map(g => toLine(p, g)))})).sort((x, y) => x.m - y.m)[0];
  return {auth, place: near ? 'ליד ' + near.n : name ? 'שטח פתוח, ' + name : '', near};
}
/* does the text name this stream, as in "בנחל הבשור" */
const names = (n, text) => new RegExp('(^|[^א-ת])[בלמהוש]{0,2}נחל\\s+(ה)?' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![א-ת])').test(text);
export function water(p, map, segs, desc) {
  const best = new Map(); map.rivers.forEach(r => { const n = base(r.n), m = toLine(p, r.g); if (!best.has(n) || m < best.get(n)) best.set(n, m); });
  const rv = [...best].map(([n, m]) => ({n, m})).sort((a, b) => a.m - b.m);
  /* a stream that the report itself names comes before the nearest one, when it is on the map and not far */
  const said = rv.filter(r => r.m <= 5000 && names(r.n, desc)).sort((a, b) => b.n.length - a.n.length)[0];
  const st = said || (rv[0].m <= STREAM_MAX ? rv[0] : null), other = rv.filter(r => r !== st && r.m <= STREAM_MAX && (!st || r.m <= Math.max(150, st.m * 1.5))).slice(0, 2);
  const sg = Object.entries(map.segs).filter(([i]) => segs.has(i) && !segs.get(i).archived).map(([i, g]) => ({i, d: segs.get(i), m: Math.min(...g.map(l => toLine(p, l)))})).sort((a, b) => a.m - b.m), s = sg[0], t = sg[1];
  const clear = s && st && s.m <= SEG_MAX && base(s.d.stream || '') === st.n && (!t || t.m - s.m >= 200);
  return {st, said: !!said, other, nearest: rv[0], seg: clear ? s : null, cand: sg.filter(x => x.m <= STREAM_MAX).slice(0, 3), basin: map.boundary.some(g => inside(p, g))};
}
const DAY = /^\d{4}-\d\d-\d\d$/;
export const storms = (date, ev) => ev.filter(e => !e.data.archived && DAY.test(e.data.start) && date >= e.data.start && date <= (DAY.test(e.data.end) ? e.data.end : e.data.start));

/* ---------- one record ---------- */
export async function build(r, {map, segs, events, links, words, now}) {
  const old = r.src === 'gallery', film = links.some(u => u.endsWith('.mp4')), chk = ['דיווח מהשטח שנכנס אוטומטית ועוד לא נבדק.', 'השעה היא שעת הצילום, ולא בהכרח שעת תחילת האירוע.'], miss = [];
  if (old) chk.push((film ? 'הסרטון הועלה' : 'התמונה הועלתה') + ' בדיעבד מהגלריה. התאריך והשעה ' + (r.timeSrc === 'photo' ? 'נקראו מהקובץ.' : 'מולאו ידנית על ידי המדווח.'));
  const o = {date: r.date, t1: r.time, t2: '', event: '', stream: '', seg: '', auth: '', place: '', lat: null, lon: null, locSrc: '', types: [], desc: r.desc, dmg: '', damage: '', actions: '', rain: null, dur: null, level: null, flow: null, repBy: r.name + ', אפליקציית דיווח מהשטח', repAt: r.takenAt, links: links.map((url, i) => ({t: (url.endsWith('.mp4') ? 'סרטון ' : 'תמונה ') + (i + 1), url}))};
  if (typeof r.lat === 'number' && typeof r.lon === 'number') {
    const p = toItm(r.lat, r.lon); o.lat = r.lat; o.lon = r.lon; o.locSrc = old ? 'מיקום שנשמר בקובץ. הדיוק לא ידוע.' : "מיקום הטלפון בזמן הצילום. דיוק: כ-" + r.acc + " מ'";
    if (r.acc > 100) chk.push('דיוק המיקום נמוך, ולכן גם המקום, הנחל והמקטע פחות ודאיים.');
    try {
      const a = await admin(p); o.auth = a.auth; o.place = a.place;
      if (a.near) chk.push('המקום לפי היישוב הקרוב: ' + a.near.n + ', ' + dist(a.near.m) + ' מגבול היישוב.');
    } catch (e) { chk.push('שכבת גבולות הרשויות לא הייתה זמינה, ולכן הרשות לא נגזרה.'); const n = (map.places || []).map(x => ({n: x.n, m: Math.hypot(x.xy[0] - p[0], x.xy[1] - p[1])})).sort((a, b) => a.m - b.m)[0]; if (n && n.m <= NEAR_MAX) o.place = 'ליד ' + n.n; }
    if (!o.auth) chk.push('המקום לא בתחום של רשות מקומית לפי שכבת הגבולות, או שהרשות לא זוהתה.');
    const road = (map.roads || []).filter(x => x.g && x.n).map(x => ({n: x.n, m: toLine(p, x.g)})).sort((a, b) => a.m - b.m)[0];
    if (road && road.m <= ROAD_MAX) chk.push('הכביש הקרוב לפי המפה: ' + road.n + ', ' + dist(road.m) + '.');
    if (!o.place) o.place = 'נ.צ. ' + r.lat + ', ' + r.lon;
    const w = water(p, map, segs, r.desc);
    if (w.st) { o.stream = w.st.n; chk.push(w.said ? 'הנחל לפי התיאור, ' + dist(w.st.m) + ' מהמצלם לפי המפה.' : 'הנחל לפי הקרוב ביותר במפה, ' + dist(w.st.m) + '.' + (w.other.length ? ' קרובים גם: ' + w.other.map(x => x.n + ', ' + dist(x.m)).join('; ') + '.' : '')); }
    else chk.push('אין נחל במפה עד ק"מ מהמקום. הקרוב ביותר: ' + w.nearest.n + ', ' + dist(w.nearest.m) + '.');
    if (w.seg) { o.seg = w.seg.i; chk.push('המקטע לפי הקרוב ביותר במפה, ' + dist(w.seg.m) + '.'); }
    else if (w.cand.length) chk.push('המקטע לא חד-משמעי. אפשריים: ' + w.cand.map(x => x.i + ' ' + (x.d.name || '') + ', ' + dist(x.m)).join('; ') + '.');
    if (!w.basin) chk.push('המקום מחוץ לגבול רשות הניקוז לפי המפה.');
  } else {
    const said = typeof r.place === 'string' ? r.place.trim().slice(0, 120) : '', n = [...new Set(map.rivers.map(x => base(x.n)))].filter(x => names(x, r.desc + '\n' + said)).sort((a, b) => b.length - a.length)[0];
    o.place = said; if (n) o.stream = n;
    chk.push(said ? 'אין קואורדינטות. המקום לפי מה שכתב המדווח.' : 'המיקום לא נקלט בטלפון.'); if (n) chk.push('הנחל לפי מה שכתב המדווח.');
  }
  const ev = storms(r.date, events); if (ev.length === 1) o.event = ev[0].id; else chk.push(ev.length ? 'כמה תיקי סערה מתאימים לתאריך: ' + ev.map(e => e.data.name).join('; ') + '.' : 'אין תיק סערה לתאריך הזה.');
  /* from the words of the report: only values of the list, and only quotes that are really there */
  o.types = [...new Set(words.types || [])].filter(x => TYPES.includes(x)); if (['יש נזק', 'אין נזק'].includes(words.dmg)) o.dmg = words.dmg;
  for (const k of ['damage', 'actions']) if (words[k] && r.desc.includes(words[k])) o[k] = words[k];
  if (!o.types.length) miss.push('סוג'); if (o.lat === null) miss.push('מיקום במפה'); if (!o.stream) miss.push('נחל'); if (!o.seg) miss.push('מקטע'); if (!o.auth) miss.push('רשות'); if (!o.event) miss.push('תיק סערה'); if (!o.dmg) miss.push('קיום נזק');
  if (miss.length) chk.push('צריך להשלים: ' + miss.join(', ') + '.');
  o.check = chk.join('\n'); return o;
}
export function ops(id, o, U, now, why = 'דיווח מהשטח מהאפליקציה') {
  const ref = 'fld-' + id.replace(/_/g, '-'), full = v => v !== '' && v !== null && !(Array.isArray(v) && !v.length);
  return {ref, ops: [{op: 'set', path: 'observations/' + ref, data: {...o, _createdAt: now, _createdBy: U, _editedAt: now, _editedBy: U, _editors: [U], _src: 'app'}},
    {op: 'set', path: 'floodlog/' + U + '/items/l-' + ref, data: {col: 'observations', ref, by: U, byName: 'תומר (דרך Claude)', at: now, kind: 'create', why, diff: Object.entries(o).filter(x => full(x[1])).map(([k, b]) => ({k, a: null, b}))}}]};
}

if (arg('reports')) {
  const j = f => f ? JSON.parse(fs.readFileSync(f, 'utf8')) : {}, map = readMap(arg('map')), segs = new Map(readDocs(arg('segs')).map(x => [x.id, x.data])), events = readDocs(arg('events')), links = j(arg('links')), words = j(arg('words')), now = new Date().toISOString();
  if (!segs.size || !events.length) throw new Error('empty input');
  const files = [];
  for (const id of arg('ids').split(',')) {
    if (!/^\d{4}-\d\d-\d\d_\d{6}_[a-z0-9]+$/.test(id)) throw new Error('id'); const r = j(path.join(arg('reports'), id, 'report.json'));
    if (!(links[id] || []).length || !links[id].every(u => u.startsWith('https://besor1.sharepoint.com/sites/NikuzSharepoint/Shared%20Documents/'))) throw new Error('links ' + id);
    const o = await build(r, {map, segs, events, links: links[id], words: words[id] || {}}), x = ops(id, o, arg('user'), now);
    files.push(...x.ops.map((w, i) => { const f = path.resolve(arg('out'), x.ref + (i ? '.log' : '') + '.json'); fs.writeFileSync(f, JSON.stringify(w.data)); return {op: w.op, path: w.path, file_path: f}; })); console.log(x.ref, '|', o.place, '|', o.auth, '|', o.stream, '|', o.seg, '|', o.event, '|', o.types.join(','));
  }
  console.log(JSON.stringify(files));
}

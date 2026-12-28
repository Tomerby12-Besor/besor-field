'use strict';
/* Reads the date and the place that a camera stored in a JPEG. Returns {when: 'YYYY-MM-DDTHH:MM' or '', gps: {lat, lon} or null} */
async function readExif(file) {
  const out = {when: '', gps: null};
  try {
    const v = new DataView(await file.slice(0, 262144).arrayBuffer()); if (v.getUint16(0) !== 0xFFD8) return out;
    let p = 2; while (p < v.byteLength - 10 && !(v.getUint16(p) === 0xFFE1 && v.getUint32(p + 4) === 0x45786966)) { if (v.getUint8(p) !== 0xFF) return out; p += 2 + v.getUint16(p + 2); }
    if (p >= v.byteLength - 10) return out;
    const T = p + 10, le = v.getUint16(T) === 0x4949, u16 = o => v.getUint16(o, le), u32 = o => v.getUint32(o, le), SIZE = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1};
    const dir = o => { const m = {}; for (let i = 0, n = u16(T + o); i < n; i++) { const e = T + o + 2 + i * 12, type = u16(e + 2), count = u32(e + 4); m[u16(e)] = {count, at: (SIZE[type] || 1) * count > 4 ? T + u32(e + 8) : e + 8, val: type === 3 ? u16(e + 8) : u32(e + 8)}; } return m; };
    const text = x => { let s = ''; for (let i = 0; x && i < x.count && i < 40; i++) { const c = v.getUint8(x.at + i); if (!c) break; s += String.fromCharCode(c); } return s; };
    const main = dir(u32(T + 4));
    try {
      const ex = main[0x8769] ? dir(main[0x8769].val) : {}, d = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d)/.exec(text(ex[0x9003]) || text(ex[0x9004]));
      if (d && +d[1] > 2000 && !isNaN(Date.parse(`${d[1]}-${d[2]}-${d[3]}T${d[4]}:${d[5]}Z`))) out.when = `${d[1]}-${d[2]}-${d[3]}T${d[4]}:${d[5]}`;
    } catch (e) {}
    if (main[0x8825]) {
      const g = dir(main[0x8825].val), deg = x => [0, 1, 2].reduce((s, i) => s + u32(x.at + i * 8) / (u32(x.at + i * 8 + 4) || NaN) / 60 ** i, 0);
      if (g[2] && g[4]) { const lat = deg(g[2]) * (text(g[1]) === 'S' ? -1 : 1), lon = deg(g[4]) * (text(g[3]) === 'W' ? -1 : 1); if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat || lon)) out.gps = {lat: +lat.toFixed(6), lon: +lon.toFixed(6)}; }
    }
  } catch (e) {}
  return out;
}

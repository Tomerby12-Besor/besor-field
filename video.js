'use strict';
/* Videos from the gallery. A phone video is far too big to send from the field and to store (about 100 MB a minute),
   so it is converted here, on the phone, to small MP4 files of up to a minute each. mediabunny.js is loaded only when needed */
const PART = 60, MAX_SEC = 300, FILE_MAX = 6.8e6, FILE_AIM = 6.1e6;
class VideoError extends Error { constructor(text) { super(text); this.text = text; } }

/* the date and the place that the phone stored in the video, in the same form as readExif */
async function readVideoInfo(file) {
  const out = {when: '', gps: null};
  try {
    let at = 0, moov = null;
    for (let n = 0; n < 200 && at + 8 <= file.size; n++) {
      const h = new DataView(await file.slice(at, at + 16).arrayBuffer()); let size = h.getUint32(0); const type = h.getUint32(4);
      if (size === 1) size = Number(h.getBigUint64(8)); else if (size === 0) size = file.size - at; if (size < 8) break;
      if (type === 0x6D6F6F76) { if (size < 5e7) moov = new Uint8Array(await file.slice(at, at + size).arrayBuffer()); break; } at += size;
    }
    if (!moov) return out;
    const v = new DataView(moov.buffer), s = new TextDecoder('latin1').decode(moov), m = s.indexOf('mvhd');
    if (m > 0) { const sec = v.getUint8(m + 4) === 1 ? Number(v.getBigUint64(m + 8)) : v.getUint32(m + 8), ms = (sec - 2082844800) * 1000; if (ms > Date.UTC(2001, 0, 1)) { const t = ilTime(ms); out.when = t.date + 'T' + t.time; } }
    /* Android keeps the place under "©xyz", iPhone under a key of its own, both as +31.3000+035.0752/ */
    if (/\xA9xyz|location\.ISO6709/.test(s)) { const g = /([+-]\d{1,2}\.\d{2,})([+-]\d{1,3}\.\d{2,})/.exec(s); if (g && Math.abs(g[1]) <= 90 && Math.abs(g[2]) <= 180 && (+g[1] || +g[2])) out.gps = {lat: +(+g[1]).toFixed(6), lon: +(+g[2]).toFixed(6)}; }
  } catch (e) {}
  return out;
}

/* returns the parts, ready to send */
async function shrinkVideo(file, progress) {
  let M; try { M = await import('./mediabunny.js'); } catch (e) { throw new VideoError('הכנת הסרטון לא נטענה. צריך לפתוח את האפליקציה פעם אחת עם קליטה ולנסות שוב.'); }
  const cannot = 'הטלפון לא הצליח להכין את הסרטון. אפשר לשלוח תמונה במקומו.';
  if (!self.VideoEncoder || !self.VideoDecoder) throw new VideoError('הדפדפן בטלפון ישן מדי לסרטונים. צריך לעדכן אותו, או לשלוח תמונה.');
  const input = new M.Input({formats: M.ALL_FORMATS, source: new M.BlobSource(file)});
  try {
    const vt = await input.getPrimaryVideoTrack(), au = await input.getPrimaryAudioTrack(); if (!vt) throw new VideoError(cannot);
    const start = Math.max(0, await vt.getFirstTimestamp()), sec = await vt.computeDuration() - start;
    if (sec > MAX_SEC + 1) throw new VideoError('הסרטון ארוך מ-5 דקות. צריך לקצר אותו בגלריה ולנסות שוב.');
    const n = Math.max(1, Math.ceil((sec - 1) / PART)), len = sec / n, W = await vt.getDisplayWidth(), H = await vt.getDisplayHeight();
    const small = au && await M.canEncodeAudio('aac', {numberOfChannels: 1, sampleRate: 48000, bitrate: 64000}).catch(() => false);
    const aRate = !au ? 0 : small ? 64000 : (await au.computePacketStats(200)).averageBitrate, out = [];
    for (let i = 0; i < n; i++) {
      let rate = Math.min(2.5e6, Math.max(2e5, FILE_AIM * 8 / len - aRate)), blob = null;
      for (let t = 0; t < 3 && !blob; t++) {
        const k = Math.min(1, (rate > 1.4e6 ? 720 : 480) / Math.min(W, H)), even = x => Math.max(2, Math.round(x * k / 2) * 2), target = new M.BufferTarget();
        const c = await M.Conversion.init({input, showWarnings: false, tags: {}, trim: {start: start + i * len, end: start + (i + 1) * len},
          output: new M.Output({format: new M.Mp4OutputFormat({fastStart: 'in-memory'}), target}),
          video: x => x.number === vt.number ? {codec: 'avc', width: even(W), height: even(H), fit: 'fill', frameRate: 25, bitrate: Math.round(rate), forceTranscode: true, allowRotationMetadata: false} : {discard: true},
          audio: x => !au || x.number !== au.number ? {discard: true} : small ? {codec: 'aac', numberOfChannels: 1, sampleRate: 48000, bitrate: 64000} : {}});
        if (!c.isValid || c.discardedTracks.some(d => d.track === vt)) throw new VideoError(cannot);
        c.onProgress = p => progress(Math.min(99, Math.round((i + p) / n * 100)));
        await c.execute(); const size = target.buffer.byteLength;
        if (size <= FILE_MAX) blob = new Blob([target.buffer], {type: 'video/mp4'}); else rate = rate * FILE_AIM / size * .9;
      }
      if (!blob) throw new VideoError(cannot); out.push(blob);
    }
    return out;
  } catch (e) { throw e instanceof VideoError ? e : new VideoError(cannot); }
  finally { input.dispose && input.dispose(); }
}

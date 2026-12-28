'use strict';
const $ = i => document.getElementById(i); let link = '';
const say = (t, k) => { const e = $('status'); e.hidden = false; e.className = k || ''; e.textContent = t; e.style.marginTop = '16px'; };
$('make').onclick = async () => {
  const n = $('n').value.trim(), t = $('t').value.trim(); link = ''; $('copy').hidden = true;
  if (!n || !t) { say('צריך למלא שם ומפתח.', 'bad'); return; }
  say('בודק...', 'wait');
  try {
    const h = {Authorization: 'Bearer ' + t, Accept: 'application/vnd.github+json'}, r = await fetch(API, {headers: h});
    if (!r.ok) { say('המפתח לא מתאים לתיבה ' + REPO + '. צריך לבדוק שבחרת את המאגר הזה.', 'bad'); return; }
    const j = await r.json(); if (!j.private) { say('התיבה ציבורית. צריך להפוך אותה לפרטית לפני שממשיכים.', 'bad'); return; }
    /* a blob is written but belongs to no branch: it only proves the key may write */
    const w = await fetch(API + '/git/blobs', {method: 'POST', headers: h, body: JSON.stringify({content: 'check', encoding: 'utf-8'})});
    if (!w.ok) { say('המפתח יכול לקרוא אבל לא לכתוב. צריך Contents: Read and write.', 'bad'); return; }
    link = new URL('./', location.href).href.split('#')[0] + '#' + new URLSearchParams({t, n}); say('המפתח תקין והקישור מוכן.'); $('copy').hidden = false;
  } catch (e) { say('אין חיבור ל-GitHub. נסה שוב.', 'bad'); }
};
$('copy').onclick = async () => { try { await navigator.clipboard.writeText(link); say('הקישור הועתק. עכשיו שולחים אותו למפקח.'); } catch (e) { say('ההעתקה נחסמה בדפדפן.', 'bad'); } };

// Backs up everything the dashboard saves in this browser to the Google Sheet "Quality Jobs - Dashboard Backup",
// and puts back anything that has gone missing. The sheet is a log: rows are only ever added, never overwritten,
// so earlier versions of every item stay there. Passwords, API keys and tokens are never sent.
// Load this first in <head>, so it can tell what the browser really had before the page wrote its defaults.
(() => {
  const SHEET = '1AJlx103-dKohMuJcW02JBn1OKWZM1y3f6_vG3Ra_RWc';
  const TAB = 'Log';
  const READ = 'https://script.google.com/macros/s/AKfycbzc7EaBrdRv3bmdkTIf4ZMl1dWIpTmzL6_RKUAFFf4z9m74TafFxw4LYOmarBeON_KP/exec';
  const WRITE = 'https://script.google.com/macros/s/AKfycbyGiq2AUfLNVl_coQ9ndmbRovLyIOjlgL9LImltBrYLh1P8IlVsvSYoeNSBZT3qxOmk/exec';
  const COLUMNS = 60, ROWS = 4000, CHUNK = 15000, EVERY = 30000;
  const MAX_DELETES = 5;                       // more than this vanishing at once is a wipe, not an edit
  const COLUMN = 'qjbk_col', DEVICE = 'qjbk_device', SEEN = 'qjbk_seen';

  if (new URLSearchParams(location.search).has('hub')) return;
  if (['localhost', '127.0.0.1'].includes(location.hostname)) return;   // test copies must not write to the real backup

  const SKIP = /^(qjbk_|qjstore_)|cache|_unlocked$|^qj_ticket_sheets$|(token|secret|passw|_pw$|_pass$|_key$|apikey|webhook)/i;
  const SECRET = /(sk-[A-Za-z0-9_-]{20,}|xox[a-z]-[A-Za-z0-9-]{10,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|EAA[A-Za-z0-9]{40,}|AIza[A-Za-z0-9_-]{30,})/g;

  const atStart = new Set(Object.keys(localStorage));
  let busy = false, note;

  const hash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 ^ s.charCodeAt(i)) >>> 0; return s.length + ':' + h.toString(36); };
  const mine = () => Object.fromEntries(Object.keys(localStorage)
    .filter(k => !SKIP.test(k) && k !== 'setItem' && k !== 'removeItem' && localStorage.getItem(k) !== null)
    .map(k => [k, localStorage.getItem(k)]));
  const seen = () => { try { return JSON.parse(localStorage.getItem(SEEN)) || {}; } catch (_) { return {}; } };

  async function read() {
    const res = await fetch(`${READ}?id=${SHEET}&sheet=${TAB}&t=${Date.now()}`);
    const rows = await res.json();
    if (!Array.isArray(rows)) throw new Error('could not read the backup sheet');
    return rows;
  }

  async function write(row, col, value) {
    const res = await fetch(WRITE, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ id: SHEET, sheet: TAB, row, col, value }) });
    if (!(await res.json()).ok) throw new Error('could not write to the backup sheet');
  }

  // Newest complete version of every item, from every computer's column
  function latest(rows) {
    const versions = {};
    rows.slice(1).forEach(row => row.forEach((cell, col) => {
      if (!cell) return;
      let r;
      try { r = JSON.parse(cell); } catch (_) { return; }
      const id = col + '|' + r.k + '|' + r.t;
      const v = versions[id] || (versions[id] = { k: r.k, t: r.t, x: r.x, n: r.n || 0, parts: [] });
      if (!r.x) v.parts[r.i] = r.d;
    }));
    const out = {};
    Object.values(versions).forEach(v => {
      const complete = v.x || v.parts.filter(p => p != null).length === v.n;
      if (complete && (!out[v.k] || v.t > out[v.k].t)) out[v.k] = { t: v.t, value: v.x ? null : v.parts.join('') };
    });
    return out;
  }

  // Each computer writes down its own column, so two computers never write over each other
  async function column(rows) {
    let device = localStorage.getItem(DEVICE);
    if (!device) localStorage.setItem(DEVICE, device = 'computer-' + Math.random().toString(36).slice(2, 10));
    const header = rows[0] || [];
    let col = +localStorage.getItem(COLUMN);
    const used = c => rows.reduce((last, row, i) => (row[c - 1] ? i + 1 : last), 0);
    if (col && header[col - 1] === device && used(col) < ROWS - 100) return { col, next: used(col) + 1 };
    for (col = 1; col <= COLUMNS && header[col - 1]; col++);
    if (col > COLUMNS) throw new Error('backup sheet is full');
    await write(1, col, device);
    if (((await read())[0] || [])[col - 1] !== device) throw new Error('column taken, trying again');
    localStorage.setItem(COLUMN, col);
    return { col, next: 2 };
  }

  function show(text, colour) {
    if (!document.body) return;
    if (!note) {
      note = document.createElement('div');
      note.style.cssText = 'position:fixed;left:12px;bottom:6px;z-index:100000;font:600 10px "Plus Jakarta Sans",sans-serif;padding:3px 8px;border-radius:99px;color:#fff;pointer-events:none';
      document.body.appendChild(note);
    }
    note.textContent = text;
    note.style.background = colour;
  }
  const ok = () => show('✓ Backed up to Google Sheet ' + new Date().toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit' }), '#15803d');

  let first = true;

  async function run() {
    let local = mine(), known = seen();
    const changed = () => Object.keys(local).filter(k => known[k] !== hash(local[k]));
    const gone = () => Object.keys(known).filter(k => !(k in local));
    if (!first && !changed().length && !gone().length) return;
    show('Backing up…', '#555');
    const rows = await read();

    if (first) {
      const saved = latest(rows);
      let restored = 0;
      for (const [k, v] of Object.entries(saved)) {
        if (v.value === null || SKIP.test(k)) continue;
        if (!atStart.has(k)) {                 // missing from this browser: put it back
          if (localStorage.getItem(k) !== v.value) restored++;
          localStorage.setItem(k, v.value);
          known[k] = hash(v.value);
        } else if (localStorage.getItem(k) === v.value) {
          known[k] = hash(v.value);
        }
      }
      localStorage.setItem(SEEN, JSON.stringify(known));
      first = false;
      if (restored) return location.reload();
      local = mine();
    }

    let removed = gone();
    if (removed.length > MAX_DELETES) { removed.forEach(k => delete known[k]); removed = []; }   // keep them in the backup
    const send = changed();
    if (!send.length && !removed.length) { localStorage.setItem(SEEN, JSON.stringify(known)); return ok(); }

    let { col, next } = await column(rows);
    const t = Date.now();
    for (const [i, k] of send.entries()) {
      show(`Backing up ${i + 1} of ${send.length}…`, '#555');
      const value = local[k].replace(SECRET, '[not backed up]');
      const n = Math.max(1, Math.ceil(value.length / CHUNK));
      if (next + n > ROWS) throw new Error('column full, moving on');
      for (let part = 0; part < n; part++) await write(next++, col, JSON.stringify({ k, t, i: part, n, d: value.slice(part * CHUNK, (part + 1) * CHUNK) }));
    }
    for (const k of removed) await write(next++, col, JSON.stringify({ k, t, x: 1 }));

    // Read it back; only what is really in the sheet counts as backed up
    const check = latest(await read());
    let missed = 0;
    send.forEach(k => { if (check[k] && check[k].t >= t) known[k] = hash(local[k]); else missed++; });
    removed.forEach(k => { delete known[k]; });
    localStorage.setItem(SEEN, JSON.stringify(known));
    if (missed) throw new Error('not all items arrived');
    ok();
  }

  async function sync() {
    if (busy) return;
    busy = true;
    try {
      if (navigator.locks) await navigator.locks.request('qj-sheet-backup', run);
      else await run();
    } catch (e) {
      console.warn('Backup:', e.message);
      show('Backup not finished · retrying', '#b91c1c');
    }
    busy = false;
  }

  window.addEventListener('load', () => setTimeout(() => { sync(); setInterval(sync, EVERY); }, 2000));
  document.addEventListener('visibilitychange', () => { if (!first) sync(); });
})();

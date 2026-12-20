// Keeps a copy of the dashboard's saved data in a private, password-locked Google Drive store (secure-store.gs).
(() => {
  if (new URLSearchParams(location.search).has('hub')) return; // Agent Hub views never touch the store
  const URL_ = 'https://script.google.com/macros/s/AKfycbw4D4zgoQn4gN8xmZGjvkoYYu4vIu2AKF3OciLGp39uCFthBmcMjcRFgnRp_knv1Ea-kQ/exec';
  const SEEN = 'qjstore_seen';   // fingerprints of what Drive held at the last sync
  const PASS = 'qjstore_pass';   // typed once per computer, never uploaded or backed up
  const MAX_DELETES = 5;         // more than this at once is treated as a wipe, not an edit

  let ready = false, busy = false, pill;

  const hash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 ^ s.charCodeAt(i)) >>> 0; return s.length + ':' + h.toString(36); };
  const local = () => {
    const out = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k.startsWith('qjstore_')) out[k] = localStorage.getItem(k);
    }
    return out;
  };
  const seen = () => { try { return JSON.parse(localStorage.getItem(SEEN)) || null; } catch (_) { return null; } };
  const remember = data => localStorage.setItem(SEEN, JSON.stringify(Object.fromEntries(Object.entries(data).map(([k, v]) => [k, hash(v)]))));

  async function call(body) {
    const res = await fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ ...body, password: localStorage.getItem(PASS) }) });
    const out = await res.json();
    if (!out.ok) throw new Error(out.error);
    return out;
  }

  function status(text, colour) {
    if (!pill) {
      pill = document.createElement('button');
      pill.id = 'qjstore-pill';
      pill.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:100000;border:0;border-radius:99px;padding:9px 14px;font:600 12px "Plus Jakarta Sans",sans-serif;color:#fff;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.25)';
      pill.onclick = () => (ready ? sync() : ask());
      document.body.appendChild(pill);
    }
    pill.textContent = text;
    pill.style.background = colour;
  }

  function ask(message) {
    if (document.getElementById('qjstore-box')) return;
    const box = document.createElement('form');
    box.id = 'qjstore-box';
    box.style.cssText = 'position:fixed;inset:0;z-index:100001;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:16px';
    box.innerHTML = `<div style="background:#fff;color:#121212;border-radius:16px;padding:26px;width:340px;max-width:100%;font-family:'Plus Jakarta Sans',sans-serif">
      <div style="font-size:18px;font-weight:800;margin-bottom:6px">Private storage</div>
      <div style="font-size:13px;margin-bottom:14px;color:#555">${message || 'Type your storage password to save this dashboard to your Google Drive.'}</div>
      <input type="password" autocomplete="current-password" required style="width:100%;box-sizing:border-box;padding:11px;border:1px solid #ccc;border-radius:8px;font-size:15px">
      <button style="width:100%;margin-top:12px;padding:11px;border:0;border-radius:8px;background:#A97C3F;color:#fff;font-weight:700;cursor:pointer">Connect</button>
      <button type="button" style="width:100%;margin-top:6px;padding:8px;border:0;background:none;color:#777;cursor:pointer">Not now</button>
    </div>`;
    box.querySelector('button[type=button]').onclick = () => box.remove();
    box.onsubmit = e => {
      e.preventDefault();
      localStorage.setItem(PASS, box.querySelector('input').value);
      box.remove();
      connect();
    };
    document.body.appendChild(box);
    box.querySelector('input').focus();
  }

  function fail(e) {
    if (e.message === 'wrong_password') {
      localStorage.removeItem(PASS);
      ready = false;
      status('Connect private storage', '#b45309');
      return ask('That password did not match. Try again.');
    }
    status('Not saved to Drive yet · retrying', '#b91c1c');
  }

  // First step after the password: bring this browser and Drive into line without losing either side.
  async function connect() {
    if (busy) return;
    busy = true;
    status('Connecting…', '#555');
    try {
      const remote = (await call({ action: 'load' })).data;
      const mine = local(), before = seen(), upload = {};
      let changed = 0;
      for (const [k, v] of Object.entries(mine)) {
        if (!(k in remote)) upload[k] = v;                                  // only here
        else if (remote[k] !== v && before && before[k] !== hash(v)) upload[k] = v; // edited here since last sync
      }
      for (const [k, v] of Object.entries(remote)) {
        if (k in upload || mine[k] === v) continue;
        if (k in mine) localStorage.setItem('qjstore_old_' + k, mine[k]);
        localStorage.setItem(k, v);                                         // newer in Drive
        changed++;
      }
      if (Object.keys(upload).length) await call({ action: 'save', changes: upload });

      // Read it all back and compare, item by item
      const check = (await call({ action: 'load' })).data;
      const now = local();
      const missing = Object.keys(now).filter(k => check[k] !== now[k]);
      remember(check);
      ready = true;
      busy = false;
      if (changed) return location.reload();
      if (missing.length) return sync();
      status(`✓ Saved to Drive · ${Object.keys(now).length} of ${Object.keys(now).length} items checked`, '#15803d');
    } catch (e) {
      busy = false;
      fail(e);
    }
  }

  // Send whatever changed since the last save
  async function sync() {
    if (!ready || busy) return;
    const before = seen() || {}, mine = local(), changes = {};
    for (const [k, v] of Object.entries(mine)) if (before[k] !== hash(v)) changes[k] = v;
    const gone = Object.keys(before).filter(k => !(k in mine));
    if (gone.length <= MAX_DELETES) gone.forEach(k => { changes[k] = null; });
    else { ready = false; return connect(); }   // browser was wiped: restore from Drive instead of deleting there
    if (!Object.keys(changes).length) return;
    busy = true;
    try {
      await call({ action: 'save', changes });
      const after = { ...before };
      for (const [k, v] of Object.entries(changes)) { if (v === null) delete after[k]; else after[k] = hash(v); }
      localStorage.setItem(SEEN, JSON.stringify(after));
      status('✓ Saved to Drive · ' + new Date().toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit' }), '#15803d');
    } catch (e) {
      fail(e);
    }
    busy = false;
  }

  function start() {
    const typed = sessionStorage.getItem(PASS); // typed in this tab before it was remembered
    if (typed) { localStorage.setItem(PASS, typed); sessionStorage.removeItem(PASS); }
    setInterval(() => (ready ? sync() : localStorage.getItem(PASS) && connect()), 5000);
    document.addEventListener('visibilitychange', sync);
    if (localStorage.getItem(PASS)) return connect();
    status('Connect private storage', '#b45309');
    if (seen()) ask(); // this browser is already set up, so ask straight away
  }
  window.addEventListener('load', () => setTimeout(start, 1500));
})();

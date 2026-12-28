// Client Tickets: a live to-do list built from two Google Sheets (client requests and client communications).
// The sheets are the only place anything is kept: ticking a ticket writes Status and the done time into its row.
window.QJTickets = (() => {
  const SHEETS = {
    request: { id: '1X6EudLYJszn9UXq7HdcvbhAsci60D067AZ0QXprAqO4', tab: 'Tickets', idColumn: 'ticket id', doneColumn: 'completed at', openStatus: 'New' },
    comm:    { id: '1VNR0O-6IiHVezYlW089iVrDSs5WL9jfbTUVN7LrIMdc', tab: 'Comms', idColumn: 'comm id', doneColumn: 'done at', openStatus: 'To Do' },
  };
  const WRITE = 'https://script.google.com/macros/s/AKfycbyGiq2AUfLNVl_coQ9ndmbRovLyIOjlgL9LImltBrYLh1P8IlVsvSYoeNSBZT3qxOmk/exec';
  const OLD_TICKS = 'qj_ticket_done';  // ticks made before they were saved in the sheets
  const EVERY = 60000;

  let items = [], checked = null, problem = '', busy = false, filter = 'open', drawn = '';
  let known = null;                    // ids seen on the first load, so later arrivals are marked NEW
  const fresh = new Set();

  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // "28/12/2026 8:26 PM" (day first)
  function when(text) {
    const m = String(text || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\D+(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?)?/i);
    if (!m) return Date.parse(text) || 0;
    let h = +(m[4] || 0);
    if (m[6]) h = (h % 12) + (/pm/i.test(m[6]) ? 12 : 0);
    return new Date(+m[3], +m[2] - 1, +m[1], h, +(m[5] || 0)).getTime();
  }

  function age(time) {
    if (!time) return '';
    const hours = Math.floor((Date.now() - time) / 3600000);
    if (hours < 1) return 'just now';
    if (hours < 24) return hours + 'h ago';
    const days = Math.floor(hours / 24);
    return days === 1 ? '1 day ago' : days + ' days ago';
  }

  async function read(sheet) {
    const res = await fetchWT(`${PROXY_URL}?id=${sheet.id}&sheet=${sheet.tab}&t=${Date.now()}`, {}, 60000);
    const rows = await res.json();
    if (!Array.isArray(rows) || !rows.length) throw new Error('unreadable');
    const head = rows[0].map(h => String(h).toLowerCase());
    const column = name => head.findIndex(h => h.startsWith(name));
    const records = rows.slice(1).map((row, i) => {
      const get = name => String(row[column(name)] == null ? '' : row[column(name)]).trim();
      get.row = i + 2;                 // row number in the sheet
      return get;
    });
    return { records, column };
  }

  const closed = status => /done|complete|closed|resolved|cancel/i.test(status);

  const fromRequest = get => ({
    id: get('ticket id'), kind: 'request', client: get('client'), contact: get('contact name'), phone: get('contact phone'),
    email: '', source: [get('source'), get('chat name')].filter(Boolean).join(' · '), tag: get('request type'),
    summary: get('request summary'), created: when(get('created')), priority: get('priority'), amount: '',
    status: get('status'), approval: get('approval'), closedInSheet: closed(get('status')),
    said: get('message quote'), saidLabel: 'What they said', next: get('proposed action'), nextLabel: 'Proposed action',
    links: '', notes: get('notes'),
  });

  const fromComm = get => ({
    id: get('comm id'), kind: 'comm', client: get('client'), contact: get('contact name'), phone: get('contact phone'),
    email: get('contact email'), source: get('channel'), tag: get('trigger'),
    summary: get('what happened').split('\n')[0], created: when(get('created')), priority: get('priority'), amount: get('amount'),
    status: get('status'), approval: '', closedInSheet: closed(get('status')),
    said: get('what happened'), saidLabel: 'What happened', next: get('what to tell them'), nextLabel: 'Suggested reply',
    links: get('link'), notes: get('notes'),
  });

  const pending = new Map();           // ticks still being written: id -> done or not
  let version = 0, saveError = '';

  async function refresh() {
    if (busy) return;
    busy = true;
    draw();
    try {
      const started = version;
      const [requests, comms] = await Promise.all([read(SHEETS.request), read(SHEETS.comm)]);
      if (started === version) {       // otherwise a tick was saved while reading, so this copy is out of date
        items = [...requests.records.map(fromRequest), ...comms.records.map(fromComm)].filter(t => t.id && t.client);
        if (known) items.forEach(t => { if (!known.has(t.id)) fresh.add(t.id); });
        known = new Set([...(known || []), ...items.map(t => t.id)]);
        checked = new Date();
        problem = '';
      }
    } catch (e) {
      problem = 'Could not read the sheets just now. It will try again in a minute.';
    }
    busy = false;
    badge();
    draw();
    moveOldTicks();
  }

  const isDone = t => pending.has(t.id) ? pending.get(t.id) : t.closedInSheet;

  async function write(sheet, row, col, value) {
    const res = await fetch(WRITE, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ id: sheet.id, sheet: sheet.tab, row, col, value }) });
    if (!(await res.json()).ok) throw new Error('not saved');
  }

  async function setDone(t, finished) {
    if (pending.has(t.id)) return;
    pending.set(t.id, finished);
    saveError = '';
    badge();
    draw();
    try {
      const sheet = SHEETS[t.kind];
      const { records, column } = await read(sheet);   // find the row now, in case rows have moved
      const found = records.find(get => get(sheet.idColumn) === t.id);
      const statusCol = column('status') + 1, doneCol = column(sheet.doneColumn) + 1;
      if (!found || !statusCol) throw new Error('row not found');
      const stamp = new Date().toLocaleString('en-AU', { timeZone: 'Australia/Melbourne', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
      const status = finished ? 'Done' : sheet.openStatus;
      if (doneCol) await write(sheet, found.row, doneCol, finished ? stamp : '');
      await write(sheet, found.row, statusCol, status);
      t.status = status;
      t.closedInSheet = finished;
    } catch (e) {
      saveError = `${t.id} did not save to the sheet. Please tick it again.`;
    }
    version++;
    pending.delete(t.id);
    badge();
    draw();
  }

  function moveOldTicks() {
    let old;
    try { old = JSON.parse(localStorage.getItem(OLD_TICKS)); } catch (_) {}
    if (!old || !items.length) return;
    localStorage.removeItem(OLD_TICKS);
    items.filter(t => old[t.id] && !t.closedInSheet).forEach(t => setDone(t, true));
  }

  function badge() {
    const open = items.filter(t => !isDone(t)).length;
    NAV_STRUCTURE.pm.subs.find(s => s.id === 'pm-tickets').label = '🎫 Client Tickets' + (open ? ` (${open})` : '');
    _renderSidebarNav();
  }

  function card(t) {
    const finished = isDone(t);
    const colour = t.priority === 'High' ? 'var(--red)' : t.priority === 'Low' ? 'var(--border2)' : 'var(--amber)';
    const chip = (text, style = '') => text ? `<span style="font-size:0.62rem;font-weight:700;padding:3px 8px;border-radius:99px;background:var(--surface2);white-space:nowrap;${style}">${esc(text)}</span>` : '';
    const block = (label, text) => text ? `<div style="margin-top:0.75rem"><div style="font-size:0.58rem;font-weight:800;text-transform:uppercase;letter-spacing:0.08em;color:var(--muted);margin-bottom:0.25rem">${label}</div><div style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(text)}</div></div>` : '';
    const urls = t.links.split(/\s*\|\s*/).filter(u => /^https:\/\//.test(u));
    const number = (t.phone.match(/\+?\d[\d ]{7,}/) || [''])[0].replace(/\D/g, '');
    const amount = t.amount && !isNaN(+t.amount.replace(/[$,]/g, '')) ? '$' + (+t.amount.replace(/[$,]/g, '')).toLocaleString('en-AU') : t.amount;
    const related = (t.notes.match(/related ticket (QJ-\d+)/i) || [])[1];
    return `<div style="background:var(--surface);border:1px solid var(--border2);border-left:4px solid ${colour};border-radius:12px;padding:1rem 1.1rem;display:flex;gap:0.9rem;align-items:flex-start;${finished ? 'opacity:0.55' : ''}">
      <input type="checkbox" data-tick="${esc(t.id)}" ${finished ? 'checked' : ''} ${pending.has(t.id) ? 'disabled' : ''} aria-label="Mark ${esc(t.id)} done" style="width:20px;height:20px;margin-top:2px;flex:none;cursor:pointer;accent-color:var(--green)">
      <div style="min-width:0;flex:1">
        <div style="display:flex;flex-wrap:wrap;gap:0.4rem;align-items:center;margin-bottom:0.35rem">
          <strong style="font-size:0.95rem">${esc(t.client)}</strong>
          ${fresh.has(t.id) ? chip('NEW', 'background:var(--green);color:#fff') : ''}
          ${chip(t.tag)}${chip(amount)}${chip(t.priority === 'High' ? 'High priority' : '', 'color:var(--red)')}
          <span style="margin-left:auto;font-size:0.65rem;color:var(--muted)">${esc(t.id)} · ${age(t.created)}</span>
        </div>
        <div style="overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${esc(t.summary)}</div>
        <div style="font-size:0.68rem;color:var(--muted);margin-top:0.4rem;overflow-wrap:anywhere">${esc([t.contact, t.phone, t.source].filter(Boolean).join(' · '))}${related ? ' · same matter as ' + esc(related) : ''}</div>
        <details data-open="${esc(t.id)}" style="margin-top:0.55rem">
          <summary style="cursor:pointer;font-size:0.7rem;font-weight:700;color:var(--accent)">Details</summary>
          ${block(t.saidLabel, t.said)}${block(t.nextLabel, t.next)}
          ${block('Email', t.email)}${block('Approval', t.approval)}${block('Status in sheet', t.status)}${block('Notes', t.notes)}
          <div style="display:flex;flex-wrap:wrap;gap:0.5rem;margin-top:0.8rem">
            ${t.kind === 'comm' && t.next ? `<button data-copy="${esc(t.id)}" class="qjt-btn">Copy reply</button>` : ''}
            ${number ? `<a class="qjt-btn" target="_blank" rel="noopener" href="https://wa.me/${number}">Open WhatsApp</a>` : ''}
            ${urls.map(u => `<a class="qjt-btn" target="_blank" rel="noopener" href="${esc(u)}">${u.includes('stripe') ? 'Open in Stripe' : 'Open link'}</a>`).join('')}
          </div>
        </details>
      </div>
    </div>`;
  }

  function draw() {
    const el = document.getElementById('app-pm-tickets');
    if (!el) return;
    const rank = t => ({ High: 0, Low: 2 }[t.priority] ?? 1);
    const open = items.filter(t => !isDone(t)).sort((a, b) => rank(a) - rank(b) || b.created - a.created);
    const finished = items.filter(t => isDone(t)).sort((a, b) => b.created - a.created);
    const views = {
      open: ['All open', open],
      request: ['Client requests', open.filter(t => t.kind === 'request')],
      comm: ['Payments & follow-ups', open.filter(t => t.kind === 'comm')],
      done: ['Done', finished],
    };
    const warning = saveError || problem;
    const status = warning || (checked ? `Checked ${checked.toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit' })} · looks for new ones every minute` : 'Loading your tickets…');
    const body = !checked ? '' : views[filter][1].map(card).join('') || '<div style="color:var(--muted)">Nothing here. You are all caught up.</div>';

    const html = `<style>.qjt-btn{font:700 0.68rem 'Plus Jakarta Sans',sans-serif;padding:6px 11px;border-radius:8px;border:1px solid var(--border2);background:var(--surface);color:var(--text);cursor:pointer;text-decoration:none}</style>
      <div style="display:flex;flex-wrap:wrap;gap:0.75rem;align-items:center;margin-bottom:0.35rem">
        <div style="font-size:1.4rem;font-weight:900;letter-spacing:-0.04em">🎫 Client Tickets</div>
        <button class="qjt-btn" data-refresh style="margin-left:auto">${busy ? 'Checking…' : '↻ Check now'}</button>
      </div>
      <div style="font-size:0.7rem;color:${warning ? 'var(--red)' : 'var(--muted)'};margin-bottom:1rem">${esc(status)}</div>
      <div style="display:flex;flex-wrap:wrap;gap:0.5rem;margin-bottom:1rem">
        ${Object.entries(views).map(([key, [label, list]]) => `<button class="qjt-btn" data-filter="${key}" style="${key === filter ? 'background:var(--nav-bg);color:var(--nav-text)' : ''}">${label} (${list.length})</button>`).join('')}
      </div>
      <div style="display:flex;flex-direction:column;gap:0.75rem;max-width:920px;font-size:0.8rem;line-height:1.5">${body}</div>`;

    if (html === drawn && el.firstChild) return;
    const wasOpen = new Set([...el.querySelectorAll('details[open]')].map(d => d.dataset.open));
    el.innerHTML = drawn = html;
    el.querySelectorAll('details').forEach(d => { d.open = wasOpen.has(d.dataset.open); });
  }

  document.addEventListener('click', e => {
    if (!e.target.closest('#app-pm-tickets')) return;
    const view = e.target.closest('[data-filter]'), copy = e.target.closest('[data-copy]');
    if (view) { filter = view.dataset.filter; draw(); }
    if (e.target.closest('[data-refresh]')) refresh();
    if (copy) {
      const t = items.find(i => i.id === copy.dataset.copy);
      navigator.clipboard.writeText(t.next).then(() => { copy.textContent = 'Copied'; }, () => { copy.textContent = 'Select the text above'; });
    }
  });

  document.addEventListener('change', e => {
    const id = e.target.dataset && e.target.dataset.tick;
    if (!id) return;
    const t = items.find(i => i.id === id);
    if (t) setDone(t, e.target.checked);
  });

  const show = () => { drawn = ''; draw(); refresh(); };
  setInterval(() => { if (!document.hidden) refresh(); }, EVERY);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  window.addEventListener('load', () => setTimeout(refresh, 800));

  return { show, refresh };
})();

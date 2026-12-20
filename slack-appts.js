// "Appts booked today" from Slack #booking-alerts (posted by the Make automation, client name on line 1)
(() => {
  const CHANNEL_NAME = 'booking-alerts';
  let channel = null;
  const CLIENTS = '1wA5UlvTW0gQqqEL0rJNjHz3191ggmAAqXno9T-_yErw';
  const OVERRIDES = { 'caton construction': 'Rose' }; // sheet says Ayessa but Rose manages them
  const ALIASES = {
    'better building': 'betterbuilding and construction', 'better building construction': 'betterbuilding and construction',
    'ck home renovations': 'the ck team', 'ck team': 'the ck team', 'auspro windows and doors': 'auspro windows',
    'jds developments': 'jds developments aus', 'established renovations': 'established renovations group',
    'kbg developments': 'kbg renovations', 'csw': 'canterbury steel works',
  };
  const norm = s => String(s || '').toLowerCase().replace(/&amp;|&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const auDay = d => d.toLocaleDateString('en-CA', { timeZone: 'Australia/Melbourne' });

  let agents = null, state = { status: 'loading' }, busy = false;

  async function loadAgents() {
    const rows = await (await fetch(`${PROXY_URL}?id=${CLIENTS}&sheet=Clients`)).json();
    if (!Array.isArray(rows) || rows.length < 2) throw new Error('Could not read the Clients sheet');
    const map = {};
    for (const r of rows.slice(1)) {
      const name = norm(r[0]), agent = String(r[1] || '').trim();
      if (name) map[name] = OVERRIDES[name] || (agent === 'Jules' ? 'Rose' : agent);
    }
    return map;
  }

  function parse(messages, today) {
    const seen = new Set(), list = [];
    for (const m of messages) {
      const text = String(m.text || '');
      // "New Consultation Booked" then the company on line 2 (older format: company first)
      const lines = text.split('\n').map(l => l.replace(/[*_]/g, '').trim()).filter(Boolean);
      const isNew = /^new consultation booked/i.test(lines[0] || '');
      if (!(isNew || /has booked an appointment/i.test(text)) || auDay(new Date(m.ts * 1000)) !== today) continue;
      const client = String(lines[isNew ? 1 : 0] || '').replace(/&amp;/g, '&');
      const field = label => ((text.match(new RegExp(label + ':\\*?[ \\t]*-?[ \\t]*(.*)', 'i')) || [])[1] || '').replace(/[*_]/g, '').trim();
      const lead = field('Name');
      if (!client || /^test\b/i.test(lead) || /^(test|snapshot)/i.test(client)) continue;
      const contact = (text.match(/contacts\/detail\/(\w+)/) || [])[1] || field('Phone').replace(/\D/g, '').slice(-9) || lead || m.ts;
      const key = norm(client) + '|' + contact;
      if (!seen.has(key)) { seen.add(key); list.push({ client, lead }); }
    }
    return list;
  }

  function tally(messages, day) {
    const by = {}, other = {};
    for (const { client, lead } of parse(messages, day).reverse()) { // Slack sends newest first
      const key = norm(client);
      const agent = agents.map[ALIASES[key] || key];
      if (['Rose', 'Ayessa', 'Rachel'].includes(agent)) (by[agent] = by[agent] || []).push({ client, lead });
      else other[client] = (other[client] || 0) + 1;
    }
    return { by, other };
  }
  window.tallySlackDay = tally; // for checking a past day

  async function refresh() {
    const token = localStorage.getItem('qj_slack_token');
    if (!token) { state = { status: 'setup' }; return paint(); }
    if (busy) return;
    busy = true;
    try {
      if (!agents || Date.now() - agents.at > 600000) agents = { at: Date.now(), map: await loadAgents() };
      if (!channel) {
        const list = await (await fetch(`${PROXY_URL}?service=slack_channels&token=${encodeURIComponent(token)}`)).json();
        if (!list.ok) throw new Error(list.error);
        channel = (list.channels || []).find(c => c.name === CHANNEL_NAME)?.id;
        if (!channel) throw new Error('channel_not_found');
      }
      const data = await (await fetch(`${PROXY_URL}?service=slack_history&channel=${channel}&token=${encodeURIComponent(token)}`)).json();
      if (!data.ok) throw new Error(data.error);
      const today = auDay(new Date()), { by, other } = tally(data.messages || [], today);
      state = { status: 'ok', today, by, other, at: new Date() };
    } catch (e) {
      // keep the last good numbers if only this poll failed
      if (state.status !== 'ok' || state.today !== auDay(new Date())) state = { status: 'error', error: e.message };
    }
    busy = false;
    paint();
  }

  const names = o => Object.entries(o).map(([n, c]) => `${esc(n)}${c > 1 ? ' ×' + c : ''}`).join('<br>');
  // one line per appointment: who was booked, and which company it was for
  const appts = list => list.map(a => `<div style="margin-bottom:.35rem"><strong>${esc(a.lead || 'Name not given')}</strong> · ${esc(a.client)}</div>`).join('');
  const SLACK_HELP = {
    not_in_channel: 'Type /invite @your-bot in #booking-alerts',
    channel_not_found: 'Type /invite @your-bot in #booking-alerts',
    missing_scope: 'The Slack bot needs the channels:history and groups:history scopes',
    invalid_auth: 'The saved Slack token no longer works',
  };

  function paint() {
    for (const [agent, cls] of [['Rose', '.rose'], ['Rose', '.jules'], ['Ayessa', '.ayessa'], ['Rachel', '.rachel']]) {
      const box = document.querySelector(`.agent-card${cls} .agent-appt-stat`);
      if (!box) continue;
      const mine = state.status === 'ok' ? state.by[agent] || [] : [];
      const count = state.status === 'ok' ? mine.length : '—';
      let extra = appts(mine);
      if (state.status === 'setup') extra = '<a href="#" onclick="connectSlackAppts();return false">Connect Slack to count bookings</a>';
      if (state.status === 'error') extra = `Slack: ${esc(SLACK_HELP[state.error] || state.error)} · <a href="#" onclick="connectSlackAppts();return false">change token</a>`;
      box.innerHTML = `<div class="agent-appt-count">${count}</div><div class="agent-appt-label">appts booked today</div>
        ${extra ? `<div class="agent-clients" style="margin-top:.5rem">${extra}</div>` : ''}`;
    }
    const banner = document.querySelector('.today-banner');
    if (!banner) return;
    let note = document.getElementById('slack-appt-note');
    if (!note) { note = document.createElement('div'); note.id = 'slack-appt-note'; note.style.cssText = 'font-size:.75rem;color:var(--muted);text-align:center;margin:-.5rem 0 1.5rem'; banner.after(note); }
    note.innerHTML = state.status !== 'ok' ? '' :
      `Bookings from Slack, checked ${state.at.toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit' })}` +
      (Object.keys(state.other).length ? ` · not under an agent: ${names(state.other).replace(/<br>/g, ', ')}` : '');
  }

  window.connectSlackAppts = () => {
    const token = prompt('Paste your Slack bot token (starts with xoxb-). It is saved in this browser only.');
    if (!token || !token.trim()) return;
    localStorage.setItem('qj_slack_token', token.trim());
    state = { status: 'loading' };
    channel = null;
    paint();
    refresh();
  };
  window.paintSlackAppts = () => { paint(); if (state.status === 'loading' || state.status === 'setup') refresh(); };

  setInterval(() => { if (!document.hidden) refresh(); }, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  refresh();
})();

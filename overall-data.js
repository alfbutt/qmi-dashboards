// Overall Data page: ad spend and leads by city (fulfilment sheet), bookings from client appointment sheets
(() => {
  const CACHE = 'ovd_cache_v1'; // deliberately not qj_: those keys get backed up to the repo
  const CITIES = ['Melbourne','Sydney','Brisbane','Perth','Adelaide','Canberra','Newcastle / Hunter','Wollongong','Gold Coast','Regional VIC','Unassigned'];

  // From each client's overview document
  const CLIENT_CITY = {
    Melbourne: ['Silk Touch Joinery','KBG Renovations','Betterbuilding and Construction','DWS Building Co','Built Better Homes','Quality Built Homes','Auspro Windows','Moonlight Doors & Windows','JCV Building Group','Lifestyle Building Services','Woodstock Building Services (VIC)','MK1 Renovations','UrbanRise Property Group','Established Renovations Group','Kogalo Trades - Renovations & Maintenance','Vicrtory Windows and Doors','Boss Carpentry Group'],
    Sydney: ['The CK Team','Kitchen Tek','Complete Carpentry and Renovations','Caton Construction','Inov8 Constructions','Belle Renovations','Vermont Homes','CitiWide Group','Barbalace Construction','Apex Woodworks','Canterbury Steel Works','Sydney Renovation Group','JDS Developments AUS','Elite Touch Renovations','Rapid Bathroom Specialists','Favourite Home','Allspec Homes'],
    Brisbane: ['Impeccable Interiors','Quality Jobs (Tropical Teulia Landscapes)','Swan & Sons','Spa Space','Imperial Renovations','Renovate Right Homes'],
    Perth: ['Integra Renovations','MKCB Renovations','Trinity Trade Group','Pirme Finish Group','Elegance Tiles and Bath'],
    Adelaide: ['Barco Build','Bisdaq Build'],
    Canberra: ['Concept Construction ACT','TIA Projects','L2 Homes','Streamline Building Projects','Performance Building Solutions'],
    'Newcastle / Hunter': ['2570 Building Company'],
    Wollongong: ['Aust Bath Group'],
    'Regional VIC': ['Cassars On The Move | Renovations'],
  };
  const ALIASES = {
    'ck team': 'The CK Team', 'better building construction': 'Betterbuilding and Construction', 'better building': 'Betterbuilding and Construction',
    'complete carpentry and renovations': 'Complete Carpentry and Renovations', 'jds developments': 'JDS Developments AUS',
    'established renovations': 'Established Renovations Group', 'kbg developments': 'KBG Renovations',
    'auspro windows and doors': 'Auspro Windows', 'ck home renovations': 'The CK Team',
    'canterbury steelworks': 'Canterbury Steel Works', 'csw': 'Canterbury Steel Works', 'woodstock building services vic': 'Woodstock Building Services (VIC)',
  };
  const norm = s => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
  const CITY_BY_NAME = {};
  for (const [city, names] of Object.entries(CLIENT_CITY)) names.forEach(n => CITY_BY_NAME[norm(n)] = city);

  const PLACES = [
    ['Melbourne', /melbourne|geelong/i], ['Sydney', /sydney|parramatta|sutherland/i], ['Brisbane', /brisbane|ipswich/i],
    ['Gold Coast', /gold coast/i], ['Perth', /perth|western australia|mandurah/i], ['Adelaide', /adelaide/i],
    ['Canberra', /canberra|\bact\b/i], ['Newcastle / Hunter', /newcastle|muswellbrook|hunter/i], ['Wollongong', /wollongong|illawarr?a/i],
  ];
  const cityFromText = t => (PLACES.find(([, re]) => re.test(t || '')) || [null])[0];

  let data = null, loading = false, progress = '', error = '';

  async function sheet(id, tab, ms) {
    const res = await fetchWT(`${PROXY_URL}?id=${id}&sheet=${encodeURIComponent(tab)}`, {}, ms || 120000);
    const rows = await res.json();
    if (!Array.isArray(rows)) throw new Error(`Could not read "${tab}"`);
    return rows;
  }

  const dayStart = v => { const d = new Date(v); if (!v || isNaN(d)) return null; d.setHours(0, 0, 0, 0); return d; };
  const daysBetween = (a, b) => Math.round((a - b) / 86400000);

  async function load() {
    if (loading) return;
    loading = true; error = '';
    try {
      progress = 'Loading ad spend…'; render();
      const [clientRows, adRows, statRows, inputRows] = await Promise.all([
        sheet(CLIENTS_SHEET_ID, 'Clients'), sheet(ADS_SHEET_ID, 'Ads Data', 240000),
        sheet(ADS_SHEET_ID, 'STATS DASHBOARD'), sheet(ADS_SHEET_ID, 'INPUT CLIENT INFO'),
      ]);

      const clients = {};
      for (const r of clientRows.slice(1)) {
        const name = String(r[0] || '').trim();
        if (!name) continue;
        const sheetId = (String(r[3] || '').trim().match(/(?:\/d\/|^)([\w-]{30,})/) || [])[1] || null;
        clients[norm(name)] = {
          name, sheetId, status: String(r[8] || '').trim(),
          city: CITY_BY_NAME[norm(name)] || cityFromText(r[12]) || cityFromText(r[14]) || 'Unassigned',
          spend: 0, leads: 0, lastSpend: null, booked: null,
        };
      }
      const clientFor = raw => {
        const key = norm(ALIASES[norm(raw)] || raw);
        if (!clients[key]) clients[key] = { name: ALIASES[norm(raw)] || String(raw).trim(), sheetId: null, status: '', city: CITY_BY_NAME[key] || 'Unassigned', spend: 0, leads: 0, lastSpend: null, booked: null };
        return clients[key];
      };

      // Ads Data rows carry a campaign ID but no client name
      const owner = {};
      for (const r of inputRows.slice(1)) if (r[2] && r[1]) owner[String(r[2])] = r[1];
      for (const r of statRows.slice(5)) if (r[3] && r[1]) owner[String(r[3])] = r[1];

      const header = adRows.findIndex(r => r.includes('Spent'));
      const rows = adRows.slice(header + 1).map(r => ({ day: dayStart(r[1]), campaign: r[2], adset: r[4], id: String(r[3]), spent: +r[8] || 0, leads: +r[9] || 0 })).filter(r => r.day);
      const latest = rows.reduce((m, r) => r.day > m ? r.day : m, new Date(0));
      const recent = rows.filter(r => daysBetween(latest, r.day) < 30 && (r.spent || r.leads));

      if (recent.some(r => !owner[r.id])) {
        progress = 'Matching new campaigns to clients (the call log is large, this can take a minute)…'; render();
        const calls = await sheet(ADS_SHEET_ID, 'Call Data', 240000).catch(() => []);
        const votes = {};
        for (const c of calls.slice(4)) if (c[2] && c[5]) { const v = votes[c[2]] = votes[c[2]] || {}; v[c[5]] = (v[c[5]] || 0) + 1; }
        for (const [id, v] of Object.entries(votes)) if (!owner[id]) owner[id] = Object.entries(v).sort((a, b) => b[1] - a[1])[0][0];
      }

      const unmatched = {};
      for (const r of recent) {
        let t;
        if (owner[r.id]) t = clientFor(owner[r.id]);
        else t = unmatched[r.id] = unmatched[r.id] || { name: `Unmatched: ${r.campaign}`, status: '', city: cityFromText(`${r.campaign} ${r.adset}`) || 'Unassigned', spend: 0, leads: 0, lastSpend: null, booked: null };
        t.spend += r.spent; t.leads += r.leads;
        if (r.spent && (!t.lastSpend || r.day > t.lastSpend)) t.lastSpend = r.day;
      }

      const today = dayStart(new Date());
      const queue = Object.values(clients).filter(c => c.sheetId);
      const total = queue.length, failed = [];
      let done = 0;
      const worker = async () => {
        let c;
        while ((c = queue.shift())) {
          try {
            const a = await sheet(c.sheetId, 'AUTOMATED APPOINTMENT SHEET', 90000);
            const h = a.findIndex(r => r.includes('Date Added'));
            if (h < 0) throw new Error('no header');
            const nameCol = a[h].indexOf('Name'), dateCol = a[h].indexOf('Date Added');
            const ages = a.slice(h + 1)
              .filter(r => { const n = String(r[nameCol] || '').trim(); return n && !/^test\b/i.test(n); })
              .map(r => dayStart(r[dateCol])).filter(Boolean).map(d => daysBetween(today, d));
            c.booked = [30, 60, 90].map(n => ages.filter(x => x >= 0 && x < n).length);
          } catch (e) { failed.push(c.name); }
          progress = `Counting bookings… ${++done} of ${total} clients`; render();
        }
      };
      await Promise.all(Array.from({ length: 6 }, worker));

      data = {
        at: Date.now(), to: latest.getTime(), failed,
        noSheet: Object.values(clients).filter(c => !c.sheetId && c.spend).map(c => c.name),
        rows: [...Object.values(clients), ...Object.values(unmatched)]
          .filter(c => c.spend || c.leads || (c.booked && c.booked[2]))
          .map(c => ({ name: c.name, city: c.city, status: c.status, spend: c.spend, leads: c.leads, booked: c.booked,
                       live: !!c.lastSpend && daysBetween(latest, c.lastSpend) < 3 })),
      };
      try { localStorage.setItem(CACHE, JSON.stringify(data)); } catch (_) {}
    } catch (e) {
      error = e.message || 'Could not load the sheets';
    }
    loading = false; progress = ''; render();
  }

  const money = n => '$' + Math.round(n).toLocaleString('en-AU');
  const cpl = (s, l) => l ? '$' + (s / l).toFixed(2) : '—';
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);
  const booked = (list, i) => sum(list, x => x.booked ? x.booked[i] : 0);

  const TH = 'padding:8px 10px;font-size:0.6rem;font-family:\'Plus Jakarta Sans\',sans-serif;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);text-align:right;border-bottom:1px solid var(--border2);white-space:nowrap';
  const TD = 'padding:9px 10px;font-size:0.78rem;text-align:right;border-bottom:1px solid var(--border);white-space:nowrap';
  const table = (heads, body) => `<div style="overflow-x:auto;border:1px solid var(--border);border-radius:14px;background:var(--surface)"><table style="width:100%;border-collapse:collapse">
    <thead><tr>${heads.map((h, i) => `<th style="${TH}${i ? '' : ';text-align:left'}">${h}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
  const tr = (cells, bold) => `<tr style="${bold ? 'font-weight:800' : ''}">${cells.map((c, i) => `<td style="${TD}${i ? '' : ';text-align:left'}">${c}</td>`).join('')}</tr>`;
  const tile = (label, value) => `<div style="border:1px solid var(--border);border-radius:14px;background:var(--surface);padding:1rem 1.1rem">
    <div style="font-size:1.6rem;font-weight:800;letter-spacing:-.02em">${value}</div>
    <div style="font-size:0.6rem;font-family:'Plus Jakarta Sans',sans-serif;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin-top:.25rem">${label}</div></div>`;
  const title = t => `<div class="ceo-section-title" style="margin:2rem 0 .75rem">${t}</div>`;
  const note = t => `<div style="font-size:0.7rem;color:var(--muted);margin-top:.6rem;line-height:1.6">${t}</div>`;

  function body() {
    const rows = data.rows;
    const spend = sum(rows, r => r.spend), leads = sum(rows, r => r.leads);
    const spenders = rows.filter(r => r.spend).sort((a, b) => b.spend - a.spend);
    const groups = CITIES.map(city => ({ city, list: rows.filter(r => r.city === city) })).filter(g => g.list.length)
      .map(g => ({ ...g, spend: sum(g.list, r => r.spend), leads: sum(g.list, r => r.leads) })).sort((a, b) => b.spend - a.spend);

    const cityRows = groups.map(g => tr([
      esc(g.city), g.list.filter(r => r.live).length, money(g.spend), spend ? Math.round(g.spend / spend * 100) + '%' : '—',
      g.leads, cpl(g.spend, g.leads), booked(g.list, 0), booked(g.list, 1), booked(g.list, 2)])).join('')
      + tr(['All cities', rows.filter(r => r.live).length, money(spend), '100%', leads, cpl(spend, leads), booked(rows, 0), booked(rows, 1), booked(rows, 2)], true);

    const clientRow = r => tr([
      esc(r.name) + (/churn|paus/i.test(r.status) && r.spend ? ` <span style="color:var(--red);font-size:0.62rem">${esc(r.status.toLowerCase())}, ${r.live ? 'still spending' : 'spent this period'}</span>` : ''),
      esc(r.city), r.spend ? (r.live ? '<span style="color:var(--green)">● live</span>' : '<span style="color:var(--muted)">stopped</span>') : '—',
      r.spend ? money(r.spend) : '—', r.spend ? r.leads : '—', cpl(r.spend, r.leads),
      ...[0, 1, 2].map(i => r.booked ? r.booked[i] : '—')]);
    const others = rows.filter(r => !r.spend && r.booked && r.booked[2]).sort((a, b) => b.booked[2] - a.booked[2]);

    return `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:.75rem">
        ${tile('Ad spend · 30 days', money(spend))}${tile('Leads · 30 days', leads.toLocaleString('en-AU'))}${tile('Cost per lead', cpl(spend, leads))}
        ${tile('Booked · 30 days', booked(rows, 0))}${tile('Booked · 60 days', booked(rows, 1))}${tile('Booked · 90 days', booked(rows, 2))}
      </div>
      ${title('By city')}
      ${table(['City', 'Live', 'Spend 30d', 'Share', 'Leads 30d', 'Cost / lead', 'Booked 30d', '60d', '90d'], cityRows)}
      ${title('Clients with ad spend in the last 30 days')}
      ${table(['Client', 'City', 'Ads', 'Spend 30d', 'Leads 30d', 'Cost / lead', 'Booked 30d', '60d', '90d'], spenders.map(clientRow).join(''))}
      ${others.length ? title('Bookings from clients with no ad spend this period') + table(['Client', 'City', 'Ads', 'Spend 30d', 'Leads 30d', 'Cost / lead', 'Booked 30d', '60d', '90d'], others.map(clientRow).join('')) : ''}
      ${note(`Spend and leads: fulfilment sheet, 30 days to ${new Date(data.to).toLocaleDateString('en-AU')}. Bookings: each client's appointment sheet, by date added.
        ${data.noSheet.length ? `<br>No appointment sheet linked, so no bookings counted: ${esc(data.noSheet.join(', '))}.` : ''}
        ${data.failed.length ? `<br>Appointment sheet could not be read: ${esc(data.failed.join(', '))}.` : ''}`)}`;
  }

  function render() {
    const el = document.getElementById('app-ceo-data');
    if (!el) return;
    el.innerHTML = `<div class="main">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:.75rem;margin-bottom:1.25rem">
        <div><div style="font-size:1.1rem;font-weight:800">Overall Data</div>
          <div style="font-size:0.7rem;color:var(--muted)">${progress || (data ? 'Updated ' + new Date(data.at).toLocaleString('en-AU') : '')}</div></div>
        <button onclick="refreshOverallData()" ${loading ? 'disabled' : ''} style="background:var(--accent);color:#fff;border:none;border-radius:8px;padding:8px 18px;font-size:0.75rem;font-weight:700;cursor:pointer;opacity:${loading ? .5 : 1}">↻ Refresh</button>
      </div>
      ${error ? `<div style="color:var(--red);font-size:0.8rem;margin-bottom:1rem">${esc(error)}. Press Refresh to try again.</div>` : ''}
      ${data ? body() : (loading ? '<div class="loading">Loading…</div>' : '')}
    </div>`;
  }

  window.refreshOverallData = load;
  window.renderOverallData = () => {
    if (!data) { try { data = JSON.parse(localStorage.getItem(CACHE) || 'null'); } catch (_) {} }
    render();
    if (!data || Date.now() - data.at > 3600000) load();
  };
})();

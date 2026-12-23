'use strict';
// Learnquest admin panel. Every value that came from a child (names, notes) is written with textContent,
// never innerHTML, so it can never run as code. Styles are set through classes or the CSS object model (the page's CSP blocks inline styles).
const $ = (id) => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const POOL = 50; // questions per subject per year
const HDR = { 'X-Requested-With': 'learnquest-admin', 'Content-Type': 'application/json' };

// ---------- helpers ----------
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v); }
  e.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
  return e;
}
function svg(tag, attrs = {}, text) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text !== undefined) e.textContent = text;
  return e;
}
async function api(path, opts = {}) {
  const r = await fetch(path, { credentials: 'same-origin', ...opts, headers: { ...HDR, ...(opts.headers || {}) } });
  if (r.status === 401 && path !== '/api/admin/login') { showLogin(); throw new Error('login'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Something went wrong');
  return j;
}
function toast(msg, bad) { const t = el('div', { class: 'toast' + (bad ? ' bad' : ''), text: msg }); $('toasts').append(t); setTimeout(() => t.remove(), 3500); }
function confirmBox(title, text, okLabel) {
  return new Promise((resolve) => {
    $('cTitle').textContent = title; $('cText').textContent = text; $('cOk').textContent = okLabel || 'Delete';
    const d = $('confirm'); d.addEventListener('close', () => resolve(d.returnValue === 'ok'), { once: true }); d.showModal();
  });
}
const ago = (t) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 2) return 'just now'; if (m < 60) return m + ' min ago';
  const h = Math.round(m / 60); if (h < 24) return h + ' h ago';
  const d = Math.round(h / 24); return d + (d === 1 ? ' day ago' : ' days ago');
};
const accOf = (r) => (r.answered ? Math.round((r.correct / r.answered) * 100) : null);
const accClass = (a) => (a === null ? '' : a >= 75 ? 'good' : a >= 50 ? 'warn' : 'bad');
const fmt = (n) => Number(n).toLocaleString();
function avatar(name, large) {
  const a = el('span', { class: 'avatar' + (large ? ' lg' : ''), text: (name[0] || '?').toUpperCase() });
  let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  a.style.background = `hsl(${h} 52% 42%)`; return a;
}

// ---------- theme ----------
const THEMES = ['auto', 'light', 'dark'];
let theme = 'auto'; try { theme = localStorage.getItem('lq-theme') || 'auto'; } catch { /* storage blocked */ }
function applyTheme() {
  if (theme === 'auto') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', theme);
  $('themeBtn').textContent = 'Theme: ' + theme[0].toUpperCase() + theme.slice(1);
}
$('themeBtn').addEventListener('click', () => { theme = THEMES[(THEMES.indexOf(theme) + 1) % 3]; try { localStorage.setItem('lq-theme', theme); } catch { /* ignore */ } applyTheme(); });
applyTheme();

// ---------- auth ----------
function showLogin() { $('app').hidden = true; $('login').hidden = false; $('pw').focus(); }
function showApp() { $('login').hidden = true; $('app').hidden = false; route(); }
$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault(); $('loginErr').textContent = '';
  try { await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: $('pw').value }) }); $('pw').value = ''; showApp(); }
  catch (err) { $('loginErr').textContent = err.message; }
});
$('logoutBtn').addEventListener('click', async () => { try { await api('/api/admin/logout', { method: 'POST', body: '{}' }); } catch { /* ignore */ } showLogin(); });

// ---------- charts ----------
function barChart(items, { cls = '', unit = '' } = {}) {
  const W = 420, H = 190, padL = 8, padB = 24, padT = 16, innerH = H - padB - padT;
  const max = Math.max(1, ...items.map((i) => i.value));
  const s = svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': items.map((i) => `${i.label}: ${i.value}${unit}`).join(', ') });
  [0, 0.5, 1].forEach((f) => s.append(svg('line', { class: 'grid', x1: padL, x2: W - padL, y1: padT + innerH * (1 - f), y2: padT + innerH * (1 - f) })));
  const slot = (W - padL * 2) / items.length;
  items.forEach((it, i) => {
    const h = Math.max(it.value ? 3 : 0, (it.value / max) * innerH), x = padL + i * slot + slot * 0.18, w = slot * 0.64;
    const r = svg('rect', { class: 'bar ' + (it.cls || cls), x, y: padT + innerH - h, width: w, height: h, rx: 4 }); r.append(svg('title', {}, `${it.label}: ${it.value}${unit}`)); s.append(r);
    if (it.value) s.append(svg('text', { class: 'val', x: x + w / 2, y: padT + innerH - h - 4, 'text-anchor': 'middle' }, String(it.value)));
    s.append(svg('text', { x: x + w / 2, y: H - 7, 'text-anchor': 'middle' }, it.short ?? it.label));
  });
  return s;
}
function hbars(rows) {
  return el('div', { class: 'hbar' }, ...rows.map((r) => {
    const f = el('div', { class: 'fill ' + (r.cls || '') }); f.style.width = Math.min(100, r.pct) + '%';
    return el('div', { class: 'hbar-row' }, el('span', { text: r.label }), el('div', { class: 'track' }, f), el('b', { text: r.text ?? r.pct + '%' }));
  }));
}
function ring(pct, cls) {
  const R = 38, C = 2 * Math.PI * R;
  const s = svg('svg', { class: 'ring', viewBox: '0 0 92 92', role: 'img', 'aria-label': `Accuracy ${pct === null ? 'not available' : pct + ' percent'}` });
  s.append(svg('circle', { class: 't', cx: 46, cy: 46, r: R, fill: 'none', 'stroke-width': 9 }));
  if (pct !== null) s.append(svg('circle', { class: 'f ' + cls, cx: 46, cy: 46, r: R, fill: 'none', 'stroke-width': 9, 'stroke-linecap': 'round', 'stroke-dasharray': `${(C * pct) / 100} ${C}`, transform: 'rotate(-90 46 46)' }));
  s.append(svg('text', { x: 46, y: 53, 'text-anchor': 'middle' }, pct === null ? '–' : pct + '%'));
  return s;
}

// ---------- routing ----------
const VIEWS = { overview: ['Overview', 'How the children who share their progress are doing'], children: ['Children', 'Search, sort and manage every child'], audit: ['Audit log', 'What admins did, for your own records'] };
let view = 'overview';
function route() {
  const v = (location.hash || '#overview').slice(1); view = VIEWS[v] ? v : 'overview';
  document.querySelectorAll('.nav-links a').forEach((a) => a.classList.toggle('on', a.dataset.view === view));
  document.querySelectorAll('.view').forEach((s) => { s.hidden = s.id !== 'view-' + view; });
  $('pageTitle').textContent = VIEWS[view][0]; $('pageSub').textContent = VIEWS[view][1];
  closeDrawer(); refresh();
}
window.addEventListener('hashchange', route);
function refresh() {
  const job = view === 'overview' ? loadOverview() : view === 'children' ? loadChildren() : loadAudit();
  job.then(() => { $('updated').textContent = 'Updated ' + new Date().toLocaleTimeString(); }).catch(() => {});
}
$('refreshBtn').addEventListener('click', refresh);
setInterval(() => { if ($('auto').checked && !$('app').hidden && $('drawer').hidden && !document.hidden) refresh(); }, 30000);

// ---------- overview ----------
async function loadOverview() {
  const o = await api('/api/admin/overview');
  const acc = o.answered ? Math.round((o.correct / o.answered) * 100) : null;
  const tiles = [['Children sharing', fmt(o.children), '--accent'], ['Active in 7 days', fmt(o.active7d), '--good'], ['New in 7 days', fmt(o.new7d), '--m'],
    ['Questions answered', fmt(o.answered), '--e'], ['Overall accuracy', acc === null ? '–' : acc + '%', '--s'], ['Stars earned', fmt(o.stars), '--warn']];
  $('tiles').replaceChildren(...tiles.map(([l, v, c]) => { const t = el('div', { class: 'card tile' }, el('b', { text: v }), el('span', { text: l })); t.style.setProperty('--tc', `var(${c})`); return t; }));
  $('chDaily').replaceChildren(barChart(o.daily.map((d) => ({ label: d.day, short: d.day.slice(8), value: d.answered })), { unit: ' answered' }));
  $('chYear').replaceChildren(barChart(o.byYear.map((y) => ({ label: 'Year ' + y.year, short: 'Y' + y.year, value: y.n })), { cls: 'alt', unit: ' children' }));
  const tot = o.accuracyBuckets.reduce((a, b) => a + b.n, 0) || 1;
  $('chAcc').replaceChildren(hbars(o.accuracyBuckets.map((b, i) => ({ label: b.label, pct: Math.round((b.n / tot) * 100), text: String(b.n), cls: ['bad', 'warn', 'good', 'good'][i] }))));
  $('chSubj').replaceChildren(hbars([{ label: 'English', pct: o.subjectAvg.english, cls: 'e' }, { label: 'Maths', pct: o.subjectAvg.maths, cls: 'm' }, { label: 'Science', pct: o.subjectAvg.science, cls: 's' }]));
  const person = (c, extra) => { const b = el('button', { class: 'link', type: 'button', text: c.name }); b.addEventListener('click', () => openChild(c.id)); return el('li', {}, avatar(c.name), b, el('span', { class: 'sp', text: extra })); };
  $('topList').replaceChildren(...(o.top.length ? o.top.map((c) => person(c, c.stars + ' stars')) : [el('li', { class: 'muted', text: 'No children yet.' })]));
  $('attList').replaceChildren(...(o.attention.length ? o.attention.map((c) => person(c, `${c.reason} · Year ${c.year}`)) : [el('li', { text: 'Everyone is on track. Nothing needs attention.' })]));
}

// ---------- children ----------
const st = { q: '', year: '0', status: '', accuracy: '', sort: 'last_seen', dir: 'desc', page: 1, size: 25 };
const selected = new Set(); let pageRows = [];
const qs = (extra = {}) => { const p = new URLSearchParams({ q: st.q, year: st.year, status: st.status, accuracy: st.accuracy, sort: st.sort, dir: st.dir, ...extra }); return p.toString(); };
async function loadChildren() {
  const r = await api(`/api/admin/children?${qs({ page: st.page, size: st.size })}`);
  st.page = r.page; pageRows = r.rows;
  $('count').textContent = `${fmt(r.total)} ${r.total === 1 ? 'child' : 'children'}`;
  $('pageInfo').textContent = `Page ${r.page} of ${r.pages}`; $('prev').disabled = r.page <= 1; $('next').disabled = r.page >= r.pages;
  $('empty').hidden = r.total > 0;
  $('exportBtn').href = '/api/admin/export.csv?' + qs();
  $('rows').replaceChildren(...r.rows.map((c) => {
    const a = accOf(c), on = Date.now() - c.last_seen < 7 * 86400e3;
    const cb = el('input', { type: 'checkbox', 'aria-label': 'Select ' + c.name }); cb.checked = selected.has(c.device_id);
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', () => { cb.checked ? selected.add(c.device_id) : selected.delete(c.device_id); tr.classList.toggle('sel', cb.checked); updateBulk(); });
    const tr = el('tr', { tabindex: '0', 'aria-label': 'Open ' + c.name },
      el('td', { class: 'chk' }, cb), el('td', {}, el('div', { class: 'who-cell' }, avatar(c.name), el('span', { text: c.name }))), el('td', { text: 'Year ' + c.year }), el('td', { text: String(c.stars) }),
      el('td', { text: fmt(c.answered) }), el('td', {}, el('span', { class: 'pill ' + accClass(a), text: a === null ? '–' : a + '%' })), el('td', { text: c.streak + (c.streak === 1 ? ' day' : ' days') }),
      el('td', {}, el('span', { class: 'dot' + (on ? ' on' : '') }), ago(c.last_seen)));
    tr.classList.toggle('sel', cb.checked);
    const open = () => openChild(c.device_id);
    tr.addEventListener('click', open); tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
    return tr;
  }));
  $('selAll').checked = r.rows.length > 0 && r.rows.every((c) => selected.has(c.device_id));
  document.querySelectorAll('th[data-sort]').forEach((th) => th.setAttribute('aria-sort', th.dataset.sort === st.sort ? (st.dir === 'asc' ? 'ascending' : 'descending') : 'none'));
  updateBulk();
}
function updateBulk() {
  $('bulk').hidden = selected.size === 0; $('bulkCount').textContent = `${selected.size} selected`;
  $('bulkExport').href = '/api/admin/export.csv?ids=' + [...selected].slice(0, 500).join(',');
}
let tm; const later = (fn) => { clearTimeout(tm); tm = setTimeout(fn, 250); };
$('q').addEventListener('input', (e) => { st.q = e.target.value.trim(); st.page = 1; later(() => loadChildren().catch(() => {})); });
[['fYear', 'year'], ['fStatus', 'status'], ['fAcc', 'accuracy']].forEach(([id, k]) => $(id).addEventListener('change', (e) => { st[k] = e.target.value; st.page = 1; loadChildren().catch(() => {}); }));
$('clearBtn').addEventListener('click', () => { Object.assign(st, { q: '', year: '0', status: '', accuracy: '', page: 1 }); $('q').value = ''; $('fYear').value = '0'; $('fStatus').value = ''; $('fAcc').value = ''; loadChildren().catch(() => {}); });
$('pageSize').addEventListener('change', (e) => { st.size = Number(e.target.value); st.page = 1; loadChildren().catch(() => {}); });
$('prev').addEventListener('click', () => { st.page -= 1; loadChildren().catch(() => {}); });
$('next').addEventListener('click', () => { st.page += 1; loadChildren().catch(() => {}); });
document.querySelectorAll('th[data-sort]').forEach((th) => th.querySelector('button').addEventListener('click', () => {
  const k = th.dataset.sort; if (st.sort === k) st.dir = st.dir === 'asc' ? 'desc' : 'asc'; else { st.sort = k; st.dir = k === 'name' ? 'asc' : 'desc'; }
  st.page = 1; loadChildren().catch(() => {});
}));
$('selAll').addEventListener('change', (e) => { pageRows.forEach((c) => (e.target.checked ? selected.add(c.device_id) : selected.delete(c.device_id))); loadChildren().catch(() => {}); });
$('bulkClear').addEventListener('click', () => { selected.clear(); loadChildren().catch(() => {}); });
$('bulkDelete').addEventListener('click', async () => {
  const n = selected.size;
  if (!(await confirmBox(`Delete ${n} ${n === 1 ? 'child' : 'children'}?`, 'All stored data for them is erased from the database. This cannot be undone.', 'Delete'))) return;
  try { await api('/api/admin/children/bulk-delete', { method: 'POST', body: JSON.stringify({ ids: [...selected] }) }); selected.clear(); toast('Deleted'); loadChildren(); } catch (e) { toast(e.message, true); }
});

// ---------- drawer ----------
function closeDrawer() { $('drawer').hidden = true; $('scrim').hidden = true; }
$('dClose').addEventListener('click', closeDrawer); $('scrim').addEventListener('click', closeDrawer);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('drawer').hidden) closeDrawer(); });
function insights(c) {
  const out = []; const a = accOf(c); const subs = [['English', c.done_e], ['Maths', c.done_m], ['Science', c.done_s]].sort((x, y) => y[1] - x[1]);
  const days = Math.floor((Date.now() - c.last_seen) / 86400e3);
  if (!c.answered) out.push(['', 'Has not answered a question yet.']);
  else {
    if (a >= 85) out.push(['good', `Excellent accuracy (${a}%). Consider moving up a year.`]);
    else if (a < 50 && c.answered >= 20) out.push(['bad', `Accuracy is ${a}%. The questions may be too hard; try the year below.`]);
    else if (a < 70) out.push(['warn', `Accuracy is ${a}%. A little more practice would help.`]);
    if (subs[0][1] !== subs[2][1]) out.push(['', `Strongest subject: ${subs[0][0]} (${subs[0][1]}/${POOL}). Weakest: ${subs[2][0]} (${subs[2][1]}/${POOL}).`]);
  }
  if (c.streak >= 5) out.push(['good', `${c.streak}-day streak. Great habit!`]);
  if (days >= 14) out.push(['warn', `Has not played for ${days} days.`]); else if (days >= 7) out.push(['warn', `Last played ${days} days ago.`]);
  return out.length ? out : [['', 'Nothing unusual to report.']];
}
function activityChart(history) {
  const pts = history.map((h, i) => ({ day: h.day, v: i ? Math.max(0, h.answered - history[i - 1].answered) : 0 })).slice(1).slice(-30);
  if (pts.length < 2) return el('p', { class: 'muted small', text: 'Not enough days of activity yet.' });
  return barChart(pts.map((p) => ({ label: p.day, short: pts.length > 16 ? '' : p.day.slice(8), value: p.v })), { unit: ' answered' });
}
async function openChild(id) {
  let c; try { c = await api('/api/admin/children/' + id); } catch (e) { if (e.message !== 'login') toast(e.message, true); return; }
  const a = accOf(c);
  $('dName').textContent = c.name; $('dMeta').textContent = `Year ${c.year} · buddy ${c.buddy_id || '–'} · ${c.platform || 'unknown device'}`;
  $('dAvatar').replaceWith(Object.assign(avatar(c.name, true), { id: 'dAvatar' }));
  const kv = (v, l) => el('div', {}, el('b', { text: String(v) }), el('span', { text: l }));
  const sub = (label, done, cls) => ({ label, pct: Math.round((done / POOL) * 100), text: `${done}/${POOL}`, cls });
  const note = el('textarea', { id: 'dNote', maxlength: '500', 'aria-label': 'Private admin note', placeholder: 'Private note for admins (not shown to the family)' }); note.value = c.note || '';
  const saveNote = el('button', { class: 'btn', type: 'button', text: 'Save note' });
  saveNote.addEventListener('click', async () => { try { await api('/api/admin/children/' + id, { method: 'PATCH', body: JSON.stringify({ note: note.value }) }); toast('Note saved'); } catch (e) { toast(e.message, true); } });
  const del = el('button', { class: 'btn danger', type: 'button', text: 'Delete this child’s data' });
  del.addEventListener('click', async () => {
    if (!(await confirmBox(`Delete ${c.name}?`, 'All stored data for this child is erased from the database. This cannot be undone.', 'Delete'))) return;
    try { await api('/api/admin/children/' + id, { method: 'DELETE', body: '{}' }); selected.delete(id); closeDrawer(); toast('Deleted'); refresh(); } catch (e) { toast(e.message, true); }
  });
  $('dBody').replaceChildren(
    el('div', { class: 'ring-row' }, ring(a, accClass(a)), el('div', {}, el('b', { text: a === null ? 'No answers yet' : `${c.correct} of ${c.answered} correct` }), el('p', { class: 'muted small', text: `Last played ${ago(c.last_seen)}` }))),
    el('div', { class: 'kv' }, kv(c.stars, 'Stars'), kv(c.coins, 'Coins'), kv(fmt(c.answered), 'Answered'), kv(c.streak + 'd', 'Streak'), kv(c.stickers + '/12', 'Stickers'), kv('Y' + c.year, 'School year')),
    el('h3', { text: 'What stands out' }), el('ul', { class: 'insights' }, ...insights(c).map(([k, t]) => el('li', { class: k, text: t }))),
    el('h3', { text: `Year ${c.year} progress` }), hbars([sub('English', c.done_e, 'e'), sub('Maths', c.done_m, 'm'), sub('Science', c.done_s, 's')]),
    el('h3', { text: 'Questions answered per day' }), activityChart(c.history),
    el('h3', { text: 'Admin note' }), note, el('div', { class: 'drawer-actions' }, saveNote),
    el('p', { class: 'muted small', text: `First seen ${new Date(c.first_seen).toLocaleDateString()} · parent consent recorded ${new Date(c.consent_at).toLocaleDateString()}` }),
    el('div', { class: 'drawer-actions' }, del));
  $('drawer').hidden = false; $('scrim').hidden = false; $('dClose').focus();
}

// ---------- audit ----------
async function loadAudit() {
  const rows = await api('/api/admin/audit');
  $('auditEmpty').hidden = rows.length > 0;
  $('auditRows').replaceChildren(...rows.map((r) => el('tr', {}, el('td', { text: new Date(r.at).toLocaleString() }), el('td', {}, el('span', { class: 'pill', text: r.action })), el('td', { text: r.detail }))));
}

api('/api/admin/audit').then(showApp).catch(() => showLogin());

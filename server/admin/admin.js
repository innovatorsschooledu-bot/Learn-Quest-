'use strict';
// Admin panel script. Every value from the server is written with textContent (names are typed by children),
// never innerHTML, so a child's name can never run as code.
const $ = (id) => document.getElementById(id);
const POOL = 50; // questions per subject per year
const H = { 'X-Requested-With': 'learnquest-admin', 'Content-Type': 'application/json' };

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v); }
  for (const k of kids) e.append(k);
  return e;
}
async function api(path, opts = {}) {
  const r = await fetch(path, { credentials: 'same-origin', ...opts, headers: { ...H, ...(opts.headers || {}) } });
  if (r.status === 401 && path !== '/api/admin/login') { showLogin(); throw new Error('login'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Something went wrong');
  return j;
}
const ago = (t) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 2) return 'just now'; if (m < 60) return m + ' min ago';
  const h = Math.round(m / 60); if (h < 24) return h + ' h ago';
  const d = Math.round(h / 24); return d + (d === 1 ? ' day ago' : ' days ago');
};
const acc = (r) => (r.answered ? Math.round((r.correct / r.answered) * 100) : null);

function showLogin() { $('app').hidden = true; $('login').hidden = false; $('pw').focus(); }
function showApp() { $('login').hidden = true; $('app').hidden = false; refresh(); }

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault(); $('loginErr').textContent = '';
  try { await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: $('pw').value }) }); $('pw').value = ''; showApp(); }
  catch (err) { $('loginErr').textContent = err.message; }
});
$('logoutBtn').addEventListener('click', async () => { try { await api('/api/admin/logout', { method: 'POST', body: '{}' }); } catch { /* ignore */ } showLogin(); });

async function loadStats() {
  const s = await api('/api/admin/stats');
  const pct = s.answered ? Math.round((s.correct / s.answered) * 100) + '%' : '–';
  const tiles = [['Children sharing', s.children], ['Active in 7 days', s.active7d], ['Questions answered', s.answered.toLocaleString()], ['Overall accuracy', pct], ['Stars earned', s.stars.toLocaleString()]];
  const box = $('tiles'); box.replaceChildren(...tiles.map(([l, v]) => el('div', { class: 'card tile' }, el('b', { text: String(v) }), el('span', { text: l }))));
}
let timer;
async function loadRows() {
  const q = encodeURIComponent($('q').value.trim()); const yr = $('yr').value;
  const rows = await api(`/api/admin/children?q=${q}&year=${yr}`);
  $('count').textContent = rows.length + (rows.length === 1 ? ' child' : ' children');
  $('empty').hidden = rows.length > 0;
  $('rows').replaceChildren(...rows.map((r) => {
    const a = acc(r);
    const pill = el('span', { class: 'pill ' + (a === null ? '' : a >= 75 ? 'good' : a >= 50 ? 'warn' : 'bad'), text: a === null ? '–' : a + '%' });
    const tr = el('tr', { tabindex: '0', 'aria-label': 'Open ' + r.name }, el('td', { text: r.name }), el('td', { text: 'Year ' + r.year }), el('td', { text: String(r.stars) }),
      el('td', { text: String(r.answered) }), el('td', {}, pill), el('td', { text: r.streak + (r.streak === 1 ? ' day' : ' days') }), el('td', { text: ago(r.last_seen) }));
    const open = () => openChild(r.device_id);
    tr.addEventListener('click', open); tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    return tr;
  }));
}
function refresh() { loadStats().catch(() => {}); loadRows().catch(() => {}); }
$('q').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => loadRows().catch(() => {}), 250); });
$('yr').addEventListener('change', () => loadRows().catch(() => {}));

function bar(label, done, color) {
  const pct = Math.min(100, Math.round((done / POOL) * 100));
  const fill = el('div', { class: 'bar-fill' }); fill.style.width = pct + '%'; fill.style.background = color;
  return el('div', { class: 'bar' }, el('div', { class: 'bar-top' }, el('span', { text: label }), el('span', { text: `${done}/${POOL}` })), el('div', { class: 'bar-track' }, fill));
}
function spark(history) {
  const NS = 'http://www.w3.org/2000/svg'; const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'spark'); svg.setAttribute('viewBox', '0 0 300 90'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Questions answered per day');
  const pts = history.map((h, i) => ({ d: h.day, v: h.answered - (i ? history[i - 1].answered : 0) })).slice(1);
  if (pts.length < 2) { const t = document.createElementNS(NS, 'text'); t.setAttribute('x', '150'); t.setAttribute('y', '50'); t.setAttribute('text-anchor', 'middle'); t.setAttribute('fill', 'currentColor'); t.textContent = 'Not enough days yet'; svg.append(t); return svg; }
  const max = Math.max(1, ...pts.map((p) => p.v)); const w = 280 / pts.length;
  pts.forEach((p, i) => { const h = Math.max(2, (p.v / max) * 70); const r = document.createElementNS(NS, 'rect'); r.setAttribute('x', String(10 + i * w + w * 0.15)); r.setAttribute('width', String(w * 0.7)); r.setAttribute('y', String(80 - h)); r.setAttribute('height', String(h)); r.setAttribute('rx', '3'); r.setAttribute('fill', 'var(--accent)'); const t = document.createElementNS(NS, 'title'); t.textContent = `${p.d}: ${p.v} answered`; r.append(t); svg.append(r); });
  return svg;
}
async function openChild(id) {
  const c = await api('/api/admin/children/' + id);
  $('dName').textContent = c.name;
  const a = acc(c);
  const kv = (v, l) => el('div', {}, el('b', { text: String(v) }), el('span', { text: l }));
  const del = el('button', { class: 'btn danger', type: 'button', text: 'Delete this child’s data' });
  del.addEventListener('click', async () => {
    if (!window.confirm(`Delete all stored data for ${c.name}? This cannot be undone.`)) return;
    await api('/api/admin/children/' + id, { method: 'DELETE', body: '{}' }); $('drawer').hidden = true; refresh();
  });
  $('dBody').replaceChildren(
    el('p', { class: 'muted', text: `Year ${c.year} · buddy: ${c.buddy_id || '–'} · ${c.platform || 'unknown device'}` }),
    el('div', { class: 'kv' }, kv(c.stars, 'Stars'), kv(c.coins, 'Coins'), kv(c.answered, 'Answered'), kv(a === null ? '–' : a + '%', 'Accuracy'), kv(c.streak + ' days', 'Streak'), kv(c.stickers + '/12', 'Stickers')),
    el('h3', { text: `Year ${c.year} progress` }), bar('English', c.done_e, 'var(--e)'), bar('Maths', c.done_m, 'var(--m)'), bar('Science', c.done_s, 'var(--s)'),
    el('h3', { text: 'Questions answered per day' }), spark(c.history),
    el('p', { class: 'muted', text: `First seen ${new Date(c.first_seen).toLocaleDateString()} · last played ${ago(c.last_seen)} · parent consent recorded ${new Date(c.consent_at).toLocaleDateString()}` }),
    del);
  $('drawer').hidden = false; $('dClose').focus();
}
$('dClose').addEventListener('click', () => { $('drawer').hidden = true; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('drawer').hidden = true; });

api('/api/admin/stats').then(showApp).catch(() => showLogin());

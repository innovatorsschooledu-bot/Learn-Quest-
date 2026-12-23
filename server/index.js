// Learnquest admin server: receives consented child profile snapshots from the app and serves the admin panel.
// Data is stored in MongoDB (Atlas). One npm dependency: mongodb.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { MongoClient } = require('mongodb');

const PORT = Number(process.env.PORT || 5050);
const HOST = process.env.HOST || '127.0.0.1'; // keep behind nginx/Caddy with HTTPS
const APP_KEY = process.env.APP_KEY || '';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const MONGODB_URI = process.env.MONGODB_URI || '';
const MONGODB_DB = process.env.MONGODB_DB || 'learnquest';
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map((x) => x.trim()).filter(Boolean);
const RETENTION_DAYS = Number(process.env.RETENTION_DAYS || 365); // inactive children are deleted after this
const SECURE_COOKIE = process.env.INSECURE_COOKIE === '1' ? '' : '; Secure';

if (APP_KEY.length < 16 || ADMIN_PASSWORD.length < 10 || !MONGODB_URI) {
  console.error('Set APP_KEY (16+ chars), ADMIN_PASSWORD (10+ chars) and MONGODB_URI. See server/README.md');
  process.exit(1);
}

// Collections are set once the database connection is open (see start() at the bottom).
let children, daily, auditCol;
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const deleteChild = async (id) => { await children.deleteOne({ _id: id }); await daily.deleteMany({ device_id: id }); };
const toRow = (d) => (d ? { ...d, device_id: d._id } : d); // keep the same field names the admin panel already uses

// ---------- helpers ----------
const audit = async (action, detail) => { try { await auditCol.insertOne({ at: Date.now(), action, detail }); } catch { /* never block the request */ } };
const DAY = 86400e3;
const POOL = 50; // questions per subject per year
const ACC = (d) => (d.answered ? d.correct / d.answered : null);
const SORTS = { name: (d) => d.name.toLowerCase(), year: (d) => d.year, stars: (d) => d.stars, answered: (d) => d.answered, accuracy: (d) => ACC(d) ?? -1, streak: (d) => d.streak, last_seen: (d) => d.last_seen };
async function queryChildren(url) {
  const q = (url.searchParams.get('q') || '').trim().slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const yr = int(url.searchParams.get('year'), 6);
  const status = url.searchParams.get('status');
  const filter = { ...(q ? { name: { $regex: q, $options: 'i' } } : {}), ...(yr ? { year: yr } : {}) };
  if (status === 'active') filter.last_seen = { $gt: Date.now() - 7 * DAY };
  if (status === 'inactive') filter.last_seen = { $lt: Date.now() - 7 * DAY };
  const ids = (url.searchParams.get('ids') || '').split(',').filter((x) => /^[0-9a-f-]{16,64}$/i.test(x)).slice(0, 500);
  if (ids.length) filter._id = { $in: ids };
  let rows = (await children.find(filter).limit(5000).toArray()).map(toRow);
  const acc = url.searchParams.get('accuracy'); // low (<50), mid (50-79), high (80+)
  if (acc) rows = rows.filter((d) => { const a = ACC(d); if (a === null) return false; return acc === 'low' ? a < 0.5 : acc === 'mid' ? a >= 0.5 && a < 0.8 : a >= 0.8; });
  const key = SORTS[url.searchParams.get('sort')] || SORTS.last_seen;
  const dir = url.searchParams.get('dir') === 'asc' ? 1 : -1;
  rows.sort((a, b) => (key(a) > key(b) ? 1 : key(a) < key(b) ? -1 : 0) * dir);
  return rows;
}
async function overview() {
  const now = Date.now();
  const all = (await children.find({}).limit(5000).toArray()).map(toRow);
  const sum = (f) => all.reduce((a, d) => a + (d[f] || 0), 0);
  const withAcc = all.filter((d) => d.answered >= 10);
  const buckets = [['Under 50%', (a) => a < 0.5], ['50-69%', (a) => a >= 0.5 && a < 0.7], ['70-84%', (a) => a >= 0.7 && a < 0.85], ['85%+', (a) => a >= 0.85]]
    .map(([label, test]) => ({ label, n: withAcc.filter((d) => test(ACC(d))).length }));
  const byYear = [1, 2, 3, 4, 5, 6].map((y) => ({ year: y, n: all.filter((d) => d.year === y).length }));
  const avg = (f) => (all.length ? Math.round((sum(f) / all.length / POOL) * 100) : 0);
  const since = new Date(now - 13 * DAY).toISOString().slice(0, 10);
  const rowsD = await daily.find({ day: { $gte: since } }).limit(100000).toArray();
  const per = {}; rowsD.forEach((r) => { (per[r.device_id] ||= []).push(r); });
  const firstSeen = Object.fromEntries(all.map((d) => [d._id, d.first_seen]));
  const series = {}; for (let i = 13; i >= 0; i--) series[new Date(now - i * DAY).toISOString().slice(0, 10)] = { answered: 0, active: 0 };
  for (const [id, list] of Object.entries(per)) {
    list.sort((a, b) => (a.day > b.day ? 1 : -1));
    list.forEach((r, k) => {
      const startedInWindow = (firstSeen[id] || 0) >= now - 14 * DAY;
      const delta = k === 0 ? (startedInWindow ? r.answered : 0) : Math.max(0, r.answered - list[k - 1].answered);
      if (series[r.day]) { series[r.day].answered += delta; if (delta > 0) series[r.day].active += 1; }
    });
  }
  const mini = (d) => ({ id: d._id, name: d.name, year: d.year, stars: d.stars, accuracy: ACC(d) === null ? null : Math.round(ACC(d) * 100), last_seen: d.last_seen });
  const attention = [];
  all.forEach((d) => {
    if (d.answered >= 20 && ACC(d) < 0.5) attention.push({ ...mini(d), reason: 'Accuracy under 50%' });
    else if (d.last_seen < now - 14 * DAY) attention.push({ ...mini(d), reason: 'Not played for 14+ days' });
  });
  return {
    children: all.length, active7d: all.filter((d) => d.last_seen > now - 7 * DAY).length, new7d: all.filter((d) => d.first_seen > now - 7 * DAY).length,
    answered: sum('answered'), correct: sum('correct'), stars: sum('stars'), byYear, accuracyBuckets: buckets,
    subjectAvg: { english: avg('done_e'), maths: avg('done_m'), science: avg('done_s') },
    daily: Object.entries(series).map(([day, v]) => ({ day, ...v })),
    top: [...all].sort((a, b) => b.stars - a.stars).slice(0, 5).map(mini),
    attention: attention.slice(0, 8),
  };
}

const sign = (s) => crypto.createHmac('sha256', SESSION_SECRET).update(s).digest('hex');
const safeEq = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const hashPw = (s) => crypto.createHash('sha256').update(s).digest();
const pwOk = (given) => crypto.timingSafeEqual(hashPw(String(given)), hashPw(ADMIN_PASSWORD));
function makeToken() { const exp = Date.now() + 8 * 3600 * 1000; return `${exp}.${sign(String(exp))}`; }
function tokenOk(tok) {
  const [exp, sig] = String(tok || '').split('.');
  return !!exp && !!sig && Number(exp) > Date.now() && safeEq(sig, sign(exp));
}
const cookie = (req, n) => (req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).find(([k]) => k === n)?.[1];
const hits = new Map(); // simple per-IP rate limit
function limited(ip, bucket, max, windowMs) {
  const k = bucket + ip; const now = Date.now();
  const arr = (hits.get(k) || []).filter((t) => now - t < windowMs); arr.push(now); hits.set(k, arr);
  return arr.length > max;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some((t) => now - t < 3600e3)) hits.delete(k); }, 600e3).unref();

const SEC = {
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'",
  'Cache-Control': 'no-store',
};
function send(res, code, body, type = 'application/json', extra = {}) {
  res.writeHead(code, { ...SEC, 'Content-Type': type + (type.startsWith('text') || type.includes('json') ? '; charset=utf-8' : ''), ...extra });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req, max = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', (c) => { n += c.length; if (n > max) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}
const int = (v, max = 1e7) => Math.max(0, Math.min(max, Math.floor(Number(v) || 0)));
const csvCell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
const ADMIN_DIR = path.join(__dirname, 'admin');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

// ---------- routes ----------
const server = http.createServer(async (req, res) => {
  const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress || '?';
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    // ----- CORS: only for the sync endpoint and only for origins you list in ALLOWED_ORIGINS (needed by the web version) -----
    if (p === '/api/sync') {
      const origin = req.headers.origin;
      if (origin && ALLOWED_ORIGINS.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'POST, DELETE, OPTIONS'); res.setHeader('Access-Control-Allow-Headers', 'content-type, x-app-key');
      }
      if (req.method === 'OPTIONS') { res.writeHead(204, SEC); return res.end(); }
    }
    // ----- app endpoints -----
    if (p === '/api/sync' && req.method === 'POST') {
      if (!safeEq(req.headers['x-app-key'] || '', APP_KEY)) return send(res, 401, { error: 'unauthorised' });
      if (limited(ip, 'sync', 120, 3600e3)) return send(res, 429, { error: 'slow down' });
      const b = await readBody(req);
      if (b.consent !== true) return send(res, 400, { error: 'consent required' });
      const id = String(b.deviceId || '');
      if (!/^[0-9a-f-]{16,64}$/i.test(id)) return send(res, 400, { error: 'bad deviceId' });
      const name = String(b.name || '').replace(/\s+/g, ' ').trim().slice(0, 20);
      if (!name) return send(res, 400, { error: 'name required' });
      const year = Math.min(6, Math.max(1, int(b.year)));
      const now = Date.now();
      const fields = { name, year, buddy_id: String(b.buddyId || '').slice(0, 40), stars: int(b.stars), coins: int(b.coins), answered: int(b.answered), correct: int(b.correct),
        streak: int(b.streak, 3650), stickers: int(b.stickers, 100), done_e: int(b.doneE, 1000), done_m: int(b.doneM, 1000), done_s: int(b.doneS, 1000),
        platform: String(b.platform || '').slice(0, 12), app_version: String(b.appVersion || '').slice(0, 12), last_seen: now };
      await children.updateOne({ _id: id }, { $set: fields, $setOnInsert: { consent_at: now, first_seen: now } }, { upsert: true });
      await daily.updateOne({ _id: `${id}:${dayOf(now)}` }, { $set: { device_id: id, day: dayOf(now), stars: fields.stars, answered: fields.answered, correct: fields.correct } }, { upsert: true });
      return send(res, 200, { ok: true });
    }
    if (p === '/api/sync' && req.method === 'DELETE') {
      if (!safeEq(req.headers['x-app-key'] || '', APP_KEY)) return send(res, 401, { error: 'unauthorised' });
      const b = await readBody(req);
      const id = String(b.deviceId || '');
      if (!/^[0-9a-f-]{16,64}$/i.test(id)) return send(res, 400, { error: 'bad deviceId' });
      await deleteChild(id);
      return send(res, 200, { ok: true });
    }

    // ----- admin auth -----
    if (p === '/api/admin/login' && req.method === 'POST') {
      if (limited(ip, 'login', 10, 15 * 60e3)) return send(res, 429, { error: 'Too many attempts. Try again in 15 minutes.' });
      const b = await readBody(req);
      if (!pwOk(b.password || '')) return send(res, 401, { error: 'Wrong password' });
      await audit('login', 'Admin signed in');
      return send(res, 200, { ok: true }, 'application/json', { 'Set-Cookie': `adm=${makeToken()}; HttpOnly${SECURE_COOKIE}; SameSite=Strict; Path=/; Max-Age=28800` });
    }
    if (p === '/api/admin/logout' && req.method === 'POST') return send(res, 200, { ok: true }, 'application/json', { 'Set-Cookie': `adm=; HttpOnly${SECURE_COOKIE}; SameSite=Strict; Path=/; Max-Age=0` });

    // ----- admin data (needs the session cookie) -----
    if (p.startsWith('/api/admin/')) {
      if (!tokenOk(cookie(req, 'adm'))) return send(res, 401, { error: 'login required' });
      if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'learnquest-admin') return send(res, 403, { error: 'forbidden' }); // CSRF guard

      if (p === '/api/admin/children' && req.method === 'GET') {
        const rows = await queryChildren(url);
        const size = Math.min(100, Math.max(5, int(url.searchParams.get('size'), 100) || 25));
        const pages = Math.max(1, Math.ceil(rows.length / size));
        const page = Math.min(pages, Math.max(1, int(url.searchParams.get('page'), 1000) || 1));
        return send(res, 200, { total: rows.length, page, pages, size, rows: rows.slice((page - 1) * size, page * size) });
      }
      if (p === '/api/admin/overview' && req.method === 'GET') return send(res, 200, await overview());
      if (p === '/api/admin/audit' && req.method === 'GET') {
        return send(res, 200, (await auditCol.find({}).sort({ at: -1 }).limit(200).toArray()).map((a) => ({ at: a.at, action: a.action, detail: a.detail })));
      }
      if (p === '/api/admin/export.csv' && req.method === 'GET') {
        const rows = await queryChildren(url);
        const head = ['name', 'year', 'buddy', 'stars', 'coins', 'answered', 'correct', 'accuracy_percent', 'streak', 'stickers', 'english_done', 'maths_done', 'science_done', 'platform', 'first_seen', 'last_seen', 'note'];
        const out = [head.join(',')].concat(rows.map((r) => [r.name, r.year, r.buddy_id, r.stars, r.coins, r.answered, r.correct, r.answered ? Math.round((r.correct / r.answered) * 100) : '', r.streak, r.stickers, r.done_e, r.done_m, r.done_s, r.platform,
          new Date(r.first_seen).toISOString(), new Date(r.last_seen).toISOString(), r.note || ''].map(csvCell).join(',')));
        await audit('export', `${rows.length} ${rows.length === 1 ? 'child' : 'children'} exported to CSV`);
        return send(res, 200, out.join('\n'), 'text/csv', { 'Content-Disposition': 'attachment; filename="learnquest-children.csv"' });
      }
      if (p === '/api/admin/children/bulk-delete' && req.method === 'POST') {
        const b = await readBody(req);
        const ids = (Array.isArray(b.ids) ? b.ids : []).map(String).filter((x) => /^[0-9a-f-]{16,64}$/i.test(x)).slice(0, 200);
        for (const id of ids) await deleteChild(id);
        await audit('delete', `${ids.length} ${ids.length === 1 ? 'child' : 'children'} deleted (bulk)`);
        return send(res, 200, { ok: true, deleted: ids.length });
      }
      const m = p.match(/^\/api\/admin\/children\/([0-9a-f-]{16,64})$/i);
      if (m && req.method === 'GET') {
        const row = await children.findOne({ _id: m[1] });
        if (!row) return send(res, 404, { error: 'not found' });
        const hist = await daily.find({ device_id: m[1] }).sort({ day: -1 }).limit(60).toArray();
        return send(res, 200, { ...toRow(row), history: hist.reverse().map((h) => ({ day: h.day, stars: h.stars, answered: h.answered, correct: h.correct })) });
      }
      if (m && req.method === 'PATCH') {
        const b = await readBody(req);
        const note = String(b.note ?? '').slice(0, 500);
        const r = await children.updateOne({ _id: m[1] }, { $set: { note } });
        if (!(await children.findOne({ _id: m[1] }))) return send(res, 404, { error: 'not found' });
        await audit('note', `note ${note ? 'saved' : 'cleared'} for a child`);
        return send(res, 200, { ok: true });
      }
      if (m && req.method === 'DELETE') { await deleteChild(m[1]); await audit('delete', '1 child deleted'); return send(res, 200, { ok: true }); }
      return send(res, 404, { error: 'not found' });
    }

    // ----- admin panel files -----
    if (p === '/healthz') return send(res, 200, 'ok', 'text/plain');
    if (req.method === 'GET') {
      const file = p === '/' || p === '/admin' ? 'index.html' : p.replace(/^\/+/, '');
      const full = path.join(ADMIN_DIR, path.basename(file));
      if (path.dirname(full) === ADMIN_DIR && fs.existsSync(full) && MIME[path.extname(full)]) return send(res, 200, fs.readFileSync(full), MIME[path.extname(full)]);
    }
    return send(res, 404, { error: 'not found' });
  } catch (e) {
    return send(res, e.message === 'too large' ? 413 : 400, { error: e.message === 'too large' ? 'too large' : 'bad request' });
  }
});

// delete children who have not played for RETENTION_DAYS
async function purge() {
  const old = await children.find({ last_seen: { $lt: Date.now() - RETENTION_DAYS * 86400e3 } }, { projection: { _id: 1 } }).toArray();
  for (const o of old) await deleteChild(o._id);
  if (old.length) console.log(`purged ${old.length} inactive children`);
}

async function start() {
  const client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
  await client.connect();
  const db = client.db(MONGODB_DB);
  children = db.collection('children'); daily = db.collection('daily'); auditCol = db.collection('audit');
  await children.createIndex({ last_seen: -1 }); await children.createIndex({ name: 1 }); await daily.createIndex({ device_id: 1, day: -1 }); await daily.createIndex({ day: -1 }); await auditCol.createIndex({ at: -1 });
  await purge(); setInterval(() => purge().catch(() => {}), 24 * 3600e3).unref();
  server.listen(PORT, HOST, () => console.log(`Learnquest admin server on http://${HOST}:${PORT} (MongoDB: ${MONGODB_DB})`));
}
start().catch((e) => { console.error('Could not start:', e.message); process.exit(1); });

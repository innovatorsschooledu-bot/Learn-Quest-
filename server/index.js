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
let children, daily;
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const deleteChild = async (id) => { await children.deleteOne({ _id: id }); await daily.deleteMany({ device_id: id }); };
const toRow = (d) => (d ? { ...d, device_id: d._id } : d); // keep the same field names the admin panel already uses

// ---------- helpers ----------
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
      return send(res, 200, { ok: true }, 'application/json', { 'Set-Cookie': `adm=${makeToken()}; HttpOnly${SECURE_COOKIE}; SameSite=Strict; Path=/; Max-Age=28800` });
    }
    if (p === '/api/admin/logout' && req.method === 'POST') return send(res, 200, { ok: true }, 'application/json', { 'Set-Cookie': `adm=; HttpOnly${SECURE_COOKIE}; SameSite=Strict; Path=/; Max-Age=0` });

    // ----- admin data (needs the session cookie) -----
    if (p.startsWith('/api/admin/')) {
      if (!tokenOk(cookie(req, 'adm'))) return send(res, 401, { error: 'login required' });
      if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'learnquest-admin') return send(res, 403, { error: 'forbidden' }); // CSRF guard
      if (p === '/api/admin/children' && req.method === 'GET') {
        const q = (url.searchParams.get('q') || '').trim().slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const yr = int(url.searchParams.get('year'), 6);
        const filter = { ...(q ? { name: { $regex: q, $options: 'i' } } : {}), ...(yr ? { year: yr } : {}) };
        return send(res, 200, (await children.find(filter).sort({ last_seen: -1 }).limit(1000).toArray()).map(toRow));
      }
      if (p === '/api/admin/stats' && req.method === 'GET') {
        const [t] = await children.aggregate([{ $group: { _id: null, n: { $sum: 1 }, answered: { $sum: '$answered' }, correct: { $sum: '$correct' }, stars: { $sum: '$stars' } } }]).toArray();
        const active = await children.countDocuments({ last_seen: { $gt: Date.now() - 7 * 86400e3 } });
        const byYear = (await children.aggregate([{ $group: { _id: '$year', n: { $sum: 1 } } }, { $sort: { _id: 1 } }]).toArray()).map((y) => ({ year: y._id, n: y.n }));
        return send(res, 200, { children: t?.n || 0, active7d: active, answered: t?.answered || 0, correct: t?.correct || 0, stars: t?.stars || 0, byYear });
      }
      if (p === '/api/admin/export.csv' && req.method === 'GET') {
        const rows = await children.find({}).sort({ name: 1 }).toArray();
        const head = ['name', 'year', 'buddy', 'stars', 'coins', 'answered', 'correct', 'streak', 'stickers', 'english_done', 'maths_done', 'science_done', 'platform', 'first_seen', 'last_seen'];
        const out = [head.join(',')].concat(rows.map((r) => [r.name, r.year, r.buddy_id, r.stars, r.coins, r.answered, r.correct, r.streak, r.stickers, r.done_e, r.done_m, r.done_s, r.platform,
          new Date(r.first_seen).toISOString(), new Date(r.last_seen).toISOString()].map(csvCell).join(',')));
        return send(res, 200, out.join('\n'), 'text/csv', { 'Content-Disposition': 'attachment; filename="learnquest-children.csv"' });
      }
      const m = p.match(/^\/api\/admin\/children\/([0-9a-f-]{16,64})$/i);
      if (m && req.method === 'GET') {
        const row = await children.findOne({ _id: m[1] });
        if (!row) return send(res, 404, { error: 'not found' });
        const hist = await daily.find({ device_id: m[1] }).sort({ day: -1 }).limit(60).toArray();
        return send(res, 200, { ...toRow(row), history: hist.reverse().map((h) => ({ day: h.day, stars: h.stars, answered: h.answered, correct: h.correct })) });
      }
      if (m && req.method === 'DELETE') { await deleteChild(m[1]); return send(res, 200, { ok: true }); }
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
  children = db.collection('children'); daily = db.collection('daily');
  await children.createIndex({ last_seen: -1 }); await children.createIndex({ name: 1 }); await daily.createIndex({ device_id: 1, day: -1 });
  await purge(); setInterval(() => purge().catch(() => {}), 24 * 3600e3).unref();
  server.listen(PORT, HOST, () => console.log(`Learnquest admin server on http://${HOST}:${PORT} (MongoDB: ${MONGODB_DB})`));
}
start().catch((e) => { console.error('Could not start:', e.message); process.exit(1); });

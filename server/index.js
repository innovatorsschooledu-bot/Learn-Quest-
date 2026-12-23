// Learnquest admin server: receives consented child profile snapshots from the app and serves the admin panel.
// Zero npm dependencies. Needs Node 22.13+ (uses the built-in node:sqlite).
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1'; // keep behind nginx/Caddy with HTTPS
const APP_KEY = process.env.APP_KEY || '';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data', 'learnquest.db');
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map((x) => x.trim()).filter(Boolean);
const RETENTION_DAYS = Number(process.env.RETENTION_DAYS || 365); // inactive children are deleted after this
const SECURE_COOKIE = process.env.INSECURE_COOKIE === '1' ? '' : '; Secure';

if (APP_KEY.length < 16 || ADMIN_PASSWORD.length < 10) {
  console.error('Set APP_KEY (16+ chars) and ADMIN_PASSWORD (10+ chars). See server/README.md');
  process.exit(1);
}

fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
const db = new DatabaseSync(DB_FILE);
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS children (
    device_id TEXT PRIMARY KEY, name TEXT NOT NULL, year INTEGER NOT NULL, buddy_id TEXT,
    stars INTEGER DEFAULT 0, coins INTEGER DEFAULT 0, answered INTEGER DEFAULT 0, correct INTEGER DEFAULT 0,
    streak INTEGER DEFAULT 0, stickers INTEGER DEFAULT 0, done_e INTEGER DEFAULT 0, done_m INTEGER DEFAULT 0, done_s INTEGER DEFAULT 0,
    platform TEXT, app_version TEXT, consent_at INTEGER NOT NULL, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS daily (
    device_id TEXT NOT NULL, day TEXT NOT NULL, stars INTEGER, answered INTEGER, correct INTEGER,
    PRIMARY KEY (device_id, day)
  );
`);

const upsert = db.prepare(`
  INSERT INTO children (device_id,name,year,buddy_id,stars,coins,answered,correct,streak,stickers,done_e,done_m,done_s,platform,app_version,consent_at,first_seen,last_seen)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(device_id) DO UPDATE SET name=excluded.name, year=excluded.year, buddy_id=excluded.buddy_id, stars=excluded.stars,
    coins=excluded.coins, answered=excluded.answered, correct=excluded.correct, streak=excluded.streak, stickers=excluded.stickers,
    done_e=excluded.done_e, done_m=excluded.done_m, done_s=excluded.done_s, platform=excluded.platform, app_version=excluded.app_version,
    last_seen=excluded.last_seen`);
const upsertDay = db.prepare(`
  INSERT INTO daily (device_id,day,stars,answered,correct) VALUES (?,?,?,?,?)
  ON CONFLICT(device_id,day) DO UPDATE SET stars=excluded.stars, answered=excluded.answered, correct=excluded.correct`);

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
      upsert.run(id, name, year, String(b.buddyId || '').slice(0, 40), int(b.stars), int(b.coins), int(b.answered), int(b.correct), int(b.streak, 3650),
        int(b.stickers, 100), int(b.doneE, 1000), int(b.doneM, 1000), int(b.doneS, 1000), String(b.platform || '').slice(0, 12), String(b.appVersion || '').slice(0, 12), now, now, now);
      upsertDay.run(id, new Date(now).toISOString().slice(0, 10), int(b.stars), int(b.answered), int(b.correct));
      return send(res, 200, { ok: true });
    }
    if (p === '/api/sync' && req.method === 'DELETE') {
      if (!safeEq(req.headers['x-app-key'] || '', APP_KEY)) return send(res, 401, { error: 'unauthorised' });
      const b = await readBody(req);
      const id = String(b.deviceId || '');
      if (!/^[0-9a-f-]{16,64}$/i.test(id)) return send(res, 400, { error: 'bad deviceId' });
      db.prepare('DELETE FROM children WHERE device_id=?').run(id); db.prepare('DELETE FROM daily WHERE device_id=?').run(id);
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
        const q = `%${(url.searchParams.get('q') || '').replace(/[%_]/g, '')}%`;
        const yr = int(url.searchParams.get('year'), 6);
        const rows = db.prepare(`SELECT * FROM children WHERE name LIKE ? ${yr ? 'AND year = ?' : ''} ORDER BY last_seen DESC LIMIT 1000`).all(...(yr ? [q, yr] : [q]));
        return send(res, 200, rows);
      }
      if (p === '/api/admin/stats' && req.method === 'GET') {
        const r = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(answered),0) answered, COALESCE(SUM(correct),0) correct, COALESCE(SUM(stars),0) stars FROM children`).get();
        const active = db.prepare('SELECT COUNT(*) n FROM children WHERE last_seen > ?').get(Date.now() - 7 * 86400e3).n;
        const byYear = db.prepare('SELECT year, COUNT(*) n FROM children GROUP BY year ORDER BY year').all();
        return send(res, 200, { children: r.n, active7d: active, answered: r.answered, correct: r.correct, stars: r.stars, byYear });
      }
      if (p === '/api/admin/export.csv' && req.method === 'GET') {
        const rows = db.prepare('SELECT * FROM children ORDER BY name').all();
        const head = ['name', 'year', 'buddy', 'stars', 'coins', 'answered', 'correct', 'streak', 'stickers', 'english_done', 'maths_done', 'science_done', 'platform', 'first_seen', 'last_seen'];
        const out = [head.join(',')].concat(rows.map((r) => [r.name, r.year, r.buddy_id, r.stars, r.coins, r.answered, r.correct, r.streak, r.stickers, r.done_e, r.done_m, r.done_s, r.platform,
          new Date(r.first_seen).toISOString(), new Date(r.last_seen).toISOString()].map(csvCell).join(',')));
        return send(res, 200, out.join('\n'), 'text/csv', { 'Content-Disposition': 'attachment; filename="learnquest-children.csv"' });
      }
      const m = p.match(/^\/api\/admin\/children\/([0-9a-f-]{16,64})$/i);
      if (m && req.method === 'GET') {
        const row = db.prepare('SELECT * FROM children WHERE device_id=?').get(m[1]);
        if (!row) return send(res, 404, { error: 'not found' });
        return send(res, 200, { ...row, history: db.prepare('SELECT day,stars,answered,correct FROM daily WHERE device_id=? ORDER BY day DESC LIMIT 60').all(m[1]).reverse() });
      }
      if (m && req.method === 'DELETE') {
        db.prepare('DELETE FROM children WHERE device_id=?').run(m[1]); db.prepare('DELETE FROM daily WHERE device_id=?').run(m[1]);
        return send(res, 200, { ok: true });
      }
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
function purge() {
  const cutoff = Date.now() - RETENTION_DAYS * 86400e3;
  const old = db.prepare('SELECT device_id FROM children WHERE last_seen < ?').all(cutoff);
  for (const o of old) { db.prepare('DELETE FROM children WHERE device_id=?').run(o.device_id); db.prepare('DELETE FROM daily WHERE device_id=?').run(o.device_id); }
  if (old.length) console.log(`purged ${old.length} inactive children`);
}
purge(); setInterval(purge, 24 * 3600e3).unref();

server.listen(PORT, HOST, () => console.log(`Learnquest admin server on http://${HOST}:${PORT}`));

// Movie Sentence Cards: small self-hosted backend.
// Node.js 22+ only, no npm packages: node:http + node:sqlite + node:crypto.
// Serves index.html, keeps each user's progress in SQLite, and handles login.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
// Anyone may create an account only when ALLOW_SIGNUP=true. The very first account can always be created.
const ALLOW_SIGNUP = /^(1|true|yes)$/i.test(process.env.ALLOW_SIGNUP || '');
const BACKUP_DAYS = +process.env.BACKUP_DAYS || 7;
const SESSION_DAYS = 60;
const MAX_BODY = 4 * 1024 * 1024; // 4 MB per request (one document)

fs.mkdirSync(path.join(DATA_DIR, 'backups'), { recursive: true });
const AUDIO_DIR = path.join(DATA_DIR, 'audio');
const MAX_AUDIO = 400 * 1024 * 1024; // one film's audio, far above the ~50 MB the app makes
const VENDOR = path.join(__dirname, 'vendor');
const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    pass TEXT NOT NULL,
    created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS docs (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated INTEGER NOT NULL,
    PRIMARY KEY (user_id, key)
  );
`);

const q = {
  userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
  userCount: db.prepare('SELECT COUNT(*) AS n FROM users'),
  addUser: db.prepare('INSERT INTO users (username, pass, created) VALUES (?, ?, ?)'),
  addSession: db.prepare('INSERT INTO sessions (token, user_id, expires) VALUES (?, ?, ?)'),
  session: db.prepare('SELECT s.user_id, s.expires, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?'),
  delSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
  oldSessions: db.prepare('DELETE FROM sessions WHERE expires < ?'),
  getDoc: db.prepare('SELECT value FROM docs WHERE user_id = ? AND key = ?'),
  putDoc: db.prepare(`INSERT INTO docs (user_id, key, value, updated) VALUES (?, ?, ?, ?)
    ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value, updated = excluded.updated`),
  delDoc: db.prepare('DELETE FROM docs WHERE user_id = ? AND key = ?'),
  movies: db.prepare("SELECT value FROM docs WHERE user_id = ? AND key LIKE 'm-%'"),
};

/* ---------- passwords and sessions ---------- */
const hashPass = (pw) => {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${h.toString('base64')}`;
};
const checkPass = (pw, stored) => {
  const [kind, s, h] = String(stored).split('$');
  if (kind !== 'scrypt') return false;
  const want = Buffer.from(h, 'base64');
  const got = crypto.scryptSync(pw, Buffer.from(s, 'base64'), want.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(want, got);
};
const tokenHash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const cookies = (req) => Object.fromEntries(String(req.headers.cookie || '').split(';')
  .map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
const isHttps = (req) => String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
const sessionCookie = (req, token, maxAge) =>
  `msc_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;
function currentUser(req) {
  const t = cookies(req).msc_session;
  if (!t) return null;
  const s = q.session.get(tokenHash(t));
  if (!s || s.expires < Date.now()) return null;
  return { id: s.user_id, username: s.username };
}
function startSession(req, res, userId) {
  const t = crypto.randomBytes(32).toString('base64url');
  q.addSession.run(tokenHash(t), userId, Date.now() + SESSION_DAYS * 864e5);
  res.setHeader('Set-Cookie', sessionCookie(req, t, SESSION_DAYS * 86400));
}

// Slow down password guessing: at most 10 failed logins per IP per 15 minutes.
const fails = new Map();
const ipOf = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
const tooMany = (ip) => { const f = fails.get(ip); return f && f.n >= 10 && Date.now() - f.t < 15 * 60e3; };
const failed = (ip) => { const f = fails.get(ip); if (!f || Date.now() - f.t > 15 * 60e3) fails.set(ip, { n: 1, t: Date.now() }); else f.n++; };

/* ---------- http helpers ---------- */
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'SAMEORIGIN',
};
function send(res, code, body, type = 'application/json; charset=utf-8') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { ...SEC_HEADERS, 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(data);
}
function readBody(req) {
  return new Promise((ok, no) => {
    let size = 0; const parts = [];
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { no(Object.assign(new Error('too large'), { code: 413 })); req.destroy(); } else parts.push(c); });
    req.on('end', () => { try { ok(parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {}); } catch { no(Object.assign(new Error('bad json'), { code: 400 })); } });
    req.on('error', no);
  });
}
const KEY_OK = /^[A-Za-z0-9_.-]{1,120}$/;
const sameOrigin = (req) => {
  // Browsers send Origin on POST/PUT/DELETE. Refuse writes coming from other sites.
  const o = req.headers.origin;
  if (!o) return true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
};

/* ---------- film audio: resumable upload, then streaming with Range ---------- */
const ID_OK = /^[a-z0-9]{1,40}$/i;
const audioPath = (uid, id, tmp) => path.join(AUDIO_DIR, String(uid), id + (tmp ? '.part' : '.m4a'));
function sizeOf(f) { try { return fs.statSync(f).size; } catch { return -1; } }
function readRaw(req, limit) {
  return new Promise((ok, no) => {
    let size = 0; const parts = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { no(Object.assign(new Error('too large'), { code: 413 })); req.destroy(); } else parts.push(c); });
    req.on('end', () => ok(Buffer.concat(parts)));
    req.on('error', no);
  });
}
async function audioRoute(req, res, u, id, action, url) {
  const final = audioPath(u.id, id), part = audioPath(u.id, id, true);
  if (req.method === 'GET' && !action) {
    const size = sizeOf(final);
    if (size < 0) return send(res, 404, { error: 'no audio' });
    const type = url.searchParams.get('t') === 'webm' ? 'audio/webm' : 'audio/mp4';
    const m = String(req.headers.range || '').match(/^bytes=(\d*)-(\d*)$/);
    const head = { ...SEC_HEADERS, 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=86400' };
    if (m && (m[1] || m[2])) {
      let start = m[1] ? +m[1] : Math.max(0, size - +m[2]);
      let end = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
      if (start >= size || start > end) { res.writeHead(416, { ...head, 'Content-Range': `bytes */${size}` }); return res.end(); }
      res.writeHead(206, { ...head, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
      return fs.createReadStream(final, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...head, 'Content-Length': size });
    return fs.createReadStream(final).pipe(res);
  }
  if (req.method === 'GET' && action === 'status') {
    return send(res, 200, { have: Math.max(0, sizeOf(part)), done: sizeOf(final) >= 0 ? sizeOf(final) : 0 });
  }
  if (req.method === 'PUT' && action === 'chunk') {
    // ?at=<offset>: the chunk is written only if it continues the file, so a retried chunk is harmless
    const at = +url.searchParams.get('at');
    if (!Number.isFinite(at) || at < 0) return send(res, 400, { error: 'bad offset' });
    const buf = await readRaw(req, 8 * 1024 * 1024);
    fs.mkdirSync(path.dirname(part), { recursive: true });
    const have = Math.max(0, sizeOf(part));
    if (at === 0 && have > 0) fs.truncateSync(part, 0);
    else if (at !== have) return send(res, 409, { have });
    if (at + buf.length > MAX_AUDIO) return send(res, 413, { error: 'audio too large' });
    fs.appendFileSync(part, buf);
    return send(res, 200, { have: at + buf.length });
  }
  if (req.method === 'POST' && action === 'done') {
    const want = +url.searchParams.get('size');
    if (sizeOf(part) !== want) return send(res, 409, { have: Math.max(0, sizeOf(part)) });
    fs.renameSync(part, final);
    return send(res, 200, { ok: true, size: want });
  }
  if (req.method === 'DELETE' && !action) {
    for (const f of [final, part]) try { fs.unlinkSync(f); } catch {}
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: 'not found' });
}

/* ---------- routes ---------- */
const INDEX = path.join(__dirname, 'index.html');
async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
    return send(res, 200, fs.readFileSync(INDEX), 'text/html; charset=utf-8');
  }
  if (p === '/health') return send(res, 200, { ok: true });
  const v = p.match(/^\/vendor\/([A-Za-z0-9._-]+\.mjs)$/);
  if (v && req.method === 'GET') {
    const f = path.join(VENDOR, v[1]);
    if (!fs.existsSync(f)) return send(res, 404, { error: 'not found' });
    res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=604800' });
    return fs.createReadStream(f).pipe(res);
  }
  if (!p.startsWith('/api/')) return send(res, 404, { error: 'not found' });
  if (req.method !== 'GET' && !sameOrigin(req)) return send(res, 403, { error: 'forbidden' });

  if (p === '/api/me' && req.method === 'GET') {
    const u = currentUser(req);
    const signup = ALLOW_SIGNUP || q.userCount.get().n === 0;
    return u ? send(res, 200, { user: u.username, signup }) : send(res, 401, { error: 'login', signup });
  }
  if ((p === '/api/login' || p === '/api/register') && req.method === 'POST') {
    const ip = ipOf(req);
    if (tooMany(ip)) return send(res, 429, { error: 'Too many tries. Wait 15 minutes.' });
    const { username, password } = await readBody(req);
    const name = String(username || '').trim();
    const pw = String(password || '');
    if (!/^[A-Za-z0-9_.-]{3,32}$/.test(name)) return send(res, 400, { error: 'Username: 3 to 32 letters, numbers, dots, dashes or underscores.' });
    if (pw.length < 8 || pw.length > 200) return send(res, 400, { error: 'Password: at least 8 characters.' });
    if (p === '/api/register') {
      if (!(ALLOW_SIGNUP || q.userCount.get().n === 0)) return send(res, 403, { error: 'New accounts are closed on this server.' });
      if (q.userByName.get(name)) return send(res, 409, { error: 'That username is taken.' });
      const r = q.addUser.run(name, hashPass(pw), Date.now());
      startSession(req, res, Number(r.lastInsertRowid));
      return send(res, 200, { user: name });
    }
    const u = q.userByName.get(name);
    if (!u || !checkPass(pw, u.pass)) { failed(ip); return send(res, 401, { error: 'Wrong username or password.' }); }
    fails.delete(ip);
    startSession(req, res, u.id);
    return send(res, 200, { user: u.username });
  }
  if (p === '/api/logout' && req.method === 'POST') {
    const t = cookies(req).msc_session;
    if (t) q.delSession.run(tokenHash(t));
    res.setHeader('Set-Cookie', sessionCookie(req, '', 0));
    return send(res, 200, { ok: true });
  }

  const u = currentUser(req);
  if (!u) return send(res, 401, { error: 'login' });

  if (p === '/api/movies' && req.method === 'GET') {
    return send(res, 200, '[' + q.movies.all(u.id).map((r) => r.value).join(',') + ']');
  }
  const a = p.match(/^\/api\/audio\/([^/]+)(?:\/(status|chunk|done))?$/);
  if (a) {
    if (!ID_OK.test(a[1])) return send(res, 400, { error: 'bad id' });
    return audioRoute(req, res, u, a[1], a[2], url);
  }
  const m = p.match(/^\/api\/doc\/(.+)$/);
  if (m) {
    const key = decodeURIComponent(m[1]);
    if (!KEY_OK.test(key)) return send(res, 400, { error: 'bad key' });
    if (req.method === 'GET') {
      const r = q.getDoc.get(u.id, key);
      return send(res, 200, r ? r.value : 'null'); // missing document = null
    }
    if (req.method === 'PUT') {
      const body = await readBody(req);
      q.putDoc.run(u.id, key, JSON.stringify(body), Date.now());
      return send(res, 200, { ok: true });
    }
    if (req.method === 'DELETE') {
      q.delDoc.run(u.id, key);
      return send(res, 200, { ok: true });
    }
  }
  return send(res, 404, { error: 'not found' });
}

/* ---------- daily backup: data/backups/app-YYYY-MM-DD.db, keeps BACKUP_DAYS days ---------- */
function backup() {
  try {
    const dir = path.join(DATA_DIR, 'backups');
    const file = path.join(dir, `app-${new Date().toISOString().slice(0, 10)}.db`);
    if (!fs.existsSync(file)) db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    const old = fs.readdirSync(dir).filter((f) => /^app-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().slice(0, -BACKUP_DAYS);
    for (const f of old) fs.unlinkSync(path.join(dir, f));
    q.oldSessions.run(Date.now());
  } catch (e) { console.error('backup failed:', e.message); }
}
backup();
setInterval(backup, 60 * 60e3).unref();

http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (!res.headersSent) send(res, e.code === 413 ? 413 : e.code === 400 ? 400 : 500, { error: e.code ? e.message : 'server error' });
    if (!e.code) console.error(e);
  });
}).listen(PORT, () => console.log(`Movie Sentence Cards on port ${PORT}, data in ${DATA_DIR}`));

// Patagón Sensor — servidor (API + panel web). Node 22.13+.
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const webpush = require('web-push');
const db = require('./db');
const { getForecast } = require('./forecast');

const q = db.query;
const TZ = process.env.APP_TZ || 'America/Punta_Arenas';
const KEEP_DAYS = +(process.env.RETAIN_DAYS || 60);
const SIM_EVERY = +(process.env.SIM_EVERY || 60);
const DAY = 864e5;

// ---------- Sensores, umbrales y reglas de alerta ----------
const S = {
  temp: { n: 'Temperatura suelo', u: '°C', b: 4.2, src: 'Teros 12', msg: 'Riesgo de helada negra en Invernadero Norte' },
  hum: { n: 'Humedad suelo', u: '%', b: 34, src: 'Teros 12 · FDR', msg: 'Humedad de suelo baja — revisar riego' },
  vie: { n: 'Viento', u: 'km/h', b: 22, src: 'Anemómetro', msg: 'Viento fuerte — revisar estructura' },
  par: { n: 'Luz (PAR)', u: 'µmol', b: 180, src: 'LI-190R', msg: 'Luz insuficiente para fotosíntesis' },
  co2: { n: 'CO₂ ambiente', u: 'ppm', b: 410, src: 'Sensor invernadero', msg: 'CO₂ alto — ventilar invernadero' },
  fol: { n: 'Humedad foliar', u: '%', b: 12, src: 'Ecowitt WN35', msg: 'Hoja húmeda por mucho tiempo — riesgo de hongos' },
  niv: { n: 'Nivel de agua', u: '%', b: 78, src: 'Sensor de nivel', msg: 'Nivel de agua bajo — rellenar estanque' }
};
const DEF = { temp: 0, hum: 30, vie: 40, niv: 20 };
const thr = (id, T) => (id in DEF ? T[id] : id === 'co2' ? 1000 : id === 'fol' ? 85 : null);
function state(id, v, T) {
  if (v == null) return 'o';
  switch (id) {
    case 'temp': return v < T.temp ? 'r' : v < T.temp + 2 ? 'y' : 'g';
    case 'hum': return v < T.hum ? 'r' : v < T.hum + 5 ? 'y' : 'g';
    case 'vie': return v > T.vie ? 'r' : v > T.vie - 10 ? 'y' : 'g';
    case 'par': return v < 60 ? 'y' : 'g';
    case 'co2': return v > 1200 ? 'r' : v > 800 ? 'y' : 'g';
    case 'fol': return v > 85 ? 'r' : v > 60 ? 'y' : 'g';
    case 'niv': return v < T.niv ? 'r' : v < T.niv + 10 ? 'y' : 'g';
  }
  return 'o';
}
const num = x => (x === '' || x === null || x === undefined || !Number.isFinite(+x) ? null : +x);
const str = (x, n) => String(x == null ? '' : x).trim().slice(0, n);

let TH = null;
async function getT() { if (!TH) TH = Object.assign({}, DEF, await db.getSetting('thresholds', {})); return TH; }

// Zona horaria: desfase en ms para agrupar por día local
function tzOffset(ms = Date.now()) {
  const p = {};
  new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(ms)).forEach(x => { p[x.type] = x.value; });
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}
const dayKey = k => new Date(k * DAY).toISOString().slice(0, 10);
const localDate = (ms = Date.now()) => new Date(ms + tzOffset(ms)).toISOString().slice(0, 10);

// ---------- Notificaciones push (navegador) ----------
let pushReady = false;
async function initPush() {
  let keys = process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY
    ? { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY }
    : await db.getSetting('vapid', null);
  if (!keys) { keys = webpush.generateVAPIDKeys(); await db.setSetting('vapid', keys); }
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:alertas@patagon-sensor.app', keys.publicKey, keys.privateKey);
  pushReady = keys.publicKey;
}
async function pushAll(title, body, tag, userId) {
  if (!pushReady) return 0;
  const subs = (await q('select endpoint, sub from push_subs' + (userId ? ' where user_id=?' : ''), userId ? [userId] : [])).rows;
  const payload = JSON.stringify({ title, body, tag: tag || 'alerta', url: './#alertas' });
  let ok = 0;
  await Promise.all(subs.map(async s => {
    try { await webpush.sendNotification(JSON.parse(s.sub), payload, { TTL: 6 * 3600 }); ok++; } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) await q('delete from push_subs where endpoint=?', [s.endpoint]);
      else console.error('push:', e.statusCode || e.message);
    }
  }));
  return ok;
}

async function addAlert(level, sensor, message) {
  await q('insert into alerts(level,sensor,message,created_at) values(?,?,?,?)', [level, sensor, message, Date.now()]);
  if (level === 'r') pushAll('🚨 Patagón Sensor', message, 'alerta-' + sensor).catch(console.error);
}

async function ingest(id, v, ts) {
  const T = await getT();
  await q('insert into readings(sensor,value,ts) values(?,?,?)', [id, v, ts || Date.now()]);
  const st = state(id, v, T);
  if (st === 'g' || st === 'o' || (st === 'y' && id === 'par')) return;
  const dup = await q('select 1 from alerts where sensor=? and level=? and confirmed_at is null and created_at>? limit 1', [id, st, Date.now() - 36e5]);
  if (dup.rowCount) return;
  const s = S[id];
  await addAlert(st, id, st === 'r' ? s.msg : `Aviso: ${s.n} cerca del umbral (${(+v).toFixed(1)} ${s.u})`);
}

// ---------- Usuarios y sesiones ----------
const ROLES = { lector: 1, operador: 2, admin: 3 };
const scrypt = (p, salt) => new Promise((res, rej) => crypto.scrypt(p, salt, 64, (e, k) => (e ? rej(e) : res(k))));
async function hashPass(p) { const salt = crypto.randomBytes(16); return 'scrypt$' + salt.toString('base64') + '$' + (await scrypt(p, salt)).toString('base64'); }
async function checkPass(p, h) {
  const [, salt, key] = String(h).split('$');
  if (!salt || !key) return false;
  const k = await scrypt(p, Buffer.from(salt, 'base64')), ref = Buffer.from(key, 'base64');
  return k.length === ref.length && crypto.timingSafeEqual(k, ref);
}
const sha = t => crypto.createHash('sha256').update(t).digest('hex');
const SESSION_DAYS = 60;
async function newSession(userId, agent) {
  const token = crypto.randomBytes(32).toString('base64url'), now = Date.now();
  await q('insert into sessions(token,user_id,created_at,seen_at,agent) values(?,?,?,?,?)', [sha(token), userId, now, now, str(agent, 120)]);
  return token;
}
const pubUser = u => ({ id: u.id, username: u.username, name: u.name, role: u.role });
const validUser = u => /^[a-z0-9._-]{3,32}$/.test(u);
const validPass = p => typeof p === 'string' && p.length >= 6 && p.length <= 200;
async function userCount() { return (await q('select count(*) n from users')).rows[0].n; }

// ---------- App ----------
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '200kb' }));
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' });
  if (req.path.startsWith('/api/')) {
    // La app Android llama a la API desde otro origen; se usa token (no cookies), así que CORS abierto es seguro.
    res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Api-Key', 'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS', 'Access-Control-Max-Age': '86400', 'Cache-Control': 'no-store' });
    if (req.method === 'OPTIONS') return res.sendStatus(204);
  }
  next();
});

// Límite de escrituras por IP
const hits = new Map(), fails = new Map();
setInterval(() => { hits.clear(); const t = Date.now(); for (const [k, v] of fails) if (t - v.at > 9e5) fails.delete(k); }, 6e5).unref();
app.use('/api', (req, res, next) => {
  if (req.method === 'GET') return next();
  const t = Date.now(), h = (hits.get(req.ip) || []).filter(x => t - x < 6e4);
  if (h.length >= 120) return res.status(429).json({ error: 'Demasiadas acciones, espera un momento' });
  h.push(t); hits.set(req.ip, h); next();
});

const w = f => (req, res, next) => f(req, res, next).catch(e => { console.error(e); res.status(500).json({ error: 'Error del servidor' }); });

// Autenticación: Authorization: Bearer <token>
const auth = w(async (req, res, next) => {
  const m = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') || '');
  if (!m) return res.status(401).json({ error: 'Inicia sesión' });
  const h = sha(m[1]), now = Date.now();
  const r = await q('select s.seen_at, u.id, u.username, u.name, u.role from sessions s join users u on u.id=s.user_id where s.token=?', [h]);
  const u = r.rows[0];
  if (!u || now - u.seen_at > SESSION_DAYS * DAY) {
    if (u) await q('delete from sessions where token=?', [h]);
    return res.status(401).json({ error: 'Sesión vencida, vuelve a entrar' });
  }
  if (now - u.seen_at > 36e5) await q('update sessions set seen_at=? where token=?', [now, h]);
  req.user = u; req.token = h; next();
});
const need = role => (req, res, next) => (ROLES[req.user.role] >= ROLES[role] ? next() : res.status(403).json({ error: 'Tu rol no permite esta acción' }));

app.get('/api/health', (req, res) => res.json({ ok: true, db: db.dialect }));

// --- Sesión ---
app.get('/api/auth/status', w(async (req, res) => res.json({ setup: (await userCount()) === 0, name: 'Patagón Sensor' })));

app.post('/api/auth/setup', w(async (req, res) => {
  if ((await userCount()) > 0) return res.status(409).json({ error: 'Ya existe un administrador' });
  const b = req.body || {}, username = str(b.username, 32).toLowerCase(), name = str(b.name, 60) || username;
  if (!validUser(username)) return res.status(400).json({ error: 'Usuario: 3 a 32 letras minúsculas, números, punto o guion' });
  if (!validPass(b.password)) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
  const r = await q('insert into users(username,name,pass,role,created_at) values(?,?,?,?,?) returning id', [username, name, await hashPass(b.password), 'admin', Date.now()]);
  const u = { id: r.rows[0].id, username, name, role: 'admin' };
  res.json({ token: await newSession(u.id, req.get('user-agent')), user: u });
}));

app.post('/api/auth/login', w(async (req, res) => {
  const f = fails.get(req.ip);
  if (f && f.n >= 10 && Date.now() - f.at < 9e5) return res.status(429).json({ error: 'Demasiados intentos. Espera 15 minutos.' });
  const b = req.body || {}, username = str(b.username, 32).toLowerCase();
  const u = (await q('select * from users where username=?', [username])).rows[0];
  if (!u || !(await checkPass(String(b.password || ''), u.pass))) {
    fails.set(req.ip, { n: (f ? f.n : 0) + 1, at: Date.now() });
    return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
  }
  fails.delete(req.ip);
  res.json({ token: await newSession(u.id, req.get('user-agent')), user: pubUser(u) });
}));

app.use('/api', (req, res, next) => {
  // Los sensores pueden enviar lecturas solo con la clave de sensores
  if (req.method === 'POST' && req.path === '/readings' && req.get('x-api-key')) return next();
  auth(req, res, next);
});

app.post('/api/auth/logout', w(async (req, res) => { await q('delete from sessions where token=?', [req.token]); res.json({ ok: true }); }));
app.get('/api/me', (req, res) => res.json(pubUser(req.user)));
app.put('/api/me/password', w(async (req, res) => {
  const b = req.body || {}, u = (await q('select pass from users where id=?', [req.user.id])).rows[0];
  if (!(await checkPass(String(b.current || ''), u.pass))) return res.status(400).json({ error: 'La contraseña actual no es correcta' });
  if (!validPass(b.password)) return res.status(400).json({ error: 'La nueva contraseña debe tener al menos 6 caracteres' });
  await q('update users set pass=? where id=?', [await hashPass(b.password), req.user.id]);
  await q('delete from sessions where user_id=? and token<>?', [req.user.id, req.token]);
  res.json({ ok: true });
}));

// --- Usuarios (solo admin) ---
app.get('/api/users', need('admin'), w(async (req, res) => res.json((await q('select id,username,name,role,created_at from users order by id')).rows)));
app.post('/api/users', need('admin'), w(async (req, res) => {
  const b = req.body || {}, username = str(b.username, 32).toLowerCase(), name = str(b.name, 60) || username, role = ROLES[b.role] ? b.role : 'operador';
  if (!validUser(username)) return res.status(400).json({ error: 'Usuario: 3 a 32 letras minúsculas, números, punto o guion' });
  if (!validPass(b.password)) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
  if ((await q('select 1 from users where username=?', [username])).rowCount) return res.status(409).json({ error: 'Ese usuario ya existe' });
  const r = await q('insert into users(username,name,pass,role,created_at) values(?,?,?,?,?) returning id', [username, name, await hashPass(b.password), role, Date.now()]);
  res.json({ id: r.rows[0].id });
}));
app.patch('/api/users/:id', need('admin'), w(async (req, res) => {
  const id = +req.params.id, b = req.body || {};
  const u = (await q('select id, role from users where id=?', [id])).rows[0];
  if (!u) return res.status(404).json({ error: 'No existe' });
  if (b.role && ROLES[b.role]) {
    if (u.role === 'admin' && b.role !== 'admin' && (await q("select count(*) n from users where role='admin'")).rows[0].n <= 1)
      return res.status(400).json({ error: 'Debe quedar al menos un administrador' });
    await q('update users set role=? where id=?', [b.role, id]);
  }
  if (b.name) await q('update users set name=? where id=?', [str(b.name, 60), id]);
  if (b.password !== undefined) {
    if (!validPass(b.password)) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
    await q('update users set pass=? where id=?', [await hashPass(b.password), id]);
    await q('delete from sessions where user_id=?', [id]);
  }
  res.json({ ok: true });
}));
app.delete('/api/users/:id', need('admin'), w(async (req, res) => {
  const id = +req.params.id;
  if (id === req.user.id) return res.status(400).json({ error: 'No puedes borrar tu propia cuenta' });
  await q('delete from sessions where user_id=?', [id]);
  await q('delete from push_subs where user_id=?', [id]);
  await q('delete from users where id=?', [id]);
  res.json({ ok: true });
}));

// --- Clave para sensores ---
async function sensorKey() {
  if (process.env.SENSOR_KEY) return process.env.SENSOR_KEY;
  let k = await db.getSetting('sensor_key', null);
  if (!k) { k = 'ps_' + crypto.randomBytes(18).toString('base64url'); await db.setSetting('sensor_key', k); }
  return k;
}
app.get('/api/sensor-key', need('admin'), w(async (req, res) => res.json({ key: await sensorKey(), fixed: !!process.env.SENSOR_KEY })));
app.post('/api/sensor-key', need('admin'), w(async (req, res) => {
  if (process.env.SENSOR_KEY) return res.status(400).json({ error: 'La clave está fijada con la variable SENSOR_KEY' });
  await db.delSetting('sensor_key'); res.json({ key: await sensorKey() });
}));

// --- Lecturas ---
app.post('/api/readings', w(async (req, res) => {
  const key = req.get('x-api-key');
  if (key) {
    const k = await sensorKey(), a = Buffer.from(key), b = Buffer.from(k);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'Clave de sensores incorrecta' });
  } else if (ROLES[req.user.role] < ROLES.operador) return res.status(403).json({ error: 'Tu rol no permite registrar datos' });
  const arr = (Array.isArray(req.body) ? req.body : [req.body]).slice(0, 100);
  let n = 0;
  for (const x of arr) {
    const v = num(x && x.value);
    if (!x || !S[x.sensor] || v === null) continue;
    const t = x.ts ? new Date(x.ts).getTime() : NaN;
    await ingest(x.sensor, v, Number.isFinite(t) && t < Date.now() + 6e4 ? t : null); n++;
  }
  if (!n) return res.status(400).json({ error: 'Lectura inválida. Sensores: ' + Object.keys(S).join(', ') });
  res.json({ saved: n });
}));

app.get('/api/state', w(async (req, res) => {
  const T = await getT(), since = Date.now() - 2 * DAY;
  const [l, h, a] = await Promise.all([
    q('select r.sensor, r.value, r.ts from readings r join (select sensor, max(ts) mt from readings where ts>? group by sensor) x on r.sensor=x.sensor and r.ts=x.mt', [since]),
    q('select sensor, value from (select sensor, value, ts, row_number() over (partition by sensor order by ts desc) rn from readings where ts>?) t where rn<=24 order by sensor, ts', [since]),
    q('select id, level, sensor, message, created_at, confirmed_at, confirmed_by from alerts order by created_at desc, id desc limit 60')]);
  const cur = {}, hist = {};
  l.rows.forEach(x => { cur[x.sensor] = x; });
  h.rows.forEach(x => (hist[x.sensor] = hist[x.sensor] || []).push(x.value));
  const sensors = Object.keys(S).map(id => {
    const v = cur[id] ? cur[id].value : null;
    return { id, n: S[id].n, u: S[id].u, src: S[id].src, msg: S[id].msg, v, ts: cur[id] ? cur[id].ts : null, st: state(id, v, T), thr: thr(id, T), h: hist[id] || [] };
  });
  res.json({ sensors, alerts: a.rows, settings: T, sim: await getSim(), user: pubUser(req.user), now: Date.now() });
}));

// Alertas nuevas desde un id (lo usa la app Android en segundo plano)
app.get('/api/alerts/new', w(async (req, res) => {
  const after = +req.query.after || 0;
  const r = await q('select id, level, message, created_at from alerts where id>? and confirmed_at is null order by id desc limit 10', [after]);
  const last = (await q('select max(id) m from alerts')).rows[0].m || 0;
  res.json({ alerts: r.rows, last });
}));

app.get('/api/daily', w(async (req, res) => {
  const id = String(req.query.sensor), d = Math.min(Math.max(+req.query.days || 14, 1), 90);
  if (!S[id]) return res.status(400).json({ error: 'sensor' });
  const x = await q('select cast((ts + ?) / 86400000 as integer) k, avg(value) avg, min(value) min, max(value) max, count(*) n from readings where sensor=? and ts>? group by 1 order by 1',
    [tzOffset(), id, Date.now() - d * DAY]);
  res.json(x.rows.map(r => ({ d: dayKey(r.k), avg: r.avg, min: r.min, max: r.max, n: r.n })));
}));
app.get('/api/alerts/daily', w(async (req, res) => {
  const d = Math.min(Math.max(+req.query.days || 14, 1), 90);
  const x = await q('select cast((created_at + ?) / 86400000 as integer) k, level, count(*) n from alerts where created_at>? group by 1,2 order by 1', [tzOffset(), Date.now() - d * DAY]);
  res.json(x.rows.map(r => ({ d: dayKey(r.k), level: r.level, n: r.n })));
}));
app.patch('/api/alerts/:id', need('operador'), w(async (req, res) => {
  await q('update alerts set confirmed_at=?, confirmed_by=? where id=? and confirmed_at is null', [Date.now(), req.user.name, +req.params.id]);
  res.json({ ok: true });
}));
app.post('/api/alerts/confirm-all', need('operador'), w(async (req, res) => {
  const r = await q('update alerts set confirmed_at=?, confirmed_by=? where confirmed_at is null', [Date.now(), req.user.name]);
  res.json({ ok: true, n: r.rowCount });
}));

app.put('/api/settings', need('admin'), w(async (req, res) => {
  const b = req.body || {};
  if (b.reset) await db.delSetting('thresholds');
  else {
    const T = Object.assign({}, await getT());
    Object.keys(DEF).forEach(k => { const v = num(b[k]); if (v !== null) T[k] = v; });
    await db.setSetting('thresholds', T);
  }
  TH = null; res.json(await getT());
}));

// --- Pronóstico ---
app.get('/api/forecast', w(async (req, res) => {
  try { res.json(await getForecast(req.query.refresh === '1')); }
  catch (e) { console.error('pronóstico:', e.message); res.status(503).json({ error: 'No se pudo obtener el pronóstico. Revisa la conexión a internet del servidor.' }); }
}));
// Crea avisos cuando el pronóstico trae helada o viento fuerte para hoy o mañana (una vez por día y tipo)
async function forecastAlerts() {
  let f;
  try { f = await getForecast(); } catch { return; }
  if (f.stale) return;
  const done = await db.getSetting('fc_alerts', {}), today = localDate();
  for (const d of f.days.slice(0, 2)) {
    const when = d.label === 'Hoy' ? 'hoy' : 'mañana';
    const items = [];
    if (d.min <= 0) items.push(['helada', d.min <= -2 ? 'r' : 'y', `Helada pronosticada para ${when} (mín. ${d.min} °C): prepara la calefacción y cierra temprano`]);
    if (d.gust >= 55 || d.wind >= 40) items.push(['viento', d.gust >= 70 ? 'r' : 'y', `Viento fuerte pronosticado para ${when} (ráfagas de ${d.gust} km/h): asegura cubiertas`]);
    for (const [kind, level, msg] of items) {
      const key = d.date + ':' + kind;
      if (done[key]) continue;
      done[key] = today;
      await addAlert(level, 'pronostico', msg);
      if (level === 'y') pushAll('⚠️ Pronóstico', msg, 'pronostico-' + kind).catch(console.error);
    }
  }
  for (const k of Object.keys(done)) if (k.slice(0, 10) < localDate(Date.now() - 3 * DAY)) delete done[k];
  await db.setSetting('fc_alerts', done);
}

// --- Notificaciones push del navegador ---
app.get('/api/push/key', (req, res) => res.json({ key: pushReady || null }));
app.post('/api/push/subscribe', w(async (req, res) => {
  const s = req.body && req.body.subscription;
  if (!s || typeof s.endpoint !== 'string' || !/^https:\/\//.test(s.endpoint) || !s.keys) return res.status(400).json({ error: 'Suscripción inválida' });
  await q('insert into push_subs(endpoint,user_id,sub,created_at) values(?,?,?,?) on conflict(endpoint) do update set user_id=excluded.user_id, sub=excluded.sub',
    [s.endpoint.slice(0, 1000), req.user.id, JSON.stringify(s).slice(0, 4000), Date.now()]);
  res.json({ ok: true });
}));
app.post('/api/push/unsubscribe', w(async (req, res) => { await q('delete from push_subs where endpoint=?', [str(req.body && req.body.endpoint, 1000)]); res.json({ ok: true }); }));
app.post('/api/push/test', w(async (req, res) => {
  const n = await pushAll('🔔 Patagón Sensor', 'Las notificaciones funcionan. Te avisaremos si hay una alerta roja.', 'prueba', req.user.id);
  res.json({ sent: n });
}));

// --- Cultivos y mediciones ---
app.get('/api/crops', w(async (req, res) => {
  const c = await q('select id,name,type,system,zone,planted_on planted from crops where active=1 order by id');
  const m = await q('select crop_id, height h, width w, ts from measurements order by ts');
  const off = tzOffset();
  c.rows.forEach(x => {
    x.meas = m.rows.filter(y => y.crop_id === x.id).map(y => { const d = new Date(y.ts + off); return { h: y.h, w: y.w, d: String(d.getUTCDate()).padStart(2, '0') + '/' + String(d.getUTCMonth() + 1).padStart(2, '0') }; });
  });
  res.json(c.rows);
}));
app.post('/api/crops', need('operador'), w(async (req, res) => {
  const b = req.body || {}, name = str(b.name, 60);
  if (!name) return res.status(400).json({ error: 'Escribe un nombre' });
  const planted = /^\d{4}-\d{2}-\d{2}$/.test(b.planted || '') ? b.planted : localDate();
  const x = await q('insert into crops(name,type,system,zone,planted_on) values(?,?,?,?,?) returning id', [name, str(b.type || 'otro', 30), str(b.system, 30), str(b.zone, 40), planted]);
  res.json(x.rows[0]);
}));
app.patch('/api/crops/:id', need('operador'), w(async (req, res) => { await q('update crops set active=0 where id=?', [+req.params.id]); res.json({ ok: true }); }));
app.post('/api/crops/:id/measurements', need('operador'), w(async (req, res) => {
  const h = num(req.body.height), wd = num(req.body.width), id = +req.params.id;
  if (h === null || wd === null || h < 0 || wd < 0) return res.status(400).json({ error: 'Medidas inválidas' });
  if (!(await q('select 1 from crops where id=?', [id])).rowCount) return res.status(404).json({ error: 'Cultivo no existe' });
  await q('insert into measurements(crop_id,height,width,ts,author) values(?,?,?,?,?)', [id, h, wd, Date.now(), req.user.name]); res.json({ ok: true });
}));
app.get('/api/yields', w(async (req, res) => res.json((await q('select season, kg from yields order by season')).rows)));
app.post('/api/yields', need('operador'), w(async (req, res) => {
  const s = str(req.body.season, 12), k = num(req.body.kg);
  if (!s || k === null) return res.status(400).json({ error: 'Escribe temporada y kg/m²' });
  await q('insert into yields(season,kg) values(?,?) on conflict(season) do update set kg=excluded.kg', [s, k]); res.json({ ok: true });
}));

app.get('/api/export.csv', w(async (req, res) => {
  const d = Math.min(Math.max(+req.query.days || 7, 1), 365);
  const x = await q('select ts, sensor, value from readings where ts>? order by ts limit 300000', [Date.now() - d * DAY]);
  const off = tzOffset();
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="patagon-lecturas.csv"' });
  res.send('\ufefffecha_local,sensor,variable,valor,unidad\n' + x.rows.map(y =>
    `${new Date(y.ts + off).toISOString().slice(0, 19).replace('T', ' ')},${y.sensor},${S[y.sensor] ? S[y.sensor].n : ''},${y.value},${S[y.sensor] ? S[y.sensor].u : ''}`).join('\n'));
}));

// ---------- Simulador (demostración; se apaga en Ajustes al conectar sensores reales) ----------
async function getSim() { return Object.assign({ on: process.env.SIMULATE !== 'false', frost: false }, await db.getSetting('sim', {})); }
app.put('/api/sim', need('admin'), w(async (req, res) => {
  const s = await getSim();
  if (typeof req.body.on === 'boolean') { s.on = req.body.on; if (!s.on) s.frost = false; }
  if (typeof req.body.frost === 'boolean') { if (!s.on) return res.status(400).json({ error: 'El simulador está apagado' }); s.frost = req.body.frost; }
  await db.setSetting('sim', s); res.json(s);
}));
const cur = {};
async function simTick() {
  const sim = await getSim();
  if (!sim.on) return;
  for (const id in S) {
    const s = S[id];
    if (cur[id] == null) cur[id] = s.b;
    let tg = s.b;
    if (sim.frost && id === 'temp') tg = -4.5;
    if (sim.frost && id === 'vie') tg = 48;
    let v = cur[id] + (tg - cur[id]) * 0.15 + (Math.random() - 0.5) * (Math.abs(s.b) * 0.02 + 0.15);
    if (v < 0 && id !== 'temp') v = 0;
    if (s.u === '%' && v > 100) v = 100;
    cur[id] = v;
    await ingest(id, Math.round(v * 100) / 100);
  }
}
async function seed() {
  if ((await q('select count(*) n from readings')).rows[0].n) return;
  const rows = [], now = Date.now();
  for (let i = 7 * 24; i >= 1; i--) for (const id in S) {
    const b = S[id].b;
    rows.push([id, +(b + Math.sin(i / 3.8) * Math.abs(b) * 0.12 + (Math.random() - 0.5) * Math.abs(b) * 0.06).toFixed(2), now - i * 36e5]);
  }
  await db.insertMany('readings', ['sensor', 'value', 'ts'], rows);
  const al = [['r', 'temp', 'Riesgo de helada negra en Invernadero Norte', 5], ['y', 'vie', 'Aviso: Viento cerca del umbral (33.0 km/h)', 4], ['y', 'hum', 'Aviso: Humedad suelo cerca del umbral (33.5 %)', 3], ['r', 'niv', 'Nivel de agua bajo — rellenar estanque', 2], ['y', 'temp', 'Aviso: Temperatura suelo cerca del umbral (1.4 °C)', 1]];
  for (const a of al) await q('insert into alerts(level,sensor,message,created_at,confirmed_at,confirmed_by) values(?,?,?,?,?,?)', [a[0], a[1], a[2], now - a[3] * DAY, now - a[3] * DAY + 9e5, 'Demo']);
  if (!(await q('select 1 from crops limit 1')).rowCount) {
    const k = await q('insert into crops(name,type,system,zone,planted_on) values(?,?,?,?,?) returning id', ['Frutilla hidropónica', 'frutilla', 'NFT', 'Invernadero Norte', localDate(now - 30 * DAY)]);
    await db.insertMany('measurements', ['crop_id', 'height', 'width', 'ts', 'author'], [[k.rows[0].id, 12, 14, now - 14 * DAY, 'Demo'], [k.rows[0].id, 15, 18, now - 7 * DAY, 'Demo']]);
    await db.insertMany('yields', ['season', 'kg'], [['2022-23', 1.2], ['2023-24', 1.5], ['2024-25', 1.7], ['2025-26', 1.9]]);
  }
}

// ---------- Archivos del panel ----------
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, p) => { if (/(\.html|sw\.js|app\.js|map\.js|config\.js|\.css)$/.test(p)) res.set('Cache-Control', 'no-cache'); }
}));
app.use('/api', (req, res) => res.status(404).json({ error: 'No existe' }));

async function start() {
  await db.init();
  await initPush();
  // Administrador inicial opcional desde variables de entorno
  if ((await userCount()) === 0 && process.env.ADMIN_USER && process.env.ADMIN_PASSWORD) {
    await q('insert into users(username,name,pass,role,created_at) values(?,?,?,?,?)', [process.env.ADMIN_USER.toLowerCase(), process.env.ADMIN_USER, await hashPass(process.env.ADMIN_PASSWORD), 'admin', Date.now()]);
    console.log('Administrador creado: ' + process.env.ADMIN_USER);
  }
  const sim = await getSim();
  if (sim.on) await seed();
  setInterval(() => simTick().catch(console.error), SIM_EVERY * 1000).unref();
  const clean = () => Promise.all([
    q('delete from readings where ts<?', [Date.now() - KEEP_DAYS * DAY]),
    q('delete from sessions where seen_at<?', [Date.now() - SESSION_DAYS * DAY])]).catch(console.error);
  setInterval(clean, DAY).unref();
  if (process.env.FORECAST_ALERTS !== 'false') {
    setTimeout(() => forecastAlerts().catch(console.error), 5000).unref();
    setInterval(() => forecastAlerts().catch(console.error), 3 * 36e5).unref();
  }
  const port = process.env.PORT || 3000;
  return new Promise(r => {
    const srv = app.listen(port, () => {
      console.log(`Patagón Sensor listo en http://localhost:${port} (base de datos: ${db.dialect}${sim.on ? ', simulador encendido' : ''})`);
      r(srv);
    });
  });
}

if (require.main === module) start().catch(e => { console.error(e); process.exit(1); });
module.exports = { app, start, state, forecastAlerts };

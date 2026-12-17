// Patagón Sensor — servidor (API + panel web). Node 22.13+.
// Cada cuenta pertenece a un invernadero (farm) y solo ve los datos de ese invernadero.
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const webpush = require('web-push');
const db = require('./db');
const { getForecast, LOCATIONS } = require('./forecast');

const q = db.query;
const TZ = process.env.APP_TZ || 'America/Punta_Arenas';
const KEEP_DAYS = +(process.env.RETAIN_DAYS || 60);
const SIM_EVERY = +(process.env.SIM_EVERY || 60);
const ALLOW_SIGNUP = process.env.ALLOW_SIGNUP !== 'false';
const DAY = 864e5;

// ---------- Sensores, umbrales y reglas de alerta ----------
const S = {
  temp: { n: 'Temperatura suelo', u: '°C', b: 4.2, src: 'Teros 12', msg: 'Riesgo de helada negra en el invernadero' },
  hum: { n: 'Humedad suelo', u: '%', b: 34, src: 'Teros 12 · FDR', msg: 'Humedad de suelo baja — revisar riego' },
  vie: { n: 'Viento', u: 'km/h', b: 22, src: 'Anemómetro', msg: 'Viento fuerte — revisar estructura' },
  par: { n: 'Luz (PAR)', u: 'µmol', b: 180, src: 'LI-190R', msg: 'Luz insuficiente para fotosíntesis' },
  co2: { n: 'CO₂ ambiente', u: 'ppm', b: 410, src: 'Sensor invernadero', msg: 'CO₂ alto — ventilar invernadero' },
  fol: { n: 'Humedad foliar', u: '%', b: 12, src: 'Ecowitt WN35', msg: 'Hoja húmeda por mucho tiempo — riesgo de hongos' },
  niv: { n: 'Nivel de agua', u: '%', b: 78, src: 'Sensor de nivel', msg: 'Nivel de agua bajo — rellenar estanque' }
};
const DEF = { temp: 0, hum: 30, vie: 40, niv: 20 };
const ALL = Object.keys(S);
const STALE = +(process.env.STALE_MINUTES || 120) * 6e4; // sin lecturas en este tiempo = "sin datos recientes"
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
const js = (t, d) => { try { return t ? JSON.parse(t) : d; } catch { return d; } };

// ---------- Invernaderos ----------
const farmCache = new Map();
async function getFarm(id) {
  id = Number(id);
  if (farmCache.has(id)) return farmCache.get(id);
  const f = (await q('select * from farms where id=?', [id])).rows[0];
  if (!f) return null;
  const farm = {
    id: Number(f.id), name: f.name, place: f.place, lat: f.lat, lon: f.lon, sensor_key: f.sensor_key,
    T: Object.assign({}, DEF, js(f.thresholds, {})),
    sim: Object.assign({ on: process.env.SIMULATE !== 'false', frost: false }, js(f.sim, {})),
    fc: js(f.fc_alerts, {}),
    sensors: (js(f.sensors, ALL) || ALL).filter(x => S[x])
  };
  farmCache.set(id, farm);
  return farm;
}
async function saveFarm(id, fields) {
  const cols = Object.keys(fields);
  await q(`update farms set ${cols.map(c => c + '=?').join(',')} where id=?`, cols.map(c => fields[c]).concat([id]));
  farmCache.delete(Number(id));
  return getFarm(id);
}
const pubFarm = f => ({ id: f.id, name: f.name, place: f.place, lat: f.lat, lon: f.lon, sensors: f.sensors });
const newKey = () => 'ps_' + crypto.randomBytes(18).toString('base64url');
function pickLocation(b) {
  const L = LOCATIONS.find(l => l.place === b.place);
  if (L) return L;
  const lat = num(b.lat), lon = num(b.lon);
  if (lat === null || lon === null || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { place: str(b.place, 60) || 'Mi ubicación', lat, lon };
}
async function createFarm(name, loc) {
  const sim = { on: process.env.SIMULATE !== 'false', frost: false };
  const r = await q('insert into farms(name,place,lat,lon,sensor_key,sim,created_at) values(?,?,?,?,?,?,?) returning id',
    [name, loc.place, loc.lat, loc.lon, process.env.SENSOR_KEY && !(await farmCount()) ? process.env.SENSOR_KEY : newKey(), JSON.stringify(sim), Date.now()]);
  const id = Number(r.rows[0].id);
  if (sim.on) await seed(id);
  return id;
}
async function farmCount() { return Number((await q('select count(*) n from farms')).rows[0].n); }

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
// Envía a los dispositivos de un invernadero (o de un usuario)
async function pushTo({ farmId, userId }, title, body, tag) {
  if (!pushReady) return 0;
  const subs = userId
    ? (await q('select endpoint, sub from push_subs where user_id=?', [userId])).rows
    : (await q('select p.endpoint, p.sub from push_subs p join users u on u.id=p.user_id where u.farm_id=?', [farmId])).rows;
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

async function addAlert(farmId, level, sensor, message) {
  await q('insert into alerts(farm_id,level,sensor,message,created_at) values(?,?,?,?,?)', [farmId, level, sensor, message, Date.now()]);
  if (level === 'r') pushTo({ farmId }, '🚨 Patagón Sensor', message, 'alerta-' + sensor).catch(console.error);
}

async function ingest(farm, id, v, ts) {
  await q('insert into readings(farm_id,sensor,value,ts) values(?,?,?,?)', [farm.id, id, v, ts || Date.now()]);
  const st = state(id, v, farm.T);
  if (st === 'g' || st === 'o' || (st === 'y' && id === 'par')) return;
  const dup = await q('select 1 from alerts where farm_id=? and sensor=? and level=? and confirmed_at is null and created_at>? limit 1', [farm.id, id, st, Date.now() - 36e5]);
  if (dup.rowCount) return;
  const s = S[id];
  await addAlert(farm.id, st, id, st === 'r' ? s.msg : `Aviso: ${s.n} cerca del umbral (${(+v).toFixed(1)} ${s.u})`);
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
const pubUser = u => ({ id: Number(u.id), username: u.username, name: u.name, role: u.role, farm_id: Number(u.farm_id) });
const validUser = u => /^[a-z0-9._-]{3,32}$/.test(u);
const validPass = p => typeof p === 'string' && p.length >= 6 && p.length <= 200;
async function userCount() { return Number((await q('select count(*) n from users')).rows[0].n); }
async function addUser(farmId, username, name, password, role) {
  const r = await q('insert into users(farm_id,username,name,pass,role,created_at) values(?,?,?,?,?,?) returning id', [farmId, username, name, await hashPass(password), role, Date.now()]);
  return Number(r.rows[0].id);
}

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

// Límites por IP: escrituras, intentos de login y cuentas nuevas
const hits = new Map(), fails = new Map(), signups = new Map();
setInterval(() => {
  hits.clear(); const t = Date.now();
  for (const [k, v] of fails) if (t - v.at > 9e5) fails.delete(k);
  for (const [k, v] of signups) if (t - v.at > 36e5) signups.delete(k);
}, 6e5).unref();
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
  const r = await q('select s.seen_at, u.id, u.farm_id, u.username, u.name, u.role from sessions s join users u on u.id=s.user_id where s.token=?', [h]);
  const u = r.rows[0];
  if (!u || now - u.seen_at > SESSION_DAYS * DAY) {
    if (u) await q('delete from sessions where token=?', [h]);
    return res.status(401).json({ error: 'Sesión vencida, vuelve a entrar' });
  }
  if (now - u.seen_at > 36e5) await q('update sessions set seen_at=? where token=?', [now, h]);
  req.user = pubUser(u); req.token = h;
  req.farm = await getFarm(u.farm_id);
  if (!req.farm) return res.status(401).json({ error: 'Tu invernadero ya no existe' });
  next();
});
const need = role => (req, res, next) => (ROLES[req.user.role] >= ROLES[role] ? next() : res.status(403).json({ error: 'Tu rol no permite esta acción' }));

app.get('/api/health', (req, res) => res.json({ ok: true, db: db.dialect }));

// --- Sesión y cuentas nuevas ---
app.get('/api/auth/status', w(async (req, res) => {
  const first = (await userCount()) === 0;
  res.json({ setup: first, signup: ALLOW_SIGNUP || first, locations: LOCATIONS.map(l => l.place), name: 'Patagón Sensor' });
}));

// Crea un invernadero nuevo y su cuenta de administrador
async function register(req, res) {
  const first = (await userCount()) === 0;
  if (!first && !ALLOW_SIGNUP) return res.status(403).json({ error: 'El registro de cuentas nuevas está cerrado' });
  const s = signups.get(req.ip);
  if (s && s.n >= 5 && Date.now() - s.at < 36e5) return res.status(429).json({ error: 'Demasiadas cuentas nuevas desde esta red. Intenta en una hora.' });
  const b = req.body || {}, username = str(b.username, 32).toLowerCase(), name = str(b.name, 60) || username;
  const farmName = str(b.farm, 60) || 'Mi invernadero', loc = pickLocation(b);
  if (!validUser(username)) return res.status(400).json({ error: 'Usuario: 3 a 32 letras minúsculas, números, punto o guion' });
  if (!validPass(b.password)) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
  if (!loc) return res.status(400).json({ error: 'Elige la localidad del invernadero' });
  if ((await q('select 1 from users where username=?', [username])).rowCount) return res.status(409).json({ error: 'Ese nombre de usuario ya está ocupado. Prueba con otro.' });
  const farmId = await createFarm(farmName, loc);
  const uid = await addUser(farmId, username, name, b.password, 'admin');
  signups.set(req.ip, { n: (s ? s.n : 0) + 1, at: s ? s.at : Date.now() });
  const u = { id: uid, username, name, role: 'admin', farm_id: farmId };
  res.json({ token: await newSession(uid, req.get('user-agent')), user: u, farm: pubFarm(await getFarm(farmId)) });
}
app.post('/api/auth/register', w(register));
app.post('/api/auth/setup', w(register)); // compatibilidad con la versión anterior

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
  res.json({ token: await newSession(u.id, req.get('user-agent')), user: pubUser(u), farm: pubFarm(await getFarm(u.farm_id)) });
}));

app.use('/api', (req, res, next) => {
  // Los sensores envían lecturas solo con la clave de su invernadero
  if (req.method === 'POST' && req.path === '/readings' && req.get('x-api-key')) return next();
  auth(req, res, next);
});

app.post('/api/auth/logout', w(async (req, res) => { await q('delete from sessions where token=?', [req.token]); res.json({ ok: true }); }));
app.get('/api/me', (req, res) => res.json(Object.assign(req.user, { farm: pubFarm(req.farm) })));
app.put('/api/me/password', w(async (req, res) => {
  const b = req.body || {}, u = (await q('select pass from users where id=?', [req.user.id])).rows[0];
  if (!(await checkPass(String(b.current || ''), u.pass))) return res.status(400).json({ error: 'La contraseña actual no es correcta' });
  if (!validPass(b.password)) return res.status(400).json({ error: 'La nueva contraseña debe tener al menos 6 caracteres' });
  await q('update users set pass=? where id=?', [await hashPass(b.password), req.user.id]);
  await q('delete from sessions where user_id=? and token<>?', [req.user.id, req.token]);
  res.json({ ok: true });
}));

// --- Datos del invernadero ---
app.get('/api/farm', (req, res) => res.json(pubFarm(req.farm)));
app.put('/api/farm', need('admin'), w(async (req, res) => {
  const b = req.body || {}, f = {};
  if (b.name !== undefined) { const n = str(b.name, 60); if (!n) return res.status(400).json({ error: 'Escribe el nombre del invernadero' }); f.name = n; }
  if (b.place !== undefined) {
    const loc = pickLocation(b);
    if (!loc) return res.status(400).json({ error: 'Localidad o coordenadas inválidas' });
    Object.assign(f, { place: loc.place, lat: loc.lat, lon: loc.lon, fc_alerts: null });
  }
  if (b.sensors !== undefined) {
    if (!Array.isArray(b.sensors)) return res.status(400).json({ error: 'Lista de sensores inválida' });
    const list = ALL.filter(x => b.sensors.includes(x));
    if (!list.length) return res.status(400).json({ error: 'Deja al menos un sensor activo' });
    f.sensors = JSON.stringify(list);
  }
  if (!Object.keys(f).length) return res.status(400).json({ error: 'Nada que cambiar' });
  res.json(pubFarm(await saveFarm(req.farm.id, f)));
}));

// --- Usuarios del mismo invernadero (solo admin) ---
app.get('/api/users', need('admin'), w(async (req, res) => res.json((await q('select id,username,name,role,created_at from users where farm_id=? order by id', [req.farm.id])).rows)));
app.post('/api/users', need('admin'), w(async (req, res) => {
  const b = req.body || {}, username = str(b.username, 32).toLowerCase(), name = str(b.name, 60) || username, role = ROLES[b.role] ? b.role : 'operador';
  if (!validUser(username)) return res.status(400).json({ error: 'Usuario: 3 a 32 letras minúsculas, números, punto o guion' });
  if (!validPass(b.password)) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
  if ((await q('select 1 from users where username=?', [username])).rowCount) return res.status(409).json({ error: 'Ese nombre de usuario ya está ocupado' });
  res.json({ id: await addUser(req.farm.id, username, name, b.password, role) });
}));
async function farmUser(req, res) {
  const u = (await q('select id, role from users where id=? and farm_id=?', [+req.params.id, req.farm.id])).rows[0];
  if (!u) res.status(404).json({ error: 'No existe' });
  return u;
}
app.patch('/api/users/:id', need('admin'), w(async (req, res) => {
  const u = await farmUser(req, res); if (!u) return;
  const id = Number(u.id), b = req.body || {};
  if (b.role && ROLES[b.role]) {
    if (u.role === 'admin' && b.role !== 'admin' && Number((await q("select count(*) n from users where role='admin' and farm_id=?", [req.farm.id])).rows[0].n) <= 1)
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
  const u = await farmUser(req, res); if (!u) return;
  const id = Number(u.id);
  if (id === req.user.id) return res.status(400).json({ error: 'No puedes borrar tu propia cuenta' });
  await q('delete from sessions where user_id=?', [id]);
  await q('delete from push_subs where user_id=?', [id]);
  await q('delete from users where id=?', [id]);
  res.json({ ok: true });
}));

// --- Clave para sensores (una por invernadero) ---
app.get('/api/sensor-key', need('admin'), (req, res) => res.json({ key: req.farm.sensor_key, fixed: false }));
app.post('/api/sensor-key', need('admin'), w(async (req, res) => res.json({ key: (await saveFarm(req.farm.id, { sensor_key: newKey() })).sensor_key })));

// --- Lecturas ---
app.post('/api/readings', w(async (req, res) => {
  const key = req.get('x-api-key');
  let farm = req.farm;
  if (key) {
    const r = (await q('select id from farms where sensor_key=?', [String(key).slice(0, 200)])).rows[0];
    if (!r) return res.status(401).json({ error: 'Clave de sensores incorrecta' });
    farm = await getFarm(r.id);
  } else if (ROLES[req.user.role] < ROLES.operador) return res.status(403).json({ error: 'Tu rol no permite registrar datos' });
  const arr = (Array.isArray(req.body) ? req.body : [req.body]).slice(0, 100);
  let n = 0;
  for (const x of arr) {
    const v = num(x && x.value);
    if (!x || !S[x.sensor] || v === null) continue;
    const t = x.ts ? new Date(x.ts).getTime() : NaN;
    await ingest(farm, x.sensor, v, Number.isFinite(t) && t < Date.now() + 6e4 ? t : null); n++;
  }
  if (!n) return res.status(400).json({ error: 'Lectura inválida. Sensores: ' + Object.keys(S).join(', ') });
  res.json({ saved: n });
}));

app.get('/api/state', w(async (req, res) => {
  const F = req.farm, since = Date.now() - 2 * DAY;
  const [l, h, a] = await Promise.all([
    q('select r.sensor, r.value, r.ts from readings r join (select sensor, max(ts) mt from readings where farm_id=? and ts>? group by sensor) x on r.sensor=x.sensor and r.ts=x.mt where r.farm_id=?', [F.id, since, F.id]),
    q('select sensor, value from (select sensor, value, ts, row_number() over (partition by sensor order by ts desc) rn from readings where farm_id=? and ts>?) t where rn<=24 order by sensor, ts', [F.id, since]),
    q('select id, level, sensor, message, created_at, confirmed_at, confirmed_by from alerts where farm_id=? order by created_at desc, id desc limit 60', [F.id])]);
  const cur = {}, hist = {};
  l.rows.forEach(x => { cur[x.sensor] = x; });
  h.rows.forEach(x => (hist[x.sensor] = hist[x.sensor] || []).push(x.value));
  const now = Date.now();
  const sensors = F.sensors.map(id => {
    const v = cur[id] ? cur[id].value : null, ts = cur[id] ? Number(cur[id].ts) : null;
    const stale = ts === null || now - ts > STALE;
    return { id, n: S[id].n, u: S[id].u, src: S[id].src, msg: S[id].msg, v, ts, stale, st: stale ? 'o' : state(id, v, F.T), thr: thr(id, F.T), h: hist[id] || [] };
  });
  res.json({ sensors, alerts: a.rows.map(x => Object.assign(x, { id: Number(x.id) })), settings: F.T, sim: F.sim, user: req.user, farm: pubFarm(F), now: Date.now() });
}));

// Alertas nuevas desde un id (lo usa la app Android en segundo plano)
app.get('/api/alerts/new', w(async (req, res) => {
  const after = +req.query.after || 0;
  const r = await q('select id, level, message, created_at from alerts where farm_id=? and id>? and confirmed_at is null order by id desc limit 10', [req.farm.id, after]);
  const last = (await q('select max(id) m from alerts where farm_id=?', [req.farm.id])).rows[0].m || 0;
  res.json({ alerts: r.rows.map(x => Object.assign(x, { id: Number(x.id) })), last: Number(last) });
}));

app.get('/api/daily', w(async (req, res) => {
  const id = String(req.query.sensor), d = Math.min(Math.max(+req.query.days || 14, 1), 90);
  if (!S[id]) return res.status(400).json({ error: 'sensor' });
  const x = await q('select cast((ts + ?) / 86400000 as integer) k, avg(value) avg, min(value) min, max(value) max, count(*) n from readings where farm_id=? and sensor=? and ts>? group by 1 order by 1',
    [tzOffset(), req.farm.id, id, Date.now() - d * DAY]);
  res.json(x.rows.map(r => ({ d: dayKey(r.k), avg: r.avg, min: r.min, max: r.max, n: Number(r.n) })));
}));
app.get('/api/alerts/daily', w(async (req, res) => {
  const d = Math.min(Math.max(+req.query.days || 14, 1), 90);
  const x = await q('select cast((created_at + ?) / 86400000 as integer) k, level, count(*) n from alerts where farm_id=? and created_at>? group by 1,2 order by 1', [tzOffset(), req.farm.id, Date.now() - d * DAY]);
  res.json(x.rows.map(r => ({ d: dayKey(r.k), level: r.level, n: Number(r.n) })));
}));
app.patch('/api/alerts/:id', need('operador'), w(async (req, res) => {
  await q('update alerts set confirmed_at=?, confirmed_by=? where id=? and farm_id=? and confirmed_at is null', [Date.now(), req.user.name, +req.params.id, req.farm.id]);
  res.json({ ok: true });
}));
app.post('/api/alerts/confirm-all', need('operador'), w(async (req, res) => {
  const r = await q('update alerts set confirmed_at=?, confirmed_by=? where farm_id=? and confirmed_at is null', [Date.now(), req.user.name, req.farm.id]);
  res.json({ ok: true, n: r.rowCount });
}));

app.put('/api/settings', need('admin'), w(async (req, res) => {
  const b = req.body || {};
  let T = Object.assign({}, DEF);
  if (!b.reset) { T = Object.assign({}, req.farm.T); Object.keys(DEF).forEach(k => { const v = num(b[k]); if (v !== null) T[k] = v; }); }
  res.json((await saveFarm(req.farm.id, { thresholds: JSON.stringify(T) })).T);
}));

// --- Pronóstico (según la localidad del invernadero) ---
app.get('/api/forecast', w(async (req, res) => {
  const F = req.farm;
  try { res.json(await getForecast(F.lat, F.lon, F.place, req.query.refresh === '1')); }
  catch (e) { console.error('pronóstico:', e.message); res.status(503).json({ error: 'No se pudo obtener el pronóstico. Revisa la conexión a internet del servidor.' }); }
}));
// Avisos cuando el pronóstico trae helada o viento fuerte para hoy o mañana (una vez por día y tipo, por invernadero)
async function forecastAlerts() {
  const ids = (await q('select id from farms order by id')).rows.map(r => Number(r.id));
  for (const id of ids) {
    const F = await getFarm(id);
    let f;
    try { f = await getForecast(F.lat, F.lon, F.place); } catch { continue; }
    if (f.stale) continue;
    const done = Object.assign({}, F.fc), today = localDate();
    for (const d of f.days.slice(0, 2)) {
      const when = d.label === 'Hoy' ? 'hoy' : 'mañana';
      const items = [];
      if (d.min <= 0) items.push(['helada', d.min <= -2 ? 'r' : 'y', `Helada pronosticada para ${when} en ${F.place} (mín. ${d.min} °C): prepara la calefacción y cierra temprano`]);
      if (d.gust >= 55 || d.wind >= 40) items.push(['viento', d.gust >= 70 ? 'r' : 'y', `Viento fuerte pronosticado para ${when} en ${F.place} (ráfagas de ${d.gust} km/h): asegura cubiertas`]);
      for (const [kind, level, msg] of items) {
        const key = d.date + ':' + kind;
        if (done[key]) continue;
        done[key] = today;
        await addAlert(F.id, level, 'pronostico', msg);
        if (level === 'y') pushTo({ farmId: F.id }, '⚠️ Pronóstico', msg, 'pronostico-' + kind).catch(console.error);
      }
    }
    for (const k of Object.keys(done)) if (k.slice(0, 10) < localDate(Date.now() - 3 * DAY)) delete done[k];
    await saveFarm(F.id, { fc_alerts: JSON.stringify(done) });
  }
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
app.post('/api/push/unsubscribe', w(async (req, res) => { await q('delete from push_subs where endpoint=? and user_id=?', [str(req.body && req.body.endpoint, 1000), req.user.id]); res.json({ ok: true }); }));
app.post('/api/push/test', w(async (req, res) => {
  const n = await pushTo({ userId: req.user.id }, '🔔 Patagón Sensor', 'Las notificaciones funcionan. Te avisaremos si hay una alerta roja.', 'prueba');
  res.json({ sent: n });
}));

// --- Cultivos y mediciones ---
app.get('/api/crops', w(async (req, res) => {
  const c = await q('select id,name,type,system,zone,planted_on planted from crops where farm_id=? and active=1 order by id', [req.farm.id]);
  const m = await q('select m.crop_id, m.height h, m.width w, m.ts from measurements m join crops c on c.id=m.crop_id where c.farm_id=? order by m.ts', [req.farm.id]);
  const off = tzOffset();
  res.json(c.rows.map(x => {
    x.id = Number(x.id);
    x.meas = m.rows.filter(y => Number(y.crop_id) === x.id).map(y => { const d = new Date(Number(y.ts) + off); return { h: y.h, w: y.w, d: String(d.getUTCDate()).padStart(2, '0') + '/' + String(d.getUTCMonth() + 1).padStart(2, '0') }; });
    return x;
  }));
}));
app.post('/api/crops', need('operador'), w(async (req, res) => {
  const b = req.body || {}, name = str(b.name, 60);
  if (!name) return res.status(400).json({ error: 'Escribe un nombre' });
  const planted = /^\d{4}-\d{2}-\d{2}$/.test(b.planted || '') ? b.planted : localDate();
  const x = await q('insert into crops(farm_id,name,type,system,zone,planted_on) values(?,?,?,?,?,?) returning id', [req.farm.id, name, str(b.type || 'otro', 30), str(b.system, 30), str(b.zone, 40), planted]);
  res.json({ id: Number(x.rows[0].id) });
}));
app.patch('/api/crops/:id', need('operador'), w(async (req, res) => { await q('update crops set active=0 where id=? and farm_id=?', [+req.params.id, req.farm.id]); res.json({ ok: true }); }));
app.post('/api/crops/:id/measurements', need('operador'), w(async (req, res) => {
  const h = num(req.body.height), wd = num(req.body.width), id = +req.params.id;
  if (h === null || wd === null || h < 0 || wd < 0) return res.status(400).json({ error: 'Medidas inválidas' });
  if (!(await q('select 1 from crops where id=? and farm_id=?', [id, req.farm.id])).rowCount) return res.status(404).json({ error: 'Cultivo no existe' });
  await q('insert into measurements(crop_id,height,width,ts,author) values(?,?,?,?,?)', [id, h, wd, Date.now(), req.user.name]); res.json({ ok: true });
}));
app.get('/api/yields', w(async (req, res) => res.json((await q('select season, kg from harvests where farm_id=? order by season', [req.farm.id])).rows)));
app.post('/api/yields', need('operador'), w(async (req, res) => {
  const s = str(req.body.season, 12), k = num(req.body.kg);
  if (!s || k === null) return res.status(400).json({ error: 'Escribe temporada y kg/m²' });
  await q('insert into harvests(farm_id,season,kg) values(?,?,?) on conflict(farm_id,season) do update set kg=excluded.kg', [req.farm.id, s, k]); res.json({ ok: true });
}));

app.get('/api/export.csv', w(async (req, res) => {
  const d = Math.min(Math.max(+req.query.days || 7, 1), 365);
  const x = await q('select ts, sensor, value from readings where farm_id=? and ts>? order by ts limit 300000', [req.farm.id, Date.now() - d * DAY]);
  const off = tzOffset();
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="patagon-lecturas.csv"' });
  res.send('\ufefffecha_local,sensor,variable,valor,unidad\n' + x.rows.map(y =>
    `${new Date(Number(y.ts) + off).toISOString().slice(0, 19).replace('T', ' ')},${y.sensor},${S[y.sensor] ? S[y.sensor].n : ''},${y.value},${S[y.sensor] ? S[y.sensor].u : ''}`).join('\n'));
}));

// ---------- Simulador (demostración; cada invernadero lo apaga en Ajustes al conectar sensores reales) ----------
app.put('/api/sim', need('admin'), w(async (req, res) => {
  const s = Object.assign({}, req.farm.sim);
  if (typeof req.body.on === 'boolean') { s.on = req.body.on; if (!s.on) s.frost = false; }
  if (typeof req.body.frost === 'boolean') { if (!s.on) return res.status(400).json({ error: 'El simulador está apagado' }); s.frost = req.body.frost; }
  const F = await saveFarm(req.farm.id, { sim: JSON.stringify(s) });
  if (s.on && !Number((await q('select count(*) n from readings where farm_id=?', [F.id])).rows[0].n)) await seed(F.id);
  res.json(F.sim);
}));
const cur = new Map();
async function simTick() {
  const ids = (await q('select id from farms order by id')).rows.map(r => Number(r.id));
  for (const fid of ids) {
    const F = await getFarm(fid);
    if (!F.sim.on) continue;
    const c = cur.get(fid) || {}; cur.set(fid, c);
    for (const id of F.sensors) {
      const s = S[id];
      if (c[id] == null) c[id] = s.b;
      let tg = s.b;
      if (F.sim.frost && id === 'temp') tg = -4.5;
      if (F.sim.frost && id === 'vie') tg = 48;
      let v = c[id] + (tg - c[id]) * 0.15 + (Math.random() - 0.5) * (Math.abs(s.b) * 0.02 + 0.15);
      if (v < 0 && id !== 'temp') v = 0;
      if (s.u === '%' && v > 100) v = 100;
      c[id] = v;
      await ingest(F, id, Math.round(v * 100) / 100);
    }
  }
}
// Historial de 7 días para que un invernadero nuevo en modo demostración no se vea vacío
async function seed(farmId) {
  const rows = [], now = Date.now();
  for (let i = 7 * 24; i >= 1; i--) for (const id in S) {
    const b = S[id].b;
    rows.push([farmId, id, +(b + Math.sin(i / 3.8) * Math.abs(b) * 0.12 + (Math.random() - 0.5) * Math.abs(b) * 0.06).toFixed(2), now - i * 36e5]);
  }
  await db.insertMany('readings', ['farm_id', 'sensor', 'value', 'ts'], rows);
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
    const loc = LOCATIONS[0];
    const fid = await createFarm(process.env.ADMIN_FARM || 'Mi invernadero', loc);
    await addUser(fid, process.env.ADMIN_USER.toLowerCase(), process.env.ADMIN_USER, process.env.ADMIN_PASSWORD, 'admin');
    console.log('Administrador creado: ' + process.env.ADMIN_USER);
  }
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
      console.log(`Patagón Sensor listo en http://localhost:${port} (base de datos: ${db.dialect}, registro ${ALLOW_SIGNUP ? 'abierto' : 'cerrado'})`);
      r(srv);
    });
  });
}

if (require.main === module) start().catch(e => { console.error(e); process.exit(1); });
module.exports = { app, start, state, forecastAlerts };

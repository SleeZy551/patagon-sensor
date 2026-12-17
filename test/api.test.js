// Pruebas de la API con SQLite temporal y un Open-Meteo simulado.  Ejecutar: npm test
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-'));
const meteo = http.createServer((req, res) => {
  const days = ['2026-12-17', '2026-12-18', '2026-12-19'];
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({
    current: { time: '2026-12-17T16:00', temperature_2m: 9.1, relative_humidity_2m: 70, wind_speed_10m: 31, weather_code: 3 },
    daily: {
      time: days, weather_code: [3, 71, 0], temperature_2m_max: [10, 3, 14], temperature_2m_min: [2, -3, 4],
      precipitation_sum: [0, 4, 0], precipitation_probability_max: [10, 80, 0], wind_speed_10m_max: [30, 45, 20], wind_gusts_10m_max: [50, 72, 30]
    }
  }));
});

let base, srv, admin, oper;
const api = async (p, o = {}) => {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, o.token ? { Authorization: 'Bearer ' + o.token } : {}, o.headers || {});
  const r = await fetch(base + '/api/' + p, { method: o.method || 'GET', headers, body: o.body ? JSON.stringify(o.body) : undefined });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
};

test.before(async () => {
  await new Promise(r => meteo.listen(0, r));
  Object.assign(process.env, {
    DB_PATH: path.join(dir, 't.db'), PORT: '0', SIMULATE: 'true', SIM_EVERY: '3600', FORECAST_ALERTS: 'false',
    FORECAST_URL: 'http://127.0.0.1:' + meteo.address().port + '/v1/forecast'
  });
  srv = await require('../server').start();
  base = 'http://127.0.0.1:' + srv.address().port;
});
test.after(() => { srv.close(); meteo.close(); });

test('configuración inicial y login', async () => {
  assert.deepStrictEqual((await api('auth/status')).body.setup, true);
  assert.strictEqual((await api('state')).status, 401);
  assert.strictEqual((await api('auth/setup', { method: 'POST', body: { username: 'Ab', password: '123456' } })).status, 400);
  const s = await api('auth/setup', { method: 'POST', body: { username: 'Admin', name: 'Ana', password: 'secreta1' } });
  assert.strictEqual(s.status, 200);
  assert.strictEqual(s.body.user.role, 'admin');
  admin = s.body.token;
  assert.strictEqual((await api('auth/setup', { method: 'POST', body: { username: 'otro', password: 'secreta1' } })).status, 409);
  assert.strictEqual((await api('auth/login', { method: 'POST', body: { username: 'admin', password: 'mala' } })).status, 401);
  const l = await api('auth/login', { method: 'POST', body: { username: 'ADMIN', password: 'secreta1' } });
  assert.strictEqual(l.status, 200);
  assert.strictEqual((await api('me', { token: l.body.token })).body.name, 'Ana');
  assert.strictEqual((await api('auth/logout', { method: 'POST', token: l.body.token })).status, 200);
  assert.strictEqual((await api('me', { token: l.body.token })).status, 401);
});

test('estado con datos de demostración', async () => {
  const s = await api('state', { token: admin });
  assert.strictEqual(s.status, 200);
  assert.strictEqual(s.body.sensors.length, 7);
  const t = s.body.sensors.find(x => x.id === 'temp');
  assert.ok(t.v !== null && t.h.length === 24);
  assert.ok(s.body.alerts.length >= 5);
  assert.strictEqual(s.body.sim.on, true);
});

test('roles: operador y lector', async () => {
  assert.strictEqual((await api('users', { method: 'POST', token: admin, body: { username: 'pedro', name: 'Pedro', role: 'operador', password: 'pedro123' } })).status, 200);
  assert.strictEqual((await api('users', { method: 'POST', token: admin, body: { username: 'luz', role: 'lector', password: 'luz12345' } })).status, 200);
  assert.strictEqual((await api('users', { method: 'POST', token: admin, body: { username: 'pedro', password: 'pedro123' } })).status, 409);
  oper = (await api('auth/login', { method: 'POST', body: { username: 'pedro', password: 'pedro123' } })).body.token;
  const lec = (await api('auth/login', { method: 'POST', body: { username: 'luz', password: 'luz12345' } })).body.token;
  assert.strictEqual((await api('readings', { method: 'POST', token: lec, body: { sensor: 'hum', value: 40 } })).status, 403);
  assert.strictEqual((await api('readings', { method: 'POST', token: oper, body: { sensor: 'hum', value: 40 } })).status, 200);
  assert.strictEqual((await api('settings', { method: 'PUT', token: oper, body: { temp: 1 } })).status, 403);
  assert.strictEqual((await api('users', { token: oper })).status, 403);
  const users = (await api('users', { token: admin })).body;
  assert.strictEqual(users.length, 3);
  const ana = users.find(u => u.username === 'admin');
  assert.strictEqual((await api('users/' + ana.id, { method: 'PATCH', token: admin, body: { role: 'lector' } })).status, 400, 'debe quedar un admin');
  assert.strictEqual((await api('users/' + ana.id, { method: 'DELETE', token: admin })).status, 400, 'no borrarse a sí mismo');
  const luz = users.find(u => u.username === 'luz');
  assert.strictEqual((await api('users/' + luz.id, { method: 'DELETE', token: admin })).status, 200);
  assert.strictEqual((await api('state', { token: lec })).status, 401, 'la sesión del usuario borrado se cierra');
});

test('clave de sensores y alertas automáticas', async () => {
  const k = (await api('sensor-key', { token: admin })).body.key;
  assert.match(k, /^ps_/);
  assert.strictEqual((await api('readings', { method: 'POST', headers: { 'X-Api-Key': 'mala' }, body: { sensor: 'temp', value: 3 } })).status, 401);
  const before = (await api('alerts/new?after=0', { token: oper })).body.last;
  const r = await api('readings', { method: 'POST', headers: { 'X-Api-Key': k }, body: [{ sensor: 'temp', value: -2.5 }, { sensor: 'niv', value: 72 }, { sensor: 'xx', value: 1 }] });
  assert.deepStrictEqual(r.body, { saved: 2 });
  const n = await api('alerts/new?after=' + before, { token: oper });
  assert.strictEqual(n.body.alerts.length, 1);
  assert.strictEqual(n.body.alerts[0].level, 'r');
  // no duplica la misma alerta en la misma hora
  await api('readings', { method: 'POST', headers: { 'X-Api-Key': k }, body: { sensor: 'temp', value: -3 } });
  assert.strictEqual((await api('alerts/new?after=' + before, { token: oper })).body.alerts.length, 1);
  assert.strictEqual((await api('alerts/' + n.body.alerts[0].id, { method: 'PATCH', token: oper })).status, 200);
  const st = (await api('state', { token: oper })).body;
  const a = st.alerts.find(x => x.id === n.body.alerts[0].id);
  assert.ok(a.confirmed_at && a.confirmed_by === 'Pedro');
  assert.strictEqual(st.sensors.find(x => x.id === 'temp').st, 'r');
  // regenerar invalida la clave anterior
  const k2 = (await api('sensor-key', { method: 'POST', token: admin })).body.key;
  assert.notStrictEqual(k, k2);
  assert.strictEqual((await api('readings', { method: 'POST', headers: { 'X-Api-Key': k }, body: { sensor: 'temp', value: 3 } })).status, 401);
});

test('umbrales, historial diario y CSV', async () => {
  const t = await api('settings', { method: 'PUT', token: admin, body: { temp: 1.5, hum: 'x' } });
  assert.strictEqual(t.body.temp, 1.5);
  assert.strictEqual(t.body.hum, 30);
  assert.strictEqual((await api('settings', { method: 'PUT', token: admin, body: { reset: true } })).body.temp, 0);
  const d = (await api('daily?sensor=temp&days=14', { token: oper })).body;
  assert.ok(d.length >= 7 && /^\d{4}-\d{2}-\d{2}$/.test(d[0].d) && d[0].n > 0 && d[0].min <= d[0].avg);
  assert.ok(Array.isArray((await api('alerts/daily?days=14', { token: oper })).body));
  const csv = await api('export.csv?days=7', { token: oper });
  assert.match(csv.body, /^\ufeff?fecha_local,sensor/);
  assert.ok(csv.body.split('\n').length > 1000);
});

test('cultivos, medidas y rendimiento', async () => {
  const c = await api('crops', { method: 'POST', token: oper, body: { name: 'Lechuga 2', type: 'lechuga', system: 'DWC', zone: 'Invernadero Sur' } });
  assert.ok(c.body.id);
  assert.strictEqual((await api('crops/' + c.body.id + '/measurements', { method: 'POST', token: oper, body: { height: 8.5, width: 10 } })).status, 200);
  assert.strictEqual((await api('crops/999/measurements', { method: 'POST', token: oper, body: { height: 1, width: 1 } })).status, 404);
  const list = (await api('crops', { token: oper })).body;
  assert.strictEqual(list.length, 2);
  assert.strictEqual(list[1].meas[0].h, 8.5);
  await api('crops/' + c.body.id, { method: 'PATCH', token: oper });
  assert.strictEqual((await api('crops', { token: oper })).body.length, 1);
  await api('yields', { method: 'POST', token: oper, body: { season: '2026-27', kg: 2.1 } });
  assert.strictEqual((await api('yields', { token: oper })).body.pop().kg, 2.1);
});

test('pronóstico real con recomendaciones', async () => {
  const f = await api('forecast', { token: oper });
  assert.strictEqual(f.status, 200);
  assert.strictEqual(f.body.days.length, 3);
  assert.strictEqual(f.body.days[0].label, 'Hoy');
  assert.strictEqual(f.body.days[1].level, 'r');
  assert.ok(f.body.days[1].tips.some(x => /Helada/.test(x)));
  assert.ok(f.body.days[1].snow);
  assert.strictEqual(f.body.current.temp, 9.1);
  const before = (await api('alerts/new?after=0', { token: oper })).body.last;
  await require('../server').forecastAlerts();
  await require('../server').forecastAlerts(); // no repite
  const n = (await api('alerts/new?after=' + before, { token: oper })).body.alerts;
  assert.strictEqual(n.length, 2, JSON.stringify(n));
  assert.ok(n.some(a => /Helada pronosticada para mañana/.test(a.message)));
});

test('simulador y contraseña', async () => {
  assert.strictEqual((await api('sim', { method: 'PUT', token: oper, body: { frost: true } })).status, 403);
  assert.strictEqual((await api('sim', { method: 'PUT', token: admin, body: { frost: true } })).body.frost, true);
  assert.deepStrictEqual((await api('sim', { method: 'PUT', token: admin, body: { on: false } })).body, { on: false, frost: false });
  assert.strictEqual((await api('me/password', { method: 'PUT', token: oper, body: { current: 'mala', password: 'nueva123' } })).status, 400);
  assert.strictEqual((await api('me/password', { method: 'PUT', token: oper, body: { current: 'pedro123', password: 'nueva123' } })).status, 200);
  assert.strictEqual((await api('auth/login', { method: 'POST', body: { username: 'pedro', password: 'nueva123' } })).status, 200);
});

test('push: clave pública y suscripción', async () => {
  const k = (await api('push/key', { token: oper })).body.key;
  assert.ok(k && k.length > 40);
  assert.strictEqual((await api('push/subscribe', { method: 'POST', token: oper, body: { subscription: { endpoint: 'http://x' } } })).status, 400);
  assert.strictEqual((await api('push/subscribe', { method: 'POST', token: oper, body: { subscription: { endpoint: 'https://push.example/abc', keys: { p256dh: 'x', auth: 'y' } } } })).status, 200);
});

test('CORS para la app Android', async () => {
  const r = await fetch(base + '/api/state', { method: 'OPTIONS', headers: { Origin: 'https://localhost', 'Access-Control-Request-Method': 'GET' } });
  assert.strictEqual(r.status, 204);
  assert.strictEqual(r.headers.get('access-control-allow-origin'), '*');
  assert.match(r.headers.get('access-control-allow-headers'), /Authorization/);
});

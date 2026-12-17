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
    DB_PATH: path.join(dir, 't.db'), PORT: '0', STALE_MINUTES: '30', SIMULATE: 'true', SIM_EVERY: '3600', FORECAST_ALERTS: 'false',
    FORECAST_URL: 'http://127.0.0.1:' + meteo.address().port + '/v1/forecast'
  });
  srv = await require('../server').start();
  base = 'http://127.0.0.1:' + srv.address().port;
});
test.after(() => { srv.close(); meteo.close(); });

test('configuración inicial y login', async () => {
  const st = (await api('auth/status')).body;
  assert.strictEqual(st.setup, true);
  assert.ok(st.signup && st.locations.includes('Puerto Natales'));
  assert.strictEqual((await api('state')).status, 401);
  assert.strictEqual((await api('auth/register', { method: 'POST', body: { username: 'Ab', password: '123456', place: 'Punta Arenas' } })).status, 400);
  assert.strictEqual((await api('auth/register', { method: 'POST', body: { username: 'admin', password: '123456', place: 'Marte' } })).status, 400);
  const s = await api('auth/register', { method: 'POST', body: { username: 'Admin', name: 'Ana', password: 'secreta1', farm: 'Invernadero Ana', place: 'Punta Arenas' } });
  assert.strictEqual(s.status, 200);
  assert.strictEqual(s.body.user.role, 'admin');
  assert.strictEqual(s.body.farm.name, 'Invernadero Ana');
  admin = s.body.token;
  assert.strictEqual((await api('auth/register', { method: 'POST', body: { username: 'admin', password: 'secreta1', place: 'Porvenir' } })).status, 409, 'usuario ocupado');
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
  assert.ok(Array.isArray(s.body.alerts));
  assert.strictEqual(s.body.farm.name, 'Invernadero Ana');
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
  const c0 = await api('crops', { method: 'POST', token: oper, body: { name: 'Frutilla', type: 'frutilla' } });
  const c = await api('crops', { method: 'POST', token: oper, body: { name: 'Lechuga 2', type: 'lechuga', system: 'DWC', zone: 'Invernadero Sur' } });
  assert.ok(c0.body.id && c.body.id);
  assert.strictEqual((await api('crops/' + c.body.id + '/measurements', { method: 'POST', token: oper, body: { height: 8.5, width: 10 } })).status, 200);
  assert.strictEqual((await api('crops/999/measurements', { method: 'POST', token: oper, body: { height: 1, width: 1 } })).status, 404);
  const list = (await api('crops', { token: oper })).body;
  assert.strictEqual(list.length, 2);
  assert.strictEqual(list[1].meas[0].h, 8.5);
  await api('crops/' + c.body.id, { method: 'PATCH', token: oper });
  assert.strictEqual((await api('crops', { token: oper })).body.length, 1);
  await api('yields', { method: 'POST', token: oper, body: { season: '2025-26', kg: 1.9 } });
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
  assert.strictEqual(f.body.place, 'Punta Arenas');
  const before = (await api('alerts/new?after=0', { token: oper })).body.last;
  await require('../server').forecastAlerts();
  await require('../server').forecastAlerts(); // no repite
  const n = (await api('alerts/new?after=' + before, { token: oper })).body.alerts;
  assert.strictEqual(n.length, 2, JSON.stringify(n));
  assert.ok(n.some(a => /Helada pronosticada para mañana en Punta Arenas/.test(a.message)));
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

test('invernaderos separados: otra cuenta no ve ni toca datos ajenos', async () => {
  const r = await api('auth/register', { method: 'POST', body: { username: 'jose', name: 'José', password: 'jose1234', farm: 'Huerta José', place: 'Puerto Natales' } });
  assert.strictEqual(r.status, 200);
  const jose = r.body.token;
  const sJ = (await api('state', { token: jose })).body, sA = (await api('state', { token: admin })).body;
  assert.strictEqual(sJ.farm.name, 'Huerta José');
  assert.strictEqual(sJ.farm.place, 'Puerto Natales');
  assert.strictEqual(sJ.alerts.length, 0, 'José no ve alertas de Ana');
  assert.ok(sJ.sensors.find(x => x.id === 'temp').h.length === 24, 'tiene su propio historial de demostración');
  assert.strictEqual((await api('crops', { token: jose })).body.length, 0);
  assert.strictEqual((await api('yields', { token: jose })).body.length, 0);
  assert.strictEqual((await api('users', { token: jose })).body.length, 1, 'solo ve sus usuarios');
  // no puede confirmar alertas, tocar cultivos ni usuarios de Ana
  const aid = sA.alerts.find(a => !a.confirmed_at);
  if (aid) { await api('alerts/' + aid.id, { method: 'PATCH', token: jose }); assert.ok(!(await api('state', { token: admin })).body.alerts.find(a => a.id === aid.id).confirmed_at); }
  const anaCrop = (await api('crops', { token: admin })).body[0];
  assert.strictEqual((await api('crops/' + anaCrop.id + '/measurements', { method: 'POST', token: jose, body: { height: 1, width: 1 } })).status, 404);
  await api('crops/' + anaCrop.id, { method: 'PATCH', token: jose });
  assert.ok((await api('crops', { token: admin })).body.some(c => c.id === anaCrop.id), 'no puede archivar cultivo ajeno');
  const anaUser = (await api('users', { token: admin })).body[0];
  assert.strictEqual((await api('users/' + anaUser.id, { method: 'DELETE', token: jose })).status, 404);
  assert.strictEqual((await api('users/' + anaUser.id, { method: 'PATCH', token: jose, body: { password: 'hackeo123' } })).status, 404);
  // cada invernadero tiene su clave: los sensores de José escriben solo en José
  const kJ = (await api('sensor-key', { token: jose })).body.key, kA = (await api('sensor-key', { token: admin })).body.key;
  assert.notStrictEqual(kJ, kA);
  await api('readings', { method: 'POST', headers: { 'X-Api-Key': kJ }, body: { sensor: 'niv', value: 3 } });
  assert.strictEqual((await api('state', { token: jose })).body.sensors.find(x => x.id === 'niv').v, 3);
  assert.notStrictEqual((await api('state', { token: admin })).body.sensors.find(x => x.id === 'niv').v, 3);
  assert.strictEqual((await api('alerts/new?after=0', { token: jose })).body.alerts.length, 1);
  // datos viejos: el historial de demostración tiene 1 h y el límite de la prueba es 30 min
  const st2 = (await api('state', { token: jose })).body;
  assert.strictEqual(st2.sensors.find(x => x.id === 'temp').stale, true);
  assert.strictEqual(st2.sensors.find(x => x.id === 'temp').st, 'o');
  assert.strictEqual(st2.sensors.find(x => x.id === 'niv').stale, false);
  // sensores instalados
  assert.strictEqual((await api('farm', { method: 'PUT', token: jose, body: { sensors: [] } })).status, 400);
  const fs2 = await api('farm', { method: 'PUT', token: jose, body: { sensors: ['niv', 'temp', 'xx'] } });
  assert.deepStrictEqual(fs2.body.sensors, ['temp', 'niv']);
  assert.deepStrictEqual((await api('state', { token: jose })).body.sensors.map(x => x.id), ['temp', 'niv']);
  assert.strictEqual((await api('state', { token: admin })).body.sensors.length, 7, 'Ana sigue con todos');
  // umbrales y simulador independientes
  await api('settings', { method: 'PUT', token: jose, body: { temp: 5 } });
  assert.strictEqual((await api('state', { token: admin })).body.settings.temp, 0);
  await api('sim', { method: 'PUT', token: jose, body: { on: false } });
  assert.strictEqual((await api('state', { token: admin })).body.sim.on, false, 'Ana lo apagó antes, sigue igual');
  // CSV solo con lecturas propias
  const csv = (await api('export.csv?days=7', { token: jose })).body;
  assert.ok(csv.split('\n').length < 7 * 24 * 7 + 10);
  // cambiar nombre y localidad del invernadero
  const f = await api('farm', { method: 'PUT', token: jose, body: { name: 'Huerta Natales', place: 'Porvenir' } });
  assert.strictEqual(f.body.place, 'Porvenir');
  assert.strictEqual((await api('forecast', { token: jose })).body.place, 'Porvenir');
  assert.strictEqual((await api('farm', { method: 'PUT', token: jose, body: { place: 'Otra', lat: 999, lon: 0 } })).status, 400);
  assert.strictEqual((await api('farm', { method: 'PUT', token: oper, body: { name: 'x' } })).status, 403);
});

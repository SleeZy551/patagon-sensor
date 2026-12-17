// Migración desde la versión 4 (un solo invernadero, sin farm_id)
const test = require('node:test');
const assert = require('node:assert');
const os = require('os'), fs = require('fs'), path = require('path');

test('datos de la versión anterior pasan al primer invernadero', async () => {
  const pgUrl = process.env.DATABASE_URL;
  if (!pgUrl) process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'psm-')), 'v4.db');
  const db = require('../db');
  const q = db.query, ID = db.dialect === 'pg' ? 'bigserial primary key' : 'integer primary key autoincrement';
  if (pgUrl) for (const t of ['push_subs', 'sessions', 'measurements', 'harvests', 'yields', 'readings', 'alerts', 'crops', 'users', 'settings', 'farms']) await q(`drop table if exists ${t} cascade`);
  // esquema v4
  for (const s of [
    `create table readings(id ${ID}, sensor text not null, value double precision not null, ts bigint not null)`,
    `create table alerts(id ${ID}, level text not null, sensor text, message text not null, created_at bigint not null, confirmed_at bigint, confirmed_by text)`,
    `create table crops(id ${ID}, name text not null, type text not null, system text, zone text, planted_on text not null, active integer not null default 1)`,
    `create table measurements(id ${ID}, crop_id bigint not null references crops(id) on delete cascade, height double precision not null, width double precision not null, ts bigint not null, author text)`,
    'create table yields(season text primary key, kg double precision not null)',
    'create table settings(key text primary key, value text not null)',
    `create table users(id ${ID}, username text not null unique, name text not null, pass text not null, role text not null, created_at bigint not null)`,
    `create table sessions(token text primary key, user_id bigint not null references users(id) on delete cascade, created_at bigint not null, seen_at bigint not null, agent text)`,
    `create table push_subs(endpoint text primary key, user_id bigint not null references users(id) on delete cascade, sub text not null, created_at bigint not null)`,
    'create index readings_sensor_ts on readings(sensor, ts)'
  ]) await q(s);
  await q("insert into users(username,name,pass,role,created_at) values('ana','Ana','x','admin',1)");
  await q("insert into readings(sensor,value,ts) values('temp',3.5,?)", [Date.now()]);
  await q("insert into alerts(level,sensor,message,created_at) values('r','temp','helada',?)", [Date.now()]);
  await q("insert into crops(name,type,planted_on) values('Frutilla','frutilla','2026-11-01')");
  await q("insert into yields values('2025-26',1.9)");
  await q("insert into settings values('sensor_key','\"ps_vieja\"'),('thresholds','{\"temp\":1.5}'),('vapid','{}')");
  await db.init();
  const f = (await q('select * from farms')).rows;
  assert.strictEqual(f.length, 1);
  assert.strictEqual(f[0].sensor_key, 'ps_vieja');
  assert.strictEqual(JSON.parse(f[0].thresholds).temp, 1.5);
  for (const t of ['users', 'readings', 'alerts', 'crops']) assert.strictEqual(Number((await q(`select farm_id from ${t}`)).rows[0].farm_id), Number(f[0].id), t);
  assert.strictEqual((await q('select kg from harvests')).rows[0].kg, 1.9);
  assert.strictEqual((await q("select count(*) n from settings where key in ('sensor_key','thresholds')")).rows[0].n * 1, 0);
  assert.strictEqual((await q("select count(*) n from settings where key='vapid'")).rows[0].n * 1, 1);
  await db.init(); // segunda vez no hace nada
  assert.strictEqual((await q('select count(*) n from farms')).rows[0].n * 1, 1);
  const r = await q("insert into users(farm_id,username,name,pass,role,created_at) values(?, 'nuevo','N','x','lector',1) returning id", [f[0].id]);
  assert.ok(r.rows[0].id > 1, 'la secuencia de ids sigue funcionando');
  await db.close();
});

// Base de datos: SQLite (por defecto, sin configurar nada) o PostgreSQL (si existe DATABASE_URL).
// Las consultas se escriben con "?" y fechas como milisegundos (epoch), así sirven en ambas.
const fs = require('fs');
const path = require('path');

const PG_URL = process.env.DATABASE_URL;
let dialect, run, close;

if (PG_URL) {
  const { Pool, types } = require('pg');
  types.setTypeParser(20, v => parseInt(v, 10)); // bigint -> number
  types.setTypeParser(1700, v => parseFloat(v)); // numeric -> number
  const local = /localhost|127\.0\.0\.1/.test(PG_URL);
  const pool = new Pool({ connectionString: PG_URL, ssl: local ? false : { rejectUnauthorized: false } });
  dialect = 'pg';
  const toPg = sql => { let i = 0; return sql.replace(/\?/g, () => '$' + ++i); };
  run = async (sql, params = []) => {
    const r = await pool.query(toPg(sql), params);
    return { rows: r.rows, rowCount: r.rowCount };
  };
  close = () => pool.end();
} else {
  const { DatabaseSync } = require('node:sqlite');
  const file = process.env.DB_PATH || path.join(__dirname, 'data', 'patagon.db');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('pragma journal_mode = wal; pragma foreign_keys = on; pragma busy_timeout = 5000;');
  dialect = 'sqlite';
  const cache = new Map();
  const prep = sql => { let s = cache.get(sql); if (!s) { s = db.prepare(sql); cache.set(sql, s); } return s; };
  const clean = v => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v);
  run = async (sql, params = []) => {
    const st = prep(sql), p = params.map(clean);
    if (/^\s*(select|with)\b/i.test(sql) || /\breturning\b/i.test(sql)) {
      const rows = st.all(...p);
      return { rows, rowCount: rows.length };
    }
    const r = st.run(...p);
    return { rows: [], rowCount: Number(r.changes) };
  };
  close = () => db.close();
  module.exports.file = file;
}

const ID = () => (dialect === 'pg' ? 'bigserial primary key' : 'integer primary key autoincrement');

async function tableExists(t) {
  const r = dialect === 'pg'
    ? await run("select 1 from information_schema.tables where table_schema=current_schema() and table_name=?", [t])
    : await run("select 1 from sqlite_master where type='table' and name=?", [t]);
  return r.rowCount > 0;
}
async function hasColumn(t, c) {
  const r = dialect === 'pg'
    ? await run('select 1 from information_schema.columns where table_schema=current_schema() and table_name=? and column_name=?', [t, c])
    : await run('select 1 from pragma_table_info(?) where name=?', [t, c]);
  return r.rowCount > 0;
}

// Cada invernadero (farm) tiene sus propios datos. FARM_TABLES llevan farm_id.
const FARM_TABLES = ['readings', 'alerts', 'crops', 'users'];

async function init() {
  // Versión 4 (un solo invernadero): si existe sin farm_id, se migra a un primer invernadero.
  const legacy = (await tableExists('users')) && !(await hasColumn('users', 'farm_id'));
  const stmts = [
    `create table if not exists farms(id ${ID()}, name text not null, place text not null, lat double precision not null,
      lon double precision not null, sensor_key text not null unique, thresholds text, sim text, fc_alerts text, sensors text, created_at bigint not null)`,
    `create table if not exists readings(id ${ID()}, farm_id bigint not null, sensor text not null, value double precision not null, ts bigint not null)`,
    `create table if not exists alerts(id ${ID()}, farm_id bigint not null, level text not null, sensor text, message text not null,
      created_at bigint not null, confirmed_at bigint, confirmed_by text)`,
    `create table if not exists crops(id ${ID()}, farm_id bigint not null, name text not null, type text not null, system text, zone text,
      planted_on text not null, active integer not null default 1)`,
    `create table if not exists measurements(id ${ID()}, crop_id bigint not null references crops(id) on delete cascade,
      height double precision not null, width double precision not null, ts bigint not null, author text)`,
    `create table if not exists harvests(farm_id bigint not null, season text not null, kg double precision not null, primary key(farm_id, season))`,
    'create table if not exists settings(key text primary key, value text not null)',
    `create table if not exists users(id ${ID()}, farm_id bigint not null, username text not null unique, name text not null,
      pass text not null, role text not null, created_at bigint not null)`,
    `create table if not exists sessions(token text primary key, user_id bigint not null references users(id) on delete cascade,
      created_at bigint not null, seen_at bigint not null, agent text)`,
    `create table if not exists push_subs(endpoint text primary key, user_id bigint not null references users(id) on delete cascade,
      sub text not null, created_at bigint not null)`
  ];
  for (const s of stmts) await run(s);
  if (legacy) await migrateV4();
  if (!(await hasColumn('farms', 'sensors'))) await run('alter table farms add column sensors text');
  for (const s of [
    'create index if not exists readings_farm_sensor_ts on readings(farm_id, sensor, ts)',
    'create index if not exists readings_ts on readings(ts)',
    'create index if not exists alerts_farm_created on alerts(farm_id, created_at)',
    'create index if not exists crops_farm on crops(farm_id)',
    'create index if not exists users_farm on users(farm_id)'
  ]) await run(s);
}

async function migrateV4() {
  const crypto = require('crypto');
  const get = async k => { const r = await run('select value from settings where key=?', [k]); return r.rows[0] ? r.rows[0].value : null; };
  const key = process.env.SENSOR_KEY || JSON.parse((await get('sensor_key')) || 'null') || 'ps_' + crypto.randomBytes(18).toString('base64url');
  const r = await run('insert into farms(name,place,lat,lon,sensor_key,thresholds,sim,created_at) values(?,?,?,?,?,?,?,?) returning id',
    ['Invernadero Norte', 'Punta Arenas', -53.1638, -70.9171, key, await get('thresholds'), await get('sim'), Date.now()]);
  const id = Number(r.rows[0].id);
  for (const t of FARM_TABLES) if (!(await hasColumn(t, 'farm_id'))) await run(`alter table ${t} add column farm_id bigint not null default ${id}`);
  if (await tableExists('yields')) {
    await run('insert into harvests(farm_id,season,kg) select ?, season, kg from yields', [id]);
    await run('drop table yields');
  }
  for (const k of ['thresholds', 'sim', 'sensor_key', 'fc_alerts']) await run('delete from settings where key=?', [k]);
  for (const ix of ['readings_sensor_ts', 'alerts_created']) await run('drop index if exists ' + ix);
  console.log('Datos de la versión anterior movidos al invernadero "Invernadero Norte" (id ' + id + ')');
}

// Inserta muchas filas en bloques (sirve en SQLite y Postgres)
async function insertMany(table, cols, rows, chunk = 400) {
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const ph = part.map(() => '(' + cols.map(() => '?').join(',') + ')').join(',');
    await run(`insert into ${table}(${cols.join(',')}) values ${ph}`, part.flat());
  }
}

// Ajustes guardados como JSON en la tabla settings
async function getSetting(key, def) {
  const r = await run('select value from settings where key=?', [key]);
  if (!r.rows.length) return def;
  try { return JSON.parse(r.rows[0].value); } catch { return def; }
}
async function setSetting(key, value) {
  await run('insert into settings(key,value) values(?,?) on conflict(key) do update set value=excluded.value', [key, JSON.stringify(value)]);
}
async function delSetting(key) { await run('delete from settings where key=?', [key]); }

module.exports = Object.assign(module.exports, {
  get dialect() { return dialect; }, query: run, init, insertMany, getSetting, setSetting, delSetting, close
});

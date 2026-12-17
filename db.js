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

async function init() {
  const stmts = [
    `create table if not exists readings(id ${ID()}, sensor text not null, value double precision not null, ts bigint not null)`,
    'create index if not exists readings_sensor_ts on readings(sensor, ts)',
    'create index if not exists readings_ts on readings(ts)',
    `create table if not exists alerts(id ${ID()}, level text not null, sensor text, message text not null,
      created_at bigint not null, confirmed_at bigint, confirmed_by text)`,
    'create index if not exists alerts_created on alerts(created_at)',
    `create table if not exists crops(id ${ID()}, name text not null, type text not null, system text, zone text,
      planted_on text not null, active integer not null default 1)`,
    `create table if not exists measurements(id ${ID()}, crop_id bigint not null references crops(id) on delete cascade,
      height double precision not null, width double precision not null, ts bigint not null, author text)`,
    'create table if not exists yields(season text primary key, kg double precision not null)',
    'create table if not exists settings(key text primary key, value text not null)',
    `create table if not exists users(id ${ID()}, username text not null unique, name text not null,
      pass text not null, role text not null, created_at bigint not null)`,
    `create table if not exists sessions(token text primary key, user_id bigint not null references users(id) on delete cascade,
      created_at bigint not null, seen_at bigint not null, agent text)`,
    `create table if not exists push_subs(endpoint text primary key, user_id bigint not null references users(id) on delete cascade,
      sub text not null, created_at bigint not null)`
  ];
  for (const s of stmts) await run(s);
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

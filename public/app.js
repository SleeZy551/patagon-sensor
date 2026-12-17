/* Patagón Sensor — panel web y app Android (mismo código). */
var $ = function (i) { return document.getElementById(i); };
var CAP = window.Capacitor || null;
var NATIVE = !!(window.androidBridge || (CAP && CAP.getPlatform && CAP.getPlatform() !== 'web'));
var PL = function (n) { return CAP && CAP.Plugins ? CAP.Plugins[n] : null; };
var RUNNER = 'cl.patagonsensor.alertas';

var LS = {
  get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
  del: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
};
var CFG = window.PS_CONFIG || {};
function normSrv(u) {
  u = String(u || '').trim().replace(/\/+$/, '');
  if (u && !/^https?:\/\//i.test(u)) u = (/^(localhost|\d+\.\d+\.\d+\.\d+)(:\d+)?$/.test(u) ? 'http://' : 'https://') + u;
  return u;
}
// En el navegador se usa el mismo servidor que entrega la página; en la app, el que configuró la persona.
var SERVER = NATIVE ? normSrv(LS.get('ps-server') || CFG.server || '') : '';
var TOKEN = LS.get('ps-token'), ME = null;

var M = [], A = [], TH = {}, SI = { on: false, frost: false }, sel = 'temp', filt = 'all', CR = [], cid = null, lastA = 0, first = true, FCD = null;
var DP = { theme: 'auto', size: 'n', view: 'cards', unit: 'C', motion: true, charts: true, ctype: 'line', sec: { sem: 1, mt: 1, chart: 1, alert: 1 }, hide: [] }, P = loadP();
var SEN = [['Teros 12', 'Humedad + temp. + CE suelo', 'Invernadero Norte', 'temp'], ['Anemómetro', 'Viento', 'Torre exterior', 'vie'], ['Sensor PAR (LI-190R)', 'Radiación fotosintética', 'Invernadero Norte', 'par'], ['CO₂ invernadero', 'Concentración de CO₂', 'Invernadero Norte', 'co2'], ['Ecowitt WN35', 'Humedad foliar', 'Invernadero Sur', 'fol'], ['Sensor NPK (DFRobot)', 'Nitrógeno, fósforo, potasio', 'Campo abierto', null], ['Sensor de nivel', 'Nivel de agua del estanque', 'Invernadero Norte', 'niv']];
var EMO = { frutilla: '🍓', lechuga: '🥬', albahaca: '🌿', tomate: '🍅', espinaca: '🥬', otro: '🌱' };
var ROLE_TXT = { admin: 'Administrador', operador: 'Operador', lector: 'Lector' };

// ---------- Utilidades ----------
function clone(o) { return JSON.parse(JSON.stringify(o)); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function toast(t) { var e = $('toast'); e.textContent = t; e.className = 'on'; clearTimeout(toast.k); toast.k = setTimeout(function () { e.className = ''; }, 3000); }
function mm(id) { return M.filter(function (x) { return x.id === id; })[0]; }
function p2(x) { return ('0' + x).slice(-2); }
function fdt(s) { var d = new Date(s), n = new Date(), k = Math.round((new Date(n.getFullYear(), n.getMonth(), n.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5); return (k === 0 ? 'Hoy' : k === 1 ? 'Ayer' : p2(d.getDate()) + '/' + p2(d.getMonth() + 1)) + ', ' + p2(d.getHours()) + ':' + p2(d.getMinutes()); }
function dm(d) { return d.slice(8) + '/' + d.slice(5, 7); }
function can(role) { var R = { lector: 1, operador: 2, admin: 3 }; return ME && R[ME.role] >= R[role]; }
function busy(btn, on) { if (btn) { btn.disabled = on; btn.style.opacity = on ? '.6' : ''; } }

function ApiError(msg, status) { var e = new Error(msg); e.status = status; return e; }
async function api(p, o) {
  o = o || {};
  var h = {}, opt = { method: o.method || 'GET', headers: h };
  if (TOKEN && !o.public) h.Authorization = 'Bearer ' + TOKEN;
  if (o.body !== undefined) { opt.body = JSON.stringify(o.body); h['Content-Type'] = 'application/json'; }
  var r;
  try { r = await fetch(SERVER + '/api/' + p, opt); } catch (e) { throw ApiError('No hay conexión con el servidor', 0); }
  if (o.raw && r.ok) return r;
  var j = null;
  try { j = await r.json(); } catch (e) {}
  if (r.status === 401 && !o.public) { showLogin((j && j.error) || 'Tu sesión terminó. Vuelve a entrar.'); throw ApiError('auth', 401); }
  if (!r.ok) throw ApiError((j && j.error) || 'Error ' + r.status, r.status);
  return j;
}
function fail(e) { if (!e || e.message !== 'auth') toast((e && e.message) || 'No se pudo completar la acción'); }

// ---------- Preferencias de vista (en este dispositivo) ----------
function loadP() { var p = {}; try { p = JSON.parse(LS.get('ps-prefs') || '{}'); } catch (e) {} var r = Object.assign(clone(DP), p); r.sec = Object.assign({}, DP.sec, p.sec || {}); if (!Array.isArray(r.hide)) r.hide = []; return r; }
function saveP() { LS.set('ps-prefs', JSON.stringify(P)); applyP(); }
function applyP() {
  var h = document.documentElement;
  if (P.theme === 'auto') delete h.dataset.theme; else h.dataset.theme = P.theme;
  h.dataset.size = P.size; h.dataset.view = P.view;
  h.classList.toggle('no-charts', !P.charts); h.classList.toggle('no-motion', !P.motion);
  ['sem', 'mt', 'chart', 'alert'].forEach(function (k) { h.classList.toggle('hide-' + k, !P.sec[k]); var c = document.querySelector('[data-sec="' + k + '"]'); if (c) c.checked = !!P.sec[k]; });
  $('p-theme').value = P.theme; $('p-size').value = P.size; $('p-view').value = P.view; $('p-unit').value = P.unit; $('p-ctype').value = P.ctype; $('p-motion').checked = P.motion; $('p-charts').checked = P.charts;
  buildSens(); if (M.length) draw(); if (FCD) drawForecast();
}
function cv(id, v) { return id === 'temp' && P.unit === 'F' ? v * 1.8 + 32 : v; }
function uu(m) { return m.id === 'temp' && P.unit === 'F' ? '°F' : m.u; }
function tC(v) { return P.unit === 'F' ? Math.round(v * 1.8 + 32) + '°F' : Math.round(v) + '°'; }
function thrTxt(m) { return (Math.round(cv(m.id, m.thr) * 10) / 10) + ' ' + uu(m); }
function buildSens() { var e = $('p-sens'); if (!e || !M.length) return; e.innerHTML = M.map(function (m) { return '<label class="chk"><input type="checkbox" data-s="' + m.id + '"' + (P.hide.indexOf(m.id) < 0 ? ' checked' : '') + '> ' + esc(m.n) + '</label>'; }).join(''); }
function f(m, v) { if (v == null) return '—'; v = cv(m.id, v); return (m.id === 'temp' || m.id === 'hum' || m.id === 'niv' ? v.toFixed(1) : Math.round(v)) + (m.u === '%' ? '%' : ' ' + uu(m)); }

// ---------- Panel ----------
function pend() { return A.filter(function (a) { return !a.confirmed_at; }); }
function alertHTML(a, btn) {
  var d = !!a.confirmed_at;
  return '<div class="al ' + esc(a.level) + (d ? ' done' : '') + '"><div class="mk"></div><div class="x">' + esc(a.message) + '<div class="tm">' + fdt(a.created_at) + (d ? ' · confirmada' + (a.confirmed_by ? ' por ' + esc(a.confirmed_by) : '') : '') + '</div></div>' + (btn && !d && can('operador') ? '<button class="btn" data-id="' + a.id + '">Confirmar</button>' : '') + '</div>';
}
function drawCards() { $('mt').innerHTML = M.filter(function (m) { return P.hide.indexOf(m.id) < 0; }).map(function (m) { return '<button class="m ' + m.st + (m.id === sel ? ' sel' : '') + '" data-id="' + m.id + '"><div class="l">' + esc(m.n) + '</div><div class="v">' + f(m, m.v) + '</div><div class="s">' + esc(m.src) + '</div></button>'; }).join(''); }
function drawChart() {
  var m = mm(sel); if (!m || m.h.length < 2) { $('chart').innerHTML = ''; $('ct').textContent = m ? m.n + ' — sin datos suficientes' : ''; return; }
  var h = m.h.map(function (v) { return cv(m.id, v); }), t = m.thr !== null ? cv(m.id, m.thr) : null, mn = Math.min.apply(0, h), mx = Math.max.apply(0, h);
  if (t !== null) { mn = Math.min(mn, t); mx = Math.max(mx, t); }
  var r = (mx - mn) || 1, Y = function (v) { return 175 - (v - mn) / r * 160; }, n = h.length, body;
  var pts = h.map(function (v, i) { return (i * 600 / (n - 1)).toFixed(0) + ',' + Y(v).toFixed(0); }).join(' ');
  if (P.ctype === 'bars') { var bw = 600 / n; body = h.map(function (v, i) { var y = Y(v); return '<rect x="' + (i * bw + bw * .15) + '" y="' + y + '" width="' + bw * .7 + '" height="' + (180 - y) + '" rx="2" fill="var(--green)" opacity=".85"/>'; }).join(''); }
  else body = (P.ctype === 'area' ? '<polygon fill="var(--green)" opacity=".18" points="' + pts + ' 600,180 0,180"/>' : '') + '<polyline fill="none" stroke="var(--green)" stroke-width="2.5" vector-effect="non-scaling-stroke" points="' + pts + '"/><circle cx="600" cy="' + Y(h[n - 1]) + '" r="5" fill="' + (m.st === 'r' ? 'var(--r)' : 'var(--green)') + '"/>';
  $('ct').textContent = m.n + ' — últimas ' + n + ' lecturas (' + uu(m) + ')';
  $('chart').innerHTML = (t !== null ? '<line x1="0" x2="600" y1="' + Y(t) + '" y2="' + Y(t) + '" stroke="var(--r)" stroke-width="1.5" stroke-dasharray="5 4"/>' : '') + body;
}
function drawSem() {
  var w = 'g', m0 = null;
  M.forEach(function (m) { if (m.st === 'r' && w !== 'r') { w = 'r'; m0 = m; } else if (m.st === 'y' && w === 'g') { w = 'y'; m0 = m; } });
  $('sd').className = 'dot ' + w;
  $('sb').textContent = !M.length ? 'Conectando…' : w === 'g' ? 'Cultivo en buen estado' : w === 'y' ? 'Cultivo con avisos' : 'Cultivo en riesgo';
  $('ss').textContent = !M.length ? '' : w === 'g' ? 'Todas las variables dentro de rango. No necesitas hacer nada.' : 'Qué hacer primero: ' + m0.msg + '.';
}
function drawTables() {
  $('tb').innerHTML = SEN.map(function (s) { var m = s[3] && mm(s[3]), c = m ? m.st : 'o'; return '<tr><td><b>' + s[0] + '</b></td><td>' + s[1] + '</td><td>' + s[2] + '</td><td>' + (m && m.v != null ? f(m, m.v) + '<div class="hint" style="margin:0;font-size:11px">' + fdt(m.ts) + '</div>' : 'Sin datos') + '</td><td><span class="st ' + c + '">' + (c === 'r' ? 'Alerta' : c === 'y' ? 'Aviso' : c === 'g' ? 'Activo' : 'Sin señal') + '</span></td></tr>'; }).join('');
  var p = pend();
  $('ra').innerHTML = p.length ? p.slice(0, 3).map(function (a) { return alertHTML(a, false); }).join('') : '<span style="color:var(--muted)">Sin alertas pendientes 🎉</span>';
  var n = A.filter(function (a) { return filt === 'all' || !a.confirmed_at; });
  $('la').innerHTML = n.length ? n.map(function (a) { return alertHTML(a, true); }).join('') : '<span style="color:var(--muted)">Sin alertas pendientes</span>';
  $('bd').textContent = p.length; $('bd').setAttribute('data-n', p.length);
  $('aall').hidden = !p.length;
}
function setLive(on) { var e = $('live'); e.className = 'live' + (on ? '' : ' off'); e.textContent = !on ? 'SIN CONEXIÓN' : SI.on ? 'EN VIVO · DATOS SIMULADOS' : 'EN VIVO'; $('off').hidden = on; }
function draw() {
  drawCards(); drawChart(); drawSem(); drawTables();
  $('frost').hidden = !(SI.on && can('admin'));
  $('frost').textContent = SI.frost ? 'Volver a normal' : 'Simular helada';
  $('frost').className = 'btn w-admin ' + (SI.frost ? '' : 'dng');
  if (window.drawMap) drawMap();
}
function fillT() { ['temp', 'hum', 'vie', 'niv'].forEach(function (k) { $('t-' + k).value = TH[k]; }); }

async function poll() {
  if (!TOKEN) return;
  try {
    var s = await api('state');
    M = s.sensors; A = s.alerts; TH = s.settings; SI = s.sim;
    if (s.farm) setFarm(s.farm);
    if (s.user) { s.user.farm = s.farm; setUser(s.user); }
    var mx = A.reduce(function (a, x) { return Math.max(a, x.id); }, 0);
    if (first) {
      fillT(); buildSens();
      var o = M.map(function (m) { return '<option value="' + m.id + '">' + esc(m.n) + ' (' + esc(m.u) + ')</option>'; }).join('');
      $('msel').innerHTML = o; $('hs').innerHTML = o; $('hs').value = 'niv';
      $('simon').checked = !!SI.on;
    } else {
      A.filter(function (x) { return x.id > lastA && !x.confirmed_at; }).slice(0, 2).forEach(function (x) { toast((x.level === 'r' ? '🚨 ' : '⚠️ ') + x.message); });
    }
    lastA = mx; first = false; setLive(true); draw();
    if (NATIVE) runnerConfig();
  } catch (e) { if (e.message !== 'auth') setLive(false); }
}

// ---------- Navegación ----------
function go(v) {
  var b = document.querySelector('nav button[data-v="' + v + '"]'); if (!b) return;
  document.querySelectorAll('nav button,.view').forEach(function (x) { x.classList.remove('on'); });
  b.classList.add('on'); $('v-' + v).classList.add('on'); $('ttl').textContent = b.dataset.t; window.scrollTo(0, 0);
  if (v === 'historial') loadHist();
  if (v === 'pronostico' && (!FCD || Date.now() - FCD.got > 15 * 6e4)) loadForecast();
  if (v === 'ajustes') loadAdmin();
  if (location.hash !== '#' + v) history.replaceState(null, '', '#' + v);
}
document.querySelectorAll('nav button').forEach(function (b) { b.onclick = function () { go(b.dataset.v); }; });
$('who').onclick = function () { go('ajustes'); };

$('mt').addEventListener('click', function (e) { var b = e.target.closest('.m'); if (b) { sel = b.dataset.id; draw(); } });
document.addEventListener('click', function (e) {
  var b = e.target.closest('.al button'); if (!b) return;
  busy(b, true);
  api('alerts/' + b.dataset.id, { method: 'PATCH' }).then(function () { toast('Alerta confirmada'); return poll(); }).catch(fail);
});
$('aall').onclick = function () { api('alerts/confirm-all', { method: 'POST' }).then(function (r) { toast(r.n + ' alertas confirmadas'); poll(); }).catch(fail); };
document.querySelectorAll('.chips .btn[data-f]').forEach(function (b) { b.onclick = function () { filt = b.dataset.f; document.querySelectorAll('.chips .btn[data-f]').forEach(function (x) { x.classList.toggle('on', x === b); }); drawTables(); }; });
$('frost').onclick = function () { api('sim', { method: 'PUT', body: { frost: !SI.frost } }).then(function (s) { SI = s; if (SI.frost) toast('Simulando helada y viento fuerte… las lecturas cambian cada minuto'); draw(); }).catch(fail); };
$('theme').onclick = function () { var d = document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme:dark)').matches; P.theme = d ? 'light' : 'dark'; saveP(); };
$('madd').onclick = function () {
  var v = parseFloat($('mval').value); if (isNaN(v)) { toast('Escribe un valor numérico'); return; }
  var id = $('msel').value, vs = (id === 'temp' && P.unit === 'F') ? (v - 32) / 1.8 : v;
  api('readings', { method: 'POST', body: { sensor: id, value: vs } }).then(function () { $('mval').value = ''; toast('Registrado: ' + mm(id).n + ' ' + f(mm(id), vs)); poll(); }).catch(fail);
};

// ---------- Historial por día ----------
async function loadHist() {
  var s = $('hs').value, d = $('hd').value; if (!s) return;
  try {
    var r = await Promise.all([api('daily?sensor=' + s + '&days=' + d), api('alerts/daily?days=' + d)]);
    var rows = r[0], al = {}, m = mm(s);
    r[1].forEach(function (x) { (al[x.d] = al[x.d] || {})[x.level] = x.n; });
    $('ht').textContent = m.n + ' — promedio diario (' + uu(m) + ', barra = promedio, línea = mín–máx)';
    var conv = function (v) { return cv(s, v); };
    var vals = rows.map(function (x) { return conv(x.max); }).concat(rows.map(function (x) { return conv(x.min); }));
    var top = Math.max.apply(0, vals.concat([1])), low = Math.min.apply(0, vals.concat([0]));
    var span = (top - low) * 1.1 || 1, Yc = function (c) { return 180 - (c - low) / span * 170; }, Y = function (v) { return Yc(conv(v)); }, bw = 600 / Math.max(rows.length, 1);
    $('hbars').innerHTML = rows.map(function (x, i) { var cx = i * bw + bw / 2, y0 = Yc(low < 0 ? 0 : low), ya = Y(x.avg); return '<rect x="' + (i * bw + bw * .2) + '" y="' + Math.min(ya, y0) + '" width="' + bw * .6 + '" height="' + Math.abs(y0 - ya) + '" rx="3" fill="var(--green)" opacity=".85"/><line x1="' + cx + '" x2="' + cx + '" y1="' + Y(x.max) + '" y2="' + Y(x.min) + '" stroke="var(--ink)" stroke-width="1.5" vector-effect="non-scaling-stroke"/>'; }).join('');
    $('h0').textContent = rows.length ? dm(rows[0].d) : ''; $('h1').textContent = rows.length ? dm(rows[rows.length - 1].d) : '';
    var g = function (v) { return conv(v).toFixed(1); };
    $('htb').innerHTML = rows.slice().reverse().map(function (x) { var a = al[x.d] || {}; return '<tr><td>' + dm(x.d) + '</td><td><b>' + g(x.avg) + '</b></td><td>' + g(x.min) + '</td><td>' + g(x.max) + '</td><td>' + x.n + '</td><td>' + ((a.r ? '<span class="st r">' + a.r + ' alerta' + (a.r > 1 ? 's' : '') + '</span> ' : '') + (a.y ? '<span class="st y">' + a.y + ' aviso' + (a.y > 1 ? 's' : '') + '</span>' : '') || '—') + '</td></tr>'; }).join('') || '<tr><td colspan="6" style="color:var(--muted)">Aún no hay datos en este período.</td></tr>';
  } catch (e) { fail(e); }
}
$('hs').onchange = loadHist; $('hd').onchange = loadHist;

// ---------- Pronóstico (Open-Meteo, vía servidor) ----------
async function loadForecast(force) {
  $('fcinfo').textContent = 'Cargando pronóstico…';
  try {
    var d = await api('forecast' + (force ? '?refresh=1' : ''));
    d.got = Date.now(); FCD = d; drawForecast(); scheduleForecastNotifs();
  } catch (e) {
    if (e.message === 'auth') return;
    $('fcinfo').textContent = e.message || 'No se pudo cargar el pronóstico.';
    if (!FCD) $('fc').innerHTML = '';
  }
}
function drawForecast() {
  var d = FCD; if (!d) return;
  var up = new Date(d.updated);
  $('fcinfo').textContent = 'Pronóstico para ' + d.place + ' · actualizado ' + p2(up.getHours()) + ':' + p2(up.getMinutes()) + (d.stale ? ' (sin conexión: se muestra el último disponible)' : '');
  var c = d.current;
  $('fcnow').hidden = !c;
  if (c) $('fcnow').innerHTML = '<div class="ic">' + c.icon + '</div><div><div class="mt">Ahora en ' + esc(d.place) + '</div><div class="tp">' + tC(c.temp) + '</div></div><div class="mt">' + esc(c.text) + '<br>Viento ' + c.wind + ' km/h · Humedad ' + Math.round(c.hum) + '%</div>';
  $('fc').innerHTML = d.days.map(function (x) {
    return '<div class="d ' + (x.level !== 'g' ? x.level : '') + '"><div class="ic">' + x.icon + '</div><b>' + esc(x.label) + ' · ' + tC(x.min) + ' / ' + tC(x.max) + (P.unit === 'F' ? '' : 'C') + '</b>' +
      '<span style="font-size:13px">' + esc(x.text) + '</span>' +
      '<div class="mx"><span>💨 ' + x.wind + ' km/h' + (x.gust ? ' (ráfagas ' + x.gust + ')' : '') + '</span><span>💧 ' + x.rain + ' mm' + (x.prob != null ? ' · ' + x.prob + '%' : '') + '</span></div>' +
      (x.level !== 'g' ? '<span class="tg">' + (x.level === 'r' ? 'Riesgo alto' : 'Atención') + '</span>' : '') +
      '<ul>' + x.tips.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul></div>';
  }).join('');
}
$('fcr').onclick = function () { loadForecast(true); };

// ---------- Cultivos ----------
async function loadCrops() {
  try {
    CR = await api('crops');
    if (!CR.some(function (x) { return x.id === cid; })) cid = CR.length ? CR[0].id : null;
    $('cs').innerHTML = CR.map(function (x) { return '<option value="' + x.id + '">' + esc(x.name) + '</option>'; }).join('');
    if (cid) $('cs').value = cid;
    drawFicha();
  } catch (e) { fail(e); }
}
function drawFicha() {
  var c = CR.filter(function (x) { return x.id == cid; })[0];
  if (!c) { $('ficha').innerHTML = '<span style="color:var(--muted)">Aún no hay cultivos.' + (can('operador') ? ' Crea uno abajo.' : '') + '</span>'; return; }
  var ms = c.meas, l = ms[ms.length - 1], p = ms[ms.length - 2], age = Math.max(0, Math.floor((Date.now() - new Date(c.planted + 'T12:00:00')) / 864e5));
  $('ficha').innerHTML = '<div style="font-size:34px">' + (EMO[c.type] || '🌱') + '</div><b>' + esc(c.name) + '</b><div style="color:var(--muted);font-size:12px">' + esc(c.system || '') + ' · ' + esc(c.zone || '') + ' · ' + age + ' días desde siembra</div>' +
    (l ? '<div style="margin:6px 0">Última medida (' + l.d + '): altura <b>' + l.h + ' cm</b>, ancho <b>' + l.w + ' cm</b>' + (p ? ' <span style="color:var(--green)">(' + (l.h >= p.h ? '+' : '') + (Math.round((l.h - p.h) * 10) / 10) + ' cm de altura)</span>' : '') + '</div>' : '<div style="margin:6px 0;color:var(--muted)">Sin medidas aún.</div>') +
    ms.slice(-5).reverse().map(function (x) { return '<div style="color:var(--muted);font-size:12px">' + x.d + ' · ' + x.h + ' × ' + x.w + ' cm</div>'; }).join('');
}
$('cs').onchange = function () { cid = +this.value; drawFicha(); };
$('hadd').onclick = function () { var h = parseFloat($('hh').value), w = parseFloat($('hw').value); if (!cid || isNaN(h) || isNaN(w)) { toast('Elige un cultivo y escribe altura y ancho'); return; } api('crops/' + cid + '/measurements', { method: 'POST', body: { height: h, width: w } }).then(function () { $('hh').value = ''; $('hw').value = ''; toast('Medida registrada'); loadCrops(); }).catch(fail); };
$('carc').onclick = function () { if (cid && confirm('¿Archivar este cultivo? Sus datos se conservan.')) api('crops/' + cid, { method: 'PATCH' }).then(function () { toast('Cultivo archivado'); loadCrops(); }).catch(fail); };
$('nadd').onclick = function () { var n = $('nn').value.trim(); if (!n) { toast('Escribe un nombre'); return; } api('crops', { method: 'POST', body: { name: n, type: $('ntp').value, system: $('nsy').value, zone: $('nzo').value } }).then(function (r) { $('nn').value = ''; cid = r.id; toast('Cultivo creado'); loadCrops(); }).catch(fail); };
async function loadYields() {
  try {
    var Y = await api('yields'), top = Math.max.apply(0, Y.map(function (y) { return y.kg; }).concat([2])) * 1.1, sp = 280 / Math.max(Y.length, 1), bw = Math.min(45, sp * .7);
    $('bars').innerHTML = Y.map(function (t, i) { var h = t.kg / top * 100, x = 10 + i * sp + (sp - bw) / 2; return '<rect x="' + x + '" y="' + (130 - h) + '" width="' + bw + '" height="' + h + '" rx="4" fill="var(--green)"/><text x="' + (x + bw / 2) + '" y="' + (124 - h) + '" text-anchor="middle" font-size="11" fill="var(--ink)">' + t.kg + '</text><text x="' + (x + bw / 2) + '" y="148" text-anchor="middle" font-size="10" fill="var(--muted)">' + esc(t.season) + '</text>'; }).join('');
  } catch (e) { fail(e); }
}
$('yadd').onclick = function () { api('yields', { method: 'POST', body: { season: $('ys').value, kg: $('yk').value } }).then(function () { $('ys').value = ''; $('yk').value = ''; toast('Temporada guardada'); loadYields(); }).catch(fail); };

// ---------- Ajustes ----------
$('tsave').onclick = function () { var b = {}; ['temp', 'hum', 'vie', 'niv'].forEach(function (k) { b[k] = $('t-' + k).value; }); api('settings', { method: 'PUT', body: b }).then(function () { toast('Umbrales guardados'); poll(); }).catch(fail); };
$('treset').onclick = function () { api('settings', { method: 'PUT', body: { reset: true } }).then(function (t) { TH = t; fillT(); toast('Umbrales restaurados'); poll(); }).catch(fail); };
$('simon').onchange = function () { var on = this.checked; api('sim', { method: 'PUT', body: { on: on } }).then(function (s) { SI = s; toast(on ? 'Simulador encendido' : 'Simulador apagado: solo se guardan datos reales'); draw(); }).catch(function (e) { $('simon').checked = !on; fail(e); }); };

async function exportCsv() {
  var btn = $('csv'); busy(btn, true);
  try {
    var r = await api('export.csv?days=' + $('xd').value, { raw: true }), txt = await r.text(), name = 'patagon-lecturas-' + new Date().toISOString().slice(0, 10) + '.csv';
    if (NATIVE && PL('Filesystem') && PL('Share')) {
      var w = await PL('Filesystem').writeFile({ path: name, data: txt, directory: 'CACHE', encoding: 'utf8' });
      await PL('Share').share({ title: 'Lecturas Patagón Sensor', files: [w.uri], dialogTitle: 'Guardar o enviar CSV' });
    } else {
      var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt], { type: 'text/csv;charset=utf-8' })); a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
    }
  } catch (e) { if (!/cancel/i.test(e.message || '')) fail(e); } finally { busy(btn, false); }
}
$('csv').onclick = exportCsv;

// Cuenta
$('pwsave').onclick = function () {
  var a = $('pw0').value, b = $('pw1').value;
  if (b.length < 6) { toast('La nueva contraseña debe tener al menos 6 caracteres'); return; }
  api('me/password', { method: 'PUT', body: { current: a, password: b } }).then(function () { $('pw0').value = ''; $('pw1').value = ''; toast('Contraseña cambiada. Se cerraron tus otras sesiones.'); }).catch(fail);
};
$('logout').onclick = async function () { try { await pushOff(true); await api('auth/logout', { method: 'POST' }); } catch (e) {} showLogin('Sesión cerrada.'); };

// Clave de sensores y usuarios (admin)
var SKEY = null, skShown = false;
// La clave y los usuarios son solo de este invernadero
async function loadAdmin() {
  if (!can('admin')) return;
  drawFarmForm();
  try {
    var r = await Promise.all([api('sensor-key'), api('users')]);
    SKEY = r[0].key; $('knew').hidden = r[0].fixed; drawKey(); drawUsers(r[1]);
  } catch (e) { fail(e); }
}
function drawKey() {
  $('skey').textContent = skShown ? SKEY : SKEY.slice(0, 5) + '••••••••••••';
  $('kshow').textContent = skShown ? 'Ocultar' : 'Mostrar';
  var url = (SERVER || location.origin) + '/api/readings';
  $('kex').textContent = 'curl -X POST ' + url + ' \\\n  -H "Content-Type: application/json" \\\n  -H "X-Api-Key: ' + (skShown ? SKEY : 'TU_CLAVE') + '" \\\n  -d \'[{"sensor":"temp","value":3.8},{"sensor":"niv","value":72}]\'\n\nSensores válidos: temp, hum, vie, par, co2, fol, niv';
}
$('kshow').onclick = function () { skShown = !skShown; drawKey(); };
$('kcopy').onclick = function () { (navigator.clipboard ? navigator.clipboard.writeText(SKEY) : Promise.reject()).then(function () { toast('Clave copiada'); }).catch(function () { skShown = true; drawKey(); toast('Copia la clave manualmente'); }); };
$('knew').onclick = function () { if (confirm('¿Generar una clave nueva? Los sensores que usan la clave actual dejarán de poder enviar datos hasta que los actualices.')) api('sensor-key', { method: 'POST' }).then(function (r) { SKEY = r.key; skShown = true; drawKey(); toast('Clave nueva generada'); }).catch(fail); };
function drawUsers(U) {
  $('ulist').innerHTML = U.map(function (u) {
    var me = ME && u.id === ME.id;
    return '<div class="ul" data-u="' + u.id + '"><div class="nm"><b>' + esc(u.name) + '</b>' + (me ? ' (tú)' : '') + '<small>@' + esc(u.username) + '</small></div>' +
      '<select data-act="role"' + (me ? ' disabled' : '') + '>' + ['lector', 'operador', 'admin'].map(function (r) { return '<option value="' + r + '"' + (u.role === r ? ' selected' : '') + '>' + ROLE_TXT[r] + '</option>'; }).join('') + '</select>' +
      '<button class="btn" data-act="pass">Nueva contraseña</button>' + (me ? '' : '<button class="btn" data-act="del">Borrar</button>') + '</div>';
  }).join('');
}
$('ulist').addEventListener('change', function (e) { var s = e.target; if (s.dataset.act !== 'role') return; var id = s.closest('.ul').dataset.u; api('users/' + id, { method: 'PATCH', body: { role: s.value } }).then(function () { toast('Rol actualizado'); }).catch(function (er) { fail(er); loadAdmin(); }); });
$('ulist').addEventListener('click', function (e) {
  var b = e.target.closest('button[data-act]'); if (!b) return;
  var row = b.closest('.ul'), id = row.dataset.u, name = row.querySelector('b').textContent;
  if (b.dataset.act === 'del' && confirm('¿Borrar la cuenta de ' + name + '? Ya no podrá entrar.')) api('users/' + id, { method: 'DELETE' }).then(function () { toast('Usuario borrado'); loadAdmin(); }).catch(fail);
  if (b.dataset.act === 'pass') { var p = prompt('Nueva contraseña para ' + name + ' (mínimo 6 caracteres):'); if (p) api('users/' + id, { method: 'PATCH', body: { password: p } }).then(function () { toast('Contraseña cambiada. Avísale a ' + name + '.'); }).catch(fail); }
});
$('nuadd').onclick = function () {
  var b = { username: $('nu').value.trim().toLowerCase(), name: $('nun').value.trim(), role: $('nur').value, password: $('nup').value };
  if (!/^[a-z0-9._-]{3,32}$/.test(b.username)) { toast('Usuario: 3 a 32 letras minúsculas, números, punto o guion'); return; }
  if (b.password.length < 6) { toast('La contraseña debe tener al menos 6 caracteres'); return; }
  api('users', { method: 'POST', body: b }).then(function () { ['nu', 'nun', 'nup'].forEach(function (k) { $(k).value = ''; }); toast('Usuario creado: ' + b.username); loadAdmin(); }).catch(fail);
};

// ---------- Notificaciones ----------
// Navegador: Web Push. App Android: notificaciones locales + revisión en segundo plano cada ~15 min.
function b64u(s) { var p = '='.repeat((4 - s.length % 4) % 4), b = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')), a = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; }
async function pushState() {
  if (NATIVE) return LS.get('ps-notif') === '1';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || location.protocol.indexOf('http') !== 0) return null;
  try { var reg = await navigator.serviceWorker.getRegistration(); var s = reg && await reg.pushManager.getSubscription(); return !!s; } catch (e) { return false; }
}
async function drawNotif() {
  var on = await pushState();
  if (on === null) {
    $('ntxt').textContent = 'Este navegador no permite notificaciones push. En iPhone, primero agrega la página a la pantalla de inicio (Compartir → Agregar a inicio).';
    $('non').hidden = true; $('noff').hidden = true; $('ntest').hidden = true; return;
  }
  $('ntxt').textContent = on ? 'Activadas en este dispositivo: te avisaremos de alertas rojas y heladas pronosticadas.' + (NATIVE ? ' La app revisa el servidor cada 15 minutos aunque esté cerrada.' : '') : 'Recibe un aviso en este dispositivo cuando haya una alerta roja o se pronostique una helada.';
  $('non').hidden = on; $('noff').hidden = !on; $('ntest').hidden = !on;
}
async function pushOn() {
  if (NATIVE) {
    var LN = PL('LocalNotifications');
    var p = await LN.requestPermissions();
    if (p.display !== 'granted') { toast('Debes permitir las notificaciones en los ajustes de Android'); return; }
    LS.set('ps-notif', '1'); runnerConfig(true); scheduleForecastNotifs();
    toast('Notificaciones activadas'); return drawNotif();
  }
  if (Notification.permission === 'denied') { toast('Las notificaciones están bloqueadas para este sitio. Actívalas en la configuración del navegador.'); return; }
  var perm = await Notification.requestPermission();
  if (perm !== 'granted') { toast('No se dio permiso para notificaciones'); return; }
  var reg = await navigator.serviceWorker.ready, k = await api('push/key');
  if (!k.key) { toast('El servidor no tiene notificaciones configuradas'); return; }
  var sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(k.key) });
  await api('push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
  toast('Notificaciones activadas'); drawNotif();
}
async function pushOff(silent) {
  if (NATIVE) {
    LS.del('ps-notif'); runnerConfig(true);
    try { var LN = PL('LocalNotifications'), pnd = await LN.getPending(); if (pnd.notifications.length) await LN.cancel({ notifications: pnd.notifications.map(function (n) { return { id: n.id }; }) }); } catch (e) {}
  } else if ('serviceWorker' in navigator) {
    try { var reg = await navigator.serviceWorker.getRegistration(), s = reg && await reg.pushManager.getSubscription(); if (s) { await api('push/unsubscribe', { method: 'POST', body: { endpoint: s.endpoint } }).catch(function () {}); await s.unsubscribe(); } } catch (e) {}
  }
  if (!silent) { toast('Notificaciones desactivadas'); drawNotif(); }
}
$('non').onclick = function () { pushOn().catch(fail); };
$('noff').onclick = function () { pushOff().catch(fail); };
$('ntest').onclick = function () {
  if (NATIVE) { PL('LocalNotifications').schedule({ notifications: [{ id: 9000, title: '🔔 Patagón Sensor', body: 'Las notificaciones funcionan en este celular.' }] }).catch(fail); return; }
  api('push/test', { method: 'POST' }).then(function (r) { toast(r.sent ? 'Notificación de prueba enviada' : 'No hay dispositivos suscritos'); }).catch(fail);
};
// Datos que usa la revisión en segundo plano (runners/alertas.js)
function runnerConfig(force) {
  var BR = PL('BackgroundRunner'); if (!BR) return;
  var cfg = { server: SERVER, token: LS.get('ps-notif') === '1' ? TOKEN || '' : '', last: String(lastA) };
  var k = JSON.stringify(cfg); if (!force && runnerConfig.k === k) return; runnerConfig.k = k;
  BR.dispatchEvent({ label: RUNNER, event: 'configure', details: cfg }).catch(function (e) { console.warn('runner', e); });
}
// Recordatorios programados: la tarde anterior a una helada o viento fuerte pronosticado (funcionan con la app cerrada)
async function scheduleForecastNotifs() {
  if (!NATIVE || LS.get('ps-notif') !== '1' || !FCD) return;
  var LN = PL('LocalNotifications'); if (!LN) return;
  var ids = [5001, 5002, 5003, 5004, 5005, 5006, 5007];
  try { await LN.cancel({ notifications: ids.map(function (i) { return { id: i }; }) }); } catch (e) {}
  var list = [];
  FCD.days.forEach(function (d, i) {
    if (d.level === 'g' || i === 0) return;
    var at = new Date(d.date + 'T18:00:00'); at.setDate(at.getDate() - 1);
    if (at.getTime() < Date.now() + 6e4) return;
    list.push({ id: ids[i], title: (d.level === 'r' ? '🚨 ' : '⚠️ ') + d.label + ': ' + d.text + ' (' + Math.round(d.min) + '° / ' + Math.round(d.max) + '°)', body: d.tips[0], schedule: { at: at, allowWhileIdle: true } });
  });
  if (list.length) await LN.schedule({ notifications: list }).catch(function (e) { console.warn(e); });
}

// ---------- Personalizar ----------
function bindP(id, k) { $(id).onchange = function () { P[k] = this.type === 'checkbox' ? this.checked : this.value; saveP(); }; }
bindP('p-theme', 'theme'); bindP('p-size', 'size'); bindP('p-view', 'view'); bindP('p-unit', 'unit'); bindP('p-ctype', 'ctype'); bindP('p-motion', 'motion'); bindP('p-charts', 'charts');
document.querySelectorAll('[data-sec]').forEach(function (c) { c.onchange = function () { P.sec[c.dataset.sec] = c.checked ? 1 : 0; saveP(); }; });
$('p-sens').addEventListener('change', function (e) { var s = e.target.dataset.s; if (!s) return; P.hide = P.hide.filter(function (x) { return x !== s; }); if (!e.target.checked) P.hide.push(s); saveP(); });
document.querySelectorAll('[data-preset]').forEach(function (b) { b.onclick = function () { var k = b.dataset.preset; if (k === 'reset') P = clone(DP); else if (k === 'simple') Object.assign(P, { size: 'l', view: 'cards', charts: false, hide: [], sec: { sem: 1, mt: 1, chart: 0, alert: 1 } }); else Object.assign(P, { size: 'n', view: 'cards', charts: true, hide: [], sec: { sem: 1, mt: 1, chart: 1, alert: 1 } }); saveP(); toast('Vista aplicada'); }; });

// ---------- Inicio de sesión y cuentas nuevas ----------
var mode = 'login', LOCS = [], FARM = null;
function locOptions(sel, cur) {
  sel.innerHTML = LOCS.map(function (l) { return '<option>' + esc(l) + '</option>'; }).join('') + '<option value="__otra">Otra (escribir coordenadas)</option>';
  sel.value = cur && LOCS.indexOf(cur) >= 0 ? cur : cur ? '__otra' : LOCS[0] || '__otra';
}
async function loadLocs() { if (LOCS.length) return; try { var s = await api('auth/status', { public: true }); LOCS = s.locations || []; } catch (e) {} }
function setFarm(f) {
  if (!f) return; FARM = f;
  $('farmline').textContent = f.name + ' · ' + f.place;
  $('farmfoot').innerHTML = esc(f.name) + '<br>' + esc(f.place) + ', Magallanes';
  document.title = f.name + ' — Patagón Sensor';
}
function setUser(u) {
  ME = u; document.documentElement.dataset.role = u.role;
  if (u.farm) setFarm(u.farm);
  $('who').textContent = '👤 ' + u.name;
  $('acct').innerHTML = '<b>' + esc(u.name) + '</b> · @' + esc(u.username) + ' <span class="role">' + ROLE_TXT[u.role] + '</span>';
  $('srvinfo').textContent = NATIVE ? 'Servidor: ' + SERVER : '';
}
function setMode(m) {
  mode = m;
  document.querySelectorAll('#lgtabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.m === m); b.setAttribute('aria-selected', b.dataset.m === m); });
  $('lgreg').hidden = m !== 'register';
  $('lgbtn').textContent = m === 'register' ? 'Crear mi invernadero' : 'Entrar';
  $('lgpass').autocomplete = m === 'register' ? 'new-password' : 'current-password';
  $('lgmsg').textContent = m === 'register' ? 'Crea tu cuenta: tendrás tu propio invernadero, con tus datos, sensores y usuarios.' : 'Inicia sesión para ver tu invernadero.';
  $('lgerr').textContent = '';
}
function lgState() {
  var lg = $('lg');
  lg.classList.toggle('native', NATIVE); lg.classList.toggle('has-srv', !!SERVER);
  if (SERVER) $('lgsrv').value = SERVER;
}
async function checkSetup() {
  if (NATIVE && !SERVER) { $('lgtabs').hidden = true; $('lgmsg').textContent = 'Escribe la dirección de tu servidor Patagón Sensor para empezar.'; return; }
  try {
    var s = await api('auth/status', { public: true });
    LOCS = s.locations || []; locOptions($('lgplace'));
    $('lgtabs').hidden = !s.signup || s.setup;
    if (s.setup) { setMode('register'); $('lgmsg').textContent = 'Servidor nuevo: crea la primera cuenta y tu invernadero.'; }
    else if (!s.signup && mode === 'register') setMode('login');
  } catch (e) { $('lgerr').textContent = 'No se pudo conectar con el servidor' + (SERVER ? ' (' + SERVER + ')' : '') + '. Revisa la dirección y tu internet.'; }
}
function showLogin(msg) {
  clearInterval(boot.t); boot.t = null;
  TOKEN = null; ME = null; LS.del('ps-token'); delete document.documentElement.dataset.role;
  if (NATIVE) runnerConfig(true);
  setMode('login');
  $('lgerr').textContent = ''; if (msg) $('lgmsg').textContent = msg;
  $('lg').classList.remove('chg'); $('lg').hidden = false; $('who').textContent = '';
  lgState(); checkSetup();
  setTimeout(function () { ($('lguser').value ? $('lgpass') : $('lguser')).focus(); }, 50);
}
document.querySelectorAll('#lgtabs button').forEach(function (b) { b.onclick = function () { setMode(b.dataset.m); (b.dataset.m === 'register' ? $('lgname') : $('lguser')).focus(); }; });
$('lgplace').onchange = function () { $('lgll').hidden = this.value !== '__otra'; };
$('lgchg').onclick = function () { $('lg').classList.add('chg'); $('lgsrv').focus(); };
$('lgsrv').onchange = function () { SERVER = normSrv(this.value); this.value = SERVER; $('lgerr').textContent = ''; lgState(); checkSetup(); };
function locBody(sel, lat, lon) {
  return sel.value === '__otra' ? { place: 'Mi ubicación', lat: parseFloat(lat.value), lon: parseFloat(lon.value) } : { place: sel.value };
}
$('lgf').onsubmit = async function (e) {
  e.preventDefault();
  var btn = $('lgbtn'); $('lgerr').textContent = '';
  if (NATIVE) {
    var s = normSrv($('lgsrv').value);
    if (!s) { $('lg').classList.add('chg'); $('lgerr').textContent = 'Escribe la dirección del servidor'; $('lgsrv').focus(); return; }
    if (s !== SERVER || $('lgtabs').hidden && !LOCS.length) { SERVER = s; await checkSetup(); if ($('lgerr').textContent) return; }
  }
  var body = { username: $('lguser').value.trim().toLowerCase(), password: $('lgpass').value };
  if (mode === 'register') {
    Object.assign(body, { name: $('lgname').value.trim(), farm: $('lgfarm').value.trim() }, locBody($('lgplace'), $('lglat'), $('lglon')));
    if (!body.farm) { $('lgerr').textContent = 'Escribe el nombre de tu invernadero'; $('lgfarm').focus(); return; }
    if (body.place === 'Mi ubicación' && (isNaN(body.lat) || isNaN(body.lon))) { $('lgerr').textContent = 'Escribe la latitud y longitud de tu invernadero'; return; }
  }
  busy(btn, true);
  try {
    var r = await api(mode === 'register' ? 'auth/register' : 'auth/login', { method: 'POST', body: body, public: true });
    TOKEN = r.token; LS.set('ps-token', TOKEN); if (NATIVE) LS.set('ps-server', SERVER);
    $('lgpass').value = ''; $('lg').hidden = true;
    r.user.farm = r.farm; setUser(r.user); first = true; FCD = null; boot();
    toast(mode === 'register' ? 'Listo, ' + r.user.name + '. Este es tu invernadero.' : 'Hola, ' + r.user.name);
    setMode('login');
  } catch (er) { $('lgerr').textContent = er.message; } finally { busy(btn, false); }
};

// Datos del invernadero (admin)
async function drawFarmForm() {
  if (!FARM || !can('admin')) return;
  await loadLocs();
  $('fname').value = FARM.name; locOptions($('fplace'), FARM.place);
  if ($('fplace').value === '__otra') { $('flat').value = FARM.lat; $('flon').value = FARM.lon; }
  document.querySelectorAll('.fll').forEach(function (x) { x.hidden = $('fplace').value !== '__otra'; });
}
$('fplace').onchange = function () { var o = this.value === '__otra'; document.querySelectorAll('.fll').forEach(function (x) { x.hidden = !o; }); };
$('fsave').onclick = function () {
  var b = Object.assign({ name: $('fname').value.trim() }, locBody($('fplace'), $('flat'), $('flon')));
  if (b.place === FARM.place && $('fplace').value !== '__otra') delete b.place;
  api('farm', { method: 'PUT', body: b }).then(function (f) { setFarm(f); FCD = null; toast('Invernadero actualizado'); }).catch(fail);
};

// ---------- Arranque ----------
function boot() {
  poll(); loadCrops(); loadYields(); drawNotif();
  if (!boot.t) boot.t = setInterval(poll, 10000);
  var v = location.hash.slice(1); if (v && $('v-' + v)) go(v);
}
document.addEventListener('visibilitychange', function () { if (!document.hidden && TOKEN) poll(); });
window.addEventListener('online', function () { if (TOKEN) poll(); });
if (NATIVE && PL('App')) {
  PL('App').addListener('backButton', function () {
    if (!$('v-resumen').classList.contains('on') && $('lg').hidden) go('resumen'); else PL('App').exitApp();
  });
  PL('App').addListener('resume', function () { if (TOKEN) poll(); });
}
if (NATIVE && PL('LocalNotifications')) PL('LocalNotifications').addListener('localNotificationActionPerformed', function () { if (TOKEN) go('alertas'); });
if ('serviceWorker' in navigator && !NATIVE && location.protocol.indexOf('http') === 0) {
  navigator.serviceWorker.register('sw.js').catch(function () {});
  navigator.serviceWorker.addEventListener('message', function (e) { if (e.data && e.data.go) go(e.data.go); });
}
applyP();
if (TOKEN && (SERVER || !NATIVE)) {
  $('lg').hidden = true;
  api('me').then(function (u) { setUser(u); boot(); }).catch(function (e) { if (e.message !== 'auth') { setLive(false); $('lg').hidden = true; boot(); } });
} else showLogin();

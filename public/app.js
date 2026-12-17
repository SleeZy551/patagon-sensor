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

var M = [], A = [], TH = {}, SI = { on: false, frost: false }, sel = 'temp', filt = 'all', CR = [], cid = null, lastA = 0, first = true, FCD = null, LASTOK = 0;
var DP = { theme: 'auto', size: 'n', view: 'cards', unit: 'C', motion: true, charts: true, ctype: 'line', sec: { sem: 1, mt: 1, chart: 1, alert: 1 }, hide: [] }, P = loadP();
// Equipo de referencia y dónde va cada sensor (el mapa y la tabla usan esto)
var SM = {
  temp: { hw: 'Teros 12', mide: 'Temperatura del suelo', donde: 'Interior' },
  hum: { hw: 'Teros 12 (FDR)', mide: 'Humedad del suelo', donde: 'Interior' },
  vie: { hw: 'Anemómetro', mide: 'Velocidad del viento', donde: 'Exterior' },
  par: { hw: 'LI-190R', mide: 'Luz para fotosíntesis (PAR)', donde: 'Interior' },
  co2: { hw: 'Sensor de CO₂', mide: 'CO₂ del aire', donde: 'Interior' },
  fol: { hw: 'Ecowitt WN35', mide: 'Humedad sobre la hoja', donde: 'Interior' },
  niv: { hw: 'Sensor de nivel', mide: 'Agua del estanque', donde: 'Estanque' }
};
var SNAME = { temp: 'Temperatura suelo', hum: 'Humedad suelo', vie: 'Viento', par: 'Luz (PAR)', co2: 'CO₂ ambiente', fol: 'Humedad foliar', niv: 'Nivel de agua' };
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
  buildSens(); segs(); if (M.length) draw(); if (FCD) drawForecast();
}
// Convierte los menús cortos (select.seg) en botones segmentados; el select sigue guardando el valor
function segs() {
  document.querySelectorAll('select.seg').forEach(function (sel) {
    if (!sel._seg) {
      var g = document.createElement('div'); g.className = 'segc'; g.setAttribute('role', 'radiogroup');
      var lab = sel.parentNode.querySelector('.fl'); if (lab) { lab.id = lab.id || 'fl-' + sel.id; g.setAttribute('aria-labelledby', lab.id); }
      sel.after(g); sel._seg = g;
      g.addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b || b.dataset.v === sel.value) return; sel.value = b.dataset.v; sel.dispatchEvent(new Event('change')); segs(); });
      g.addEventListener('keydown', function (e) {
        if (['ArrowLeft', 'ArrowRight'].indexOf(e.key) < 0) return;
        var o = Array.prototype.map.call(sel.options, function (x) { return x.value; }), i = o.indexOf(sel.value) + (e.key === 'ArrowRight' ? 1 : -1);
        if (i < 0 || i >= o.length) return; e.preventDefault(); sel.value = o[i]; sel.dispatchEvent(new Event('change')); segs(); g.querySelector('[data-v="' + o[i] + '"]').focus();
      });
    }
    sel._seg.innerHTML = Array.prototype.map.call(sel.options, function (o) { var on = o.value === sel.value; return '<button type="button" role="radio" aria-checked="' + on + '" tabindex="' + (on ? 0 : -1) + '" data-v="' + esc(o.value) + '">' + esc(o.textContent) + '</button>'; }).join('');
  });
}
function cv(id, v) { return id === 'temp' && P.unit === 'F' ? v * 1.8 + 32 : v; }
function uu(m) { return m.id === 'temp' && P.unit === 'F' ? '°F' : m.u; }
function tC(v) { return P.unit === 'F' ? Math.round(v * 1.8 + 32) + '°F' : Math.round(v) + '°'; }
function thrTxt(m) { return (Math.round(cv(m.id, m.thr) * 10) / 10) + ' ' + uu(m); }
function buildSens() { var e = $('p-sens'); if (!e || !M.length) return; e.innerHTML = M.map(function (m) { return '<label class="tile"><input type="checkbox" data-s="' + m.id + '"' + (P.hide.indexOf(m.id) < 0 ? ' checked' : '') + '><span><b>' + esc(m.n) + '</b><small>' + esc((SM[m.id] || {}).hw || '') + ' · ' + esc((SM[m.id] || {}).donde || '') + '</small></span></label>'; }).join(''); }
function f(m, v) { if (v == null) return '—'; v = cv(m.id, v); return String(m.id === 'temp' || m.id === 'hum' || m.id === 'niv' ? v.toFixed(1) : Math.round(v)).replace('.', ',') + (m.u === '%' ? '%' : ' ' + uu(m)); }

// ---------- Panel ----------
function ago(ts) {
  if (!ts) return 'sin lecturas';
  var m = Math.round((Date.now() - ts) / 6e4);
  if (m < 1) return 'recién'; if (m < 60) return 'hace ' + m + ' min';
  var h = Math.round(m / 60); if (h < 24) return 'hace ' + h + ' h';
  return 'hace ' + Math.round(h / 24) + ' d';
}
var STXT = { g: 'Normal', y: 'Aviso', r: 'Alerta', o: 'Sin datos' };
function pend() { return A.filter(function (a) { return !a.confirmed_at; }); }
function alertHTML(a, btn) {
  var d = !!a.confirmed_at;
  return '<div class="al ' + esc(a.level) + (d ? ' done' : '') + '"><div class="mk"></div><div class="x">' + esc(a.message) + '<div class="tm">' + fdt(a.created_at) + (d ? ' · confirmada' + (a.confirmed_by ? ' por ' + esc(a.confirmed_by) : '') : '') + '</div></div>' + (btn && !d && can('operador') ? '<button class="btn" data-id="' + a.id + '">Confirmar</button>' : '') + '</div>';
}
function fv(m, v) { // valor y unidad por separado para el tablero
  if (v == null) return '—';
  v = cv(m.id, v);
  var n = m.id === 'temp' || m.id === 'hum' || m.id === 'niv' ? v.toFixed(1) : String(Math.round(v));
  return n.replace('.', ',') + '<small>' + esc(uu(m)) + '</small>';
}
function drawCards() {
  var list = M.filter(function (m) { return P.hide.indexOf(m.id) < 0; });
  $('mt').innerHTML = list.map(function (m) {
    return '<button class="m ' + m.st + (m.id === sel ? ' sel' : '') + '" data-id="' + m.id + '" aria-pressed="' + (m.id === sel) + '"><span class="l">' + esc(m.n) + '</span><span class="v">' + fv(m, m.v) + '</span>' +
      '<span class="s"><span class="st ' + m.st + '">' + (m.stale && m.v != null ? 'Sin datos recientes' : STXT[m.st]) + '</span>' + (m.ts ? '<span>' + ago(m.ts) + '</span>' : '') + '</span></button>';
  }).join('') || '<p class="empty" style="padding:16px">No hay lecturas para mostrar. Elige qué sensores ver en Personalizar.</p>';
}
function drawChart() {
  var m = mm(sel) || M[0]; if (m) sel = m.id;
  if (!m || m.h.length < 2) { $('chart').innerHTML = ''; $('cyl').innerHTML = ''; $('ct').textContent = m ? m.n + ': aún no hay datos suficientes' : ''; $('ctip').textContent = ''; return; }
  var h = m.h.map(function (v) { return cv(m.id, v); }), t = m.thr !== null ? cv(m.id, m.thr) : null, mn = Math.min.apply(0, h), mx = Math.max.apply(0, h);
  if (t !== null) { mn = Math.min(mn, t); mx = Math.max(mx, t); }
  var pad = (mx - mn) * .08 || 1; mn -= pad; mx += pad;
  var r = mx - mn, Y = function (v) { return 180 - (v - mn) / r * 170; }, n = h.length, X = function (i) { return i * 600 / (n - 1); }, body;
  var pts = h.map(function (v, i) { return X(i).toFixed(1) + ',' + Y(v).toFixed(1); }).join(' ');
  if (P.ctype === 'bars') { var bw = 600 / n; body = h.map(function (v, i) { var y = Y(v); return '<rect x="' + (i * bw + bw * .18) + '" y="' + y + '" width="' + bw * .64 + '" height="' + (190 - y) + '" rx="2" fill="var(--lenga)" opacity=".8"/>'; }).join(''); }
  else body = (P.ctype === 'area' ? '<polygon fill="var(--lenga)" opacity=".14" points="' + pts + ' 600,190 0,190"/>' : '') + '<polyline fill="none" stroke="var(--lenga)" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke" points="' + pts + '"/>';
  var c = m.st === 'r' ? 'var(--alerta)' : m.st === 'y' ? 'var(--coiron)' : 'var(--lenga)';
  $('chart').innerHTML = (t !== null ? '<line x1="0" x2="600" y1="' + Y(t) + '" y2="' + Y(t) + '" stroke="var(--alerta)" stroke-width="1.5" stroke-dasharray="6 5" vector-effect="non-scaling-stroke"/>' : '') + body +
    '<line id="cx" x1="0" x2="0" y1="0" y2="190" stroke="var(--muted)" stroke-width="1" vector-effect="non-scaling-stroke" visibility="hidden"/>' +
    '<circle cx="' + X(n - 1) + '" cy="' + Y(h[n - 1]) + '" r="5" fill="' + c + '" vector-effect="non-scaling-stroke"/>';
  $('chart').setAttribute('aria-label', m.n + ': últimas ' + n + ' lecturas, entre ' + Math.min.apply(0, h).toFixed(1) + ' y ' + Math.max.apply(0, h).toFixed(1) + ' ' + uu(m));
  var hmax = Math.max.apply(0, h), hmin = Math.min.apply(0, h), P2 = function (v) { return (Y(v) / 190 * 100).toFixed(1) + '%'; };
  $('cyl').innerHTML = '<span style="top:' + P2(hmax) + '">' + String(Math.round(hmax * 10) / 10).replace('.', ',') + ' ' + esc(uu(m)) + '</span><span style="top:' + P2(hmin) + '">' + (Math.round(hmin * 10) / 10) + ' ' + esc(uu(m)) + '</span>' +
    (t !== null ? '<span class="t" style="top:' + P2(t) + '">Umbral ' + (Math.round(t * 10) / 10) + '</span>' : '');
  $('ct').textContent = m.n;
  $('ctip').textContent = 'Ahora ' + f(m, m.v);
  drawChart.m = m; drawChart.h = h; drawChart.X = X;
}
function chartPoint(e) {
  var m = drawChart.m, h = drawChart.h; if (!m || !h) return;
  var r = $('chart').getBoundingClientRect(), x = (e.touches ? e.touches[0].clientX : e.clientX) - r.left;
  var i = Math.max(0, Math.min(h.length - 1, Math.round(x / r.width * (h.length - 1)))), ln = $('cx');
  if (ln) { ln.setAttribute('x1', drawChart.X(i)); ln.setAttribute('x2', drawChart.X(i)); ln.setAttribute('visibility', 'visible'); }
  var back = h.length - 1 - i;
  $('ctip').textContent = (back ? back + ' lectura' + (back > 1 ? 's' : '') + ' atrás: ' : 'Ahora ') + (Math.round(h[i] * 10) / 10).toString().replace('.', ',') + ' ' + uu(m);
}
function chartLeave() { var ln = $('cx'); if (ln) ln.setAttribute('visibility', 'hidden'); var m = drawChart.m; if (m) $('ctip').textContent = 'Ahora ' + f(m, m.v); }
$('chart').addEventListener('pointermove', chartPoint); $('chart').addEventListener('pointerdown', chartPoint); $('chart').addEventListener('pointerleave', chartLeave);

var HERO = {
  g: ['i-ok', 'Todo en orden', 'Todas las variables están dentro de rango. No necesitas hacer nada.'],
  y: ['i-warn', 'Revisa esto', ''], r: ['i-stop', 'Actúa ahora', ''], o: ['i-off', 'Sin datos recientes', 'Los sensores no han enviado lecturas en las últimas horas. Revisa la conexión y la batería.']
};
function drawSem() {
  var w = 'g', m0 = null, live = M.filter(function (m) { return !m.stale; });
  live.forEach(function (m) { if (m.st === 'r' && w !== 'r') { w = 'r'; m0 = m; } else if (m.st === 'y' && w === 'g') { w = 'y'; m0 = m; } });
  if (M.length && !live.length) w = 'o';
  var H = HERO[w];
  $('hero').className = 'hero ' + w;
  $('sd').innerHTML = '<use href="#' + H[0] + '"/>';
  $('sb').textContent = !M.length ? 'Conectando…' : H[1];
  var extra = m0 ? m0.msg + ' (' + m0.n.toLowerCase() + ': ' + f(m0, m0.v) + ').' : H[2];
  var more = live.filter(function (m) { return m !== m0 && m.st !== 'g'; }).length;
  if (m0 && more) extra += ' Hay ' + more + ' variable' + (more > 1 ? 's' : '') + ' más con aviso.';
  $('ss').textContent = M.length ? extra : '';
  var stale = M.filter(function (m) { return m.stale; }).length, last = Math.max.apply(0, M.map(function (m) { return m.ts || 0; }).concat([0]));
  var meta = [];
  if (last) meta.push('Última lectura ' + ago(last));
  if (stale && w !== 'o') meta.push(stale + ' sensor' + (stale > 1 ? 'es' : '') + ' sin datos recientes');
  var p = pend().length; if (p) meta.push(p + ' alerta' + (p > 1 ? 's' : '') + ' por confirmar');
  $('heroMeta').innerHTML = meta.map(esc).map(function (x) { return '<span>' + x + '</span>'; }).join('') + (SI.on ? '<span class="pill">Datos de demostración</span>' : '');
}
function drawTables() {
  $('tb').innerHTML = M.map(function (m) {
    var d = SM[m.id] || {}, c = m.st;
    return '<tr><td><b>' + esc(d.hw || m.src) + '</b></td><td>' + esc(d.mide || m.n) + '</td><td>' + esc(d.donde || '') + '</td><td>' + (m.v != null ? '<span class="num">' + f(m, m.v) + '</span><span class="sub">' + ago(m.ts) + '</span>' : 'Nunca ha enviado datos') + '</td><td><span class="st ' + c + '">' + (m.stale && m.v != null ? 'Sin datos recientes' : STXT[c]) + '</span></td></tr>';
  }).join('');
  var p = pend();
  $('ra').innerHTML = p.length ? p.slice(0, 3).map(function (a) { return alertHTML(a, false); }).join('') : '<p class="empty">No hay alertas pendientes.</p>';
  var n = A.filter(function (a) { return filt === 'all' || !a.confirmed_at; });
  $('la').innerHTML = n.length ? n.map(function (a) { return alertHTML(a, true); }).join('') : '<p class="empty">' + (filt === 'pend' ? 'No hay alertas pendientes. Cuando un sensor pase un umbral, aparecerá aquí.' : 'Todavía no hay alertas en este invernadero.') + '</p>';
  $('bd').textContent = p.length; $('bd').setAttribute('data-n', p.length);
  $('aall').hidden = !p.length;
}
function setLive(on) {
  var e = $('live');
  e.className = 'live' + (!on ? ' off' : SI.on ? ' sim' : '');
  e.textContent = !on ? 'Sin conexión' : SI.on ? 'Demostración' : 'En vivo';
  $('off').hidden = on;
  if (!on) { var t = new Date(LASTOK); $('offtxt').textContent = LASTOK ? 'Sin conexión. Mostrando los datos guardados ' + (fdt(LASTOK).indexOf('Hoy') === 0 ? 'a las ' + p2(t.getHours()) + ':' + p2(t.getMinutes()) : 'el ' + fdt(LASTOK)) + '.' : 'Sin conexión con el servidor. Reintentando…'; }
}
function draw() {
  drawCards(); drawChart(); drawSem(); drawTables(); drawOnb();
  $('frost').hidden = !(SI.on && can('admin'));
  $('frost').textContent = SI.frost ? 'Volver a lecturas normales' : 'Simular helada';
  if (window.drawMap) drawMap();
}
function fillT() { ['temp', 'hum', 'vie', 'niv'].forEach(function (k) { $('t-' + k).value = TH[k]; }); }
function sensorOptions() {
  var o = M.map(function (m) { return '<option value="' + m.id + '">' + esc(m.n) + ' (' + esc(m.u) + ')</option>'; }).join('');
  var a = $('msel').value, b = $('hs').value;
  $('msel').innerHTML = o; $('hs').innerHTML = o;
  if (mm(a)) $('msel').value = a;
  $('hs').value = mm(b) ? b : mm('niv') ? 'niv' : (M[0] || {}).id;
}
function applyState(s) {
  M = s.sensors; A = s.alerts; TH = s.settings; SI = s.sim;
  if (s.farm) setFarm(s.farm);
  if (s.user) { s.user.farm = s.farm; setUser(s.user); }
}
// Guarda el último estado para mostrarlo sin conexión
function cacheKey() { return 'ps-cache-' + (ME ? ME.farm_id : 'x'); }
function loadCache() { try { var c = JSON.parse(LS.get(cacheKey()) || 'null'); if (c && c.s && c.s.sensors) { LASTOK = c.at; applyState(c.s); draw(); return true; } } catch (e) {} return false; }

async function poll() {
  if (!TOKEN) return;
  try {
    var s = await api('state');
    applyState(s);
    var mx = A.reduce(function (a, x) { return Math.max(a, x.id); }, 0);
    if (first) { fillT(); buildSens(); sensorOptions(); $('simon').checked = !!SI.on; }
    else {
      if ($('msel').options.length !== M.length) { sensorOptions(); buildSens(); }
      A.filter(function (x) { return x.id > lastA && !x.confirmed_at; }).slice(0, 2).forEach(function (x) { toast((x.level === 'r' ? 'Alerta: ' : 'Aviso: ') + x.message); });
    }
    lastA = mx; first = false; LASTOK = Date.now(); setLive(true); draw();
    LS.set(cacheKey(), JSON.stringify({ at: LASTOK, s: s }));
    if (NATIVE) runnerConfig();
  } catch (e) {
    if (e.message === 'auth') return;
    if (!M.length) loadCache();
    setLive(false);
  }
}

// ---------- Primeros pasos (cuentas nuevas) ----------
var USERS_N = 0, NOTIF_ON = null;
function drawOnb() {
  var box = $('onb');
  if (!ME || !can('admin') || LS.get('ps-onb-' + ME.farm_id) === 'x') { box.hidden = true; return; }
  var steps = [
    [!SI.on, 'Conecta tus sensores', 'Copia la clave de sensores en tu equipo y apaga los datos de demostración.', 'Ver clave', 'psens'],
    [LS.get('ps-sens-' + ME.farm_id) === '1', 'Marca los sensores que tienes', 'Así el panel muestra solo lo que mides de verdad.', 'Elegir sensores', 'fsens'],
    [CR.length > 0, 'Registra tu primer cultivo', 'Anota qué plantaste para seguir su crecimiento.', 'Crear cultivo', 'cultivo'],
    [NOTIF_ON === true, 'Activa las notificaciones', 'Te avisamos de heladas y alertas rojas aunque no tengas la app abierta.', 'Activar', 'non'],
    [USERS_N > 1, 'Suma a tu equipo', 'Crea cuentas para quienes trabajan contigo.', 'Agregar persona', 'nu']
  ];
  var done = steps.filter(function (x) { return x[0]; }).length;
  if (done === steps.length) { box.hidden = true; return; }
  box.hidden = false;
  var next = steps.filter(function (x) { return !x[0]; })[0];
  $('onbp').textContent = done + ' de ' + steps.length + ' listos';
  $('onbbar').style.width = (done / steps.length * 100) + '%';
  $('onbnext').innerHTML = '<div><b>' + next[1] + '</b><span>' + next[2] + '</span></div><button class="btn pri" data-onb="' + next[4] + '">' + next[3] + '</button>';
  $('onbl').innerHTML = steps.map(function (x) {
    return '<li class="' + (x[0] ? 'done' : '') + '"><span class="ck">' + (x[0] ? '<svg><use href="#i-check"/></svg>' : '') + '</span><div><b>' + x[1] + '</b><span>' + x[2] + '</span></div></li>';
  }).join('');
}
$('onb').addEventListener('click', function (e) {
  var b = e.target.closest('[data-onb]'); if (!b) return;
  var t = b.dataset.onb;
  if (t === 'cultivo') { go('cultivo'); setTimeout(function () { $('nn').focus(); }, 100); return; }
  go('ajustes');
  setTimeout(function () { var el = $(t); if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); if (el.focus) el.focus(); } }, 150);
});
$('onbx').onclick = function () { LS.set('ps-onb-' + ME.farm_id, 'x'); $('onb').hidden = true; toast('Puedes seguir configurando desde Ajustes'); };

// ---------- Navegación ----------
var MORE = ['mapa', 'historial', 'cultivo', 'personalizar', 'ajustes'];
function go(v) {
  var b = document.querySelector('nav button[data-v="' + v + '"]'); if (!b) return;
  closeMore();
  document.querySelectorAll('nav button,.view').forEach(function (x) { x.classList.remove('on'); });
  b.classList.add('on'); $('v-' + v).classList.add('on'); $('ttl').textContent = b.dataset.t; window.scrollTo(0, 0);
  $('morebtn').classList.toggle('on', MORE.indexOf(v) >= 0);
  if (v === 'historial') loadHist();
  if (v === 'mapa' && window.drawMap) drawMap();
  if (v === 'pronostico' && (!FCD || Date.now() - FCD.got > 15 * 6e4)) loadForecast();
  if (v === 'ajustes') loadAdmin();
  if (location.hash !== '#' + v) history.replaceState(null, '', '#' + v);
}
function closeMore() { $('more').hidden = true; $('morebtn').setAttribute('aria-expanded', 'false'); }
document.querySelectorAll('nav button[data-v]').forEach(function (b) { b.onclick = function () { go(b.dataset.v); }; });
$('morebtn').onclick = function () { var o = $('more').hidden; $('more').hidden = !o; this.setAttribute('aria-expanded', String(o)); if (o) $('more').querySelector('button').focus(); };
$('more').addEventListener('click', function (e) { var b = e.target.closest('[data-go]'); if (b) go(b.dataset.go); else if (e.target === this) closeMore(); });
document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('more').hidden) { closeMore(); $('morebtn').focus(); } });
document.addEventListener('click', function (e) { var b = e.target.closest('.ph [data-go]'); if (b) go(b.dataset.go); });
$('who').onclick = function () { go('ajustes'); };
$('subnav').addEventListener('click', function (e) { var b = e.target.closest('[data-to]'); if (!b) return; var t = $(b.dataset.to); if (t) { t.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); var h = t.querySelector('h3'); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); } } });

$('mt').addEventListener('click', function (e) { var b = e.target.closest('.m'); if (b) { sel = b.dataset.id; draw(); } });
document.addEventListener('click', function (e) {
  var b = e.target.closest('.al button'); if (!b) return;
  busy(b, true);
  api('alerts/' + b.dataset.id, { method: 'PATCH' }).then(function () { toast('Alerta confirmada'); return poll(); }).catch(fail);
});
$('aall').onclick = function () { api('alerts/confirm-all', { method: 'POST' }).then(function (r) { toast(r.n + ' alertas confirmadas'); poll(); }).catch(fail); };
document.querySelectorAll('.chips .chip[data-f]').forEach(function (b) { b.onclick = function () { filt = b.dataset.f; document.querySelectorAll('.chips .chip[data-f]').forEach(function (x) { x.classList.toggle('on', x === b); }); drawTables(); }; });
$('frost').onclick = function () { api('sim', { method: 'PUT', body: { frost: !SI.frost } }).then(function (s) { SI = s; toast(SI.frost ? 'Simulando helada y viento fuerte. Las lecturas cambian en los próximos minutos.' : 'Lecturas de demostración normales'); draw(); }).catch(fail); };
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
  $('fcinfo').textContent = 'Pronóstico de 7 días para ' + d.place + ', actualizado a las ' + p2(up.getHours()) + ':' + p2(up.getMinutes()) + (d.stale ? '. Sin conexión: se muestra el último disponible.' : '.');
  var c = d.current;
  $('fcnow').hidden = !c;
  if (c) $('fcnow').innerHTML = '<div class="ic" aria-hidden="true">' + c.icon + '</div><div><div class="mt">Ahora en ' + esc(d.place) + '</div><div class="tp">' + tC(c.temp) + '</div></div><div class="mt">' + esc(c.text) + '<br>Viento ' + c.wind + ' km/h<br>Humedad ' + Math.round(c.hum) + '%</div>';
  $('fc').innerHTML = d.days.map(function (x) {
    return '<div class="d ' + (x.level !== 'g' ? x.level : '') + '"><div class="dh"><span class="dl">' + esc(x.label) + '</span><span class="ic" aria-hidden="true">' + x.icon + '</span></div>' +
      '<div class="tt"><span class="mn">' + tC(x.min) + '</span><span class="sep">/</span>' + tC(x.max) + '</div>' +
      '<div>' + esc(x.text) + '</div>' +
      '<div class="mx"><span>Viento ' + x.wind + ' km/h' + (x.gust ? ', ráfagas ' + x.gust : '') + '</span><span>Lluvia ' + String(x.rain).replace('.', ',') + ' mm' + (x.prob != null ? ' (' + x.prob + '%)' : '') + '</span></div>' +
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
    drawFicha(); drawOnb();
  } catch (e) { fail(e); }
}
function drawFicha() {
  var c = CR.filter(function (x) { return x.id == cid; })[0];
  $('v-cultivo').classList.toggle('nocrops', !CR.length);
  if (!c) { $('ficha').innerHTML = '<div class="emptycard"><p>Aún no hay cultivos en este invernadero. Registra lo que plantaste para seguir su altura y ancho semana a semana.</p>' + (can('operador') ? '<button class="btn pri" id="firstcrop">Crear mi primer cultivo</button>' : '') + '</div>'; return; }
  var ms = c.meas, l = ms[ms.length - 1], p = ms[ms.length - 2], age = Math.max(0, Math.floor((Date.now() - new Date(c.planted + 'T12:00:00')) / 864e5));
  $('ficha').innerHTML = '<div style="font-size:34px">' + (EMO[c.type] || '🌱') + '</div><b>' + esc(c.name) + '</b><div style="color:var(--muted);font-size:12px">' + esc(c.system || '') + ' · ' + esc(c.zone || '') + ' · ' + age + ' días desde siembra</div>' +
    (l ? '<div style="margin:6px 0">Última medida (' + l.d + '): altura <b>' + l.h + ' cm</b>, ancho <b>' + l.w + ' cm</b>' + (p ? ' <span style="color:var(--green)">(' + (l.h >= p.h ? '+' : '') + (Math.round((l.h - p.h) * 10) / 10) + ' cm de altura)</span>' : '') + '</div>' : '<div style="margin:6px 0;color:var(--muted)">Sin medidas aún.</div>') +
    ms.slice(-5).reverse().map(function (x) { return '<div style="color:var(--muted);font-size:12px">' + x.d + ' · ' + x.h + ' × ' + x.w + ' cm</div>'; }).join('');
}
$('cs').onchange = function () { cid = +this.value; drawFicha(); };
$('ficha').addEventListener('click', function (e) { if (e.target.id === 'firstcrop') { $('newcrop').scrollIntoView({ behavior: 'smooth', block: 'center' }); $('nn').focus(); } });
$('hadd').onclick = function () { var h = parseFloat($('hh').value), w = parseFloat($('hw').value); if (!cid || isNaN(h) || isNaN(w)) { toast('Elige un cultivo y escribe altura y ancho'); return; } api('crops/' + cid + '/measurements', { method: 'POST', body: { height: h, width: w } }).then(function () { $('hh').value = ''; $('hw').value = ''; toast('Medida registrada'); loadCrops(); }).catch(fail); };
$('carc').onclick = function () { if (cid && confirm('¿Archivar este cultivo? Sus datos se conservan.')) api('crops/' + cid, { method: 'PATCH' }).then(function () { toast('Cultivo archivado'); loadCrops(); }).catch(fail); };
$('nadd').onclick = function () { var n = $('nn').value.trim(); if (!n) { toast('Escribe un nombre'); return; } api('crops', { method: 'POST', body: { name: n, type: $('ntp').value, system: $('nsy').value, zone: $('nzo').value } }).then(function (r) { $('nn').value = ''; cid = r.id; toast('Cultivo creado'); loadCrops(); }).catch(fail); };
async function loadYields() {
  try {
    var Y = await api('yields'); $('bars').hidden = !Y.length; $('bars0').hidden = !!Y.length;
    var top = Math.max.apply(0, Y.map(function (y) { return y.kg; }).concat([2])) * 1.1, sp = 280 / Math.max(Y.length, 1), bw = Math.min(45, sp * .7);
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
    SKEY = r[0].key; $('knew').hidden = r[0].fixed; drawKey(); drawUsers(r[1]); USERS_N = r[1].length; drawOnb();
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
    var ini = u.name.split(/\s+/).map(function (x) { return x[0]; }).join('').slice(0, 2).toUpperCase();
    return '<div class="ul" data-u="' + u.id + '"><span class="av" aria-hidden="true">' + esc(ini) + '</span><div class="nm"><b>' + esc(u.name) + '</b>' + (me ? ' (tú)' : '') + '<small>@' + esc(u.username) + '</small></div>' +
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
  var on = await pushState(); NOTIF_ON = on; drawOnb();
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
  $('farmfoot').innerHTML = '<b>' + esc(f.name) + '</b>' + esc(f.place) + ', Magallanes';
  document.title = f.name + ' — Patagón Sensor';
}
function setUser(u) {
  ME = u; document.documentElement.dataset.role = u.role;
  if (u.farm) setFarm(u.farm);
  $('who').querySelector('span').textContent = u.name.split(' ')[0];
  LS.set('ps-me', JSON.stringify(u));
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
  $('lg').classList.remove('chg'); $('lg').hidden = false; $('who').querySelector('span').textContent = ''; LS.del('ps-me');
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
  var on = FARM.sensors || Object.keys(SM);
  $('fsens').innerHTML = Object.keys(SM).map(function (id) { return '<label class="tile"><input type="checkbox" data-fs="' + id + '"' + (on.indexOf(id) >= 0 ? ' checked' : '') + '><span><b>' + esc(SNAME[id]) + '</b><small>' + esc(SM[id].hw) + ' · ' + esc(SM[id].donde) + '</small></span></label>'; }).join('');
  if ($('fplace').value === '__otra') { $('flat').value = FARM.lat; $('flon').value = FARM.lon; }
  document.querySelectorAll('.fll').forEach(function (x) { x.hidden = $('fplace').value !== '__otra'; });
}
$('fplace').onchange = function () { var o = this.value === '__otra'; document.querySelectorAll('.fll').forEach(function (x) { x.hidden = !o; }); };
$('fsave').onclick = function () {
  var b = Object.assign({ name: $('fname').value.trim() }, locBody($('fplace'), $('flat'), $('flon')));
  if (b.place === FARM.place && $('fplace').value !== '__otra') delete b.place;
  b.sensors = Array.prototype.map.call(document.querySelectorAll('[data-fs]:checked'), function (x) { return x.dataset.fs; });
  if (!b.sensors.length) { toast('Deja al menos un sensor marcado'); return; }
  api('farm', { method: 'PUT', body: b }).then(function (f) { setFarm(f); FCD = null; LS.set('ps-sens-' + ME.farm_id, '1'); toast('Invernadero guardado'); poll(); }).catch(fail);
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
  api('me').then(function (u) { setUser(u); boot(); }).catch(function (e) {
    if (e.message === 'auth') return;
    try { var u = JSON.parse(LS.get('ps-me') || 'null'); if (u) setUser(u); } catch (x) {}
    $('lg').hidden = true; loadCache(); setLive(false); boot();
  });
} else showLogin();

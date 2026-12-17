// Mapa del invernadero (usa M, SM, f, esc, ago, thrTxt, STXT de app.js).
// El plano se dibuja al tamaño real del contenedor: el invernadero ocupa todo el ancho
// y los puntos de los sensores mantienen su tamaño en pantalla (horizontal en escritorio, vertical en celular).
var POS = { temp: [0.18, 0.26], hum: [0.18, 0.72], par: [0.46, 0.2], co2: [0.46, 0.66], fol: [0.76, 0.2], niv: [0.8, 0.7] };
// En pantallas angostas, dos columnas para que las etiquetas no se monten
var POSN = { temp: [0.27, 0.14], hum: [0.73, 0.14], par: [0.27, 0.46], co2: [0.73, 0.46], fol: [0.27, 0.78], niv: [0.73, 0.78] };
var mselId = null;
function drawMap() {
  var el = document.getElementById('map'); if (!el) return;
  var W = Math.round(el.parentNode.clientWidth || 0);
  if (!W) return; // vista oculta: se dibuja al abrirla
  var narrow = W < 560, H = Math.round(narrow ? Math.min(W * 1.45, 620) : Math.min(Math.max(420, W * 0.5), 560));
  el.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
  el.setAttribute('width', W); el.setAttribute('height', H);
  var pad = 12, outH = narrow ? 72 : 84, gx = pad, gy = pad, gw = W - pad * 2, gh = H - outH - pad * 3;
  var inside = M.filter(function (m) { return m.id !== 'vie'; }), w = 'g';
  inside.forEach(function (m) { if (m.st === 'r') w = 'r'; else if (m.st === 'y' && w === 'g') w = 'y'; });
  var s = '<rect class="zone ' + w + '" x="' + gx + '" y="' + gy + '" width="' + gw + '" height="' + gh + '" rx="16"/>' +
    '<text class="zl" x="' + (gx + 16) + '" y="' + (gy + 28) + '">Invernadero</text>';
  // canaletas de cultivo
  // en celular van entre las filas de sensores; en escritorio, a lo largo del invernadero
  (narrow ? [0.35, 0.67] : [0.06, 0.44, 0.92]).forEach(function (fy) {
    var ry = gy + 40 + (gh - 72) * fy;
    s += '<rect class="nft" x="' + (gx + 18) + '" y="' + (ry - 5) + '" width="' + (narrow ? gw - 36 : gw * 0.62) + '" height="10" rx="5"/>';
  });
  var P = function (id) { var p = (narrow ? POSN : POS)[id]; return [gx + gw * p[0], gy + 40 + (gh - 72) * p[1]]; };
  if (M.some(function (m) { return m.id === 'niv'; })) {
    var t = P('niv'), tw = Math.min(130, gw * 0.34), th = 92;
    s += '<rect class="tank" x="' + (t[0] - tw / 2) + '" y="' + (t[1] - 26) + '" width="' + tw + '" height="' + th + '" rx="12"/>';
  }
  var oy = gy + gh + pad;
  s += '<rect class="out" x="' + gx + '" y="' + oy + '" width="' + gw + '" height="' + outH + '" rx="12"/><text class="zl" x="' + (gx + 16) + '" y="' + (oy + 28) + '">Exterior</text>';
  if (!mselId || !M.some(function (m) { return m.id === mselId; })) mselId = M.length ? M[0].id : null;
  M.forEach(function (m) {
    var p = m.id === 'vie' ? [gx + gw * (narrow ? 0.72 : 0.78), oy + outH / 2 - 6] : P(m.id); if (!p) return;
    var val = m.v != null ? f(m, m.v) : 'Sin datos';
    s += '<g class="mk ' + m.st + (m.id === mselId ? ' sel' : '') + '" data-id="' + m.id + '" tabindex="0" role="button" aria-label="' + esc(m.n) + ': ' + val + ', ' + STXT[m.st] + '">' +
      '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="30" fill="transparent"/>' +
      (m.st === 'r' ? '<circle class="ring pulse" cx="' + p[0] + '" cy="' + p[1] + '" r="12"/>' : '') +
      '<circle class="ring" cx="' + p[0] + '" cy="' + p[1] + '" r="17"/><circle class="c" cx="' + p[0] + '" cy="' + p[1] + '" r="11"/>' +
      '<text class="sv" x="' + p[0] + '" y="' + (p[1] + 32) + '">' + esc(val) + '</text>' +
      '<text class="sl" x="' + p[0] + '" y="' + (p[1] + 49) + '">' + esc(m.n) + '</text></g>';
  });
  el.innerHTML = s; drawDetail();
}
function drawDetail() {
  var m = M.filter(function (x) { return x.id === mselId; })[0], d = $('md');
  if (!m) { d.innerHTML = '<h3>Sensor</h3><p>Este invernadero aún no tiene sensores.</p>'; return; }
  var meta = SM[m.id] || {};
  d.innerHTML = '<div class="mdl"><h3>' + esc(m.n) + '</h3><div class="big">' + (m.v != null ? f(m, m.v) : '—') + '</div><span class="st ' + m.st + '">' + (m.stale && m.v != null ? 'Sin datos recientes' : STXT[m.st]) + '</span></div><div class="mdr">' +
    '<p>' + (m.ts ? 'Última lectura ' + ago(m.ts) : 'Nunca ha enviado datos') + '</p>' +
    '<p>Equipo: ' + esc(meta.hw || m.src) + '</p><p>Dónde: ' + esc(meta.donde || '') + '</p>' +
    (m.thr !== null ? '<p>Umbral de alerta: ' + thrTxt(m) + '</p>' : '') +
    (m.stale ? '<p>Revisa la batería y la conexión del sensor.</p>' : '') + '</div>';
}
function pickSensor(e) {
  var g = e.target.closest('.mk'); if (!g) return;
  if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault(); mselId = g.dataset.id; drawMap();
  var n = document.querySelector('#map .mk[data-id="' + mselId + '"]'); if (n && e.type === 'keydown') n.focus();
}
$('map').addEventListener('click', pickSensor); $('map').addEventListener('keydown', pickSensor);
var mapRT; window.addEventListener('resize', function () { clearTimeout(mapRT); mapRT = setTimeout(drawMap, 120); });
drawMap();

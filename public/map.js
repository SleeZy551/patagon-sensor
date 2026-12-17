// Mapa del invernadero: plano con los sensores que tiene este invernadero (usa M, SM, f, esc, ago, thrTxt de app.js)
var POS = { temp: [120, 120], hum: [120, 205], par: [300, 92], co2: [300, 215], fol: [470, 150], niv: [470, 258], vie: [560, 338] };
var mselId = null;
function drawMap() {
  var el = document.getElementById('map'); if (!el) return;
  var inside = M.filter(function (m) { return m.id !== 'vie'; }), w = 'g';
  inside.forEach(function (m) { if (m.st === 'r') w = 'r'; else if (m.st === 'y' && w === 'g') w = 'y'; });
  var s = '<rect class="zone ' + w + '" x="24" y="40" width="592" height="262" rx="18"/>' +
    '<text class="zl" x="44" y="72">Invernadero</text>';
  for (var r = 0; r < 4; r++) s += '<rect class="nft" x="54" y="' + (100 + r * 44) + '" width="356" height="12" rx="6"/>';
  if (M.some(function (m) { return m.id === 'niv'; })) s += '<rect class="tank" x="430" y="236" width="80" height="52" rx="10"/>';
  s += '<rect class="out" x="24" y="318" width="592" height="46" rx="12"/><text class="zl" x="44" y="348">Exterior</text>';
  if (!mselId || !M.some(function (m) { return m.id === mselId; })) mselId = M.length ? M[0].id : null;
  M.forEach(function (m) {
    var p = POS[m.id]; if (!p) return;
    s += '<g class="mk ' + m.st + (m.id === mselId ? ' sel' : '') + '" data-id="' + m.id + '" tabindex="0" role="button" aria-label="' + esc(m.n) + ': ' + (m.v != null ? f(m, m.v) : 'sin datos') + ', ' + STXT[m.st] + '">' +
      '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="26" fill="transparent"/>' +
      (m.st === 'r' ? '<circle class="ring pulse" cx="' + p[0] + '" cy="' + p[1] + '" r="13"/>' : '') +
      '<circle class="ring" cx="' + p[0] + '" cy="' + p[1] + '" r="19"/><circle class="c" cx="' + p[0] + '" cy="' + p[1] + '" r="13"/>' +
      '<text class="sl" x="' + p[0] + '" y="' + (p[1] + (m.id === 'niv' ? 50 : 34)) + '">' + esc(m.n) + (m.v != null ? ': ' + f(m, m.v) : '') + '</text></g>';
  });
  el.innerHTML = s; drawDetail();
}
function drawDetail() {
  var m = M.filter(function (x) { return x.id === mselId; })[0], d = $('md');
  if (!m) { d.innerHTML = '<h3>Sensor</h3><p>Este invernadero aún no tiene sensores.</p>'; return; }
  var meta = SM[m.id] || {};
  d.innerHTML = '<h3>' + esc(m.n) + '</h3><div class="big">' + (m.v != null ? f(m, m.v) : '—') + '</div><span class="st ' + m.st + '">' + (m.stale && m.v != null ? 'Sin datos recientes' : STXT[m.st]) + '</span>' +
    '<p>' + (m.ts ? 'Última lectura ' + ago(m.ts) : 'Nunca ha enviado datos') + '</p>' +
    '<p>Equipo: ' + esc(meta.hw || m.src) + '</p><p>Dónde: ' + esc(meta.donde || '') + '</p>' +
    (m.thr !== null ? '<p>Umbral de alerta: ' + thrTxt(m) + '</p>' : '') +
    (m.stale ? '<p>Revisa la batería y la conexión del sensor.</p>' : '');
}
function pickSensor(e) {
  var g = e.target.closest('.mk'); if (!g) return;
  if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault(); mselId = g.dataset.id; drawMap();
  var n = document.querySelector('#map .mk[data-id="' + mselId + '"]'); if (n && e.type === 'keydown') n.focus();
}
$('map').addEventListener('click', pickSensor); $('map').addEventListener('keydown', pickSensor);
drawMap();

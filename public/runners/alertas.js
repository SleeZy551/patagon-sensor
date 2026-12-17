// Se ejecuta en Android en segundo plano (plugin Background Runner), aunque la app esté cerrada.
// Cada ~15 minutos pregunta al servidor si hay alertas nuevas y muestra una notificación.
// Aquí no hay DOM ni localStorage: se usa CapacitorKV y CapacitorNotifications.

addEventListener('configure', function (resolve, reject, args) {
  try {
    CapacitorKV.set('server', String(args.server || ''));
    CapacitorKV.set('token', String(args.token || ''));
    if (args.last) {
      var prev = +((CapacitorKV.get('last') || {}).value || 0);
      if (+args.last > prev) CapacitorKV.set('last', String(args.last));
    }
    resolve();
  } catch (e) { reject(e); }
});

addEventListener('checkAlerts', function (resolve, reject) {
  var server = (CapacitorKV.get('server') || {}).value;
  var token = (CapacitorKV.get('token') || {}).value;
  var last = +((CapacitorKV.get('last') || {}).value || 0);
  if (!server || !token) { resolve(); return; }
  fetch(server + '/api/alerts/new?after=' + last, { method: 'GET', headers: { Authorization: 'Bearer ' + token } })
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function (d) {
      var list = (d.alerts || []).filter(function (a) { return a.id > last; });
      if (list.length) {
        var reds = list.filter(function (a) { return a.level === 'r'; });
        var top = reds[0] || list[0];
        CapacitorNotifications.schedule([{
          id: 7000 + (top.id % 1000),
          title: (top.level === 'r' ? '🚨 ' : '⚠️ ') + 'Patagón Sensor' + (list.length > 1 ? ' · ' + list.length + ' alertas nuevas' : ''),
          body: top.message,
          autoCancel: true
        }]);
      }
      if (d.last && d.last > last) CapacitorKV.set('last', String(d.last));
      resolve();
    })
    .catch(function (e) { console.error('alertas: ' + e.message); resolve(); });
});

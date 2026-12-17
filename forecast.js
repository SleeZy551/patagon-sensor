// Pronóstico real desde Open-Meteo (gratis, sin clave) + recomendaciones para el invernadero.
const LAT = +(process.env.LAT || -53.1638);
const LON = +(process.env.LON || -70.9171);
const PLACE = process.env.PLACE || 'Punta Arenas';
const TZ = process.env.APP_TZ || 'America/Punta_Arenas';
const BASE = process.env.FORECAST_URL || 'https://api.open-meteo.com/v1/forecast';
const TTL = 30 * 60 * 1000;

const DAILY = ['weather_code', 'temperature_2m_max', 'temperature_2m_min', 'precipitation_sum',
  'precipitation_probability_max', 'wind_speed_10m_max', 'wind_gusts_10m_max'];
const CURRENT = ['temperature_2m', 'relative_humidity_2m', 'wind_speed_10m', 'weather_code'];

// Códigos WMO -> texto e ícono
function sky(code) {
  if (code === 0) return ['Despejado', '☀️'];
  if (code <= 2) return ['Parcialmente nublado', '⛅'];
  if (code === 3) return ['Nublado', '☁️'];
  if (code === 45 || code === 48) return ['Niebla', '🌫️'];
  if (code >= 51 && code <= 57) return ['Llovizna', '🌦️'];
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return ['Lluvia', '🌧️'];
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return ['Nieve', '❄️'];
  if (code >= 95) return ['Tormenta', '⛈️'];
  return ['Variable', '🌤️'];
}

// Reglas simples y explicables para la persona que cuida el cultivo
function advise(d) {
  const tips = [];
  let level = 'g';
  if (d.min <= -2) { tips.push('Helada fuerte: activa la calefacción desde la tarde anterior y cubre las plantas más expuestas.'); level = 'r'; }
  else if (d.min <= 0) { tips.push('Riesgo de helada: cierra el invernadero temprano y revisa la calefacción.'); level = 'y'; }
  if (d.gust >= 70) { tips.push('Ráfagas muy fuertes: fija cubiertas y puertas, y evita abrir ventilaciones.'); level = 'r'; }
  else if (d.wind >= 40 || d.gust >= 55) { tips.push('Viento fuerte: revisa la estructura y amarra las cubiertas.'); if (level === 'g') level = 'y'; }
  if (d.snow) { tips.push('Nieve: retira la acumulación del techo para que no se dañe la estructura.'); if (level === 'g') level = 'y'; }
  if (d.rain >= 10) { tips.push('Lluvia abundante: revisa filtraciones y el drenaje alrededor del invernadero.'); if (level === 'g') level = 'y'; }
  if (d.max >= 22) tips.push('Día cálido: ventila al mediodía para que no suba demasiado la temperatura.');
  if (!tips.length) tips.push(d.max >= 12 ? 'Buen día: aprovecha de ventilar unas horas al mediodía.' : 'Día tranquilo: mantén la rutina de riego y revisión de sensores.');
  return { level, tips };
}

const DAYS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
function label(iso, i) {
  if (i === 0) return 'Hoy';
  if (i === 1) return 'Mañana';
  const d = new Date(iso + 'T12:00:00Z');
  return DAYS[d.getUTCDay()] + ' ' + iso.slice(8) + '/' + iso.slice(5, 7);
}

function parse(j) {
  const D = j.daily;
  if (!D || !Array.isArray(D.time)) throw new Error('respuesta sin datos diarios');
  const days = D.time.map((t, i) => {
    const code = D.weather_code[i];
    const [text, icon] = sky(code);
    const d = {
      date: t, label: label(t, i), code, text, icon,
      min: Math.round(D.temperature_2m_min[i] * 10) / 10,
      max: Math.round(D.temperature_2m_max[i] * 10) / 10,
      rain: D.precipitation_sum ? Math.round((D.precipitation_sum[i] || 0) * 10) / 10 : 0,
      prob: D.precipitation_probability_max ? D.precipitation_probability_max[i] : null,
      wind: Math.round(D.wind_speed_10m_max[i] || 0),
      gust: Math.round((D.wind_gusts_10m_max && D.wind_gusts_10m_max[i]) || 0),
      snow: (code >= 71 && code <= 77) || code === 85 || code === 86
    };
    return Object.assign(d, advise(d));
  });
  const C = j.current || null;
  const current = C ? {
    time: C.time, temp: C.temperature_2m, hum: C.relative_humidity_2m, wind: Math.round(C.wind_speed_10m || 0),
    text: sky(C.weather_code)[0], icon: sky(C.weather_code)[1]
  } : null;
  return { place: PLACE, lat: LAT, lon: LON, current, days };
}

let cache = null, pending = null;
async function getForecast(force) {
  if (!force && cache && Date.now() - cache.at < TTL) return cache.data;
  if (pending) return pending;
  const url = BASE + '?latitude=' + LAT + '&longitude=' + LON + '&daily=' + DAILY.join(',') + '&current=' + CURRENT.join(',') +
    '&timezone=' + encodeURIComponent(TZ) + '&forecast_days=7&wind_speed_unit=kmh';
  pending = (async () => {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error('Open-Meteo respondió ' + r.status);
      const data = parse(await r.json());
      data.updated = Date.now();
      cache = { at: Date.now(), data };
      return data;
    } catch (e) {
      if (cache) return Object.assign({}, cache.data, { stale: true }); // usa el último pronóstico conocido
      throw e;
    } finally { pending = null; }
  })();
  return pending;
}

module.exports = { getForecast, parse, advise, PLACE };

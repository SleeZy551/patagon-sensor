# Patagón Sensor

Monitoreo de cultivos hidropónicos (INDAP Magallanes): **app Android**, panel web y servidor con API.

- Lecturas en vivo de hasta 7 sensores (temperatura y humedad de suelo, viento, luz PAR, CO₂, humedad foliar, nivel de agua). Cada invernadero marca los que tiene.
- Pantalla de inicio con el estado del cultivo en palabras simples, lecturas con "hace X min", aviso de sensores sin datos recientes, gráfico con valores al tocar, mapa e historial por día.
- Guía de primeros pasos para cuentas nuevas y funcionamiento sin conexión (muestra los últimos datos guardados).
- **Alertas automáticas** por umbral y **notificaciones** en el celular, incluso con la app cerrada.
- **Pronóstico real** de Punta Arenas (Open-Meteo) con recomendaciones: helada, viento, nieve y lluvia. Si viene una helada para hoy o mañana, se crea un aviso.
- **Cada agricultor tiene su propio invernadero**: al crear una cuenta se crea un invernadero con sus propios datos, sensores (clave propia), alertas, cultivos, umbrales, simulador y localidad para el pronóstico. Nadie ve los datos de otro invernadero.
- **Usuarios con roles dentro de cada invernadero**: lector (solo mira), operador (registra datos y confirma alertas) y administrador (ajustes y usuarios de su invernadero).
- **Web y app con las mismas cuentas**: el panel web funciona en cualquier navegador y la app Android usa el mismo servidor.
- Cultivos, medidas de plantas, rendimiento por temporada y exportación a CSV.
- Base de datos **SQLite sin configurar nada**, o PostgreSQL si defines `DATABASE_URL`.

## Estructura

| Carpeta / archivo | Qué es |
|---|---|
| `server.js` | API, login, alertas, push, simulador |
| `db.js` | SQLite o PostgreSQL (mismas consultas) |
| `forecast.js` | Pronóstico Open-Meteo y recomendaciones |
| `public/` | Panel web (el mismo código que usa la app) |
| `public/runners/alertas.js` | Revisión de alertas en segundo plano en Android |
| `mobile/` | Proyecto de la app Android (Capacitor) |
| `.github/workflows/android.yml` | Compila el APK en GitHub automáticamente |
| `test/` | Pruebas de la API (`npm test`) |

## 1. Correr el servidor en tu PC

Necesitas Node.js 22.13 o más nuevo.

```bash
npm install
npm start
```

Abre http://localhost:3000 y usa **Crear cuenta**: eliges el nombre de tu invernadero y la localidad. Cada cuenta nueva crea un invernadero separado; para sumar personas a tu mismo invernadero, créalas tú en **Ajustes → Usuarios**.
Los datos quedan en `data/patagon.db`. Para probar la app desde el celular en la misma red wifi, usa como servidor `http://IP-DE-TU-PC:3000`.

## 2. Publicar el servidor en Render

1. Sube esta carpeta a GitHub.
2. En Render: **New + → Blueprint** y elige el repositorio (lee `render.yaml`).
3. Completa las variables:
   - `ADMIN_USER` y `ADMIN_PASSWORD`: tu cuenta de administrador.
   - `DATABASE_URL`: **recomendado**. Mira el aviso de abajo.

> **Ojo con el plan gratis de Render.** Sin `DATABASE_URL` el servidor usa SQLite, pero Render borra los archivos cada vez que el servicio se duerme (15 minutos sin visitas) o se vuelve a desplegar. Se pierden lecturas, usuarios y sesiones. `ADMIN_USER`/`ADMIN_PASSWORD` vuelven a crear el administrador, pero el resto se pierde.
> Para guardar datos de verdad, crea una base PostgreSQL gratis en [Neon](https://neon.com) (no vence) y pega su *connection string* en `DATABASE_URL`. Las tablas se crean solas.
> La base gratuita de Render vence a los 30 días; por eso se perdió la anterior.

## 3. Obtener el APK (sin Android Studio)

GitHub compila el APK solo:

1. Sube el repositorio a GitHub (rama `main`).
2. Ve a la pestaña **Actions → APK Android**. Se ejecuta en cada cambio de `public/` o `mobile/`, o a mano con **Run workflow**.
3. Cuando termine (unos 8 minutos), el APK queda en **Releases**. Desde el celular, descarga:
   `https://github.com/USUARIO/REPO/releases/latest/download/patagon-sensor.apk`
4. Ábrelo y permite **Instalar apps desconocidas**.

Al abrir la app por primera vez escribe la dirección del servidor (ej. `https://patagon-sensor.onrender.com`), tu usuario y tu contraseña.
Para que la dirección venga ya escrita en la app, crea en GitHub la variable `PS_SERVER_URL` (**Settings → Secrets and variables → Actions → Variables**), o escríbela al lanzar **Run workflow**.

El APK se firma siempre con la misma clave (`mobile/keystore/`), así que las versiones nuevas se instalan encima sin desinstalar. Es una clave de desarrollo: sirve para instalar directo, no para subir a Google Play.

### Compilar en tu PC (opcional)

Con Node 24, JDK 21 y Android Studio instalados:

```bash
cd mobile
npm install
npm run web              # copia public/ a www/ (PS_SERVER_URL=https://... para fijar el servidor)
npx cap add android
npm run prepare-android  # íconos, permisos, versión
npx cap sync android
npx cap open android     # o: cd android && ./gradlew :app:assembleDebug
```

## Notificaciones

- **App Android:** en *Ajustes → Notificaciones → Activar*. La app revisa el servidor cada ~15 minutos aunque esté cerrada (Android decide el momento exacto; algunos celulares Xiaomi, Huawei o Samsung requieren quitar la optimización de batería para la app). Además programa un recordatorio la tarde anterior a una helada o viento fuerte pronosticado.
- **Navegador (PC o Android):** notificaciones push reales (Web Push). En iPhone hay que agregar la página a la pantalla de inicio primero.

## Conectar sensores reales

En **Ajustes → Conectar sensores reales** (solo administrador) está la clave de sensores. Cada equipo (ESP32, Arduino con wifi, etc.) envía:

```bash
curl -X POST https://TU-SERVIDOR/api/readings \
  -H "Content-Type: application/json" \
  -H "X-Api-Key: TU_CLAVE" \
  -d '[{"sensor":"temp","value":3.8},{"sensor":"niv","value":72}]'
```

Sensores válidos: `temp, hum, vie, par, co2, fol, niv`. Opcional: `"ts":"2026-12-17T10:00:00Z"`. Cuando tengas datos reales, apaga el simulador en Ajustes.

## Variables de entorno (todas opcionales)

| Variable | Para qué |
|---|---|
| `DATABASE_URL` | PostgreSQL. Si falta, se usa SQLite (`DB_PATH`, por defecto `data/patagon.db`) |
| `ADMIN_USER` / `ADMIN_PASSWORD` / `ADMIN_FARM` | Crea el primer invernadero y su administrador si no hay usuarios |
| `ALLOW_SIGNUP` | `false` para cerrar el registro de cuentas nuevas (solo los administradores agregan usuarios) |
| `SENSOR_KEY` | Clave fija para los sensores del primer invernadero (cada invernadero tiene la suya en Ajustes) |
| `SIMULATE` / `SIM_EVERY` | Simulador (true/false) y segundos entre lecturas simuladas |
| `RETAIN_DAYS` | Días que se guardan las lecturas (60) |
| `STALE_MINUTES` | Minutos sin lecturas para marcar un sensor como "sin datos recientes" (120) |
| `FORECAST_ALERTS` | `false` para no crear avisos por pronóstico |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | Claves Web Push fijas (si faltan, se generan y guardan en la base) |

## API (resumen)

Todas las rutas usan `Authorization: Bearer <token>`, salvo el login y el envío de sensores con `X-Api-Key`.

| Método y ruta | Rol |
|---|---|
| `GET /api/auth/status` · `POST /api/auth/register` · `POST /api/auth/login` · `POST /api/auth/logout` | — |
| `GET /api/state` · `/api/daily` · `/api/alerts/daily` · `/api/forecast` · `/api/crops` · `/api/yields` · `/api/export.csv` | lector |
| `POST /api/readings` · `PATCH /api/alerts/:id` · `POST /api/crops` · medidas · rendimiento | operador |
| `PUT /api/farm` · `PUT /api/settings` · `PUT /api/sim` · `/api/users` · `/api/sensor-key` | admin |

Todo se filtra por el invernadero del usuario que hace la consulta. La clave `X-Api-Key` identifica a qué invernadero van las lecturas.

## Pruebas

```bash
npm test                                  # con SQLite temporal
DATABASE_URL=postgres://... npm test      # con PostgreSQL
```

## Diseño

Colores inspirados en Magallanes (verde lenga, ámbar coirón, azul hielo) y dos tipografías libres incluidas en `public/fonts/` (licencia SIL OFL): Atkinson Hyperlegible Next para el texto, pensada para leer fácil, y Barlow Condensed para las lecturas.

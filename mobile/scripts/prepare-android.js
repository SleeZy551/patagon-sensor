// Ajusta el proyecto android/ generado por Capacitor: íconos, pantalla de inicio, permisos y versión.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const main = path.join(root, 'android', 'app', 'src', 'main');
if (!fs.existsSync(main)) { console.error('Primero ejecuta: npx cap add android'); process.exit(1); }

// 1) Íconos, splash e ícono de notificación
fs.cpSync(path.join(root, 'resources', 'res'), path.join(main, 'res'), { recursive: true, force: true });

// 2) Manifest: tráfico http (para servidores en la red local) y quitar permisos de ubicación que no usamos
const mf = path.join(main, 'AndroidManifest.xml');
let x = fs.readFileSync(mf, 'utf8');
if (!x.includes('xmlns:tools')) x = x.replace('<manifest xmlns:android="http://schemas.android.com/apk/res/android"', '<manifest xmlns:android="http://schemas.android.com/apk/res/android"\n    xmlns:tools="http://schemas.android.com/tools"');
if (!x.includes('usesCleartextTraffic')) x = x.replace('<application', '<application\n        android:usesCleartextTraffic="true"');
const remove = ['ACCESS_COARSE_LOCATION', 'ACCESS_FINE_LOCATION', 'ACCESS_BACKGROUND_LOCATION'];
for (const p of remove) if (!x.includes(p)) x = x.replace('</manifest>', `    <uses-permission android:name="android.permission.${p}" tools:node="remove" />\n</manifest>`);
fs.writeFileSync(mf, x);

// 3) Versión de la app (en GitHub Actions se usa el número de ejecución)
const bg = path.join(root, 'android', 'app', 'build.gradle');
let g = fs.readFileSync(bg, 'utf8');
const code = parseInt(process.env.APP_VERSION_CODE || '1', 10);
const name = process.env.APP_VERSION_NAME || require('../package.json').version;
g = g.replace(/versionCode \d+/, 'versionCode ' + code).replace(/versionName "[^"]*"/, 'versionName "' + name + '"');
fs.writeFileSync(bg, g);
console.log(`Proyecto Android listo (versión ${name}, código ${code})`);

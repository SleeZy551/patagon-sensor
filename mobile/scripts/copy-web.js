// Copia el panel web (../public) a www/ y escribe la dirección del servidor en config.js.
// Uso: PS_SERVER_URL=https://mi-servidor.onrender.com npm run web
const fs = require('fs');
const path = require('path');
const src = path.join(__dirname, '..', '..', 'public');
const dst = path.join(__dirname, '..', 'www');
fs.rmSync(dst, { recursive: true, force: true });
fs.cpSync(src, dst, { recursive: true });
fs.rmSync(path.join(dst, 'sw.js'), { force: true }); // en la app no se usa service worker
const url = String(process.env.PS_SERVER_URL || '').trim().replace(/\/+$/, '');
if (url && !/^https?:\/\//.test(url)) { console.error('PS_SERVER_URL debe empezar con http:// o https://'); process.exit(1); }
fs.writeFileSync(path.join(dst, 'config.js'),
  '// Generado por mobile/scripts/copy-web.js\nwindow.PS_CONFIG = { server: ' + JSON.stringify(url) + ' };\n');
console.log('Panel copiado a www/' + (url ? ' · servidor: ' + url : ' · sin servidor fijo (se pide al abrir la app)'));

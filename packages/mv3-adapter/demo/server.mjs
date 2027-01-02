import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('./index.html', import.meta.url));
const host = '127.0.0.1', port = 34720;
createServer((req, res) => {
  if (req.method !== 'GET' || req.headers.host !== host + ':' + port || req.url !== '/') {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
  }).end(html);
}).listen(port, host, () => console.log('Mở http://' + host + ':' + port + '/ trong profile thử nghiệm. Dừng bằng Ctrl+C.'));

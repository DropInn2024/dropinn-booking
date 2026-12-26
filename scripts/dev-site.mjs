#!/usr/bin/env node
/* 本機靜態伺服器：把 repo 當網站服務，/api/* 轉給 worker。

   為什麼需要這支：worker 沒有 assets 綁定，它只處理 /api。
   網頁是 Cloudflare Pages 另外部署的，所以本機只開 wrangler dev
   是看不到任何頁面的（會回 401／404）。

   CSP 直接從 _headers 讀，跟正式站一字不差 —— 這很重要。
   CSP 設寬了，行內 onclick 在本機能動、上線卻靜默失效，
   這個坑已經踩過三次。 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join, extname, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n, d) => {
  const i = process.argv.indexOf('--' + n);
  return i > -1 ? process.argv[i + 1] : d;
};
const PORT = Number(arg('port', 8899));
const API = 'http://127.0.0.1:' + arg('api-port', 8788);

// 從 _headers 抓正式站的標頭，不要自己另寫一份
const HEADERS = (() => {
  const out = {};
  try {
    /* 一定要先去掉 \r。_headers 是 CRLF，而正則的 . 不比對 \r，
       所以 (.+)$ 會永遠卡在行尾比對失敗 —— 標頭會全部靜默消失。 */
    for (const raw of readFileSync(join(ROOT, '_headers'), 'utf8').split('\n')) {
      const line = raw.replace(/\r$/, '');
      const m = line.match(/^\s{2}([A-Za-z-]+):\s*(.+)$/);
      if (m && !/^Strict-Transport/i.test(m[1])) out[m[1]] = m[2].trim();
    }
  } catch { /* 沒有 _headers 就算了，只是本機少了防護 */ }
  return out;
})();

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',   '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  // /api/* 原封不動轉給 worker
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/cdn-cgi/')) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    try {
      const r = await fetch(API + req.url, {
        method: req.method,
        headers: { ...req.headers, host: new URL(API).host },
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks),
      });
      /* fetch 已經幫我們解壓了，但標頭還寫著 gzip。原樣轉出去，
         瀏覽器會照標頭再解一次 → ERR_CONTENT_DECODING_FAILED，
         每一個 API 呼叫都會死。長度同理，解壓後對不上。 */
      const h = Object.fromEntries(r.headers);
      delete h['content-encoding'];
      delete h['content-length'];
      res.writeHead(r.status, h);
      res.end(Buffer.from(await r.arrayBuffer()));
    } catch (e) {
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'worker 沒有在 ' + API + ' 上跑？（先 npm run dev）' }));
    }
    return;
  }

  // 靜態檔。normalize + 前綴檢查，擋 ../ 跳出 repo
  let p = decodeURIComponent(url.pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = normalize(join(ROOT, p));
  if (!file.startsWith(normalize(ROOT))) { res.writeHead(403).end('nope'); return; }

  try {
    const s = await stat(file);
    const target = s.isDirectory() ? join(file, 'index.html') : file;
    const body = await readFile(target);
    res.writeHead(200, {
      ...HEADERS,
      'content-type': MIME[extname(target).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-store', // 本機永遠拿最新的，不然改了看不到
    });
    res.end(body);
  } catch {
    try {
      res.writeHead(404, { ...HEADERS, 'content-type': 'text/html; charset=utf-8' });
      res.end(await readFile(join(ROOT, '404.html')));
    } catch { res.writeHead(404).end('404'); }
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log('\n\x1b[32m  網站  http://localhost:' + PORT + '/\x1b[0m');
  console.log('  後台  http://localhost:' + PORT + '/notforyou/home/');
  console.log('  API 轉給 ' + API);
  console.log('  CSP 與正式站同步（' + Object.keys(HEADERS).length + ' 個標頭）\n');
  if (!HEADERS['Content-Security-Policy']) {
    console.log('\x1b[31m  警告：沒讀到 CSP，本機測不出 CSP 擋掉的錯誤。檢查 _headers。\x1b[0m\n');
  }
});

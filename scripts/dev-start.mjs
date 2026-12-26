#!/usr/bin/env node
/* 一行把本機測試環境跑起來。
   npm run dev          → 有資料庫就直接開，沒有就先建
   npm run dev -- --fresh → 砍掉重建（本機狀態壞掉時用）

   刻意只碰 --local。這支程式不會、也不能動到正式站：
   任何 --remote 都沒有出現在這個檔案裡。 */
import { execSync, spawn } from 'node:child_process';
import { existsSync, rmSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKER = join(ROOT, 'worker');
const STATE = join(WORKER, '.wrangler', 'state');
const WR = 'wrangler@4.135.0'; // 釘 4.135：4.107 在 Windows 會讓 workerd 崩潰
const fresh = process.argv.includes('--fresh');
// 8788 被卡住時（例如上次沒關乾淨）可以換一個：npm run dev -- --port 8790
const portArg = process.argv.find((a) => a.startsWith('--port'));
const siteArg = process.argv.find((a) => a.startsWith('--site-port'));
const SITE = (siteArg && (siteArg.split('=')[1] || process.argv[process.argv.indexOf(siteArg) + 1])) || '8899';
const PORT = (portArg && (portArg.split('=')[1] || process.argv[process.argv.indexOf(portArg) + 1])) || '8788';

const run = (cmd) => execSync(cmd, { cwd: WORKER, stdio: 'inherit' });
const say = (s) => console.log('\n\x1b[36m' + s + '\x1b[0m');

if (fresh && existsSync(STATE)) {
  say('砍掉本機資料庫，重建一份乾淨的…');
  rmSync(STATE, { recursive: true, force: true });
}

const needBuild = fresh || !existsSync(STATE);
if (needBuild) {
  say('建立本機資料庫（migrations）…');
  run(`npx -y ${WR} d1 migrations apply dropinn-db --local`);

  say('灌入假資料（測試X／0900000xxx／@example.com，不是真客人）…');
  run(`npx -y ${WR} d1 execute dropinn-db --local --file=seed/dev-fake.sql`);
} else {
  say('本機資料庫已存在，直接開（要重建請加 --fresh）');
}

say('簽一張 owner token…');
let token = '';
try {
  token = execSync('node dev-token.mjs', { cwd: WORKER, encoding: 'utf8' })
    .trim().split('\n').filter((l) => l.includes('.')).pop().trim();
} catch (e) {
  console.error('  簽 token 失敗，後台會進不去：' + e.message);
}

console.log(`
\x1b[32m─────────────────────────────────────────────\x1b[0m
  網站    http://localhost:${SITE}/
  後台    http://localhost:${SITE}/notforyou/home/

  後台要先貼 token 才進得去。在後台頁面按 F12，
  在 Console 貼這一行再重新整理：

\x1b[33m  sessionStorage.setItem('admin_key','${token}')\x1b[0m

  這裡是本機假資料，怎麼亂試都不會碰到 dropinn.tw。
  要停就按 Ctrl+C。
\x1b[32m─────────────────────────────────────────────\x1b[0m
`);

/* worker 只處理 /api，網頁要另一台靜態伺服器轉發，兩台都要起。 */
spawn('npx', ['-y', WR, 'dev', '--port', PORT, '--local'],
  { cwd: WORKER, stdio: 'inherit', shell: true });

// 等 worker 先站起來，不然靜態伺服器第一個 /api 會吃到 502
setTimeout(() => {
  spawn(process.execPath, [join(ROOT, 'scripts', 'dev-site.mjs'),
    '--port', SITE, '--api-port', PORT], { cwd: ROOT, stdio: 'inherit' });
}, 6000);

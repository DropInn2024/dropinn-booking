#!/usr/bin/env node
/* 雫旅：換電腦一鍵安裝 / 還原
 *
 *   node scripts/setup.mjs                 只裝環境
 *   node scripts/setup.mjs --from 備份資料夾  連備份一起放回去
 *   node scripts/setup.mjs --force         允許覆蓋已存在的檔案（預設不覆蓋）
 *   node scripts/setup.mjs --no-db         跳過建本機測試資料庫（會少下載 wrangler）
 *
 * 跟 backup-all.mjs 是一對：那支把東西收起來，這支把東西放回去。
 *
 * Mac 和 Windows 都能跑。全程只用 node 內建，不依賴 bash、PowerShell 或
 * 任何 shell 語法。碰不到正式站：這個檔案裡沒有 --remote。
 */
import { execSync } from 'node:child_process';
import {
  existsSync, mkdirSync, cpSync, readdirSync, statSync,
  readFileSync, writeFileSync, copyFileSync,
} from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = resolve(REPO, '..', '網頁');
const WR = 'wrangler@4.135.0'; // 要跟 dev-start.mjs 同一版
const GH = 'https://DropInn2024@github.com/DropInn2024/dropinn-booking.git';

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const val = (f) => {
  const i = argv.indexOf(f);
  return i > -1 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null;
};
const FROM = val('--from') ? resolve(val('--from')) : null;
const FORCE = has('--force');
const NO_DB = has('--no-db');

const ok = [];
const warn = [];
const C = { c: '\x1b[36m', g: '\x1b[32m', y: '\x1b[33m', r: '\x1b[31m', x: '\x1b[0m' };
const step = (s) => console.log(`\n${C.c}${s}${C.x}`);
const good = (s) => { console.log(`  ${C.g}✓${C.x} ${s}`); ok.push(s); };
const bad = (s) => { console.log(`  ${C.y}!${C.x} ${s}`); warn.push(s); };

/* ── 0. 工具齊不齊 ────────────────────────────────────────── */
step('檢查工具');
{
  const major = Number(process.versions.node.split('.')[0]);
  if (major >= 20) good(`Node ${process.versions.node}`);
  else bad(`Node ${process.versions.node} 太舊，wrangler 要 20 以上。請裝 Node.js LTS 再跑一次`);

  for (const [cmd, name, why] of [
    ['git --version', 'Git', '沒有 Git 就不能更新程式'],
    ['npm --version', 'npm', '跟著 Node 一起裝，理論上不會缺'],
  ]) {
    try {
      good(`${name} ${execSync(cmd, { stdio: 'pipe', encoding: 'utf8' }).trim().split(/\s+/).pop()}`);
    } catch {
      bad(`找不到 ${name} —— ${why}`);
    }
  }

  // Chrome 只有匯出海報要用，缺了不影響網站
  const CHROMES = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium',
  ];
  if (CHROMES.some(existsSync)) good('Google Chrome（海報匯出要用）');
  else bad('找不到 Chrome —— 網站不受影響，但 fb-poster 匯不出海報');
}

/* ── 1. 依賴 ──────────────────────────────────────────────── */
step('安裝依賴（第一次會跑比較久）');
for (const dir of [REPO, join(REPO, 'worker')]) {
  const label = dir === REPO ? '根目錄' : 'worker/';
  if (!existsSync(join(dir, 'package.json'))) { bad(`${label} 沒有 package.json，跳過`); continue; }
  try {
    execSync('npm install', { cwd: dir, stdio: 'inherit' });
    good(`${label} 依賴裝好`);
  } catch {
    bad(`${label} npm install 失敗 —— 看上面的錯誤訊息`);
  }
}

/* ── 2. git remote 要帶帳號名 ─────────────────────────────── */
/* 這台電腦如果還有另一個 GitHub 帳號，不帶帳號名的網址會互相蓋掉憑證，
   push 時會看到 403。詳見 docs/營運手冊.md 第五節。 */
step('檢查 git remote');
try {
  const url = execSync('git remote get-url origin', { cwd: REPO, stdio: 'pipe', encoding: 'utf8' }).trim();
  if (url.includes('DropInn2024@')) {
    good('remote 已帶帳號名');
  } else if (url.includes('github.com')) {
    execSync(`git remote set-url origin ${GH}`, { cwd: REPO, stdio: 'pipe' });
    good(`remote 改成帶帳號名的網址（原本 ${url}）`);
  } else {
    bad(`remote 看起來不是 GitHub：${url}`);
  }
} catch {
  bad('讀不到 git remote —— 這個資料夾可能不是用 git clone 來的');
}

/* ── 3. 從備份還原 ────────────────────────────────────────── */
if (FROM) {
  step(`從備份還原  ${FROM}`);
  if (!existsSync(FROM)) {
    bad('找不到這個資料夾');
  } else {
    /* 3a. repo 本地資料 */
    const local = join(FROM, 'repo-本地資料');
    if (existsSync(local)) {
      let n = 0, skip = 0;
      for (const name of readdirSync(local)) {
        const src = join(local, name);
        const dst = join(REPO, name);
        if (existsSync(dst) && !FORCE) { skip++; continue; }
        cpSync(src, dst, { recursive: true });
        n++;
      }
      good(`本地資料 ${n} 項放回 repo` + (skip ? `（${skip} 項已存在，沒覆蓋）` : ''));
    } else {
      bad('備份裡沒有 repo-本地資料/');
    }

    /* 3b. 網頁/ 放到 repo 的兄弟資料夾 */
    const web = join(FROM, '網頁');
    if (existsSync(web)) {
      if (existsSync(WEB) && !FORCE) {
        bad(`${WEB} 已存在，沒覆蓋（要覆蓋加 --force）`);
      } else {
        cpSync(web, WEB, { recursive: true });
        good(`網頁/ 放到 ${WEB}`);
      }
    } else {
      bad('備份裡沒有 網頁/');
    }

    /* 3c. Claude 記憶 —— 合併成一份
       舊電腦上記憶散在兩個專案路徑（工作目錄不同造成的）。這裡趁機合併，
       放到「這個 repo 的路徑」對應的那一格。路徑代碼規則：絕對路徑的
       分隔符號全換成 -。同名檔案保留比較新的，舊的另存不覆蓋。 */
    const mem = join(FROM, 'claude-memory');
    if (existsSync(mem)) {
      const code = REPO.replace(/[\\/:]/g, '-');
      const dst = join(homedir(), '.claude', 'projects', code, 'memory');
      mkdirSync(dst, { recursive: true });
      let n = 0, kept = 0;
      const indexLines = new Set();
      for (const proj of readdirSync(mem)) {
        const pdir = join(mem, proj);
        if (!statSync(pdir).isDirectory()) continue;
        for (const f of readdirSync(pdir)) {
          const src = join(pdir, f);
          if (!statSync(src).isFile()) continue;
          if (f === 'MEMORY.md') {
            for (const line of readFileSync(src, 'utf8').split(/\r?\n/)) {
              if (line.trim().startsWith('- ')) indexLines.add(line.trimEnd());
            }
            continue;
          }
          const target = join(dst, f);
          if (!existsSync(target)) { copyFileSync(src, target); n++; continue; }
          // 同名：留比較新的那份，舊的改名存著讓他自己看
          const stem = join(dst, f.replace(/\.md$/, ''));
          if (statSync(src).mtimeMs > statSync(target).mtimeMs) {
            copyFileSync(target, `${stem}.舊版.md`);  // 現有的比較舊，挪開
            copyFileSync(src, target);
          } else {
            copyFileSync(src, `${stem}.舊版-${proj}.md`); // 備份裡這份比較舊
          }
          kept++;
        }
      }
      // MEMORY.md 索引：兩邊的行合起來，去重
      if (indexLines.size) {
        const idx = join(dst, 'MEMORY.md');
        const exist = existsSync(idx)
          ? readFileSync(idx, 'utf8').split(/\r?\n/).filter((l) => l.trim().startsWith('- '))
          : [];
        for (const l of exist) indexLines.add(l.trimEnd());
        writeFileSync(idx, [...indexLines].join('\n') + '\n', 'utf8');
      }
      good(`Claude 記憶 ${n} 則合併到 ${dst}`
        + (kept ? `（${kept} 則同名，比較舊的那份存成 *.舊版*.md，自己看一下要留哪個）` : ''));
    }

    /* 3d. 資料庫傾印只是保險，不自動灌回去 —— D1 在雲端，正常情況不該還原 */
    const dump = readdirSync(FROM).find((f) => /^d1-dropinn-.*\.sql$/.test(f));
    if (dump) bad(`備份裡有資料庫傾印 ${dump}，刻意不自動還原（D1 在雲端，還原會蓋掉線上資料）`);
  }
}

/* ── 4. 本機測試資料庫 ────────────────────────────────────── */
const STATE = join(REPO, 'worker', '.wrangler', 'state');
if (NO_DB) {
  console.log('\n（--no-db：跳過本機測試資料庫）');
} else if (existsSync(STATE)) {
  /* 已經有本機資料庫就不要重跑 migrations。
     有幾個欄位是程式在執行時自己補的（worker/src/routes/orders.js 的
     ensureMailFlags），所以 worker 跑過之後再 apply 一次，
     0036_cancel_mail_flag.sql 會以 duplicate column 失敗。
     要重建請用 npm run dev:fresh —— 它會先砍掉 state 再建。 */
  step('本機測試資料庫');
  good('已經有了，沒有重建（要重建請跑 npm run dev:fresh）');
} else {
  step('建本機測試資料庫（假資料，碰不到正式站）');
  try {
    execSync(`npx -y ${WR} d1 migrations apply dropinn-db --local`,
      { cwd: join(REPO, 'worker'), stdio: 'inherit' });
    execSync(`npx -y ${WR} d1 execute dropinn-db --local --file=seed/dev-fake.sql`,
      { cwd: join(REPO, 'worker'), stdio: 'inherit' });
    good('本機資料庫建好，npm run dev 就能開');
  } catch {
    bad('建本機資料庫失敗 —— 不影響正式站。之後可以單獨跑 npm run dev:fresh');
  }
}

/* ── 收尾 ─────────────────────────────────────────────────── */
console.log(`\n${C.g}─────────────────────────────────────────────${C.x}`);
console.log(`  完成 ${ok.length} 項` + (warn.length ? `，${warn.length} 項要注意` : '，沒有問題'));
for (const w of warn) console.log(`  ${C.y}·${C.x} ${w}`);
console.log(`
  接下來：

    npm run dev            開本機測試站（假資料）
    npm run backup         一鍵備份

  要查正式資料庫或備份資料庫，才需要連 Cloudflare。
  ${C.y}如果這台電腦還有另一個 Cloudflare 帳號，不要用 wrangler login${C.x}
  —— 它一台電腦只存一組，會蓋掉另一邊。改用臨時 API token，
  做法寫在 docs/營運手冊.md 第五節。

  部署不需要這台電腦：push 到 main，GitHub Actions 會自己部署。
${C.g}─────────────────────────────────────────────${C.x}
`);

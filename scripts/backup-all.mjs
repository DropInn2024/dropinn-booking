/* 雫旅：一鍵完整備份
 *
 *   node scripts/backup-all.mjs            備份到 ~/Desktop/雫旅備份-YYYY-MM-DD/
 *   node scripts/backup-all.mjs --out 路徑  指定位置
 *
 * 備的是「GitHub 上沒有、弄丟就回不來」的東西：
 *   1. D1 正式資料庫（schema + 全部資料，.sql）
 *   2. .gitignore 擋掉的本地資料（成本、同業價、個資）
 *   3. 網頁/ 資料夾（海報原始檔等，整個不在 git 裡）
 *
 * 程式碼本身不備份 —— 它在 GitHub 上，clone 就有。
 *
 * 需要先 `npx wrangler login`（第 1 項要連正式資料庫）。沒登入會跳過
 * 資料庫、其餘照備，並在最後明確告訴你少了什麼。
 */
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, cpSync, writeFileSync, statSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = resolve(REPO, '..', '網頁');   // repo 的兄弟資料夾
const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

const argOut = process.argv.indexOf('--out');
const OUT = argOut > -1 && process.argv[argOut + 1]
  ? resolve(process.argv[argOut + 1])
  : join(homedir(), 'Desktop', `雫旅備份-${today}`);

const done = [];
const skipped = [];
const human = (b) => (b < 1024 * 1024 ? (b / 1024).toFixed(0) + ' KB' : (b / 1048576).toFixed(1) + ' MB');

function dirSize(p) {
  let n = 0;
  for (const e of readdirSync(p, { withFileTypes: true })) {
    const f = join(p, e.name);
    if (e.isDirectory()) n += dirSize(f);
    else { try { n += statSync(f).size; } catch {} }
  }
  return n;
}

mkdirSync(OUT, { recursive: true });
console.log('備份到  ' + OUT + '\n');

/* ── 1. D1 正式資料庫 ──────────────────────────────────────── */
{
  const target = join(OUT, `d1-dropinn-${today}.sql`);
  try {
    // Windows 的 Node 不讓直接 spawn .cmd，所以走 shell。參數全是本檔寫死的
    // 常數，只有 target 是程式組出來的路徑，用引號包住即可。
    execSync(`npx wrangler d1 export dropinn-db --remote --output "${target}"`,
      { cwd: join(REPO, 'worker'), stdio: 'pipe' });
    const sz = statSync(target).size;
    console.log('  ✓ 資料庫      ' + human(sz));
    done.push('D1 正式資料庫（' + human(sz) + '）');
  } catch (e) {
    const msg = String(e.stderr || e.stdout || e.message || e);
    const needLogin = /CLOUDFLARE_API_TOKEN|not logged in|Authentication/i.test(msg);
    console.log('  ✗ 資料備份失敗' + (needLogin ? '：尚未登入 Cloudflare' : ''));
    skipped.push(needLogin
      ? 'D1 資料庫 —— 請先在 worker/ 執行 npx wrangler login，再跑一次'
      : 'D1 資料庫 —— ' + msg.split('\n')[0].slice(0, 120));
  }
}

/* ── 2. .gitignore 擋掉的本地資料 ──────────────────────────── */
const LOCAL = [
  '_archive_local', '_scratch', '_exports', 'mockup',
  'docs/_tour-data', '雫旅同業', '雫旅客報',
];
{
  const dst = join(OUT, 'repo-本地資料');
  let any = false;
  for (const rel of LOCAL) {
    const src = join(REPO, rel);
    if (!existsSync(src)) continue;
    cpSync(src, join(dst, rel), { recursive: true });
    any = true;
  }
  // worker/seed 裡的 *.local.sql（含成本與同業價）
  const seed = join(REPO, 'worker', 'seed');
  if (existsSync(seed)) {
    for (const f of readdirSync(seed)) {
      if (!f.endsWith('.local.sql')) continue;
      mkdirSync(join(dst, 'worker', 'seed'), { recursive: true });
      cpSync(join(seed, f), join(dst, 'worker', 'seed', f));
      any = true;
    }
  }
  if (any) {
    const sz = dirSize(dst);
    console.log('  ✓ 本地資料    ' + human(sz));
    done.push('.gitignore 擋掉的本地資料（' + human(sz) + '）');
  } else {
    console.log('  · 本地資料    這台沒有');
    skipped.push('本地資料 —— 這台機器上找不到，可能本來就沒有');
  }
}

/* ── 3. 網頁/ 整個資料夾 ───────────────────────────────────── */
{
  if (existsSync(WEB)) {
    const dst = join(OUT, '網頁');
    cpSync(WEB, dst, {
      recursive: true,
      filter: (src) => !/[\\/](node_modules|\.wrangler)[\\/]?$/.test(src),
    });
    const sz = dirSize(dst);
    console.log('  ✓ 網頁資料夾  ' + human(sz));
    done.push('網頁/（' + human(sz) + '，含海報原始檔）');
  } else {
    console.log('  · 網頁資料夾  找不到 ' + WEB);
    skipped.push('網頁/ —— 找不到，它應該是 repo 的兄弟資料夾');
  }
}

/* ── 4. Claude 記憶（如果這台有）──────────────────────────── */
{
  const base = join(homedir(), '.claude', 'projects');
  if (existsSync(base)) {
    const dst = join(OUT, 'claude-memory');
    let n = 0;
    for (const d of readdirSync(base)) {
      const m = join(base, d, 'memory');
      if (!existsSync(m)) continue;
      cpSync(m, join(dst, d), { recursive: true });
      n++;
    }
    if (n) {
      console.log('  ✓ Claude 記憶 ' + n + ' 個專案');
      done.push('Claude 記憶（' + n + ' 個專案路徑，換電腦要合併）');
    }
  }
}

/* ── 清單 ──────────────────────────────────────────────────── */
const manifest = [
  '# 雫旅備份  ' + today,
  '',
  '## 備到的',
  ...done.map((x) => '- ' + x),
  '',
  ...(skipped.length ? ['## 沒備到', ...skipped.map((x) => '- ' + x), ''] : []),
  '## 怎麼還原',
  '',
  '新電腦先裝 Node.js LTS、Git、Chrome，然後兩行：',
  '',
  '```',
  'git clone https://DropInn2024@github.com/DropInn2024/dropinn-booking.git dropinn-booking-system',
  'cd dropinn-booking-system && npm run setup -- --from "<這個資料夾>"',
  '```',
  '',
  'setup 會裝依賴、把上面三類東西放到正確位置（Claude 記憶會自動合併），',
  '並建好本機測試資料庫。預設不覆蓋已存在的檔案。',
  '',
  '資料庫傾印刻意不自動還原 —— D1 在雲端，還原會蓋掉線上資料。',
  '真的要重建才用：`npx wrangler d1 execute dropinn-db --remote --file=d1-dropinn-*.sql`',
  '',
  '金鑰不在這裡，也不該在。全部存在 Cloudflare，`npx wrangler login` 之後就能部署。',
  '',
  '完整說明：`docs/營運手冊.md`',
  '',
].join('\n');
writeFileSync(join(OUT, 'README.md'), manifest, 'utf8');

console.log('\n' + (skipped.length ? '完成，但有 ' + skipped.length + ' 項沒備到：' : '全部完成。'));
for (const s of skipped) console.log('  · ' + s);
console.log('\n清單寫在  ' + join(OUT, 'README.md'));

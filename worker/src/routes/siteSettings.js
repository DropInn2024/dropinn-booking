/* ═══════════════════════════════════════════════════════════════════
   站台設定（site_config）＋ 關房日曆（closures）

   site_config 是既有的 key-value 設定表（本來存年度淨利目標、密碼 epoch）。
   這個模組把三件本來寫死在程式裡的東西搬進來，讓後台可以改：

     bank_transfer_info   匯款帳號    （本來是 Cloudflare secret，改不動）
     booking_open_months  開放訂房月數（本來寫死「只能訂今年」）
     fireworks_*          花火節時程  （本來寫死在四個檔案裡，每年都要改程式）

   closures 是雫旅自家的關房日期，和 agency_blocks（同業標自己民宿）無關。
══════════════════════════════════════════════════════════════════ */
import { json, normalizeDate } from '../lib/utils.js';

/* 預設值。資料庫沒有該 key 時用這些 —— 不是「空白」，因為空白會讓
   前端畫面破掉，而設定頁是偶爾才進去的地方，破掉不會馬上被發現。 */
const DEFAULTS = {
  bank_transfer_info:  '',
  // 空字串＝自動：往後 AUTO_MONTHS 個月滾動。填了日期就以那天為準。
  // 用「留空＝自動」而不是兩個欄位，是因為設定頁只需要一個控制項：
  // 要自由就填日期，不想管就留空，不會有「現在到底哪個生效」的問題。
  booking_open_until:  '',
  booking_open_months: '18',
  fireworks_year:      '2027',
  fireworks_season:    '5/3 – 7/1',
  fireworks_url:       'https://penghutravel.com/',
};

const KEYS = Object.keys(DEFAULTS);

/* 一次把全部設定讀出來，缺的補預設值。 */
export async function readSettings(env) {
  const placeholders = KEYS.map(() => '?').join(',');
  const { results } = await env.DB.prepare(
    `SELECT key, value FROM site_config WHERE key IN (${placeholders})`
  ).bind(...KEYS).all();

  const out = { ...DEFAULTS };
  for (const r of results || []) out[r.key] = r.value;
  return out;
}

/* ── 開放訂房的最後一天 ───────────────────────────────────────────
   「往後 N 個月」是滾動式的：今天是 2026-12-26、N=18 → 開放到 2028-06-26。
   不是「到 2028 年底」。滾動式的好處是永遠不用手動續約，壞處是月底的
   邊界會跳（1/31 + 1 個月），所以用 UTC 日期運算並夾回該月最後一天。 */
export function openUntilFrom(todayYmd, months) {
  const n = Math.max(1, Math.min(120, Number(months) || 18));
  const [y, m, d] = todayYmd.split('-').map(Number);
  const targetMonth = (m - 1) + n;                   // 0-based
  const ty = y + Math.floor(targetMonth / 12);
  const tm = targetMonth % 12;                       // 0-based
  const lastDay = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  const td = Math.min(d, lastDay);
  return `${ty}-${String(tm + 1).padStart(2, '0')}-${String(td).padStart(2, '0')}`;
}

/* 台灣今天（Workers 跑 UTC，+8 小時才是台北日期）。 */
export function todayTW() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

/* 實際開放到哪一天。手填的日期優先，沒填就滾動。

   手填的日期過期了不會把網站關死 —— 那正是這次要修的毛病（「只能訂今年」
   到了十二月就一天都訂不到，而且畫面上看不出來）。過期就回到自動滾動，
   後台會跳紅字提醒，但客人永遠訂得到房間。 */
export function resolveOpenUntil(settings) {
  const auto = openUntilFrom(todayTW(), settings.booking_open_months);
  const manual = String(settings.booking_open_until || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(manual)) return { until: auto, mode: 'auto', expired: false };
  if (manual < todayTW()) return { until: auto, mode: 'auto', expired: true, manual };
  return { until: manual, mode: 'manual', expired: false };
}

/* 給 booking.js / tours.js 用：這個日期是否超出開放範圍。 */
export async function beyondBookingWindow(env, ymd) {
  const day = String(ymd || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;   // 格式問題交給呼叫端擋
  const s = await readSettings(env);
  return day > resolveOpenUntil(s).until;
}

/* 匯款帳號：先讀資料庫，沒設才回退到舊的 Cloudflare secret。
   回退是為了讓這次改版不會讓正在等匯款的客人收到空白帳號。 */
export async function bankTransferInfo(env) {
  const row = await env.DB.prepare('SELECT value FROM site_config WHERE key = ?')
    .bind('bank_transfer_info').first();
  const v = row && String(row.value || '').trim();
  return v || env.BANK_TRANSFER_INFO || '';
}

/* ── 關房 ─────────────────────────────────────────────────────── */

/* 確保 closures 表存在。

   部署流程（.github/workflows/deploy-worker.yml）只跑 wrangler deploy，
   不會套用 migrations，所以新表不會自己出現在正式資料庫。而
   `wrangler d1 migrations apply --remote` 會把 migrations 資料夾裡所有
   未記錄的檔案一次對正式庫重跑 —— 那是三十幾個檔案的寫入，不值得為了
   一張新表冒這個險。

   所以這裡自己建。CREATE TABLE IF NOT EXISTS 是冪等的，已經有表就什麼
   都不做。旗標是 module scope，所以一個 isolate 只會跑一次，不是每次
   請求都跑。（0007_ensure_tables.sql 當初也是同樣的理由。）

   schema 要和 0035_closures.sql 一致，改一邊記得改另一邊。 */
let _closuresReady = false;
async function ensureClosures(env) {
  if (_closuresReady) return;
  await env.DB.exec(
    'CREATE TABLE IF NOT EXISTS closures (' +
      'date TEXT PRIMARY KEY, ' +
      "reason TEXT NOT NULL DEFAULT '', " +
      "createdAt TEXT NOT NULL DEFAULT (datetime('now','+8 hours'))" +
    ')'
  );
  _closuresReady = true;
}

/* 這段期間（含頭不含尾，和訂房的住宿夜一致）被關起來的日子。 */
export async function closedNightsBetween(env, checkIn, checkOut) {
  await ensureClosures(env);
  const { results } = await env.DB.prepare(
    `SELECT date, reason FROM closures WHERE date >= ? AND date < ? ORDER BY date`
  ).bind(checkIn, checkOut).all();
  return results || [];
}

/* 未來的關房日，給客人端日曆畫灰。過去的沒意義，不送。 */
export async function futureClosures(env) {
  await ensureClosures(env);
  const { results } = await env.DB.prepare(
    `SELECT date FROM closures WHERE date >= date('now','-2 days') ORDER BY date`
  ).all();
  return (results || []).map((r) => r.date);
}

/* ── GET /api/site/settings（公開，不需登入）─────────────────────
   客人端的首頁膠囊、旅遊手冊、入住手冊、漂流地圖都讀這支拿花火節時程，
   日曆讀 openUntil 決定箭頭翻到哪個月為止。不含匯款帳號。 */
export async function getPublicSettings(_request, env) {
  const s = await readSettings(env);
  return json({
    success: true,
    fireworks: {
      year:   s.fireworks_year,
      season: s.fireworks_season,
      url:    s.fireworks_url,
    },
    booking: {
      openUntil: resolveOpenUntil(s).until,
    },
  });
}

/* ── GET /api/admin/settings ───────────────────────────────────── */
export async function getAdminSettings(_request, env) {
  const s = await readSettings(env);
  return json({
    success: true,
    bankInfo:    await bankTransferInfo(env),
    bankFromEnv: !(await env.DB.prepare('SELECT value FROM site_config WHERE key = ?')
      .bind('bank_transfer_info').first()),
    openUntilInput: s.booking_open_until || '',   // 欄位裡該顯示什麼（可能是空的）
    ...(function () {
      const r = resolveOpenUntil(s);
      return { openUntil: r.until, openMode: r.mode, openExpired: !!r.expired };
    })(),
    today: todayTW(),
    fireworks:   {
      year:   s.fireworks_year,
      season: s.fireworks_season,
      url:    s.fireworks_url,
    },
  });
}

/* ── POST /api/admin/settings ──────────────────────────────────── */
export async function setAdminSettings(request, env) {
  const body = await request.json().catch(() => ({}));
  const writes = [];

  const put = (key, value) => {
    writes.push(
      env.DB.prepare(
        "INSERT OR REPLACE INTO site_config (key, value, updatedAt) VALUES (?, ?, datetime('now','+8 hours'))"
      ).bind(key, String(value))
    );
  };

  if (typeof body.bankInfo === 'string')         put('bank_transfer_info', body.bankInfo.trim().slice(0, 500));
  if (typeof body.openUntil === 'string') {
    const v = body.openUntil.trim().slice(0, 10);
    // 空＝回到自動。不是日期格式就當空，不要存半截字串進去。
    put('booking_open_until', /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '');
  }
  if (body.fireworks && typeof body.fireworks === 'object') {
    const f = body.fireworks;
    if (typeof f.year   === 'string') put('fireworks_year',   f.year.trim().slice(0, 10));
    if (typeof f.season === 'string') put('fireworks_season', f.season.trim().slice(0, 120));
    if (typeof f.url    === 'string') {
      const u = f.url.trim().slice(0, 300);
      // 只收 http(s)，不然這個值會被塞進首頁 <a href> —— javascript: 就是 XSS
      if (!u || /^https?:\/\//i.test(u)) put('fireworks_url', u);
    }
  }

  if (writes.length) await env.DB.batch(writes);
  return getAdminSettings(request, env);
}

/* ── GET /api/admin/closures?from=&to= ─────────────────────────── */
export async function listClosures(request, env) {
  await ensureClosures(env);
  const url  = new URL(request.url);
  const from = normalizeDate(url.searchParams.get('from')) || '2000-01-01';
  const to   = normalizeDate(url.searchParams.get('to'))   || '2099-12-31';

  const { results } = await env.DB.prepare(
    `SELECT date, reason, createdAt FROM closures
     WHERE date >= ? AND date <= ? ORDER BY date`
  ).bind(from, to).all();

  // 順便回已被訂走的日子，後台日曆要分辨「關房」和「已售」，
  // 不然使用者會以為有訂單的那天也是自己關的。
  const { results: booked } = await env.DB.prepare(
    `SELECT checkIn, checkOut, orderID, name FROM orders
     WHERE status != '取消' AND checkOut >= ? AND checkIn <= ?`
  ).bind(from, to).all();

  return json({ success: true, closures: results || [], orders: booked || [] });
}

/* ── POST /api/admin/closures  { from, to, reason } ───────────────
   含頭含尾：選 2/5 到 2/11 就是這 7 天都關（使用者眼中的「關到 2/11」
   不會是「關到 2/10」）。已經有訂單的日子不給關，會回報是哪幾天。 */
export async function addClosures(request, env) {
  await ensureClosures(env);
  const body   = await request.json().catch(() => ({}));
  const from   = normalizeDate(body.from);
  const to     = normalizeDate(body.to) || from;
  const reason = String(body.reason || '').trim().slice(0, 100);

  if (!from || !to)  return json({ success: false, error: '缺少日期' }, 400);
  if (to < from)     return json({ success: false, error: '結束日早於開始日' }, 400);

  const days = [];
  let cur = Date.parse(from + 'T00:00:00Z');
  const end = Date.parse(to + 'T00:00:00Z');
  while (cur <= end) {
    days.push(new Date(cur).toISOString().slice(0, 10));
    cur += 86400000;
    if (days.length > 400) return json({ success: false, error: '一次最多關 400 天' }, 400);
  }

  // 有訂單的日子不能關。檢查「住宿夜」而不是「checkIn 到 checkOut」：
  // 退房日當天不算佔用，可以關。
  const { results: booked } = await env.DB.prepare(
    `SELECT checkIn, checkOut, orderID FROM orders
     WHERE status != '取消' AND checkIn <= ? AND checkOut > ?`
  ).bind(to, from).all();

  const occupied = new Set();
  for (const o of booked || []) {
    let c = Date.parse(o.checkIn + 'T00:00:00Z');
    const e = Date.parse(o.checkOut + 'T00:00:00Z');
    while (c < e) { occupied.add(new Date(c).toISOString().slice(0, 10)); c += 86400000; }
  }

  const conflicts = days.filter((d) => occupied.has(d));
  if (conflicts.length) {
    return json({
      success: false,
      error: '這幾天已經有訂單，要先取消訂單才能關房：' + conflicts.join('、'),
      conflicts,
    }, 409);
  }

  await env.DB.batch(days.map((d) =>
    env.DB.prepare(
      `INSERT OR REPLACE INTO closures (date, reason, createdAt)
       VALUES (?, ?, datetime('now','+8 hours'))`
    ).bind(d, reason)
  ));

  return json({ success: true, added: days.length, from, to, reason });
}

/* ── DELETE /api/admin/closures?from=&to= 解除關房 ─────────────── */
export async function removeClosures(request, env) {
  await ensureClosures(env);
  const url  = new URL(request.url);
  const from = normalizeDate(url.searchParams.get('from'));
  const to   = normalizeDate(url.searchParams.get('to')) || from;
  if (!from) return json({ success: false, error: '缺少日期' }, 400);

  const r = await env.DB.prepare(
    `DELETE FROM closures WHERE date >= ? AND date <= ?`
  ).bind(from, to).run();

  return json({ success: true, removed: r.meta ? r.meta.changes : 0 });
}

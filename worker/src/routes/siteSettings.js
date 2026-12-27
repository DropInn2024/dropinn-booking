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
  booking_open_months: '6',
  fireworks_year:      '2027',
  fireworks_season:    '5/3 – 7/1',
  fireworks_url:       'https://penghutravel.com/',
  /* 房價。本來同一組數字在程式裡各自寫了 13 次（後端收費、前台報價、
     後台估價、報表試算…），漲價要 13 個地方一起改，漏一個就會變成
     「客人看到的金額」和「實際收的金額」不一樣，而且不會報錯。 */
  room_price_3:        '10800',
  room_price_4:        '12800',
  room_price_5:        '14800',
  extra_bed_price:     '1000',
  // 訂金佔總價的比例。法定上限 30%（三日以上連續假日可到 50%）。
  deposit_rate:        '30',

  /* 房型開關。雫旅未來可能停賣 3 間房的組合，所以不是寫死 3/4/5。
     關掉之後前台選不到、後端也會拒絕，不用改程式。
     至少要留一種，全關會讓整個訂房流程沒東西可選。 */
  room_3_enabled:      '1',
  room_4_enabled:      '1',
  room_5_enabled:      '1',

  /* 入住退房。本來 16:00／11:00 散在 9 個檔案 20 處，
     改時間要一處一處找，漏掉就會出現兩個頁面講不同時間。 */
  checkin_time:        '16:00',
  checkout_time:       '11:00',
  late_checkout_fee:   '500',     // 每小時，0 ＝ 不收（文案會自動收起來）
  helper_hours:        '10:00 – 21:00',

  /* 人數。基本 10 人（五間各 2 人），201、301 可各加一張床 → 上限 12。 */
  base_guests_per_room: '2',
  max_extra_beds:      '2',
};

const KEYS = Object.keys(DEFAULTS);

/* 房價表。一律從這裡取 —— 後端算錢、公開 API、後台估價共用同一份，
   所以不會出現「哪一份才對」的問題。
   值進資料庫時已經驗過，但這裡仍然防一次：壞掉就退回預設值，
   寧可用舊價也不要算出 0 元或 NaN 的訂單。 */
/* 入住規則。和 pricingFrom 一樣，壞值退回預設 —— 這些字會直接印在
   客人看的頁面和信件裡，寧可顯示舊值也不要出現空白或 NaN。 */
export function stayRulesFrom(settings) {
  const time = (v, fb) => (/^\d{1,2}:\d{2}$/.test(String(v || '').trim()) ? String(v).trim() : fb);
  const fee  = Math.trunc(Number(settings.late_checkout_fee));
  const per  = Math.trunc(Number(settings.base_guests_per_room));
  const beds = Math.trunc(Number(settings.max_extra_beds));
  const perRoom  = Number.isFinite(per) && per > 0 ? per : 2;
  const maxBeds  = Number.isFinite(beds) && beds >= 0 ? beds : 2;
  const enabled  = [3, 4, 5].filter((r) => String(settings['room_' + r + '_enabled']) !== '0');
  // 全部關掉會讓客人沒有房型可選，等於網站壞了。至少留 5 間。
  const rooms = enabled.length ? enabled : [5];
  const maxRooms = Math.max(...rooms);
  return {
    checkIn:  time(settings.checkin_time,  '16:00'),
    checkOut: time(settings.checkout_time, '11:00'),
    lateCheckoutFee: Number.isFinite(fee) && fee >= 0 ? fee : 500,
    helperHours: String(settings.helper_hours || '10:00 – 21:00'),
    enabledRooms: rooms,
    guestsPerRoom: perRoom,
    maxExtraBeds: maxBeds,
    // 「幾間房適合幾人」——不再寫死 6/8/10，房型數字一改就跟著算
    guestsFor: Object.fromEntries(rooms.map((r) => [r, r * perRoom])),
    baseGuests: maxRooms * perRoom,
    maxGuests:  maxRooms * perRoom + maxBeds,
  };
}

export async function stayRules(env) {
  return stayRulesFrom(await readSettings(env));
}

export function pricingFrom(settings) {
  const num = (v, fallback) => {
    const n = Math.trunc(Number(v));
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  const rate = Math.trunc(Number(settings.deposit_rate));
  return {
    rooms: {
      3: num(settings.room_price_3, 10800),
      4: num(settings.room_price_4, 12800),
      5: num(settings.room_price_5, 14800),
    },
    extraBed: num(settings.extra_bed_price, 1000),
    // 0 是有意義的值（完全不收訂金），所以不能用 num() 的 > 0 判斷
    depositRate: Number.isFinite(rate) && rate >= 0 && rate <= 100 ? rate : 30,
  };
}

export async function pricing(env) {
  return pricingFrom(await readSettings(env));
}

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
   「往後 N 個月」是滾動式的：今天是 2026-12-27、N=6 → 開放到 2027-06-27。
   不是「到 2027 年底」。基準是今天，每天往後推一天。滾動式的好處是永遠不用手動續約，壞處是月底的
   邊界會跳（1/31 + 1 個月），所以用 UTC 日期運算並夾回該月最後一天。 */
export function openUntilFrom(todayYmd, months) {
  const n = Math.max(1, Math.min(120, Number(months) || 6));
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
    /* 價格也公開 —— 前台報價必須和後端收費是同一份數字，
       不然客人看到的金額和實際收的會不一樣。這不是祕密資訊，
       首頁本來就印著房價。 */
    pricing: pricingFrom(s),
    stay:    stayRulesFrom(s),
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
    openMonths: Number(s.booking_open_months) || 6,  // 後台文案用，不要再自己寫死
    ...(function () {
      const r = resolveOpenUntil(s);
      return { openUntil: r.until, openMode: r.mode, openExpired: !!r.expired };
    })(),
    today: todayTW(),
    pricing: pricingFrom(s),
    stay:    stayRulesFrom(s),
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
  /* 滾動月數。1–120 之外一律退回去讓他重填，不要默默夾值 ——
     打成 60 當 6 的話，等於無聲無息開放五年的訂房，而且畫面上
     看起來一切正常。 */
  if (body.openMonths !== undefined && body.openMonths !== '') {
    const n = Math.trunc(Number(body.openMonths));
    if (!Number.isFinite(n) || n < 1 || n > 120) {
      return json({ success: false, error: '開放月數要介於 1 到 120' }, 400);
    }
    put('booking_open_months', String(n));
  }
  if (typeof body.openUntil === 'string') {
    const v = body.openUntil.trim().slice(0, 10);
    // 空＝回到自動。不是日期格式就當空，不要存半截字串進去。
    put('booking_open_until', /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '');
  }
  /* 房價。拒絕而不是默默修正 —— 打錯一個 0 就是十倍價格，
     與其存進去再讓客人看到 148,000，不如當場退回去讓老闆重填。 */
  if (body.pricing && typeof body.pricing === 'object') {
    const p = body.pricing;
    for (const k of ['3', '4', '5']) {
      if (p.rooms && p.rooms[k] !== undefined) {
        const v = Math.trunc(Number(p.rooms[k]));
        if (!Number.isFinite(v) || v <= 0 || v > 200000) {
          return json({ success: false, error: k + ' 間房的價格要介於 1 到 200000' }, 400);
        }
        put('room_price_' + k, v);
      }
    }
    if (p.extraBed !== undefined) {
      const v = Math.trunc(Number(p.extraBed));
      if (!Number.isFinite(v) || v < 0 || v > 20000) {
        return json({ success: false, error: '加床價要介於 0 到 20000' }, 400);
      }
      put('extra_bed_price', v);
    }
    if (p.depositRate !== undefined) {
      const v = Math.trunc(Number(p.depositRate));
      // 法定上限 30%，連續假日 50%。超過就是違法，直接擋。
      if (!Number.isFinite(v) || v < 0 || v > 50) {
        return json({ success: false, error: '訂金比例要介於 0 到 50（法定上限 30%，三日以上連續假日 50%）' }, 400);
      }
      put('deposit_rate', v);
    }
  }

  /* 入住規則。時間格式錯就擋 —— 這些字會直接印在客人看的頁面上，
     存進去一個 "下午四點" 會讓所有頁面同時顯示壞掉的時間。 */
  if (body.stay && typeof body.stay === 'object') {
    const st = body.stay;
    for (const [field, key] of [['checkIn', 'checkin_time'], ['checkOut', 'checkout_time']]) {
      if (typeof st[field] === 'string') {
        const v = st[field].trim();
        if (!/^\d{1,2}:\d{2}$/.test(v)) {
          return json({ success: false, error: '時間要填 HH:MM，例如 16:00' }, 400);
        }
        put(key, v);
      }
    }
    if (st.lateCheckoutFee !== undefined) {
      const v = Math.trunc(Number(st.lateCheckoutFee));
      if (!Number.isFinite(v) || v < 0 || v > 20000) {
        return json({ success: false, error: '延後退房費要介於 0 到 20000（0 ＝ 不收）' }, 400);
      }
      put('late_checkout_fee', v);
    }
    if (typeof st.helperHours === 'string') put('helper_hours', st.helperHours.trim().slice(0, 60));
    if (st.guestsPerRoom !== undefined) {
      const v = Math.trunc(Number(st.guestsPerRoom));
      if (!Number.isFinite(v) || v < 1 || v > 10) {
        return json({ success: false, error: '每間基本人數要介於 1 到 10' }, 400);
      }
      put('base_guests_per_room', v);
    }
    if (st.maxExtraBeds !== undefined) {
      const v = Math.trunc(Number(st.maxExtraBeds));
      if (!Number.isFinite(v) || v < 0 || v > 10) {
        return json({ success: false, error: '加床上限要介於 0 到 10' }, 400);
      }
      put('max_extra_beds', v);
    }
    if (Array.isArray(st.enabledRooms)) {
      const on = st.enabledRooms.map(Number).filter((r) => [3, 4, 5].includes(r));
      // 全關 = 客人沒有房型可選，整個訂房流程死掉。至少要留一種。
      if (!on.length) {
        return json({ success: false, error: '至少要開放一種房型，不然客人沒東西可訂' }, 400);
      }
      for (const r of [3, 4, 5]) put('room_' + r + '_enabled', on.includes(r) ? '1' : '0');
    }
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

/* ══════════════════════════════════════════════════════════════════
   客人收到什麼 —— 後台總覽
   ══════════════════════════════════════════════════════════════════
   用途：老闆要能隨時確認「客人現在實際拿到的資訊」有沒有跑掉。
   原則：這支 API 不自己寫死任何值，一律從真正在用的來源讀回來 ——
   site_config、closures、以及 booking.js 匯出的價格表。這樣畫面上看到的
   就是客人會看到的，不是另一份會走樣的複本。
   能改的（來源是 site_config）標 editable: true；
   寫死在程式裡的標 editable: false 並附檔案位置，老闆才知道要找人改。
*/

const GUEST_PAGES = [
  { path: '/',                 name: '首頁・訂房',     what: '房價、日曆、花火節膠囊、訂房表單' },
  { path: '/ourpinkypromise',  name: '訂房須知・退費', what: '退費階梯、入住規則、同意條款' },
  { path: '/howtogetlost',     name: '旅遊手冊',       what: '景點、交通、花火節時程（信件會附連結）' },
  { path: '/checkin-booklet',  name: '入住手冊',       what: '門鎖、設備、周邊、離開前要做的事' },
  { path: '/drift',            name: '漂流地圖',       what: '隨機景點卡，花火節說明在卡片備註裡' },
  { path: '/explore',          name: '行程・租車入口', what: '四張子頁的入口（訂單號接力目前失效）' },
  { path: '/explore/tours',    name: '行程預訂',       what: '行程商品、價格、可訂日期上限' },
  { path: '/explore/rental',   name: '租車預訂',       what: '車款、價格、可訂日期上限' },
  { path: '/explore/ferry',    name: '船票預訂',       what: '布袋－馬公船班、實名制說明' },
];

const GUEST_EMAILS = [
  { trigger: '客人送出訂房',        subject: '【雫旅】收到您的預訂申請，{姓名}',       who: '客人' },
  { trigger: '客人送出訂房',        subject: '🔔 新訂房 — {姓名}（{入住日}）',          who: '你' },
  { trigger: '後台改「已付訂」',     subject: '【雫旅】Hihi {姓名}，訂單成立',           who: '客人' },
  { trigger: '後台改「已付訂」',     subject: '✅ 訂單已付訂 — {姓名}（{入住日}）',      who: '你' },
  { trigger: '建立後 40 小時未付訂', subject: '【雫旅】{姓名}，您的預訂即將到期',        who: '客人' },
  { trigger: '建立後 48 小時未付訂', subject: '（自動取消，寄取消信）',                  who: '客人' },
  { trigger: '入住前寄出',          subject: '【雫旅】{姓名}，後天就要見面了',          who: '客人' },
  { trigger: '入住前寄出',          subject: '【雫旅】出發前，先讓你認識澎湖',          who: '客人' },
  { trigger: '後台改「取消」',       subject: '【雫旅】{姓名}，已為您辦理退訂與退款說明', who: '客人（有付訂金）' },
  { trigger: '後台改「取消」',       subject: '【雫旅】謝謝您，{姓名}',                  who: '客人（沒付訂金）' },
  { trigger: '退房後',              subject: '【雫旅】{姓名}，島嶼的餘韻',              who: '客人' },
  { trigger: '行程／租車／船票下單', subject: '【雫旅】預訂需求已收到',                  who: '客人' },
  { trigger: '行程／租車／船票下單', subject: '新{類別}訂單',                           who: '你' },
];

export async function getGuestView(request, env) {
  const s = await readSettings(env);
  const win = resolveOpenUntil(s);
  const price = pricingFrom(s);

  // 關房日（只看今天以後，過去的不用管）
  let closed = [];
  try { closed = await futureClosures(env); } catch (e) { closed = []; }

  // 匯款帳號：site_config 沒有就會退回 env 密鑰，兩者都要能分辨
  const bankFromConfig = String(s.bank_transfer_info || '').trim();
  const bankEffective  = await bankTransferInfo(env);

  const items = [
    {
      group: '房價與金額', label: '整棟房價／晚',
      value: '3 間 ' + price.rooms[3].toLocaleString()
           + '　4 間 ' + price.rooms[4].toLocaleString()
           + '　5 間 ' + price.rooms[5].toLocaleString(),
      editable: true, key: 'room_price_3',
      note: '改一次，客人看到的報價、後端實際收費、後台估價會同時跟著變。',
    },
    {
      group: '房價與金額', label: '加床／床／晚',
      value: price.extraBed.toLocaleString(),
      editable: true, key: 'extra_bed_price',
      note: '限 201、301 兩間，每筆最多 2 床。',
    },
    {
      group: '房價與金額', label: '訂金比例',
      value: '總價的 ' + price.depositRate + '%',
      editable: true, key: 'deposit_rate',
      note: '法定上限 30%（三日以上連續假日可到 50%），填超過 50 會被擋。',
    },
    {
      group: '匯款', label: '匯款帳號',
      value: bankEffective || '（還沒設定）',
      editable: true, key: 'bank_transfer_info',
      note: bankFromConfig
        ? '來自後台設定。'
        : (bankEffective
            ? '後台沒填，目前用的是 Cloudflare 的 BANK_TRANSFER_INFO 密鑰。建議填進後台，比較好改。'
            : '⚠️ 後台沒填、密鑰也沒設 —— 客人收到的確認信會沒有匯款帳號。'),
    },
    {
      group: '可訂範圍', label: '開放訂到',
      value: win.until + (win.mode === 'manual' ? '（你指定的）' : '（自動滾動 ' + s.booking_open_months + ' 個月）'),
      editable: true, key: 'booking_open_until',
      note: win.expired ? '⚠️ 你填的日期已經過了，現在自動回到滾動模式。' : '',
    },
    {
      group: '可訂範圍', label: '關房日',
      value: closed.length ? closed.length + ' 天（' + closed[0] + ' 起）' : '沒有',
      editable: true, key: '_closures', note: '在下面的「訂房設定與關房」裡加減。',
    },
    {
      group: '花火節', label: '顯示的年度與檔期',
      value: s.fireworks_year + ' 年 ' + s.fireworks_season,
      editable: true, key: 'fireworks_year',
      note: '同時顯示在首頁膠囊、旅遊手冊、入住手冊、漂流地圖四個地方。',
    },
    {
      group: '花火節', label: '膠囊連到', value: s.fireworks_url,
      editable: true, key: 'fireworks_url', note: '',
    },
    {
      group: '優惠碼', label: '老友碼',
      value: 'stilldropinn　justdropinn',
      editable: false, where: 'worker/src/routes/booking.js:196',
      note: '後面加 4 位數字年份（如 stilldropinn2027）也會通過 —— 年份只是給客人看的，系統會忽略，不會因為跨年失效。',
    },
  ];

  return json({
    success: true,
    checkedAt: todayTW(),
    items,
    pages: GUEST_PAGES,
    emails: GUEST_EMAILS,
  });
}

/* ══════════════════════════════════════════════════════════════════
   系統自我檢查
   ══════════════════════════════════════════════════════════════════
   目的：讓老闆在後台按一下就看到正式站的真實狀態，不用給任何人
   Cloudflare token。輸出可以整段複製貼給我診斷。

   刻意的限制：
   - 只讀，沒有任何 UPDATE/INSERT/DELETE
   - 只回「數量、有沒有、哪裡不對」，不含客人姓名、電話、Email
   - 匯款帳號只回「有沒有設」，不回內容
   這樣就算整段貼到對話裡，也沒有個資外流。
*/
export async function getSelfCheck(request, env) {
  const one = async (sql, ...binds) => {
    try { return await env.DB.prepare(sql).bind(...binds).first(); }
    catch (e) { return { _error: String(e && e.message || e) }; }
  };
  const all = async (sql, ...binds) => {
    try { const r = await env.DB.prepare(sql).bind(...binds).all(); return r.results || []; }
    catch (e) { return [{ _error: String(e && e.message || e) }]; }
  };

  const s = await readSettings(env);
  const price = pricingFrom(s);
  const stay  = stayRulesFrom(s);

  // 哪些設定還是預設值（代表老闆沒設過）
  const stored = await all('SELECT key FROM site_config');
  const storedKeys = new Set(stored.map((r) => r.key));
  const unset = KEYS.filter((k) => !storedKeys.has(k));

  const counts   = await one(`
    SELECT COUNT(*) total,
           SUM(status = '洽談中') pending,
           SUM(status = '已付訂') paid,
           SUM(status = '完成')   done,
           SUM(status = '取消')   cancelled
      FROM orders`);

  // 資料完整性：這些都是「會讓帳算錯但不會報錯」的狀況
  const dataIssues = await one(`
    SELECT SUM(totalPrice IS NULL)                     nullTotal,
           SUM(email IS NULL OR email = '')            noEmail,
           SUM(checkOut <= checkIn)                    badDates,
           SUM(remainingBalance != totalPrice - paidDeposit AND status != '完成') badBalance
      FROM orders`);

  const products = await one(`
    SELECT COUNT(*) total,
           SUM(active = 1)                              active,
           SUM(active = 1 AND (cost_adult IS NULL OR cost_adult = 0)) activeNoCost
      FROM tour_products`);

  const locks  = await one('SELECT COUNT(*) n FROM booking_locks');
  const orphan = await one(`
    SELECT COUNT(*) n FROM booking_locks l
     WHERE NOT EXISTS (SELECT 1 FROM orders o
                        WHERE o.orderID = l.orderID AND o.status != '取消')`);

  let closures = { n: 0 };
  try { closures = await one("SELECT COUNT(*) n FROM closures WHERE date >= date('now','+8 hours')"); }
  catch (e) { closures = { _error: '關房表還沒建立（第一次有人看日曆時會自動建）' }; }

  const win = resolveOpenUntil(s);

  return json({
    success: true,
    產生時間: todayTW(),
    設定: {
      匯款帳號有設: !!(await bankTransferInfo(env)),
      匯款帳號來源: String(s.bank_transfer_info || '').trim() ? '後台' : '環境變數或未設',
      開放訂到: win.until,
      開放模式: win.mode,
      填的日期已過期: !!win.expired,
      房價: price.rooms,
      加床: price.extraBed,
      訂金比例: price.depositRate + '%',
      入住: stay.checkIn,
      退房: stay.checkOut,
      延後退房每小時: stay.lateCheckoutFee,
      開放房型: stay.enabledRooms,
      人數: stay.baseGuests + '（加床 ' + stay.maxGuests + '）',
      花火節: s.fireworks_year + ' ' + s.fireworks_season,
      未設定過的項目: unset,
    },
    訂單: counts,
    資料異常: dataIssues,
    行程商品: products,
    鎖定: { 總數: locks && locks.n, 孤兒鎖: orphan && orphan.n },
    關房日: closures && (closures.n !== undefined ? closures.n : closures),
  });
}

/* ══════════════════════════════════════════════════════════════════
   資料修復
   ══════════════════════════════════════════════════════════════════
   只修「正確答案唯一」的兩種問題：

     孤兒鎖      訂單已取消或不存在，鎖卻留著 → 那幾天永遠訂不到。
                 正確做法只有一個：把鎖刪掉。
     尾款對不上  尾款 ≠ 總價 − 訂金 → 重算。公式是確定的。

   刻意「不」自動修的：
     總價是空的  正確金額是多少只有老闆知道，系統猜不出來
     日期顛倒    哪一邊填錯了也只有老闆知道
   這兩種只列出來，讓老闆自己到訂單頁改。亂猜會讓帳更糟。

   一律先 dry run：不帶 apply 就只回報「會動到什麼」，不改任何東西。
*/
export async function repairData(request, env) {
  const url = new URL(request.url);
  const apply = url.searchParams.get('apply') === '1';

  // ── 孤兒鎖 ──
  const orphans = await env.DB.prepare(`
    SELECT l.date, l.orderID
      FROM booking_locks l
     WHERE NOT EXISTS (
       SELECT 1 FROM orders o
        WHERE o.orderID = l.orderID AND o.status != '取消'
     )
     ORDER BY l.date
     LIMIT 500
  `).all();
  const orphanRows = orphans.results || [];

  // ── 尾款對不上（完成的單不算，它的尾款本來就被歸零）──
  const bad = await env.DB.prepare(`
    SELECT orderID, totalPrice, paidDeposit, remainingBalance,
           MAX(0, totalPrice - paidDeposit) AS shouldBe
      FROM orders
     WHERE status != '完成'
       AND totalPrice IS NOT NULL
       AND remainingBalance != MAX(0, totalPrice - paidDeposit)
     ORDER BY orderID
     LIMIT 500
  `).all();
  const badRows = bad.results || [];

  // ── 只回報、不自動修 ──
  const manual = await env.DB.prepare(`
    SELECT orderID, checkIn, checkOut, totalPrice, status,
           CASE WHEN totalPrice IS NULL THEN '總價是空的'
                ELSE '退房日不晚於入住日' END AS 問題
      FROM orders
     WHERE totalPrice IS NULL OR checkOut <= checkIn
     ORDER BY orderID
     LIMIT 200
  `).all();

  let done = { 刪掉的鎖: 0, 重算的尾款: 0 };
  if (apply) {
    for (const r of orphanRows) {
      await env.DB.prepare('DELETE FROM booking_locks WHERE date = ? AND orderID = ?')
        .bind(r.date, r.orderID).run();
      done.刪掉的鎖++;
    }
    for (const r of badRows) {
      await env.DB.prepare(
        "UPDATE orders SET remainingBalance = ?, lastUpdated = datetime('now','+8 hours'), updatedBy = ? WHERE orderID = ?"
      ).bind(r.shouldBe, '資料修復', r.orderID).run();
      done.重算的尾款++;
    }
  }

  return json({
    success: true,
    已執行: apply,
    孤兒鎖: {
      筆數: orphanRows.length,
      明細: orphanRows.slice(0, 50).map((r) => r.date + '（' + r.orderID + '）'),
    },
    尾款對不上: {
      筆數: badRows.length,
      明細: badRows.slice(0, 50).map((r) =>
        r.orderID + '：現在 ' + r.remainingBalance + ' → 應為 ' + r.shouldBe
        + '（總價 ' + r.totalPrice + ' − 訂金 ' + r.paidDeposit + '）'),
    },
    要你自己改的: (manual.results || []).map((r) =>
      r.orderID + '：' + r.問題 + '（' + r.checkIn + ' → ' + r.checkOut + '，' + r.status + '）'),
    已修復: apply ? done : '尚未執行，這只是預覽',
  });
}

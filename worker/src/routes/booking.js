import { json, normalizeDate } from '../lib/utils.js';
import { sendEmail } from '../lib/email.js';
import { bookingPendingHtml, adminNewOrderHtml } from '../lib/emailTemplates.js';
import { verifyTurnstile } from '../lib/turnstile.js';
import { rateLimitDurable } from '../lib/rateLimit.js';
import {
  bankTransferInfo,
  beyondBookingWindow,
  closedNightsBetween,
  futureClosures,
  openUntilFrom,
  pricing,
  stayRules,
  readSettings,
  todayTW,
} from './siteSettings.js';

/* ── 計價規則（後端唯一來源，前端 originalTotal 一律忽略）──────────
   包棟每晚定價：
     3 間（6 人）  → 10,800
     4 間（8 人）  → 12,800
     5 間（10 人） → 14,800
   加床（201、301 限定）：每床每晚 1,000
   前端傳 rooms (3/4/5) 與 extraBeds (0/1/2)，後端自行算總額。
────────────────────────────────────────────────────────────────── */
/* 房價現在存在 site_config，由後台設定，pricing(env) 讀出來。
   這裡是整個系統唯一真正決定「收多少錢」的地方 —— 前台報價、後台估價
   都只是顯示，以這裡算出來的為準。
   以前同一組數字在程式裡寫了 13 次，漲價漏改一處，客人看到的金額就會
   和實收金額不一樣，而且不會有任何錯誤訊息。 */
function calcOriginalTotal(price, rooms, extraBeds, checkIn, checkOut) {
  const nightly = price.rooms[Number(rooms)];
  if (!nightly) return 0;                         // 無效房型 → 0（後面會被擋）
  const nights = Math.round(
    (new Date(checkOut) - new Date(checkIn)) / 86400000
  );
  if (nights <= 0) return 0;
  return (nightly + Number(extraBeds || 0) * price.extraBed) * nights;
}

/* ── 工具 ─────────────────────────────────────────────────────────── */
/* 日期位移，全程 UTC。理由同 expandDates：本機時區解析 ＋ toISOString()
   輸出會差一天。 */
function shiftDate(ymd, days) {
  return new Date(Date.parse(ymd + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
}

function expandDates(checkIn, checkOut) {
  // 日期一律用 UTC 解析與輸出，不依賴執行環境的時區。
  // 舊版寫 new Date(d + 'T00:00:00')，那是「本機時區的午夜」，再用
  // toISOString() 轉回 UTC 就會退一天。Workers 正式環境剛好是 UTC 所以
  // 一直沒事，但這是碰巧不是保證 —— 這串日期會直接寫進 booking_locks，
  // 鎖錯夜晚是看不出來的。
  const dates = [];
  let cur = Date.parse(checkIn + 'T00:00:00Z');
  const end = Date.parse(checkOut + 'T00:00:00Z');
  while (cur < end) {
    dates.push(new Date(cur).toISOString().slice(0, 10));
    cur += 86400000;
  }
  return dates;
}

/* ── GET /api/booking/dates 取得已訂日期清單 ──────────────────────── */
export async function getBookedDates(env) {
  // agency_blocks 屬於同業夥伴自家民宿的佔房記錄，與雫旅訂單完全無關，
  // 不應出現在雫旅客戶端日曆，只以 orders 為唯一來源。
  // 只取「尚未完全過去」的訂單（checkOut 在 2 天內或未來）。已過去的訂單不影響未來日曆，
  // 不需每次載入全部歷史訂單。-2 天緩衝避開 UTC/台北時區邊界。
  const { results: orders } = await env.DB.prepare(
    `SELECT checkIn, checkOut FROM orders
     WHERE status != '取消' AND checkOut >= date('now','-2 days')`
  ).all();

  // booked      = 訂單內部佔用日（checkIn+1 到 checkOut-1），前端顯示斜線
  // boundaries  = 每筆訂單的 checkIn 日，可作退房終點，前端不顯示斜線
  // noCheckIn   = MIN_STAY 約束日：不可作入住起點，但可被更早入住的範圍掃描穿越
  const bookedSet    = new Set();
  const boundarySet  = new Set();
  const noCheckInSet = new Set();

  for (const b of orders) {
    boundarySet.add(b.checkIn);
    const all = expandDates(b.checkIn, b.checkOut);
    all.slice(1).forEach((d) => bookedSet.add(d)); // checkIn+1 到 checkOut-1
  }

  // ── 孤立短缺口偵測：缺口尾端距下一筆 checkIn 不足 MIN_STAY 晚，無法作為合法 checkIn ──
  const MIN_STAY = 2;
  const sorted = [...orders].sort((a, b) => (a.checkIn < b.checkIn ? -1 : 1));

  // 在第一筆訂單前：緊鄰 checkIn 前 (MIN_STAY-1) 天須劃掉（不可作入住起點）
  if (sorted.length > 0) {
    const firstCI = sorted[0].checkIn;
    expandDates(shiftDate(firstCI, -(MIN_STAY - 1)), firstCI)
      .forEach(d => noCheckInSet.add(d));
  }

  // 在連續訂單之間：分兩種情況
  for (let i = 0; i < sorted.length - 1; i++) {
    const gapStart = sorted[i].checkOut;
    const gapEnd   = sorted[i + 1].checkIn;
    if (gapEnd <= gapStart) continue; // 無缺口（back-to-back 或重疊）

    const gapDays = Math.round(
      (Date.parse(gapEnd + 'T00:00:00Z') - Date.parse(gapStart + 'T00:00:00Z')) / 86400000
    );

    if (gapDays < MIN_STAY) {
      // 短孤島：整段缺口不足 MIN_STAY 晚，任何日期都無法作為合法入住起點
      // 缺口本身 + gapEnd（下一筆的 checkIn / boundary）一起封鎖：
      // 因為前方已無合法入住起點能抵達 gapEnd 作為退房終點
      expandDates(gapStart, gapEnd).forEach(d => bookedSet.add(d));
      boundarySet.delete(gapEnd);
      bookedSet.add(gapEnd);
    } else {
      // 正常缺口：只約束尾端 (MIN_STAY-1) 天不可作入住起點（靜默）
      const tail = shiftDate(gapEnd, -(MIN_STAY - 1));
      const slashFrom = tail >= gapStart ? tail : gapStart;
      if (slashFrom < gapEnd) {
        expandDates(slashFrom, gapEnd).forEach(d => noCheckInSet.add(d));
      }
    }
  }

  // ── back-to-back 偵測：某日同時是 A.checkOut 又是 B.checkIn → 完全佔用
  // （gap loop 遇到 gapEnd === gapStart 會 continue，此日沒被處理）
  const checkOutSet = new Set(orders.map(b => b.checkOut));
  for (const d of [...boundarySet]) {
    if (checkOutSet.has(d)) {
      boundarySet.delete(d);
      bookedSet.add(d);
    }
  }

  // 防禦：若 boundary 落在另一訂單的內部日，視為完全封鎖
  for (const d of [...boundarySet]) {
    if (bookedSet.has(d)) boundarySet.delete(d);
  }

  // closed = 自家關房日（農曆年、家人回來、整修…）。和 booked 分開回傳，
  // 因為前端要給不同的提示文字：「已被預訂」和「這幾天不開放」對客人
  // 是兩件事，混在一起會讓人以為只是運氣不好晚了一步。
  const settings = await readSettings(env);

  return json({
    success: true,
    booked:     [...bookedSet].sort(),
    boundaries: [...boundarySet].sort(),
    noCheckIn:  [...noCheckInSet].sort(),   // MIN_STAY 約束日，不擋範圍掃描
    closed:     await futureClosures(env),
    openUntil:  openUntilFrom(todayTW(), settings.booking_open_months),
  });
}

/* ── GET /api/booking/availability 檢查日期是否可訂 ──────────────── */
export async function checkAvailability(request, env) {
  const url = new URL(request.url);
  const checkIn = normalizeDate(url.searchParams.get('checkIn'));
  const checkOut = normalizeDate(url.searchParams.get('checkOut'));
  if (!checkIn || !checkOut) return json({ available: false, error: '缺少參數' }, 400);

  // 衝突檢查直接用 SQL 找有無重疊（LIMIT 1），不再把全部訂單載入記憶體迴圈比對。
  // 重疊條件：既有 checkIn < 新 checkOut 且 既有 checkOut > 新 checkIn（日期為 YYYY-MM-DD，字串比較等同日期比較）
  const conflict = await env.DB.prepare(
    `SELECT checkIn, checkOut FROM orders
     WHERE status != '取消' AND checkIn < ? AND checkOut > ? LIMIT 1`
  ).bind(checkOut, checkIn).first();
  if (conflict) {
    return json({ available: false, conflict: { checkIn: conflict.checkIn, checkOut: conflict.checkOut } });
  }

  // 超出開放訂房範圍（預設往後 6 個月，後台填日期可覆蓋）
  if (await beyondBookingWindow(env, checkIn)) {
    const s = await readSettings(env);
    return json({
      available: false,
      beyondWindow: true,
      openUntil: openUntilFrom(todayTW(), s.booking_open_months),
      error: '線上開放預訂至 ' + openUntilFrom(todayTW(), s.booking_open_months) +
             '，更遠的日期請透過 LINE（@dropinn）與我們聯絡。',
    });
  }

  // 自家關房日
  const closed = await closedNightsBetween(env, checkIn, checkOut);
  if (closed.length) {
    return json({
      available: false,
      closed: closed.map((c) => c.date),
      error: '所選日期中有未開放的日子（' + closed.map((c) => c.date).join('、') + '）',
    });
  }

  // agency_blocks 是同業夥伴標記自己民宿的佔房，與雫旅訂單無關，不影響可用性
  return json({ available: true });
}

/* ── 查優惠碼（含年度後綴容錯）───────────────────────────────────
   先精確比對；找不到且代碼結尾是 4 位數字（老客碼可加年度，如 stilldropinn2026）
   → 去掉年份後綴再試一次，讓感謝信教學的年度寫法能自動對到基本碼。 */
async function lookupCoupon(env, code) {
  if (!code) return null;
  let row = await env.DB.prepare(
    `SELECT * FROM coupons WHERE code = ? COLLATE NOCASE AND active = 1`
  ).bind(code).first();
  if (!row) {
    const m = String(code).match(/^(.+?)(\d{4})$/);
    if (m && m[1]) {
      row = await env.DB.prepare(
        `SELECT * FROM coupons WHERE code = ? COLLATE NOCASE AND active = 1`
      ).bind(m[1]).first();
    }
  }
  return row;
}

/* ── POST /api/booking/coupon 驗證優惠碼 ─────────────────────────── */
export async function checkCoupon(request, env) {
  const body = await request.json().catch(() => ({}));
  const { code, originalTotal = 0, nights = 1 } = body;
  if (!code) return json({ valid: false });

  const row = await lookupCoupon(env, code);
  if (!row) return json({ valid: false });

  const today = new Date().toISOString().slice(0, 10);
  if (row.validFrom && today < row.validFrom) return json({ valid: false });
  if (row.validTo && today > row.validTo) return json({ valid: false });
  if (row.useLimit > 0 && row.usedCount >= row.useLimit) return json({ valid: false });

  let discountAmount = 0;
  if (row.type === 'fixed') discountAmount = Math.round(row.value);
  else if (row.type === 'percent') discountAmount = Math.floor(originalTotal * row.value / 100);
  else if (row.type === 'per_night_fixed') discountAmount = Math.round(row.value * nights);

  // 確保折扣不超過原價
  discountAmount = Math.min(discountAmount, originalTotal);

  return json({ valid: true, discountAmount, description: row.description || '' });
}

/* ── 產生 DROP-YYYYMMDD-XXX 格式的 orderID（用 system_counters 表）── */
async function generateOrderID(env, checkInISO) {
  const datePrefix = checkInISO.replace(/-/g, ''); // YYYYMMDD
  const result = await env.DB.prepare(
    `INSERT INTO system_counters (datePrefix, currentCount)
     VALUES (?, 1)
     ON CONFLICT(datePrefix) DO UPDATE SET currentCount = currentCount + 1
     RETURNING currentCount`
  ).bind(datePrefix).first();
  const seq = String(result.currentCount).padStart(3, '0');
  return `DROP-${datePrefix}-${seq}`;
}

/* ── POST /api/booking/order 建立訂單 ─────────────────────────────── */
export async function createBooking(request, env, ctx) {
  const body = await request.json().catch(() => ({}));

  // 必填欄位
  const required = ['name', 'phone', 'checkIn', 'checkOut'];
  for (const k of required) {
    if (!body[k]) return json({ success: false, error: `缺少欄位: ${k}` }, 400);
  }
  // 手機正規化（後端也做一次，前端可被繞過）：去符號、+886→09。
  // 通知與後續聯繫全靠這支號碼；歷史資料曾因號碼被當數字處理掉了開頭 0，
  // 導致簡訊發不出、客人也查不到自己的訂單，故存進 DB 前一律正規化。
  const phoneNorm = String(body.phone).replace(/[\s\-()]/g, '').replace(/^\+?886/, '0');
  if (!/^09\d{8}$/.test(phoneNorm)) {
    return json({ success: false, error: '手機號碼格式不正確，請填 09 開頭的 10 碼號碼' }, 400);
  }
  body.phone = phoneNorm;

  const checkIn = normalizeDate(body.checkIn);
  const checkOut = normalizeDate(body.checkOut);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkIn) || !/^\d{4}-\d{2}-\d{2}$/.test(checkOut)) {
    return json({ success: false, error: '日期格式錯誤' }, 400);
  }
  if (new Date(checkIn) >= new Date(checkOut)) {
    return json({ success: false, error: '退房日需晚於入住日' }, 400);
  }

  // 防機器人灌單（Turnstile）：未設定密鑰時自動略過，不影響現狀。放在最前面、任何 DB 動作之前。
  const tsOk = await verifyTurnstile(env, body.token, request.headers.get('CF-Connecting-IP'));
  if (!tsOk) {
    return json({ success: false, error: '安全驗證未通過，請重新整理頁面後再送出一次' }, 403);
  }

  // 房型 / 計價驗證：放在任何 side effect（優惠碼用量 / orderID / 鎖定）之前。
  // 否則房型無效時 return，卻已寫入 booking_locks → 留下孤兒鎖把日期永久卡死（cron 只在訂單取消時釋放）。
  const rooms     = Number(body.rooms) || 3;
  const extraBeds = Number(body.extraBeds) || 0;
  const price     = await pricing(env);
  const stay      = await stayRules(env);
  if (!price.rooms[rooms]) {
    return json({ success: false, error: '無效的房型選擇' }, 400);
  }
  /* 停賣的房型要擋在後端。前台不顯示就夠了是錯的 —— 舊分頁、快取的
     JS、或直接打 API 都繞得過去，而那種訂單進來時房間其實不開放。 */
  if (!stay.enabledRooms.includes(rooms)) {
    return json({ success: false, error: '這個房型目前沒有開放預訂，請改選其他房型或加 LINE @dropinn 詢問。' }, 400);
  }
  // 加床只有 201、301 兩間可加，所以合法值只有 0/1/2。
  // 以前只有 Number() 沒有範圍檢查：送 -8 會讓每晚單價變成 14800-8000=6800，
  // 客人可以自己把價格改低而系統完全看不出來；送 99 則是灌出假的高價訂單。
  if (!Number.isInteger(extraBeds) || extraBeds < 0 || extraBeds > stay.maxExtraBeds) {
    return json({ success: false, error: `加床數量只能是 0 到 ${stay.maxExtraBeds}` }, 400);
  }

  // 開放訂房範圍（後台設定，預設往後 6 個月）。前端也會擋，但前端擋不住
  // 直接打 API 的人 —— 之前「只能訂今年」就只做在前端，後端其實收得下來。
  if (await beyondBookingWindow(env, checkIn)) {
    const s = await readSettings(env);
    return json({
      success: false,
      error: '線上開放預訂至 ' + openUntilFrom(todayTW(), s.booking_open_months) +
             '。更遠的日期請透過 LINE（@dropinn）與我們聯絡。',
    }, 400);
  }

  // 自家關房日。放在 booking_locks 之前，否則關房的日子會留下孤兒鎖。
  const closedNights = await closedNightsBetween(env, checkIn, checkOut);
  if (closedNights.length) {
    return json({
      success: false,
      error: '所選日期中有未開放的日子（' + closedNights.map((c) => c.date).join('、') +
             '），請改選其他日期或透過 LINE（@dropinn）詢問。',
    }, 409);
  }
  const originalTotal = calcOriginalTotal(price, rooms, extraBeds, checkIn, checkOut);
  if (originalTotal <= 0) {
    return json({ success: false, error: '計價失敗，請確認入住/退房日期' }, 400);
  }

  // 快速初步衝突檢查（SELECT，不鎖定；真正的原子防呆是後面的 booking_locks batch）
  // 直接用 SQL 找重疊，不載入全表。重疊：既有 checkIn < 新 checkOut 且 既有 checkOut > 新 checkIn
  const preConflict = await env.DB.prepare(
    `SELECT 1 FROM orders WHERE status != '取消' AND checkIn < ? AND checkOut > ? LIMIT 1`
  ).bind(checkOut, checkIn).first();
  if (preConflict) {
    return json({ success: false, error: '所選日期已被預訂' }, 409);
  }

  // 驗證優惠碼（若有）
  let discountAmount = 0;
  let discountType = '';
  let discountValue = '';
  let couponToConsume = null;   // #3：建單成功後才扣用量，避免鎖衝突/驗證失敗時虛耗限量券
  if (body.discountCode) {
    const row = await lookupCoupon(env, body.discountCode);
    if (row) {
      discountType = row.type || '';
      discountValue = String(row.value || '');
      // 晚數與原價一律用後端算的，前端送的 body.nights / body.originalTotal 只供顯示。
      // 原本兩者都信前端：per_night_fixed 型的券（目前兩張都是）只要把 nights 改大，
      // 折扣就能超過整筆訂單金額，totalPrice 被壓成 0。
      const nights = Math.round(
        (Date.parse(checkOut + 'T00:00:00Z') - Date.parse(checkIn + 'T00:00:00Z')) / 86400000
      );
      if (row.type === 'fixed') discountAmount = Math.round(row.value);
      else if (row.type === 'percent') discountAmount = Math.floor(originalTotal * row.value / 100);
      else if (row.type === 'per_night_fixed') discountAmount = Math.round(row.value * nights);

      // 確保折扣不超過原價
      discountAmount = Math.min(discountAmount, originalTotal);
      couponToConsume = row.code;   // 用實際對到的券碼（年度後綴會對到基本碼），建單成功後才扣用量
    }
  }

  // 生成 orderID
  const orderID = await generateOrderID(env, checkIn);

  // ── 原子鎖定每一個入住夜晚（解決 race condition）─────────────────
  // booking_locks 表以 date 為 PRIMARY KEY；
  // D1 .batch() 是原子性的，任何一晚已被鎖就整批 FAIL → 409。
  const lockNights = expandDates(checkIn, checkOut); // checkIn 到 checkOut-1
  const lockStmts = lockNights.map((d) =>
    env.DB.prepare(
      `INSERT INTO booking_locks (date, orderID) VALUES (?, ?)`
    ).bind(d, orderID)
  );
  try {
    await env.DB.batch(lockStmts);
  } catch (_) {
    // UNIQUE constraint 衝突 → 有另一筆訂單在同時下單且已鎖到同一天
    return json({ success: false, error: '所選日期剛剛已被預訂，請重新選擇' }, 409);
  }

  // rooms / extraBeds / originalTotal 已於鎖定前驗證並算好（見上）。
  // 折扣也已經用後端的 originalTotal 與晚數算過，這裡不需要再重算一次。
  const totalPrice = Math.max(0, originalTotal - discountAmount);
  const remainingBalance = totalPrice;

  // ── 老客人判斷：同手機號碼有過「已付訂」或「完成」訂單 ────────
  const returningRow = await env.DB.prepare(
    `SELECT orderID FROM orders
     WHERE phone = ? AND status IN ('已付訂','完成') LIMIT 1`
  ).bind(body.phone).first();
  const isReturningGuest = returningRow ? 1 : 0;
  // 招待內容不自動帶。老客人標記照舊（報表要用），但要不要招待、招待什麼，
  // 由你看訂單當下決定 —— 自動寫死的那句「招待仙草冰」會一直掛在訂單上，
  // 就算當次沒招待也擦不掉。
  const complimentaryNote = '';

  // 寫入 orders 表（對齊 0001_init.sql 完整 schema）
  /* 鎖已經寫進去了，訂單還沒。這中間若 INSERT 失敗（欄位型別、磁碟、
     任何原因），鎖會留下來變成孤兒 —— 那幾天從此客人訂不到，日曆顯示
     「已訂」卻查無訂單，完全看不出原因。所以包 try，失敗就把鎖收回去。 */
  try {
  await env.DB.prepare(`
    INSERT INTO orders (
      orderID, name, phone, email,
      checkIn, checkOut, rooms, extraBeds,
      originalTotal, totalPrice, paidDeposit, remainingBalance,
      discountCode, discountType, discountValue, discountAmount,
      isReturningGuest, complimentaryNote,
      sourceType, agencyName, addonAmount, extraIncome,
      notes, internalNotes, housekeepingNote, hasCarRental,
      status, cancelReason,
      agreementSignedName, agreementSignedAt,
      lastUpdated, updatedBy, timestamp
    ) VALUES (
      ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?,
      ?, ?,
      ?, ?, ?
    )
  `).bind(
    orderID, body.name, body.phone, body.email || '',
    checkIn, checkOut, rooms, extraBeds,
    originalTotal, totalPrice, 0, remainingBalance,
    body.discountCode || '', discountType, discountValue, discountAmount,
    isReturningGuest, complimentaryNote,
    '自家', '', 0, 0,
    body.notes || '', '', '', 0,
    '洽談中', '',
    body.agreementSignedName || '', body.agreementSignedAt || '',
    new Date().toISOString(), 'web',
    new Date().toISOString()
  ).run();
  } catch (e) {
    // 訂單沒建成，鎖就不能留 —— 否則那幾天永遠訂不到而且查無訂單。
    await env.DB.prepare(`DELETE FROM booking_locks WHERE orderID = ?`)
      .bind(orderID).run()
      .catch((e2) => console.error('[booking] 回收孤兒鎖失敗', orderID, e2));
    console.error('[booking] 建單失敗，已回收鎖', orderID, e);
    return json({ success: false, error: '訂單建立失敗，請再試一次或加 LINE @dropinn' }, 500);
  }

  // #3：優惠碼用量在「建單成功後」才扣（前面鎖衝突/驗證失敗就不會虛耗限量券）
  if (couponToConsume) {
    await env.DB.prepare(
      `UPDATE coupons SET usedCount = usedCount + 1
       WHERE code = ? COLLATE NOCASE AND (useLimit = 0 OR usedCount < useLimit)`
    ).bind(couponToConsume).run();
  }

  // ── 建立一張空的 cost_rows，讓後台有東西可以編 ────────────────
  // 所有成本一律從 0 開始，有實際支出再自己填。原本老客人會自動帶
  // 招待費 200 ＋ 備註「招待仙草冰」，但那是「預設會發生」的假設，
  // 不是事實 —— 沒招待的那幾單也照算，成本就虛增了。
  await env.DB.prepare(`
    INSERT OR IGNORE INTO cost_rows
      (orderID, name, checkIn, rebateAmount, complimentaryAmount, otherCost, addonCost, note)
    VALUES (?, ?, ?, 0, 0, 0, 0, '')
  `).bind(orderID, body.name, checkIn).run();

  // ── 發信通知（ctx.waitUntil 確保 Worker 不提早 kill）───────────
  const orderForEmail = {
    // _stay：入住／退房時間，信件樣板用它取代寫死的 16:00／11:00
    _stay: stay,
    orderID, name: body.name, phone: body.phone, email: body.email || '',
    checkIn, checkOut, totalPrice, remainingBalance,
    notes: body.notes || '',
  };

  const emailTasks = [];

  // 洽談中確認信給客人（48h LINE 催促版）
  if (orderForEmail.email) {
    emailTasks.push(
      sendEmail(env, {
        to: orderForEmail.email,
        subject: `【雫旅】Hihi ${body.name}，預約申請已收到`,
        html: bookingPendingHtml(orderForEmail),
      }).catch((e) => console.error('[booking/email] 客人洽談中確認信失敗:', e))
    );
  }

  // 管理員通知
  const adminEmail = env.ADMIN_NOTIFY_EMAIL;
  if (adminEmail) {
    emailTasks.push(
      sendEmail(env, {
        to: adminEmail,
        subject: `🔔 新訂單通知 — ${body.name}（${checkIn}）`,
        html: adminNewOrderHtml(orderForEmail),
      }).catch((e) => console.error('[booking/email] 管理員通知失敗:', e))
    );
  }

  // 確保 Worker 回傳 response 後繼續跑完所有寄信任務
  if (emailTasks.length && ctx?.waitUntil) {
    ctx.waitUntil(Promise.all(emailTasks));
  }

  // 訂金 = 總價 30%，連同匯款資訊回給成功畫面顯示。
  // 匯款帳號存 site_config（後台可改），沒設才回退到舊的 BANK_TRANSFER_INFO
  // secret。兩邊都不寫死在前端 → 不會進公開 repo。
  return json({
    success: true,
    orderID,
    bookingId: orderID,
    depositAmount: Math.round(totalPrice * price.depositRate / 100),
    bankInfo: await bankTransferInfo(env),
  });
}

/* ── GET /api/booking/lookup 客人自助查詢預約狀態 ──────────────────
   雙條件比對：訂單編號 + 電話都對才回資料（只回必要欄位，不回姓名/備註）。
   電話只比數字，容忍 0912-345-678 / 0912345678 等輸入差異。 */
const LOOKUP_STATUS_LABELS = {
  '洽談中': '已收到預約，等待訂金確認',
  '已付訂': '訂金已確認，預約成立',
  '完成':   '已完成入住，謝謝您',
  '取消':   '此筆預約已取消',
};

const TOUR_KIND_LABEL = { rental: '租車', ferry: '船票', tour: '行程' };

/* 姓名比對：去掉半形與全形空白再比，「林 庭如」也查得到 */
function normNameForLookup(n) { return String(n || '').replace(/[\s　]/g, ''); }

export async function lookupBooking(request, env) {
  const url = new URL(request.url);
  const orderID = (url.searchParams.get('orderID') || '').trim();
  const name = normNameForLookup(url.searchParams.get('name'));
  const phone = (url.searchParams.get('phone') || '').trim();
  const digits = (s) => String(s || '').replace(/\D/g, '');
  const phoneDigits = digits(phone);

  // 兩種查法：姓名＋電話（主要，客人記不住編號）／編號＋電話（舊信件教的方式，保留）
  if (!phoneDigits || (!orderID && !name)) {
    return json({ success: false, error: '請提供姓名與聯絡電話' }, 400);
  }

  // 姓名＋電話屬弱驗證：兩個欄位都要完全相符，並加速率限制擋枚舉。
  // 這裡回的內容（日期、金額、狀態）本來就會寄到客人信箱；
  // 真正敏感的成本與內部備註一律不出現在這支 API。
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (!(await rateLimitDurable(env, `lookup:${ip}`, 20, 600))) {
    return json({ success: false, error: '查詢太頻繁，請稍後再試' }, 429);
  }

  const rows = orderID
    ? await env.DB.prepare(
        `SELECT orderID, status, checkIn, checkOut, rooms, extraBeds,
                totalPrice, paidDeposit, remainingBalance, phone, name
         FROM orders WHERE orderID = ?`
      ).bind(orderID).all()
    : await env.DB.prepare(
        `SELECT orderID, status, checkIn, checkOut, rooms, extraBeds,
                totalPrice, paidDeposit, remainingBalance, phone, name
         FROM orders
         WHERE replace(replace(name,' ',''),'　','') = ?
         ORDER BY checkIn DESC`
      ).bind(name).all();

  const matched = (rows.results || []).filter((o) => digits(o.phone) === phoneDigits);

  // 同時撈加購（租車／行程／船票）—— 客人心裡不會分「訂房系統」和「租車系統」
  let addons = [];
  try {
    const ar = await env.DB.prepare(
      `SELECT id, kind, bookingOrderID, status, sellAmount, detail, contactName, contactPhone
       FROM tour_orders WHERE status <> '已取消' ORDER BY createdAt DESC`
    ).all();
    addons = (ar.results || [])
      .filter((r) => digits(r.contactPhone) === phoneDigits
        && (!name || normNameForLookup(r.contactName) === name))
      .map((r) => {
        let d = {};
        try { d = JSON.parse(r.detail || '{}'); } catch (e) { /* 壞 JSON 不影響其他筆 */ }
        const segs = Array.isArray(d.segments) ? d.segments : [];
        return {
          orderId: r.id,
          kindLabel: TOUR_KIND_LABEL[r.kind] || '行程',
          bookingOrderID: r.bookingOrderID || '',
          status: r.status,
          total: r.sellAmount || 0,
          productName: d.productName || '',
          date: d.date || d.outDate || '',
          // 只回對客欄位：不回 unitFee／fee（我方拆帳用）
          segments: segs.map((s) => ({
            carName: s.carName || '', seats: s.seats || null, qty: s.qty || 1,
            pickup: s.pickup || '', return: s.return || '',
            pickupStore: s.pickupStore || s.store || '',
            returnStore: s.returnStore || s.store || '',
          })),
        };
      });
  } catch (e) {
    console.error('[lookup] 加購查詢失敗', e);   // 加購查不到不該讓整個查詢失敗
  }

  if (!matched.length && !addons.length) {
    // 查無與不符回同一句，避免被拿來探測某人有沒有訂單
    return json({ success: false, error: '查無資料，請確認姓名與電話是否正確' }, 404);
  }

  // 先取一次匯款帳號與訂金比例，map 裡不能 await
  const bankInfoText = await bankTransferInfo(env);
  const lookupPrice  = await pricing(env);

  const orders = matched.map((order) => ({
    orderID: order.orderID,
    status: order.status,
    statusLabel: LOOKUP_STATUS_LABELS[order.status] || order.status,
    checkIn: order.checkIn,
    checkOut: order.checkOut,
    rooms: order.rooms,
    extraBeds: order.extraBeds,
    totalPrice: order.totalPrice,
    paidDeposit: order.paidDeposit,
    remainingBalance: order.remainingBalance,
    depositDue: Math.round(Number(order.totalPrice || 0) * lookupPrice.depositRate / 100),
    // 洽談中才附匯款資訊（弄丟成功畫面的客人可再查到帳號）
    bankInfo: order.status === '洽談中' ? bankInfoText : '',
  }));

  // order 單數欄位保留給舊版前端（只回第一筆），orders/addons 是新版
  return json({ success: true, order: orders[0] || null, orders, addons });
}

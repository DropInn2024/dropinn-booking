/**
 * 後台訂單管理路由
 *
 * 對應的資料表：
 *   orders                 — 訂單主表（0001_init.sql）
 *   cost_rows              — 訂單成本（0001_init.sql；對應 GAS 支出_2026 表）
 *   monthly_expenses       — 月固定支出（0001_init.sql）
 *
 * 所有 handler 都假設外部已通過 owner 角色檢查。
 */

import { json } from '../lib/utils.js';
import { cancelLinkedTourOrders } from './tours.js';
import { sendEmail } from '../lib/email.js';
import { bookingConfirmHtml, cancellationHtml, thankYouHtml, adminStatusNotifyHtml } from '../lib/emailTemplates.js';
import { stayRules } from './siteSettings.js';

/* ── orders 表允許更新的欄位白名單 ─────────────────────────────────
   不允許動：orderID（主鍵）、timestamp（建立時間）。lastUpdated/updatedBy
   會由 handler 自動寫入。 */
const ORDER_UPDATABLE_FIELDS = [
  'name', 'phone', 'email',
  'checkIn', 'checkOut', 'rooms', 'extraBeds',
  'originalTotal', 'totalPrice', 'paidDeposit', 'remainingBalance',
  'discountCode', 'discountType', 'discountValue', 'discountAmount',
  'isReturningGuest', 'complimentaryNote',
  'sourceType', 'agencyName', 'addonAmount', 'addonCollected', 'extraIncome',
  'notes', 'internalNotes', 'housekeepingNote', 'hasCarRental',
  'status', 'cancelReason', 'refundedAt', 'cancellationFee',
  // 註：已移除死欄位 reminderSent（無任何查詢使用；實際寄信旗標為
  //     pendingWarningSent（40h 警告）與 checkInReminderSent（入住前一天提醒））
  'emailSent', 'travelGuideSent', 'travelGuideSentAt',
  'publicCalendarEventID', 'housekeepingCalendarEventID',
  'lastCalendarSync', 'calendarSyncStatus', 'calendarSyncNote',
  'agreementSignedName', 'agreementSignedAt',
];

/* ── 把 LIKE 搜尋字串包成 %xxx% 並 escape 萬用字元 ──────────────── */
function likePattern(s) {
  return '%' + String(s).replace(/[%_]/g, (c) => '\\' + c) + '%';
}

/* ── GET /api/orders ─────────────────────────────────────────────
   query: status, month (YYYY-MM), search */
export async function listOrders(request, env) {
  const url = new URL(request.url);
  const status = url.searchParams.get('status') || '';
  const month  = url.searchParams.get('month')  || '';
  const search = url.searchParams.get('search') || '';

  const where = [];
  const binds = [];

  if (status) {
    where.push('status = ?');
    binds.push(status);
  }
  if (/^\d{4}-\d{2}$/.test(month)) {
    where.push('substr(checkIn, 1, 7) = ?');
    binds.push(month);
  }
  if (search) {
    where.push("(name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' OR orderID LIKE ? ESCAPE '\\')");
    const p = likePattern(search);
    binds.push(p, p, p);
  }

  const sql = `
    SELECT * FROM orders
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY checkIn DESC
    LIMIT 200
  `;
  const stmt = env.DB.prepare(sql);
  const rows = await (binds.length ? stmt.bind(...binds) : stmt).all();
  return json({ success: true, orders: rows.results || [] });
}

/* ── GET /api/orders/:orderId ────────────────────────────────── */
export async function getOrder(_request, env, orderId) {
  if (!orderId) return json({ success: false, error: '缺少 orderId' }, 400);

  const order = await env.DB.prepare(
    `SELECT * FROM orders WHERE orderID = ?`
  ).bind(orderId).first();
  if (!order) return json({ success: false, error: '找不到訂單' }, 404);

  const costs = await env.DB.prepare(
    `SELECT * FROM cost_rows WHERE orderID = ? ORDER BY id`
  ).bind(orderId).all();

  return json({ success: true, order, costs: costs.results || [] });
}

/* ── PATCH /api/orders/:orderId ─────────────────────────────────
   只接受白名單欄位的部份更新。 */
/* cancelMailSent 自己長出來 —— 部署只推 Worker，不跑 migrations，
   所以新欄位必須在程式裡自備。SQLite 沒有 ADD COLUMN IF NOT EXISTS，
   只能試著加、已存在就吞掉錯誤。成功與否都只試一次。 */
let _mailFlagsReady = false;
async function ensureMailFlags(env) {
  if (_mailFlagsReady) return;
  _mailFlagsReady = true;
  try {
    await env.DB.exec('ALTER TABLE orders ADD COLUMN cancelMailSent INTEGER NOT NULL DEFAULT 0');
  } catch (e) {
    // 已經有這個欄位就是正常狀況，不是錯誤
  }
}

export async function updateOrder(request, env, orderId, user, ctx) {
  if (!orderId) return json({ success: false, error: '缺少 orderId' }, 400);

  const body = await request.json().catch(() => ({}));

  /* 誤送 cost_rows 欄位的防呆：這些欄位屬於另一張表，白名單不收。
     2026-08 發現前端曾把它們塞進本 API，結果被靜默丟棄——「招待費填了存不進去」
     整整一段時間沒人發現。現在明確回錯，不再讓資料無聲消失。 */
  const COST_ROW_FIELDS = ['rebateAmount', 'complimentaryAmount', 'otherCost', 'addonCost', 'costNote'];
  const misrouted = COST_ROW_FIELDS.filter((f) => Object.prototype.hasOwnProperty.call(body, f));
  if (misrouted.length) {
    return json({
      success: false,
      error: `成本欄位（${misrouted.join('、')}）請改用 PUT /api/orders/:id/costs 寫入`,
    }, 400);
  }

  const sets = [];
  const binds = [];
  // 狀態→完成 一律強制 remainingBalance = 0，
  // 不接受 body 傳入的值（避免 UI 順手把舊金額寫回來）
  const completing = body.status === '完成';

  // 金額欄位驗證：必須是 ≥0 的有限數字，否則整筆拒絕。
  // 防前端 NaN→JSON null（曾把 totalPrice 寫成 NULL 讓營收無聲少算）與負數/字串垃圾。
  const MONEY_FIELDS = ['originalTotal', 'totalPrice', 'paidDeposit', 'remainingBalance', 'addonAmount', 'extraIncome', 'cancellationFee'];
  for (const f of MONEY_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, f)) {
      const n = Number(body[f]);
      if (body[f] === null || !Number.isFinite(n) || n < 0) {
        return json({ success: false, error: `金額欄位 ${f} 需為大於等於 0 的數字` }, 400);
      }
      body[f] = Math.trunc(n);
    }
  }

  // 確認訂單存在（並取金額現值，供尾款導出）
  /* 改單時也要擋日期顛倒。後台「建立」訂單有擋（notforyouAdmin.js
     「退房日需晚於入住日」），但「修改」這條路完全沒有 —— 手滑把退房
     改到入住之前，晚數會變成 0 或負數，房務費、營收、尾款全部跟著錯，
     而且不會有任何錯誤訊息。 */
  if (Object.prototype.hasOwnProperty.call(body, 'checkIn') ||
      Object.prototype.hasOwnProperty.call(body, 'checkOut')) {
    const ci = String(body.checkIn  ?? '').slice(0, 10);
    const co = String(body.checkOut ?? '').slice(0, 10);
    const cur = await env.DB.prepare('SELECT checkIn, checkOut FROM orders WHERE orderID = ?')
      .bind(orderId).first();
    const finalIn  = /^\d{4}-\d{2}-\d{2}$/.test(ci) ? ci : String(cur?.checkIn  || '');
    const finalOut = /^\d{4}-\d{2}-\d{2}$/.test(co) ? co : String(cur?.checkOut || '');
    if (!finalIn || !finalOut) {
      return json({ success: false, error: '日期格式錯誤' }, 400);
    }
    if (finalOut <= finalIn) {
      return json({ success: false, error: '退房日需晚於入住日' }, 400);
    }
  }

  await ensureMailFlags(env);
  const exists = await env.DB.prepare(
    `SELECT orderID, totalPrice, paidDeposit, checkIn, checkOut, status,
            emailSent, cancelMailSent, postStayThankYouSent
       FROM orders WHERE orderID = ?`
  ).bind(orderId).first();
  if (!exists) return json({ success: false, error: '找不到訂單' }, 404);

  // 尾款一致性：只要動到總價或訂金，尾款一律由後端導出（總價−訂金，下限 0），
  // 不信前端算的值 → 資料庫永遠滿足「尾款 = 總價 − 訂金」
  if (!completing && (Object.prototype.hasOwnProperty.call(body, 'totalPrice') || Object.prototype.hasOwnProperty.call(body, 'paidDeposit'))) {
    const t = Object.prototype.hasOwnProperty.call(body, 'totalPrice') ? body.totalPrice : (Number(exists.totalPrice) || 0);
    const d = Object.prototype.hasOwnProperty.call(body, 'paidDeposit') ? body.paidDeposit : (Number(exists.paidDeposit) || 0);
    body.remainingBalance = Math.max(0, t - d);
  }

  for (const field of ORDER_UPDATABLE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, field)) {
      // 完成狀態下，忽略 body 傳的 remainingBalance；最後會被強制設 0
      if (completing && field === 'remainingBalance') continue;
      sets.push(`${field} = ?`);
      binds.push(body[field]);
    }
  }

  if (completing) {
    sets.push(`remainingBalance = 0`);
    // 手動改「完成」時同步標記感謝信已處理，避免隔天 02:00 cron 再寄一次（重複寄信）
    sets.push(`postStayThankYouSent = 1`);
  }

  /* 日期一改，之前寄出的信就全部過期了 —— 確認信寫的是舊日期、入住提醒會在
     錯的那天寄、旅遊手冊與感謝信的時機也跟著跑掉。所以只要 checkIn 或 checkOut
     真的變了，就把跟日期綁定的旗標清掉，讓該寄的重寄一次。
     pendingWarningSent 不清：它算的是「建立後幾小時沒付訂」，與住宿日期無關。
     cancelMailSent 也不清：取消信跟日期沒關係，改日期不該再寄一次取消信。 */
  const newIn  = Object.prototype.hasOwnProperty.call(body, 'checkIn')  ? String(body.checkIn  || '') : null;
  const newOut = Object.prototype.hasOwnProperty.call(body, 'checkOut') ? String(body.checkOut || '') : null;
  const datesChanged =
    (newIn  !== null && newIn  !== String(exists.checkIn  || '')) ||
    (newOut !== null && newOut !== String(exists.checkOut || ''));
  /* 這封信到底該不該寄 —— 用「改之前」的旗標判斷，並在同一次 UPDATE 寫回去，
     避免寄完才寫、中途失敗就漏記，下次又重寄。 */
  const confirmAlreadySent = !datesChanged && Number(exists.emailSent) === 1;
  const cancelAlreadySent  = Number(exists.cancelMailSent) === 1;
  const thanksAlreadySent  = !datesChanged && Number(exists.postStayThankYouSent) === 1;
  const willSendConfirm = body.status === '已付訂' && !confirmAlreadySent;
  const willSendCancel  = body.status === '取消'   && !cancelAlreadySent;

  /* 一個欄位只能在同一句 UPDATE 裡出現一次。日期改了要把旗標清成 0，但這一輪
     又要寄信的那幾封得同時標成 1 —— 兩邊都 push 就會變成
     SET emailSent = 0, ..., emailSent = 1，靠 SQLite「取最後一個」才剛好對。
     不靠那個行為，這裡直接算出每個旗標的最終值再寫一次。 */
  const flagFinal = {};
  if (datesChanged) {
    flagFinal.emailSent = 0;
    flagFinal.checkInReminderSent = 0;
    flagFinal.travelGuideSent = 0;
    flagFinal.postStayThankYouSent = 0;
  }
  if (willSendConfirm) flagFinal.emailSent = 1;
  if (willSendCancel)  flagFinal.cancelMailSent = 1;
  for (const [col, v] of Object.entries(flagFinal)) sets.push(col + ' = ' + v);

  if (!sets.length) return json({ success: false, error: '無可更新欄位' }, 400);

  // 一律更新 lastUpdated / updatedBy
  sets.push(`lastUpdated = datetime('now', '+8 hours')`);
  sets.push(`updatedBy = ?`);
  binds.push(user?.displayName || user?.userId || 'admin');

  binds.push(orderId);
  await env.DB.prepare(
    `UPDATE orders SET ${sets.join(', ')} WHERE orderID = ?`
  ).bind(...binds).run();

  // 取消時釋放 booking_locks，讓日期可再被預訂
  if (body.status === '取消') {
    await env.DB.prepare(
      `DELETE FROM booking_locks WHERE orderID = ?`
    ).bind(orderId).run();
    // 連動取消關聯的租車/行程訂單（資料保留，只改狀態）
    await cancelLinkedTourOrders(env, orderId, '房間訂單取消連動')
      .catch((e) => console.error('[orders] 連動取消租車失敗:', e));
  }

  /* ── 狀態變更時寄信 ───────────────────────────────────────────
     寄過就不再寄。以前這裡沒有任何旗標：在後台把狀態點成「已付訂」會寄確認信，
     不小心切走再切回來就再寄一次；取消也一樣。客人會連收好幾封一模一樣的信。
     規則：每種信一輩子只寄一次，除非住宿日期被改過（上面會把旗標清掉）。
     datesChanged 時即使狀態沒變也要補寄，因為客人手上那封寫的是舊日期。 */
  const newStatus = body.status;
  const statusChanged = newStatus && newStatus !== String(exists.status || '');
  if (newStatus === '已付訂' || newStatus === '取消' || newStatus === '完成') {
    const _row = await env.DB.prepare(
      `SELECT * FROM orders WHERE orderID = ?`
    ).bind(orderId).first();
    // _stay 讓信件印出後台設定的入住／退房時間，而不是寫死的 16:00／11:00
    const updated = _row ? Object.assign({}, _row, { _stay: await stayRules(env) }) : _row;

    if (updated) {
      const adminEmail = env.ADMIN_NOTIFY_EMAIL;
      // 收集寄信任務，最後統一交給 ctx.waitUntil；否則 response 一回傳，
      // Worker 會中止未 await 的寄信 → 確認信/退款通知會無聲掉信。
      const tasks = [];

      if (willSendConfirm) {
        // 客人：正式確認信
        if (updated.email) {
          tasks.push(sendEmail(env, {
            to: updated.email,
            subject: `【雫旅】Hihi ${updated.name}，訂單成立`,
            html: bookingConfirmHtml(updated),
          }).catch((e) => console.error('[orders/email] 已付訂確認信失敗:', e)));
        }
        // 管理員：已付訂通知
        if (adminEmail) {
          tasks.push(sendEmail(env, {
            to: adminEmail,
            subject: `✅ 訂單已付訂 — ${updated.name}（${updated.checkIn}）`,
            html: adminStatusNotifyHtml(updated, '已付訂'),
          }).catch((e) => console.error('[orders/email] 管理員已付訂通知失敗:', e)));
        }
      } else if (willSendCancel) {
        const hasDeposit = Number(updated.paidDeposit) > 0;
        // 客人：取消通知
        if (updated.email) {
          tasks.push(sendEmail(env, {
            to: updated.email,
            subject: hasDeposit
              ? `【雫旅】${updated.name}，已為您辦理退訂與退款說明`
              : `【雫旅】謝謝您，${updated.name}`,
            html: cancellationHtml(updated),
          }).catch((e) => console.error('[orders/email] 取消通知失敗:', e)));
        }
        // 管理員：取消通知
        if (adminEmail) {
          tasks.push(sendEmail(env, {
            to: adminEmail,
            subject: `❌ 訂單已取消 — ${updated.name}（${updated.checkIn}）`,
            html: adminStatusNotifyHtml(updated, '取消'),
          }).catch((e) => console.error('[orders/email] 管理員取消通知失敗:', e)));
        }
      } else if (newStatus === '完成' && !thanksAlreadySent) {
        // 完成 → 退房感謝信（只寄客人，每日 Cron 的批次版本才是主要管道）
        // 旗標在上面 completing 區塊寫 1，這裡只負責「已經是 1 就別再寄」。
        if (updated.email) {
          tasks.push(sendEmail(env, {
            to: updated.email,
            subject: `【雫旅】${updated.name}，島嶼的餘韻`,
            html: thankYouHtml(updated),
          }).catch((e) => console.error('[orders/email] 感謝信失敗:', e)));
        }
      }

      // 確保 response 回傳後寄信任務仍跑完（沒有 ctx 時退回 await）
      if (tasks.length) {
        if (ctx?.waitUntil) ctx.waitUntil(Promise.all(tasks));
        else await Promise.all(tasks);
      }
    }
  }

  return json({ success: true });
}

/* ── DELETE /api/orders/:orderId（軟刪除）──────────────────────── */
export async function deleteOrder(request, env, orderId, user, ctx) {
  if (!orderId) return json({ success: false, error: '缺少 orderId' }, 400);

  const body = await request.json().catch(() => ({}));
  const reason = body.reason || '';

  const exists = await env.DB.prepare(
    `SELECT orderID, status, email FROM orders WHERE orderID = ?`
  ).bind(orderId).first();
  if (!exists) return json({ success: false, error: '找不到訂單' }, 404);

  await env.DB.prepare(`
    UPDATE orders
    SET status = '取消',
        cancelReason = ?,
        lastUpdated = datetime('now', '+8 hours'),
        updatedBy = ?
    WHERE orderID = ?
  `).bind(reason, user?.displayName || user?.userId || 'admin', orderId).run();

  // 釋放佔位鎖，讓日期可再被預訂
  await env.DB.prepare(
    `DELETE FROM booking_locks WHERE orderID = ?`
  ).bind(orderId).run();

  // 寄取消通知給客人
  if (exists.email) {
    const cancelled = await env.DB.prepare(
      `SELECT * FROM orders WHERE orderID = ?`
    ).bind(orderId).first();
    if (cancelled) {
      const hasDeposit = Number(cancelled.paidDeposit) > 0;
      const subject = hasDeposit
        ? `【雫旅】${cancelled.name}，已為您辦理退訂與退款說明`
        : `【雫旅】謝謝您，${cancelled.name}`;
      // 同 updateOrder：收集後統一 waitUntil，避免 response 回傳後寄信被中止。
      const tasks = [];
      tasks.push(sendEmail(env, {
        to: cancelled.email,
        subject,
        html: cancellationHtml(cancelled),
      }).catch((e) => console.error('[orders/delete/email] 取消通知失敗:', e)));

      // 管理員取消通知
      const adminEmail = env.ADMIN_NOTIFY_EMAIL;
      if (adminEmail) {
        tasks.push(sendEmail(env, {
          to: adminEmail,
          subject: `❌ 訂單已取消 — ${cancelled.name}（${cancelled.checkIn}）`,
          html: adminStatusNotifyHtml(cancelled, '取消'),
        }).catch((e) => console.error('[orders/delete/email] 管理員取消通知失敗:', e)));
      }

      if (tasks.length) {
        if (ctx?.waitUntil) ctx.waitUntil(Promise.all(tasks));
        else await Promise.all(tasks);
      }
    }
  }

  return json({ success: true });
}

/* ── GET /api/orders/:orderId/costs ─────────────────────────── */
export async function listOrderCosts(_request, env, orderId) {
  if (!orderId) return json({ success: false, error: '缺少 orderId' }, 400);
  const rows = await env.DB.prepare(
    `SELECT * FROM cost_rows WHERE orderID = ? ORDER BY id`
  ).bind(orderId).all();
  return json({ success: true, costs: rows.results || [] });
}

/* ── PUT /api/orders/:orderId/costs ─────────────────────────────
   每張訂單只保留一筆成本列：先刪後 INSERT。 */
export async function upsertOrderCost(request, env, orderId) {
  if (!orderId) return json({ success: false, error: '缺少 orderId' }, 400);

  const body = await request.json().catch(() => ({}));

  const order = await env.DB.prepare(
    `SELECT orderID, name, checkIn FROM orders WHERE orderID = ?`
  ).bind(orderId).first();
  if (!order) return json({ success: false, error: '找不到訂單' }, 404);

  const toInt = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : 0;
  };

  await env.DB.batch([
    env.DB.prepare(`DELETE FROM cost_rows WHERE orderID = ?`).bind(orderId),
    env.DB.prepare(`
      INSERT INTO cost_rows
        (orderID, name, checkIn, rebateAmount, complimentaryAmount,
         otherCost, addonCost, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      orderId,
      body.name ?? order.name,
      body.checkIn ?? order.checkIn,
      toInt(body.rebateAmount),
      toInt(body.complimentaryAmount),
      toInt(body.otherCost),
      toInt(body.addonCost),
      body.note || ''
    ),
  ]);

  return json({ success: true });
}

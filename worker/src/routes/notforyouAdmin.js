/**
 * 後台管理路由（owner 專用）
 * 所有 handler 假設外部已驗證 user.role === 'owner'
 */

import { json, normalizeDate } from '../lib/utils.js';
import { hashPasswordV2 }   from '../lib/hash.js';

function toInt(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

/* ═══════════════════════════════════════════════════════════
   健康檢查  GET /api/admin/health
═══════════════════════════════════════════════════════════ */
export async function adminHealth(_request, env) {
  try {
    const row = await env.DB.prepare('SELECT COUNT(*) AS c FROM orders').first();
    return json({
      success: true,
      status: 'ok',
      orderCount: row?.c ?? 0,
      ts: new Date().toISOString(),
    });
  } catch (e) {
    return json({ success: false, status: 'error', error: e.message }, 500);
  }
}

/* ═══════════════════════════════════════════════════════════
   財務統計核心（內部使用）
═══════════════════════════════════════════════════════════ */
export async function _buildFinanceSummary(env, year, month) {
  let dateCond, dateBinds;
  if (month && month !== 0) {
    const mm = String(month).padStart(2, '0');
    dateCond  = "substr(checkIn,1,7) = ?";
    dateBinds = [`${year}-${mm}`];
  } else {
    dateCond  = "substr(checkIn,1,4) = ?";
    dateBinds = [String(year)];
  }

  const orderRows = await env.DB.prepare(`
    SELECT status, totalPrice, originalTotal, paidDeposit, remainingBalance, addonAmount, addonCollected, extraIncome,
           discountAmount, isReturningGuest, hasCarRental
    FROM orders WHERE ${dateCond} AND status != '取消'
  `).bind(...dateBinds).all();

  // 口徑（2026-06 拍板）：主營收只認「已付訂＋完成」；「洽談中」未確認→不進營收/成本/收款流，
  // 另列 negotiating* 當提醒。訂金/尾款只算「已付訂」（完成已結清、移出收款流）。
  let revenue = 0, addonTotal = 0, addonUncollected = 0, extraIncomeTotal = 0, totalDiscount = 0,
      totalDeposit = 0, totalBalance = 0, orderCount = 0, returningCount = 0,
      negotiatingRevenue = 0, negotiatingCount = 0,
      standardTotal = 0, concessionTotal = 0;     // 標準價總額 / 優待總額（原價−實收）
  for (const o of (orderRows.results || [])) {
    if (o.status === '洽談中') {              // 未確認：另列提醒，不計營收
      negotiatingRevenue += toInt(o.totalPrice);
      negotiatingCount++;
      continue;
    }
    // 已付訂 + 完成
    const sell = toInt(o.totalPrice);
    const std  = toInt(o.originalTotal) || sell;   // 缺原價→fallback 實收（優待當 0，不亂報）
    revenue          += sell;
    standardTotal    += std;                       // 若都原價賣能收多少
    concessionTotal  += Math.max(0, std - sell);   // 讓出去的優待
    addonTotal       += toInt(o.addonAmount);
    if (!o.addonCollected) addonUncollected += toInt(o.addonAmount); // 還沒跟客人收的代收行程費
    extraIncomeTotal += toInt(o.extraIncome);
    totalDiscount    += toInt(o.discountAmount);
    orderCount++;
    if (o.isReturningGuest) returningCount++;
    if (o.status === '已付訂') {              // 訂金/尾款只算「已付訂」：完成的已結清不算待收/預收
      totalDeposit   += toInt(o.paidDeposit);
      totalBalance   += toInt(o.remainingBalance);
    }
  }

  // 注意：dateCond 用 o.checkIn 明確指定避免 ambiguous column（cost_rows 也有 checkIn）
  // 成本與營收口徑同步：只算「已付訂＋完成」，洽談中不算成本（否則算了成本沒算營收）
  const costRows = await env.DB.prepare(`
    SELECT c.rebateAmount, c.complimentaryAmount, c.otherCost, c.addonCost
    FROM cost_rows c JOIN orders o ON c.orderID = o.orderID
    WHERE ${dateCond.replace('checkIn', 'o.checkIn')} AND o.status IN ('已付訂','完成')
  `).bind(...dateBinds).all();

  let rebateTotal = 0, complimentaryTotal = 0, otherCostTotal = 0, addonCostTotal = 0;
  for (const c of (costRows.results || [])) {
    rebateTotal        += toInt(c.rebateAmount);
    complimentaryTotal += toInt(c.complimentaryAmount);
    otherCostTotal     += toInt(c.otherCost);
    addonCostTotal     += toInt(c.addonCost);
  }
  const costTotal = rebateTotal + complimentaryTotal + otherCostTotal;

  let meRows;
  if (month && month !== 0) {
    const mm = String(month).padStart(2, '0');
    meRows = await env.DB.prepare(
      'SELECT * FROM monthly_expenses WHERE yearMonth = ?'
    ).bind(`${year}-${mm}`).all();
  } else {
    meRows = await env.DB.prepare(
      "SELECT * FROM monthly_expenses WHERE substr(yearMonth,1,4) = ?"
    ).bind(String(year)).all();
  }

  // 固定／隨量拆分（2026-08 加）：
  //   固定＝沒有客人也要付（網路、平台費、地價稅、保險）→ 打平點的分子
  //   隨量＝跟住客量連動（洗衣、水、電、其他）→ 併入變動成本
  // netIncome 算式完全不動，這兩個欄位只是把 monthlyExpenseTotal 再切一刀，
  // 保證「收入 − 變動 − 固定 === netIncome」，口徑不會漂。
  let monthlyExpenseTotal = 0, carRentalRebateTotal = 0;
  let fixedExpenseTotal = 0, semiVariableExpenseTotal = 0, loanExpenseTotal = 0;
  for (const me of (meRows.results || [])) {
    // 貸款單獨算一份，因為報表要能切「看生意（不含貸款）／看生存（含貸款）」。
    // 但它同時也是固定成本，所以 fixedExpenseTotal 有含它。
    const loanPart = (me.mortgage || 0) + (me.creditLoan || 0);
    const fixedPart = (me.internet || 0) + (me.platformFee || 0)
      + (me.landTax || 0) + (me.insurance || 0) + loanPart;
    const semiPart = (me.laundry || 0) + (me.water || 0)
      + (me.electricity || 0) + (me.other || 0);
    loanExpenseTotal += loanPart;
    fixedExpenseTotal += fixedPart;
    semiVariableExpenseTotal += semiPart;
    monthlyExpenseTotal += fixedPart + semiPart;
    carRentalRebateTotal += (me.carRentalRebate || 0);
  }

  // ── 房務費用：依 checkOut 月份計算，結算月用 settlements.totalAmount ──
  let housekeepingTotal = 0;
  if (month && month !== 0) {
    const mm = String(month).padStart(2, '0');
    const hkMk = `${year}-${mm}`;
    const settled = await env.DB.prepare(
      'SELECT totalAmount FROM housekeeping_settlements WHERE monthKey = ?'
    ).bind(hkMk).first();
    if (settled) {
      housekeepingTotal = settled.totalAmount || 0;
    } else {
      const [hkCosts, hkExtras] = await Promise.all([
        env.DB.prepare(
          `SELECT COALESCE(SUM(c.amount),0) AS total FROM housekeeping_costs c
           JOIN orders o ON c.orderID = o.orderID
           WHERE substr(o.checkOut,1,7) = ? AND o.status != '取消'`
        ).bind(hkMk).first(),
        env.DB.prepare(
          `SELECT COALESCE(SUM(amount),0) AS total FROM housekeeping_extras WHERE monthKey = ?`
        ).bind(hkMk).first(),
      ]);
      housekeepingTotal = (hkCosts?.total || 0) + (hkExtras?.total || 0);
    }
  } else {
    const [hkSettled, hkCosts, hkExtras] = await Promise.all([
      env.DB.prepare(
        `SELECT monthKey, totalAmount FROM housekeeping_settlements WHERE substr(monthKey,1,4) = ?`
      ).bind(String(year)).all(),
      env.DB.prepare(
        `SELECT substr(o.checkOut,1,7) AS mk, COALESCE(SUM(c.amount),0) AS total
         FROM housekeeping_costs c JOIN orders o ON c.orderID = o.orderID
         WHERE substr(o.checkOut,1,4) = ? AND o.status != '取消'
         GROUP BY substr(o.checkOut,1,7)`
      ).bind(String(year)).all(),
      env.DB.prepare(
        `SELECT monthKey AS mk, COALESCE(SUM(amount),0) AS total
         FROM housekeeping_extras WHERE substr(monthKey,1,4) = ? GROUP BY monthKey`
      ).bind(String(year)).all(),
    ]);
    const settledMks = new Set((hkSettled.results || []).map(r => r.monthKey));
    for (const r of hkSettled.results || []) housekeepingTotal += r.totalAmount || 0;
    const costsByMk = {};
    for (const r of hkCosts.results || []) costsByMk[r.mk] = (costsByMk[r.mk] || 0) + (r.total || 0);
    const extrasByMk = {};
    for (const r of hkExtras.results || []) extrasByMk[r.mk] = (extrasByMk[r.mk] || 0) + (r.total || 0);
    for (const mk of new Set([...Object.keys(costsByMk), ...Object.keys(extrasByMk)])) {
      if (!settledMks.has(mk)) housekeepingTotal += (costsByMk[mk] || 0) + (extrasByMk[mk] || 0);
    }
  }

  // 其他收支（不綁訂單的獨立分錄）：依 date 月份/年份計入收入/支出
  const miscRows = await env.DB.prepare(
    `SELECT type, amount FROM misc_ledger WHERE ${dateCond.replace('checkIn', 'date')}`
  ).bind(...dateBinds).all();
  let miscIncome = 0, miscExpense = 0;
  for (const r of (miscRows.results || [])) {
    // 只認 income/expense 兩種（與全年版 _buildYearMonthly 同口徑；輸入端已正規化，這裡防髒資料）
    if (r.type === 'income') miscIncome += toInt(r.amount);
    else if (r.type === 'expense') miscExpense += toInt(r.amount);
  }

  // 取消手續費（沒收訂金）：取消單被上面的營收查詢整筆排除，但這筆是實收收入 → 另查加總。
  // 只計房間的；行程/船票取消手續費是付給旅行社的，不走這裡（2026-07 拍板）。
  const cancelRow = await env.DB.prepare(
    `SELECT COALESCE(SUM(cancellationFee), 0) AS fee, COUNT(*) AS n FROM orders
     WHERE ${dateCond} AND status = '取消' AND COALESCE(cancellationFee, 0) > 0`
  ).bind(...dateBinds).first();
  const cancellationFeeTotal = toInt(cancelRow?.fee);
  const cancellationFeeCount = toInt(cancelRow?.n);

  // 跨月單透明化（單月模式）：入退房不同月的單整筆計入住月，這裡標出來讓讀報表時心裡有數
  let crossMonthCount = 0, crossMonthAmount = 0;
  if (month && month !== 0) {
    const xm = await env.DB.prepare(`
      SELECT COUNT(*) AS n, COALESCE(SUM(totalPrice), 0) AS amt FROM orders
      WHERE ${dateCond} AND status IN ('已付訂','完成') AND substr(checkOut,1,7) <> substr(checkIn,1,7)
    `).bind(...dateBinds).first();
    crossMonthCount = toInt(xm?.n);
    crossMonthAmount = toInt(xm?.amt);
  }

  // 加購佣金下限 0（audit Phase 3 拍板）：成本高於代收＝輸入異常，不讓它倒扣淨利
  const addonCommission = Math.max(0, addonTotal - addonCostTotal);
  const netIncome = revenue + addonCommission + extraIncomeTotal + carRentalRebateTotal + miscIncome
    + cancellationFeeTotal
    - costTotal - monthlyExpenseTotal - housekeepingTotal - miscExpense;
  // 若房價都按標準價賣（不打折）的淨利 = 實際淨利 + 讓出去的優待。差額就是優待的成本。
  const standardNetIncome = netIncome + concessionTotal;

  // ── 邊際貢獻（2026-08 加）──────────────────────────────
  // 變動成本＝接一單才會多花的錢：訂單成本(退傭/招待/其他)＋房務＋耗材＋隨量水電洗衣
  // 邊際貢獻＝總收入 − 變動成本，也就是「每接一單能拿來付固定成本的錢」
  // 恆等式：contributionMargin − fixedExpenseTotal === netIncome
  const grossIncome = revenue + addonCommission + extraIncomeTotal
    + carRentalRebateTotal + miscIncome + cancellationFeeTotal;
  const variableCostTotal = costTotal + housekeepingTotal + miscExpense + semiVariableExpenseTotal;
  const contributionMargin = grossIncome - variableCostTotal;
  // 每單邊際貢獻：定價決策的基準（多接一單實際多賺多少）
  const contributionPerOrder = orderCount > 0 ? Math.round(contributionMargin / orderCount) : 0;
  // 打平單數：固定成本要幾單才付得完
  const breakEvenOrders = contributionPerOrder > 0
    ? Math.ceil(fixedExpenseTotal / contributionPerOrder) : 0;

  return {
    revenue, addonTotal, addonUncollected, addonCommission, addonCostTotal,
    costTotal, rebateTotal, complimentaryTotal, otherCostTotal,
    monthlyExpenseTotal, housekeepingTotal, carRentalRebateTotal, extraIncomeTotal,
    fixedExpenseTotal, semiVariableExpenseTotal, loanExpenseTotal,  // 月支出拆固定／隨量／貸款
    grossIncome, variableCostTotal, contributionMargin,   // 邊際貢獻三件組
    contributionPerOrder, breakEvenOrders,                // 定價決策用
    netIncome, orderCount, returningCount,
    totalDeposit, totalBalance, totalDiscount,
    negotiatingRevenue, negotiatingCount,   // 洽談中（未確認）：另列提醒，不計營收
    standardTotal, concessionTotal, standardNetIncome,   // 標準價總額 / 優待總額 / 標準價淨利
    miscIncome, miscExpense,                 // 其他收支（獨立分錄）
    crossMonthCount, crossMonthAmount,       // 跨月單提示（單月模式才有值）
    cancellationFeeTotal, cancellationFeeCount, // 取消手續費（沒收訂金）：取消單的實收收入
  };
}

/* 全年 12 個月一次取回（取代 12× _buildFinanceSummary 的 N+1，約 6 個 GROUP BY 查詢）。
   口徑與 _buildFinanceSummary 完全一致：營收=已付訂+完成、洽談中另列、訂金/尾款只算已付訂、
   成本只算已付訂+完成、月固定支出按 yearMonth、房務按 checkOut 月（有結算列就用快照 totalAmount）。
   回傳 12 筆 [{month:'YYYY-MM', ...與 _buildFinanceSummary 相同欄位}]。*/
export async function _buildYearMonthly(env, year) {
  const Y = String(year);
  const [ordRes, costRes, meRes, hkSettled, hkCosts, hkExtras, miscRes] = await Promise.all([
    env.DB.prepare(`
      SELECT substr(checkIn,1,7) AS mk,
        SUM(CASE WHEN status IN ('已付訂','完成') THEN totalPrice ELSE 0 END)     AS revenue,
        -- 拆已完成／已付訂：後者是「已成交但還沒入住」，也就是未來月份的能見度。
        -- 圖表用不同深淺畫，才看得出淡季還空著多少、要不要提早促銷。
        SUM(CASE WHEN status = '完成'  THEN totalPrice ELSE 0 END)                AS revenueDone,
        SUM(CASE WHEN status = '已付訂' THEN totalPrice ELSE 0 END)               AS revenueBooked,
        SUM(CASE WHEN status = '完成'  THEN 1 ELSE 0 END)                         AS orderDone,
        SUM(CASE WHEN status = '已付訂' THEN 1 ELSE 0 END)                        AS orderBooked,
        SUM(CASE WHEN status IN ('已付訂','完成') THEN (CASE WHEN COALESCE(originalTotal,0)>0 THEN originalTotal ELSE totalPrice END) ELSE 0 END) AS standardTotal,
        SUM(CASE WHEN status IN ('已付訂','完成') THEN max(0, (CASE WHEN COALESCE(originalTotal,0)>0 THEN originalTotal ELSE totalPrice END) - totalPrice) ELSE 0 END) AS concessionTotal,
        SUM(CASE WHEN status IN ('已付訂','完成') THEN addonAmount ELSE 0 END)    AS addonTotal,
        SUM(CASE WHEN status IN ('已付訂','完成') AND COALESCE(addonCollected,0)=0 THEN addonAmount ELSE 0 END) AS addonUncollected,
        SUM(CASE WHEN status IN ('已付訂','完成') THEN extraIncome ELSE 0 END)    AS extraIncome,
        SUM(CASE WHEN status IN ('已付訂','完成') THEN discountAmount ELSE 0 END) AS totalDiscount,
        SUM(CASE WHEN status IN ('已付訂','完成') THEN 1 ELSE 0 END)              AS orderCount,
        SUM(CASE WHEN status IN ('已付訂','完成') AND COALESCE(isReturningGuest,0)<>0 THEN 1 ELSE 0 END) AS returningCount,
        SUM(CASE WHEN status='已付訂' THEN paidDeposit ELSE 0 END)               AS totalDeposit,
        SUM(CASE WHEN status='已付訂' THEN remainingBalance ELSE 0 END)          AS totalBalance,
        SUM(CASE WHEN status='洽談中' THEN totalPrice ELSE 0 END)                AS negotiatingRevenue,
        SUM(CASE WHEN status='洽談中' THEN 1 ELSE 0 END)                         AS negotiatingCount,
        SUM(CASE WHEN status='取消' THEN COALESCE(cancellationFee,0) ELSE 0 END) AS cancellationFeeTotal,
        SUM(CASE WHEN status='取消' AND COALESCE(cancellationFee,0)>0 THEN 1 ELSE 0 END) AS cancellationFeeCount
      FROM orders
      WHERE substr(checkIn,1,4)=?
      GROUP BY substr(checkIn,1,7)
    `).bind(Y).all(),
    env.DB.prepare(`
      SELECT substr(o.checkIn,1,7) AS mk,
        COALESCE(SUM(c.rebateAmount),0)        AS rebate,
        COALESCE(SUM(c.complimentaryAmount),0) AS comp,
        COALESCE(SUM(c.otherCost),0)           AS other,
        COALESCE(SUM(c.addonCost),0)           AS addonCost
      FROM cost_rows c JOIN orders o ON c.orderID = o.orderID
      WHERE substr(o.checkIn,1,4)=? AND o.status IN ('已付訂','完成')
      GROUP BY substr(o.checkIn,1,7)
    `).bind(Y).all(),
    env.DB.prepare("SELECT * FROM monthly_expenses WHERE substr(yearMonth,1,4)=?").bind(Y).all(),
    env.DB.prepare("SELECT monthKey, totalAmount FROM housekeeping_settlements WHERE substr(monthKey,1,4)=?").bind(Y).all(),
    env.DB.prepare(`SELECT substr(o.checkOut,1,7) AS mk, COALESCE(SUM(c.amount),0) AS total
                    FROM housekeeping_costs c JOIN orders o ON c.orderID=o.orderID
                    WHERE substr(o.checkOut,1,4)=? AND o.status != '取消'
                    GROUP BY substr(o.checkOut,1,7)`).bind(Y).all(),
    env.DB.prepare(`SELECT monthKey AS mk, COALESCE(SUM(amount),0) AS total
                    FROM housekeeping_extras WHERE substr(monthKey,1,4)=? GROUP BY monthKey`).bind(Y).all(),
    env.DB.prepare(`SELECT substr(date,1,7) AS mk,
                    SUM(CASE WHEN type='income' THEN amount ELSE 0 END) AS inc,
                    SUM(CASE WHEN type='expense' THEN amount ELSE 0 END) AS exp
                    FROM misc_ledger WHERE substr(date,1,4)=? GROUP BY substr(date,1,7)`).bind(Y).all(),
  ]);
  const miscByMk = {}; for (const r of miscRes.results || []) miscByMk[r.mk] = r;

  const ordByMk = {}; for (const r of ordRes.results  || []) ordByMk[r.mk]  = r;
  const costByMk = {}; for (const r of costRes.results || []) costByMk[r.mk] = r;
  const meByMk = {};                                  // 月固定支出按 yearMonth 加總（防多列）
  for (const me of meRes.results || []) {
    const e = meByMk[me.yearMonth] || { exp: 0, rebate: 0, fixed: 0, semi: 0, loan: 0 };
    // 拆法與 _buildFinanceSummary 一致：
    //   固定＝網路/平台費/地價稅/保險＋貸款本息，其餘隨量
    const loanPart  = (me.mortgage||0)+(me.creditLoan||0);
    const fixedPart = (me.internet||0)+(me.platformFee||0)+(me.landTax||0)+(me.insurance||0)+loanPart;
    const semiPart  = (me.laundry||0)+(me.water||0)+(me.electricity||0)+(me.other||0);
    e.loan  += loanPart;
    e.fixed += fixedPart;
    e.semi  += semiPart;
    e.exp   += fixedPart + semiPart;
    e.rebate += (me.carRentalRebate||0);
    meByMk[me.yearMonth] = e;
  }
  const settledMap = {}; for (const r of hkSettled.results || []) settledMap[r.monthKey] = r.totalAmount || 0;
  const hkCostByMk = {};  for (const r of hkCosts.results  || []) hkCostByMk[r.mk]  = (hkCostByMk[r.mk] ||0)+(r.total||0);
  const hkExtraByMk = {}; for (const r of hkExtras.results || []) hkExtraByMk[r.mk] = (hkExtraByMk[r.mk]||0)+(r.total||0);

  const out = [];
  for (let m = 1; m <= 12; m++) {
    const mk = `${Y}-${String(m).padStart(2, '0')}`;
    const o = ordByMk[mk] || {}, c = costByMk[mk] || {};
    const revenue = toInt(o.revenue), addonTotal = toInt(o.addonTotal), addonUncollected = toInt(o.addonUncollected),
          extraIncomeTotal = toInt(o.extraIncome), totalDiscount = toInt(o.totalDiscount),
          orderCount = toInt(o.orderCount), returningCount = toInt(o.returningCount),
          totalDeposit = toInt(o.totalDeposit), totalBalance = toInt(o.totalBalance),
          negotiatingRevenue = toInt(o.negotiatingRevenue), negotiatingCount = toInt(o.negotiatingCount);
    const rebateTotal = toInt(c.rebate), complimentaryTotal = toInt(c.comp),
          otherCostTotal = toInt(c.other), addonCostTotal = toInt(c.addonCost);
    const costTotal = rebateTotal + complimentaryTotal + otherCostTotal;
    const me = meByMk[mk] || { exp: 0, rebate: 0, fixed: 0, semi: 0, loan: 0 };
    const monthlyExpenseTotal = me.exp, carRentalRebateTotal = me.rebate;
    const fixedExpenseTotal = me.fixed, semiVariableExpenseTotal = me.semi;
    const loanExpenseTotal = me.loan;
    const housekeepingTotal = (mk in settledMap)
      ? settledMap[mk]
      : (hkCostByMk[mk] || 0) + (hkExtraByMk[mk] || 0);
    const mr = miscByMk[mk] || {};
    const miscIncome = toInt(mr.inc), miscExpense = toInt(mr.exp);
    const addonCommission = Math.max(0, addonTotal - addonCostTotal); // 下限 0，與單月版同口徑
    const cancellationFeeTotal = toInt(o.cancellationFeeTotal);
    const cancellationFeeCount = toInt(o.cancellationFeeCount);
    const netIncome = revenue + addonCommission + extraIncomeTotal + carRentalRebateTotal + miscIncome
      + cancellationFeeTotal
      - costTotal - monthlyExpenseTotal - housekeepingTotal - miscExpense;
    const standardTotal = toInt(o.standardTotal), concessionTotal = toInt(o.concessionTotal);
    const standardNetIncome = netIncome + concessionTotal;   // 都原價賣的月淨利
    // 邊際貢獻（與 _buildFinanceSummary 同拆法）：contributionMargin − fixedExpenseTotal === netIncome
    const grossIncome = revenue + addonCommission + extraIncomeTotal
      + carRentalRebateTotal + miscIncome + cancellationFeeTotal;
    const variableCostTotal = costTotal + housekeepingTotal + miscExpense + semiVariableExpenseTotal;
    const contributionMargin = grossIncome - variableCostTotal;
    out.push({
      month: mk,
      revenue,
      revenueDone: toInt(o.revenueDone), revenueBooked: toInt(o.revenueBooked),
      orderDone: toInt(o.orderDone), orderBooked: toInt(o.orderBooked),
      addonTotal, addonUncollected, addonCommission, addonCostTotal,
      costTotal, rebateTotal, complimentaryTotal, otherCostTotal,
      monthlyExpenseTotal, housekeepingTotal, carRentalRebateTotal, extraIncomeTotal,
      fixedExpenseTotal, semiVariableExpenseTotal, loanExpenseTotal,
      grossIncome, variableCostTotal, contributionMargin,
      netIncome, orderCount, returningCount,
      totalDeposit, totalBalance, totalDiscount,
      negotiatingRevenue, negotiatingCount,
      standardTotal, concessionTotal, standardNetIncome,
      miscIncome, miscExpense,
      cancellationFeeTotal, cancellationFeeCount,
    });
  }
  return out;
}

/* ─── GET /api/admin/finance?year=YYYY&month=M(0=全年) ─────── */
export async function adminFinanceStats(request, env) {
  const url   = new URL(request.url);
  const year  = parseInt(url.searchParams.get('year')  || String(new Date().getFullYear()), 10);
  const month = parseInt(url.searchParams.get('month') || '0', 10);
  const s = await _buildFinanceSummary(env, year, month);
  return json({ success: true, ...s });
}

/* 年度淨利目標（及格線），存 site_config key=finance_annual_target，預設 80 萬 */
const ANNUAL_TARGET_KEY = 'finance_annual_target';
const ANNUAL_TARGET_DEFAULT = 800000;
async function _getAnnualTarget(env) {
  const row = await env.DB.prepare('SELECT value FROM site_config WHERE key = ?').bind(ANNUAL_TARGET_KEY).first();
  const n = row ? parseInt(row.value, 10) : NaN;
  return Number.isFinite(n) ? n : ANNUAL_TARGET_DEFAULT;
}

/* GET /api/admin/finance/target — 讀年度淨利目標（給設定頁顯示現值） */
export async function getFinanceTarget(_request, env) {
  return json({ success: true, target: await _getAnnualTarget(env) });
}

/* POST /api/admin/finance/target  { target } — 設定年度淨利目標 */
export async function setFinanceTarget(request, env) {
  const body = await request.json().catch(() => ({}));
  const target = Math.max(0, parseInt(body.target, 10) || 0);
  await env.DB.prepare(
    "INSERT OR REPLACE INTO site_config (key, value, updatedAt) VALUES (?, ?, datetime('now','+8 hours'))"
  ).bind(ANNUAL_TARGET_KEY, String(target)).run();
  return json({ success: true, target });
}

/* ═══════════════════════════════════════════════════════════
   獲利模型  GET  /api/admin/pricing-model?year=YYYY
             POST /api/admin/pricing-model   { assumptions }

   模型的「基礎資料」一律從 D1 現算，不寫死 —— 寫死的數字會過期，
   而且過期時看不出來。使用者只調「假設」（採用率、折數、目標單數）。
═══════════════════════════════════════════════════════════ */
const PRICING_MODEL_KEY = 'pricing_model_assumptions';

function _medianF(arr) {
  const a = arr.slice().sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

function _median(arr) {
  if (!arr.length) return 0;
  const a = arr.slice().sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2);
}

export async function getPricingModel(request, env) {
  const url = new URL(request.url);
  const year = String(parseInt(url.searchParams.get('year'), 10) || new Date().getFullYear());

  // 每月實際單數／均房數／均晚數。口徑與財報一致：只認「已付訂＋完成」。
  const mRows = await env.DB.prepare(`
    SELECT substr(checkIn,1,7)                             AS ym,
           COUNT(*)                                        AS orders,
           AVG(rooms)                                      AS avgRooms,
           AVG(julianday(checkOut) - julianday(checkIn))    AS avgNights
    FROM orders
    WHERE status IN ('已付訂','完成') AND substr(checkIn,1,4) = ?
    GROUP BY ym ORDER BY ym
  `).bind(year).all();

  // 一律補滿 12 個月。沒訂單的月份如果不出現在清單上，就完全沒辦法
  // 拿來試算——而「現在是 0 單的月份」正是最需要試算的那幾個月。
  const byYm = {};
  for (const r of (mRows.results || [])) byYm[r.ym] = r;
  const months = [];
  for (let i = 1; i <= 12; i++) {
    const ym = year + '-' + String(i).padStart(2, '0');
    const r = byYm[ym];
    months.push({
      ym,
      orders: toInt(r?.orders),
      avgRooms: r ? Math.round((Number(r.avgRooms) || 0) * 100) / 100 : 0,
      avgNights: r ? Math.round((Number(r.avgNights) || 0) * 100) / 100 : 0,
    });
  }

  // 房務費依房數取「中位數」。用平均會被極端值拉歪 —— 3 房有一筆 500 的
  // 紀錄，平均 1,980 但中位數 2,400，差 400 直接影響每張訂單的成本。
  const hkRows = await env.DB.prepare(`
    SELECT o.rooms AS rooms, h.amount AS amount
    FROM housekeeping_costs h JOIN orders o ON o.orderID = h.orderID
    WHERE h.amount > 0
  `).all();
  const bucket = {};
  for (const r of (hkRows.results || [])) {
    const k = toInt(r.rooms);
    if (!k) continue;
    (bucket[k] = bucket[k] || []).push(Number(r.amount) || 0);
  }
  const housekeeping = {};
  const housekeepingN = {};
  for (const k of Object.keys(bucket)) {
    housekeeping[k] = _median(bucket[k]);
    housekeepingN[k] = bucket[k].length;
  }

  // 年度固定支出與貸款。monthsFilled 讓前端知道這是不是完整的一年 ——
  // 年中查詢時金額當然偏低，不標示出來會被誤讀成成本下降。
  const ex = await env.DB.prepare(`
    SELECT COALESCE(SUM(internet),0) + COALESCE(SUM(platformFee),0)
         + COALESCE(SUM(landTax),0)  + COALESCE(SUM(insurance),0)   AS fixedTotal,
           COALESCE(SUM(mortgage),0) + COALESCE(SUM(creditLoan),0)  AS loanTotal,
           COALESCE(SUM(laundry),0)  + COALESCE(SUM(water),0)
         + COALESCE(SUM(electricity),0) + COALESCE(SUM(other),0)    AS semiTotal,
           COUNT(*)                                                 AS monthsFilled
    FROM monthly_expenses WHERE substr(yearMonth,1,4) = ?
  `).bind(year).first();

  // 歷史議價實收率（totalPrice / originalTotal）的中位數。
  // 排除 0 元（資料缺漏）與超收（加購混進總價），否則中位數會被拉歪。
  const rrRows = await env.DB.prepare(`
    SELECT CAST(totalPrice AS REAL) / originalTotal AS rate,
           CAST(substr(checkIn,6,2) AS INTEGER)      AS mm
    FROM orders
    WHERE status IN ('已付訂','完成') AND originalTotal > 0
      AND totalPrice > 0 AND totalPrice <= originalTotal
  `).all();
  const rr = (rrRows.results || []).filter((r) => Number(r.rate) > 0);
  const rates = rr.map((r) => Number(r.rate));
  // 淡旺季分開。淡季的折扣要跟淡季的議價紀錄比，混在一起會被旺季拉低。
  const offR  = rr.filter((r) => r.mm < 5 || r.mm > 8).map((r) => Number(r.rate));
  const peakR = rr.filter((r) => r.mm >= 5 && r.mm <= 8).map((r) => Number(r.rate));
  const pct = (a) => (a.length ? Math.round(_medianF(a) * 1000) / 10 : null);

  const row = await env.DB.prepare('SELECT value FROM site_config WHERE key = ?')
    .bind(PRICING_MODEL_KEY).first();
  let assumptions = null;
  try { assumptions = row?.value ? JSON.parse(row.value) : null; } catch { assumptions = null; }

  return json({
    success: true,
    year,
    months,
    housekeeping,          // { 3: 中位數, 4: …, 5: … }
    housekeepingN,         // 各房數的樣本數，樣本太少時前端要提醒
    fixedAnnual: toInt(ex?.fixedTotal),
    loanAnnual: toInt(ex?.loanTotal),
    semiAnnual: toInt(ex?.semiTotal),
    monthsFilled: toInt(ex?.monthsFilled),
    realizedRate: pct(rates), realizedN: rates.length,        // 全年實收率中位數（%）
    realizedOff: pct(offR),   realizedOffN: offR.length,       // 淡季（1-4、9-12 月）
    realizedPeak: pct(peakR), realizedPeakN: peakR.length,     // 旺季（5-8 月）
    target: await _getAnnualTarget(env),
    assumptions,
  });
}

/* 只存「假設」，基礎資料永遠現算 */
export async function savePricingModel(request, env) {
  const body = await request.json().catch(() => ({}));
  const a = body && typeof body.assumptions === 'object' ? body.assumptions : null;
  if (!a) return json({ success: false, error: '缺少 assumptions' }, 400);
  await env.DB.prepare(
    "INSERT OR REPLACE INTO site_config (key, value, updatedAt) VALUES (?, ?, datetime('now','+8 hours'))"
  ).bind(PRICING_MODEL_KEY, JSON.stringify(a)).run();
  return json({ success: true });
}

/* ═══════════════════════════════════════════════════════════
   其他收支（不綁訂單的獨立分錄）
   GET    /api/admin/misc-ledger?year=&month=   列出（含收入/支出小計）
   POST   /api/admin/misc-ledger                { date, type, amount, note }
   DELETE /api/admin/misc-ledger/:id
═══════════════════════════════════════════════════════════ */
export async function adminMiscLedgerList(request, env) {
  const url = new URL(request.url);
  const year = url.searchParams.get('year');
  const month = url.searchParams.get('month');
  let cond = '1=1'; const binds = [];
  if (year) {
    if (month && month !== '0') { cond = 'substr(date,1,7) = ?'; binds.push(`${year}-${String(month).padStart(2, '0')}`); }
    else { cond = 'substr(date,1,4) = ?'; binds.push(String(year)); }
  }
  const rows = await env.DB.prepare(
    `SELECT id, date, type, amount, note FROM misc_ledger WHERE ${cond} ORDER BY date DESC, id DESC`
  ).bind(...binds).all();
  const entries = rows.results || [];
  let income = 0, expense = 0;
  for (const e of entries) {
    if (e.type === 'income') income += toInt(e.amount);
    else if (e.type === 'expense') expense += toInt(e.amount);
  }
  return json({ success: true, entries, income, expense });
}

export async function adminMiscLedgerAdd(request, env) {
  const b = await request.json().catch(() => ({}));
  const date = String(b.date || '').trim();
  const type = b.type === 'income' ? 'income' : 'expense';
  const amount = Math.max(0, parseInt(b.amount, 10) || 0);
  const note = String(b.note || '').trim().slice(0, 200);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: '日期格式錯誤（YYYY-MM-DD）' }, 400);
  if (amount <= 0) return json({ error: '金額需大於 0' }, 400);
  const r = await env.DB.prepare(
    'INSERT INTO misc_ledger (date, type, amount, note) VALUES (?,?,?,?)'
  ).bind(date, type, amount, note).run();
  return json({ success: true, id: r?.meta?.last_row_id });
}

export async function adminMiscLedgerDelete(env, id) {
  const n = parseInt(id, 10);
  if (!Number.isFinite(n)) return json({ error: 'id 無效' }, 400);
  await env.DB.prepare('DELETE FROM misc_ledger WHERE id = ?').bind(n).run();
  return json({ success: true });
}

/* ─── GET /api/admin/finance/detailed?year=YYYY&month=M ────── */
export async function adminFinanceDetailed(request, env) {
  const url   = new URL(request.url);
  const year  = parseInt(url.searchParams.get('year')  || String(new Date().getFullYear()), 10);
  const month = parseInt(url.searchParams.get('month') || '0', 10);
  const summary = await _buildFinanceSummary(env, year, month);

  // 全年模式：一次 GROUP BY 取回 12 個月（取代 N+1 的 12× 查詢），口徑與單月版一致
  const monthly = (!month || month === 0) ? await _buildYearMonthly(env, year) : [];
  const annualTarget = await _getAnnualTarget(env);
  return json({ success: true, year, month: month || null, summary, monthly, annualTarget });
}

/* ═══════════════════════════════════════════════════════════
   財報明細鑽取  GET /api/admin/finance/breakdown?year=&month=&kind=
   點財報上任何一個金額 → 回傳組成它的逐筆紀錄（能指向訂單的就帶 orderID）。
   期間口徑與財報一致：訂單類按 checkIn、房務按 checkOut、其他收支按 date、
   月固定支出按 yearMonth。
═══════════════════════════════════════════════════════════ */
export async function adminFinanceBreakdown(request, env) {
  const url = new URL(request.url);
  const year = parseInt(url.searchParams.get('year') || String(new Date().getFullYear()), 10);
  const month = parseInt(url.searchParams.get('month') || '0', 10);
  const kind = url.searchParams.get('kind') || '';

  const useMonth = month && month !== 0;
  const period = useMonth ? `${year}-${String(month).padStart(2, '0')}` : String(year);
  const sub = useMonth ? 7 : 4;                 // 7=比到月、4=比到年
  const P = (col) => `substr(${col},1,${sub}) = ?`;

  let title = '', rows = [], note = '';

  switch (kind) {
    case 'revenue': {           // 空間營收：已付訂＋完成的訂單逐筆
      title = '空間營收明細';
      const r = await env.DB.prepare(
        `SELECT orderID, name, checkIn, checkOut, totalPrice, status FROM orders
         WHERE ${P('checkIn')} AND status IN ('已付訂','完成') ORDER BY checkIn`
      ).bind(period).all();
      rows = (r.results || []).map((o) => ({
        date: o.checkIn, label: o.name || o.orderID,
        sub: `${o.checkIn} → ${o.checkOut}・${o.status}`,
        amount: toInt(o.totalPrice), orderID: o.orderID,
      }));
      break;
    }
    case 'hk': {                // 房務費用：訂單清潔費（按退房月）＋ 月雜項
      title = '房務費用明細';
      const [costs, extras] = await Promise.all([
        env.DB.prepare(
          `SELECT c.orderID, c.amount, c.note, c.submittedBy, o.name, o.checkOut
           FROM housekeeping_costs c JOIN orders o ON o.orderID = c.orderID
           WHERE ${P('o.checkOut')} AND o.status != '取消' ORDER BY o.checkOut`
        ).bind(period).all(),
        env.DB.prepare(
          `SELECT monthKey, description, amount FROM housekeeping_extras WHERE ${P('monthKey')} ORDER BY monthKey`
        ).bind(period).all(),
      ]);
      rows = (costs.results || []).map((c) => ({
        date: c.checkOut, label: c.name || c.orderID,
        sub: '清潔費' + (c.note ? '・' + c.note : ''),
        amount: toInt(c.amount), orderID: c.orderID,
      })).concat((extras.results || []).map((e) => ({
        date: e.monthKey, label: e.description || '月雜項', sub: '月雜項', amount: toInt(e.amount),
      })));
      // 結算快照的說明對自己看沒意義，拿掉；對不對得上請跑 npm run check:hk
      break;
    }
    case 'rebate': {            // 退佣（給業者）：逐筆並指向訂單
      title = '退佣明細（給業者）';
      const r = await env.DB.prepare(
        `SELECT c.orderID, c.rebateAmount, c.note, o.name, o.checkIn
         FROM cost_rows c JOIN orders o ON o.orderID = c.orderID
         WHERE ${P('o.checkIn')} AND o.status IN ('已付訂','完成')
           AND COALESCE(c.rebateAmount,0) > 0 ORDER BY o.checkIn`
      ).bind(period).all();
      rows = (r.results || []).map((c) => ({
        date: c.checkIn, label: c.name || c.orderID,
        sub: '退佣' + (c.note ? '・' + c.note : ''),
        amount: toInt(c.rebateAmount), orderID: c.orderID,
      }));
      break;
    }
    case 'expenseOther': {      // 招待＋其他支出：訂單上的招待／其他成本 ＋ 不綁訂單的獨立分錄
      // 財報上這是一列，明細就要把兩個來源都撈齊，合計才對得上那一列的金額。
      const [cr, ml] = await Promise.all([
        env.DB.prepare(
          `SELECT c.orderID, c.complimentaryAmount, c.otherCost, c.note, o.name, o.checkIn
           FROM cost_rows c JOIN orders o ON o.orderID = c.orderID
           WHERE ${P('o.checkIn')} AND o.status IN ('已付訂','完成') ORDER BY o.checkIn`
        ).bind(period).all(),
        env.DB.prepare(
          `SELECT date, amount, note FROM misc_ledger
           WHERE ${P('date')} AND type = 'expense' ORDER BY date`
        ).bind(period).all(),
      ]);
      title = '招待＋其他支出明細';
      for (const c of cr.results || []) {
        if (toInt(c.complimentaryAmount)) rows.push({
          date: c.checkIn, label: c.name || c.orderID,
          sub: '招待' + (c.note ? '・' + c.note : ''),
          amount: toInt(c.complimentaryAmount), orderID: c.orderID });
        if (toInt(c.otherCost)) rows.push({
          date: c.checkIn, label: c.name || c.orderID,
          sub: '其他成本' + (c.note ? '・' + c.note : ''),
          amount: toInt(c.otherCost), orderID: c.orderID });
      }
      for (const e of ml.results || []) rows.push({
        date: e.date, label: e.note || '其他支出', sub: '獨立分錄（不綁訂單）',
        amount: toInt(e.amount) });
      rows.sort((a, b) => String(a.date).localeCompare(String(b.date)));
      break;
    }
    case 'addon': {             // 代訂代收與旅行社費用：逐筆看代收/成本/淨額
      title = '行程代訂明細（代收・成本・淨額）';
      const r = await env.DB.prepare(
        `SELECT o.orderID, o.name, o.checkIn, o.addonAmount, o.addonCollected, c.addonCost
         FROM orders o LEFT JOIN cost_rows c ON c.orderID = o.orderID
         WHERE ${P('o.checkIn')} AND o.status IN ('已付訂','完成') AND COALESCE(o.addonAmount,0) > 0
         ORDER BY o.checkIn`
      ).bind(period).all();
      rows = (r.results || []).map((o) => ({
        date: o.checkIn, label: o.name || o.orderID,
        sub: `代收 ${toInt(o.addonAmount).toLocaleString()}－成本 ${toInt(o.addonCost).toLocaleString()}`
          + (o.addonCollected ? '・已收' : '・未跟客人收'),
        amount: toInt(o.addonAmount) - toInt(o.addonCost), orderID: o.orderID,
      }));
      note = '此處金額為淨佣金（代收−成本）；代收為代收代付，不計入營收';
      break;
    }
    case 'addonCost': {         // 旅行社費用（月結）：付出去多少、對哪張訂單、那筆賺多少
      // 口徑跟 summary 的 addonCostTotal 對齊：addonCost 有值就算，
      // 代收有值但成本還沒填的也列出來（標「成本未填」），不然看不出缺口。
      title = '旅行社費用明細（付給旅行社）';
      const r = await env.DB.prepare(
        `SELECT o.orderID, o.name, o.checkIn, o.addonAmount, c.addonCost
         FROM orders o LEFT JOIN cost_rows c ON c.orderID = o.orderID
         WHERE ${P('o.checkIn')} AND o.status IN ('已付訂','完成')
           AND (COALESCE(o.addonAmount,0) > 0 OR COALESCE(c.addonCost,0) > 0)
         ORDER BY o.checkIn`
      ).bind(period).all();
      rows = (r.results || []).map((o) => ({
        date: o.checkIn, label: o.name || o.orderID,
        sub: o.addonCost == null
          ? '代收 ' + toInt(o.addonAmount).toLocaleString() + '・成本未填'
          : '代收 ' + toInt(o.addonAmount).toLocaleString()
            + '・佣金 ' + (toInt(o.addonAmount) - toInt(o.addonCost)).toLocaleString(),
        amount: toInt(o.addonCost), orderID: o.orderID,
      }));
      note = '這是付出去的錢，不是收入。你實際賺到的是「行程佣金」＝代收 − 這裡，已列在收入區。';
      break;
    }
    case 'incomeOther': {       // 其他收入：訂單上的零星收入 ＋ 不綁訂單的獨立分錄
      const [ord, ml] = await Promise.all([
        env.DB.prepare(
          `SELECT orderID, name, checkIn, extraIncome FROM orders
           WHERE ${P('checkIn')} AND status IN ('已付訂','完成')
             AND COALESCE(extraIncome,0) > 0 ORDER BY checkIn`
        ).bind(period).all(),
        env.DB.prepare(
          `SELECT date, amount, note FROM misc_ledger
           WHERE ${P('date')} AND type = 'income' ORDER BY date`
        ).bind(period).all(),
      ]);
      title = '其他收入明細';
      rows = (ord.results || []).map((o) => ({
        date: o.checkIn, label: o.name || o.orderID, sub: '訂單額外收入',
        amount: toInt(o.extraIncome), orderID: o.orderID,
      })).concat((ml.results || []).map((e) => ({
        date: e.date, label: e.note || '其他收入', sub: '獨立分錄（不綁訂單）',
        amount: toInt(e.amount),
      })));
      rows.sort((a, b) => String(a.date).localeCompare(String(b.date)));
      break;
    }
    case 'monthly': {           // 月固定支出：各月逐項展開
      title = '月固定支出明細';
      const r = await env.DB.prepare(
        `SELECT * FROM monthly_expenses WHERE ${P('yearMonth')} ORDER BY yearMonth`
      ).bind(period).all();
      const LABELS = { mortgage: '房貸本息', creditLoan: '信貸本息',
                       laundry: '毛巾清洗', water: '水費', electricity: '電費', internet: '通訊費',
        platformFee: '平台月費', landTax: '地價稅', insurance: '保險', other: '雜項／其他' };
      for (const me of r.results || []) {
        for (const [k, label] of Object.entries(LABELS)) {
          if (toInt(me[k])) rows.push({ date: me.yearMonth, label, sub: me.yearMonth, amount: toInt(me[k]) });
        }
      }
      break;
    }
    case 'carRebate': {         // 車行退傭：填在月固定支出的收入項
      title = '車行退傭明細';
      const r = await env.DB.prepare(
        `SELECT yearMonth, carRentalRebate, note FROM monthly_expenses
         WHERE ${P('yearMonth')} AND COALESCE(carRentalRebate,0) > 0 ORDER BY yearMonth`
      ).bind(period).all();
      rows = (r.results || []).map((me) => ({
        date: me.yearMonth, label: '車行退傭', sub: me.note || me.yearMonth, amount: toInt(me.carRentalRebate),
      }));
      break;
    }
    case 'cancellationFee': {   // 取消手續費（沒收訂金）
      title = '取消手續費明細';
      const r = await env.DB.prepare(
        `SELECT orderID, name, checkIn, paidDeposit, cancellationFee FROM orders
         WHERE ${P('checkIn')} AND status = '取消' AND COALESCE(cancellationFee,0) > 0 ORDER BY checkIn`
      ).bind(period).all();
      rows = (r.results || []).map((o) => ({
        date: o.checkIn, label: o.name || o.orderID,
        sub: `訂金 ${toInt(o.paidDeposit).toLocaleString()}，沒收 ${toInt(o.cancellationFee).toLocaleString()}`,
        amount: toInt(o.cancellationFee), orderID: o.orderID,
      }));
      break;
    }
    case 'deposit':
    case 'balance': {           // 已收訂金 / 待收尾款（只算已付訂，與財報同口徑）
      const isDep = kind === 'deposit';
      title = isDep ? '已收訂金明細' : '待收尾款明細';
      const col = isDep ? 'paidDeposit' : 'remainingBalance';
      const r = await env.DB.prepare(
        `SELECT orderID, name, checkIn, checkOut, ${col} AS amt FROM orders
         WHERE ${P('checkIn')} AND status = '已付訂' AND COALESCE(${col},0) > 0 ORDER BY checkIn`
      ).bind(period).all();
      rows = (r.results || []).map((o) => ({
        date: o.checkIn, label: o.name || o.orderID,
        sub: `${o.checkIn} → ${o.checkOut}`, amount: toInt(o.amt), orderID: o.orderID,
      }));
      break;
    }
    default:
      return json({ success: false, error: '未知的明細類型' }, 400);
  }

  const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  return json({ success: true, kind, title, period, total, count: rows.length, rows, note });
}

/* ═══════════════════════════════════════════════════════════
   月固定支出
   GET /api/admin/monthly-expense?yearMonth=YYYY-MM
   PUT /api/admin/monthly-expense
═══════════════════════════════════════════════════════════ */
export async function getMonthlyExpense(request, env) {
  const url = new URL(request.url);
  const ym  = url.searchParams.get('yearMonth') || '';
  if (!/^\d{4}-\d{2}$/.test(ym)) return json({ success: false, error: '格式錯誤' }, 400);
  const row = await env.DB.prepare(
    'SELECT * FROM monthly_expenses WHERE yearMonth = ?'
  ).bind(ym).first();
  return json({ success: true, expense: row || null });
}

/* GET /api/admin/monthly-expense/recent
   抓最近一筆已存的月固定支出，當作「範本」給 UI prefill 用 */
export async function getMonthlyExpenseRecent(request, env) {
  const row = await env.DB.prepare(
    'SELECT * FROM monthly_expenses ORDER BY yearMonth DESC LIMIT 1'
  ).first();
  return json({ success: true, expense: row || null });
}

export async function saveMonthlyExpense(request, env) {
  const body = await request.json().catch(() => ({}));
  const ym   = body.yearMonth || '';
  if (!/^\d{4}-\d{2}$/.test(ym)) return json({ success: false, error: '格式錯誤' }, 400);

  await env.DB.prepare(`
    INSERT INTO monthly_expenses
      (yearMonth,laundry,water,electricity,internet,platformFee,landTax,insurance,other,carRentalRebate,mortgage,creditLoan,note)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(yearMonth) DO UPDATE SET
      laundry=excluded.laundry, water=excluded.water, electricity=excluded.electricity,
      internet=excluded.internet, platformFee=excluded.platformFee, landTax=excluded.landTax,
      insurance=excluded.insurance, other=excluded.other,
      carRentalRebate=excluded.carRentalRebate,
      mortgage=excluded.mortgage, creditLoan=excluded.creditLoan, note=excluded.note
  `).bind(
    ym,
    toInt(body.laundry), toInt(body.water), toInt(body.electricity),
    toInt(body.internet), toInt(body.platformFee), toInt(body.landTax),
    toInt(body.insurance), toInt(body.other), toInt(body.carRentalRebate),
    toInt(body.mortgage), toInt(body.creditLoan),
    body.note || ''
  ).run();
  return json({ success: true });
}

/* GET /api/admin/monthly-expense/year?year=YYYY
   一次把整年 12 個月都回傳，沒填的月份給 null。
   有了這支，整理一整年才不必開 12 次彈窗。 */
export async function getMonthlyExpenseYear(request, env) {
  const url = new URL(request.url);
  const year = String(parseInt(url.searchParams.get('year'), 10) || new Date().getFullYear());
  const { results } = await env.DB.prepare(
    'SELECT * FROM monthly_expenses WHERE substr(yearMonth,1,4) = ? ORDER BY yearMonth'
  ).bind(year).all();

  const byYm = {};
  for (const r of results || []) byYm[r.yearMonth] = r;

  const months = [];
  for (let m = 1; m <= 12; m++) {
    const ym = year + '-' + String(m).padStart(2, '0');
    // row 為 null 代表「這個月還沒填」—— 跟「填了但全是 0」是兩回事，
    // 前端要能分辨才顯示得出「—」而不是「0」。
    months.push({ yearMonth: ym, row: byYm[ym] || null });
  }
  return json({ success: true, year, months });
}

/* PUT /api/admin/monthly-expense/bulk   { months: [{ yearMonth, ...欄位 }] }
   年度總表存檔用：一次送多個月，整批原子寫入。
   任何一個月份格式不對就整批拒絕，不要寫一半。 */
export async function saveMonthlyExpenseBulk(request, env) {
  const body = await request.json().catch(() => ({}));
  const months = Array.isArray(body.months) ? body.months : null;
  if (!months || !months.length) return json({ success: false, error: '缺少 months' }, 400);
  if (months.length > 24) return json({ success: false, error: '一次最多 24 個月' }, 400);

  const seen = new Set();
  for (const m of months) {
    if (!/^\d{4}-\d{2}$/.test(m && m.yearMonth)) {
      return json({ success: false, error: '月份格式錯誤：' + (m && m.yearMonth) }, 400);
    }
    if (seen.has(m.yearMonth)) {
      return json({ success: false, error: '同一個月份重複：' + m.yearMonth }, 400);
    }
    seen.add(m.yearMonth);
  }

  const stmt = env.DB.prepare(`
    INSERT INTO monthly_expenses
      (yearMonth,laundry,water,electricity,internet,platformFee,landTax,insurance,other,carRentalRebate,mortgage,creditLoan,note)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(yearMonth) DO UPDATE SET
      laundry=excluded.laundry, water=excluded.water, electricity=excluded.electricity,
      internet=excluded.internet, platformFee=excluded.platformFee, landTax=excluded.landTax,
      insurance=excluded.insurance, other=excluded.other,
      carRentalRebate=excluded.carRentalRebate,
      mortgage=excluded.mortgage, creditLoan=excluded.creditLoan, note=excluded.note
  `);

  await env.DB.batch(months.map((m) => stmt.bind(
    m.yearMonth,
    toInt(m.laundry), toInt(m.water), toInt(m.electricity),
    toInt(m.internet), toInt(m.platformFee), toInt(m.landTax),
    toInt(m.insurance), toInt(m.other), toInt(m.carRentalRebate),
    toInt(m.mortgage), toInt(m.creditLoan),
    m.note || ''
  )));

  return json({ success: true, saved: months.length });
}

/* ═══════════════════════════════════════════════════════════
   後台建立訂單  POST /api/admin/orders
   （admin 手動建立，跳過 Turnstile，直接存 D1）
═══════════════════════════════════════════════════════════ */
export async function adminCreateOrder(request, env) {
  const body = await request.json().catch(() => ({}));

  for (const k of ['name', 'phone', 'checkIn', 'checkOut']) {
    if (!body[k]) return json({ success: false, error: `缺少欄位: ${k}` }, 400);
  }

  const checkIn  = normalizeDate(body.checkIn);
  const checkOut = normalizeDate(body.checkOut);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkIn) || !/^\d{4}-\d{2}-\d{2}$/.test(checkOut))
    return json({ success: false, error: '日期格式錯誤' }, 400);
  if (new Date(checkIn) >= new Date(checkOut))
    return json({ success: false, error: '退房日需晚於入住日' }, 400);

  const datePrefix = checkIn.replace(/-/g, '');
  const counter = await env.DB.prepare(`
    INSERT INTO system_counters (datePrefix, currentCount) VALUES (?,1)
    ON CONFLICT(datePrefix) DO UPDATE SET currentCount = currentCount + 1
    RETURNING currentCount
  `).bind(datePrefix).first();
  const orderID = `DROP-${datePrefix}-${String(counter.currentCount).padStart(3, '0')}`;

  const originalTotal    = toInt(body.originalTotal ?? body.totalPrice ?? 0);
  const totalPrice       = toInt(body.totalPrice ?? originalTotal);
  const paidDeposit      = toInt(body.paidDeposit ?? 0);
  const remainingBalance = Math.max(0, totalPrice - paidDeposit);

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
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).bind(
    orderID, body.name, body.phone, body.email || '',
    checkIn, checkOut, toInt(body.rooms ?? 3), toInt(body.extraBeds ?? 0),
    originalTotal, totalPrice, paidDeposit, remainingBalance,
    // 折扣與老客標記：採用傳入值（原本寫死空值，未來表單加欄位時才不會被靜默丟棄）
    body.discountCode || '', body.discountType || '', body.discountValue || '', toInt(body.discountAmount ?? 0),
    body.isReturningGuest ? 1 : 0, body.complimentaryNote || '',
    body.sourceType || '自家', body.agencyName || '',
    toInt(body.addonAmount ?? 0), toInt(body.extraIncome ?? 0),
    body.notes || '', body.internalNotes || '', body.housekeepingNote || '',
    body.hasCarRental ? 1 : 0,
    body.status || '洽談中', '',
    '', '',
    new Date().toISOString(), 'admin',
    new Date().toISOString()
  ).run();

  if (toInt(body.complimentaryAmount) > 0 || toInt(body.addonCost) > 0) {
    await env.DB.prepare(`
      INSERT INTO cost_rows (orderID, name, checkIn, rebateAmount, complimentaryAmount, otherCost, addonCost, note)
      VALUES (?,?,?,?,?,?,?,?)
    `).bind(
      orderID, body.name, checkIn,
      0, toInt(body.complimentaryAmount ?? 0), 0,
      toInt(body.addonCost ?? 0), ''
    ).run();
  }

  return json({ success: true, orderID });
}

/* ─── POST /api/admin/orders/mark-completed ─────────────── */
export async function markCompletedOrders(env) {
  const today = new Date().toISOString().slice(0, 10);

  // 找出所有「已付訂且退房日 < 今天」的訂單
  const { results: targets } = await env.DB.prepare(`
    SELECT orderID, totalPrice FROM orders
    WHERE status = '已付訂' AND checkOut < ?
  `).bind(today).all();

  if (!targets || targets.length === 0) {
    return json({ success: true, updated: 0 });
  }

  // 逐筆結清尾款 + 標記完成
  const stmts = targets.flatMap(({ orderID, totalPrice }) => [
    env.DB.prepare(`
      UPDATE orders
      SET status = '完成',
          paidDeposit = ?,
          remainingBalance = 0,
          lastUpdated = datetime('now','+8 hours'),
          updatedBy = 'auto'
      WHERE orderID = ?
    `).bind(totalPrice, orderID),
  ]);

  await env.DB.batch(stmts);
  return json({ success: true, updated: targets.length });
}

/* ─── GET /api/admin/orders/:id/costs ───────────────────── */
export async function adminGetOrderCost(env, orderId) {
  const cost = await env.DB.prepare(
    // ORDER BY id DESC：萬一同一訂單存在多筆成本列（歷史匯入或舊版寫入所致），
    // 沒有排序時 SQLite 會回傳不固定的那筆 → 畫面金額會忽大忽小。取最新的一筆才穩定。
    'SELECT * FROM cost_rows WHERE orderID = ? ORDER BY id DESC LIMIT 1'
  ).bind(orderId).first();
  return json({ success: true, cost: cost || null });
}

/* ─── GET /api/admin/addon-report?month=YYYY-MM 或 ?year=YYYY ──
   抓所有 addonAmount>0 的訂單與其 addonCost，給 fast bulk-input UI 用 */
export async function adminAddonReport(request, env) {
  const url = new URL(request.url);
  const month = url.searchParams.get('month') || '';
  let dateCond, dateBind;
  if (/^\d{4}-\d{2}$/.test(month)) {
    dateCond = "substr(o.checkIn, 1, 7) = ?";
    dateBind = month;
  } else if (/^\d{4}$/.test(month)) {
    dateCond = "substr(o.checkIn, 1, 4) = ?";
    dateBind = month;
  } else {
    return json({ success: false, error: 'month 需為 YYYY-MM 或 YYYY' }, 400);
  }

  const res = await env.DB.prepare(`
    SELECT
      o.orderID, o.name, o.checkIn, o.checkOut, o.addonAmount, o.addonCollected,
      c.addonCost, c.rebateAmount, c.complimentaryAmount, c.otherCost, c.note
    FROM orders o
    LEFT JOIN cost_rows c ON c.orderID = o.orderID
    WHERE ${dateCond}
      AND o.status != '取消'
      AND COALESCE(o.addonAmount, 0) > 0
    ORDER BY o.checkIn ASC
  `).bind(dateBind).all();

  const orders = (res.results || []).map((o) => ({
    orderID: o.orderID,
    name: o.name,
    checkIn: o.checkIn,
    checkOut: o.checkOut,
    addonAmount: Number(o.addonAmount) || 0,
    addonCollected: o.addonCollected ? 1 : 0,
    addonCost: o.addonCost == null ? null : Number(o.addonCost),
    // 保留其它成本欄位讓前端 upsert 不會洗掉
    rebateAmount:        o.rebateAmount        == null ? 0 : Number(o.rebateAmount),
    complimentaryAmount: o.complimentaryAmount == null ? 0 : Number(o.complimentaryAmount),
    otherCost:           o.otherCost           == null ? 0 : Number(o.otherCost),
    note:                o.note || '',
  }));

  let totalAmount = 0, totalCost = 0, filledCount = 0;
  orders.forEach((o) => {
    totalAmount += o.addonAmount;
    if (o.addonCost != null) {
      totalCost += o.addonCost;
      filledCount++;
    }
  });

  // 單月模式：附上「已付旅行社」狀態（給 modal 顯示結算鈕用）
  let isSettled = false;
  if (/^\d{4}-\d{2}$/.test(month)) {
    const s = await env.DB.prepare(
      `SELECT settledAt FROM addon_settlements WHERE monthKey = ?`
    ).bind(month).first();
    isSettled = !!s?.settledAt;
  }

  return json({
    success: true,
    month,
    isSettled,
    orders,
    summary: {
      totalAmount,
      totalCost,
      commission: totalAmount - totalCost,
      filledCount,
      totalCount: orders.length,
    },
  });
}

/* ─── 代辦行程（旅行社）月結：標記/解除「已付旅行社」───
   POST /api/admin/addon-settle    { month: 'YYYY-MM' }
   POST /api/admin/addon-unsettle  { month: 'YYYY-MM' }   */
export async function adminAddonSettle(request, env) {
  const { month } = await request.json().catch(() => ({}));
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return json({ success: false, error: 'month 需為 YYYY-MM' }, 400);
  }
  const existing = await env.DB.prepare(
    `SELECT settledAt FROM addon_settlements WHERE monthKey = ?`
  ).bind(month).first();
  if (existing?.settledAt) return json({ success: false, error: '本月行程已標記已付' }, 409);

  const res = await env.DB.prepare(`
    SELECT SUM(COALESCE(c.addonCost, 0)) AS total
    FROM orders o LEFT JOIN cost_rows c ON c.orderID = o.orderID
    WHERE substr(o.checkIn, 1, 7) = ? AND o.status != '取消' AND COALESCE(o.addonAmount, 0) > 0
  `).bind(month).first();
  const total = Number(res?.total) || 0;
  const now = new Date().toISOString();
  await env.DB.prepare(`
    INSERT INTO addon_settlements (monthKey, totalAmount, settledAt, settledBy)
    VALUES (?, ?, ?, 'admin')
    ON CONFLICT(monthKey) DO UPDATE SET totalAmount = ?, settledAt = ?, settledBy = 'admin'
  `).bind(month, total, now, total, now).run();
  return json({ success: true, month, totalAmount: total, settledAt: now });
}

export async function adminAddonUnsettle(request, env) {
  const { month } = await request.json().catch(() => ({}));
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return json({ success: false, error: 'month 需為 YYYY-MM' }, 400);
  }
  const r = await env.DB.prepare(
    `DELETE FROM addon_settlements WHERE monthKey = ?`
  ).bind(month).run();
  return json({ success: true, deleted: r.meta?.changes || 0 });
}

/* ─── GET /api/admin/addon-summary?year=YYYY ───
   給首頁「待結清款項」用：該年有代辦行程的月份，依月彙總 addonCost + 是否已付 */
export async function adminAddonSummary(request, env) {
  const url = new URL(request.url);
  const year = url.searchParams.get('year') || '';
  if (!/^\d{4}$/.test(year)) return json({ success: false, error: 'year 需為 YYYY' }, 400);

  const res = await env.DB.prepare(`
    SELECT substr(o.checkIn, 1, 7) AS month,
           SUM(COALESCE(c.addonCost, 0)) AS totalCost,
           SUM(COALESCE(o.addonAmount, 0)) AS totalAmount,
           COUNT(*) AS totalCount
    FROM orders o LEFT JOIN cost_rows c ON c.orderID = o.orderID
    WHERE substr(o.checkIn, 1, 4) = ? AND o.status != '取消' AND COALESCE(o.addonAmount, 0) > 0
    GROUP BY substr(o.checkIn, 1, 7)
    ORDER BY month ASC
  `).bind(year).all();

  const settledRows = await env.DB.prepare(
    `SELECT monthKey, settledAt FROM addon_settlements`
  ).all();
  const settledMap = {};
  for (const r of settledRows.results || []) settledMap[r.monthKey] = !!r.settledAt;

  const months = (res.results || []).map((r) => ({
    month: r.month,
    totalCost: Number(r.totalCost) || 0,
    totalAmount: Number(r.totalAmount) || 0,
    totalCount: Number(r.totalCount) || 0,
    isSettled: !!settledMap[r.month],
  }));
  return json({ success: true, year, months });
}

/* ═══════════════════════════════════════════════════════════
   優惠碼
   GET    /api/admin/coupons
   POST   /api/admin/coupons
   DELETE /api/admin/coupons/:code
═══════════════════════════════════════════════════════════ */
export async function listCoupons(env) {
  const rows = await env.DB.prepare('SELECT * FROM coupons ORDER BY code').all();
  return json({ success: true, coupons: rows.results || [] });
}

export async function saveCoupon(request, env) {
  const body = await request.json().catch(() => ({}));
  if (!body.code || !body.type) return json({ success: false, error: '缺少 code 或 type' }, 400);
  // type 打錯字會讓折扣靜默算成 0（checkCoupon 三種 type 都對不到）→ 存入前擋下
  if (!['fixed', 'percent', 'per_night_fixed'].includes(body.type)) {
    return json({ success: false, error: 'type 需為 fixed / percent / per_night_fixed' }, 400);
  }

  await env.DB.prepare(`
    INSERT INTO coupons (code, type, value, description, useLimit, usedCount, validFrom, validTo, active)
    VALUES (?,?,?,?,?,0,?,?,?)
    ON CONFLICT(code) DO UPDATE SET
      type=excluded.type, value=excluded.value, description=excluded.description,
      useLimit=excluded.useLimit, validFrom=excluded.validFrom,
      validTo=excluded.validTo, active=excluded.active
  `).bind(
    String(body.code).trim(),
    body.type,
    Number(body.value) || 0,
    body.description || '',
    toInt(body.useLimit ?? body.usageLimit ?? 0),
    body.validFrom || '',
    body.validTo   || body.validUntil || '',
    body.active !== false && body.active !== 0 ? 1 : 0
  ).run();
  return json({ success: true });
}

export async function deleteCoupon(env, code) {
  await env.DB.prepare('DELETE FROM coupons WHERE code = ?').bind(code).run();
  return json({ success: true });
}

/* ═══════════════════════════════════════════════════════════
   同業管理（Admin）
═══════════════════════════════════════════════════════════ */
export async function agencyPendingList(env) {
  const rows = await env.DB.prepare(`
    SELECT agencyId, loginId, displayName, createdAt, approvalStatus, adminNote
    FROM agency_accounts
    WHERE approvalStatus = 'pending' OR approvalStatus IS NULL OR approvalStatus = ''
    ORDER BY createdAt DESC
  `).all();
  return json({ success: true, pending: rows.results || [] });
}

export async function agencyApprovedList(env) {
  const rows = await env.DB.prepare(`
    SELECT agencyId, loginId, displayName, createdAt, approvalStatus, isActive, adminNote
    FROM agency_accounts
    WHERE approvalStatus = 'approved' AND agencyId != 'AGY_OWNER'
    ORDER BY displayName
  `).all();
  return json({ success: true, agencies: rows.results || [] });
}

export async function agencyAllData(env) {
  const accounts    = await env.DB.prepare('SELECT * FROM agency_accounts WHERE agencyId != \'AGY_OWNER\' ORDER BY displayName').all();
  const properties  = await env.DB.prepare('SELECT * FROM agency_properties ORDER BY agencyId, sortOrder').all();
  const blocks      = await env.DB.prepare('SELECT propertyId, date FROM agency_blocks ORDER BY date').all();

  const propMap  = {};
  for (const p of (properties.results || [])) {
    if (!propMap[p.agencyId]) propMap[p.agencyId] = [];
    propMap[p.agencyId].push(p);
  }
  const blockMap = {};
  for (const b of (blocks.results || [])) {
    if (!blockMap[b.propertyId]) blockMap[b.propertyId] = [];
    blockMap[b.propertyId].push(b.date);
  }

  const agencies = (accounts.results || []).map(a => ({
    ...a,
    properties: (propMap[a.agencyId] || []).map(p => ({
      ...p,
      blockedDates: blockMap[p.propertyId] || [],
    })),
  }));
  // 前端日曆讀 top-level blocksByProperty（不是 properties[].blockedDates）→ 一定要附上，
  // 否則 renderAgencyCalendar 讀 undefined 會丟錯、被 catch 重設成空 → 誤顯示「尚無同業資料」
  return json({ success: true, agencies, blocksByProperty: blockMap });
}

export async function agencyApprove(env, loginId) {
  // 核准同時重設密碼為 123456，並標記首次登入需更換密碼
  const defaultHash = await hashPasswordV2('123456');

  await env.DB.prepare(`
    UPDATE agency_accounts
    SET approvalStatus = 'approved', isActive = 1,
        passwordHash = ?, mustChangePassword = 1,
        updatedAt = datetime('now','+8 hours')
    WHERE loginId = ?
  `).bind(defaultHash, loginId).run();
  return json({ success: true });
}

export async function agencyReject(env, loginId) {
  await env.DB.prepare(`
    UPDATE agency_accounts
    SET approvalStatus = 'rejected', isActive = 0,
        updatedAt = datetime('now','+8 hours')
    WHERE loginId = ?
  `).bind(loginId).run();
  return json({ success: true });
}

export async function agencyAdminDelete(env, loginId) {
  await env.DB.prepare('DELETE FROM agency_accounts WHERE loginId = ?').bind(loginId).run();
  return json({ success: true });
}

/* ── POST /api/admin/agency/:loginId/reset-password
   body: { password }
   管理員直接重設同業密碼（不強制首次換密碼）                        */
export async function agencyAdminResetPassword(request, env, loginId) {
  const body = await request.json().catch(() => ({}));
  const { password } = body;
  if (!password) return json({ success: false, error: '缺少 password' }, 400);
  const passwordHash = await hashPasswordV2(password);
  const now = new Date().toISOString();
  await env.DB.prepare(
    `UPDATE agency_accounts SET passwordHash=?, mustChangePassword=0, updatedAt=? WHERE LOWER(loginId)=LOWER(?)`
  ).bind(passwordHash, now, loginId).run();
  return json({ success: true });
}

/* ── POST /api/admin/agency/create
   body: { loginId, password, displayName, agencyId?, propertyName? }
   管理員直接建立同業帳號（已核准）                                   */
export async function agencyAdminCreate(request, env) {
  const body = await request.json().catch(() => ({}));
  const { loginId, password, displayName, propertyName } = body;
  if (!loginId || !password || !displayName) {
    return json({ success: false, error: '缺少必填欄位: loginId / password / displayName' }, 400);
  }

  // 確認 loginId 未被使用
  const existing = await env.DB.prepare('SELECT loginId FROM agency_accounts WHERE LOWER(loginId)=LOWER(?)').bind(loginId).first();
  if (existing) return json({ success: false, error: 'loginId 已存在' }, 409);

  const passwordHash = await hashPasswordV2(password);
  const agencyId = body.agencyId || ('AGY_' + loginId.toUpperCase().replace(/[^A-Z0-9]/g, '_'));
  const now = new Date().toISOString();

  await env.DB.prepare(`
    INSERT INTO agency_accounts
      (agencyId, loginId, displayName, passwordHash, approvalStatus, isActive,
       visiblePartners, mustChangePassword, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, 'approved', 1, '[]', 0, ?, ?)
  `).bind(agencyId, loginId, displayName, passwordHash, now, now).run();

  // 若提供了 propertyName，建立第一個物件
  if (propertyName) {
    const propertyId = agencyId + '_P1';
    await env.DB.prepare(`
      INSERT OR IGNORE INTO agency_properties (propertyId, agencyId, propertyName, sortOrder)
      VALUES (?, ?, ?, 1)
    `).bind(propertyId, agencyId, propertyName).run();
  }

  return json({ success: true, agencyId, loginId });
}

/* ── PATCH /api/admin/agency/:loginId/visible-partners
   body: { visiblePartners: ["AGY_xxx", ...] }
   設定某一同業可看到哪些夥伴的日曆 */
export async function updateVisiblePartners(request, env, loginId) {
  const body = await request.json().catch(() => ({}));
  const vp = body.visiblePartners;
  if (!Array.isArray(vp)) {
    return json({ success: false, error: 'visiblePartners 需為陣列' }, 400);
  }
  await env.DB.prepare(
    `UPDATE agency_accounts SET visiblePartners = ?, updatedAt = ?
     WHERE loginId = ?`
  ).bind(JSON.stringify(vp), new Date().toISOString(), loginId).run();
  return json({ success: true });
}

/* ═══════════════════════════════════════════════════════════
   同業群組
═══════════════════════════════════════════════════════════ */
export async function listGroups(env) {
  // 取所有群組
  const { results: groupRows } = await env.DB.prepare(
    'SELECT * FROM agency_groups ORDER BY createdAt'
  ).all();

  // 取所有已核准業者（用來解析 memberNames 和回傳下拉選單）
  const { results: agencyRows } = await env.DB.prepare(
    `SELECT agencyId, displayName FROM agency_accounts
     WHERE approvalStatus = 'approved' AND isActive = 1
     ORDER BY displayName`
  ).all();

  // agencyId → displayName lookup map
  const agencyMap = {};
  for (const a of (agencyRows || [])) {
    agencyMap[a.agencyId] = a.displayName;
  }

  // 解析每個群組的 members（JSON string → array），並解析 memberNames
  const groups = (groupRows || []).map(g => {
    let members = [];
    try { members = JSON.parse(g.members || '[]'); } catch {}
    const memberNames = members.map(id => ({
      agencyId: id,
      displayName: agencyMap[id] || id,
    }));
    return { ...g, members, memberNames };
  });

  return json({
    success: true,
    groups,
    approvedAgencies: agencyRows || [],
  });
}

export async function createGroup(request, env) {
  const body = await request.json().catch(() => ({}));
  if (!body.groupName) return json({ success: false, error: '缺少 groupName' }, 400);
  const groupId = 'GRP-' + Date.now();
  await env.DB.prepare(
    'INSERT INTO agency_groups (groupId, groupName, members) VALUES (?,?,?)'
  ).bind(groupId, body.groupName, '[]').run();
  return json({ success: true, groupId });
}

export async function addGroupMember(request, env, groupId) {
  const body = await request.json().catch(() => ({}));
  if (!body.agencyId) return json({ success: false, error: '缺少 agencyId' }, 400);
  const row = await env.DB.prepare(
    'SELECT members FROM agency_groups WHERE groupId = ?'
  ).bind(groupId).first();
  if (!row) return json({ success: false, error: '群組不存在' }, 404);
  let members = [];
  try { members = JSON.parse(row.members || '[]'); } catch {}
  if (!members.includes(body.agencyId)) members.push(body.agencyId);
  await env.DB.prepare('UPDATE agency_groups SET members = ? WHERE groupId = ?')
    .bind(JSON.stringify(members), groupId).run();
  return json({ success: true });
}

export async function removeGroupMember(env, groupId, agencyId) {
  const row = await env.DB.prepare(
    'SELECT members FROM agency_groups WHERE groupId = ?'
  ).bind(groupId).first();
  if (!row) return json({ success: false, error: '群組不存在' }, 404);
  let members = [];
  try { members = JSON.parse(row.members || '[]'); } catch {}
  members = members.filter(id => id !== agencyId);
  await env.DB.prepare('UPDATE agency_groups SET members = ? WHERE groupId = ?')
    .bind(JSON.stringify(members), groupId).run();
  return json({ success: true });
}

/* ═══════════════════════════════════════════════════════════
   推薦記錄
   GET  /api/admin/referrals
   POST /api/admin/referrals
═══════════════════════════════════════════════════════════ */
export async function listReferrals(env) {
  const rows = await env.DB.prepare(
    'SELECT * FROM referral_records ORDER BY date DESC'
  ).all();
  return json({ success: true, records: rows.results || [] });
}

export async function addReferral(request, env) {
  const body = await request.json().catch(() => ({}));
  if (!body.agencyName) return json({ success: false, error: '缺少 agencyName' }, 400);
  const recordID = 'REF-' + Date.now();
  await env.DB.prepare(`
    INSERT INTO referral_records (recordID, date, agencyName, rebateAmount, notes)
    VALUES (?,?,?,?,?)
  `).bind(
    recordID,
    body.date || new Date().toISOString().slice(0, 10),
    body.agencyName,
    toInt(body.rebateAmount ?? 0),
    body.notes || ''
  ).run();
  return json({ success: true, recordID });
}

/* ═══════════════════════════════════════════════════════════
   資料庫備份
   GET /api/admin/backup        → 回傳 JSON 讓後台下載
   供 cron 呼叫的共用 dump 函式 → dumpAllTables(env)
═══════════════════════════════════════════════════════════ */

// 所有需要備份的資料表
// 2026-07 翻新：舊清單缺 tour/housekeeping/misc/expense 等後來新增的表，
// 且 'spots' 是錯字（實表 drift_spots）被 catch 靜默吞成空陣列。
// 已移除不存在的 agency_group_members / agency_settlements（成員存 agency_groups.members JSON）。
const BACKUP_TABLES = [
  'orders', 'cost_rows', 'booking_locks', 'system_counters', 'coupons',
  'agency_accounts', 'agency_properties', 'agency_blocks', 'agency_groups',
  'drift_users', 'drift_reviews', 'drift_spots', 'drift_photos', 'drift_ratings', 'drift_codes',
  'referral_records', 'monthly_expenses', 'misc_ledger',
  'housekeeping_costs', 'housekeeping_extras', 'housekeeping_settlements',
  'expense_templates', 'expense_monthly',
  'tour_products', 'tour_orders', 'tour_settlements', 'addon_settlements',
  'site_config', 'itineraries',
];

export async function dumpAllTables(env) {
  const dump = {};
  for (const table of BACKUP_TABLES) {
    try {
      const { results } = await env.DB.prepare(`SELECT * FROM ${table}`).all();
      dump[table] = results || [];
    } catch (_) {
      dump[table] = [];   // 表格不存在時安全略過
    }
  }
  // 個資最小化：備份不留同行旅客實名（姓名/身分證/生日）。
  // 線上 DB 的實名由出團日 cron 清（sweepExpiredRealname）；備份長期留存，不該含身分證。
  for (const row of dump.tour_orders || []) {
    if (!row.detail) continue;
    try {
      const d = JSON.parse(row.detail);
      if (d && d.passengers) { delete d.passengers; row.detail = JSON.stringify(d); }
    } catch (_) { /* 壞 JSON 原樣保留 */ }
  }
  return dump;
}

export async function adminBackup(_request, env) {
  const dump = await dumpAllTables(env);
  const nowTW  = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const dateStr = nowTW.toISOString().slice(0, 10);
  const payload = JSON.stringify({ exportedAt: nowTW.toISOString(), tables: dump }, null, 2);

  return new Response(payload, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="dropinn-backup-${dateStr}.json"`,
      'Cache-Control': 'no-store',
    },
  });
}

/* ═══════════════════════════════════════════════════════════
   供應商聯絡方式
   GET /api/admin/vendor-contacts    列出「實際有訂單」的供應商 + 已存電話
   PUT /api/admin/vendor-contacts    { vendor, phone, note }
   用途：車行抵達前一天會打給客人安排接送，客人不認得號碼常常不接。
        把電話寫進客人的確認信，並提醒留意陌生來電。
═══════════════════════════════════════════════════════════ */
export async function listVendorContacts(request, env) {
  // 只列有訂單的供應商——tour_products 有 56 家，全列出來反而找不到要填的那一個
  const rows = await env.DB.prepare(`
    SELECT v.vendor,
           COALESCE(c.phone, '') AS phone,
           COALESCE(c.note, '')  AS note,
           v.orderCount
    FROM (
      SELECT vendor, COUNT(*) AS orderCount
      FROM tour_orders
      WHERE vendor <> '' AND status <> '已取消'
      GROUP BY vendor
    ) v
    LEFT JOIN vendor_contacts c ON c.vendor = v.vendor
    UNION
    SELECT c2.vendor, c2.phone, c2.note, 0
    FROM vendor_contacts c2
    WHERE c2.vendor NOT IN (SELECT vendor FROM tour_orders WHERE vendor <> '')
    ORDER BY orderCount DESC, vendor
  `).all();
  return json({ success: true, vendors: rows.results || [] });
}

export async function saveVendorContact(request, env) {
  const body = await request.json().catch(() => ({}));
  const vendor = String(body.vendor || '').trim().slice(0, 60);
  if (!vendor) return json({ success: false, error: '缺少供應商名稱' }, 400);
  const phone = String(body.phone || '').trim().slice(0, 40);
  const note  = String(body.note  || '').trim().slice(0, 120);
  await env.DB.prepare(`
    INSERT INTO vendor_contacts (vendor, phone, note, updatedAt)
    VALUES (?, ?, ?, datetime('now', '+8 hours'))
    ON CONFLICT(vendor) DO UPDATE SET
      phone = excluded.phone, note = excluded.note, updatedAt = excluded.updatedAt
  `).bind(vendor, phone, note).run();
  return json({ success: true });
}

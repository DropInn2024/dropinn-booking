-- 房務費對帳。兩段，由淺入深：
--   第一段「有沒有訂單」—— 先確認那個月到底有沒有人住、退房退在哪個月。
--     房務費按【退房月】算，所以 10/29 入住、11/1 退房的那張，清潔費會落在 11 月。
--     「十月有住人但十月沒房務費」最常見的原因就是這個，不是程式壞掉。
--   第二段「快照對不對」—— 財報只認 housekeeping_settlements.totalAmount
--     （notforyouAdmin.js，房務費用那段），快照一旦比實際費用低
--     （例如先按結算、後補費用），財報就會一直少算。

-- ── 第一段：每月的訂單與清潔費落點 ──────────────────────────
WITH mon AS (
  SELECT substr(checkIn,1,7) AS mk FROM orders WHERE status != '取消'
  UNION
  SELECT substr(checkOut,1,7) FROM orders WHERE status != '取消'
)
SELECT
  m.mk AS 月份,
  (SELECT COUNT(*) FROM orders o WHERE o.status != '取消'
     AND substr(o.checkIn,1,7) = m.mk)                                   AS 入住訂單,
  (SELECT COUNT(*) FROM orders o WHERE o.status != '取消'
     AND substr(o.checkOut,1,7) = m.mk)                                  AS 退房訂單,
  (SELECT COUNT(*) FROM orders o JOIN housekeeping_costs c ON c.orderID = o.orderID
     WHERE o.status != '取消' AND substr(o.checkOut,1,7) = m.mk
       AND COALESCE(c.amount,0) > 0)                                     AS 已填清潔費,
  (SELECT COUNT(*) FROM orders o WHERE o.status != '取消'
     AND substr(o.checkOut,1,7) = m.mk
     AND NOT EXISTS (SELECT 1 FROM housekeeping_costs c
                     WHERE c.orderID = o.orderID AND COALESCE(c.amount,0) > 0)) AS 退房但沒填
FROM mon m
WHERE m.mk >= '2026-01'
ORDER BY m.mk;

-- ── 第二段：結算快照 vs 實際費用 ────────────────────────────
WITH costs AS (
  SELECT substr(o.checkOut,1,7) AS mk, SUM(c.amount) AS 實際費用
  FROM housekeeping_costs c JOIN orders o ON c.orderID = o.orderID
  WHERE o.status != '取消' AND c.amount > 0
  GROUP BY 1
),
extras AS (
  SELECT monthKey AS mk, SUM(amount) AS 雜項 FROM housekeeping_extras GROUP BY 1
),
mks AS (
  SELECT mk FROM costs UNION SELECT mk FROM extras
  UNION SELECT monthKey FROM housekeeping_settlements
)
SELECT
  m.mk                                              AS 月份,
  COALESCE(c.實際費用,0)                             AS 房務費用,
  COALESCE(e.雜項,0)                                 AS 雜項,
  COALESCE(c.實際費用,0) + COALESCE(e.雜項,0)        AS 應該是,
  CASE WHEN s.monthKey IS NULL THEN '（未結算）'
       ELSE CAST(s.totalAmount AS TEXT) END          AS 結算快照,
  CASE
    WHEN s.monthKey IS NULL THEN '用實算，正常'
    WHEN s.totalAmount = COALESCE(c.實際費用,0) + COALESCE(e.雜項,0) THEN 'OK'
    ELSE '!! 財報少算 ' || (COALESCE(c.實際費用,0) + COALESCE(e.雜項,0) - s.totalAmount)
  END                                                AS 判定
FROM mks m
LEFT JOIN costs c   ON c.mk = m.mk
LEFT JOIN extras e  ON e.mk = m.mk
LEFT JOIN housekeeping_settlements s ON s.monthKey = m.mk
ORDER BY m.mk;

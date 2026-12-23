-- 房務費對帳：找出「結算快照」和「實際費用」對不上的月份
-- 財報只認 housekeeping_settlements.totalAmount（notforyouAdmin.js:140），
-- 所以快照一旦比實際費用低（例如先按結算、後補費用），財報就會一直少算。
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

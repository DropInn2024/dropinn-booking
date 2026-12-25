-- closures：雫旅自己的關房日期（農曆年、家人回來、整修…）
--
-- 和 agency_blocks 不是同一件事。agency_blocks 是同業夥伴標記「自己民宿」
-- 的佔房，與雫旅可不可訂無關（見 booking.js 的註解）。這張表才是雫旅自家
-- 的關房，會直接讓客人日曆上那幾天不可選、後端也擋。
--
-- 一列一天，不存區間。理由：查詢「這段期間有沒有關房」只要一個 BETWEEN，
-- 不必處理區間重疊；要解除單獨一天也不用把區間拆開。
CREATE TABLE IF NOT EXISTS closures (
  date      TEXT PRIMARY KEY,          -- YYYY-MM-DD
  reason    TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL DEFAULT (datetime('now','+8 hours'))
);

CREATE INDEX IF NOT EXISTS idx_closures_date ON closures(date);

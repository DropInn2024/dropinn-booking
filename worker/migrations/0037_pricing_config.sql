-- 房價搬進 site_config。
-- 本來同一組數字在程式裡各自寫了 13 次（後端收費、前台報價、後台估價、
-- 報表試算、model-admin 預設值…），漲價要 13 個地方一起改，漏一個就會
-- 出現「客人看到的金額」和「實際收的金額」不一樣，而且不會有錯誤訊息。
-- 程式讀不到時會退回同一組預設值，所以這份 migration 沒跑也不會壞。
INSERT OR IGNORE INTO site_config (key, value, updatedAt) VALUES
  ('room_price_3',    '10800', datetime('now','+8 hours')),
  ('room_price_4',    '12800', datetime('now','+8 hours')),
  ('room_price_5',    '14800', datetime('now','+8 hours')),
  ('extra_bed_price', '1000',  datetime('now','+8 hours')),
  ('deposit_rate',    '30',    datetime('now','+8 hours'));

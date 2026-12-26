-- 入住規則與房型開關搬進 site_config。
-- 16:00／11:00 本來散在 9 個檔案 20 處（首頁、訂房須知、入住手冊、
-- 旅遊手冊、五封信），改時間要一處一處找，漏掉就會兩個頁面講不同時間。
-- 房型開關是為了未來可能停賣 3 間房的組合，不用改程式。
-- 程式讀不到時會退回同一組預設值，所以這份 migration 沒跑也不會壞。
INSERT OR IGNORE INTO site_config (key, value, updatedAt) VALUES
  ('checkin_time',         '16:00',         datetime('now','+8 hours')),
  ('checkout_time',        '11:00',         datetime('now','+8 hours')),
  ('late_checkout_fee',    '500',           datetime('now','+8 hours')),
  ('helper_hours',         '10:00 – 21:00', datetime('now','+8 hours')),
  ('base_guests_per_room', '2',             datetime('now','+8 hours')),
  ('max_extra_beds',       '2',             datetime('now','+8 hours')),
  ('room_3_enabled',       '1',             datetime('now','+8 hours')),
  ('room_4_enabled',       '1',             datetime('now','+8 hours')),
  ('room_5_enabled',       '1',             datetime('now','+8 hours'));

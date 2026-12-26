-- 取消信去重旗標。
-- 原本後台把狀態點成「取消」就寄一次信，沒有任何旗標：
-- 不小心切走再切回來，客人就連收兩封「已為您辦理退訂」。
-- 確認信沿用既有的 emailSent 欄位（它一直在白名單裡但沒有任何地方讀）。
ALTER TABLE orders ADD COLUMN cancelMailSent INTEGER NOT NULL DEFAULT 0;

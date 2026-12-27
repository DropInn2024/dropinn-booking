/* ═══════════════════════════════════════════════════════════════
   站台設定（公開）：花火節時程、開放訂房到哪天

   為什麼要這支：花火節時間每年官方公布才定案，以前寫死在四個檔案裡
   （首頁膠囊、旅遊手冊、入住手冊、漂流地圖），每年都要改程式才能更新，
   而且一定會漏掉其中一兩處 —— 2026 年底的現在，首頁膠囊還寫著 2026。
   改成從 /api/site/settings 讀，後台改一次四個地方同步。

   CSP 注意：本站 script-src 沒有 'unsafe-inline'，行內 <script> 與 onclick
   都會被靜默擋掉。所以這支一定要是獨立檔案，用 <script src> 載入。
═══════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var CACHE_KEY = 'site_settings_v1';
  var CACHE_TTL = 6 * 3600 * 1000;   // 6 小時。設定很少改，不值得每次開頁都打 API。

  // 後備值：API 掛掉或還沒回來時顯示這個，而不是空白。
  // 空白的「澎湖花火節」膠囊比舊日期更糟 —— 客人會以為活動取消了。
  var FALLBACK = {
    year: '2027',
    season: '5/3 – 7/1',
    url: 'https://penghutravel.com/',
  };

  function readCache() {
    try {
      var raw = sessionStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || Date.now() - o.t > CACHE_TTL) return null;
      return o.d;
    } catch (e) { return null; }
  }

  function writeCache(d) {
    try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), d: d })); }
    catch (e) { /* 無痕模式寫不進去，不影響功能 */ }
  }

  // 開放訂房的最後一天。設定還沒回來時用「今天 + 6 個月」當預設 ——
  // 和後端 DEFAULTS.booking_open_months 一致，改一邊要記得改另一邊。
  // 回傳 '' 會讓 <input type="date"> 完全沒有上限，比抓錯月數更糟。
  function fallbackMax() {
    var d = new Date(Date.now() + 8 * 3600 * 1000);
    d.setUTCMonth(d.getUTCMonth() + 6);
    return d.toISOString().slice(0, 10);
  }

  window.bookingMaxDate = function () {
    var s = window.SITE_SETTINGS;
    return (s && s.booking && s.booking.openUntil) || fallbackMax();
  };

  /* 房價。設定還沒回來時用這組後備值 —— 和後端 DEFAULTS 一致。
     這是整個前台唯一該讀價格的地方：以前同一組數字在程式裡寫了 13 次，
     漲價漏改一處，客人看到的金額就會和後端實收的不一樣。
     後端仍然自己算一次，前台這份只負責顯示，所以就算這裡是舊的，
     也只會「看到的和收到的不同」，不會真的收錯錢。 */
  var FALLBACK_PRICING = { rooms: { 3: 10800, 4: 12800, 5: 14800 }, extraBed: 1000, depositRate: 30 };

  window.roomPricing = function () {
    var s = window.SITE_SETTINGS;
    return (s && s.pricing) || FALLBACK_PRICING;
  };

  /* 入住規則的後備值，和後端 DEFAULTS 一致。 */
  var FALLBACK_STAY = {
    checkIn: '16:00', checkOut: '11:00', lateCheckoutFee: 500,
    helperHours: '10:00 – 21:00', enabledRooms: [3, 4, 5],
    guestsPerRoom: 2, maxExtraBeds: 2,
    guestsFor: { 3: 6, 4: 8, 5: 10 }, baseGuests: 10, maxGuests: 12,
  };

  window.stayRules = function () {
    var s = window.SITE_SETTINGS;
    return (s && s.stay) || FALLBACK_STAY;
  };

  function apply(settings) {
    window.SITE_SETTINGS = settings;

    /* 入住規則寫進畫面。本來 16:00／11:00 散在 9 個檔案 20 處，
       改時間要一處一處找，漏掉就會兩個頁面講不同時間。
         data-stay="checkIn|checkOut|helperHours" → 直接填字
         data-stay="lateFee"                      → 每小時費用（數字）
         data-stay="baseGuests|maxGuests"         → 人數
         data-stay-guests="3|4|5"                 → 該房型適合幾人
       費用為 0 時把整個 [data-stay-when="lateFee"] 區塊收起來 ——
       不收費卻寫「逾時酌收 $0」比不寫還糟。 */
    var st = (settings && settings.stay) || FALLBACK_STAY;
    var sn = document.querySelectorAll('[data-stay]');
    for (var a = 0; a < sn.length; a++) {
      var se = sn[a], sk = se.getAttribute('data-stay');
      var sv = sk === 'lateFee'    ? Number(st.lateCheckoutFee).toLocaleString()
             : sk === 'baseGuests' ? st.baseGuests
             : sk === 'maxGuests'  ? st.maxGuests
             : st[sk];
      if (sv !== undefined && sv !== null) se.textContent = sv;
    }
    var gn = document.querySelectorAll('[data-stay-guests]');
    for (var b = 0; b < gn.length; b++) {
      var gv = st.guestsFor && st.guestsFor[gn[b].getAttribute('data-stay-guests')];
      if (gv) gn[b].textContent = gv;
    }
    var lf = document.querySelectorAll('[data-stay-when="lateFee"]');
    for (var c = 0; c < lf.length; c++) {
      lf[c].style.display = Number(st.lateCheckoutFee) > 0 ? '' : 'none';
    }
    /* 停賣的房型直接從畫面拿掉。後端也會擋，這裡只是不要讓客人選了才被退。 */
    var ro = document.querySelectorAll('[data-room-option]');
    for (var d = 0; d < ro.length; d++) {
      var rv = Number(ro[d].getAttribute('data-room-option'));
      ro[d].style.display = st.enabledRooms.indexOf(rv) >= 0 ? '' : 'none';
      var ri = ro[d].querySelector('input[name="rooms"]');
      if (ri) ri.disabled = st.enabledRooms.indexOf(rv) < 0;
    }

    /* 把價格寫進畫面。
         data-price="3|4|5"   → 該房型每晚單價
         data-price="extraBed" → 加床價
         data-price="deposit"  → 訂金百分比
       一律用 toLocaleString 加千分位，和頁面其他金額的寫法一致。 */
    var p = (settings && settings.pricing) || FALLBACK_PRICING;
    var priceNodes = document.querySelectorAll('[data-price]');
    for (var k = 0; k < priceNodes.length; k++) {
      var pe = priceNodes[k];
      var kind = pe.getAttribute('data-price');
      var v = kind === 'extraBed' ? p.extraBed
            : kind === 'deposit'  ? p.depositRate
            : p.rooms[kind];
      if (v === undefined || v === null) continue;
      pe.textContent = kind === 'deposit' ? String(v) : Number(v).toLocaleString();
    }

    // 租車／行程／船票的日期欄位：把 max 換成實際開放到的那天。
    // 這些欄位以前寫死「今年底」，所以就算後端開放了跨年度，
    // 客人的日期選擇器還是選不到明年 —— 後端放行、前端選不到，最難查。
    var maxd = (settings && settings.booking && settings.booking.openUntil) || fallbackMax();
    var dates = document.querySelectorAll('input[type="date"][data-booking-max]');
    for (var j = 0; j < dates.length; j++) dates[j].max = maxd;

    var f = (settings && settings.fireworks) || {};
    var year   = f.year   || FALLBACK.year;
    var season = f.season || FALLBACK.season;
    var url    = f.url    || FALLBACK.url;

    // data-fireworks="year|season|badge" → 填文字
    // data-fireworks="url"               → 填 href
    var nodes = document.querySelectorAll('[data-fireworks]');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var kind = el.getAttribute('data-fireworks');
      if (kind === 'year')        el.textContent = year;
      else if (kind === 'season') el.textContent = season;
      else if (kind === 'badge')  el.textContent = (year ? year + ' ' : '') + '澎湖花火節時程';
      else if (kind === 'url') {
        // 只接受 http(s)。後端已擋一次，前端再擋一次 ——
        // 這個值會變成 <a href>，javascript: 就是 XSS。
        if (/^https?:\/\//i.test(url)) el.setAttribute('href', url);
      }
    }

    // 版權年份。寫死的話每年一月都會過期，而且沒人會注意到頁尾。
    var yrs = document.querySelectorAll('[data-year]');
    var y = String(new Date(Date.now() + 8 * 3600 * 1000).getUTCFullYear());
    for (var k = 0; k < yrs.length; k++) yrs[k].textContent = y;

    // 讓晚載入的程式（例如 drift/app.js）知道設定到了
    try {
      document.dispatchEvent(new CustomEvent('site-settings', { detail: settings }));
    } catch (e) { /* 老瀏覽器沒有 CustomEvent constructor，略過 */ }
  }

  function boot() {
    var cached = readCache();
    if (cached) apply(cached);

    fetch('/api/site/settings')
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.success) return;
        writeCache(d);
        apply(d);
      })
      .catch(function () {
        // 離線或 API 掛了 → 已經套過快取或後備值，不再做事
        if (!cached) apply({ fireworks: FALLBACK });
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();

/* ── 房價：唯一來源 ──────────────────────────────────────────────
   後台本來有 9 份各自獨立的房價複本（淡旺季分析、手動建單估價、
   改房數重算、兩處報表試算、model-admin 三處）。加上前台和後端，
   同一組數字在程式裡寫了 13 次 —— 漲價要 13 個地方一起改，漏一個
   就會出現「客人看到的」和「實際收的」不一樣，而且不會報錯。
   現在一律走 NFY_PRICE()，值來自公開設定 API（和後端收費同一份）。
   API 還沒回來時用後備值，和後端 DEFAULTS 一致。 */
var _nfyPricing = null;
var NFY_PRICE_FALLBACK = { rooms: { 3: 10800, 4: 12800, 5: 14800 }, extraBed: 1000, depositRate: 30 };
function NFY_PRICE() { return _nfyPricing || NFY_PRICE_FALLBACK; }
function NFY_RATE(rooms) { return NFY_PRICE().rooms[rooms]; }
(function loadNfyPricing() {
  // 公開端點，不需要權限；失敗就沿用後備值，不讓後台整頁壞掉
  fetch('/api/site/settings')
    .then(function (r) { return r.json(); })
    .then(function (d) { if (d && d.success && d.pricing) _nfyPricing = d.pricing; })
    .catch(function () {});
})();

// rehash 20260527 — force CF Pages re-upload (skip-because-hash-matches bug)
window.FRONTEND_CONFIG =
  window.FRONTEND_CONFIG || (typeof FRONTEND_CONFIG !== 'undefined' ? FRONTEND_CONFIG : {});

// ── 站內 toast（取代原生 alert）────────────────────────────
// 用法：showToast('訊息') 會依內容自動判斷成功／失敗／提醒配色；
// 也可強制指定：showToast('訊息', 'success' | 'error' | 'warn')
function showToast(message, type) {
  message = String(message == null ? '' : message);
  if (!type) {
    if (/^\s*✅/.test(message) || /(已複製|已新增|已儲存|已建立|已更新|已重設|已送出|成功)/.test(message)) type = 'success';
    else if (/(失敗|找不到|錯誤|無法|不可)/.test(message)) type = 'error';
    else type = 'warn';
  }
  message = message.replace(/^\s*✅\s*/, '').trim();
  var host = document.getElementById('toastHost');
  if (!host) { window.alert(message); return; } // 保底：容器不在時退回原生
  var icons = {
    success: '<svg class="toast-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    error: '<svg class="toast-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5v.01"/></svg>',
    warn: '<svg class="toast-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2 20h20L12 3z"/><path d="M12 9v5M12 17v.01"/></svg>',
  };
  var el = document.createElement('div');
  el.className = 'toast toast-' + type;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  var msgSpan = document.createElement('span');
  msgSpan.className = 'toast-msg';
  msgSpan.textContent = message; // textContent 防 XSS
  el.innerHTML = icons[type] || icons.warn;
  el.appendChild(msgSpan);
  host.appendChild(el);
  requestAnimationFrame(function () { el.classList.add('show'); });
  var dwell = type === 'error' ? 3600 : 2600; // 失敗訊息停久一點
  setTimeout(function () {
    el.classList.remove('show');
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 300);
  }, dwell);
}
window.showToast = showToast;

// Top bar settings toggle
function toggleTopSettings() {
  var menu = document.getElementById('topSettingsMenu');
  if (menu) menu.classList.toggle('show');
}
// ── 設定區塊：scroll + 展開（取代舊的 modal）─────────────
function scrollToSection(id) {
  var menu = document.getElementById('topSettingsMenu');
  if (menu) menu.classList.remove('show');
  var sections = document.querySelectorAll('.settings-section');
  sections.forEach(function (s) {
    s.classList.toggle('open', s.dataset.section === id);
  });
  var el = document.querySelector('.settings-section[data-section="' + id + '"]');
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  // 對應的 lazy-load
  if (id === 'recommend') loadRecommendationRecords();
  if (id === 'agencyReview') {
    loadAgencyPendingList();
    loadAgencyApprovedList();
  }
  if (id === 'coupon') loadCouponList();
}
// 點 header 自行展開/收合（不影響其他區塊）
function toggleSection(id) {
  var el = document.querySelector('.settings-section[data-section="' + id + '"]');
  if (!el) return;
  var willOpen = !el.classList.contains('open');
  el.classList.toggle('open', willOpen);
  if (willOpen) {
    if (id === 'recommend') loadRecommendationRecords();
    if (id === 'agencyReview') {
      loadAgencyPendingList();
      loadAgencyApprovedList();
      }
    if (id === 'coupon') loadCouponList();
    if (id === 'booking') loadBookingSettings();
    if (id === 'guestview') loadGuestView();
  }
}
// ── 手機捲動鎖定（用於其他 modal）─────────────
/* modal 會疊（完整帳目 → 明細 → 訂單），所以鎖定要用計數。
   不計數的話：內層開啟時 body 已經是 position:fixed，window.scrollY 讀到 0，
   _scrollLockY 被覆蓋成 0；內層一關就整個解鎖（外層 modal 底下的頁面又能捲了），
   而且捲回最上面，原本看到的位置就不見了。 */
var _scrollLockY = 0;
var _scrollLockDepth = 0;
function _lockScroll() {
  if (_scrollLockDepth++ > 0) return;      // 已經鎖著，只記一層
  _scrollLockY = window.scrollY || window.pageYOffset || 0;
  document.body.style.overflow = 'hidden';
  document.body.style.position = 'fixed';
  document.body.style.top = '-' + _scrollLockY + 'px';
  document.body.style.width = '100%';
}
function _unlockScroll() {
  if (_scrollLockDepth > 0 && --_scrollLockDepth > 0) return;   // 還有外層開著
  _scrollLockDepth = 0;
  document.body.style.overflow = '';
  document.body.style.position = '';
  document.body.style.top = '';
  document.body.style.width = '';
  window.scrollTo(0, _scrollLockY);
}

/* ── modal 的疊放順序 ───────────────────────────────────────
   所有 .modal 的 z-index 都是 1000，同層時誰在 HTML 裡寫得晚、誰就蓋在上面。
   orderModal 寫在 detailedReportModal 前面，所以從「完整帳目 → 明細 → 點訂單」
   進去時，訂單視窗其實有開，只是被完整帳目蓋住，要先關掉才看得到 ——
   看起來就像點了沒反應。
   不改 HTML 的先後（會牽動其他疊法），改成「後開的自動墊高一層」：
   modal 一拿到 .active 就給它比目前最高再高 1，失去 .active 就還原。
   全部關掉後歸零，不會一路往上疊到蓋掉 toast（z-index 9999）。 */
(function () {
  var BASE = 1000, top = BASE;
  function sync(el) {
    if (!el || el.nodeType !== 1 || !el.classList || !el.classList.contains('modal')) return;
    if (el.classList.contains('active')) {
      if (el.dataset.zRaised) return;
      top += 1;
      el.style.zIndex = String(top);
      el.dataset.zRaised = '1';
    } else if (el.dataset.zRaised) {
      el.style.zIndex = '';
      delete el.dataset.zRaised;
      if (!document.querySelector('.modal.active')) top = BASE;
    }
  }
  new MutationObserver(function (list) {
    list.forEach(function (m) {
      if (m.type === 'attributes') sync(m.target);
      else Array.prototype.forEach.call(m.addedNodes, sync);
    });
  }).observe(document.body, {
    subtree: true, childList: true, attributes: true, attributeFilter: ['class'],
  });
})();

function _copyLineAgreementMsg(orderID, name, checkIn, checkOut) {
  var msg = '✅ 您的訂房已確認！\n\n' +
    '訂單編號：' + orderID + '\n' +
    '旅客姓名：' + name + '\n' +
    '入住日期：' + checkIn + '\n' +
    '退房日期：' + checkOut + '\n\n' +
    '完整住宿規約（請務必閱讀）：\nhttps://dropinn.tw/ourpinkypromise\n\n' +
    '匯款訂金即代表您已閱讀並同意雫旅全部住宿規範。\n如有疑問請隨時告知，期待與您相遇 🌊';
  navigator.clipboard.writeText(msg).then(function() {
    showToast('✅ LINE 確認訊息已複製，請貼到 LINE 傳給客人');
  }).catch(function() {
    prompt('請手動複製以下訊息：', msg);
  });
}

document.addEventListener('click', function (e) {
  var wrap = document.getElementById('topSettingsWrap');
  if (wrap && !wrap.contains(e.target)) {
    var menu = document.getElementById('topSettingsMenu');
    if (menu) menu.classList.remove('show');
  }
});

// ── Tab 切換 ──────────────────────────────────────────
var _currentTab = 'overview';
function switchTab(id) {
  _currentTab = id;
  if (id === 'tools') _renderHandbookCmds();
  document.querySelectorAll('.admin-tab').forEach(function (t) {
    t.classList.toggle('active', t.dataset.tab === id);
  });
  document.querySelectorAll('[data-tabgroup]').forEach(function (p) {
    p.classList.toggle('tab-visible', p.dataset.tabgroup === id);
  });
  // 獲利模型只在第一次切過去時初始化（模組自己會擋重複）
  if (id === 'model' && typeof initPricingModel === 'function') initPricingModel();
  // 切換到財務 tab 時自動載入（30 秒內已載入過就不重查，避免每次切回都慢）
  if (id === 'finance') {
    if (typeof loadFinanceStats === 'function' && Date.now() - _financeLoadedAt > 30000) loadFinanceStats();
  }
  // 切換到同業 tab 時補載資料
  if (id === 'agency') {
    if (typeof loadAllAgencyData === 'function') loadAllAgencyData();
  }
  // 切換到房務 tab 時初始化
  if (id === 'housekeeping') {
    hkInit();
  }
  // 切換到工具 tab 時載入折扣碼 & 推薦記錄
  if (id === 'tools') {
    if (typeof loadCouponList === 'function') loadCouponList();
    if (typeof loadRecommendationRecords === 'function') loadRecommendationRecords();
    if (typeof loadAgencyPendingList === 'function') {
      loadAgencyPendingList();
      loadAgencyApprovedList();
      }
  }
  // 切換到漂流 tab 時初始化 Drift Spots 管理（drift-admin.js）
  if (id === 'drift') {
    if (typeof driftInit === 'function') driftInit();
  }
}

/* ══════════════════════════════════════════════════════════════
   房務日曆（Admin 版）
   使用 owner token（已登入）→ 直接讀 /api/orders
══════════════════════════════════════════════════════════════ */
var hkYear  = new Date().getFullYear();
var hkMonth = new Date().getMonth();
var hkCache = {};
var _hkInited = false;
// 三個日曆共用：中文月份
var MONTHS_HK = ['一月','二月','三月','四月','五月','六月',
                 '七月','八月','九月','十月','十一月','十二月'];

function hkMonthStr() {
  return hkYear + '-' + String(hkMonth + 1).padStart(2, '0');
}

function hkInit() {
  if (!_hkInited) {
    _hkInited = true;
    // 建日曆表頭
    var h = document.getElementById('hkCalHeader');
    if (h) {
      h.innerHTML = ['日','一','二','三','四','五','六'].map(function(d) {
        return '<div style="text-align:center;font-size:10px;letter-spacing:0.1em;color:#8a7a6a;padding:4px 0;">' + d + '</div>';
      }).join('');
    }
  }
  document.getElementById('hkMonthMain').textContent = MONTHS_HK[hkMonth];
  document.getElementById('hkMonthYear').textContent = String(hkYear);
  hkLoadAndRender();
}

/* ── 房務費用・年度總表 ─────────────────────────────────────────
   「完整帳目 → 房務費用」點進來的第一層：一年攤開成 12 列，每列是那個月的
   清潔費狀態（填了幾筆、月結了沒、錢付了沒）。點任一列才進到那個月的明細，
   跟「月支出・年度總表」是同一種層次。

   資料來自 /api/hk/summary，它一次回所有月份（依退房月份分組），這裡依年份篩。
   一個月有兩個金額要分清楚：月結當下寫進 housekeeping_settlements 的
   settledAmount（財報認的就是它），以及現在重新加總的 total。月結之後又改過
   清潔費的話兩者會對不上，財報就會跟房務頁看到的數字不一樣 —— 這裡標出來。 */
var _hkyYear = null;
var _hkySummary = null;      // /api/hk/summary 的原始回應，換年份時不重查

function openHkYearModal(y) {
  var modal = document.getElementById('hkYearModal');
  if (!modal) return;
  var sel = document.getElementById('hkyYear');
  if (sel && !sel.options.length) {
    var now = new Date().getFullYear();
    for (var k = now + 1; k >= now - 3; k--) {
      var o = document.createElement('option');
      o.value = k; o.textContent = k + ' 年';
      sel.appendChild(o);
    }
  }
  var target = String(y || (sel && sel.value) || new Date().getFullYear());
  if (sel) sel.value = target;
  _hkyYear = target;
  _lockScroll();
  modal.classList.add('active');
  loadHkYear(true);
}

function closeHkYearModal() {
  var m = document.getElementById('hkYearModal');
  if (m) m.classList.remove('active');
  _unlockScroll();
  _refreshDetailedReportIfDirty();
}

function loadHkYear(force) {
  var listEl = document.getElementById('hkyList');
  if (!listEl) return Promise.resolve();
  if (!force && _hkySummary) { renderHkYear(); return Promise.resolve(); }
  listEl.innerHTML = '<div class="fey-loading">載入中…</div>';
  return _nfyFetch('GET', '/api/hk/summary')
    .then(function (data) {
      if (!data || !data.success) throw new Error((data && data.error) || '讀取失敗');
      _hkySummary = data;
      renderHkYear();
    })
    .catch(function (e) {
      listEl.innerHTML = '<div class="fey-loading">讀取失敗：' + ((e && e.message) || '') + '</div>';
    });
}

function renderHkYear() {
  var listEl   = document.getElementById('hkyList');
  var totalsEl = document.getElementById('hkyTotals');
  var hintEl   = document.getElementById('hkyHint');
  if (!listEl || !_hkySummary) return;
  var nt = function (n) { return 'NT$ ' + Number(n || 0).toLocaleString(); };
  var byMonth = {};
  (_hkySummary.months || []).forEach(function (m) { byMonth[m.monthKey] = m; });

  var grand = 0, settled = 0, pending = 0, mismatches = 0;
  var html = '<div style="border-top:1px solid rgba(181,171,160,0.2);">';
  for (var mm = 1; mm <= 12; mm++) {
    var mk = _hkyYear + '-' + String(mm).padStart(2, '0');
    var m = byMonth[mk];
    // 月結過就認月結當下的金額（財報也認它），沒月結就用現在的加總
    var shown = !m ? 0 : (m.isSettled && m.settledAmount != null ? m.settledAmount : m.total);
    grand += shown;
    if (m && m.isSettled) settled += shown; else pending += shown;

    var empty = !m || (!m.expectedCount && !m.extraCount);
    var badge = '';
    if (m && m.isSettled) {
      badge = '<span class="hky-badge" style="background:rgba(164,181,197,0.20);color:#2a4258;">已結算'
            + (m.settledAt ? ' · ' + String(m.settledAt).slice(0, 10) : '') + '</span>'
            + (m.received ? '<span class="hky-badge" style="background:rgba(122,160,130,0.20);color:#3f6b4a;">已付款</span>' : '');
    } else if (m && m.canSettle) {
      badge = '<span class="hky-badge" style="background:rgba(165,90,79,0.13);color:var(--highlight);">可結算</span>';
    } else if (m && m.expectedCount > m.orderCount) {
      badge = '<span class="hky-badge" style="background:rgba(230,124,115,0.15);color:#7a3030;">待填 '
            + (m.expectedCount - m.orderCount) + '/' + m.expectedCount + '</span>';
    }
    // 月結後又被改過：財報跟房務頁會對不上，這是最容易被忽略的帳差
    var warn = '';
    if (m && m.isSettled && m.settledAmount != null && m.settledAmount !== m.total) {
      mismatches++;
      warn = '<div style="font-size:10px;color:#a04a40;letter-spacing:0.04em;margin-top:3px;">月結後被改過：現在重算是 '
           + nt(m.total) + '，財報認的是 ' + nt(m.settledAmount) + '</div>';
    }

    html += '<div class="hky-row' + (empty ? ' hky-empty' : '') + '"'
          + (empty ? '' : ' data-hky-month="' + mk + '" title="看 ' + mm + ' 月的明細"') + '>';
    html += '<div style="min-width:60px;font-family:\'Cormorant Garamond\',serif;font-size:16px;color:var(--ink);">' + mm + ' 月</div>';
    html += '<div style="flex:1;min-width:0;">';
    if (empty) {
      html += '<div style="font-size:11px;color:#8a7a6a;letter-spacing:0.06em;">本月無退房訂單</div>';
    } else {
      html += '<div style="font-size:12px;color:var(--ink);">' + badge + '</div>';
      html += '<div style="font-size:11px;color:#8a7a6a;letter-spacing:0.06em;margin-top:3px;">'
            + '訂單清潔 ' + nt(m.ordersTotal) + '（' + m.orderCount + '/' + m.expectedCount + ' 筆）'
            + (m.extraCount ? ' · 其他 ' + nt(m.extrasTotal) + '（' + m.extraCount + ' 筆）' : '')
            + '</div>' + warn;
    }
    html += '</div>';
    html += '<div style="font-family:\'Cormorant Garamond\',serif;font-size:19px;color:' + (empty ? '#c9c2b8' : 'var(--ink)') + ';min-width:84px;text-align:right;white-space:nowrap;">' + (empty ? '—' : nt(shown)) + '</div>';
    html += '</div>';
  }
  html += '</div>';
  listEl.innerHTML = html;

  if (totalsEl) {
    var tile = function (label, val, color) {
      return '<div class="rounded-lg px-3 py-2 text-center" style="background:#f7f5f1;">'
        + '<div class="text-[10px] text-stone-400 tracking-[0.12em] mb-1">' + label + '</div>'
        + '<div class="garamond font-light" style="font-size:15px;white-space:nowrap;color:' + (color || '#5b5247') + ';">' + nt(val) + '</div></div>';
    };
    totalsEl.innerHTML = tile(_hkyYear + ' 全年', grand) + tile('已結算', settled, '#2a4258') + tile('未結算', pending, '#8a6a2a');
  }
  if (hintEl) hintEl.textContent = mismatches ? (mismatches + ' 個月月結後被改過，財報與房務頁對不上') : '';
}

function hkPrevMonth() {
  hkMonth--;
  if (hkMonth < 0) { hkMonth = 11; hkYear--; }
  document.getElementById('hkMonthMain').textContent = MONTHS_HK[hkMonth];
  document.getElementById('hkMonthYear').textContent = String(hkYear);
  hkLoadAndRender();
}

function hkNextMonth() {
  hkMonth++;
  if (hkMonth > 11) { hkMonth = 0; hkYear++; }
  document.getElementById('hkMonthMain').textContent = MONTHS_HK[hkMonth];
  document.getElementById('hkMonthYear').textContent = String(hkYear);
  hkLoadAndRender();
}

function hkLoadAndRender() {
  var mk = hkMonthStr();
  var grid = document.getElementById('hkCalGrid');
  if (!grid) return;
  if (hkCache[mk]) { hkRenderCal(hkCache[mk]); return; }
  grid.innerHTML = '<div style="grid-column:span 7;text-align:center;padding:32px;color:#8a7a6a;font-size:12px;letter-spacing:0.15em;">載入中…</div>';
  _nfyFetch('GET', '/api/orders?month=' + mk + '&status=')
    .then(function(data) {
      var orders = (data.orders || []).filter(function(o) {
        return o.status === '已付訂' || o.status === '完成';
      });
      hkCache[mk] = orders;
      // 同步進 allOrders，讓 popover (showBookingDayInfo) 能找到 HK 月份的訂單
      orders.forEach(function(o) {
        var idx = allOrders.findIndex(function(a) {
          return String(a.orderID) === String(o.orderID);
        });
        if (idx >= 0) allOrders[idx] = o;
        else allOrders.push(o);
      });
      hkRenderCal(orders);
      // 今日摘要只在當月更新
      var now = new Date();
      if (hkYear === now.getFullYear() && hkMonth === now.getMonth()) {
        hkRenderToday(orders);
      }
    })
    .catch(function() {
      grid.innerHTML = '<div style="grid-column:span 7;text-align:center;padding:32px;color:#b8795a;font-size:12px;">載入失敗</div>';
    });
}

function hkRenderToday(orders) {
  var td = new Date().toISOString().slice(0, 10);
  var titleEl = document.getElementById('hkTodayTitle');
  var contentEl = document.getElementById('hkTodayContent');
  if (!titleEl || !contentEl) return;
  titleEl.textContent = '今日 ' + td;
  var relevant = orders.filter(function(o) { return o.checkOut === td || o.checkIn === td; });
  if (!relevant.length) {
    contentEl.innerHTML = '<span style="color:#8a7a6a;">今日無入退房</span>';
    return;
  }
  var html = '';
  relevant.forEach(function(o) {
    html += '<div style="margin-bottom:10px;padding-bottom:10px;border-bottom:1px solid rgba(181,171,160,0.2);">';
    html += '<span style="font-weight:500;color:#1a1210;">' + (o.name || '—') + '</span>';
    if (o.checkOut === td) html += ' <span style="font-size:10px;padding:1px 7px;border-radius:99px;background:rgba(184,121,90,0.15);color:#b8795a;">退房</span>';
    if (o.checkIn  === td) html += ' <span style="font-size:10px;padding:1px 7px;border-radius:99px;background:rgba(90,150,184,0.12);color:#3a7a9a;">入住</span>';
    html += '<div style="font-size:12px;color:#8a7a6a;margin-top:3px;">';
    html += '入住 ' + o.checkIn + '　退房 ' + o.checkOut;
    if (o.phone) html += '　' + o.phone;
    if (o.housekeepingNote) html += '<br><span style="color:#5b5247;">📝 ' + o.housekeepingNote + '</span>';
    html += '</div></div>';
  });
  contentEl.innerHTML = html;
}

function hkRenderCal(orders) {
  var y = hkYear, m = hkMonth;
  var firstDay = new Date(y, m, 1).getDay();
  var daysInMonth = new Date(y, m + 1, 0).getDate();
  var todayD = new Date().toISOString().slice(0, 10);
  var mk = hkMonthStr();

  // day → { checkoutRooms, checkinRooms, notes }
  // 房務只關心當天「幾間退、幾間入」，名字不顯示（節省格子空間）
  var dayMap = {};
  function ensure(ds) {
    if (!dayMap[ds]) dayMap[ds] = { checkoutRooms:0, checkinRooms:0, notes:[] };
    return dayMap[ds];
  }
  orders.forEach(function(o) {
    var rooms = Number(o.rooms) || 1;
    var note = o.housekeepingNote || '';
    if (o.checkOut && o.checkOut.startsWith(mk)) {
      var d = ensure(o.checkOut);
      d.checkoutRooms += rooms;
      if (note) d.notes.push(note);
    }
    if (o.checkIn && o.checkIn.startsWith(mk)) {
      ensure(o.checkIn).checkinRooms += rooms;
    }
  });

  var html = '';
  for (var i = 0; i < firstDay; i++) html += '<div style="border-radius:4px;"></div>';
  for (var d = 1; d <= daysInMonth; d++) {
    var ds = y + '-' + String(m+1).padStart(2,'0') + '-' + String(d).padStart(2,'0');
    var dow = new Date(y, m, d).getDay();
    var isWe = dow === 0 || dow === 6;
    var isPast = ds < todayD;
    var dayData = dayMap[ds];
    var hasOut = dayData && dayData.checkoutRooms > 0;
    var hasIn  = dayData && dayData.checkinRooms > 0;

    // 房務莫蘭迪色票（同 restoretheblank）：灰藍退房 / 暖灰入住 / 暖紅退+入
    var bg = 'transparent';
    var border = '1px solid transparent';
    if (hasOut && hasIn) { bg = 'rgba(230,124,115,0.60)'; border = '1px solid rgba(230,124,115,0.85)'; }
    else if (hasOut)     { bg = 'rgba(164,181,197,0.70)'; border = '1px solid rgba(164,181,197,0.90)'; }
    else if (hasIn)      { bg = 'rgba(219,217,210,0.90)'; border = '1px solid rgba(160,155,145,0.55)'; }

    var dayColor = isWe ? '#b8795a' : '#1a1210';
    if (hasOut && hasIn) dayColor = '#2a0a08';

    // 可點擊 → 沿用訂單日曆的 popover；移除 min-height 讓 aspect-ratio 真正生效
    html += '<div class="hk-cal-day" data-action="showBookingDayInfo" data-date="' + ds + '" style="border-radius:6px;padding:4px 2px;background:' + bg + ';border:' + border + ';position:relative;overflow:hidden;cursor:pointer;transition:background 0.15s;">';
    html += '<span style="font-family:\'Cormorant Garamond\',serif;font-size:17px;font-weight:300;color:' + dayColor + ';display:block;margin-bottom:1px;line-height:1.1;">' + d + '</span>';
    if (dayData) {
      var evColor = (hasOut && hasIn) ? '#2a0a08' : '#3a3028';
      // 房務只看「幾間」— 退/入同天 → 「退 X / 入 Y」；單一狀態 → 「X 間」
      var countText = '';
      if (hasOut && hasIn) {
        countText = '退 ' + dayData.checkoutRooms + ' / 入 ' + dayData.checkinRooms;
      } else if (hasOut) {
        countText = dayData.checkoutRooms + ' 間';
      } else if (hasIn) {
        countText = dayData.checkinRooms + ' 間';
      }
      if (countText) {
        html += '<div style="font-size:11px;font-weight:500;color:' + evColor + ';line-height:1.3;letter-spacing:0.03em;margin-top:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;">' + countText + '</div>';
      }
      if (dayData.notes.length) {
        html += '<div style="font-size:9px;color:#8a7a6a;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">★ ' + dayData.notes.join(' / ') + '</div>';
      }
    }
    html += '</div>';
  }
  var grid = document.getElementById('hkCalGrid');
  if (grid) grid.innerHTML = html;
}

// ── 總覽 Dashboard ────────────────────────────────────
var _ovPendingOrders = [];
function _renderOvBalanceBreakdown() {
  var box = document.getElementById('ovBalanceBreakdown'); if (!box) return;
  var ntk = function (n) { return 'NT$ ' + (Number(n) || 0).toLocaleString(); };
  if (!_ovPendingOrders.length) { box.innerHTML = '<p class="text-sm text-stone-400">本月沒有未收尾款的訂單。</p>'; return; }
  box.innerHTML = '<div class="text-[10px] tracking-[0.2em] uppercase mb-2" style="color:#a98b5a;">本月尾款明細（本月入住、尚有尾款）</div>' +
    _ovPendingOrders.map(function (o) {
      return '<div class="flex items-center justify-between text-sm py-1">' +
        '<a href="#" data-action="viewOrder" data-order-id="' + escapeHtml(o.orderID) + '" style="color:#b06a3a;text-decoration:underline;">' + escapeHtml(o.name || o.orderID) + '</a>' +
        '<span class="text-stone-500">' + (o.checkIn || '') + ' · ' + (o.status || '') + ' · ' + ntk(o.remainingBalance) + '</span></div>';
    }).join('');
  box.querySelectorAll('a[data-action="viewOrder"]').forEach(function (a) {
    a.addEventListener('click', function (e) { e.preventDefault(); viewOrder(a.getAttribute('data-order-id')); });
  });
}
function _toggleOvBalance() {
  var box = document.getElementById('ovBalanceBreakdown'); if (!box) return;
  if (box.classList.contains('hidden')) { _renderOvBalanceBreakdown(); box.classList.remove('hidden'); }
  else box.classList.add('hidden');
}

function renderOverviewDashboard() {
  var todayStr = new Date().toISOString().split('T')[0];
  var plusStr = new Date(Date.now() + 14 * 86400000).toISOString().split('T')[0];
  var now = new Date();
  var monthStr = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');

  // 更新日期標籤
  var dateLabel = document.getElementById('overviewDateLabel');
  if (dateLabel) {
    var days = ['日','一','二','三','四','五','六'];
    dateLabel.innerHTML =
      now.getFullYear() + ' / ' +
      String(now.getMonth() + 1).padStart(2, '0') + ' / ' +
      String(now.getDate()).padStart(2, '0') +
      '<span class="date-weekday"> 星期' + days[now.getDay()] + '</span>';
  }

  var active = allOrders.filter(function (o) { return o.status !== '取消'; });

  // 本月訂單
  var monthOrders = active.filter(function (o) { return (o.checkIn || '').startsWith(monthStr); });
  var el = document.getElementById('ovMonthOrders');
  if (el) el.textContent = monthOrders.length + ' 組';

  // 7 天內入住
  var upcoming7 = active.filter(function (o) {
    return (o.checkIn || '') >= todayStr && (o.checkIn || '') <= new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0];
  });
  el = document.getElementById('ovUpcomingCount');
  if (el) el.textContent = upcoming7.length + ' 組';

  // 本月尾款（本月入住、未取消、尾款>0）— 存起來供點開明細
  _ovPendingOrders = active.filter(function (o) {
    return (o.checkIn || '').startsWith(monthStr) && (parseInt(o.remainingBalance) || 0) > 0;
  });
  var pendingBal = _ovPendingOrders.reduce(function (sum, o) {
    return sum + (parseInt(o.remainingBalance) || 0);
  }, 0);
  el = document.getElementById('ovPendingBalance');
  if (el) el.textContent = 'NT$ ' + pendingBal.toLocaleString();
  var _ovbd = document.getElementById('ovBalanceBreakdown');
  if (_ovbd && !_ovbd.classList.contains('hidden')) _renderOvBalanceBreakdown();

  // 洽談中
  var negotiating = active.filter(function (o) { return o.status === '洽談中'; });
  el = document.getElementById('ovNegotiating');
  if (el) el.textContent = negotiating.length + ' 組';

  // 即將入住 14 天
  var upcomingList = active.filter(function (o) {
    return (o.checkIn || '') >= todayStr && (o.checkIn || '') <= plusStr;
  }).sort(function (a, b) { return (a.checkIn || '') < (b.checkIn || '') ? -1 : 1; });

  var wrap = document.getElementById('overviewUpcoming');
  if (!wrap) return;
  if (!upcomingList.length) {
    wrap.innerHTML = '<p class="text-sm text-stone-400 py-4">未來 14 天尚無訂單。</p>';
    return;
  }
  var statusColor = { '洽談中': 'dot-pending', '已付訂': 'dot-confirmed', '完成': 'dot-done', '取消': 'dot-cancel' };
  wrap.innerHTML = upcomingList.map(function (o) {
    var ci = o.checkIn || '';
    var d = ci.slice(8, 10);
    var m = ci.slice(5, 7);
    var dot = statusColor[o.status] || 'dot-pending';
    var rooms = o.rooms ? o.rooms + '間' : '';
    var balance = parseInt(o.remainingBalance) || 0;
    var balText = o.status === '完成' ? '已結清' : (balance > 0 ? '尾款 NT$ ' + balance.toLocaleString() : '已結清');
    return '<div class="overview-upcoming-item" data-action="viewOrder" data-order-id="' + escapeHtml(o.orderID || '') + '">' +
      '<div><div class="overview-upcoming-date">' + d + '</div><div class="overview-upcoming-date-sub">' + m + ' 月</div></div>' +
      '<div class="overview-status-dot ' + dot + '"></div>' +
      '<div class="overview-upcoming-name">' + (o.name || '—') +
        '<div class="overview-upcoming-detail">' + ci + ' → ' + (o.checkOut || '') + (rooms ? '  ' + rooms : '') + '</div>' +
      '</div>' +
      '<div class="overview-upcoming-detail" style="text-align:right">' + (o.status || '') + '<br>' + balText + '</div>' +
    '</div>';
  }).join('');
}

// ── 財務：支出明細房務費用行 ──────────────────────────
var _hkDetailOpen = false;
var _hkDetailMonthKey = '';

function loadHkFinanceLine(monthKey) {
  var costEl   = document.getElementById('statHkCost');
  var noteEl   = document.getElementById('statHkNote');
  var detailEl = document.getElementById('hkCostDetail');
  _hkDetailMonthKey = monthKey;
  // 月份改變時收合明細
  if (detailEl) detailEl.style.display = 'none';
  _hkDetailOpen = false;
  var chevron = document.getElementById('hkCostChevron');
  if (chevron) chevron.style.transform = '';

  if (!costEl) return;
  if (!monthKey) {
    costEl.textContent = '—';
    if (noteEl) noteEl.textContent = '';
    return;
  }

  // 全年模式：使用 /api/hk/summary 抓所有月份再依年份加總
  if (/^\d{4}$/.test(monthKey)) {
    _nfyFetch('GET', '/api/hk/summary')
      .then(function(d) {
        if (!d || !d.success) return;
        var months = (d.months || []).filter(function(m) { return m.monthKey.startsWith(monthKey + '-'); });
        var total = months.reduce(function(s, m) { return s + (m.total || 0); }, 0);
        var settledMonths = months.filter(function(m){ return m.isSettled; }).length;
        var unsettledMonths = months.length - settledMonths;
        costEl.textContent = 'NT$ ' + total.toLocaleString();
        if (noteEl) {
          if (!months.length) noteEl.textContent = '';
          else if (unsettledMonths === 0) noteEl.textContent = '全年已結算';
          else if (settledMonths === 0) noteEl.textContent = '待結算 ' + unsettledMonths + ' 月';
          else noteEl.textContent = '待結算 ' + unsettledMonths + ' 月';
        }
      })
      .catch(function() {});
    return;
  }

  // 月份模式：使用既有 dash-card endpoint
  _nfyFetch('GET', '/api/hk/dash-card?month=' + monthKey)
    .then(function(d) {
      if (!d || !d.success) return;
      if (d.isSettled) {
        costEl.textContent = 'NT$ ' + (d.actualTotal || 0).toLocaleString();
        if (noteEl) noteEl.textContent = '已結算';
      } else if (d.totalOrders === 0) {
        // 該月沒退房訂單 → 不該有房務費用
        costEl.textContent = 'NT$ 0';
        if (noteEl) noteEl.textContent = '';
      } else if (d.filledCount === d.totalOrders) {
        // 全填完 但還沒月結
        costEl.textContent = 'NT$ ' + (d.actualTotal || 0).toLocaleString();
        if (noteEl) noteEl.textContent = '可結算';
      } else if (d.filledCount > 0) {
        // 部分填
        costEl.textContent = 'NT$ ' + (d.actualTotal || 0).toLocaleString();
        if (noteEl) noteEl.textContent = '待填 ' + (d.totalOrders - d.filledCount) + ' 筆';
      } else {
        // 完全沒填（不再顯示「預估」混淆）
        costEl.textContent = '—';
        if (noteEl) noteEl.textContent = '待填 ' + d.totalOrders + ' 筆';
      }
    })
    .catch(function() {});
}

// ── 財務：代辦行程費用（旅行社月結帳單）── 對應「房務費用」展開模式 ──
var _addonDetailOpen = false;
var _addonDetailMonthKey = '';
var _addonRowsCache = [];   // 暫存目前顯示的訂單列，inline save 用

function loadAddonFinanceLine(monthKey) {
  var costEl   = document.getElementById('statAddonCost');
  var noteEl   = document.getElementById('statAddonCostNote');
  var detailEl = document.getElementById('addonCostDetail');
  _addonDetailMonthKey = monthKey;
  // 月份變 → 收合明細
  if (detailEl) detailEl.style.display = 'none';
  _addonDetailOpen = false;
  var chev = document.getElementById('addonCostChevron');
  if (chev) chev.style.transform = '';

  if (!costEl) return;
  if (!monthKey) {
    costEl.textContent = '—';
    if (noteEl) noteEl.textContent = '';
    return;
  }
  _nfyFetch('GET', '/api/admin/addon-report?month=' + monthKey)
    .then(function(d) {
      if (!d || !d.success) return;
      var s = d.summary || {};
      costEl.textContent = 'NT$ ' + (s.totalCost || 0).toLocaleString();
      if (noteEl) {
        if (!s.totalCount) {
          noteEl.textContent = '';
        } else if (s.filledCount === s.totalCount) {
          noteEl.textContent = '';
        } else if (s.filledCount === 0) {
          noteEl.textContent = '待填 ' + s.totalCount + ' 筆';
        } else {
          noteEl.textContent = '待填 ' + (s.totalCount - s.filledCount) + ' 筆';
        }
      }
    })
    .catch(function(){});
}

// 代辦行程費用 row → 點開 modal
function openAddonCostModal(monthOverride) {
  var modal = document.getElementById('addonCostModal');
  if (!modal) return;
  var monthInput = document.getElementById('addonModalMonth');
  var initMonth;
  if (monthOverride && /^\d{4}-\d{2}$/.test(monthOverride)) {
    initMonth = monthOverride;
  } else if (_addonDetailMonthKey && /^\d{4}-\d{2}$/.test(_addonDetailMonthKey)) {
    initMonth = _addonDetailMonthKey;
  } else {
    var now = new Date();
    initMonth = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
  }
  if (monthInput) monthInput.value = initMonth;
  modal.classList.add('active');
  loadAddonCostModalContent(initMonth);
}
function closeAddonCostModal() {
  var m = document.getElementById('addonCostModal');
  if (m) m.classList.remove('active');
  _refreshDetailedReportIfDirty();
}

function loadAddonCostModalContent(month) {
  var contentEl = document.getElementById('addonModalContent');
  if (!contentEl) return;
  if (!month || !/^\d{4}-\d{2}$/.test(month)) {
    contentEl.innerHTML = '<div class="text-stone-400 text-xs text-center py-6 tracking-widest">請選擇月份</div>';
    return;
  }
  contentEl.innerHTML = '<div class="text-stone-400 text-xs text-center py-6 tracking-widest">載入中…</div>';
  _addonDetailMonthKey = month;  // 同步 modal 月份 → save 時用得到
  _nfyFetch('GET', '/api/admin/addon-report?month=' + month)
    .then(function(d) {
      if (!d || !d.success) {
        contentEl.innerHTML = '<div class="text-red-400 text-xs text-center py-6">載入失敗：' + (d && d.error || '') + '</div>';
        return;
      }
      renderAddonDetail(d, contentEl);
    })
    .catch(function(err) {
      contentEl.innerHTML = '<div class="text-red-400 text-xs text-center py-6">連線失敗：' + (err && err.message || err) + '</div>';
    });
}

function renderAddonDetail(data, contentEl) {
  var orders = data.orders || [];
  var s      = data.summary || {};
  _addonRowsCache = orders.slice();

  var nt = function(n) { return 'NT$ ' + (n||0).toLocaleString(); };
  var html = '';

  // 摘要
  html += '<div class="grid grid-cols-3 gap-3 mb-4">';
  html += '<div class="bg-stone-50/60 rounded-lg p-3 text-center">';
  html += '<div class="text-[10px] text-stone-400 tracking-[0.2em] uppercase mb-1">代收總額</div>';
  html += '<div class="garamond text-base font-light text-stone-700">' + nt(s.totalAmount) + '</div>';
  html += '</div>';
  html += '<div class="bg-stone-50/60 rounded-lg p-3 text-center">';
  html += '<div class="text-[10px] text-stone-400 tracking-[0.2em] uppercase mb-1">已填成本</div>';
  html += '<div class="garamond text-base font-light text-stone-700">' + nt(s.totalCost) + '</div>';
  html += '</div>';
  html += '<div class="bg-stone-50/60 rounded-lg p-3 text-center">';
  html += '<div class="text-[10px] text-stone-400 tracking-[0.2em] uppercase mb-1">佣金</div>';
  html += '<div class="garamond text-base font-light" style="color:var(--highlight)">' + nt(s.commission) + '</div>';
  html += '</div>';
  html += '</div>';

  if (!orders.length) {
    html += '<div class="text-stone-400 text-xs text-center py-4 tracking-widest">本月無代辦行程訂單</div>';
    contentEl.innerHTML = html;
    return;
  }

  html += '<div class="text-[10px] text-stone-400 tracking-[0.3em] uppercase mb-3">逐筆輸入旅行社成本</div>';
  html += '<div class="space-y-2">';
  orders.forEach(function(o) {
    var hasCost  = o.addonCost != null;
    var datePart = (o.checkIn || '').slice(5).replace('-', '/');
    var rowBg    = hasCost ? '' : 'background:rgba(165,90,79,0.05);border:1px solid rgba(165,90,79,0.15);';
    html += '<div style="display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:10px;' + rowBg + '">';
    // 圓點
    html += '<div style="width:6px;height:6px;border-radius:50%;flex-shrink:0;background:' + (hasCost ? '#80b880' : 'var(--highlight,#a55a4f)') + '"></div>';
    // 日期
    html += '<div style="min-width:42px;font-family:\'Cormorant Garamond\',serif;font-size:15px;color:#8a7a6a;">' + datePart + '</div>';
    // 姓名
    html += '<div style="flex:1;font-size:12px;color:#1a1210;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(o.name || '—') + '</div>';
    // 代收金額
    html += '<div style="min-width:68px;text-align:right;font-size:10px;color:#b0a090;letter-spacing:0.05em;">代收 ' + (o.addonAmount||0).toLocaleString() + '</div>';
    // 成本輸入框
    html += '<div style="display:flex;align-items:center;gap:4px;">';
    html += '<span style="font-size:11px;color:#8a7a6a;">成本</span>';
    html += '<input type="number" min="0" inputmode="numeric" ' +
              'data-addon-input-id="' + escapeHtml(o.orderID) + '" ' +
              'placeholder="—" ' +
              'value="' + (hasCost ? o.addonCost : '') + '" ' +
              'style="width:80px;padding:4px 8px;border:1px solid rgba(181,171,160,0.4);border-radius:6px;font-family:\'Cormorant Garamond\',serif;font-size:14px;text-align:right;background:#fff;">';
    html += '<span data-addon-save-status="' + escapeHtml(o.orderID) + '" style="font-size:12px;min-width:14px;"></span>';
    html += '</div>';
    html += '</div>';
  });
  html += '</div>';

  // 已付旅行社（月結）— 對應首頁「待結清款項」追蹤
  var mk = data.month || _addonDetailMonthKey;
  if (mk) {
    html += '<div style="margin-top:18px;padding-top:16px;border-top:1px solid rgba(181,171,160,0.25);text-align:center;">';
    if (data.isSettled) {
      html += '<span style="font-size:11px;color:#2a4258;background:rgba(164,181,197,0.22);padding:4px 12px;border-radius:20px;letter-spacing:0.1em;">已付旅行社</span>';
      html += '<button data-addon-unsettle="' + escapeHtml(mk) + '" style="all:unset;cursor:pointer;margin-left:10px;font-size:11px;color:#a08b78;text-decoration:underline;">解除</button>';
    } else {
      html += '<button data-addon-settle="' + escapeHtml(mk) + '" style="all:unset;cursor:pointer;padding:8px 22px;background:#8a7868;border-radius:20px;font-size:11px;letter-spacing:0.12em;color:#f8f5ef;">標記已付旅行社</button>';
    }
    html += '</div>';
  }

  contentEl.innerHTML = html;

  var setBtn = contentEl.querySelector('[data-addon-settle]');
  if (setBtn) setBtn.addEventListener('click', function() { _addonSettleMonth(setBtn.getAttribute('data-addon-settle'), true); });
  var unsetBtn = contentEl.querySelector('[data-addon-unsettle]');
  if (unsetBtn) unsetBtn.addEventListener('click', function() { _addonSettleMonth(unsetBtn.getAttribute('data-addon-unsettle'), false); });
}

// 標記/解除「已付旅行社」
function _addonSettleMonth(month, settle) {
  if (!month) return;
  if (settle && !confirm('確認標記「' + month + '」行程費用已付給旅行社？')) return;
  if (!settle && !confirm('解除「' + month + '」的已付旅行社標記？')) return;
  _nfyFetch('POST', settle ? '/api/admin/addon-settle' : '/api/admin/addon-unsettle', { month: month })
    .then(function(d) {
      if (!d || !d.success) { showToast('失敗：' + (d && d.error || '未知錯誤')); return; }
      loadAddonCostModalContent(month);   // 重載 modal 更新鈕狀態
      loadFinanceStats();                 // 重算首頁待結清
    })
    .catch(function(e) { showToast('連線失敗：' + (e && e.message || e)); });
}

// inline 儲存：blur 時 PUT /api/orders/:id/costs（保留其他成本欄位）
function _addonSaveOne(orderId, newCostStr) {
  var statusEl = document.querySelector('[data-addon-save-status="' + orderId + '"]');
  var row = _addonRowsCache.find(function(o){ return o.orderID === orderId; });
  if (!row) return;
  var newCost = newCostStr === '' ? 0 : Number(newCostStr);
  if (!Number.isFinite(newCost) || newCost < 0) {
    if (statusEl) { statusEl.textContent = '✕'; statusEl.style.color = '#a55a4f'; }
    return;
  }
  if (statusEl) { statusEl.textContent = '…'; statusEl.style.color = '#8a7a6a'; }
  // upsertOrderCost 是「先刪後寫」，要把其他欄位帶回來不洗掉
  var body = {
    name:                row.name,
    checkIn:             row.checkIn,
    addonCost:           newCost,
    rebateAmount:        row.rebateAmount || 0,
    complimentaryAmount: row.complimentaryAmount || 0,
    otherCost:           row.otherCost || 0,
    note:                row.note || '',
  };
  _nfyFetch('PUT', '/api/orders/' + encodeURIComponent(orderId) + '/costs', body)
    .then(function(d) {
      if (!d || !d.success) {
        if (statusEl) { statusEl.textContent = '✕'; statusEl.style.color = '#a55a4f'; }
        return;
      }
      // 更新 cache
      row.addonCost = newCost;
      if (statusEl) { statusEl.textContent = '✓'; statusEl.style.color = 'var(--accent)'; }
      // 重整摘要列
      loadAddonFinanceLine(_addonDetailMonthKey);
      // 重整整張財務 stats
      if (typeof loadFinanceStats === 'function') loadFinanceStats();
    })
    .catch(function() {
      if (statusEl) { statusEl.textContent = '✕'; statusEl.style.color = '#a55a4f'; }
    });
}

// 房務費用 row → 點開 modal（取代下拉式 inline expand）
function openHkCostModal(monthOverride) {
  var modal = document.getElementById('hkCostModal');
  if (!modal) return;
  var monthInput = document.getElementById('hkModalMonth');
  // 預設月份：完整帳目傳入 > finance 已選月份 > 本月
  var initMonth;
  if (monthOverride && /^\d{4}-\d{2}$/.test(monthOverride)) {
    initMonth = monthOverride;
  } else if (_hkDetailMonthKey && /^\d{4}-\d{2}$/.test(_hkDetailMonthKey)) {
    initMonth = _hkDetailMonthKey;
  } else {
    var now = new Date();
    initMonth = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
  }
  if (monthInput) monthInput.value = initMonth;
  modal.classList.add('active');
  loadHkCostModalContent(initMonth);
}
function closeHkCostModal() {
  var m = document.getElementById('hkCostModal');
  if (m) m.classList.remove('active');
  _refreshDetailedReportIfDirty();
}

function loadHkCostModalContent(month) {
  var contentEl = document.getElementById('hkModalContent');
  var actionsEl = document.getElementById('hkModalActions');
  if (!contentEl) return;
  if (!month || !/^\d{4}-\d{2}$/.test(month)) {
    contentEl.innerHTML = '<div class="text-stone-400 text-xs text-center py-6 tracking-widest">請選擇月份</div>';
    if (actionsEl) actionsEl.innerHTML = '';
    return;
  }
  contentEl.innerHTML = '<div class="text-stone-400 text-xs text-center py-6 tracking-widest">載入中…</div>';
  if (actionsEl) actionsEl.innerHTML = '';
  _nfyFetch('GET', '/api/hk/report?month=' + month)
    .then(function(data) {
      if (!data || !data.success) {
        contentEl.innerHTML = '<div class="text-red-400 text-xs text-center py-6">載入失敗：' + (data && data.error || '') + '</div>';
        return;
      }
      // hideSettleAction：月結鈕改由下方 hkModalActions 統一處理，避免一個 modal 兩顆月結鈕
      renderHkReport(data, month, contentEl, { innerHTML: '' }, { hideSettleAction: true });

      // 結算 / 解除結算 按鈕
      var actionsHtml = '';
      if (data.isSettled) {
        actionsHtml += '<button id="hkUnsettleBtn" data-month="' + month + '" class="btn-outline flex-1" style="border-color:#a55a4f;color:#a55a4f;">解除結算</button>';
        actionsHtml += '<span class="flex-1 text-xs text-stone-500 self-center">已於 ' + (data.settledAt || '').slice(0,10) + ' 結算</span>';
      } else {
        var s = data.summary || {};
        var canSettle = s.totalOrders > 0 && s.filledCount === s.totalOrders;
        actionsHtml += '<button id="hkSettleBtn2" data-month="' + month + '" class="btn-primary flex-1"' + (canSettle ? '' : ' disabled style="opacity:0.5;cursor:not-allowed;"') + '>結算此月</button>';
        if (!canSettle) {
          actionsHtml += '<span class="flex-1 text-xs text-stone-500 self-center">尚有 ' + (s.totalOrders - s.filledCount) + ' 筆未填完</span>';
        }
      }
      if (actionsEl) actionsEl.innerHTML = actionsHtml;
    })
    .catch(function(err) {
      contentEl.innerHTML = '<div class="text-red-400 text-xs text-center py-6">連線失敗：' + (err && err.message || err) + '</div>';
    });
}

// ── 資料工具：匯出 CSV ────────────────────────────────
function exportOrdersCsv() {
  if (!allOrders.length) { showToast('請先載入訂單再匯出'); return; }
  var fields = ['orderID','name','phone','email','checkIn','checkOut','rooms','extraBeds',
                'originalTotal','totalPrice','paidDeposit','remainingBalance','discountCode',
                'discountAmount','addonAmount','hasCarRental','status','sourceType','agencyName',
                'notes','internalNotes','housekeepingNote','timestamp'];
  var header = fields.join(',');
  var rows = allOrders.map(function (o) {
    return fields.map(function (f) {
      var v = o[f] == null ? '' : String(o[f]);
      return '"' + v.replace(/"/g, '""') + '"';
    }).join(',');
  });
  var csv = '﻿' + header + '\n' + rows.join('\n'); // BOM for Excel
  var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = 'dropinn-orders-' + new Date().toISOString().slice(0, 10) + '.csv';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ── 資料工具：手動標記完成 ────────────────────────────
function manualMarkCompleted() {
  var resultEl = document.getElementById('toolsResult');
  if (resultEl) { resultEl.classList.remove('hidden'); resultEl.textContent = '處理中…'; }
  _nfyFetch('POST', '/api/admin/orders/mark-completed')
    .then(function (res) {
      var msg = (res && res.success)
        ? '✅ 已標記 ' + (res.updated || 0) + ' 筆訂單為「完成」'
        : '❌ 標記失敗：' + ((res && res.error) || '未知錯誤');
      if (resultEl) resultEl.textContent = msg;
      if (res && res.success && (res.updated || 0) > 0) loadOrders(null);
    })
    .catch(function (e) {
      if (resultEl) resultEl.textContent = '連線失敗：' + ((e && e.message) || '');
    });
}

// ── 資料工具：手動備份下載 ────────────────────────────
function downloadBackup() {
  var resultEl = document.getElementById('toolsResult');
  if (resultEl) { resultEl.classList.remove('hidden'); resultEl.textContent = '備份中，請稍候…'; }

  var token = localStorage.getItem('nfy_token') || '';
  fetch('/api/admin/backup', {
    headers: { 'Authorization': 'Bearer ' + token },
  })
    .then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.blob();
    })
    .then(function (blob) {
      var date = new Date().toISOString().slice(0, 10);
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'dropinn-backup-' + date + '.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      if (resultEl) resultEl.textContent = '✅ 備份已下載';
    })
    .catch(function (e) {
      if (resultEl) resultEl.textContent = '❌ 備份失敗：' + ((e && e.message) || '');
    });
}

// stub 保留（保證舊呼叫不會 crash）
// ── 折扣碼管理 ──────────────────────────────────────
function loadCouponList() {
  var wrap = document.getElementById('couponListWrap');
  if (wrap) wrap.innerHTML = '<p class="text-sm text-stone-400">載入中…</p>';
  _nfyFetch('GET', '/api/admin/coupons')
    .then(function (res) {
      if (!res || !res.success) {
        if (wrap) wrap.innerHTML = '<p class="text-sm text-red-500">載入失敗</p>';
        return;
      }
      var list = res.coupons || [];
      if (!list.length) {
        if (wrap) wrap.innerHTML = '<p class="text-sm text-stone-400">尚無折扣碼。</p>';
        return;
      }
      var today = new Date().toISOString().split('T')[0];
      var html = '<div class="space-y-2">';
      list.forEach(function (c) {
        if (!c.code || String(c.code).startsWith('code：')) return; // 略過說明列
        var expired = c.validTo && String(c.validTo) < today;
        var pctVal = Number(c.value || 0);
        var typeLabel = c.type === 'percent'
          ? '折抵 ' + pctVal + '%（打 ' + (10 - pctVal / 10).toFixed(1).replace(/\.0$/, '') + ' 折）'
          : 'NT$ ' + Number(c.value || 0).toLocaleString() + ' 折抵';
        var limitLabel = Number(c.useLimit) === 0 ? '不限次數' : '上限 ' + c.useLimit + ' 次（已用 ' + (c.usedCount || 0) + '）';
        var dateLabel = '';
        if (c.validFrom || c.validTo) dateLabel = (c.validFrom || '—') + ' ～ ' + (c.validTo || '—');
        html += '<div class="bg-stone-50 rounded-xl p-3 flex items-start justify-between gap-3' + (expired ? ' opacity-50' : '') + '">' +
          '<div style="min-width:0">' +
          '<div class="flex items-center gap-2 mb-1">' +
          '<span class="font-mono text-sm font-medium text-stone-700">' + escapeHtml(String(c.code)) + '</span>' +
          (expired ? '<span class="text-[10px] text-red-400 tracking-wider">已過期</span>' : '') +
          '</div>' +
          '<div class="text-xs text-stone-500">' + typeLabel + '　' + limitLabel + '</div>' +
          (dateLabel ? '<div class="text-[10px] text-stone-400 mt-0.5">' + escapeHtml(dateLabel) + '</div>' : '') +
          (c.description ? '<div class="text-[10px] text-stone-400 mt-0.5">' + escapeHtml(String(c.description)) + '</div>' : '') +
          '</div>' +
          '<button data-action="editCoupon" data-params="' + JSON.stringify(c).replace(/</g, '\\u003c').replace(/"/g, '&quot;') + '" class="btn-outline !py-1 !px-2.5 !text-xs flex-shrink-0">編輯</button>' +
          '</div>';
      });
      html += '</div>';
      if (wrap) wrap.innerHTML = html;
    })
    .catch(function () {
      if (wrap) wrap.innerHTML = '<p class="text-sm text-red-500">連線失敗</p>';
    });
}

function editCoupon(c) {
  document.getElementById('couponCode').value = c.code || '';
  document.getElementById('couponType').value = c.type || 'fixed';
  document.getElementById('couponValue').value = c.value != null ? c.value : '';
  document.getElementById('couponUseLimit').value = c.useLimit != null ? c.useLimit : 0;
  document.getElementById('couponValidFrom').value = c.validFrom || '';
  document.getElementById('couponValidTo').value = c.validTo || '';
  document.getElementById('couponDescription').value = c.description || '';
  updateCouponValueHint();
  document.getElementById('couponCode').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function updateCouponValueHint() {
  var type = document.getElementById('couponType').value;
  var label = document.getElementById('couponValueLabel');
  var input = document.getElementById('couponValue');
  if (type === 'percent') {
    label.textContent = '折扣百分比（填折扣數，10 = 打9折，20 = 打8折）';
    input.placeholder = '例：10（代表折抵10%，客人付90%）';
    input.max = '100';
  } else {
    label.textContent = '折抵金額（元）';
    input.placeholder = '例：500';
    input.removeAttribute('max');
  }
}

function clearCouponForm() {
  ['couponCode','couponValue','couponValidFrom','couponValidTo','couponDescription'].forEach(function(id) {
    document.getElementById(id).value = '';
  });
  document.getElementById('couponType').value = 'fixed';
  document.getElementById('couponUseLimit').value = '0';
  updateCouponValueHint();
}

function saveCoupon() {
  var code = (document.getElementById('couponCode').value || '').trim().toUpperCase();
  var value = parseFloat(document.getElementById('couponValue').value);
  if (!code) { showToast('請輸入折扣碼代碼'); return; }
  if (isNaN(value) || value <= 0) { showToast('請輸入有效的折抵金額或百分比'); return; }
  var coupon = {
    code: code,
    type: document.getElementById('couponType').value,
    value: value,
    description: document.getElementById('couponDescription').value.trim(),
    useLimit: parseInt(document.getElementById('couponUseLimit').value, 10) || 0,
    validFrom: document.getElementById('couponValidFrom').value || '',
    validTo: document.getElementById('couponValidTo').value || '',
  };
  _nfyFetch('POST', '/api/admin/coupons', coupon)
    .then(function (res) {
      if (res && res.success) {
        clearCouponForm();
        loadCouponList();
      } else {
        showToast('儲存失敗：' + ((res && res.error) || '未知錯誤'));
      }
    })
    .catch(function (e) {
      showToast('連線失敗：' + ((e && e.message) || ''));
    });
}
// ────────────────────────────────────────────────────

function _setAgencyBadge(id, count) {
  var el = document.getElementById(id);
  if (!el) return;
  el.textContent = count > 0 ? count : '';
}

function loadAgencyPendingList() {
  var wrap = document.getElementById('agencyPendingListWrap');
  if (wrap) wrap.innerHTML = '<p class="text-sm text-stone-400 px-1 py-2">載入中…</p>';
  _nfyFetch('GET', '/api/admin/agency/pending')
    .then(function (data) {
      if (!data || !data.success) {
        if (wrap) wrap.innerHTML = '<p class="text-sm text-red-500 px-1 py-2">' + (data && data.message ? data.message : '載入失敗') + '</p>';
        _setAgencyBadge('agencyPendingBadge', 0);
        return;
      }
      var list = data.pending || [];
      _setAgencyBadge('agencyPendingBadge', list.length);
      if (!list.length) {
        if (wrap) wrap.innerHTML = '<p class="text-sm text-stone-400 px-1 py-2">目前沒有待審申請。</p>';
        return;
      }
      if (wrap)
        wrap.innerHTML = list
          .map(function (row) {
            var lid = row.loginId != null ? String(row.loginId) : '';
            var eid = 'agency-row-' + lid.replace(/[^a-z0-9]/gi, '_');
            return (
              '<div id="' + eid + '" class="ars-item">' +
              '<div style="min-width:0">' +
              '<span class="ars-item-name">' + escapeHtml(row.displayName || '') + '</span>' +
              '<span class="ars-item-id">' + escapeHtml(lid) + '</span>' +
              (row.createdAt ? '<div class="ars-item-time">' + escapeHtml(String(row.createdAt)) + '</div>' : '') +
              '</div>' +
              '<div class="flex gap-2 flex-shrink-0">' +
              '<button type="button" data-action="agencyApproveOne" data-lid=' + JSON.stringify(lid) + ' data-eid=' + JSON.stringify(eid) + ' class="btn-primary !py-1.5 !px-3 !text-sm">核准</button>' +
              '<button type="button" data-action="agencyRejectOne" data-lid=' + JSON.stringify(lid) + ' data-eid=' + JSON.stringify(eid) + ' class="btn-outline !py-1.5 !px-3 !text-sm" style="border-color:rgba(184,64,64,0.35);color:#b84040">拒絕</button>' +
              '<button type="button" data-action="agencyDeleteOne" data-lid=' + JSON.stringify(lid) + ' data-eid=' + JSON.stringify(eid) + ' class="btn-outline !py-1.5 !px-2.5 !text-sm" style="border-color:rgba(140,32,32,0.2);color:#9c6060;" title="刪除申請">✕</button>' +
              '</div></div>'
            );
          })
          .join('');
    })
    .catch(function () {
      if (wrap) wrap.innerHTML = '<p class="text-sm text-red-500 px-1 py-2">連線失敗</p>';
    });
}

function _removeAgencyRowEl(eid) {
  var row = eid && document.getElementById(eid);
  if (row && row.parentNode) row.parentNode.removeChild(row);
}

// 全域快取：已核准的同業清單（含 visiblePartners 資料）
var _approvedAgencyList = [];

function loadAgencyApprovedList() {
  var wrap = document.getElementById('agencyApprovedListWrap');
  if (!wrap) return;
  wrap.innerHTML = '<p class="text-sm text-stone-400 px-1 py-2">載入中…</p>';
  _nfyFetch('GET', '/api/admin/agency/all')
    .then(function (data) {
      if (!data || !data.success) {
        wrap.innerHTML = '<p class="text-sm text-red-500 px-1 py-2">' + ((data && data.message) || '載入失敗') + '</p>';
        _setAgencyBadge('agencyApprovedBadge', 0);
        return;
      }
      // all 回傳 all agencies；過濾出已核准的
      _approvedAgencyList = (data.agencies || []).filter(function (a) {
        return a && a.approvalStatus === 'approved' && String(a.agencyId || '') !== 'AGY_DROPINN';
      });
      _setAgencyBadge('agencyApprovedBadge', _approvedAgencyList.length);
      if (!_approvedAgencyList.length) {
        wrap.innerHTML = '<p class="text-sm text-stone-400 px-1 py-2">尚無已開通同業帳號。</p>';
        return;
      }
      wrap.innerHTML = _approvedAgencyList
        .map(function (row) {
          var lid = row.loginId != null ? String(row.loginId) : '';
          var eid = 'agency-approved-' + lid.replace(/[^a-z0-9]/gi, '_');
          var vpCount = 0;
          try { vpCount = JSON.parse(row.visiblePartners || '[]').length; } catch {}
          return (
            '<div id="' + eid + '" class="ars-item">' +
            '<div style="min-width:0"><span class="ars-item-name">' +
            escapeHtml(row.displayName || '') +
            '</span><span class="ars-item-id">' +
            escapeHtml(lid) +
            '</span><span style="font-size:10px;color:#8a7a6a;margin-left:8px;">可見夥伴 ' + vpCount + '</span></div>' +
            '<div style="display:flex;gap:6px;flex-shrink:0;">' +
            '<button type="button" data-action="openVpModal" data-lid=' + JSON.stringify(lid) + ' class="btn-outline !py-1.5 !px-3 !text-xs" style="font-size:10px;">可見夥伴</button>' +
            '<button type="button" data-action="agencyResetPassword" data-lid=' + JSON.stringify(lid) + ' class="btn-outline !py-1.5 !px-3 !text-xs" style="font-size:10px;">重設密碼</button>' +
            '<button type="button" data-action="agencyDeleteApprovedRow" data-lid=' + JSON.stringify(lid) + ' data-eid=' + JSON.stringify(eid) + ' class="btn-outline !py-1.5 !px-3 !text-sm flex-shrink-0" style="border-color:rgba(140,32,32,0.22);color:#9c6060;">刪除</button>' +
            '</div></div>'
          );
        })
        .join('');
    })
    .catch(function () {
      wrap.innerHTML = '<p class="text-sm text-red-500 px-1 py-2">連線失敗</p>';
    });
}

/* ── 可見夥伴 Modal ──────────────────────────────────────── */
var _vpTargetLoginId = '';

function openVpModal(loginId) {
  _vpTargetLoginId = loginId;
  var target = _approvedAgencyList.find(function(a) { return a.loginId === loginId; });
  if (!target) return;
  var currentVp = [];
  try { currentVp = JSON.parse(target.visiblePartners || '[]'); } catch {}

  // 其他同業（排除自己）
  var others = _approvedAgencyList.filter(function(a) { return a.loginId !== loginId; });

  var checkboxHtml = others.length
    ? others.map(function(a) {
        var checked = currentVp.indexOf(a.agencyId) !== -1 ? ' checked' : '';
        return '<label style="display:flex;align-items:center;gap:8px;padding:8px 0;border-bottom:1px solid rgba(181,171,160,0.15);cursor:pointer;">' +
          '<input type="checkbox" data-agency-id="' + escapeHtml(a.agencyId) + '" data-login-id="' + escapeHtml(a.loginId) + '"' + checked + ' style="width:14px;height:14px;">' +
          '<span style="font-size:13px;color:#1a1210;">' + escapeHtml(a.displayName) + '</span>' +
          '<span style="font-size:11px;color:#8a7a6a;margin-left:4px;">(' + escapeHtml(a.loginId) + ')</span>' +
          '</label>';
      }).join('')
    : '<p style="font-size:13px;color:#8a7a6a;padding:8px 0;">無其他已核准同業</p>';

  var modal = document.getElementById('vpModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'vpModal';
    modal.style.cssText = 'position:fixed;inset:0;background:rgba(249,248,246,0.95);backdrop-filter:blur(5px);z-index:2000;display:flex;align-items:center;justify-content:center;';
    document.body.appendChild(modal);
  }
  modal.innerHTML = '<div style="background:#f8f5ef;border:1px solid rgba(181,171,160,0.3);border-radius:16px;padding:32px 28px;width:90%;max-width:420px;max-height:80vh;display:flex;flex-direction:column;">' +
    '<div style="font-family:\'Cormorant Garamond\',serif;font-size:18px;font-weight:300;letter-spacing:0.15em;color:#1a1210;margin-bottom:6px;">設定可見夥伴</div>' +
    '<div style="font-size:12px;color:#8a7a6a;letter-spacing:0.05em;margin-bottom:20px;">' + escapeHtml(target.displayName) + '（' + escapeHtml(loginId) + '）可在 & tab 看到哪些同業的日曆</div>' +
    '<div id="vpCheckboxWrap" style="flex:1;overflow-y:auto;margin-bottom:20px;">' + checkboxHtml + '</div>' +
    '<div style="display:flex;gap:10px;justify-content:flex-end;">' +
    '<button id="vpCancelBtn" style="all:unset;box-sizing:border-box;padding:10px 20px;border:1px solid rgba(181,171,160,0.4);border-radius:10px;font-family:inherit;font-size:12px;letter-spacing:0.15em;color:#8a7a6a;cursor:pointer;">取消</button>' +
    '<button id="vpSaveBtn" style="all:unset;box-sizing:border-box;padding:10px 24px;background:#a89684;border-radius:10px;font-family:inherit;font-size:12px;letter-spacing:0.15em;color:#f8f5ef;cursor:pointer;">儲存</button>' +
    '</div></div>';
  modal.style.display = 'flex';
  // Wire up VP modal buttons via direct addEventListener (elements now exist in DOM)
  var cancelBtn = document.getElementById('vpCancelBtn');
  var saveBtn2  = document.getElementById('vpSaveBtn');
  if (cancelBtn) cancelBtn.addEventListener('click', closeVpModal);
  if (saveBtn2)  saveBtn2.addEventListener('click', saveVpModal);
}

function closeVpModal() {
  var modal = document.getElementById('vpModal');
  if (modal) modal.style.display = 'none';
}

function saveVpModal() {
  var modal = document.getElementById('vpModal');
  var saveBtn = document.getElementById('vpSaveBtn');
  if (!modal || !_vpTargetLoginId) return;
  var checkboxes = modal.querySelectorAll('input[type=checkbox]:checked');
  var selected = [];
  checkboxes.forEach(function(cb) { selected.push(cb.dataset.agencyId); });
  if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '儲存中…'; }
  _nfyFetch('PATCH', '/api/admin/agency/' + encodeURIComponent(_vpTargetLoginId) + '/visible-partners', { visiblePartners: selected })
    .then(function(data) {
      if (data && data.success) {
        // 更新本地快取
        var target = _approvedAgencyList.find(function(a) { return a.loginId === _vpTargetLoginId; });
        if (target) target.visiblePartners = JSON.stringify(selected);
        closeVpModal();
        loadAgencyApprovedList(); // 重新渲染
      } else {
        showToast('儲存失敗');
        if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = '儲存'; }
      }
    })
    .catch(function() {
      showToast('連線失敗');
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = '儲存'; }
    });
}

function agencyDeleteApprovedRow(loginId, eid) {
  agencyDeleteOne(loginId, eid, true);
}

function _agencyRowSetBusy(row, busy) {
  if (!row) return;
  var btns = row.querySelectorAll('button');
  btns.forEach(function (b) {
    b.disabled = busy;
    b.style.opacity = busy ? '0.4' : '1';
  });
}

function agencyApproveOne(loginId, eid) {
  loginId = String(loginId || '').trim();
  if (!loginId || !confirm('確定核准「' + loginId + '」？')) return;
  var row = eid && document.getElementById(eid);
  _agencyRowSetBusy(row, true);
  _nfyFetch('PATCH', '/api/admin/agency/' + encodeURIComponent(loginId) + '/approve')
    .then(function (data) {
      if (data && data.success) {
        _removeAgencyRowEl(eid);
        loadAgencyPendingList();
        loadAgencyApprovedList();
        _allAgencyData = null;
      } else {
        _agencyRowSetBusy(row, false);
        showToast('核准失敗：' + ((data && data.error) || '未知錯誤'));
      }
    })
    .catch(function (e) {
      _agencyRowSetBusy(row, false);
      showToast('連線失敗：' + ((e && e.message) || ''));
    });
}

function agencyRejectOne(loginId, eid) {
  loginId = String(loginId || '').trim();
  if (!loginId || !confirm('確定拒絕「' + loginId + '」？拒絕後對方無法登入。')) return;
  var row = eid && document.getElementById(eid);
  _agencyRowSetBusy(row, true);
  _nfyFetch('PATCH', '/api/admin/agency/' + encodeURIComponent(loginId) + '/reject')
    .then(function (data) {
      if (data && data.success) {
        _removeAgencyRowEl(eid);
        loadAgencyPendingList();
      } else {
        _agencyRowSetBusy(row, false);
        showToast('拒絕失敗：' + ((data && data.error) || '未知錯誤'));
      }
    })
    .catch(function (e) {
      _agencyRowSetBusy(row, false);
      showToast('連線失敗：' + ((e && e.message) || ''));
    });
}

function agencyDeleteOne(loginId, eid, fromApprovedList) {
  loginId = String(loginId || '').trim();
  if (!loginId || !confirm('確定永久刪除帳號「' + loginId + '」？此操作無法復原。')) return;
  var row = eid && document.getElementById(eid);
  _agencyRowSetBusy(row, true);
  _nfyFetch('DELETE', '/api/admin/agency/' + encodeURIComponent(loginId))
    .then(function (data) {
      if (data && data.success) {
        _removeAgencyRowEl(eid);
        loadAgencyPendingList();
        loadAgencyApprovedList();
        _allAgencyData = null;
      } else {
        _agencyRowSetBusy(row, false);
        showToast('刪除失敗：' + ((data && data.error) || '未知錯誤'));
      }
    })
    .catch(function (e) {
      _agencyRowSetBusy(row, false);
      showToast('連線失敗：' + ((e && e.message) || ''));
    });
}

// ── 合作群組 ──────────────────────────────────────────
var _agencyGroupData = null;

function loadAgencyGroups() {
  var wrap = document.getElementById('agencyGroupListWrap');
  if (wrap) wrap.innerHTML = '<p class="text-sm text-stone-400">載入中…</p>';
  _nfyFetch('GET', '/api/admin/agency/groups')
    .then(function (data) {
      _agencyGroupData = data;
      if (!data || !data.success) {
        if (wrap) wrap.innerHTML = '<p class="text-sm text-red-500">載入失敗</p>';
        return;
      }
      renderAgencyGroups(data);
    })
    .catch(function () {
      if (wrap) wrap.innerHTML = '<p class="text-sm text-red-500">連線失敗</p>';
    });
}

function renderAgencyGroups(data) {
  var wrap = document.getElementById('agencyGroupListWrap');
  if (!wrap) return;
  var groups = data.groups || [];
  var allAgencies = data.approvedAgencies || [];

  if (!groups.length) {
    wrap.innerHTML = '<p class="text-sm text-stone-400 py-3">尚無群組，請先建立。</p>';
    return;
  }

  wrap.innerHTML = groups
    .map(function (g) {
      var memberNames = (g.memberNames || [])
        .map(function (m) {
          return (
            '<span class="inline-block bg-stone-100 text-stone-600 text-sm px-2.5 py-1 rounded-full mr-1 mb-1">' +
            escapeHtml(m.displayName) +
            ' <button data-action="removeGroupMember" data-group-id="' + escapeHtml(g.groupId) + '" data-agency-id2="' + escapeHtml(m.agencyId) + '" class="text-stone-400 hover:text-red-500 ml-1">×</button>' +
            '</span>'
          );
        })
        .join('');

      // 未在此群組的業者
      var inGroup = g.members || [];
      var notInGroup = allAgencies.filter(function (a) {
        return inGroup.indexOf(a.agencyId) === -1;
      });
      var addOptions = notInGroup
        .map(function (a) {
          return (
            '<option value="' + a.agencyId + '">' + escapeHtml(a.displayName) + '</option>'
          );
        })
        .join('');

      return (
        '<div class="border border-stone-100 rounded-xl p-4 mb-3">' +
        '<div class="flex justify-between items-center mb-3">' +
        '<span class="text-base font-medium text-stone-800">' +
        escapeHtml(g.groupName) +
        '</span>' +
        '<span class="text-sm text-stone-500">' +
        (g.members || []).length +
        ' 位成員</span>' +
        '</div>' +
        '<div class="mb-3 flex flex-wrap">' +
        (memberNames || '<span class="text-sm text-stone-400">尚無成員</span>') +
        '</div>' +
        (addOptions
          ? '<div class="flex gap-2">' +
            '<select id="addMember_' +
            g.groupId +
            '" class="!border !rounded-lg !px-3 !py-2.5 !bg-white text-base flex-1">' +
            '<option value="">— 選擇要加入的業者 —</option>' +
            addOptions +
            '</select>' +
            '<button data-action="addGroupMember" data-group-id="' + escapeHtml(g.groupId) + '" class="btn-outline !py-2 !px-3 !text-sm">加入</button>' +
            '</div>'
          : '') +
        '</div>'
      );
    })
    .join('');
}

function addGroupMember(groupId) {
  var sel = document.getElementById('addMember_' + groupId);
  if (!sel || !sel.value) {
    showToast('請選擇業者');
    return;
  }
  _nfyFetch('PATCH', '/api/admin/agency/groups/' + encodeURIComponent(groupId), { agencyId: sel.value })
    .then(function (data) {
      if (data && data.success) loadAgencyGroups();
      else showToast((data && data.error) || '加入失敗');
    })
    .catch(function () { showToast('連線失敗'); });
}

function removeGroupMember(groupId, agencyId) {
  if (!confirm('確定要移除這位成員？')) return;
  _nfyFetch('DELETE', '/api/admin/agency/groups/' + encodeURIComponent(groupId) + '/members/' + encodeURIComponent(agencyId))
    .then(function (data) {
      if (data && data.success) loadAgencyGroups();
      else showToast((data && data.error) || '移除失敗');
    })
    .catch(function () { showToast('連線失敗'); });
}

var _allAgencyData = null,
  _agencyCalYear = new Date().getFullYear(),
  _agencyCalMonth = new Date().getMonth();
function loadAllAgencyData() {
  var wrap = document.getElementById('agencyCalendarWrap');
  if (wrap) wrap.innerHTML = '<p class="text-xs text-stone-400">載入中…</p>';
  _nfyFetch('GET', '/api/admin/agency/all')
    .then(function (data) {
      if (!data || !data.success) {
        _allAgencyData = { agencies: [], blocksByProperty: {} };
        renderAgencyCalendar();
        return;
      }
      _allAgencyData = data;
      var qSel = document.getElementById('agencyQueryAgency');
      if (qSel) {
        qSel.innerHTML = '<option value="">全部夥伴</option>';
        (data.agencies || []).forEach(function (a) {
          var o = document.createElement('option');
          o.value = a.agencyId;
          o.textContent = a.displayName;
          qSel.appendChild(o);
        });
      }
      renderAgencyCalendar();
    })
    .catch(function () {
      // 即使 API 失敗也顯示空日曆（尚無同業資料）
      _allAgencyData = { agencies: [], blocksByProperty: {} };
      renderAgencyCalendar();
    });
}
function renderAgencyCalendar() {
  if (!_allAgencyData) {
    loadAllAgencyData();
    return;
  }
  var wrap = document.getElementById('agencyCalendarWrap');
  var selectedAgencyId = document.getElementById('agencyQueryAgency')
    ? document.getElementById('agencyQueryAgency').value
    : '';
  var propList = [];
  var agencies = _allAgencyData.agencies || [];
  agencies.forEach(function (a) {
    if (selectedAgencyId && String(a.agencyId) !== String(selectedAgencyId)) return;
    ((a.properties || []) || []).forEach(function (p) {
      propList.push({
        agencyName: a.displayName,
        loginId: a.loginId,
        propertyId: p.propertyId,
        propertyName: p.propertyName,
      });
    });
  });
  var y = _agencyCalYear,
    m = _agencyCalMonth,
    dim = new Date(y, m + 1, 0).getDate(),
    fd = new Date(y, m, 1).getDay();
  // 月份 / 年份上下堆疊（跟訂單/房務日曆同款）
  var html = '<div class="agency-cal-nav">';
  html += '<button type="button" data-action="agencyCalPrev" class="agency-nav-btn" aria-label="上個月">←</button>';
  html += '<div class="agency-cal-title">';
  html += '<span class="agency-cal-month">' + MONTHS_HK[m] + '</span>';
  html += '<span class="agency-cal-year">' + y + '</span>';
  html += '</div>';
  html += '<button type="button" data-action="agencyCalNext" class="agency-nav-btn" aria-label="下個月">→</button>';
  html += '</div>';
  html += '<div class="agency-cal-grid">';
  ['日', '一', '二', '三', '四', '五', '六'].forEach(function (d) {
    html += '<div class="agency-weekday">' + d + '</div>';
  });
  for (var i = 0; i < fd; i++) html += '<div></div>';
  for (var d = 1; d <= dim; d++) {
    var ds = y + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0');
    var available = [],
      blocked = [];
    propList.forEach(function (p) {
      var arr = _allAgencyData.blocksByProperty[p.propertyId] || [];
      if (arr.indexOf(ds) !== -1) blocked.push(p.agencyName + '·' + p.propertyName);
      else available.push(p.agencyName + '·' + p.propertyName);
    });
    var totalCount = propList.length;
    var availableCount = available.length;
    var dayClass = 'agency-day agency-day-open';
    if (totalCount > 0 && availableCount === 0) dayClass = 'agency-day agency-day-closed';
    else if (totalCount > 0 && availableCount < totalCount)
      dayClass = 'agency-day agency-day-partial';
    var title = available.length ? '可聯絡：' + available.join('、') : '全部關閉';
    html +=
      '<div class="' +
      dayClass +
      '" title="' +
      title.replace(/"/g, '&quot;') +
      '" data-action="showAgencyDayDetail" data-date="' +
      ds +
      '">' +
      d +
      '</div>';
  }
  html += '</div>';
  if (!propList.length)
    html += '<p class="text-xs text-stone-400 agency-empty-note" style="text-align:center;margin-top:8px;">尚無同業資料</p>';
  if (wrap) wrap.innerHTML = html;
}

function onAgencyFilterChange() {
  renderAgencyCalendar();
}

function showAgencyDayDetail(ds) {
  if (!_allAgencyData) return;
  var selectedAgencyId = document.getElementById('agencyQueryAgency')
    ? document.getElementById('agencyQueryAgency').value
    : '';
  var propList = [];
  var agencies = _allAgencyData.agencies || [];
  agencies.forEach(function (a) {
    if (selectedAgencyId && String(a.agencyId) !== String(selectedAgencyId)) return;
    ((a.properties || []) || []).forEach(function (p) {
      propList.push({
        agencyName: a.displayName,
        loginId: a.loginId,
        propertyId: p.propertyId,
        propertyName: p.propertyName,
      });
    });
  });
  var available = [], blocked = [];
  propList.forEach(function (p) {
    var arr = _allAgencyData.blocksByProperty[p.propertyId] || [];
    if (arr.indexOf(ds) !== -1) blocked.push({ name: p.agencyName, prop: p.propertyName });
    else available.push({ name: p.agencyName, prop: p.propertyName, id: p.loginId });
  });

  // Show white popup
  var pop = document.getElementById('agencyDayPopover');
  var parts = ds.split('-');
  var dateLabel = parts[1] + ' / ' + parts[2];
  document.getElementById('agencyDayPopoverTitle').textContent = dateLabel + '　同業狀況';
  var listEl = document.getElementById('agencyDayPopoverList');
  var html = '';
  if (!propList.length) {
    html = '<div style="font-size:12px;color:var(--muted);padding:6px 0;">尚無同業資料</div>';
  } else {
    if (available.length) {
      html += '<div style="font-size:10px;letter-spacing:0.15em;color:var(--muted);text-transform:uppercase;margin-bottom:6px;">可聯絡</div>';
      html += available.map(function(p) {
        return '<div style="font-size:12px;color:var(--ink);padding:4px 0;border-bottom:1px solid rgba(181,171,160,0.1);">' +
          escapeHtml(p.name) + '　<span style="color:var(--muted);font-size:11px;">' + escapeHtml(p.prop) + '</span></div>';
      }).join('');
    }
    if (blocked.length) {
      html += '<div style="font-size:10px;letter-spacing:0.15em;color:var(--muted);text-transform:uppercase;margin:' + (available.length ? '12px' : '0') + ' 0 6px;">已關閉</div>';
      html += blocked.map(function(p) {
        return '<div style="font-size:12px;color:var(--muted);padding:4px 0;border-bottom:1px solid rgba(181,171,160,0.1);">' +
          escapeHtml(p.name) + '　<span style="color:var(--muted);font-size:11px;">' + escapeHtml(p.prop) + '</span></div>';
      }).join('');
    }
  }
  listEl.innerHTML = html;
  pop.classList.add('show');
}

function closeAgencyDayPopover() {
  var pop = document.getElementById('agencyDayPopover');
  if (pop) pop.classList.remove('show');
}
// ==========================================
// 全域變數與核心邏輯
// ==========================================
let allOrders = [];
let currentOrder = null;
let _filteredOrders = [];
let _currentPage = 1;
const PAGE_SIZE = 10;
let _loadOrdersAttempts = 0;
let ADMIN_API_KEY = sessionStorage.getItem('admin_key');

async function _nfyFetch(method, path, body) {
  /* 只要送出過非 GET，完整帳目的數字就可能變了。標在這裡而不是每個儲存成功的
     地方，是因為漏標一處就會看到舊數字 —— 寧可多查一次，也不要給錯的帳。 */
  if (method && method !== 'GET') _detailedReportDirty = true;
  const token = ADMIN_API_KEY || sessionStorage.getItem('admin_key');
  const opts = {
    method,
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + token,
    },
  };
  if (body !== undefined) opts.body = JSON.stringify(body);
  const res  = await fetch(path, opts);
  const text = await res.text();
  try { return JSON.parse(text); } catch { throw new Error('非 JSON 回應：' + text.slice(0, 80)); }
}

let bookingCalCurrentMonth = (function () {
  var d = new Date();
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  return d;
})();

function goAdminLogin_() {
  sessionStorage.removeItem('admin_key');
  window.location.replace('/notforyou');
}

function adminLogout() {
  if (confirm('確定要登出後台嗎？')) {
    goAdminLogin_();
  }
}

function bootstrapAdminHome_() {
  if (window.__adminHomeBootstrapped) return;
  window.__adminHomeBootstrapped = true;
  document.title = '雫旅｜notforyou';
  var adminToken = sessionStorage.getItem('admin_key');
  if (!adminToken) {
    goAdminLogin_();
    return;
  }
  ADMIN_API_KEY = adminToken;

  fetchBookingCalendarAndRender();

  // 同業日曆延後載入，不阻塞主流程
  setTimeout(function () {
    try {
      loadAllAgencyData();
    } catch (e) {
      console.error(e);
    }
  }, 2000);

  var loadingTimeout = setTimeout(function () {
    var loading = document.getElementById('loading');
    var content = document.getElementById('content');
    if (loading && loading.style.display !== 'none') {
      loading.style.display = 'none';
      if (content) content.style.display = 'block';
      renderBookingCalendar();
    }
  }, 30000);

  // 直接呼叫，不延遲
  loadOrders(loadingTimeout);
}

// 正常情況：等 load 後啟動
window.addEventListener('load', bootstrapAdminHome_);
// 保險：若正式站 load 時機異常，也在 DOM ready 後嘗試啟動一次
if (document.readyState === 'interactive' || document.readyState === 'complete') {
  setTimeout(bootstrapAdminHome_, 0);
} else {
  document.addEventListener('DOMContentLoaded', function () {
    setTimeout(bootstrapAdminHome_, 0);
  });
}

function loadOrders(timeoutId) {
  _loadOrdersAttempts += 1;
  document.getElementById('loading').style.display = 'flex';
  document.getElementById('content').style.display = 'none';
  _nfyFetch('GET', '/api/orders')
    .then(function (data) {
      if (timeoutId) clearTimeout(timeoutId);
      var list = Array.isArray(data) ? data : (data && data.orders ? data.orders : []);
      function fmt(d) {
        if (!d) return '';
        if (typeof d === 'string') return d.slice(0, 10);
        if (d instanceof Date && !isNaN(d.getTime())) {
          var y = d.getFullYear();
          var m = String(d.getMonth() + 1).padStart(2, '0');
          var dd = String(d.getDate()).padStart(2, '0');
          return y + '-' + m + '-' + dd;
        }
        return String(d).slice(0, 10);
      }
      allOrders = list.map(function (o) {
        if (!o) return o;
        o.checkIn  = fmt(o.checkIn);
        o.checkOut = fmt(o.checkOut);
        return o;
      });
      window.__adminOrdersLoadedOnce = true;
      document.getElementById('loading').style.display = 'none';
      document.getElementById('content').style.display = 'block';
      filterOrders();
      renderBookingCalendar();
      /* 房務日曆讀的是自己的 hkCache，而 hkCache 一旦載過就永遠不再重查。
         訂單改了（取消、改日期、改狀態）卻沒清它，房務那邊就一直是舊的 ——
         取消掉的客人還留在日曆上。訂單一重載就整個丟掉，下次切過去重查。 */
      hkCache = {};
      if (_hkInited) hkLoadAndRender();
      loadFinanceStats();
      loadRecommendationRecords();
      renderOverviewDashboard();
      _nfyFetch('POST', '/api/admin/orders/mark-completed').catch(function () {});
    })
    .catch(function () {
      if (timeoutId) clearTimeout(timeoutId);
      document.getElementById('loading').style.display = 'none';
      document.getElementById('content').style.display = 'block';
      renderBookingCalendar();
      if (_loadOrdersAttempts < 3) {
        setTimeout(function () { loadOrders(null); }, 1200);
      }
    });
}

// 最後保險：若初始化競態導致沒載到資料，5 秒後自動補跑一次
setTimeout(function () {
  if (!window.__adminOrdersLoadedOnce && typeof loadOrders === 'function') {
    loadOrders(null);
  }
}, 5000);

// 再保險：正式站若首輪初始化被中斷，20 秒內每 3 秒自動補跑一次
(function watchAdminOrdersBootstrap_() {
  var maxTicks = 7; // 約 21 秒
  var tick = 0;
  var timer = setInterval(function () {
    tick += 1;
    if (window.__adminOrdersLoadedOnce) {
      clearInterval(timer);
      return;
    }
    var token = sessionStorage.getItem('admin_key');
    if (!token) return;
    try {
      ADMIN_API_KEY = token;
      loadOrders(null);
    } catch (e) {
      console.error(e);
    }
    if (tick >= maxTicks) clearInterval(timer);
  }, 3000);
})();

function loadRecommendationRecords() {
  var tbody = document.getElementById('recommendationRecordsList');
  var emptyEl = document.getElementById('recommendationRecordsEmpty');
  var wrap = document.getElementById('recommendationRecordsWrap');
  if (!tbody) return;
  _nfyFetch('GET', '/api/admin/referrals')
    .then(function (res) {
      var list = res && res.success && Array.isArray(res.records) ? res.records : [];
      if (!list.length) {
        tbody.innerHTML = '';
        if (emptyEl) emptyEl.classList.remove('hidden');
        if (wrap) wrap.classList.add('hidden');
        return;
      }
      if (emptyEl) emptyEl.classList.add('hidden');
      if (wrap) wrap.classList.remove('hidden');
      tbody.innerHTML = list
        .map(function (r) {
          var rebate =
            r.rebateAmount != null && r.rebateAmount !== ''
              ? Number(r.rebateAmount).toLocaleString()
              : '—';
          return (
            '<tr class="border-b border-stone-100"><td class="p-3 font-mono text-xs text-stone-400">' +
            (r.recordID || '') +
            '</td><td class="p-3 text-sm">' +
            (r.date || '') +
            '</td><td class="p-3 text-sm">' +
            (r.agencyName || '') +
            '</td><td class="p-3 text-right text-sm">' +
            rebate +
            '</td><td class="p-3 text-sm text-stone-400">' +
            (r.notes || '') +
            '</td></tr>'
          );
        })
        .join('');
    })
    .catch(function () {
      if (emptyEl) emptyEl.classList.remove('hidden');
      if (wrap) wrap.classList.add('hidden');
    });
}
function submitRecommendationRecord() {
  var agencyName = document.getElementById('recAgencyName').value.trim();
  if (!agencyName) {
    showToast('請填寫被推薦同業名稱');
    return;
  }
  var record = {
    date: document.getElementById('recDate').value,
    agencyName,
    rebateAmount: document.getElementById('recRebateAmount').value,
    notes: document.getElementById('recNotes').value.trim(),
  };
  _nfyFetch('POST', '/api/admin/referrals', record)
    .then(function (res) {
      if (res && res.success) {
        showToast('已新增推薦記錄');
        ['recDate', 'recAgencyName', 'recRebateAmount', 'recNotes'].forEach(function (id) {
          document.getElementById(id).value = '';
        });
        loadRecommendationRecords();
      } else showToast(res && res.error ? res.error : '新增失敗');
    })
    .catch(function () { showToast('新增失敗'); });
}

function loadSettings() {
  var placeholder = document.getElementById('settingsPlaceholder');
  var wrap = document.getElementById('settingsTableWrap');
  var saveBtn = document.getElementById('saveSettingsBtn');
  if (wrap) wrap.classList.add('hidden');
  if (saveBtn) saveBtn.classList.add('hidden');
  if (placeholder) placeholder.textContent = '系統設定已移至 Cloudflare Workers 環境變數，請至 Cloudflare Dashboard 管理。';
}
function saveSettings() {
  showToast('系統設定請至 Cloudflare Dashboard 的 Workers & Pages 管理環境變數。');
}
function runSetupSystem() {
  var el = document.getElementById('systemCheckResult');
  var content = document.getElementById('systemCheckContent');
  if (el) el.classList.remove('hidden');
  if (content) content.innerHTML = '<span class="text-stone-500">此功能已移至 Cloudflare Workers，請至 Dashboard 確認 Worker 部署狀態。</span>';
}
function loadQuickCheck() {
  var el = document.getElementById('systemCheckResult');
  var content = document.getElementById('systemCheckContent');
  if (el) el.classList.remove('hidden');
  if (content) content.innerHTML = '<span class="text-stone-400">檢查中…</span>';
  _nfyFetch('GET', '/api/admin/health')
    .then(function (result) {
      if (!content) return;
      content.innerHTML = result && result.status === 'ok'
        ? '<span class="text-green-700">✅ Worker 正常｜訂單數：' + (result.orderCount || 0) + '｜' + (result.ts || '') + '</span>'
        : '<span class="text-red-600">異常：' + ((result && result.error) || '未知') + '</span>';
    })
    .catch(function (err) {
      if (content)
        content.innerHTML = '<span class="text-red-600">' + ((err && err.message) || '連線失敗') + '</span>';
    });
}

// 財務資料最後成功載入時間：切回財務 tab 若仍新鮮就不重查（年/月變更與結算動作仍強制刷新）
var _financeLoadedAt = 0;

// 把 summary 物件填進財務總覽卡片（全年/單月共用）
// 首頁只留「結果」：淨利、接待組數、已收/待收/代收；明細都在「完整帳目」。
function _fillFinanceCards(result) {
  var setTxt = function (id, val) { var el = document.getElementById(id); if (el) el.textContent = val; };
  var nt = function (n) { return 'NT$ ' + (Number(n) || 0).toLocaleString(); };
  setTxt('statNetIncome', nt(result.netIncome != null ? result.netIncome : 0));
  setTxt('statOrders', (result.orderCount || 0) + ' 組');
  // 上面三塊＝這段期間的「總額」（純統計）：住宿訂金／住宿尾款／行程代收。
  // 「還沒收／還沒結」的提醒在下方 pendingSettleNotice（可點進去）。
  setTxt('statRevenue', nt(result.revenue || 0));              // 房間營收（已確認毛收：已付訂＋完成）
  setTxt('statDeposit', nt(result.totalDeposit || 0));         // 住宿訂金（已收，只算已付訂）
  setTxt('statBalance', nt(result.totalBalance || 0));         // 住宿尾款（待收，只算已付訂）
  setTxt('statAddonReceived', nt(result.addonTotal || 0));     // 行程代收（已確認訂單，代收代付）
  // 洽談中（未確認）：另列提醒，不計營收/淨利。有才顯示
  var negWrap = document.getElementById('statNegotiatingWrap');
  if (negWrap) {
    var negAmt = Number(result.negotiatingRevenue) || 0, negCnt = Number(result.negotiatingCount) || 0;
    if (negAmt > 0 || negCnt > 0) {
      negWrap.style.display = '';
      setTxt('statNegotiating', nt(negAmt));
      setTxt('statNegotiatingCount', negCnt + ' 組未確認');
    } else {
      negWrap.style.display = 'none';
    }
  }
  _financeLoadedAt = Date.now();
}

// 全年走勢圖：12 根「每月淨利」長條（正綠負紅）＋ 疊一條「累積結餘」折線（本年度從 0 起算）
// monthly：後端 /api/admin/finance/detailed 回傳的 [{month:'YYYY-MM', netIncome}, ...]
// 財報檢視模式：survival＝含貸款本息（預設）｜business＝不含貸款
var _financeView = 'survival';
var _financeLastArgs = null;

/* 事件委派：本站 CSP 是 script-src 'self'，沒有 'unsafe-inline'，
   行內的 onclick / onchange 一律不會執行，而且不會報錯——只會靜靜失效。
   這兩個控制項（財報檢視切換、報表同業篩選）原本就是這樣壞掉的。
   委派掛在 document 上，重畫 HTML 也不會掉。 */
document.addEventListener('click', function (e) {
  var btn = e.target.closest && e.target.closest('[data-finance-view]');
  if (btn) setFinanceView(btn.getAttribute('data-finance-view'));
});
document.addEventListener('change', function (e) {
  if (e.target && e.target.id === 'reportAgencyFilter') filterReportOrdersByAgency();
});

function setFinanceView(v) {
  _financeView = v;
  if (_financeLastArgs) _renderFinanceYearChart(_financeLastArgs[0], _financeLastArgs[1]);
}

function _renderFinanceYearChart(monthly, target) {
  _financeLastArgs = [monthly, target];
  var box = document.getElementById('financeYearChart');
  if (!box) return;
  target = Math.max(0, parseInt(target, 10) || 0);

  var byMonth = {};
  var fixedYear = 0, cmYear = 0, ordYear = 0, varYear = 0, loanYear = 0;
  var fixedMonths = 0;   // 有填月支出的月數，用來算平均（除以 12 會低估還沒填的年份）
  (monthly || []).forEach(function (r) {
    var mm = (r.month || '').slice(5, 7);
    if (!mm) return;
    var rev = (r.revenue || 0);
    var done = (r.revenueDone != null ? r.revenueDone : rev);
    byMonth[mm] = {
      net: (r.netIncome || 0),
      std: (r.standardNetIncome != null ? r.standardNetIncome : (r.netIncome || 0)),
      revDone: done,
      // 已付訂＝已成交、還沒入住。後端沒給就當全部已完成（舊版相容）。
      revBooked: (r.revenueBooked != null ? r.revenueBooked : Math.max(0, rev - done)),
      orders: (r.orderCount || 0),
      ordBooked: (r.orderBooked || 0),
      loan: (r.loanExpenseTotal || 0)
    };
    fixedYear += (r.fixedExpenseTotal || 0);
    loanYear  += (r.loanExpenseTotal || 0);   // 貸款本息（已含在 fixedYear 內，這裡另記以便切換檢視）
    if ((r.monthlyExpenseTotal || 0) > 0) fixedMonths++;
    cmYear    += (r.contributionMargin || 0);
    varYear   += (r.variableCostTotal || 0);
    ordYear   += (r.orderCount || 0);
  });
  // 兩種看法：
  //   實際入袋＝含貸款本息（本金要賣房才變現，對現金流沒幫助，所以算成本）
  //   本業表現＝不含貸款，判斷「這門生意本身」值不值得做
  // 年度淨利目標是「不含貸款」的口徑，所以本業表現的累積線要把貸款加回去，
  // 否則目標線永遠對不起來。
  var withLoan = (_financeView !== 'business');

  var nets = [], stds = [], revDone = [], revBooked = [], orders = [], ordBooked = [];
  for (var i = 1; i <= 12; i++) {
    var m = byMonth[String(i).padStart(2, '0')] ||
            { net: 0, std: 0, revDone: 0, revBooked: 0, orders: 0, ordBooked: 0, loan: 0 };
    var addBack = withLoan ? 0 : (m.loan || 0);
    nets.push(m.net + addBack); stds.push(m.std + addBack);
    revDone.push(m.revDone); revBooked.push(m.revBooked);
    orders.push(m.orders); ordBooked.push(m.ordBooked);
  }
  // 定價決策的兩個基準：多接一單實際多賺多少、固定成本要幾單才付得完
  var cmPerOrder = ordYear > 0 ? Math.round(cmYear / ordYear) : 0;
  var fixedShown = withLoan ? fixedYear : Math.max(0, fixedYear - loanYear);
  var breakEven  = cmPerOrder > 0 ? Math.ceil(fixedShown / cmPerOrder) : 0;
  // 達到年度淨利目標需要幾單。目標是「不含貸款的淨利」，所以分母固定用
  // 不含貸款的固定成本，不跟著檢視模式跑 —— 否則同一個目標會跑出兩種達標單數。
  var fixedNoLoan = Math.max(0, fixedYear - loanYear);
  var targetOrders = (cmPerOrder > 0 && target > 0)
    ? Math.ceil((fixedNoLoan + target) / cmPerOrder) : 0;

  // 累積淨利（實際）＋ 標準價累積淨利（都原價賣）— 本年度 1 月滾動加總
  var cum = [], cum2 = [], run = 0, run2 = 0;
  nets.forEach(function (v, _i) { run += v; cum.push(run); run2 += stds[_i]; cum2.push(run2); });

  var hasData = nets.some(function (v) { return v !== 0; });
  if (!hasData) {
    box.innerHTML = '<div class="text-stone-400 text-xs text-center py-6 tracking-widest">本年度尚無收支資料</div>';
    return;
  }

  // ── 口徑統一 ───────────────────────────────────────────────
  // 年度目標本身是「不含貸款的淨利」。實際入袋模式把貸款從目標扣掉，得到等值
  // 門檻，兩種模式就會給出同一個結論（達標、或還差多少）。
  // 舊版淨利用含貸款、目標用不含貸款，只好在圖上註明「此線以不含貸款為準」
  // —— 同一個畫面兩套定義，看的人得自己換算。
  var targetShown = target > 0 ? (withLoan ? Math.max(0, target - loanYear) : target) : 0;

  var lastActive = 0;
  for (var li = 0; li < 12; li++) if (nets[li] !== 0) lastActive = li;
  var netYear = cum[lastActive] || 0;
  var gap = netYear - targetShown;
  var pct = targetShown > 0 ? Math.max(0, Math.min(1.2, netYear / targetShown)) : 0;

  var nt = function (n) { return 'NT$ ' + Math.round(n || 0).toLocaleString(); };

  // ── 主圖：只有累積淨利與目標線，共用一個刻度 ────────────────
  // 舊版長條是營業額、折線是淨利，兩者刻度不同，圖例只好補一句「長條與累積
  // 線刻度不同」。需要靠說明才看得懂的圖，就是還沒設計完。營業額移到下面的
  // 細節區，自己一個刻度，互不干擾。
  var vals = cum.slice(0, lastActive + 1).concat([0, targetShown]);
  var maxV = Math.max.apply(null, vals), minV = Math.min.apply(null, vals);
  var span = (maxV - minV) || 1;
  maxV += span * 0.16; minV -= span * 0.12;
  var range = maxV - minV;

  var W = 700, H = 176, padL = 6, padR = 6, padT = 14, padB = 24;
  var plotH = H - padT - padB, plotW = W - padL - padR;
  var slot = plotW / 12;
  var Y = function (v) { return padT + (maxV - v) / range * plotH; };
  var y0 = Y(0);

  var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" style="display:block;overflow:visible">';
  svg += '<line x1="' + padL + '" y1="' + y0.toFixed(1) + '" x2="' + (W - padR) +
         '" y2="' + y0.toFixed(1) + '" stroke="#d6d3d1" stroke-width="1" stroke-dasharray="2 3"/>';

  if (targetShown > 0) {
    var ty = Y(targetShown);
    svg += '<line x1="' + padL + '" y1="' + ty.toFixed(1) + '" x2="' + (W - padR) +
           '" y2="' + ty.toFixed(1) + '" stroke="#c9a85f" stroke-width="1.4" stroke-dasharray="6 4"/>';
    // 標籤靠左：累積線在年初最低，右側常常正好跟目標線交會，標在右邊會疊字
    svg += '<text x="' + (padL + 2) + '" y="' + (ty - 6).toFixed(1) +
           '" text-anchor="start" font-size="10" fill="#a98b5a">目標 ' + nt(targetShown) + '</text>';
  }

  var pts = [];
  for (var k = 0; k <= lastActive; k++) {
    pts.push((padL + slot * k + slot / 2).toFixed(1) + ',' + Y(cum[k]).toFixed(1));
  }
  svg += '<polyline fill="none" stroke="#5b7a99" stroke-width="2" stroke-linejoin="round" points="' + pts.join(' ') + '"/>';
  for (var p = 0; p <= lastActive; p++) {
    var px = padL + slot * p + slot / 2;
    svg += '<circle cx="' + px.toFixed(1) + '" cy="' + Y(cum[p]).toFixed(1) +
           '" r="2.6" fill="#5b7a99"><title>截至 ' + (p + 1) + ' 月　累積淨利 ' + nt(cum[p]) + '</title></circle>';
  }
  for (var x = 0; x < 12; x++) {
    svg += '<text x="' + (padL + slot * x + slot / 2).toFixed(1) + '" y="' + (H - 7) +
           '" text-anchor="middle" font-size="11" fill="' + (x <= lastActive ? '#a8a29e' : '#dcd8d2') +
           '">' + (x + 1) + '</text>';
  }
  svg += '</svg>';

  // ── 一句話結論 ＋ 進度條 ───────────────────────────────────
  var verdict = targetShown <= 0
    ? '尚未設定年度目標'
    : (gap >= 0 ? '已達標，超出 ' + nt(gap) : '距離目標還差 ' + nt(-gap));
  var vColor = targetShown <= 0 ? '#a8a29e' : (gap >= 0 ? '#3f6b4a' : '#8a7a6a');
  var barPct = (Math.min(pct, 1) * 100).toFixed(1);

  var head =
    '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;margin-bottom:14px;">' +
      '<div>' +
        '<div style="font-size:10px;letter-spacing:0.26em;color:#a8a29e;margin-bottom:4px;">年度淨利' +
          (withLoan ? '　實際入袋' : '　本業表現') + '</div>' +
        '<div class="garamond" style="font-size:clamp(26px,6vw,40px);color:#1a1210;line-height:1.15;">' + nt(netYear) + '</div>' +
        '<div style="font-size:12px;color:' + vColor + ';margin-top:4px;">' + verdict + '</div>' +
      '</div>' +
      '<div style="display:flex;align-self:center;">' +
        _viewBtn('survival', '實際入袋', withLoan, '含貸款本息。房貸每月都要付，所以算成本。') +
        _viewBtn('business', '本業表現', !withLoan, '不含貸款。看這門生意本身值不值得做。') +
      '</div>' +
    '</div>' +
    (targetShown > 0
      ? '<div style="height:5px;border-radius:3px;background:#ebe7e1;overflow:hidden;margin-bottom:16px;">' +
          '<div style="height:100%;width:' + barPct + '%;background:' + (gap >= 0 ? '#3f6b4a' : '#8fae96') + ';"></div>' +
        '</div>'
      : '');

  // ── 細節（預設收起）：定價用的數字 ＋ 每月營業額 ───────────
  var fixedAvg = fixedMonths > 0 ? Math.round(fixedShown / fixedMonths) : 0;
  var cell = function (label, value, hint) {
    return '<div style="flex:1 1 130px;min-width:112px;">' +
      '<div style="font-size:10px;letter-spacing:0.14em;color:#a8a29e;margin-bottom:3px;">' + label + '</div>' +
      '<div style="font-size:15px;color:#44403c;">' + value + '</div>' +
      (hint ? '<div style="font-size:10px;color:#a8a29e;margin-top:2px;">' + hint + '</div>' : '') + '</div>';
  };

  // 營業額長條自己一個刻度，跟上面的淨利圖完全分開，不會互相壓扁
  var totalRev = revDone.map(function (v, ix) { return v + revBooked[ix]; });
  var barMax = Math.max.apply(null, totalRev.concat([1]));
  var BH = 92, bw = slot * 0.46;
  var rsvg = '<svg viewBox="0 0 ' + W + ' ' + BH + '" width="100%" style="display:block;overflow:visible">';
  for (var b = 0; b < 12; b++) {
    var cx = padL + slot * b + slot / 2, bx = (cx - bw / 2).toFixed(1);
    var dH = (revDone[b] / barMax) * (BH - 26), tH = (totalRev[b] / barMax) * (BH - 26);
    if (revDone[b] > 0) {
      rsvg += '<rect x="' + bx + '" y="' + (BH - 18 - dH).toFixed(1) + '" width="' + bw.toFixed(1) +
              '" height="' + dH.toFixed(1) + '" rx="2" fill="#3f6b4a" opacity="0.85">' +
              '<title>' + (b + 1) + ' 月 已完成 ' + nt(revDone[b]) + '</title></rect>';
    }
    if (revBooked[b] > 0) {
      rsvg += '<rect x="' + bx + '" y="' + (BH - 18 - tH).toFixed(1) + '" width="' + bw.toFixed(1) +
              '" height="' + Math.max(tH - dH, 0.5).toFixed(1) + '" rx="2" fill="#8fae96" opacity="0.68">' +
              '<title>' + (b + 1) + ' 月 已付訂未入住 ' + nt(revBooked[b]) + '（' + ordBooked[b] + ' 單）</title></rect>';
    }
    if (orders[b] > 0) {
      rsvg += '<text x="' + cx.toFixed(1) + '" y="' + (BH - 22 - tH).toFixed(1) +
              '" text-anchor="middle" font-size="9" fill="#a8a29e">' + orders[b] + '</text>';
    }
    rsvg += '<text x="' + cx.toFixed(1) + '" y="' + (BH - 5) + '" text-anchor="middle" font-size="10" fill="#c4c0ba">' + (b + 1) + '</text>';
  }
  rsvg += '</svg>';

  var concession = (cum2[lastActive] || 0) - netYear;
  var statStrip =
    '<details style="margin-top:14px;border-top:1px solid #eae7e2;padding-top:10px;">' +
      '<summary style="cursor:pointer;font-size:11px;letter-spacing:0.16em;color:#a8a29e;">細節　成本結構與每月營業額</summary>' +
      '<div style="display:flex;flex-wrap:wrap;gap:14px 18px;padding:14px 0 4px;">' +
        cell(withLoan ? '低標　含貸款' : '固定成本', nt(fixedShown),
             fixedMonths > 0 ? '每月約 ' + nt(fixedAvg) + (fixedMonths < 12 ? '（已填 ' + fixedMonths + ' 個月）' : '') : '尚未填月支出') +
        cell('每單邊際貢獻', nt(cmPerOrder), '多接一單多賺的') +
        cell('打平單數', (breakEven > 0 ? breakEven + ' 單' : '—'), '付完固定成本') +
        (targetOrders > 0 ? cell('達標單數', targetOrders + ' 單', '今年已接 ' + ordYear + ' 單') : '') +
        (concession > 0 ? cell('讓出的優待', nt(concession), '與原價賣的差額') : '') +
      '</div>' +
      '<div style="font-size:10px;letter-spacing:0.16em;color:#a8a29e;margin:12px 0 4px;">每月營業額</div>' +
      '<div style="font-size:11px;color:#78716c;display:flex;gap:14px;flex-wrap:wrap;margin-bottom:6px;">' +
        '<span style="display:inline-flex;align-items:center;gap:5px;"><span style="width:10px;height:10px;border-radius:2px;background:#3f6b4a;"></span>已完成</span>' +
        '<span style="display:inline-flex;align-items:center;gap:5px;"><span style="width:10px;height:10px;border-radius:2px;background:#8fae96;opacity:.7;"></span>已付訂未入住</span>' +
        '<span style="color:#a8a29e;">數字＝訂單數</span>' +
      '</div>' + rsvg +
    '</details>';

  box.innerHTML = head + svg + statStrip;

  // 淡季試算是「模擬」，跟這頁其他數字（都是實際發生的）性質不同，
  // 混在一起會分不清哪個是真的 —— 改渲染到工具 & 設定的獨立容器。
  _mountLowSeasonCalc(ordYear > 0 ? Math.round(varYear / ordYear) : 0, cmPerOrder);
}

/* 把淡季試算掛到「工具 & 設定 → 淡季折扣試算」。
   財報每次重畫都會呼叫一次，容器不存在（例如還沒切到工具頁）就跳過。 */
function _mountLowSeasonCalc(varPerOrder, cmPerOrder) {
  var host = document.getElementById('lowSeasonCalcHost');
  if (!host) return;
  host.innerHTML = _renderLowSeasonPanel(cmPerOrder || 1);
  _bindLowSeasonCalc(varPerOrder);
}

/* 檢視模式按鈕：含／不含貸款 */
function _viewBtn(v, label, on, hint) {
  return '<button type="button" data-finance-view="' + v + '" ' +
    (hint ? 'title="' + hint.replace(/"/g, '&quot;') + '" ' : '') +
    'style="padding:6px 12px;font-size:11px;letter-spacing:.08em;cursor:pointer;' +
    'border:1px solid ' + (on ? '#6a5a45' : '#ddd8d0') + ';' +
    'background:' + (on ? '#6a5a45' : '#fff') + ';color:' + (on ? '#fff' : '#8a7a6a') + ';' +
    (v === 'survival' ? 'border-radius:4px 0 0 4px;' : 'border-radius:0 4px 4px 0;border-left:0;') +
    '">' + label + '</button>';
}

/* 淡季折扣試算：回答「折多少才有感」。
   關鍵前提 —— 淡季本來幾乎 0 單，折扣沒有「本來就會來的客人被白折」的損失
   （那是旺季才有的問題）。所以判斷標準只有一個：折後單價要高過變動成本。 */
function _LS_STD_OF(r) { return NFY_RATE(r); }   // 標準房價／晚，與前台同一份

function _renderLowSeasonPanel(cmPerOrder) {
  if (!cmPerOrder) return '';
  var inp = 'display:block;margin-top:4px;padding:5px 7px;border:1px solid #ddd8d0;' +
            'border-radius:4px;font-size:13px;';
  var lab = 'font-size:11px;color:#78716c;';
  return '' +
    '<div id="lowSeasonCalc" style="padding:14px;background:#faf9f7;' +
      'border:1px solid #eae7e2;border-radius:6px;">' +
      '<div style="font-size:11px;color:#a8a29e;margin-bottom:10px;">適用 11–4 月</div>' +
      '<div style="display:flex;flex-wrap:wrap;gap:10px 14px;align-items:flex-end;">' +
        '<label style="' + lab + '">包棟規模' +
          '<select id="lsRooms" style="' + inp + 'width:104px;">' +
            '<option value="3">3 房 6 人</option>' +
            '<option value="4" selected>4 房 8 人</option>' +
            '<option value="5">5 房 10 人</option>' +
          '</select></label>' +
        '<label style="' + lab + '">每晚折扣' +
          '<input id="lsCut" type="number" min="0" step="100" value="1500" style="' + inp + 'width:94px;"></label>' +
        '<label style="' + lab + '">住幾晚' +
          '<input id="lsNights" type="number" min="1" step="1" value="2" style="' + inp + 'width:72px;"></label>' +
        '<label style="' + lab + '">預估成交' +
          '<input id="lsOrders" type="number" min="0" step="1" value="6" style="' + inp + 'width:78px;"></label>' +
      '</div>' +
      '<div id="lsGuest" style="margin-top:12px;padding:10px 12px;background:#fff;' +
        'border:1px solid #eae7e2;border-radius:5px;font-size:12px;line-height:1.9;color:#44403c;"></div>' +
      '<div id="lsResult" style="margin-top:8px;font-size:12px;color:#44403c;line-height:1.8;"></div>' +
      '<div style="font-size:10px;color:#a8a29e;margin-top:8px;">' +
        '每單變動成本 <input id="lsVar" type="number" min="0" step="100" ' +
          'style="width:78px;padding:3px 6px;border:1px solid #ddd8d0;border-radius:3px;font-size:12px;">' +
        '　全年實績 <b id="lsVarCost">—</b>；淡季不開冷氣通常更低，可調。' +
      '</div>' +
    '</div>';
}

/* 折扣「有感度」尺規。房價屬高單價，客人對絕對金額比對百分比敏感，
   但要判斷幅度合不合理還是得看比例。超過 25% 反而會讓人懷疑是不是有問題。 */
function _lsFeel(pct) {
  if (pct < 5)  return ['幾乎無感', 1, '#a8a29e'];
  if (pct < 10) return ['會注意到', 2, '#8a7a6a'];
  if (pct < 15) return ['會考慮',   3, '#6a5a45'];
  if (pct < 25) return ['明顯有感', 4, '#3f6b4a'];
  return ['過頭了，會讓人懷疑品質', 3, '#a04a40'];
}

/* 綁定淡季試算的即時計算。box.innerHTML 每次重畫都會換掉節點，
   所以綁定要在寫入 innerHTML 之後做，不能只綁一次。 */
function _bindLowSeasonCalc(varPerOrder) {
  var $ = function (id) { return document.getElementById(id); };
  var rEl = $('lsResult'), gEl = $('lsGuest');
  if (!rEl || !gEl || !$('lsRooms')) return;
  var vEl = $('lsVarCost'), vInput = $('lsVar');
  if (vEl) vEl.textContent = 'NT$ ' + varPerOrder.toLocaleString();
  if (vInput && !vInput.value) vInput.value = varPerOrder;

  var nt = function (n) { return 'NT$ ' + Math.round(n).toLocaleString(); };

  function recalc() {
    var rooms  = parseInt($('lsRooms').value, 10) || 4;
    var cut    = Math.max(0, parseInt($('lsCut').value, 10) || 0);
    var nights = Math.max(1, parseInt($('lsNights').value, 10) || 1);
    var n      = Math.max(0, parseInt($('lsOrders').value, 10) || 0);
    var vc     = vInput ? Math.max(0, parseInt(vInput.value, 10) || 0) : varPerOrder;

    var std   = _LS_STD_OF(rooms) || 0;
    var stdT  = std * nights;
    var payT  = Math.max(0, (std - cut) * nights);
    var save  = stdT - payT;
    var pct   = stdT > 0 ? (save / stdT * 100) : 0;
    var feel  = _lsFeel(pct);
    var people = rooms * 2;
    // 換算成「免費多住幾晚」比較好懂
    var freeNights = (std - cut) > 0 ? (save / (std - cut)) : 0;

    gEl.innerHTML =
      '<span style="color:#a8a29e;">客人看到的</span><br>' +
      '<span style="text-decoration:line-through;color:#a8a29e;">' + nt(stdT) + '</span>' +
      '　→　<b style="font-size:15px;">' + nt(payT) + '</b>' +
      '　省 <b style="color:' + feel[2] + '">' + nt(save) + '</b>' +
      '（' + pct.toFixed(1) + '%）<br>' +
      '<span style="color:#a8a29e;">每人省 ' + nt(save / people) +
      '　·　相當於免費多住 ' + freeNights.toFixed(1) + ' 晚</span><br>' +
      '<span style="color:' + feel[2] + ';">有感度　<span style="letter-spacing:2px;">' +
        '●●●●●'.slice(0, feel[1]) +
        '<span style="color:#ddd8d0;">' + '○○○○○'.slice(0, 5 - feel[1]) + '</span>' +
      '</span>　' + feel[0] + '</span>';

    var per   = payT - vc;
    var total = n * per;
    var tone  = per > 0 ? '#3f6b4a' : '#a04a40';
    rEl.innerHTML =
      '<span style="color:#a8a29e;">你的帳</span>　' +
      '每單淨賺 <b style="color:' + tone + '">' + nt(per) + '</b>' +
      '　×　' + n + ' 單　＝　<b style="color:' + tone + ';font-size:15px;">' + nt(total) + '</b>' +
      (per <= 0
        ? '<div style="color:#a04a40;">折後低於變動成本，接一單賠一單</div>'
        : '<div style="color:#a8a29e;font-size:11px;">淡季本來就空著，這些幾乎都是純增量。</div>');
  }

  ['lsRooms', 'lsCut', 'lsNights', 'lsOrders', 'lsVar'].forEach(function (id) {
    var el = $(id);
    if (el) el.addEventListener('input', recalc);
  });
  if ($('lsRooms')) $('lsRooms').addEventListener('change', recalc);
  recalc();
}

function loadFinanceStats() {
  const yearEl = document.getElementById('financeYear');
  if (yearEl && !yearEl.options.length) {
    const y = new Date().getFullYear();
    for (let i = y - 2; i <= y + 1; i++) {
      const opt = document.createElement('option');
      opt.value = i;
      opt.textContent = i + '年';
      if (i === y) opt.selected = true;
      yearEl.appendChild(opt);
    }
  }
  const year = yearEl ? parseInt(yearEl.value, 10) : new Date().getFullYear();
  const monthEl = document.getElementById('financeMonth');
  const month = monthEl ? parseInt(monthEl.value, 10) : 0;

  // 期間徽章：清楚標示「全年」還是「單月」，避免兩者搞混
  var badge = document.getElementById('financePeriodBadge');
  if (badge) badge.textContent = month ? (year + ' 年 ' + month + ' 月') : (year + ' 全年');

  var chartBox = document.getElementById('financeYearChart');

  // 切年/月「立即回饋」：先把淨利標成計算中、走勢圖淡出，避免停在舊資料上像沒反應
  var snEl = document.getElementById('statNetIncome');
  if (snEl) snEl.textContent = '計算中…';

  if (month === 0) {
    // 全年模式：detailed 一次拿回 summary（填卡片）＋ monthly（畫走勢圖），不另開 endpoint
    if (chartBox) { chartBox.classList.remove('hidden'); chartBox.style.transition = 'opacity .15s'; chartBox.style.opacity = '0.4'; }
    _nfyFetch('GET', '/api/admin/finance/detailed?year=' + year + '&month=0')
      .then(function (result) {
        if (chartBox) chartBox.style.opacity = '';
        if (!result || !result.success) {
          if (snEl) snEl.textContent = '—';
          return;
        }
        _fillFinanceCards(result.summary || {});
        _renderFinanceYearChart(result.monthly || [], result.annualTarget);
        _showCrossMonthHint(null); // 全年模式不需要（年度總額不受跨月影響）
      })
      .catch(function () {
        if (chartBox) chartBox.style.opacity = '';
        if (snEl) snEl.textContent = '載入失敗';
      });
  } else {
    // 單月模式：輕量 endpoint，收起走勢圖
    if (chartBox) chartBox.classList.add('hidden');
    _nfyFetch('GET', '/api/admin/finance?year=' + year + '&month=' + month)
      .then(function (result) {
        if (!result || !result.success) {
          if (snEl) snEl.textContent = '—';
          return;
        }
        _fillFinanceCards(result);
        _showCrossMonthHint(result); // 跨月單透明化：整筆計入住月，這裡標出來
      })
      .catch(function () {
        if (snEl) snEl.textContent = '載入失敗';
      });
  }

  // 待結清款項提醒（房務＋行程，以選定年份計算）
  _renderPendingSettle(year);
}

// 跨月單提示：入退房不同月的單整筆計入住月（口徑拍板），單月報表標出筆數金額供閱讀參考
function _showCrossMonthHint(summary) {
  var badge = document.getElementById('financePeriodBadge');
  if (!badge) return;
  var el = document.getElementById('crossMonthHint');
  if (!el) {
    el = document.createElement('span');
    el.id = 'crossMonthHint';
    el.style.cssText = 'margin-left:10px;font-size:11px;color:#a98b5a;letter-spacing:0.04em;';
    badge.parentNode.insertBefore(el, badge.nextSibling);
  }
  el.textContent = (summary && summary.crossMonthCount > 0)
    ? '含 ' + summary.crossMonthCount + ' 筆跨月單（NT$ ' + Number(summary.crossMonthAmount || 0).toLocaleString() + ' 整筆計本月）'
    : '';
}

// 首頁「待結清款項」：彙總該年「有活動但未結清」的房務月份＋行程月份；都沒有就隱藏
function _renderPendingSettle(year) {
  var box = document.getElementById('pendingSettleNotice');
  if (!box) return;
  var ntk = function (n) { return 'NT$ ' + (Number(n) || 0).toLocaleString(); };
  var mlabel = function (mk) { return parseInt(String(mk).slice(5, 7), 10) + ' 月'; };
  Promise.all([
    _nfyFetch('GET', '/api/hk/summary').catch(function () { return null; }),
    _nfyFetch('GET', '/api/admin/addon-summary?year=' + year).catch(function () { return null; }),
    _nfyFetch('GET', '/api/admin/addon-report?month=' + year).catch(function () { return null; })
  ]).then(function (r) {
    var yPrefix = String(year) + '-';
    var hk = ((r[0] && r[0].months) || []).filter(function (m) {
      return m.monthKey && m.monthKey.indexOf(yPrefix) === 0 && (m.total || 0) > 0 && !m.isSettled;
    });
    var addon = ((r[1] && r[1].months) || []).filter(function (m) {
      return (m.totalCount || 0) > 0 && !m.isSettled;
    });
    // 行程代收「還沒跟客人收」的逐筆（誰漏收）
    var uncollected = ((r[2] && r[2].orders) || []).filter(function (o) {
      return !o.addonCollected && (o.addonAmount || 0) > 0;
    });
    // 房間尾款「已退房卻還沒結」的逐筆：status=已付訂 且退房日已過、尾款>0（真的漏收，未來訂單不算）
    var todayStr = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    var roomOverdue = (typeof allOrders !== 'undefined' ? allOrders : []).filter(function (o) {
      return o.status === '已付訂' && (o.remainingBalance || 0) > 0 && o.checkOut && o.checkOut < todayStr;
    });
    // 已付訂卻沒收到訂金：客人口頭確定、手動改成已付訂但 paidDeposit=0 → 抓出來提醒去收訂金
    var depositUnpaid = (typeof allOrders !== 'undefined' ? allOrders : []).filter(function (o) {
      return o.status === '已付訂' && (Number(o.paidDeposit) || 0) === 0;
    });
    // 待退款：取消＋有付訂金＋還沒退（refundedAt 空）→ 別忘了退錢給客人。
    // 應退＝訂金−取消手續費（沒收的部分留給民宿），手續費未填時視為 0（多數情況不收）
    var refundPending = (typeof allOrders !== 'undefined' ? allOrders : []).filter(function (o) {
      return o.status === '取消' && (Number(o.paidDeposit) || 0) > 0 && !o.refundedAt
        && (Number(o.paidDeposit) || 0) > (Number(o.cancellationFee) || 0);
    });
    if (!hk.length && !addon.length && !uncollected.length && !roomOverdue.length && !depositUnpaid.length && !refundPending.length) { box.classList.add('hidden'); box.innerHTML = ''; return; }

    var html = '<div style="background:#f7f2ea;border:1px solid #e6dcc8;border-radius:14px;padding:14px 18px;">' +
      '<div class="text-[10px] tracking-[0.25em] uppercase mb-2" style="color:#a98b5a;">待收／待結清款項</div>';
    if (refundPending.length) {
      var rpTotal = refundPending.reduce(function (s, o) {
        return s + Math.max(0, (Number(o.paidDeposit) || 0) - (Number(o.cancellationFee) || 0));
      }, 0);
      html += '<div class="mb-1.5" style="font-size:13px;color:#a04a40;font-weight:500;">⚠ 待退款（取消後未退訂金）：' +
        refundPending.map(function (o) {
          return '<a href="#" data-action="viewOrder" data-order-id="' + o.orderID + '" style="color:#a04a40;text-decoration:underline;">' + (o.name || o.orderID) + '</a>';
        }).join('、') +
        ' · 應退 ' + ntk(rpTotal) + '</div>';
    }
    if (depositUnpaid.length) {
      html += '<div class="mb-1.5" style="font-size:13px;color:#5b5247;">已付訂·未收訂金：' +
        depositUnpaid.map(function (o) {
          return '<a href="#" data-action="viewOrder" data-order-id="' + o.orderID + '" style="color:#b06a3a;text-decoration:underline;">' + (o.name || o.orderID) + '</a>';
        }).join('、') +
        ' · ' + depositUnpaid.length + ' 筆（確認過但訂金 0）</div>';
    }
    if (roomOverdue.length) {
      var roTotal = roomOverdue.reduce(function (s, o) { return s + (o.remainingBalance || 0); }, 0);
      html += '<div class="mb-1.5" style="font-size:13px;color:#5b5247;">房間尾款（已退房未結）：' +
        roomOverdue.map(function (o) {
          return '<a href="#" data-action="viewOrder" data-order-id="' + o.orderID + '" style="color:#b06a3a;text-decoration:underline;">' + (o.name || o.orderID) + '</a>';
        }).join('、') +
        ' 還沒收 · ' + ntk(roTotal) + '</div>';
    }
    if (uncollected.length) {
      var unTotal = uncollected.reduce(function (s, o) { return s + (o.addonAmount || 0); }, 0);
      html += '<div class="mb-1.5" style="font-size:13px;color:#5b5247;">行程代收（跟客人收）：' +
        uncollected.map(function (o) {
          return '<a href="#" data-action="viewOrder" data-order-id="' + o.orderID + '" style="color:#b06a3a;text-decoration:underline;">' + (o.name || o.orderID) + '</a>';
        }).join('、') +
        ' 還沒收 · ' + ntk(unTotal) + '</div>';
    }
    if (hk.length) {
      var hkTotal = hk.reduce(function (s, m) { return s + (m.total || 0); }, 0);
      html += '<div class="mb-1.5" style="font-size:13px;color:#5b5247;">房務（清潔）：' +
        hk.map(function (m) { return '<a href="#" data-settle="hk" data-month="' + m.monthKey + '" style="color:#8a6a2a;text-decoration:underline;">' + mlabel(m.monthKey) + '</a>'; }).join('、') +
        ' 待結算 · ' + ntk(hkTotal) + '</div>';
    }
    if (addon.length) {
      // 待結清＝旅行社未結，這時手上還握著「代收款」(totalAmount)；成本(addonCost)可能還沒 key，
      // 所以顯示代收金額才反映實際待結清的錢，不會因成本未填而顯示 0。
      var adTotal = addon.reduce(function (s, m) { return s + (m.totalAmount || 0); }, 0);
      html += '<div style="font-size:13px;color:#5b5247;">行程（旅行社）：' +
        addon.map(function (m) { return '<a href="#" data-settle="addon" data-month="' + m.month + '" style="color:#8a6a2a;text-decoration:underline;">' + mlabel(m.month) + '</a>'; }).join('、') +
        ' 待結清 · 代收 ' + ntk(adTotal) + '</div>';
    }
    html += '</div>';
    box.innerHTML = html;
    box.classList.remove('hidden');
    box.querySelectorAll('a[data-settle]').forEach(function (a) {
      a.addEventListener('click', function (e) {
        e.preventDefault();
        var mk = a.getAttribute('data-month');
        if (a.getAttribute('data-settle') === 'hk') openHkCostModal(mk);
        else openAddonCostModal(mk);
      });
    });
    // 逐筆訂單連結（行程代收未收、房間尾款已退房未結）→ 開訂單明細，可勾「已收」後存檔
    box.querySelectorAll('a[data-action="viewOrder"]').forEach(function (a) {
      a.addEventListener('click', function (e) {
        e.preventDefault();
        viewOrder(a.getAttribute('data-order-id'));
      });
    });
  });
}

// ── 房務清潔費月報 ─────────────────────────────────────────────────────────
function renderHkReport(data, mk, contentEl, badgeEl, opts) {
  var s       = data.summary || {};
  var orders  = data.orders  || [];
  var extras  = data.extras  || [];
  var settled = data.isSettled;
  // 財務 modal 自己有結算/解除結算按鈕（hkModalActions），這裡就不再畫一顆月結鈕，避免重複
  var hideSettleAction = !!(opts && opts.hideSettleAction);

  // status badge
  if (badgeEl) {
    if (settled) {
      badgeEl.innerHTML = '<span style="display:inline-block;padding:3px 10px;border-radius:20px;font-size:10px;letter-spacing:0.12em;background:rgba(164,181,197,0.22);color:#2a4258;">已結算</span>';
    } else if (s.filledCount === s.totalOrders && s.totalOrders > 0) {
      badgeEl.innerHTML = '<span style="display:inline-block;padding:3px 10px;border-radius:20px;font-size:10px;letter-spacing:0.12em;background:#f5ecd5;color:#8a6a2a;">已填完 · 待月結</span>';
    } else {
      badgeEl.innerHTML = '<span style="display:inline-block;padding:3px 10px;border-radius:20px;font-size:10px;letter-spacing:0.12em;background:#f2efeb;color:#8a7a6a;">待填寫 ' + (s.filledCount||0) + '/' + (s.totalOrders||0) + '</span>';
    }
  }

  var nt = function(n) { return 'NT$ ' + (n||0).toLocaleString(); };

  var html = '';

  // 摘要數字
  html += '<div class="grid grid-cols-3 gap-4 mb-5">';
  html += '<div class="bg-stone-50/60 rounded-xl p-4 text-center">';
  html += '<div class="text-[10px] text-stone-400 tracking-[0.2em] uppercase mb-1">預估費用</div>';
  html += '<div class="garamond text-lg font-light text-stone-600">' + nt(s.estimateTotal) + '</div>';
  html += '</div>';
  html += '<div class="bg-stone-50/60 rounded-xl p-4 text-center">';
  html += '<div class="text-[10px] text-stone-400 tracking-[0.2em] uppercase mb-1">實填金額</div>';
  html += '<div class="garamond text-lg font-light text-stone-700">' + nt(s.actualTotal) + '</div>';
  html += '</div>';
  var diff = (s.actualTotal||0) - (s.estimateTotal||0);
  // diff > 0 超支 → highlight 茜紅；diff < 0 省錢 → accent 深奶茶；持平 → muted
  var diffColor = diff > 0 ? 'var(--highlight)' : diff < 0 ? 'var(--accent)' : '#8a7a6a';
  html += '<div class="bg-stone-50/60 rounded-xl p-4 text-center">';
  html += '<div class="text-[10px] text-stone-400 tracking-[0.2em] uppercase mb-1">差異</div>';
  html += '<div class="garamond text-lg font-light" style="color:' + diffColor + '">' + (diff >= 0 ? '+' : '') + (diff||0).toLocaleString() + '</div>';
  html += '</div>';
  html += '</div>';

  // 訂單明細
  if (!orders.length) {
    html += '<div class="text-stone-400 text-xs text-center py-4 tracking-widest">本月無退房訂單</div>';
  } else {
    html += '<div class="mb-4">';
    html += '<div class="text-[10px] text-stone-400 tracking-[0.3em] uppercase mb-3">退房訂單明細</div>';
    html += '<div class="space-y-2">';
    orders.forEach(function(o) {
      var hasCost = o.cost && o.cost.amount != null;
      var datePart = (o.checkOut || '').slice(5).replace('-', '/');
      var rowBg = hasCost ? '' : 'background:rgba(184,121,90,0.04);border:1px solid rgba(184,121,90,0.12);';
      html += '<div style="display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:10px;' + rowBg + '">';
      // 狀態圓點
      html += '<div style="width:6px;height:6px;border-radius:50%;flex-shrink:0;background:' + (hasCost ? '#80b880' : '#e0b880') + '"></div>';
      // 日期
      html += '<div style="min-width:42px;font-family:\'Cormorant Garamond\',serif;font-size:15px;color:#8a7a6a;">' + datePart + '</div>';
      // 姓名（可點開訂單）＋ 間數 ＋ 兩種留言：
      //   housekeepingNote = 你留給房務的提醒；cost.note = 房務填金額時寫的話。
      //   以前的房務管理頁看得到這些，改版時掉了，沒有留言就看不出那個月為什麼貴。
      html += '<div style="flex:1;min-width:0;text-align:left;">';
      html += '<a href="#" data-hk-order="' + escapeHtml(o.orderID) + '" style="font-size:12px;color:#8a6a3a;text-decoration:underline;">' + escapeHtml(o.name || o.orderID) + '</a>';
      if (o.housekeepingNote) {
        html += '<div style="font-size:10px;color:#8a7a6a;margin-top:2px;line-height:1.4;">給房務：' + escapeHtml(o.housekeepingNote) + '</div>';
      }
      if (o.cost && o.cost.note) {
        html += '<div style="font-size:10px;color:#3f6b4a;margin-top:2px;line-height:1.4;">房務留言：' + escapeHtml(o.cost.note) + '</div>';
      }
      html += '</div>';
      html += '<div style="font-size:11px;color:#8a7a6a;min-width:30px;text-align:right;">' + (o.rooms||'—') + ' 間</div>';
      // 預估
      html += '<div style="min-width:68px;text-align:right;">';
      html += '<div style="font-size:10px;color:#b0a090;letter-spacing:0.05em;">預 ' + (o.estimate||0).toLocaleString() + '</div>';
      if (hasCost) {
        html += '<div style="font-size:13px;font-family:\'Cormorant Garamond\',serif;color:#1a1210;font-weight:300;">實 ' + (o.cost.amount||0).toLocaleString() + '</div>';
      } else {
        html += '<div style="font-size:11px;color:#b8795a;letter-spacing:0.08em;">未填</div>';
      }
      html += '</div>';
      html += '</div>';
    });
    html += '</div></div>';
  }

  // 其他雜項
  if (extras.length) {
    html += '<div class="mb-4">';
    html += '<div class="text-[10px] text-stone-400 tracking-[0.3em] uppercase mb-3">其他項目</div>';
    html += '<div class="space-y-2">';
    extras.forEach(function(e) {
      html += '<div style="display:flex;align-items:center;gap:10px;padding:8px 12px;border-radius:10px;background:#f8f5ef;">';
      html += '<div style="flex:1;font-size:12px;color:#1a1210;">' + escapeHtml(e.description||'') + '</div>';
      html += '<div style="font-size:11px;color:#8a7a6a;letter-spacing:0.05em;">' + (e.source==='admin'?'後台':'房務') + '</div>';
      html += '<div style="font-size:13px;font-family:\'Cormorant Garamond\',serif;color:#1a1210;min-width:64px;text-align:right;">NT$ ' + (e.amount||0).toLocaleString() + '</div>';
      if (!settled) {
        html += '<button data-hk-del-extra="' + e.id + '" data-hk-del-month="' + mk + '" style="all:unset;cursor:pointer;color:#c0a090;font-size:14px;padding:0 4px;" title="刪除">×</button>';
      }
      html += '</div>';
    });
    html += '</div></div>';
  }

  // 操作按鈕（先組好內容，沒內容就不畫外框，避免空白分隔線）
  var actionBtns = '';
  if (!settled) {
    // 新增雜項
    actionBtns += '<button id="hkAddExtraBtn" style="all:unset;cursor:pointer;padding:8px 16px;border:1px solid rgba(181,171,160,0.4);border-radius:20px;font-size:11px;letter-spacing:0.12em;color:#8a7a6a;">＋ 新增雜項</button>';
    // 月結按鈕（modal 模式交給 hkModalActions，不重複畫）
    if (!hideSettleAction && s.filledCount === s.totalOrders && s.totalOrders > 0) {
      actionBtns += '<button id="hkSettleBtn" data-hk-settle-month="' + mk + '" style="all:unset;cursor:pointer;padding:8px 20px;background:#8a7868;border-radius:20px;font-size:11px;letter-spacing:0.12em;color:#f8f5ef;">月結確認</button>';
    }
  } else if (data.settledAt && !hideSettleAction) {
    actionBtns += '<span style="font-size:11px;color:#8a7a6a;letter-spacing:0.1em;">已於 ' + (data.settledAt||'').slice(0,10) + ' 月結</span>';
  }
  if (actionBtns) {
    html += '<div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:16px;padding-top:16px;border-top:1px solid rgba(181,171,160,0.15);">' + actionBtns + '</div>';
  }

  // 新增雜項 inline form（hidden by default）
  html += '<div id="hkExtraForm" style="display:none;margin-top:14px;padding:14px 16px;background:#f8f5ef;border-radius:12px;">';
  html += '<div style="font-size:10px;letter-spacing:0.2em;color:#8a7a6a;margin-bottom:10px;text-transform:uppercase;">新增其他費用</div>';
  html += '<div style="display:flex;gap:8px;flex-wrap:wrap;">';
  html += '<input id="hkExtraDesc" type="text" placeholder="說明（如：備品補充）" style="flex:2;min-width:140px;border:1px solid rgba(181,171,160,0.4);border-radius:8px;padding:7px 10px;font-size:12px;background:#fff;" />';
  html += '<input id="hkExtraAmt" type="number" placeholder="金額" min="0" style="flex:1;min-width:80px;border:1px solid rgba(181,171,160,0.4);border-radius:8px;padding:7px 10px;font-size:12px;background:#fff;" />';
  html += '<button id="hkExtraSubmit" data-hk-extra-month="' + mk + '" style="all:unset;cursor:pointer;padding:7px 16px;background:#a89684;border-radius:8px;font-size:11px;letter-spacing:0.1em;color:#f8f5ef;">新增</button>';
  html += '<button id="hkExtraCancel" style="all:unset;cursor:pointer;padding:7px 12px;font-size:11px;color:#8a7a6a;">取消</button>';
  html += '</div>';
  html += '</div>';

  contentEl.innerHTML = html;

  // 訂單連結 → 開訂單視窗（疊在房務明細上面，關掉就回到這裡）
  contentEl.querySelectorAll('a[data-hk-order]').forEach(function (a) {
    a.addEventListener('click', function (e) {
      e.preventDefault();
      viewOrder(a.getAttribute('data-hk-order'));
    });
  });

  // 新增雜項 toggle
  var addBtn = document.getElementById('hkAddExtraBtn');
  if (addBtn) {
    addBtn.addEventListener('click', function() {
      var form = document.getElementById('hkExtraForm');
      if (form) { form.style.display = form.style.display === 'none' ? 'block' : 'none'; }
    });
  }
  var cancelBtn = document.getElementById('hkExtraCancel');
  if (cancelBtn) {
    cancelBtn.addEventListener('click', function() {
      var form = document.getElementById('hkExtraForm');
      if (form) form.style.display = 'none';
    });
  }
  // 新增雜項 submit
  var submitBtn = document.getElementById('hkExtraSubmit');
  if (submitBtn) {
    submitBtn.addEventListener('click', function() {
      var month = submitBtn.dataset.hkExtraMonth;
      var desc = (document.getElementById('hkExtraDesc') || {}).value || '';
      var amt = parseFloat((document.getElementById('hkExtraAmt') || {}).value || '');
      if (!desc.trim() || isNaN(amt) || amt < 0) return;
      _nfyFetch('POST', '/api/hk/extras', { month: month, description: desc.trim(), amount: amt })
        .then(function(r) {
          if (r && r.success) { _hkDetailReload(month); }
        });
    });
  }
  // 月結
  var settleBtn = document.getElementById('hkSettleBtn');
  if (settleBtn) {
    settleBtn.addEventListener('click', function() {
      var m = settleBtn.dataset.hkSettleMonth;
      if (!confirm('確認對 ' + m + ' 進行月結？月結後無法修改清潔費。')) return;
      _nfyFetch('POST', '/api/hk/settle', { month: m })
        .then(function(r) {
          if (r && r.success) { _hkDetailReload(m); }
        });
    });
  }

  // 刪除雜項（事件委派）
  contentEl.addEventListener('click', function(e) {
    var btn = e.target.closest('[data-hk-del-extra]');
    if (!btn) return;
    var id = btn.dataset.hkDelExtra;
    var m  = btn.dataset.hkDelMonth;
    if (!confirm('刪除這筆雜項？')) return;
    _nfyFetch('DELETE', '/api/hk/extras/' + id)
      .then(function(r) {
        if (r && r.success) { _hkDetailReload(m); }
      });
  }, { once: true });
}

function _hkDetailReload(monthKey) {
  loadHkFinanceLine(monthKey);
  // 重新展開明細
  var contentEl = document.getElementById('hkCostDetailContent');
  var detailEl  = document.getElementById('hkCostDetail');
  if (!contentEl || !detailEl) return;
  detailEl.style.display = 'block';
  _hkDetailOpen = true;
  contentEl.innerHTML = '<div class="text-stone-400 text-xs text-center py-4 tracking-widest">載入中…</div>';
  _nfyFetch('GET', '/api/hk/report?month=' + monthKey)
    .then(function(data) {
      if (!data || !data.success) { contentEl.innerHTML = '<div class="text-stone-400 text-xs text-center py-4">載入失敗</div>'; return; }
      renderHkReport(data, monthKey, contentEl, { innerHTML: '' });
    });
}

function filterOrders() {
  const statusFilter = document.getElementById('filterStatus').value;
  const searchText = document.getElementById('searchInput').value.trim().toLowerCase();
  let filtered = allOrders;
  // 有打字搜尋時：忽略狀態 filter，全局搜尋（這樣找「入住中(已付訂)」訂單時，
  //                                   不必先猜對方目前狀態才能搜到）
  // 沒打字時：照狀態 filter 顯示
  if (searchText) {
    filtered = allOrders.filter(
      (o) =>
        (o.orderID || '').toLowerCase().includes(searchText) ||
        (o.name || '').toLowerCase().includes(searchText) ||
        (o.phone || '').includes(searchText)
    );
  } else if (statusFilter) {
    filtered = filtered.filter((o) => o.status === statusFilter);
  }
  // 預設排序：即將入住優先（未來升序），過去日期降序排後面
  const todayStr = new Date().toISOString().split('T')[0];
  const upcoming = filtered
    .filter((o) => (o.checkIn || '') >= todayStr)
    .sort((a, b) => new Date(a.checkIn || 0) - new Date(b.checkIn || 0));
  const past = filtered
    .filter((o) => (o.checkIn || '') < todayStr)
    .sort((a, b) => new Date(b.checkIn || 0) - new Date(a.checkIn || 0));
  _filteredOrders = [...upcoming, ...past];
  _currentPage = 1; // 篩選條件變動時回到第 1 頁
  document.getElementById('totalCount').textContent = String(_filteredOrders.length);
  var hintEl = document.getElementById('orderRainExtraHint');
  if (hintEl) hintEl.textContent = '';
  _renderCurrentPage();
}

function _renderCurrentPage() {
  const total = _filteredOrders.length;
  const totalPages = Math.ceil(total / PAGE_SIZE) || 1;
  if (_currentPage > totalPages) _currentPage = totalPages;
  const start = (_currentPage - 1) * PAGE_SIZE;
  renderOrderTable(_filteredOrders.slice(start, start + PAGE_SIZE));
  // 分頁列
  const pEl = document.getElementById('orderPagination');
  if (!pEl) return;
  if (total <= PAGE_SIZE) { pEl.innerHTML = ''; return; }
  pEl.innerHTML = `
    <div class="flex items-center justify-between mt-5 pt-4 border-t border-stone-100 text-sm text-stone-400">
      <button data-action="changePage" data-page="${_currentPage - 1}"
        ${_currentPage <= 1 ? 'disabled' : ''}
        class="px-4 py-1.5 rounded-lg border border-stone-200 disabled:opacity-30 hover:text-stone-700 transition text-xs tracking-wider">
        ← 上一頁
      </button>
      <span class="text-xs tracking-widest">${_currentPage} / ${totalPages} 頁&ensp;·&ensp;共 ${total} 組</span>
      <button data-action="changePage" data-page="${_currentPage + 1}"
        ${_currentPage >= totalPages ? 'disabled' : ''}
        class="px-4 py-1.5 rounded-lg border border-stone-200 disabled:opacity-30 hover:text-stone-700 transition text-xs tracking-wider">
        下一頁 →
      </button>
    </div>`;
}

function _changePage(page) {
  const totalPages = Math.ceil(_filteredOrders.length / PAGE_SIZE) || 1;
  if (page < 1 || page > totalPages) return;
  _currentPage = page;
  _renderCurrentPage();
  // 捲回訂單表頂端
  var tableEl = document.getElementById('orderTableBody');
  if (tableEl) tableEl.closest('table').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function fetchBookingCalendarAndRender() {
  try {
    if (!window._bookingCalNavBound) {
      window._bookingCalNavBound = true;
      var prevBtn = document.getElementById('bookingCalPrev');
      var nextBtn = document.getElementById('bookingCalNext');
      if (prevBtn) prevBtn.addEventListener('click', function (e) { e.stopPropagation(); prevBookingMonth(); });
      if (nextBtn) nextBtn.addEventListener('click', function (e) { e.stopPropagation(); nextBookingMonth(); });
    }
    renderBookingCalendar();
  } catch (e) {
    console.error(e);
  }
}
function getBookingCalDateStr(date) {
  return (
    date.getFullYear() +
    '-' +
    String(date.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(date.getDate()).padStart(2, '0')
  );
}
function prevBookingMonth() {
  var prev = new Date(
    bookingCalCurrentMonth.getFullYear(),
    bookingCalCurrentMonth.getMonth() - 1,
    1
  );
  // 可回看過去（檢視舊訂單），下限到去年初；新訂房仍以未來月份為主
  if (prev.getFullYear() >= new Date().getFullYear() - 1) {
    bookingCalCurrentMonth = prev;
    renderBookingCalendar();
  }
}
function nextBookingMonth() {
  var next = new Date(
    bookingCalCurrentMonth.getFullYear(),
    bookingCalCurrentMonth.getMonth() + 1,
    1
  );
  if (next.getFullYear() <= new Date().getFullYear() + 1) {
    bookingCalCurrentMonth = next;
    renderBookingCalendar();
  }
}
function renderBookingCalendar() {
  var monthMainEl = document.getElementById('bookingCalMonthMain');
  var yearEl = document.getElementById('bookingCalYear');
  var gridEl = document.getElementById('bookingCalGrid');
  if (!monthMainEl || !yearEl || !gridEl) return;
  var year = bookingCalCurrentMonth.getFullYear(),
    month = bookingCalCurrentMonth.getMonth();
  var monthNames = MONTHS_HK; // 共用同一份中文月份
  monthMainEl.textContent = monthNames[month];
  yearEl.textContent = String(year);
  var startDayOfWeek = new Date(year, month, 1).getDay(),
    daysInMonth = new Date(year, month + 1, 0).getDate();
  var totalCells = Math.ceil((startDayOfWeek + daysInMonth) / 7) * 7;
  var todayStr = getBookingCalDateStr(new Date()),
    todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  var validStatuses = ['洽談中', '已付訂', '完成'];
  function ordersOnDate(ds) {
    return allOrders.filter(function (o) {
      return validStatuses.includes(o.status) && ds >= o.checkIn && ds < o.checkOut;
    });
  }
  // 退房日（checkOut === ds）且狀態有效
  function checkoutOrdersOnDate(ds) {
    return allOrders.filter(function (o) {
      return validStatuses.includes(o.status) && o.checkOut === ds;
    });
  }
  var html = '';
  for (var i = 0; i < totalCells; i++) {
    var dayNumber = i - startDayOfWeek + 1;
    if (dayNumber < 1 || dayNumber > daysInMonth) {
      html += '<div class="cal-day empty"></div>';
      continue;
    }
    var date = new Date(year, month, dayNumber),
      dateStr = getBookingCalDateStr(date);
    var past = date < todayStart,
      today = dateStr === todayStr;
    var ords = ordersOnDate(dateStr);
    var checkoutOrds = checkoutOrdersOnDate(dateStr);
    // 「已付訂 / 完成」皆視為已成立訂單；過去日期大多是 完成（cron 自動轉），
    // 沒納入會導致歷史月份的色塊和名字消失
    var isConfirmed = function (o) { return o.status === '已付訂' || o.status === '完成'; };
    var isCheckinDay  = ords.some(function (o) { return o.checkIn === dateStr && isConfirmed(o); });
    var isCheckoutDay = checkoutOrds.some(isConfirmed);
    var isPendingIn   = ords.some(function (o) { return o.checkIn === dateStr && o.status === '洽談中'; });
    var isPendingOut  = checkoutOrds.some(function (o) { return o.status === '洽談中'; });
    var hasAnyConfirmed = ords.some(isConfirmed);
    var hasAnyPending   = ords.some(function (o) { return o.status === '洽談中'; });

    // 判斷色彩類別（退+入 > 純退 > 純入 > 住中 > 洽談中）
    // Admin 端：過去日期也套狀態色，方便查歷史訂單
    var classes = 'cal-day';
    if (past) classes += ' past';
    if (today) classes += ' today';

    if (isCheckinDay && isCheckoutDay) classes += ' both-day';
    else if (isCheckoutDay)            classes += ' checkout-day';
    else if (isCheckinDay)             classes += ' checkin-day';
    else if (hasAnyConfirmed)          classes += ' booked';
    else if (isPendingIn || isPendingOut || hasAnyPending) classes += ' pending';
    else if (!past)                    classes += ' free';

    // 名字「只放入住那天」— 退房 / 入住中 / 退+入 都不再印名字 → 視覺乾淨
    // 退+入同天：只放新到（入住）那位
    var inNames = [];
    ords.forEach(function (o) {
      if (o.checkIn === dateStr && isConfirmed(o)) {
        var n = (o.name||'').trim(); if (n) inNames.push(n);
      }
    });
    // 洽談中 fallback：純洽談中的日子才印名字（依舊只在 checkin 那天）
    if (!inNames.length) {
      ords.forEach(function(o) {
        if (o.checkIn === dateStr && o.status === '洽談中') {
          var n = (o.name||'').trim(); if (n) inNames.push(n);
        }
      });
    }

    var eventsHtml = '';
    var isBothDay = classes.indexOf('both-day') >= 0;
    var ciColor = isBothDay ? '#2a0a08'
                : (classes.indexOf('pending') >= 0 ? '#5a2828' : '#3a3028');
    if (inNames.length) {
      eventsHtml += '<div class="cal-day-names" style="color:' + ciColor + ';">' +
        escapeHtml(inNames[0]) + (inNames.length > 1 ? '…' : '') + '</div>';
    }

    html +=
      '<div class="' + classes + '" data-date="' + dateStr +
      '" data-action="showBookingDayInfo">' +
      '<span class="cal-day-num">' + dayNumber + '</span>' +
      eventsHtml +
      '</div>';
  }
  gridEl.innerHTML = html;
  renderFreeWindows();
}

// ── 計算近期可訂空檔（從日曆當前月份起往後 90 天）────────────────
function renderFreeWindows() {
  var panel = document.getElementById('freeWindowsList');
  if (!panel) return;
  // 重新計算時若 modal 已開，自動更新內容（無需關閉重開）
  var validStatuses = ['洽談中', '已付訂', '完成'];
  var bookedIntervals = allOrders
    .filter(function (o) { return validStatuses.includes(o.status); })
    .map(function (o) { return { s: o.checkIn, e: o.checkOut }; })
    .sort(function (a, b) { return a.s < b.s ? -1 : 1; });

  var nowTW = new Date(Date.now() + 8 * 60 * 60 * 1000);
  var todayStr = nowTW.toISOString().slice(0, 10);

  // 起算點：日曆當前月份的第一天（若已過今天，以今天為準）
  var calStart = new Date(bookingCalCurrentMonth.getFullYear(), bookingCalCurrentMonth.getMonth(), 1);
  var calStartStr = calStart.toISOString().slice(0, 10);
  var windows = [];

  // 找出 [cursor, next_booking_start) 的空隙
  var cursor = calStartStr > todayStr ? calStartStr : todayStr;
  var endLimit = new Date(calStart);
  endLimit.setDate(endLimit.getDate() + 90);
  var endLimitStr = endLimit.toISOString().slice(0, 10);

  for (var i = 0; i <= bookedIntervals.length; i++) {
    var next = bookedIntervals[i];
    var winEnd = (next && next.s < endLimitStr) ? next.s : endLimitStr;
    if (winEnd > cursor) {
      var ds = new Date(cursor + 'T00:00:00');
      var de = new Date(winEnd + 'T00:00:00');
      var nights = Math.round((de - ds) / 86400000);
      if (nights >= 2) {
        windows.push({ from: cursor, to: winEnd, nights: nights });
      }
    }
    if (!next || next.s >= endLimitStr) break;
    cursor = next.e > cursor ? next.e : cursor;
  }

  if (!windows.length) {
    panel.textContent = '未來 90 天已全數被預訂';
    return;
  }

  panel.innerHTML = windows.slice(0, 6).map(function (w) {
    var fromParts = w.from.split('-');
    var toParts = w.to.split('-');
    var fromLabel = fromParts[1] + '/' + fromParts[2];
    var toLabel = toParts[1] + '/' + toParts[2];
    var nightsText = w.nights + ' 晚';
    return '<div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;padding:4px 0;border-bottom:1px solid rgba(181,171,160,0.12);">' +
      '<span>' + fromLabel + ' — ' + toLabel + '</span>' +
      '<span style="font-size:10px;color:var(--muted);letter-spacing:0.1em;">' + nightsText + '</span>' +
      '</div>';
  }).join('');
}

function escapeHtml(str) {
  var div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}
function showBookingDayInfo(dateStr) {
  var validStatuses = ['洽談中', '已付訂', '完成'];
  // 1. 主來源 allOrders；2. 補：hkCache 同月份的訂單（房務 tab 點擊用）
  var poolOrders = allOrders.slice();
  var mk = (dateStr || '').slice(0, 7);
  if (hkCache && hkCache[mk]) {
    var seenIds = {};
    poolOrders.forEach(function(o){ if (o && o.orderID) seenIds[String(o.orderID)] = true; });
    hkCache[mk].forEach(function(o) {
      if (o && o.orderID && !seenIds[String(o.orderID)]) poolOrders.push(o);
    });
  }
  // 包含該日住宿中 OR 當天退房的訂單
  var onThatDay = poolOrders.filter(function (o) {
    return validStatuses.includes(o.status) &&
      ((dateStr >= o.checkIn && dateStr < o.checkOut) || o.checkOut === dateStr);
  });
  var titleEl = document.getElementById('bookingCalDayPopoverTitle');
  var listEl = document.getElementById('bookingCalDayPopoverList');
  var popEl = document.getElementById('bookingCalDayPopover');
  if (!titleEl || !listEl || !popEl) return;

  var seen = {};
  var uniqueOrders = [];
  onThatDay.forEach(function (o) {
    var id = String(o.orderID || '').trim();
    var dedupeKey = id || [o.checkIn, o.checkOut, o.name || '', o.phone || ''].join('|');
    if (!seen[dedupeKey]) {
      seen[dedupeKey] = true;
      uniqueOrders.push(o);
    }
  });

  var parts = dateStr.split('-');
  var dateLabel = parts[1] + ' / ' + parts[2];
  var titleParts = uniqueOrders.map(function (o) {
    var tid = String(o.orderID || '').trim();
    return tid || '（無編號）';
  });
  titleEl.textContent =
    dateLabel + '　' + (uniqueOrders.length ? titleParts.join(' · ') : '無訂單');

  listEl.innerHTML = uniqueOrders.length
    ? uniqueOrders
        .map(function (o) {
          var nights = Math.ceil(
            (new Date(o.checkOut) - new Date(o.checkIn)) / 86400000
          );
          var remaining =
            o.remainingBalance != null && o.remainingBalance !== ''
              ? Number(o.remainingBalance)
              : Number(o.totalPrice || 0) - Number(o.paidDeposit || 0);
          var rooms = o.rooms || '—';
          var phone = o.phone || '—';
          var notes = String(o.notes || o.note || '').trim();
          var hkNote = String(o.housekeepingNote || '').trim();
          var oid = String(o.orderID || '').trim();
          var editBtn = oid
            ? '<button data-action="calPopoverViewOrder" data-order-id="' + escapeHtml(oid) + '" style="margin-top:10px;width:100%;padding:6px 0;border:1px solid rgba(181,171,160,0.4);border-radius:8px;background:rgba(255,255,255,0.7);font-size:11px;letter-spacing:0.1em;color:var(--ink);cursor:pointer;">編輯訂單</button>'
            : '';
          // 房務備注：直接在 popover 內 inline 編輯（不必跳完整訂單編輯）
          var hkEditor = oid
            ? '<div style="margin-top:8px;padding-top:8px;border-top:1px solid rgba(181,171,160,0.12);">' +
                '<span style="font-size:10px;letter-spacing:0.12em;opacity:0.75;">房務備注</span>' +
                '<textarea data-hk-note-id="' + escapeHtml(oid) + '" rows="2" placeholder="留給房務的話…" ' +
                  'style="display:block;width:100%;margin-top:4px;padding:6px 8px;border:1px solid rgba(181,171,160,0.35);border-radius:6px;background:#fff;font-family:inherit;font-size:11px;color:var(--ink);resize:vertical;box-sizing:border-box;">' +
                  escapeHtml(hkNote) +
                '</textarea>' +
                '<button data-action="saveHkNote" data-order-id="' + escapeHtml(oid) + '" ' +
                  'style="margin-top:6px;padding:5px 14px;background:#a89684;color:#f8f5ef;border:none;border-radius:6px;font-size:10px;letter-spacing:0.12em;cursor:pointer;">儲存備注</button>' +
              '</div>'
            : '';
          return (
            '<div style="padding: 10px 0; border-bottom: 1px solid rgba(181,171,160,0.15);">' +
            '<div style="font-size:13px;color:var(--ink);font-weight:400;margin-bottom:6px;">' +
            escapeHtml(o.name || '—') +
            '</div>' +
            '<div style="font-size:11px;color:var(--muted);line-height:1.85;">' +
            '<div>入住 ' + escapeHtml(o.checkIn || '—') +
            ' → 退房 ' + escapeHtml(o.checkOut || '—') +
            '（' + nights + ' 晚）</div>' +
            '<div>' +
            escapeHtml(phone) +
            '　' +
            escapeHtml(String(rooms)) +
            ' 間</div>' +
            '<div>尾款 NT$ ' +
            remaining.toLocaleString() +
            '</div>' +
            '<div style="margin-top:8px;padding-top:6px;border-top:1px solid rgba(181,171,160,0.12);">' +
            '<span style="font-size:10px;letter-spacing:0.12em;opacity:0.75;">備註</span>' +
            '<div style="font-size:11px;margin-top:4px;white-space:pre-wrap;word-break:break-word;">' +
            (notes ? escapeHtml(notes) : '<span style="opacity:0.55">（無）</span>') +
            '</div></div>' +
            hkEditor +
            editBtn +
            '</div></div>'
          );
        })
        .join('')
    : '<div style="font-size:12px;color:var(--muted);padding:8px 0;text-align:center;">當日無訂單<br><span style="font-size:11px;opacity:0.7;">（房務備注需要訂單才能附加）</span></div>';
  popEl.classList.add('show');
  var bg = document.getElementById('bookingCalDayPopoverBackdrop');
  if (bg) bg.classList.add('show');
}
function closeBookingCalPopover() {
  var pop = document.getElementById('bookingCalDayPopover');
  if (pop) pop.classList.remove('show');
  var bg = document.getElementById('bookingCalDayPopoverBackdrop');
  if (bg) bg.classList.remove('show');
}

// 收款顯示「看狀態講人話」：完成→已收齊、取消→無款項、已付訂→待收尾款、洽談中→應收(未確認)
// 回 { label, text, tone }；list 與編輯面板共用，口徑一致。
function settlementInfo(order) {
  var status = order.status;
  var total = Number(order.totalPrice || 0);
  var paid  = Number(order.paidDeposit || 0);
  var bal   = (order.remainingBalance != null && order.remainingBalance !== '')
                ? Number(order.remainingBalance) : (total - paid);
  if (status === '取消') return { label: '收款狀態', text: '已取消 · 無款項', tone: 'muted', amount: 0 };
  if (status === '完成') return { label: '收款狀態', text: '已收齊 ✓ NT$ ' + total.toLocaleString(), tone: 'done', amount: total };
  if (status === '已付訂') return { label: '待收尾款', text: 'NT$ ' + Math.max(0, bal).toLocaleString(), tone: 'pending', amount: Math.max(0, bal) };
  return { label: '應收（未確認）', text: 'NT$ ' + Math.max(0, total).toLocaleString(), tone: 'muted', amount: Math.max(0, total) };
}

// 複製 LINE 訊息：依狀態給「訂金匯款」或「退款通知」現成文字（帳號留空你填）
function copyLineMessage(order) {
  if (!order) return;
  var nt = function (n) { return 'NT$ ' + (Number(n) || 0).toLocaleString(); };
  var msg;
  if (order.status === '取消') {
    msg = 'Hi ' + (order.name || '') + ' 您好 🌊\n'
      + '您的訂房 ' + order.orderID + ' 已為您辦理取消。\n'
      + (Number(order.paidDeposit) > 0
          ? '訂金 ' + nt(order.paidDeposit) + ' 將退還，請回覆您的退款帳戶：\n戶名 ／ 銀行（代碼）／ 帳號\n（與當初匯款帳戶一致為佳）\n收到後盡快為您處理 🙏'
          : '感謝您的諒解，期待未來有機會再相見 🙏');
  } else {
    msg = 'Hi ' + (order.name || '') + ' 您好，這是雫旅 🌊\n'
      + '訂房編號 ' + order.orderID + '\n'
      + '入住 ' + (order.checkIn || '') + ' ～ 退房 ' + (order.checkOut || '') + '（' + (order.rooms || '') + ' 間）\n'
      + '費用總計 ' + nt(order.totalPrice) + '\n\n'
      + '匯款資訊：\n戶名：____\n銀行：____（代碼 ___）\n帳號：____________\n訂金金額：NT$ ____\n\n'
      + '※ 匯款請備註您的姓名「' + (order.name || '') + '」，完成後回傳截圖即可 🙏';
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(msg).then(function () { showToast('✅ 已複製，貼到 LINE 即可'); }).catch(function () { prompt('請手動複製：', msg); });
  } else { prompt('請手動複製：', msg); }
}

function renderOrderTable(orders) {
  const tbody = document.getElementById('orderTableBody');
  const emptyState = document.getElementById('emptyState');
  if (!orders.length) {
    tbody.innerHTML = '';
    emptyState.style.display = 'block';
    return;
  }
  emptyState.style.display = 'none';
  tbody.innerHTML = orders
    .map((order) => {
      const nights = Math.ceil(
        (new Date(order.checkOut) - new Date(order.checkIn)) / 86400000
      );
      const si = settlementInfo(order);
      // 尾款欄看狀態：完成→已收齊、取消→—、已付訂→待收金額、洽談中→應收(灰)
      const balCell =
        order.status === '取消'  ? '<span class="text-stone-300">—</span>' :
        order.status === '完成'  ? '<span class="text-stone-400">已收齊</span>' :
        order.status === '已付訂' ? 'NT$ ' + si.amount.toLocaleString() :
        '<span class="text-stone-400">NT$ ' + si.amount.toLocaleString() + '</span>';
      return `<tr>
      <td class="px-3 py-4 garamond text-sm text-stone-400 font-light tracking-wider">${order.orderID}</td>
      <td class="px-3 py-4"><div class="text-sm text-stone-700">${order.name}</div></td>
      <td class="px-3 py-4 text-sm text-stone-500 font-light">${order.checkIn}</td>
      <td class="px-3 py-4 text-sm text-stone-500 font-light hidden sm:table-cell">${order.rooms} 間 <span class="text-stone-300 text-[11px]">(${nights} 晚)</span></td>
      <td class="px-3 py-4 text-sm text-stone-700">${balCell}</td>
      <td class="px-3 py-4"><span class="status-badge status-${order.status ? String(order.status).replace(/\s/g, '') : 'unknown'}">${order.status || '—'}</span></td>
      <td class="px-3 py-4 text-right"><button type="button" data-action="viewOrder" data-order-id="${order.orderID}" class="text-stone-400 hover:text-stone-700 transition p-2 -mr-2 rounded-lg hover:bg-stone-100" title="查看詳情" aria-label="查看訂單詳情"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" style="display:inline-block;vertical-align:-2px"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg></button></td>
    </tr>`;
    })
    .join('');
}

async function viewOrder(orderID) {
  const order = allOrders.find((o) => o.orderID === orderID);
  if (!order) {
    showToast('找不到訂單');
    return;
  }
  currentOrder = order;
  const year = order.checkIn
    ? new Date(order.checkIn).getFullYear()
    : new Date().getFullYear();
  _nfyFetch('GET', '/api/admin/orders/' + encodeURIComponent(orderID) + '/costs')
    .then(function (res) {
      renderOrderDetail(order, res && res.success && res.cost ? res.cost : null);
      _lockScroll();
      document.getElementById('orderModal').classList.add('active');
    })
    .catch(function () {
      renderOrderDetail(order, null);
      _lockScroll();
      document.getElementById('orderModal').classList.add('active');
    });
}

/* 時間顯示成台灣時間。
   資料庫裡同一個欄位有兩種格式並存：
     booking.js / 後台建單  → new Date().toISOString()  例 2026-12-04T02:46:07.265Z（UTC）
     其他更新路徑           → datetime('now','+8 hours') 例 2026-12-04 10:46:07（已是台灣時間）
   有沒有結尾的 Z 就是分辨的依據，兩種都要吃。
   順便把毫秒與 T 拿掉 —— 那串原始格式會撐破卡片，也沒人要讀毫秒。 */
function fmtTime(v) {
  if (!v) return '—';
  var str = String(v);
  // 已經是台灣時間（沒有時區標記）：只做修剪
  if (!/[Zz]$|[+-]\d{2}:?\d{2}$/.test(str)) {
    return str.replace('T', ' ').replace(/\.\d+$/, '').slice(0, 16);
  }
  var d = new Date(str);
  if (isNaN(d)) return str.slice(0, 16);
  var tw = new Date(d.getTime() + 8 * 3600000);
  return tw.toISOString().slice(0, 16).replace('T', ' ');
}

function renderOrderDetail(order, costRow) {
  if (typeof costRow === 'undefined') costRow = null;
  const nights = Math.ceil((new Date(order.checkOut) - new Date(order.checkIn)) / 86400000);
  const content = `
  <div class="space-y-6 text-sm">
    <div class="bg-stone-50 p-5 rounded-xl">
      <h3 class="text-xs text-stone-400 tracking-[0.2em] uppercase mb-4">基本資訊</h3>
      <div class="grid grid-cols-2 gap-4">
        <div class="min-w-0"><label class="text-[10px] text-stone-400 tracking-wider block mb-1">訂單編號</label><p class="font-mono text-stone-600" style="overflow-wrap:anywhere">${order.orderID}</p></div>
        <div class="min-w-0"><label class="text-[10px] text-stone-400 tracking-wider block mb-1">建立時間</label><p class="text-stone-600 tabular-nums" style="overflow-wrap:anywhere">${fmtTime(order.timestamp || order.createdAt)}</p></div>
        <div class="min-w-0"><label class="text-[10px] text-stone-400 tracking-wider block mb-1">旅人姓名</label><p class="text-stone-700 font-medium">${order.name}</p></div>
        <div class="min-w-0"><label class="text-[10px] text-stone-400 tracking-wider block mb-1">電話</label><p class="text-stone-600">${order.phone}</p></div>
        <div class="col-span-2"><label class="text-[10px] text-stone-400 tracking-wider block mb-1">Email</label><p class="text-stone-600">${order.email || '未提供'}</p></div>
      </div>
    </div>
    <div>
      <h3 class="text-xs text-stone-400 tracking-[0.2em] uppercase mb-4">入住資訊</h3>
      <div class="grid grid-cols-2 gap-4">
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-2">入住日期</label><input type="date" id="editCheckIn" value="${order.checkIn}" class="!border !rounded-lg !px-3 !py-2 !bg-white w-full"/></div>
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-2">退房日期</label><input type="date" id="editCheckOut" value="${order.checkOut}" class="!border !rounded-lg !px-3 !py-2 !bg-white w-full"/></div>
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-2">房間數</label>
          <select id="editRooms" class="!border !rounded-lg !px-3 !py-2 !bg-white w-full">
            <option value="3" ${order.rooms === 3 ? 'selected' : ''}>3 間房</option>
            <option value="4" ${order.rooms === 4 ? 'selected' : ''}>4 間房</option>
            <option value="5" ${order.rooms === 5 ? 'selected' : ''}>5 間房</option>
          </select></div>
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-2">加床</label>
          <select id="editExtraBeds" class="!border !rounded-lg !px-3 !py-2 !bg-white w-full">
            <option value="0" ${order.extraBeds === 0 ? 'selected' : ''}>不加床</option>
            <option value="1" ${order.extraBeds === 1 ? 'selected' : ''}>+1 床</option>
            <option value="2" ${order.extraBeds === 2 ? 'selected' : ''}>+2 床</option>
          </select></div>
      </div>
    </div>
    <div class="bg-amber-50 p-5 rounded-xl">
      <h3 class="text-xs text-stone-400 tracking-[0.2em] uppercase mb-4">金額</h3>
      <div class="grid grid-cols-2 gap-4 mb-3">
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-2">原價（標準售價）</label><input type="number" id="editOriginalTotal" value="${(order.originalTotal != null && order.originalTotal !== '' ? Number(order.originalTotal) : order.totalPrice || 0)}" min="0" class="!border !rounded-lg !px-3 !py-2 !bg-white w-full"/><span id="stdPriceHint" class="block mt-1" style="font-size:10px;color:#a98b5a;letter-spacing:0.04em;"></span></div>
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-1">折扣碼</label><p class="text-stone-500 pt-2">${order.discountCode ? order.discountCode + ' - NT$ ' + (order.discountAmount || 0).toLocaleString() : '—'}</p></div>
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-2">折後總價（實收）</label><input type="number" id="editTotalPrice" value="${order.totalPrice || 0}" min="0" class="!border !rounded-lg !px-3 !py-2 !bg-white w-full"/></div>
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-2">已付訂金</label><input type="number" id="editPaidDeposit" value="${order.paidDeposit || 0}" min="0" class="!border !rounded-lg !px-3 !py-2 !bg-white w-full"/></div>
      </div>
      <div class="pt-3 border-t border-amber-200">
        <label id="editRemainingLabel" class="text-[10px] text-stone-400 tracking-wider block mb-1">${settlementInfo(order).label}</label>
        <p id="editRemainingDisplay" class="garamond text-3xl font-light text-stone-700">${settlementInfo(order).text}</p>
        <label id="balancePaidWrap" class="flex items-center gap-2 mt-3" style="cursor:pointer">
          <input type="checkbox" id="editBalancePaid" ${(Number(order.totalPrice) || 0) > 0 && (Number(order.paidDeposit) || 0) >= (Number(order.totalPrice) || 0) ? 'checked' : ''}/>
          <span class="text-xs text-stone-600">尾款已收訖 <span class="text-stone-400">— 打勾即視為款項收齊，訂金欄自動補為全額</span></span>
        </label>
      </div>
      ${order.status === '取消' ? `
      <div class="pt-3 mt-3 border-t border-amber-200">
        <label class="text-[10px] text-stone-400 tracking-wider block mb-2">取消手續費（沒收訂金，不收就留 0）</label>
        <input type="number" id="editCancellationFee" value="${Number(order.cancellationFee) || 0}" min="0" class="!border !rounded-lg !px-3 !py-2 !bg-white w-full"/>
        <span id="cancelFeeHint" class="block mt-1" style="font-size:10px;color:#a98b5a;letter-spacing:0.04em;"></span>
      </div>` : ''}
      ${order.status === '取消' && (Number(order.paidDeposit) || 0) > 0 ? `
      <div class="pt-3 mt-3 border-t border-amber-200">
        <label class="text-[10px] text-stone-400 tracking-wider block mb-2">退款（訂金 NT$ ${(Number(order.paidDeposit) || 0).toLocaleString()}）</label>
        <label class="flex items-center gap-2" style="cursor:pointer">
          <input type="checkbox" id="editRefunded" ${order.refundedAt ? 'checked' : ''}/>
          <span class="text-sm" style="color:${order.refundedAt ? '#5a7a5a' : '#a04a40'}">${order.refundedAt ? '已退款 ✓（' + String(order.refundedAt).slice(0, 10) + '）' : '⚠ 尚未退款 — 退完請勾選'}</span>
        </label>
      </div>` : ''}
    </div>
    <div>
      <h3 class="text-xs text-stone-400 tracking-[0.2em] uppercase mb-4">備註</h3>
      <div class="space-y-3">
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-2">客人備註</label><textarea readonly class="!border !rounded-lg !px-3 !py-2 !bg-stone-50 w-full" rows="2">${order.notes || '無'}</textarea></div>
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-2">內部備註</label><textarea id="editInternalNotes" class="!border !rounded-lg !px-3 !py-2 !bg-white w-full" rows="2" placeholder="租車、行程安排...">${order.internalNotes || ''}</textarea></div>
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-2">房務備註</label><textarea id="editHousekeepingNote" class="!border !rounded-lg !px-3 !py-2 !bg-white w-full" rows="2" placeholder="僅給房務看的提醒...">${order.housekeepingNote || ''}</textarea></div>
      </div>
    </div>
    <div class="bg-stone-50 p-5 rounded-xl">
      <h3 class="text-xs text-stone-400 tracking-[0.2em] uppercase mb-4">成本與代訂</h3>
      <div class="grid grid-cols-2 gap-4">
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-2">來源</label><select id="editSourceType" class="!border !rounded-lg !px-3 !py-2 !bg-white w-full"><option value="自家" ${(order.sourceType || '自家') === '自家' ? 'selected' : ''}>自家</option><option value="同業推薦" ${(order.sourceType || '') === '同業推薦' ? 'selected' : ''}>同業推薦</option></select></div>
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-2">來源同業</label><input type="text" id="editAgencyName" class="!border !rounded-lg !px-3 !py-2 !bg-white w-full" placeholder="例：OO民宿" value="${(order.agencyName || '').replace(/"/g, '&quot;')}"/></div>
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-2">退佣</label><input type="number" id="editRebateAmount" min="0" class="!border !rounded-lg !px-3 !py-2 !bg-white w-full" value="${costRow ? (costRow.rebateAmount != null ? costRow.rebateAmount : '') : ''}"/></div>
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-2">招待費</label><input type="number" id="editComplimentaryAmount" min="0" class="!border !rounded-lg !px-3 !py-2 !bg-white w-full" value="${costRow ? (costRow.complimentaryAmount != null ? costRow.complimentaryAmount : '') : ''}"/></div>
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-2">其他支出</label><input type="number" id="editOtherCost" min="0" class="!border !rounded-lg !px-3 !py-2 !bg-white w-full" value="${costRow ? (costRow.otherCost != null ? costRow.otherCost : '') : ''}"/></div>
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-2">代訂代收（客報價）</label><input type="number" id="editAddonAmount" min="0" class="!border !rounded-lg !px-3 !py-2 !bg-white w-full" value="${order.addonAmount != null && order.addonAmount !== '' ? order.addonAmount : ''}"/>
          <label class="flex items-center gap-2 mt-1.5" style="cursor:pointer;"><input type="checkbox" id="editAddonCollected" class="w-4 h-4 accent-emerald-600" ${order.addonCollected ? 'checked' : ''}/><span class="text-[11px] text-stone-500">已跟客人收到</span></label></div>
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-2">旅行社費用</label><input type="number" id="editAddonCost" min="0" class="!border !rounded-lg !px-3 !py-2 !bg-white w-full" placeholder="月結付旅行社" value="${costRow && costRow.addonCost != null && costRow.addonCost !== '' && costRow.addonCost !== 0 ? costRow.addonCost : ''}"/></div>
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-2">其他收入</label><input type="number" id="editExtraIncome" min="0" class="!border !rounded-lg !px-3 !py-2 !bg-white w-full" value="${order.extraIncome != null && order.extraIncome !== '' ? order.extraIncome : ''}"/></div>
        <div><label class="text-[10px] text-stone-400 tracking-wider block mb-2">成本備註</label><input type="text" id="editCostNote" class="!border !rounded-lg !px-3 !py-2 !bg-white w-full" placeholder="支出表備註" value="${costRow && costRow.note ? String(costRow.note).replace(/"/g, '&quot;') : ''}"/></div>
        <div class="flex items-center gap-3 col-span-2 pt-1">
          <input type="checkbox" id="editHasCarRental" class="w-4 h-4 accent-stone-600" ${order.hasCarRental ? 'checked' : ''} />
          <label for="editHasCarRental" class="text-sm text-stone-600 cursor-pointer">已安排租車（供年底核帳）</label>
        </div>
      </div>
    </div>
    <div>
      <h3 class="text-xs text-stone-400 tracking-[0.2em] uppercase mb-4">訂單狀態</h3>
      <select id="editStatus" class="!border !rounded-xl !px-4 !py-3 !bg-white w-full garamond text-lg">
        <option value="洽談中" ${order.status === '洽談中' ? 'selected' : ''}>洽談中</option>
        <option value="已付訂" ${order.status === '已付訂' ? 'selected' : ''}>已付訂</option>
        <option value="取消" ${order.status === '取消' ? 'selected' : ''}>取消</option>
        <option value="完成" ${order.status === '完成' ? 'selected' : ''}>完成</option>
      </select>
    </div>
    <div style="background:var(--card);border:1px solid rgba(181,171,160,0.25);border-radius:14px;padding:18px 20px;">
      <h3 class="text-xs text-stone-400 tracking-[0.2em] uppercase mb-4">通知旅人</h3>
      <div class="space-y-3">
        <label class="flex items-center gap-3" style="cursor:pointer;"><input type="checkbox" id="notifyEmail" ${order.email ? '' : 'disabled'}/><span class="text-sm">${order.email ? '自動發送 Email（' + order.email + '）' : '自動發送 Email（未填 Email）'}</span></label>
        <label class="flex items-center gap-3" style="cursor:pointer;"><input type="checkbox" id="notifyLine" checked/><span class="text-sm">產生 LINE 通知文字</span></label>
      </div>
      <div style="margin-top:14px;">
        <button id="copyLinePayBtn" style="background:rgba(6,199,85,0.10);border:1px solid rgba(6,199,85,0.35);border-radius:8px;padding:7px 14px;font-size:12px;letter-spacing:0.06em;cursor:pointer;color:#0a7a3f;width:100%;">
          📋 複製 LINE 訊息（${order.status === '取消' ? '退款通知' : '訂金匯款'}）
        </button>
      </div>
      ${!order.email ? `
      <div style="margin-top:14px;padding-top:14px;border-top:1px solid rgba(181,171,160,0.2);">
        <div class="text-xs text-stone-400 mb-2" style="letter-spacing:0.08em;">未填 Email — 請手動傳 LINE 確認訊息</div>
        <button id="copyLineAgreementBtn" data-action="copyLineAgreementMsg" data-order-id="${order.orderID}" data-name="${(order.name||'').replace(/"/g,'&quot;')}" data-check-in="${order.checkIn||''}" data-check-out="${order.checkOut||''}" style="background:rgba(181,171,160,0.15);border:1px solid rgba(181,171,160,0.35);border-radius:8px;padding:7px 14px;font-size:12px;letter-spacing:0.06em;cursor:pointer;color:#5B5247;width:100%;">
          📋 複製 LINE 確認訊息（含條款連結）
        </button>
      </div>` : ''}
      ${order.agreementSignedName ? `<div style="margin-top:10px;font-size:11.5px;color:rgba(90,80,70,0.6);letter-spacing:0.04em;">✅ 電子簽署：${order.agreementSignedName}${order.agreementSignedAt ? '　' + new Date(order.agreementSignedAt).toLocaleString('zh-TW') : ''}</div>` : `<div style="margin-top:10px;font-size:11.5px;color:rgba(184,121,90,0.7);letter-spacing:0.04em;">⚠️ 本筆未完成電子簽署（舊單或後台建立）</div>`}
    </div>
    <div class="flex gap-3 pt-4 border-t border-stone-100">
      <button id="orderSaveBtn" data-action="saveOrder" class="btn-primary flex-1">儲存變更</button>
      <button id="orderCancelBtn" data-action="closeModal" class="btn-outline">取消</button>
    </div>
  </div>`;
  document.getElementById('modalContent').innerHTML = content;
  // Wire up modal action buttons and inputs directly after injecting HTML
  var saveBtn = document.getElementById('orderSaveBtn');
  var cancelBtn = document.getElementById('orderCancelBtn');
  if (saveBtn) saveBtn.addEventListener('click', saveOrder);
  if (cancelBtn) cancelBtn.addEventListener('click', closeModal);
  var copyPayBtn = document.getElementById('copyLinePayBtn');
  if (copyPayBtn) copyPayBtn.addEventListener('click', function () { copyLineMessage(currentOrder); });
  var totalPriceEl = document.getElementById('editTotalPrice');
  var paidDepositEl = document.getElementById('editPaidDeposit');
  if (totalPriceEl) totalPriceEl.addEventListener('input', recalcBalance);
  if (paidDepositEl) paidDepositEl.addEventListener('input', recalcBalance);
  // 尾款已收訖勾選
  _depositBeforePaidAll = null;
  var balPaidEl = document.getElementById('editBalancePaid');
  if (balPaidEl) {
    balPaidEl.addEventListener('change', onBalancePaidToggle);
    if (balPaidEl.checked) { paidDepositEl.readOnly = true; paidDepositEl.style.opacity = '0.55'; }
  }
  // 完成→已收齊、取消→無款項…：換狀態即時更新收款顯示
  var statusEl = document.getElementById('editStatus');
  if (statusEl) statusEl.addEventListener('change', recalcBalance);
  // 改房型/加床/日期 → 自動重算原價（標準售價），沒打折時實收也跟著動
  ['editRooms', 'editExtraBeds', 'editCheckIn', 'editCheckOut'].forEach(function (id) {
    var elx = document.getElementById(id);
    if (elx) elx.addEventListener('change', recalcStandardPrice);
  });
  recalcStandardPrice(true);   // 開窗先算一次提示（不覆寫值）
  recalcBalance();             // 開窗即套用收款顯示與勾選框顯隱
  if (currentOrder && currentOrder.status === '取消') renderCancelFeeHint(currentOrder);
}



// 改房型/床/日期時重算標準售價。initOnly=true 只更新提示、不覆寫欄位（開窗時用）。
function recalcStandardPrice(initOnly) {
  var roomsEl = document.getElementById('editRooms');
  var bedsEl  = document.getElementById('editExtraBeds');
  var ciEl    = document.getElementById('editCheckIn');
  var coEl    = document.getElementById('editCheckOut');
  var origEl  = document.getElementById('editOriginalTotal');
  var totalEl = document.getElementById('editTotalPrice');
  var hintEl  = document.getElementById('stdPriceHint');
  if (!roomsEl || !bedsEl || !ciEl || !coEl || !origEl) return;
  var nights = Math.ceil((new Date(coEl.value) - new Date(ciEl.value)) / 86400000);
  if (!(nights > 0)) return;
  var rooms = parseInt(roomsEl.value, 10);
  var beds  = parseInt(bedsEl.value, 10) || 0;
  var std   = ((NFY_RATE(rooms) || 0) + beds * NFY_PRICE().extraBed) * nights;

  if (initOnly === true) {
    // 開窗時比對「存檔原價」與「依房型／加床／晚數算出的標準價」。
    // 舊 Sheets 匯入有 10 筆對不上（含 3 筆漏算加床），這種靜默落差會讓優待統計失真，
    // 所以直接標示出來讓人看見；但不自動覆寫——房型本身也可能記錯，要人判斷。
    var storedNow = parseInt(origEl.value, 10) || 0;
    if (hintEl) {
      if (storedNow && storedNow !== std) {
        var gap = std - storedNow;
        hintEl.innerHTML = '⚠ 存檔原價 ' + storedNow.toLocaleString() +
          ' 與標準價 ' + std.toLocaleString() + ' 不符（差 ' + (gap > 0 ? '+' : '') + gap.toLocaleString() +
          '）　<a href="#" id="applyStdPrice" style="color:#6a5a45;text-decoration:underline">帶入標準價</a>';
        var aEl = document.getElementById('applyStdPrice');
        if (aEl) aEl.addEventListener('click', function (ev) {
          ev.preventDefault();
          origEl.value = std;
          hintEl.textContent = '已帶入標準價 ' + std.toLocaleString() + '（記得按儲存）';
        });
      } else {
        hintEl.textContent = '標準價：NT$ ' + std.toLocaleString();
      }
    }
    return;
  }
  var oldOrig  = parseInt(origEl.value, 10) || 0;
  var curTotal = totalEl ? (parseInt(totalEl.value, 10) || 0) : 0;
  var wasNoDiscount = (curTotal === oldOrig);   // 實收==原價 → 原本沒打折
  origEl.value = std;
  if (wasNoDiscount && totalEl) {               // 沒打折 → 實收也跟標準價走
    totalEl.value = std;
    if (hintEl) hintEl.textContent = '標準價：NT$ ' + std.toLocaleString() + '（已同步實收）';
  } else if (hintEl) {                            // 有優待 → 只更新原價，實收保留＋提示
    hintEl.textContent = '標準價已更新 NT$ ' + std.toLocaleString() + '；實收未自動改（有優待）';
  }
  recalcBalance();
}

/* 取消手續費建議值：依住宿約定的退費級距（取消日距入住日天數）算「政策金額」，
   實務上不會超過客人已付的訂金，故建議值取兩者較小。只是參考，欄位仍由你手填。 */
function cancelFeeSuggestion(order) {
  var total = Number(order.totalPrice) || 0;
  var paid  = Number(order.paidDeposit) || 0;
  if (!order.checkIn) return null;
  // 取消日：優先用訂單最後更新日（多為按下取消當天），否則用今天
  var cancelDate = order.lastUpdated ? new Date(String(order.lastUpdated).slice(0, 10)) : new Date();
  var days = Math.floor((new Date(order.checkIn) - cancelDate) / 86400000);
  var rate = days >= 14 ? 0
           : days >= 10 ? 0.3
           : days >= 7  ? 0.5
           : days >= 4  ? 0.6
           : days >= 2  ? 0.7
           : days >= 1  ? 0.8
           : 1.0;
  var policy = Math.round(total * rate);
  return { days: days, rate: rate, policy: policy, suggest: Math.min(paid, policy), paid: paid };
}

function renderCancelFeeHint(order) {
  var el = document.getElementById('cancelFeeHint');
  if (!el) return;
  var s = cancelFeeSuggestion(order);
  if (!s) { el.textContent = ''; return; }
  var nt = function (n) { return 'NT$ ' + (Number(n) || 0).toLocaleString(); };
  var when = s.days >= 1 ? ('入住前 ' + s.days + ' 天取消') : '入住當日（或之後）取消';
  el.innerHTML = when + ' · 政策扣 ' + Math.round(s.rate * 100) + '%（' + nt(s.policy) + '）'
    + ' · 已付訂金 ' + nt(s.paid)
    + ' → <strong>建議 ' + nt(s.suggest) + '</strong>，退 ' + nt(Math.max(0, s.paid - s.suggest))
    + (s.suggest > 0 ? '　<a href="#" id="applyCancelFee" style="color:#6a5a45;text-decoration:underline">帶入建議值</a>' : '');
  var a = document.getElementById('applyCancelFee');
  if (a) a.addEventListener('click', function (e) {
    e.preventDefault();
    var f = document.getElementById('editCancellationFee');
    if (f) f.value = s.suggest;
  });
}

/* 「尾款已收訖」勾選：打勾＝訂金補為全額（尾款自然歸零），不用再手動把全額打進訂金欄。
   資料面沿用既有欄位（後端一律用 總價−訂金 推導尾款），不新增欄位。
   取消勾選 → 還原打勾前的訂金金額。 */
var _depositBeforePaidAll = null;
function onBalancePaidToggle() {
  var cb = document.getElementById('editBalancePaid');
  var paidEl = document.getElementById('editPaidDeposit');
  var totalEl = document.getElementById('editTotalPrice');
  if (!cb || !paidEl || !totalEl) return;
  if (cb.checked) {
    if (_depositBeforePaidAll === null) _depositBeforePaidAll = paidEl.value;
    paidEl.value = parseInt(totalEl.value, 10) || 0;
    paidEl.readOnly = true;
    paidEl.style.opacity = '0.55';
  } else {
    if (_depositBeforePaidAll !== null) { paidEl.value = _depositBeforePaidAll; _depositBeforePaidAll = null; }
    paidEl.readOnly = false;
    paidEl.style.opacity = '';
  }
  recalcBalance();
}

function recalcBalance() {
  var total = parseInt((document.getElementById('editTotalPrice') || {}).value, 10) || 0;
  var paidEl = document.getElementById('editPaidDeposit');
  var cb = document.getElementById('editBalancePaid');
  // 已勾「尾款收訖」→ 訂金永遠跟著總價走（改總價時自動同步）
  if (cb && cb.checked && paidEl) paidEl.value = total;
  var paid  = parseInt((paidEl || {}).value, 10) || 0;
  var statusEl = document.getElementById('editStatus');
  var status = statusEl ? statusEl.value : (currentOrder && currentOrder.status);
  var el  = document.getElementById('editRemainingDisplay');
  var lbl = document.getElementById('editRemainingLabel');
  // 取消單無款項可收、完成單已結清 → 收起勾選框，避免誤按
  var wrap = document.getElementById('balancePaidWrap');
  if (wrap) wrap.style.display = (status === '取消' || status === '完成') ? 'none' : 'flex';
  if (!el) return;
  if (status === '完成') {
    if (lbl) lbl.textContent = '收款狀態'; el.textContent = '已收齊 ✓ NT$ ' + total.toLocaleString();
  } else if (status === '取消') {
    if (lbl) lbl.textContent = '收款狀態'; el.textContent = '已取消 · 無款項';
  } else if (status === '已付訂') {
    if (lbl) lbl.textContent = total > 0 && paid >= total ? '收款狀態' : '待收尾款';
    el.textContent = total > 0 && paid >= total
      ? '已收齊 ✓ NT$ ' + total.toLocaleString()
      : 'NT$ ' + Math.max(0, total - paid).toLocaleString();
  } else {
    if (lbl) lbl.textContent = '應收（未確認）'; el.textContent = 'NT$ ' + Math.max(0, total).toLocaleString();
  }
}

async function saveOrder() {
  if (!currentOrder) return;
  const editTotalEl = document.getElementById('editTotalPrice');

  // ── 讀取日曆相關欄位（入退房、房型、狀態）──
  // 只有「真正改動」才放進 updates，否則每次都會觸發 Calendar API（慢 3-6 秒）
  const newCheckIn   = document.getElementById('editCheckIn').value;
  const newCheckOut  = document.getElementById('editCheckOut').value;
  const newRooms     = parseInt(document.getElementById('editRooms').value);
  const newExtraBeds = parseInt(document.getElementById('editExtraBeds').value);
  const newStatus    = document.getElementById('editStatus').value;

  // ── 固定送出（全屬於 CALENDAR_IRRELEVANT_FIELDS，不影響同步速度）──
  const updates = {
    paidDeposit: parseInt(document.getElementById('editPaidDeposit').value) || 0,
    internalNotes: document.getElementById('editInternalNotes').value,
    housekeepingNote: document.getElementById('editHousekeepingNote')
      ? document.getElementById('editHousekeepingNote').value : '',
    sourceType: document.getElementById('editSourceType')
      ? document.getElementById('editSourceType').value : '自家',
    agencyName: document.getElementById('editAgencyName')
      ? document.getElementById('editAgencyName').value.trim() : '',
    addonAmount:
      document.getElementById('editAddonAmount') &&
      document.getElementById('editAddonAmount').value !== ''
        ? parseInt(document.getElementById('editAddonAmount').value, 10) : 0,
    addonCollected: !!(document.getElementById('editAddonCollected') &&
      document.getElementById('editAddonCollected').checked),
    extraIncome:
      document.getElementById('editExtraIncome') &&
      document.getElementById('editExtraIncome').value !== ''
        ? parseInt(document.getElementById('editExtraIncome').value, 10) : 0,
    hasCarRental: !!(document.getElementById('editHasCarRental') &&
      document.getElementById('editHasCarRental').checked),
  };

  // ── 只有有變動才放入（避免觸發不必要的 Calendar sync）──
  if (newCheckIn  !== currentOrder.checkIn)              updates.checkIn   = newCheckIn;
  if (newCheckOut !== currentOrder.checkOut)             updates.checkOut  = newCheckOut;
  if (newRooms    !== Number(currentOrder.rooms))        updates.rooms     = newRooms;
  if (newExtraBeds !== Number(currentOrder.extraBeds))   updates.extraBeds = newExtraBeds;
  if (newStatus   !== currentOrder.status)               updates.status    = newStatus;

  // ── 價格計算（用表單上的值，不管有沒有改）──
  const nights = Math.ceil((new Date(newCheckOut) - new Date(newCheckIn)) / 86400000);
  
  const basePrice  = NFY_RATE(newRooms) || 0;
  const extraPrice = newExtraBeds * 1000;
  // 欄位清空或亂 key → parseInt 是 NaN，JSON 會變 null 寫壞資料庫；一律 fallback 用房型重算
  const typedTotal = editTotalEl ? parseInt(editTotalEl.value, 10) : NaN;
  updates.totalPrice = Number.isFinite(typedTotal) ? typedTotal : (basePrice + extraPrice) * nights;
  updates.remainingBalance = Math.max(0, updates.totalPrice - updates.paidDeposit);
  // status→完成：款項已收訖 → 訂金補成全額、尾款歸零（數字兜得起來、不再「訂金<實收卻尾款0」）
  if (newStatus === '完成') {
    updates.paidDeposit = updates.totalPrice;
    updates.remainingBalance = 0;
  }

  // 原價（標準售價）：可手動修正；預設保留原值
  const origTotalEl = document.getElementById('editOriginalTotal');
  if (origTotalEl && origTotalEl.value !== '' && Number.isFinite(parseInt(origTotalEl.value, 10))) {
    updates.originalTotal = parseInt(origTotalEl.value, 10);
  }
  // 取消手續費（沒收訂金）：取消單才有此欄位；不收就是 0
  const cancelFeeEl = document.getElementById('editCancellationFee');
  if (cancelFeeEl) {
    const cf = parseInt(cancelFeeEl.value, 10);
    updates.cancellationFee = Number.isFinite(cf) && cf >= 0 ? cf : 0;
  }
  // 退款狀態（取消單才有此勾選）：勾=已退款(保留原時間或記現在)、不勾=待退款(清空)
  const refundedEl = document.getElementById('editRefunded');
  if (refundedEl) {
    updates.refundedAt = refundedEl.checked
      ? (currentOrder.refundedAt || new Date().toISOString())
      : null;
  }
  // 歷史單防呆：住宿沒有「結算鎖」，改過去月份的單會回溯改動已看過的財報——
  // 只在真的動到金額或狀態時攔（改備註等不干擾）
  var nowTW = new Date(Date.now() + 8 * 3600000);
  var curMonthStr = nowTW.toISOString().slice(0, 7);
  var ordMonthStr = String(currentOrder.checkIn || '').slice(0, 7);
  var touchesMoney = (updates.status !== undefined)
    || updates.totalPrice !== (Number(currentOrder.totalPrice) || 0)
    || updates.paidDeposit !== (Number(currentOrder.paidDeposit) || 0)
    || updates.addonAmount !== (Number(currentOrder.addonAmount) || 0)
    || updates.extraIncome !== (Number(currentOrder.extraIncome) || 0);
  if (ordMonthStr && ordMonthStr < curMonthStr && touchesMoney) {
    if (!confirm('這是 ' + ordMonthStr + ' 的歷史訂單。\n改動金額或狀態會「回溯」影響該月已看過的財報數字，確定要儲存？')) return;
  }

  /* 成本四欄（退傭／招待／其他／加購）＋成本備註屬於 cost_rows 這張表，
     不在 orders 的可更新白名單裡——先前一起塞進 PATCH 會被後端靜默丟棄，
     導致「招待費／退傭在訂單視窗填了卻存不進去」。改走專用的 /costs 端點。
     注意：該端點是「先刪後插」，四欄必須一次送齊，少送的會被歸零。 */
  var _num = function (id) {
    var el = document.getElementById(id);
    if (!el || el.value === '') return 0;
    var n = parseInt(el.value, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  };
  var costBody = {
    rebateAmount:        _num('editRebateAmount'),
    complimentaryAmount: _num('editComplimentaryAmount'),
    otherCost:           _num('editOtherCost'),
    addonCost:           _num('editAddonCost'),
    note: document.getElementById('editCostNote') ? document.getElementById('editCostNote').value : '',
  };

  _nfyFetch('PATCH', '/api/orders/' + encodeURIComponent(currentOrder.orderID), updates)
    .then(async function (result) {
      if (result && result.success) {
        var _costRes = await _nfyFetch('PUT', '/api/orders/' + encodeURIComponent(currentOrder.orderID) + '/costs', costBody)
          .catch(function () { return null; });
        if (!_costRes || !_costRes.success) {
          showToast('⚠ 訂單已更新，但成本欄位（退傭／招待／其他）儲存失敗，請再試一次');
        }
        if (document.getElementById('notifyEmail').checked && currentOrder.email)
          await sendEmailNotification(currentOrder.orderID);
        if (document.getElementById('notifyLine').checked)
          await showLineNotification(currentOrder.orderID);
        else {
          showToast('✅ 訂單已更新');
          closeModal();
          loadOrders();
        }
      } else showToast('更新失敗：' + ((result && result.error) || '未知錯誤'));
    })
    .catch(function (error) {
      showToast('儲存失敗：' + ((error && error.message) || ''));
    });
}

async function sendEmailNotification(orderID) {
  // Email 通知暫不支援
  return Promise.resolve();
}
async function showLineNotification(orderID) {
  var order = currentOrder;
  if (order) {
    var text = '【雫旅訂單更新】\n訂單：' + (order.orderID || orderID) +
      '\n旅人：' + order.name +
      '\n入住：' + order.checkIn + ' → ' + order.checkOut +
      '\n狀態：' + order.status;
    try { await navigator.clipboard.writeText(text); } catch (e) {}
    showToast('✅ 訂單已儲存\n\n訂單資訊已複製到剪貼簿');
  } else {
    showToast('✅ 訂單已儲存');
  }
  closeModal();
  loadOrders();
  return Promise.resolve();
}

function computeAddOrderSuggestedTotal() {
  var prices = NFY_PRICE().rooms;
  var ci = document.getElementById('addCheckIn').value;
  var co = document.getElementById('addCheckOut').value;
  var rooms = parseInt(document.getElementById('addRooms').value, 10) || 3;
  var eb = parseInt(document.getElementById('addExtraBeds').value, 10) || 0;
  if (!ci || !co || co <= ci) return null;
  var nights = Math.ceil((new Date(co) - new Date(ci)) / 86400000);
  if (nights < 1) return null;
  var pkg = prices[rooms] || 10000;
  return (pkg + eb * 1000) * nights;
}
function updateAddOrderTotalHint() {
  var hintEl = document.getElementById('addTotalHint');
  if (!hintEl) return;
  var suggested = computeAddOrderSuggestedTotal();
  if (suggested == null) {
    hintEl.textContent = '參考試算：請先選擇入退房日期（須晚於入住）';
    return;
  }
  var nights = Math.ceil(
    (new Date(document.getElementById('addCheckOut').value) -
      new Date(document.getElementById('addCheckIn').value)) /
      86400000
  );
  hintEl.textContent =
    '參考試算（' +
    nights +
    ' 晚）：NT$ ' +
    suggested.toLocaleString() +
    ' — 總金額留空建立時會用此金額，亦可自填覆寫';
}
function openAddModal() {
  [
    'addName',
    'addPhone',
    'addEmail',
    'addCheckIn',
    'addCheckOut',
    'addTotalPrice',
    'addAgencyName',
    'addHousekeepingNote',
    'addInternalNotes',
  ].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.value = '';
  });
  document.getElementById('addDeposit').value = '0';
  document.getElementById('addAddonAmount').value = '0';
  document.getElementById('addComplimentaryAmount').value = '0';
  document.getElementById('addHasCarRental').checked = false;
  document.getElementById('addRooms').value = '3';
  document.getElementById('addExtraBeds').value = '0';
  document.getElementById('addStatus').value = '洽談中';
  document.getElementById('addSourceType').value = '自家';
  document.getElementById('addError').classList.add('hidden');
  updateAddOrderTotalHint();
  _lockScroll();
  document.getElementById('addModal').classList.add('active');
}
function closeAddModal() {
  document.getElementById('addModal').classList.remove('active');
  _unlockScroll();
}

// ── 月固定支出 Modal ──
// 「固定欄位」— 每月幾乎不變的項目，新月會從上次紀錄自動帶入
var _MONTHLY_FIXED_FIELDS = ['laundry', 'internet', 'platformFee', 'mortgage', 'creditLoan'];

function openMonthlyExpenseModal(monthOverride) {
  // 預設月份：完整帳目傳入 > 目前財務篩選月份 > 本月
  var ym;
  if (monthOverride && /^\d{4}-\d{2}$/.test(monthOverride)) {
    ym = monthOverride;
  } else {
    var monthEl = document.getElementById('financeMonth');
    var yearEl = document.getElementById('financeYear');
    var year = yearEl ? yearEl.value : new Date().getFullYear();
    var month = monthEl ? monthEl.value : (new Date().getMonth() + 1);
    if (!month || month === '0') month = new Date().getMonth() + 1;
    ym = year + '-' + String(month).padStart(2, '0');
  }
  document.getElementById('meYearMonth').value = ym;
  // 清空欄位
  ['meLaundry','meWater','meElectricity','meInternet','mePlatformFee','meLandTax','meInsurance','meOther','meCarRentalRebate'].forEach(function(id) {
    document.getElementById(id).value = '';
  });
  document.getElementById('meNote').value = '';
  document.getElementById('meError').classList.add('hidden');
  // 隱藏 prefill 提示（每次開 modal 先收掉）
  var hintEl = document.getElementById('mePrefillHint');
  if (hintEl) hintEl.style.display = 'none';

  // 載入該月已存資料
  _nfyFetch('GET', '/api/admin/monthly-expense?yearMonth=' + ym)
    .then(function(res) {
      var map = { meLaundry:'laundry', meWater:'water', meElectricity:'electricity',
                  meInternet:'internet', mePlatformFee:'platformFee', meLandTax:'landTax',
                  meInsurance:'insurance', meOther:'other', meCarRentalRebate:'carRentalRebate',
                  meMortgage:'mortgage', meCreditLoan:'creditLoan' };

      if (res && res.success && res.expense) {
        // 該月已存 → 顯示已存值
        var e = res.expense;
        Object.keys(map).forEach(function(id) {
          var v = e[map[id]];
          document.getElementById(id).value = (v && v !== 0) ? v : '';
        });
        document.getElementById('meNote').value = e.note || '';
      } else {
        // 該月沒存過 → 從最近一筆抓「固定欄位」當範本 prefill
        _nfyFetch('GET', '/api/admin/monthly-expense/recent')
          .then(function(r2) {
            if (!r2 || !r2.success || !r2.expense) return;
            var t = r2.expense;
            var prefilled = [];
            var labels = { laundry: '毛巾清洗', internet: '通訊費', platformFee: '平台月費',
                           mortgage: '房貸本息', creditLoan: '信貸本息' };
            _MONTHLY_FIXED_FIELDS.forEach(function(f) {
              var v = t[f];
              if (v && v !== 0) {
                // 找對應 input id
                var inputId = Object.keys(map).find(function(k){ return map[k] === f; });
                if (inputId) {
                  document.getElementById(inputId).value = v;
                  prefilled.push(labels[f] + ' ' + Number(v).toLocaleString());
                }
              }
            });
            if (prefilled.length && hintEl) {
              hintEl.innerHTML = '✨ 已從上次紀錄（' + (t.yearMonth || '') + '）帶入固定費用：' + prefilled.join(' · ') + '<br><span style="opacity:0.7;">可改、不改就按儲存</span>';
              hintEl.style.display = 'block';
            }
          })
          .catch(function(){});
      }
    })
    .catch(function(){});

  _lockScroll();
  document.getElementById('monthlyExpenseModal').classList.add('active');
}
function closeMonthlyExpenseModal() {
  document.getElementById('monthlyExpenseModal').classList.remove('active');
  _unlockScroll();
  _refreshDetailedReportIfDirty();
}
function submitMonthlyExpense() {
  var ym = document.getElementById('meYearMonth').value;
  var errEl = document.getElementById('meError');
  if (!ym) { errEl.textContent = '請選擇月份'; errEl.classList.remove('hidden'); return; }
  errEl.classList.add('hidden');
  var payload = {
    yearMonth: ym,
    laundry:     Number(document.getElementById('meLaundry').value) || 0,
    water:       Number(document.getElementById('meWater').value) || 0,
    electricity: Number(document.getElementById('meElectricity').value) || 0,
    internet:    Number(document.getElementById('meInternet').value) || 0,
    platformFee: Number(document.getElementById('mePlatformFee').value) || 0,
    mortgage:    Number(document.getElementById('meMortgage').value) || 0,
    creditLoan:  Number(document.getElementById('meCreditLoan').value) || 0,
    landTax:     Number(document.getElementById('meLandTax').value) || 0,
    insurance:   Number(document.getElementById('meInsurance').value) || 0,
    other:            Number(document.getElementById('meOther').value) || 0,
    carRentalRebate:  Number(document.getElementById('meCarRentalRebate').value) || 0,
    note:             document.getElementById('meNote').value.trim(),
  };
  _nfyFetch('PUT', '/api/admin/monthly-expense', payload)
    .then(function(res) {
      if (res && res.success) {
        closeMonthlyExpenseModal();
        loadFinanceStats();
        showToast('✅ ' + ym + ' 月固定支出已儲存');
      } else {
        errEl.textContent = (res && res.error) || '儲存失敗';
        errEl.classList.remove('hidden');
      }
    })
    .catch(function(e) {
      errEl.textContent = '連線失敗：' + ((e && e.message) || '');
      errEl.classList.remove('hidden');
    });
}
async function submitAddOrder() {
  const name = document.getElementById('addName').value.trim();
  const phone = document.getElementById('addPhone').value.trim();
  const checkIn = document.getElementById('addCheckIn').value;
  const checkOut = document.getElementById('addCheckOut').value;
  const errEl = document.getElementById('addError');
  if (!name || !phone || !checkIn || !checkOut) {
    errEl.textContent = '請填寫姓名、電話、入退房日期';
    errEl.classList.remove('hidden');
    return;
  }
  if (checkOut <= checkIn) {
    errEl.textContent = '退房日期必須晚於入住日期';
    errEl.classList.remove('hidden');
    return;
  }
  errEl.classList.add('hidden');
  const rooms = parseInt(document.getElementById('addRooms').value, 10);
  const extraBeds = parseInt(document.getElementById('addExtraBeds').value, 10);
  const paidDeposit = parseInt(document.getElementById('addDeposit').value, 10) || 0;
  const addonAmount = parseInt(document.getElementById('addAddonAmount').value, 10) || 0;
  const complimentaryAmount = parseInt(document.getElementById('addComplimentaryAmount').value, 10) || 0;
  const hasCarRental = document.getElementById('addHasCarRental').checked;
  const status = document.getElementById('addStatus').value;
  const sourceType = document.getElementById('addSourceType').value;
  const agencyName = document.getElementById('addAgencyName').value.trim();
  const housekeepingNote = document.getElementById('addHousekeepingNote').value.trim();
  const internalNotes = document.getElementById('addInternalNotes').value.trim();
  const prices = NFY_PRICE().rooms;
  const nights = Math.ceil((new Date(checkOut) - new Date(checkIn)) / 86400000);
  const packagePrice = prices[rooms] || 10000;
  const extraBedPrice = extraBeds * 1000;
  const suggestedTotal = (packagePrice + extraBedPrice) * nights;
  const totalRaw = document.getElementById('addTotalPrice').value.trim();
  var totalPrice =
    totalRaw !== '' ? parseInt(totalRaw, 10) : suggestedTotal;
  if (totalRaw !== '' && (isNaN(totalPrice) || totalPrice < 0)) {
    errEl.textContent = '總金額請填有效數字';
    errEl.classList.remove('hidden');
    return;
  }
  if (!totalPrice || totalPrice < 0) {
    errEl.textContent = '無法計算總金額，請選擇日期或手動填寫總金額';
    errEl.classList.remove('hidden');
    return;
  }
  if (paidDeposit > totalPrice) {
    errEl.textContent = '訂金不可超過總金額';
    errEl.classList.remove('hidden');
    return;
  }
  const remainingBalance = totalPrice - paidDeposit;
  _nfyFetch('POST', '/api/admin/orders', {
      adminManual: true,
      name,
      phone,
      email: document.getElementById('addEmail').value.trim(),
      checkIn,
      checkOut,
      rooms,
      extraBeds,
      nights,
      packagePrice,
      extraBedPrice,
      originalTotal: suggestedTotal,
      totalPrice,
      paidDeposit,
      remainingBalance,
      discountCode: '',
      discountAmount: 0,
      addonAmount,
      complimentaryAmount,
      hasCarRental,
      status,
      sourceType,
      agencyName,
      housekeepingNote,
      internalNotes,
      timestamp: new Date().toISOString(),
    })
    .then(function (result) {
      if (result && result.success) {
        closeAddModal();
        loadOrders();
        showToast('✅ 訂單已建立：' + (result.orderID || ''));
      } else {
        errEl.textContent = (result && (result.error || result.message)) || '建立失敗';
        errEl.classList.remove('hidden');
      }
    })
    .catch(function (e) {
      errEl.textContent = '網路錯誤：' + ((e && e.message) || '');
      errEl.classList.remove('hidden');
    });
}

function closeModal() {
  document.getElementById('orderModal').classList.remove('active');
  currentOrder = null;
  _unlockScroll();
}

var lastDetailedReport = null;
function openDetailedReportModal() {
  var yearEl = document.getElementById('financeYear');
  var monthEl = document.getElementById('financeMonth');
  var reportYearEl = document.getElementById('reportYear');
  if (reportYearEl && (!reportYearEl.options || !reportYearEl.options.length)) {
    var y = new Date().getFullYear();
    for (var i = y - 2; i <= y + 1; i++) {
      var opt = document.createElement('option');
      opt.value = i;
      opt.textContent = i + '年';
      if (i === (yearEl ? parseInt(yearEl.value, 10) : y)) opt.selected = true;
      reportYearEl.appendChild(opt);
    }
  }
  if (reportYearEl && yearEl) reportYearEl.value = yearEl.value;
  if (document.getElementById('reportMonth') && monthEl)
    document.getElementById('reportMonth').value = monthEl ? monthEl.value : '0';
  _lockScroll();
  document.getElementById('detailedReportModal').classList.add('active');
  queryDetailedReport();
}
function closeDetailedReportModal() {
  document.getElementById('detailedReportModal').classList.remove('active');
  _unlockScroll();
}
/* ═══ 財報明細鑽取：點任一金額 → 列出組成它的每一筆，能指向訂單的可直接點開 ═══ */
function openBreakdown(kind) {
  var yEl = document.getElementById('reportYear'), mEl = document.getElementById('reportMonth');
  var year = yEl ? parseInt(yEl.value, 10) : new Date().getFullYear();
  var month = mEl ? parseInt(mEl.value, 10) : 0;
  var box = document.getElementById('breakdownModal');
  if (!box) {
    box = document.createElement('div');
    box.id = 'breakdownModal';
    box.className = 'modal';
    box.innerHTML = '<div class="modal-content" style="max-width:640px;"><div id="breakdownBody"></div></div>';
    document.body.appendChild(box);
    box.addEventListener('click', function (e) {
      if (e.target === box || e.target.hasAttribute('data-bd-close')) closeBreakdown();
      var a = e.target.closest('a[data-bd-order]');
      if (a) { e.preventDefault(); closeBreakdown(); viewOrder(a.getAttribute('data-bd-order')); }
    });
  }
  document.getElementById('breakdownBody').innerHTML = '<p class="text-stone-400 p-6">載入中…</p>';
  _lockScroll();
  box.classList.add('active');

  _nfyFetch('GET', '/api/admin/finance/breakdown?year=' + year + '&month=' + month + '&kind=' + encodeURIComponent(kind))
    .then(function (r) {
      var body = document.getElementById('breakdownBody');
      if (!r || !r.success) { body.innerHTML = '<p class="text-red-600 p-6">' + ((r && r.error) || '載入失敗') + '</p>'; return; }
      var nt = function (n) { return (n < 0 ? '−NT$ ' : 'NT$ ') + Math.abs(Number(n) || 0).toLocaleString(); };
      var h = '<div class="flex items-start justify-between gap-3 mb-1">' +
        '<div><h3 class="garamond text-xl font-light text-stone-700">' + r.title + '</h3>' +
        '<p class="text-[11px] text-stone-400 tracking-wider mt-1">' + r.period + '　共 ' + r.count + ' 筆</p></div>' +
        '<button data-bd-close class="text-stone-400 hover:text-stone-600 text-xl leading-none px-2">×</button></div>';
      if (r.note) h += '<p class="text-[10px] mb-3" style="color:#a98b5a;">' + r.note + '</p>';
      /* 明細上方的小計排。目前只有行程代訂用得到：那一列在財報上是「佣金」一個
         數字，但要看懂它得同時看到代收和付給旅行社多少，所以把三個數字放在
         明細的表頭，而不是在財報上多印兩列。 */
      if (r.stats && r.stats.length) {
        h += '<div class="grid gap-2 mb-3" style="grid-template-columns:repeat(' + r.stats.length + ',minmax(0,1fr));">';
        r.stats.forEach(function (st) {
          h += '<div class="rounded-lg px-3 py-2 text-center" style="background:#f7f5f1;">' +
            '<div class="text-[10px] text-stone-400 tracking-[0.12em] mb-1">' + st.label + '</div>' +
            '<div class="garamond font-light" style="font-size:15px;white-space:nowrap;color:' + (st.accent || '#5b5247') + ';">'
            + nt(st.value) + '</div></div>';
        });
        h += '</div>';
      }
      if (!r.rows.length) {
        h += '<p class="text-stone-400 text-sm py-8 text-center">此期間沒有紀錄</p>';
      } else {
        h += '<div class="rounded-xl overflow-hidden border border-stone-100" style="max-height:52vh;overflow-y:auto;">';
        r.rows.forEach(function (row) {
          var name = row.orderID
            ? '<a href="#" data-bd-order="' + row.orderID + '" style="color:#8a6a3a;text-decoration:underline;">' + row.label + '</a>'
            : row.label;
          h += '<div class="flex items-center justify-between gap-3 px-3 py-2 border-b border-stone-100 last:border-b-0 bg-white">' +
            '<div class="min-w-0"><div class="text-sm text-stone-600 truncate">' + name + '</div>' +
            '<div class="text-[10px] text-stone-400 truncate">' + (row.date || '') + (row.sub ? '　' + row.sub : '') + '</div></div>' +
            '<strong class="garamond text-base font-light shrink-0" style="color:' + (row.amount < 0 ? '#a04a40' : '#5b5247') + ';">' + nt(row.amount) + '</strong></div>';
        });
        h += '</div>';
        h += '<div class="flex items-center justify-between pt-3 mt-2 border-t border-stone-200">' +
          '<span class="text-[11px] tracking-[0.12em] text-stone-500">合計</span>' +
          '<strong class="garamond text-lg font-light text-stone-700">' + nt(r.total) + '</strong></div>';
      }
      body.innerHTML = h;
    })
    .catch(function (e) {
      document.getElementById('breakdownBody').innerHTML = '<p class="text-red-600 p-6">連線失敗：' + ((e && e.message) || '') + '</p>';
    });
}
function closeBreakdown() {
  var b = document.getElementById('breakdownModal');
  if (b) b.classList.remove('active');
  _unlockScroll();
}

/* 完整帳目 → 點某一列開子視窗。
   以前的做法是「關掉完整帳目 → 開子視窗 → 子視窗關掉再把完整帳目開回來並重查」，
   副作用有三個：子視窗關掉後常常掉回財務首頁（finance-year 的關閉沒接上回跳）、
   每次都重查一次 detailed（看三項就查三次，難怪慢）、而且回來時捲動位置沒了。
   現在改成完整帳目留在底下不關，子視窗靠 z-index 疊上去（見前面的疊放順序）。
   只有真的寫入過才重查，沒改東西就直接看回原畫面。 */
var _detailedReportDirty = false;
function _refreshDetailedReportIfDirty() {
  var m = document.getElementById('detailedReportModal');
  if (!m || !m.classList.contains('active')) return;
  if (!_detailedReportDirty) return;
  _detailedReportDirty = false;
  queryDetailedReport();
}
function _getReportMonthKey() {
  var yEl = document.getElementById('reportYear');
  var mEl = document.getElementById('reportMonth');
  var y = yEl ? parseInt(yEl.value, 10) : 0;
  var m = mEl ? parseInt(mEl.value, 10) : 0;
  if (!y || !m) return '';        // 全年模式 → 無單一月份，讓編輯 modal 用自己的預設
  return y + '-' + String(m).padStart(2, '0');
}

function queryDetailedReport() {
  var yearEl = document.getElementById('reportYear');
  var monthEl = document.getElementById('reportMonth');
  var year = yearEl ? parseInt(yearEl.value, 10) : new Date().getFullYear(),
    month = monthEl ? parseInt(monthEl.value, 10) : 0;
  document.getElementById('detailedReportContent').innerHTML =
    '<p class="text-stone-400 p-4">載入中…</p>';
  _nfyFetch('GET', '/api/admin/finance/detailed?year=' + year + '&month=' + month)
    .then(function (result) {
      lastDetailedReport = result;
      if (!result || !result.success) {
        document.getElementById('detailedReportContent').innerHTML =
          '<p class="text-red-600 p-4">無法載入報表</p>';
        return;
      }
      var s = result.summary || {};
      var periodLabel = result.year + '年' + (result.month ? result.month + '月' : '全年');
      var html = '<div class="space-y-6 p-2">';
      html +=
        '<h3 class="garamond text-xl font-light text-stone-700">' +
        periodLabel +
        ' 完整摘要</h3>';
      var addonCommission = s.addonCommission != null ? s.addonCommission : (s.addonTotal || 0) - (s.addonCostTotal || 0);
      // ── 收入／支出 兩塊總覽（收入 − 支出 = 淨利，與後台淨利對帳）──
      // 代訂代收為代收代付，只計入「行程佣金」淨額，避免重複計收入
      var costSum = s.costTotal != null
        ? s.costTotal
        : (s.rebateTotal || 0) + (s.complimentaryTotal || 0) + (s.otherCostTotal || 0);
      var totalIncome = (s.revenue || 0) + addonCommission + (s.extraIncomeTotal || 0) + (s.carRentalRebateTotal || 0) + (s.miscIncome || 0);
      var totalExpense = costSum + (s.monthlyExpenseTotal || 0) + (s.housekeepingTotal || 0) + (s.miscExpense || 0);
      var netCalc = s.netIncome != null ? s.netIncome : (totalIncome - totalExpense);
      html += '<div class="grid grid-cols-1 sm:grid-cols-3 gap-4">';
      html += '<div class="rounded-xl p-4" style="background:rgba(122,160,130,0.12);">' +
              '<span class="text-[10px] tracking-wider block mb-2" style="color:#5b7a63;">總收入</span>' +
              '<strong class="garamond text-2xl font-light" style="color:#3f6b4a;">NT$ ' + totalIncome.toLocaleString() + '</strong></div>';
      html += '<div class="rounded-xl p-4" style="background:rgba(180,110,100,0.12);">' +
              '<span class="text-[10px] tracking-wider block mb-2" style="color:#9a5a50;">總支出</span>' +
              '<strong class="garamond text-2xl font-light" style="color:#a04a40;">NT$ ' + totalExpense.toLocaleString() + '</strong></div>';
      html += '<div class="rounded-xl p-4 bg-stone-50">' +
              '<span class="text-[10px] text-stone-400 tracking-wider block mb-2">淨利</span>' +
              '<strong class="garamond text-2xl font-light text-stone-700">NT$ ' + netCalc.toLocaleString() + '</strong></div>';
      html += '</div>';
      html += '<p class="text-[10px] text-stone-400 tracking-wide leading-relaxed">收入＝房間營收＋行程佣金＋其他收入＋車行退佣；支出＝退佣／招待／其他＋月固定支出＋房務費用。代訂代收為代收代付，僅計淨佣金，故不重複列入收入。</p>';
      // ── 優待效益：標準價 vs 實收，差額就是你讓出去的優待成本 ──
      if ((s.standardTotal || 0) > 0) {
        var stdNet = s.standardNetIncome != null ? s.standardNetIncome : netCalc;
        html += '<div class="rounded-xl p-4" style="background:rgba(169,139,90,0.10);border:1px solid rgba(169,139,90,0.25);">';
        html += '<span class="text-[10px] tracking-[0.2em] uppercase block mb-3" style="color:#a98b5a;">優待效益（原價 vs 實收）</span>';
        html += '<div class="grid grid-cols-1 sm:grid-cols-3 gap-4">';
        html += '<div><span class="text-[10px] text-stone-400 tracking-wider block mb-1">標準價總額</span><strong class="garamond text-xl font-light text-stone-600">NT$ ' + (s.standardTotal || 0).toLocaleString() + '</strong></div>';
        html += '<div><span class="text-[10px] text-stone-400 tracking-wider block mb-1">優待總額（讓利）</span><strong class="garamond text-xl font-light" style="color:#a98b5a;">− NT$ ' + (s.concessionTotal || 0).toLocaleString() + '</strong></div>';
        html += '<div><span class="text-[10px] text-stone-400 tracking-wider block mb-1">標準價淨利</span><strong class="garamond text-xl font-light text-stone-600">NT$ ' + stdNet.toLocaleString() + '</strong></div>';
        html += '</div>';
        html += '<p class="text-[10px] text-stone-400 tracking-wide leading-relaxed mt-3">都按標準價賣可賺「標準價淨利」；實際淨利少掉的「優待總額」＝你用折扣／優待換來的成本（標準價淨利 − 實際淨利 = 優待總額）。</p>';
        html += '</div>';
      }
      // ── 分區明細：收入 / 支出 / 現金流 / 其他統計（取代舊的 16 格混排，依雫編指定分頁）──
      // 可編輯的三項（旅行社費用 addon、月固定支出 monthly、房務費用 hk）保留 data-ledger-action，點擊開對應 modal
      var _LA = {
        income:  { bg: 'rgba(122,160,130,0.10)', line: 'rgba(122,160,130,0.40)', text: '#3f6b4a' },
        expense: { bg: 'rgba(180,110,100,0.10)', line: 'rgba(180,110,100,0.40)', text: '#a04a40' },
        cash:    { bg: '#f4f2ee',                line: 'rgba(120,116,104,0.30)', text: '#6b675d' },
        stat:    { bg: '#f7f5f1',                line: 'rgba(120,116,104,0.25)', text: '#8a857a' },
      };
      // opts.drill = 明細類型（點金額看組成的每一筆）；opts.action = 編輯（開對應輸入 modal）
      /* 帳目的一列。兩個可點的目標，各自明確：
           金額（虛線底）→ 看明細
           鉛筆          → 開編輯
         原本是整列掛 data-ledger-action，旁邊再放「明細 ↗」「編輯 ✎」兩個純文字
         標籤。那兩個標籤不是按鈕，點下去會冒泡到整列 —— 想看明細卻開出編輯視窗。
         現在 action 移到鉛筆本身、標籤拿掉，點哪裡發生什麼就沒有歧義。 */
      function _ledgerRow(label, val, opts) {
        opts = opts || {};
        var valStr = opts.unit ? (val.toLocaleString() + opts.unit) : ('NT$ ' + val.toLocaleString());
        var note = opts.note ? ' <span class="text-[10px] text-stone-300">' + opts.note + '</span>' : '';
        var amountEl = '<strong class="garamond ' + (opts.sub ? 'text-sm text-stone-500' : 'text-base text-stone-700') + ' font-light"'
          + (opts.drill
            ? ' data-ledger-drill="' + opts.drill + '" title="看明細"'
              + ' style="cursor:pointer;border-bottom:1px dashed rgba(138,106,58,0.45);"'
            : '') + '>' + valStr + '</strong>';
        // 整列可點的列（月固定支出、房務費用）不掛鉛筆：點哪裡都進得去。
        var pencil = (opts.action && !opts.rowClick)
          ? '<button type="button" data-ledger-action="' + opts.action + '" title="編輯"'
            + ' style="flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;'
            + 'width:30px;height:30px;margin:-6px -4px -6px 0;border:0;background:none;cursor:pointer;color:#b0a090;">'
            + '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
            + ' stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
            + '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>'
            + '</button>'
          : '';
        var rowAttrs = opts.rowClick
          ? ' data-ledger-row="' + opts.rowClick + '" role="button" tabindex="0"'
            + ' style="cursor:pointer;margin:0 -8px;padding-left:8px;padding-right:8px;border-radius:8px;"'
            + ' title="' + (opts.rowTitle || '') + '"'
          : '';
        return '<div class="ledger-row flex items-center justify-between gap-2 py-2 border-b border-stone-100/60 last:border-b-0"'
          + rowAttrs + '>' +
          '<span class="text-xs ' + (opts.sub ? 'text-stone-400' : 'text-stone-500') + '">' + label + note + '</span>' +
          '<span class="flex items-center gap-1.5 shrink-0">' + amountEl + pencil + '</span>' +
          '</div>';
      }
      function _ledgerSection(title, accent, rowsHtml, subLabel, subVal, footerHtml) {
        var subtotal = (subLabel != null)
          ? '<div class="flex items-center justify-between pt-3 mt-1 border-t" style="border-color:' + accent.line + ';">' +
            '<span class="text-[11px] tracking-[0.12em]" style="color:' + accent.text + ';">' + subLabel + '</span>' +
            '<strong class="garamond text-lg font-light" style="color:' + accent.text + ';">NT$ ' + subVal.toLocaleString() + '</strong></div>'
          : '';
        return '<div class="rounded-2xl p-5" style="background:' + accent.bg + ';">' +
          '<div class="text-[11px] tracking-[0.18em] mb-3" style="color:' + accent.text + ';">' + title + '</div>' +
          rowsHtml + subtotal + (footerHtml || '') + '</div>';
      }

      // 收入：空間營收 / 行程佣金 / 其他收入（車行退佣為次要列），小計＝總收入
      // 「其他收入」把訂單上的零星收入和不綁訂單的獨立分錄併成一列：來源不同、
      // 性質一樣，拆兩列只是把同一件事講兩遍，要分辨來源進明細就看得到。
      var incomeRows =
        _ledgerRow('空間營收（房間・折後）', s.revenue || 0, { drill: 'revenue' }) +
        _ledgerRow('行程佣金（代訂淨額）', addonCommission, { drill: 'addon' }) +
        _ledgerRow('其他收入', (s.extraIncomeTotal || 0) + (s.miscIncome || 0), { drill: 'incomeOther' }) +
        ((s.cancellationFeeTotal || 0) > 0
          ? _ledgerRow('取消手續費', s.cancellationFeeTotal || 0, { drill: 'cancellationFee', sub: true })
          : '') +
        _ledgerRow('車行退佣', s.carRentalRebateTotal || 0, { drill: 'carRebate', sub: true });
      // 支出：退佣 / 招待＋其他 / 月固定支出 / 房務費用，小計＝總支出。
      // 獨立分錄的支出併進「招待＋其他支出」，理由同收入側。
      var expenseRows =
        _ledgerRow('退佣（給業者）', s.rebateTotal || 0, { drill: 'rebate' }) +
        _ledgerRow('招待＋其他支出',
          (s.complimentaryTotal || 0) + (s.otherCostTotal || 0) + (s.miscExpense || 0),
          { drill: 'expenseOther' }) +
        _ledgerRow('月固定支出', s.monthlyExpenseTotal || 0,
          { action: 'monthly', rowClick: 'monthly', rowTitle: '編輯整年的月固定支出' }) +
        _ledgerRow('房務費用', s.housekeepingTotal || 0,
          { drill: 'hk', rowClick: 'hk-drill', rowTitle: '看每一筆房務費' });
      // 現金流：已收訂金（待收尾款為次要列）
      var cashRows =
        _ledgerRow('已收訂金', s.totalDeposit || 0, { drill: 'deposit' }) +
        _ledgerRow('剩餘尾款（待收）', s.totalBalance || 0, { drill: 'balance', sub: true });
      // 其他統計：筆數／折抵（代訂代收總額已併入上面的代收代付區塊，不再重複一次）
      var statRows =
        _ledgerRow('訂單數', s.orderCount || 0, { unit: ' 筆' }) +
        _ledgerRow('老客人訂單', s.returningCount || 0, { unit: ' 筆', sub: true }) +
        _ledgerRow('折扣碼折抵', s.totalDiscount || 0, { sub: true });

      html += '<div class="grid grid-cols-1 md:grid-cols-2 gap-4">';
      html += _ledgerSection('收入', _LA.income, incomeRows, '總收入', totalIncome);
      html += _ledgerSection('支出', _LA.expense, expenseRows, '總支出', totalExpense);
      html += _ledgerSection('現金流（代收，不影響淨利）', _LA.cash, cashRows);
      html += _ledgerSection('其他統計', _LA.stat, statRows);
      html += '</div>';
      if (!result.month && (result.monthly || []).length > 0) {
        html +=
          '<h3 class="garamond text-lg font-light text-stone-700 pt-2">月度彙總</h3><div class="overflow-x-auto"><table class="w-full text-sm"><thead><tr class="bg-stone-50"><th class="text-left p-3 text-[10px] text-stone-400 tracking-wider">月份</th><th class="text-right p-3 text-[10px] text-stone-400 tracking-wider">房間營收</th><th class="text-right p-3 text-[10px] text-stone-400 tracking-wider">代訂代收</th><th class="text-right p-3 text-[10px] text-stone-400 tracking-wider">旅行社費用</th><th class="text-right p-3 text-[10px] text-stone-400 tracking-wider">行程佣金</th><th class="text-right p-3 text-[10px] text-stone-400 tracking-wider">退佣等</th><th class="text-right p-3 text-[10px] text-stone-400 tracking-wider">月固定支出</th><th class="text-right p-3 text-[10px] text-stone-400 tracking-wider">房務費用</th><th class="text-right p-3 text-[10px] text-stone-400 tracking-wider">淨利</th></tr></thead><tbody>';
        (result.monthly || []).forEach(function (m) {
          var mAddonCommission = m.addonCommission != null ? m.addonCommission : (m.addonTotal || 0) - (m.addonCostTotal || 0);
          html +=
            '<tr class="border-b border-stone-100"><td class="p-3">' +
            m.month +
            '</td><td class="text-right p-3">' +
            (m.revenue || 0).toLocaleString() +
            '</td><td class="text-right p-3">' +
            (m.addonTotal || 0).toLocaleString() +
            '</td><td class="text-right p-3">' +
            (m.addonCostTotal || 0).toLocaleString() +
            '</td><td class="text-right p-3">' +
            mAddonCommission.toLocaleString() +
            '</td><td class="text-right p-3">' +
            (
              (m.rebateTotal || 0) +
              (m.complimentaryTotal || 0) +
              (m.otherCostTotal || 0)
            ).toLocaleString() +
            '</td><td class="text-right p-3">' +
            (m.monthlyExpenseTotal || 0).toLocaleString() +
            '</td><td class="text-right p-3">' +
            (m.housekeepingTotal || 0).toLocaleString() +
            '</td><td class="text-right p-3 font-medium">' +
            (m.netIncome != null ? m.netIncome : 0).toLocaleString() +
            '</td></tr>';
        });
        html += '</tbody></table></div>';
      }
      html +=
        '<h3 class="garamond text-lg font-light text-stone-700 pt-2">同業退佣統計</h3><div class="overflow-x-auto"><table class="w-full text-sm"><thead><tr class="bg-stone-50"><th class="text-left p-3 text-[10px] text-stone-400 tracking-wider">同業</th><th class="text-right p-3 text-[10px] text-stone-400 tracking-wider">退佣合計</th><th class="text-right p-3 text-[10px] text-stone-400 tracking-wider">訂單數</th></tr></thead><tbody>';
      (result.byAgency || []).forEach(function (a) {
        html +=
          '<tr class="border-b border-stone-100"><td class="p-3">' +
          (a.agencyName || '直客') +
          '</td><td class="text-right p-3">NT$ ' +
          (a.totalRebate || 0).toLocaleString() +
          '</td><td class="text-right p-3">' +
          (a.orderCount || 0) +
          '</td></tr>';
      });
      html += '</tbody></table></div>';
      html +=
        '<h3 class="garamond text-lg font-light text-stone-700 pt-2">訂單明細</h3><div class="flex gap-3 mb-3 items-center"><label class="text-xs text-stone-400">依同業篩選</label><select id="reportAgencyFilter" class="!border !rounded-lg !px-3 !py-2 !bg-white text-sm"><option value="">全部</option>';
      (result.byAgency || []).forEach(function (a) {
        var val = a.agencyName || '直客';
        html +=
          '<option value="' + String(val).replace(/"/g, '&quot;') + '">' + val + '</option>';
      });
      html +=
        '</select></div><div class="rounded-xl border border-stone-100 overflow-hidden" id="reportOrdersContainer">';
      (result.orders || []).forEach(function (o) {
        var agency = (o.agencyName || '').trim() || '直客';
        html +=
          '<div class="border-b border-stone-100 last:border-b-0 report-order-row" data-agency="' +
          String(agency).replace(/"/g, '&quot;') +
          '"><div class="p-3 flex justify-between items-center cursor-pointer hover:bg-stone-50" data-action="toggleReportOrderDetail" data-order-id="' +
          escapeHtml(String(o.orderID || '')) +
          '"><span class="text-sm">' +
          (o.orderID || '') +
          ' ' +
          (o.name || '') +
          ' ' +
          (o.checkIn || '') +
          '</span><span class="text-stone-400 text-sm">NT$ ' +
          (o.totalPrice || 0).toLocaleString() +
          ' · ' +
          agency +
          '</span></div><div id="reportOrder-' +
          String(o.orderID || '').replace(/"/g, '') +
          '" class="hidden px-4 pb-3 text-xs text-stone-500 bg-stone-50">房間營收 ' +
          (o.totalPrice || 0).toLocaleString() +
          ' | 代訂代收 ' +
          (o.addonAmount || 0).toLocaleString() +
          ' | 退佣 ' +
          (o.rebateAmount || 0).toLocaleString() +
          ' | 招待 ' +
          (o.complimentaryAmount || 0).toLocaleString() +
          '</div></div>';
      });
      html += '</div></div>';
      document.getElementById('detailedReportContent').innerHTML = html;
    })
    .catch(function () {
      document.getElementById('detailedReportContent').innerHTML =
        '<p class="text-red-600 p-4">載入失敗</p>';
    });
}
function toggleReportOrderDetail(orderID) {
  var el = document.getElementById('reportOrder-' + orderID);
  if (el) el.classList.toggle('hidden');
}
function filterReportOrdersByAgency() {
  var sel = document.getElementById('reportAgencyFilter');
  var val = sel ? sel.value : '';
  document.querySelectorAll('.report-order-row').forEach(function (el) {
    el.style.display = val === '' || el.getAttribute('data-agency') === val ? '' : 'none';
  });
}
function downloadReportCsv() {
  if (!lastDetailedReport || !lastDetailedReport.success) {
    showToast('請先查詢報表再下載');
    return;
  }
  var result = lastDetailedReport,
    s = result.summary || {};
  var periodLabel =
    result.year + (result.month ? '-' + String(result.month).padStart(2, '0') : '');
  var rows = [
    ['雫旅財務報表', periodLabel],
    [
      '房間營收',
      s.revenue || 0,
      '已收訂金',
      s.totalDeposit || 0,
      '淨利',
      s.netIncome != null ? s.netIncome : 0,
    ],
    [],
  ];
  rows.push([
    '訂單編號',
    '姓名',
    '入住',
    '退房',
    '房間營收',
    '已收訂金',
    '折扣',
    '代訂代收',
    '退佣',
    '招待',
    '其他',
    '其他收入',
    '同業',
  ]);
  (result.orders || []).forEach(function (o) {
    rows.push([
      o.orderID || '',
      o.name || '',
      o.checkIn || '',
      o.checkOut || '',
      o.totalPrice || 0,
      o.paidDeposit || 0,
      o.discountAmount || 0,
      o.addonAmount || 0,
      o.rebateAmount || 0,
      o.complimentaryAmount || 0,
      o.otherCost || 0,
      o.extraIncome || 0,
      (o.agencyName || '').trim() || '直客',
    ]);
  });
  var csv =
    '\uFEFF' +
    rows
      .map(function (r) {
        return r
          .map(function (c) {
            return '"' + String(c).replace(/"/g, '""') + '"';
          })
          .join(',');
      })
      .join('\n');
  var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '雫旅報表_' + periodLabel.replace(/-/g, '') + '.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

// 點擊彈窗外部關閉
document.addEventListener('click', function (e) {
  var bp = document.getElementById('bookingCalDayPopover');
  var ap = document.getElementById('agencyDayPopover');
  if (bp && bp.classList.contains('show') && !bp.contains(e.target)) {
    var calGrid = document.getElementById('bookingCalGrid');
    if (!calGrid || !calGrid.contains(e.target)) bp.classList.remove('show');
  }
  if (ap && ap.classList.contains('show') && !ap.contains(e.target)) {
    var agencyWrap = document.getElementById('agencyCalendarWrap');
    if (!agencyWrap || !agencyWrap.contains(e.target)) ap.classList.remove('show');
  }
});

document.getElementById('orderModal').addEventListener('click', function (e) {
  if (e.target === this) closeModal();
});
document.getElementById('detailedReportModal').addEventListener('click', function (e) {
  if (e.target === this) closeDetailedReportModal();
});
document.getElementById('addModal').addEventListener('click', function (e) {
  if (e.target === this) closeAddModal();
});
document.getElementById('freeWindowsModal').addEventListener('click', function (e) {
  if (e.target === this) closeFreeWindowsModal();
});
document.getElementById('openFreeWindowsBtn').addEventListener('click', function () {
  renderFreeWindows();
  _lockScroll();
  document.getElementById('freeWindowsModal').classList.add('active');
});
document.getElementById('closeFreeWindowsBtn').addEventListener('click', function () {
  closeFreeWindowsModal();
});
function closeFreeWindowsModal() {
  document.getElementById('freeWindowsModal').classList.remove('active');
  _unlockScroll();
}

// Replaced inline event handlers (CSP compliance)
document.getElementById('btnTopSettings').addEventListener('click', function() { toggleTopSettings(); });
document.getElementById('topMenuTabTools').addEventListener('click', function() { switchTab('tools'); toggleTopSettings(); loadVendorContacts(); });
document.getElementById('topMenuLogout').addEventListener('click', function() { adminLogout(); });

// ── 修改密碼 ──────────────────────────────────────────────────
(function() {
  var modal  = document.getElementById('adminChangePwModal');
  var notice = document.getElementById('adminCpNotice');

  document.getElementById('topMenuChangePw').addEventListener('click', function() {
    document.getElementById('adminCpCurrent').value = '';
    document.getElementById('adminCpNew').value = '';
    document.getElementById('adminCpConfirm').value = '';
    notice.textContent = '';
    modal.style.display = 'flex';
    toggleTopSettings(); // 關閉下拉選單
  });

  document.getElementById('adminCpClose').addEventListener('click', function() {
    modal.style.display = 'none';
  });

  modal.addEventListener('click', function(e) {
    if (e.target === modal) modal.style.display = 'none';
  });

  /* 掛在 form 的 submit 而不是按鈕的 click：按鈕是 type="submit"，
     所以滑鼠點和鍵盤 Enter 都會走到這裡，只有一條路。
     表單是 method="dialog" 且不在 <dialog> 裡 —— 萬一這支 js 沒載到，
     送出會依規範直接中止，不會整頁重載，也不會把密碼帶進網址。 */
  document.getElementById('adminCpForm').addEventListener('submit', function(e) {
    e.preventDefault();
    var current = document.getElementById('adminCpCurrent').value;
    var newPw   = document.getElementById('adminCpNew').value;
    var confirm = document.getElementById('adminCpConfirm').value;
    if (!current)               { notice.textContent = '請輸入目前密碼'; return; }
    if (!newPw || newPw.length < 6) { notice.textContent = '新密碼至少 6 個字元'; return; }
    if (newPw !== confirm)      { notice.textContent = '兩次密碼不一致'; return; }
    notice.textContent = '';
    var btn = document.getElementById('adminCpSubmit');
    btn.disabled = true; btn.textContent = '更新中…';
    var token = sessionStorage.getItem('admin_key') || '';
    fetch('/api/drift/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
      body: JSON.stringify({ currentPassword: current, newPassword: newPw })
    })
    .then(function(r) { return r.json(); })
    .then(function(data) {
      btn.disabled = false; btn.textContent = '確認修改';
      if (!data.success) { notice.textContent = data.error || '更新失敗'; return; }
      notice.style.color = '#5a8a6a';
      notice.textContent = '✓ 密碼已更新';
      setTimeout(function() { modal.style.display = 'none'; notice.style.color = ''; }, 1500);
    })
    .catch(function() {
      btn.disabled = false; btn.textContent = '確認修改';
      notice.textContent = '連線失敗，請稍後再試';
    });
  });
})();
document.getElementById('overviewAddOrderBtn').addEventListener('click', function() { openAddModal(); });
document.getElementById('financeYear').addEventListener('change', function() { loadFinanceStats(); });
document.getElementById('financeMonth').addEventListener('change', function() { loadFinanceStats(); });
// 年度淨利目標（工具 & 設定 → 財務目標）：載入現值、按儲存或 Enter 存後端，並即時更新走勢圖及格線。
(function () {
  var ti = document.getElementById('financeTargetInput');
  if (!ti) return;
  var btn = document.getElementById('saveFinanceTargetBtn');
  var msg = document.getElementById('financeTargetMsg');
  _nfyFetch('GET', '/api/admin/finance/target')
    .then(function (r) { if (r && r.success && r.target != null) ti.value = r.target; })
    .catch(function () {});
  function save() {
    var v = Math.max(0, parseInt(ti.value, 10) || 0);
    if (msg) msg.textContent = '儲存中…';
    _nfyFetch('POST', '/api/admin/finance/target', { target: v })
      .then(function () {
        if (msg) { msg.textContent = '已儲存 ✓'; setTimeout(function () { if (msg) msg.textContent = ''; }, 2000); }
        if (typeof loadFinanceStats === 'function') loadFinanceStats();
      })
      .catch(function () { if (msg) msg.textContent = '儲存失敗'; });
  }
  if (btn) btn.addEventListener('click', save);
  ti.addEventListener('keydown', function (e) { if (e.key === 'Enter') save(); });
})();

// ── 其他收支（不綁訂單的獨立分錄）──
function openMiscLedger() { _lockScroll(); document.getElementById('miscLedgerModal').classList.add('active'); loadMiscLedger(); }
function closeMiscLedger() { document.getElementById('miscLedgerModal').classList.remove('active'); _unlockScroll(); }
function _miscPeriod() {
  var y = document.getElementById('financeYear'), m = document.getElementById('financeMonth');
  return { year: y ? y.value : String(new Date().getFullYear()), month: m ? m.value : '0' };
}
function loadMiscLedger() {
  var body = document.getElementById('miscLedgerBody'); if (!body) return;
  var pr = _miscPeriod();
  var today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  var label = (pr.month && pr.month !== '0') ? (pr.year + ' 年 ' + parseInt(pr.month, 10) + ' 月') : (pr.year + ' 全年');
  body.innerHTML =
    '<div class="bg-stone-50 rounded-xl p-4 mb-4">' +
      '<div class="grid grid-cols-2 gap-2 mb-2">' +
        '<input type="date" id="mlDate" value="' + today + '" class="!border !rounded-lg !px-2 !py-2 !bg-white text-sm" />' +
        '<select id="mlType" class="!border !rounded-lg !px-2 !py-2 !bg-white text-sm"><option value="expense">支出</option><option value="income">收入</option></select>' +
      '</div>' +
      '<div class="grid grid-cols-2 gap-2 mb-2">' +
        '<input type="number" id="mlAmount" min="0" placeholder="金額" class="!border !rounded-lg !px-2 !py-2 !bg-white text-sm" />' +
        '<input type="text" id="mlNote" placeholder="備註（修繕、賠償…）" class="!border !rounded-lg !px-2 !py-2 !bg-white text-sm" />' +
      '</div>' +
      '<button id="mlAddBtn" class="btn-primary !py-2 !text-xs w-full">＋ 新增一筆</button>' +
    '</div>' +
    '<div class="text-[10px] text-stone-400 tracking-wider mb-2">' + label + ' 明細</div>' +
    '<div id="mlList" class="space-y-2"><p class="text-stone-400 text-sm">載入中…</p></div>';
  document.getElementById('mlAddBtn').addEventListener('click', addMiscEntry);
  var qs = 'year=' + pr.year + ((pr.month && pr.month !== '0') ? '&month=' + pr.month : '');
  _nfyFetch('GET', '/api/admin/misc-ledger?' + qs).then(renderMiscList)
    .catch(function () { var l = document.getElementById('mlList'); if (l) l.innerHTML = '<p class="text-red-500 text-sm">載入失敗</p>'; });
}
function renderMiscList(r) {
  var list = document.getElementById('mlList'); if (!list) return;
  var nt = function (n) { return 'NT$ ' + (Number(n) || 0).toLocaleString(); };
  var entries = (r && r.entries) || [];
  var head = '<div class="flex justify-between text-xs mb-3 pb-2 border-b border-stone-100">' +
    '<span style="color:#3f6b4a;">收入 ' + nt(r && r.income) + '</span>' +
    '<span style="color:#a04a40;">支出 ' + nt(r && r.expense) + '</span></div>';
  if (!entries.length) { list.innerHTML = head + '<p class="text-stone-400 text-sm">此期間尚無紀錄</p>'; return; }
  list.innerHTML = head + entries.map(function (e) {
    var isInc = e.type === 'income';
    return '<div class="flex items-center justify-between text-sm bg-white border border-stone-100 rounded-lg px-3 py-2">' +
      '<div><span class="text-stone-400 text-xs">' + e.date + '</span> ' +
        '<span style="color:' + (isInc ? '#3f6b4a' : '#a04a40') + '">' + (isInc ? '收 ' : '支 ') + nt(e.amount) + '</span>' +
        (e.note ? ' <span class="text-stone-500">· ' + escapeHtml(e.note) + '</span>' : '') + '</div>' +
      '<button data-ml-del="' + e.id + '" class="text-stone-300 hover:text-red-500 text-xs" style="border:none;background:none;cursor:pointer;">刪除</button></div>';
  }).join('');
  list.querySelectorAll('[data-ml-del]').forEach(function (b) {
    b.addEventListener('click', function () { deleteMiscEntry(b.getAttribute('data-ml-del')); });
  });
}
function addMiscEntry() {
  var amount = parseInt(document.getElementById('mlAmount').value, 10) || 0;
  if (amount <= 0) { showToast('請輸入金額'); return; }
  _nfyFetch('POST', '/api/admin/misc-ledger', {
    date: document.getElementById('mlDate').value,
    type: document.getElementById('mlType').value,
    amount: amount,
    note: document.getElementById('mlNote').value
  }).then(function (r) {
    if (r && r.error) { showToast(r.error); return; }
    loadMiscLedger();
    if (typeof loadFinanceStats === 'function') loadFinanceStats();
  }).catch(function () { showToast('新增失敗'); });
}
function deleteMiscEntry(id) {
  if (!confirm('刪除這筆？')) return;
  _nfyFetch('DELETE', '/api/admin/misc-ledger/' + id)
    .then(function () { loadMiscLedger(); if (typeof loadFinanceStats === 'function') loadFinanceStats(); })
    .catch(function () { showToast('刪除失敗'); });
}
var _openMlBtn = document.getElementById('openMiscLedgerBtn');
if (_openMlBtn) _openMlBtn.addEventListener('click', openMiscLedger);
var _closeMlBtn = document.getElementById('closeMiscLedgerXBtn');
if (_closeMlBtn) _closeMlBtn.addEventListener('click', closeMiscLedger);
var _ovBalCard = document.getElementById('ovPendingBalanceCard');
if (_ovBalCard) _ovBalCard.addEventListener('click', _toggleOvBalance);

// 重新整理鈕已移除（改年/月即自動重載）；月固定支出改在「完整帳目」點細項編輯
// 代收款項只是結果數字、不再點擊（要看每筆代收改從「待結清款項」點月份進去）
// 房務費用 row → 開 modal
var hkCostToggleEl = document.getElementById('hkCostToggle');
if (hkCostToggleEl) hkCostToggleEl.addEventListener('click', function() { openHkCostModal(); });
// 代辦行程費用 row → 開 modal
var addonCostToggleEl = document.getElementById('addonCostToggle');
if (addonCostToggleEl) addonCostToggleEl.addEventListener('click', function() { openAddonCostModal(); });

// 房務 modal — 關閉 / 換月份 / 結算 / 解除結算
var hkCloseBtn = document.getElementById('closeHkCostModalBtn');
if (hkCloseBtn) hkCloseBtn.addEventListener('click', closeHkCostModal);
var hkModalMonthEl = document.getElementById('hkModalMonth');
if (hkModalMonthEl) hkModalMonthEl.addEventListener('change', function() { loadHkCostModalContent(this.value); });
// 結算 / 解除結算 用事件委派（按鈕在 actions 區塊內動態插入）
var hkActionsEl = document.getElementById('hkModalActions');
if (hkActionsEl) {
  hkActionsEl.addEventListener('click', function(e) {
    var t = e.target;
    if (!t) return;
    if (t.id === 'hkSettleBtn2') {
      var m = t.dataset.month;
      if (!m) return;
      if (!confirm('確認對「' + m + '」進行月結？月結後本月所有清潔費與雜項不可修改（但可再點解除結算還原）。')) return;
      t.disabled = true; t.textContent = '結算中…';
      _nfyFetch('POST', '/api/hk/settle', { month: m })
        .then(function(d) {
          if (!d || !d.success) { showToast('結算失敗：' + (d && d.error || '')); t.disabled = false; t.textContent = '結算此月'; return; }
          loadHkCostModalContent(m);
          loadFinanceStats();
        })
        .catch(function(err) { showToast('失敗：' + err); t.disabled = false; });
    } else if (t.id === 'hkUnsettleBtn') {
      var m2 = t.dataset.month;
      if (!m2) return;
      if (!confirm('解除「' + m2 + '」的月結？解除後可以再編輯清潔費與雜項。')) return;
      t.disabled = true; t.textContent = '處理中…';
      _nfyFetch('POST', '/api/hk/unsettle', { month: m2 })
        .then(function(d) {
          if (!d || !d.success) { showToast('解除失敗：' + (d && d.error || '')); t.disabled = false; t.textContent = '解除結算'; return; }
          loadHkCostModalContent(m2);
          loadFinanceStats();
        })
        .catch(function(err) { showToast('失敗：' + err); t.disabled = false; });
    }
  });
}

// 代辦行程 modal — 關閉 / 換月份 / inline input save
var addonCloseBtn = document.getElementById('closeAddonCostModalBtn');
if (addonCloseBtn) addonCloseBtn.addEventListener('click', closeAddonCostModal);
var addonModalMonthEl = document.getElementById('addonModalMonth');
if (addonModalMonthEl) addonModalMonthEl.addEventListener('change', function() { loadAddonCostModalContent(this.value); });
// 代辦行程 inline input blur 自動儲存（事件綁在 modal content 上）
var addonModalContentEl = document.getElementById('addonModalContent');
if (addonModalContentEl) {
  addonModalContentEl.addEventListener('blur', function(e) {
    var t = e.target;
    if (!t || !t.dataset || !t.dataset.addonInputId) return;
    _addonSaveOne(t.dataset.addonInputId, t.value);
  }, true);
  addonModalContentEl.addEventListener('keydown', function(e) {
    if (e.key !== 'Enter') return;
    var t = e.target;
    if (!t || !t.dataset || !t.dataset.addonInputId) return;
    t.blur();
  });
}
document.getElementById('openDetailedReportBtn').addEventListener('click', function() { openDetailedReportModal(); });
document.getElementById('closeMonthlyExpenseXBtn').addEventListener('click', function() { closeMonthlyExpenseModal(); });
document.getElementById('submitMonthlyExpenseBtn').addEventListener('click', function() { submitMonthlyExpense(); });
document.getElementById('closeMonthlyExpenseCancelBtn').addEventListener('click', function() { closeMonthlyExpenseModal(); });
document.getElementById('closeBookingCalPopoverBtn').addEventListener('click', function() { closeBookingCalPopover(); });
// 點 backdrop 也關閉
var _bcdBackdrop = document.getElementById('bookingCalDayPopoverBackdrop');
if (_bcdBackdrop) _bcdBackdrop.addEventListener('click', function() { closeBookingCalPopover(); });
document.getElementById('filterStatus').addEventListener('change', function() { filterOrders(); });
document.getElementById('searchInput').addEventListener('input', function() { filterOrders(); });
// settings-section-headers: event delegation
/* 說明 & 備忘的常用指令。寫在 JS 裡而不是 HTML，是為了讓每一條都能
   配一顆複製鈕 —— 指令最怕手抄抄錯。按鈕用事件委派，CSP 擋行內處理器。 */
var _HANDBOOK_CMDS = [
  ['部署（動到 worker 會自動跑 Actions）', 'git push'],
  ['部署前確認不會炸', 'cd worker && npx wrangler deploy --dry-run'],
  ['完整備份到桌面', 'npm run backup'],
  ['查正式資料庫', 'cd worker && npx wrangler d1 execute dropinn-db --remote --command "SELECT COUNT(*) FROM orders"'],
  ['本機測試環境', 'cd worker && npx wrangler dev --port 8788 --local'],
  ['海報重新匯出', 'cd ../網頁/fb-poster && node export.mjs'],
];

function _renderHandbookCmds() {
  var box = document.getElementById('handbookCmds');
  if (!box || box.dataset.ready) return;
  box.dataset.ready = '1';
  box.innerHTML = _HANDBOOK_CMDS.map(function (c, i) {
    return '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' +
      '<span class="text-[11px] text-stone-400" style="flex:0 0 auto;min-width:9.5rem;">' + c[0] + '</span>' +
      '<code class="bg-stone-50 border border-stone-200 rounded px-2 py-1 text-[11px] text-stone-700" ' +
        'style="flex:1 1 15rem;overflow-x:auto;white-space:nowrap;">' + c[1] + '</code>' +
      '<button type="button" data-copy-cmd="' + i + '" class="btn-outline !py-1 !px-2 !text-[11px]" style="flex:0 0 auto;">複製</button>' +
    '</div>';
  }).join('');
}

document.addEventListener('click', function (e) {
  var b = e.target.closest && e.target.closest('[data-copy-cmd]');
  if (!b) return;
  var cmd = (_HANDBOOK_CMDS[Number(b.getAttribute('data-copy-cmd'))] || [])[1];
  if (!cmd) return;
  var label = b.textContent;
  var flash = function (t) { b.textContent = t; setTimeout(function () { b.textContent = label; }, 1600); };
  // 剪貼簿 API 在非安全情境或權限被擋時會失敗。失敗就退而求其次：
  // 把那段指令選起來，使用者按 Ctrl/Cmd+C 就好，不要只丟一句「失敗」。
  var fallback = function () {
    var code = b.parentNode && b.parentNode.querySelector('code');
    if (!code) { flash('複製失敗'); return; }
    var r = document.createRange(); r.selectNodeContents(code);
    var sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
    flash('已選取，按 Ctrl+C');
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(cmd).then(function () { flash('已複製'); }).catch(fallback);
  } else {
    fallback();
  }
});

document.querySelectorAll('.settings-section-header[data-section-toggle]').forEach(function(el) {
  el.addEventListener('click', function() { toggleSection(el.getAttribute('data-section-toggle')); });
});
document.getElementById('exportOrdersCsvBtn').addEventListener('click', function() { exportOrdersCsv(); });
document.getElementById('manualMarkCompletedBtn').addEventListener('click', function() { manualMarkCompleted(); });
document.getElementById('downloadBackupBtn').addEventListener('click', function() { downloadBackup(); });
document.getElementById('openYearExpenseBtn').addEventListener('click', function () { openFinanceYearExpense(new Date().getFullYear()); });
document.getElementById('loadQuickCheckBtn').addEventListener('click', function() { loadQuickCheck(); });
document.getElementById('submitRecommendationRecordBtn').addEventListener('click', function() { submitRecommendationRecord(); });
document.getElementById('loadRecommendationRecordsBtn').addEventListener('click', function() { loadRecommendationRecords(); });
document.getElementById('agencyReviewRefreshBtn').addEventListener('click', function(e) { e.preventDefault(); e.stopPropagation(); loadAgencyPendingList(); loadAgencyApprovedList(); });
document.getElementById('couponType').addEventListener('change', function() { updateCouponValueHint(); });
document.getElementById('saveCouponBtn').addEventListener('click', function() { saveCoupon(); });
document.getElementById('clearCouponFormBtn').addEventListener('click', function() { clearCouponForm(); });
document.getElementById('hkPrevMonthBtn').addEventListener('click', function() { hkPrevMonth(); });
document.getElementById('hkNextMonthBtn').addEventListener('click', function() { hkNextMonth(); });
document.getElementById('agencyQueryAgency').addEventListener('change', function() { onAgencyFilterChange(); });
document.getElementById('loadAllAgencyDataBtn').addEventListener('click', function() { loadAllAgencyData(); });
document.getElementById('closeAgencyDayPopoverBtn').addEventListener('click', function() { closeAgencyDayPopover(); });
document.getElementById('closeAddModalXBtn').addEventListener('click', function() { closeAddModal(); });
document.getElementById('submitAddOrderBtn').addEventListener('click', function() { submitAddOrder(); });
document.getElementById('closeAddModalCancelBtn').addEventListener('click', function() { closeAddModal(); });
document.getElementById('addCheckIn').addEventListener('change', function() { updateAddOrderTotalHint(); });
document.getElementById('addCheckOut').addEventListener('change', function() { updateAddOrderTotalHint(); });
document.getElementById('addRooms').addEventListener('change', function() { updateAddOrderTotalHint(); });
document.getElementById('addExtraBeds').addEventListener('change', function() { updateAddOrderTotalHint(); });
// admin-tab bar: event delegation via data-tab attribute
document.querySelectorAll('.admin-tab[data-tab]').forEach(function(btn) {
  btn.addEventListener('click', function() { switchTab(btn.getAttribute('data-tab')); });
});
document.getElementById('closeOrderModalBtn').addEventListener('click', function() { closeModal(); });
document.getElementById('closeDetailedReportXBtn').addEventListener('click', function() { closeDetailedReportModal(); });

// ── 房務費用・年度總表 ──────────────────────────────
(function () {
  var closeX = document.getElementById('hkyCloseX');
  if (closeX) closeX.addEventListener('click', closeHkYearModal);
  var sel = document.getElementById('hkyYear');
  if (sel) sel.addEventListener('change', function () { _hkyYear = this.value; renderHkYear(); });
  var list = document.getElementById('hkyList');
  if (list) {
    list.addEventListener('click', function (e) {
      var row = e.target.closest('[data-hky-month]');
      if (!row) return;
      openHkCostModal(row.getAttribute('data-hky-month'));   // 疊在年度總表上面
    });
  }
  var modal = document.getElementById('hkYearModal');
  if (modal) {
    modal.addEventListener('click', function (e) { if (e.target === modal) closeHkYearModal(); });
  }
})();
document.getElementById('queryDetailedReportBtn').addEventListener('click', function() { queryDetailedReport(); });
document.getElementById('downloadReportCsvBtn').addEventListener('click', function() { downloadReportCsv(); });
// 完整帳目 modal：年份 / 月份選單改變時自動重新查詢
document.getElementById('reportYear').addEventListener('change', function() { queryDetailedReport(); });
document.getElementById('reportMonth').addEventListener('change', function() { queryDetailedReport(); });

// 完整帳目 modal：卡片點擊 → 開對應 modal（委派事件）
document.getElementById('detailedReportContent').addEventListener('click', function(e) {
  // 先攔金額上的「明細」：點數字看組成的每一筆（不關閉完整帳目，明細關掉就回到原畫面）
  // 整列可點：月固定支出直接進年度總表，房務費用進明細。
  var rowHit = e.target.closest('[data-ledger-row]');
  if (rowHit) {
    e.stopPropagation();
    var what = rowHit.getAttribute('data-ledger-row');
    // 房務費用先給年度總表（一年 12 列），點某個月才進那個月的明細
    if (what === 'hk-drill') {
      var ryHk = document.getElementById('reportYear');
      openHkYearModal(ryHk && ryHk.value);
      return;
    }
    if (what === 'monthly') {
      var rmk0 = _getReportMonthKey();
      var ryEl0 = document.getElementById('reportYear');
      if (!rmk0 && typeof openFinanceYearExpense === 'function') {
        openFinanceYearExpense(ryEl0 && ryEl0.value);
      } else {
        openMonthlyExpenseModal(rmk0);
      }
      return;
    }
  }
  var drill = e.target.closest('[data-ledger-drill]');
  if (drill) { e.stopPropagation(); openBreakdown(drill.getAttribute('data-ledger-drill')); return; }
  var card = e.target.closest('[data-ledger-action]');
  if (!card) return;
  var action = card.getAttribute('data-ledger-action');
  var rmk = _getReportMonthKey();        // 完整帳目目前選的月份（全年模式為空字串）
  // 完整帳目留在底下，子視窗疊上去；關掉子視窗就直接看回原畫面。
  // 編輯目標跟著你正在看的範圍走：看全年就開年度總表，看單月就開那一個月。
  if (action === 'monthly') {
    var ryEl = document.getElementById('reportYear');
    if (!rmk && typeof openFinanceYearExpense === 'function') {
      openFinanceYearExpense(ryEl && ryEl.value);
    } else {
      openMonthlyExpenseModal(rmk);
    }
  }
  else if (action === 'hk') {
    var ryHk2 = document.getElementById('reportYear');
    if (rmk) openHkCostModal(rmk); else openHkYearModal(ryHk2 && ryHk2.value);
  }
  else if (action === 'addon') openAddonCostModal(rmk);
});

// ── 重設密碼功能（同業管理）────────────────────────────────────
function agencyResetPassword(loginId) {
  if (!loginId || !confirm('確定重設「' + loginId + '」的密碼為 123456？')) return;
  _nfyFetch('PATCH', '/api/admin/agency/' + encodeURIComponent(loginId) + '/approve')
    .then(function(data) {
      if (data && data.success) {
        showToast('密碼已重設為 123456，對方下次登入時需修改密碼。');
      } else {
        showToast('重設失敗：' + ((data && data.error) || '未知錯誤'));
      }
    })
    .catch(function() { showToast('連線失敗'); });
}

// ── 事件委派（取代所有動態 onclick 屬性，CSP 合規）────────────

// 總覽 upcoming 列表：點擊開啟訂單
var overviewUpcoming = document.getElementById('overviewUpcoming');
if (overviewUpcoming) {
  overviewUpcoming.addEventListener('click', function(e) {
    var item = e.target.closest('[data-action="viewOrder"]');
    if (!item) return;
    viewOrder(item.dataset.orderId);
  });
}

// 房務費用小卡：點擊跳財務 tab 並選當月
// 折扣碼列表：編輯按鈕
var couponListWrap = document.getElementById('couponListWrap');
if (couponListWrap) {
  couponListWrap.addEventListener('click', function(e) {
    var btn = e.target.closest('[data-action="editCoupon"]');
    if (!btn) return;
    try { editCoupon(JSON.parse(btn.dataset.params)); } catch(ex) { console.error(ex); }
  });
}

// 同業待審清單：核准 / 拒絕 / 刪除
var agencyPendingListWrap = document.getElementById('agencyPendingListWrap');
if (agencyPendingListWrap) {
  agencyPendingListWrap.addEventListener('click', function(e) {
    var btn = e.target.closest('[data-action]');
    if (!btn) return;
    var action = btn.dataset.action;
    var lid = btn.dataset.lid;
    var eid = btn.dataset.eid;
    if (action === 'agencyApproveOne') agencyApproveOne(lid, eid);
    else if (action === 'agencyRejectOne') agencyRejectOne(lid, eid);
    else if (action === 'agencyDeleteOne') agencyDeleteOne(lid, eid);
  });
}

// 同業已核准清單：可見夥伴 / 重設密碼 / 刪除
var agencyApprovedListWrap = document.getElementById('agencyApprovedListWrap');
if (agencyApprovedListWrap) {
  agencyApprovedListWrap.addEventListener('click', function(e) {
    var btn = e.target.closest('[data-action]');
    if (!btn) return;
    var action = btn.dataset.action;
    var lid = btn.dataset.lid;
    var eid = btn.dataset.eid;
    if (action === 'openVpModal') openVpModal(lid);
    else if (action === 'agencyResetPassword') agencyResetPassword(lid);
    else if (action === 'agencyDeleteApprovedRow') agencyDeleteApprovedRow(lid, eid);
  });
}

// 群組成員：移除 / 加入
var agencyGroupListWrap = document.getElementById('agencyGroupListWrap');
if (agencyGroupListWrap) {
  agencyGroupListWrap.addEventListener('click', function(e) {
    var btn = e.target.closest('[data-action]');
    if (!btn) return;
    var action = btn.dataset.action;
    if (action === 'removeGroupMember') {
      removeGroupMember(btn.dataset.groupId, btn.dataset.agencyId2);
    } else if (action === 'addGroupMember') {
      addGroupMember(btn.dataset.groupId);
    }
  });
}

// 同業日曆：上個月 / 下個月 / 日期格點擊
var agencyCalendarWrap = document.getElementById('agencyCalendarWrap');
if (agencyCalendarWrap) {
  agencyCalendarWrap.addEventListener('click', function(e) {
    var btn = e.target.closest('[data-action]');
    if (!btn) return;
    var action = btn.dataset.action;
    if (action === 'agencyCalPrev') {
      _agencyCalMonth--;
      if (_agencyCalMonth < 0) { _agencyCalMonth = 11; _agencyCalYear--; }
      renderAgencyCalendar();
    } else if (action === 'agencyCalNext') {
      _agencyCalMonth++;
      if (_agencyCalMonth > 11) { _agencyCalMonth = 0; _agencyCalYear++; }
      renderAgencyCalendar();
    } else if (action === 'showAgencyDayDetail') {
      showAgencyDayDetail(btn.dataset.date);
    }
  });
}

// 訂單分頁
var orderPagination = document.getElementById('orderPagination');
if (orderPagination) {
  orderPagination.addEventListener('click', function(e) {
    var btn = e.target.closest('[data-action="changePage"]');
    if (!btn) return;
    _changePage(parseInt(btn.dataset.page, 10));
  });
}

// 主訂單日曆格點擊
var bookingCalGrid = document.getElementById('bookingCalGrid');
if (bookingCalGrid) {
  bookingCalGrid.addEventListener('click', function(e) {
    var cell = e.target.closest('[data-action="showBookingDayInfo"]');
    if (!cell) return;
    showBookingDayInfo(cell.dataset.date);
  });
}

// 房務日曆：沿用訂單 popover，讓三個日曆操作一致
var hkCalGrid = document.getElementById('hkCalGrid');
if (hkCalGrid) {
  hkCalGrid.addEventListener('click', function(e) {
    var cell = e.target.closest('[data-action="showBookingDayInfo"]');
    if (!cell) return;
    showBookingDayInfo(cell.dataset.date);
  });
}

// 日曆 popover 內「編輯訂單」按鈕（closePopover + viewOrder）+ 房務備注 inline 儲存
var bookingCalDayPopover = document.getElementById('bookingCalDayPopover');
if (bookingCalDayPopover) {
  bookingCalDayPopover.addEventListener('click', function(e) {
    // 編輯訂單
    var viewBtn = e.target.closest('[data-action="calPopoverViewOrder"]');
    if (viewBtn) {
      closeBookingCalPopover();
      viewOrder(viewBtn.dataset.orderId);
      return;
    }
    // 儲存房務備注（PATCH /api/orders/:id）
    var saveBtn = e.target.closest('[data-action="saveHkNote"]');
    if (saveBtn) {
      var oid = saveBtn.dataset.orderId;
      var ta = bookingCalDayPopover.querySelector('textarea[data-hk-note-id="' + oid + '"]');
      if (!ta) return;
      var note = ta.value;
      saveBtn.disabled = true;
      var originalText = saveBtn.textContent;
      saveBtn.textContent = '儲存中…';
      _nfyFetch('PATCH', '/api/orders/' + encodeURIComponent(oid), { housekeepingNote: note })
        .then(function() {
          saveBtn.textContent = '✓ 已存';
          // 同步本機快取，下次再開 popover 就是新值
          allOrders.forEach(function(o) { if (String(o.orderID) === String(oid)) o.housekeepingNote = note; });
          Object.keys(hkCache).forEach(function(mk) {
            (hkCache[mk] || []).forEach(function(o) { if (String(o.orderID) === String(oid)) o.housekeepingNote = note; });
          });
          setTimeout(function() {
            saveBtn.textContent = originalText;
            saveBtn.disabled = false;
          }, 1200);
        })
        .catch(function(err) {
          saveBtn.textContent = '✕ 失敗';
          console.error('saveHkNote failed', err);
          setTimeout(function() {
            saveBtn.textContent = originalText;
            saveBtn.disabled = false;
          }, 1600);
        });
    }
  });
}

// 訂單表格：查看詳情按鈕
var orderTableBody = document.getElementById('orderTableBody');
if (orderTableBody) {
  orderTableBody.addEventListener('click', function(e) {
    var btn = e.target.closest('[data-action="viewOrder"]');
    if (!btn) return;
    viewOrder(btn.dataset.orderId);
  });
}

// 訂單 Modal 內容（modalContent）：複製 LINE 訊息按鈕
var modalContent = document.getElementById('modalContent');
if (modalContent) {
  modalContent.addEventListener('click', function(e) {
    var btn = e.target.closest('[data-action="copyLineAgreementMsg"]');
    if (!btn) return;
    _copyLineAgreementMsg(btn.dataset.orderId, btn.dataset.name, btn.dataset.checkIn, btn.dataset.checkOut);
  });
}

// 財務報表明細：展開/收合訂單列
var detailedReportContent = document.getElementById('detailedReportContent');
if (detailedReportContent) {
  detailedReportContent.addEventListener('click', function(e) {
    var row = e.target.closest('[data-action="toggleReportOrderDetail"]');
    if (!row) return;
    toggleReportOrderDetail(row.dataset.orderId);
  });
}

/* ═══ PWA：註冊 Service Worker（加到主畫面後像 App 開啟、日後接推播）═══
   SW 一律網路優先，只在離線時吃快取——不會像一般 PWA 那樣把改版擋在快取後面。 */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/notforyou/sw.js', { scope: '/notforyou/' })
      .then(function (reg) { reg.update(); })   // 每次開啟主動檢查新版
      .catch(function (e) { console.warn('[pwa] SW 註冊失敗（不影響後台功能）', e); });
  });
}

/* 數字欄位防滾輪誤改（使用者回報：「招待費輸入完，金額尾數會隨機跳動」）
   瀏覽器原生行為：<input type="number"> 取得焦點後，在其上滾動頁面＝調整數值。
   打完金額往下捲去按儲存，滑鼠正好經過欄位就會無聲改掉數字——金額因此出現怪尾數。
   對策：聚焦中的數字欄位一律吞掉滾輪事件（頁面照常捲動，只是不改值）。
   passive:false 是必要的，否則 preventDefault 無效。 */
document.addEventListener('wheel', function (e) {
  var el = document.activeElement;
  if (el && el.tagName === 'INPUT' && el.type === 'number' && el === e.target) {
    el.blur();          // 失焦後瀏覽器就不會調整數值，頁面仍正常捲動
  }
}, { passive: true });

/* ── 供應商聯絡電話（工具 & 設定）──────────────────────────
   車行抵達前一天會打給客人安排接送，客人不認得號碼常常不接。
   填了電話之後，客人的預訂確認信會顯示號碼並提醒留意陌生來電。
   只列「實際有訂單」的供應商——tour_products 有 56 家，全列出來反而難找。 */
function loadVendorContacts() {
  var box = document.getElementById('vendorContactList');
  if (!box) return;
  _nfyFetch('GET', '/api/admin/vendor-contacts').then(function (res) {
    var list = (res && res.success && res.vendors) || [];
    if (!list.length) {
      box.innerHTML = '<div class="text-xs text-stone-400">目前沒有供應商訂單</div>';
      return;
    }
    box.innerHTML = list.map(function (v) {
      var vn = String(v.vendor).replace(/"/g, '&quot;');
      return '<div class="flex items-center flex-wrap gap-2" data-vendor="' + vn + '">' +
        '<span class="text-sm text-stone-600" style="min-width:110px">' + vn + '</span>' +
        '<input type="tel" class="vc-phone !border !rounded-lg !px-3 !py-2 !bg-white" ' +
          'style="width:150px" placeholder="0900-000-000" value="' +
          String(v.phone || '').replace(/"/g, '&quot;') + '">' +
        '<input type="text" class="vc-note !border !rounded-lg !px-3 !py-2 !bg-white" ' +
          'style="width:190px" placeholder="備註（例：接送找小陳）" value="' +
          String(v.note || '').replace(/"/g, '&quot;') + '">' +
        '<button class="vc-save btn-outline !py-2 !px-4 !text-xs">儲存</button>' +
        '<span class="vc-msg text-xs text-stone-400"></span>' +
      '</div>';
    }).join('');
  });
}

document.addEventListener('click', function (e) {
  var btn = e.target.closest && e.target.closest('.vc-save');
  if (!btn) return;
  var row = btn.closest('[data-vendor]');
  if (!row) return;
  var msg = row.querySelector('.vc-msg');
  btn.disabled = true;
  _nfyFetch('PUT', '/api/admin/vendor-contacts', {
    vendor: row.dataset.vendor,
    phone: row.querySelector('.vc-phone').value.trim(),
    note: row.querySelector('.vc-note').value.trim(),
  }).then(function (res) {
    btn.disabled = false;
    if (msg) {
      msg.textContent = (res && res.success) ? '已儲存 ✓' : ((res && res.error) || '儲存失敗');
      setTimeout(function () { msg.textContent = ''; }, 2000);
    }
  });
});

/* ═══════════════════════════════════════════════════════════════
   訂房設定與關房

   匯款帳號、開放訂房範圍、花火節時程存在 site_config；關房存 closures。
   四項以前都寫死在程式裡，改一次要發一次版 —— 匯款帳號甚至是 Cloudflare
   secret，只能從命令列改。

   CSP：本站 script-src 沒有 'unsafe-inline'，onclick 一律靜默失效。
   所有按鈕都用 addEventListener，動態產生的用事件委派。
═══════════════════════════════════════════════════════════════ */

let _closureCache = [];

/* 把人數算給老闆看。基本人數和加床上限是兩個獨立數字，
   「每間 2 人、最多加 2 床」換算成「10 人、加床 12 人」才看得懂。 */
function _renderGuestsHint() {
  var el = document.getElementById('setGuestsHint');
  if (!el) return;
  var per  = Number(document.getElementById('setGuestsPerRoom').value) || 0;
  var beds = Number(document.getElementById('setMaxBeds').value) || 0;
  var max  = 3;
  if (document.getElementById('setRoom4').checked) max = 4;
  if (document.getElementById('setRoom5').checked) max = 5;
  el.textContent = '目前：' + max + ' 間全開 ' + (max * per) + ' 人，加滿 '
                 + beds + ' 床可到 ' + (max * per + beds) + ' 人。';
}

function _bkMsg(id, text, ok) {
  var el = document.getElementById(id);
  if (!el) return;
  el.textContent = text || '';
  el.className = 'text-xs ' + (ok === true ? 'text-emerald-600' : ok === false ? 'text-rose-600' : 'text-stone-400');
}

/* 滾動月數一律從後端拿（getAdminSettings 的 openMonths）。以前這裡寫死 18，
   後端預設一改，後台就會對著客人說謊。 */
function _months(d) {
  var n = Number(d && d.openMonths) || 6;
  var t = document.getElementById('setOpenMonths');
  if (t) t.textContent = String(n);   // 下面那段說明文字也跟著換
  var f = document.getElementById('setOpenMonthsInput');
  if (f && document.activeElement !== f) f.value = n;   // 正在打字就別搶
  return n;
}

/* 開放範圍的狀態列。只顯示「開放到 X」不夠 —— 使用者看不出那是自己填的
   還是系統自動算的，也看不出快到期了。剩不到 60 天跳橘字，過期跳紅字。 */
function _renderOpenUntil(d) {
  var el = document.getElementById('setOpenUntil');
  if (!el) return;
  var days = Math.round((Date.parse(d.openUntil) - Date.parse(d.today)) / 86400000);

  if (d.openExpired) {
    el.textContent = '⚠️ 你填的日期已經過了，現在自動開放到 ' + d.openUntil +
                     '（往後 ' + _months(d) + ' 個月）。要改請填新日期，或按清空維持自動。';
    el.className = 'text-xs text-rose-600 mt-2';
    return;
  }
  if (d.openMode === 'auto') {
    el.textContent = '自動模式：開放到 ' + d.openUntil + '（往後 ' + _months(d) +
                     ' 個月，每天往後推，不會過期）';
    el.className = 'text-xs text-stone-400 mt-2';
    return;
  }
  _months(d);
  el.textContent = '開放到 ' + d.openUntil + '，還剩 ' + days + ' 天' +
                   (days < 60 ? ' —— 快到了，記得往後延或清空改回自動' : '');
  el.className = 'text-xs mt-2 ' + (days < 60 ? 'text-amber-600' : 'text-stone-400');
}

async function loadBookingSettings() {
  try {
    var d = await _nfyFetch('GET', '/api/admin/settings');
    if (!d || !d.success) throw new Error(d && d.error ? d.error : '讀取失敗');

    document.getElementById('setBankInfo').value   = d.bankInfo || '';
    document.getElementById('setOpenUntilInput').value = d.openUntilInput || '';
    document.getElementById('setOpenMonthsInput').value = d.openMonths || 6;
    document.getElementById('setFwYear').value     = (d.fireworks && d.fireworks.year)   || '';
    document.getElementById('setFwSeason').value   = (d.fireworks && d.fireworks.season) || '';
    document.getElementById('setFwUrl').value      = (d.fireworks && d.fireworks.url)    || '';

    // 房價。順便更新本頁的共用價格，不用等那支 fetch 回來。
    var p = d.pricing || {};
    if (p.rooms) {
      document.getElementById('setPrice3').value = p.rooms[3];
      document.getElementById('setPrice4').value = p.rooms[4];
      document.getElementById('setPrice5').value = p.rooms[5];
    }
    document.getElementById('setExtraBed').value    = p.extraBed;
    document.getElementById('setDepositRate').value = p.depositRate;
    if (p.rooms) _nfyPricing = p;

    // 入住規則
    var st = d.stay || {};
    document.getElementById('setCheckIn').value       = st.checkIn || '';
    document.getElementById('setCheckOut').value      = st.checkOut || '';
    document.getElementById('setLateFee').value       = st.lateCheckoutFee;
    document.getElementById('setHelperHours').value   = st.helperHours || '';
    document.getElementById('setGuestsPerRoom').value = st.guestsPerRoom;
    document.getElementById('setMaxBeds').value       = st.maxExtraBeds;
    var on = st.enabledRooms || [3, 4, 5];
    document.getElementById('setRoom3').checked = on.indexOf(3) >= 0;
    document.getElementById('setRoom4').checked = on.indexOf(4) >= 0;
    document.getElementById('setRoom5').checked = on.indexOf(5) >= 0;
    _renderGuestsHint();

    _renderOpenUntil(d);

    // 分辨「資料庫沒設、正在吃舊的 Cloudflare secret」和「真的空白」。
    // 兩者畫面上都是有字或沒字，看不出來，但意義差很多：前者改了這裡才會生效。
    var hint = document.getElementById('setBankHint');
    if (d.bankFromEnv && d.bankInfo) {
      hint.textContent = '目前顯示的是舊的 Cloudflare secret 值。在這裡存一次之後就改由這裡管理。';
    } else if (!d.bankInfo) {
      hint.textContent = '⚠️ 尚未設定 —— 客人現在收到的匯款資訊是空白的。';
      hint.className = 'text-[10px] text-rose-500 mt-1 tracking-wide';
    } else {
      hint.textContent = '';
    }

    await loadClosures();
  } catch (e) {
    _bkMsg('bookingSettingsMsg', '讀取失敗：' + e.message, false);
  }
}

/* 手滑防呆。後端的上限放到 200000，因為「多少才算離譜」沒有客觀答案 ——
   真要漲價就該讓他漲。但打錯一個 0（14800 → 148000）同樣落在範圍內，
   而且錯的話客人會直接看到十倍價格。所以在這裡攔：只要某個價格變動
   超過一半，就把「從多少改成多少」念出來讓他確認。
   擋的是手滑，不是合理的調整。 */
function _priceSanityOk(oldP, newP) {
  if (!oldP || !oldP.rooms) return true;   // 沒有舊值可比就不攔
  var out = [];
  var check = function (label, before, after) {
    before = Number(before); after = Number(after);
    if (!Number.isFinite(before) || !Number.isFinite(after) || before <= 0) return;
    if (after > before * 1.5 || after < before * 0.5) {
      out.push('・' + label + '：' + before.toLocaleString() + ' → ' + after.toLocaleString());
    }
  };
  check('3 間', oldP.rooms[3], newP.rooms[3]);
  check('4 間', oldP.rooms[4], newP.rooms[4]);
  check('5 間', oldP.rooms[5], newP.rooms[5]);
  check('加床', oldP.extraBed, newP.extraBed);
  if (!out.length) return true;
  return confirm('這幾項價格變動超過一半，確定嗎？\n\n' + out.join('\n')
               + '\n\n存下去之後客人看到的報價和實際收費會立刻跟著變。');
}

async function saveBookingSettings() {
  var _newPricing = {
    rooms: {
      3: document.getElementById('setPrice3').value,
      4: document.getElementById('setPrice4').value,
      5: document.getElementById('setPrice5').value,
    },
    extraBed:    document.getElementById('setExtraBed').value,
    depositRate: document.getElementById('setDepositRate').value,
  };
  if (!_priceSanityOk(_nfyPricing, _newPricing)) return;

  var _rooms = [];
  if (document.getElementById('setRoom3').checked) _rooms.push(3);
  if (document.getElementById('setRoom4').checked) _rooms.push(4);
  if (document.getElementById('setRoom5').checked) _rooms.push(5);
  if (!_rooms.length) {
    _bkMsg('bookingSettingsMsg', '至少要開放一種包棟規模，不然客人沒東西可訂');
    return;
  }
  _bkMsg('bookingSettingsMsg', '儲存中…');
  try {
    var d = await _nfyFetch('POST', '/api/admin/settings', {
      bankInfo:  document.getElementById('setBankInfo').value,
      openUntil: document.getElementById('setOpenUntilInput').value,
      openMonths: document.getElementById('setOpenMonthsInput').value,
      fireworks: {
        year:   document.getElementById('setFwYear').value,
        season: document.getElementById('setFwSeason').value,
        url:    document.getElementById('setFwUrl').value,
      },
      pricing: _newPricing,
      stay: {
        checkIn:         document.getElementById('setCheckIn').value,
        checkOut:        document.getElementById('setCheckOut').value,
        lateCheckoutFee: document.getElementById('setLateFee').value,
        helperHours:     document.getElementById('setHelperHours').value,
        guestsPerRoom:   document.getElementById('setGuestsPerRoom').value,
        maxExtraBeds:    document.getElementById('setMaxBeds').value,
        enabledRooms:    _rooms,
      },
    });
    if (!d || !d.success) throw new Error(d && d.error ? d.error : '儲存失敗');
    _renderOpenUntil(d);
    if (d.pricing && d.pricing.rooms) _nfyPricing = d.pricing;
    _bkMsg('bookingSettingsMsg', '已儲存', true);
    document.getElementById('setBankHint').textContent = '';
    // 客人端快取 6 小時，所以改完不會馬上看到。講清楚免得以為沒存成功。
    setTimeout(function () {
      _bkMsg('bookingSettingsMsg', '客人端最長 6 小時後更新（重新整理他們的頁面會立刻生效）');
    }, 2500);
  } catch (e) {
    _bkMsg('bookingSettingsMsg', '儲存失敗：' + e.message, false);
  }
}

async function loadClosures() {
  var host = document.getElementById('closureList');
  if (!host) return;
  try {
    var today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    var d = await _nfyFetch('GET', '/api/admin/closures?from=' + today);
    if (!d || !d.success) throw new Error(d && d.error ? d.error : '讀取失敗');
    _closureCache = d.closures || [];

    if (!_closureCache.length) {
      host.innerHTML = '<div class="text-xs text-stone-400">目前沒有關閉中的日期。</div>';
      return;
    }

    // 連續又同原因的日子併成一段顯示。一天一列的話，關個農曆年就是七列，
    // 看不出那是同一件事。
    var groups = [];
    for (var i = 0; i < _closureCache.length; i++) {
      var c = _closureCache[i];
      var last = groups[groups.length - 1];
      var prevDay = last
        ? new Date(Date.parse(last.to + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)
        : null;
      if (last && last.reason === (c.reason || '') && prevDay === c.date) {
        last.to = c.date;
        last.days++;
      } else {
        groups.push({ from: c.date, to: c.date, reason: c.reason || '', days: 1 });
      }
    }

    host.innerHTML = groups.map(function (g) {
      var label = g.from === g.to ? g.from : g.from + ' ～ ' + g.to;
      return '<div class="flex items-center justify-between gap-3 bg-stone-50 rounded-xl px-4 py-3">' +
        '<div>' +
          '<div class="font-medium text-stone-700">' + label + '</div>' +
          '<div class="text-[10px] text-stone-400 tracking-wide">' +
            g.days + ' 天' + (g.reason ? '・' + escapeHtml(g.reason) : '') +
          '</div>' +
        '</div>' +
        '<button class="btn-outline !py-1.5 !px-3 !text-xs" data-unclose-from="' + g.from +
          '" data-unclose-to="' + g.to + '">解除</button>' +
      '</div>';
    }).join('');
  } catch (e) {
    host.innerHTML = '<div class="text-xs text-rose-500">讀取失敗：' + escapeHtml(e.message) + '</div>';
  }
}

async function addClosure() {
  var from   = document.getElementById('closeFrom').value;
  var to     = document.getElementById('closeTo').value || from;
  var reason = document.getElementById('closeReason').value;

  if (!from) { _bkMsg('closureMsg', '請先選開始日期', false); return; }
  if (to < from) { _bkMsg('closureMsg', '結束日早於開始日', false); return; }

  var days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  if (!confirm('確定要關閉 ' + from + ' 到 ' + to + ' 共 ' + days + ' 天嗎？\n\n這幾天客人就訂不到了。')) return;

  _bkMsg('closureMsg', '處理中…');
  try {
    var d = await _nfyFetch('POST', '/api/admin/closures', { from: from, to: to, reason: reason });
    if (!d || !d.success) throw new Error(d && d.error ? d.error : '失敗');
    _bkMsg('closureMsg', '已關閉 ' + d.added + ' 天', true);
    document.getElementById('closeReason').value = '';
    await loadClosures();
  } catch (e) {
    _bkMsg('closureMsg', e.message, false);
  }
}

async function removeClosure(from, to) {
  if (!confirm('確定要解除 ' + from + (from === to ? '' : ' 到 ' + to) + ' 的關房嗎？\n\n解除後客人就能訂這幾天。')) return;
  _bkMsg('closureMsg', '處理中…');
  try {
    var d = await _nfyFetch('DELETE', '/api/admin/closures?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to));
    if (!d || !d.success) throw new Error(d && d.error ? d.error : '失敗');
    _bkMsg('closureMsg', '已解除 ' + d.removed + ' 天', true);
    await loadClosures();
  } catch (e) {
    _bkMsg('closureMsg', e.message, false);
  }
}

// 固定按鈕
(function () {
  var save = document.getElementById('saveBookingSettingsBtn');
  if (save) save.addEventListener('click', saveBookingSettings);
  var add = document.getElementById('addClosureBtn');
  if (add) add.addEventListener('click', addClosure);
  var clr = document.getElementById('clearOpenUntilBtn');
  if (clr) clr.addEventListener('click', function () {
    document.getElementById('setOpenUntilInput').value = '';
    _bkMsg('bookingSettingsMsg', '清空了，按「儲存設定」後會回到自動模式');
  });

  // 「解除」按鈕是動態產生的 → 事件委派。綁在 list 容器上而不是 document，
  // 容器重畫不影響監聽器。
  var list = document.getElementById('closureList');
  if (list) list.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-unclose-from]');
    if (!btn) return;
    removeClosure(btn.getAttribute('data-unclose-from'), btn.getAttribute('data-unclose-to'));
  });
})();


/* ══════════════════════════════════════════════════════════════════
   客人收到什麼
   ══════════════════════════════════════════════════════════════════
   老闆要能隨時確認客人實際拿到的資訊有沒有跑掉。資料來自
   GET /api/admin/guest-view，那支 API 從 site_config、closures 和
   程式裡真正在用的常數讀回來 —— 畫面上看到的就是客人看到的。
   所有按鈕走事件委派，不用行內 onclick（CSP 擋行內處理器）。 */

function _gvRow(it) {
  var tag = it.editable
    ? '<span class="text-[10px] px-1.5 py-0.5 rounded bg-stone-100 text-stone-500">後台可改</span>'
    : '<span class="text-[10px] px-1.5 py-0.5 rounded bg-amber-50 text-amber-700">寫死</span>';
  var where = it.where
    ? '<div class="text-[10px] text-stone-400 font-mono mt-1" style="overflow-wrap:anywhere">' + escapeHtml(it.where) + '</div>'
    : '';
  var warn = /^⚠️/.test(it.note || '');
  var note = it.note
    ? '<div class="text-[11px] mt-1 leading-relaxed ' + (warn ? 'text-red-600' : 'text-stone-400') + '">'
      + escapeHtml(it.note) + '</div>'
    : '';
  return ''
    + '<div class="bg-stone-50 rounded-lg px-4 py-3">'
    +   '<div class="flex items-start justify-between gap-3">'
    +     '<div class="min-w-0 flex-1">'
    +       '<div class="flex items-center gap-2 mb-1">'
    +         '<span class="text-[11px] text-stone-400">' + escapeHtml(it.group) + '</span>'
    +         tag
    +       '</div>'
    +       '<div class="text-xs text-stone-500 mb-0.5">' + escapeHtml(it.label) + '</div>'
    +       '<div class="text-sm text-stone-700" style="overflow-wrap:anywhere;white-space:pre-wrap">'
    +         escapeHtml(it.value) + '</div>'
    +       note + where
    +     '</div>'
    +   '</div>'
    + '</div>';
}

function loadGuestView() {
  var msg   = document.getElementById('gvMsg');
  var items = document.getElementById('gvItems');
  if (!items) return;
  if (msg) { msg.textContent = '讀取中…'; msg.className = 'text-xs mb-3 text-stone-400'; }

  _nfyFetch('GET', '/api/admin/guest-view')
    .then(function (r) {
      if (!r || !r.success) throw new Error((r && r.error) || '讀取失敗');

      items.innerHTML = (r.items || []).map(_gvRow).join('');

      var em = document.getElementById('gvEmails');
      if (em) {
        em.innerHTML = (r.emails || []).map(function (e) {
          return ''
            + '<div class="flex items-baseline gap-3 text-xs py-1.5 border-b border-stone-100">'
            +   '<span class="text-stone-400 shrink-0" style="min-width:11rem">' + escapeHtml(e.trigger) + '</span>'
            +   '<span class="text-stone-600 flex-1" style="overflow-wrap:anywhere">' + escapeHtml(e.subject) + '</span>'
            +   '<span class="text-stone-400 shrink-0">→ ' + escapeHtml(e.who) + '</span>'
            + '</div>';
        }).join('');
      }

      var pg = document.getElementById('gvPages');
      if (pg) {
        pg.innerHTML = (r.pages || []).map(function (p) {
          // 另開分頁，老闆可以直接看客人看到的樣子
          return ''
            + '<div class="flex items-baseline gap-3 text-xs py-1.5 border-b border-stone-100">'
            +   '<a href="https://dropinn.tw' + escapeHtml(p.path) + '" target="_blank" rel="noopener"'
            +      ' class="text-stone-600 hover:text-stone-900 underline shrink-0" style="min-width:9rem">'
            +      escapeHtml(p.name) + '</a>'
            +   '<span class="text-stone-400 flex-1" style="overflow-wrap:anywhere">' + escapeHtml(p.what) + '</span>'
            + '</div>';
        }).join('');
      }

      if (msg) {
        msg.textContent = '以 ' + (r.checkedAt || '') + ' 的設定為準';
        msg.className = 'text-xs mb-3 text-stone-400';
      }
    })
    .catch(function (e) {
      if (msg) {
        msg.textContent = '讀取失敗：' + (e.message || e);
        msg.className = 'text-xs mb-3 text-red-600';
      }
    });
}

(function wireStayHints() {
  var ids = ['setGuestsPerRoom', 'setMaxBeds', 'setRoom3', 'setRoom4', 'setRoom5'];
  for (var i = 0; i < ids.length; i++) {
    var el = document.getElementById(ids[i]);
    if (el) el.addEventListener('change', _renderGuestsHint);
  }
})();

(function wireGuestView() {
  var btn = document.getElementById('gvReloadBtn');
  if (btn) btn.addEventListener('click', loadGuestView);
})();

/* ── 系統自我檢查 ────────────────────────────────────────────────
   唯讀診斷。輸出刻意不含個資，所以整段貼給別人也安全。
   複製用 execCommand 而不是 navigator.clipboard：後台是 http 本機開發
   也會用，clipboard API 在非 https 來源會直接拒絕。 */
function _scCopy(text) {
  var ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  var ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  document.body.removeChild(ta);
  return ok;
}

function runSelfCheck() {
  var out = document.getElementById('scOut');
  var msg = document.getElementById('scMsg');
  var cp  = document.getElementById('scCopyBtn');
  if (!out) return;
  msg.textContent = '檢查中…';
  msg.className = 'text-xs text-stone-400 self-center';

  _nfyFetch('GET', '/api/admin/selfcheck')
    .then(function (r) {
      if (!r || !r.success) throw new Error((r && r.error) || '檢查失敗');
      delete r.success;
      out.textContent = JSON.stringify(r, null, 2);
      out.classList.remove('hidden');
      cp.classList.remove('hidden');

      // 把值得注意的事直接講出來，不要讓老闆自己讀 JSON 找問題
      var warn = [];
      var d = r['資料異常'] || {};
      var p = r['行程商品'] || {};
      var st = r['設定'] || {};
      if (!st['匯款帳號有設'])     warn.push('匯款帳號沒設定');
      if (st['填的日期已過期'])    warn.push('開放訂房的日期已過期');
      if (Number(d.nullTotal) > 0)  warn.push(d.nullTotal + ' 筆訂單總價是空的');
      if (Number(d.badDates) > 0)   warn.push(d.badDates + ' 筆訂單退房早於入住');
      if (Number(d.badBalance) > 0) warn.push(d.badBalance + ' 筆訂單尾款對不上（總價−訂金）');
      if (Number(p.activeNoCost) > 0) warn.push(p.activeNoCost + ' 個上架商品沒填成本，淨利會高估');
      if (Number((r['鎖定'] || {})['孤兒鎖']) > 0) warn.push('有孤兒鎖把日期卡住');

      if (warn.length) {
        msg.textContent = '⚠️ ' + warn.join('；');
        msg.className = 'text-xs text-amber-600 self-center';
      } else {
        msg.textContent = '沒有發現異常';
        msg.className = 'text-xs text-stone-400 self-center';
      }
    })
    .catch(function (e) {
      msg.textContent = '檢查失敗：' + (e.message || e);
      msg.className = 'text-xs text-red-600 self-center';
    });
}

(function wireSelfCheck() {
  var run = document.getElementById('scRunBtn');
  if (run) run.addEventListener('click', runSelfCheck);
  var cp = document.getElementById('scCopyBtn');
  if (cp) cp.addEventListener('click', function () {
    var out = document.getElementById('scOut');
    var msg = document.getElementById('scMsg');
    if (!out || !out.textContent) return;
    if (_scCopy(out.textContent)) {
      msg.textContent = '已複製，可以直接貼給我';
      msg.className = 'text-xs text-stone-500 self-center';
    } else {
      msg.textContent = '複製失敗，請手動選取上面那段文字';
      msg.className = 'text-xs text-red-600 self-center';
    }
  });
})();

/* ── 資料修復 ────────────────────────────────────────────────────
   一律先預覽再執行。預覽按鈕不改任何東西，看完確定了才會出現
   「執行修復」。只修正確答案唯一的兩種（孤兒鎖、尾款重算），
   需要判斷的（總價空白、日期顛倒）只列出來讓老闆自己改。 */
var _rpFound = 0;

function _rpRender(r) {
  var out = document.getElementById('rpOut');
  var parts = [];

  var lock = r['孤兒鎖'] || {};
  var bal  = r['尾款對不上'] || {};
  var man  = r['要你自己改的'] || [];

  if (lock.筆數) {
    parts.push('<div class="mb-3"><strong class="text-stone-700">孤兒鎖 ' + lock.筆數 + ' 筆</strong>'
      + '<div class="text-[10px] text-stone-400 mb-1">訂單已取消或不存在，日期卻還被卡住 —— 客人訂不到</div>'
      + '<div class="font-mono text-[10px]">' + lock.明細.map(escapeHtml).join('<br>') + '</div></div>');
  }
  if (bal.筆數) {
    parts.push('<div class="mb-3"><strong class="text-stone-700">尾款對不上 ' + bal.筆數 + ' 筆</strong>'
      + '<div class="text-[10px] text-stone-400 mb-1">尾款 ≠ 總價 − 訂金，會讓你誤判收了沒</div>'
      + '<div class="font-mono text-[10px]">' + bal.明細.map(escapeHtml).join('<br>') + '</div></div>');
  }
  if (man.length) {
    parts.push('<div class="mb-1"><strong class="text-amber-700">要你自己改 ' + man.length + ' 筆</strong>'
      + '<div class="text-[10px] text-stone-400 mb-1">正確答案只有你知道，系統不會亂猜。請到訂單頁手動修正</div>'
      + '<div class="font-mono text-[10px]">' + man.map(escapeHtml).join('<br>') + '</div></div>');
  }

  _rpFound = (lock.筆數 || 0) + (bal.筆數 || 0);
  if (!parts.length) {
    out.innerHTML = '<span class="text-stone-500">沒有發現問題，帳是乾淨的。</span>';
  } else {
    out.innerHTML = parts.join('');
  }
  out.classList.remove('hidden');
  document.getElementById('rpApplyBtn').classList.toggle('hidden', _rpFound === 0);
}

function runRepair(apply) {
  var msg = document.getElementById('rpMsg');
  msg.textContent = apply ? '修復中…' : '檢查中…';
  msg.className = 'text-xs text-stone-400 self-center';

  _nfyFetch('POST', '/api/admin/repair' + (apply ? '?apply=1' : ''))
    .then(function (r) {
      if (!r || !r.success) throw new Error((r && r.error) || '失敗');
      _rpRender(r);
      if (apply) {
        var d = r['已修復'] || {};
        msg.textContent = '已修復：刪掉 ' + (d['刪掉的鎖'] || 0) + ' 個鎖、重算 '
                        + (d['重算的尾款'] || 0) + ' 筆尾款';
        msg.className = 'text-xs text-stone-600 self-center';
        document.getElementById('rpApplyBtn').classList.add('hidden');
      } else {
        msg.textContent = _rpFound ? '確認上面的內容後再按「執行修復」' : '沒有需要修復的';
        msg.className = 'text-xs text-stone-400 self-center';
      }
    })
    .catch(function (e) {
      msg.textContent = '失敗：' + (e.message || e);
      msg.className = 'text-xs text-red-600 self-center';
    });
}

(function wireRepair() {
  var pv = document.getElementById('rpPreviewBtn');
  if (pv) pv.addEventListener('click', function () { runRepair(false); });
  var ap = document.getElementById('rpApplyBtn');
  if (ap) ap.addEventListener('click', function () {
    if (!confirm('確定要修復嗎？\n\n會刪掉孤兒鎖、重算尾款（總價 − 訂金）。\n需要你判斷的項目不會動。')) return;
    runRepair(true);
  });
})();

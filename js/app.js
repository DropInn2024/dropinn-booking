window.FRONTEND_CONFIG =
  window.FRONTEND_CONFIG || (typeof FRONTEND_CONFIG !== 'undefined' ? FRONTEND_CONFIG : {});
const navbar = document.getElementById('navbar');
window.addEventListener('scroll', function () {
  navbar.classList.toggle('scrolled-up', window.scrollY > 50);
});

// 花火節 badge：手機版只在 hero 段可見
(function () {
  var badge = document.getElementById('promoBadge');
  var hero = document.querySelector('.hero');
  if (!badge || !hero) return;
  if (window.innerWidth <= 768) {
    var obs = new IntersectionObserver(
      function (entries) {
        badge.classList.toggle('badge-visible', entries[0].isIntersecting);
      },
      { threshold: 0.3 }
    );
    obs.observe(hero);
  }
})();

// 手機版漢堡選單
var hamburger = document.getElementById('navHamburger');
var navLinksEl = document.querySelector('.nav-links');
if (hamburger && navLinksEl) {
  hamburger.addEventListener('click', function () {
    hamburger.classList.toggle('open');
    navLinksEl.classList.toggle('open');
  });
  document.querySelectorAll('.nav-link').forEach(function (link) {
    link.addEventListener('click', function () {
      hamburger.classList.remove('open');
      navLinksEl.classList.remove('open');
    });
  });
  var navClose = document.getElementById('navClose');
  if (navClose) {
    navClose.addEventListener('click', function () {
      hamburger.classList.remove('open');
      navLinksEl.classList.remove('open');
    });
  }
}

function showToast(message) {
  var toast = document.getElementById('toastMessage');
  toast.textContent = message;
  toast.classList.add('show');
  setTimeout(function () {
    toast.classList.remove('show');
  }, 3000);
}

var observer = new IntersectionObserver(
  function (entries) {
    entries.forEach(function (entry) {
      if (entry.isIntersecting) entry.target.classList.add('visible');
    });
  },
  {
    threshold: 0.05,
    rootMargin: '0px 0px -5% 0px',
  }
);
document.querySelectorAll('.fade-up').forEach(function (el) {
  observer.observe(el);
});

// === 日曆與價格試算 ===
// 開放訂房到哪一天，由後端 /api/booking/dates 的 openUntil 決定
// （後台「開放訂房月數」，預設往後 18 個月）。
//
// 這裡以前是 var BOOKING_YEAR = new Date().getFullYear()，也就是「只能訂今年」。
// 問題是到了 12 月，今年已經沒有可訂的日子，客人日曆就翻不過去 ——
// 等於整個網站收不到任何訂單，而且畫面上看不出哪裡壞了。
var bookingOpenUntil = '';   // 'YYYY-MM-DD'，空字串＝前端不設上限（以後端為準）
var closedDates = [];        // 自家關房日（農曆年、家人回來、整修…）

function toastBeyondWindow_() {
  showToast(
    bookingOpenUntil
      ? '線上開放預訂至 ' + bookingOpenUntil + '。更遠的日期請透過 LINE（@dropinn）與我們聯絡。'
      : '這個日期尚未開放線上預訂，請透過 LINE（@dropinn）與我們聯絡。'
  );
}

// 日期字串是否超出開放範圍。字串比較即可（YYYY-MM-DD 字典序＝日期序）。
function beyondWindowDs_(ds) {
  return !!bookingOpenUntil && ds > bookingOpenUntil;
}

function dateToDs_(d) {
  return d.getFullYear() + '-' +
    String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

var calendar = document.getElementById('calendar');
var currentMonth = new Date().getMonth(); // 0-11
var currentYear = new Date().getFullYear();
var selStart = null;
var selEnd = null;
var bookedDates    = [];
var boundaryDates  = []; // 每筆訂單的 checkIn 日：可作退房終點，不可作入住起點
var noCheckInDates = []; // MIN_STAY 約束日：不可作入住起點，但可被範圍掃描穿越
var _currentStep = 1;

/* 房價一律問 site-settings.js，那裡的值來自後台設定，和後端收費同一份。
   以前這裡是一份獨立的硬編碼複本 —— 漲價時只要漏改這裡，客人在網站上
   看到的金額就會和確認信、和實際收費不一樣，而且完全不會報錯。
   window.roomPricing() 自己帶後備值，所以設定還沒載完也不會壞。 */
function basePriceOf(rooms) {
  var p = window.roomPricing ? window.roomPricing() : { rooms: { 3: 10800, 4: 12800, 5: 14800 } };
  return p.rooms[rooms];
}
function extraBedPriceOf() {
  var p = window.roomPricing ? window.roomPricing() : { extraBed: 1000 };
  return p.extraBed;
}

// 月份切換 — 跟後台一致：「← [月\n年 緊貼] →」同一列
var bookingSection = document.getElementById('booking');
var calendarWrapper = document.querySelector('#booking .cal-wrapper') || calendar.parentNode;

var calNavBar = document.createElement('div');
calNavBar.className = 'cal-nav';
calNavBar.innerHTML =
  '<button type="button" class="nav-arrow" id="calPrevBtn" aria-label="上一個月">←</button>' +
  '<div class="month-label">' +
    '<span class="month-main" id="calMonthMain">—</span>' +
    '<span class="month-year" id="calYear">—</span>' +
  '</div>' +
  '<button type="button" class="nav-arrow" id="calNextBtn" aria-label="下一個月">→</button>';
calendarWrapper.insertBefore(calNavBar, calendarWrapper.firstChild);

// coupon preview: 在 Step 3 couponCode 輸入時觸發
document.getElementById('bookStep3').addEventListener('input', function (e) {
  if (e.target && e.target.id === 'couponCode') scheduleCouponPricePreview();
});

// 從公開 API 取得已被預訂／暫保留的日期
// 策略：先從 sessionStorage 快速渲染，再背景更新（避免使用者看到空白等待）
var BOOKED_CACHE_KEY = 'dropinn_booked_v4';
var BOOKED_CACHE_TTL = 8 * 60 * 1000; // 8 分鐘

function _saveBookedCache(data) {
  try {
    sessionStorage.setItem(BOOKED_CACHE_KEY, JSON.stringify({
      ts: Date.now(),
      booked:     data.booked,
      boundaries: data.boundaries || [],
      noCheckIn:  data.noCheckIn  || [],
    }));
  } catch (e) {}
}
function _loadBookedCache() {
  try {
    var raw = sessionStorage.getItem(BOOKED_CACHE_KEY);
    if (!raw) return null;
    var c = JSON.parse(raw);
    if (Date.now() - c.ts > BOOKED_CACHE_TTL) return null;
    return c;
  } catch (e) { return null; }
}

function _applyBookedData(data) {
  bookedDates    = Array.isArray(data.booked)      ? data.booked      : [];
  boundaryDates  = Array.isArray(data.boundaries)  ? data.boundaries  : [];
  noCheckInDates = Array.isArray(data.noCheckIn)   ? data.noCheckIn   : [];
  closedDates    = Array.isArray(data.closed)       ? data.closed      : [];
  // 舊版快取沒有 openUntil → 留空，前端不設上限，交給後端擋。
  // 寧可讓客人點得到然後被後端婉拒，也不要因為快取舊就把日曆鎖死。
  bookingOpenUntil = typeof data.openUntil === 'string' ? data.openUntil : '';
}

function fetchBookedDates(silent) {
  var cached = _loadBookedCache();
  if (cached) {
    _applyBookedData(cached);
    renderCalendar();
    fetch('/api/booking/dates')
      .then(function (res) { return res.json(); })
      .then(function (data) {
        _saveBookedCache(data);
        _applyBookedData(data);
        renderCalendar();
      })
      .catch(function () {});
    return;
  }

  if (!silent) calendarWrapper.classList.add('cal-loading');

  fetch('/api/booking/dates')
    .then(function (res) { return res.json(); })
    .then(function (data) {
      _saveBookedCache(data);
      _applyBookedData(data);
      renderCalendar();
    })
    .catch(function () {})
    .finally(function () {
      calendarWrapper.classList.remove('cal-loading');
    });
}

var todayYear = new Date().getFullYear();
var todayMonth = new Date().getMonth();

document.getElementById('calPrevBtn').addEventListener('click', function () {
  var prevM = currentMonth - 1;
  var prevY = currentYear;
  if (prevM < 0) {
    prevM = 11;
    prevY--;
  }
  // 不允許回到今日所在月份之前
  if (prevY < todayYear || (prevY === todayYear && prevM < todayMonth)) return;
  currentMonth = prevM;
  currentYear = prevY;
  renderCalendar();
  updatePriceInfo();
  updateBookingBar();
});

document.getElementById('calNextBtn').addEventListener('click', function () {
  var nextM = currentMonth + 1;
  var nextY = currentYear;
  if (nextM > 11) {
    nextM = 0;
    nextY++;
  }
  // 翻到開放範圍之外就停住。比對該月 1 號：只要那個月還有任何一天在
  // 範圍內就讓他翻過去，否則開放到 6/26 時整個 6 月都翻不到。
  var nextFirstDs = nextY + '-' + String(nextM + 1).padStart(2, '0') + '-01';
  if (beyondWindowDs_(nextFirstDs)) {
    toastBeyondWindow_();
    return;
  }
  currentMonth = nextM;
  currentYear = nextY;
  renderCalendar();
  updatePriceInfo();
  updateBookingBar();
});

function renderCalendar() {
  var monthNames = [
    '一月','二月','三月','四月','五月','六月',
    '七月','八月','九月','十月','十一月','十二月',
  ];
  var calMonthMain = document.getElementById('calMonthMain');
  var calYearEl = document.getElementById('calYear');
  if (calMonthMain) calMonthMain.textContent = monthNames[currentMonth];
  if (calYearEl) calYearEl.textContent = String(currentYear);

  calendar.innerHTML = '';

  ['日', '一', '二', '三', '四', '五', '六'].forEach(function (d, idx) {
    var el = document.createElement('div');
    el.className = 'cal-day header' + (idx === 0 || idx === 6 ? ' weekend' : '');
    el.textContent = d;
    calendar.appendChild(el);
  });

  var first = new Date(currentYear, currentMonth, 1);
  var last = new Date(currentYear, currentMonth + 1, 0);
  var startDay = first.getDay();
  var days = last.getDate();

  for (var i = 0; i < startDay; i++) {
    var empty = document.createElement('div');
    empty.className = 'cal-day header';
    calendar.appendChild(empty);
  }

  var todayMidnight = new Date();
  todayMidnight.setHours(0, 0, 0, 0);

  for (var d = 1; d <= days; d++) {
    var el = document.createElement('div');
    el.className = 'cal-day';
    el.textContent = d;
    el.dataset.date =
      currentYear +
      '-' +
      String(currentMonth + 1).padStart(2, '0') +
      '-' +
      String(d).padStart(2, '0');

    var thisDay = new Date(currentYear, currentMonth, d);
    var isPast = thisDay < todayMidnight;
    var beyondWindow = beyondWindowDs_(el.dataset.date);

    if (isPast || beyondWindow) {
      el.classList.add('is-past');
    } else if (closedDates.indexOf(el.dataset.date) !== -1) {
      // 自家關房：外觀同「已訂」，但點下去的說法不一樣。
      // 「已被預訂」會讓客人以為晚了一步、下次早點訂；
      // 「不開放」才是實話，他才知道不用再等。
      el.classList.add('booked', 'is-closed');
      el.addEventListener('click', function () {
        showToast('這幾天雫旅不開放入住，不好意思。其他日期歡迎預訂 🙏');
      });
    } else if (bookedDates.indexOf(el.dataset.date) !== -1) {
      // 訂單內部日期：完全封鎖，不可點擊
      el.classList.add('booked');
    } else if (noCheckInDates.indexOf(el.dataset.date) !== -1) {
      // MIN_STAY 約束日：視覺上與可用日相同，不可作入住起點，但可作退房終點
      el.addEventListener('click', function(e) {
        if (!selStart) {
          // 這天到下一組客人入住之間不足兩晚，當不了入住起點。
          // 同樣不能靜默 —— 外觀與可選日無異，沒回饋等於當掉。
          showToast('這天之後只剩一晚，雫旅為兩晚起住。');
          return;
        }
        onDayClick(e);         // 已選起點：可當退房終點，走一般流程
      });
    } else if (boundaryDates.indexOf(el.dataset.date) !== -1) {
      // 下一組客人的入住日：可作退房終點，不可作入住起點
      el.classList.add('is-boundary');
      el.addEventListener('click', onBoundaryDayClick);
    } else {
      el.addEventListener('click', onDayClick);
    }
    calendar.appendChild(el);
  }

  highlightSelectedRange();
}

// 退房邊界日點擊（下一組客人 checkIn）：可作退房終點，不可作入住起點
function onBoundaryDayClick(e) {
  var clickedDate = parseDateStr(e.currentTarget.dataset.date);
  if (!selStart) {
    // 尚未選入住起點：這天已有下一組客人入住，只能當退房日。
    // 原本是靜默 return，但這種日子外觀跟可選日一模一樣，客人點了
    // 完全沒有回饋，會以為網站壞掉。改成講清楚為什麼。
    showToast('這天已經有客人入住了，只能當退房日。');
    return;
  }
  if (clickedDate <= selStart) return;
  var diff = (clickedDate - selStart) / (1000 * 60 * 60 * 24);
  if (diff < 2) {
    showToast('雫旅為兩晚起住，請選擇至少兩晚的日期。');
    return;
  }
  selEnd = clickedDate;
  highlightSelectedRange();
  updatePriceInfo();
  updateBookingBar();
  checkAvailability(selStart, selEnd);
}

function onDayClick(e) {
  var t = e.currentTarget;
  var dateStr = t.dataset.date;
  var clickedDate = parseDateStr(dateStr);

  if (beyondWindowDs_(dateStr)) {
    toastBeyondWindow_();
    return;
  }

  if (closedDates.indexOf(dateStr) !== -1) {
    showToast('這幾天雫旅不開放入住，不好意思。其他日期歡迎預訂 🙏');
    return;
  }

  // 沒有任何選取：第一下 = 住進來那天
  if (!selStart && !selEnd) {
    selStart = clickedDate;
    selEnd = null;
  } else if (selStart && !selEnd) {
    // 只選了一天：第二下決定區間
    if (clickedDate.getTime() === selStart.getTime()) {
      // 點同一天 = 取消選取
      selStart = null;
      selEnd = null;
    } else if (clickedDate > selStart) {
      // 至少需入住兩晚（checkout 至少比 checkin 晚 2 天）
      var diff = (clickedDate - selStart) / (1000 * 60 * 60 * 24);
      if (diff < 2) {
        showToast('雫旅為兩晚起住，請選擇至少兩晚的日期。');
      } else {
        // 檢查區間內是否含已預訂日期
        var rangeConflict = false;
        var scanDate = new Date(selStart);
        scanDate.setDate(scanDate.getDate() + 1); // 從入住後一天開始掃
        var endDs = clickedDate.getFullYear() + '-' +
          String(clickedDate.getMonth() + 1).padStart(2, '0') + '-' +
          String(clickedDate.getDate()).padStart(2, '0');
        while (scanDate <= clickedDate) {
          var scanDs = scanDate.getFullYear() + '-' +
            String(scanDate.getMonth() + 1).padStart(2, '0') + '-' +
            String(scanDate.getDate()).padStart(2, '0');
          // 中間日含已訂日 → 衝突
          // 退房當天（endDs）關房沒關係 —— 客人那天早上就走了，不佔用那一晚。
          if (scanDs !== endDs && closedDates.indexOf(scanDs) !== -1) {
            rangeConflict = true;
            break;
          }
          if (scanDs !== endDs && (bookedDates.indexOf(scanDs) !== -1 || boundaryDates.indexOf(scanDs) !== -1)) {
            rangeConflict = true;
            break;
          }
          // 退房當天若為「已訂內部日」→ 衝突（boundary 日則可作退房）
          if (scanDs === endDs && bookedDates.indexOf(scanDs) !== -1) {
            rangeConflict = true;
            break;
          }
          scanDate.setDate(scanDate.getDate() + 1);
        }
        if (rangeConflict) {
          showToast('這段期間含已預訂日期，請重新選擇。');
        } else {
          selEnd = clickedDate;
        }
      }
    } else {
      // 第二天比第一天早 → 視為重新選開始日
      selStart = clickedDate;
      selEnd = null;
    }
  } else {
    // 已經有一段區間：重新從這一天開始
    selStart = clickedDate;
    selEnd = null;
  }

  highlightSelectedRange();
  updatePriceInfo();
  updateBookingBar();

  // 若已選出一段至少兩晚的區間，靜默驗證
  var nights = countNights();
  if (selStart && selEnd && nights >= 2) {
    checkAvailability(selStart, selEnd);
  }
}

// 退房專用：每段 booked block 的第一天可被點選為退房日
// （不需要先選入住日才能顯示，國際標準日曆行為）

function checkAvailability(startDate, endDate) {
  function toDateStr(d) {
    return (
      d.getFullYear() +
      '-' +
      String(d.getMonth() + 1).padStart(2, '0') +
      '-' +
      String(d.getDate()).padStart(2, '0')
    );
  }

  var checkIn = toDateStr(startDate);
  var checkOut = toDateStr(endDate);

  fetch('/api/booking/availability?checkIn=' + checkIn + '&checkOut=' + checkOut)
    .then(function (res) {
      return res.json();
    })
    .then(function (data) {
      if (data.available === false) {
        showToast('這段期間已被預訂，請重新選擇。');
        selStart = null;
        selEnd = null;
        highlightSelectedRange();
        updatePriceInfo();
        updateBookingBar();
      }
    })
    .catch(function () {
      // 靜默失敗：不影響使用者操作
    });
}

function highlightSelectedRange() {
  document.querySelectorAll('.cal-day.selected').forEach(function (n) {
    n.classList.remove('selected');
  });

  if (!selStart) return;

  var cells = calendar.querySelectorAll('.cal-day:not(.header)');
  cells.forEach(function (cell) {
    var d = parseDateStr(cell.dataset.date);
    d.setHours(0, 0, 0, 0);
    if (selEnd) {
      if (d >= selStart && d <= selEnd) {
        // 不對已訂日加 selected，避免覆蓋斜線樣式
        if (!cell.classList.contains('booked')) {
          cell.classList.add('selected');
        }
      }
    } else {
      if (d.getTime() === selStart.getTime()) {
        cell.classList.add('selected');
      }
    }
  });
}

// Safari 對 'YYYY-MM-DD' 的解析不一致，改成手動切割
function parseDateStr(str) {
  var parts = str.split('-');
  var y = parseInt(parts[0], 10);
  var m = parseInt(parts[1], 10) - 1;
  var d = parseInt(parts[2], 10);
  return new Date(y, m, d);
}

function countNights() {
  if (!selStart || !selEnd) return 0;
  var start = new Date(selStart);
  var end = new Date(selEnd);
  start.setHours(0, 0, 0, 0);
  end.setHours(0, 0, 0, 0);
  var diff = (end - start) / (1000 * 60 * 60 * 24);
  return diff > 0 ? diff : 0;
}

function fmtDate(d) {
  return d.getMonth() + 1 + ' / ' + d.getDate();
}

function updateBookingBar() {
  var bar = document.getElementById('booking-bar');
  var nights = countNights();
  // 只在 Step 1 顯示底部 bar
  if (_currentStep !== 1) {
    bar.classList.remove('visible');
    bar.setAttribute('aria-hidden', 'true');
    return;
  }
  if (selStart && !selEnd) {
    document.getElementById('bar-checkin').textContent = fmtDate(selStart);
    document.getElementById('bar-checkout').textContent = '選退房日';
    document.getElementById('bar-nights').textContent = '—';
    bar.classList.add('visible');
    bar.setAttribute('aria-hidden', 'false');
  } else if (selStart && selEnd && nights >= 2) {
    document.getElementById('bar-checkin').textContent = fmtDate(selStart);
    document.getElementById('bar-checkout').textContent = fmtDate(selEnd);
    document.getElementById('bar-nights').textContent = nights + ' 晚';
    bar.classList.add('visible');
    bar.setAttribute('aria-hidden', 'false');
  } else {
    bar.classList.remove('visible');
    bar.setAttribute('aria-hidden', 'true');
  }
}

/* ── Step 進度指引更新 ──────────────────────────────────────────── */
function updateStepIndicator(n) {
  var si = document.getElementById('stepIndicator');
  if (!si) return;
  si.classList.toggle('hidden', n === 1 || n === 4);
  si.querySelectorAll('.step-dot').forEach(function (d) {
    var s = parseInt(d.dataset.step);
    d.classList.remove('active', 'done');
    if (s < n) d.classList.add('done');
    else if (s === n) d.classList.add('active');
  });
  var c1 = document.getElementById('stepConn1');
  var c2 = document.getElementById('stepConn2');
  if (c1) c1.classList.toggle('done', n >= 2);
  if (c2) c2.classList.toggle('done', n >= 3);
}

/* ── Step 導航 ────────────────────────────────────────────────── */
function goToStep(n) {
  if (n === 2 && (!selStart || !selEnd || countNights() < 2)) {
    showToast('請先在日曆選擇入住與退房日期（最少 2 晚）。');
    return;
  }
  _currentStep = n;
  document.getElementById('bookStep2').style.display = (n === 2) ? '' : 'none';
  document.getElementById('bookStep3').style.display = (n === 3) ? '' : 'none';
  document.getElementById('bookStepSuccess').style.display = (n === 4) ? '' : 'none';

  var modal = document.getElementById('bookingModal');
  var modalContent = document.getElementById('bookingModalContent');

  if (n >= 2) {
    modal.classList.add('active');
    document.body.style.overflow = 'hidden';
  } else {
    modal.classList.remove('active');
    document.body.style.overflow = '';
  }

  if (n === 2) {
    // 更新日期摘要 & 計算價格
    var nights = countNights();
    var d2 = document.getElementById('step2DateText');
    if (d2) d2.textContent = fmtDate(selStart) + ' → ' + fmtDate(selEnd) + '　' + nights + ' 晚';
    updatePriceInfo();
    // 滾到 modal 頂部
    if (modalContent) modalContent.scrollTop = 0;
  }
  if (n === 3) {
    // 更新 Step 3 摘要
    var b = getBookingPriceBreakdown();
    var s3 = document.getElementById('step3Summary');
    if (s3 && b) {
      var roomsLabel = { 3: '3 間房 · 6 人', 4: '4 間房 · 8 人', 5: '5 間房 · 10 人' };
      var extraLabel = b.extraBeds > 0 ? ' + 加床 ×' + b.extraBeds : '';
      s3.innerHTML =
        fmtDate(selStart) + ' → ' + fmtDate(selEnd) + '　' + b.nights + ' 晚<br>' +
        (roomsLabel[b.roomValue] || b.roomValue + ' 間房') + extraLabel +
        '<br><small style="font-size:12px;color:var(--muted)">預估 NT$ ' + b.originalTotal.toLocaleString() + '（含稅）</small>';
    }
    // 滾到 modal 頂部
    if (modalContent) modalContent.scrollTop = 0;
  }
  updateStepIndicator(n);
  updateBookingBar();
}

function clearBookingSelection() {
  selStart = null;
  selEnd = null;
  _currentStep = 1;
  document.getElementById('bookStep2').style.display = 'none';
  document.getElementById('bookStep3').style.display = 'none';
  document.getElementById('bookStepSuccess').style.display = 'none';
  // Close modal
  var modal = document.getElementById('bookingModal');
  if (modal) modal.classList.remove('active');
  document.body.style.overflow = '';
  highlightSelectedRange();
  updatePriceInfo();
  updateBookingBar();
  updateStepIndicator(1);
}

function getBookingPriceBreakdown() {
  if (!selStart || !selEnd) return null;
  var nights = countNights();
  if (nights === 0) return null;
  var roomsRadio = document.querySelector('input[name="rooms"]:checked');
  if (!roomsRadio) return null;
  var roomValue = roomsRadio.value;
  var basePrice = basePriceOf(roomValue);
  if (basePrice == null) return null;
  var extraBedRadio = document.querySelector('input[name="extraBeds"]:checked');
  var extraBeds = extraBedRadio ? parseInt(extraBedRadio.value, 10) : 0;
  var extraBedUnit = 1000;
  var originalTotal = (basePrice + extraBeds * extraBedUnit) * nights;
  return {
    nights: nights,
    roomValue: roomValue,
    extraBeds: extraBeds,
    basePrice: basePrice,
    originalTotal: originalTotal,
  };
}

var couponPreviewTimer = null;
var couponPreviewSeq = 0;

function renderPriceInfoLine(b, discountAmount) {
  var info = document.getElementById('priceInfo');
  if (!info) return;

  var rowOriginal   = document.getElementById('priceRowOriginal');
  var rowDiscount   = document.getElementById('priceRowDiscount');
  var rowNight      = document.getElementById('priceRowNight');
  var priceOriginal = document.getElementById('priceOriginal');
  var priceDiscount = document.getElementById('priceDiscount');
  var priceNightLbl = document.getElementById('priceNightLabel');

  if (!b) {
    info.textContent = '—';
    if (rowOriginal) rowOriginal.style.display = 'none';
    if (rowDiscount) rowDiscount.style.display = 'none';
    if (rowNight)    rowNight.style.display    = 'none';
    return;
  }

  var disc  = Math.max(0, discountAmount | 0);
  var total = Math.max(0, b.originalTotal - disc);

  if (disc > 0) {
    if (rowOriginal) rowOriginal.style.display = '';
    if (rowDiscount) rowDiscount.style.display = '';
    if (priceOriginal) priceOriginal.textContent = 'NT$ ' + b.originalTotal.toLocaleString();
    if (priceDiscount) priceDiscount.textContent = '− NT$ ' + disc.toLocaleString();
  } else {
    if (rowOriginal) rowOriginal.style.display = 'none';
    if (rowDiscount) rowDiscount.style.display = 'none';
  }

  info.textContent = 'NT$ ' + total.toLocaleString();

  if (rowNight && priceNightLbl && b.nights > 0) {
    rowNight.style.display = '';
    priceNightLbl.textContent =
      'NT$ ' + Math.round(total / b.nights).toLocaleString() + ' ／晚 × ' + b.nights + ' 晚';
  } else if (rowNight) {
    rowNight.style.display = 'none';
  }
}

function scheduleCouponPricePreview() {
  clearTimeout(couponPreviewTimer);
  couponPreviewTimer = setTimeout(fetchCouponPreviewForPrice, 400);
}

// 優惠碼即時結果（顯示在 Step 3 優惠碼輸入框下方，客人輸入當下就看得到折抵）
function setCouponMsg(text, kind) {
  var el = document.getElementById('couponPreviewMsg');
  if (!el) return;
  if (!text) { el.style.display = 'none'; el.textContent = ''; return; }
  el.textContent = text;
  el.style.display = 'block';
  el.style.color = kind === 'ok' ? '#5a7a5a' : (kind === 'err' ? '#a55a4f' : 'var(--muted)');
}

function fetchCouponPreviewForPrice() {
  var b = getBookingPriceBreakdown();
  var couponEl = document.getElementById('couponCode');
  var code = couponEl ? couponEl.value.trim() : '';
  if (!b || !code) {
    if (b) renderPriceInfoLine(b, 0);
    setCouponMsg('', '');
    return;
  }
  var seq = ++couponPreviewSeq;
  var info = document.getElementById('priceInfo');
  if (info) info.textContent = '試算中…';
  setCouponMsg('優惠碼試算中…', 'muted');
  fetch('/api/booking/coupon', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: code,
      originalTotal: b.originalTotal,
      nights: b.nights,
    }),
  })
    .then(function (res) {
      return res.json();
    })
    .then(function (cr) {
      if (seq !== couponPreviewSeq) return;
      var b2 = getBookingPriceBreakdown();
      var c2 = document.getElementById('couponCode');
      var code2 = c2 ? c2.value.trim() : '';
      if (!b2 || code2 !== code) return;
      if (cr && cr.valid === true) {
        renderPriceInfoLine(b2, cr.discountAmount);
        var disc = Math.max(0, cr.discountAmount | 0);
        var total = Math.max(0, b2.originalTotal - disc);
        setCouponMsg('✓ 已套用，折抵 NT$ ' + disc.toLocaleString() + '（總費用 NT$ ' + total.toLocaleString() + '）', 'ok');
      } else {
        renderPriceInfoLine(b2, 0);
        setCouponMsg('此優惠碼目前無法使用', 'err');
      }
    })
    .catch(function () {
      if (seq !== couponPreviewSeq) return;
      var b2 = getBookingPriceBreakdown();
      var c2 = document.getElementById('couponCode');
      if (!b2 || !c2 || !c2.value.trim()) return;
      renderPriceInfoLine(b2, 0);
      setCouponMsg('', '');
    });
}

function updatePriceInfo() {
  var b = getBookingPriceBreakdown();
  if (!b) {
    renderPriceInfoLine(null, 0);
    return;
  }
  var couponEl = document.getElementById('couponCode');
  var code = couponEl ? couponEl.value.trim() : '';
  if (code) {
    scheduleCouponPricePreview();
  } else {
    renderPriceInfoLine(b, 0);
  }
}

document.querySelectorAll('input[name="rooms"]').forEach(function (radio) {
  radio.addEventListener('change', updatePriceInfo);
});
document.querySelectorAll('input[name="extraBeds"]').forEach(function (radio) {
  radio.addEventListener('change', updatePriceInfo);
});

renderCalendar();
fetchBookedDates();

function _updateSubmitBtn() {
  var checked = document.getElementById('agreementCheck').checked;
  var btn = document.getElementById('btnSubmit');
  if (btn) {
    // 不再 disable：先前未勾同意時按鈕是 disabled，客人按了「完全沒反應、也沒提示」，
    // 會誤以為已送出（實際沒建單）。現在保持可點，未勾同意時由 submitBooking()
    // 跳提示 toast；透明度只作視覺提示，不阻擋點擊。
    btn.style.opacity = checked ? '' : '0.55';
  }
}

/* 手機正規化：去空白與連字號，+886／886 開頭轉回 09。
   不是台灣手機格式回 null。通知（簡訊／電話）全靠這支號碼，格式錯＝聯絡不到人。 */
function normalizeTwMobile(raw) {
  var s = String(raw || '').replace(/[\s\-()]/g, '');
  s = s.replace(/^\+?886/, '0');
  return /^09\d{8}$/.test(s) ? s : null;
}

/* 常見 email 網域錯字：打錯等於沒填，而且雙方都不會發現信寄不到 */
var EMAIL_TYPOS = {
  'gamil.com': 'gmail.com', 'gmial.com': 'gmail.com', 'gmai.com': 'gmail.com',
  'gmail.con': 'gmail.com', 'gnail.com': 'gmail.com', 'gmil.com': 'gmail.com',
  'hotmial.com': 'hotmail.com', 'hotmail.con': 'hotmail.com', 'hotmil.com': 'hotmail.com',
  'yaho.com': 'yahoo.com', 'yahooo.com': 'yahoo.com',
  'icould.com': 'icloud.com', 'iclould.com': 'icloud.com',
  'outlok.com': 'outlook.com',
};
function suggestEmailFix(email) {
  var at = String(email || '').lastIndexOf('@');
  if (at < 0) return null;
  var fixed = EMAIL_TYPOS[email.slice(at + 1).toLowerCase()];
  return fixed ? email.slice(0, at + 1) + fixed : null;
}

function submitBooking() {
  var name = document.getElementById('guestName').value.trim();
  var phoneEl = document.getElementById('guestPhone');
  var phoneRaw = phoneEl.value.trim();
  if (!name || !phoneRaw) {
    showToast('請填寫姓名與聯絡電話哦！');
    return;
  }
  // 手機格式：後續所有聯繫都靠它，格式錯當場擋下（順便把 +886 轉回 09、去掉連字號）
  var phone = normalizeTwMobile(phoneRaw);
  if (!phone) {
    showToast('手機號碼格式不太對，請填 09 開頭的 10 碼號碼');
    phoneEl.focus();
    return;
  }
  phoneEl.value = phone;                       // 正規化後才送出，避免存進帶符號的號碼
  // Email 網域疑似打錯 → 自動更正並請客人確認（只攔一次，客人堅持原樣可再送出）
  var emailEl0 = document.getElementById('guestEmail');
  if (emailEl0 && emailEl0.value.trim() && !window.__emailTypoChecked) {
    var fix = suggestEmailFix(emailEl0.value.trim());
    if (fix) {
      window.__emailTypoChecked = true;
      emailEl0.value = fix;
      showToast('Email 已幫你更正為 ' + fix + '，確認無誤請再按一次送出');
      emailEl0.focus();
      return;
    }
  }
  var agreed = document.getElementById('agreementCheck').checked;
  if (!agreed) {
    showToast('請勾選同意住宿約定後再送出');
    return;
  }
  // 自動以訂房人姓名作為電子簽署
  var sigName = name;
  document.getElementById('agreementName').value = sigName;
  var nights = countNights();
  if (!selStart || !selEnd || nights === 0) {
    showToast('請先在日曆選擇入住與退房日期。');
    return;
  }

  if (beyondWindowDs_(dateToDs_(selStart)) || beyondWindowDs_(dateToDs_(selEnd))) {
    toastBeyondWindow_();
    return;
  }

  // 1. 最低晚數驗證
  if (nights < 2) {
    showToast('最少需預訂 2 晚');
    return;
  }

  // 2. 日期重疊驗證
  var checkDates = [];
  var cur = new Date(selStart);
  var endD = new Date(selEnd);
  cur.setHours(0, 0, 0, 0);
  endD.setHours(0, 0, 0, 0);
  while (cur < endD) {
    var ds =
      cur.getFullYear() +
      '-' +
      String(cur.getMonth() + 1).padStart(2, '0') +
      '-' +
      String(cur.getDate()).padStart(2, '0');
    checkDates.push(ds);
    cur.setDate(cur.getDate() + 1);
  }
  var hasConflict = checkDates.some(function (d) {
    // 同時檢查訂單內部日 & boundary 日（下一組客人 checkIn 落在區間中間）
    return bookedDates.indexOf(d) !== -1 || boundaryDates.indexOf(d) !== -1;
  });
  if (hasConflict) {
    showToast('這段期間已被預訂，請重新選擇。');
    return;
  }

  // 3. 收集表單資料
  var emailEl = document.getElementById('guestEmail');
  var email = emailEl ? emailEl.value.trim() : '';
  var roomValue = parseInt(document.querySelector('input[name="rooms"]:checked').value);
  var packagePrice = basePriceOf(roomValue);
  var extraBedsEl = document.querySelector('input[name="extraBeds"]:checked');
  var extraBeds = extraBedsEl ? parseInt(extraBedsEl.value) : 0;
  var extraBedPrice = extraBedPriceOf();
  var couponEl = document.getElementById('couponCode');
  var discountCode = couponEl ? couponEl.value.trim() : '';
  var originalTotal = packagePrice * nights + extraBeds * extraBedPrice * nights;
  var noteEl = document.getElementById('guestNote');
  var notes = noteEl ? String(noteEl.value || '').trim() : '';
  if (notes.length > 500) {
    showToast('備註請勿超過 500 字');
    return;
  }

  function toDateStr(d) {
    return (
      d.getFullYear() +
      '-' +
      String(d.getMonth() + 1).padStart(2, '0') +
      '-' +
      String(d.getDate()).padStart(2, '0')
    );
  }

  var payload = {
    name: name,
    phone: phone,
    email: email,
    checkIn: toDateStr(selStart),
    checkOut: toDateStr(selEnd),
    rooms: roomValue,
    nights: nights,
    packagePrice: packagePrice,
    extraBedPrice: extraBedPrice,
    extraBeds: extraBeds,
    originalTotal: originalTotal,
    totalPrice: originalTotal,
    discountCode: discountCode,
    discountAmount: 0,
    paidDeposit: 0,
    remainingBalance: originalTotal,
    status: '洽談中',
    notes: notes,
    agreementSignedName: sigName,
    agreementSignedAt: new Date().toISOString(),
    timestamp: new Date().toISOString(),
  };

  var btn = document.getElementById('btnSubmit');

  function restoreSubmitBtn() {
    if (btn) {
      btn.textContent = '確認送出預約';
      btn.disabled = false;
      btn.style.opacity = '';
    }
  }

  // 4. 優惠碼試算（與伺服器一致）
  function runRecaptchaAndSubmit() {
    if (btn) {
      btn.textContent = '送出中...';
      btn.disabled = true;
      btn.style.opacity = '0.6';
    }

    function doFetch(token) {
      payload.token = token || '';

      var fetchTimeout = setTimeout(function () {
        restoreSubmitBtn();
        showToast('連線逾時，請稍後再試或直接聯絡我們');
      }, 30000);

      fetch('/api/booking/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
        .then(function (res) {
          clearTimeout(fetchTimeout);
          return res.json();
        })
        .then(function (data) {
          if (data.success === true) {
            // 訂單成功：清除日曆快取
            try { sessionStorage.removeItem(BOOKED_CACHE_KEY); } catch (e) {}
            // 顯示成功面板（Step 4）
            _currentStep = 4;
            document.getElementById('bookStep2').style.display = 'none';
            document.getElementById('bookStep3').style.display = 'none';
            document.getElementById('bookStepSuccess').style.display = '';
            // 顯示訂單編號
            var oidEl = document.getElementById('thankYouOrderID');
            if (oidEl && (data.orderID || data.bookingId)) {
              oidEl.textContent = '訂單編號 ' + (data.orderID || data.bookingId);
              oidEl.style.display = '';
            }
            // 顯示訂金（後端算 30%）＋匯款帳號（來自 secret；未設定就不顯示該列）
            var payWrap = document.getElementById('thankYouPayInfo');
            if (payWrap) {
              var dep = Number(data.depositAmount) || 0;
              var depEl = document.getElementById('payDepositAmount');
              if (depEl) depEl.textContent = 'NT$ ' + dep.toLocaleString();
              var bankRow = document.getElementById('payBankRow');
              var bankEl = document.getElementById('payBankInfo');
              if (data.bankInfo && bankRow && bankEl) {
                bankEl.textContent = data.bankInfo;
                bankRow.style.display = '';
              }
              payWrap.style.display = dep > 0 ? '' : 'none';
            }
            var mc = document.getElementById('bookingModalContent');
            if (mc) mc.scrollTop = 0;
            // 綁定成功頁按鈕
            var lineBtn = document.getElementById('thankYouLineBtn');
            if (lineBtn) {
              lineBtn.onclick = function () {
                window.open('https://line.me/ti/p/@dropinn', '_blank', 'noopener,noreferrer');
              };
            }
            var closeBtn = document.getElementById('thankYouCloseBtn');
            if (closeBtn) {
              closeBtn.onclick = function () {
                window.open('/ourpinkypromise', '_blank', 'noopener,noreferrer');
              };
            }
            updateBookingBar();
          } else {
            restoreSubmitBtn();
            resetTurnstile();
            showToast(
              (data && data.message) || data.error || '預約送出失敗，請稍後再試或直接聯絡我們'
            );
          }
        })
        .catch(function () {
          clearTimeout(fetchTimeout);
          restoreSubmitBtn();
          resetTurnstile();
          showToast('預約送出失敗，請稍後再試或直接聯絡我們');
        });
    }

    // Turnstile：用 widget 已自動取得的 token（沒有就空字串）。不阻擋送出——
    // 後端依是否設定 TURNSTILE_SECRET 決定要不要求驗證；若需驗證但 token 缺/過期，後端回 403，
    // 失敗時會重置 widget 取新 token 供重試（Turnstile token 為單次使用）。
    doFetch(window.__cfTurnstileToken || '');
  }

  // 送出失敗後重置 Turnstile，讓重試能拿到新 token
  function resetTurnstile() {
    try {
      if (window.turnstile && window.__cfWidgetId != null) {
        window.turnstile.reset(window.__cfWidgetId);
        window.__cfTurnstileToken = '';
      }
    } catch (e) { /* ignore */ }
  }

  if (discountCode) {
    fetch('/api/booking/coupon', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: discountCode,
        originalTotal: originalTotal,
        nights: nights,
      }),
    })
      .then(function (res) {
        return res.json();
      })
      .then(function (cr) {
        if (!cr || cr.valid !== true) {
          showToast((cr && cr.message) || '優惠碼無法使用');
          return;
        }
        payload.discountAmount = cr.discountAmount;
        payload.discountType = cr.discountType || '';
        payload.discountValue = cr.discountValue != null ? cr.discountValue : '';
        payload.totalPrice = originalTotal - cr.discountAmount;
        payload.remainingBalance = payload.totalPrice;
        runRecaptchaAndSubmit();
      })
      .catch(function () {
        showToast('優惠碼驗證失敗，請稍後再試');
      });
  } else {
    runRecaptchaAndSubmit();
  }
}

// Replaced inline event handlers (CSP compliance)
document.getElementById('step2BackBtn').addEventListener('click', function() { goToStep(1); });
document.getElementById('step2NextBtn').addEventListener('click', function() { goToStep(3); });
document.getElementById('step3BackBtn').addEventListener('click', function() { goToStep(2); });
document.getElementById('agreementCheck').addEventListener('change', function() { _updateSubmitBtn(); });
document.getElementById('btnSubmit').addEventListener('click', function() { submitBooking(); });
document.getElementById('bookingBarCancelBtn').addEventListener('click', function() { clearBookingSelection(); });

// ── 預約狀態查詢（訂單編號＋電話雙重比對）─────────────────────────
(function () {
  var modal = document.getElementById('lookupModal');
  var openBtn = document.getElementById('lookupOpenBtn');
  if (!modal || !openBtn) return;

  function openLookup() {
    modal.classList.add('active');
    document.body.style.overflow = 'hidden';
  }
  function closeLookup() {
    modal.classList.remove('active');
    document.body.style.overflow = '';
  }

  openBtn.addEventListener('click', openLookup);
  document.getElementById('lookupModalClose').addEventListener('click', closeLookup);
  modal.addEventListener('click', function (e) {
    if (e.target === modal) closeLookup();
  });

  var btn = document.getElementById('lookupSubmitBtn');

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(n) {
    return 'NT$ ' + (Number(n) || 0).toLocaleString();
  }

  // 一筆住宿訂單
  function roomBlock(o) {
    var html = '<div class="lookup-status">' + esc(o.statusLabel) + '</div>';
    html += '<div class="lookup-row"><span>入住</span><strong>' + esc(o.checkIn) + ' → ' + esc(o.checkOut) + '</strong></div>';
    html += '<div class="lookup-row"><span>包棟規模</span><strong>' + esc(o.rooms) + ' 間房' +
      (Number(o.extraBeds) > 0 ? '＋加床 ×' + esc(o.extraBeds) : '') + '</strong></div>';
    html += '<div class="lookup-row"><span>總價</span><strong>' + money(o.totalPrice) + '</strong></div>';
    if (o.status === '洽談中') {
      html += '<div class="lookup-row"><span>訂金（總價 30%）</span><strong>' + money(o.depositDue) + '</strong></div>';
      if (o.bankInfo) {
        html += '<div class="lookup-row"><span>匯款帳號</span><strong>' + esc(o.bankInfo) + '</strong></div>';
      }
      html += '<p class="lookup-note">匯款後請到官方 LINE 告訴我們「帳號後五碼＋訂單編號」，我們會盡快為您確認。</p>';
    } else if (o.status === '已付訂') {
      if (Number(o.paidDeposit) > 0) {
        html += '<div class="lookup-row"><span>已付訂金</span><strong>' + money(o.paidDeposit) + '</strong></div>';
      }
      html += '<div class="lookup-row"><span>入住時尾款</span><strong>' + money(o.remainingBalance) + '</strong></div>';
    }
    // 編號放最後：對客人沒什麼用，是拿來跟我們核對的
    html += '<div class="lookup-row"><span>訂單編號</span><strong>' + esc(o.orderID) + '</strong></div>';
    return html;
  }

  // 一筆加購（租車／行程／船票）
  function addonBlock(a) {
    var t = function (v) { return String(v || '').replace('T', ' ').slice(5); };
    var html = '<div class="lookup-status">' + esc(a.kindLabel) + '　' + esc(a.status) + '</div>';
    if (a.segments && a.segments.length) {
      a.segments.forEach(function (s) {
        var same = s.pickupStore === s.returnStore;
        html += '<div class="lookup-row"><span>車輛</span><strong>' + esc(s.carName) +
          (s.seats ? '（' + esc(s.seats) + ' 人座）' : '') + ' × ' + esc(s.qty) + ' 台</strong></div>';
        html += '<div class="lookup-row"><span>取車</span><strong>' + esc(t(s.pickup)) +
          (s.pickupStore ? '　' + esc(s.pickupStore) : '') + '</strong></div>';
        html += '<div class="lookup-row"><span>還車</span><strong>' + esc(t(s.return)) +
          (s.returnStore ? '　' + esc(s.returnStore) : '') + (same ? '' : '（不同店）') + '</strong></div>';
      });
    } else {
      if (a.productName) html += '<div class="lookup-row"><span>項目</span><strong>' + esc(a.productName) + '</strong></div>';
      if (a.date) html += '<div class="lookup-row"><span>日期</span><strong>' + esc(a.date) + '</strong></div>';
    }
    if (a.total) html += '<div class="lookup-row"><span>金額</span><strong>' + money(a.total) + '</strong></div>';
    html += '<div class="lookup-row"><span>訂單編號</span><strong>' + esc(a.orderId) + '</strong></div>';
    return html;
  }

  function doLookup() {
    var name = document.getElementById('lookupName').value.trim();
    var phone = document.getElementById('lookupPhone').value.trim();
    var box = document.getElementById('lookupResult');
    if (!name || !phone) {
      showToast('請輸入姓名與聯絡電話');
      return;
    }
    btn.disabled = true;
    btn.textContent = '查詢中...';
    fetch('/api/booking/lookup?name=' + encodeURIComponent(name) + '&phone=' + encodeURIComponent(phone))
      .then(function (res) { return res.json(); })
      .then(function (data) {
        btn.disabled = false;
        btn.textContent = '查詢';
        if (!data || data.success !== true) {
          box.className = 'lookup-result is-error';
          box.textContent = (data && data.error) || '查無資料，請確認姓名與電話是否正確';
          box.style.display = '';
          return;
        }
        // 舊版只回 order（單筆）；新版回 orders 陣列 ＋ addons
        var rooms = data.orders || (data.order ? [data.order] : []);
        var addons = data.addons || [];
        var html = '';
        rooms.forEach(function (o, i) {
          html += (i ? '<div class="lookup-sep"></div>' : '') + roomBlock(o);
        });
        addons.forEach(function (a) {
          html += '<div class="lookup-sep"></div>' + addonBlock(a);
        });
        box.className = 'lookup-result';
        box.innerHTML = html;
        box.style.display = '';
      })
      .catch(function () {
        btn.disabled = false;
        btn.textContent = '查詢';
        showToast('查詢失敗，請稍後再試');
      });
  }

  btn.addEventListener('click', doLookup);
  // 在電話欄按 Enter 直接查詢
  document.getElementById('lookupPhone').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') doLookup();
  });
})();
document.getElementById('bookingBarProceedBtn').addEventListener('click', function() { goToStep(2); });

// Modal close button
document.getElementById('bookingModalClose').addEventListener('click', function() { clearBookingSelection(); });

// Click outside modal content (on backdrop) to close
document.getElementById('bookingModal').addEventListener('click', function(e) {
  if (e.target === this) { clearBookingSelection(); }
});

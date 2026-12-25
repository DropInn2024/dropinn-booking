/* 月支出・年度總表
   ------------------------------------------------------------
   取代「開 12 次彈窗」的流程：一次攤開整年，想改哪格改哪格，最後存一次。

   兩個刻意的設計：
   1. 「未填」與「填了 0」要分得出來。沒填的月份輸入框留空、顯示淡色的 —，
      存檔時也不會被送出去；填 0 是明確的「這個月沒這筆支出」。
   2. 房貸、信貸這種每月都一樣的，開表時自動帶入空白月份（只帶到「本月」為止，
      不預先替未來的月份記帳），省掉 12 次重複輸入。帶進來的格子會標色，
      確認後才按儲存 —— 自動帶的值跟手打的一樣，可以直接覆蓋。

   後端 UPSERT 沒送的欄位會歸 0，所以存檔一定整列送齊。 */

(function () {
  'use strict';

  var FIELDS = [
    { k: 'laundry',         label: '毛巾清洗' },
    { k: 'water',           label: '水費' },
    { k: 'electricity',     label: '電費' },
    { k: 'internet',        label: '通訊費',   fixed: true },
    { k: 'platformFee',     label: '平台月費', fixed: true },
    { k: 'mortgage',        label: '房貸本息', fixed: true },
    { k: 'creditLoan',      label: '信貸本息', fixed: true },
    { k: 'landTax',         label: '稅金' },
    { k: 'insurance',       label: '保險',     fixed: true },
    { k: 'other',           label: '雜項' },
    { k: 'carRentalRebate', label: '車行退佣', income: true },
  ];

  var data = null;      // [{ yearMonth, row|null }]
  var edits = {};       // { 'YYYY-MM': { field: value } } 使用者改過的＋自動帶入的
  var auto  = {};       // { 'YYYY-MM': { field: true } } edits 裡哪些是自動帶的（只影響上色）
  var year = null;

  var $ = function (id) { return document.getElementById(id); };
  var nt = function (n) { return (Math.round(n) || 0).toLocaleString('en-US'); };

  /* 某月某欄目前的值。使用者改過的優先，其次是資料庫，都沒有就 null（未填）*/
  function valueOf(ym, k) {
    if (edits[ym] && Object.prototype.hasOwnProperty.call(edits[ym], k)) return edits[ym][k];
    var m = (data || []).find(function (x) { return x.yearMonth === ym; });
    if (!m || !m.row) return null;
    var v = m.row[k];
    return v == null ? null : Number(v);
  }

  /* 這個月有沒有任何資料（決定存檔時要不要送）*/
  function monthHasData(ym) {
    if (edits[ym] && Object.keys(edits[ym]).length) return true;
    var m = (data || []).find(function (x) { return x.yearMonth === ym; });
    return !!(m && m.row);
  }

  /* 固定支出自動帶入。
     來源取「當年最後一個有填過的月份」—— 房貸改條件、平台漲價都是往後生效，
     拿最新的那個往空白月份補才對。只補 null（還沒填）的格子，不碰已經填過的，
     填 0 也算填過（那是「這個月沒有這筆」的意思）。
     只補到「本月」為止：先替未來的月份記帳會讓年度總支出憑空變大。 */
  function fillLimit() {
    var now = new Date();
    return Number(year) < now.getFullYear() ? 12
         : Number(year) > now.getFullYear() ? 0
         : now.getMonth() + 1;
  }

  function autofillFixed() {
    auto = {};
    var limit = fillLimit();
    if (!limit || !data) return 0;
    var n = 0;
    FIELDS.forEach(function (f) {
      if (!f.fixed) return;
      var src = null;
      for (var i = data.length - 1; i >= 0; i--) {
        var v = valueOf(data[i].yearMonth, f.k);
        if (v != null && v !== 0) { src = v; break; }
      }
      if (src == null) return;
      data.forEach(function (m) {
        if (parseInt(m.yearMonth.slice(5), 10) > limit) return;
        if (valueOf(m.yearMonth, f.k) != null) return;
        edits[m.yearMonth] = edits[m.yearMonth] || {};
        edits[m.yearMonth][f.k] = src;
        auto[m.yearMonth] = auto[m.yearMonth] || {};
        auto[m.yearMonth][f.k] = true;
        n++;
      });
    });
    return n;
  }

  /* 剛改完某個月的固定支出，就把還空著的月份、以及先前自動帶的月份一起跟上。
     沒有這一段的話，跨到新的一年時整張表都是空的（沒有來源可以帶），
     得先手動填滿一次才會自動 —— 那就不叫自動了。
     只在 change（離開欄位）時跑，不在 input 時跑：邊打邊擴散會把 3、36、360
     都灌出去。手動改過的月份已經不在 auto 裡，不會被蓋掉。 */
  function propagateFixed(srcYm, k) {
    var f = FIELDS.filter(function (x) { return x.k === k; })[0];
    if (!f || !f.fixed) return;
    var src = valueOf(srcYm, k);
    if (src == null || src === 0) return;
    var limit = fillLimit();
    if (!limit) return;
    var box = $('feyGrid');
    data.forEach(function (m) {
      var ym = m.yearMonth;
      if (ym === srcYm) return;
      if (parseInt(ym.slice(5), 10) > limit) return;
      var cur = valueOf(ym, k);
      var isAuto = !!(auto[ym] && auto[ym][k]);
      if (cur != null && !isAuto) return;          // 手動填過的不動
      if (cur === src) return;
      edits[ym] = edits[ym] || {};
      edits[ym][k] = src;
      auto[ym] = auto[ym] || {};
      auto[ym][k] = true;
      // 就地改那一格，不整張重畫（重畫會把游標從下一格彈開）
      var el = box && box.querySelector('[data-fey-ym="' + ym + '"][data-fey-k="' + k + '"]');
      if (el) { el.value = src; el.classList.remove('fey-dirty'); el.classList.add('fey-auto'); }
    });
    updateTotalsOnly();
  }

  function autoCount() {
    var n = 0;
    Object.keys(auto).forEach(function (ym) { n += Object.keys(auto[ym]).length; });
    return n;
  }

  function monthTotal(ym) {
    var sum = 0;
    FIELDS.forEach(function (f) {
      var v = valueOf(ym, f.k);
      if (v == null) return;
      sum += f.income ? -v : v;   // 車行退佣是收入，從支出裡扣掉
    });
    return sum;
  }

  function render() {
    var box = $('feyGrid');
    if (!box || !data) return;

    var head = '<tr>' +
      '<th class="fey-sticky fey-th">月份</th>' +
      FIELDS.map(function (f) {
        // 固定支出改成開表自動帶入，不再需要每一欄一顆「↓ 全年」按鈕
        return '<th class="fey-th">' + f.label +
          (f.income ? '<span class="fey-income">收入</span>' : '') +
          '</th>';
      }).join('') +
      '<th class="fey-th fey-right fey-stickyR">小計</th></tr>';

    var body = data.map(function (m) {
      var ym = m.yearMonth;
      var mm = parseInt(ym.slice(5), 10);
      var filled = monthHasData(ym);
      var cells = FIELDS.map(function (f) {
        var v = valueOf(ym, f.k);
        var dirty = edits[ym] && Object.prototype.hasOwnProperty.call(edits[ym], f.k);
        var isAuto = !!(auto[ym] && auto[ym][f.k]);
        return '<td class="fey-td">' +
          '<input type="number" inputmode="numeric" step="1" min="0"' +
          ' class="fey-in' + (dirty ? (isAuto ? ' fey-auto' : ' fey-dirty') : '') + '"' +
          ' data-fey-ym="' + ym + '" data-fey-k="' + f.k + '"' +
          ' value="' + (v == null ? '' : v) + '" placeholder="—"></td>';
      }).join('');
      return '<tr' + (filled ? '' : ' class="fey-empty"') + '>' +
        '<td class="fey-sticky fey-month">' + mm + ' 月</td>' + cells +
        '<td class="fey-td fey-right fey-total fey-stickyR">' + (filled ? nt(monthTotal(ym)) : '—') + '</td></tr>';
    }).join('');

    var colSums = FIELDS.map(function (f) {
      var s = 0;
      data.forEach(function (m) { var v = valueOf(m.yearMonth, f.k); if (v != null) s += v; });
      return '<td class="fey-td fey-right fey-total">' + nt(s) + '</td>';
    }).join('');
    var grand = data.reduce(function (s, m) { return s + (monthHasData(m.yearMonth) ? monthTotal(m.yearMonth) : 0); }, 0);

    box.innerHTML =
      '<table class="fey-table"><thead>' + head + '</thead><tbody>' + body +
      '<tr class="fey-sum"><td class="fey-sticky fey-month">全年</td>' + colSums +
      '<td class="fey-td fey-right fey-total fey-stickyR">' + nt(grand) + '</td></tr>' +
      '</tbody></table>';

    var n = Object.keys(edits).length;
    var a = autoCount();
    var hint = $('feySaveHint');
    if (hint) hint.textContent = !n ? ''
      : a ? (n + ' 個月待儲存（其中 ' + a + ' 格是自動帶入的固定支出）')
          : (n + ' 個月有未儲存的變更');
    var btn = $('feySaveBtn');
    if (btn) btn.disabled = !n;
  }

  function bind() {
    var box = $('feyGrid');
    if (!box) return;

    // 事件委派：表格每次都重畫，綁在節點上會掉
    box.addEventListener('input', function (e) {
      var el = e.target;
      if (!el.dataset || !el.dataset.feyYm) return;
      var ym = el.dataset.feyYm, k = el.dataset.feyK;
      edits[ym] = edits[ym] || {};
      edits[ym][k] = el.value === '' ? 0 : Math.max(0, Math.trunc(Number(el.value) || 0));
      // fey-dirty 本來只在整張重畫時才掛，但這裡刻意不重畫（會讓游標跳掉），
      // 所以改過的格子一直沒有標記。直接掛在那個 input 上，才看得出哪些還沒存。
      el.classList.remove('fey-auto');
      el.classList.add('fey-dirty');
      if (auto[ym]) delete auto[ym][k];   // 手打過就不算自動帶的了
      // 只更新小計與提示，不整張重畫 —— 重畫會讓游標跳掉
      updateTotalsOnly();
    });

    box.addEventListener('change', function (e) {
      var el = e.target;
      if (!el.dataset || !el.dataset.feyYm) return;
      propagateFixed(el.dataset.feyYm, el.dataset.feyK);
    });

    $('feySaveBtn').addEventListener('click', save);
    $('feyYear').addEventListener('change', function () { load(this.value); });
    $('feyCloseX').addEventListener('click', close);
  }

  function updateTotalsOnly() {
    var box = $('feyGrid');
    if (!box) return;
    var rows = box.querySelectorAll('tbody tr');
    data.forEach(function (m, i) {
      var tr = rows[i];
      if (!tr) return;
      var cell = tr.querySelector('.fey-total');
      if (cell) cell.textContent = monthHasData(m.yearMonth) ? nt(monthTotal(m.yearMonth)) : '—';
      tr.classList.toggle('fey-empty', !monthHasData(m.yearMonth));
    });
    var sumRow = rows[rows.length - 1];
    if (sumRow) {
      var tds = sumRow.querySelectorAll('.fey-total');
      FIELDS.forEach(function (f, i) {
        var s = 0;
        data.forEach(function (m) { var v = valueOf(m.yearMonth, f.k); if (v != null) s += v; });
        if (tds[i]) tds[i].textContent = nt(s);
      });
      var grand = data.reduce(function (s, m) { return s + (monthHasData(m.yearMonth) ? monthTotal(m.yearMonth) : 0); }, 0);
      if (tds[FIELDS.length]) tds[FIELDS.length].textContent = nt(grand);
    }
    var n = Object.keys(edits).length;
    var a = autoCount();
    var hint = $('feySaveHint');
    if (hint) hint.textContent = !n ? ''
      : a ? (n + ' 個月待儲存（其中 ' + a + ' 格是自動帶入的固定支出）')
          : (n + ' 個月有未儲存的變更');
    var btn = $('feySaveBtn');
    if (btn) btn.disabled = !n;
  }

  function save() {
    var months = Object.keys(edits).sort().map(function (ym) {
      // 整列送齊：後端 UPSERT 沒送的欄位會歸 0
      var o = { yearMonth: ym };
      FIELDS.forEach(function (f) { var v = valueOf(ym, f.k); o[f.k] = v == null ? 0 : v; });
      var m = (data || []).find(function (x) { return x.yearMonth === ym; });
      o.note = (m && m.row && m.row.note) || '';
      return o;
    });
    if (!months.length) return;

    var btn = $('feySaveBtn');
    btn.disabled = true;
    $('feySaveHint').textContent = '儲存中…';
    _nfyFetch('PUT', '/api/admin/monthly-expense/bulk', { months: months })
      .then(function (r) {
        if (!r || !r.success) throw new Error((r && r.error) || '儲存失敗');
        edits = {}; auto = {};
        showToast('已儲存 ' + r.saved + ' 個月');
        return load(year);
      })
      .then(function () {
        // 財報的數字會跟著變，順手重算
        if (typeof loadFinanceStats === 'function') loadFinanceStats();
      })
      .catch(function (e) {
        $('feySaveHint').textContent = '儲存失敗：' + e.message;
        btn.disabled = false;
      });
  }

  function load(y) {
    year = String(y);
    $('feyGrid').innerHTML = '<div class="fey-loading">載入中…</div>';
    return _nfyFetch('GET', '/api/admin/monthly-expense/year?year=' + encodeURIComponent(year))
      .then(function (r) {
        if (!r || !r.success) throw new Error((r && r.error) || '讀取失敗');
        data = r.months;
        edits = {}; auto = {};
        autofillFixed();
        render();
      })
      .catch(function (e) {
        $('feyGrid').innerHTML = '<div class="fey-loading">讀取失敗：' + e.message + '</div>';
      });
  }

  function close() {
    if (Object.keys(edits).length && !confirm('有未儲存的變更，確定關閉？')) return;
    $('financeYearExpenseModal').classList.remove('active');
    // 完整帳目留在底下沒關，改過的話讓它重查一次（沒改就不查）
    if (typeof _refreshDetailedReportIfDirty === 'function') _refreshDetailedReportIfDirty();
  }

  var booted = false;
  window.openFinanceYearExpense = function (y) {
    var modal = $('financeYearExpenseModal');
    if (!modal) return;
    modal.classList.add('active');
    if (!booted) {
      booted = true;
      var sel = $('feyYear'), now = new Date().getFullYear();
      for (var i = now + 1; i >= now - 3; i--) {
        var o = document.createElement('option');
        o.value = i; o.textContent = i + ' 年';
        if (i === now) o.selected = true;
        sel.appendChild(o);
      }
      bind();
    }
    var target = String(y || $('feyYear').value || new Date().getFullYear());
    $('feyYear').value = target;
    load(target);
  };
})();

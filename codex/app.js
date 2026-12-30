/* 複製鈕。

   必須是外部檔案 —— 站台 CSP 是 script-src 'self'，
   行內 script 會被瀏覽器靜默擋掉：按鈕看起來正常，按下去沒反應。

   三層後備，因為 navigator.clipboard 在不少情況下會被拒：
   非 https、瀏覽器內嵌視窗、使用者關掉權限、舊版 Safari。
   最後一層至少把程式碼選起來，使用者按一下 Ctrl/Cmd+C 就好。 */

function flash(btn, msg, ok) {
  var old = btn.dataset.label || btn.textContent;
  btn.dataset.label = old;
  btn.textContent = msg;
  if (ok) btn.classList.add('done');
  clearTimeout(btn._t);
  btn._t = setTimeout(function () {
    btn.textContent = old;
    btn.classList.remove('done');
  }, 1600);
}

/* 第二層：看不見的 textarea ＋ execCommand。
   舊方法，但不需要 clipboard 權限，成功率反而比較高。 */
function legacyCopy(text) {
  var ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0';
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);   // iOS 要這一行才選得到
  var ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  document.body.removeChild(ta);
  return ok;
}

/* 第三層：把 pre 裡的程式碼整段選起來，讓使用者自己按 Ctrl/Cmd+C */
function selectPre(pre) {
  try {
    var r = document.createRange();
    r.selectNodeContents(pre);
    var s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
    return true;
  } catch (e) { return false; }
}

document.addEventListener('click', function (e) {
  var btn = e.target.closest('.copy');
  if (!btn) return;

  var pre = btn.closest('.code').querySelector('pre');
  var text = pre.textContent;

  if (legacyCopy(text)) { flash(btn, '已複製', true); return; }

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function () {
      flash(btn, '已複製', true);
    }).catch(function () {
      flash(btn, selectPre(pre) ? '已選取，按 Ctrl/Cmd+C' : '請手動選取', false);
    });
    return;
  }

  flash(btn, selectPre(pre) ? '已選取，按 Ctrl/Cmd+C' : '請手動選取', false);
});

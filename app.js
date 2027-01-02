/* 单双计分器 · 启动外壳：设备布局判定、授权激活与状态栏 */
(function () {
  'use strict';

  const $ = function (id) { return document.getElementById(id); };

  /* ---------- 设备形态判定：宽屏电脑启用专属多栏布局，手机保持紧凑单列 ---------- */
  const desktopMQ = window.matchMedia('(min-width: 1024px)');
  function applyLayout() {
    document.body.classList.toggle('layout-desktop', desktopMQ.matches);
    document.body.classList.toggle('layout-mobile', !desktopMQ.matches);
  }
  applyLayout();
  if (desktopMQ.addEventListener) desktopMQ.addEventListener('change', applyLayout);
  else if (desktopMQ.addListener) desktopMQ.addListener(applyLayout);

  let remind = '';
  let noticeText = '';
  let toastTimer = null;

  function toast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.add('hidden'); }, 2800);
  }

  function renderHeader() {
    const lic = DJAuth.getLocal();
    $('license-badge').textContent = lic ? ('授权至 ' + new Date(lic.expireAt).toLocaleDateString('zh-CN')) : '未授权';
    const notice = $('global-notice');
    const text = [remind, noticeText].filter(Boolean).join(' ');
    if (text) {
      notice.textContent = text;
      notice.classList.remove('hidden');
      notice.classList.toggle('warn', !!remind);
    } else {
      notice.classList.add('hidden');
    }
  }

  /* ---------- 激活页 ---------- */
  function showActivate(reason, notice) {
    $('app-shell').classList.add('hidden');
    $('view-activate').classList.remove('hidden');
    if (reason) { $('lock-reason').textContent = reason; $('lock-reason').classList.remove('hidden'); }
    else $('lock-reason').classList.add('hidden');
    if (notice) { $('activate-notice').textContent = notice; $('activate-notice').classList.remove('hidden'); }
    else $('activate-notice').classList.add('hidden');
    DJAuth.deviceCode().then(function (code) { $('device-code').textContent = code; });
  }
  $('btn-copy-device').addEventListener('click', async function () {
    const code = await DJAuth.deviceCode();
    try {
      await navigator.clipboard.writeText(code);
      toast('设备码已复制');
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = code; document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); document.body.removeChild(ta);
      toast('设备码已复制');
    }
  });
  $('activate-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    const err = $('activate-error');
    err.classList.add('hidden');
    const btn = $('btn-activate');
    btn.disabled = true; btn.textContent = '验证中…';
    try {
      const res = await DJAuth.activate($('input-code').value, $('input-account').value);
      if (!res.ok) {
        err.textContent = res.reason;
        err.classList.remove('hidden');
        return;
      }
      toast('激活成功，有效期至 ' + DJ.fmtDate(new Date(res.license.expireAt).getTime()));
      remind = res.remind || '';
      await enterApp(res.notice);
    } catch (ex) {
      err.textContent = '激活失败：' + ex.message;
      err.classList.remove('hidden');
    } finally {
      btn.disabled = false; btn.textContent = '激 活';
    }
  });

  /* ---------- 启动 ---------- */
  async function enterApp(notice) {
    noticeText = notice || '';
    $('view-activate').classList.add('hidden');
    $('app-shell').classList.remove('hidden');
    renderHeader();
    try {
      if (window.DJEvenOdd) await window.DJEvenOdd.init();
    } catch (e) {
      noticeText = '业务数据读取失败：' + e.message + '。请检查浏览器是否允许本地存储，或换用常规浏览器窗口打开。';
      renderHeader();
    }
  }
  async function boot() {
    try {
      const res = await DJAuth.checkOnLoad();
      if (!res.ok) { showActivate(res.reason, ''); return; }
      remind = res.remind || '';
      await enterApp(res.notice);
    } catch (e) {
      showActivate('启动检查失败：' + e.message, '');
    }
  }
  boot();
})();

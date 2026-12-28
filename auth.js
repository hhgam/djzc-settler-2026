/* 授权模块：随机授权码 + 静态白名单 + 首次联网激活 + 本地缓存 + 到期续期提醒与宽限复核 */
(function (global) {
  'use strict';

  const LIST_URL = 'license-list.json';
  const REVIEW_DAYS = 30;            // 正常期复核间隔
  const EXPIRED_REVIEW_DAYS = 7;     // 到期后每周复核一次
  const GRACE_DAYS = 30;             // 到期后宽限期
  const REMIND_BEFORE_DAYS = 30;     // 到期前 30 天开始提醒
  const REMIND_INTERVAL_DAYS = 5;    // 每 5 天提醒一次
  const CLOCK_WARN_MS = 15 * 60 * 1000;   // 与 CDN 缓存时间偏差容差一致，避免误报
  const ISSUE_SKEW_MS = 15 * 60 * 1000;  // 允许签发时间略晚于服务器 Date（CDN 缓存最长 10 分钟）
  const CACHE_KEY = 'djzc_license_v3';

  let onTick = null; // 跨标签页改本地时间时的基础检测

  function getLocal() {
    return DJ.unsealLocal(localStorage.getItem(CACHE_KEY));
  }
  function saveLocal(obj) {
    localStorage.setItem(CACHE_KEY, DJ.sealLocal(obj));
  }
  function clearLocal() {
    localStorage.removeItem(CACHE_KEY);
  }

  function maskAccount(s) {
    const v = String(s || '');
    if (v.includes('@')) {
      const parts = v.split('@');
      return parts[0].slice(0, 2) + '***@' + parts[1];
    }
    if (v.length >= 7) return v.slice(0, 3) + '****' + v.slice(-4);
    return v.slice(0, 1) + '***';
  }

  function canvasFP() {
    try {
      const c = document.createElement('canvas');
      c.width = 240; c.height = 60;
      const ctx = c.getContext('2d');
      if (!ctx) return 'no-canvas';
      ctx.textBaseline = 'top';
      ctx.font = '14px sans-serif';
      ctx.fillStyle = '#f60';
      ctx.fillRect(0, 0, 120, 30);
      ctx.fillStyle = '#069';
      ctx.fillText('DJZC|出征', 4, 4);
      return c.toDataURL().slice(-80);
    } catch (e) { return 'canvas-err'; }
  }
  function webglFP() {
    try {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl') || c.getContext('experimental-webgl');
      if (!gl) return 'no-webgl';
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      return info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
    } catch (e) { return 'webgl-err'; }
  }

  async function deviceCode() {
    let uuid = localStorage.getItem('djzc_uuid');
    if (!uuid) { uuid = DJ.uuid(); localStorage.setItem('djzc_uuid', uuid); }
    let cached = localStorage.getItem('djzc_devcode');
    if (cached) return cached;
    const parts = [
      navigator.platform || '', screen.width, screen.height, screen.colorDepth,
      (Intl.DateTimeFormat().resolvedOptions().timeZone || ''), navigator.language || '',
      navigator.userAgent || '', navigator.hardwareConcurrency || '',
      canvasFP(), webglFP()
    ];
    const code = 'DJ-' + DJ.sha256(parts.join('|') + '|' + uuid).slice(0, 24).toUpperCase();
    localStorage.setItem('djzc_devcode', code);
    return code;
  }

  async function fetchWhitelist() {
    const res = await fetch(LIST_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error('白名单读取失败（HTTP ' + res.status + '）');
    const headerDate = Date.parse(res.headers.get('Date') || '');
    const serverNow = Number.isFinite(headerDate) ? headerDate : Date.now();
    const data = await res.json();
    if (!data || !Array.isArray(data.entries)) throw new Error('白名单格式不正确');
    return { entries: data.entries, serverNow: serverNow, serverTimeAvailable: Number.isFinite(headerDate) };
  }

  function matchEntry(list, code, account, devCode) {
    const ch = DJ.codeHash(code);
    const bh = DJ.bindingHash(devCode, account);
    const entry = list.entries.find(function (e) { return e.codeHash === ch; });
    if (!entry) return { ok: false, reason: '授权码不存在或已更换' };
    if (entry.bindingHash !== bh) return { ok: false, reason: '授权码与本设备或账号不匹配' };
    if (entry.active === false) return { ok: false, reason: '该授权码已作废' };
    return { ok: true, entry: entry };
  }

  function timeDiffNotice(serverNow) {
    const diff = Math.abs(Date.now() - serverNow);
    return diff > CLOCK_WARN_MS
      ? '本机时间与服务器时间相差约 ' + Math.round(diff / 60000) + ' 分钟，请以服务器时间为准并检查设备时间设置。'
      : '';
  }

  /* 到期前 30 天起、直到宽限期结束前，每 5 天提醒一次续期 */
  function renewalReminder(rec, now) {
    const daysLeft = (rec.expireAt - now) / DJ.DAY;
    const overdueDays = (now - rec.expireAt) / DJ.DAY;
    if (daysLeft > REMIND_BEFORE_DAYS || overdueDays >= GRACE_DAYS) return '';
    const last = rec.lastRemindAt || 0;
    if (last && now - last < REMIND_INTERVAL_DAYS * DJ.DAY) return '';
    rec.lastRemindAt = now;
    saveLocal(rec);
    if (daysLeft >= 0) {
      return '续期提醒：授权将于 ' + Math.ceil(daysLeft) + ' 天后到期（' +
        new Date(rec.expireAt).toLocaleDateString('zh-CN') + '），请联系管理员续期。';
    }
    const left = Math.max(1, Math.ceil(GRACE_DAYS - overdueDays));
    return '续期提醒：授权已到期 ' + Math.floor(overdueDays) + ' 天，还剩约 ' + left +
      ' 天宽限期，请联系管理员续期。';
  }

  async function activate(code, account) {
    const cleanCode = DJ.normalizeCode(code);
    const cleanAccount = DJ.normalizeAccount(account);
    if (!cleanCode) return { ok: false, reason: '请输入授权码' };
    if (!/^1\d{10}$/.test(cleanAccount) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanAccount)) {
      return { ok: false, reason: '请输入正确的手机号或邮箱' };
    }
    const devCode = await deviceCode();
    let list;
    try { list = await fetchWhitelist(); }
    catch (e) { return { ok: false, reason: '首次激活必须联网，当前无法连接服务器：' + e.message }; }
    const m = matchEntry(list, cleanCode, cleanAccount, devCode);
    if (!m.ok) return m;
    const issued = Date.parse(m.entry.issuedAt || '');
    const expire = Date.parse(m.entry.expireAt || '');
    if (!Number.isFinite(expire)) return { ok: false, reason: '白名单条目缺少到期时间' };
    if (list.serverNow + ISSUE_SKEW_MS < issued) return { ok: false, reason: '授权尚未生效' };
    if (list.serverNow >= expire) return { ok: false, reason: '授权已到期，请联系管理员续期' };
    const rec = {
      codeHash: DJ.codeHash(cleanCode),
      bindingHash: DJ.bindingHash(devCode, cleanAccount),
      accountMask: maskAccount(cleanAccount),
      issuedAt: issued,
      expireAt: expire,
      lastVerifiedAt: list.serverNow,
      wallAtCheck: Date.now(),
      monoAtCheck: performance.now(),
      lastRemindAt: 0
    };
    saveLocal(rec);
    return { ok: true, license: rec, notice: timeDiffNotice(list.serverNow), remind: renewalReminder(rec, Date.now()) };
  }

  async function checkOnLoad() {
    const rec = getLocal();
    if (!rec) return { ok: false, state: 'not_activated', reason: '首次使用需联网激活' };
    const now = Date.now();
    const overdueMs = now - rec.expireAt;
    if (overdueMs >= GRACE_DAYS * DJ.DAY) {
      clearLocal();
      return { ok: false, state: 'expired', reason: '授权已到期且超过 ' + GRACE_DAYS + ' 天宽限期，请联系管理员续期' };
    }
    const inGrace = overdueMs >= 0;
    const reviewDays = inGrace ? EXPIRED_REVIEW_DAYS : REVIEW_DAYS;
    const elapsed = now - (rec.lastVerifiedAt || 0);
    let clockSuspicious = false;
    if (rec.wallAtCheck != null && rec.monoAtCheck != null && performance.now() >= rec.monoAtCheck) {
      const monoDelta = performance.now() - rec.monoAtCheck;
      if (now - rec.wallAtCheck < monoDelta - 60000) clockSuspicious = true;
    }
    if (elapsed < reviewDays * DJ.DAY && !clockSuspicious) {
      return { ok: true, state: inGrace ? 'grace' : 'active', license: rec, notice: '', remind: renewalReminder(rec, now) };
    }
    let list;
    try { list = await fetchWhitelist(); }
    catch (e) {
      return {
        ok: true, state: inGrace ? 'grace' : 'active', license: rec,
        notice: '暂时无法联网复核，请联网后再试。', remind: renewalReminder(rec, now)
      };
    }
    const entry = list.entries.find(function (e) {
      return e.codeHash === rec.codeHash && e.bindingHash === rec.bindingHash;
    });
    if (!entry) {
      clearLocal();
      return { ok: false, state: 'revoked', reason: '授权已从服务器移除或设备绑定失效，请联系管理员' };
    }
    if (entry.active === false) {
      clearLocal();
      return { ok: false, state: 'revoked', reason: '该授权已被管理员作废' };
    }
    const expire = Date.parse(entry.expireAt || '');
    if (!Number.isFinite(expire)) {
      clearLocal();
      return { ok: false, state: 'expired', reason: '白名单条目缺少到期时间，请联系管理员' };
    }
    rec.expireAt = expire;
    rec.issuedAt = Date.parse(entry.issuedAt || '') || rec.issuedAt;
    rec.lastVerifiedAt = list.serverNow;
    rec.wallAtCheck = Date.now();
    rec.monoAtCheck = performance.now();
    saveLocal(rec);
    const serverOverdueMs = list.serverNow - expire;
    if (serverOverdueMs >= GRACE_DAYS * DJ.DAY) {
      clearLocal();
      return { ok: false, state: 'expired', reason: '授权已到期且超过 ' + GRACE_DAYS + ' 天宽限期，请联系管理员续期' };
    }
    const remind = renewalReminder(rec, now);
    const notice = serverOverdueMs >= 0
      ? (remind ? '' : '授权已到期，处于 ' + GRACE_DAYS + ' 天宽限期内，请联系管理员续期。')
      : timeDiffNotice(list.serverNow);
    return {
      ok: true, state: serverOverdueMs >= 0 ? 'grace' : 'active', license: rec,
      notice: notice, remind: remind, reviewed: true
    };
  }

  global.DJAuth = {
    REVIEW_DAYS: REVIEW_DAYS,
    EXPIRED_REVIEW_DAYS: EXPIRED_REVIEW_DAYS,
    GRACE_DAYS: GRACE_DAYS,
    REMIND_BEFORE_DAYS: REMIND_BEFORE_DAYS,
    REMIND_INTERVAL_DAYS: REMIND_INTERVAL_DAYS,
    deviceCode: deviceCode,
    getLocal: getLocal,
    clearLocal: clearLocal,
    activate: activate,
    checkOnLoad: checkOnLoad
  };
})(window);

/* 主程序 UI 与业务编排 */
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

  const state = {
    tab: 'home',
    selected: new Set(),
    stakes: {},
    topUps: {},
    generalId: null,
    participants: [],
    games: [],
    draft: null,
    round: null,
    personId: '',
    remind: '',
    notice: '',
    confirmOk: null
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  let toastTimer = null;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.add('hidden'); }, 2800);
  }
  function confirmBox(title, text, onOk, okLabel) {
    $('confirm-title').textContent = title;
    $('confirm-text').textContent = text;
    $('confirm-ok').textContent = okLabel || '确认';
    state.confirmOk = onOk;
    $('confirm-modal').classList.remove('hidden');
  }
  function closeConfirm() {
    $('confirm-modal').classList.add('hidden');
    state.confirmOk = null;
  }
  $('confirm-cancel').addEventListener('click', closeConfirm);
  document.querySelector('.modal-mask').addEventListener('click', closeConfirm);
  $('confirm-ok').addEventListener('click', function () {
    const cb = state.confirmOk;
    closeConfirm();
    if (cb) cb();
  });

  function switchTab(tab) {
    state.tab = tab;
    document.body.classList.toggle('eo-active', tab === 'evenodd');
    document.querySelectorAll('.view').forEach(function (el) { el.classList.add('hidden'); });
    $('view-' + tab).classList.remove('hidden');
    document.querySelectorAll('.nav-item').forEach(function (b) {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    if (window.DJEvenOdd) window.DJEvenOdd.onTab(tab);
    renderAll();
  }
  document.querySelectorAll('.nav-item').forEach(function (b) {
    b.addEventListener('click', function () { switchTab(b.dataset.tab); });
  });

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
      state.remind = res.remind || '';
      await enterApp(res.notice);
    } catch (ex) {
      err.textContent = '激活失败：' + ex.message;
      err.classList.remove('hidden');
    } finally {
      btn.disabled = false; btn.textContent = '激 活';
    }
  });

  /* ---------- 数据刷新与渲染 ---------- */
  async function loadData() {
    state.participants = await DJDB.getAll('participants');
    state.participants.sort(function (a, b) { return a.createdAt - b.createdAt; });
    state.games = await DJDB.getAll('games');
    state.games.sort(function (a, b) { return b.gameNo - a.gameNo; });
    state.draft = await DJDB.getOne('draft', 'current');
    state.round = await DJDB.initRound();
    // 清理已不在名单库中的勾选
    const ids = new Set(state.participants.map(function (p) { return p.id; }));
    for (const k of Array.from(state.selected)) if (!ids.has(k)) state.selected.delete(k);
    if (state.generalId && !state.selected.has(state.generalId)) state.generalId = null;
    if (!ids.has(state.personId)) state.personId = state.participants.length ? state.participants[0].id : '';
  }
  async function refresh() {
    await loadData();
    renderAll();
  }
  function renderAll() {
    renderHeader();
    renderHome();
    renderSetup();
    renderSettle();
    renderReport();
    renderRoster();
  }
  function renderHeader() {
    const lic = DJAuth.getLocal();
    $('header-meta').textContent = state.tab === 'evenodd'
      ? '单双玩法 · 独立计分与报表'
      : '本轮已结算 ' + state.games.length + ' 局' +
        (state.draft ? ' · 有未结算本局' : '');
    $('license-badge').textContent = lic ? ('授权至 ' + new Date(lic.expireAt).toLocaleDateString('zh-CN')) : '未授权';
    const notice = $('global-notice');
    if (state.tab === 'evenodd') { notice.classList.add('hidden'); return; }
    const pending = state.draft ? '本局已开局，请到「结算」判定将军输赢或放弃本局。' : '';
    const text = [state.remind, state.notice, pending].filter(Boolean).join(' ');
    if (text) { notice.textContent = text; notice.classList.remove('hidden'); }
    else notice.classList.add('hidden');
    notice.classList.toggle('warn', !!state.remind);
  }
  function renderHome() {
    const nextNo = state.draft ? state.draft.gameNo : (state.games.length ? state.games[0].gameNo + 1 : 1);
    $('home-round').textContent = '第 ' + nextNo + ' 局' + (state.draft ? '进行中' : '待开局');
    $('home-total').textContent = '共 ' + state.participants.length + ' 人';
    const draft = $('home-draft');
    if (state.draft) {
      const g = state.draft.participants.find(function (p) { return p.id === state.draft.generalId; });
      draft.textContent = '未结算：将军 ' + (g ? g.name : '—') + '，共 ' + state.draft.participants.length + ' 人参局，出分 ' + (g ? g.stake : 0) + ' 分';
      draft.classList.remove('hidden');
    } else draft.classList.add('hidden');

    const box = $('home-scores');
    if (!state.participants.length) {
      box.innerHTML = '<div class="empty-text">名单为空，请先到「名单」添加参与者。</div>';
    } else {
      box.innerHTML = state.participants.map(function (p) {
        const isGen = state.draft && state.draft.generalId === p.id;
        return '<div class="score-item"><div class="score-name">' + esc(p.name) +
          (isGen ? '<span class="general-tag">本局将军</span>' : '') +
          '</div><div class="score-value">' + DJ.fmtScore(p.totalScore) + '</div></div>';
      }).join('');
    }
    const recent = $('home-recent');
    if (!state.games.length) recent.innerHTML = '<div class="empty-text">暂无结算记录。</div>';
    else {
      recent.innerHTML = state.games.slice(0, 3).map(function (g) {
        const r = g.result === 'win' ? '将军赢' : '将军输';
        return '<div class="recent-item"><div class="recent-top"><span>第 ' + g.gameNo + ' 局 · 将军 ' + esc(g.generalName) + '</span><span>' + r + '</span></div>' +
          '<div class="muted">' + DJ.fmtDate(g.createdAt) + ' · ' + g.participants.length + ' 人参与</div></div>';
      }).join('');
    }
  }

  /* ---------- 开局设置 ---------- */
  function generalStake() {
    return state.generalId ? (Number(state.stakes[state.generalId]) || 0) : 0;
  }
  function othersStake() {
    let s = 0;
    state.selected.forEach(function (id) { if (id !== state.generalId) s += (Number(state.stakes[id]) || 0); });
    return s;
  }
  function renderSetup() {
    const picker = $('setup-picker');
    if (!state.participants.length) {
      picker.innerHTML = '<div class="empty-text">名单为空，请在下方直接录入新人。</div>';
    } else {
      picker.innerHTML = state.participants.map(function (p) {
        const on = state.selected.has(p.id);
        return '<label class="pick-item' + (on ? ' selected' : '') + '">' +
          '<input type="checkbox" data-pick="' + esc(p.id) + '"' + (on ? ' checked' : '') + '>' +
          '<div class="pick-info"><div>' + esc(p.name) + '</div><div class="pick-sub">当前 ' + DJ.fmtScore(p.totalScore) + ' 分</div></div></label>';
      }).join('');
      picker.querySelectorAll('[data-pick]').forEach(function (cb) {
        cb.addEventListener('change', function () {
          const id = cb.dataset.pick;
          if (cb.checked) state.selected.add(id);
          else { state.selected.delete(id); if (state.generalId === id) state.generalId = null; }
          renderSetup();
        });
      });
    }
    const selectAll = $('setup-select-all');
    const total = state.participants.length;
    selectAll.disabled = !total;
    selectAll.checked = total > 0 && state.selected.size === total;
    selectAll.indeterminate = state.selected.size > 0 && state.selected.size < total;
    $('setup-select-all-text').textContent = selectAll.checked ? '取消全选' : '全选';
    const rows = $('setup-rows');
    const list = state.participants.filter(function (p) { return state.selected.has(p.id); });
    if (!list.length) {
      rows.innerHTML = '<div class="empty-text">请先勾选至少 2 位参与者。</div>';
    } else {
      rows.innerHTML = list.map(function (p) {
        const st = state.stakes[p.id] == null ? '' : state.stakes[p.id];
        const need = Math.max(0, Math.round(Number(st) || 0) - p.totalScore);
        const allow = need > 0;
        if (!allow) delete state.topUps[p.id];
        const tu = allow && state.topUps[p.id] != null ? state.topUps[p.id] : '';
        const isGen = state.generalId === p.id;
        return '<div class="setup-row' + (isGen ? ' is-general' : '') + '">' +
          '<div class="setup-row-head"><span>' + esc(p.name) + (isGen ? ' <span class="general-tag">将军</span>' : '') + '</span><span class="muted">现有 ' + DJ.fmtScore(p.totalScore) + ' 分</span></div>' +
          '<div class="setup-inputs">' +
          '<label>本局出分<input type="number" min="1" step="1" data-stake="' + esc(p.id) + '" value="' + esc(st) + '" placeholder="出分"></label>' +
          '<label>上分<input type="number" min="0" step="1" data-topup="' + esc(p.id) + '" value="' + esc(tu) + '"' +
          (allow ? '' : ' disabled') + ' placeholder="' + (allow ? '至少 ' + need : '无需上分') + '"></label>' +
          '</div></div>';
      }).join('');
      rows.querySelectorAll('[data-stake]').forEach(function (inp) {
        inp.addEventListener('input', function () {
          const id = inp.dataset.stake;
          state.stakes[id] = inp.value;
          const p = state.participants.find(function (x) { return x.id === id; });
          const tu = inp.closest('.setup-inputs').querySelector('[data-topup]');
          if (p && tu) {
            const need = Math.max(0, Math.round(Number(inp.value) || 0) - p.totalScore);
            if (need > 0) {
              tu.disabled = false;
              tu.placeholder = '至少 ' + need;
            } else {
              tu.disabled = true;
              tu.value = '';
              tu.placeholder = '无需上分';
              delete state.topUps[id];
            }
          }
          renderBalance();
        });
      });
      rows.querySelectorAll('[data-topup]').forEach(function (inp) {
        inp.addEventListener('input', function () { state.topUps[inp.dataset.topup] = inp.value; renderBalance(); });
      });
    }
    const gp = $('setup-general');
    if (!list.length) gp.innerHTML = '<div class="empty-text">先选人，再指定将军。</div>';
    else {
      gp.innerHTML = list.map(function (p) {
        const on = state.generalId === p.id;
        return '<button type="button" class="general-chip' + (on ? ' selected' : '') + '" data-general="' + esc(p.id) + '">' + esc(p.name) + '</button>';
      }).join('');
      gp.querySelectorAll('[data-general]').forEach(function (b) {
        b.addEventListener('click', function () { state.generalId = b.dataset.general; renderSetup(); });
      });
    }
    renderBalance();
  }
  function renderBalance() {
    const gs = generalStake(), os = othersStake();
    const box = $('setup-balance');
    const btn = $('btn-start-game');
    if (state.draft) {
      box.className = 'balance-box bad';
      box.textContent = '已有未结算本局，请先到「结算」完成判定或放弃本局。';
      btn.disabled = true; return;
    }
    if (!state.generalId || state.selected.size < 2) {
      box.className = 'balance-box';
      box.textContent = '请勾选至少 2 人并指定 1 名将军。';
      btn.disabled = true; return;
    }
    const diff = gs - os;
    if (diff === 0 && gs > 0) {
      box.className = 'balance-box ok';
      box.textContent = '对等校验通过：将军 ' + gs + ' 分 = 其余参与者之和 ' + os + ' 分';
    } else {
      box.className = 'balance-box bad';
      box.textContent = '对等校验未通过：将军 ' + gs + ' 分，其余之和 ' + os + ' 分，' +
        (diff > 0 ? '将军多 ' + diff : '将军少 ' + Math.abs(diff)) + ' 分（须完全相等才能开局）';
    }
    btn.disabled = !(diff === 0 && gs > 0);
  }
  async function quickAddParticipant(nameInput) {
    try {
      const p = await DJDB.addParticipant(nameInput.value, 0);
      nameInput.value = '';
      state.selected.add(p.id);
      await refresh();
      toast('已加入名单库：' + p.name);
    } catch (e) { toast(e.message); }
  }
  $('btn-setup-add').addEventListener('click', function () {
    quickAddParticipant($('setup-new-name'));
  });
  $('setup-select-all').addEventListener('change', function (e) {
    if (e.target.checked) state.participants.forEach(function (p) { state.selected.add(p.id); });
    else { state.selected.clear(); state.generalId = null; }
    renderSetup();
  });
  $('btn-start-game').addEventListener('click', async function () {
    if (!state.generalId) return;
    const entries = [];
    for (const id of state.selected) {
      const p = state.participants.find(function (x) { return x.id === id; });
      const stake = Math.round(Number(state.stakes[id]));
      const topUp = Math.round(Number(state.topUps[id]) || 0);
      if (!Number.isFinite(stake) || stake < 1) return toast('请填写每人 ≥ 1 的本局出分');
      if (!Number.isInteger(topUp) || topUp < 0) return toast('上分须为非负整数');
      if (stake > p.totalScore + topUp) return toast(p.name + ' 出分超过可用分数，请上分或降低出分');
      entries.push({ id: id, stake: stake, topUp: topUp });
    }
    const gs = generalStake(), os = othersStake();
    if (gs !== os || gs <= 0) return toast('对等校验未通过');
    const nextNo = state.games.length ? state.games[0].gameNo + 1 : 1;
    try {
      await DJDB.startGame(entries, state.generalId, nextNo);
      state.selected.clear(); state.stakes = {}; state.topUps = {}; state.generalId = null;
      await refresh();
      switchTab('settle');
      toast('第 ' + nextNo + ' 局已开局，请判定将军输赢');
    } catch (e) { toast(e.message); }
  });

  /* ---------- 结算判定 ---------- */
  function renderSettle() {
    const empty = $('settle-empty'), body = $('settle-body');
    if (!state.draft) { empty.classList.remove('hidden'); body.classList.add('hidden'); return; }
    empty.classList.add('hidden'); body.classList.remove('hidden');
    const d = state.draft;
    const g = d.participants.find(function (p) { return p.id === d.generalId; });
    $('settle-general').textContent = g ? g.name : '—';
    const others = d.participants.filter(function (p) { return p.id !== d.generalId; });
    const sum = others.reduce(function (a, x) { return a + x.stake; }, 0);
    $('settle-detail').innerHTML =
      '<div>将军出分：<b>' + (g ? g.stake : 0) + '</b> 分　｜　其余之和：<b>' + sum + '</b> 分</div>' +
      d.participants.map(function (p) {
        return '<div class="game-line' + (p.id === d.generalId ? ' is-general' : '') + '"><span>' + esc(p.name) + (p.id === d.generalId ? '（将军）' : '') + '</span>' +
          '<span>出分 ' + p.stake + ' 分' + (p.topUp ? ' · 上分 +' + p.topUp : '') + '</span></div>';
      }).join('');
  }
  function doSettle(result) {
    confirmBox(
      result === 'win' ? '确认「将军赢」？' : '确认「将军输」？',
      result === 'win'
        ? '提交后将军获得其余人全部出分，其余人各扣本局出分，分数立即更新且不可撤销。'
        : '提交后将军亏掉全部出分，其余人按出分比例分回（净得失为 0），分数立即更新且不可撤销。',
      async function () {
        try {
          await DJDB.settleGame(result);
          await refresh();
          switchTab('home');
          toast('结算完成，已自动更新总分');
        } catch (e) { toast(e.message); }
      }, '确认结算'
    );
  }
  $('btn-general-win').addEventListener('click', function () { doSettle('win'); });
  $('btn-general-lose').addEventListener('click', function () { doSettle('lose'); });
  $('btn-discard-game').addEventListener('click', function () {
    confirmBox('放弃本局？', '将撤销本局全部分数，不产生任何对局记录，且不可恢复。', async function () {
      try { await DJDB.discardGame(); await refresh(); toast('已放弃本局'); }
      catch (e) { toast(e.message); }
    }, '放弃本局');
  });
  $('btn-settle-goto-setup').addEventListener('click', function () { switchTab('setup'); });

  /* ---------- 汇总报表与导出 ---------- */
  /* 累计上分 = 初始分 + 所有上分（含进行中草稿已落账的上分）
     由 totalScore = 初始分 + 所有上分 + 已结算各局净得失 反推得出，兼容已有数据 */
  function upScoreOf(person) {
    let delta = 0;
    state.games.forEach(function (g) {
      const r = g.participants.find(function (x) { return x.id === person.id; });
      if (r) delta += r.delta;
    });
    return person.totalScore - delta;
  }
  function summaryRows() {
    return state.participants.slice().sort(function (a, b) {
      return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN');
    }).map(function (p) {
      let count = 0, stake = 0, topUp = 0, delta = 0;
      state.games.forEach(function (g) {
        const r = g.participants.find(function (x) { return x.id === p.id; });
        if (r) { count++; stake += r.stake; topUp += r.topUp; delta += r.delta; }
      });
      return { id: p.id, name: p.name, count: count, stake: stake, topUp: topUp, delta: delta, up: upScoreOf(p), final: p.totalScore };
    });
  }
  function personDetailOf(person) {
    let count = 0, stake = 0, topUp = 0, delta = 0;
    const items = [];
    state.games.forEach(function (g) {
      const r = g.participants.find(function (x) { return x.id === person.id; });
      if (!r) return;
      count++; stake += r.stake; topUp += r.topUp; delta += r.delta;
      items.push({
        no: g.gameNo, time: DJ.fmtDate(g.createdAt), generalName: g.generalName,
        isGeneral: !!r.isGeneral, result: g.result === 'win' ? '将军赢' : '将军输',
        stake: r.stake, topUp: r.topUp, delta: r.delta, scoreAfter: r.scoreAfter, draft: false
      });
    });
    if (state.draft) {
      const r = state.draft.participants.find(function (x) { return x.id === person.id; });
      if (r) {
        const g = state.draft.participants.find(function (x) { return x.id === state.draft.generalId; });
        items.unshift({
          no: state.draft.gameNo, time: DJ.fmtDate(state.draft.startedAt),
          generalName: g ? g.name : '—', isGeneral: r.id === state.draft.generalId,
          result: '进行中', stake: r.stake, topUp: r.topUp, delta: null, scoreAfter: null, draft: true
        });
      }
    }
    return { items: items, count: count, stake: stake, topUp: topUp, delta: delta, up: upScoreOf(person) };
  }
  function renderPersonDetail() {
    const sel = $('person-select');
    sel.innerHTML = state.participants.length
      ? state.participants.slice().sort(function (a, b) {
          return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN');
        }).map(function (p) {
          return '<option value="' + esc(p.id) + '">' + esc(p.name) + '（当前 ' + p.totalScore + ' 分）</option>';
        }).join('')
      : '<option value="">暂无参与者</option>';
    sel.value = state.personId;
    if (!state.personId) {
      $('person-stats').innerHTML = '';
      $('person-list').innerHTML = '<div class="empty-text">请先在「名单」或「开局」添加参与者。</div>';
      return;
    }
    const person = state.participants.find(function (p) { return p.id === state.personId; });
    if (!person) return;
    const data = personDetailOf(person);
    const items = data.items, count = data.count, stake = data.stake, topUp = data.topUp, delta = data.delta;
    $('person-stats').innerHTML =
      '<div class="person-stat">参与局数<b>' + count + '</b></div>' +
      '<div class="person-stat">累计出分<b>' + stake + '</b></div>' +
      '<div class="person-stat">累计上分<b>' + data.up + '</b></div>' +
      '<div class="person-stat">累计净得失<b>' + DJ.fmtScore(delta, true) + '</b></div>';
    if (!items.length) {
      $('person-list').innerHTML = '<div class="empty-text">' + esc(person.name) + ' 尚未参与任何对局。</div>';
      return;
    }
    $('person-list').innerHTML = items.map(function (it) {
      const title = '第 ' + it.no + ' 局' + (it.draft ? ' <span class="tag">进行中</span>' : '') +
        (it.isGeneral ? ' · 本人是将军' : ' · 将军 ' + esc(it.generalName));
      const right = it.draft ? '待结算' : (it.result +
        ' <b class="' + (it.delta >= 0 ? 'delta-pos' : 'delta-neg') + '">' + DJ.fmtScore(it.delta, true) + '</b> → ' + it.scoreAfter);
      return '<div class="person-item' + (it.draft ? ' is-draft' : '') + (it.isGeneral ? ' is-general' : '') + '">' +
        '<div class="person-item-head"><span>' + title + '</span><span>' + right + '</span></div>' +
        '<div class="person-item-body"><span>出分 <b>' + it.stake + '</b> 分' +
        (it.topUp ? ' · 上分 <b>+' + it.topUp + '</b> 分' : ' · 上分 0 分') +
        '</span><span>' + it.time + '</span></div></div>';
    }).join('');
  }
  $('person-select').addEventListener('change', function () {
    state.personId = this.value;
    renderPersonDetail();
  });
  $('report-summary').addEventListener('click', function (e) {
    const td = e.target.closest('[data-person]');
    if (!td) return;
    state.personId = td.dataset.person;
    renderPersonDetail();
    $('person-select').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
  $('btn-export-person').addEventListener('click', function () {
    const person = state.participants.find(function (p) { return p.id === state.personId; });
    if (!person) return toast('请先选择一位参与者');
    const data = personDetailOf(person);
    const rows = [['姓名', '局号', '状态', '时间', '将军', '本人是否将军', '本局结果', '出分额', '上分', '本局得失分', '结算后总分']];
    data.items.forEach(function (it) {
      rows.push([person.name, '第 ' + it.no + ' 局', it.draft ? '进行中' : '已结算', it.time,
        it.generalName, it.isGeneral ? '是' : '否', it.result, it.stake, it.topUp,
        it.draft ? '' : DJ.fmtScore(it.delta, true), it.draft ? '' : it.scoreAfter]);
    });
    rows.push(['合计', '', '', '', '', '', '共 ' + data.count + ' 局',
      data.stake, data.topUp, DJ.fmtScore(data.delta, true), person.totalScore]);
    const safeName = person.name.replace(/[\\/:*?"<>|]/g, '_');
    DJ.downloadCSV('点将出征-' + safeName + '-个人明细.csv', rows);
    toast('已导出 ' + person.name + ' 的明细');
  });
  function renderReport() {
    $('report-round-meta').textContent = '第 ' + (state.round ? state.round.roundNo : 1) + ' 轮 · 共 ' + state.games.length + ' 局';
    const sum = summaryRows();
    if (!sum.length) $('report-summary').innerHTML = '<div class="empty-text">名单为空。</div>';
    else {
      $('report-summary').innerHTML = '<table><thead><tr><th>姓名</th><th>参与局数</th><th>累计出分</th><th>累计上分</th><th>累计净得失</th><th>最终分值</th></tr></thead><tbody>' +
        sum.map(function (r) {
          const dcls = r.delta > 0 ? 'delta-pos' : (r.delta < 0 ? 'delta-neg' : '');
          return '<tr><td data-person="' + esc(r.id) + '" style="cursor:pointer" title="点击查看个人明细">' + esc(r.name) + '</td><td>' + r.count + '</td><td>' + r.stake + '</td><td>' + r.up + '</td><td class="' + dcls + '">' + DJ.fmtScore(r.delta, true) + '</td><td><b>' + r.final + '</b></td></tr>';
        }).join('') + '</tbody></table>';
    }
    renderPersonDetail();
    const box = $('report-games');
    if (!state.games.length) box.innerHTML = '<div class="empty-text">暂无对局明细。</div>';
    else {
      box.innerHTML = state.games.map(function (g) {
        return '<div class="game-card"><h3><span>第 ' + g.gameNo + ' 局 · 将军 ' + esc(g.generalName) + '</span>' +
          '<span>' + (g.result === 'win' ? '将军赢' : '将军输') + '</span></h3>' +
          '<div class="muted" style="margin-bottom:6px">' + DJ.fmtDate(g.createdAt) + '</div>' +
          g.participants.map(function (p) {
            return '<div class="game-line' + (p.isGeneral ? ' is-general' : '') + '"><span>' + esc(p.name) + (p.isGeneral ? '（将军）' : '') +
              '　出分 ' + p.stake + (p.topUp ? ' +上分 ' + p.topUp : '') + '</span>' +
              '<span><b class="' + (p.delta >= 0 ? 'delta-pos' : 'delta-neg') + '">' + DJ.fmtScore(p.delta, true) + '</b> → ' + p.scoreAfter + '</span></div>';
          }).join('') + '</div>';
      }).join('');
    }
  }
  $('btn-export-summary').addEventListener('click', function () {
    const rows = [['姓名', '参与局数', '累计出分', '累计上分', '累计净得失', '最终累计分值']];
    summaryRows().forEach(function (r) { rows.push([r.name, r.count, r.stake, r.up, DJ.fmtScore(r.delta, true), r.final]); });
    DJ.downloadCSV('点将出征-汇总表.csv', rows);
    toast('汇总表已导出');
  });
  $('btn-export-detail').addEventListener('click', function () {
    const rows = [['局号', '结算时间', '将军', '本局结果', '参与者', '是否将军', '出分额', '上分', '个人阵营', '本局得失分', '结算后总分']];
    state.games.slice().reverse().forEach(function (g) {
      g.participants.forEach(function (p) {
        const side = p.isGeneral ? (g.result === 'win' ? '胜' : '负') : (g.result === 'win' ? '负' : '胜');
        rows.push([g.gameNo, DJ.fmtDate(g.createdAt), g.generalName, g.result === 'win' ? '将军赢' : '将军输',
          p.name, p.isGeneral ? '是' : '否', p.stake, p.topUp, side, DJ.fmtScore(p.delta, true), p.scoreAfter]);
      });
    });
    DJ.downloadCSV('点将出征-逐局明细.csv', rows);
    toast('逐局明细已导出');
  });
  $('btn-clear-round').addEventListener('click', function () {
    confirmBox('清空本轮历史？', '将删除本轮全部对局记录与分数变化，参与者名单库保留但累计分归零，局号从第 1 局重新开始。此操作不可撤销，建议先导出 CSV。', async function () {
      try { await DJDB.clearRound(); await refresh(); toast('本轮已清空，可开始新一轮'); }
      catch (e) { toast(e.message); }
    }, '确认清空');
  });

  /* ---------- 参与者名单管理 ---------- */
  function renderRoster() {
    $('roster-count').textContent = '共 ' + state.participants.length + ' 人';
    const box = $('roster-list');
    if (!state.participants.length) box.innerHTML = '<div class="empty-text">名单为空。</div>';
    else {
      box.innerHTML = state.participants.map(function (p) {
        return '<div class="score-item"><div class="score-name">' + esc(p.name) + '</div>' +
          '<div style="display:flex;align-items:center;gap:10px"><span class="score-value">' + DJ.fmtScore(p.totalScore) + '</span>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-del="' + esc(p.id) + '">删除</button></div></div>';
      }).join('');
      box.querySelectorAll('[data-del]').forEach(function (b) {
        b.addEventListener('click', function () {
          const p = state.participants.find(function (x) { return x.id === b.dataset.del; });
          if (!p) return;
          confirmBox('删除参与者？', '将把「' + p.name + '」从名单库移除；历史对局明细中仍保留其姓名快照。', async function () {
            try { await DJDB.deleteParticipant(p.id); await refresh(); toast('已删除 ' + p.name); }
            catch (e) { toast(e.message); }
          }, '删除');
        });
      });
    }
  }
  $('btn-roster-add').addEventListener('click', function () {
    quickAddParticipant($('roster-new-name'));
  });
  $('btn-clear-roster').addEventListener('click', function () {
    confirmBox('一键清空名单？', '将删除名单库中的全部参与者及其累计分；已有对局明细中的姓名快照保留。此操作不可撤销。', async function () {
      try { await DJDB.clearParticipants(); state.selected.clear(); state.generalId = null; await refresh(); toast('名单已清空'); }
      catch (e) { toast(e.message); }
    }, '清空名单');
  });

  /* ---------- 首页快捷入口 ---------- */
  $('btn-go-setup').addEventListener('click', function () { switchTab('setup'); });
  $('btn-go-settle').addEventListener('click', function () { switchTab('settle'); });
  $('btn-go-report').addEventListener('click', function () { switchTab('report'); });
  $('btn-go-evenodd').addEventListener('click', function () { switchTab('evenodd'); });

  /* ---------- 启动 ---------- */
  async function enterApp(notice) {
    state.notice = notice || '';
    $('view-activate').classList.add('hidden');
    $('app-shell').classList.remove('hidden');
    try {
      await refresh();
      if (window.DJEvenOdd) await window.DJEvenOdd.init();
    }
    catch (e) {
      state.notice = '业务数据读取失败：' + e.message + '。请检查浏览器是否允许本地存储，或换用常规浏览器窗口打开。';
      renderHeader();
    }
  }
  async function boot() {
    try {
      const res = await DJAuth.checkOnLoad();
      if (!res.ok) { showActivate(res.reason, ''); return; }
      state.remind = res.remind || '';
      await enterApp(res.notice);
    } catch (e) {
      showActivate('启动检查失败：' + e.message, '');
    }
  }
  boot();
})();

/* 单双计分器：独立本地数据空间与完整计分、结算、报表 */
(function (global) {
  'use strict';

  const $ = function (id) { return document.getElementById(id); };
  const SIDE_NAME = { odd: '单队', even: '双队' };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------- 独立本地存储层：IndexedDB 优先，受限时降级 localStorage 快照 ---------- */
  const DB_NAME = 'djzc_evenodd_v1';
  const DB_VERSION = 1;
  const LS_KEY = 'djzc_evenodd_ls_v1';
  const BET_STATE_KEY = 'djzc_evenodd_bet_state_v1';
  const STORES = ['participants', 'games', 'draft', 'rounds'];
  let db = null;

  function openIDB() {
    return new Promise(function (resolve, reject) {
      if (!global.indexedDB) return reject(new Error('IndexedDB 不可用'));
      let req;
      try { req = global.indexedDB.open(DB_NAME, DB_VERSION); }
      catch (e) { return reject(e); }
      req.onupgradeneeded = function () {
        const d = req.result;
        if (!d.objectStoreNames.contains('participants')) d.createObjectStore('participants', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('games')) d.createObjectStore('games', { keyPath: 'gameId' });
        if (!d.objectStoreNames.contains('draft')) d.createObjectStore('draft', { keyPath: 'key' });
        if (!d.objectStoreNames.contains('rounds')) d.createObjectStore('rounds', { keyPath: 'roundId' });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('IndexedDB 打开失败')); };
      req.onblocked = function () { reject(new Error('IndexedDB 被其他标签页阻塞')); };
    });
  }

  function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
  function keyOf(name, value) {
    if (!value || typeof value !== 'object') return null;
    const keyName = name === 'participants' ? 'id' : name === 'games' ? 'gameId' : name === 'rounds' ? 'roundId' : 'key';
    return value[keyName] == null ? null : String(value[keyName]);
  }

  function createLSAdapter() {
    function loadSnap() {
      let snap = {};
      try {
        const raw = global.localStorage.getItem(LS_KEY);
        if (raw) snap = JSON.parse(raw) || {};
      } catch (e) { snap = {}; }
      STORES.forEach(function (s) { if (!snap[s] || typeof snap[s] !== 'object') snap[s] = {}; });
      return snap;
    }
    let snap = loadSnap();
    function transaction(names, mode) {
      const before = JSON.stringify(snap);
      const pending = [];
      let finished = false, aborted = false;
      const tx = {
        abort: function () {
          if (finished) return;
          aborted = true; pending.length = 0;
          snap = JSON.parse(before);
        },
        objectStore: function (name) {
          if (STORES.indexOf(name) < 0) throw new Error('未知存储：' + name);
          const store = snap[name];
          function schedule(fn) {
            const req = { result: undefined, error: null, onsuccess: null, onerror: null };
            pending.push({ req: req, fn: fn });
            setTimeout(flush, 0);
            return req;
          }
          return {
            get: function (k) { return schedule(function () { return clone(store[String(k)]); }); },
            getAll: function () { return schedule(function () { return Object.keys(store).map(function (k) { return clone(store[k]); }); }); },
            put: function (v) {
              return schedule(function () {
                const k = keyOf(name, v);
                if (k == null) throw new Error('记录缺少主键');
                store[k] = clone(v);
              });
            },
            delete: function (k) { return schedule(function () { delete store[String(k)]; }); },
            clear: function () { return schedule(function () { Object.keys(store).forEach(function (k) { delete store[k]; }); }); }
          };
        }
      };
      function flush() {
        if (finished || aborted) return;
        let guard = 0;
        while (pending.length && !aborted && guard++ < 500) {
          const item = pending.shift();
          try {
            item.req.result = item.fn();
            if (item.req.onsuccess) item.req.onsuccess();
          } catch (e) {
            item.req.error = e;
            if (item.req.onerror) item.req.onerror();
            else {
              aborted = true; snap = JSON.parse(before); finished = true;
              setTimeout(function () { if (tx.onerror) tx.onerror(); }, 0);
              return;
            }
          }
        }
        if (aborted || pending.length) return;
        finished = true;
        try {
          if (mode === 'readwrite') global.localStorage.setItem(LS_KEY, JSON.stringify(snap));
          setTimeout(function () { if (tx.oncomplete) tx.oncomplete(); }, 0);
        } catch (e) {
          snap = JSON.parse(before);
          setTimeout(function () { if (tx.onerror) tx.onerror(); }, 0);
        }
      }
      return tx;
    }
    return { transaction: transaction };
  }

  function open() {
    if (db) return Promise.resolve(db);
    return openIDB().then(function (d) { db = d; return db; }).catch(function () {
      db = createLSAdapter(); return db;
    });
  }
  function reqP(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }
  function txDone(tx) {
    return new Promise(function (resolve, reject) {
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error || new Error('事务失败')); };
      tx.onabort = function () { reject(tx.error || new Error('事务中止')); };
    });
  }
  async function getAll(store) {
    const d = await open();
    return reqP(d.transaction(store, 'readonly').objectStore(store).getAll());
  }
  async function getOne(store, key) {
    const d = await open();
    return reqP(d.transaction(store, 'readonly').objectStore(store).get(key));
  }
  async function put(store, value) {
    const d = await open();
    const tx = d.transaction(store, 'readwrite');
    tx.objectStore(store).put(value);
    await txDone(tx);
  }
  async function initRound() {
    const rounds = await getAll('rounds');
    if (rounds.length) return rounds[0];
    const rec = { roundId: DJ.uuid(), roundNo: 1, startedAt: Date.now(), closedAt: null };
    await put('rounds', rec);
    return rec;
  }
  async function addParticipant(name) {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('姓名不能为空');
    const list = await getAll('participants');
    if (list.some(function (p) { return p.name === clean; })) throw new Error('该姓名已存在');
    const now = Date.now();
    const rec = { id: DJ.uuid(), name: clean, totalScore: 0, createdAt: now, updatedAt: now };
    await put('participants', rec);
    return rec;
  }
  async function deleteParticipant(id) {
    if (await getOne('draft', 'current')) throw new Error('存在未结算的本局，请先「放弃本局」');
    const d = await open();
    const tx = d.transaction('participants', 'readwrite');
    tx.objectStore('participants').delete(id);
    await txDone(tx);
  }
  async function renameParticipant(id, newName) {
    const clean = String(newName || '').trim();
    if (!clean) throw new Error('姓名不能为空');
    const list = await getAll('participants');
    const rec = list.find(function (p) { return p.id === id; });
    if (!rec) throw new Error('参与者不存在');
    if (rec.name === clean) return rec;
    if (list.some(function (p) { return p.id !== id && p.name === clean; })) throw new Error('该姓名已存在');
    rec.name = clean;
    rec.updatedAt = Date.now();
    await put('participants', rec);
    // 若存在未结算本局，同步草稿中的姓名快照，避免结算页仍显示旧名
    const draft = await getOne('draft', 'current');
    if (draft && Array.isArray(draft.participants)) {
      let changed = false;
      draft.participants.forEach(function (x) { if (x.id === id) { x.name = clean; changed = true; } });
      if (changed) await put('draft', draft);
    }
    return rec;
  }
  async function clearParticipants() {
    if (await getOne('draft', 'current')) throw new Error('存在未结算的本局，请先「放弃本局」');
    const d = await open();
    const tx = d.transaction('participants', 'readwrite');
    tx.objectStore('participants').clear();
    await txDone(tx);
  }

  /* 开局：校验两侧对等，上分原子落账，写入草稿 */
  async function startGame(entries, gameNo) {
    const d = await open();
    const tx = d.transaction(['participants', 'draft'], 'readwrite');
    const pStore = tx.objectStore('participants');
    const dStore = tx.objectStore('draft');
    return new Promise(function (resolve, reject) {
      let draftRec = null;
      function fail(msg) { try { tx.abort(); } catch (err) {} reject(new Error(msg)); }
      const all = pStore.getAll();
      all.onsuccess = function () {
        const map = {};
        all.result.forEach(function (p) { map[p.id] = p; });
        let odd = 0, even = 0;
        const seen = {};
        for (const e of entries) {
          const p = map[e.id];
          if (!p) return fail('参与者不存在');
          if (e.side !== 'odd' && e.side !== 'even') return fail('阵营不合法');
          if (seen[e.id]) return fail('参与者重复');
          seen[e.id] = true;
          if (e.topUp < 0 || e.stake < 1) return fail('出分额或上分不合法');
          if (e.stake > p.totalScore + e.topUp) return fail(p.name + ' 的出分超过可用分数，请先上分');
          if (e.side === 'odd') odd += e.stake; else even += e.stake;
        }
        const oddCount = entries.filter(function (e) { return e.side === 'odd'; }).length;
        const evenCount = entries.filter(function (e) { return e.side === 'even'; }).length;
        if (!oddCount || !evenCount) return fail('单队与双队都须至少 1 人');
        if (odd !== even || odd <= 0) return fail('单队总分须与双队总分完全相等才能开始');
        entries.forEach(function (e) {
          const p = map[e.id];
          p.totalScore += e.topUp;
          p.updatedAt = Date.now();
          pStore.put(p);
        });
        draftRec = {
          key: 'current', gameNo: gameNo, startedAt: Date.now(),
          participants: entries.map(function (e) {
            return { id: e.id, name: map[e.id].name, side: e.side, stake: e.stake, topUp: e.topUp };
          })
        };
        dStore.put(draftRec);
      };
      tx.oncomplete = function () { resolve(draftRec); };
      tx.onerror = function () { reject(tx.error || new Error('开局落库失败')); };
      tx.onabort = function () { reject(tx.error || new Error('开局事务中止')); };
    });
  }

  /* 结算：指定单赢/双赢，赢方每人按投入 1:1 获得赔付（+本人投入），输方各扣本人投入 */
  async function settleGame(winnerSide) {
    if (winnerSide !== 'odd' && winnerSide !== 'even') throw new Error('请指定单赢或双赢');
    const d = await open();
    const tx = d.transaction(['participants', 'draft', 'games'], 'readwrite');
    const pStore = tx.objectStore('participants');
    const dStore = tx.objectStore('draft');
    const gStore = tx.objectStore('games');
    return new Promise(function (resolve, reject) {
      let gameResult = null;
      function fail(msg) { try { tx.abort(); } catch (err) {} reject(new Error(msg)); }
      const dReq = dStore.get('current');
      dReq.onsuccess = function () {
        const draft = dReq.result;
        if (!draft) return fail('没有待结算的本局');
        const pReq = pStore.getAll();
        pReq.onsuccess = function () {
          const map = {};
          pReq.result.forEach(function (p) { map[p.id] = p; });
          let odd = 0, even = 0;
          draft.participants.forEach(function (x) { if (x.side === 'odd') odd += x.stake; else even += x.stake; });
          if (odd !== even || odd <= 0) return fail('单队与双队总分不相等，无法结算');
          const loserSide = winnerSide === 'odd' ? 'even' : 'odd';
          const records = draft.participants.map(function (e) {
            const p = map[e.id];
            if (!p) return null;
            const win = e.side === winnerSide;
            const delta = win ? e.stake : -e.stake;
            p.totalScore += delta;
            p.updatedAt = Date.now();
            pStore.put(p);
            return {
              id: e.id, name: e.name, side: e.side, stake: e.stake, topUp: e.topUp,
              delta: delta, scoreAfter: p.totalScore
            };
          });
          if (records.some(function (x) { return !x; })) return fail('参与者不存在');
          const game = {
            gameId: DJ.uuid(), roundId: (draft.roundId || ''), gameNo: draft.gameNo,
            winnerSide: winnerSide, loserSide: loserSide,
            createdAt: Date.now(), participants: records
          };
          gStore.put(game);
          dStore.delete('current');
          gameResult = game;
        };
      };
      tx.oncomplete = function () { resolve(gameResult); };
      tx.onerror = function () { reject(tx.error || new Error('结算落库失败')); };
      tx.onabort = function () { reject(tx.error || new Error('结算事务中止')); };
    });
  }

  async function discardGame() {
    const d = await open();
    const tx = d.transaction(['participants', 'draft'], 'readwrite');
    const pStore = tx.objectStore('participants');
    const dStore = tx.objectStore('draft');
    return new Promise(function (resolve, reject) {
      const dReq = dStore.get('current');
      dReq.onsuccess = function () {
        const draft = dReq.result;
        if (!draft) return reject(new Error('没有待放弃的本局'));
        const pReq = pStore.getAll();
        pReq.onsuccess = function () {
          const map = {};
          pReq.result.forEach(function (p) { map[p.id] = p; });
          draft.participants.forEach(function (e) {
            const p = map[e.id];
            if (p) {
              p.totalScore -= e.topUp;
              p.updatedAt = Date.now();
              pStore.put(p);
            }
          });
          dStore.delete('current');
        };
      };
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error || new Error('放弃本局失败')); };
      tx.onabort = function () { reject(tx.error || new Error('放弃事务中止')); };
    });
  }

  async function clearRound() {
    if (await getOne('draft', 'current')) throw new Error('存在未结算的本局，请先「放弃本局」');
    const d = await open();
    const tx = d.transaction(['participants', 'games', 'rounds', 'draft'], 'readwrite');
    const pStore = tx.objectStore('participants');
    const pReq = pStore.getAll();
    pReq.onsuccess = function () {
      pReq.result.forEach(function (p) {
        p.totalScore = 0;
        p.updatedAt = Date.now();
        pStore.put(p);
      });
    };
    tx.objectStore('games').clear();
    tx.objectStore('rounds').clear();
    tx.objectStore('draft').clear();
    await txDone(tx);
    const rec = { roundId: DJ.uuid(), roundNo: 1, startedAt: Date.now(), closedAt: null };
    await put('rounds', rec);
    return rec;
  }

  /* ---------- 数据迁移：整库导出为 JSON 文件 / 从 JSON 文件导入覆盖 ---------- */
  const EXPORT_APP = 'djzc-evenodd';

  function downloadText(filename, text, mime) {
    const blob = new Blob([text], { type: mime || 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 1000);
  }

  async function buildExportData() {
    const participants = await getAll('participants');
    const games = await getAll('games');
    const drafts = await getAll('draft');
    const rounds = await getAll('rounds');
    let betState = null;
    try {
      const raw = global.localStorage.getItem(BET_STATE_KEY);
      if (raw) {
        const bs = JSON.parse(raw);
        if (bs && typeof bs === 'object') {
          betState = { selected: bs.selected || [], sides: bs.sides || {}, stakes: bs.stakes || {}, topUps: bs.topUps || {} };
        }
      }
    } catch (e) { betState = null; }
    return {
      app: EXPORT_APP,
      schema: 1,
      exportedAt: new Date().toISOString(),
      participants: participants,
      games: games,
      drafts: drafts,
      rounds: rounds,
      betState: betState
    };
  }

  function normalizeImport(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { error: '文件内容不是有效的数据' };
    if (obj.app !== EXPORT_APP) return { error: '不是单双计分器导出的数据文件' };
    if (!Array.isArray(obj.participants) || !Array.isArray(obj.games)) return { error: '文件缺少名单或对局数据' };

    const participants = [], seenP = {};
    obj.participants.forEach(function (x) {
      if (!x || typeof x !== 'object') return;
      const id = String(x.id == null ? '' : x.id).trim();
      const name = String(x.name == null ? '' : x.name).trim();
      if (!id || !name || seenP[id]) return;
      seenP[id] = true;
      const created = Number(x.createdAt) || 0;
      participants.push({
        id: id, name: name, totalScore: Math.round(Number(x.totalScore) || 0),
        createdAt: created, updatedAt: Number(x.updatedAt) || created
      });
    });

    const games = [], seenG = {};
    obj.games.forEach(function (g) {
      if (!g || typeof g !== 'object') return;
      const gid = String(g.gameId == null ? '' : g.gameId).trim();
      if (!gid || seenG[gid] || !Array.isArray(g.participants)) return;
      seenG[gid] = true;
      const rec = Object.assign({}, g, {
        gameId: gid,
        roundId: String(g.roundId == null ? '' : g.roundId),
        gameNo: Math.round(Number(g.gameNo) || 0),
        winnerSide: g.winnerSide === 'even' ? 'even' : 'odd',
        createdAt: Number(g.createdAt) || 0,
        participants: g.participants.filter(function (p) { return p && typeof p === 'object'; }).map(function (p) {
          return {
            id: String(p.id == null ? '' : p.id),
            name: String(p.name == null ? '' : p.name),
            side: p.side === 'even' ? 'even' : 'odd',
            stake: Math.round(Number(p.stake) || 0),
            topUp: Math.round(Number(p.topUp) || 0),
            delta: Math.round(Number(p.delta) || 0),
            scoreAfter: Math.round(Number(p.scoreAfter) || 0)
          };
        })
      });
      rec.loserSide = rec.winnerSide === 'odd' ? 'even' : 'odd';
      games.push(rec);
    });

    const rounds = [], seenR = {};
    (Array.isArray(obj.rounds) ? obj.rounds : []).forEach(function (r) {
      if (!r || typeof r !== 'object') return;
      const rid = String(r.roundId == null ? '' : r.roundId).trim();
      if (!rid || seenR[rid]) return;
      seenR[rid] = true;
      rounds.push({
        roundId: rid,
        roundNo: Math.round(Number(r.roundNo) || 1),
        startedAt: Number(r.startedAt) || 0,
        closedAt: r.closedAt || null
      });
    });

    let draft = null;
    const rawDraft = Array.isArray(obj.drafts)
      ? obj.drafts.find(function (x) { return x && x.key === 'current'; })
      : (obj.draft && typeof obj.draft === 'object' ? obj.draft : null);
    if (rawDraft && Array.isArray(rawDraft.participants)) {
      const dps = rawDraft.participants.filter(function (p) { return p && typeof p === 'object'; }).map(function (p) {
        return {
          id: String(p.id == null ? '' : p.id),
          name: String(p.name == null ? '' : p.name),
          side: p.side === 'even' ? 'even' : 'odd',
          stake: Math.round(Number(p.stake) || 0),
          topUp: Math.round(Number(p.topUp) || 0)
        };
      });
      if (dps.length) {
        draft = {
          key: 'current',
          gameNo: Math.round(Number(rawDraft.gameNo) || 0),
          startedAt: Number(rawDraft.startedAt) || 0,
          participants: dps
        };
        if (rawDraft.roundId != null) draft.roundId = String(rawDraft.roundId);
      }
    }

    let betState = null;
    if (obj.betState && typeof obj.betState === 'object' && !Array.isArray(obj.betState)) {
      const bs = obj.betState;
      betState = {
        selected: Array.isArray(bs.selected) ? bs.selected.filter(function (id) { return typeof id === 'string' && id; }) : [],
        sides: (bs.sides && typeof bs.sides === 'object' && !Array.isArray(bs.sides)) ? bs.sides : {},
        stakes: (bs.stakes && typeof bs.stakes === 'object' && !Array.isArray(bs.stakes)) ? bs.stakes : {},
        topUps: (bs.topUps && typeof bs.topUps === 'object' && !Array.isArray(bs.topUps)) ? bs.topUps : {}
      };
    }

    return { data: { participants: participants, games: games, rounds: rounds, draft: draft, betState: betState } };
  }

  async function importDataFile(clean) {
    const d = await open();
    const tx = d.transaction(['participants', 'games', 'draft', 'rounds'], 'readwrite');
    const pStore = tx.objectStore('participants');
    const gStore = tx.objectStore('games');
    const dStore = tx.objectStore('draft');
    const rStore = tx.objectStore('rounds');
    pStore.clear(); gStore.clear(); dStore.clear(); rStore.clear();
    clean.participants.forEach(function (p) { pStore.put(p); });
    clean.games.forEach(function (g) { gStore.put(g); });
    clean.rounds.forEach(function (r) { rStore.put(r); });
    if (clean.draft) dStore.put(clean.draft);
    await txDone(tx);

    state.selected.clear();
    state.sides = {};
    state.stakes = {};
    state.topUps = {};
    state.personId = '';
    state.rosterEditId = '';
    try {
      global.localStorage.removeItem(BET_STATE_KEY);
      if (clean.betState) global.localStorage.setItem(BET_STATE_KEY, JSON.stringify(clean.betState));
    } catch (e) { /* 忽略 */ }
    restoreBetState();
    await refresh();
  }

  function handleImportText(text) {
    let obj;
    try { obj = JSON.parse(text); }
    catch (e) { toast('导入失败：文件不是有效的 JSON'); return; }
    const res = normalizeImport(obj);
    if (res.error) { toast('导入失败：' + res.error); return; }
    const clean = res.data;
    const extra = clean.draft ? '，另有进行中第 ' + clean.draft.gameNo + ' 局' : '';
    confirmBox('导入数据并覆盖本机数据？',
      '文件内共 ' + clean.participants.length + ' 位参与者、' + clean.games.length + ' 局已结算记录' + extra +
      '。导入后将替换本浏览器现有的 ' + state.participants.length + ' 位参与者、' + state.games.length +
      ' 局记录，且不可撤销。',
      function () {
        importDataFile(clean).then(function () {
          toast('数据已导入：' + clean.participants.length + ' 人 · ' + clean.games.length + ' 局');
        }).catch(function (e) { toast('导入失败：' + e.message); });
      }, '确认导入');
  }

  /* ---------- 界面与交互 ---------- */
  const state = {
    ready: false,
    subTab: 'bet',
    participants: [],
    games: [],
    draft: null,
    round: null,
    selected: new Set(),
    sides: {},
    stakes: {},
    topUps: {},
    personId: '',
    rosterEditId: '',
    confirmOk: null
  };

  let toastTimer = null;
  function toast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.add('hidden'); }, 2800);
  }
  function confirmBox(title, text, onOk, okLabel) {
    $('eo-confirm-title').textContent = title;
    $('eo-confirm-text').textContent = text;
    $('eo-confirm-ok').textContent = okLabel || '确认';
    state.confirmOk = onOk;
    $('eo-confirm-modal').classList.remove('hidden');
  }
  function closeConfirm() {
    $('eo-confirm-modal').classList.add('hidden');
    state.confirmOk = null;
  }

  function buildShell() {
    const root = $('view-evenodd');
    root.innerHTML =
      '<div class="eo-topbar">' +
        '<div class="eo-subnav" id="eo-subnav">' +
          '<button type="button" data-eo-tab="bet">投注开局</button>' +
          '<button type="button" data-eo-tab="settle">结算</button>' +
          '<button type="button" data-eo-tab="report">报表</button>' +
          '<button type="button" data-eo-tab="roster">名单</button>' +
        '</div>' +
      '</div>' +
      '<div class="eo-view" id="eo-view-bet">' +
        '<div class="card eo-card-overview">' +
          '<div class="card-head"><h2>本轮概览</h2><span id="eo-overview-meta" class="muted"></span></div>' +
          '<div id="eo-overview" class="eo-overview"></div>' +
          '<div id="eo-draft-banner" class="eo-draft-banner hidden"></div>' +
        '</div>' +
        '<div class="card eo-card-balance">' +
          '<div class="card-head"><h2>阵营对等校验</h2><span class="muted">两侧总分相等方可开局</span></div>' +
          '<div class="eo-side-totals"><div class="eo-side-box odd"><span>单队总分</span><b id="eo-odd-total">0</b></div>' +
          '<div class="eo-side-box even"><span>双队总分</span><b id="eo-even-total">0</b></div></div>' +
          '<div id="eo-balance" class="balance-box"></div>' +
          '<button type="button" id="eo-btn-start" class="btn btn-primary btn-lg btn-block" disabled>开始本局</button>' +
        '</div>' +
        '<div class="card eo-card-add">' +
          '<div class="inline-add">' +
            '<input id="eo-new-name" type="text" placeholder="新增参与者姓名（初始 0 分）" maxlength="20">' +
            '<button type="button" id="eo-btn-add" class="btn btn-secondary">加入并选中</button>' +
          '</div>' +
        '</div>' +
        '<div class="card eo-card-picker">' +
          '<div class="card-head"><h2>选择本局参与者</h2><label class="check-all"><input type="checkbox" id="eo-pick-all"><span id="eo-pick-all-text">全选</span></label></div>' +
          '<div id="eo-picker-list" class="eo-picker-list"></div>' +
        '</div>' +
        '<div class="card eo-card-bet">' +
          '<div class="card-head"><h2>本局投注明细</h2><span id="eo-bet-count" class="muted"></span></div>' +
          '<div id="eo-bet-empty" class="empty-text">请在上方「选择本局参与者」中勾选要投注的人。</div>' +
          '<div id="eo-bet-board" class="eo-bet-board hidden">' +
            '<div class="eo-bet-unassigned" id="eo-bet-unassigned">' +
              '<div class="eo-bet-group-head"><b>待选阵营</b><span id="eo-unassigned-meta" class="muted"></span></div>' +
              '<div id="eo-bet-list-unassigned" class="eo-bet-list"></div>' +
            '</div>' +
            '<div class="eo-bet-cols">' +
              '<div class="eo-bet-col eo-bet-col-odd">' +
                '<div class="eo-bet-group-head"><b>单队</b><span id="eo-odd-meta" class="muted"></span></div>' +
                '<div class="eo-bet-thead" aria-hidden="true">' +
                  '<div class="eo-bet-head-col">' +
                    '<span>参与者姓名</span><span>当前分</span><span>单队</span><span>双队</span><span>投入分值</span><span>上分</span>' +
                  '</div>' +
                '</div>' +
                '<div id="eo-bet-list-odd" class="eo-bet-list"></div>' +
              '</div>' +
              '<div class="eo-bet-col eo-bet-col-even">' +
                '<div class="eo-bet-group-head"><b>双队</b><span id="eo-even-meta" class="muted"></span></div>' +
                '<div class="eo-bet-thead" aria-hidden="true">' +
                  '<div class="eo-bet-head-col">' +
                    '<span>参与者姓名</span><span>当前分</span><span>单队</span><span>双队</span><span>投入分值</span><span>上分</span>' +
                  '</div>' +
                '</div>' +
                '<div id="eo-bet-list-even" class="eo-bet-list"></div>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="eo-view hidden" id="eo-view-settle">' +
        '<div id="eo-settle-empty" class="card empty-card"><p>当前没有待结算的本局。</p><button class="btn btn-primary" id="eo-btn-goto-bet">去投注开局</button></div>' +
        '<div id="eo-settle-body" class="hidden">' +
          '<div class="card eo-card-settle-detail">' +
            '<div class="card-head"><h2>本局投注明细</h2><span id="eo-settle-no" class="muted"></span></div>' +
            '<div id="eo-settle-sides" class="eo-settle-sides"></div>' +
          '</div>' +
          '<div class="card eo-card-settle-result">' +
            '<div class="card-head"><h2>指定胜方</h2><span class="muted">1:1 赔付</span></div>' +
            '<div class="result-buttons">' +
              '<button type="button" id="eo-btn-win-odd" class="btn btn-win btn-lg">单 赢</button>' +
              '<button type="button" id="eo-btn-win-even" class="btn btn-win btn-lg">双 赢</button>' +
            '</div>' +
            '<p class="hint">赢方每人按本人投入 1:1 获得赔付（+本人投入），输方每人扣除本人投入；两侧总分相等，总分守恒。</p>' +
            '<button type="button" id="eo-btn-discard" class="btn btn-danger-ghost btn-block">放弃本局</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="eo-view hidden" id="eo-view-report">' +
        '<div class="card eo-card-summary">' +
          '<div class="card-head"><h2>汇总表</h2><span id="eo-report-meta" class="muted"></span></div>' +
          '<div id="eo-report-summary" class="table-wrap"></div>' +
          '<div class="btn-row">' +
            '<button type="button" id="eo-btn-export-summary" class="btn btn-secondary">导出汇总表 CSV</button>' +
            '<button type="button" id="eo-btn-export-detail" class="btn btn-secondary">导出逐局明细 CSV</button>' +
          '</div>' +
        '</div>' +
        '<div class="card eo-card-person">' +
          '<div class="card-head"><h2>个人明细</h2><span class="muted">逐局投注与得失</span></div>' +
          '<div class="person-filter"><label for="eo-person-select">选择人员</label><select id="eo-person-select"></select></div>' +
          '<div id="eo-person-stats" class="person-stats"></div>' +
          '<div id="eo-person-list" class="person-list"></div>' +
          '<button type="button" id="eo-btn-export-person" class="btn btn-secondary btn-block" style="margin-top:12px">导出该人明细 CSV</button>' +
        '</div>' +
        '<div class="card eo-card-games">' +
          '<div class="card-head"><h2>逐局明细</h2><span class="muted">按局号倒序</span></div>' +
          '<div id="eo-report-games" class="games-list"></div>' +
        '</div>' +
        '<div class="card eo-card-data">' +
          '<div class="card-head"><h2>数据迁移</h2><span class="muted">换设备 / 导出给别人</span></div>' +
          '<p class="hint">「导出数据文件」生成一个 JSON 文件（名单与分数、已结算对局、进行中本局、未开局草稿）；对方在自己的系统里点「导入数据文件」选该文件即可恢复。导入会覆盖当前浏览器里的全部单双数据，不含授权信息。</p>' +
          '<div class="btn-row">' +
            '<button type="button" id="eo-btn-export-data" class="btn btn-secondary">导出数据文件</button>' +
            '<button type="button" id="eo-btn-import-data" class="btn btn-secondary">导入数据文件</button>' +
          '</div>' +
          '<input type="file" id="eo-import-file" accept=".json,application/json" class="hidden">' +
        '</div>' +
        '<div class="card danger-zone">' +
          '<div class="card-head"><h2>结束本轮</h2></div>' +
          '<p class="hint">清空后删除本轮全部单双对局记录与分数变化，单双名单库保留且积分归零，局号从第 1 局重新开始。清空前请先导出 CSV。</p>' +
          '<button type="button" id="eo-btn-clear-round" class="btn btn-danger btn-block">清空本轮历史</button>' +
        '</div>' +
      '</div>' +
      '<div class="eo-view hidden" id="eo-view-roster">' +
        '<div class="card">' +
          '<div class="card-head"><h2>新增参与者</h2><span class="muted">初始分值 0</span></div>' +
          '<div class="inline-add">' +
            '<input id="eo-roster-name" type="text" placeholder="姓名（初始分 0）" maxlength="20">' +
            '<button type="button" id="eo-btn-roster-add" class="btn btn-primary">添加</button>' +
          '</div>' +
        '</div>' +
        '<div class="card">' +
          '<div class="card-head"><h2>单双名单库</h2><span id="eo-roster-count" class="muted"></span></div>' +
          '<div id="eo-roster-list" class="score-list"></div>' +
          '<button type="button" id="eo-btn-clear-roster" class="btn btn-danger-ghost btn-block">一键清空名单</button>' +
        '</div>' +
      '</div>' +
      '<div id="eo-confirm-modal" class="modal hidden" role="dialog" aria-modal="true">' +
        '<div class="modal-mask"></div>' +
        '<div class="modal-box">' +
          '<h3 id="eo-confirm-title">请确认</h3>' +
          '<p id="eo-confirm-text"></p>' +
          '<div class="modal-actions">' +
            '<button type="button" id="eo-confirm-cancel" class="btn btn-secondary">取消</button>' +
            '<button type="button" id="eo-confirm-ok" class="btn btn-danger">确认</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    $('eo-confirm-cancel').addEventListener('click', closeConfirm);
    $('eo-confirm-modal').querySelector('.modal-mask').addEventListener('click', closeConfirm);
    $('eo-confirm-ok').addEventListener('click', function () {
      const cb = state.confirmOk;
      closeConfirm();
      if (cb) cb();
    });
    $('eo-subnav').querySelectorAll('[data-eo-tab]').forEach(function (b) {
      b.addEventListener('click', function () { switchSubTab(b.dataset.eoTab); });
    });
    bindStaticEvents();
  }

  /* 未开局投注草稿：每次改动即写入 localStorage，离开页面 / 刷新 / 切标签回来自动恢复；开始本局成功后清空 */
  function saveBetState() {
    try {
      const hasAny = state.selected.size > 0 || Object.keys(state.sides).length ||
        Object.keys(state.stakes).length || Object.keys(state.topUps).length;
      if (!hasAny) { global.localStorage.removeItem(BET_STATE_KEY); return; }
      global.localStorage.setItem(BET_STATE_KEY, JSON.stringify({
        selected: Array.from(state.selected),
        sides: state.sides,
        stakes: state.stakes,
        topUps: state.topUps
      }));
    } catch (e) { /* 存储不可用时忽略 */ }
  }

  function restoreBetState() {
    state.selected.clear();
    state.sides = {};
    state.stakes = {};
    state.topUps = {};
    try {
      const raw = global.localStorage.getItem(BET_STATE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (!saved || typeof saved !== 'object') return;
      (Array.isArray(saved.selected) ? saved.selected : []).forEach(function (id) {
        if (typeof id === 'string' && id) state.selected.add(id);
      });
      function isVal(v) { return typeof v === 'string' || typeof v === 'number'; }
      if (saved.sides && typeof saved.sides === 'object') {
        Object.keys(saved.sides).forEach(function (id) {
          if (state.selected.has(id) && (saved.sides[id] === 'odd' || saved.sides[id] === 'even')) state.sides[id] = saved.sides[id];
        });
      }
      if (saved.stakes && typeof saved.stakes === 'object') {
        Object.keys(saved.stakes).forEach(function (id) {
          if (state.selected.has(id) && isVal(saved.stakes[id])) state.stakes[id] = String(saved.stakes[id]);
        });
      }
      if (saved.topUps && typeof saved.topUps === 'object') {
        Object.keys(saved.topUps).forEach(function (id) {
          if (state.selected.has(id) && isVal(saved.topUps[id])) state.topUps[id] = String(saved.topUps[id]);
        });
      }
    } catch (e) { /* 草稿损坏则忽略，按空状态继续 */ }
  }

  function resetBetSelection() {
    state.selected.clear();
    state.sides = {};
    state.stakes = {};
    state.topUps = {};
    try { global.localStorage.removeItem(BET_STATE_KEY); } catch (e) { /* 忽略 */ }
  }

  function switchSubTab(tab) {
    state.rosterEditId = '';
    state.subTab = tab;
    ['bet', 'settle', 'report', 'roster'].forEach(function (t) {
      $('eo-view-' + t).classList.toggle('hidden', t !== tab);
    });
    $('eo-subnav').querySelectorAll('[data-eo-tab]').forEach(function (b) {
      b.classList.toggle('active', b.dataset.eoTab === tab);
    });
    render();
  }

  async function loadData() {
    state.participants = await getAll('participants');
    state.participants.sort(function (a, b) { return a.createdAt - b.createdAt; });
    state.games = await getAll('games');
    state.games.sort(function (a, b) { return b.gameNo - a.gameNo; });
    state.draft = await getOne('draft', 'current');
    state.round = await initRound();
    const ids = new Set(state.participants.map(function (p) { return p.id; }));
    for (const k of Array.from(state.selected)) if (!ids.has(k)) state.selected.delete(k);
    for (const k of Object.keys(state.sides)) if (!ids.has(k)) delete state.sides[k];
    for (const k of Object.keys(state.stakes)) if (!ids.has(k)) delete state.stakes[k];
    for (const k of Object.keys(state.topUps)) if (!ids.has(k)) delete state.topUps[k];
    if (!ids.has(state.personId)) state.personId = state.participants.length ? state.participants[0].id : '';
  }
  async function refresh() {
    await loadData();
    render();
  }
  function render() {
    if (!state.ready) return;
    renderOverview();
    renderBet();
    renderSettle();
    renderReport();
    renderRoster();
  }

  function sideTotals() {
    let odd = 0, even = 0, missingSide = 0, missingStake = 0;
    const list = state.participants.filter(function (p) { return state.selected.has(p.id); });
    list.forEach(function (p) {
      if (!state.sides[p.id]) missingSide++;
      const st = Math.round(Number(state.stakes[p.id]) || 0);
      if (st < 1) missingStake++;
      if (state.sides[p.id] === 'odd') odd += st;
      else if (state.sides[p.id] === 'even') even += st;
    });
    return { odd: odd, even: even, count: list.length, missingSide: missingSide, missingStake: missingStake };
  }

  function renderOverview() {
    const total = state.participants.reduce(function (a, p) { return a + p.totalScore; }, 0);
    $('eo-overview-meta').textContent = '第 ' + (state.round ? state.round.roundNo : 1) + ' 轮 · 已结算 ' + state.games.length + ' 局';
    $('eo-overview').innerHTML =
      '<div class="person-stat">参与者<b>' + state.participants.length + ' 人</b></div>' +
      '<div class="person-stat">单双总分合计<b>' + DJ.fmtScore(total) + ' 分</b></div>' +
      '<div class="person-stat">本轮已结算<b>' + state.games.length + ' 局</b></div>';
    const banner = $('eo-draft-banner');
    if (state.draft) {
      const odd = state.draft.participants.filter(function (p) { return p.side === 'odd'; });
      const even = state.draft.participants.filter(function (p) { return p.side === 'even'; });
      banner.textContent = '第 ' + state.draft.gameNo + ' 局进行中：单队 ' + odd.length + ' 人 / ' +
        odd.reduce(function (a, x) { return a + x.stake; }, 0) + ' 分，双队 ' + even.length + ' 人 / ' +
        even.reduce(function (a, x) { return a + x.stake; }, 0) + ' 分。请到「结算」指定单赢或双赢。';
      banner.classList.remove('hidden');
    } else banner.classList.add('hidden');
  }

  function sortedParticipants() {
    return state.participants.slice().sort(function (a, b) {
      return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN');
    });
  }

  function updateBetSideMeta() {
    let un = 0, oddN = 0, evenN = 0, oddSum = 0, evenSum = 0;
    state.participants.forEach(function (p) {
      if (!state.selected.has(p.id)) return;
      const st = Math.round(Number(state.stakes[p.id]) || 0);
      const s = state.sides[p.id];
      if (s === 'odd') { oddN++; oddSum += st; }
      else if (s === 'even') { evenN++; evenSum += st; }
      else un++;
    });
    const um = $('eo-unassigned-meta'); if (um) um.textContent = un ? un + ' 人 · 请选单队或双队' : '';
    const om = $('eo-odd-meta'); if (om) om.textContent = oddN ? oddN + ' 人 · 合计 ' + oddSum + ' 分' : '';
    const em = $('eo-even-meta'); if (em) em.textContent = evenN ? evenN + ' 人 · 合计 ' + evenSum + ' 分' : '';
  }

  function renderBet() {
    const boardEl = $('eo-bet-board');
    const t = sideTotals();
    $('eo-odd-total').textContent = t.odd;
    $('eo-even-total').textContent = t.even;
    const box = $('eo-balance'), btn = $('eo-btn-start');
    if (state.draft) {
      box.className = 'balance-box bad';
      box.textContent = '已有未结算本局，请先到「结算」指定胜方或放弃本局。';
      btn.disabled = true;
    } else if (t.count < 2) {
      box.className = 'balance-box';
      box.textContent = '请在上方「选择本局参与者」中勾选至少 2 人，再在下方为其选择单队/双队并录入投入分值。';
      btn.disabled = true;
    } else if (t.missingSide > 0) {
      box.className = 'balance-box bad';
      box.textContent = '还有 ' + t.missingSide + ' 人未选择阵营（单队 / 双队）。';
      btn.disabled = true;
    } else if (t.missingStake > 0) {
      box.className = 'balance-box bad';
      box.textContent = '还有 ' + t.missingStake + ' 人未填写 ≥ 1 的投入分值。';
      btn.disabled = true;
    } else if (t.odd === t.even && t.odd > 0) {
      box.className = 'balance-box ok';
      box.textContent = '对等校验通过：单队 ' + t.odd + ' 分 = 双队 ' + t.even + ' 分，可以开始。';
      btn.disabled = false;
    } else {
      box.className = 'balance-box bad';
      box.textContent = '对等校验未通过：单队 ' + t.odd + ' 分，双队 ' + t.even + ' 分，' +
        (t.odd > t.even ? '单队多 ' + (t.odd - t.even) : '双队多 ' + (t.even - t.odd)) + ' 分（须完全相等才能开始）';
      btn.disabled = true;
    }

    const total = state.participants.length;
    const pickAll = $('eo-pick-all');
    pickAll.disabled = !total;
    pickAll.checked = total > 0 && state.selected.size === total;
    pickAll.indeterminate = state.selected.size > 0 && state.selected.size < total;
    $('eo-pick-all-text').textContent = pickAll.checked ? '取消全选' : '全选';
    const counter = $('eo-bet-count');
    if (counter) counter.textContent = '已选 ' + state.selected.size + ' / 共 ' + total + ' 人';

    const ordered = sortedParticipants();
    const pickList = $('eo-picker-list');
    pickList.innerHTML = total ? ordered.map(function (p) {
      const on = state.selected.has(p.id);
      return '<label class="eo-picker-item' + (on ? ' selected' : '') + '">' +
        '<input type="checkbox" data-eo-pick="' + esc(p.id) + '"' + (on ? ' checked' : '') + '>' +
        '<span class="eo-picker-name">' + esc(p.name) + '</span>' +
      '</label>';
    }).join('') : '<div class="empty-text">名单为空，请先在上方录入参与者姓名。</div>';
    pickList.querySelectorAll('[data-eo-pick]').forEach(function (cb) {
      cb.addEventListener('change', function () {
        const id = cb.dataset.eoPick;
        // 每次选中/取消都清掉该人上次单双阵营与投分，不保留历史选择
        delete state.sides[id]; delete state.stakes[id]; delete state.topUps[id];
        if (cb.checked) state.selected.add(id);
        else state.selected.delete(id);
        saveBetState();
        renderBet();
      });
    });

    const byId = {};
    state.participants.forEach(function (p) { byId[p.id] = p; });
    const chosen = [];
    state.selected.forEach(function (id) { if (byId[id]) chosen.push(byId[id]); });
    const emptyEl = $('eo-bet-empty');
    if (!chosen.length) {
      boardEl.classList.add('hidden');
      emptyEl.classList.remove('hidden');
      saveBetState();
      return;
    }
    boardEl.classList.remove('hidden');
    emptyEl.classList.add('hidden');

    function rowHtml(p, inputsFirst) {
      const side = state.sides[p.id] || '';
      const st = state.stakes[p.id] == null ? '' : state.stakes[p.id];
      const need = Math.max(0, Math.round(Number(st) || 0) - p.totalScore);
      const allow = need > 0;
      if (!allow) delete state.topUps[p.id];
      const tu = allow && state.topUps[p.id] != null ? state.topUps[p.id] : '';
      const sidePick = '<div class="eo-side-pick">' +
            '<button type="button" data-eo-side="' + esc(p.id) + '|odd" class="eo-side-btn' + (side === 'odd' ? ' active odd' : '') + '">单队</button>' +
            '<button type="button" data-eo-side="' + esc(p.id) + '|even" class="eo-side-btn' + (side === 'even' ? ' active even' : '') + '">双队</button>' +
          '</div>';
      const inputGroup = '<div class="setup-inputs">' +
            '<label>投入分值<input type="number" min="1" step="1" data-eo-stake="' + esc(p.id) + '" value="' + esc(st) + '" placeholder="投入"></label>' +
            '<label>上分<input type="number" min="0" step="1" data-eo-topup="' + esc(p.id) + '" value="' + esc(tu) + '"' +
              (allow ? '' : ' disabled') + ' placeholder="' + (allow ? '至少 ' + need : '无需上分') + '"></label>' +
          '</div>';
      return '<div class="eo-bet-row' + (side ? ' side-' + side : '') + '">' +
        '<div class="eo-bet-head">' +
          '<span class="eo-bet-pick"><span>' + esc(p.name) + '</span></span>' +
          '<span class="muted eo-score-now"><span class="eo-score-prefix">现有 </span>' + DJ.fmtScore(p.totalScore) + ' 分</span>' +
        '</div>' +
        '<div class="eo-bet-controls">' +
          (inputsFirst ? inputGroup + sidePick : sidePick + inputGroup) +
        '</div>' +
      '</div>';
    }

    // 左右分栏：左栏只放「单队」，右栏只放「双队」；已勾选但未选阵营的暂放上方「待选阵营」
    const groups = { un: [], odd: [], even: [] };
    chosen.forEach(function (p) {
      const s = state.sides[p.id];
      if (s === 'odd') groups.odd.push(p);
      else if (s === 'even') groups.even.push(p);
      else groups.un.push(p);
    });
    // 待选阵营：先填投入/上分，再选阵营（投入在前、阵营在后）
    $('eo-bet-list-unassigned').innerHTML = groups.un.map(function (p) { return rowHtml(p, true); }).join('');
    $('eo-bet-unassigned').classList.toggle('hidden', !groups.un.length);
    $('eo-bet-list-odd').innerHTML = groups.odd.length ? groups.odd.map(function (p) { return rowHtml(p); }).join('')
      : '<div class="empty-text eo-bet-none">暂无 · 给参与者点「单队」即可加入</div>';
    $('eo-bet-list-even').innerHTML = groups.even.length ? groups.even.map(function (p) { return rowHtml(p); }).join('')
      : '<div class="empty-text eo-bet-none">暂无 · 给参与者点「双队」即可加入</div>';
    updateBetSideMeta();

    boardEl.querySelectorAll('[data-eo-side]').forEach(function (b) {
      b.addEventListener('click', function () {
        const parts = b.dataset.eoSide.split('|');
        state.sides[parts[0]] = parts[1];
        state.selected.add(parts[0]);
        saveBetState();
        renderBet();
      });
    });
    boardEl.querySelectorAll('[data-eo-stake]').forEach(function (inp) {
      inp.addEventListener('input', function () {
        const id = inp.dataset.eoStake;
        state.stakes[id] = inp.value;
        const p = state.participants.find(function (x) { return x.id === id; });
        const tu = inp.closest('.setup-inputs').querySelector('[data-eo-topup]');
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
        renderBalanceOnly();
        saveBetState();
      });
    });
    boardEl.querySelectorAll('[data-eo-topup]').forEach(function (inp) {
      inp.addEventListener('input', function () {
        state.topUps[inp.dataset.eoTopup] = inp.value;
        renderBalanceOnly();
        saveBetState();
      });
    });
    saveBetState();
  }

  function renderBalanceOnly() {
    const t = sideTotals();
    $('eo-odd-total').textContent = t.odd;
    $('eo-even-total').textContent = t.even;
    updateBetSideMeta();
    const box = $('eo-balance'), btn = $('eo-btn-start');
    if (state.draft) return;
    if (t.count < 2) {
      box.className = 'balance-box'; box.textContent = '请勾选至少 2 位参与者，分别为其选择单队或双队并录入投入分值。'; btn.disabled = true;
    } else if (t.missingSide > 0) {
      box.className = 'balance-box bad'; box.textContent = '还有 ' + t.missingSide + ' 人未选择阵营（单队 / 双队）。'; btn.disabled = true;
    } else if (t.missingStake > 0) {
      box.className = 'balance-box bad'; box.textContent = '还有 ' + t.missingStake + ' 人未填写 ≥ 1 的投入分值。'; btn.disabled = true;
    } else if (t.odd === t.even && t.odd > 0) {
      box.className = 'balance-box ok'; box.textContent = '对等校验通过：单队 ' + t.odd + ' 分 = 双队 ' + t.even + ' 分，可以开始。'; btn.disabled = false;
    } else {
      box.className = 'balance-box bad';
      box.textContent = '对等校验未通过：单队 ' + t.odd + ' 分，双队 ' + t.even + ' 分，' +
        (t.odd > t.even ? '单队多 ' + (t.odd - t.even) : '双队多 ' + (t.even - t.odd)) + ' 分（须完全相等才能开始）';
      btn.disabled = true;
    }
  }

  function renderSettle() {
    const empty = $('eo-settle-empty'), body = $('eo-settle-body');
    if (!state.draft) { empty.classList.remove('hidden'); body.classList.add('hidden'); return; }
    empty.classList.add('hidden'); body.classList.remove('hidden');
    const d = state.draft;
    $('eo-settle-no').textContent = '第 ' + d.gameNo + ' 局';
    const odd = d.participants.filter(function (p) { return p.side === 'odd'; });
    const even = d.participants.filter(function (p) { return p.side === 'even'; });
    function block(title, cls, list) {
      const sum = list.reduce(function (a, x) { return a + x.stake; }, 0);
      return '<div class="eo-set-side ' + cls + '"><div class="eo-set-side-head"><b>' + title + '</b><span>合计 ' + sum + ' 分</span></div>' +
        (list.length ? list.map(function (p) {
          return '<div class="game-line"><span>' + esc(p.name) + '</span><span>投入 ' + p.stake + ' 分' +
            (p.topUp ? ' · 上分 +' + p.topUp : '') + '</span></div>';
        }).join('') : '<div class="empty-text">无人</div>') + '</div>';
    }
    $('eo-settle-sides').innerHTML =
      '<div class="eo-settle-sum">单队总分 <b>' + odd.reduce(function (a, x) { return a + x.stake; }, 0) +
      '</b> 　=　 双队总分 <b>' + even.reduce(function (a, x) { return a + x.stake; }, 0) + '</b> 分</div>' +
      block('单队', 'odd', odd) + block('双队', 'even', even);
  }

  function upScoreOf(person) {
    let delta = 0;
    state.games.forEach(function (g) {
      const r = g.participants.find(function (x) { return x.id === person.id; });
      if (r) delta += r.delta;
    });
    return person.totalScore - delta;
  }
  function summaryRows() {
    return sortedParticipants().map(function (p) {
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
        no: g.gameNo, time: DJ.fmtDate(g.createdAt), side: r.side,
        winnerSide: g.winnerSide, result: r.side === g.winnerSide ? '胜' : '负',
        stake: r.stake, topUp: r.topUp, delta: r.delta, scoreAfter: r.scoreAfter, draft: false
      });
    });
    if (state.draft) {
      const r = state.draft.participants.find(function (x) { return x.id === person.id; });
      if (r) items.unshift({
        no: state.draft.gameNo, time: DJ.fmtDate(state.draft.startedAt), side: r.side,
        winnerSide: '', result: '进行中', stake: r.stake, topUp: r.topUp,
        delta: null, scoreAfter: null, draft: true
      });
    }
    return { items: items, count: count, stake: stake, topUp: topUp, delta: delta, up: upScoreOf(person) };
  }
  function renderPersonDetail() {
    const sel = $('eo-person-select');
    sel.innerHTML = state.participants.length
      ? sortedParticipants().map(function (p) {
          return '<option value="' + esc(p.id) + '">' + esc(p.name) + '（当前 ' + p.totalScore + ' 分）</option>';
        }).join('')
      : '<option value="">暂无参与者</option>';
    sel.value = state.personId;
    if (!state.personId) {
      $('eo-person-stats').innerHTML = '';
      $('eo-person-list').innerHTML = '<div class="empty-text">请先在「名单」或「投注开局」添加参与者。</div>';
      return;
    }
    const person = state.participants.find(function (p) { return p.id === state.personId; });
    if (!person) return;
    const data = personDetailOf(person);
    $('eo-person-stats').innerHTML =
      '<div class="person-stat">参与局数<b>' + data.count + '</b></div>' +
      '<div class="person-stat">累计投入<b>' + data.stake + '</b></div>' +
      '<div class="person-stat">累计上分<b>' + data.up + '</b></div>' +
      '<div class="person-stat">累计净得失<b>' + DJ.fmtScore(data.delta, true) + '</b></div>';
    if (!data.items.length) {
      $('eo-person-list').innerHTML = '<div class="empty-text">' + esc(person.name) + ' 尚未参与任何单双对局。</div>';
      return;
    }
    $('eo-person-list').innerHTML = data.items.map(function (it) {
      const title = '第 ' + it.no + ' 局' + (it.draft ? ' <span class="tag">进行中</span>' : '') +
        ' · ' + SIDE_NAME[it.side] + (it.draft ? '' : ' · ' + (it.result === '胜' ? '胜' : '负') + '（' + SIDE_NAME[it.winnerSide] + '赢）');
      const right = it.draft ? '待结算' : '<b class="' + (it.delta >= 0 ? 'delta-pos' : 'delta-neg') + '">' +
        DJ.fmtScore(it.delta, true) + '</b> → ' + it.scoreAfter;
      return '<div class="person-item' + (it.draft ? ' is-draft' : '') + '">' +
        '<div class="person-item-head"><span>' + title + '</span><span>' + right + '</span></div>' +
        '<div class="person-item-body"><span>投入 <b>' + it.stake + '</b> 分' +
          (it.topUp ? ' · 上分 <b>+' + it.topUp + '</b> 分' : ' · 上分 0 分') +
          '</span><span>' + it.time + '</span></div></div>';
    }).join('');
  }
  function renderReport() {
    $('eo-report-meta').textContent = '第 ' + (state.round ? state.round.roundNo : 1) + ' 轮 · 共 ' + state.games.length + ' 局';
    const sum = summaryRows();
    if (!sum.length) $('eo-report-summary').innerHTML = '<div class="empty-text">名单为空。</div>';
    else {
      $('eo-report-summary').innerHTML = '<table><thead><tr><th>姓名</th><th>参与局数</th><th>累计投入</th><th>累计上分</th><th>累计净得失</th><th>最终分值</th></tr></thead><tbody>' +
        sum.map(function (r) {
          const dcls = r.delta > 0 ? 'delta-pos' : (r.delta < 0 ? 'delta-neg' : '');
          return '<tr><td data-eo-person="' + esc(r.id) + '" style="cursor:pointer" title="点击查看个人明细">' + esc(r.name) +
            '</td><td>' + r.count + '</td><td>' + r.stake + '</td><td>' + r.up + '</td><td class="' + dcls + '">' + DJ.fmtScore(r.delta, true) + '</td><td><b>' + r.final + '</b></td></tr>';
        }).join('') + '</tbody></table>';
    }
    renderPersonDetail();
    const box = $('eo-report-games');
    if (!state.games.length) box.innerHTML = '<div class="empty-text">暂无单双对局明细。</div>';
    else {
      box.innerHTML = state.games.map(function (g) {
        return '<div class="game-card"><h3><span>第 ' + g.gameNo + ' 局 · ' + SIDE_NAME[g.winnerSide] + '赢</span>' +
          '<span>' + DJ.fmtDate(g.createdAt) + '</span></h3>' +
          g.participants.map(function (p) {
            return '<div class="game-line' + (p.side === g.winnerSide ? ' is-general' : '') + '"><span>' + esc(p.name) +
              '（' + SIDE_NAME[p.side] + '）　投入 ' + p.stake + (p.topUp ? ' +上分 ' + p.topUp : '') + '</span>' +
              '<span><b class="' + (p.delta >= 0 ? 'delta-pos' : 'delta-neg') + '">' + DJ.fmtScore(p.delta, true) +
              '</b> → ' + p.scoreAfter + '</span></div>';
          }).join('') + '</div>';
      }).join('');
    }
  }
  async function saveRosterRename(id) {
    const box = $('eo-roster-list');
    const inp = box.querySelector('[data-eo-rename-input="' + id + '"]');
    if (!inp) return;
    const old = state.participants.find(function (x) { return x.id === id; });
    const clean = inp.value.trim();
    if (!clean) { toast('姓名不能为空'); inp.focus(); return; }
    if (old && old.name === clean) { state.rosterEditId = ''; renderRoster(); return; }
    try {
      await renameParticipant(id, clean);
      state.rosterEditId = '';
      await refresh();
      toast('已改名：「' + (old ? old.name : '') + '」→「' + clean + '」');
    } catch (e) {
      toast(e.message);
      inp.focus();
    }
  }
  function renderRoster() {
    $('eo-roster-count').textContent = '共 ' + state.participants.length + ' 人';
    const box = $('eo-roster-list');
    if (!state.participants.length) {
      state.rosterEditId = '';
      box.innerHTML = '<div class="empty-text">名单为空。</div>';
      return;
    }
    if (state.rosterEditId && !state.participants.some(function (p) { return p.id === state.rosterEditId; })) {
      state.rosterEditId = '';
    }
    box.innerHTML = state.participants.map(function (p) {
      if (state.rosterEditId === p.id) {
        return '<div class="score-item is-editing">' +
          '<input type="text" class="eo-rename-input" data-eo-rename-input="' + esc(p.id) + '" value="' + esc(p.name) +
          '" maxlength="20" placeholder="输入新姓名" aria-label="修改姓名">' +
          '<div class="eo-rename-actions">' +
            '<button type="button" class="btn btn-primary btn-sm" data-eo-rename-save="' + esc(p.id) + '">保存</button>' +
            '<button type="button" class="btn btn-ghost btn-sm" data-eo-rename-cancel="1">取消</button>' +
          '</div></div>';
      }
      return '<div class="score-item"><div class="score-name">' + esc(p.name) + '</div>' +
        '<div style="display:flex;align-items:center;gap:10px"><span class="score-value">' + DJ.fmtScore(p.totalScore) +
        '</span><button type="button" class="btn btn-ghost btn-sm" data-eo-rename="' + esc(p.id) + '">改名</button>' +
        '<button type="button" class="btn btn-ghost btn-sm" data-eo-del="' + esc(p.id) + '">删除</button></div></div>';
    }).join('');
    box.querySelectorAll('[data-eo-rename]').forEach(function (b) {
      b.addEventListener('click', function () {
        state.rosterEditId = b.dataset.eoRename;
        renderRoster();
        const inp = box.querySelector('[data-eo-rename-input]');
        if (inp) { inp.focus(); inp.select(); }
      });
    });
    box.querySelectorAll('[data-eo-rename-save]').forEach(function (b) {
      b.addEventListener('click', function () { saveRosterRename(b.dataset.eoRenameSave); });
    });
    box.querySelectorAll('[data-eo-rename-cancel]').forEach(function (b) {
      b.addEventListener('click', function () { state.rosterEditId = ''; renderRoster(); });
    });
    box.querySelectorAll('[data-eo-rename-input]').forEach(function (inp) {
      inp.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); saveRosterRename(inp.dataset.eoRenameInput); }
        else if (e.key === 'Escape') { state.rosterEditId = ''; renderRoster(); }
      });
    });
    box.querySelectorAll('[data-eo-del]').forEach(function (b) {
      b.addEventListener('click', function () {
        const p = state.participants.find(function (x) { return x.id === b.dataset.eoDel; });
        if (!p) return;
        confirmBox('删除参与者？', '将把「' + p.name + '」从单双名单库移除；历史单双对局明细中仍保留其姓名快照。', async function () {
          try { await deleteParticipant(p.id); await refresh(); toast('已删除 ' + p.name); }
          catch (e) { toast(e.message); }
        }, '删除');
      });
    });
  }

  function bindStaticEvents() {
    async function quickAdd(input) {
      try {
        const p = await addParticipant(input.value);
        input.value = '';
        state.selected.add(p.id);
        saveBetState();
        await refresh();
        toast('已加入单双名单：' + p.name);
      } catch (e) { toast(e.message); }
    }
    $('eo-btn-add').addEventListener('click', function () { quickAdd($('eo-new-name')); });
    $('eo-new-name').addEventListener('keydown', function (e) { if (e.key === 'Enter') quickAdd(this); });
    $('eo-pick-all').addEventListener('change', function (e) {
      if (e.target.checked) sortedParticipants().forEach(function (p) { state.selected.add(p.id); });
      else state.selected.clear();
      state.sides = {}; state.stakes = {}; state.topUps = {};
      saveBetState();
      renderBet();
    });
    $('eo-btn-start').addEventListener('click', async function () {
      const entries = [];
      for (const id of state.selected) {
        const p = state.participants.find(function (x) { return x.id === id; });
        const side = state.sides[id];
        const stake = Math.round(Number(state.stakes[id]));
        const topUp = Math.round(Number(state.topUps[id]) || 0);
        if (!side) return toast('请为每位参与者选择单队或双队');
        if (!Number.isFinite(stake) || stake < 1) return toast('请填写每人 ≥ 1 的投入分值');
        if (!Number.isInteger(topUp) || topUp < 0) return toast('上分须为非负整数');
        if (stake > p.totalScore + topUp) return toast(p.name + ' 分数不足，请上分或降低投入');
        entries.push({ id: id, side: side, stake: stake, topUp: topUp });
      }
      const t = sideTotals();
      if (!t.odd || !t.even || t.odd !== t.even) return toast('单队与双队总分须完全相等才能开始');
      const nextNo = state.games.length ? state.games[0].gameNo + 1 : 1;
      try {
        await startGame(entries, nextNo);
        resetBetSelection();
        await refresh();
        switchSubTab('settle');
        toast('第 ' + nextNo + ' 局已开局，请指定单赢或双赢');
      } catch (e) { toast(e.message); }
    });
    $('eo-btn-goto-bet').addEventListener('click', function () { switchSubTab('bet'); });
    function doSettle(winnerSide) {
      const label = SIDE_NAME[winnerSide] + '赢';
      confirmBox('确认「' + label + '」？',
        '提交后' + SIDE_NAME[winnerSide] + '每人按本人投入 1:1 获得赔付，' + SIDE_NAME[winnerSide === 'odd' ? 'even' : 'odd'] +
        '每人扣除本人投入，分数立即更新且不可撤销。',
        async function () {
          try {
            await settleGame(winnerSide);
            await refresh();
            switchSubTab('bet');
            toast('结算完成：' + label + '，已自动更新总分');
          } catch (e) { toast(e.message); }
        }, '确认结算');
    }
    $('eo-btn-win-odd').addEventListener('click', function () { doSettle('odd'); });
    $('eo-btn-win-even').addEventListener('click', function () { doSettle('even'); });
    $('eo-btn-discard').addEventListener('click', function () {
      confirmBox('放弃本局？', '将撤销本局全部投入与上分，不产生对局记录，且不可恢复。', async function () {
        try { await discardGame(); await refresh(); toast('已放弃本局'); }
        catch (e) { toast(e.message); }
      }, '放弃本局');
    });
    $('eo-person-select').addEventListener('change', function () { state.personId = this.value; renderPersonDetail(); });
    $('eo-report-summary').addEventListener('click', function (e) {
      const td = e.target.closest('[data-eo-person]');
      if (!td) return;
      state.personId = td.dataset.eoPerson;
      renderPersonDetail();
      $('eo-person-select').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    $('eo-btn-export-summary').addEventListener('click', function () {
      const rows = [['姓名', '参与局数', '累计投入', '累计上分', '累计净得失', '最终累计分值']];
      summaryRows().forEach(function (r) { rows.push([r.name, r.count, r.stake, r.up, DJ.fmtScore(r.delta, true), r.final]); });
      DJ.downloadCSV('单双计分-汇总表.csv', rows);
      toast('汇总表已导出');
    });
    $('eo-btn-export-detail').addEventListener('click', function () {
      const rows = [['局号', '结算时间', '胜方', '参与者', '阵营', '投入分值', '上分', '本局得失分', '结算后总分']];
      state.games.slice().reverse().forEach(function (g) {
        g.participants.forEach(function (p) {
          rows.push([g.gameNo, DJ.fmtDate(g.createdAt), SIDE_NAME[g.winnerSide] + '赢',
            p.name, SIDE_NAME[p.side], p.stake, p.topUp, DJ.fmtScore(p.delta, true), p.scoreAfter]);
        });
      });
      DJ.downloadCSV('单双计分-逐局明细.csv', rows);
      toast('逐局明细已导出');
    });
    $('eo-btn-export-person').addEventListener('click', function () {
      const person = state.participants.find(function (p) { return p.id === state.personId; });
      if (!person) return toast('请先选择一位参与者');
      const data = personDetailOf(person);
      const rows = [['姓名', '局号', '状态', '时间', '阵营', '本局结果', '投入分值', '上分', '本局得失分', '结算后总分']];
      data.items.forEach(function (it) {
        rows.push([person.name, '第 ' + it.no + ' 局', it.draft ? '进行中' : '已结算', it.time,
          SIDE_NAME[it.side], it.draft ? '' : it.result + '（' + SIDE_NAME[it.winnerSide] + '赢）',
          it.stake, it.topUp, it.draft ? '' : DJ.fmtScore(it.delta, true), it.draft ? '' : it.scoreAfter]);
      });
      rows.push(['合计', '', '', '', '', '共 ' + data.count + ' 局',
        data.stake, data.topUp, DJ.fmtScore(data.delta, true), person.totalScore]);
      const safeName = person.name.replace(/[\\/:*?"<>|]/g, '_');
      DJ.downloadCSV('单双计分-' + safeName + '-个人明细.csv', rows);
      toast('已导出 ' + person.name + ' 的明细');
    });
    $('eo-btn-export-data').addEventListener('click', async function () {
      try {
        const data = await buildExportData();
        const now = new Date();
        const p2 = function (n) { return String(n).padStart(2, '0'); };
        const stamp = now.getFullYear() + p2(now.getMonth() + 1) + p2(now.getDate()) + '-' + p2(now.getHours()) + p2(now.getMinutes());
        downloadText('单双计分-数据-' + stamp + '.json', JSON.stringify(data, null, 1));
        toast('数据已导出：' + data.participants.length + ' 人 · ' + data.games.length + ' 局');
      } catch (e) { toast('导出失败：' + e.message); }
    });
    $('eo-btn-import-data').addEventListener('click', function () { $('eo-import-file').click(); });
    $('eo-import-file').addEventListener('change', function () {
      const input = this;
      const file = input.files && input.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = function () {
        input.value = '';
        handleImportText(String(reader.result == null ? '' : reader.result));
      };
      reader.onerror = function () { input.value = ''; toast('读取文件失败'); };
      reader.readAsText(file, 'utf-8');
    });
    $('eo-btn-clear-round').addEventListener('click', function () {
      confirmBox('清空单双本轮历史？', '将删除本轮全部单双对局记录与分数变化，单双名单库保留但积分归零，局号从第 1 局重新开始。此操作不可撤销，建议先导出 CSV。', async function () {
        try { await clearRound(); await refresh(); toast('单双本轮已清空，可开始新一轮'); }
        catch (e) { toast(e.message); }
      }, '确认清空');
    });
    $('eo-btn-roster-add').addEventListener('click', function () { quickAdd($('eo-roster-name')); });
    $('eo-roster-name').addEventListener('keydown', function (e) { if (e.key === 'Enter') quickAdd(this); });
    $('eo-btn-clear-roster').addEventListener('click', function () {
      confirmBox('一键清空单双名单？', '将删除单双名单库中的全部参与者及其积分；已有对局明细中的姓名快照保留。此操作不可撤销。', async function () {
        try { await clearParticipants(); resetBetSelection(); await refresh(); toast('名单已清空'); }
        catch (e) { toast(e.message); }
      }, '清空名单');
    });
  }

  async function init() {
    if (state.ready) return;
    buildShell();
    state.ready = true;
    restoreBetState();
    try { await refresh(); }
    catch (e) {
      $('eo-overview').innerHTML = '<div class="empty-text">单双数据读取失败：' + esc(e.message) + '</div>';
    }
  }
  function onTab(tab) {
    if (tab === 'evenodd') {
      if (!state.ready) init();
      else render();
    }
  }

  global.DJEvenOdd = { init: init, onTab: onTab, refresh: refresh };
})(window);

/* 本地存储层：优先 IndexedDB，受限时自动降级为 localStorage 快照；业务数据全部本地保存 */
(function (global) {
  'use strict';

  const DB_NAME = 'djzc_local_v1';
  const DB_VERSION = 1;
  const LS_KEY = 'djzc_localdb_v1';
  const STORES = ['participants', 'rounds', 'games', 'draft', 'meta'];
  let db = null;
  let storageMode = 'unknown';

  function openIDB() {
    return new Promise(function (resolve, reject) {
      if (!global.indexedDB) return reject(new Error('IndexedDB 不可用'));
      let req;
      try { req = global.indexedDB.open(DB_NAME, DB_VERSION); }
      catch (e) { return reject(e); }
      req.onupgradeneeded = function () {
        const d = req.result;
        if (!d.objectStoreNames.contains('participants')) d.createObjectStore('participants', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('rounds')) d.createObjectStore('rounds', { keyPath: 'roundId' });
        if (!d.objectStoreNames.contains('games')) d.createObjectStore('games', { keyPath: 'gameId' });
        if (!d.objectStoreNames.contains('draft')) d.createObjectStore('draft', { keyPath: 'key' });
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'key' });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('IndexedDB 打开失败')); };
      req.onblocked = function () { reject(new Error('IndexedDB 被其他标签页阻塞')); };
    });
  }

  function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
  function keyOf(name, value) {
    if (!value || typeof value !== 'object') return null;
    const keyName = name === 'participants' ? 'id' : name === 'rounds' ? 'roundId' : name === 'games' ? 'gameId' : 'key';
    return value[keyName] == null ? null : String(value[keyName]);
  }

  /* 与 IndexedDB 事务接口兼容的 localStorage 降级适配器：整份快照原子写入 */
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
      let finished = false;
      let aborted = false;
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
              aborted = true; snap = JSON.parse(before);
              finished = true;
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
    return openIDB().then(function (d) {
      db = d; storageMode = 'indexeddb'; return db;
    }).catch(function () {
      try {
        db = createLSAdapter(); storageMode = 'localstorage'; return db;
      } catch (e) {
        throw new Error('本机存储不可用：' + e.message);
      }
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

  async function addParticipant(name, initialScore = 0) {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('姓名不能为空');
    const score = Math.round(Number(initialScore) || 0);
    if (score < 0) throw new Error('初始积分不能为负数');
    const list = await getAll('participants');
    if (list.some(function (p) { return p.name === clean; })) throw new Error('该姓名已存在');
    const now = Date.now();
    const rec = { id: DJ.uuid(), name: clean, totalScore: score, createdAt: now, updatedAt: now };
    await put('participants', rec);
    return rec;
  }

  async function deleteParticipant(id) {
    const draft = await getOne('draft', 'current');
    if (draft) throw new Error('存在未结算的本局，请先「放弃本局」');
    const d = await open();
    const tx = d.transaction('participants', 'readwrite');
    tx.objectStore('participants').delete(id);
    await txDone(tx);
  }

  async function clearParticipants() {
    const draft = await getOne('draft', 'current');
    if (draft) throw new Error('存在未结算的本局，请先「放弃本局」');
    const d = await open();
    const tx = d.transaction('participants', 'readwrite');
    tx.objectStore('participants').clear();
    await txDone(tx);
  }

  async function startGame(entries, generalId, gameNo) {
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
        for (const e of entries) {
          const p = map[e.id];
          if (!p) return fail('参与者不存在');
          if (e.topUp < 0 || e.stake < 1) return fail('出分额或上分不合法');
          if (e.stake > p.totalScore + e.topUp) return fail(p.name + ' 的出分超过可用分数');
        }
        for (const e of entries) {
          const p = map[e.id];
          p.totalScore += e.topUp;
          p.updatedAt = Date.now();
          pStore.put(p);
        }
        draftRec = {
          key: 'current',
          gameNo: gameNo,
          generalId: generalId,
          startedAt: Date.now(),
          participants: entries.map(function (e) {
            return { id: e.id, name: map[e.id].name, stake: e.stake, topUp: e.topUp };
          })
        };
        dStore.put(draftRec);
      };
      tx.oncomplete = function () { resolve(draftRec); };
      tx.onerror = function () { reject(tx.error || new Error('开局落库失败')); };
      tx.onabort = function () { reject(tx.error || new Error('开局事务中止')); };
    });
  }

  async function settleGame(result) {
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
          const others = draft.participants.filter(function (x) { return x.id !== draft.generalId; });
          const sumOthers = others.reduce(function (a, x) { return a + x.stake; }, 0);
          const general = draft.participants.find(function (x) { return x.id === draft.generalId; });
          if (!general || general.stake !== sumOthers) return fail('对等校验未通过');
          const deltaMap = {};
          if (result === 'win') {
            deltaMap[general.id] = sumOthers;
            others.forEach(function (x) { deltaMap[x.id] = -x.stake; });
          } else {
            deltaMap[general.id] = -general.stake;
            others.forEach(function (x) { deltaMap[x.id] = x.stake; });
          }
          const records = draft.participants.map(function (e) {
            const p = map[e.id];
            if (!p) return null;
            const delta = deltaMap[e.id];
            p.totalScore += delta;
            p.updatedAt = Date.now();
            pStore.put(p);
            return {
              id: e.id, name: e.name, stake: e.stake, topUp: e.topUp,
              isGeneral: e.id === draft.generalId, delta: delta, scoreAfter: p.totalScore
            };
          });
          if (records.some(function (x) { return !x; })) return fail('参与者不存在');
          const game = {
            gameId: DJ.uuid(), roundId: (draft.roundId || ''), gameNo: draft.gameNo,
            generalId: draft.generalId, generalName: general.name, result: result,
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
    const draft = await getOne('draft', 'current');
    if (draft) throw new Error('存在未结算的本局，请先「放弃本局」');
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

  global.DJDB = {
    open: open, getAll: getAll, getOne: getOne, put: put,
    initRound: initRound, addParticipant: addParticipant,
    deleteParticipant: deleteParticipant, clearParticipants: clearParticipants,
    startGame: startGame, settleGame: settleGame, discardGame: discardGame, clearRound: clearRound,
    get storageMode() { return storageMode; }
  };
})(window);
